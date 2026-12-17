import { and, asc, desc, eq, ilike, inArray, isNull, lt, or } from 'drizzle-orm'
import type {
  Context as PiContext,
  Message as PiMessage,
  SimpleStreamOptions,
  ThinkingLevel,
  ToolCall,
  ToolResultMessage,
} from '@earendil-works/pi-ai'
import { clampEffort, type AgentEffort, type AgentSessionOverrides } from '@meal-plan/ai'
import type { SecretScope } from '@meal-plan/ai/secrets'
import { BrowserServiceClient } from '@meal-plan/crawler'
import {
  MEILI_INDEXES,
  aiJobs,
  foodLogItems,
  foodLogs,
  householdIngredientDefaults,
  householdRecipeBindings,
  productStoreListings,
  products,
  recipeIngredients,
  recipes,
  type FoodLogItemMatchConfidence,
} from '@meal-plan/db'
import {
  LogDecompositionPlanSchema,
  checkAtomicProductCandidate,
  cleanClausePrefix,
  constraintsToUserMacroLocks,
  estimateFoodMacros,
  extractUserStatedConstraints,
  heuristicDecomposeCapture,
  isNaturallyZeroCalorieFood,
  multiplyServingMacros,
  normalizeCanonicalIngredientKey,
  normalizeCommonFoodTypos,
  normalizeStageAPlanJson,
  reconcileComponentMacros,
  recomputeFoodLogRollup,
  resolveProductServingMultiplier,
  resolveRecipeIngredientsForHousehold,
  type DecomposedComponent,
  type DecomposedEntry,
  type LogDecompositionPlan,
  type ProductKind,
  type UserDeclaredConstraint,
  type UserMacroLocks,
} from '@meal-plan/domain'
import { lookupOpenFoodFactsByBarcode, searchUsdaFoodDataCentral } from '@meal-plan/nutrition'
import {
  isUuid,
  type AgentDbRuntime,
  type StoredFoodLogItemRecord,
  type StoredFoodLogRecord,
  type StoredProductRecord,
} from './db'
import { createAiJobManager, type AiJobManager, type AiJobRecord } from './jobs'
import { parseProviderScope, type ProviderManager } from './providers'
import { resolveSessionOverrides, type AgentRunner, type ResolvedSessionOverrides } from './runner'
import { dispatchTool, findProductImage, type ToolExecutionContext } from './tools'
import {
  persistSolidifiedMealLog,
  saveAtomicProductCard,
  setSolidifyEnqueuer,
  type SolidifiedComponentInput,
  type SolidifiedEntryInput,
} from './tools-food-log'

export interface SolidifyResult {
  ok: boolean
  logId: string
  status: 'verified' | 'needs_confirm' | 'queued' | 'researching' | 'not_found'
  productId: string | null
  log?: StoredFoodLogRecord
  items?: StoredFoodLogItemRecord[]
  siblingLogs?: StoredFoodLogRecord[]
  notes?: string
  usedAgent?: boolean
  error?: string
  /** `ai_jobs` row tracking this run (null if job tracking was unavailable). */
  jobId?: string | null
}

export interface SolidifyOptions {
  allowExternal?: boolean
  sessionOverrides?: AgentSessionOverrides
  scope?: SecretScope
  forceReset?: boolean
}

export interface LogSolidifier {
  /** Unified AI job queue used to track every solidify run (mount via `createJobsRouter({ jobs })`). */
  readonly jobs: AiJobManager
  getQueueDepth(): number
  enqueue(logId: string, scope?: SecretScope, options?: { forceReset?: boolean }): void
  solidify(logId: string, options?: SolidifyOptions): Promise<SolidifyResult>
  pollQueuedLogs(): Promise<number>
  startPoller(intervalMs?: number): void
  stopPoller(): void
}

interface ParsedCaptureHint {
  query: string
  servings: number
  grams: number | null
  upc: string | null
}

export function parseQuickCaptureHint(rawText: string): ParsedCaptureHint {
  const trimmed = rawText.trim()
  const upcMatch = trimmed.match(/\b(\d{8,14})\b/)
  const gramsMatch = trimmed.match(/\b(\d+(?:\.\d+)?)\s*(?:g|grams?)\b/i)
  const ozMatch = trimmed.match(/\b(\d+(?:\.\d+)?)\s*(?:oz|ounces?)\b/i)
  const leadingQtyMatch = trimmed.match(/^(?:(\d+(?:\.\d+)?)\s+|(half|quarter|one|two|three|four)\s+)/i)

  const wordMap: Record<string, number> = {
    half: 0.5,
    quarter: 0.25,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
  }

  let servings = 1
  if (leadingQtyMatch) {
    if (leadingQtyMatch[1]) servings = Math.max(0.1, Number(leadingQtyMatch[1]))
    else if (leadingQtyMatch[2]) servings = wordMap[leadingQtyMatch[2].toLowerCase()] ?? 1
  }

  let grams: number | null = null
  if (gramsMatch?.[1]) {
    grams = Math.round(Number(gramsMatch[1]) * 10) / 10
  } else if (ozMatch?.[1]) {
    grams = Math.round(Number(ozMatch[1]) * 28.3495 * 10) / 10
  }

  const cleanedQuery = trimmed
    .replace(
      /^(?:(\d+(?:\.\d+)?)|(half|quarter|one|two|three|four))\s+(?:cups?|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?|g|grams?|servings?|slices?|pieces?|scoops?|splashes?)\s+(?:of\s+)?/i,
      '',
    )
    .replace(/^(?:(\d+(?:\.\d+)?)|(half|quarter|one|two|three|four))\s+/i, '')
    .replace(/\b\d+(?:\.\d+)?\s*(?:g|grams?|oz|ounces?)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()

  return {
    query: cleanedQuery || trimmed,
    servings,
    grams,
    upc: upcMatch?.[1] ?? null,
  }
}

/* ============================================================================
 * In-Process Single-Flight Coalescing Map (Stage B Dedup Across Concurrent Items/Jobs)
 * ============================================================================ */

interface SingleFlightProductResolution {
  product: StoredProductRecord | null
  source: 'default' | 'catalog' | 'openfoodfacts' | 'usda' | 'product_researcher' | 'none'
  confidence: FoodLogItemMatchConfidence
  candidateIds: string[]
  usedAgent: boolean
}

const inFlightProductResolutions = new Map<string, Promise<SingleFlightProductResolution>>()

function buildSingleFlightKey(params: {
  householdId?: string | null
  upc?: string | null
  canonicalKey?: string | null
  name: string
  brandHint?: string | null
}): string {
  const hhPrefix = params.householdId?.trim() || 'global'
  if (params.upc) {
    const clean = params.upc.replace(/[^0-9]/g, '')
    if (clean.length >= 6) return `${hhPrefix}|upc:${clean}`
  }
  const normKey = params.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(params.name)
  const normBrand = params.brandHint?.trim().toLowerCase() || ''
  if (normKey) return `${hhPrefix}|key:${normKey}|${normBrand}`
  return `${hhPrefix}|name:${params.name.trim().toLowerCase()}|${normBrand}`
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('ABORTED'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('ABORTED'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort)
        resolve(val)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

/* ============================================================================
 * Helpers: Bounded Concurrency, Timeouts, Effort, JSON Parsing
 * ============================================================================ */

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length)
  let nextIdx = 0
  const poolSize = Math.max(1, Math.min(concurrency, items.length))

  const runners = Array.from({ length: poolSize }, async () => {
    while (true) {
      const idx = nextIdx++
      if (idx >= items.length) break
      try {
        const value = await worker(items[idx]!, idx)
        results[idx] = { status: 'fulfilled', value }
      } catch (reason) {
        results[idx] = { status: 'rejected', reason }
      }
    }
  })

  await Promise.all(runners)
  return results
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}_TIMEOUT_${ms}ms`)), ms)
  })
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

function effortToThinkingLevel(effort: AgentEffort | null): ThinkingLevel | undefined {
  if (!effort || effort === 'off') return undefined
  return effort
}

function withEffortOverride(
  base: AgentSessionOverrides | undefined,
  effort: NonNullable<ResolvedSessionOverrides['effort']>,
): AgentSessionOverrides {
  const baseModel = base?.model && typeof base.model === 'object' ? base.model : {}
  return { ...base, effort, model: { ...baseModel, effort } } as unknown as AgentSessionOverrides
}

function extractJsonObject(text: string): unknown | null {
  const fenced = text.match(/```json\s*([\s\S]*?)```/i) ?? text.match(/```\s*([\s\S]*?)```/)
  const candidates = [fenced?.[1], text].filter((s): s is string => Boolean(s))
  for (const raw of candidates) {
    try {
      return JSON.parse(raw.trim())
    } catch {
      const start = raw.indexOf('{')
      const end = raw.lastIndexOf('}')
      if (start !== -1 && end > start) {
        try {
          return JSON.parse(raw.slice(start, end + 1))
        } catch {
          // try next candidate
        }
      }
    }
  }
  return null
}

function stageBImageAutofindEnabled(): boolean {
  const flag = process.env.PRODUCT_IMAGE_AUTOFIND?.trim()
  if (flag === '0' || flag === 'false') return false
  if (flag === '1' || flag === 'true') return true
  return process.env.NODE_ENV !== 'test'
}

/**
 * Only truly opaque packaged mystery foods (where macros swing 200+ kcal by brand
 * and the user gave no calories or brand) should prompt optional brand confirmation.
 * Everyday whole foods, meats, produce, bread, condiments, and homemade ingredients
 * resolve cleanly without nagging the user for a brand!
 */
const GENERIC_AMBIGUOUS_KEYS = new Set([
  'protein_bar',
  'protein_shake',
  'meal_replacement_shake',
])

const WHOLE_FOOD_UNAMBIGUOUS_RE =
  /\b(?:egg|eggs|chicken|turkey|beef|pork|steak|bacon|ham|lamb|salmon|tuna|shrimp|cod|tilapia|fish|tofu|tempeh|banana|apple|orange|grape|grapes|peach|pear|mango|pineapple|watermelon|melon|berr(?:y|ies)|strawberr|blueberr|raspberr|blackberr|avocado|broccoli|spinach|kale|lettuce|greens|celery|carrot|tomato|cucumber|onion|scallion|garlic|pepper|bell\s+pepper|jalapeno|mushroom|zucchini|squash|corn|peas|green\s+beans|asparagus|cauliflower|cabbage|pickle|relish|olives|lemon|lime|potato|sweet\s+potato|rice|quinoa|oats|oatmeal|pasta|beans|black\s+beans|chickpeas|lentils|almonds|walnuts|peanuts|cashews|pecans|chia|flax|seeds|butter|olive\s+oil|avocado\s+oil|oil|honey|maple\s+syrup|salt|vinegar|broth|stock|mayo|mayonnaise|mustard|ketchup|salsa|hummus|sour\s+cream|cream\s+cheese|cottage\s+cheese|cheese|milk|yogurt|water|black\s+coffee|coffee|tea)\b/i

const HOMEMADE_OR_WHOLE_PREP_RE =
  /\b(?:home\s*-?\s*made|house\s*-?\s*made|from\s+scratch|freshly\s+made|cooked|grilled|baked|roasted|boiled|hard-?boiled|poached|shredded|diced|chopped|steamed|sauteed|scrambled|fried|rotisserie|raw|fresh|plain)\b/i

const SEARCH_STOPWORDS = new Set([
  'with',
  'and',
  'for',
  'the',
  'of',
  'on',
  'in',
  'at',
  'to',
  'by',
  'from',
  'some',
  'my',
  'home',
  'made',
  'homemade',
  'fresh',
  'freshly',
  'style',
  'plus',
  'extra',
  'regular',
  'classic',
  'original',
  'into',
  'onto',
  'over',
  'using',
])

function formatProductDisplayName(brand: string | null | undefined, name: string): string {
  const cleanName = name.trim()
  const cleanBrand = brand?.trim()
  if (!cleanBrand) return cleanName
  if (cleanName.toLowerCase().startsWith(cleanBrand.toLowerCase())) return cleanName
  return `${cleanBrand} ${cleanName}`
}

const CONFECTIONERY_NOISE_RE =
  /\b(?:milky\s+way|cadbury|reese'?s?|snickers|m&m'?s?|hershey'?s?|mars|nestle|chocolate|candy|candies|marshmallow|gumm(?:y|ies)|easter|fudge|caramel|frosting|icing|cookie|cookies|cake|brownie|donut|doughnut|pastry|ice\s+cream|jelly\s+bean|nougat|truffle)\b/i

const SUPPLEMENT_NOISE_RE =
  /\b(?:protein\s+powder|whey|casein|egg\s*white\s+protein|isolate|collagen|creatine|pre-?workout|mass\s+gainer|bcaa|supplement)\b/i

const USDA_UNREQUESTED_VARIANT_RE =
  /\b(?:dried|powder(?:ed)?|dehydrated|substitute|imitation|yolk\s+only|whites?\s+only|eggnog|eggplant|noodle|pasta|salad\s+dressing|babyfood|infant|formula|fast\s+foods|restaurant|frozen\s+entree|fruit\s+bread|bread,\s*fruit|sweet\s+bread|cinnamon\s+raisin)\b/i

function tokenize(text: string): string[] {
  return normalizeCommonFoodTypos(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t.length >= 2 && !SEARCH_STOPWORDS.has(t))
}

function stemToken(tok: string): string {
  if (tok.endsWith('ies') && tok.length > 4) return `${tok.slice(0, -3)}y`
  if (tok.endsWith('es') && tok.length > 4) return tok.slice(0, -2)
  if (tok.endsWith('s') && tok.length > 3) return tok.slice(0, -1)
  return tok
}

function tokenMatchesWords(tok: string, hayWords: Set<string>): boolean {
  if (hayWords.has(tok)) return true
  const stem = stemToken(tok)
  if (hayWords.has(stem)) return true
  for (const w of hayWords) {
    if (stemToken(w) === stem) return true
  }
  return false
}

function isBrokenUsdaServing(servingSizeText: string | null | undefined): boolean {
  return Boolean(servingSizeText && /\bmg\b/i.test(servingSizeText))
}

function scoreProductNameMatch(
  query: string,
  brandHint: string | null | undefined,
  prod: Pick<StoredProductRecord, 'name' | 'brand' | 'canonicalKey' | 'category' | 'verified' | 'servingSizeText' | 'productKind'>,
  queryCanonicalKey?: string | null,
): number {
  const cleanQuery = query.trim()
  const qTokens = tokenize(`${brandHint ?? ''} ${cleanQuery}`)
  if (qTokens.length === 0) return 0

  // Reject blatantly broken USDA milligram serving sizes (e.g. "28 MG" candy entries)
  if (isBrokenUsdaServing(prod.servingSizeText)) return 0

  const hayText = `${prod.brand ?? ''} ${prod.name} ${prod.canonicalKey ?? ''}`.toLowerCase()
  const hayWords = new Set(tokenize(hayText))
  const fullQueryText = normalizeCommonFoodTypos(`${brandHint ?? ''} ${cleanQuery}`)
    .toLowerCase()
    .replace(/\bmayo\b/g, 'mayonnaise')

  // Hard reject candy/chocolate/dessert noise unless the user explicitly asked for it!
  if (
    !CONFECTIONERY_NOISE_RE.test(fullQueryText) &&
    CONFECTIONERY_NOISE_RE.test(`${prod.brand ?? ''} ${prod.name} ${prod.category ?? ''}`)
  ) {
    return 0
  }

  // Hard reject protein powders / supplements unless the user actually asked for a powder/shake/supplement!
  if (
    (prod.productKind === 'supplement' || SUPPLEMENT_NOISE_RE.test(`${prod.brand ?? ''} ${prod.name}`)) &&
    !/\b(?:powder|whey|casein|shake|supplement|scoop|isolate|collagen|creatine|bar)\b/i.test(fullQueryText)
  ) {
    return 0
  }

  // Hard reject unrequested USDA specialty/fruit/dried/powder variants unless user asked for them
  const prodNameLower = prod.name.toLowerCase()
  if (USDA_UNREQUESTED_VARIANT_RE.test(prodNameLower) && !USDA_UNREQUESTED_VARIANT_RE.test(fullQueryText)) {
    return 0
  }

  if (brandHint?.trim()) {
    const brandTokens = tokenize(brandHint)
    const brandMatched = brandTokens.every((t) => tokenMatchesWords(t, hayWords))
    if (!brandMatched) return 0
  }

  let hits = 0
  for (const tok of qTokens) {
    if (tokenMatchesWords(tok, hayWords)) hits++
  }
  const recall = hits / qTokens.length

  // For short queries (e.g. "wheat bread", "tuna can"), require EVERY core token to match,
  // ignoring cooking-prep & packaging modifiers ("cooked", "skinless", "in a packet") so USDA entries match cleanly!
  const PREP_OR_UNIT_NOISE = new Set([
    'can', 'box', 'bag', 'pack', 'packet', 'pouch', 'jar', 'bottle', 'slice', 'slices', 'piece', 'pieces',
    'tbsp', 'tsp', 'cup', 'oz', 'cooked', 'raw', 'fresh', 'frozen', 'boiled', 'steamed', 'baked',
    'grilled', 'roasted', 'shredded', 'diced', 'chopped', 'sliced', 'minced', 'skinless', 'boneless',
    'homemade', 'regular', 'plain', 'moderate', 'small', 'medium', 'large', 'portion', 'light',
  ])
  const coreQueryTokens = tokenize(cleanQuery).filter((t) => !PREP_OR_UNIT_NOISE.has(t))
  if (coreQueryTokens.length >= 2 && coreQueryTokens.length <= 4) {
    const coreHits = coreQueryTokens.filter((t) => tokenMatchesWords(t, hayWords)).length
    if (coreHits < coreQueryTokens.length) return 0
  }

  // Precision factor: penalize noisy products with lots of unrelated extra tokens (e.g. branded snacks)
  const prodNameTokens = tokenize(`${prod.brand ?? ''} ${prod.name}`)
  const matchedProdCount = prodNameTokens.filter((w) => qTokens.some((qt) => stemToken(qt) === stemToken(w))).length
  const precision = prodNameTokens.length > 0 ? matchedProdCount / prodNameTokens.length : 0

  // If user asked for a generic whole food with NO brand hint, heavily penalize commercial brands
  const unbrandedWholeFoodPenalty =
    !brandHint?.trim() && WHOLE_FOOD_UNAMBIGUOUS_RE.test(cleanQuery) && Boolean(prod.brand?.trim()) ? -0.35 : 0

  const normQueryKey = (queryCanonicalKey || normalizeCanonicalIngredientKey(cleanQuery)).toLowerCase().replace(/[\s-]+/g, '_')
  const normProdKey = (prod.canonicalKey || normalizeCanonicalIngredientKey(prod.name)).toLowerCase().replace(/[\s-]+/g, '_')
  const canonicalMatchBonus = normQueryKey && normProdKey && normQueryKey === normProdKey ? 0.18 : 0

  const exactBonus = hayText.includes(cleanQuery.toLowerCase()) ? 0.12 : 0
  const verifiedBonus = prod.verified ? 0.04 : 0
  const wholeBonus =
    !brandHint?.trim() && WHOLE_FOOD_UNAMBIGUOUS_RE.test(cleanQuery) && /\b(whole|raw|fresh|cooked|hard-boiled|plain)\b/i.test(prod.name)
      ? 0.08
      : 0

  const rawScore = recall * 0.68 + precision * 0.22 + canonicalMatchBonus + exactBonus + verifiedBonus + wholeBonus + unbrandedWholeFoodPenalty
  return Math.max(0, Math.min(1, rawScore))
}

/* ============================================================================
 * Stage 0 Context (Pre-fetched Recipes & Household Defaults)
 * ============================================================================ */

interface Stage0RecipeCandidate {
  id: string
  title: string
  scope: 'global' | 'household'
  servings: number
  currentRevision: number
  ingredientsSummary: string
}

interface Stage0Context {
  userConstraints: UserDeclaredConstraint[]
  recipeCandidates: Stage0RecipeCandidate[]
  defaultsByKey: Map<string, StoredProductRecord>
}

/* ============================================================================
 * Main 4-Stage Solidifier Factory
 * ============================================================================ */

export function createLogSolidifier(params: {
  dbRuntime: AgentDbRuntime
  providers: ProviderManager
  runner: AgentRunner
  browserClient?: BrowserServiceClient
  jobs?: AiJobManager
}): LogSolidifier {
  const { dbRuntime, providers, runner } = params
  const browserClient = params.browserClient ?? new BrowserServiceClient()
  const jobs = params.jobs ?? createAiJobManager({ dbRuntime })
  const activeJobs = new Set<string>()
  const pendingQueue = new Set<string>()
  let pollerTimer: ReturnType<typeof setInterval> | null = null

  function getQueueDepth(): number {
    return activeJobs.size + pendingQueue.size
  }

  async function loadLogById(logId: string): Promise<StoredFoodLogRecord | null> {
    return await dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(logId)) return dbRuntime.memory.foodLogs.get(logId) ?? null
        const [row] = await db.select().from(foodLogs).where(eq(foodLogs.id, logId)).limit(1)
        if (!row) return dbRuntime.memory.foodLogs.get(logId) ?? null
        const rec: StoredFoodLogRecord = { ...row, calibrationJson: row.calibrationJson ?? null }
        dbRuntime.memory.foodLogs.set(rec.id, rec)
        return rec
      },
      () => dbRuntime.memory.foodLogs.get(logId) ?? null,
    )
  }

  async function loadLogItems(logId: string): Promise<StoredFoodLogItemRecord[]> {
    return await dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(logId)) return dbRuntime.memory.foodLogItems.get(logId) ?? []
        const rows = await db
          .select()
          .from(foodLogItems)
          .where(eq(foodLogItems.foodLogId, logId))
          .orderBy(asc(foodLogItems.sortOrder))
        dbRuntime.memory.foodLogItems.set(logId, rows)
        return rows
      },
      () => dbRuntime.memory.foodLogItems.get(logId) ?? [],
    )
  }

  async function setLogStatus(
    logId: string,
    status: StoredFoodLogRecord['enrichmentStatus'],
    notes?: string,
  ): Promise<void> {
    const existing = dbRuntime.memory.foodLogs.get(logId)
    if (existing) {
      dbRuntime.memory.foodLogs.set(logId, {
        ...existing,
        enrichmentStatus: status,
        enrichmentNotes: notes ?? existing.enrichmentNotes,
        updatedAt: new Date(),
      })
    }
    await dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(logId)) return
        await db
          .update(foodLogs)
          .set({
            enrichmentStatus: status,
            ...(notes !== undefined ? { enrichmentNotes: notes } : {}),
            updatedAt: new Date(),
          })
          .where(eq(foodLogs.id, logId))
      },
      () => undefined,
    )
  }

  /* --------------------------------------------------------------------------
   * Stage 0 (<60ms): Constraints + Top 6 Matching Recipes + Household Defaults
   * -------------------------------------------------------------------------- */

  async function runStage0(log: StoredFoodLogRecord, rawText: string): Promise<Stage0Context> {
    // Strip trailing synthetic "Meal total (...)" summary before extracting per-item constraints
    // so Stage A doesn't lock the entire meal to an AI-guessed summary instead of component totals.
    const constraintSourceText = rawText
      .replace(
        /(?:^|[\s.;,]+)\(?\s*(?:meal\s+total|total\s+meal|overall\s+total|total\s+macros?|total\s+nutrition|nutrition\s+total|estimated\s+total)\s*(?:[:=–—-]|\()\s*[\s\S]+?\)?\s*\.?$/i,
        '',
      )
      .trim()
    const userConstraints = extractUserStatedConstraints(constraintSourceText || rawText)
    const tokens = tokenize(constraintSourceText || rawText).slice(0, 6)

    const defaultsByKey = new Map<string, StoredProductRecord>()
    const recipeCandidates: Stage0RecipeCandidate[] = []

    const fetchContext = dbRuntime.runSafe(
      async (db) => {
        const hhId = isUuid(log.householdId) ? log.householdId : null

        const [recipeRows, defaultRows] = await Promise.all([
          // Top matching Family/Global recipes (cap 20 then score top 6)
          db
            .select({
              id: recipes.id,
              title: recipes.title,
              scope: recipes.scope,
              servings: recipes.servings,
              currentRevision: recipes.currentRevision,
              ingredientsJson: recipes.ingredientsJson,
            })
            .from(recipes)
            .where(
              and(
                isNull(recipes.archivedAt),
                hhId
                  ? or(eq(recipes.scope, 'global'), eq(recipes.householdId, hhId))
                  : eq(recipes.scope, 'global'),
              ),
            )
            .orderBy(desc(recipes.updatedAt))
            .limit(40),
          hhId
            ? db
                .select({
                  canonicalKey: householdIngredientDefaults.canonicalKey,
                  product: products,
                })
                .from(householdIngredientDefaults)
                .innerJoin(products, eq(householdIngredientDefaults.productId, products.id))
                .where(and(eq(householdIngredientDefaults.householdId, hhId), eq(products.status, 'active')))
            : Promise.resolve([]),
        ])

        for (const d of defaultRows) {
          const key = d.canonicalKey.trim().toLowerCase()
          if (key && !defaultsByKey.has(key)) {
            defaultsByKey.set(key, {
              ...d.product,
              micronutrients: d.product.micronutrients ?? {},
              ingredientFlags: d.product.ingredientFlags ?? [],
              allergens: d.product.allergens ?? [],
            })
          }
        }

        // Rank top 6 matching recipes by title/ingredient token overlap
        const scoredRecipes = recipeRows
          .map((r) => {
            const hay = `${r.title} ${(r.ingredientsJson ?? []).map((i) => i.name).join(' ')}`.toLowerCase()
            const hits = tokens.filter((t) => hay.includes(t)).length
            const score = tokens.length > 0 ? hits / tokens.length : 0
            return { r, score }
          })
          .filter((x) => x.score >= 0.25)
          .sort((a, b) => b.score - a.score)
          .slice(0, 6)

        for (const { r } of scoredRecipes) {
          recipeCandidates.push({
            id: r.id,
            title: r.title,
            scope: r.scope,
            servings: r.servings,
            currentRevision: r.currentRevision,
            ingredientsSummary: (r.ingredientsJson ?? [])
              .slice(0, 8)
              .map((i) => `${i.amount} ${i.name}`.trim())
              .join(', '),
          })
        }
      },
      () => {
        // Memory fallback
        const scored = dbRuntime.memory.recipes
          .filter((r) => r.scope === 'global' || r.householdId === log.householdId)
          .map((r) => {
            const hay = `${r.title} ${r.ingredientsJson.map((i) => i.name).join(' ')}`.toLowerCase()
            const hits = tokens.filter((t) => hay.includes(t)).length
            return { r, score: tokens.length > 0 ? hits / tokens.length : 0 }
          })
          .filter((x) => x.score >= 0.25)
          .sort((a, b) => b.score - a.score)
          .slice(0, 6)
        for (const { r } of scored) {
          recipeCandidates.push({
            id: r.id,
            title: r.title,
            scope: r.scope ?? 'household',
            servings: r.servings,
            currentRevision: r.currentRevision ?? 1,
            ingredientsSummary: r.ingredientsJson
              .slice(0, 8)
              .map((i) => `${i.amount} ${i.name}`.trim())
              .join(', '),
          })
        }
      },
      { timeoutMs: 500 },
    )

    // Keep Stage 0 snappy even under cold DB load
    await Promise.race([fetchContext.catch(() => undefined), new Promise((r) => setTimeout(r, 120))])

    return {
      userConstraints,
      recipeCandidates,
      defaultsByKey,
    }
  }

  /* --------------------------------------------------------------------------
   * Stage A: 1 Structured JSON Turn (effort: 'low') or Offline Heuristic Fallback
   * -------------------------------------------------------------------------- */

  interface StageAResult {
    plan: LogDecompositionPlan
    usedAgent: boolean
    directSolidifiedByTools: boolean
    agentError: string | null
  }

  async function runStageA(params: {
    log: StoredFoodLogRecord
    rawText: string
    stage0: Stage0Context
    effectiveScope: SecretScope
    effectiveProviderId: string | undefined
    effectiveModelId: string | undefined
    resolvedOverrides: ResolvedSessionOverrides
    toolCtx: ToolExecutionContext
  }): Promise<StageAResult> {
    const { log, rawText, stage0, effectiveScope, effectiveProviderId, effectiveModelId, resolvedOverrides, toolCtx } =
      params

    if (!effectiveProviderId || !effectiveModelId) {
      return {
        plan: applyDeterministicRecipeMatch(heuristicDecomposeCapture(rawText), stage0, rawText),
        usedAgent: false,
        directSolidifiedByTools: false,
        agentError: null,
      }
    }

    const resolved = await providers.resolveChatExecution(effectiveProviderId, effectiveModelId, effectiveScope)
    if (!resolved.ok) {
      return {
        plan: applyDeterministicRecipeMatch(heuristicDecomposeCapture(rawText), stage0, rawText),
        usedAgent: false,
        directSolidifiedByTools: false,
        agentError: resolved.error ?? null,
      }
    }

    // Prefer fastest non-truncating effort for structured Stage A JSON decomposition
    const fastestEffort: AgentEffort = resolved.supportedEfforts.includes('off')
      ? 'off'
      : resolved.supportedEfforts.includes('minimal')
        ? 'minimal'
        : 'low'
    const wantedEffort = resolvedOverrides.effort ?? fastestEffort
    const clampedEffort = clampEffort(resolved.supportedEfforts, wantedEffort)

    const systemPrompt = [
      'You are the Stage A Meal Capture Decomposer for Nomkin.',
      'Return ONLY a single valid JSON object matching LogDecompositionPlanSchema (no markdown prose outside JSON).',
      '',
      'CRITICAL DECOMPOSITION RULES:',
      '1. NEVER create fake ingredients from macro specs or portion adjectives! If the user says `8": tortilla 10 g protein, 110 calories, 8g fiber, with home made chicken salad with light mayonaise (dukes), heavy full filled 10" tortilla`, those numbers (`10g protein`, `110 calories`, `8g fiber`) belong in `userConstraints[]` on the ONE Tortilla component — NEVER create components named "calories", "fiber", "protein", or a duplicate second tortilla!',
      '2. NEVER invent homemade or assembled Product Cards. Homemade dishes & composed meals (e.g., "homemade chicken salad with light mayonnaise (dukes) in a heavy full-filled tortilla") MUST be ONE entry with entryKind="meal", a clean recipe-ready title (e.g., "Homemade Chicken Salad Wrap"), and REAL atomic ingredients in components[] (e.g., High-Fiber Tortilla 1 wrap with locked 110 kcal/10g P/8g Fib, Cooked Chicken Breast 5 oz, Duke\'s Light Mayonnaise 2 tbsp). Use portion cues like "heavy full filled" to size the filling generously!',
      '3. PARENTHETICAL BRANDS & CLEAN NAMES: Extract parenthetical brands like `(dukes)` into `brandHint: "Duke\'s"` and keep `name` clean (e.g. `"High-Fiber Tortilla"`, `"Cooked Chicken Breast"`, `"Light Mayonnaise"` — NEVER put `"10 g protein"` or `"with "` inside `name`!).',
      '4. SEPARATE standalone drinks and sides (e.g., "one can of pepsi (160 calories)", soda, coffee, chips alongside a meal) into SEPARATE entries with entryKind="product", isStandaloneSideOrDrink=true, mealSlotHint="drink" (for beverages).',
      '5. RESTAURANT COMBOS (e.g., "Big Mac meal with medium fries and Diet Coke") MUST be separate atomic entries with entryKind="product" and productKind="restaurant_menu".',
      '6. EXISTING RECIPES: If the user refers to one of the household/global recipes below, set classification="existing_recipe_match", populate recipeMatch={ recipeId, title, confidence, modifications: [...] }.',
      '7. USER-DECLARED NUMBERS (IRONCLAD LOCKS): Preserve exact user numbers in userConstraints[] on the exact component or entry they apply to.',
      '8. NO STUPID BRAND NAGGING: Whole foods (chicken, eggs, beef, pork, turkey, fish, veggies, fruit, rice, oats, butter, oil), homemade ingredients, basic condiments (light mayo, mayonnaise, mustard), and any item where the user ALREADY stated calories/macros MUST have isAmbiguous=false and clarifyingQuestion=null!',
      '9. ALWAYS include realistic USDA-grounded "estimatedMacros": { "calories", "proteinG", "carbsG", "fatG", "fiberG" } for the logged quantity on EVERY component.',
      '',
      'JSON shape:',
      '{',
      '  "classification": "single_product" | "composed_meal" | "compound_multi_entry" | "existing_recipe_match",',
      '  "rawInput": string,',
      '  "entries": [',
      '    {',
      '      "entryKind": "product" | "meal" | "recipe" | "quick_manual",',
      '      "title": string,',
      '      "mealSlotHint": "breakfast" | "lunch" | "dinner" | "snack" | "drink" | null,',
      '      "servings": number,',
      '      "productKind": "packaged_sku" | "whole_food" | "prepared_retail" | "restaurant_menu" | "supplement",',
      '      "isStandaloneSideOrDrink": boolean,',
      '      "components": [',
      '        {',
      '          "name": string, "canonicalKey": string, "rawText": string,',
      '          "quantity": number, "unit": string, "grams": number | null,',
      '          "brandHint": string | null, "productKind": "whole_food" | "packaged_sku" | "prepared_retail" | "restaurant_menu" | "supplement",',
      '          "isAmbiguous": boolean, "ambiguityReason": string | null, "clarifyingQuestion": string | null,',
      '          "estimatedMacros": { "calories": number, "proteinG": number, "carbsG": number, "fatG": number, "fiberG": number },',
      '          "userConstraints": [{ "field": string, "mode": "total"|"per_unit", "value": number, "unit": string, "rawFragment": string, "source": "utterance" }]',
      '        }',
      '      ],',
      '      "userConstraints": [...],',
      '      "recipeMatch": { "recipeId": string, "title": string, "confidence": number, "modifications": [...] } | null',
      '    }',
      '  ],',
      '  "globalConstraints": [],',
      '  "clarifications": []',
      '}',
    ].join('\n')

    const userPrompt = [
      `Food log ID: "${log.id}" (mealSlot="${log.mealSlot}", servings=${log.servings}, grams=${log.grams ?? 'unspecified'}).`,
      `Raw capture: "${rawText}"`,
      stage0.userConstraints.length
        ? `Pre-extracted user numeric constraints: ${JSON.stringify(stage0.userConstraints)}`
        : 'Pre-extracted user numeric constraints: none',
      stage0.recipeCandidates.length
        ? `Matching saved recipes (top ${stage0.recipeCandidates.length}): ${JSON.stringify(stage0.recipeCandidates)}`
        : 'Matching saved recipes: none',
    ]
      .filter(Boolean)
      .join('\n')

    const messages: PiMessage[] = [{ role: 'user', content: userPrompt, timestamp: Date.now() }]
    const streamOpts: SimpleStreamOptions = {
      sessionId: `solidify-stage-a-${log.id}`,
      reasoning: effortToThinkingLevel(clampedEffort),
      temperature: resolvedOverrides.temperature ?? 0.1,
      maxTokens: resolvedOverrides.maxTokens ?? 4096,
    }

    try {
      let assistantMsg = await withTimeout(
        providers.models.completeSimple(resolved.piModel, { systemPrompt, messages }, streamOpts),
        45_000,
        'STAGE_A',
      )

      if (assistantMsg.stopReason === 'error') {
        return {
          plan: applyDeterministicRecipeMatch(heuristicDecomposeCapture(rawText), stage0, rawText),
          usedAgent: false,
          directSolidifiedByTools: false,
          agentError: assistantMsg.errorMessage || 'Stage A model error',
        }
      }

      // Protocol compatibility: if a scripted provider emits strictly allowed solidification tool calls,
      // execute the bounded tool loop cleanly so existing agentic solidify workflows continue seamlessly.
      const STAGE_A_COMPAT_TOOLS = new Set(['save_product_card', 'solidify_log_item', 'solidify_meal_log'])
      let directToolCalls = assistantMsg.content.filter(
        (c): c is ToolCall => c.type === 'toolCall' && STAGE_A_COMPAT_TOOLS.has(c.name),
      )
      if (directToolCalls.length > 0) {
        for (let round = 0; round < 5 && directToolCalls.length > 0; round++) {
          messages.push(assistantMsg)
          for (const tc of directToolCalls) {
            const res = await dispatchTool(tc.name, tc.arguments, toolCtx)
            const toolResultMsg: ToolResultMessage = {
              role: 'toolResult',
              toolCallId: tc.id,
              toolName: tc.name,
              content: [{ type: 'text', text: res.output }],
              isError: !res.ok,
              timestamp: Date.now(),
            }
            messages.push(toolResultMsg)
          }
          if (assistantMsg.stopReason !== 'toolUse') break
          assistantMsg = await withTimeout(
            providers.models.completeSimple(resolved.piModel, { systemPrompt, messages }, streamOpts),
            20_000,
            'STAGE_A_TOOL_LOOP',
          )
          if (assistantMsg.stopReason === 'error') break
          directToolCalls = assistantMsg.content.filter(
            (c): c is ToolCall => c.type === 'toolCall' && STAGE_A_COMPAT_TOOLS.has(c.name),
          )
        }

        const postLog = await loadLogById(log.id)
        if (
          postLog &&
          (postLog.enrichmentStatus === 'verified' || postLog.enrichmentStatus === 'needs_confirm') &&
          (postLog.calories > 0 || postLog.productId !== null)
        ) {
          return {
            plan: heuristicDecomposeCapture(rawText),
            usedAgent: true,
            directSolidifiedByTools: true,
            agentError: null,
          }
        }
      }

      const textResponse = assistantMsg.content
        .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
        .map((c) => c.text)
        .join('\n')

      const rawJson = extractJsonObject(textResponse)
      const normalizedJson = rawJson ? normalizeStageAPlanJson(rawJson, rawText) : null
      const parsed = normalizedJson ? LogDecompositionPlanSchema.safeParse(normalizedJson) : null
      if (parsed?.success) {
        return {
          plan: attachMissingConstraints(parsed.data, stage0.userConstraints),
          usedAgent: true,
          directSolidifiedByTools: false,
          agentError: null,
        }
      }

      return {
        plan: applyDeterministicRecipeMatch(heuristicDecomposeCapture(rawText), stage0, rawText),
        usedAgent: false,
        directSolidifiedByTools: false,
        agentError: parsed ? `Stage A schema fallback: ${parsed.error.issues[0]?.message ?? 'invalid JSON'}` : null,
      }
    } catch (err) {
      return {
        plan: applyDeterministicRecipeMatch(heuristicDecomposeCapture(rawText), stage0, rawText),
        usedAgent: false,
        directSolidifiedByTools: false,
        agentError: err instanceof Error ? err.message : String(err),
      }
    }
  }

  function applyDeterministicRecipeMatch(
    plan: LogDecompositionPlan,
    stage0: Stage0Context,
    rawText: string,
  ): LogDecompositionPlan {
    if (stage0.recipeCandidates.length === 0) return plan
    const rawLower = rawText.toLowerCase()
    for (const cand of stage0.recipeCandidates) {
      const titleLower = cand.title.toLowerCase().trim()
      if (titleLower.length >= 4 && rawLower.includes(titleLower)) {
        const primary = plan.entries[0]
        if (primary) {
          primary.entryKind = 'recipe'
          primary.title = cand.title
          primary.recipeMatch = {
            recipeId: cand.id,
            title: cand.title,
            confidence: 0.9,
          }
          return { ...plan, classification: 'existing_recipe_match' }
        }
      }
    }
    return plan
  }

  function attachMissingConstraints(
    plan: LogDecompositionPlan,
    extracted: readonly UserDeclaredConstraint[],
  ): LogDecompositionPlan {
    if (extracted.length === 0) return plan
    const alreadyPresent = new Set<string>()
    for (const e of plan.entries) {
      for (const c of e.userConstraints) alreadyPresent.add(`${c.field}:${c.value}:${c.mode}`)
      for (const comp of e.components) {
        for (const c of comp.userConstraints) alreadyPresent.add(`${c.field}:${c.value}:${c.mode}`)
      }
    }

    for (const c of extracted) {
      const sig = `${c.field}:${c.value}:${c.mode}`
      if (alreadyPresent.has(sig)) continue
      const hintTokens = tokenize(c.appliesToHint ?? '')
      let attached = false

      if (hintTokens.length > 0) {
        for (const entry of plan.entries) {
          for (const comp of entry.components) {
            const hay = `${comp.name} ${comp.rawText ?? ''} ${comp.brandHint ?? ''}`.toLowerCase()
            if (hintTokens.some((t) => hay.includes(t))) {
              comp.userConstraints.push(c)
              attached = true
              break
            }
          }
          if (attached) break
          const entryHay = entry.title.toLowerCase()
          if (hintTokens.some((t) => entryHay.includes(t))) {
            entry.userConstraints.push(c)
            attached = true
            break
          }
        }
      }

      if (!attached && plan.entries.length === 1) {
        const only = plan.entries[0]!
        if (only.components.length === 1) {
          only.components[0]!.userConstraints.push(c)
        } else {
          only.userConstraints.push(c)
        }
      }
    }
    return plan
  }

  /* --------------------------------------------------------------------------
   * Recipe Expansion (`existing_recipe_match` + `recipeMatch.modifications[]`)
   * -------------------------------------------------------------------------- */

  async function expandMatchedRecipes(
    plan: LogDecompositionPlan,
    householdId: string,
  ): Promise<LogDecompositionPlan> {
    if (!isUuid(householdId)) return plan
    for (const entry of plan.entries) {
      const match = entry.recipeMatch
      if (!match?.recipeId || !isUuid(match.recipeId)) continue

      const expanded = await dbRuntime.runSafe<DecomposedComponent[] | null>(
        async (db) => {
          const [recipeRow] = await db
            .select()
            .from(recipes)
            .where(
              and(
                eq(recipes.id, match.recipeId),
                isNull(recipes.archivedAt),
                or(eq(recipes.scope, 'global'), eq(recipes.householdId, householdId)),
              ),
            )
            .limit(1)
          if (!recipeRow) return null

          const ingRows = await db
            .select()
            .from(recipeIngredients)
            .where(eq(recipeIngredients.recipeId, recipeRow.id))
            .orderBy(asc(recipeIngredients.sortOrder))
          if (ingRows.length === 0) return null

          const [bindings, defs] = await Promise.all([
            db
              .select()
              .from(householdRecipeBindings)
              .where(
                and(
                  eq(householdRecipeBindings.householdId, householdId),
                  eq(householdRecipeBindings.recipeId, recipeRow.id),
                ),
              ),
            db
              .select()
              .from(householdIngredientDefaults)
              .where(eq(householdIngredientDefaults.householdId, householdId)),
          ])

          const prodIds = new Set<string>()
          for (const b of bindings) prodIds.add(b.productId)
          for (const i of ingRows) if (i.defaultProductId) prodIds.add(i.defaultProductId)
          for (const d of defs) prodIds.add(d.productId)

          const prodRows = prodIds.size
            ? await db
                .select()
                .from(products)
                .where(and(inArray(products.id, [...prodIds]), eq(products.status, 'active')))
            : []

          const productsById = new Map(
            prodRows.map((p) => [
              p.id,
              {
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
              },
            ]),
          )

          const resolvedIngs = resolveRecipeIngredientsForHousehold({
            recipeScope: recipeRow.scope,
            ingredients: ingRows,
            productsById,
            bindings,
            householdDefaults: defs,
          })

          const servingScale = (entry.servings || 1) / Math.max(0.01, recipeRow.servings || 1)
          const comps: DecomposedComponent[] = resolvedIngs.map((ri) => ({
            name: ri.productName ? (ri.productBrand ? `${ri.productBrand} ${ri.productName}` : ri.productName) : ri.canonicalName,
            canonicalKey: ri.canonicalKey,
            rawText: `${Math.round(ri.usedQuantity * servingScale * 100) / 100} ${ri.usedUnit ?? ''} ${ri.canonicalName}`.trim(),
            quantity: Math.max(0.05, Math.round(ri.usedQuantity * servingScale * 100) / 100),
            unit: ri.usedUnit ?? 'serving',
            grams: ri.usedGrams ? Math.round(ri.usedGrams * servingScale * 10) / 10 : null,
            brandHint: ri.productBrand,
            userConstraints: [],
            estimatedMacros: {
              calories: Math.round(ri.macros.calories * servingScale),
              proteinG: Math.round(ri.macros.proteinG * servingScale * 10) / 10,
              carbsG: Math.round(ri.macros.carbsG * servingScale * 10) / 10,
              fatG: Math.round(ri.macros.fatG * servingScale * 10) / 10,
              fiberG: Math.round(ri.macros.fiberG * servingScale * 10) / 10,
              sugarG: Math.round(ri.macros.sugarG * servingScale * 10) / 10,
              addedSugarG: Math.round(ri.macros.addedSugarG * servingScale * 10) / 10,
              saturatedFatG: Math.round(ri.macros.saturatedFatG * servingScale * 10) / 10,
              sodiumMg: Math.round(ri.macros.sodiumMg * servingScale),
              cholesterolMg: Math.round(ri.macros.cholesterolMg * servingScale),
            },
          }))

          // Apply recipeMatch.modifications[] (add, remove, scale, substitute)
          for (const mod of match.modifications ?? []) {
            const targetTokens = tokenize(mod.ingredientName)
            const findIdx = () =>
              comps.findIndex((c) => {
                const hay = `${c.name} ${c.canonicalKey ?? ''}`.toLowerCase()
                return targetTokens.some((t) => hay.includes(t))
              })

            if (mod.action === 'remove') {
              const idx = findIdx()
              if (idx !== -1) comps.splice(idx, 1)
            } else if (mod.action === 'scale') {
              const idx = findIdx()
              const factor = mod.factor ?? 2
              if (idx !== -1 && factor > 0) {
                const c = comps[idx]!
                c.quantity = Math.round(c.quantity * factor * 100) / 100
                if (c.grams) c.grams = Math.round(c.grams * factor * 10) / 10
                if (c.estimatedMacros) {
                  c.estimatedMacros = {
                    ...c.estimatedMacros,
                    calories: Math.round(c.estimatedMacros.calories * factor),
                    proteinG: Math.round(c.estimatedMacros.proteinG * factor * 10) / 10,
                    carbsG: Math.round(c.estimatedMacros.carbsG * factor * 10) / 10,
                    fatG: Math.round(c.estimatedMacros.fatG * factor * 10) / 10,
                  }
                }
              }
            } else if (mod.action === 'substitute' && mod.replacementName) {
              const idx = findIdx()
              const replacement: DecomposedComponent = {
                name: mod.replacementName,
                canonicalKey: normalizeCanonicalIngredientKey(mod.replacementName),
                rawText: mod.replacementName,
                quantity: idx !== -1 ? comps[idx]!.quantity : 1,
                unit: idx !== -1 ? comps[idx]!.unit : 'serving',
                grams: null,
                userConstraints: [],
              }
              if (idx !== -1) comps[idx] = replacement
              else comps.push(replacement)
            } else if (mod.action === 'add') {
              comps.push({
                name: mod.ingredientName,
                canonicalKey: normalizeCanonicalIngredientKey(mod.ingredientName),
                rawText: mod.ingredientName,
                quantity: mod.factor ?? 1,
                unit: 'serving',
                grams: null,
                userConstraints: [],
              })
            }
          }

          return comps
        },
        () => null,
      )

      if (expanded && expanded.length > 0) {
        entry.entryKind = 'recipe'
        entry.components = expanded
      }
    }
    return plan
  }

  /* --------------------------------------------------------------------------
   * Stage B: Single-Flight Atomic Product Resolution Cascade (Active Products ONLY!)
   * -------------------------------------------------------------------------- */

  async function searchActiveCatalogCandidates(params: {
    query: string
    brandHint?: string | null
    canonicalKey?: string | null
    upc?: string | null
    householdId?: string | null
  }): Promise<StoredProductRecord[]> {
    const cleanUpc = params.upc?.replace(/[^0-9]/g, '') || undefined
    const cleanedQuery = cleanClausePrefix(params.query)
    const q = `${params.brandHint ?? ''} ${cleanedQuery}`.trim()
    const key = params.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(cleanedQuery)
    const hhId = isUuid(params.householdId) ? params.householdId : null

    // 1. Try Meilisearch (always re-hydrated & filtered by status='active' in Postgres!)
    if (dbRuntime.meili && (q || cleanUpc)) {
      try {
        const tenantFilter = hhId
          ? `(householdId IS NULL OR householdId = "${hhId}")`
          : 'householdId IS NULL'
        const meiliRes = await withTimeout(
          dbRuntime.meili.index(MEILI_INDEXES.products).search(cleanUpc ?? q, {
            limit: 6,
            filter: [tenantFilter],
          }),
          1_500,
          'MEILI_SEARCH',
        )
        const hitIds = (meiliRes.hits as Array<{ id?: unknown }>)
          .map((h) => h.id)
          .filter((id): id is string => typeof id === 'string' && isUuid(id))

        if (hitIds.length > 0) {
          const activeRows = await dbRuntime.runSafe<StoredProductRecord[]>(
            async (db) => {
              const rows = await db
                .select()
                .from(products)
                .where(
                  and(
                    inArray(products.id, hitIds),
                    eq(products.status, 'active'),
                    hhId
                      ? or(isNull(products.householdId), eq(products.householdId, hhId))
                      : isNull(products.householdId),
                  ),
                )
              return rows.map((r) => ({
                ...r,
                micronutrients: r.micronutrients ?? {},
                ingredientFlags: r.ingredientFlags ?? [],
                allergens: r.allergens ?? [],
              }))
            },
            () => [],
          )
          if (activeRows.length > 0) return activeRows
        }
      } catch {
        // Fall through cleanly to Postgres / memory
      }
    }

    // 2. Authoritative Postgres query (`status = 'active'` ALWAYS enforced!)
    return await dbRuntime.runSafe<StoredProductRecord[]>(
      async (db) => {
        const tenantCond = hhId
          ? or(isNull(products.householdId), eq(products.householdId, hhId))
          : isNull(products.householdId)

        const conditions = [eq(products.status, 'active'), tenantCond]
        if (cleanUpc) {
          conditions.push(eq(products.upc, cleanUpc))
        } else {
          const textMatches = [
            ilike(products.name, `%${params.query.trim()}%`),
            ilike(products.name, `%${q}%`),
          ]
          if (key) textMatches.push(eq(products.canonicalKey, key))
          if (params.brandHint?.trim()) textMatches.push(ilike(products.brand, `%${params.brandHint.trim()}%`))
          conditions.push(or(...textMatches)!)
        }

        const rows = await db
          .select()
          .from(products)
          .where(and(...conditions))
          .orderBy(desc(products.verified), desc(products.updatedAt))
          .limit(12)

        return rows.map((r) => ({
          ...r,
          micronutrients: r.micronutrients ?? {},
          ingredientFlags: r.ingredientFlags ?? [],
          allergens: r.allergens ?? [],
        }))
      },
      () => {
        const out: StoredProductRecord[] = []
        for (const p of dbRuntime.memory.products.values()) {
          if ((p.status ?? 'active') !== 'active') continue
          if (p.householdId && hhId && p.householdId !== hhId) continue
          if (cleanUpc) {
            if (p.upc === cleanUpc) out.push(p)
            continue
          }
          const score = scoreProductNameMatch(params.query, params.brandHint, p, key)
          if (score >= 0.5) out.push(p)
        }
        return out
      },
    )
  }

  async function resolveAtomicComponentProduct(params: {
    comp: DecomposedComponent
    stage0: Stage0Context
    householdId: string
    allowExternal: boolean
    canRunAgent: boolean
    effectiveScope: SecretScope
    sessionOverrides?: AgentSessionOverrides
    signal: AbortSignal
  }): Promise<SingleFlightProductResolution> {
    const { comp, stage0, householdId, allowExternal, canRunAgent, sessionOverrides, signal } = params
    const canonicalKey = (comp.canonicalKey || normalizeCanonicalIngredientKey(comp.name)).toLowerCase()
    const upcMatch = comp.rawText?.match(/\b(\d{8,14})\b/)?.[1] ?? null

    // Tier 1: Household Staple Defaults (fast, household-scoped, active only)
    const defaultHit = canonicalKey ? stage0.defaultsByKey.get(canonicalKey) : undefined
    if (defaultHit && scoreProductNameMatch(comp.name, comp.brandHint, defaultHit, canonicalKey) >= 0.45) {
      return {
        product: defaultHit,
        source: 'default',
        confidence: 'high',
        candidateIds: [defaultHit.id],
        usedAgent: false,
      }
    }

    // Tier 2+: Single-flight coalesced Catalog -> OFF/USDA -> Scoped Product Researcher
    const sfKey = buildSingleFlightKey({
      householdId,
      upc: upcMatch,
      canonicalKey,
      name: comp.name,
      brandHint: comp.brandHint,
    })

    const existingPromise = inFlightProductResolutions.get(sfKey)
    if (existingPromise) {
      return await raceWithAbort(existingPromise, signal)
    }

    // Decouple internal resolution timeout from individual caller signals so one aborted waiter never poisons sibling callers.
    const internalAc = new AbortController()
    const internalTimer = setTimeout(() => internalAc.abort(), 30_000)

    const resolveTask = (async (): Promise<SingleFlightProductResolution> => {
      if (internalAc.signal.aborted) throw new Error('ABORTED')

      // 2a. Local Active Catalog / Meilisearch
      const catalogCandidates = await searchActiveCatalogCandidates({
        query: comp.name,
        brandHint: comp.brandHint,
        canonicalKey,
        upc: upcMatch,
        householdId,
      })

      const scoredCatalog = catalogCandidates
        .map((p) => ({ p, score: scoreProductNameMatch(comp.name, comp.brandHint, p, canonicalKey) }))
        .sort((a, b) => b.score - a.score)

      // NEVER suggest score-0 or unrelated stopword collisions (e.g. "Ramen bowl with beef" for chicken salad!)
      const candidateIds = scoredCatalog
        .filter((x) => x.score >= 0.45)
        .slice(0, 3)
        .map((x) => x.p.id)
      const bestCatalog = scoredCatalog[0]

      if (bestCatalog && (Boolean(upcMatch) || bestCatalog.score >= 0.72)) {
        return {
          product: bestCatalog.p,
          source: 'catalog',
          confidence: upcMatch || bestCatalog.score >= 0.9 ? 'exact' : 'high',
          candidateIds,
          usedAgent: false,
        }
      }

      if (signal.aborted) throw new Error('ABORTED')

      // 2b. External OpenFoodFacts / USDA FoodData Central
      if (allowExternal) {
        if (upcMatch) {
          try {
            const off = await withTimeout(lookupOpenFoodFactsByBarcode(upcMatch), 8_000, 'OFF_BARCODE')
            if (off && checkAtomicProductCandidate({ name: off.name, brand: off.brand, calories: off.calories }).ok) {
              let imageUrl: string | null = null
              if (stageBImageAutofindEnabled()) {
                const found = await findProductImage({
                  name: off.name,
                  brand: off.brand,
                  upc: upcMatch,
                  timeoutMs: 5_000,
                }).catch(() => null)
                imageUrl = found?.imageUrl ?? null
              }
              const saved = await saveAtomicProductCard(
                {
                  name: off.name,
                  brand: off.brand ?? null,
                  upc: upcMatch,
                  externalId: off.externalId ?? `off:${upcMatch}`,
                  source: 'openfoodfacts',
                  productKind: comp.productKind ?? 'packaged_sku',
                  canonicalKey,
                  imageUrl,
                  servingSizeText: off.servingSizeText ?? '100g',
                  servingWeightGrams: off.servingWeightGrams ?? 100,
                  calories: off.calories,
                  proteinG: off.proteinG,
                  carbsG: off.carbsG,
                  fatG: off.fatG,
                  fiberG: off.fiberG ?? 0,
                  sugarG: off.sugarG ?? 0,
                  addedSugarG: off.addedSugarG ?? 0,
                  saturatedFatG: off.saturatedFatG ?? 0,
                  sodiumMg: off.sodiumMg ?? 0,
                  cholesterolMg: off.cholesterolMg ?? 0,
                  ingredientsText: off.ingredientsText ?? null,
                  verified: true,
                },
                dbRuntime,
                { householdId },
              )
              return {
                product: saved,
                source: 'openfoodfacts',
                confidence: 'exact',
                candidateIds: [saved.id, ...candidateIds].slice(0, 3),
                usedAgent: false,
              }
            }
          } catch {
            // Fall through cleanly
          }
        }

        if (!signal.aborted && !comp.brandHint && comp.productKind !== 'restaurant_menu') {
          try {
            // Query ONLY USDA whole-food/generic datasets (NEVER Branded Easter candy like "MILKY WAY EGGS"!)
            const cleanedUsdaName = cleanClausePrefix(comp.name)
              .replace(
                /\b(?:cooked|raw|skinless|boneless|fresh|frozen|boiled|steamed|baked|grilled|roasted|shredded|diced|chopped|sliced|minced|in\s+a\s+packet|in\s+a\s+box|packet|pouch)\b/gi,
                ' ',
              )
              .replace(/\s+/g, ' ')
              .trim() || cleanClausePrefix(comp.name)
            const usdaQuery = WHOLE_FOOD_UNAMBIGUOUS_RE.test(cleanedUsdaName) && /\beggs?\b/i.test(cleanedUsdaName)
              ? 'egg whole cooked hard-boiled'
              : cleanedUsdaName
            const usdaHits = await withTimeout(
              searchUsdaFoodDataCentral(usdaQuery, process.env.USDA_FDC_API_KEY ?? 'DEMO_KEY', 8, {
                dataTypes: ['Foundation', 'SR Legacy', 'Survey (FNDDS)'],
              }),
              8_000,
              'USDA_SEARCH',
            )
            const scoredUsda = usdaHits
              .filter(
                (hit) =>
                  hit.calories > 0 &&
                  checkAtomicProductCandidate({
                    name: hit.name,
                    brand: hit.brand,
                    calories: hit.calories,
                    productKind: comp.productKind ?? 'whole_food',
                  }).ok,
              )
              .map((hit) => ({
                hit,
                score: scoreProductNameMatch(
                  comp.name,
                  null,
                  {
                    name: hit.name,
                    brand: hit.brand,
                    canonicalKey: normalizeCanonicalIngredientKey(hit.name),
                    category: hit.category,
                    verified: true,
                    servingSizeText: hit.servingSizeText,
                    productKind: 'whole_food',
                  },
                  canonicalKey,
                ),
              }))
              .filter((x) => x.score >= 0.56)
              .sort((a, b) => b.score - a.score)

            const topUsda = scoredUsda[0]?.hit
            if (topUsda) {
              let imageUrl: string | null = null
              if (stageBImageAutofindEnabled()) {
                const searxngUrl = await providers.resolveSearxngUrl().catch(() => null)
                const found = await findProductImage({
                  name: topUsda.name,
                  brand: topUsda.brand,
                  searxngUrl,
                  timeoutMs: 5_000,
                }).catch(() => null)
                imageUrl = found?.imageUrl ?? null
              }
              const saved = await saveAtomicProductCard(
                {
                  name: topUsda.name,
                  brand: topUsda.brand ?? null,
                  externalId: topUsda.externalId ?? null,
                  source: 'usda',
                  productKind: comp.productKind ?? (WHOLE_FOOD_UNAMBIGUOUS_RE.test(comp.name) ? 'whole_food' : 'packaged_sku'),
                  canonicalKey,
                  imageUrl,
                  servingSizeText: topUsda.servingSizeText ?? '100g',
                  servingWeightGrams: topUsda.servingWeightGrams ?? 100,
                  calories: topUsda.calories,
                  proteinG: topUsda.proteinG,
                  carbsG: topUsda.carbsG,
                  fatG: topUsda.fatG,
                  fiberG: topUsda.fiberG ?? 0,
                  sugarG: topUsda.sugarG ?? 0,
                  addedSugarG: topUsda.addedSugarG ?? 0,
                  saturatedFatG: topUsda.saturatedFatG ?? 0,
                  sodiumMg: topUsda.sodiumMg ?? 0,
                  cholesterolMg: topUsda.cholesterolMg ?? 0,
                  ingredientsText: topUsda.ingredientsText ?? null,
                  verified: true,
                },
                dbRuntime,
                { householdId },
              )
              return {
                product: saved,
                source: 'usda',
                confidence: WHOLE_FOOD_UNAMBIGUOUS_RE.test(comp.name) ? 'high' : 'medium',
                candidateIds: [saved.id, ...candidateIds].slice(0, 3),
                usedAgent: false,
              }
            }
          } catch {
            // Fall through cleanly
          }
        }
      }

      if (signal.aborted) throw new Error('ABORTED')

      // 2c. Scoped `product-researcher` ONLY for missing real branded / deli / restaurant items
      const shouldResearch =
        canRunAgent &&
        (Boolean(comp.brandHint) ||
          comp.productKind === 'restaurant_menu' ||
          comp.productKind === 'prepared_retail' ||
          comp.productKind === 'packaged_sku' ||
          !bestCatalog)

      if (shouldResearch) {
        const searchTerm = comp.brandHint ? `${comp.brandHint} ${comp.name}` : comp.name
        const researchPrompt = [
          `Research ONE single atomic real-world food/product: "${searchTerm}" (expected productKind: "${comp.productKind ?? 'packaged_sku'}").`,
          'STRICT ATOMICITY: NEVER create a "HOMEMADE", "ASSEMBLED", or multi-dish composite Product Card.',
          'Run at most 1-2 focused searches, then IMMEDIATELY call save_product_card ONCE with exact per-serving nutrition facts, servingSizeText (e.g. "1 tbsp (15g)", "1 can (12 fl oz)", "2 slices (52g)"), servingWeightGrams, and brand.',
          'Keep it fast (<20 seconds).',
        ].join('\n')

        const turn = await withTimeout(
          runner.runTurn({
            agentId: 'product-researcher',
            conversationKind: 'background_job',
            householdId,
            scope: params.effectiveScope,
            message: researchPrompt,
            sessionOverrides: withEffortOverride(sessionOverrides, 'low'),
            maxSteps: 4,
            signal: internalAc.signal,
          }),
          25_000,
          'STAGE_B_RESEARCHER',
        )

        const firstCard = turn.productCards[0]
        if (firstCard?.id) {
          const persistedProd = await dbRuntime.runSafe<StoredProductRecord | null>(
            async (db) => {
              if (!isUuid(firstCard.id)) return dbRuntime.memory.products.get(firstCard.id) ?? null
              const [row] = await db
                .select()
                .from(products)
                .where(and(eq(products.id, firstCard.id), eq(products.status, 'active')))
                .limit(1)
              if (!row) return null
              return {
                ...row,
                micronutrients: row.micronutrients ?? {},
                ingredientFlags: row.ingredientFlags ?? [],
                allergens: row.allergens ?? [],
              }
            },
            () => {
              const p = dbRuntime.memory.products.get(firstCard.id)
              return p && (p.status ?? 'active') === 'active' ? p : null
            },
          )
          if (
            persistedProd &&
            checkAtomicProductCandidate({
              name: persistedProd.name,
              brand: persistedProd.brand,
              calories: persistedProd.calories,
              productKind: persistedProd.productKind,
            }).ok
          ) {
            return {
              product: persistedProd,
              source: 'product_researcher',
              confidence: 'high',
              candidateIds: [persistedProd.id, ...candidateIds].slice(0, 3),
              usedAgent: true,
            }
          }
        }
      }

      // Soft fallback to best partial catalog match if one exists
      if (bestCatalog && bestCatalog.score >= 0.5) {
        return {
          product: bestCatalog.p,
          source: 'catalog',
          confidence: 'medium',
          candidateIds,
          usedAgent: false,
        }
      }

      return {
        product: null,
        source: 'none',
        confidence: 'unresolved',
        candidateIds,
        usedAgent: false,
      }
    })()

    inFlightProductResolutions.set(sfKey, resolveTask)
    try {
      return await raceWithAbort(resolveTask, signal)
    } finally {
      clearTimeout(internalTimer)
      inFlightProductResolutions.delete(sfKey)
    }
  }

  /* --------------------------------------------------------------------------
   * Stage C: Scale & Reconcile Component Against Locks (Per-Unit & Total)
   * -------------------------------------------------------------------------- */

  function buildReconciledComponent(params: {
    comp: DecomposedComponent
    resolution: SingleFlightProductResolution | null
    existingLocks?: UserMacroLocks
    failedReason?: string | null
  }): SolidifiedComponentInput {
    const { comp, resolution, existingLocks, failedReason } = params
    const canonicalKey = (comp.canonicalKey || normalizeCanonicalIngredientKey(comp.name)).toLowerCase()
    const utteranceLocks = constraintsToUserMacroLocks(comp.userConstraints, 'utterance')
    const mergedLocks: UserMacroLocks = {
      ...utteranceLocks,
      ...(existingLocks ?? {}),
    }

    const prod = resolution?.product ?? null

    if (prod) {
      const mult = resolveProductServingMultiplier(prod, comp.quantity, comp.unit, comp.grams)
      const scaled = multiplyServingMacros(
        {
          calories: prod.calories,
          proteinG: prod.proteinG,
          carbsG: prod.carbsG,
          fatG: prod.fatG,
          fiberG: prod.fiberG,
          sugarG: prod.sugarG,
          addedSugarG: prod.addedSugarG,
          saturatedFatG: prod.saturatedFatG,
          sodiumMg: prod.sodiumMg,
          cholesterolMg: prod.cholesterolMg,
          grams: prod.servingWeightGrams,
        },
        mult.servings,
      )

      const productDisplayName = formatProductDisplayName(prod.brand, prod.name)
      const reconciled = reconcileComponentMacros(scaled, mergedLocks, {
        quantity: comp.quantity,
        productId: prod.id,
        productName: productDisplayName,
        sourceLabel: `${productDisplayName} (${prod.servingSizeText})`,
      })

      const userTextLower = `${comp.brandHint ?? ''} ${comp.rawText ?? ''} ${comp.name}`.toLowerCase()
      const brandTokensInProduct = prod.brand ? tokenize(prod.brand) : []
      const userSpecifiedMatchedBrand =
        Boolean(comp.brandHint?.trim()) ||
        (brandTokensInProduct.length > 0 &&
          brandTokensInProduct.some((bt) => {
            const stem = bt.replace(/s$/, '')
            return bt.length >= 3 && (userTextLower.includes(bt) || (stem.length >= 3 && userTextLower.includes(stem)))
          }))

      const normAmbigKey = canonicalKey.replace(/[\s-]+/g, '_')
      const isWholeOrHomemade =
        comp.productKind === 'whole_food' ||
        WHOLE_FOOD_UNAMBIGUOUS_RE.test(comp.name) ||
        HOMEMADE_OR_WHOLE_PREP_RE.test(comp.name) ||
        HOMEMADE_OR_WHOLE_PREP_RE.test(comp.rawText ?? '')
      const hasUserCalorieLock = Boolean(mergedLocks.calories)
      const isGenericUnbranded =
        !userSpecifiedMatchedBrand &&
        !isWholeOrHomemade &&
        !hasUserCalorieLock &&
        resolution!.source !== 'default' &&
        resolution!.source !== 'usda' &&
        (Boolean(comp.isAmbiguous) || GENERIC_AMBIGUOUS_KEYS.has(normAmbigKey))

      const isAmbiguous =
        Boolean(failedReason) ||
        resolution!.confidence === 'low' ||
        resolution!.confidence === 'unresolved' ||
        isGenericUnbranded

      const clarifyingQuestion = isAmbiguous
        ? comp.clarifyingQuestion ?? `Optional: pick your exact product for ${comp.name}, or tap Looks Good.`
        : null

      return {
        productId: prod.id,
        name: productDisplayName,
        canonicalKey: canonicalKey || prod.canonicalKey,
        rawText: comp.rawText ?? comp.name,
        quantity: comp.quantity,
        unit: comp.unit || 'serving',
        servings: mult.servings,
        grams: mult.grams,
        ...reconciled.effectiveMacros,
        enrichmentStatus: isAmbiguous ? 'needs_confirm' : 'verified',
        matchConfidence: resolution!.confidence,
        isAmbiguous,
        ambiguityReason: isAmbiguous
          ? failedReason ?? comp.ambiguityReason ?? 'Optional brand check — confirm or pick your preferred product'
          : null,
        clarifyingQuestion,
        candidateProductIds: resolution!.candidateIds,
        officialLabelMacrosJson: reconciled.officialLabelNotice,
        userLocksJson: reconciled.userLocks,
        notes: `${mult.reason} (${resolution!.source})`,
      }
    }

    // No linked SKU — guarantee sensible approximate nutrition (AI estimate or deterministic USDA estimator)
    // so components NEVER land at 0 kcal or demand brand entry from the user!
    const zeroCalAllowed = isNaturallyZeroCalorieFood(comp.name)
    const fallbackEst =
      comp.estimatedMacros && comp.estimatedMacros.calories > 0
        ? null
        : estimateFoodMacros({
            name: comp.name,
            quantity: comp.quantity,
            unit: comp.unit,
            grams: comp.grams,
          })

    const baseEstimated = fallbackEst
      ? {
          calories: fallbackEst.calories,
          proteinG: fallbackEst.proteinG,
          carbsG: fallbackEst.carbsG,
          fatG: fallbackEst.fatG,
          fiberG: fallbackEst.fiberG,
          sugarG: fallbackEst.sugarG,
          addedSugarG: fallbackEst.addedSugarG,
          saturatedFatG: fallbackEst.saturatedFatG,
          sodiumMg: fallbackEst.sodiumMg,
        }
      : (comp.estimatedMacros ?? {})

    const reconciled = reconcileComponentMacros(baseEstimated, mergedLocks, {
      quantity: comp.quantity,
      productName: comp.name,
    })

    const resolvedGrams = comp.grams ?? fallbackEst?.grams ?? null
    const hasGroundedCalories = reconciled.effectiveMacros.calories > 0 || zeroCalAllowed

    return {
      productId: null,
      name: comp.name,
      canonicalKey: canonicalKey || null,
      rawText: comp.rawText ?? comp.name,
      quantity: comp.quantity,
      unit: comp.unit || 'serving',
      servings: comp.quantity,
      grams: resolvedGrams,
      ...reconciled.effectiveMacros,
      enrichmentStatus: hasGroundedCalories ? 'estimated' : 'needs_confirm',
      matchConfidence: hasGroundedCalories ? 'medium' : 'unresolved',
      isAmbiguous: !hasGroundedCalories,
      ambiguityReason: hasGroundedCalories
        ? null
        : failedReason
          ? `Research incomplete (${failedReason.slice(0, 120)})`
          : 'Estimated nutrition facts',
      clarifyingQuestion: null,
      candidateProductIds: resolution?.candidateIds ?? [],
      officialLabelMacrosJson: reconciled.officialLabelNotice,
      userLocksJson: reconciled.userLocks,
      notes: failedReason
        ? `Estimated fallback (${fallbackEst?.note ?? 'USDA estimate'})`
        : fallbackEst?.note ?? 'AI nutrition estimate',
    }
  }

  async function estimateMissingComponentsWithAi(params: {
    items: Array<{ name: string; quantity: number; unit: string; grams: number | null }>
    scope: SecretScope
    providerId?: string
    modelId?: string
    sessionOverrides?: AgentSessionOverrides
  }): Promise<Array<NonNullable<DecomposedComponent['estimatedMacros']>> | null> {
    if (params.items.length === 0) return null
    try {
      const resolved =
        params.providerId && params.modelId
          ? await providers.resolveChatExecution(params.providerId, params.modelId, params.scope)
          : null
      if (!resolved?.ok) return null

      const msg = await withTimeout(
        providers.models.completeSimple(
          resolved.piModel,
          {
            systemPrompt:
              'You estimate realistic calories and macros for everyday foods when exact brand SKUs were not found. Return ONLY valid JSON: {"items":[{"calories":number,"proteinG":number,"carbsG":number,"fatG":number,"fiberG":number,"grams":number}]}. Never return 0 calories unless the food is water, black coffee, unsweetened tea, or zero-calorie soda.',
            messages: [
              {
                role: 'user',
                content: `Estimate nutrition for the exact quantities below (same array length ${params.items.length}):\n${JSON.stringify(params.items)}`,
                timestamp: Date.now(),
              },
            ],
          },
          {
            sessionId: `solidify-est-${Date.now()}`,
            reasoning: clampEffort(resolved.supportedEfforts, 'low') === 'off' ? undefined : 'low',
            temperature: 0.1,
            maxTokens: 700,
          },
        ),
        10_000,
        'STAGE_B_AI_ESTIMATE',
      )
      if (!msg || msg.stopReason === 'error') return null
      const txt = msg.content
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
      const obj = extractJsonObject(txt) as { items?: Array<Record<string, unknown>> } | null
      if (!obj || !Array.isArray(obj.items) || obj.items.length !== params.items.length) return null
      return obj.items.map((it) => ({
        calories: Math.max(0, Math.round(Number(it.calories) || 0)),
        proteinG: Math.max(0, Math.round((Number(it.proteinG) || 0) * 10) / 10),
        carbsG: Math.max(0, Math.round((Number(it.carbsG) || 0) * 10) / 10),
        fatG: Math.max(0, Math.round((Number(it.fatG) || 0) * 10) / 10),
        fiberG: Math.max(0, Math.round((Number(it.fiberG) || 0) * 10) / 10),
      }))
    } catch {
      return null
    }
  }

  /* --------------------------------------------------------------------------
   * Main solidify() Entry Point
   * -------------------------------------------------------------------------- */

  async function solidify(logId: string, options?: SolidifyOptions): Promise<SolidifyResult> {
    // Re-entry guard directly inside solidify() (not just enqueue()!)
    if (activeJobs.has(logId)) {
      pendingQueue.delete(logId)
      const existingJob = await jobs.findActiveJobForEntity('food_log', logId, 'solidify_log').catch(() => null)
      return {
        ok: true,
        logId,
        status: 'researching',
        productId: null,
        notes: 'Already researching this food log.',
        jobId: existingJob?.id ?? null,
      }
    }

    pendingQueue.delete(logId)

    const log = await loadLogById(logId)
    if (!log) {
      return { ok: false, logId, status: 'not_found', productId: null, error: `Food log "${logId}" not found` }
    }

    if (
      (options?.scope === undefined || options?.scope === null) &&
      log.householdId !== undefined &&
      log.householdId !== null &&
      log.householdId !== '' &&
      !isUuid(log.householdId)
    ) {
      return {
        ok: false,
        logId,
        status: 'needs_confirm',
        productId: log.productId,
        error: 'Invalid householdId: expected a UUID when scope is omitted.',
      }
    }

    let scope: SecretScope = 'site'
    try {
      scope =
        options?.scope !== undefined && options?.scope !== null
          ? parseProviderScope(options.scope)
          : isUuid(log.householdId)
            ? parseProviderScope(`household:${log.householdId}`)
            : 'site'
    } catch (err) {
      return {
        ok: false,
        logId,
        status: 'needs_confirm',
        productId: log.productId,
        error: err instanceof Error ? err.message : 'Invalid provider scope',
      }
    }

    activeJobs.add(logId)

    let job: AiJobRecord | null = null
    try {
      job = await jobs.createAiJob({
        householdId: log.householdId,
        memberId: log.memberId,
        jobType: 'solidify_log',
        title: `Researching "${(log.rawInputText || log.title).trim().slice(0, 80)}"`,
        payload: {
          logId,
          rawInputText: log.rawInputText,
          mealSlot: log.mealSlot,
          logDate: log.logDate,
          forceReset: Boolean(options?.forceReset),
        },
        entityType: 'food_log',
        entityId: logId,
        dedupeByEntity: true,
      })
      job = (await jobs.startAiJob(job.id, 'Starting research')) ?? job
    } catch {
      job = null
    }

    const jobId = job?.id ?? null
    const step = async (label: string, progressPct: number, detail?: string, conversationId?: string) => {
      if (!jobId) return
      await jobs.appendJobStep(jobId, { label, progressPct, detail, conversationId }).catch(() => null)
    }
    const canceled = async (): Promise<boolean> => (jobId ? await jobs.isCanceled(jobId).catch(() => false) : false)

    const finishJob = async (result: SolidifyResult): Promise<SolidifyResult> => {
      if (!jobId) return { ...result, jobId }
      const finalLog = result.log
      const kcal = finalLog ? Math.round(finalLog.calories) : null
      if (result.ok) {
        const verified = result.status === 'verified'
        await jobs
          .completeAiJob(jobId, {
            summary:
              (finalLog ? `${finalLog.title}${kcal !== null ? ` · ${kcal} kcal` : ''}. ` : '') + (result.notes ?? ''),
            finalStep: verified
              ? `Verified: ${kcal ?? 0} kcal`
              : `Needs your confirmation${kcal ? ` (${kcal} kcal estimate)` : ''}`,
            result: {
              logId,
              siblingLogIds: (result.siblingLogs ?? []).map((s) => s.id),
              entryKind: finalLog?.entryKind ?? 'product',
              itemCount: result.items?.length ?? 0,
              hasAmbiguousItems: Boolean(finalLog?.hasAmbiguousItems),
              status: result.status,
              productId: result.productId,
              usedAgent: Boolean(result.usedAgent),
              title: finalLog?.title ?? null,
              calories: finalLog?.calories ?? null,
              proteinG: finalLog?.proteinG ?? null,
              carbsG: finalLog?.carbsG ?? null,
              fatG: finalLog?.fatG ?? null,
              logDate: finalLog?.logDate ?? log.logDate,
            },
            entityType: 'food_log',
            entityId: logId,
          })
          .catch(() => null)
      } else {
        await jobs.failAiJob(jobId, result.error ?? 'Solidification failed').catch(() => null)
      }
      return { ...result, jobId }
    }

    const canceledResult = async (): Promise<SolidifyResult> => {
      await setLogStatus(logId, 'needs_confirm', 'AI research canceled. Edit macros manually or retry.')
      return { ok: false, logId, status: 'needs_confirm', productId: log.productId, error: 'Canceled', jobId }
    }

    try {
      await setLogStatus(logId, 'researching', 'Analyzing meal & matching atomic products...')
      const rawText = (log.rawInputText || log.title).trim()
      await step('Checking local catalog', 10, rawText.slice(0, 160))

      // Resolve AI provider availability (prefer household scope, fallback to 'site', and auto-pick ready chat provider if agent default isn't ready!)
      const agentCfg = await providers.getAgentConfig('log-solidifier')
      const resolvedOverrides = resolveSessionOverrides(options?.sessionOverrides)
      let effectiveProviderId = resolvedOverrides.providerId ?? agentCfg?.providerId
      let effectiveModelId = resolvedOverrides.modelId ?? agentCfg?.modelId

      let effectiveScope: SecretScope = scope
      const scopedChatExec =
        effectiveProviderId && effectiveModelId
          ? await providers.resolveChatExecution(effectiveProviderId, effectiveModelId, scope)
          : null
      let canRunAgent =
        Boolean(scopedChatExec?.ok) ||
        (!resolvedOverrides.providerId && scope !== 'site' && (await providers.hasReadyChatProvider(scope)))

      if (!canRunAgent && !resolvedOverrides.providerId && scope !== 'site') {
        const siteChatExec =
          effectiveProviderId && effectiveModelId
            ? await providers.resolveChatExecution(effectiveProviderId, effectiveModelId, 'site')
            : null
        const siteReady = Boolean(siteChatExec?.ok) || (await providers.hasReadyChatProvider('site'))
        if (siteReady) {
          effectiveScope = 'site'
          canRunAgent = true
        }
      }

      // If agent config points to an unconfigured provider/model, fall back to any enabled ready chat provider on effectiveScope!
      if (canRunAgent && !resolvedOverrides.providerId) {
        const currentExec =
          effectiveProviderId && effectiveModelId
            ? await providers.resolveChatExecution(effectiveProviderId, effectiveModelId, effectiveScope)
            : null
        if (!currentExec?.ok) {
          const chatRecords = await providers.listProviderRecords('chat', effectiveScope).catch(() => [])
          for (const rec of chatRecords) {
            if (!rec.enabled) continue
            const modelCandidate = rec.configJson?.defaultModel || rec.configJson?.modelIds?.[0]
            if (!modelCandidate) continue
            const probe = await providers.resolveChatExecution(rec.id, modelCandidate, effectiveScope)
            if (probe.ok) {
              effectiveProviderId = rec.id
              effectiveModelId = modelCandidate
              break
            }
          }
        }
      }

      const toolCtx: ToolExecutionContext = {
        dbRuntime,
        providers,
        browserClient,
        householdId: log.householdId,
        scope: effectiveScope,
        memberId: log.memberId,
        sessionId: `solidify-${logId}`,
        collectedProductCards: [],
        collectedLoggedItems: [],
        trace: [],
      }

      // STAGE 0: Fast pre-fetch (constraints + top 6 recipes + household defaults)
      const stage0 = await runStage0(log, rawText)
      if (await canceled()) return await canceledResult()

      // SPECIAL CASE: Re-researching an already-split `meal` log WITHOUT `forceReset`:
      // If existing items look broken (macro-only names like "calories"/"fiber", "with ..." unsplit clauses,
      // colon-glued headers, or majority 0-kcal unresolved heuristic items from a colon/meal-total capture),
      // force a full fresh Stage A+B+C re-decomposition from `rawText`!
      const existingItems = await loadLogItems(logId)
      const zeroCalUnlinkedCount = existingItems.filter((it) => !it.productId && (it.calories ?? 0) <= 0).length
      const hasCorruptedHeuristicItems =
        existingItems.some((it) => {
          const n = it.name.trim().toLowerCase()
          return (
            /^(?:calories|kcal|fiber|protein|carbs?|fat|sugar|sodium)$/.test(n) ||
            /^with\s+/.test(n) ||
            /\bmeal\s+total\b/i.test(n)
          )
        }) ||
        (existingItems.length >= 2 &&
          zeroCalUnlinkedCount >= Math.ceil(existingItems.length / 2) &&
          (/:/.test(rawText) || /\bmeal\s+total\b/i.test(rawText)))
      if (!options?.forceReset && !hasCorruptedHeuristicItems && log.entryKind === 'meal' && existingItems.length > 0) {
        const unresolvedIndices = existingItems
          .map((item, idx) => ({ item, idx }))
          .filter(({ item }) => !item.productId || item.enrichmentStatus !== 'verified' || item.isAmbiguous)

        if (unresolvedIndices.length > 0) {
          await step(
            `Re-researching ${unresolvedIndices.length} uncertain component${unresolvedIndices.length === 1 ? '' : 's'}`,
            25,
          )

          let anyAgentUsed = false
          const nextComponents: SolidifiedComponentInput[] = existingItems.map((it) => ({
            id: it.id,
            productId: it.productId,
            recipeIngredientId: it.recipeIngredientId,
            name: it.name,
            canonicalKey: it.canonicalKey,
            rawText: it.rawText,
            quantity: it.quantity,
            unit: it.unit,
            servings: it.servings,
            grams: it.grams,
            calories: it.calories,
            proteinG: it.proteinG,
            carbsG: it.carbsG,
            fatG: it.fatG,
            fiberG: it.fiberG,
            sugarG: it.sugarG,
            addedSugarG: it.addedSugarG,
            saturatedFatG: it.saturatedFatG,
            sodiumMg: it.sodiumMg,
            cholesterolMg: it.cholesterolMg,
            enrichmentStatus: it.enrichmentStatus,
            matchConfidence: it.matchConfidence,
            isAmbiguous: it.isAmbiguous,
            ambiguityReason: it.ambiguityReason,
            clarifyingQuestion: it.clarifyingQuestion,
            candidateProductIds: it.candidateProductIds,
            officialLabelMacrosJson: it.officialLabelMacrosJson,
            userLocksJson: it.userLocksJson,
            notes: it.notes,
          }))

          let completedCount = 0
          await runWithConcurrency(unresolvedIndices, 3, async ({ item, idx }) => {
            const ac = new AbortController()
            const timer = setTimeout(() => ac.abort(), 30_000)
            try {
              const compSpec: DecomposedComponent = {
                name: item.name,
                canonicalKey: item.canonicalKey ?? undefined,
                rawText: item.rawText ?? item.name,
                quantity: item.quantity,
                unit: item.unit ?? 'serving',
                grams: item.grams,
                userConstraints: [],
              }
              const res = await withTimeout(
                resolveAtomicComponentProduct({
                  comp: compSpec,
                  stage0,
                  householdId: log.householdId,
                  allowExternal: options?.allowExternal ?? true,
                  canRunAgent,
                  effectiveScope,
                  sessionOverrides: options?.sessionOverrides,
                  signal: ac.signal,
                }),
                30_000,
                `ITEM_${idx}`,
              )
              if (res.usedAgent) anyAgentUsed = true
              const reconciled = buildReconciledComponent({
                comp: compSpec,
                resolution: res,
                existingLocks: item.userLocksJson,
              })
              nextComponents[idx] = { ...reconciled, id: item.id, recipeIngredientId: item.recipeIngredientId }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              nextComponents[idx] = {
                ...nextComponents[idx]!,
                enrichmentStatus: 'needs_confirm',
                matchConfidence: 'unresolved',
                isAmbiguous: true,
                ambiguityReason: `Re-research incomplete: ${msg.slice(0, 120)}`,
              }
            } finally {
              clearTimeout(timer)
              completedCount++
              const pct = 25 + Math.round((completedCount / unresolvedIndices.length) * 60)
              await step(
                `Resolved ${completedCount}/${unresolvedIndices.length}: ${nextComponents[idx]!.name}`,
                pct,
              )
            }
          })

          const rollup = recomputeFoodLogRollup(
            { servings: log.servings, userLocksJson: log.userLocksJson },
            nextComponents,
          )
          const allVerified = nextComponents.every((c) => c.enrichmentStatus === 'verified' && !c.isAmbiguous)
          const persisted = await persistSolidifiedMealLog({
            dbRuntime,
            primaryLogId: logId,
            preserveSiblings: true,
            forceReset: false,
            entries: [
              {
                entryKind: 'meal',
                title: log.title,
                mealSlot: log.mealSlot,
                servings: log.servings,
                ...rollup.effectiveMacros,
                enrichmentStatus: allVerified ? 'verified' : 'needs_confirm',
                enrichmentNotes: allVerified
                  ? `Verified all ${nextComponents.length} ingredients (${rollup.effectiveMacros.calories} kcal).`
                  : `Updated ${nextComponents.length} components — review highlighted items.`,
                userLocksJson: log.userLocksJson,
                hasAmbiguousItems: rollup.hasAmbiguousItems,
                components: nextComponents,
              },
            ],
          })

          const finalLog = persisted?.primaryLog ?? (await loadLogById(logId)) ?? undefined
          return await finishJob({
            ok: true,
            logId,
            status: allVerified ? 'verified' : 'needs_confirm',
            productId: null,
            log: finalLog,
            items: persisted?.primaryItems,
            notes: finalLog?.enrichmentNotes ?? undefined,
            usedAgent: anyAgentUsed,
          })
        }
      }

      // STAGE A: Structured Decomposition Plan (1 LLM JSON turn or offline heuristic)
      const stageA = canRunAgent
        ? await runStageA({
            log,
            rawText,
            stage0,
            effectiveScope,
            effectiveProviderId,
            effectiveModelId,
            resolvedOverrides,
            toolCtx,
          })
        : {
            plan: applyDeterministicRecipeMatch(heuristicDecomposeCapture(rawText), stage0, rawText),
            usedAgent: false,
            directSolidifiedByTools: false,
            agentError: null,
          }

      if (stageA.directSolidifiedByTools) {
        const directLog = await loadLogById(logId)
        if (directLog) {
          return await finishJob({
            ok: true,
            logId,
            status:
              directLog.enrichmentStatus === 'verified' || directLog.enrichmentStatus === 'needs_confirm'
                ? directLog.enrichmentStatus
                : 'verified',
            productId: directLog.productId,
            log: directLog,
            notes: directLog.enrichmentNotes ?? undefined,
            usedAgent: true,
          })
        }
      }

      const plan = await expandMatchedRecipes(stageA.plan, log.householdId)
      const totalItemsToResolve = plan.entries.reduce(
        (sum, e) => sum + Math.max(1, e.components.length),
        0,
      )

      await step(
        `Broke down into ${plan.entries.length} ${plan.entries.length === 1 ? 'entry' : 'entries'} (${totalItemsToResolve} ${totalItemsToResolve === 1 ? 'item' : 'items'})`,
        22,
        stageA.agentError
          ? `Fallback (${stageA.agentError.slice(0, 100)}) · ${plan.entries.map((e) => e.title).join(' + ').slice(0, 120)}`
          : plan.entries.map((e) => e.title).join(' + ').slice(0, 200),
      )
      if (await canceled()) return await canceledResult()

      // STAGE B: Bounded-Parallel Atomic Resolution (concurrency = 3, 30s per-item timeout, single-flight coalesced)
      interface ResolutionTask {
        entryIndex: number
        compIndex: number
        entry: DecomposedEntry
        comp: DecomposedComponent
      }

      const tasks: ResolutionTask[] = []
      plan.entries.forEach((entry, entryIndex) => {
        if (entry.components.length === 0) {
          const synthetic: DecomposedComponent = {
            name: entry.title,
            canonicalKey: normalizeCanonicalIngredientKey(entry.title),
            rawText: entry.title,
            quantity: entry.servings || 1,
            unit: 'serving',
            grams: log.grams,
            productKind: entry.productKind,
            userConstraints: [...entry.userConstraints],
          }
          entry.components.push(synthetic)
        }
        entry.components.forEach((comp, compIndex) => {
          tasks.push({ entryIndex, compIndex, entry, comp })
        })
      })

      const resolvedByEntry: SolidifiedComponentInput[][] = plan.entries.map((e) =>
        new Array<SolidifiedComponentInput>(e.components.length),
      )
      let resolvedCount = 0
      let savedAnyCardStep = false
      let anyAgentUsed = stageA.usedAgent

      const settled = await runWithConcurrency(tasks, 3, async (task) => {
        if (await canceled()) throw new Error('JOB_CANCELED')
        const ac = new AbortController()
        const timer = setTimeout(() => ac.abort(), 30_000)
        try {
          const res = await withTimeout(
            resolveAtomicComponentProduct({
              comp: task.comp,
              stage0,
              householdId: log.householdId,
              allowExternal: options?.allowExternal ?? true,
              canRunAgent,
              effectiveScope,
              sessionOverrides: options?.sessionOverrides,
              signal: ac.signal,
            }),
            30_000,
            `RESOLVE_${task.comp.name.slice(0, 24)}`,
          )
          if (res.usedAgent) anyAgentUsed = true
          // Merge entry-level locks onto single-component standalone entries
          const existingLocksForComp =
            task.entryIndex === 0 && task.entry.components.length === 1 ? log.userLocksJson : undefined
          const combinedComp: DecomposedComponent =
            task.entry.components.length === 1 && task.entry.userConstraints.length > 0
              ? {
                  ...task.comp,
                  userConstraints: [...task.entry.userConstraints, ...task.comp.userConstraints],
                }
              : task.comp

          const reconciled = buildReconciledComponent({
            comp: combinedComp,
            resolution: res,
            existingLocks: existingLocksForComp,
          })
          resolvedByEntry[task.entryIndex]![task.compIndex] = reconciled
          return { task, reconciled, matched: Boolean(res.product) }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          const failedComp = buildReconciledComponent({
            comp: task.comp,
            resolution: null,
            existingLocks:
              task.entryIndex === 0 && task.entry.components.length === 1 ? log.userLocksJson : undefined,
            failedReason: msg,
          })
          resolvedByEntry[task.entryIndex]![task.compIndex] = failedComp
          return { task, reconciled: failedComp, matched: false }
        } finally {
          clearTimeout(timer)
          resolvedCount++
          const currentComp = resolvedByEntry[task.entryIndex]![task.compIndex]
          if (currentComp?.productId && !savedAnyCardStep) {
            savedAnyCardStep = true
            await step('Saving Product Card', 30 + Math.round((resolvedCount / Math.max(1, tasks.length)) * 50), currentComp.name)
          } else {
            const pct = 25 + Math.round((resolvedCount / Math.max(1, tasks.length)) * 58)
            await step(
              `Resolved ${resolvedCount}/${tasks.length}: ${currentComp?.name ?? task.comp.name} (${currentComp?.calories ?? 0} kcal)`,
              pct,
            )
          }
        }
      })

      if (await canceled()) return await canceledResult()

      // Ensure no slot is left empty even if a task rejected unexpectedly
      for (let i = 0; i < settled.length; i++) {
        const task = tasks[i]!
        if (!resolvedByEntry[task.entryIndex]![task.compIndex]) {
          const r = settled[i]!
          const reason = r.status === 'rejected' ? String(r.reason) : 'Unresolved item'
          resolvedByEntry[task.entryIndex]![task.compIndex] = buildReconciledComponent({
            comp: task.comp,
            resolution: null,
            failedReason: reason,
          })
        }
      }

      // Guarantee every unlinked component gets realistic AI / USDA nutrition estimates (never 0 kcal!)
      const needsFallbackEstimation: Array<{ entryIdx: number; compIdx: number; comp: DecomposedComponent }> = []
      plan.entries.forEach((entry, entryIdx) => {
        entry.components.forEach((comp, compIdx) => {
          const cur = resolvedByEntry[entryIdx]?.[compIdx]
          if (cur && !cur.productId && cur.calories <= 0 && !isNaturallyZeroCalorieFood(cur.name)) {
            needsFallbackEstimation.push({ entryIdx, compIdx, comp })
          }
        })
      })

      if (needsFallbackEstimation.length > 0 && canRunAgent) {
        const batchAi = await estimateMissingComponentsWithAi({
          items: needsFallbackEstimation.map((x) => ({
            name: x.comp.name,
            quantity: x.comp.quantity,
            unit: x.comp.unit || 'serving',
            grams: x.comp.grams ?? null,
          })),
          scope: effectiveScope,
          providerId: effectiveProviderId,
          modelId: effectiveModelId,
          sessionOverrides: options?.sessionOverrides,
        })
        if (batchAi) {
          anyAgentUsed = true
          needsFallbackEstimation.forEach((item, i) => {
            const est = batchAi[i]
            if (est && est.calories > 0) {
              const enrichedComp: DecomposedComponent = { ...item.comp, estimatedMacros: est }
              resolvedByEntry[item.entryIdx]![item.compIdx] = buildReconciledComponent({
                comp: enrichedComp,
                resolution: null,
                existingLocks:
                  item.entryIdx === 0 && plan.entries[item.entryIdx]!.components.length === 1
                    ? log.userLocksJson
                    : undefined,
              })
            }
          })
        }
      }

      // STAGE C: Assemble entries with exact rollups & lock fidelity
      const finalEntries: SolidifiedEntryInput[] = plan.entries.map((entry, idx) => {
        const comps = resolvedByEntry[idx]!
        const isComposed = entry.entryKind === 'meal' || entry.entryKind === 'recipe' || comps.length > 1
        const slot =
          idx === 0
            ? log.mealSlot
            : (entry.mealSlotHint ?? (entry.isStandaloneSideOrDrink ? 'drink' : log.mealSlot))

        if (isComposed) {
          const parentLocks: UserMacroLocks = {
            ...constraintsToUserMacroLocks(entry.userConstraints, 'utterance'),
            ...(idx === 0 ? (log.userLocksJson ?? {}) : {}),
          }
          const rollup = recomputeFoodLogRollup({ servings: entry.servings || 1, userLocksJson: parentLocks }, comps)
          const allVerified = comps.every((c) => c.enrichmentStatus === 'verified' && !c.isAmbiguous)
          const anyAmbiguous = comps.some((c) => c.isAmbiguous || c.enrichmentStatus === 'needs_confirm')
          const allResolved = !anyAmbiguous
          const verifiedCount = comps.filter((c) => c.enrichmentStatus === 'verified').length
          const note = allVerified
            ? `Matched ${comps.length} ingredients (${rollup.effectiveMacros.calories} kcal).`
            : allResolved
              ? `Ready: ${comps.length} ingredients (${verifiedCount} verified, ${comps.length - verifiedCount} estimated · ${rollup.effectiveMacros.calories} kcal).`
              : `Matched ${verifiedCount}/${comps.length} ingredients — review uncertain items to confirm.`

          return {
            entryKind: entry.entryKind === 'recipe' ? 'recipe' : 'meal',
            title: entry.title,
            mealSlot: slot,
            recipeId: entry.recipeMatch?.recipeId ?? null,
            servings: entry.servings || 1,
            ...rollup.effectiveMacros,
            enrichmentStatus: allVerified ? 'verified' : allResolved ? 'estimated' : 'needs_confirm',
            enrichmentNotes: note.slice(0, 240),
            userLocksJson: parentLocks,
            hasAmbiguousItems: rollup.hasAmbiguousItems,
            components: comps,
          }
        }

        // Single standalone product entry (e.g. "2 fairlife milk" or split sibling "Pepsi 12oz can")
        const single = comps[0]!
        const entryLocks: UserMacroLocks = {
          ...constraintsToUserMacroLocks(entry.userConstraints, 'utterance'),
          ...single.userLocksJson,
          ...(idx === 0 ? (log.userLocksJson ?? {}) : {}),
        }
        const status: 'verified' | 'estimated' | 'needs_confirm' =
          single.enrichmentStatus === 'verified' && !single.isAmbiguous && (single.productId !== null || single.calories > 0)
            ? 'verified'
            : single.enrichmentStatus === 'estimated' && !single.isAmbiguous
              ? 'estimated'
              : 'needs_confirm'
        const note = single.officialLabelMacrosJson
          ? `${single.notes ?? single.name} — ${single.officialLabelMacrosJson.note ?? 'Kept user-locked calories.'}`
          : single.productId
            ? `Matched "${single.name}" (${single.notes ?? 'catalog'}).`
            : single.enrichmentStatus === 'estimated'
              ? `Estimated "${single.name}" (${single.calories} kcal).`
              : stageA.agentError
                ? `AI research note: ${stageA.agentError.slice(0, 160)}`
                : 'Could not find an exact active catalog match yet. Edit macros or pick a product to confirm.'

        return {
          entryKind: single.productId ? 'product' : 'quick_manual',
          title: single.name || entry.title,
          mealSlot: slot,
          productId: single.productId,
          servings: single.servings,
          grams: single.grams,
          calories: single.calories,
          proteinG: single.proteinG,
          carbsG: single.carbsG,
          fatG: single.fatG,
          fiberG: single.fiberG,
          sugarG: single.sugarG,
          addedSugarG: single.addedSugarG,
          saturatedFatG: single.saturatedFatG,
          sodiumMg: single.sodiumMg,
          cholesterolMg: single.cholesterolMg,
          enrichmentStatus: status,
          enrichmentNotes: note.slice(0, 240),
          userLocksJson: entryLocks,
          officialLabelMacrosJson: single.officialLabelMacrosJson,
          hasAmbiguousItems: Boolean(single.isAmbiguous),
        }
      })

      // STAGE D: Idempotent Transactional Split & Rollup
      await step('Saving verified meal breakdown', 90)
      const persisted = await persistSolidifiedMealLog({
        dbRuntime,
        primaryLogId: logId,
        entries: finalEntries,
        forceReset: Boolean(options?.forceReset),
      })

      const updatedPrimary = persisted?.primaryLog ?? (await loadLogById(logId)) ?? undefined
      const primaryStatus: 'verified' | 'needs_confirm' =
        updatedPrimary?.enrichmentStatus === 'verified' ? 'verified' : 'needs_confirm'

      return await finishJob({
        ok: true,
        logId,
        status: primaryStatus,
        productId: updatedPrimary?.productId ?? null,
        log: updatedPrimary,
        items: persisted?.primaryItems ?? [],
        siblingLogs: persisted?.siblingLogs ?? [],
        notes: updatedPrimary?.enrichmentNotes ?? undefined,
        usedAgent: anyAgentUsed,
      })
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      await setLogStatus(logId, 'needs_confirm', `Could not finish lookup: ${msg.slice(0, 180)}`)
      return await finishJob({
        ok: false,
        logId,
        status: 'needs_confirm',
        productId: log.productId,
        error: msg,
      })
    } finally {
      activeJobs.delete(logId)
    }
  }

  const MAX_CONCURRENT_SOLIDIFY = 3
  const STALE_RECOVERY_MS = 180_000

  // Retrying a solidify job re-queues the food log and re-runs research on the same `ai_jobs` row.
  jobs.registerRetryHandler('solidify_log', async (job) => {
    const logId = job.entityId ?? (typeof job.payloadJson.logId === 'string' ? job.payloadJson.logId : null)
    if (!logId) throw new Error('Job has no linked food log')
    await setLogStatus(logId, 'queued', 'Re-queued for AI research...')
    const rawScope = typeof job.payloadJson.scope === 'string' ? job.payloadJson.scope : undefined
    const parsedScope = rawScope
      ? parseProviderScope(rawScope)
      : isUuid(job.householdId)
        ? parseProviderScope(`household:${job.householdId}`)
        : undefined
    enqueue(logId, parsedScope, { forceReset: Boolean(job.payloadJson.forceReset) })
  })

  function enqueue(logId: string, scope?: SecretScope, options?: { forceReset?: boolean }): void {
    if (activeJobs.has(logId) || pendingQueue.has(logId)) return
    pendingQueue.add(logId)
    queueMicrotask(() => {
      void solidify(logId, {
        ...(scope !== undefined ? { scope } : {}),
        ...(options?.forceReset ? { forceReset: true } : {}),
      }).catch(() => {
        pendingQueue.delete(logId)
        activeJobs.delete(logId)
      })
    })
  }

  // Wire into tools-food-log so `log_meal_capture` (`asyncResearch: true`) queues cleanly!
  setSolidifyEnqueuer(enqueue)

  async function recoverOrphanedWork(): Promise<number> {
    const cutoff = new Date(Date.now() - STALE_RECOVERY_MS)
    const now = new Date()
    let recovered = 0

    await dbRuntime.runSafe(
      async (db) => {
        const staleJobs = await db
          .update(aiJobs)
          .set({
            status: 'failed',
            currentStep: 'Timed out / interrupted',
            errorText: 'Interrupted — AI worker restarted or timed out. Tap Retry to run again.',
            completedAt: now,
            updatedAt: now,
          })
          .where(and(inArray(aiJobs.status, ['queued', 'running']), lt(aiJobs.updatedAt, cutoff)))
          .returning({ id: aiJobs.id })
        recovered += staleJobs.length

        const staleLogs = await db
          .update(foodLogs)
          .set({
            enrichmentStatus: 'needs_confirm',
            enrichmentNotes: 'Background research timed out — tap Re-research or edit macros directly.',
            updatedAt: now,
          })
          .where(and(eq(foodLogs.enrichmentStatus, 'researching'), lt(foodLogs.updatedAt, cutoff)))
          .returning({ id: foodLogs.id })
        recovered += staleLogs.length
      },
      () => undefined,
    )

    return recovered
  }

  async function pollQueuedLogs(): Promise<number> {
    await recoverOrphanedWork().catch(() => 0)

    const availableSlots = Math.max(0, MAX_CONCURRENT_SOLIDIFY - activeJobs.size - pendingQueue.size)
    if (availableSlots === 0) return 0

    const queuedRows = await dbRuntime.runSafe<
      Array<{ id: string; captureGroupId: string | null; captureGroupIndex: number | null }>
    >(
      async (db) => {
        return await db
          .select({
            id: foodLogs.id,
            captureGroupId: foodLogs.captureGroupId,
            captureGroupIndex: foodLogs.captureGroupIndex,
          })
          .from(foodLogs)
          .where(eq(foodLogs.enrichmentStatus, 'queued'))
          .orderBy(asc(foodLogs.loggedAt), asc(foodLogs.captureGroupIndex))
          .limit(20)
      },
      () =>
        [...dbRuntime.memory.foodLogs.values()]
          .filter((l) => l.enrichmentStatus === 'queued')
          .slice(0, 20)
          .map((l) => ({
            id: l.id,
            captureGroupId: l.captureGroupId ?? null,
            captureGroupIndex: l.captureGroupIndex ?? null,
          })),
    )

    // Deduplicate by captureGroupId so a primary log and its split siblings never spawn duplicate Miso jobs
    const seenGroups = new Set<string>()
    for (const activeId of [...activeJobs, ...pendingQueue]) {
      const mem = dbRuntime.memory.foodLogs.get(activeId)
      if (mem?.captureGroupId) seenGroups.add(mem.captureGroupId)
    }

    let triggered = 0
    for (const row of queuedRows) {
      if (triggered >= availableSlots) break
      if (activeJobs.has(row.id) || pendingQueue.has(row.id)) continue
      if (row.captureGroupId) {
        if (seenGroups.has(row.captureGroupId)) continue
        seenGroups.add(row.captureGroupId)
      }
      enqueue(row.id)
      triggered++
    }
    return triggered
  }

  function startPoller(intervalMs = 15_000): void {
    if (pollerTimer) return
    void recoverOrphanedWork().catch(() => 0)
    pollerTimer = setInterval(() => {
      void pollQueuedLogs()
    }, intervalMs)
    if (typeof pollerTimer.unref === 'function') {
      pollerTimer.unref()
    }
  }

  function stopPoller(): void {
    if (pollerTimer) {
      clearInterval(pollerTimer)
      pollerTimer = null
    }
  }

  return {
    jobs,
    getQueueDepth,
    enqueue,
    solidify,
    pollQueuedLogs,
    startPoller,
    stopPoller,
  }
}
