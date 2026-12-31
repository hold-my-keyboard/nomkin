/**
 * Pipeline 2 — Promote-to-Global Canonicalizer & Dedup Engine.
 *
 * Implements Section 4.3 of cookbook-wiki-smart-meals.md:
 * - Step 1: Deterministic title normalization (strip possessive family prefix like
 *   "Ryan's ... #1" while preserving `variantDisplayName`), brand stripping from
 *   ingredients while preserving `sourceIngredientId`, SHA-256 ingredient & anchor
 *   fingerprinting, private-data audit, and unresolved 0-kcal / missing-grams warnings.
 * - Step 2: Parallel Postgres exact hash + GIN `ingredient_core_keys` overlap +
 *   Meilisearch `scope = "global"` fuzzy search + `dish_families` taxonomy load.
 * - Step 3: Day-1 Empty Global Guard (when `candidates.length === 0`, deterministically
 *   locks `verdict = 'distinct_dish'` with zero hallucinated variant matches!), else
 *   structured JSON turn (`recipe-canonicalizer`, 0 tools, `effort: 'low'`) with
 *   deterministic offline fallback, strict server-side candidate ID validation, and
 *   exact DB-computed macro deltas.
 */

import { and, asc, eq, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Context as PiContext, SimpleStreamOptions } from '@earendil-works/pi-ai'
import { BUILTIN_CHAT_PROVIDERS, clampEffort, isResearchProviderId } from '@meal-plan/ai'
import type { SecretScope } from '@meal-plan/ai/secrets'
import {
  MEILI_INDEXES,
  dishFamilies,
  householdRecipeBindings,
  products,
  recipeIngredients,
  recipes,
} from '@meal-plan/db'
import {
  computeRecipeFingerprint,
  isStapleIngredientKey,
  normalizeCanonicalIngredientKey,
  parseTypedIngredientLine,
  scorePromotionCandidate,
  stripPossessiveTitleNoise,
  type PromotionScoreResult,
} from '@meal-plan/domain'
import { isUuid, type AgentDbRuntime } from './db'
import type { AgentDocsManager } from './docs'
import { parseProviderScope, type ProviderManager } from './providers'

/* ============================================================================
 * Public Types & Contracts
 * ============================================================================ */

export type CanonicalizeVerdict = 'distinct_dish' | 'variant' | 'same_recipe_wiki_tip'
export type RecommendedPromoteAction = 'new_canonical' | 'linked_variant' | 'wiki_merge'

export interface CanonicalPreviewIngredient {
  sourceIngredientId: string | null
  sortOrder: number
  groupName: string | null
  originalName: string
  canonicalName: string
  canonicalKey: string
  quantity: number | null
  quantityMax: number | null
  unit: string | null
  amountText: string
  packageSizeText: string | null
  grams: number | null
  prepNote: string | null
  isOptional: boolean
  isStaple: boolean
  wasBrandStripped: boolean
  strippedProductId: string | null
  strippedProductLabel: string | null
  fallbackCalories: number
  fallbackProteinG: number
  fallbackCarbsG: number
  fallbackFatG: number
  fallbackFiberG: number
  fallbackSugarG: number
  fallbackAddedSugarG: number
  fallbackSaturatedFatG: number
  fallbackSodiumMg: number
  fallbackSource: string
}

export interface UnresolvedIngredientWarning {
  sourceIngredientId: string | null
  canonicalName: string
  canonicalKey: string
  reason: 'zero_calories' | 'missing_grams' | 'zero_calories_and_missing_grams'
  message: string
}

export interface StrippedPrivateItem {
  kind: 'member_tweaks' | 'local_product_binding' | 'source_food_log' | 'household_scope'
  label: string
  detail: string
}

export interface PromotionCandidateMatch {
  recipeId: string
  title: string
  slug: string | null
  dishFamilyId: string | null
  dishFamilyName: string | null
  canonicalRecipeId: string | null
  currentRevision: number
  imageUrl: string | null
  servings: number
  caloriesPerServing: number
  proteinPerServingG: number
  carbsPerServingG: number
  fatPerServingG: number
  fiberPerServingG: number
  macroDelta: {
    calories: number
    proteinG: number
    carbsG: number
    fatG: number
    fiberG: number
  }
  score: PromotionScoreResult
  retrievedVia: Array<'exact_fingerprint' | 'exact_anchor' | 'core_keys_gin' | 'meilisearch'>
}

export interface DishFamilyOption {
  id: string
  parentId: string | null
  nodeKind: 'category' | 'dish_family'
  slug: string
  path: string
  depth: number
  name: string
  aliases: string[]
}

export interface PromoteAnalysisResult {
  ok: true
  sourceRecipeId: string
  sourceTitle: string
  variantDisplayName: string
  isEmptyGlobalCatalog: boolean
  allowVariantOrWikiMerge: boolean
  verdict: CanonicalizeVerdict
  recommendedAction: RecommendedPromoteAction
  matchedCanonicalRecipeId: string | null
  matchedCanonicalTitle: string | null
  suggestedDishFamilyId: string | null
  suggestedDishFamilyName: string | null
  suggestedDishFamilyPath: string | null
  variantDiffSummary: string | null
  suggestedWikiTip: string | null
  rationale: string
  confidence: number
  usedAiJudge: boolean
  fingerprint: {
    ingredientFingerprint: string
    anchorFingerprint: string
    coreKeys: string[]
    anchorKeys: string[]
  }
  globalPreview: {
    canonicalTitle: string
    summary: string | null
    servings: number
    prepMinutes: number | null
    cookMinutes: number | null
    effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
    equipmentTags: string[]
    tags: string[]
    allergens: string[]
    stepsJson: string[]
    wikiMarkdown: string
    ingredients: CanonicalPreviewIngredient[]
    strippedPrivateItems: StrippedPrivateItem[]
    strippedLocalProductCount: number
    perServingMacros: {
      calories: number
      proteinG: number
      carbsG: number
      fatG: number
      fiberG: number
      sugarG: number
      addedSugarG: number
      saturatedFatG: number
      sodiumMg: number
    }
  }
  unresolvedWarnings: UnresolvedIngredientWarning[]
  candidates: PromotionCandidateMatch[]
  dishFamilies: DishFamilyOption[]
}

export type PromoteAnalysisError = {
  ok: false
  status: number
  error: string
}

export type CanonicalizeStreamEvent =
  | { type: 'step'; step: number; totalSteps: number; stage: 'normalize' | 'retrieve' | 'judge'; label: string; status: 'running' | 'done'; detail?: string }
  | { type: 'activity'; message: string; stage?: string }
  | { type: 'analysis'; result: PromoteAnalysisResult }

export interface CanonicalizeRecipeInput {
  recipeId: string
  householdId: string
  scope?: SecretScope
  signal?: AbortSignal
  onEvent?: (event: CanonicalizeStreamEvent) => void
}

export interface RecipeCanonicalizer {
  analyzePromotion(input: CanonicalizeRecipeInput): Promise<PromoteAnalysisResult | PromoteAnalysisError>
}

/* ============================================================================
 * Pure Deterministic Normalization & Taxonomy Helpers (Exported for Tests)
 * ============================================================================ */

const BRAND_DISPLAY_STRIP_RE = new RegExp(
  '\\b(?:' +
    [
      'kirkland(?:\\s+signature)?',
      'great\\s+value',
      "member['’]?s\\s+mark",
      "trader\\s+joe['’]?s",
      'good\\s*&\\s*gather',
      'market\\s+pantry',
      'simple\\s+truth(?:\\s+organic)?',
      'kroger',
      'aldi',
      'meijer',
      'walmart',
      'costco',
      "martin['’]?s",
      "duke['’]?s?",
      "hellmann['’]?s?",
      'best\\s+foods',
      'kraft',
      'heinz',
      'starkist',
      'bumble\\s+bee',
      'chicken\\s+of\\s+the\\s+sea',
      'wild\\s+planet',
      'chobani',
      'fage',
      'oikos',
      'dannon',
      'fairlife',
      "nature['’]?s\\s+own",
      "dave['’]?s\\s+killer(?:\\s+bread)?",
      'sara\\s+lee',
      'wonder',
      'arnold',
      'oroweat',
      'thomas',
      'mission',
      'ole\\s+xtreme\\s+wellness',
      'tyson',
      'perdue',
      'foster\\s+farms',
      'oscar\\s+mayer',
      "boar['’]?s\\s+head",
      'hillshire\\s+farm',
      'tillamook',
      'sargento',
      'cabot',
      'philadelphia',
      'kerrygold',
      'land\\s+o\\s+lakes',
      'barilla',
      "rao['’]?s?",
      'bertolli',
      'colavita',
      'pam',
      "eggland['’]?s\\s+best",
      'vital\\s+farms',
    ].join('|') +
    ')\\b',
  'gi',
)

const TITLE_SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with'])

export function toSmartTitleCase(raw: string): string {
  const words = raw.trim().split(/\s+/).filter(Boolean)
  return words
    .map((word, idx) => {
      const lower = word.toLowerCase()
      if (idx > 0 && idx < words.length - 1 && TITLE_SMALL_WORDS.has(lower)) {
        return lower
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1)
    })
    .join(' ')
}

/**
 * Strips leading possessive family prefixes & trailing variant counters
 * ("Ryan's Tuna Fish Sandwich #1" -> "Tuna Fish Sandwich") while keeping
 * readable culinary casing.
 */
export function buildCanonicalTitleSuggestion(originalTitle: string): {
  canonicalTitle: string
  variantDisplayName: string
  retrievalQuery: string
} {
  const variantDisplayName = originalTitle.trim()
  let cleaned = variantDisplayName
    .replace(/^[A-Za-z]+['’]s\s+/i, '')
    .replace(/^(?:my|our|mom['’]?s|dad['’]?s|family['’]?s?)\s+/i, '')
    .replace(/\s*(?:#\d+|\bv\d+\b|\(\s*(?:version|v)\s*\d+\s*\))\s*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned) cleaned = variantDisplayName
  const retrievalQuery = stripPossessiveTitleNoise(cleaned) || cleaned.toLowerCase()
  const canonicalTitle = toSmartTitleCase(cleaned)
  return { canonicalTitle, variantDisplayName, retrievalQuery }
}

/**
 * Strips retail brand names from an ingredient display string so Global recipes
 * remain store-agnostic while retaining culinary qualifiers (e.g. "Duke's Light Mayonnaise"
 * -> "Light Mayonnaise").
 */
export function stripBrandsFromIngredientName(
  rawName: string,
  extraBrand?: string | null,
): { canonicalName: string; canonicalKey: string; wasBrandStripped: boolean } {
  let working = rawName.trim()
  const before = working

  if (extraBrand && extraBrand.trim().length >= 2) {
    const escaped = extraBrand.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    working = working.replace(new RegExp(`\\b${escaped}(?:['’]s)?\\b`, 'gi'), ' ')
  }

  working = working
    .replace(BRAND_DISPLAY_STRIP_RE, ' ')
    .replace(/\b(?:brand|signature|select|original\s+recipe)\b/gi, ' ')
    .replace(/^[,\-–—\s]+|[,\-–—\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  const canonicalKey = normalizeCanonicalIngredientKey(working || rawName)
  if (!working) {
    working = canonicalKey.replace(/_/g, ' ') || rawName.trim()
  }

  const normalizedAfter = working.replace(/\s+/g, ' ').trim()
  const wasBrandStripped =
    normalizedAfter.toLowerCase() !== before.replace(/\s+/g, ' ').trim().toLowerCase()

  return {
    canonicalName: normalizedAfter,
    canonicalKey: canonicalKey || 'ingredient',
    wasBrandStripped,
  }
}

/**
 * Deterministically picks the best matching `dish_families` node using title tokens,
 * aliases, and ingredient core keys. Prefers concrete `dish_family` leaves over top-level
 * categories when scores are close.
 */
export function matchDishFamilyDeterministically(
  title: string,
  coreKeys: readonly string[],
  families: readonly DishFamilyOption[],
): DishFamilyOption | null {
  if (!families.length) return null
  const cleanTitle = stripPossessiveTitleNoise(title)
  const titleTokens = new Set(cleanTitle.split(/\s+/).filter((t) => t.length > 1))
  const keyTokens = new Set(
    coreKeys.flatMap((k) => k.toLowerCase().split(/[_\s-]+/)).filter((t) => t.length > 1),
  )

  let best: DishFamilyOption | null = null
  let bestScore = 0

  for (const fam of families) {
    const candidates = [fam.name, ...fam.aliases].map((s) => s.toLowerCase().trim()).filter(Boolean)
    let score = 0

    for (const phrase of candidates) {
      if (cleanTitle.includes(phrase)) {
        score = Math.max(score, 10 + phrase.length * 0.1)
      }
      const words = phrase.split(/[^a-z0-9]+/).filter((w) => w.length > 2)
      if (words.length > 0) {
        let titleHits = 0
        let keyHits = 0
        for (const w of words) {
          const singular = w.endsWith('s') && w.length > 3 ? w.slice(0, -1) : w
          if (titleTokens.has(w) || titleTokens.has(singular)) titleHits++
          if (keyTokens.has(w) || keyTokens.has(singular)) keyHits++
        }
        const phraseScore = (titleHits / words.length) * 6 + (keyHits / words.length) * 3.5
        score = Math.max(score, phraseScore)
      }
    }

    if (score > 0 && fam.nodeKind === 'dish_family') {
      score += 1.25
    }

    if (score > bestScore) {
      bestScore = score
      best = fam
    }
  }

  return bestScore >= 1.5 ? best : null
}

const AiCanonicalizerJudgmentSchema = z.object({
  verdict: z.enum(['distinct_dish', 'variant', 'same_recipe_wiki_tip']),
  matchedCanonicalRecipeId: z.string().nullable().optional(),
  suggestedCanonicalTitle: z.string().min(1).max(200).optional(),
  suggestedDishFamilyId: z.string().nullable().optional(),
  variantDiffSummary: z.string().max(400).nullable().optional(),
  suggestedWikiTip: z.string().max(1200).nullable().optional(),
  rationale: z.string().max(800).optional(),
  confidence: z.number().min(0).max(1).optional(),
})

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced?.[1]?.trim() ?? trimmed
  const first = body.indexOf('{')
  const last = body.lastIndexOf('}')
  if (first === -1 || last === -1 || last <= first) return null
  try {
    const parsed = JSON.parse(body.slice(first, last + 1))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function verdictToAction(verdict: CanonicalizeVerdict): RecommendedPromoteAction {
  if (verdict === 'same_recipe_wiki_tip') return 'wiki_merge'
  if (verdict === 'variant') return 'linked_variant'
  return 'new_canonical'
}

function actionToVerdict(action: PromotionScoreResult['suggestedAction']): CanonicalizeVerdict {
  if (action === 'wiki_merge') return 'same_recipe_wiki_tip'
  if (action === 'linked_variant') return 'variant'
  return 'distinct_dish'
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

/* ============================================================================
 * Main Canonicalizer Factory
 * ============================================================================ */

export function createRecipeCanonicalizer(params: {
  dbRuntime: AgentDbRuntime
  providers: ProviderManager
  docsManager?: AgentDocsManager
}): RecipeCanonicalizer {
  const { dbRuntime, providers, docsManager } = params

  async function resolveAiModelForCanonicalizer(scope: SecretScope) {
    const agentCfg = await providers.getAgentConfig('recipe-canonicalizer')
    const providerId = agentCfg?.providerId?.trim() || ''
    const modelId = agentCfg?.modelId?.trim() || ''

    const tryScope = async (targetScope: SecretScope) => {
      let effectiveModel = modelId
      if (providerId) {
        const row = await providers.getProviderRecord(providerId, targetScope)
        const cached = row?.configJson?.modelIds?.filter(Boolean) ?? []
        if (cached.length > 0 && !cached.includes(effectiveModel)) {
          effectiveModel = row?.configJson?.defaultModel?.trim() || cached[0]!
        }
        const direct = await providers.resolveChatExecution(providerId, effectiveModel, targetScope)
        if (direct.ok) return direct
      }

      const rows = await providers.listProviderRecords('chat', targetScope)
      const readyRows = rows
        .filter((r) => r.enabled && !isResearchProviderId(r.id))
        .sort((a, b) => (b.verified ? 1 : 0) - (a.verified ? 1 : 0))
      for (const candidate of readyRows) {
        const builtin = BUILTIN_CHAT_PROVIDERS.find((p) => p.id === candidate.id)
        const candModel = (
          candidate.configJson?.defaultModel ||
          candidate.configJson?.modelIds?.[0] ||
          builtin?.fallbackModels[0]?.id ||
          effectiveModel
        ).trim()
        if (!candModel) continue
        const attempt = await providers.resolveChatExecution(candidate.id, candModel, targetScope)
        if (attempt.ok) return attempt
      }
      return null
    }

    if (scope === 'site') {
      if (!providerId || !modelId) return null
      return await tryScope('site')
    }
    return (await tryScope(scope)) ?? (providerId && modelId ? await tryScope('site') : null)
  }

  async function analyzePromotion(
    input: CanonicalizeRecipeInput,
  ): Promise<PromoteAnalysisResult | PromoteAnalysisError> {
    const emit = (ev: CanonicalizeStreamEvent) => {
      if (!input.signal?.aborted) input.onEvent?.(ev)
    }

    if (!input.recipeId || !input.householdId) {
      return { ok: false, status: 400, error: 'recipeId and householdId are required' }
    }

    emit({
      type: 'step',
      step: 1,
      totalSteps: 3,
      stage: 'normalize',
      label: 'Normalizing recipe & stripping local store brands',
      status: 'running',
    })

    // --- Step 1: Load source recipe, ingredients, bindings, and bound products ---
    const loadedSource = await dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(input.recipeId) || !isUuid(input.householdId)) return null
        const [recipeRow] = await db
          .select()
          .from(recipes)
          .where(and(eq(recipes.id, input.recipeId), isNull(recipes.archivedAt)))
          .limit(1)
        if (!recipeRow) return null

        const ingRows = await db
          .select()
          .from(recipeIngredients)
          .where(eq(recipeIngredients.recipeId, recipeRow.id))
          .orderBy(asc(recipeIngredients.sortOrder))

        const bindingRows = await db
          .select()
          .from(householdRecipeBindings)
          .where(
            and(
              eq(householdRecipeBindings.householdId, input.householdId),
              eq(householdRecipeBindings.recipeId, recipeRow.id),
            ),
          )

        const productIds = new Set<string>()
        for (const i of ingRows) {
          if (i.defaultProductId) productIds.add(i.defaultProductId)
        }
        for (const b of bindingRows) {
          if (b.productId) productIds.add(b.productId)
        }

        const productMap = new Map<string, typeof products.$inferSelect>()
        if (productIds.size > 0) {
          const prodRows = await db
            .select()
            .from(products)
            .where(sql`${products.id} = ANY(${[...productIds]})`)
          for (const p of prodRows) productMap.set(p.id, p)
        }

        return { recipeRow, ingRows, bindingRows, productMap }
      },
      () => {
        const memRecipe = dbRuntime.memory.recipes.find((r) => r.id === input.recipeId)
        if (!memRecipe) return null
        const memIngs = dbRuntime.memory.recipeIngredients.get(memRecipe.id) ?? []
        const memBindings = (dbRuntime.memory.householdRecipeBindings.get(memRecipe.id) ?? []).filter(
          (b) => b.householdId === input.householdId,
        )
        const productMap = new Map<string, { id: string; name: string; brand: string | null; calories: number; proteinG: number; carbsG: number; fatG: number; fiberG: number; sugarG: number; addedSugarG: number; saturatedFatG: number; sodiumMg: number }>()
        for (const [id, p] of dbRuntime.memory.products) {
          productMap.set(id, p)
        }
        return {
          recipeRow: {
            id: memRecipe.id,
            householdId: memRecipe.householdId,
            scope: memRecipe.scope ?? (memRecipe.householdId ? 'household' : 'global'),
            slug: memRecipe.slug ?? null,
            title: memRecipe.title,
            summary: memRecipe.summary ?? null,
            dishFamilyId: memRecipe.dishFamilyId ?? null,
            canonicalRecipeId: memRecipe.canonicalRecipeId ?? null,
            sourceFoodLogId: null as string | null,
            servings: memRecipe.servings,
            prepMinutes: memRecipe.prepMinutes,
            cookMinutes: memRecipe.cookMinutes,
            effortLevel: memRecipe.effortLevel,
            equipmentTags: memRecipe.equipmentTags,
            tags: memRecipe.tags ?? [],
            allergens: [] as string[],
            ingredientsJson: memRecipe.ingredientsJson,
            stepsJson: memRecipe.stepsJson,
            memberTweaksJson: memRecipe.memberTweaksJson,
            wikiMarkdown: memRecipe.wikiMarkdown ?? '',
            caloriesPerServing: memRecipe.caloriesPerServing,
            proteinPerServingG: memRecipe.proteinPerServingG,
            carbsPerServingG: memRecipe.carbsPerServingG,
            fatPerServingG: memRecipe.fatPerServingG,
            fiberPerServingG: memRecipe.fiberPerServingG,
            sugarPerServingG: 0,
            addedSugarPerServingG: 0,
            saturatedFatPerServingG: 0,
            sodiumPerServingMg: 0,
          },
          ingRows: memIngs,
          bindingRows: memBindings,
          productMap,
        }
      },
    )

    if (!loadedSource) {
      return { ok: false, status: 404, error: 'Recipe not found' }
    }

    const { recipeRow, ingRows, bindingRows, productMap } = loadedSource
    if (recipeRow.scope === 'global' || recipeRow.householdId === null) {
      return { ok: false, status: 400, error: 'Recipe is already published in the Global Official Cookbook.' }
    }
    if (recipeRow.householdId !== input.householdId) {
      return { ok: false, status: 404, error: 'Recipe not found' }
    }

    const { canonicalTitle, variantDisplayName, retrievalQuery } = buildCanonicalTitleSuggestion(recipeRow.title)
    const bindingsByIngId = new Map(bindingRows.map((b) => [b.recipeIngredientId, b]))

    const previewIngredients: CanonicalPreviewIngredient[] = []
    const unresolvedWarnings: UnresolvedIngredientWarning[] = []
    let strippedLocalProductCount = 0

    if (ingRows.length > 0) {
      for (let idx = 0; idx < ingRows.length; idx++) {
        const ing = ingRows[idx]!
        const binding = bindingsByIngId.get(ing.id)
        const boundProductId = binding?.productId ?? ing.defaultProductId ?? null
        const prod = boundProductId ? productMap.get(boundProductId) : undefined
        if (boundProductId) strippedLocalProductCount++

        const stripped = stripBrandsFromIngredientName(ing.canonicalName, prod?.brand)
        const canonicalKey = ing.canonicalKey?.trim().toLowerCase() || stripped.canonicalKey
        const isStaple = Boolean(ing.isStaple) || isStapleIngredientKey(canonicalKey)

        const fallbackCalories =
          Number(ing.fallbackCalories ?? 0) > 0
            ? Math.round(Number(ing.fallbackCalories))
            : prod
              ? Math.round(Number(prod.calories ?? 0))
              : 0
        const fallbackProteinG =
          Number(ing.fallbackProteinG ?? 0) > 0
            ? round1(Number(ing.fallbackProteinG))
            : prod
              ? round1(Number(prod.proteinG ?? 0))
              : 0
        const fallbackCarbsG =
          Number(ing.fallbackCarbsG ?? 0) > 0
            ? round1(Number(ing.fallbackCarbsG))
            : prod
              ? round1(Number(prod.carbsG ?? 0))
              : 0
        const fallbackFatG =
          Number(ing.fallbackFatG ?? 0) > 0
            ? round1(Number(ing.fallbackFatG))
            : prod
              ? round1(Number(prod.fatG ?? 0))
              : 0
        const fallbackFiberG =
          Number(ing.fallbackFiberG ?? 0) > 0
            ? round1(Number(ing.fallbackFiberG))
            : prod
              ? round1(Number(prod.fiberG ?? 0))
              : 0
        const fallbackSugarG =
          Number(ing.fallbackSugarG ?? 0) > 0
            ? round1(Number(ing.fallbackSugarG))
            : prod
              ? round1(Number(prod.sugarG ?? 0))
              : 0
        const fallbackAddedSugarG =
          Number(ing.fallbackAddedSugarG ?? 0) > 0
            ? round1(Number(ing.fallbackAddedSugarG))
            : prod
              ? round1(Number(prod.addedSugarG ?? 0))
              : 0
        const fallbackSaturatedFatG =
          Number(ing.fallbackSaturatedFatG ?? 0) > 0
            ? round1(Number(ing.fallbackSaturatedFatG))
            : prod
              ? round1(Number(prod.saturatedFatG ?? 0))
              : 0
        const fallbackSodiumMg =
          Number(ing.fallbackSodiumMg ?? 0) > 0
            ? Math.round(Number(ing.fallbackSodiumMg))
            : prod
              ? Math.round(Number(prod.sodiumMg ?? 0))
              : 0

        previewIngredients.push({
          sourceIngredientId: ing.id,
          sortOrder: ing.sortOrder ?? idx,
          groupName: ing.groupName ?? null,
          originalName: ing.canonicalName,
          canonicalName: stripped.canonicalName,
          canonicalKey,
          quantity: ing.quantity ?? null,
          quantityMax: ing.quantityMax ?? null,
          unit: ing.unit ?? null,
          amountText: ing.amountText || '1',
          packageSizeText: ing.packageSizeText ?? null,
          grams: ing.grams ?? null,
          prepNote: ing.prepNote ?? null,
          isOptional: Boolean(ing.isOptional),
          isStaple,
          wasBrandStripped: stripped.wasBrandStripped || Boolean(boundProductId),
          strippedProductId: boundProductId,
          strippedProductLabel: prod ? [prod.brand, prod.name].filter(Boolean).join(' ') : null,
          fallbackCalories,
          fallbackProteinG,
          fallbackCarbsG,
          fallbackFatG,
          fallbackFiberG,
          fallbackSugarG,
          fallbackAddedSugarG,
          fallbackSaturatedFatG,
          fallbackSodiumMg,
          fallbackSource: ing.fallbackSource ?? (prod ? 'promoted_baseline' : 'manual_estimate'),
        })

        if (!isStaple) {
          const zeroCal = fallbackCalories <= 0
          const missingGrams = ing.grams === null || ing.grams === undefined || Number(ing.grams) <= 0
          if (zeroCal || missingGrams) {
            unresolvedWarnings.push({
              sourceIngredientId: ing.id,
              canonicalName: stripped.canonicalName,
              canonicalKey,
              reason:
                zeroCal && missingGrams
                  ? 'zero_calories_and_missing_grams'
                  : zeroCal
                    ? 'zero_calories'
                    : 'missing_grams',
              message:
                zeroCal && missingGrams
                  ? `"${stripped.canonicalName}" has 0 kcal and no gram weight — baseline global macros may be understated.`
                  : zeroCal
                    ? `"${stripped.canonicalName}" has 0 kcal fallback nutrition — verify macros before promoting.`
                    : `"${stripped.canonicalName}" has no gram weight — serving conversions may be approximate.`,
            })
          }
        }
      }
    } else if (Array.isArray(recipeRow.ingredientsJson)) {
      for (let idx = 0; idx < recipeRow.ingredientsJson.length; idx++) {
        const legacy = recipeRow.ingredientsJson[idx]!
        const line = legacy.amount && legacy.amount !== '1' ? `${legacy.amount} ${legacy.name}` : legacy.name
        const parsed = parseTypedIngredientLine(line)
        const prod = legacy.productId ? productMap.get(legacy.productId) : undefined
        if (legacy.productId) strippedLocalProductCount++
        const stripped = stripBrandsFromIngredientName(parsed.canonicalName || legacy.name, prod?.brand)
        const isStaple = parsed.isStaple || isStapleIngredientKey(stripped.canonicalKey)
        const grams = legacy.grams ?? parsed.grams ?? null
        const fallbackCalories = prod ? Math.round(Number(prod.calories ?? 0)) : 0

        previewIngredients.push({
          sourceIngredientId: null,
          sortOrder: idx,
          groupName: null,
          originalName: legacy.name,
          canonicalName: stripped.canonicalName,
          canonicalKey: stripped.canonicalKey,
          quantity: parsed.quantity,
          quantityMax: parsed.quantityMax,
          unit: parsed.unit,
          amountText: legacy.amount || parsed.amountText || '1',
          packageSizeText: parsed.packageSizeText,
          grams,
          prepNote: parsed.prepNote,
          isOptional: parsed.isOptional,
          isStaple,
          wasBrandStripped: stripped.wasBrandStripped || Boolean(legacy.productId),
          strippedProductId: legacy.productId ?? null,
          strippedProductLabel: prod ? [prod.brand, prod.name].filter(Boolean).join(' ') : null,
          fallbackCalories,
          fallbackProteinG: prod ? round1(Number(prod.proteinG ?? 0)) : 0,
          fallbackCarbsG: prod ? round1(Number(prod.carbsG ?? 0)) : 0,
          fallbackFatG: prod ? round1(Number(prod.fatG ?? 0)) : 0,
          fallbackFiberG: prod ? round1(Number(prod.fiberG ?? 0)) : 0,
          fallbackSugarG: prod ? round1(Number(prod.sugarG ?? 0)) : 0,
          fallbackAddedSugarG: prod ? round1(Number(prod.addedSugarG ?? 0)) : 0,
          fallbackSaturatedFatG: prod ? round1(Number(prod.saturatedFatG ?? 0)) : 0,
          fallbackSodiumMg: prod ? Math.round(Number(prod.sodiumMg ?? 0)) : 0,
          fallbackSource: prod ? 'promoted_baseline' : 'legacy_json',
        })

        if (!isStaple && (fallbackCalories <= 0 || !grams)) {
          unresolvedWarnings.push({
            sourceIngredientId: null,
            canonicalName: stripped.canonicalName,
            canonicalKey: stripped.canonicalKey,
            reason:
              fallbackCalories <= 0 && !grams
                ? 'zero_calories_and_missing_grams'
                : fallbackCalories <= 0
                  ? 'zero_calories'
                  : 'missing_grams',
            message:
              fallbackCalories <= 0
                ? `"${stripped.canonicalName}" has 0 kcal fallback nutrition — verify macros before promoting.`
                : `"${stripped.canonicalName}" has no gram weight.`,
          })
        }
      }
    }

    const fp = computeRecipeFingerprint(
      previewIngredients.map((i) => ({
        canonicalName: i.canonicalName,
        canonicalKey: i.canonicalKey,
        isStaple: i.isStaple,
        isOptional: i.isOptional,
      })),
    )

    const strippedPrivateItems: StrippedPrivateItem[] = []
    const memberTweakKeys = Object.keys(recipeRow.memberTweaksJson ?? {}).filter(
      (k) => Boolean(recipeRow.memberTweaksJson?.[k]?.trim()),
    )
    if (memberTweakKeys.length > 0) {
      strippedPrivateItems.push({
        kind: 'member_tweaks',
        label: `${memberTweakKeys.length} Family Member Tweak${memberTweakKeys.length === 1 ? '' : 's'}`,
        detail: `Private plating notes (${memberTweakKeys.join(', ')}) stay strictly in your Family copy.`,
      })
    }
    if (strippedLocalProductCount > 0) {
      strippedPrivateItems.push({
        kind: 'local_product_binding',
        label: `${strippedLocalProductCount} Local Store Product Binding${strippedLocalProductCount === 1 ? '' : 's'}`,
        detail: 'Global ingredients become brand-free; your family bindings are cloned privately onto the new Global recipe.',
      })
    }
    if (recipeRow.sourceFoodLogId) {
      strippedPrivateItems.push({
        kind: 'source_food_log',
        label: 'Personal Food Log Provenance',
        detail: 'Source food log link is stripped from the public Global entry.',
      })
    }
    strippedPrivateItems.push({
      kind: 'household_scope',
      label: 'Copy-on-Promote Protection',
      detail: `Your family recipe "${variantDisplayName}" stays untouched in your Family Cookbook.`,
    })

    const servings = Math.max(0.25, Number(recipeRow.servings ?? 1))
    const fallbackTotalCal = previewIngredients.reduce((s, i) => s + i.fallbackCalories, 0)
    const perServingMacros = {
      calories:
        Number(recipeRow.caloriesPerServing ?? 0) > 0
          ? Math.round(Number(recipeRow.caloriesPerServing))
          : Math.round(fallbackTotalCal / servings),
      proteinG:
        Number(recipeRow.proteinPerServingG ?? 0) > 0
          ? round1(Number(recipeRow.proteinPerServingG))
          : round1(previewIngredients.reduce((s, i) => s + i.fallbackProteinG, 0) / servings),
      carbsG:
        Number(recipeRow.carbsPerServingG ?? 0) > 0
          ? round1(Number(recipeRow.carbsPerServingG))
          : round1(previewIngredients.reduce((s, i) => s + i.fallbackCarbsG, 0) / servings),
      fatG:
        Number(recipeRow.fatPerServingG ?? 0) > 0
          ? round1(Number(recipeRow.fatPerServingG))
          : round1(previewIngredients.reduce((s, i) => s + i.fallbackFatG, 0) / servings),
      fiberG:
        Number(recipeRow.fiberPerServingG ?? 0) > 0
          ? round1(Number(recipeRow.fiberPerServingG))
          : round1(previewIngredients.reduce((s, i) => s + i.fallbackFiberG, 0) / servings),
      sugarG: round1(
        Number(recipeRow.sugarPerServingG ?? 0) ||
          previewIngredients.reduce((s, i) => s + i.fallbackSugarG, 0) / servings,
      ),
      addedSugarG: round1(
        Number(recipeRow.addedSugarPerServingG ?? 0) ||
          previewIngredients.reduce((s, i) => s + i.fallbackAddedSugarG, 0) / servings,
      ),
      saturatedFatG: round1(
        Number(recipeRow.saturatedFatPerServingG ?? 0) ||
          previewIngredients.reduce((s, i) => s + i.fallbackSaturatedFatG, 0) / servings,
      ),
      sodiumMg: Math.round(
        Number(recipeRow.sodiumPerServingMg ?? 0) ||
          previewIngredients.reduce((s, i) => s + i.fallbackSodiumMg, 0) / servings,
      ),
    }

    emit({
      type: 'step',
      step: 1,
      totalSteps: 3,
      stage: 'normalize',
      label: 'Normalized recipe & stripped local store brands',
      status: 'done',
      detail: `${previewIngredients.length} ingredients (${fp.coreKeys.length} core keys), ${strippedLocalProductCount} local bindings stripped`,
    })

    if (input.signal?.aborted) {
      return { ok: false, status: 499, error: 'Analysis canceled' }
    }

    // --- Step 2: Parallel Postgres exact hash + GIN core keys + Meilisearch + dish_families ---
    emit({
      type: 'step',
      step: 2,
      totalSteps: 3,
      stage: 'retrieve',
      label: 'Searching Global Cookbook & Dish Family taxonomy',
      status: 'running',
    })

    type GlobalCandidateRow = {
      id: string
      title: string
      slug: string | null
      dishFamilyId: string | null
      canonicalRecipeId: string | null
      currentRevision: number
      imageUrl: string | null
      servings: number
      ingredientFingerprint: string | null
      anchorFingerprint: string | null
      ingredientCoreKeys: string[]
      caloriesPerServing: number
      proteinPerServingG: number
      carbsPerServingG: number
      fatPerServingG: number
      fiberPerServingG: number
    }

    const candidateVia = new Map<string, Set<PromotionCandidateMatch['retrievedVia'][number]>>()
    const candidateRowsById = new Map<string, GlobalCandidateRow>()

    const recordCandidate = (
      row: GlobalCandidateRow,
      via: PromotionCandidateMatch['retrievedVia'][number],
    ) => {
      candidateRowsById.set(row.id, row)
      const set = candidateVia.get(row.id) ?? new Set()
      set.add(via)
      candidateVia.set(row.id, set)
    }

    const [taxonomyRows, pgCandidates, meiliHits] = await Promise.all([
      // 2a. Load dish_families taxonomy
      dbRuntime.runSafe<DishFamilyOption[]>(
        async (db) => {
          const rows = await db
            .select()
            .from(dishFamilies)
            .orderBy(asc(dishFamilies.depth), asc(dishFamilies.sortOrder), asc(dishFamilies.name))
          return rows.map((f) => ({
            id: f.id,
            parentId: f.parentId ?? null,
            nodeKind: f.nodeKind,
            slug: f.slug,
            path: f.path,
            depth: f.depth,
            name: f.name,
            aliases: Array.isArray(f.aliases) ? f.aliases : [],
          }))
        },
        () =>
          [...dbRuntime.memory.dishFamilies.values()]
            .sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name))
            .map((f) => ({
              id: f.id,
              parentId: f.parentId,
              nodeKind: f.nodeKind,
              slug: f.slug,
              path: f.path,
              depth: f.depth,
              name: f.name,
              aliases: f.aliases,
            })),
      ),

      // 2b. Postgres exact hash + GIN coreKeys overlap + Global count
      dbRuntime.runSafe<{
        totalGlobalCount: number
        exactMatches: GlobalCandidateRow[]
        ginMatches: GlobalCandidateRow[]
      }>(
        async (db) => {
          const [countRes] = await db
            .select({ cnt: sql<number>`count(*)::int` })
            .from(recipes)
            .where(and(eq(recipes.scope, 'global'), isNull(recipes.archivedAt)))
          const totalGlobalCount = Number(countRes?.cnt ?? 0)
          if (totalGlobalCount === 0) {
            return { totalGlobalCount: 0, exactMatches: [], ginMatches: [] }
          }

          const selectFields = {
            id: recipes.id,
            title: recipes.title,
            slug: recipes.slug,
            dishFamilyId: recipes.dishFamilyId,
            canonicalRecipeId: recipes.canonicalRecipeId,
            currentRevision: recipes.currentRevision,
            imageUrl: recipes.imageUrl,
            servings: recipes.servings,
            ingredientFingerprint: recipes.ingredientFingerprint,
            anchorFingerprint: recipes.anchorFingerprint,
            ingredientCoreKeys: recipes.ingredientCoreKeys,
            caloriesPerServing: recipes.caloriesPerServing,
            proteinPerServingG: recipes.proteinPerServingG,
            carbsPerServingG: recipes.carbsPerServingG,
            fatPerServingG: recipes.fatPerServingG,
            fiberPerServingG: recipes.fiberPerServingG,
          }

          const [exactMatches, ginMatches] = await Promise.all([
            db
              .select(selectFields)
              .from(recipes)
              .where(
                and(
                  eq(recipes.scope, 'global'),
                  isNull(recipes.archivedAt),
                  or(
                    eq(recipes.ingredientFingerprint, fp.ingredientFingerprint),
                    eq(recipes.anchorFingerprint, fp.anchorFingerprint),
                  ),
                ),
              )
              .limit(12),
            fp.coreKeys.length > 0
              ? db
                  .select(selectFields)
                  .from(recipes)
                  .where(
                    and(
                      eq(recipes.scope, 'global'),
                      isNull(recipes.archivedAt),
                      sql`${recipes.ingredientCoreKeys} ?| array[${sql.join(
                        fp.coreKeys.map((k) => sql`${k}`),
                        sql`, `,
                      )}]::text[]`,
                    ),
                  )
                  .limit(20)
              : Promise.resolve([]),
          ])

          return { totalGlobalCount, exactMatches, ginMatches }
        },
        () => {
          const globals = dbRuntime.memory.recipes.filter(
            (r) => r.scope === 'global' || r.householdId === null,
          )
          const toRow = (r: (typeof globals)[number]): GlobalCandidateRow => ({
            id: r.id,
            title: r.title,
            slug: r.slug ?? null,
            dishFamilyId: r.dishFamilyId ?? null,
            canonicalRecipeId: r.canonicalRecipeId ?? null,
            currentRevision: r.currentRevision ?? 1,
            imageUrl: r.imageUrl ?? null,
            servings: r.servings,
            ingredientFingerprint: r.ingredientFingerprint ?? null,
            anchorFingerprint: r.anchorFingerprint ?? null,
            ingredientCoreKeys: r.ingredientCoreKeys ?? [],
            caloriesPerServing: r.caloriesPerServing,
            proteinPerServingG: r.proteinPerServingG,
            carbsPerServingG: r.carbsPerServingG,
            fatPerServingG: r.fatPerServingG,
            fiberPerServingG: r.fiberPerServingG,
          })
          const coreSet = new Set(fp.coreKeys)
          const exactMatches = globals
            .filter(
              (r) =>
                r.ingredientFingerprint === fp.ingredientFingerprint ||
                r.anchorFingerprint === fp.anchorFingerprint,
            )
            .map(toRow)
          const ginMatches = globals
            .filter((r) => (r.ingredientCoreKeys ?? []).some((k) => coreSet.has(k)))
            .map(toRow)
          return { totalGlobalCount: globals.length, exactMatches, ginMatches }
        },
      ),

      // 2c. Meilisearch scope = "global" fuzzy search
      (async (): Promise<string[]> => {
        if (!dbRuntime.meili || !retrievalQuery) return []
        try {
          const res = await dbRuntime.meili.index(MEILI_INDEXES.recipes).search(retrievalQuery, {
            filter: 'scope = "global" AND archived = false',
            limit: 10,
          })
          return res.hits
            .map((h) => String((h as { id?: unknown }).id ?? ''))
            .filter(Boolean)
        } catch {
          return []
        }
      })(),
    ])

    for (const row of pgCandidates.exactMatches) {
      if (row.ingredientFingerprint === fp.ingredientFingerprint) {
        recordCandidate(row, 'exact_fingerprint')
      }
      if (row.anchorFingerprint === fp.anchorFingerprint) {
        recordCandidate(row, 'exact_anchor')
      }
    }
    for (const row of pgCandidates.ginMatches) {
      recordCandidate(row, 'core_keys_gin')
    }

    // Hydrate any Meilisearch hits not already returned by Postgres
    const missingMeiliIds = meiliHits.filter((id) => !candidateRowsById.has(id))
    if (missingMeiliIds.length > 0) {
      const hydrated = await dbRuntime.runSafe<GlobalCandidateRow[]>(
        async (db) => {
          const validIds = missingMeiliIds.filter(isUuid)
          if (!validIds.length) return []
          return await db
            .select({
              id: recipes.id,
              title: recipes.title,
              slug: recipes.slug,
              dishFamilyId: recipes.dishFamilyId,
              canonicalRecipeId: recipes.canonicalRecipeId,
              currentRevision: recipes.currentRevision,
              imageUrl: recipes.imageUrl,
              servings: recipes.servings,
              ingredientFingerprint: recipes.ingredientFingerprint,
              anchorFingerprint: recipes.anchorFingerprint,
              ingredientCoreKeys: recipes.ingredientCoreKeys,
              caloriesPerServing: recipes.caloriesPerServing,
              proteinPerServingG: recipes.proteinPerServingG,
              carbsPerServingG: recipes.carbsPerServingG,
              fatPerServingG: recipes.fatPerServingG,
              fiberPerServingG: recipes.fiberPerServingG,
            })
            .from(recipes)
            .where(
              and(
                eq(recipes.scope, 'global'),
                isNull(recipes.archivedAt),
                sql`${recipes.id} = ANY(${validIds})`,
              ),
            )
        },
        () =>
          dbRuntime.memory.recipes
            .filter((r) => missingMeiliIds.includes(r.id) && (r.scope === 'global' || r.householdId === null))
            .map((r) => ({
              id: r.id,
              title: r.title,
              slug: r.slug ?? null,
              dishFamilyId: r.dishFamilyId ?? null,
              canonicalRecipeId: r.canonicalRecipeId ?? null,
              currentRevision: r.currentRevision ?? 1,
              imageUrl: r.imageUrl ?? null,
              servings: r.servings,
              ingredientFingerprint: r.ingredientFingerprint ?? null,
              anchorFingerprint: r.anchorFingerprint ?? null,
              ingredientCoreKeys: r.ingredientCoreKeys ?? [],
              caloriesPerServing: r.caloriesPerServing,
              proteinPerServingG: r.proteinPerServingG,
              carbsPerServingG: r.carbsPerServingG,
              fatPerServingG: r.fatPerServingG,
              fiberPerServingG: r.fiberPerServingG,
            })),
      )
      for (const row of hydrated) recordCandidate(row, 'meilisearch')
    }
    for (const id of meiliHits) {
      if (candidateRowsById.has(id)) {
        const set = candidateVia.get(id) ?? new Set()
        set.add('meilisearch')
        candidateVia.set(id, set)
      }
    }

    const familyById = new Map(taxonomyRows.map((f) => [f.id, f]))

    // Score & rank retrieved Global candidates with exact DB macro deltas
    const scoredCandidates: PromotionCandidateMatch[] = [...candidateRowsById.values()]
      .map((cand) => {
        const score = scorePromotionCandidate(
          {
            id: recipeRow.id,
            title: canonicalTitle,
            ingredientFingerprint: fp.ingredientFingerprint,
            anchorFingerprint: fp.anchorFingerprint,
            coreKeys: fp.coreKeys,
          },
          {
            id: cand.id,
            title: cand.title,
            ingredientFingerprint: cand.ingredientFingerprint,
            anchorFingerprint: cand.anchorFingerprint,
            coreKeys: Array.isArray(cand.ingredientCoreKeys) ? cand.ingredientCoreKeys : [],
          },
        )
        const fam = cand.dishFamilyId ? familyById.get(cand.dishFamilyId) : undefined
        return {
          recipeId: cand.id,
          title: cand.title,
          slug: cand.slug,
          dishFamilyId: cand.dishFamilyId,
          dishFamilyName: fam?.name ?? null,
          canonicalRecipeId: cand.canonicalRecipeId,
          currentRevision: cand.currentRevision,
          imageUrl: cand.imageUrl,
          servings: cand.servings,
          caloriesPerServing: Math.round(Number(cand.caloriesPerServing ?? 0)),
          proteinPerServingG: round1(Number(cand.proteinPerServingG ?? 0)),
          carbsPerServingG: round1(Number(cand.carbsPerServingG ?? 0)),
          fatPerServingG: round1(Number(cand.fatPerServingG ?? 0)),
          fiberPerServingG: round1(Number(cand.fiberPerServingG ?? 0)),
          macroDelta: {
            calories: Math.round(perServingMacros.calories - Number(cand.caloriesPerServing ?? 0)),
            proteinG: round1(perServingMacros.proteinG - Number(cand.proteinPerServingG ?? 0)),
            carbsG: round1(perServingMacros.carbsG - Number(cand.carbsPerServingG ?? 0)),
            fatG: round1(perServingMacros.fatG - Number(cand.fatPerServingG ?? 0)),
            fiberG: round1(perServingMacros.fiberG - Number(cand.fiberPerServingG ?? 0)),
          },
          score,
          retrievedVia: [...(candidateVia.get(cand.id) ?? [])],
        }
      })
      .sort((a, b) => b.score.combinedScore - a.score.combinedScore)
      .slice(0, 8)

    emit({
      type: 'step',
      step: 2,
      totalSteps: 3,
      stage: 'retrieve',
      label: 'Searched Global Cookbook & Dish Family taxonomy',
      status: 'done',
      detail: `${scoredCandidates.length} global candidate${scoredCandidates.length === 1 ? '' : 's'} · ${taxonomyRows.length} taxonomy nodes`,
    })

    if (input.signal?.aborted) {
      return { ok: false, status: 499, error: 'Analysis canceled' }
    }

    // --- Step 3: Day-1 Empty Global Guard OR Structured AI Canonicalizer Turn ---
    emit({
      type: 'step',
      step: 3,
      totalSteps: 3,
      stage: 'judge',
      label:
        scoredCandidates.length === 0
          ? 'No Global matches — preparing new canonical entry'
          : 'Evaluating canonical family, variant diff & wiki merge options',
      status: 'running',
    })

    const deterministicFamily =
      (recipeRow.dishFamilyId ? familyById.get(recipeRow.dishFamilyId) : undefined) ??
      matchDishFamilyDeterministically(canonicalTitle, fp.coreKeys, taxonomyRows)

    const isEmptyGlobalCatalog = pgCandidates.totalGlobalCount === 0
    const allowVariantOrWikiMerge = scoredCandidates.length > 0

    let verdict: CanonicalizeVerdict = 'distinct_dish'
    let matchedCanonicalRecipeId: string | null = null
    let finalCanonicalTitle = canonicalTitle
    let finalDishFamilyId: string | null = deterministicFamily?.id ?? null
    let variantDiffSummary: string | null = null
    let suggestedWikiTip: string | null = null
    let rationale = ''
    let confidence = 0.92
    let usedAiJudge = false

    // DAY-1 EMPTY GLOBAL GUARD: strictly lock verdict = 'distinct_dish' when 0 candidates exist
    if (scoredCandidates.length === 0) {
      verdict = 'distinct_dish'
      matchedCanonicalRecipeId = null
      rationale = isEmptyGlobalCatalog
        ? 'The Global Official Cookbook has no canonical recipes yet — publishing as a new store-agnostic Canonical Recipe.'
        : 'No matching Global Official recipes share this dish signature — publishing as a distinct Canonical Recipe.'
      confidence = 0.98
    } else {
      // Deterministic baseline from top candidate
      const top = scoredCandidates[0]!
      verdict = actionToVerdict(top.score.suggestedAction)
      matchedCanonicalRecipeId = verdict === 'distinct_dish' ? null : top.recipeId
      if (!finalDishFamilyId && top.dishFamilyId) finalDishFamilyId = top.dishFamilyId
      const diffParts: string[] = []
      if (top.score.addedKeys.length > 0) diffParts.push(`adds ${top.score.addedKeys.join(', ')}`)
      if (top.score.missingKeys.length > 0) diffParts.push(`omits ${top.score.missingKeys.join(', ')}`)
      if (top.macroDelta.calories !== 0) {
        diffParts.push(
          `${top.macroDelta.calories > 0 ? '+' : ''}${top.macroDelta.calories} kcal/serv`,
        )
      }
      variantDiffSummary =
        verdict === 'variant'
          ? diffParts.length > 0
            ? diffParts.join(' · ')
            : `Variation of ${top.title}`
          : null
      suggestedWikiTip =
        verdict === 'same_recipe_wiki_tip'
          ? `### Variation Note (${variantDisplayName})\n${
              recipeRow.wikiMarkdown?.trim() ||
              `Prepared with ${previewIngredients.map((i) => `${i.amountText} ${i.canonicalName}`).slice(0, 6).join(', ')}.`
            }`
          : null
      rationale =
        verdict === 'same_recipe_wiki_tip'
          ? `Matches "${top.title}" closely (${Math.round(top.score.combinedScore * 100)}% similarity). Merging any technique notes into its Wiki avoids duplicate entries.`
          : verdict === 'variant'
            ? `Closely related to "${top.title}" (${Math.round(top.score.combinedScore * 100)}% similarity) with meaningful ingredient/macro differences — best linked as a Variant.`
            : `Distinct from existing Global recipes (closest "${top.title}" scored ${Math.round(top.score.combinedScore * 100)}%).`
      confidence = Math.max(0.6, Math.min(0.95, top.score.combinedScore))

      // Attempt fast structured JSON LLM turn (0 tools, effort: 'low')
      const resolvedScope: SecretScope =
        input.scope ??
        (isUuid(input.householdId) ? parseProviderScope(`household:${input.householdId}`) : 'site')
      const resolvedModel = await resolveAiModelForCanonicalizer(resolvedScope)

      if (resolvedModel && !input.signal?.aborted) {
        try {
          let systemPrompt =
            'You are the Recipe Canonicalizer & Deduplicator. Classify whether a brand-stripped household recipe should become a distinct Global canonical recipe, a linked Variant of an existing Global canonical recipe, or a Wiki tip merged into an existing Global recipe. Return ONLY valid JSON matching the requested schema.'
          if (docsManager) {
            const registry = await docsManager.getEffectiveRegistry()
            const rendered = docsManager.renderAgentSystemPrompt({
              agentId: 'recipe-canonicalizer',
              registry,
              templateValues: {},
              enabledToolNames: [],
            })
            if (rendered.trim()) systemPrompt = rendered
          }

          const userPrompt = JSON.stringify(
            {
              task: 'Classify this promoted recipe against the retrieved Global Cookbook candidates and Dish Families.',
              sourceRecipe: {
                originalTitle: variantDisplayName,
                suggestedCanonicalTitle: canonicalTitle,
                servings,
                perServingMacros,
                coreKeys: fp.coreKeys,
                ingredients: previewIngredients.map((i) => ({
                  amount: i.amountText,
                  name: i.canonicalName,
                  key: i.canonicalKey,
                  grams: i.grams,
                })),
                wikiExcerpt: (recipeRow.wikiMarkdown ?? '').slice(0, 600),
              },
              candidates: scoredCandidates.map((c) => ({
                recipeId: c.recipeId,
                title: c.title,
                dishFamilyId: c.dishFamilyId,
                dishFamilyName: c.dishFamilyName,
                perServingMacros: {
                  calories: c.caloriesPerServing,
                  proteinG: c.proteinPerServingG,
                  carbsG: c.carbsPerServingG,
                  fatG: c.fatPerServingG,
                  fiberG: c.fiberPerServingG,
                },
                macroDelta: c.macroDelta,
                similarity: {
                  combinedScore: c.score.combinedScore,
                  weightedJaccard: c.score.weightedJaccard,
                  titleSimilarity: c.score.titleSimilarity,
                  exactFingerprintMatch: c.score.exactFingerprintMatch,
                  addedKeys: c.score.addedKeys,
                  missingKeys: c.score.missingKeys,
                },
              })),
              dishFamilies: taxonomyRows.slice(0, 60).map((f) => ({
                id: f.id,
                name: f.name,
                path: f.path,
                nodeKind: f.nodeKind,
                aliases: f.aliases,
              })),
              responseSchema: {
                verdict: 'distinct_dish | variant | same_recipe_wiki_tip',
                matchedCanonicalRecipeId: 'string UUID from candidates[].recipeId or null',
                suggestedCanonicalTitle: 'Clean brand-free canonical title (no possessive prefix)',
                suggestedDishFamilyId: 'string UUID from dishFamilies[].id or null',
                variantDiffSummary: 'Short human summary of how this variant differs (or null)',
                suggestedWikiTip: 'Concise Markdown tip if same_recipe_wiki_tip (or null)',
                rationale: '1-2 sentence explanation referencing exact ingredients/macros',
                confidence: 'number between 0 and 1',
              },
            },
            null,
            2,
          )

          const piContext: PiContext = {
            systemPrompt,
            messages: [{ role: 'user', content: userPrompt, timestamp: Date.now() }],
            tools: undefined, // Strictly 0 tools
          }
          const clampedEffort = clampEffort(resolvedModel.supportedEfforts, 'low')
          const streamOpts: SimpleStreamOptions = {
            reasoning: clampedEffort && clampedEffort !== 'off' ? clampedEffort : undefined,
            maxTokens: 700,
            temperature: 0.1,
            signal: input.signal,
          }

          const aiMsg = await providers.models.completeSimple(resolvedModel.piModel, piContext, streamOpts)
          if (aiMsg.stopReason !== 'error') {
            const rawText = aiMsg.content
              .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
              .map((b) => b.text)
              .join('\n')
            const jsonObj = extractJsonObject(rawText)
            const parsed = jsonObj ? AiCanonicalizerJudgmentSchema.safeParse(jsonObj) : null

            if (parsed?.success) {
              usedAiJudge = true
              const candidateIdSet = new Set(scoredCandidates.map((c) => c.recipeId))
              const familyIdSet = new Set(taxonomyRows.map((f) => f.id))

              // Server-side deterministic validation of candidate ID & taxonomy ID!
              const validatedCandId =
                parsed.data.matchedCanonicalRecipeId && candidateIdSet.has(parsed.data.matchedCanonicalRecipeId)
                  ? parsed.data.matchedCanonicalRecipeId
                  : null

              if (parsed.data.verdict === 'distinct_dish') {
                verdict = 'distinct_dish'
                matchedCanonicalRecipeId = null
              } else if (validatedCandId) {
                verdict = parsed.data.verdict
                matchedCanonicalRecipeId = validatedCandId
              } else {
                // LLM hallucinated an unknown ID — fall back safely to deterministic top candidate or distinct_dish
                if (top.score.combinedScore >= 0.55) {
                  verdict = parsed.data.verdict
                  matchedCanonicalRecipeId = top.recipeId
                } else {
                  verdict = 'distinct_dish'
                  matchedCanonicalRecipeId = null
                }
              }

              if (parsed.data.suggestedCanonicalTitle?.trim()) {
                finalCanonicalTitle = buildCanonicalTitleSuggestion(
                  parsed.data.suggestedCanonicalTitle,
                ).canonicalTitle
              }
              if (parsed.data.suggestedDishFamilyId && familyIdSet.has(parsed.data.suggestedDishFamilyId)) {
                finalDishFamilyId = parsed.data.suggestedDishFamilyId
              }
              if (parsed.data.variantDiffSummary !== undefined) {
                variantDiffSummary = parsed.data.variantDiffSummary
              }
              if (parsed.data.suggestedWikiTip !== undefined && parsed.data.suggestedWikiTip !== null) {
                suggestedWikiTip = parsed.data.suggestedWikiTip
              }
              if (parsed.data.rationale?.trim()) {
                rationale = parsed.data.rationale.trim()
              }
              if (typeof parsed.data.confidence === 'number') {
                confidence = Math.round(parsed.data.confidence * 100) / 100
              }
            }
          }
        } catch {
          // Graceful deterministic fallback already populated above
          emit({
            type: 'activity',
            stage: 'judge',
            message: 'AI judge unavailable — using deterministic fingerprint & similarity analysis.',
          })
        }
      }
    }

    const matchedCandidate = matchedCanonicalRecipeId
      ? scoredCandidates.find((c) => c.recipeId === matchedCanonicalRecipeId) ?? null
      : null
    const finalFamily = finalDishFamilyId ? familyById.get(finalDishFamilyId) ?? null : null

    const result: PromoteAnalysisResult = {
      ok: true,
      sourceRecipeId: recipeRow.id,
      sourceTitle: recipeRow.title,
      variantDisplayName,
      isEmptyGlobalCatalog,
      allowVariantOrWikiMerge,
      verdict,
      recommendedAction: verdictToAction(verdict),
      matchedCanonicalRecipeId: matchedCandidate?.recipeId ?? null,
      matchedCanonicalTitle: matchedCandidate?.title ?? null,
      suggestedDishFamilyId: finalFamily?.id ?? null,
      suggestedDishFamilyName: finalFamily?.name ?? null,
      suggestedDishFamilyPath: finalFamily?.path ?? null,
      variantDiffSummary,
      suggestedWikiTip,
      rationale,
      confidence,
      usedAiJudge,
      fingerprint: {
        ingredientFingerprint: fp.ingredientFingerprint,
        anchorFingerprint: fp.anchorFingerprint,
        coreKeys: fp.coreKeys,
        anchorKeys: fp.anchorKeys,
      },
      globalPreview: {
        canonicalTitle: finalCanonicalTitle,
        summary: recipeRow.summary ?? null,
        servings,
        prepMinutes: recipeRow.prepMinutes ?? null,
        cookMinutes: recipeRow.cookMinutes ?? null,
        effortLevel: recipeRow.effortLevel,
        equipmentTags: Array.isArray(recipeRow.equipmentTags) ? recipeRow.equipmentTags : [],
        tags: Array.isArray(recipeRow.tags) ? recipeRow.tags : [],
        allergens: Array.isArray(recipeRow.allergens) ? recipeRow.allergens : [],
        stepsJson: Array.isArray(recipeRow.stepsJson) ? recipeRow.stepsJson : [],
        wikiMarkdown: recipeRow.wikiMarkdown ?? '',
        ingredients: previewIngredients,
        strippedPrivateItems,
        strippedLocalProductCount,
        perServingMacros,
      },
      unresolvedWarnings,
      candidates: scoredCandidates,
      dishFamilies: taxonomyRows,
    }

    emit({
      type: 'step',
      step: 3,
      totalSteps: 3,
      stage: 'judge',
      label: 'Promotion analysis ready',
      status: 'done',
      detail: `${result.recommendedAction} · ${finalCanonicalTitle}`,
    })
    emit({ type: 'analysis', result })

    return result
  }

  return { analyzePromotion }
}
