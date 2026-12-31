import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gt, ilike, inArray, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { SecretScope } from '@meal-plan/ai/secrets'
import {
  MEILI_INDEXES,
  foodLogItems,
  foodLogs,
  householdIngredientDefaults,
  householdMembers,
  households,
  pantryItems,
  productStoreListings,
  products,
  type FoodLogEntryKind,
  type FoodLogItemMatchConfidence,
  type MealPlanDb,
} from '@meal-plan/db'
import {
  OfficialLabelNoticeSchema,
  ProductKindSchema,
  UserMacroLocksSchema,
  analyzeIngredients,
  assertAtomicProductCandidate,
  constraintsToUserMacroLocks,
  extractUserStatedConstraints,
  heuristicDecomposeCapture,
  multiplyServingMacros,
  normalizeCanonicalIngredientKey,
  proteinPer100Kcal,
  reconcileComponentMacros,
  recomputeFoodLogRollup,
  resolveProductServingMultiplier,
  type OfficialLabelNotice,
  type ProductKind,
  type UserMacroLocks,
} from '@meal-plan/domain'
import {
  isUuid,
  type AgentDbRuntime,
  type StoredFoodLogItemRecord,
  type StoredFoodLogRecord,
  type StoredProductRecord,
} from './db'
import {
  formatClock12hInTimeZone,
  formatDateInTimeZone,
  formatIsoInTimeZone,
  getHourInTimeZone,
  getZonedParts,
  zonedWallTimeToUtcDate,
} from './timezone'
import type { LoggedItemSummary, ProductCardSummary, RegisteredTool, ToolExecutionContext } from './tools/types'
import { getAppWideMemoryStore, isPediatricMember, type StoredHouseholdMemberRecord } from './tools-app-wide'

/* ============================================================================
 * Shared Enqueue Hook (wired by solidifier.ts / app.ts with zero circular init)
 * ============================================================================ */

export type SolidifyEnqueuer = (
  logId: string,
  scope?: SecretScope,
  options?: { forceReset?: boolean },
) => void

let registeredSolidifyEnqueuer: SolidifyEnqueuer | null = null

export function setSolidifyEnqueuer(fn: SolidifyEnqueuer | null): void {
  registeredSolidifyEnqueuer = fn
}

export function getSolidifyEnqueuer(): SolidifyEnqueuer | null {
  return registeredSolidifyEnqueuer
}

/* ============================================================================
 * Shared Helpers & Schemas
 * ============================================================================ */

const round1 = (v: number) => Math.round(v * 10) / 10
const round2 = (v: number) => Math.round(v * 100) / 100
const safeNum = (v: number | null | undefined) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0

function formatProductDisplayName(brand: string | null | undefined, name: string): string {
  const cleanName = name.trim()
  const cleanBrand = brand?.trim()
  if (!cleanBrand) return cleanName
  if (cleanName.toLowerCase().startsWith(cleanBrand.toLowerCase())) return cleanName
  return `${cleanBrand} ${cleanName}`
}

function todayIsoDate(timeZone?: string): string {
  return formatDateInTimeZone(new Date(), timeZone)
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

export interface SolidifiedComponentInput {
  id?: string
  productId?: string | null
  recipeIngredientId?: string | null
  name: string
  canonicalKey?: string | null
  rawText?: string | null
  quantity: number
  unit?: string | null
  servings: number
  grams: number | null
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG?: number
  addedSugarG: number
  saturatedFatG?: number
  sodiumMg: number
  cholesterolMg?: number
  enrichmentStatus: 'verified' | 'queued' | 'researching' | 'needs_confirm' | 'estimated'
  matchConfidence: FoodLogItemMatchConfidence
  isAmbiguous?: boolean
  ambiguityReason?: string | null
  clarifyingQuestion?: string | null
  candidateProductIds?: string[]
  officialLabelMacrosJson?: OfficialLabelNotice | null
  userLocksJson?: UserMacroLocks
  notes?: string | null
}

export interface SolidifiedEntryInput {
  entryKind: FoodLogEntryKind
  title: string
  mealSlot?: 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink' | null
  productId?: string | null
  recipeId?: string | null
  recipeRevisionUsed?: number | null
  servings: number
  grams?: number | null
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG?: number
  sugarG?: number
  addedSugarG?: number
  saturatedFatG?: number
  sodiumMg?: number
  cholesterolMg?: number
  enrichmentStatus: 'verified' | 'queued' | 'researching' | 'needs_confirm' | 'estimated'
  enrichmentNotes?: string | null
  userLocksJson?: UserMacroLocks
  officialLabelMacrosJson?: OfficialLabelNotice | null
  hasAmbiguousItems?: boolean
  components?: SolidifiedComponentInput[]
}

export interface PersistSolidifiedMealResult {
  primaryLog: StoredFoodLogRecord
  primaryItems: StoredFoodLogItemRecord[]
  siblingLogs: StoredFoodLogRecord[]
}

function hasAnyLocks(locks: UserMacroLocks | null | undefined): boolean {
  return Boolean(locks && Object.keys(locks).length > 0)
}

function mergeLocks(
  existing: UserMacroLocks | null | undefined,
  incoming: UserMacroLocks | null | undefined,
  forceReset?: boolean,
): UserMacroLocks {
  if (forceReset) return { ...(incoming ?? {}) }
  return {
    ...(incoming ?? {}),
    // Existing explicit locks take precedence so AI pipelines NEVER silently overwrite user locks
    ...(existing ?? {}),
  }
}

function toLoggedItemSummary(log: StoredFoodLogRecord): LoggedItemSummary {
  return {
    id: log.id,
    title: log.title,
    logDate: log.logDate,
    mealSlot: log.mealSlot,
    servings: log.servings,
    grams: log.grams,
    calories: log.calories,
    proteinG: log.proteinG,
    carbsG: log.carbsG,
    fatG: log.fatG,
    fiberG: log.fiberG,
    addedSugarG: log.addedSugarG,
    sodiumMg: log.sodiumMg,
    enrichmentStatus: log.enrichmentStatus,
    productId: log.productId,
  }
}

function toProductCardSummary(p: StoredProductRecord): ProductCardSummary {
  return {
    id: p.id,
    externalId: p.externalId,
    source: p.source,
    name: p.name,
    brand: p.brand,
    category: p.category,
    upc: p.upc,
    imageUrl: p.imageUrl,
    servingSizeText: p.servingSizeText,
    servingWeightGrams: p.servingWeightGrams,
    calories: p.calories,
    proteinG: p.proteinG,
    carbsG: p.carbsG,
    fatG: p.fatG,
    fiberG: p.fiberG,
    sugarG: p.sugarG,
    addedSugarG: p.addedSugarG,
    sodiumMg: p.sodiumMg,
    proteinPer100Kcal: proteinPer100Kcal({ calories: p.calories, proteinG: p.proteinG }),
    novaGroup: p.novaGroup,
    ingredientFlags: p.ingredientFlags,
    allergens: p.allergens,
    verified: p.verified,
    aiResearchNotes: p.aiResearchNotes,
  }
}

/* ============================================================================
 * Atomic Product Card Saver (Dedup + Atomicity Guard + Normalized Listing Upsert)
 * ============================================================================ */

export interface SaveAtomicProductInput {
  name: string
  brand?: string | null
  category?: string | null
  upc?: string | null
  imageUrl?: string | null
  externalId?: string | null
  source: StoredProductRecord['source']
  productKind?: ProductKind
  canonicalKey?: string | null
  servingSizeText?: string
  servingWeightGrams?: number
  servingsPerContainer?: number | null
  packageWeightGrams?: number | null
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG?: number
  sugarG?: number
  addedSugarG?: number
  saturatedFatG?: number
  sodiumMg?: number
  cholesterolMg?: number
  ingredientsText?: string | null
  allergens?: string[]
  aiResearchNotes?: string | null
  verified?: boolean
  storeListing?: {
    storeId?: string | null
    chainSlug: string
    storeProductId?: string | null
    productUrl?: string | null
    priceCents?: number | null
    salePriceCents?: number | null
    aisleHint?: string | null
  }
}

/**
 * Persists an atomic, real-world Product Card with strict guardrails:
 * - Enforces `assertAtomicProductCandidate()` (ZERO homemade/assembled Product Cards).
 * - Deduplicates via `upc -> externalId -> (lower(brand), canonicalKey)` on active products.
 * - Uses normalized lowercase `chainSlug` + matching partial-unique `onConflictDoUpdate` on listings.
 * - Syncs ONLY active products to Meilisearch.
 */
export async function saveAtomicProductCard(
  input: SaveAtomicProductInput,
  dbRuntime: AgentDbRuntime,
  options?: { householdId?: string | null },
): Promise<StoredProductRecord> {
  const cleanName = input.name.trim()
  const cleanBrand = input.brand?.trim() || null
  const productKind: ProductKind = input.productKind ?? 'packaged_sku'
  const canonicalKey =
    input.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(cleanName)

  assertAtomicProductCandidate({
    name: cleanName,
    brand: cleanBrand,
    category: input.category,
    source: input.source,
    productKind,
    calories: input.calories,
    proteinG: input.proteinG,
    carbsG: input.carbsG,
    fatG: input.fatG,
  })

  const cleanUpc = input.upc ? input.upc.replace(/[^0-9]/g, '') || null : null
  const externalId =
    input.externalId?.trim() ||
    (cleanUpc ? `upc:${cleanUpc}` : `ai:${slugify(`${cleanBrand ?? ''}-${cleanName}`)}`)

  const analysis = analyzeIngredients({
    ingredientsText: input.ingredientsText,
    calories: input.calories,
    proteinG: input.proteinG,
    fiberG: input.fiberG ?? 0,
    addedSugarG: input.addedSugarG ?? 0,
    sodiumMg: input.sodiumMg ?? 0,
  })

  const now = new Date()
  const hhId = isUuid(options?.householdId) ? options.householdId : null

  const saved = await dbRuntime.runSafe<StoredProductRecord>(
    async (db) => {
      // 1. Dedup check: upc -> externalId -> (lower(brand), canonicalKey) among active products
      let existingRow: typeof products.$inferSelect | undefined
      if (cleanUpc) {
        const [byUpc] = await db
          .select()
          .from(products)
          .where(and(eq(products.upc, cleanUpc), eq(products.status, 'active')))
          .limit(1)
        existingRow = byUpc
      }
      if (!existingRow && externalId) {
        const [byExt] = await db
          .select()
          .from(products)
          .where(and(eq(products.externalId, externalId), eq(products.status, 'active')))
          .limit(1)
        existingRow = byExt
      }
      if (!existingRow && canonicalKey) {
        const brandCond = cleanBrand
          ? sql`lower(coalesce(${products.brand}, '')) = ${cleanBrand.toLowerCase()}`
          : isNull(products.brand)
        const [byKey] = await db
          .select()
          .from(products)
          .where(
            and(
              eq(products.status, 'active'),
              eq(products.canonicalKey, canonicalKey),
              brandCond,
            ),
          )
          .limit(1)
        existingRow = byKey
      }

      let row: typeof products.$inferSelect | undefined
      if (existingRow) {
        // Return/refresh existing active card without duplicating
        const [upd] = await db
          .update(products)
          .set({
            imageUrl: input.imageUrl ?? existingRow.imageUrl,
            aiResearchNotes: input.aiResearchNotes ?? existingRow.aiResearchNotes,
            updatedAt: now,
          })
          .where(eq(products.id, existingRow.id))
          .returning()
        row = upd ?? existingRow
      } else {
        const [ins] = await db
          .insert(products)
          .values({
            externalId,
            source: input.source,
            householdId: hhId,
            productKind,
            status: 'active',
            canonicalKey: canonicalKey || null,
            name: cleanName,
            brand: cleanBrand,
            category: input.category?.trim() || null,
            upc: cleanUpc,
            imageUrl: input.imageUrl ?? null,
            servingSizeText: input.servingSizeText?.trim() || '1 serving',
            servingWeightGrams:
              typeof input.servingWeightGrams === 'number' && input.servingWeightGrams > 0
                ? input.servingWeightGrams
                : 100,
            servingsPerContainer: input.servingsPerContainer ?? null,
            packageWeightGrams: input.packageWeightGrams ?? null,
            calories: Math.round(safeNum(input.calories)),
            proteinG: round1(safeNum(input.proteinG)),
            carbsG: round1(safeNum(input.carbsG)),
            fatG: round1(safeNum(input.fatG)),
            fiberG: round1(safeNum(input.fiberG)),
            sugarG: round1(safeNum(input.sugarG)),
            addedSugarG: round1(safeNum(input.addedSugarG)),
            saturatedFatG: round1(safeNum(input.saturatedFatG)),
            sodiumMg: Math.round(safeNum(input.sodiumMg)),
            cholesterolMg: Math.round(safeNum(input.cholesterolMg)),
            micronutrients: {},
            ingredientsText: input.ingredientsText ?? null,
            ingredientFlags: analysis.flags,
            novaGroup: analysis.estimatedNovaGroup,
            allergens: input.allergens ?? [],
            aiResearchNotes: input.aiResearchNotes ?? null,
            verified: input.verified ?? true,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: products.externalId,
            targetWhere: sql`household_id IS NULL AND external_id IS NOT NULL`,
            set: {
              name: cleanName,
              brand: cleanBrand,
              productKind,
              canonicalKey: canonicalKey || null,
              imageUrl: input.imageUrl ?? null,
              servingSizeText: input.servingSizeText?.trim() || '1 serving',
              servingWeightGrams:
                typeof input.servingWeightGrams === 'number' && input.servingWeightGrams > 0
                  ? input.servingWeightGrams
                  : 100,
              calories: Math.round(safeNum(input.calories)),
              proteinG: round1(safeNum(input.proteinG)),
              carbsG: round1(safeNum(input.carbsG)),
              fatG: round1(safeNum(input.fatG)),
              fiberG: round1(safeNum(input.fiberG)),
              sugarG: round1(safeNum(input.sugarG)),
              addedSugarG: round1(safeNum(input.addedSugarG)),
              saturatedFatG: round1(safeNum(input.saturatedFatG)),
              sodiumMg: Math.round(safeNum(input.sodiumMg)),
              cholesterolMg: Math.round(safeNum(input.cholesterolMg)),
              ingredientsText: input.ingredientsText ?? null,
              ingredientFlags: analysis.flags,
              novaGroup: analysis.estimatedNovaGroup,
              allergens: input.allergens ?? [],
              aiResearchNotes: input.aiResearchNotes ?? null,
              verified: input.verified ?? true,
              updatedAt: now,
            },
          })
          .returning()
        row = ins
      }

      if (!row) throw new Error('Failed to save atomic Product Card')

      if (input.storeListing) {
        const normSlug = input.storeListing.chainSlug.trim().toLowerCase()
        const listingStoreId = isUuid(input.storeListing.storeId) ? input.storeListing.storeId : null
        if (listingStoreId) {
          await db
            .insert(productStoreListings)
            .values({
              productId: row.id,
              storeId: listingStoreId,
              chainSlug: normSlug,
              storeProductId: input.storeListing.storeProductId ?? null,
              productUrl: input.storeListing.productUrl ?? null,
              priceCents: input.storeListing.priceCents ?? null,
              salePriceCents: input.storeListing.salePriceCents ?? null,
              aisleHint: input.storeListing.aisleHint ?? null,
              lastCheckedAt: now,
            })
            .onConflictDoUpdate({
              target: [productStoreListings.productId, productStoreListings.storeId],
              targetWhere: sql`${productStoreListings.storeId} IS NOT NULL`,
              set: {
                chainSlug: normSlug,
                storeProductId: input.storeListing.storeProductId ?? null,
                productUrl: input.storeListing.productUrl ?? null,
                priceCents: input.storeListing.priceCents ?? null,
                salePriceCents: input.storeListing.salePriceCents ?? null,
                aisleHint: input.storeListing.aisleHint ?? null,
                lastCheckedAt: now,
              },
            })
        } else {
          await db
            .insert(productStoreListings)
            .values({
              productId: row.id,
              storeId: null,
              chainSlug: normSlug,
              storeProductId: input.storeListing.storeProductId ?? null,
              productUrl: input.storeListing.productUrl ?? null,
              priceCents: input.storeListing.priceCents ?? null,
              salePriceCents: input.storeListing.salePriceCents ?? null,
              aisleHint: input.storeListing.aisleHint ?? null,
              lastCheckedAt: now,
            })
            .onConflictDoUpdate({
              target: [productStoreListings.productId, productStoreListings.chainSlug],
              targetWhere: sql`${productStoreListings.storeId} IS NULL`,
              set: {
                storeProductId: input.storeListing.storeProductId ?? null,
                productUrl: input.storeListing.productUrl ?? null,
                priceCents: input.storeListing.priceCents ?? null,
                salePriceCents: input.storeListing.salePriceCents ?? null,
                aisleHint: input.storeListing.aisleHint ?? null,
                lastCheckedAt: now,
              },
            })
        }
      }

      const rec: StoredProductRecord = {
        ...row,
        micronutrients: row.micronutrients ?? {},
        ingredientFlags: row.ingredientFlags ?? [],
        allergens: row.allergens ?? [],
        listings: input.storeListing ? [input.storeListing] : [],
      }
      dbRuntime.memory.products.set(rec.id, rec)
      return rec
    },
    () => {
      const existing = [...dbRuntime.memory.products.values()].find((p) => {
        if ((p.status ?? 'active') !== 'active') return false
        if (cleanUpc && p.upc === cleanUpc) return true
        if (externalId && p.externalId === externalId) return true
        if (
          canonicalKey &&
          p.canonicalKey === canonicalKey &&
          (p.brand ?? '').toLowerCase() === (cleanBrand ?? '').toLowerCase()
        ) {
          return true
        }
        return false
      })
      if (existing) {
        const updated: StoredProductRecord = {
          ...existing,
          imageUrl: input.imageUrl ?? existing.imageUrl,
          aiResearchNotes: input.aiResearchNotes ?? existing.aiResearchNotes,
        }
        dbRuntime.memory.products.set(updated.id, updated)
        return updated
      }
      const id = randomUUID()
      const rec: StoredProductRecord = {
        id,
        externalId,
        source: input.source,
        householdId: hhId,
        productKind,
        status: 'active',
        quarantineReason: null,
        canonicalKey: canonicalKey || null,
        name: cleanName,
        brand: cleanBrand,
        category: input.category?.trim() || null,
        upc: cleanUpc,
        imageUrl: input.imageUrl ?? null,
        servingSizeText: input.servingSizeText?.trim() || '1 serving',
        servingWeightGrams:
          typeof input.servingWeightGrams === 'number' && input.servingWeightGrams > 0
            ? input.servingWeightGrams
            : 100,
        servingsPerContainer: input.servingsPerContainer ?? null,
        packageWeightGrams: input.packageWeightGrams ?? null,
        calories: Math.round(safeNum(input.calories)),
        proteinG: round1(safeNum(input.proteinG)),
        carbsG: round1(safeNum(input.carbsG)),
        fatG: round1(safeNum(input.fatG)),
        fiberG: round1(safeNum(input.fiberG)),
        sugarG: round1(safeNum(input.sugarG)),
        addedSugarG: round1(safeNum(input.addedSugarG)),
        saturatedFatG: round1(safeNum(input.saturatedFatG)),
        sodiumMg: Math.round(safeNum(input.sodiumMg)),
        cholesterolMg: Math.round(safeNum(input.cholesterolMg)),
        micronutrients: {},
        ingredientsText: input.ingredientsText ?? null,
        ingredientFlags: analysis.flags,
        novaGroup: analysis.estimatedNovaGroup,
        allergens: input.allergens ?? [],
        aiResearchNotes: input.aiResearchNotes ?? null,
        verified: input.verified ?? true,
        listings: input.storeListing ? [input.storeListing] : [],
      }
      dbRuntime.memory.products.set(id, rec)
      return rec
    },
  )

  if (dbRuntime.meili && (saved.status ?? 'active') === 'active') {
    void dbRuntime.meili
      .index(MEILI_INDEXES.products)
      .addDocuments(
        [
          {
            id: saved.id,
            externalId: saved.externalId,
            source: saved.source,
            householdId: saved.householdId,
            productKind: saved.productKind ?? 'packaged_sku',
            canonicalKey: saved.canonicalKey ?? null,
            name: saved.name,
            brand: saved.brand,
            category: saved.category,
            upc: saved.upc,
            imageUrl: saved.imageUrl,
            ingredientsText: saved.ingredientsText,
            servingSizeText: saved.servingSizeText,
            calories: saved.calories,
            proteinG: saved.proteinG,
            carbsG: saved.carbsG,
            fatG: saved.fatG,
            fiberG: saved.fiberG,
            addedSugarG: saved.addedSugarG,
            sodiumMg: saved.sodiumMg,
            novaGroup: saved.novaGroup,
            ingredientFlags: saved.ingredientFlags,
            allergens: saved.allergens,
            stores: input.storeListing ? [input.storeListing.chainSlug.trim().toLowerCase()] : [],
            verified: saved.verified,
          },
        ],
        { primaryKey: 'id' },
      )
      .catch(() => {})
  }

  return saved
}

/* ============================================================================
 * Stage D — Idempotent Transactional Split & Rollup Persistence
 * ============================================================================ */

type DbQueryExecutor = Pick<MealPlanDb, 'select'>

async function filterActiveProductId(
  tx: DbQueryExecutor,
  productId: string | null | undefined,
): Promise<string | null> {
  if (!isUuid(productId)) return null
  const [p] = await tx
    .select({ id: products.id, status: products.status })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1)
  return p && p.status === 'active' ? p.id : null
}

function normalizeItemValues(
  foodLogId: string,
  c: SolidifiedComponentInput,
  sortOrder: number,
  activeProductId: string | null,
  now: Date,
): StoredFoodLogItemRecord {
  return {
    id: isUuid(c.id) ? c.id : randomUUID(),
    foodLogId,
    sortOrder,
    productId: activeProductId,
    recipeIngredientId: isUuid(c.recipeIngredientId) ? c.recipeIngredientId : null,
    name: c.name.trim() || 'Item',
    canonicalKey: c.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(c.name) || null,
    rawText: c.rawText ?? null,
    quantity: c.quantity > 0 && Number.isFinite(c.quantity) ? round2(c.quantity) : 1,
    unit: c.unit ?? 'serving',
    servings: c.servings > 0 && Number.isFinite(c.servings) ? round2(c.servings) : 1,
    grams: typeof c.grams === 'number' && Number.isFinite(c.grams) && c.grams > 0 ? round1(c.grams) : null,
    calories: Math.round(safeNum(c.calories)),
    proteinG: round1(safeNum(c.proteinG)),
    carbsG: round1(safeNum(c.carbsG)),
    fatG: round1(safeNum(c.fatG)),
    fiberG: round1(safeNum(c.fiberG)),
    sugarG: round1(safeNum(c.sugarG)),
    addedSugarG: round1(safeNum(c.addedSugarG)),
    saturatedFatG: round1(safeNum(c.saturatedFatG)),
    sodiumMg: Math.round(safeNum(c.sodiumMg)),
    cholesterolMg: Math.round(safeNum(c.cholesterolMg)),
    enrichmentStatus: c.enrichmentStatus,
    matchConfidence: c.matchConfidence,
    isAmbiguous: Boolean(c.isAmbiguous),
    ambiguityReason: c.ambiguityReason ?? null,
    clarifyingQuestion: c.clarifyingQuestion ?? null,
    candidateProductIds: Array.isArray(c.candidateProductIds) ? c.candidateProductIds : [],
    officialLabelMacrosJson: c.officialLabelMacrosJson ?? null,
    userLocksJson: c.userLocksJson ?? {},
    notes: c.notes ?? null,
    createdAt: now,
    updatedAt: now,
  }
}

function isUserConfirmedSibling(row: StoredFoodLogRecord): boolean {
  return row.enrichmentStatus === 'verified'
}

/**
 * Atomically updates primary food log `L1` (`captureGroupId = L1.id`, `captureGroupIndex = 0`),
 * replaces unlocked `food_log_items`, and idempotently upserts split siblings `1..N` by
 * `(capture_group_id, capture_group_index)` inside a single `FOR UPDATE` Postgres transaction
 * (with full in-memory mirror parity for offline tests).
 */
export async function persistSolidifiedMealLog(params: {
  dbRuntime: AgentDbRuntime
  primaryLogId: string
  entries: SolidifiedEntryInput[]
  forceReset?: boolean
  preserveSiblings?: boolean
}): Promise<PersistSolidifiedMealResult | null> {
  const { dbRuntime, primaryLogId, entries, forceReset = false, preserveSiblings = false } = params
  if (entries.length === 0) return null
  const primaryEntry = entries[0]!
  const siblingEntries = preserveSiblings ? [] : entries.slice(1)
  const now = new Date()

  const result = await dbRuntime.runSafe<PersistSolidifiedMealResult | null>(
    async (db) => {
      if (!isUuid(primaryLogId)) return null
      return await db.transaction(async (tx) => {
        // Acquire row lock on primary log L1
        const [existingL1] = await tx
          .select()
          .from(foodLogs)
          .where(eq(foodLogs.id, primaryLogId))
          .for('update')
          .limit(1)

        if (!existingL1) return null

        const captureGroupId = existingL1.captureGroupId ?? existingL1.id
        const existingParentLocks = existingL1.userLocksJson ?? {}
        const mergedParentLocks = mergeLocks(existingParentLocks, primaryEntry.userLocksJson, forceReset)

        const isComposedPrimary =
          (primaryEntry.entryKind === 'meal' || primaryEntry.entryKind === 'recipe') &&
          (primaryEntry.components?.length ?? 0) > 0

        let savedPrimaryItems: StoredFoodLogItemRecord[] = []
        let primaryMacros: {
          calories: number
          proteinG: number
          carbsG: number
          fatG: number
          fiberG: number
          sugarG: number
          addedSugarG: number
          saturatedFatG: number
          sodiumMg: number
          cholesterolMg: number
          grams: number | null
        }
        let computedMacrosJson: StoredFoodLogRecord['computedMacrosJson'] = null
        let officialLabelMacrosJson: OfficialLabelNotice | null =
          primaryEntry.officialLabelMacrosJson ?? null
        let hasAmbiguousItems = Boolean(primaryEntry.hasAmbiguousItems)
        let primaryProductId: string | null = null

        if (isComposedPrimary) {
          // Load existing items to preserve locked items when !forceReset
          const existingItems = await tx
            .select()
            .from(foodLogItems)
            .where(eq(foodLogItems.foodLogId, existingL1.id))
            .orderBy(asc(foodLogItems.sortOrder))

          const lockedExistingByKey = new Map<string, typeof foodLogItems.$inferSelect>()
          if (!forceReset) {
            for (const item of existingItems) {
              if (hasAnyLocks(item.userLocksJson)) {
                const k = (item.canonicalKey || normalizeCanonicalIngredientKey(item.name)).toLowerCase()
                if (k) lockedExistingByKey.set(k, item)
              }
            }
          }

          // Delete existing items (we re-insert preserved locked items + new items cleanly in exact sortOrder)
          await tx.delete(foodLogItems).where(eq(foodLogItems.foodLogId, existingL1.id))

          const toInsert: StoredFoodLogItemRecord[] = []
          const comps = primaryEntry.components ?? []
          for (let idx = 0; idx < comps.length; idx++) {
            const comp = comps[idx]!
            const activeProdId = await filterActiveProductId(tx, comp.productId)
            const key = (comp.canonicalKey || normalizeCanonicalIngredientKey(comp.name)).toLowerCase()
            const prevLocked = !forceReset && key ? lockedExistingByKey.get(key) : undefined
            const itemLocks = mergeLocks(prevLocked?.userLocksJson, comp.userLocksJson, forceReset)

            // Re-reconcile if existing locks were present so locked values are NEVER overwritten
            let normalized = normalizeItemValues(existingL1.id, { ...comp, userLocksJson: itemLocks }, idx, activeProdId, now)
            if (hasAnyLocks(itemLocks)) {
              const reconciled = reconcileComponentMacros(
                {
                  calories: normalized.calories,
                  proteinG: normalized.proteinG,
                  carbsG: normalized.carbsG,
                  fatG: normalized.fatG,
                  fiberG: normalized.fiberG,
                  sugarG: normalized.sugarG,
                  addedSugarG: normalized.addedSugarG,
                  saturatedFatG: normalized.saturatedFatG,
                  sodiumMg: normalized.sodiumMg,
                  cholesterolMg: normalized.cholesterolMg,
                },
                itemLocks,
                {
                  quantity: normalized.quantity,
                  productId: normalized.productId,
                  productName: normalized.name,
                },
              )
              normalized = {
                ...normalized,
                ...reconciled.effectiveMacros,
                userLocksJson: reconciled.userLocks,
                officialLabelMacrosJson:
                  comp.officialLabelMacrosJson ?? reconciled.officialLabelNotice ?? normalized.officialLabelMacrosJson,
              }
            }
            toInsert.push(normalized)
          }

          if (toInsert.length > 0) {
            const inserted = await tx
              .insert(foodLogItems)
              .values(
                toInsert.map((item) => ({
                  id: item.id,
                  foodLogId: item.foodLogId,
                  sortOrder: item.sortOrder,
                  productId: item.productId,
                  recipeIngredientId: item.recipeIngredientId,
                  name: item.name,
                  canonicalKey: item.canonicalKey,
                  rawText: item.rawText,
                  quantity: item.quantity,
                  unit: item.unit,
                  servings: item.servings,
                  grams: item.grams,
                  calories: item.calories,
                  proteinG: item.proteinG,
                  carbsG: item.carbsG,
                  fatG: item.fatG,
                  fiberG: item.fiberG,
                  sugarG: item.sugarG,
                  addedSugarG: item.addedSugarG,
                  saturatedFatG: item.saturatedFatG,
                  sodiumMg: item.sodiumMg,
                  cholesterolMg: item.cholesterolMg,
                  enrichmentStatus: item.enrichmentStatus,
                  matchConfidence: item.matchConfidence,
                  isAmbiguous: item.isAmbiguous,
                  ambiguityReason: item.ambiguityReason,
                  clarifyingQuestion: item.clarifyingQuestion,
                  candidateProductIds: item.candidateProductIds,
                  officialLabelMacrosJson: item.officialLabelMacrosJson,
                  userLocksJson: item.userLocksJson,
                  notes: item.notes,
                  createdAt: now,
                  updatedAt: now,
                })),
              )
              .returning()
            savedPrimaryItems = inserted
          }

          const rollup = recomputeFoodLogRollup(
            { servings: primaryEntry.servings, userLocksJson: mergedParentLocks },
            savedPrimaryItems,
          )
          primaryMacros = rollup.effectiveMacros
          computedMacrosJson = rollup.computedMacros
          hasAmbiguousItems = rollup.hasAmbiguousItems
          primaryProductId = null
        } else {
          if (forceReset) {
            await tx.delete(foodLogItems).where(eq(foodLogItems.foodLogId, existingL1.id))
          }
          primaryProductId = await filterActiveProductId(tx, primaryEntry.productId)
          const reconciled = reconcileComponentMacros(
            {
              calories: primaryEntry.calories,
              proteinG: primaryEntry.proteinG,
              carbsG: primaryEntry.carbsG,
              fatG: primaryEntry.fatG,
              fiberG: primaryEntry.fiberG ?? 0,
              sugarG: primaryEntry.sugarG ?? 0,
              addedSugarG: primaryEntry.addedSugarG ?? 0,
              saturatedFatG: primaryEntry.saturatedFatG ?? 0,
              sodiumMg: primaryEntry.sodiumMg ?? 0,
              cholesterolMg: primaryEntry.cholesterolMg ?? 0,
            },
            mergedParentLocks,
            {
              quantity: primaryEntry.servings,
              productId: primaryProductId,
              productName: primaryEntry.title,
            },
          )
          primaryMacros = {
            ...reconciled.effectiveMacros,
            grams:
              typeof primaryEntry.grams === 'number' && Number.isFinite(primaryEntry.grams) && primaryEntry.grams > 0
                ? round1(primaryEntry.grams)
                : existingL1.grams,
          }
          officialLabelMacrosJson =
            primaryEntry.officialLabelMacrosJson ?? reconciled.officialLabelNotice ?? null
        }

        const [updatedL1] = await tx
          .update(foodLogs)
          .set({
            captureGroupId,
            captureGroupIndex: 0,
            entryKind: primaryEntry.entryKind,
            mealSlot: primaryEntry.mealSlot ?? existingL1.mealSlot,
            productId: primaryProductId,
            recipeId: isUuid(primaryEntry.recipeId) ? primaryEntry.recipeId : existingL1.recipeId,
            recipeRevisionUsed: primaryEntry.recipeRevisionUsed ?? existingL1.recipeRevisionUsed,
            title: primaryEntry.title.trim() || existingL1.title,
            servings: primaryEntry.servings > 0 ? round2(primaryEntry.servings) : existingL1.servings,
            grams: primaryMacros.grams,
            calories: primaryMacros.calories,
            proteinG: primaryMacros.proteinG,
            carbsG: primaryMacros.carbsG,
            fatG: primaryMacros.fatG,
            fiberG: primaryMacros.fiberG,
            sugarG: primaryMacros.sugarG,
            addedSugarG: primaryMacros.addedSugarG,
            saturatedFatG: primaryMacros.saturatedFatG,
            sodiumMg: primaryMacros.sodiumMg,
            cholesterolMg: primaryMacros.cholesterolMg,
            enrichmentStatus: primaryEntry.enrichmentStatus,
            enrichmentNotes: primaryEntry.enrichmentNotes ?? existingL1.enrichmentNotes,
            userLocksJson: mergedParentLocks,
            computedMacrosJson,
            officialLabelMacrosJson,
            hasAmbiguousItems,
            updatedAt: now,
          })
          .where(eq(foodLogs.id, existingL1.id))
          .returning()

        const savedSiblings: StoredFoodLogRecord[] = []

        if (!preserveSiblings) {
          const existingSiblings = await tx
            .select()
            .from(foodLogs)
            .where(
              and(
                eq(foodLogs.captureGroupId, captureGroupId),
                sql`${foodLogs.captureGroupIndex} IS NOT NULL AND ${foodLogs.captureGroupIndex} > 0`,
              ),
            )
            .orderBy(asc(foodLogs.captureGroupIndex))

          const existingByIndex = new Map<number, typeof foodLogs.$inferSelect>()
          for (const sib of existingSiblings) {
            if (typeof sib.captureGroupIndex === 'number') {
              existingByIndex.set(sib.captureGroupIndex, sib)
            }
          }

          // Upsert siblings 1..N idempotently by (capture_group_id, capture_group_index)
          for (let i = 0; i < siblingEntries.length; i++) {
            const groupIndex = i + 1
            const sibInput = siblingEntries[i]!
            const prevSib = existingByIndex.get(groupIndex)

            if (prevSib && !forceReset && isUserConfirmedSibling({ ...prevSib, calibrationJson: prevSib.calibrationJson ?? null })) {
              // Never overwrite an already-confirmed sibling row on retry/re-research
              savedSiblings.push({ ...prevSib, calibrationJson: prevSib.calibrationJson ?? null })
              continue
            }

            const sibLocks = mergeLocks(prevSib?.userLocksJson, sibInput.userLocksJson, forceReset)
            const sibProductId = await filterActiveProductId(tx, sibInput.productId)
            const sibReconciled = reconcileComponentMacros(
              {
                calories: sibInput.calories,
                proteinG: sibInput.proteinG,
                carbsG: sibInput.carbsG,
                fatG: sibInput.fatG,
                fiberG: sibInput.fiberG ?? 0,
                sugarG: sibInput.sugarG ?? 0,
                addedSugarG: sibInput.addedSugarG ?? 0,
                saturatedFatG: sibInput.saturatedFatG ?? 0,
                sodiumMg: sibInput.sodiumMg ?? 0,
                cholesterolMg: sibInput.cholesterolMg ?? 0,
              },
              sibLocks,
              {
                quantity: sibInput.servings,
                productId: sibProductId,
                productName: sibInput.title,
              },
            )
            const sibOfficialNotice =
              sibInput.officialLabelMacrosJson ?? sibReconciled.officialLabelNotice ?? null
            const sibGrams =
              typeof sibInput.grams === 'number' && Number.isFinite(sibInput.grams) && sibInput.grams > 0
                ? round1(sibInput.grams)
                : null

            const [upsertedSib] = await tx
              .insert(foodLogs)
              .values({
                householdId: existingL1.householdId,
                memberId: existingL1.memberId,
                logDate: existingL1.logDate,
                mealSlot: sibInput.mealSlot ?? existingL1.mealSlot,
                productId: sibProductId,
                recipeId: isUuid(sibInput.recipeId) ? sibInput.recipeId : null,
                captureGroupId,
                captureGroupIndex: groupIndex,
                entryKind: sibInput.entryKind,
                title: sibInput.title.trim() || 'Item',
                rawInputText: existingL1.rawInputText,
                photoUrl: existingL1.photoUrl,
                captureMethod: existingL1.captureMethod,
                enrichmentStatus: sibInput.enrichmentStatus,
                enrichmentNotes: sibInput.enrichmentNotes ?? null,
                servings: sibInput.servings > 0 ? round2(sibInput.servings) : 1,
                grams: sibGrams,
                calories: sibReconciled.effectiveMacros.calories,
                proteinG: sibReconciled.effectiveMacros.proteinG,
                carbsG: sibReconciled.effectiveMacros.carbsG,
                fatG: sibReconciled.effectiveMacros.fatG,
                fiberG: sibReconciled.effectiveMacros.fiberG,
                sugarG: sibReconciled.effectiveMacros.sugarG,
                addedSugarG: sibReconciled.effectiveMacros.addedSugarG,
                saturatedFatG: sibReconciled.effectiveMacros.saturatedFatG,
                sodiumMg: sibReconciled.effectiveMacros.sodiumMg,
                cholesterolMg: sibReconciled.effectiveMacros.cholesterolMg,
                userLocksJson: sibReconciled.userLocks,
                officialLabelMacrosJson: sibOfficialNotice,
                hasAmbiguousItems: Boolean(sibInput.hasAmbiguousItems),
                loggedAt: existingL1.loggedAt,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: [foodLogs.captureGroupId, foodLogs.captureGroupIndex],
                targetWhere: sql`${foodLogs.captureGroupId} IS NOT NULL AND ${foodLogs.captureGroupIndex} IS NOT NULL`,
                set: {
                  mealSlot: sibInput.mealSlot ?? existingL1.mealSlot,
                  productId: sibProductId,
                  entryKind: sibInput.entryKind,
                  title: sibInput.title.trim() || 'Item',
                  enrichmentStatus: sibInput.enrichmentStatus,
                  enrichmentNotes: sibInput.enrichmentNotes ?? null,
                  servings: sibInput.servings > 0 ? round2(sibInput.servings) : 1,
                  grams: sibGrams,
                  calories: sibReconciled.effectiveMacros.calories,
                  proteinG: sibReconciled.effectiveMacros.proteinG,
                  carbsG: sibReconciled.effectiveMacros.carbsG,
                  fatG: sibReconciled.effectiveMacros.fatG,
                  fiberG: sibReconciled.effectiveMacros.fiberG,
                  sugarG: sibReconciled.effectiveMacros.sugarG,
                  addedSugarG: sibReconciled.effectiveMacros.addedSugarG,
                  saturatedFatG: sibReconciled.effectiveMacros.saturatedFatG,
                  sodiumMg: sibReconciled.effectiveMacros.sodiumMg,
                  cholesterolMg: sibReconciled.effectiveMacros.cholesterolMg,
                  userLocksJson: sibReconciled.userLocks,
                  officialLabelMacrosJson: sibOfficialNotice,
                  hasAmbiguousItems: Boolean(sibInput.hasAmbiguousItems),
                  updatedAt: now,
                },
              })
              .returning()

            if (upsertedSib) {
              savedSiblings.push({ ...upsertedSib, calibrationJson: upsertedSib.calibrationJson ?? null })
            }
          }

          // Only delete unconfirmed surplus siblings when forceReset is explicitly requested
          // so background re-solidify never silently deletes a sibling row the user may have open.
          const maxKeepIndex = siblingEntries.length
          if (forceReset) {
            for (const sib of existingSiblings) {
              const idx = sib.captureGroupIndex ?? 0
              if (idx > maxKeepIndex) {
                await tx.delete(foodLogs).where(eq(foodLogs.id, sib.id))
              }
            }
          }
        }

        const primaryRecord: StoredFoodLogRecord = {
          ...updatedL1!,
          calibrationJson: updatedL1!.calibrationJson ?? null,
        }
        return {
          primaryLog: primaryRecord,
          primaryItems: savedPrimaryItems,
          siblingLogs: savedSiblings,
        }
      })
    },
    () => {
      // In-memory parity for offline unit tests (disableDb: true)
      const existingL1 = dbRuntime.memory.foodLogs.get(primaryLogId)
      if (!existingL1) return null

      const captureGroupId = existingL1.captureGroupId ?? existingL1.id
      const mergedParentLocks = mergeLocks(existingL1.userLocksJson, primaryEntry.userLocksJson, forceReset)
      const isComposedPrimary =
        (primaryEntry.entryKind === 'meal' || primaryEntry.entryKind === 'recipe') &&
        (primaryEntry.components?.length ?? 0) > 0

      let savedPrimaryItems: StoredFoodLogItemRecord[] = []
      let primaryMacros: {
        calories: number
        proteinG: number
        carbsG: number
        fatG: number
        fiberG: number
        sugarG: number
        addedSugarG: number
        saturatedFatG: number
        sodiumMg: number
        cholesterolMg: number
        grams: number | null
      }
      let computedMacrosJson: StoredFoodLogRecord['computedMacrosJson'] = null
      let officialLabelMacrosJson: OfficialLabelNotice | null =
        primaryEntry.officialLabelMacrosJson ?? null
      let hasAmbiguousItems = Boolean(primaryEntry.hasAmbiguousItems)
      let primaryProductId: string | null = null

      const resolveMemActiveProduct = (pid: string | null | undefined): string | null => {
        if (!pid) return null
        const p = dbRuntime.memory.products.get(pid)
        return p && (p.status ?? 'active') === 'active' ? p.id : null
      }

      if (isComposedPrimary) {
        const existingItems = dbRuntime.memory.foodLogItems.get(existingL1.id) ?? []
        const lockedByKey = new Map<string, StoredFoodLogItemRecord>()
        if (!forceReset) {
          for (const item of existingItems) {
            if (hasAnyLocks(item.userLocksJson)) {
              const k = (item.canonicalKey || normalizeCanonicalIngredientKey(item.name)).toLowerCase()
              if (k) lockedByKey.set(k, item)
            }
          }
        }

        const comps = primaryEntry.components ?? []
        savedPrimaryItems = comps.map((comp, idx) => {
          const activePid = resolveMemActiveProduct(comp.productId)
          const k = (comp.canonicalKey || normalizeCanonicalIngredientKey(comp.name)).toLowerCase()
          const prevLocked = !forceReset && k ? lockedByKey.get(k) : undefined
          const itemLocks = mergeLocks(prevLocked?.userLocksJson, comp.userLocksJson, forceReset)
          let normalized = normalizeItemValues(existingL1.id, { ...comp, userLocksJson: itemLocks }, idx, activePid, now)
          if (hasAnyLocks(itemLocks)) {
            const reconciled = reconcileComponentMacros(
              {
                calories: normalized.calories,
                proteinG: normalized.proteinG,
                carbsG: normalized.carbsG,
                fatG: normalized.fatG,
                fiberG: normalized.fiberG,
                sugarG: normalized.sugarG,
                addedSugarG: normalized.addedSugarG,
                saturatedFatG: normalized.saturatedFatG,
                sodiumMg: normalized.sodiumMg,
                cholesterolMg: normalized.cholesterolMg,
              },
              itemLocks,
              {
                quantity: normalized.quantity,
                productId: normalized.productId,
                productName: normalized.name,
              },
            )
            normalized = {
              ...normalized,
              ...reconciled.effectiveMacros,
              userLocksJson: reconciled.userLocks,
              officialLabelMacrosJson:
                comp.officialLabelMacrosJson ?? reconciled.officialLabelNotice ?? normalized.officialLabelMacrosJson,
            }
          }
          return normalized
        })
        dbRuntime.memory.foodLogItems.set(existingL1.id, savedPrimaryItems)

        const rollup = recomputeFoodLogRollup(
          { servings: primaryEntry.servings, userLocksJson: mergedParentLocks },
          savedPrimaryItems,
        )
        primaryMacros = rollup.effectiveMacros
        computedMacrosJson = rollup.computedMacros
        hasAmbiguousItems = rollup.hasAmbiguousItems
        primaryProductId = null
      } else {
        if (forceReset) dbRuntime.memory.foodLogItems.delete(existingL1.id)
        primaryProductId = resolveMemActiveProduct(primaryEntry.productId)
        const reconciled = reconcileComponentMacros(
          {
            calories: primaryEntry.calories,
            proteinG: primaryEntry.proteinG,
            carbsG: primaryEntry.carbsG,
            fatG: primaryEntry.fatG,
            fiberG: primaryEntry.fiberG ?? 0,
            sugarG: primaryEntry.sugarG ?? 0,
            addedSugarG: primaryEntry.addedSugarG ?? 0,
            saturatedFatG: primaryEntry.saturatedFatG ?? 0,
            sodiumMg: primaryEntry.sodiumMg ?? 0,
            cholesterolMg: primaryEntry.cholesterolMg ?? 0,
          },
          mergedParentLocks,
          {
            quantity: primaryEntry.servings,
            productId: primaryProductId,
            productName: primaryEntry.title,
          },
        )
        primaryMacros = {
          ...reconciled.effectiveMacros,
          grams:
            typeof primaryEntry.grams === 'number' && Number.isFinite(primaryEntry.grams) && primaryEntry.grams > 0
              ? round1(primaryEntry.grams)
              : existingL1.grams,
        }
        officialLabelMacrosJson =
          primaryEntry.officialLabelMacrosJson ?? reconciled.officialLabelNotice ?? null
      }

      const primaryLog: StoredFoodLogRecord = {
        ...existingL1,
        captureGroupId,
        captureGroupIndex: 0,
        entryKind: primaryEntry.entryKind,
        mealSlot: primaryEntry.mealSlot ?? existingL1.mealSlot,
        productId: primaryProductId,
        recipeId: primaryEntry.recipeId ?? existingL1.recipeId,
        recipeRevisionUsed: primaryEntry.recipeRevisionUsed ?? existingL1.recipeRevisionUsed,
        title: primaryEntry.title.trim() || existingL1.title,
        servings: primaryEntry.servings > 0 ? round2(primaryEntry.servings) : existingL1.servings,
        grams: primaryMacros.grams,
        calories: primaryMacros.calories,
        proteinG: primaryMacros.proteinG,
        carbsG: primaryMacros.carbsG,
        fatG: primaryMacros.fatG,
        fiberG: primaryMacros.fiberG,
        sugarG: primaryMacros.sugarG,
        addedSugarG: primaryMacros.addedSugarG,
        saturatedFatG: primaryMacros.saturatedFatG,
        sodiumMg: primaryMacros.sodiumMg,
        cholesterolMg: primaryMacros.cholesterolMg,
        enrichmentStatus: primaryEntry.enrichmentStatus,
        enrichmentNotes: primaryEntry.enrichmentNotes ?? existingL1.enrichmentNotes,
        userLocksJson: mergedParentLocks,
        computedMacrosJson,
        officialLabelMacrosJson,
        hasAmbiguousItems,
        updatedAt: now,
      }
      dbRuntime.memory.foodLogs.set(primaryLog.id, primaryLog)

      const savedSiblings: StoredFoodLogRecord[] = []
      if (!preserveSiblings) {
        const existingSiblings = [...dbRuntime.memory.foodLogs.values()].filter(
          (l) => l.captureGroupId === captureGroupId && typeof l.captureGroupIndex === 'number' && l.captureGroupIndex > 0,
        )
        const existingByIndex = new Map<number, StoredFoodLogRecord>(
          existingSiblings.map((s) => [s.captureGroupIndex!, s]),
        )

        for (let i = 0; i < siblingEntries.length; i++) {
          const groupIndex = i + 1
          const sibInput = siblingEntries[i]!
          const prevSib = existingByIndex.get(groupIndex)

          if (prevSib && !forceReset && isUserConfirmedSibling(prevSib)) {
            savedSiblings.push(prevSib)
            continue
          }

          const sibLocks = mergeLocks(prevSib?.userLocksJson, sibInput.userLocksJson, forceReset)
          const sibProductId = resolveMemActiveProduct(sibInput.productId)
          const sibReconciled = reconcileComponentMacros(
            {
              calories: sibInput.calories,
              proteinG: sibInput.proteinG,
              carbsG: sibInput.carbsG,
              fatG: sibInput.fatG,
              fiberG: sibInput.fiberG ?? 0,
              sugarG: sibInput.sugarG ?? 0,
              addedSugarG: sibInput.addedSugarG ?? 0,
              saturatedFatG: sibInput.saturatedFatG ?? 0,
              sodiumMg: sibInput.sodiumMg ?? 0,
              cholesterolMg: sibInput.cholesterolMg ?? 0,
            },
            sibLocks,
            {
              quantity: sibInput.servings,
              productId: sibProductId,
              productName: sibInput.title,
            },
          )
          const sibRecord: StoredFoodLogRecord = {
            id: prevSib?.id ?? randomUUID(),
            householdId: existingL1.householdId,
            memberId: existingL1.memberId,
            logDate: existingL1.logDate,
            mealSlot: sibInput.mealSlot ?? existingL1.mealSlot,
            productId: sibProductId,
            recipeId: sibInput.recipeId ?? null,
            captureGroupId,
            captureGroupIndex: groupIndex,
            entryKind: sibInput.entryKind,
            title: sibInput.title.trim() || 'Item',
            rawInputText: existingL1.rawInputText,
            photoUrl: existingL1.photoUrl,
            captureMethod: existingL1.captureMethod,
            enrichmentStatus: sibInput.enrichmentStatus,
            enrichmentNotes: sibInput.enrichmentNotes ?? null,
            calibrationJson: null,
            servings: sibInput.servings > 0 ? round2(sibInput.servings) : 1,
            grams:
              typeof sibInput.grams === 'number' && Number.isFinite(sibInput.grams) && sibInput.grams > 0
                ? round1(sibInput.grams)
                : null,
            calories: sibReconciled.effectiveMacros.calories,
            proteinG: sibReconciled.effectiveMacros.proteinG,
            carbsG: sibReconciled.effectiveMacros.carbsG,
            fatG: sibReconciled.effectiveMacros.fatG,
            fiberG: sibReconciled.effectiveMacros.fiberG,
            sugarG: sibReconciled.effectiveMacros.sugarG,
            addedSugarG: sibReconciled.effectiveMacros.addedSugarG,
            saturatedFatG: sibReconciled.effectiveMacros.saturatedFatG,
            sodiumMg: sibReconciled.effectiveMacros.sodiumMg,
            cholesterolMg: sibReconciled.effectiveMacros.cholesterolMg,
            userLocksJson: sibReconciled.userLocks,
            computedMacrosJson: null,
            officialLabelMacrosJson:
              sibInput.officialLabelMacrosJson ?? sibReconciled.officialLabelNotice ?? null,
            hasAmbiguousItems: Boolean(sibInput.hasAmbiguousItems),
            loggedAt: prevSib?.loggedAt ?? existingL1.loggedAt,
            updatedAt: now,
          }
          dbRuntime.memory.foodLogs.set(sibRecord.id, sibRecord)
          savedSiblings.push(sibRecord)
        }

        const maxKeepIndex = siblingEntries.length
        if (forceReset) {
          for (const sib of existingSiblings) {
            if ((sib.captureGroupIndex ?? 0) > maxKeepIndex) {
              dbRuntime.memory.foodLogs.delete(sib.id)
            }
          }
        }
      }

      return {
        primaryLog,
        primaryItems: savedPrimaryItems,
        siblingLogs: savedSiblings,
      }
    },
    { timeoutMs: 15_000 },
  )

  if (result) {
    dbRuntime.memory.foodLogs.set(result.primaryLog.id, result.primaryLog)
    dbRuntime.memory.foodLogItems.set(result.primaryLog.id, result.primaryItems)
    for (const sib of result.siblingLogs) {
      dbRuntime.memory.foodLogs.set(sib.id, sib)
    }
  }

  return result
}

/* ============================================================================
 * Fast Local Matcher (<2s) for Voice Mode & log_meal_capture
 * ============================================================================ */

async function findFastLocalActiveProduct(params: {
  dbRuntime: AgentDbRuntime
  householdId?: string | null
  name: string
  canonicalKey?: string | null
  brandHint?: string | null
}): Promise<StoredProductRecord | null> {
  const { dbRuntime, householdId, name, brandHint } = params
  const key = params.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(name)
  const cleanName = name.trim()
  const brandLower = brandHint?.trim().toLowerCase() || ''

  const matchesBrand = (p: StoredProductRecord): boolean => {
    if (!brandLower) return true
    const hay = `${p.brand ?? ''} ${p.name}`.toLowerCase()
    return brandLower
      .split(/\s+/)
      .filter((t) => t.length >= 2)
      .every((t) => hay.includes(t))
  }

  return await dbRuntime.runSafe<StoredProductRecord | null>(
    async (db) => {
      // 1. Check optional household pantry (when enabled) + household ingredient defaults if householdId is valid UUID
      if (isUuid(householdId) && key) {
        const [hh] = await db
          .select({ pantryEnabled: households.pantryEnabled })
          .from(households)
          .where(eq(households.id, householdId))
          .limit(1)
        if (hh?.pantryEnabled) {
          const pantryHits = await db
            .select({ product: products })
            .from(pantryItems)
            .innerJoin(products, eq(pantryItems.productId, products.id))
            .where(
              and(
                eq(pantryItems.householdId, householdId),
                eq(pantryItems.canonicalKey, key),
                gt(pantryItems.percentRemaining, 0),
                eq(products.status, 'active'),
                or(isNull(products.householdId), eq(products.householdId, householdId))!,
              ),
            )
            .orderBy(desc(pantryItems.percentRemaining), desc(pantryItems.updatedAt))
            .limit(3)
          for (const pantryHit of pantryHits) {
            if (!pantryHit?.product) continue
            const rec: StoredProductRecord = {
              ...pantryHit.product,
              micronutrients: pantryHit.product.micronutrients ?? {},
              ingredientFlags: pantryHit.product.ingredientFlags ?? [],
              allergens: pantryHit.product.allergens ?? [],
            }
            if (matchesBrand(rec)) return rec
          }
        }

        const [defaultHit] = await db
          .select({ product: products })
          .from(householdIngredientDefaults)
          .innerJoin(products, eq(householdIngredientDefaults.productId, products.id))
          .where(
            and(
              eq(householdIngredientDefaults.householdId, householdId),
              eq(householdIngredientDefaults.canonicalKey, key),
              eq(products.status, 'active'),
            ),
          )
          .limit(1)
        if (defaultHit?.product) {
          const rec: StoredProductRecord = {
            ...defaultHit.product,
            micronutrients: defaultHit.product.micronutrients ?? {},
            ingredientFlags: defaultHit.product.ingredientFlags ?? [],
            allergens: defaultHit.product.allergens ?? [],
          }
          if (matchesBrand(rec)) return rec
        }
      }

      // 2. Local active catalog match (tenant-safe)
      const tenantCond = isUuid(householdId)
        ? or(isNull(products.householdId), eq(products.householdId, householdId))
        : isNull(products.householdId)

      const pattern = `%${brandHint ? `${brandHint} ` : ''}${cleanName}%`
      const textCond = key
        ? or(eq(products.canonicalKey, key), ilike(products.name, pattern), ilike(products.name, `%${cleanName}%`))
        : ilike(products.name, pattern)

      const rows = await db
        .select()
        .from(products)
        .where(and(eq(products.status, 'active'), tenantCond, textCond))
        .orderBy(desc(products.verified), desc(products.updatedAt))
        .limit(8)

      const queryTokens = `${brandHint ?? ''} ${cleanName}`
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 2)

      let best: StoredProductRecord | null = null
      let bestScore = 0
      for (const r of rows) {
        const rec: StoredProductRecord = {
          ...r,
          micronutrients: r.micronutrients ?? {},
          ingredientFlags: r.ingredientFlags ?? [],
          allergens: r.allergens ?? [],
        }
        if (!matchesBrand(rec)) continue
        const hay = `${rec.brand ?? ''} ${rec.name} ${rec.canonicalKey ?? ''}`.toLowerCase()
        const hitCount = queryTokens.filter((t) => hay.includes(t)).length
        const score = queryTokens.length > 0 ? hitCount / queryTokens.length : 0
        if (score >= 0.6 && score > bestScore) {
          bestScore = score
          best = rec
        }
      }
      return best
    },
    () => {
      const queryTokens = `${brandHint ?? ''} ${cleanName}`
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 2)
      let best: StoredProductRecord | null = null
      let bestScore = 0
      for (const p of dbRuntime.memory.products.values()) {
        if ((p.status ?? 'active') !== 'active') continue
        if (p.householdId && householdId && p.householdId !== householdId) continue
        if (!matchesBrand(p)) continue
        const hay = `${p.brand ?? ''} ${p.name} ${p.canonicalKey ?? ''}`.toLowerCase()
        const hitCount = queryTokens.filter((t) => hay.includes(t)).length
        const score = queryTokens.length > 0 ? hitCount / queryTokens.length : 0
        if (score >= 0.6 && score > bestScore) {
          bestScore = score
          best = p
        }
      }
      return best
    },
    { timeoutMs: 1_500 },
  )
}

/* ============================================================================
 * Zod Schemas for Tool Arguments
 * ============================================================================ */

const ComponentArgSchema = z.object({
  id: z.string().optional(),
  productId: z.string().nullable().optional(),
  recipeIngredientId: z.string().nullable().optional(),
  name: z.string().min(1),
  canonicalKey: z.string().nullable().optional(),
  rawText: z.string().nullable().optional(),
  quantity: z.number().positive().default(1),
  unit: z.string().nullable().optional(),
  servings: z.number().positive().default(1),
  grams: z.number().positive().nullable().default(null),
  calories: z.number().min(0).default(0),
  proteinG: z.number().min(0).default(0),
  carbsG: z.number().min(0).default(0),
  fatG: z.number().min(0).default(0),
  fiberG: z.number().min(0).default(0),
  sugarG: z.number().min(0).default(0),
  addedSugarG: z.number().min(0).default(0),
  saturatedFatG: z.number().min(0).default(0),
  sodiumMg: z.number().min(0).default(0),
  cholesterolMg: z.number().min(0).default(0),
  enrichmentStatus: z.enum(['verified', 'queued', 'researching', 'needs_confirm', 'estimated']).default('verified'),
  matchConfidence: z.enum(['exact', 'high', 'medium', 'low', 'unresolved']).default('high'),
  isAmbiguous: z.boolean().default(false),
  ambiguityReason: z.string().nullable().optional(),
  clarifyingQuestion: z.string().nullable().optional(),
  candidateProductIds: z.array(z.string()).default([]),
  officialLabelMacrosJson: OfficialLabelNoticeSchema.nullable().optional(),
  userLocksJson: UserMacroLocksSchema.optional(),
  notes: z.string().nullable().optional(),
})

const EntryArgSchema = z.object({
  entryKind: z.enum(['product', 'meal', 'recipe', 'quick_manual']).default('product'),
  title: z.string().min(1),
  mealSlot: z.enum(['breakfast', 'lunch', 'dinner', 'snack', 'drink']).nullable().optional(),
  productId: z.string().nullable().optional(),
  recipeId: z.string().nullable().optional(),
  recipeRevisionUsed: z.number().int().positive().nullable().optional(),
  servings: z.number().positive().default(1),
  grams: z.number().positive().nullable().default(null),
  calories: z.number().min(0).default(0),
  proteinG: z.number().min(0).default(0),
  carbsG: z.number().min(0).default(0),
  fatG: z.number().min(0).default(0),
  fiberG: z.number().min(0).default(0),
  sugarG: z.number().min(0).default(0),
  addedSugarG: z.number().min(0).default(0),
  saturatedFatG: z.number().min(0).default(0),
  sodiumMg: z.number().min(0).default(0),
  cholesterolMg: z.number().min(0).default(0),
  enrichmentStatus: z.enum(['verified', 'queued', 'researching', 'needs_confirm', 'estimated']).default('verified'),
  enrichmentNotes: z.string().nullable().optional(),
  userLocksJson: UserMacroLocksSchema.optional(),
  officialLabelMacrosJson: OfficialLabelNoticeSchema.nullable().optional(),
  hasAmbiguousItems: z.boolean().optional(),
  components: z.array(ComponentArgSchema).optional(),
})

const SolidifyMealLogArgsSchema = z.object({
  logId: z.string().min(1),
  forceReset: z.boolean().default(false),
  preserveSiblings: z.boolean().default(false),
  /** Multi-entry array (entry[0] updates primary logId, entry[1..N] upserted as captureGroup siblings). */
  entries: z.array(EntryArgSchema).min(1).optional(),
  // Backwards-compatible flat fields (matches solidify_log_item)
  entryKind: z.enum(['product', 'meal', 'recipe', 'quick_manual']).optional(),
  productId: z.string().nullable().optional(),
  recipeId: z.string().nullable().optional(),
  title: z.string().optional(),
  mealSlot: z.enum(['breakfast', 'lunch', 'dinner', 'snack', 'drink']).nullable().optional(),
  servings: z.number().positive().optional(),
  grams: z.number().positive().nullable().default(null),
  calories: z.number().min(0).optional(),
  proteinG: z.number().min(0).optional(),
  carbsG: z.number().min(0).optional(),
  fatG: z.number().min(0).optional(),
  fiberG: z.number().min(0).optional(),
  sugarG: z.number().min(0).optional(),
  addedSugarG: z.number().min(0).optional(),
  saturatedFatG: z.number().min(0).optional(),
  sodiumMg: z.number().min(0).optional(),
  cholesterolMg: z.number().min(0).optional(),
  enrichmentStatus: z.enum(['verified', 'needs_confirm', 'queued', 'researching', 'estimated']).optional(),
  enrichmentNotes: z.string().nullable().optional(),
  userLocksJson: UserMacroLocksSchema.optional(),
  officialLabelMacrosJson: OfficialLabelNoticeSchema.nullable().optional(),
  components: z.array(ComponentArgSchema).optional(),
})

const LogMealCaptureArgsSchema = z.object({
  rawInputText: z.string().min(1),
  mealSlot: z.enum(['breakfast', 'lunch', 'dinner', 'snack', 'drink']).optional(),
  logDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  eatenTime: z.string().max(64).optional(),
  loggedAt: z.string().max(64).optional(),
  forceDuplicate: z.boolean().default(false),
  memberId: z.string().optional(),
  memberName: z.string().optional(),
  captureMethod: z
    .enum(['manual', 'db_search', 'barcode', 'photo', 'voice', 'planned_meal', 'routine'])
    .default('manual'),
  /** When true (default), runs fast local match + split and automatically queues background Stage B nutrition lookup for any unmatched items. */
  asyncResearch: z.boolean().default(true),
  /** Optional pre-structured entries (e.g. from Vision or caller). */
  entries: z.array(EntryArgSchema).optional(),
})

/* ============================================================================
 * Natural Time Parsing & Smart Duplicate Detection (for Conversational Chat!)
 * ============================================================================ */

const DUPLICATE_STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'with', 'on', 'in', 'of', 'for', 'to', 'at', 'by', 'from',
  'my', 'i', 'had', 'ate', 'eat', 'eaten', 'some', 'about', 'around', 'roughly', 'approx',
  'piece', 'pieces', 'slice', 'slices', 'cup', 'cups', 'tbsp', 'tsp', 'tablespoon', 'tablespoons',
  'teaspoon', 'teaspoons', 'can', 'cans', 'bottle', 'bottles', 'oz', 'ounce', 'ounces', 'lb', 'lbs',
  'gram', 'grams', 'g', 'ml', 'serving', 'servings', 'cal', 'cals', 'kcal', 'kal', 'calorie', 'calories',
  'each', 'per', 'am', 'pm', 'morning', 'afternoon', 'evening', 'night', 'today', 'yesterday',
  'one', 'two', 'three', 'four', 'five', 'half', 'quarter', 'large', 'small', 'medium', 'light',
])

export function formatClock12h(
  dt: Date | string | null | undefined,
  timeZone?: string,
): string {
  return formatClock12hInTimeZone(dt, timeZone)
}

export function inferMealSlotFromDate(
  dt: Date,
  timeZone?: string,
): 'breakfast' | 'lunch' | 'dinner' | 'snack' {
  const h = getHourInTimeZone(dt, timeZone)
  if (h >= 5 && h < 11) return 'breakfast'
  if (h >= 11 && h < 15) return 'lunch'
  if (h >= 17 && h < 21) return 'dinner'
  return 'snack'
}

export function parseNaturalEatenTime(
  logDate: string,
  eatenTime?: string | null,
  loggedAt?: string | null,
  timeZone?: string,
): Date {
  if (loggedAt) {
    const parsedIso = new Date(loggedAt)
    if (!Number.isNaN(parsedIso.getTime())) return parsedIso
  }
  const now = new Date()
  const nowParts = getZonedParts(now, timeZone)
  const [y, m, d] = logDate.split('-').map(Number)
  const safeY = Number.isFinite(y) ? y! : nowParts.year
  const safeM = Number.isFinite(m) ? m! : nowParts.month
  const safeD = Number.isFinite(d) ? d! : nowParts.day

  if (eatenTime && eatenTime.trim()) {
    const clean = eatenTime.trim().toLowerCase()
    if (clean === 'noon') return zonedWallTimeToUtcDate(safeY, safeM, safeD, 12, 0, timeZone)
    if (clean === 'midnight') return zonedWallTimeToUtcDate(safeY, safeM, safeD, 0, 0, timeZone)
    const match = clean.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|a|p)?\b/)
    if (match) {
      let hh = Number(match[1])
      const mm = match[2] ? Math.min(59, Math.max(0, Number(match[2]))) : 0
      const meridiem = match[3] ?? ''
      if (meridiem.startsWith('p') && hh < 12) hh += 12
      else if (meridiem.startsWith('a') && hh === 12) hh = 0
      if (hh >= 0 && hh <= 23) {
        return zonedWallTimeToUtcDate(safeY, safeM, safeD, hh, mm, timeZone)
      }
    }
  }

  // Default to current clock time if logDate is today, else current local clock on logDate
  const todayStr = formatDateInTimeZone(now, timeZone)
  if (logDate === todayStr) return now
  return zonedWallTimeToUtcDate(safeY, safeM, safeD, nowParts.hour, nowParts.minute, timeZone)
}

function tokenizeFoodKeywords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !DUPLICATE_STOPWORDS.has(w))
    .map((w) => (w.endsWith('s') && w.length > 4 ? w.slice(0, -1) : w))
  return new Set(words)
}

export interface DuplicateCandidateMatch {
  id: string
  title: string
  logDate: string
  loggedAt: string
  clockTime: string
  calories: number
  proteinG: number
  enrichmentStatus: string
  url: string
  reason: string
}

export async function listDayFoodLogsForMember(
  ctx: ToolExecutionContext,
  params: { householdId: string; memberId: string; logDate: string },
): Promise<Array<{ log: StoredFoodLogRecord; items: StoredFoodLogItemRecord[] }>> {
  const memFallback = () => {
    const rows = Array.from(ctx.dbRuntime.memory.foodLogs.values())
      .filter(
        (r) =>
          r.householdId === params.householdId &&
          r.memberId === params.memberId &&
          r.logDate === params.logDate,
      )
      .sort((a, b) => new Date(a.loggedAt).getTime() - new Date(b.loggedAt).getTime())
    return rows.map((log) => ({
      log,
      items: ctx.dbRuntime.memory.foodLogItems.get(log.id) ?? [],
    }))
  }

  return ctx.dbRuntime.runSafe(
    async (db) => {
      if (!isUuid(params.householdId) || !isUuid(params.memberId)) {
        return memFallback()
      }
      const rows = await db
        .select()
        .from(foodLogs)
        .where(
          and(
            eq(foodLogs.householdId, params.householdId),
            eq(foodLogs.memberId, params.memberId),
            eq(foodLogs.logDate, params.logDate),
          ),
        )
        .orderBy(asc(foodLogs.loggedAt), asc(foodLogs.captureGroupIndex))

      if (rows.length === 0) return []
      const ids = rows.map((r) => r.id)
      const allItems = await db
        .select()
        .from(foodLogItems)
        .where(inArray(foodLogItems.foodLogId, ids))
        .orderBy(asc(foodLogItems.sortOrder))
      const byLog = new Map<string, StoredFoodLogItemRecord[]>()
      for (const it of allItems) {
        const list = byLog.get(it.foodLogId) ?? []
        list.push(it)
        byLog.set(it.foodLogId, list)
      }
      return rows.map((row) => ({
        log: { ...row, calibrationJson: row.calibrationJson ?? null },
        items: byLog.get(row.id) ?? [],
      }))
    },
    memFallback,
  )
}

export async function findPossibleDuplicateFoodLogs(
  ctx: ToolExecutionContext,
  params: {
    householdId: string
    memberId: string
    logDate: string
    title: string
    rawInputText?: string | null
    productId?: string | null
    targetTime?: Date
  },
): Promise<DuplicateCandidateMatch[]> {
  const existing = await listDayFoodLogsForMember(ctx, {
    householdId: params.householdId,
    memberId: params.memberId,
    logDate: params.logDate,
  })
  if (existing.length === 0) return []

  const incomingTokens = tokenizeFoodKeywords(`${params.title} ${params.rawInputText ?? ''}`)
  const matches: DuplicateCandidateMatch[] = []

  for (const { log, items } of existing) {
    const existingText = [
      log.title,
      log.rawInputText ?? '',
      ...items.map((it) => it.name),
    ].join(' ')
    const existingTokens = tokenizeFoodKeywords(existingText)

    const sameProduct = Boolean(params.productId && log.productId && params.productId === log.productId)
    let sharedCount = 0
    for (const tok of incomingTokens) {
      if (existingTokens.has(tok)) sharedCount += 1
    }
    const minLen = Math.min(incomingTokens.size, existingTokens.size)
    const overlapRatio = minLen > 0 ? sharedCount / minLen : 0

    const minutesApart =
      params.targetTime && log.loggedAt
        ? Math.abs(params.targetTime.getTime() - new Date(log.loggedAt).getTime()) / 60_000
        : null
    const closeInTime = minutesApart !== null && minutesApart <= 180

    const isLikelyDupe =
      (sameProduct && (closeInTime || minutesApart === null)) ||
      (sharedCount >= 2 && overlapRatio >= 0.5) ||
      (sharedCount >= 1 && overlapRatio >= 0.75 && (closeInTime || minLen === 1))

    if (isLikelyDupe) {
      const clock = formatClock12h(log.loggedAt, ctx.timeZone)
      const timeNote =
        minutesApart !== null && minutesApart <= 180
          ? `logged around ${clock}`
          : `already logged today at ${clock || log.logDate}`
      matches.push({
        id: log.id,
        title: log.title,
        logDate: log.logDate,
        loggedAt: formatIsoInTimeZone(log.loggedAt, ctx.timeZone),
        clockTime: clock,
        calories: Math.round(log.calories),
        proteinG: Math.round(log.proteinG * 10) / 10,
        enrichmentStatus: log.enrichmentStatus,
        url: `/log?date=${encodeURIComponent(log.logDate)}&focus=${encodeURIComponent(log.id)}`,
        reason: sameProduct ? `Same product ${timeNote}` : `Similar meal (${sharedCount} matching foods) ${timeNote}`,
      })
    }
  }

  return matches.slice(0, 4)
}

/* ============================================================================
 * Fast Capture Helper (Used by log_meal_capture & Voice Mode)
 * ============================================================================ */

export interface LogMealCaptureResult {
  ok: boolean
  error?: string
  possibleDuplicate?: boolean
  existingMatches?: DuplicateCandidateMatch[]
  primaryLog: LoggedItemSummary | null
  siblingLogs: LoggedItemSummary[]
  items: StoredFoodLogItemRecord[]
  queuedForResearch: boolean
  needsConfirmCount: number
  immediateConfirmation: string
  captureGroupId: string | null
}

export async function resolveFoodLogMemberId(
  ctx: ToolExecutionContext,
  params: { memberId?: string; memberName?: string },
): Promise<{ ok: true; memberId: string } | { ok: false; error: string }> {
  const rawMemberId = params.memberId?.trim()
  const rawName = params.memberName?.trim()
  if (!rawMemberId && !rawName) {
    return { ok: true, memberId: ctx.memberId ?? 'default-member' }
  }
  const householdId = ctx.householdId
  if (!householdId) {
    if (rawMemberId && (!ctx.memberId || rawMemberId === ctx.memberId)) {
      return { ok: true, memberId: rawMemberId }
    }
    return { ok: false, error: `Could not find a household member matching "${rawName ?? rawMemberId}".` }
  }
  const memFallback = (): Array<{ id: string; displayName: string }> => {
    const store = getAppWideMemoryStore(ctx.dbRuntime.memory)
    return [...store.householdMembers.values()]
      .filter((m) => m.householdId === householdId)
      .map((m) => ({ id: m.id, displayName: m.displayName }))
  }
  const members = await ctx.dbRuntime.runSafe(
    async (db) => {
      if (!isUuid(householdId)) return memFallback()
      return await db
        .select({ id: householdMembers.id, displayName: householdMembers.displayName })
        .from(householdMembers)
        .where(and(eq(householdMembers.householdId, householdId), isNull(householdMembers.archivedAt)))
        .orderBy(asc(householdMembers.createdAt))
    },
    memFallback,
  )
  if (rawMemberId) {
    const matched = members.find((m) => m.id === rawMemberId)
    if (matched) return { ok: true, memberId: matched.id }
    if (members.length === 0 && ctx.memberId && rawMemberId === ctx.memberId) {
      return { ok: true, memberId: rawMemberId }
    }
    return { ok: false, error: `Household member "${rawMemberId}" was not found in this household.` }
  }
  const needle = rawName!.toLowerCase()
  const exact = members.filter((m) => m.displayName.trim().toLowerCase() === needle)
  if (exact.length === 1) return { ok: true, memberId: exact[0]!.id }
  if (exact.length > 1) {
    return {
      ok: false,
      error: `Multiple family members match "${rawName}": ${exact.map((m) => m.displayName).join(', ')}. Please specify the exact member name.`,
    }
  }
  const prefix = members.filter((m) => {
    const lower = m.displayName.trim().toLowerCase()
    const firstWord = lower.split(/\s+/)[0] ?? ''
    return firstWord === needle || lower.startsWith(needle)
  })
  if (prefix.length === 1) return { ok: true, memberId: prefix[0]!.id }
  if (prefix.length > 1) {
    return {
      ok: false,
      error: `Multiple family members match "${rawName}": ${prefix.map((m) => m.displayName).join(', ')}. Please specify the exact member name.`,
    }
  }
  const partial = members.filter((m) => m.displayName.trim().toLowerCase().includes(needle))
  if (partial.length === 1) return { ok: true, memberId: partial[0]!.id }
  if (partial.length > 1) {
    return {
      ok: false,
      error: `Multiple family members match "${rawName}": ${partial.map((m) => m.displayName).join(', ')}. Please specify the exact member name.`,
    }
  }
  const names = members.map((m) => m.displayName).join(', ')
  return {
    ok: false,
    error: `Could not find a household member matching "${rawName}".${names ? ` Available members: ${names}.` : ''}`,
  }
}

export async function executeLogMealCapture(
  rawArgs: unknown,
  ctx: ToolExecutionContext,
  deps?: { enqueueSolidify?: SolidifyEnqueuer },
): Promise<LogMealCaptureResult> {
  const parsed = LogMealCaptureArgsSchema.parse(rawArgs)
  const args = { ...parsed, logDate: parsed.logDate ?? todayIsoDate(ctx.timeZone) }
  const resolvedMember = await resolveFoodLogMemberId(ctx, {
    memberId: args.memberId,
    memberName: args.memberName,
  })
  if (!resolvedMember.ok) {
    return {
      ok: false,
      error: resolvedMember.error,
      primaryLog: null,
      siblingLogs: [],
      items: [],
      queuedForResearch: false,
      needsConfirmCount: 0,
      immediateConfirmation: resolvedMember.error,
      captureGroupId: null,
    }
  }
  const effectiveMemberId = resolvedMember.memberId
  const effectiveHouseholdId = ctx.householdId ?? 'default-household'
  const now = new Date()
  const effectiveLoggedAt = parseNaturalEatenTime(args.logDate, args.eatenTime, args.loggedAt, ctx.timeZone)
  const effectiveMealSlot = args.mealSlot ?? inferMealSlotFromDate(effectiveLoggedAt, ctx.timeZone)

  // Smart duplicate check before inserting a new entry (unless user explicitly confirmed forceDuplicate: true)
  if (!args.forceDuplicate) {
    const dupes = await findPossibleDuplicateFoodLogs(ctx, {
      householdId: effectiveHouseholdId,
      memberId: effectiveMemberId,
      logDate: args.logDate,
      title: args.rawInputText,
      rawInputText: args.rawInputText,
      targetTime: effectiveLoggedAt,
    })
    if (dupes.length > 0) {
      const first = dupes[0]!
      return {
        ok: false,
        possibleDuplicate: true,
        existingMatches: dupes,
        primaryLog: null,
        siblingLogs: [],
        items: [],
        queuedForResearch: false,
        needsConfirmCount: 0,
        immediateConfirmation: `Hold on — I see "${first.title}" (${first.calories} kcal) already logged around ${first.clockTime || first.logDate}. Ask the user if they ate this again (retry with forceDuplicate: true) or meant the existing entry (${first.url}).`,
        captureGroupId: null,
      }
    }
  }

  // Stage 0 + fast decomposition
  const plan = heuristicDecomposeCapture(args.rawInputText)
  const resolvedEntries: SolidifiedEntryInput[] = []
  let needsBackgroundResearch = false

  if (args.entries && args.entries.length > 0) {
    for (const e of args.entries) {
      resolvedEntries.push(e)
      if (e.enrichmentStatus !== 'verified') needsBackgroundResearch = true
    }
  } else {
    for (const entry of plan.entries) {
      const entrySlot = entry.mealSlotHint ?? effectiveMealSlot

      if (entry.entryKind === 'meal' && entry.components.length > 0) {
        const builtComponents: SolidifiedComponentInput[] = []
        for (const comp of entry.components) {
          const localProd = await findFastLocalActiveProduct({
            dbRuntime: ctx.dbRuntime,
            householdId: ctx.householdId,
            name: comp.name,
            canonicalKey: comp.canonicalKey,
            brandHint: comp.brandHint,
          })
          const compLocks = constraintsToUserMacroLocks(comp.userConstraints, 'utterance', now.toISOString())
          if (localProd) {
            const mult = resolveProductServingMultiplier(localProd, comp.quantity, comp.unit, comp.grams)
            const scaled = multiplyServingMacros(
              {
                calories: localProd.calories,
                proteinG: localProd.proteinG,
                carbsG: localProd.carbsG,
                fatG: localProd.fatG,
                fiberG: localProd.fiberG,
                sugarG: localProd.sugarG,
                addedSugarG: localProd.addedSugarG,
                saturatedFatG: localProd.saturatedFatG,
                sodiumMg: localProd.sodiumMg,
                cholesterolMg: localProd.cholesterolMg,
                grams: localProd.servingWeightGrams,
              },
              mult.servings,
            )
            const rec = reconcileComponentMacros(scaled, compLocks, {
              quantity: comp.quantity,
              productId: localProd.id,
              productName: formatProductDisplayName(localProd.brand, localProd.name),
            })
            builtComponents.push({
              productId: localProd.id,
              name: formatProductDisplayName(localProd.brand, localProd.name),
              canonicalKey: comp.canonicalKey ?? localProd.canonicalKey,
              rawText: comp.rawText ?? comp.name,
              quantity: comp.quantity,
              unit: comp.unit,
              servings: mult.servings,
              grams: mult.grams,
              ...rec.effectiveMacros,
              enrichmentStatus: 'verified',
              matchConfidence: 'high',
              isAmbiguous: false,
              officialLabelMacrosJson: rec.officialLabelNotice,
              userLocksJson: rec.userLocks,
            })
          } else {
            needsBackgroundResearch = true
            const rec = reconcileComponentMacros(comp.estimatedMacros ?? {}, compLocks, {
              quantity: comp.quantity,
              productName: comp.name,
            })
            builtComponents.push({
              productId: null,
              name: comp.name,
              canonicalKey: comp.canonicalKey,
              rawText: comp.rawText ?? comp.name,
              quantity: comp.quantity,
              unit: comp.unit,
              servings: comp.quantity,
              grams: comp.grams ?? null,
              ...rec.effectiveMacros,
              enrichmentStatus: args.asyncResearch ? 'queued' : 'needs_confirm',
              matchConfidence: 'unresolved',
              isAmbiguous: true,
              ambiguityReason: 'Queued for background nutrition lookup',
              clarifyingQuestion: comp.clarifyingQuestion ?? `Which brand or type of ${comp.name} did you use?`,
              userLocksJson: rec.userLocks,
            })
          }
        }

        const rollup = recomputeFoodLogRollup({ servings: entry.servings, userLocksJson: {} }, builtComponents)
        const allVerified = builtComponents.every((c) => c.enrichmentStatus === 'verified')
        resolvedEntries.push({
          entryKind: 'meal',
          title: entry.title,
          mealSlot: entrySlot,
          servings: entry.servings,
          ...rollup.effectiveMacros,
          enrichmentStatus: allVerified ? 'verified' : args.asyncResearch ? 'queued' : 'needs_confirm',
          enrichmentNotes: allVerified
            ? `Matched all ${builtComponents.length} ingredients from your catalog.`
            : `Logged ${builtComponents.length} items — researching remaining nutrition details.`,
          hasAmbiguousItems: rollup.hasAmbiguousItems,
          components: builtComponents,
        })
      } else {
        const comp = entry.components[0]
        const localProd = await findFastLocalActiveProduct({
          dbRuntime: ctx.dbRuntime,
          householdId: ctx.householdId,
          name: comp?.name ?? entry.title,
          canonicalKey: comp?.canonicalKey,
          brandHint: comp?.brandHint,
        })
        const locks = constraintsToUserMacroLocks(
          [...entry.userConstraints, ...(comp?.userConstraints ?? [])],
          'utterance',
          now.toISOString(),
        )
        if (localProd) {
          const mult = resolveProductServingMultiplier(
            localProd,
            comp?.quantity ?? entry.servings,
            comp?.unit ?? 'serving',
            comp?.grams ?? null,
          )
          const scaled = multiplyServingMacros(
            {
              calories: localProd.calories,
              proteinG: localProd.proteinG,
              carbsG: localProd.carbsG,
              fatG: localProd.fatG,
              fiberG: localProd.fiberG,
              sugarG: localProd.sugarG,
              addedSugarG: localProd.addedSugarG,
              saturatedFatG: localProd.saturatedFatG,
              sodiumMg: localProd.sodiumMg,
              cholesterolMg: localProd.cholesterolMg,
              grams: localProd.servingWeightGrams,
            },
            mult.servings,
          )
          const rec = reconcileComponentMacros(scaled, locks, {
            quantity: comp?.quantity ?? entry.servings,
            productId: localProd.id,
            productName: formatProductDisplayName(localProd.brand, localProd.name),
          })
          resolvedEntries.push({
            entryKind: 'product',
            title: formatProductDisplayName(localProd.brand, localProd.name),
            mealSlot: entrySlot,
            productId: localProd.id,
            servings: mult.servings,
            grams: mult.grams,
            ...rec.effectiveMacros,
            enrichmentStatus: 'verified',
            enrichmentNotes: `Matched from local catalog (${localProd.servingSizeText}).`,
            userLocksJson: rec.userLocks,
            officialLabelMacrosJson: rec.officialLabelNotice,
          })
        } else {
          needsBackgroundResearch = true
          const rec = reconcileComponentMacros(comp?.estimatedMacros ?? {}, locks, {
            quantity: comp?.quantity ?? entry.servings,
            productName: entry.title,
          })
          resolvedEntries.push({
            entryKind: 'product',
            title: entry.title,
            mealSlot: entrySlot,
            productId: null,
            servings: comp?.quantity ?? entry.servings,
            grams: comp?.grams ?? null,
            ...rec.effectiveMacros,
            enrichmentStatus: args.asyncResearch ? 'queued' : 'needs_confirm',
            enrichmentNotes: args.asyncResearch
              ? 'Queued for background nutrition verification.'
              : 'Needs nutrition confirmation.',
            userLocksJson: rec.userLocks,
          })
        }
      }
    }
  }

  // Insert primary placeholder log L1 first, then apply idempotent transactional persistSolidifiedMealLog
  const primaryInit = resolvedEntries[0]!
  const createdPrimaryId = await ctx.dbRuntime.runSafe<string>(
    async (db) => {
      if (!isUuid(effectiveHouseholdId) || !isUuid(effectiveMemberId)) {
        throw new Error('NON_UUID_CONTEXT')
      }
      const [row] = await db
        .insert(foodLogs)
        .values({
          householdId: effectiveHouseholdId,
          memberId: effectiveMemberId,
          logDate: args.logDate,
          mealSlot: primaryInit.mealSlot ?? effectiveMealSlot,
          entryKind: primaryInit.entryKind,
          title: primaryInit.title,
          rawInputText: args.rawInputText,
          captureMethod: args.captureMethod,
          enrichmentStatus: primaryInit.enrichmentStatus,
          enrichmentNotes: primaryInit.enrichmentNotes ?? null,
          servings: primaryInit.servings,
          grams: primaryInit.grams ?? null,
          calories: primaryInit.calories,
          proteinG: primaryInit.proteinG,
          carbsG: primaryInit.carbsG,
          fatG: primaryInit.fatG,
          fiberG: primaryInit.fiberG ?? 0,
          sugarG: primaryInit.sugarG ?? 0,
          addedSugarG: primaryInit.addedSugarG ?? 0,
          saturatedFatG: primaryInit.saturatedFatG ?? 0,
          sodiumMg: primaryInit.sodiumMg ?? 0,
          cholesterolMg: primaryInit.cholesterolMg ?? 0,
          loggedAt: effectiveLoggedAt,
          updatedAt: now,
        })
        .returning()
      if (!row) throw new Error('Failed to create primary food log')
      const rec: StoredFoodLogRecord = { ...row, calibrationJson: row.calibrationJson ?? null }
      ctx.dbRuntime.memory.foodLogs.set(rec.id, rec)
      return rec.id
    },
    () => {
      const id = randomUUID()
      const rec: StoredFoodLogRecord = {
        id,
        householdId: effectiveHouseholdId,
        memberId: effectiveMemberId,
        logDate: args.logDate,
        mealSlot: primaryInit.mealSlot ?? effectiveMealSlot,
        productId: null,
        recipeId: null,
        captureGroupId: id,
        captureGroupIndex: 0,
        entryKind: primaryInit.entryKind,
        title: primaryInit.title,
        rawInputText: args.rawInputText,
        photoUrl: null,
        captureMethod: args.captureMethod,
        enrichmentStatus: primaryInit.enrichmentStatus,
        enrichmentNotes: primaryInit.enrichmentNotes ?? null,
        calibrationJson: null,
        servings: primaryInit.servings,
        grams: primaryInit.grams ?? null,
        calories: primaryInit.calories,
        proteinG: primaryInit.proteinG,
        carbsG: primaryInit.carbsG,
        fatG: primaryInit.fatG,
        fiberG: primaryInit.fiberG ?? 0,
        sugarG: primaryInit.sugarG ?? 0,
        addedSugarG: primaryInit.addedSugarG ?? 0,
        saturatedFatG: primaryInit.saturatedFatG ?? 0,
        sodiumMg: primaryInit.sodiumMg ?? 0,
        cholesterolMg: primaryInit.cholesterolMg ?? 0,
        userLocksJson: {},
        computedMacrosJson: null,
        officialLabelMacrosJson: null,
        hasAmbiguousItems: false,
        loggedAt: effectiveLoggedAt,
        updatedAt: now,
      }
      ctx.dbRuntime.memory.foodLogs.set(id, rec)
      return id
    },
  )

  const persisted = await persistSolidifiedMealLog({
    dbRuntime: ctx.dbRuntime,
    primaryLogId: createdPrimaryId,
    entries: resolvedEntries,
    forceReset: false,
  })

  if (!persisted) {
    throw new Error('Failed to persist meal capture')
  }

  const allLogs = [persisted.primaryLog, ...persisted.siblingLogs]
  for (const log of allLogs) {
    ctx.collectedLoggedItems.push(toLoggedItemSummary(log))
  }

  // Queue background Stage B research asynchronously without stalling Voice Mode!
  const enqueue = deps?.enqueueSolidify ?? registeredSolidifyEnqueuer
  const queuedForResearch = Boolean(args.asyncResearch && needsBackgroundResearch)
  if (queuedForResearch && enqueue) {
    enqueue(persisted.primaryLog.id, ctx.scope)
  }

  const titles = allLogs.map((l) => l.title)
  const titleSummary =
    titles.length === 1
      ? titles[0]!
      : `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]}`
  const totalKcal = allLogs.reduce((sum, l) => sum + Math.round(l.calories), 0)
  const needsConfirmCount = allLogs.filter((l) => l.enrichmentStatus !== 'verified').length

  const immediateConfirmation = queuedForResearch
    ? `Logged ${titleSummary} — I'm verifying the exact nutrition details in the background.`
    : totalKcal > 0
      ? `Logged ${titleSummary} (${totalKcal} kcal total).`
      : `Logged ${titleSummary} — tap to confirm any remaining details.`

  return {
    ok: true,
    primaryLog: toLoggedItemSummary(persisted.primaryLog),
    siblingLogs: persisted.siblingLogs.map(toLoggedItemSummary),
    items: persisted.primaryItems,
    queuedForResearch,
    needsConfirmCount,
    immediateConfirmation,
    captureGroupId: persisted.primaryLog.captureGroupId ?? persisted.primaryLog.id,
  }
}

/* ============================================================================
 * Exported RegisteredTools (`buildFoodLogTools`)
 * ============================================================================ */

export interface BuildFoodLogToolsDeps {
  enqueueSolidify?: SolidifyEnqueuer
}

export function buildFoodLogTools(deps?: BuildFoodLogToolsDeps): Record<string, RegisteredTool> {
  const solidifyMealLogTool: RegisteredTool = {
    name: 'solidify_meal_log',
    parameters: {
      type: 'object',
      properties: {
        logId: { type: 'string', description: 'Primary food_logs ID to update' },
        forceReset: { type: 'boolean', description: 'Force replacing locked items or confirmed siblings' },
        preserveSiblings: { type: 'boolean', description: 'Update only primary log and its items without touching siblings' },
        entries: {
          type: 'array',
          description: '1+ resolved entries: entry[0] updates primary logId; entry[1..N] upsert as captureGroup siblings',
          items: { type: 'object' },
        },
        entryKind: { type: 'string', enum: ['product', 'meal', 'recipe', 'quick_manual'] },
        productId: { type: 'string' },
        title: { type: 'string' },
        servings: { type: 'number' },
        grams: { type: 'number' },
        calories: { type: 'number' },
        proteinG: { type: 'number' },
        carbsG: { type: 'number' },
        fatG: { type: 'number' },
        fiberG: { type: 'number' },
        sugarG: { type: 'number' },
        addedSugarG: { type: 'number' },
        saturatedFatG: { type: 'number' },
        sodiumMg: { type: 'number' },
        cholesterolMg: { type: 'number' },
        enrichmentStatus: { type: 'string', enum: ['verified', 'needs_confirm', 'queued', 'researching', 'estimated'] },
        enrichmentNotes: { type: 'string' },
        components: { type: 'array', items: { type: 'object' } },
      },
      required: ['logId'],
    },
    async execute(rawArgs, ctx) {
      const args = SolidifyMealLogArgsSchema.parse(rawArgs)
      const entries: SolidifiedEntryInput[] =
        args.entries && args.entries.length > 0
          ? args.entries
          : [
              {
                entryKind: args.entryKind ?? (args.components?.length ? 'meal' : 'product'),
                title: args.title ?? 'Logged Meal',
                mealSlot: args.mealSlot,
                productId: args.productId,
                recipeId: args.recipeId,
                servings: args.servings ?? 1,
                grams: args.grams ?? null,
                calories: args.calories ?? 0,
                proteinG: args.proteinG ?? 0,
                carbsG: args.carbsG ?? 0,
                fatG: args.fatG ?? 0,
                fiberG: args.fiberG ?? 0,
                sugarG: args.sugarG ?? 0,
                addedSugarG: args.addedSugarG ?? 0,
                saturatedFatG: args.saturatedFatG ?? 0,
                sodiumMg: args.sodiumMg ?? 0,
                cholesterolMg: args.cholesterolMg ?? 0,
                enrichmentStatus: args.enrichmentStatus ?? 'verified',
                enrichmentNotes: args.enrichmentNotes ?? null,
                userLocksJson: args.userLocksJson,
                officialLabelMacrosJson: args.officialLabelMacrosJson,
                components: args.components,
              },
            ]

      const persisted = await persistSolidifiedMealLog({
        dbRuntime: ctx.dbRuntime,
        primaryLogId: args.logId,
        entries,
        forceReset: args.forceReset,
        preserveSiblings: args.preserveSiblings,
      })

      if (!persisted) {
        return { ok: false, error: `Food log ${args.logId} not found` }
      }

      const primarySummary = toLoggedItemSummary(persisted.primaryLog)
      const siblingSummaries = persisted.siblingLogs.map(toLoggedItemSummary)
      ctx.collectedLoggedItems.push(primarySummary, ...siblingSummaries)

      return {
        ok: true,
        log: primarySummary,
        items: persisted.primaryItems,
        siblingLogs: siblingSummaries,
        captureGroupId: persisted.primaryLog.captureGroupId ?? persisted.primaryLog.id,
      }
    },
  }

  const logMealCaptureTool: RegisteredTool = {
    name: 'log_meal_capture',
    parameters: {
      type: 'object',
      properties: {
        rawInputText: {
          type: 'string',
          description:
            'Natural meal capture describing one or more foods, ingredients, user-stated per-item calories, and/or drinks (do NOT append "Meal total (...)" summaries — pass clean ingredients).',
        },
        eatenTime: {
          type: 'string',
          description: 'Approximate local time eaten, e.g. "10:00", "10:30 AM", "1:15 PM", "18:30" (defaults to now)',
        },
        loggedAt: {
          type: 'string',
          description: 'Optional ISO-8601 timestamp when eaten',
        },
        forceDuplicate: {
          type: 'boolean',
          description: 'Set true ONLY after the user explicitly confirms they ate a similar meal a second time today',
        },
        mealSlot: { type: 'string', enum: ['breakfast', 'lunch', 'dinner', 'snack', 'drink'] },
        logDate: { type: 'string', description: 'YYYY-MM-DD (defaults to today)' },
        memberId: { type: 'string' },
        memberName: {
          type: 'string',
          description: 'Optional household member display name (case-insensitive) to log this meal for',
        },
        captureMethod: {
          type: 'string',
          enum: ['manual', 'db_search', 'barcode', 'photo', 'voice', 'planned_meal', 'routine'],
        },
        asyncResearch: {
          type: 'boolean',
          description:
            'Defaults to true: runs fast local catalog matching and automatically queues full nutrition research in the background for unmatched items.',
        },
      },
      required: ['rawInputText'],
    },
    async execute(rawArgs, ctx) {
      return await executeLogMealCapture(rawArgs, ctx, deps)
    },
  }

  const decomposeMealCaptureTool: RegisteredTool = {
    name: 'decompose_meal_capture',
    parameters: {
      type: 'object',
      properties: {
        rawInputText: { type: 'string', description: 'Raw meal utterance or text capture to decompose' },
      },
      required: ['rawInputText'],
    },
    async execute(rawArgs) {
      const { rawInputText } = z.object({ rawInputText: z.string().min(1) }).parse(rawArgs)
      const constraints = extractUserStatedConstraints(rawInputText)
      const plan = heuristicDecomposeCapture(rawInputText)
      return {
        ok: true,
        constraints,
        plan,
      }
    },
  }

  const saveMealItemsTool: RegisteredTool = {
    name: 'save_meal_items',
    parameters: {
      type: 'object',
      properties: {
        logId: { type: 'string' },
        title: { type: 'string' },
        enrichmentStatus: { type: 'string', enum: ['verified', 'needs_confirm'] },
        enrichmentNotes: { type: 'string' },
        components: { type: 'array', items: { type: 'object' } },
      },
      required: ['logId', 'components'],
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          logId: z.string().min(1),
          title: z.string().optional(),
          enrichmentStatus: z.enum(['verified', 'needs_confirm']).default('verified'),
          enrichmentNotes: z.string().nullable().optional(),
          components: z.array(ComponentArgSchema).min(1),
        })
        .parse(rawArgs)
      return await solidifyMealLogTool.execute(
        {
          logId: args.logId,
          preserveSiblings: true,
          entryKind: 'meal',
          title: args.title,
          enrichmentStatus: args.enrichmentStatus,
          enrichmentNotes: args.enrichmentNotes,
          components: args.components,
        },
        ctx,
      )
    },
  }

  const DEFAULT_ADULT_TARGETS = {
    dailyCalorieTarget: 2000,
    dailyProteinTargetG: 140,
    dailyCarbsTargetG: 200,
    dailyFatTargetG: 65,
    dailyFiberTargetG: 30,
  } as const

  const getDayFoodLogsTool: RegisteredTool = {
    name: 'get_day_food_logs',
    description:
      'Inspect all meals and foods logged on logDate (YYYY-MM-DD, defaults to today) along with member daily calorie/macro targets, exact remaining budget (omitted for child profiles), composed meal item summaries, and clickable /log links.',
    parameters: {
      type: 'object',
      properties: {
        logDate: { type: 'string', description: 'YYYY-MM-DD (defaults to today)' },
        memberId: { type: 'string' },
      },
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          logDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(() => todayIsoDate(ctx.timeZone)),
          memberId: z.string().optional(),
        })
        .parse(rawArgs ?? {})
      const effectiveMemberId = args.memberId ?? ctx.memberId ?? 'default-member'
      const effectiveHouseholdId = ctx.householdId ?? 'default-household'

      const memMemberFallback = (): StoredHouseholdMemberRecord | null => {
        const store = getAppWideMemoryStore(ctx.dbRuntime.memory)
        const direct = store.householdMembers.get(effectiveMemberId)
        if (direct && (!ctx.householdId || direct.householdId === effectiveHouseholdId)) return direct
        if (ctx.userId) {
          for (const m of store.householdMembers.values()) {
            if (m.householdId === effectiveHouseholdId && m.userId === ctx.userId) return m
          }
        }
        return null
      }

      const [rows, member] = await Promise.all([
        listDayFoodLogsForMember(ctx, {
          householdId: effectiveHouseholdId,
          memberId: effectiveMemberId,
          logDate: args.logDate,
        }),
        ctx.dbRuntime.runSafe<StoredHouseholdMemberRecord | null>(
          async (db) => {
            if (!isUuid(effectiveMemberId)) return memMemberFallback()
            const whereClause = isUuid(effectiveHouseholdId)
              ? and(
                  eq(householdMembers.id, effectiveMemberId),
                  eq(householdMembers.householdId, effectiveHouseholdId),
                )
              : eq(householdMembers.id, effectiveMemberId)
            const [m] = await db.select().from(householdMembers).where(whereClause).limit(1)
            if (!m) return null
            return {
              id: m.id,
              householdId: m.householdId,
              userId: m.userId ?? null,
              displayName: m.displayName,
              role: m.role,
              isManagedProfile: Boolean(m.isManagedProfile),
              birthYear: m.birthYear ?? null,
              sex: m.sex ?? null,
              heightCm: m.heightCm ?? null,
              weightKg: m.weightKg ?? null,
              activityLevel: m.activityLevel ?? null,
              goalKind: m.goalKind ?? null,
              dailyCalorieTarget: m.dailyCalorieTarget ?? null,
              dailyProteinTargetG: m.dailyProteinTargetG ?? null,
              dailyCarbsTargetG: m.dailyCarbsTargetG ?? null,
              dailyFatTargetG: m.dailyFatTargetG ?? null,
              dailyFiberTargetG: m.dailyFiberTargetG ?? null,
              allergies: m.allergies ?? [],
              dislikes: m.dislikes ?? [],
              medicalNotes: m.medicalNotes ?? [],
              dietaryPreferences: m.dietaryPreferences ?? [],
            }
          },
          memMemberFallback,
        ),
      ])

      const entries = rows.map(({ log, items }) => {
        const mappedItems = items.map((it) => ({
          id: it.id,
          name: it.name,
          quantity: it.quantity,
          unit: it.unit,
          calories: Math.round(it.calories),
          proteinG: round1(it.proteinG),
        }))
        return {
          id: log.id,
          title: log.title,
          logDate: log.logDate,
          loggedAt: formatIsoInTimeZone(log.loggedAt, ctx.timeZone),
          clockTime: formatClock12h(log.loggedAt, ctx.timeZone),
          entryKind: log.entryKind ?? 'quick_manual',
          enrichmentStatus: log.enrichmentStatus,
          servings: log.servings,
          calories: Math.round(log.calories),
          proteinG: round1(log.proteinG),
          carbsG: round1(log.carbsG),
          fatG: round1(log.fatG),
          fiberG: round1(log.fiberG),
          items: mappedItems,
          itemsSummary: mappedItems.map((it) => `${it.name} (${it.calories} kcal)`),
          url: `/log?date=${encodeURIComponent(log.logDate)}&focus=${encodeURIComponent(log.id)}`,
        }
      })

      const totals = entries.reduce(
        (acc, e) => ({
          calories: acc.calories + e.calories,
          proteinG: round1(acc.proteinG + e.proteinG),
          carbsG: round1(acc.carbsG + e.carbsG),
          fatG: round1(acc.fatG + e.fatG),
          fiberG: round1(acc.fiberG + e.fiberG),
        }),
        { calories: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0 },
      )

      const isChild = isPediatricMember(member)
      if (isChild) {
        return {
          ok: true,
          logDate: args.logDate,
          timeZone: ctx.timeZone ?? null,
          memberName: member?.displayName ?? null,
          isChildProfile: true,
          count: entries.length,
          totals,
          targets: null,
          remaining: null,
          pediatricNote:
            'Child growth-positive profile: calorie limits and calorie-deficit framing are omitted.',
          entries,
        }
      }

      const dailyCalorieTarget = member?.dailyCalorieTarget ?? DEFAULT_ADULT_TARGETS.dailyCalorieTarget
      const dailyProteinTargetG = member?.dailyProteinTargetG ?? DEFAULT_ADULT_TARGETS.dailyProteinTargetG
      const dailyCarbsTargetG = member?.dailyCarbsTargetG ?? DEFAULT_ADULT_TARGETS.dailyCarbsTargetG
      const dailyFatTargetG = member?.dailyFatTargetG ?? DEFAULT_ADULT_TARGETS.dailyFatTargetG
      const dailyFiberTargetG = member?.dailyFiberTargetG ?? DEFAULT_ADULT_TARGETS.dailyFiberTargetG

      const targets = {
        dailyCalorieTarget,
        dailyProteinTargetG,
        dailyCarbsTargetG,
        dailyFatTargetG,
        dailyFiberTargetG,
        goalKind: member?.goalKind ?? 'maintain',
        isDefault: !member || member.dailyCalorieTarget == null,
      }

      const remaining = {
        calories: Math.round(dailyCalorieTarget - totals.calories),
        proteinG: round1(dailyProteinTargetG - totals.proteinG),
        carbsG: round1(dailyCarbsTargetG - totals.carbsG),
        fatG: round1(dailyFatTargetG - totals.fatG),
        fiberG: round1(dailyFiberTargetG - totals.fiberG),
      }

      return {
        ok: true,
        logDate: args.logDate,
        timeZone: ctx.timeZone ?? null,
        memberName: member?.displayName ?? null,
        isChildProfile: false,
        count: entries.length,
        totals,
        targets,
        remaining,
        entries,
      }
    },
  }

  const updateFoodLogTool: RegisteredTool = {
    name: 'update_food_log',
    description:
      'Update an existing food log entry (title, eatenTime, servings, calories, macros, or notes) without creating a duplicate.',
    parameters: {
      type: 'object',
      properties: {
        logId: { type: 'string', description: 'UUID of the existing food log entry to update' },
        title: { type: 'string' },
        eatenTime: { type: 'string', description: 'New local time eaten, e.g. "10:00", "1:30 PM"' },
        servings: { type: 'number' },
        calories: { type: 'number' },
        proteinG: { type: 'number' },
        carbsG: { type: 'number' },
        fatG: { type: 'number' },
        fiberG: { type: 'number' },
        enrichmentStatus: { type: 'string', enum: ['verified', 'needs_confirm', 'estimated'] },
        enrichmentNotes: { type: 'string' },
      },
      required: ['logId'],
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          logId: z.string().min(1),
          title: z.string().min(1).max(300).optional(),
          eatenTime: z.string().max(64).optional(),
          servings: z.number().positive().max(100).optional(),
          calories: z.number().min(0).max(20000).optional(),
          proteinG: z.number().min(0).max(2000).optional(),
          carbsG: z.number().min(0).max(2000).optional(),
          fatG: z.number().min(0).max(2000).optional(),
          fiberG: z.number().min(0).max(500).optional(),
          enrichmentStatus: z.enum(['verified', 'needs_confirm', 'estimated']).optional(),
          enrichmentNotes: z.string().max(2000).optional(),
        })
        .parse(rawArgs)

      const now = new Date()
      const memUpdate = (): StoredFoodLogRecord | null => {
        const existing = ctx.dbRuntime.memory.foodLogs.get(args.logId)
        if (!existing) return null
        if (ctx.householdId && existing.householdId !== ctx.householdId) return null
        const nextTime = args.eatenTime
          ? parseNaturalEatenTime(existing.logDate, args.eatenTime, undefined, ctx.timeZone)
          : existing.loggedAt
        const rec: StoredFoodLogRecord = {
          ...existing,
          title: args.title ?? existing.title,
          loggedAt: nextTime,
          mealSlot: args.eatenTime ? inferMealSlotFromDate(nextTime, ctx.timeZone) : existing.mealSlot,
          servings: args.servings ?? existing.servings,
          calories: args.calories !== undefined ? Math.round(args.calories) : existing.calories,
          proteinG: args.proteinG !== undefined ? round1(args.proteinG) : existing.proteinG,
          carbsG: args.carbsG !== undefined ? round1(args.carbsG) : existing.carbsG,
          fatG: args.fatG !== undefined ? round1(args.fatG) : existing.fatG,
          fiberG: args.fiberG !== undefined ? round1(args.fiberG) : existing.fiberG,
          enrichmentStatus: args.enrichmentStatus ?? existing.enrichmentStatus,
          enrichmentNotes: args.enrichmentNotes ?? existing.enrichmentNotes,
          updatedAt: now,
        }
        ctx.dbRuntime.memory.foodLogs.set(rec.id, rec)
        return rec
      }

      const updated = await ctx.dbRuntime.runSafe<StoredFoodLogRecord | null>(
        async (db) => {
          if (!isUuid(args.logId)) return memUpdate()
          const whereClause = isUuid(ctx.householdId)
            ? and(eq(foodLogs.id, args.logId), eq(foodLogs.householdId, ctx.householdId!))
            : eq(foodLogs.id, args.logId)
          const [existing] = await db.select().from(foodLogs).where(whereClause).limit(1)
          if (!existing) return null
          const nextTime = args.eatenTime
            ? parseNaturalEatenTime(existing.logDate, args.eatenTime, undefined, ctx.timeZone)
            : undefined
          const [saved] = await db
            .update(foodLogs)
            .set({
              ...(args.title !== undefined ? { title: args.title } : {}),
              ...(nextTime ? { loggedAt: nextTime, mealSlot: inferMealSlotFromDate(nextTime, ctx.timeZone) } : {}),
              ...(args.servings !== undefined ? { servings: args.servings } : {}),
              ...(args.calories !== undefined ? { calories: Math.round(args.calories) } : {}),
              ...(args.proteinG !== undefined ? { proteinG: round1(args.proteinG) } : {}),
              ...(args.carbsG !== undefined ? { carbsG: round1(args.carbsG) } : {}),
              ...(args.fatG !== undefined ? { fatG: round1(args.fatG) } : {}),
              ...(args.fiberG !== undefined ? { fiberG: round1(args.fiberG) } : {}),
              ...(args.enrichmentStatus !== undefined ? { enrichmentStatus: args.enrichmentStatus } : {}),
              ...(args.enrichmentNotes !== undefined ? { enrichmentNotes: args.enrichmentNotes } : {}),
              updatedAt: now,
            })
            .where(eq(foodLogs.id, existing.id))
            .returning()
          if (!saved) return null
          const rec: StoredFoodLogRecord = { ...saved, calibrationJson: saved.calibrationJson ?? null }
          ctx.dbRuntime.memory.foodLogs.set(rec.id, rec)
          return rec
        },
        memUpdate,
      )

      if (!updated) return { ok: false, error: `Food log ${args.logId} not found.` }
      const summary = toLoggedItemSummary(updated)
      ctx.collectedLoggedItems.push(summary)
      return {
        ok: true,
        log: summary,
        clockTime: formatClock12h(updated.loggedAt, ctx.timeZone),
        url: `/log?date=${encodeURIComponent(updated.logDate)}&focus=${encodeURIComponent(updated.id)}`,
      }
    },
  }

  const deleteFoodLogTool: RegisteredTool = {
    name: 'delete_food_log',
    description:
      'Delete an accidental or duplicate food log entry by logId (cascades its meal items). Always verifies household ownership first.',
    parameters: {
      type: 'object',
      properties: {
        logId: { type: 'string', description: 'UUID of the food log entry to delete' },
        reason: { type: 'string', description: 'Optional short reason for removing the entry' },
      },
      required: ['logId'],
    },
    async execute(rawArgs, ctx) {
      const args = z
        .object({
          logId: z.string().min(1),
          reason: z.string().max(400).optional(),
        })
        .parse(rawArgs)

      const memDelete = (): { id: string; title: string; logDate: string } | null => {
        const existing = ctx.dbRuntime.memory.foodLogs.get(args.logId)
        if (!existing) return null
        if (ctx.householdId && existing.householdId !== ctx.householdId) return null
        ctx.dbRuntime.memory.foodLogs.delete(existing.id)
        ctx.dbRuntime.memory.foodLogItems.delete(existing.id)
        return { id: existing.id, title: existing.title, logDate: existing.logDate }
      }

      const deleted = await ctx.dbRuntime.runSafe<{ id: string; title: string; logDate: string } | null>(
        async (db) => {
          if (!isUuid(args.logId)) return memDelete()
          const whereClause = isUuid(ctx.householdId)
            ? and(eq(foodLogs.id, args.logId), eq(foodLogs.householdId, ctx.householdId!))
            : eq(foodLogs.id, args.logId)
          const [existing] = await db
            .select({ id: foodLogs.id, title: foodLogs.title, logDate: foodLogs.logDate })
            .from(foodLogs)
            .where(whereClause)
            .limit(1)
          if (!existing) return null
          await db.delete(foodLogs).where(eq(foodLogs.id, existing.id))
          ctx.dbRuntime.memory.foodLogs.delete(existing.id)
          ctx.dbRuntime.memory.foodLogItems.delete(existing.id)
          return existing
        },
        memDelete,
      )

      if (!deleted) {
        return { ok: false, error: `Food log ${args.logId} not found.` }
      }

      return {
        ok: true,
        deletedId: deleted.id,
        title: deleted.title,
        logDate: deleted.logDate,
        ...(args.reason ? { reason: args.reason } : {}),
      }
    },
  }

  return {
    solidify_meal_log: solidifyMealLogTool,
    log_meal_capture: logMealCaptureTool,
    decompose_meal_capture: decomposeMealCaptureTool,
    save_meal_items: saveMealItemsTool,
    get_day_food_logs: getDayFoodLogsTool,
    update_food_log: updateFoodLogTool,
    delete_food_log: deleteFoodLogTool,
  }
}

export { toProductCardSummary, ProductKindSchema }
