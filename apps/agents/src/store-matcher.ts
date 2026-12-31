/**
 * Pipeline 4 — Local Store Auto-Matcher.
 *
 * Implements Section 4.5 of cookbook-wiki-smart-meals.md:
 * - Step 1 (<200ms deterministic local match): skips water/tiny pinches/staples, respects
 *   `lockedByUser = true` (unless `force = true`), resolves via
 *   `household_ingredient_defaults` -> active Catalog + approved `local_stores` (`status = 'active'` ONLY!).
 * - Step 2 (bounded-parallel `product-researcher` fan-out): concurrency = 3, cap 12 items,
 *   single-flight coalesced across concurrent callers, abort-aware, with a hard `145s` stream
 *   ceiling that emits `event: handoff` and continues remaining items cleanly in `ai_jobs` well
 *   below Traefik/Bun's 180s idle timeout!
 * - Step 3: Upserts `household_recipe_bindings` (never overwriting `lockedByUser = true` unless
 *   `force = true`), computes exact household macros, honest amortized
 *   `estimatedLocalCostPerServingCents` + `costCoverage`, `outOfPocketToShopCents`,
 *   and pre-routed `missingShoppingItems[]` via `@meal-plan/stores`.
 */

import { randomUUID } from 'node:crypto'
import { and, asc, eq, gt, ilike, isNull, or, sql } from 'drizzle-orm'
import {
  cookbookRecipes,
  cookbookShares,
  householdIngredientDefaults,
  householdRecipeBindings,
  households,
  localStores,
  pantryItems,
  productStoreListings,
  products,
  recipeIngredients,
  recipes,
  type HouseholdBindingSource,
} from '@meal-plan/db'
import {
  computeRecipeEconomics,
  isStapleIngredientKey,
  normalizeCanonicalIngredientKey,
  resolveRecipeIngredientsForHousehold,
  type HouseholdBindingInput,
  type HouseholdDefaultInput,
  type PantryMatchInput,
  type ProductNutritionSource,
  type ProductStorePriceOption,
  type RecipeEconomicsSummary,
  type RecipeIngredientSlot,
} from '@meal-plan/domain'
import {
  splitShoppingHaulByApprovedStores,
  type ApprovedStore,
  type AssignedHaulItem,
  type ShoppingCandidateItem,
} from '@meal-plan/stores'
import { isUuid, type AgentDbRuntime } from './db'
import type { AiJobManager, AiJobRecord } from './jobs'
import type { ProviderManager } from './providers'
import type { AgentRunner } from './runner'

/* ============================================================================
 * Public Types & Contracts
 * ============================================================================ */

export interface MatchedIngredientItemResult {
  recipeIngredientId: string
  canonicalName: string
  canonicalKey: string
  status: 'matched' | 'locked' | 'skipped_staple' | 'unmatched'
  bindingSource: HouseholdBindingSource | null
  productId: string | null
  productName: string | null
  productBrand: string | null
  preferredStoreId: string | null
  preferredStoreName: string | null
  storeListingId: string | null
  priceCents: number | null
  confidence: number | null
  lockedByUser: boolean
  inPantry?: boolean
}

export interface StoreMatchResult {
  ok: true
  recipeId: string
  recipeTitle: string
  householdId: string
  jobId: string | null
  handedOffToBackground: boolean
  remainingResearchCount: number
  step1MatchedCount: number
  step2ResearchedCount: number
  unmatchedCount: number
  items: MatchedIngredientItemResult[]
  economics: RecipeEconomicsSummary
  missingShoppingItems: AssignedHaulItem[]
  approvedStoresCount: number
  elapsedMs: number
}

export type StoreMatchError = {
  ok: false
  status: number
  error: string
}

export type StoreMatchStreamEvent =
  | { type: 'job'; job: Record<string, unknown> }
  | {
      type: 'step'
      step: number
      totalSteps: number
      stage: 'local_match' | 'research' | 'rollup'
      label: string
      status: 'running' | 'done'
      detail?: string
    }
  | { type: 'activity'; stage: string; message: string }
  | { type: 'item'; item: MatchedIngredientItemResult }
  | {
      type: 'handoff'
      jobId: string | null
      recipeId: string
      matchedSoFar: number
      remainingCount: number
      message: string
    }
  | { type: 'done'; result: StoreMatchResult }
  | { type: 'error'; message: string }

export interface StoreMatchRequest {
  recipeId: string
  householdId: string
  memberId?: string | null
  force?: boolean
  /** When false, runs ONLY Step 1 (<200ms local match) + Step 3 economics without product-researcher. */
  allowResearch?: boolean
  /** When true, runs Step 1 synchronously, enqueues Step 2 asynchronously in background, and returns immediately. */
  backgroundStep2?: boolean
  maxResearchItems?: number
  /** Stream ceiling in ms before handing off remaining research to ai_jobs (default 145_000ms). */
  streamDeadlineMs?: number
  signal?: AbortSignal
  onEvent?: (ev: StoreMatchStreamEvent) => void
}

export interface ResearchedProductCandidate {
  productId: string
  name: string
  brand: string | null
  preferredStoreId: string | null
  storeListingId: string | null
  priceCents: number | null
  confidence: number
}

export interface LocalStoreMatcherDependencies {
  dbRuntime: AgentDbRuntime
  providers: ProviderManager
  runner?: AgentRunner
  jobs?: AiJobManager
  /** Injectable test hook replacing live `product-researcher` turns. */
  researchIngredientFn?: (params: {
    ingredientName: string
    canonicalKey: string
    approvedStores: ApprovedStore[]
    signal?: AbortSignal
  }) => Promise<ResearchedProductCandidate | null>
}

export interface LocalStoreMatcher {
  matchRecipe(req: StoreMatchRequest): Promise<StoreMatchResult | StoreMatchError>
}

/* ============================================================================
 * Constants, Pure Helpers & Single-Flight Coalescer
 * ============================================================================ */

const RESEARCH_CONCURRENCY = 3
const MAX_RESEARCH_CAP = 12
const DEFAULT_STREAM_DEADLINE_MS = 145_000

const TINY_PINCH_UNITS = new Set(['pinch', 'dash', 'drop', 'drops', 'sprinkle', 'to taste'])

export function isSkippableStapleSlot(slot: {
  canonicalName: string
  canonicalKey: string
  unit: string | null
  isStaple?: boolean
}): boolean {
  if (slot.isStaple) return true
  const key = slot.canonicalKey.trim().toLowerCase() || normalizeCanonicalIngredientKey(slot.canonicalName)
  if (isStapleIngredientKey(key)) return true
  if (key === 'water' || key === 'ice' || key === 'warm_water' || key === 'cold_water' || key === 'boiling_water') {
    return true
  }
  const u = (slot.unit ?? '').trim().toLowerCase()
  if (u && TINY_PINCH_UNITS.has(u)) return true
  return false
}

function serializeJobQuick(job: AiJobRecord): Record<string, unknown> {
  return {
    ...job,
    createdAt: job.createdAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    completedAt: job.completedAt?.toISOString() ?? null,
    updatedAt: job.updatedAt.toISOString(),
  }
}

/**
 * In-process single-flight coalescer keyed by `${householdId}:${canonicalKey}`.
 * Ensures parallel store-match runs never spawn duplicate `product-researcher` turns
 * for the same ingredient simultaneously.
 */
const inFlightResearch = new Map<string, Promise<ResearchedProductCandidate | null>>()

export function getInFlightStoreResearchCount(): number {
  return inFlightResearch.size
}

/* ============================================================================
 * Main Store Matcher Factory
 * ============================================================================ */

export function createLocalStoreMatcher(deps: LocalStoreMatcherDependencies): LocalStoreMatcher {
  const { dbRuntime, providers, runner, jobs } = deps

  /** Verify recipe readability matching Section 5.1 (`assertRecipeReadable`). */
  async function loadReadableRecipe(recipeId: string, householdId: string) {
    return await dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(recipeId) || !isUuid(householdId)) return null
        const [recipeRow] = await db
          .select()
          .from(recipes)
          .where(and(eq(recipes.id, recipeId), isNull(recipes.archivedAt)))
          .limit(1)
        if (!recipeRow) return null

        let readable = recipeRow.scope === 'global' || recipeRow.householdId === null || recipeRow.householdId === householdId
        if (!readable) {
          const now = new Date()
          const activeTime = or(isNull(cookbookShares.expiresAt), gt(cookbookShares.expiresAt, now))!
          const [directShare] = await db
            .select({ id: cookbookShares.id })
            .from(cookbookShares)
            .where(
              and(
                eq(cookbookShares.shareKind, 'household'),
                eq(cookbookShares.targetHouseholdId, householdId),
                eq(cookbookShares.recipeId, recipeRow.id),
                isNull(cookbookShares.revokedAt),
                activeTime,
              ),
            )
            .limit(1)
          if (directShare) readable = true
        }
        if (!readable) {
          const now = new Date()
          const activeTime = or(isNull(cookbookShares.expiresAt), gt(cookbookShares.expiresAt, now))!
          const [bookShare] = await db
            .select({ id: cookbookShares.id })
            .from(cookbookShares)
            .innerJoin(cookbookRecipes, eq(cookbookRecipes.cookbookId, cookbookShares.cookbookId))
            .where(
              and(
                eq(cookbookShares.shareKind, 'household'),
                eq(cookbookShares.targetHouseholdId, householdId),
                eq(cookbookRecipes.recipeId, recipeRow.id),
                isNull(cookbookShares.revokedAt),
                activeTime,
              ),
            )
            .limit(1)
          if (bookShare) readable = true
        }
        if (!readable) return null

        const ingRows = await db
          .select()
          .from(recipeIngredients)
          .where(eq(recipeIngredients.recipeId, recipeRow.id))
          .orderBy(asc(recipeIngredients.sortOrder))

        return { recipeRow, ingRows }
      },
      () => {
        const memRecipe = dbRuntime.memory.recipes.find((r) => r.id === recipeId)
        if (!memRecipe) return null
        const scope = memRecipe.scope ?? (memRecipe.householdId ? 'household' : 'global')
        if (scope !== 'global' && memRecipe.householdId !== householdId) return null
        const memIngs = dbRuntime.memory.recipeIngredients.get(memRecipe.id) ?? []
        return {
          recipeRow: {
            id: memRecipe.id,
            householdId: memRecipe.householdId,
            scope,
            title: memRecipe.title,
            servings: memRecipe.servings,
          },
          ingRows: memIngs,
        }
      },
    )
  }

  async function upsertBinding(params: {
    householdId: string
    recipeId: string
    recipeIngredientId: string
    productId: string
    preferredStoreId: string | null
    storeListingId: string | null
    bindingSource: HouseholdBindingSource
    confidence: number
    force: boolean
  }): Promise<boolean> {
    return await dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(params.householdId) || !isUuid(params.recipeId) || !isUuid(params.recipeIngredientId) || !isUuid(params.productId)) {
          return false
        }
        // Double-check product is strictly active before binding
        const [prod] = await db
          .select({ id: products.id, status: products.status })
          .from(products)
          .where(eq(products.id, params.productId))
          .limit(1)
        if (!prod || prod.status !== 'active') return false

        const [existing] = await db
          .select({ id: householdRecipeBindings.id, lockedByUser: householdRecipeBindings.lockedByUser })
          .from(householdRecipeBindings)
          .where(
            and(
              eq(householdRecipeBindings.householdId, params.householdId),
              eq(householdRecipeBindings.recipeIngredientId, params.recipeIngredientId),
            ),
          )
          .limit(1)

        if (existing?.lockedByUser && !params.force) {
          return false
        }

        const now = new Date()
        await db
          .insert(householdRecipeBindings)
          .values({
            householdId: params.householdId,
            recipeId: params.recipeId,
            recipeIngredientId: params.recipeIngredientId,
            productId: params.productId,
            preferredStoreId: isUuid(params.preferredStoreId) ? params.preferredStoreId : null,
            storeListingId: isUuid(params.storeListingId) ? params.storeListingId : null,
            bindingSource: params.bindingSource,
            confidence: params.confidence,
            lockedByUser: false,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [householdRecipeBindings.householdId, householdRecipeBindings.recipeIngredientId],
            set: {
              productId: params.productId,
              preferredStoreId: isUuid(params.preferredStoreId) ? params.preferredStoreId : null,
              storeListingId: isUuid(params.storeListingId) ? params.storeListingId : null,
              bindingSource: params.bindingSource,
              confidence: params.confidence,
              ...(params.force ? { lockedByUser: false } : {}),
              updatedAt: now,
            },
          })

        return true
      },
      () => {
        const prod = dbRuntime.memory.products.get(params.productId)
        if (!prod || (prod.status ?? 'active') !== 'active') return false
        const list = dbRuntime.memory.householdRecipeBindings.get(params.recipeId) ?? []
        const existingIdx = list.findIndex(
          (b) => b.householdId === params.householdId && b.recipeIngredientId === params.recipeIngredientId,
        )
        if (existingIdx !== -1 && list[existingIdx]!.lockedByUser && !params.force) {
          return false
        }
        const row = {
          id: existingIdx !== -1 ? list[existingIdx]!.id : randomUUID(),
          householdId: params.householdId,
          recipeId: params.recipeId,
          recipeIngredientId: params.recipeIngredientId,
          productId: params.productId,
          preferredStoreId: params.preferredStoreId,
          storeListingId: params.storeListingId,
          overrideQuantity: existingIdx !== -1 ? list[existingIdx]!.overrideQuantity : null,
          overrideUnit: existingIdx !== -1 ? list[existingIdx]!.overrideUnit : null,
          overrideGrams: existingIdx !== -1 ? list[existingIdx]!.overrideGrams : null,
          substitutionNote: existingIdx !== -1 ? list[existingIdx]!.substitutionNote : null,
          bindingSource: params.bindingSource,
          confidence: params.confidence,
          lockedByUser: false,
        }
        if (existingIdx !== -1) list[existingIdx] = row
        else list.push(row)
        dbRuntime.memory.householdRecipeBindings.set(params.recipeId, list)
        return true
      },
    )
  }

  async function researchSingleIngredient(params: {
    householdId: string
    ingredientName: string
    canonicalKey: string
    approvedStores: ApprovedStore[]
    signal?: AbortSignal
  }): Promise<ResearchedProductCandidate | null> {
    const flightKey = `${params.householdId}:${params.canonicalKey || params.ingredientName.toLowerCase()}`
    const existingFlight = inFlightResearch.get(flightKey)
    if (existingFlight) {
      return await existingFlight
    }

    const runPromise = (async (): Promise<ResearchedProductCandidate | null> => {
      if (deps.researchIngredientFn) {
        return await deps.researchIngredientFn({
          ingredientName: params.ingredientName,
          canonicalKey: params.canonicalKey,
          approvedStores: params.approvedStores,
          signal: params.signal,
        })
      }

      if (!runner) return null
      // Product researcher MUST run under 'site' scope per runner.ts invariant
      const siteReady = await providers.hasReadyChatProvider('site')
      if (!siteReady || params.signal?.aborted) return null

      const storeList = params.approvedStores.map((s) => `${s.name} (${s.chainSlug})`).join(', ')
      const prompt = [
        `Find ONE real, atomic purchasable grocery Product Card for the recipe ingredient: "${params.ingredientName}" (canonical key: ${params.canonicalKey}).`,
        storeList
          ? `Prioritize products carried at these local stores: ${storeList}.`
          : 'Choose a widely available grocery staple product.',
        'Check search_catalog first; if not present or missing store price/package weight, search the web and persist ONE verified atomic product via save_product_card (NEVER create a homemade/assembled product). Include servingsPerContainer, packageWeightGrams, and storeListing when found.',
      ].join('\n')

      const turn = await runner.runTurn({
        agentId: 'product-researcher',
        scope: 'site',
        message: prompt,
        maxSteps: 4,
        sessionOverrides: { effort: 'low' } as never,
        conversationKind: 'background_job',
      })

      if (!turn.ok || turn.productCards.length === 0) return null
      const card = turn.productCards[0]!

      // Verify persisted product is active and check listings for approved store match
      const approvedChainMap = new Map(params.approvedStores.map((s) => [s.chainSlug.toLowerCase(), s]))
      const storeMatch = await dbRuntime.runSafe<{
        productId: string
        name: string
        brand: string | null
        preferredStoreId: string | null
        storeListingId: string | null
        priceCents: number | null
        confidence: number
      } | null>(
        async (db) => {
          if (!isUuid(card.id)) return null
          const [prod] = await db
            .select()
            .from(products)
            .where(and(eq(products.id, card.id), eq(products.status, 'active')))
            .limit(1)
          if (!prod) return null
          const listings = await db
            .select()
            .from(productStoreListings)
            .where(eq(productStoreListings.productId, prod.id))
          const matchedListing = listings.find((l) => approvedChainMap.has(l.chainSlug.toLowerCase())) ?? listings[0]
          const matchedStore = matchedListing
            ? approvedChainMap.get(matchedListing.chainSlug.toLowerCase()) ?? null
            : params.approvedStores[0] ?? null
          return {
            productId: prod.id,
            name: prod.name,
            brand: prod.brand ?? null,
            preferredStoreId: matchedStore?.id ?? null,
            storeListingId: matchedListing?.id ?? null,
            priceCents: matchedListing?.salePriceCents ?? matchedListing?.priceCents ?? null,
            confidence: 0.82,
          }
        },
        () => ({
          productId: card.id,
          name: card.name,
          brand: card.brand,
          preferredStoreId: params.approvedStores[0]?.id ?? null,
          storeListingId: null,
          priceCents: null,
          confidence: 0.8,
        }),
      )

      return storeMatch
    })()

    inFlightResearch.set(flightKey, runPromise)
    try {
      return await runPromise
    } finally {
      inFlightResearch.delete(flightKey)
    }
  }

  /** Step 3: Compute complete household economics + pre-routed missing shopping items. */
  async function computeFinalEconomics(params: {
    recipeId: string
    recipeScope: 'global' | 'household'
    servings: number
    householdId: string
    ingRows: Array<{
      id: string
      canonicalName: string
      canonicalKey: string
      quantity: number | null
      unit: string | null
      grams: number | null
      isOptional: boolean
      isStaple: boolean
      defaultProductId: string | null
      fallbackCalories: number
      fallbackProteinG: number
      fallbackCarbsG: number
      fallbackFatG: number
      fallbackFiberG: number
      fallbackSugarG: number
      fallbackAddedSugarG: number
      fallbackSaturatedFatG: number
      fallbackSodiumMg: number
    }>
    approvedStores: ApprovedStore[]
    defaultRows: HouseholdDefaultInput[]
    pantryEnabled: boolean
    pantryRows: PantryMatchInput[]
  }): Promise<{ economics: RecipeEconomicsSummary; missingShoppingItems: AssignedHaulItem[] }> {
    const loaded = await dbRuntime.runSafe(
      async (db) => {
        const bindingRows = isUuid(params.householdId) && isUuid(params.recipeId)
          ? await db
              .select()
              .from(householdRecipeBindings)
              .where(
                and(
                  eq(householdRecipeBindings.householdId, params.householdId),
                  eq(householdRecipeBindings.recipeId, params.recipeId),
                ),
              )
          : []

        const productIds = new Set<string>()
        for (const b of bindingRows) productIds.add(b.productId)
        for (const i of params.ingRows) {
          if (i.defaultProductId && params.recipeScope === 'household') productIds.add(i.defaultProductId)
        }
        for (const d of params.defaultRows) productIds.add(d.productId)
        for (const p of params.pantryRows) {
          if (p.productId && p.percentRemaining > 0) productIds.add(p.productId)
        }

        const validProductIds = [...productIds].filter(isUuid)
        const productsById = new Map<string, ProductNutritionSource>()
        if (validProductIds.length > 0) {
          const [prodRows, listingRows] = await Promise.all([
            db
              .select()
              .from(products)
              .where(and(eq(products.status, 'active'), sql`${products.id} = ANY(${validProductIds})`)),
            db
              .select()
              .from(productStoreListings)
              .where(sql`${productStoreListings.productId} = ANY(${validProductIds})`),
          ])
          const listingsByProd = new Map<string, ProductStorePriceOption[]>()
          for (const l of listingRows) {
            const arr = listingsByProd.get(l.productId) ?? []
            arr.push({
              id: l.id,
              storeId: l.storeId ?? null,
              chainSlug: l.chainSlug,
              priceCents: l.priceCents ?? null,
              salePriceCents: l.salePriceCents ?? null,
              inStock: l.inStock,
            })
            listingsByProd.set(l.productId, arr)
          }
          for (const p of prodRows) {
            productsById.set(p.id, {
              id: p.id,
              name: p.name,
              brand: p.brand,
              status: p.status,
              servingSizeText: p.servingSizeText,
              servingWeightGrams: p.servingWeightGrams,
              servingsPerContainer: p.servingsPerContainer,
              packageWeightGrams: p.packageWeightGrams,
              calories: p.calories,
              proteinG: p.proteinG,
              carbsG: p.carbsG,
              fatG: p.fatG,
              fiberG: p.fiberG,
              sugarG: p.sugarG,
              addedSugarG: p.addedSugarG,
              saturatedFatG: p.saturatedFatG,
              sodiumMg: p.sodiumMg,
              cholesterolMg: p.cholesterolMg,
              listings: listingsByProd.get(p.id) ?? [],
            })
          }
        }

        const bindings: HouseholdBindingInput[] = bindingRows.map((b) => ({
          recipeIngredientId: b.recipeIngredientId,
          productId: b.productId,
          preferredStoreId: b.preferredStoreId,
          storeListingId: b.storeListingId,
          overrideQuantity: b.overrideQuantity,
          overrideUnit: b.overrideUnit,
          overrideGrams: b.overrideGrams,
          substitutionNote: b.substitutionNote,
          bindingSource: b.bindingSource,
          lockedByUser: b.lockedByUser,
        }))

        return { bindings, productsById }
      },
      () => {
        const memBindings = (dbRuntime.memory.householdRecipeBindings.get(params.recipeId) ?? []).filter(
          (b) => b.householdId === params.householdId,
        )
        const productsById = new Map<string, ProductNutritionSource>()
        for (const [id, p] of dbRuntime.memory.products) {
          if ((p.status ?? 'active') !== 'active') continue
          productsById.set(id, {
            id: p.id,
            name: p.name,
            brand: p.brand,
            status: p.status ?? 'active',
            servingSizeText: p.servingSizeText,
            servingWeightGrams: p.servingWeightGrams,
            servingsPerContainer: p.servingsPerContainer,
            packageWeightGrams: p.packageWeightGrams,
            calories: p.calories,
            proteinG: p.proteinG,
            carbsG: p.carbsG,
            fatG: p.fatG,
            fiberG: p.fiberG,
            sugarG: p.sugarG,
            addedSugarG: p.addedSugarG,
            saturatedFatG: p.saturatedFatG,
            sodiumMg: p.sodiumMg,
            cholesterolMg: p.cholesterolMg,
            listings: (p.listings ?? []).map((l) => ({
              storeId: l.storeId ?? null,
              chainSlug: l.chainSlug,
              priceCents: l.priceCents ?? null,
              salePriceCents: l.salePriceCents ?? null,
            })),
          })
        }
        return {
          bindings: memBindings.map((b) => ({
            recipeIngredientId: b.recipeIngredientId,
            productId: b.productId,
            preferredStoreId: b.preferredStoreId,
            storeListingId: b.storeListingId,
            overrideQuantity: b.overrideQuantity,
            overrideUnit: b.overrideUnit,
            overrideGrams: b.overrideGrams,
            substitutionNote: b.substitutionNote,
            bindingSource: b.bindingSource,
            lockedByUser: b.lockedByUser,
          })),
          productsById,
        }
      },
    )

    const slots: RecipeIngredientSlot[] = params.ingRows.map((i) => ({
      id: i.id,
      canonicalName: i.canonicalName,
      canonicalKey: i.canonicalKey,
      quantity: i.quantity,
      unit: i.unit,
      grams: i.grams,
      isOptional: i.isOptional,
      isStaple: i.isStaple,
      defaultProductId: params.recipeScope === 'global' ? null : i.defaultProductId,
      fallbackCalories: i.fallbackCalories,
      fallbackProteinG: i.fallbackProteinG,
      fallbackCarbsG: i.fallbackCarbsG,
      fallbackFatG: i.fallbackFatG,
      fallbackFiberG: i.fallbackFiberG,
      fallbackSugarG: i.fallbackSugarG,
      fallbackAddedSugarG: i.fallbackAddedSugarG,
      fallbackSaturatedFatG: i.fallbackSaturatedFatG,
      fallbackSodiumMg: i.fallbackSodiumMg,
    }))

    const resolvedIngredients = resolveRecipeIngredientsForHousehold({
      recipeScope: params.recipeScope,
      ingredients: slots,
      productsById: loaded.productsById,
      bindings: loaded.bindings,
      pantryItems: params.pantryEnabled ? params.pantryRows : undefined,
      householdDefaults: params.defaultRows,
    })

    const economics = computeRecipeEconomics({
      servings: params.servings,
      resolvedIngredients,
      pantryEnabled: params.pantryEnabled,
    })

    // Build pre-routed missingShoppingItems[] via @meal-plan/stores
    const missingCandidates: ShoppingCandidateItem[] = resolvedIngredients
      .filter((ing) => !ing.isStaple && !ing.isOptional && !(params.pantryEnabled && ing.inPantry))
      .map((ing) => {
        const prod = ing.productId ? loaded.productsById.get(ing.productId) : undefined
        const validListings = (prod?.listings ?? [])
          .filter(
            (l) =>
              (typeof l.priceCents === 'number' && l.priceCents > 0) ||
              (typeof l.salePriceCents === 'number' && l.salePriceCents > 0),
          )
          .map((l) => ({
            storeId: l.storeId ?? null,
            chainSlug: l.chainSlug,
            priceCents: l.priceCents ?? l.salePriceCents ?? 0,
            salePriceCents: l.salePriceCents ?? null,
          }))
        return {
          id: ing.ingredientId,
          name: ing.productName
            ? [ing.productBrand, ing.productName].filter(Boolean).join(' ')
            : ing.canonicalName,
          quantity: 1,
          listings: validListings,
        }
      })

    const missingShoppingItems =
      params.approvedStores.length > 0 && missingCandidates.length > 0
        ? splitShoppingHaulByApprovedStores(missingCandidates, params.approvedStores)
        : []

    // Update estimatedCostPerServingCents ONLY on household-owned recipes (never pollute Global rows!)
    if (
      params.recipeScope === 'household' &&
      economics.estimatedLocalCostPerServingCents !== null &&
      isUuid(params.recipeId)
    ) {
      await dbRuntime.runSafe(
        async (db) => {
          await db
            .update(recipes)
            .set({
              estimatedCostPerServingCents: economics.estimatedLocalCostPerServingCents,
              updatedAt: new Date(),
            })
            .where(and(eq(recipes.id, params.recipeId), eq(recipes.householdId, params.householdId)))
        },
        () => undefined,
      )
    }

    return { economics, missingShoppingItems }
  }

  async function matchRecipe(req: StoreMatchRequest): Promise<StoreMatchResult | StoreMatchError> {
    const startedAt = Date.now()
    const force = Boolean(req.force)
    const allowResearch = req.allowResearch !== false
    const maxResearchItems = Math.max(0, Math.min(MAX_RESEARCH_CAP, req.maxResearchItems ?? MAX_RESEARCH_CAP))
    const streamDeadlineMs = Math.max(1_000, req.streamDeadlineMs ?? DEFAULT_STREAM_DEADLINE_MS)

    const emit = (ev: StoreMatchStreamEvent) => {
      if (!req.signal?.aborted) req.onEvent?.(ev)
    }

    const loaded = await loadReadableRecipe(req.recipeId, req.householdId)
    if (!loaded) {
      return { ok: false, status: 404, error: 'Recipe not found' }
    }

    const { recipeRow, ingRows } = loaded
    const recipeScope: 'global' | 'household' =
      recipeRow.scope === 'global' || recipeRow.householdId === null ? 'global' : 'household'

    // Create/dedupe ai_jobs tracker
    let job: AiJobRecord | null = null
    if (jobs) {
      try {
        job = await jobs.createAiJob({
          householdId: req.householdId,
          memberId: req.memberId ?? null,
          jobType: 'match_recipe_stores',
          title: `Matching local store products: ${recipeRow.title.slice(0, 70)}`,
          status: 'running',
          payload: { recipeId: recipeRow.id, force, allowResearch },
          entityType: 'recipe',
          entityId: recipeRow.id,
          dedupeByEntity: true,
        })
        emit({ type: 'job', job: serializeJobQuick(job) })
      } catch {
        job = null
      }
    }
    const jobId = job?.id ?? null

    const pushJobStep = async (label: string, progressPct: number, detail?: string) => {
      if (!jobs || !jobId) return
      const updated = await jobs.appendJobStep(jobId, { label, progressPct, detail }).catch(() => null)
      if (updated) emit({ type: 'job', job: serializeJobQuick(updated) })
    }

    // =========================================================================
    // STEP 1 (<200ms): Fast Local Match (Defaults -> Active Catalog)
    // =========================================================================
    emit({
      type: 'step',
      step: 1,
      totalSteps: 3,
      stage: 'local_match',
      label: 'Matching against staples & local store catalog',
      status: 'running',
    })

    const hhData = await dbRuntime.runSafe(
      async (db) => {
        const [hhRows, storeRows, existingBindings, defaultRows] = await Promise.all([
          isUuid(req.householdId)
            ? db
                .select({ pantryEnabled: households.pantryEnabled })
                .from(households)
                .where(eq(households.id, req.householdId))
                .limit(1)
            : Promise.resolve([]),
          db
            .select()
            .from(localStores)
            .where(and(eq(localStores.householdId, req.householdId), eq(localStores.approved, true))),
          db
            .select()
            .from(householdRecipeBindings)
            .where(
              and(
                eq(householdRecipeBindings.householdId, req.householdId),
                eq(householdRecipeBindings.recipeId, recipeRow.id),
              ),
            ),
          db
            .select()
            .from(householdIngredientDefaults)
            .where(eq(householdIngredientDefaults.householdId, req.householdId)),
        ])

        const pantryEnabled = Boolean(hhRows[0]?.pantryEnabled)
        const pantryRows: PantryMatchInput[] = pantryEnabled
          ? await db
              .select({
                id: pantryItems.id,
                productId: pantryItems.productId,
                canonicalKey: pantryItems.canonicalKey,
                name: pantryItems.name,
                percentRemaining: pantryItems.percentRemaining,
              })
              .from(pantryItems)
              .where(eq(pantryItems.householdId, req.householdId))
          : []

        const approvedStores: ApprovedStore[] = storeRows.map((s) => ({
          id: s.id,
          name: s.name,
          chainSlug: s.chainSlug.toLowerCase(),
          storeRole: s.storeRole,
          distanceMiles: s.distanceMiles,
        }))

        const canonicalKeys = [...new Set(ingRows.map((i) => i.canonicalKey).filter(Boolean))]
        const knownProdIds = new Set<string>()
        for (const b of existingBindings) knownProdIds.add(b.productId)
        for (const d of defaultRows) knownProdIds.add(d.productId)
        for (const p of pantryRows) if (p.productId && p.percentRemaining > 0) knownProdIds.add(p.productId)

        const catalogConds = [
          eq(products.status, 'active'),
          or(isNull(products.householdId), eq(products.householdId, req.householdId))!,
        ]

        const matchConds = []
        if (knownProdIds.size > 0) {
          const validIds = [...knownProdIds].filter(isUuid)
          if (validIds.length > 0) matchConds.push(sql`${products.id} = ANY(${validIds})`)
        }
        if (canonicalKeys.length > 0) {
          matchConds.push(sql`${products.canonicalKey} = ANY(${canonicalKeys})`)
        }
        for (const ing of ingRows.slice(0, 20)) {
          if (ing.canonicalName.trim().length >= 3) {
            matchConds.push(ilike(products.name, `%${ing.canonicalName.trim()}%`))
          }
        }

        const candidateProducts =
          matchConds.length > 0
            ? await db
                .select()
                .from(products)
                .where(and(...catalogConds, or(...matchConds)))
                .limit(200)
            : []

        const prodIds = candidateProducts.map((p) => p.id)
        const listingRows =
          prodIds.length > 0
            ? await db
                .select()
                .from(productStoreListings)
                .where(sql`${productStoreListings.productId} = ANY(${prodIds})`)
            : []

        return { approvedStores, existingBindings, defaultRows, pantryEnabled, pantryRows, candidateProducts, listingRows }
      },
      () => {
        const pantryEnabled = Boolean(dbRuntime.memory.householdPantryEnabled.get(req.householdId))
        const pantryRows: PantryMatchInput[] = pantryEnabled
          ? dbRuntime.memory.pantryItems
              .filter((p) => p.householdId === req.householdId)
              .map((p) => ({
                id: p.id,
                productId: p.productId ?? null,
                canonicalKey: p.canonicalKey ?? null,
                name: p.name,
                percentRemaining: p.percentRemaining,
              }))
          : []
        const approvedStores: ApprovedStore[] = dbRuntime.memory.localStores
          .filter((s) => s.approved && s.householdId === req.householdId)
          .map((s) => ({
            id: s.id,
            name: s.name,
            chainSlug: s.chainSlug.toLowerCase(),
            storeRole: s.storeRole,
            distanceMiles: s.distanceMiles,
          }))
        const existingBindings = (dbRuntime.memory.householdRecipeBindings.get(recipeRow.id) ?? []).filter(
          (b) => b.householdId === req.householdId,
        )
        const candidateProducts = [...dbRuntime.memory.products.values()].filter(
          (p) =>
            (p.status ?? 'active') === 'active' &&
            (p.householdId === null || p.householdId === req.householdId),
        )
        const listingRows = candidateProducts.flatMap((p) =>
          (p.listings ?? []).map((l, idx) => ({
            id: `mem-listing-${p.id}-${idx}`,
            productId: p.id,
            storeId: l.storeId ?? null,
            chainSlug: l.chainSlug.toLowerCase(),
            priceCents: l.priceCents ?? null,
            salePriceCents: l.salePriceCents ?? null,
            inStock: true,
          })),
        )
        return {
          approvedStores,
          existingBindings,
          defaultRows: [] as Array<{ canonicalKey: string; productId: string; preferredStoreId: string | null }>,
          pantryEnabled,
          pantryRows,
          candidateProducts,
          listingRows,
        }
      },
    )

    const approvedStoreById = new Map(hhData.approvedStores.map((s) => [s.id, s]))
    const approvedStoreByChain = new Map(hhData.approvedStores.map((s) => [s.chainSlug.toLowerCase(), s]))
    const activeProductById = new Map(
      hhData.candidateProducts
        .filter((p) => (p.status ?? 'active') === 'active')
        .map((p) => [p.id, p]),
    )
    const listingsByProductId = new Map<string, typeof hhData.listingRows>()
    for (const l of hhData.listingRows) {
      const arr = listingsByProductId.get(l.productId) ?? []
      arr.push(l)
      listingsByProductId.set(l.productId, arr)
    }

    const pickApprovedListing = (productId: string) => {
      const list = listingsByProductId.get(productId) ?? []
      let bestListing: (typeof list)[number] | null = null
      let bestStore: ApprovedStore | null = null
      let bestPrice = Infinity

      for (const l of list) {
        const store =
          (l.storeId ? approvedStoreById.get(l.storeId) : undefined) ??
          approvedStoreByChain.get(l.chainSlug.toLowerCase())
        if (!store) continue
        const effPrice = l.salePriceCents ?? l.priceCents ?? Infinity
        if (!bestListing || effPrice < bestPrice) {
          bestListing = l
          bestStore = store
          bestPrice = effPrice
        }
      }
      return { listing: bestListing, store: bestStore }
    }

    const existingByIngId = new Map(hhData.existingBindings.map((b) => [b.recipeIngredientId, b]))
    const defaultByKey = new Map(
      hhData.defaultRows.map((d) => [d.canonicalKey.trim().toLowerCase(), d]),
    )
    const pantryByProductId = new Map<string, PantryMatchInput>()
    const pantryByKey = new Map<string, PantryMatchInput>()
    if (hhData.pantryEnabled) {
      for (const p of hhData.pantryRows) {
        if (p.percentRemaining <= 0) continue
        if (p.productId && !pantryByProductId.has(p.productId)) {
          pantryByProductId.set(p.productId, p)
        }
        const key = p.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(p.name)
        if (key && !pantryByKey.has(key)) pantryByKey.set(key, p)
      }
    }

    const isInPantry = (productId: string | null | undefined, canonicalKey: string): boolean => {
      if (!hhData.pantryEnabled) return false
      if (productId && pantryByProductId.has(productId)) return true
      if (canonicalKey && pantryByKey.has(canonicalKey)) return true
      return false
    }

    const itemsByIngId = new Map<string, MatchedIngredientItemResult>()
    const unmatchedForStep2: Array<(typeof ingRows)[number]> = []
    let step1MatchedCount = 0

    for (const ing of ingRows) {
      const canonicalKey =
        ing.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(ing.canonicalName)

      if (isSkippableStapleSlot({ canonicalName: ing.canonicalName, canonicalKey, unit: ing.unit, isStaple: ing.isStaple })) {
        const item: MatchedIngredientItemResult = {
          recipeIngredientId: ing.id,
          canonicalName: ing.canonicalName,
          canonicalKey,
          status: 'skipped_staple',
          bindingSource: null,
          productId: null,
          productName: null,
          productBrand: null,
          preferredStoreId: null,
          preferredStoreName: null,
          storeListingId: null,
          priceCents: null,
          confidence: null,
          lockedByUser: false,
          inPantry: false,
        }
        itemsByIngId.set(ing.id, item)
        emit({ type: 'item', item })
        continue
      }

      const existing = existingByIngId.get(ing.id)
      // Respect user lock strictly unless force = true!
      if (existing && existing.lockedByUser && !force) {
        const prod = activeProductById.get(existing.productId)
        const store = existing.preferredStoreId ? approvedStoreById.get(existing.preferredStoreId) : null
        const item: MatchedIngredientItemResult = {
          recipeIngredientId: ing.id,
          canonicalName: ing.canonicalName,
          canonicalKey,
          status: 'locked',
          bindingSource: existing.bindingSource,
          productId: existing.productId,
          productName: prod?.name ?? null,
          productBrand: prod?.brand ?? null,
          preferredStoreId: existing.preferredStoreId ?? null,
          preferredStoreName: store?.name ?? null,
          storeListingId: existing.storeListingId ?? null,
          priceCents: null,
          confidence: existing.confidence ?? 1,
          lockedByUser: true,
          inPantry: isInPantry(existing.productId, canonicalKey),
        }
        itemsByIngId.set(ing.id, item)
        step1MatchedCount++
        emit({ type: 'item', item })
        continue
      }

      // Preserve existing active binding when not forced
      if (existing && !force) {
        const prod = activeProductById.get(existing.productId)
        if (prod) {
          const picked = pickApprovedListing(prod.id)
          const store =
            (existing.preferredStoreId ? approvedStoreById.get(existing.preferredStoreId) : null) ??
            picked.store
          const item: MatchedIngredientItemResult = {
            recipeIngredientId: ing.id,
            canonicalName: ing.canonicalName,
            canonicalKey,
            status: 'matched',
            bindingSource: existing.bindingSource,
            productId: prod.id,
            productName: prod.name,
            productBrand: prod.brand ?? null,
            preferredStoreId: store?.id ?? null,
            preferredStoreName: store?.name ?? null,
            storeListingId: existing.storeListingId ?? picked.listing?.id ?? null,
            priceCents: picked.listing?.salePriceCents ?? picked.listing?.priceCents ?? null,
            confidence: existing.confidence ?? 0.9,
            lockedByUser: false,
            inPantry: isInPantry(prod.id, canonicalKey),
          }
          itemsByIngId.set(ing.id, item)
          step1MatchedCount++
          emit({ type: 'item', item })
          continue
        }
      }

      // Priority 0 (when Digital Pantry enabled): in-stock pantry item with active product
      let chosenProd: (typeof hhData.candidateProducts)[number] | null = null
      let chosenSource: HouseholdBindingSource = 'catalog_auto'
      let chosenConfidence = 0.78
      let chosenStore: ApprovedStore | null = null
      let chosenListingId: string | null = null
      let chosenPriceCents: number | null = null

      const pantryHit = hhData.pantryEnabled && canonicalKey ? pantryByKey.get(canonicalKey) : undefined
      if (pantryHit?.productId) {
        const prod = activeProductById.get(pantryHit.productId)
        if (prod) {
          chosenProd = prod
          chosenSource = 'pantry_auto'
          chosenConfidence = 0.95
          const picked = pickApprovedListing(prod.id)
          chosenStore = picked.store
          chosenListingId = picked.listing?.id ?? null
          chosenPriceCents = picked.listing?.salePriceCents ?? picked.listing?.priceCents ?? null
        }
      }

      // Priority 1: household_ingredient_defaults
      if (!chosenProd && canonicalKey) {
        const def = defaultByKey.get(canonicalKey)
        if (def) {
          const prod = activeProductById.get(def.productId)
          if (prod) {
            chosenProd = prod
            chosenSource = 'prior_binding'
            chosenConfidence = 0.92
            const picked = pickApprovedListing(prod.id)
            const prefStore = def.preferredStoreId
              ? approvedStoreById.get(def.preferredStoreId)
              : undefined
            chosenStore = prefStore ?? picked.store
            chosenListingId = picked.listing?.id ?? null
            chosenPriceCents = picked.listing?.salePriceCents ?? picked.listing?.priceCents ?? null
          }
        }
      }

      // Priority 2: Active catalog match (prefer approved store listing + exact canonicalKey)
      if (!chosenProd) {
        let bestScore = 0
        for (const prod of activeProductById.values()) {
          const prodKey =
            prod.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(prod.name)
          const keyExact = canonicalKey && prodKey === canonicalKey
          const nameIncludes =
            ing.canonicalName.trim().length >= 3 &&
            prod.name.toLowerCase().includes(ing.canonicalName.trim().toLowerCase())
          if (!keyExact && !nameIncludes) continue

          const picked = pickApprovedListing(prod.id)
          let score = keyExact ? 0.85 : 0.65
          if (picked.store) score += 0.12
          if (picked.listing && (picked.listing.salePriceCents ?? picked.listing.priceCents)) score += 0.05
          if (prod.verified) score += 0.03

          if (score > bestScore) {
            bestScore = score
            chosenProd = prod
            chosenSource = 'catalog_auto'
            chosenConfidence = Math.min(0.95, Math.round(score * 100) / 100)
            chosenStore = picked.store
            chosenListingId = picked.listing?.id ?? null
            chosenPriceCents = picked.listing?.salePriceCents ?? picked.listing?.priceCents ?? null
          }
        }
      }

      if (chosenProd) {
        await upsertBinding({
          householdId: req.householdId,
          recipeId: recipeRow.id,
          recipeIngredientId: ing.id,
          productId: chosenProd.id,
          preferredStoreId: chosenStore?.id ?? null,
          storeListingId: chosenListingId,
          bindingSource: chosenSource,
          confidence: chosenConfidence,
          force,
        })
        const item: MatchedIngredientItemResult = {
          recipeIngredientId: ing.id,
          canonicalName: ing.canonicalName,
          canonicalKey,
          status: 'matched',
          bindingSource: chosenSource,
          productId: chosenProd.id,
          productName: chosenProd.name,
          productBrand: chosenProd.brand ?? null,
          preferredStoreId: chosenStore?.id ?? null,
          preferredStoreName: chosenStore?.name ?? null,
          storeListingId: chosenListingId,
          priceCents: chosenPriceCents,
          confidence: chosenConfidence,
          lockedByUser: false,
          inPantry: isInPantry(chosenProd.id, canonicalKey),
        }
        itemsByIngId.set(ing.id, item)
        step1MatchedCount++
        emit({ type: 'item', item })
      } else {
        const item: MatchedIngredientItemResult = {
          recipeIngredientId: ing.id,
          canonicalName: ing.canonicalName,
          canonicalKey,
          status: 'unmatched',
          bindingSource: null,
          productId: null,
          productName: null,
          productBrand: null,
          preferredStoreId: null,
          preferredStoreName: null,
          storeListingId: null,
          priceCents: null,
          confidence: null,
          lockedByUser: false,
          inPantry: isInPantry(null, canonicalKey),
        }
        itemsByIngId.set(ing.id, item)
        unmatchedForStep2.push(ing)
      }
    }

    emit({
      type: 'step',
      step: 1,
      totalSteps: 3,
      stage: 'local_match',
      label: `Matched ${step1MatchedCount} ingredients locally`,
      status: 'done',
      detail: `${unmatchedForStep2.length} remaining for local store research`,
    })
    await pushJobStep(
      `Local catalog matched ${step1MatchedCount} ingredients`,
      35,
      `${unmatchedForStep2.length} need research`,
    )

    // =========================================================================
    // STEP 2: Bounded-Parallel Product Researcher Fan-Out + 145s Handoff
    // =========================================================================
    const toResearch = allowResearch ? unmatchedForStep2.slice(0, maxResearchItems) : []
    let step2ResearchedCount = 0
    let handedOffToBackground = false
    let remainingResearchCount = 0

    const runResearchBatch = async (
      queue: Array<(typeof ingRows)[number]>,
      isDetachedBackground: boolean,
    ) => {
      let cursor = 0
      const worker = async () => {
        while (cursor < queue.length) {
          if (!isDetachedBackground && req.signal?.aborted) break
          if (jobs && jobId && (await jobs.isCanceled(jobId).catch(() => false))) break
          if (!isDetachedBackground && Date.now() - startedAt >= streamDeadlineMs) {
            // Stream deadline reached — trigger clean background handoff!
            break
          }

          const idx = cursor++
          const ing = queue[idx]!
          const canonicalKey =
            ing.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(ing.canonicalName)

          if (!isDetachedBackground) {
            emit({
              type: 'activity',
              stage: 'research',
              message: `Researching local SKU for "${ing.canonicalName}"...`,
            })
          }

          const candidate = await researchSingleIngredient({
            householdId: req.householdId,
            ingredientName: ing.canonicalName,
            canonicalKey,
            approvedStores: hhData.approvedStores,
            signal: isDetachedBackground ? undefined : req.signal,
          }).catch(() => null)

          if (candidate) {
            const saved = await upsertBinding({
              householdId: req.householdId,
              recipeId: recipeRow.id,
              recipeIngredientId: ing.id,
              productId: candidate.productId,
              preferredStoreId: candidate.preferredStoreId,
              storeListingId: candidate.storeListingId,
              bindingSource: 'ai_researched',
              confidence: candidate.confidence,
              force,
            })
            if (saved) {
              step2ResearchedCount++
              const store = candidate.preferredStoreId
                ? approvedStoreById.get(candidate.preferredStoreId) ?? null
                : null
              const updatedItem: MatchedIngredientItemResult = {
                recipeIngredientId: ing.id,
                canonicalName: ing.canonicalName,
                canonicalKey,
                status: 'matched',
                bindingSource: 'ai_researched',
                productId: candidate.productId,
                productName: candidate.name,
                productBrand: candidate.brand,
                preferredStoreId: store?.id ?? candidate.preferredStoreId,
                preferredStoreName: store?.name ?? null,
                storeListingId: candidate.storeListingId,
                priceCents: candidate.priceCents,
                confidence: candidate.confidence,
                lockedByUser: false,
                inPantry: isInPantry(candidate.productId, canonicalKey),
              }
              itemsByIngId.set(ing.id, updatedItem)
              if (!isDetachedBackground) {
                emit({ type: 'item', item: updatedItem })
              }
            }
          }

          const pct = Math.min(90, 40 + Math.round(((idx + 1) / Math.max(1, queue.length)) * 50))
          await pushJobStep(
            `Researched ${Math.min(idx + 1, queue.length)}/${queue.length} ingredients`,
            pct,
            ing.canonicalName,
          )
        }
      }

      const workers = Math.min(RESEARCH_CONCURRENCY, Math.max(1, queue.length))
      await Promise.all(Array.from({ length: workers }, () => worker()))
      return cursor
    }

    const defaultMatchInputs: HouseholdDefaultInput[] = hhData.defaultRows.map((d) => ({
      canonicalKey: d.canonicalKey,
      productId: d.productId,
      preferredStoreId: d.preferredStoreId ?? null,
    }))

    if (toResearch.length > 0 && req.backgroundStep2) {
      // Tool/async path: return Step 1 (<200ms) immediately and finish Step 2 in background ai_jobs
      handedOffToBackground = true
      remainingResearchCount = toResearch.length
      emit({
        type: 'handoff',
        jobId,
        recipeId: recipeRow.id,
        matchedSoFar: step1MatchedCount,
        remainingCount: toResearch.length,
        message: `Matched ${step1MatchedCount} locally; researching ${toResearch.length} remaining items in background.`,
      })

      void (async () => {
        try {
          await runResearchBatch(toResearch, true)
          const finalEcon = await computeFinalEconomics({
            recipeId: recipeRow.id,
            recipeScope,
            servings: recipeRow.servings,
            householdId: req.householdId,
            ingRows,
            approvedStores: hhData.approvedStores,
            defaultRows: defaultMatchInputs,
            pantryEnabled: hhData.pantryEnabled,
            pantryRows: hhData.pantryRows,
          })
          if (jobs && jobId) {
            await jobs.completeAiJob(jobId, {
              summary: `Matched ${step1MatchedCount + step2ResearchedCount}/${ingRows.length} ingredients to local stores.`,
              finalStep: 'Local store matching complete',
              result: {
                recipeId: recipeRow.id,
                matchedCount: step1MatchedCount + step2ResearchedCount,
                estimatedLocalCostPerServingCents: finalEcon.economics.estimatedLocalCostPerServingCents,
              },
              entityType: 'recipe',
              entityId: recipeRow.id,
            })
          }
        } catch (err) {
          if (jobs && jobId) {
            await jobs.failAiJob(jobId, err instanceof Error ? err.message : 'Background store match failed')
          }
        }
      })()
    } else if (toResearch.length > 0) {
      emit({
        type: 'step',
        step: 2,
        totalSteps: 3,
        stage: 'research',
        label: `Researching ${toResearch.length} unmatched ingredient${toResearch.length === 1 ? '' : 's'} at local stores`,
        status: 'running',
      })

      const processedCount = await runResearchBatch(toResearch, false)
      const leftover = toResearch.slice(processedCount)

      if (leftover.length > 0 && !req.signal?.aborted) {
        // 145s stream ceiling hit — emit handoff and continue remaining items cleanly in background!
        handedOffToBackground = true
        remainingResearchCount = leftover.length
        emit({
          type: 'handoff',
          jobId,
          recipeId: recipeRow.id,
          matchedSoFar: step1MatchedCount + step2ResearchedCount,
          remainingCount: leftover.length,
          message: `Stream handoff at 145s: continuing ${leftover.length} remaining ingredient${leftover.length === 1 ? '' : 's'} in AI Jobs.`,
        })

        void (async () => {
          try {
            await runResearchBatch(leftover, true)
            const finalEcon = await computeFinalEconomics({
              recipeId: recipeRow.id,
              recipeScope,
              servings: recipeRow.servings,
              householdId: req.householdId,
              ingRows,
              approvedStores: hhData.approvedStores,
              defaultRows: defaultMatchInputs,
              pantryEnabled: hhData.pantryEnabled,
              pantryRows: hhData.pantryRows,
            })
            if (jobs && jobId) {
              await jobs.completeAiJob(jobId, {
                summary: `Matched ${step1MatchedCount + step2ResearchedCount} ingredients to local stores.`,
                finalStep: 'Background store matching finished',
                result: {
                  recipeId: recipeRow.id,
                  matchedCount: step1MatchedCount + step2ResearchedCount,
                  estimatedLocalCostPerServingCents: finalEcon.economics.estimatedLocalCostPerServingCents,
                },
                entityType: 'recipe',
                entityId: recipeRow.id,
              })
            }
          } catch (err) {
            if (jobs && jobId) {
              await jobs.failAiJob(jobId, err instanceof Error ? err.message : 'Background handoff failed')
            }
          }
        })()
      }

      emit({
        type: 'step',
        step: 2,
        totalSteps: 3,
        stage: 'research',
        label: handedOffToBackground
          ? `Handed off ${remainingResearchCount} remaining items to background AI Jobs`
          : `Researched ${step2ResearchedCount} ingredient${step2ResearchedCount === 1 ? '' : 's'} via Product Researcher`,
        status: 'done',
      })
    } else {
      emit({
        type: 'step',
        step: 2,
        totalSteps: 3,
        stage: 'research',
        label: 'All non-staple ingredients resolved locally',
        status: 'done',
      })
    }

    // =========================================================================
    // STEP 3: Exact Macros, Honest Amortized Cost & Pre-Routed Shopping Items
    // =========================================================================
    emit({
      type: 'step',
      step: 3,
      totalSteps: 3,
      stage: 'rollup',
      label: 'Computing local macros, amortized cost & shopping list routing',
      status: 'running',
    })

    const { economics, missingShoppingItems } = await computeFinalEconomics({
      recipeId: recipeRow.id,
      recipeScope,
      servings: recipeRow.servings,
      householdId: req.householdId,
      ingRows,
      approvedStores: hhData.approvedStores,
      defaultRows: defaultMatchInputs,
      pantryEnabled: hhData.pantryEnabled,
      pantryRows: hhData.pantryRows,
    })

    const orderedItems = ingRows
      .map((i) => itemsByIngId.get(i.id))
      .filter((x): x is MatchedIngredientItemResult => Boolean(x))
    const unmatchedCount = orderedItems.filter((i) => i.status === 'unmatched').length

    const result: StoreMatchResult = {
      ok: true,
      recipeId: recipeRow.id,
      recipeTitle: recipeRow.title,
      householdId: req.householdId,
      jobId,
      handedOffToBackground,
      remainingResearchCount,
      step1MatchedCount,
      step2ResearchedCount,
      unmatchedCount,
      items: orderedItems,
      economics,
      missingShoppingItems,
      approvedStoresCount: hhData.approvedStores.length,
      elapsedMs: Date.now() - startedAt,
    }

    emit({
      type: 'step',
      step: 3,
      totalSteps: 3,
      stage: 'rollup',
      label: 'Local store economics & shopping plan ready',
      status: 'done',
    })

    if (jobs && jobId && !handedOffToBackground) {
      const doneJob = await jobs
        .completeAiJob(jobId, {
          summary: `Matched ${step1MatchedCount + step2ResearchedCount} ingredients (${economics.costCoverage.pricedCount}/${economics.costCoverage.totalNonStapleCount} priced).`,
          finalStep: 'Local store match complete',
          result: {
            recipeId: recipeRow.id,
            matchedCount: step1MatchedCount + step2ResearchedCount,
            unmatchedCount,
            estimatedLocalCostPerServingCents: economics.estimatedLocalCostPerServingCents,
          },
          entityType: 'recipe',
          entityId: recipeRow.id,
        })
        .catch(() => null)
      if (doneJob) emit({ type: 'job', job: serializeJobQuick(doneJob) })
    }

    emit({ type: 'done', result })
    return result
  }

  return { matchRecipe }
}
