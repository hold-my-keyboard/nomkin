/**
 * Pipeline 3 — Streaming AI Recipe Hunter.
 *
 * Implements Section 4.4 of cookbook-wiki-smart-meals.md:
 * - 6-stage streaming engine emitting SSE events (`job`, `step`, `activity`, `filtered`,
 *   `recipe`, `done`, `error`):
 *   1. `intent`: Loads household allergies, dislikes & equipment;
 *      builds 2–3 focused culinary search queries.
 *   2. `search`: Over-fetches 20–25 hits via Kagi -> SearXNG with **single-failure Kagi
 *      short-circuit** per run so a broken/rate-limited Kagi key never burns 24s × 3.
 *   3. `filter`: Hard-blocks social/video/paywall/roundup listicles and emits transparent
 *      `filtered` events for every skipped URL.
 *   4. `extract`: STRICTLY Layers 1–3 ONLY (fast 6s/URL SSRF-safe `safePublicFetch` +
 *      JSON-LD + Microdata/RDFa, concurrency = 4, hard 45s overall budget — NEVER invokes
 *      Playwright `browser` or Layer-5 AI fallback during bulk hunt!).
 *   5. `dedup_and_stream`: Instant Family + Global Cookbook dedup badge per card, verified
 *      hero image, short-circuit once `targetCount` passing cards stream.
 *   6. `done`: Graceful partial completion if blogs block or budget expires, full
 *      `AbortSignal` cancellation plumbing, and unified `ai_jobs` tracking.
 */

import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm'
import {
  extractRecipeFromUrl,
  isBlockedRecipeSourceUrl,
  kagiSearch,
  safePublicFetch,
  searxngSearch,
  type ExtractRecipeFromUrlOptions,
  type ExtractRecipeFromUrlResult,
  type ExtractedRecipe,
  type WebSearchHit,
} from '@meal-plan/crawler'
import {
  householdMembers,
  households,
  pantryItems,
  recipes,
} from '@meal-plan/db'
import {
  computeRecipeFingerprint,
  parseTypedIngredientLine,
  scorePromotionCandidate,
  type ParsedIngredientLine,
} from '@meal-plan/domain'
import { isUuid, type AgentDbRuntime } from './db'
import type { AiJobManager, AiJobRecord } from './jobs'
import type { ProviderManager } from './providers'

/* ============================================================================
 * Public Types & Contracts
 * ============================================================================ */

export interface RecipeHuntRequest {
  query: string
  householdId?: string | null
  memberId?: string | null
  targetCount?: number
  usePantry?: boolean
  maxMinutes?: number | null
  maxCalories?: number | null
  minProteinG?: number | null
  dietaryTags?: string[]
  equipment?: string[]
  excludeAllergens?: string[]
  signal?: AbortSignal
  onEvent?: (event: RecipeHuntEvent) => void
}

export interface RecipeDedupBadge {
  status: 'new' | 'already_in_family' | 'already_in_global' | 'similar_in_cookbook'
  matchedRecipeId?: string
  matchedRecipeTitle?: string
  matchedScope?: 'global' | 'household'
  similarity?: number
}

export interface HuntedRecipePreviewCard {
  id: string
  url: string
  sourceName: string
  sourceAuthor: string | null
  title: string
  summary: string | null
  imageUrl: string | null
  imageVerified: boolean
  servings: number
  prepMinutes: number | null
  cookMinutes: number | null
  totalMinutes: number | null
  effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
  caloriesPerServing: number
  proteinPerServingG: number
  carbsPerServingG: number
  fatPerServingG: number
  fiberPerServingG: number
  sugarPerServingG: number
  saturatedFatPerServingG: number
  sodiumPerServingMg: number
  ratingValue: number | null
  ratingCount: number | null
  tags: string[]
  equipmentTags: string[]
  ingredients: ParsedIngredientLine[]
  rawIngredients: string[]
  stepsJson: string[]
  ingredientFingerprint: string
  anchorFingerprint: string
  ingredientCoreKeys: string[]
  extractionLayer: 'jsonld' | 'microdata' | 'browser_jsonld' | 'ai'
  dedupBadge: RecipeDedupBadge
  pantryMatchCount?: number
  pantryMatchedKeys?: string[]
}

export interface FilteredHuntHit {
  url: string
  title: string
  reason: string
  stage: 'url_filter' | 'listicle_title' | 'extract_failed' | 'allergen_block' | 'constraint_filter'
}

export interface RecipeHuntResult {
  ok: true
  query: string
  queriesExecuted: string[]
  cards: HuntedRecipePreviewCard[]
  filtered: FilteredHuntHit[]
  filteredCount: number
  attemptedCount: number
  partial: boolean
  aborted: boolean
  elapsedMs: number
  jobId: string | null
  kagiShortCircuited: boolean
  message: string
}

export type RecipeHuntEvent =
  | { type: 'job'; job: Record<string, unknown> }
  | {
      type: 'step'
      step: number
      totalSteps: number
      stage: 'intent' | 'search' | 'filter' | 'extract' | 'dedup_and_stream' | 'done'
      label: string
      status: 'running' | 'done'
      detail?: string
    }
  | { type: 'activity'; stage: string; message: string }
  | { type: 'filtered'; item: FilteredHuntHit }
  | { type: 'recipe'; index: number; totalFound: number; targetCount: number; card: HuntedRecipePreviewCard }
  | { type: 'done'; result: RecipeHuntResult }
  | { type: 'error'; message: string }

export interface RecipeHunterDependencies {
  dbRuntime: AgentDbRuntime
  providers: ProviderManager
  jobs?: AiJobManager
  /** Injectable test hooks for deterministic offline tests. */
  kagiSearchFn?: typeof kagiSearch
  searxngSearchFn?: typeof searxngSearch
  extractRecipeFn?: (url: string, opts?: ExtractRecipeFromUrlOptions) => Promise<ExtractRecipeFromUrlResult>
  verifyImageFn?: (url: string, signal?: AbortSignal) => Promise<boolean>
  overallBudgetMs?: number
  perUrlTimeoutMs?: number
}

export interface RecipeHunter {
  hunt(req: RecipeHuntRequest): Promise<RecipeHuntResult>
}

/* ============================================================================
 * Pure Helpers (Exported for Unit Tests)
 * ============================================================================ */

const TRUSTED_CULINARY_DOMAINS = new Set([
  'seriouseats.com',
  'budgetbytes.com',
  'skinnytaste.com',
  'allrecipes.com',
  'simplyrecipes.com',
  'loveandlemons.com',
  'minimalistbaker.com',
  'recipetineats.com',
  'wellplated.com',
  'cookieandkate.com',
  'eatingwell.com',
  'gimmesomeoven.com',
  'thekitchn.com',
  'smittenkitchen.com',
  'delish.com',
  'bonappetit.com',
  'foodnetwork.com',
  'bbcgoodfood.com',
  'damndelicious.net',
  'halfbakedharvest.com',
  'natashaskitchen.com',
  'sallysbakingaddiction.com',
  'spendwithpennies.com',
  'onceuponachef.com',
  'downshiftology.com',
  'feelgoodfoodie.net',
  'ambitiouskitchen.com',
  'pinchofyum.com',
  'tastesbetterfromscratch.com',
  'inspiredtaste.net',
])

const LISTICLE_TITLE_RE =
  /^\s*(?:top\s+)?\d{1,3}\s+(?:best|easy|quick|healthy|favorite|delicious|amazing|simple|high[- ]protein|low[- ]carb|weeknight|dinner|lunch|breakfast)\b|\b(?:recipe\s+roundup|recipes?\s+to\s+try|recipes?\s+you['’]?ll\s+love|best\s+\w+\s+recipes\s+for)\b/i

export function normalizeHuntUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    u.hash = ''
    for (const key of [...u.searchParams.keys()]) {
      if (key.toLowerCase().startsWith('utm_') || key === 'ref' || key === 'fbclid' || key === 'gclid') {
        u.searchParams.delete(key)
      }
    }
    const path = u.pathname.replace(/\/+$/, '') || '/'
    u.pathname = path
    return u.toString()
  } catch {
    return rawUrl.trim()
  }
}

export function extractDomainName(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

export function isListicleTitle(title: string): boolean {
  return LISTICLE_TITLE_RE.test(title.trim())
}

export function parseIso8601Minutes(iso: string | undefined): number | null {
  if (!iso) return null
  const m = iso.trim().match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i)
  if (!m) {
    const plain = Number(iso.replace(/[^0-9.]/g, ''))
    return Number.isFinite(plain) && plain > 0 ? Math.round(plain) : null
  }
  const total =
    Number(m[1] ?? 0) * 1440 +
    Number(m[2] ?? 0) * 60 +
    Number(m[3] ?? 0) +
    Math.round(Number(m[4] ?? 0) / 60)
  return total > 0 ? total : null
}

function parseNumeric(raw: string | undefined): number {
  if (!raw) return 0
  const m = String(raw).match(/-?\d+(?:\.\d+)?/)
  const n = m ? Number(m[0]) : 0
  return Number.isFinite(n) ? n : 0
}

function inferEffort(totalMin: number | null): 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend' {
  if (totalMin !== null && totalMin > 0 && totalMin <= 20) return 'quick_15'
  if (totalMin !== null && totalMin > 0 && totalMin <= 40) return 'weeknight_30'
  if (totalMin !== null && totalMin > 90) return 'weekend'
  return 'weeknight_30'
}

export function buildHuntSearchQueries(params: {
  query: string
  dietaryTags?: string[]
  equipment?: string[]
  maxMinutes?: number | null
  minProteinG?: number | null
  pantryAnchors?: string[]
  allergies?: string[]
}): string[] {
  const base = params.query.trim().replace(/\s+/g, ' ')
  const hasRecipeWord = /\brecipe\b/i.test(base)
  const q1Parts = [base, hasRecipeWord ? '' : 'recipe']
  if (params.maxMinutes && params.maxMinutes <= 30 && !/\b\d+\s*min/i.test(base)) {
    q1Parts.push(`under ${params.maxMinutes} minutes`)
  }
  if (params.minProteinG && params.minProteinG >= 25 && !/protein/i.test(base)) {
    q1Parts.push('high protein')
  }
  if (params.dietaryTags?.length) {
    q1Parts.push(params.dietaryTags.slice(0, 2).join(' '))
  }
  const q1 = q1Parts.filter(Boolean).join(' ').trim()

  const queries: string[] = [q1]

  // Second query: incorporates pantry anchors (when enabled) or equipment/trusted recipe hints
  if (params.pantryAnchors && params.pantryAnchors.length > 0) {
    const anchors = params.pantryAnchors.slice(0, 2).join(' ')
    queries.push(`${base} with ${anchors} recipe`.replace(/\s+/g, ' ').trim())
  } else {
    const equipHint = params.equipment?.find((e) => /air fryer|instant pot|slow cooker|sheet pan/i.test(e))
    if (equipHint && !base.toLowerCase().includes(equipHint.toLowerCase())) {
      queries.push(`${base} ${equipHint} easy recipe`.trim())
    } else {
      queries.push(`${base} homemade easy recipe ingredients nutrition`.trim())
    }
  }

  // Third query: dietary/allergen-safe or macro angle for over-fetching 20-25 hits
  const allergyExclusion =
    params.allergies && params.allergies.length > 0
      ? params.allergies
          .slice(0, 2)
          .map((a) => `${a}-free`)
          .join(' ')
      : ''
  if (allergyExclusion) {
    queries.push(`${base} ${allergyExclusion} recipe`.trim())
  } else {
    queries.push(`best ${base} recipe step by step`.trim())
  }

  return [...new Set(queries.map((q) => q.trim()).filter(Boolean))].slice(0, 3)
}

export function detectAllergenViolation(
  ingredients: readonly ParsedIngredientLine[],
  allergies: readonly string[],
): string | null {
  if (!allergies.length) return null
  const hay = ingredients
    .map((i) => `${i.raw} ${i.canonicalName} ${i.canonicalKey}`.toLowerCase())
    .join(' | ')

  const allergySynonyms: Record<string, string[]> = {
    peanut: ['peanut', 'peanut butter', 'peanut oil', 'arachis'],
    peanuts: ['peanut', 'peanut butter', 'peanut oil', 'arachis'],
    'tree nut': [
      'almond',
      'walnut',
      'pecan',
      'cashew',
      'pistachio',
      'hazelnut',
      'filbert',
      'macadamia',
      'brazil nut',
      'pine nut',
      'chestnut',
      'praline',
      'marzipan',
      'nougat',
      'gianduja',
      'pesto',
      'amaretto',
    ],
    'tree nuts': [
      'almond',
      'walnut',
      'pecan',
      'cashew',
      'pistachio',
      'hazelnut',
      'filbert',
      'macadamia',
      'brazil nut',
      'pine nut',
      'chestnut',
      'praline',
      'marzipan',
      'nougat',
      'gianduja',
      'pesto',
      'amaretto',
    ],
    dairy: [
      'milk',
      'butter',
      'buttermilk',
      'cheese',
      'cream',
      'cream cheese',
      'sour cream',
      'half and half',
      'yogurt',
      'kefir',
      'whey',
      'casein',
      'ghee',
      'parmesan',
      'mozzarella',
      'cheddar',
      'ricotta',
      'brie',
      'feta',
      'mascarpone',
      'paneer',
      'custard',
    ],
    milk: [
      'milk',
      'butter',
      'buttermilk',
      'cheese',
      'cream',
      'cream cheese',
      'sour cream',
      'half and half',
      'yogurt',
      'kefir',
      'whey',
      'casein',
      'ghee',
      'ricotta',
      'mozzarella',
      'cheddar',
      'parmesan',
    ],
    egg: ['egg', 'mayonnaise', 'mayo', 'aioli', 'albumin', 'meringue', 'eggnog'],
    eggs: ['egg', 'mayonnaise', 'mayo', 'aioli', 'albumin', 'meringue', 'eggnog'],
    gluten: [
      'wheat',
      'flour',
      'bread',
      'breadcrumb',
      'panko',
      'pasta',
      'barley',
      'rye',
      'spelt',
      'farro',
      'bulgur',
      'semolina',
      'seitan',
      'soy sauce',
      'couscous',
      'malt',
    ],
    wheat: [
      'wheat',
      'all-purpose flour',
      'bread flour',
      'whole wheat',
      'breadcrumb',
      'panko',
      'pasta',
      'spelt',
      'farro',
      'bulgur',
      'semolina',
      'seitan',
      'couscous',
    ],
    shellfish: [
      'shrimp',
      'prawn',
      'crab',
      'lobster',
      'crawfish',
      'crayfish',
      'scallop',
      'clam',
      'mussel',
      'oyster',
      'oyster sauce',
      'langoustine',
    ],
    fish: [
      'salmon',
      'tuna',
      'cod',
      'tilapia',
      'anchovy',
      'anchovies',
      'sardine',
      'trout',
      'halibut',
      'mackerel',
      'mahi',
      'snapper',
      'sea bass',
      'fish sauce',
      'worcestershire',
    ],
    soy: ['soy', 'soybean', 'soy sauce', 'tamari', 'tofu', 'tempeh', 'edamame', 'miso', 'lecithin', 'teriyaki'],
    sesame: ['sesame', 'sesame oil', 'tahini', 'halva', 'gomashio'],
  }

  for (const rawAllergy of allergies) {
    const a = rawAllergy.trim().toLowerCase()
    if (!a) continue
    const terms = allergySynonyms[a] ?? [a.replace(/s$/, ''), a]
    for (const term of terms) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      // Match singular as well as common plural suffixes (s / es / ies via normalized terms)
      if (new RegExp(`\\b${escaped}(?:e?s)?\\b`, 'i').test(hay)) {
        return rawAllergy.trim()
      }
    }
  }
  return null
}

async function defaultVerifyHeroImage(url: string, signal?: AbortSignal): Promise<boolean> {
  if (!url || !/^https?:\/\//i.test(url)) return false
  if (/\.(svg|gif)(\?|$)/i.test(url)) return false
  const head = await safePublicFetch(url, {
    method: 'HEAD',
    timeoutMs: 3_000,
    maxRedirects: 3,
    responseMode: 'bytes',
    signal,
  })
  if (head.ok) {
    const ct = head.contentType.toLowerCase()
    if (ct.startsWith('image/') && !ct.includes('svg')) return true
  }
  // Some CDNs reject HEAD with 403/405; try a capped GET probe (16KB)
  if (!head.ok && (head.status === 405 || head.status === 403) && !signal?.aborted) {
    const getProbe = await safePublicFetch(url, {
      method: 'GET',
      timeoutMs: 3_000,
      maxRedirects: 3,
      maxBytes: 16 * 1024,
      responseMode: 'bytes',
      signal,
    })
    if (getProbe.ok) {
      const ct = getProbe.contentType.toLowerCase()
      return ct.startsWith('image/') && !ct.includes('svg') && getProbe.bytes.byteLength > 256
    }
  }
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

/* ============================================================================
 * Main Recipe Hunter Factory
 * ============================================================================ */

const DEFAULT_OVERALL_BUDGET_MS = 45_000
const DEFAULT_PER_URL_TIMEOUT_MS = 6_000
const EXTRACT_CONCURRENCY = 4

export function createRecipeHunter(deps: RecipeHunterDependencies): RecipeHunter {
  const { dbRuntime, providers, jobs } = deps
  const doKagi = deps.kagiSearchFn ?? kagiSearch
  const doSearxng = deps.searxngSearchFn ?? searxngSearch
  const doExtract = deps.extractRecipeFn ?? extractRecipeFromUrl
  const doVerifyImg = deps.verifyImageFn ?? defaultVerifyHeroImage
  const overallBudgetMs = Math.max(2_000, deps.overallBudgetMs ?? DEFAULT_OVERALL_BUDGET_MS)
  const perUrlTimeoutMs = Math.max(1_000, deps.perUrlTimeoutMs ?? DEFAULT_PER_URL_TIMEOUT_MS)

  async function hunt(req: RecipeHuntRequest): Promise<RecipeHuntResult> {
    const startedAt = Date.now()
    const targetCount = Math.max(1, Math.min(12, Math.round(req.targetCount ?? 6)))
    const filtered: FilteredHuntHit[] = []
    const cards: HuntedRecipePreviewCard[] = []
    let attemptedCount = 0
    let kagiShortCircuited = false

    const runAbort = new AbortController()
    const onExternalAbort = () => {
      if (!runAbort.signal.aborted) {
        runAbort.abort(req.signal?.reason ?? new Error('Client aborted recipe hunt'))
      }
    }
    if (req.signal) {
      if (req.signal.aborted) onExternalAbort()
      else req.signal.addEventListener('abort', onExternalAbort, { once: true })
    }
    const budgetTimer = setTimeout(() => {
      if (!runAbort.signal.aborted) {
        runAbort.abort(new Error('Recipe hunt 45s budget reached'))
      }
    }, overallBudgetMs)

    const emit = (ev: RecipeHuntEvent) => {
      if (!req.signal?.aborted) req.onEvent?.(ev)
    }

    // Track in ai_jobs when manager is provided
    let job: AiJobRecord | null = null
    if (jobs) {
      try {
        job = await jobs.createAiJob({
          householdId: req.householdId ?? null,
          memberId: req.memberId ?? null,
          jobType: 'hunt_recipes',
          title: `Hunting recipes: "${req.query.trim().slice(0, 80)}"`,
          status: 'running',
          payload: {
            query: req.query,
            targetCount,
            maxMinutes: req.maxMinutes ?? null,
          },
          entityType: 'cookbook',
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

    try {
      // ======================================================================
      // STAGE 1: INTENT — Load household allergies, dislikes, equipment
      // ======================================================================
      emit({
        type: 'step',
        step: 1,
        totalSteps: 6,
        stage: 'intent',
        label: 'Analyzing request & household dietary profile',
        status: 'running',
      })

      const hhContext = await dbRuntime.runSafe(
        async (db) => {
          if (!isUuid(req.householdId)) {
            return {
              allergies: [] as string[],
              dislikes: [] as string[],
              equipment: [] as string[],
              pantryEnabled: false,
              pantryAnchors: [] as string[],
              pantryKeySet: new Set<string>(),
            }
          }
          const [hhRows, memberRows] = await Promise.all([
            db.select().from(households).where(eq(households.id, req.householdId)).limit(1),
            db.select().from(householdMembers).where(eq(householdMembers.householdId, req.householdId)),
          ])
          const pantryEnabled = Boolean(hhRows[0]?.pantryEnabled)
          const pantryRows = pantryEnabled
            ? await db
                .select({
                  name: pantryItems.name,
                  canonicalKey: pantryItems.canonicalKey,
                  stockRole: pantryItems.stockRole,
                  percentRemaining: pantryItems.percentRemaining,
                  expiresAt: pantryItems.expiresAt,
                })
                .from(pantryItems)
                .where(
                  and(
                    eq(pantryItems.householdId, req.householdId),
                    gt(pantryItems.percentRemaining, 0),
                  ),
                )
                .orderBy(sql`${pantryItems.expiresAt} ASC NULLS LAST`)
            : []

          const allergies = new Set<string>()
          const dislikes = new Set<string>()
          for (const m of memberRows) {
            for (const a of m.allergies ?? []) if (a.trim()) allergies.add(a.trim())
            for (const d of m.dislikes ?? []) if (d.trim()) dislikes.add(d.trim())
          }

          const pantryKeySet = new Set<string>()
          const pantryAnchors: string[] = []
          for (const p of pantryRows) {
            if (p.percentRemaining <= 0) continue
            const k = (p.canonicalKey || p.name).trim().toLowerCase()
            if (k) pantryKeySet.add(k)
            if (p.name.trim()) {
              pantryAnchors.push(p.name.trim())
            }
          }

          return {
            allergies: [...allergies],
            dislikes: [...dislikes],
            equipment: hhRows[0]?.kitchenEquipment ?? [],
            pantryEnabled,
            pantryAnchors,
            pantryKeySet,
          }
        },
        () => {
          const pantryEnabled = Boolean(
            req.householdId && dbRuntime.memory.householdPantryEnabled.get(req.householdId),
          )
          const pantryKeySet = new Set<string>()
          const pantryAnchors: string[] = []
          if (pantryEnabled) {
            const inStock = dbRuntime.memory.pantryItems
              .filter(
                (p) => (!req.householdId || p.householdId === req.householdId) && p.percentRemaining > 0,
              )
              .sort((a, b) => {
                const ta = a.expiresAt ? a.expiresAt.getTime() : Number.MAX_SAFE_INTEGER
                const tb = b.expiresAt ? b.expiresAt.getTime() : Number.MAX_SAFE_INTEGER
                return ta - tb
              })
            for (const p of inStock) {
              const k = (p.canonicalKey || p.name).trim().toLowerCase()
              if (k) pantryKeySet.add(k)
              if (p.name.trim()) pantryAnchors.push(p.name.trim())
            }
          }
          return {
            allergies: [] as string[],
            dislikes: [] as string[],
            equipment: [] as string[],
            pantryEnabled,
            pantryAnchors,
            pantryKeySet,
          }
        },
      )

      const effectiveAllergies = [
        ...new Set([...hhContext.allergies, ...(req.excludeAllergens ?? [])].map((s) => s.trim()).filter(Boolean)),
      ]
      const effectiveEquipment = req.equipment?.length ? req.equipment : hhContext.equipment

      const queries = buildHuntSearchQueries({
        query: req.query,
        dietaryTags: req.dietaryTags,
        equipment: effectiveEquipment,
        maxMinutes: req.maxMinutes,
        minProteinG: req.minProteinG,
        pantryAnchors: hhContext.pantryEnabled && req.usePantry ? hhContext.pantryAnchors : undefined,
        allergies: effectiveAllergies,
      })

      emit({
        type: 'step',
        step: 1,
        totalSteps: 6,
        stage: 'intent',
        label: 'Built search plan from household context',
        status: 'done',
        detail: `${queries.length} queries${effectiveAllergies.length ? ` · excluding ${effectiveAllergies.join(', ')}` : ''}`,
      })
      await pushJobStep('Built search queries', 15, queries.join(' | '))

      // ======================================================================
      // STAGE 2: SEARCH — Kagi -> SearXNG with SINGLE-FAILURE KAGI SHORT-CIRCUIT
      // ======================================================================
      emit({
        type: 'step',
        step: 2,
        totalSteps: 6,
        stage: 'search',
        label: 'Searching culinary web sources',
        status: 'running',
      })

      const [kagiApiKey, searxngUrl] = await Promise.all([
        providers.resolveKagiApiKey(),
        providers.resolveSearxngUrl(),
      ])

      const rawHits: WebSearchHit[] = []
      const seenUrls = new Set<string>()
      let kagiDisabledForRun = !kagiApiKey

      for (const q of queries) {
        if (runAbort.signal.aborted) break
        emit({ type: 'activity', stage: 'search', message: `Searching: "${q}"` })

        let hitsForQuery: WebSearchHit[] = []
        if (!kagiDisabledForRun && kagiApiKey) {
          const kagiRes = await doKagi(q, { apiKey: kagiApiKey }, 12).catch((err) => ({
            ok: false,
            hits: [] as WebSearchHit[],
            error: err instanceof Error ? err.message : String(err),
          }))
          if (kagiRes.ok && kagiRes.hits.length > 0) {
            hitsForQuery = kagiRes.hits
          } else {
            // Single-failure short-circuit per run: never burn 24s x 3 on a bad/down Kagi key!
            kagiDisabledForRun = true
            kagiShortCircuited = true
            emit({
              type: 'activity',
              stage: 'search',
              message: `Kagi search unavailable (${kagiRes.error ?? 'no hits'}); switching remaining queries to SearXNG.`,
            })
          }
        }

        if (hitsForQuery.length === 0 && !runAbort.signal.aborted) {
          const sxRes = await doSearxng(q, searxngUrl, 12).catch((err) => ({
            ok: false,
            hits: [] as WebSearchHit[],
            error: err instanceof Error ? err.message : String(err),
          }))
          if (sxRes.ok && sxRes.hits.length > 0) {
            hitsForQuery = sxRes.hits
          } else if (sxRes.error) {
            emit({
              type: 'activity',
              stage: 'search',
              message: `SearXNG returned no results for "${q}" (${sxRes.error}).`,
            })
          }
        }

        for (const h of hitsForQuery) {
          const norm = normalizeHuntUrl(h.url)
          if (!norm || seenUrls.has(norm)) continue
          seenUrls.add(norm)
          rawHits.push({ ...h, url: norm })
          if (rawHits.length >= 25) break
        }
        if (rawHits.length >= 25) break
      }

      emit({
        type: 'step',
        step: 2,
        totalSteps: 6,
        stage: 'search',
        label: `Found ${rawHits.length} candidate web pages`,
        status: 'done',
        detail: `${rawHits.length} deduplicated URLs across ${queries.length} queries`,
      })
      await pushJobStep('Web search complete', 30, `${rawHits.length} candidate URLs`)

      // ======================================================================
      // STAGE 3: FILTER — Block social/video/paywall/listicles transparently
      // ======================================================================
      emit({
        type: 'step',
        step: 3,
        totalSteps: 6,
        stage: 'filter',
        label: 'Filtering social links, paywalls & listicles',
        status: 'running',
      })

      const candidates: WebSearchHit[] = []
      for (const hit of rawHits) {
        const urlCheck = isBlockedRecipeSourceUrl(hit.url)
        if (urlCheck.blocked) {
          const item: FilteredHuntHit = {
            url: hit.url,
            title: hit.title,
            reason: urlCheck.reason ?? 'Blocked source URL',
            stage: 'url_filter',
          }
          filtered.push(item)
          emit({ type: 'filtered', item })
          continue
        }
        if (isListicleTitle(hit.title)) {
          const item: FilteredHuntHit = {
            url: hit.url,
            title: hit.title,
            reason: 'Roundup/listicle title rather than a single recipe',
            stage: 'listicle_title',
          }
          filtered.push(item)
          emit({ type: 'filtered', item })
          continue
        }
        candidates.push(hit)
      }

      // Prioritize trusted culinary domains first
      candidates.sort((a, b) => {
        const aTrusted = TRUSTED_CULINARY_DOMAINS.has(extractDomainName(a.url)) ? 1 : 0
        const bTrusted = TRUSTED_CULINARY_DOMAINS.has(extractDomainName(b.url)) ? 1 : 0
        return bTrusted - aTrusted
      })

      emit({
        type: 'step',
        step: 3,
        totalSteps: 6,
        stage: 'filter',
        label: `Kept ${candidates.length} recipe candidates (${filtered.length} filtered)`,
        status: 'done',
      })
      await pushJobStep('Filtered candidate URLs', 42, `${candidates.length} kept, ${filtered.length} skipped`)

      // Preload existing Family + Global Cookbook recipes once for instant O(1) dedup badges
      const existingCookbookRecipes = await dbRuntime.runSafe(
        async (db) => {
          const scopeCond = isUuid(req.householdId)
            ? or(eq(recipes.scope, 'global'), eq(recipes.householdId, req.householdId))
            : eq(recipes.scope, 'global')
          return await db
            .select({
              id: recipes.id,
              scope: recipes.scope,
              householdId: recipes.householdId,
              title: recipes.title,
              sourceUrl: recipes.sourceUrl,
              ingredientFingerprint: recipes.ingredientFingerprint,
              anchorFingerprint: recipes.anchorFingerprint,
              ingredientCoreKeys: recipes.ingredientCoreKeys,
            })
            .from(recipes)
            .where(and(scopeCond, isNull(recipes.archivedAt)))
            .orderBy(desc(recipes.updatedAt))
            .limit(400)
        },
        () =>
          dbRuntime.memory.recipes
            .filter(
              (r) =>
                r.scope === 'global' ||
                r.householdId === null ||
                (req.householdId && r.householdId === req.householdId),
            )
            .map((r) => ({
              id: r.id,
              scope: (r.scope ?? (r.householdId ? 'household' : 'global')) as 'global' | 'household',
              householdId: r.householdId,
              title: r.title,
              sourceUrl: r.sourceUrl,
              ingredientFingerprint: r.ingredientFingerprint ?? null,
              anchorFingerprint: r.anchorFingerprint ?? null,
              ingredientCoreKeys: r.ingredientCoreKeys ?? [],
            })),
      )

      const existingByUrl = new Map<string, (typeof existingCookbookRecipes)[number]>()
      const existingByFp = new Map<string, (typeof existingCookbookRecipes)[number]>()
      for (const r of existingCookbookRecipes) {
        if (r.sourceUrl) existingByUrl.set(normalizeHuntUrl(r.sourceUrl), r)
        if (r.ingredientFingerprint && !existingByFp.has(r.ingredientFingerprint)) {
          existingByFp.set(r.ingredientFingerprint, r)
        }
      }

      const computeDedupBadge = (
        url: string,
        title: string,
        fp: ReturnType<typeof computeRecipeFingerprint>,
      ): RecipeDedupBadge => {
        const urlMatch = existingByUrl.get(normalizeHuntUrl(url))
        if (urlMatch) {
          return {
            status: urlMatch.scope === 'global' ? 'already_in_global' : 'already_in_family',
            matchedRecipeId: urlMatch.id,
            matchedRecipeTitle: urlMatch.title,
            matchedScope: urlMatch.scope,
            similarity: 1,
          }
        }
        const fpMatch = existingByFp.get(fp.ingredientFingerprint)
        if (fpMatch) {
          return {
            status: fpMatch.scope === 'global' ? 'already_in_global' : 'already_in_family',
            matchedRecipeId: fpMatch.id,
            matchedRecipeTitle: fpMatch.title,
            matchedScope: fpMatch.scope,
            similarity: 0.96,
          }
        }
        let bestSim = 0
        let bestRow: (typeof existingCookbookRecipes)[number] | null = null
        for (const row of existingCookbookRecipes) {
          const score = scorePromotionCandidate(
            { title, ingredientFingerprint: fp.ingredientFingerprint, anchorFingerprint: fp.anchorFingerprint, coreKeys: fp.coreKeys },
            {
              title: row.title,
              ingredientFingerprint: row.ingredientFingerprint,
              anchorFingerprint: row.anchorFingerprint,
              coreKeys: Array.isArray(row.ingredientCoreKeys) ? row.ingredientCoreKeys : [],
            },
          )
          if (score.combinedScore > bestSim) {
            bestSim = score.combinedScore
            bestRow = row
          }
        }
        if (bestRow && bestSim >= 0.7) {
          return {
            status: 'similar_in_cookbook',
            matchedRecipeId: bestRow.id,
            matchedRecipeTitle: bestRow.title,
            matchedScope: bestRow.scope,
            similarity: bestSim,
          }
        }
        return { status: 'new' }
      }

      // ======================================================================
      // STAGE 4 & 5: EXTRACT (STRICTLY LAYERS 1–3 ONLY) + DEDUP & STREAM
      // ======================================================================
      emit({
        type: 'step',
        step: 4,
        totalSteps: 6,
        stage: 'extract',
        label: 'Extracting structured recipes (fast Layers 1–3)',
        status: 'running',
        detail: `Target ${targetCount} recipes · concurrency ${EXTRACT_CONCURRENCY} · 6s/URL cap`,
      })

      const extractAbort = new AbortController()
      const linkRunAbort = () => {
        if (!extractAbort.signal.aborted) extractAbort.abort(runAbort.signal.reason)
      }
      if (runAbort.signal.aborted) linkRunAbort()
      else runAbort.signal.addEventListener('abort', linkRunAbort, { once: true })

      let nextIndex = 0
      const emittedFingerprints = new Set<string>()

      const worker = async () => {
        while (!extractAbort.signal.aborted && cards.length < targetCount) {
          const idx = nextIndex++
          if (idx >= candidates.length) break
          const hit = candidates[idx]!
          attemptedCount++

          const domain = extractDomainName(hit.url)
          emit({
            type: 'activity',
            stage: 'extract',
            message: `Checking ${domain || hit.url}: "${hit.title.slice(0, 70)}"`,
          })

          // STRICTLY LAYERS 1–3 ONLY: NEVER invoke Playwright browser or AI fallback in bulk hunt!
          const extractedRes = await doExtract(hit.url, {
            rejectJunkSources: true,
            allowBrowserFallback: false,
            allowAiFallback: false,
            timeoutMs: perUrlTimeoutMs,
            signal: extractAbort.signal,
          }).catch((err): ExtractRecipeFromUrlResult => ({
            ok: false,
            status: 502,
            error: err instanceof Error ? err.message : 'Fetch error',
          }))

          if (extractAbort.signal.aborted || cards.length >= targetCount) break

          if (!extractedRes.ok) {
            const item: FilteredHuntHit = {
              url: hit.url,
              title: hit.title,
              reason: extractedRes.error,
              stage: 'extract_failed',
            }
            filtered.push(item)
            emit({ type: 'filtered', item })
            continue
          }

          const rec: ExtractedRecipe = extractedRes.recipe
          const parsedIngredients = rec.ingredients.map((line) => parseTypedIngredientLine(line))
          if (parsedIngredients.length < 2) {
            const item: FilteredHuntHit = {
              url: extractedRes.finalUrl,
              title: rec.title || hit.title,
              reason: 'Too few structured ingredients extracted',
              stage: 'extract_failed',
            }
            filtered.push(item)
            emit({ type: 'filtered', item })
            continue
          }

          // Allergen filter
          const allergenHit = detectAllergenViolation(parsedIngredients, effectiveAllergies)
          if (allergenHit) {
            const item: FilteredHuntHit = {
              url: extractedRes.finalUrl,
              title: rec.title,
              reason: `Contains household allergen: ${allergenHit}`,
              stage: 'allergen_block',
            }
            filtered.push(item)
            emit({ type: 'filtered', item })
            continue
          }

          const prepMinutes = parseIso8601Minutes(rec.prepTime)
          const cookMinutes = parseIso8601Minutes(rec.cookTime)
          const totalMinutes =
            parseIso8601Minutes(rec.totalTime) ??
            (prepMinutes !== null || cookMinutes !== null ? (prepMinutes ?? 0) + (cookMinutes ?? 0) : null)

          if (req.maxMinutes && totalMinutes !== null && totalMinutes > req.maxMinutes + 10) {
            const item: FilteredHuntHit = {
              url: extractedRes.finalUrl,
              title: rec.title,
              reason: `Takes ${totalMinutes} min (exceeds ${req.maxMinutes} min limit)`,
              stage: 'constraint_filter',
            }
            filtered.push(item)
            emit({ type: 'filtered', item })
            continue
          }

          const nutr = rec.nutrition ?? {}
          const caloriesPerServing = Math.round(parseNumeric(nutr.calories))
          const proteinPerServingG = Math.round(parseNumeric(nutr.proteinContent) * 10) / 10
          const carbsPerServingG = Math.round(parseNumeric(nutr.carbohydrateContent) * 10) / 10
          const fatPerServingG = Math.round(parseNumeric(nutr.fatContent) * 10) / 10
          const fiberPerServingG = Math.round(parseNumeric(nutr.fiberContent) * 10) / 10
          const sugarPerServingG = Math.round(parseNumeric(nutr.sugarContent) * 10) / 10
          const saturatedFatPerServingG = Math.round(parseNumeric(nutr.saturatedFatContent) * 10) / 10
          const sodiumPerServingMg = Math.round(parseNumeric(nutr.sodiumContent))

          if (req.maxCalories && caloriesPerServing > 0 && caloriesPerServing > req.maxCalories * 1.15) {
            const item: FilteredHuntHit = {
              url: extractedRes.finalUrl,
              title: rec.title,
              reason: `${caloriesPerServing} kcal/serv exceeds ${req.maxCalories} kcal target`,
              stage: 'constraint_filter',
            }
            filtered.push(item)
            emit({ type: 'filtered', item })
            continue
          }

          if (req.minProteinG && proteinPerServingG > 0 && proteinPerServingG < req.minProteinG * 0.8) {
            const item: FilteredHuntHit = {
              url: extractedRes.finalUrl,
              title: rec.title,
              reason: `${proteinPerServingG}g protein/serv below ${req.minProteinG}g target`,
              stage: 'constraint_filter',
            }
            filtered.push(item)
            emit({ type: 'filtered', item })
            continue
          }

          const fp = computeRecipeFingerprint(
            parsedIngredients.map((i) => ({
              canonicalName: i.canonicalName,
              canonicalKey: i.canonicalKey,
              isStaple: i.isStaple,
              isOptional: i.isOptional,
            })),
          )
          // Avoid streaming duplicate recipes from the same hunt run
          if (emittedFingerprints.has(fp.ingredientFingerprint)) {
            continue
          }

          // Verify hero image via SSRF-safe probe
          const candidateImg = rec.imageUrl ?? hit.thumbnailUrl ?? null
          let verifiedImg: string | null = null
          let imageVerified = false
          if (candidateImg && !extractAbort.signal.aborted) {
            imageVerified = await doVerifyImg(candidateImg, extractAbort.signal).catch(() => false)
            if (imageVerified) verifiedImg = candidateImg
          }

          // Re-check quota after awaits to avoid overflowing targetCount
          if (extractAbort.signal.aborted || cards.length >= targetCount || emittedFingerprints.has(fp.ingredientFingerprint)) {
            break
          }

          emittedFingerprints.add(fp.ingredientFingerprint)

          const dedupBadge = computeDedupBadge(extractedRes.finalUrl, rec.title, fp)
          const servings = (() => {
            const n = parseNumeric(rec.servings)
            return n > 0 && n <= 100 ? n : 4
          })()
          const tags = [
            ...(rec.categories ?? []),
            ...(rec.cuisines ?? []),
            ...(rec.keywords ?? []),
          ]
            .map((t) => t.trim())
            .filter(Boolean)
            .slice(0, 10)

          const pantryMatchedKeys = hhContext.pantryEnabled
            ? fp.coreKeys.filter((k) => hhContext.pantryKeySet.has(k.toLowerCase()))
            : []

          const card: HuntedRecipePreviewCard = {
            id: `hunt-${cards.length + 1}-${fp.ingredientFingerprint.slice(0, 10)}`,
            url: extractedRes.finalUrl,
            sourceName: rec.publisher || domain || 'Web Recipe',
            sourceAuthor: rec.author ?? null,
            title: rec.title.trim(),
            summary: rec.description ?? null,
            imageUrl: verifiedImg,
            imageVerified,
            servings,
            prepMinutes,
            cookMinutes,
            totalMinutes,
            effortLevel: inferEffort(totalMinutes),
            caloriesPerServing,
            proteinPerServingG,
            carbsPerServingG,
            fatPerServingG,
            fiberPerServingG,
            sugarPerServingG,
            saturatedFatPerServingG,
            sodiumPerServingMg,
            ratingValue: rec.ratingValue ?? null,
            ratingCount: rec.ratingCount ?? null,
            tags,
            equipmentTags: [],
            ingredients: parsedIngredients,
            rawIngredients: rec.ingredients,
            stepsJson: rec.instructions.map((s) => s.trim()).filter(Boolean),
            ingredientFingerprint: fp.ingredientFingerprint,
            anchorFingerprint: fp.anchorFingerprint,
            ingredientCoreKeys: fp.coreKeys,
            extractionLayer: extractedRes.layer,
            dedupBadge,
            pantryMatchCount: pantryMatchedKeys.length,
            pantryMatchedKeys,
          }

          cards.push(card)
          emit({
            type: 'recipe',
            index: cards.length - 1,
            totalFound: cards.length,
            targetCount,
            card,
          })

          const pct = Math.min(92, 45 + Math.round((cards.length / targetCount) * 45))
          void pushJobStep(`Extracted ${cards.length}/${targetCount} recipes`, pct, card.title)

          if (cards.length >= targetCount) {
            extractAbort.abort(new Error('Target count reached'))
            break
          }
        }
      }

      const workerCount = Math.min(EXTRACT_CONCURRENCY, Math.max(1, candidates.length))
      await Promise.all(Array.from({ length: workerCount }, () => worker()))
      runAbort.signal.removeEventListener('abort', linkRunAbort)

      emit({
        type: 'step',
        step: 4,
        totalSteps: 6,
        stage: 'extract',
        label: `Extracted ${cards.length} verified recipe${cards.length === 1 ? '' : 's'}`,
        status: 'done',
        detail: `${attemptedCount} pages checked · ${filtered.length} filtered/skipped`,
      })

      emit({
        type: 'step',
        step: 5,
        totalSteps: 6,
        stage: 'dedup_and_stream',
        label: 'Cookbook dedup & hero photo checks complete',
        status: 'done',
      })

      const elapsedMs = Date.now() - startedAt
      const clientAborted = Boolean(req.signal?.aborted)
      const partial = cards.length < targetCount
      const message =
        cards.length > 0
          ? partial
            ? `Found ${cards.length} of ${targetCount} requested recipes (${filtered.length} pages skipped/gated).`
            : `Found ${cards.length} verified recipes ready to import.`
          : 'No extractable recipes matched those filters. Try broadening your query or pasting a recipe URL directly.'

      const result: RecipeHuntResult = {
        ok: true,
        query: req.query,
        queriesExecuted: queries,
        cards,
        filtered,
        filteredCount: filtered.length,
        attemptedCount,
        partial,
        aborted: clientAborted,
        elapsedMs,
        jobId,
        kagiShortCircuited,
        message,
      }

      emit({
        type: 'step',
        step: 6,
        totalSteps: 6,
        stage: 'done',
        label: 'Recipe hunt finished',
        status: 'done',
        detail: message,
      })

      if (jobs && jobId) {
        const doneJob = await jobs
          .completeAiJob(jobId, {
            summary: message,
            finalStep: `${cards.length} recipe${cards.length === 1 ? '' : 's'} found`,
            result: {
              query: req.query,
              foundCount: cards.length,
              filteredCount: filtered.length,
              partial,
              elapsedMs,
            },
          })
          .catch(() => null)
        if (doneJob) emit({ type: 'job', job: serializeJobQuick(doneJob) })
      }

      emit({ type: 'done', result })
      return result
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Recipe hunt failed'
      if (jobs && jobId) {
        await jobs.failAiJob(jobId, msg).catch(() => null)
      }
      emit({ type: 'error', message: msg })
      throw err
    } finally {
      clearTimeout(budgetTimer)
      req.signal?.removeEventListener('abort', onExternalAbort)
    }
  }

  return { hunt }
}
