import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gt, ilike, isNull, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  runDecisionQuery,
  type AgentDocsRegistry,
  type DecisionQuestion,
  type TemplateValue,
} from '@meal-plan/ai'
import type { SecretScope } from '@meal-plan/ai/secrets'
import {
  BrowserServiceClient,
  extractRecipeFromJsonLd,
  safePublicFetch,
  validatePublicHttpUrl,
} from '@meal-plan/crawler'
import {
  MEILI_INDEXES,
  cookbookRecipes,
  cookbookShares,
  cookbooks,
  dishFamilies,
  foodLogs,
  householdMembers,
  households,
  localStores,
  mealPlanEntries,
  mealPlanItems,
  nutritionKnowledgeDocs,
  pantryItems,
  productStoreListings,
  products,
  recipes,
  shoppingListItems,
  storeDeals,
} from '@meal-plan/db'
import {
  KNOWN_REFERENCE_CM,
  MealPlanMemberTweakSchema,
  NonAtomicProductError,
  ProductKindSchema,
  analyzeIngredients,
  assertAtomicProductCandidate,
  classifyGroceryAisle,
  computeSwapSavings,
  computeUnitPricing,
  formatCents,
  heuristicDecomposeCapture,
  normalizeCanonicalIngredientKey,
  proteinPer100Kcal,
  resolveHouseholdPantryLocations,
  type MealPlanMemberTweak,
} from '@meal-plan/domain'
import {
  SEED_NUTRITION_KB,
  lookupOpenFoodFactsByBarcode,
  searchUsdaFoodDataCentral,
} from '@meal-plan/nutrition'
import {
  getSeasonalProduceForMonth,
  haversineMiles,
  isWithinShoppingBoundary,
  polygonBoundingBox,
  polygonCentroid,
  splitShoppingHaulByApprovedStores,
  type ApprovedStore,
  type ShoppingBoundary,
  type ShoppingCandidateItem,
} from '@meal-plan/stores'
import {
  isUuid,
  type AgentDbRuntime,
  type StoredFoodLogRecord,
  type StoredProductRecord,
} from './db'
import type { AgentDocsManager } from './docs'
import type { ProviderManager } from './providers'
import { formatClock12hInTimeZone, formatDateInTimeZone } from './timezone'
import { buildAppWideTools, getAppWideMemoryStore } from './tools-app-wide'
import { buildCookbookTools } from './tools-cookbook'
import {
  buildFoodLogTools,
  executeLogMealCapture,
  findPossibleDuplicateFoodLogs,
  inferMealSlotFromDate,
  parseNaturalEatenTime,
  resolveFoodLogMemberId,
} from './tools-food-log'
import { buildPiToolsFromRegistry, dispatchToolFromRegistry } from './tools/dispatch'
import type {
  LoggedItemSummary,
  ProductCardSummary,
  RegisteredTool,
  ScoutDiscoveredStore,
  ScoutRejectedStore,
  ToolExecutionContext,
} from './tools/types'
import { BUG_REPORT_TOOLS } from './tools/bug-reports'
import { EXERCISE_TOOLS } from './tools/exercise'
import { GLUCOSE_TOOLS } from './tools/glucose'
import { TODO_TOOLS } from './tools/todos'
import {
  browserSessionTool,
  extractHtmlTitle,
  extractPageImageUrl,
  extractPageTool,
  isHttpsImageUrl,
  normalizeImageCandidate,
  searchWebTool,
} from './tools/web'
import { hasWebToolInTurn, isUrlAllowedInTurn, recordAllowedUrls, wrapUntrustedWebText } from './tools/web-safety'

export type {
  LoggedItemSummary,
  ProductCardSummary,
  RegisteredTool,
  ScoutDiscoveredStore,
  ScoutRejectedStore,
  ToolExecutionContext,
}
export { extractPageImageUrl }

function todayIsoDate(timeZone?: string): string {
  return formatDateInTimeZone(new Date(), timeZone)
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

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

function parseIsoDurationMinutes(raw?: string): number | null {
  if (!raw) return null
  const m = raw.match(/^PT(?:(\d+)H)?(?:(\d+)M)?$/i)
  if (!m) return null
  const hours = m[1] ? Number(m[1]) : 0
  const mins = m[2] ? Number(m[2]) : 0
  return hours * 60 + mins || null
}

function parseFirstNumber(raw?: string): number {
  if (!raw) return 0
  const m = raw.match(/\d+(?:\.\d+)?/)
  return m ? Number(m[0]) : 0
}

/* ============================================================================
 * PRODUCT IMAGE DISCOVERY (OpenFoodFacts → source page → SearXNG images)
 * ============================================================================ */

const IMAGE_UA = 'MealPlanOS/0.1 (+https://home.lab; product-image-discovery)'

const IMAGE_STOPWORDS = new Set([
  'the', 'and', 'with', 'for', 'of', 'a', 'an', 'in', 'on', 'by', 'from', 'to', 'oz', 'fl', 'ml', 'lb', 'lbs', 'g',
  'kg', 'ct', 'pack', 'count', 'pk', 'size', 'product', 'package', 'each', 'new', 'flavored', 'flavor',
])

/** Stock-photo / watermark-heavy hosts that never show the real retail package. */
const WATERMARKED_IMAGE_HOST_RE =
  /(shutterstock|alamy|dreamstime|istockphoto|gettyimages|depositphotos|123rf|stock\.adobe|vectorstock|freepik|canstockphoto|bigstockphoto|pond5|agefotostock|pinimg|pinterest|lookaside\.fbsbx|fbcdn|tiktok|youtube|ytimg)/i

/** Retail / manufacturer / nutrition hosts that reliably show clean front-of-package photos. */
const TRUSTED_IMAGE_HOST_RE =
  /(openfoodfacts|walmartimages|kroger|target\.scene7|scene7|instacart|amazon|media-amazon|costco|heb\.com|wegmans|publix|safeway|albertsons|giantfood|martinsfoods|stopandshop|hy-vee|meijer|aldi|traderjoes|wholefoodsmarket|samsclub|bjs|foodlion|harristeeter|shoprite|sprouts|vitacost|thrivemarket|smartlabel|ctfassets|shopify|cloudinary)/i

export interface FindProductImageParams {
  name: string
  brand?: string | null
  upc?: string | null
  sourceUrl?: string | null
  searxngUrl?: string | null
  /** Verify SearXNG/source-page candidates actually resolve to image/* (default true). */
  verify?: boolean
  timeoutMs?: number
}

export type ProductImageSource = 'openfoodfacts_barcode' | 'openfoodfacts_search' | 'source_page' | 'searxng_images'

export interface FoundProductImage {
  imageUrl: string
  source: ProductImageSource
  matchedTitle?: string | null
  score?: number
}

export interface OpenFoodFactsSearchCandidate {
  code: string | null
  productName: string
  brand: string | null
  imageUrl: string | null
  servingSize: string | null
  caloriesPerServing: number | null
  proteinPerServingG: number | null
  matchScore: number
}

function imageTokens(value: string): string[] {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t.length > 1 && !IMAGE_STOPWORDS.has(t) && !/^\d+$/.test(t))
}

/** Fraction (0..1) of query tokens present in a candidate title. */
function tokenMatchScore(queryTokens: string[], candidate: string): number {
  if (!queryTokens.length) return 0
  const hay = new Set(imageTokens(candidate))
  const hayJoined = [...hay].join(' ')
  let hits = 0
  for (const t of queryTokens) {
    if (hay.has(t) || (t.length >= 4 && hayJoined.includes(t))) hits += 1
  }
  return hits / queryTokens.length
}

/** Lightweight GET probe confirming a URL actually serves an image via SSRF-safe DNS-validated manual redirects. */
export async function verifyImageUrl(url: string, timeoutMs = 6_000): Promise<boolean> {
  if (!isHttpsImageUrl(url)) return false
  try {
    const res = await safePublicFetch(url, {
      method: 'GET',
      headers: { 'User-Agent': IMAGE_UA, Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' },
      timeoutMs,
      maxRedirects: 4,
      maxBytes: 16 * 1024,
      responseMode: 'bytes',
    })
    if (!res.ok) return false
    const type = res.contentType.toLowerCase()
    const declaredLength = Number(res.headers.get('content-length') ?? '0')
    const effectiveBytes = declaredLength > 0 ? declaredLength : res.bytes.byteLength
    return type.startsWith('image/') && !type.includes('svg') && (res.truncated || effectiveBytes > 1_500)
  } catch {
    return false
  }
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs: number): Promise<T | null> {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': IMAGE_UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

async function openFoodFactsBarcodeImage(upc: string, timeoutMs: number): Promise<FoundProductImage | null> {
  const clean = upc.replace(/[^0-9]/g, '')
  if (clean.length < 6) return null
  const variants = [...new Set([clean, clean.padStart(13, '0'), clean.replace(/^0+/, '')])].filter((v) => v.length >= 6)
  for (const code of variants.slice(0, 2)) {
    const json = await fetchJsonWithTimeout<{ status?: number; product?: Record<string, unknown> }>(
      `https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=product_name,brands,image_front_url,image_url`,
      timeoutMs,
    )
    if (json?.status !== 1 || !json.product) continue
    const img = normalizeImageCandidate(json.product.image_front_url) ?? normalizeImageCandidate(json.product.image_url)
    if (img) {
      return { imageUrl: img, source: 'openfoodfacts_barcode', matchedTitle: String(json.product.product_name ?? '') || null, score: 1 }
    }
  }
  return null
}

/** OpenFoodFacts text search returning ranked candidates (brand + product token matching). */
export async function searchOpenFoodFactsCandidates(params: {
  name: string
  brand?: string | null
  limit?: number
  timeoutMs?: number
}): Promise<OpenFoodFactsSearchCandidate[]> {
  const terms = `${params.brand ?? ''} ${params.name}`.trim()
  if (!terms) return []
  const qs = new URLSearchParams({
    search_terms: terms,
    search_simple: '1',
    action: 'process',
    json: '1',
    page_size: String(Math.min(Math.max(params.limit ?? 5, 1), 12)),
    fields: 'code,product_name,brands,image_front_url,image_front_small_url,image_url,serving_size,nutriments',
  })
  const json = await fetchJsonWithTimeout<{ products?: Array<Record<string, unknown>> }>(
    `https://world.openfoodfacts.org/cgi/search.pl?${qs.toString()}`,
    params.timeoutMs ?? 9_000,
  )
  const nameTokens = imageTokens(params.name)
  const brandTokens = params.brand ? imageTokens(params.brand) : []
  return (json?.products ?? [])
    .map((p) => {
      const productName = String(p.product_name ?? '').trim()
      const brands = typeof p.brands === 'string' ? p.brands : ''
      const nutr = (p.nutriments ?? {}) as Record<string, unknown>
      const brandOk = !brandTokens.length || tokenMatchScore(brandTokens, `${brands} ${productName}`) >= 0.5
      const score = brandOk ? tokenMatchScore(nameTokens, `${productName} ${brands}`) : 0
      const kcal = Number(nutr['energy-kcal_serving'])
      const protein = Number(nutr.proteins_serving)
      return {
        code: typeof p.code === 'string' ? p.code : null,
        productName,
        brand: brands.split(',')[0]?.trim() || null,
        imageUrl:
          normalizeImageCandidate(p.image_front_url) ??
          normalizeImageCandidate(p.image_url) ??
          normalizeImageCandidate(p.image_front_small_url),
        servingSize: typeof p.serving_size === 'string' ? p.serving_size : null,
        caloriesPerServing: Number.isFinite(kcal) ? Math.round(kcal) : null,
        proteinPerServingG: Number.isFinite(protein) ? Math.round(protein * 10) / 10 : null,
        matchScore: Math.round(score * 100) / 100,
      }
    })
    .filter((c) => c.productName)
    .sort((a, b) => b.matchScore - a.matchScore)
}

async function sourcePageImage(sourceUrl: string, timeoutMs: number): Promise<FoundProductImage | null> {
  try {
    const res = await safePublicFetch(sourceUrl, {
      method: 'GET',
      headers: { 'User-Agent': IMAGE_UA, Accept: 'text/html,application/xhtml+xml' },
      timeoutMs,
      maxRedirects: 4,
      maxBytes: 1_500_000,
      responseMode: 'text',
    })
    if (!res.ok) return null
    const html = res.text
    const img = extractPageImageUrl(html, res.finalUrl)
    return img ? { imageUrl: img, source: 'source_page', matchedTitle: extractHtmlTitle(html) || null, score: 0.9 } : null
  } catch {
    return null
  }
}

interface SearxImageResult {
  title?: string
  content?: string
  img_src?: string
  thumbnail_src?: string
  url?: string
  resolution?: string
  source?: string
  img_format?: string
}

async function searxngProductImage(params: {
  searxngUrl: string
  name: string
  brand?: string | null
  verify: boolean
  timeoutMs: number
}): Promise<FoundProductImage | null> {
  let base: URL
  try {
    base = new URL(params.searxngUrl)
  } catch {
    return null
  }
  const q = params.brand?.trim()
    ? `${params.brand} ${params.name} product package`.replace(/\s+/g, ' ').trim()
    : `${params.name} food`.replace(/\s+/g, ' ').trim()
  const url = new URL('search', base.toString().endsWith('/') ? base.toString() : `${base.toString()}/`)
  url.searchParams.set('q', q)
  url.searchParams.set('categories', 'images')
  url.searchParams.set('format', 'json')
  url.searchParams.set('safesearch', '1')

  const json = await fetchJsonWithTimeout<{ results?: SearxImageResult[] }>(url.toString(), params.timeoutMs)
  const results = json?.results ?? []
  if (!results.length) return null

  const nameTokens = imageTokens(params.name)
  const brandTokens = params.brand ? imageTokens(params.brand) : []
  const ranked = results
    .slice(0, 30)
    .map((r, idx) => {
      const title = `${r.title ?? ''} ${r.content ?? ''}`
      const pageHost = (() => {
        try {
          return new URL(r.url ?? '').hostname
        } catch {
          return ''
        }
      })()
      const primary = normalizeImageCandidate(r.img_src)
      const thumb = normalizeImageCandidate(r.thumbnail_src)
      const imgHost = (() => {
        try {
          return new URL(primary ?? thumb ?? '').hostname
        } catch {
          return ''
        }
      })()
      const hosts = `${pageHost} ${imgHost} ${r.source ?? ''}`
      if (WATERMARKED_IMAGE_HOST_RE.test(hosts)) return null
      const nameScore = tokenMatchScore(nameTokens, title)
      const brandScore = brandTokens.length ? tokenMatchScore(brandTokens, `${title} ${hosts}`) : 1
      const res = /(\d+)\s*[x×]\s*(\d+)/i.exec(r.resolution ?? '')
      const minDim = res ? Math.min(Number(res[1]), Number(res[2])) : 0
      const resolutionScore = minDim >= 600 ? 0.25 : minDim >= 300 ? 0.15 : minDim > 0 && minDim < 150 ? -0.3 : 0
      const trustScore = TRUSTED_IMAGE_HOST_RE.test(hosts) ? 0.3 : 0
      const score = nameScore * 1.2 + brandScore * 0.6 + resolutionScore + trustScore - idx * 0.01
      return { r, primary, thumb, nameScore, brandScore, score, title: r.title ?? null }
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x && (x.primary || x.thumb) && x.nameScore >= 0.34 && x.brandScore >= 0.5))
    .sort((a, b) => b.score - a.score)

  for (const cand of ranked.slice(0, 4)) {
    const options = [cand.primary, cand.thumb].filter((u): u is string => Boolean(u))
    for (const imageUrl of options) {
      if (!params.verify || (await verifyImageUrl(imageUrl))) {
        return { imageUrl, source: 'searxng_images', matchedTitle: cand.title, score: Math.round(cand.score * 100) / 100 }
      }
    }
  }
  return null
}

/**
 * Rock-solid product image discovery cascade:
 *   1. OpenFoodFacts barcode lookup (UPC/EAN) → image_front_url
 *   2. OpenFoodFacts text search (brand + product token matching)
 *   3. Source page (JSON-LD Product.image / og:image / twitter:image)
 *   4. SearXNG image search, preferring high-res, non-watermarked retail/manufacturer photos
 * Never throws; returns null when nothing trustworthy was found.
 */
export async function findProductImage(params: FindProductImageParams): Promise<FoundProductImage | null> {
  const name = params.name?.trim()
  if (!name) return null
  const timeoutMs = params.timeoutMs ?? 20_000
  const deadline = Date.now() + timeoutMs
  const remaining = (cap: number) => Math.max(1_000, Math.min(cap, deadline - Date.now()))
  const verify = params.verify ?? true

  const run = async (): Promise<FoundProductImage | null> => {
    if (params.upc) {
      const off = await openFoodFactsBarcodeImage(params.upc, remaining(8_000))
      if (off) return off
    }
    if (Date.now() < deadline) {
      const candidates = await searchOpenFoodFactsCandidates({ name, brand: params.brand, limit: 6, timeoutMs: remaining(9_000) })
      const best = candidates.find((c) => c.imageUrl && c.matchScore >= 0.6)
      if (best?.imageUrl) {
        return { imageUrl: best.imageUrl, source: 'openfoodfacts_search', matchedTitle: best.productName, score: best.matchScore }
      }
    }
    if (params.sourceUrl && Date.now() < deadline) {
      const page = await sourcePageImage(params.sourceUrl, remaining(10_000))
      if (page && (!verify || (await verifyImageUrl(page.imageUrl)))) return page
    }
    if (params.searxngUrl && Date.now() < deadline) {
      const branded = await searxngProductImage({
        searxngUrl: params.searxngUrl,
        name,
        brand: params.brand,
        verify,
        timeoutMs: remaining(9_000),
      })
      if (branded) return branded
      // Local delis, gas stations, restaurants, and house-made items rarely appear by store brand in image results —
      // fall back to a food-name-only search so they still get a real photo instead of an empty placeholder.
      if (params.brand?.trim() && Date.now() < deadline) {
        return await searxngProductImage({
          searxngUrl: params.searxngUrl,
          name,
          brand: null,
          verify,
          timeoutMs: remaining(8_000),
        })
      }
    }
    return null
  }

  try {
    return await Promise.race([
      run(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs + 2_000)),
    ])
  } catch {
    return null
  }
}

/** Convenience wrapper returning only the resolved HTTPS image URL (or null). */
export async function findProductImageUrl(params: FindProductImageParams): Promise<string | null> {
  return (await findProductImage(params))?.imageUrl ?? null
}

/** Auto image discovery is on by default; disabled under `bun test` unless PRODUCT_IMAGE_AUTOFIND=1. */
function productImageAutofindEnabled(): boolean {
  const flag = process.env.PRODUCT_IMAGE_AUTOFIND?.trim()
  if (flag === '0' || flag === 'false') return false
  if (flag === '1' || flag === 'true') return true
  return process.env.NODE_ENV !== 'test'
}

async function resolveSearxngForImages(ctx: ToolExecutionContext): Promise<string | null> {
  try {
    return (await ctx.providers.resolveSearxngUrl()) || null
  } catch {
    return process.env.SEARXNG_URL?.trim() || null
  }
}

/* ============================================================================
 * TOOL DEFINITIONS
 * ============================================================================ */

function collectProductUrls(items: readonly unknown[]): Array<string | null | undefined> {
  const urls: Array<string | null | undefined> = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const rec = item as {
      imageUrl?: string | null
      sourceUrl?: string | null
      url?: string | null
      productUrl?: string | null
      listings?: Array<{ productUrl?: string | null }>
    }
    urls.push(rec.imageUrl, rec.sourceUrl, rec.url, rec.productUrl)
    if (Array.isArray(rec.listings)) {
      for (const l of rec.listings) {
        urls.push(l?.productUrl)
      }
    }
  }
  return urls
}

function wrapExternalCatalogProduct<
  T extends {
    name?: string | null
    brand?: string | null
    category?: string | null
    servingSizeText?: string | null
    ingredientsText?: string | null
    allergens?: string[] | null
  },
>(product: T, source: string): T {
  return {
    ...product,
    ...(typeof product.name === 'string' && product.name
      ? { name: wrapUntrustedWebText(product.name, source) }
      : {}),
    ...(typeof product.brand === 'string' && product.brand
      ? { brand: wrapUntrustedWebText(product.brand, source) }
      : {}),
    ...(typeof product.category === 'string' && product.category
      ? { category: wrapUntrustedWebText(product.category, source) }
      : {}),
    ...(typeof product.servingSizeText === 'string' && product.servingSizeText
      ? { servingSizeText: wrapUntrustedWebText(product.servingSizeText, source) }
      : {}),
    ...(typeof product.ingredientsText === 'string' && product.ingredientsText
      ? { ingredientsText: wrapUntrustedWebText(product.ingredientsText, source) }
      : {}),
    ...(Array.isArray(product.allergens) && product.allergens.length > 0
      ? { allergens: product.allergens.map((a) => wrapUntrustedWebText(a, source)) }
      : {}),
  }
}

const searchCatalogTool: RegisteredTool = {
  name: 'search_catalog',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Food or product name/brand to search' },
      upc: { type: 'string', description: 'Optional exact UPC/EAN barcode' },
      source: { type: 'string', description: 'Optional source filter (opennutrition, usda, openfoodfacts, ai_researched)' },
      maxCalories: { type: 'number', description: 'Optional maximum calories per serving' },
      minProteinG: { type: 'number', description: 'Optional minimum protein grams per serving' },
      includeExternal: { type: 'boolean', description: 'Allow USDA/OFF fallback when local catalog has no matches (default true)' },
      limit: { type: 'number', description: 'Max results to return (default 8)' },
    },
    required: ['query'],
  },
  async execute(rawArgs, ctx) {
    const schema = z.object({
      query: z.string().default(''),
      upc: z.string().optional(),
      source: z.string().optional(),
      maxCalories: z.number().optional(),
      minProteinG: z.number().optional(),
      includeExternal: z.boolean().default(true),
      limit: z.number().int().min(1).max(25).default(8),
    })
    const args = schema.parse(rawArgs ?? {})
    const q = args.query.trim()
    const cleanUpc = args.upc?.replace(/[^0-9]/g, '') || undefined

    // 1. Try Meilisearch first (fast path when online; enforces strict tenant filter)
    if (ctx.dbRuntime.meili && (q || cleanUpc)) {
      try {
        const filters: string[] = [
          isUuid(ctx.householdId)
            ? `(householdId IS NULL OR householdId = "${ctx.householdId}")`
            : 'householdId IS NULL',
        ]
        if (args.source) filters.push(`source = "${args.source.replace(/"/g, '')}"`)
        if (args.maxCalories !== undefined) filters.push(`calories <= ${args.maxCalories}`)
        if (args.minProteinG !== undefined) filters.push(`proteinG >= ${args.minProteinG}`)
        const meiliRes = await Promise.race([
          ctx.dbRuntime.meili.index(MEILI_INDEXES.products).search(cleanUpc ?? q, {
            limit: args.limit,
            filter: filters,
          }),
          new Promise<never>((_, rej) => setTimeout(() => rej(new Error('MEILI_TIMEOUT')), 1500)),
        ])
        if (meiliRes.hits.length > 0) {
          recordAllowedUrls(ctx, collectProductUrls(meiliRes.hits))
          return {
            ok: true,
            source: 'meilisearch',
            count: meiliRes.hits.length,
            products: meiliRes.hits,
          }
        }
      } catch {
        // Fall back seamlessly to Postgres / memory
      }
    }

    // 2. Query Postgres products (or in-memory store when DB is offline) — active & tenant-scoped ONLY
    const dbHits = await ctx.dbRuntime.runSafe(
      async (db) => {
        const conditions = [
          eq(products.status, 'active'),
          isUuid(ctx.householdId)
            ? or(isNull(products.householdId), eq(products.householdId, ctx.householdId))!
            : isNull(products.householdId),
        ]
        if (cleanUpc) {
          conditions.push(eq(products.upc, cleanUpc))
        } else if (q) {
          const pattern = `%${q}%`
          conditions.push(or(ilike(products.name, pattern), ilike(products.brand, pattern), ilike(products.upc, pattern))!)
        }
        if (args.source) {
          conditions.push(eq(products.source, args.source as StoredProductRecord['source']))
        }
        const rows = await db
          .select()
          .from(products)
          .where(and(...conditions))
          .orderBy(desc(products.verified), desc(products.updatedAt))
          .limit(args.limit * 2)

        return rows
          .filter((r) => (args.maxCalories === undefined || r.calories <= args.maxCalories) && (args.minProteinG === undefined || r.proteinG >= args.minProteinG))
          .slice(0, args.limit)
          .map((r) =>
            toProductCardSummary({
              ...r,
              micronutrients: r.micronutrients ?? {},
              ingredientFlags: r.ingredientFlags ?? [],
              allergens: r.allergens ?? [],
            }),
          )
      },
      () => {
        const needle = (cleanUpc ?? q).toLowerCase()
        const tokens = needle.split(/\s+/).filter(Boolean)
        return [...ctx.dbRuntime.memory.products.values()]
          .filter((p) => {
            if ((p.status ?? 'active') !== 'active') return false
            if (p.householdId !== null && (!ctx.householdId || p.householdId !== ctx.householdId)) return false
            if (cleanUpc) return p.upc === cleanUpc
            if (args.source && p.source !== args.source) return false
            if (args.maxCalories !== undefined && p.calories > args.maxCalories) return false
            if (args.minProteinG !== undefined && p.proteinG < args.minProteinG) return false
            if (!tokens.length) return true
            const hay = `${p.name} ${p.brand ?? ''} ${p.category ?? ''} ${p.upc ?? ''}`.toLowerCase()
            return tokens.every((t) => hay.includes(t))
          })
          .slice(0, args.limit)
          .map(toProductCardSummary)
      },
    )

    if (dbHits.length > 0) {
      recordAllowedUrls(ctx, collectProductUrls(dbHits))
      return {
        ok: true,
        source: ctx.dbRuntime.getDb() ? 'postgres' : 'memory',
        count: dbHits.length,
        products: dbHits,
      }
    }

    // 3. External fallback: Open Food Facts (barcode) and USDA FoodData Central (text)
    if (args.includeExternal && hasWebToolInTurn(ctx)) {
      if (cleanUpc) {
        try {
          const off = await lookupOpenFoodFactsByBarcode(cleanUpc)
          if (off) {
            recordAllowedUrls(ctx, collectProductUrls([off]))
            return {
              ok: true,
              source: 'openfoodfacts',
              untrustedWebData: true,
              count: 1,
              products: [
                {
                  ...wrapExternalCatalogProduct(off, 'openfoodfacts'),
                  proteinPer100Kcal: proteinPer100Kcal({ calories: off.calories, proteinG: off.proteinG }),
                },
              ],
            }
          }
        } catch {
          // ignore network errors in offline environments
        }
      }
      if (q) {
        try {
          const usda = await searchUsdaFoodDataCentral(q, process.env.USDA_FDC_API_KEY ?? 'DEMO_KEY', Math.min(args.limit, 6))
          const filtered = usda.filter(
            (u) =>
              (args.maxCalories === undefined || u.calories <= args.maxCalories) &&
              (args.minProteinG === undefined || u.proteinG >= args.minProteinG),
          )
          if (filtered.length > 0) {
            recordAllowedUrls(ctx, collectProductUrls(filtered))
            return {
              ok: true,
              source: 'usda',
              untrustedWebData: true,
              count: filtered.length,
              products: filtered.map((u) => ({
                ...wrapExternalCatalogProduct(u, 'usda'),
                proteinPer100Kcal: proteinPer100Kcal({ calories: u.calories, proteinG: u.proteinG }),
              })),
            }
          }
        } catch {
          // ignore offline errors
        }
      }
    }

    return { ok: true, source: 'none', count: 0, products: [] }
  },
}

const saveProductCardTool: RegisteredTool = {
  name: 'save_product_card',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      brand: { type: 'string' },
      category: { type: 'string' },
      upc: { type: 'string' },
      imageUrl: {
        type: 'string',
        description:
          'Real HTTPS front-of-package product photo (OpenFoodFacts, retailer, or manufacturer). If omitted, the tool auto-discovers one via OpenFoodFacts / source page og:image / SearXNG images.',
      },
      sourceUrl: { type: 'string', description: 'Page the facts were extracted from (used to pull og:image / JSON-LD image)' },
      externalId: { type: 'string' },
      source: { type: 'string', enum: ['opennutrition', 'usda', 'openfoodfacts', 'ai_researched', 'manual', 'label_ocr'] },
      productKind: {
        type: 'string',
        enum: ['packaged_sku', 'whole_food', 'prepared_retail', 'restaurant_menu', 'supplement'],
        description: 'Atomic real-world product classification (default packaged_sku). NEVER save homemade/assembled composite meals.',
      },
      canonicalKey: { type: 'string', description: 'Optional canonical ingredient key (e.g. mayonnaise, tuna, wheat_bread)' },
      servingSizeText: { type: 'string' },
      servingWeightGrams: { type: 'number' },
      servingsPerContainer: { type: 'number' },
      packageWeightGrams: { type: 'number' },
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
      micronutrients: { type: 'object' },
      ingredientsText: { type: 'string' },
      allergens: { type: 'array', items: { type: 'string' } },
      aiResearchNotes: { type: 'string' },
      verified: { type: 'boolean' },
      storeListing: {
        type: 'object',
        properties: {
          storeId: { type: 'string' },
          chainSlug: { type: 'string' },
          storeProductId: { type: 'string' },
          productUrl: { type: 'string' },
          priceCents: { type: 'number' },
          salePriceCents: { type: 'number' },
          aisleHint: { type: 'string' },
        },
      },
    },
    required: ['name', 'calories', 'proteinG', 'carbsG', 'fatG'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        name: z.string().min(1),
        brand: z.string().nullable().optional(),
        category: z.string().nullable().optional(),
        upc: z.string().nullable().optional(),
        imageUrl: z.string().nullable().optional(),
        sourceUrl: z.string().nullable().optional(),
        externalId: z.string().nullable().optional(),
        source: z.enum(['opennutrition', 'usda', 'openfoodfacts', 'ai_researched', 'manual', 'label_ocr']).default('ai_researched'),
        productKind: ProductKindSchema.default('packaged_sku'),
        canonicalKey: z.string().nullable().optional(),
        servingSizeText: z.string().default('1 serving'),
        servingWeightGrams: z.number().positive().default(100),
        servingsPerContainer: z.number().positive().nullable().optional(),
        packageWeightGrams: z.number().positive().nullable().optional(),
        calories: z.number().min(0),
        proteinG: z.number().min(0),
        carbsG: z.number().min(0),
        fatG: z.number().min(0),
        fiberG: z.number().min(0).default(0),
        sugarG: z.number().min(0).default(0),
        addedSugarG: z.number().min(0).default(0),
        saturatedFatG: z.number().min(0).default(0),
        sodiumMg: z.number().min(0).default(0),
        cholesterolMg: z.number().min(0).default(0),
        micronutrients: z.record(z.string(), z.number()).default({}),
        ingredientsText: z.string().nullable().optional(),
        allergens: z.array(z.string()).default([]),
        aiResearchNotes: z.string().nullable().optional(),
        verified: z.boolean().default(true),
        storeListing: z
          .object({
            storeId: z.string().nullable().optional(),
            chainSlug: z.string().min(1),
            storeProductId: z.string().optional(),
            productUrl: z.string().optional(),
            priceCents: z.number().int().min(0).optional(),
            salePriceCents: z.number().int().min(0).optional(),
            aisleHint: z.string().optional(),
          })
          .optional(),
      })
      .parse(rawArgs)

    const cleanName = args.name.trim()
    const cleanBrand = args.brand?.trim() || null
    const canonicalKey =
      args.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(cleanName) || null

    // Enforce Strict Invariant #1: NEVER create homemade/assembled composite Product Cards
    try {
      assertAtomicProductCandidate({
        name: cleanName,
        brand: cleanBrand,
        category: args.category,
        source: args.source,
        productKind: args.productKind,
        calories: args.calories,
        proteinG: args.proteinG,
        carbsG: args.carbsG,
        fatG: args.fatG,
      })
    } catch (err) {
      if (err instanceof NonAtomicProductError) {
        const code =
          err.code === 'NON_ATOMIC_PRODUCT'
            ? 'COMPOSITE_MEAL_NOT_ALLOWED_AS_PRODUCT'
            : err.code
        return {
          ok: false,
          code,
          guardCode: err.code,
          error: err.reason,
        }
      }
      throw err
    }

    const analysis = analyzeIngredients({
      ingredientsText: args.ingredientsText,
      calories: args.calories,
      proteinG: args.proteinG,
      fiberG: args.fiberG,
      addedSugarG: args.addedSugarG,
      sodiumMg: args.sodiumMg,
    })

    const cleanUpc = args.upc?.replace(/[^0-9]/g, '') || null
    const externalId =
      args.externalId?.trim() ||
      (cleanUpc ? `upc:${cleanUpc}` : `ai:${slugify(`${cleanBrand ?? ''}-${cleanName}`)}`)

    // Defense 3: enforce turn-scoped URL allowlist on imageUrl, sourceUrl, and storeListing.productUrl
    // BEFORE any outbound fetch (verifyImageUrl / findProductImage / sourcePageImage) or persistence.
    const blockedUrls: string[] = []

    let safeImageUrlInput: string | null = args.imageUrl?.trim() || null
    if (safeImageUrlInput) {
      const normalizedCandidate = normalizeImageCandidate(safeImageUrlInput)
      const allowedRaw = isUrlAllowedInTurn(safeImageUrlInput, ctx)
      const allowedNorm = normalizedCandidate ? isUrlAllowedInTurn(normalizedCandidate, ctx) : false
      if (!allowedRaw && !allowedNorm) {
        blockedUrls.push(safeImageUrlInput)
        safeImageUrlInput = null
      }
    }

    let safeSourceUrl: string | null = args.sourceUrl?.trim() || null
    if (safeSourceUrl && !isUrlAllowedInTurn(safeSourceUrl, ctx)) {
      blockedUrls.push(safeSourceUrl)
      safeSourceUrl = null
    }

    let safeStoreProductUrl: string | null = args.storeListing?.productUrl?.trim() || null
    if (safeStoreProductUrl && !isUrlAllowedInTurn(safeStoreProductUrl, ctx)) {
      blockedUrls.push(safeStoreProductUrl)
      safeStoreProductUrl = null
    }

    // Resolve a real product photo: provided URL (verified live) → existing card photo → auto-discovery cascade
    let resolvedImageUrl: string | null = normalizeImageCandidate(safeImageUrlInput)
    let imageSource: ProductImageSource | 'provided' | 'existing' | null = resolvedImageUrl ? 'provided' : null
    if (resolvedImageUrl && productImageAutofindEnabled()) {
      const hostOk = !WATERMARKED_IMAGE_HOST_RE.test(resolvedImageUrl)
      if (!hostOk || !(await verifyImageUrl(resolvedImageUrl))) {
        resolvedImageUrl = null
        imageSource = null
      }
    }
    if (!resolvedImageUrl) {
      const existingImage = await ctx.dbRuntime.runSafe<string | null>(
        async (db) => {
          if (cleanUpc) {
            const [byUpc] = await db
              .select({ imageUrl: products.imageUrl })
              .from(products)
              .where(and(eq(products.upc, cleanUpc), eq(products.status, 'active')))
              .limit(1)
            if (byUpc?.imageUrl) return byUpc.imageUrl
          }
          const [row] = await db
            .select({ imageUrl: products.imageUrl })
            .from(products)
            .where(and(eq(products.externalId, externalId), eq(products.status, 'active')))
            .limit(1)
          return row?.imageUrl ?? null
        },
        () =>
          [...ctx.dbRuntime.memory.products.values()].find(
            (p) => (p.status ?? 'active') === 'active' && ((cleanUpc && p.upc === cleanUpc) || p.externalId === externalId),
          )?.imageUrl ?? null,
      )
      if (existingImage) {
        resolvedImageUrl = existingImage
        imageSource = 'existing'
      }
    }
    if (!resolvedImageUrl && productImageAutofindEnabled()) {
      const found = await findProductImage({
        name: cleanName,
        brand: cleanBrand,
        upc: cleanUpc,
        sourceUrl: safeSourceUrl ?? safeStoreProductUrl ?? null,
        searxngUrl: await resolveSearxngForImages(ctx),
        timeoutMs: 18_000,
      })
      if (found) {
        resolvedImageUrl = found.imageUrl
        imageSource = found.source
      }
    }

    const normChainSlug = args.storeListing ? args.storeListing.chainSlug.trim().toLowerCase() : null
    const listingStoreId = args.storeListing && isUuid(args.storeListing.storeId) ? args.storeListing.storeId : null
    const normalizedListing = args.storeListing && normChainSlug
      ? {
          storeId: listingStoreId,
          chainSlug: normChainSlug,
          storeProductId: args.storeListing.storeProductId ?? null,
          productUrl: safeStoreProductUrl,
          priceCents: args.storeListing.priceCents ?? null,
          salePriceCents: args.storeListing.salePriceCents ?? null,
          aisleHint: args.storeListing.aisleHint ?? null,
        }
      : null

    const now = new Date()
    const saved = await ctx.dbRuntime.runSafe<StoredProductRecord>(
      async (db) => {
        return await db.transaction(async (tx) => {
          // 1. Deduplicate active product lookup: upc -> externalId -> (lower(brand), canonicalKey)
          let existingRow: typeof products.$inferSelect | undefined
          if (cleanUpc) {
            const [byUpc] = await tx
              .select()
              .from(products)
              .where(and(eq(products.upc, cleanUpc), eq(products.status, 'active')))
              .limit(1)
            existingRow = byUpc
          }
          if (!existingRow && externalId) {
            const [byExt] = await tx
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
            const [byKey] = await tx
              .select()
              .from(products)
              .where(and(eq(products.status, 'active'), eq(products.canonicalKey, canonicalKey), brandCond))
              .limit(1)
            existingRow = byKey
          }

          const sharedFields = {
            name: cleanName,
            brand: cleanBrand,
            category: args.category ?? null,
            productKind: args.productKind,
            canonicalKey,
            upc: cleanUpc,
            imageUrl: resolvedImageUrl ?? existingRow?.imageUrl ?? null,
            servingSizeText: args.servingSizeText,
            servingWeightGrams: args.servingWeightGrams,
            servingsPerContainer: args.servingsPerContainer ?? null,
            packageWeightGrams: args.packageWeightGrams ?? null,
            calories: Math.round(args.calories),
            proteinG: Math.round(args.proteinG * 10) / 10,
            carbsG: Math.round(args.carbsG * 10) / 10,
            fatG: Math.round(args.fatG * 10) / 10,
            fiberG: Math.round(args.fiberG * 10) / 10,
            sugarG: Math.round(args.sugarG * 10) / 10,
            addedSugarG: Math.round(args.addedSugarG * 10) / 10,
            saturatedFatG: Math.round(args.saturatedFatG * 10) / 10,
            sodiumMg: Math.round(args.sodiumMg),
            cholesterolMg: Math.round(args.cholesterolMg),
            micronutrients: args.micronutrients,
            ingredientsText: args.ingredientsText ?? null,
            ingredientFlags: analysis.flags,
            novaGroup: analysis.estimatedNovaGroup,
            allergens: args.allergens,
            aiResearchNotes: args.aiResearchNotes ?? null,
            verified: args.verified,
            updatedAt: now,
          }

          let row: typeof products.$inferSelect | undefined
          if (existingRow) {
            const [updated] = await tx
              .update(products)
              .set(sharedFields)
              .where(eq(products.id, existingRow.id))
              .returning()
            row = updated ?? existingRow
          } else {
            const [inserted] = await tx
              .insert(products)
              .values({
                externalId,
                source: args.source,
                householdId: isUuid(ctx.householdId) ? ctx.householdId : null,
                status: 'active',
                ...sharedFields,
              })
              .onConflictDoUpdate({
                target: products.externalId,
                set: sharedFields,
              })
              .returning()
            row = inserted
          }

          if (!row) throw new Error('Failed to upsert product')

          // 2. Partial-unique-aware store listing upsert (NEVER throws 23505!)
          if (normalizedListing) {
            if (normalizedListing.storeId) {
              await tx
                .insert(productStoreListings)
                .values({
                  productId: row.id,
                  storeId: normalizedListing.storeId,
                  chainSlug: normalizedListing.chainSlug,
                  storeProductId: normalizedListing.storeProductId,
                  productUrl: normalizedListing.productUrl,
                  priceCents: normalizedListing.priceCents,
                  salePriceCents: normalizedListing.salePriceCents,
                  aisleHint: normalizedListing.aisleHint,
                  lastCheckedAt: now,
                })
                .onConflictDoUpdate({
                  target: [productStoreListings.productId, productStoreListings.storeId],
                  targetWhere: sql`${productStoreListings.storeId} IS NOT NULL`,
                  set: {
                    chainSlug: normalizedListing.chainSlug,
                    storeProductId: normalizedListing.storeProductId,
                    productUrl: normalizedListing.productUrl,
                    priceCents: normalizedListing.priceCents,
                    salePriceCents: normalizedListing.salePriceCents,
                    aisleHint: normalizedListing.aisleHint,
                    lastCheckedAt: now,
                  },
                })
            } else {
              await tx
                .insert(productStoreListings)
                .values({
                  productId: row.id,
                  storeId: null,
                  chainSlug: normalizedListing.chainSlug,
                  storeProductId: normalizedListing.storeProductId,
                  productUrl: normalizedListing.productUrl,
                  priceCents: normalizedListing.priceCents,
                  salePriceCents: normalizedListing.salePriceCents,
                  aisleHint: normalizedListing.aisleHint,
                  lastCheckedAt: now,
                })
                .onConflictDoUpdate({
                  target: [productStoreListings.productId, productStoreListings.chainSlug],
                  targetWhere: sql`${productStoreListings.storeId} IS NULL`,
                  set: {
                    storeProductId: normalizedListing.storeProductId,
                    productUrl: normalizedListing.productUrl,
                    priceCents: normalizedListing.priceCents,
                    salePriceCents: normalizedListing.salePriceCents,
                    aisleHint: normalizedListing.aisleHint,
                    lastCheckedAt: now,
                  },
                })
            }
          }

          const record: StoredProductRecord = {
            ...row,
            micronutrients: row.micronutrients ?? {},
            ingredientFlags: row.ingredientFlags ?? [],
            allergens: row.allergens ?? [],
            listings: normalizedListing ? [normalizedListing] : [],
          }
          ctx.dbRuntime.memory.products.set(record.id, record)
          return record
        })
      },
      () => {
        const existing = [...ctx.dbRuntime.memory.products.values()].find((p) => {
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
        const id = existing?.id ?? randomUUID()
        const existingListings = [...(existing?.listings ?? [])]
        if (normalizedListing) {
          const matchIdx = existingListings.findIndex((l) =>
            normalizedListing.storeId
              ? (l.storeId ?? null) === normalizedListing.storeId
              : (l.storeId ?? null) === null && l.chainSlug.trim().toLowerCase() === normalizedListing.chainSlug,
          )
          if (matchIdx >= 0) existingListings[matchIdx] = normalizedListing
          else existingListings.push(normalizedListing)
        }
        const record: StoredProductRecord = {
          id,
          externalId: existing?.externalId ?? externalId,
          source: args.source,
          householdId: existing?.householdId ?? (ctx.householdId ?? null),
          productKind: args.productKind,
          status: 'active',
          quarantineReason: null,
          canonicalKey,
          name: cleanName,
          brand: cleanBrand,
          category: args.category ?? null,
          upc: cleanUpc,
          imageUrl: resolvedImageUrl ?? existing?.imageUrl ?? null,
          servingSizeText: args.servingSizeText,
          servingWeightGrams: args.servingWeightGrams,
          servingsPerContainer: args.servingsPerContainer ?? null,
          packageWeightGrams: args.packageWeightGrams ?? null,
          calories: Math.round(args.calories),
          proteinG: Math.round(args.proteinG * 10) / 10,
          carbsG: Math.round(args.carbsG * 10) / 10,
          fatG: Math.round(args.fatG * 10) / 10,
          fiberG: Math.round(args.fiberG * 10) / 10,
          sugarG: Math.round(args.sugarG * 10) / 10,
          addedSugarG: Math.round(args.addedSugarG * 10) / 10,
          saturatedFatG: Math.round(args.saturatedFatG * 10) / 10,
          sodiumMg: Math.round(args.sodiumMg),
          cholesterolMg: Math.round(args.cholesterolMg),
          micronutrients: args.micronutrients,
          ingredientsText: args.ingredientsText ?? null,
          ingredientFlags: analysis.flags,
          novaGroup: analysis.estimatedNovaGroup,
          allergens: args.allergens,
          aiResearchNotes: args.aiResearchNotes ?? null,
          verified: args.verified,
          listings: existingListings,
        }
        ctx.dbRuntime.memory.products.set(id, record)
        return record
      },
    )

    // Best-effort Meilisearch sync (ONLY active products)
    if (ctx.dbRuntime.meili && (saved.status ?? 'active') === 'active') {
      void ctx.dbRuntime.meili
        .index(MEILI_INDEXES.products)
        .addDocuments([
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
            stores: normalizedListing ? [normalizedListing.chainSlug] : [],
            verified: saved.verified,
          },
        ], { primaryKey: 'id' })
        .catch(() => {})
    }

    const summary = toProductCardSummary(saved)
    ctx.collectedProductCards.push(summary)

    const unitPricing =
      args.storeListing?.priceCents && args.servingsPerContainer
        ? computeUnitPricing({
            priceCents: args.storeListing.salePriceCents ?? args.storeListing.priceCents,
            servingsPerPackage: args.servingsPerContainer,
            proteinPerServingG: saved.proteinG,
            caloriesPerServing: saved.calories,
            packageWeightGrams: saved.packageWeightGrams,
          })
        : null

    return {
      ok: true,
      product: summary,
      imageSource,
      matchedIngredientTerms: analysis.matchedTerms,
      unitPricing,
      ...(blockedUrls.length > 0 ? { blockedUrls } : {}),
    }
  },
}

const compareSwapsTool: RegisteredTool = {
  name: 'compare_swaps',
  parameters: {
    type: 'object',
    properties: {
      current: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          calories: { type: 'number' },
          proteinG: { type: 'number' },
          addedSugarG: { type: 'number' },
          pricePerServingCents: { type: 'number' },
        },
        required: ['name', 'calories'],
      },
      swap: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          calories: { type: 'number' },
          proteinG: { type: 'number' },
          addedSugarG: { type: 'number' },
          pricePerServingCents: { type: 'number' },
        },
        required: ['name', 'calories'],
      },
      servingsPerWeek: { type: 'number', description: 'Number of servings eaten per week (default 7)' },
    },
    required: ['current', 'swap'],
  },
  async execute(rawArgs) {
    const itemSchema = z.object({
      name: z.string(),
      calories: z.number().min(0),
      proteinG: z.number().min(0).default(0),
      addedSugarG: z.number().min(0).default(0),
      pricePerServingCents: z.number().nullable().optional(),
    })
    const args = z
      .object({
        current: itemSchema,
        swap: itemSchema,
        servingsPerWeek: z.number().positive().default(7),
      })
      .parse(rawArgs)

    const savings = computeSwapSavings({
      currentCaloriesPerServing: args.current.calories,
      swapCaloriesPerServing: args.swap.calories,
      currentAddedSugarPerServingG: args.current.addedSugarG,
      swapAddedSugarPerServingG: args.swap.addedSugarG,
      currentPricePerServingCents: args.current.pricePerServingCents,
      swapPricePerServingCents: args.swap.pricePerServingCents,
      servingsPerWeek: args.servingsPerWeek,
    })

    const currentDensity = proteinPer100Kcal({ calories: args.current.calories, proteinG: args.current.proteinG })
    const swapDensity = proteinPer100Kcal({ calories: args.swap.calories, proteinG: args.swap.proteinG })

    return {
      ok: true,
      current: { ...args.current, proteinPer100Kcal: currentDensity },
      swap: { ...args.swap, proteinPer100Kcal: swapDensity },
      servingsPerWeek: args.servingsPerWeek,
      ...savings,
      proteinGainPerWeekG: Math.round((args.swap.proteinG - args.current.proteinG) * args.servingsPerWeek * 10) / 10,
      estimatedMonthlySavingsFormatted:
        savings.estimatedMonthlySavingsCents !== null ? formatCents(savings.estimatedMonthlySavingsCents) : null,
    }
  },
}

const researchProductTool: RegisteredTool = {
  name: 'research_product',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Product name and brand to research' },
      upc: { type: 'string', description: 'Optional UPC barcode' },
      brand: { type: 'string', description: 'Optional brand name (improves OpenFoodFacts / image matching)' },
      includeImages: { type: 'boolean', description: 'Also resolve a real product image URL (default true)' },
    },
    required: ['query'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({ query: z.string().min(1), upc: z.string().optional(), brand: z.string().optional(), includeImages: z.boolean().default(true) })
      .parse(rawArgs)
    const catalog = (await searchCatalogTool.execute({ query: args.query, upc: args.upc, limit: 5 }, ctx)) as {
      ok: boolean
      count: number
      source: string
      products: unknown[]
    }
    const [web, offCandidates] = await Promise.all([
      searchWebTool.execute({ query: `${args.query} ${args.upc ?? ''} nutrition facts ingredients`.trim(), limit: 5 }, ctx),
      searchOpenFoodFactsCandidates({ name: args.query, brand: args.brand, limit: 6, timeoutMs: 9_000 }).catch(() => []),
    ])

    let suggestedImage: FoundProductImage | null = null
    if (args.includeImages && productImageAutofindEnabled()) {
      const bestOff = offCandidates.find((c) => c.imageUrl && c.matchScore >= 0.6)
      suggestedImage = bestOff?.imageUrl
        ? { imageUrl: bestOff.imageUrl, source: 'openfoodfacts_search', matchedTitle: bestOff.productName, score: bestOff.matchScore }
        : await findProductImage({
            name: args.query,
            brand: args.brand,
            upc: args.upc,
            searxngUrl: await resolveSearxngForImages(ctx),
            timeoutMs: 15_000,
          })
    }

    const webHits =
      web && typeof web === 'object' && Array.isArray((web as { hits?: unknown[] }).hits)
        ? (web as { hits: Array<{ url?: string | null; thumbnailUrl?: string | null; imageUrl?: string | null }> }).hits
        : []
    const webResults =
      web && typeof web === 'object' && Array.isArray((web as { results?: unknown[] }).results)
        ? (web as { results: Array<{ url?: string | null; thumbnailUrl?: string | null; imageUrl?: string | null }> }).results
        : []

    recordAllowedUrls(ctx, [
      suggestedImage?.imageUrl,
      ...offCandidates.map((c) => c.imageUrl),
      ...collectProductUrls(catalog.products),
      ...webHits.flatMap((h) => [h?.url, h?.thumbnailUrl, h?.imageUrl]),
      ...webResults.flatMap((r) => [r?.url, r?.thumbnailUrl, r?.imageUrl]),
    ])

    return {
      ok: true,
      catalogMatches: catalog.products,
      catalogSource: catalog.source,
      openFoodFactsCandidates: offCandidates.slice(0, 6),
      suggestedImageUrl: suggestedImage?.imageUrl ?? null,
      suggestedImageSource: suggestedImage?.source ?? null,
      webResearch: web,
      hint: 'Pass suggestedImageUrl (or a candidate imageUrl / extract_page imageUrl) as imageUrl to save_product_card.',
    }
  },
}

const logFoodTool: RegisteredTool = {
  name: 'log_food',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      eatenTime: { type: 'string', description: 'Approximate local time eaten, e.g. "10:00", "1:30 PM"' },
      loggedAt: { type: 'string', description: 'Optional ISO-8601 timestamp when eaten' },
      forceDuplicate: { type: 'boolean', description: 'Set true ONLY after user confirms they ate a similar item again today' },
      mealSlot: { type: 'string', enum: ['breakfast', 'lunch', 'dinner', 'snack', 'drink'] },
      logDate: { type: 'string', description: 'YYYY-MM-DD (defaults to today)' },
      memberId: { type: 'string' },
      memberName: {
        type: 'string',
        description: 'Optional household member display name (case-insensitive) to log this food for',
      },
      productId: { type: 'string' },
      servings: { type: 'number' },
      grams: { type: 'number' },
      calories: { type: 'number' },
      proteinG: { type: 'number' },
      carbsG: { type: 'number' },
      fatG: { type: 'number' },
      fiberG: { type: 'number' },
      addedSugarG: { type: 'number' },
      sodiumMg: { type: 'number' },
      rawInputText: { type: 'string' },
      captureMethod: { type: 'string', enum: ['manual', 'db_search', 'barcode', 'photo', 'voice', 'planned_meal', 'routine'] },
      enrichmentStatus: { type: 'string', enum: ['verified', 'queued', 'researching', 'needs_confirm', 'estimated'] },
      enrichmentNotes: { type: 'string' },
    },
    required: ['title', 'calories', 'proteinG', 'carbsG', 'fatG'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        title: z.string().min(1),
        eatenTime: z.string().max(64).optional(),
        loggedAt: z.string().max(64).optional(),
        forceDuplicate: z.boolean().default(false),
        mealSlot: z.enum(['breakfast', 'lunch', 'dinner', 'snack', 'drink']).optional(),
        logDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(() => todayIsoDate(ctx.timeZone)),
        memberId: z.string().optional(),
        memberName: z.string().optional(),
        productId: z.string().nullable().optional(),
        servings: z.number().positive().default(1),
        grams: z.number().positive().nullable().optional(),
        calories: z.number().min(0),
        proteinG: z.number().min(0),
        carbsG: z.number().min(0),
        fatG: z.number().min(0),
        fiberG: z.number().min(0).default(0),
        addedSugarG: z.number().min(0).default(0),
        sodiumMg: z.number().min(0).default(0),
        rawInputText: z.string().nullable().optional(),
        captureMethod: z.enum(['manual', 'db_search', 'barcode', 'photo', 'voice', 'planned_meal', 'routine']).default('manual'),
        enrichmentStatus: z.enum(['verified', 'queued', 'researching', 'needs_confirm', 'estimated']).default('verified'),
        enrichmentNotes: z.string().nullable().optional(),
      })
      .parse(rawArgs)

    const resolvedMember = await resolveFoodLogMemberId(ctx, {
      memberId: args.memberId,
      memberName: args.memberName,
    })
    if (!resolvedMember.ok) {
      return { ok: false, error: resolvedMember.error }
    }
    const effectiveMemberId = resolvedMember.memberId
    const effectiveHouseholdId = ctx.householdId ?? 'default-household'
    const effectiveLoggedAt = parseNaturalEatenTime(args.logDate, args.eatenTime, args.loggedAt, ctx.timeZone)
    const effectiveMealSlot = args.mealSlot ?? inferMealSlotFromDate(effectiveLoggedAt, ctx.timeZone)

    // If caller passed a multi-item meal/compound capture without a specific productId, delegate cleanly to log_meal_capture
    const compoundCandidateText = (args.rawInputText ?? args.title).trim()
    const hasCompoundSignal =
      !args.productId &&
      (/[+,;]/.test(compoundCandidateText) ||
        /\bon\s+(?:one|two|three|four|\d+)\s+(?:slices?|pieces?)/i.test(compoundCandidateText) ||
        /\b(?:with|and)\s+(?:a|an|one|two|three|\d+)\s+(?:cans?|bottles?|glasses?|cups?|slices?|pieces?|tbsp|tablespoons?|tsp|teaspoons?|eggs?)/i.test(
          compoundCandidateText,
        ))
    if (hasCompoundSignal) {
      const plan = heuristicDecomposeCapture(compoundCandidateText)
      const isMultiItem =
        plan.classification === 'compound_multi_entry' ||
        plan.entries.length > 1 ||
        (plan.entries[0]?.entryKind === 'meal' && plan.entries[0].components.length > 1)
      if (isMultiItem) {
        const delegated = await executeLogMealCapture(
          {
            rawInputText: compoundCandidateText,
            eatenTime: args.eatenTime,
            loggedAt: args.loggedAt,
            forceDuplicate: args.forceDuplicate,
            mealSlot: effectiveMealSlot,
            logDate: args.logDate,
            memberId: effectiveMemberId,
            captureMethod: args.captureMethod,
            asyncResearch: true,
          },
          ctx,
          { enqueueSolidify: ctx.enqueueSolidify },
        )
        return {
          ...delegated,
          delegatedTo: 'log_meal_capture',
          loggedItem: delegated.primaryLog,
        }
      }
    }

    if (!args.forceDuplicate) {
      const dupes = await findPossibleDuplicateFoodLogs(ctx, {
        householdId: effectiveHouseholdId,
        memberId: effectiveMemberId,
        logDate: args.logDate,
        title: args.title,
        rawInputText: args.rawInputText,
        productId: args.productId,
        targetTime: effectiveLoggedAt,
      })
      if (dupes.length > 0) {
        const first = dupes[0]!
        return {
          ok: false,
          possibleDuplicate: true,
          existingMatches: dupes,
          message: `Similar food "${first.title}" (${first.calories} kcal) is already logged around ${first.clockTime || first.logDate}. Ask the user if they ate it again (retry with forceDuplicate: true) or meant the existing entry (${first.url}).`,
        }
      }
    }

    const saved = await ctx.dbRuntime.runSafe<StoredFoodLogRecord>(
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
            mealSlot: effectiveMealSlot,
            entryKind: isUuid(args.productId) ? 'product' : 'quick_manual',
            productId: isUuid(args.productId) ? args.productId : null,
            title: args.title,
            rawInputText: args.rawInputText ?? null,
            captureMethod: args.captureMethod,
            enrichmentStatus: args.enrichmentStatus,
            enrichmentNotes: args.enrichmentNotes ?? null,
            servings: args.servings,
            grams: args.grams ?? null,
            calories: Math.round(args.calories),
            proteinG: Math.round(args.proteinG * 10) / 10,
            carbsG: Math.round(args.carbsG * 10) / 10,
            fatG: Math.round(args.fatG * 10) / 10,
            fiberG: Math.round(args.fiberG * 10) / 10,
            addedSugarG: Math.round(args.addedSugarG * 10) / 10,
            sodiumMg: Math.round(args.sodiumMg),
            loggedAt: effectiveLoggedAt,
            updatedAt: new Date(),
          })
          .returning()
        if (!row) throw new Error('Insert food_logs returned empty')
        const record: StoredFoodLogRecord = { ...row, calibrationJson: row.calibrationJson ?? null }
        ctx.dbRuntime.memory.foodLogs.set(record.id, record)
        return record
      },
      () => {
        const id = randomUUID()
        const now = new Date()
        const record: StoredFoodLogRecord = {
          id,
          householdId: effectiveHouseholdId,
          memberId: effectiveMemberId,
          logDate: args.logDate,
          mealSlot: effectiveMealSlot,
          productId: args.productId ?? null,
          recipeId: null,
          title: args.title,
          rawInputText: args.rawInputText ?? null,
          photoUrl: null,
          captureMethod: args.captureMethod,
          enrichmentStatus: args.enrichmentStatus,
          enrichmentNotes: args.enrichmentNotes ?? null,
          calibrationJson: null,
          servings: args.servings,
          grams: args.grams ?? null,
          calories: Math.round(args.calories),
          proteinG: Math.round(args.proteinG * 10) / 10,
          carbsG: Math.round(args.carbsG * 10) / 10,
          fatG: Math.round(args.fatG * 10) / 10,
          fiberG: Math.round(args.fiberG * 10) / 10,
          addedSugarG: Math.round(args.addedSugarG * 10) / 10,
          sodiumMg: Math.round(args.sodiumMg),
          loggedAt: effectiveLoggedAt,
          updatedAt: now,
        }
        ctx.dbRuntime.memory.foodLogs.set(id, record)
        return record
      },
    )

    const summary: LoggedItemSummary = {
      id: saved.id,
      title: saved.title,
      logDate: saved.logDate,
      mealSlot: saved.mealSlot,
      servings: saved.servings,
      grams: saved.grams,
      calories: saved.calories,
      proteinG: saved.proteinG,
      carbsG: saved.carbsG,
      fatG: saved.fatG,
      fiberG: saved.fiberG,
      addedSugarG: saved.addedSugarG,
      sodiumMg: saved.sodiumMg,
      enrichmentStatus: saved.enrichmentStatus,
      productId: saved.productId,
    }
    ctx.collectedLoggedItems.push(summary)
    return {
      ok: true,
      loggedItem: summary,
      clockTime: formatClock12hInTimeZone(saved.loggedAt, ctx.timeZone),
      url: `/log?date=${encodeURIComponent(saved.logDate)}&focus=${encodeURIComponent(saved.id)}`,
    }
  },
}

const solidifyLogItemTool: RegisteredTool = {
  name: 'solidify_log_item',
  parameters: {
    type: 'object',
    properties: {
      logId: { type: 'string' },
      productId: { type: 'string' },
      title: { type: 'string' },
      servings: { type: 'number' },
      grams: { type: 'number' },
      calories: { type: 'number' },
      proteinG: { type: 'number' },
      carbsG: { type: 'number' },
      fatG: { type: 'number' },
      fiberG: { type: 'number' },
      addedSugarG: { type: 'number' },
      sodiumMg: { type: 'number' },
      enrichmentStatus: { type: 'string', enum: ['verified', 'needs_confirm'] },
      enrichmentNotes: { type: 'string' },
    },
    required: ['logId', 'calories', 'proteinG', 'carbsG', 'fatG', 'enrichmentStatus'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        logId: z.string().min(1),
        productId: z.string().nullable().optional(),
        title: z.string().optional(),
        servings: z.number().positive().optional(),
        grams: z.number().positive().nullable().optional(),
        calories: z.number().min(0),
        proteinG: z.number().min(0),
        carbsG: z.number().min(0),
        fatG: z.number().min(0),
        fiberG: z.number().min(0).default(0),
        addedSugarG: z.number().min(0).default(0),
        sodiumMg: z.number().min(0).default(0),
        enrichmentStatus: z.enum(['verified', 'needs_confirm']),
        enrichmentNotes: z.string().nullable().optional(),
      })
      .parse(rawArgs)

    const updated = await ctx.dbRuntime.runSafe<StoredFoodLogRecord | null>(
      async (db) => {
        if (!isUuid(args.logId)) return null
        const [row] = await db
          .update(foodLogs)
          .set({
            ...(args.productId !== undefined ? { productId: isUuid(args.productId) ? args.productId : null } : {}),
            ...(args.title ? { title: args.title } : {}),
            ...(args.servings !== undefined ? { servings: args.servings } : {}),
            ...(args.grams !== undefined ? { grams: args.grams } : {}),
            calories: Math.round(args.calories),
            proteinG: Math.round(args.proteinG * 10) / 10,
            carbsG: Math.round(args.carbsG * 10) / 10,
            fatG: Math.round(args.fatG * 10) / 10,
            fiberG: Math.round(args.fiberG * 10) / 10,
            addedSugarG: Math.round(args.addedSugarG * 10) / 10,
            sodiumMg: Math.round(args.sodiumMg),
            enrichmentStatus: args.enrichmentStatus,
            enrichmentNotes: args.enrichmentNotes ?? null,
            updatedAt: new Date(),
          })
          .where(eq(foodLogs.id, args.logId))
          .returning()
        if (!row) return null
        const rec: StoredFoodLogRecord = { ...row, calibrationJson: row.calibrationJson ?? null }
        ctx.dbRuntime.memory.foodLogs.set(rec.id, rec)
        return rec
      },
      () => {
        const existing = ctx.dbRuntime.memory.foodLogs.get(args.logId)
        if (!existing) return null
        const next: StoredFoodLogRecord = {
          ...existing,
          productId: args.productId !== undefined ? args.productId : existing.productId,
          title: args.title ?? existing.title,
          servings: args.servings ?? existing.servings,
          grams: args.grams !== undefined ? args.grams : existing.grams,
          calories: Math.round(args.calories),
          proteinG: Math.round(args.proteinG * 10) / 10,
          carbsG: Math.round(args.carbsG * 10) / 10,
          fatG: Math.round(args.fatG * 10) / 10,
          fiberG: Math.round(args.fiberG * 10) / 10,
          addedSugarG: Math.round(args.addedSugarG * 10) / 10,
          sodiumMg: Math.round(args.sodiumMg),
          enrichmentStatus: args.enrichmentStatus,
          enrichmentNotes: args.enrichmentNotes ?? existing.enrichmentNotes,
          updatedAt: new Date(),
        }
        ctx.dbRuntime.memory.foodLogs.set(args.logId, next)
        return next
      },
    )

    if (!updated) {
      return { ok: false, error: `Food log ${args.logId} not found` }
    }

    const summary: LoggedItemSummary = {
      id: updated.id,
      title: updated.title,
      logDate: updated.logDate,
      mealSlot: updated.mealSlot,
      servings: updated.servings,
      grams: updated.grams,
      calories: updated.calories,
      proteinG: updated.proteinG,
      carbsG: updated.carbsG,
      fatG: updated.fatG,
      fiberG: updated.fiberG,
      addedSugarG: updated.addedSugarG,
      sodiumMg: updated.sodiumMg,
      enrichmentStatus: updated.enrichmentStatus,
      productId: updated.productId,
    }
    ctx.collectedLoggedItems.push(summary)
    return { ok: true, log: summary }
  },
}

const medicalRagTool: RegisteredTool = {
  name: 'medical_rag',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Clinical nutrition or dietary habit question' },
      topic: { type: 'string', description: 'Optional topic filter (satiety, calorie-leaks, habits, clinical, family)' },
      limit: { type: 'number', description: 'Max evidence cards (default 3)' },
    },
    required: ['query'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        query: z.string().min(1),
        topic: z.string().optional(),
        limit: z.number().int().min(1).max(10).default(3),
      })
      .parse(rawArgs)

    const dbDocs = await ctx.dbRuntime.runSafe(
      async (db) => {
        const rows = await db.select().from(nutritionKnowledgeDocs)
        return rows.map((r) => ({
          id: r.id,
          title: r.title,
          topic: r.topic,
          citation: r.citation,
          summary: r.summary,
          tags: r.tags ?? [],
          bodyMarkdown: r.bodyMarkdown,
        }))
      },
      () => [],
    )

    const mergedMap = new Map<string, (typeof SEED_NUTRITION_KB)[number]>()
    for (const seed of SEED_NUTRITION_KB) mergedMap.set(seed.id, seed)
    for (const row of dbDocs) mergedMap.set(row.id, row)

    const tokens = args.query
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2)

    const scored = [...mergedMap.values()]
      .filter((doc) => !args.topic || doc.topic.toLowerCase() === args.topic.toLowerCase())
      .map((doc) => {
        const hay = `${doc.title} ${doc.topic} ${doc.summary} ${doc.tags.join(' ')} ${doc.bodyMarkdown}`.toLowerCase()
        let score = 0
        for (const tok of tokens) {
          if (doc.title.toLowerCase().includes(tok)) score += 4
          if (doc.tags.some((t) => t.toLowerCase().includes(tok))) score += 3
          if (hay.includes(tok)) score += 1
        }
        return { doc, score }
      })
      .sort((a, b) => b.score - a.score)

    const top = scored.slice(0, args.limit).map((s) => s.doc)
    return { ok: true, count: top.length, evidence: top }
  },
}

const pantryLookupTool: RegisteredTool = {
  name: 'pantry_lookup',
  parameters: {
    type: 'object',
    properties: {
      location: { type: 'string', description: 'Optional storage location ID or name (e.g. fridge, freezer, pantry, counter, outdoor_fridge)' },
      query: { type: 'string' },
      expiringWithinDays: { type: 'number' },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        location: z.string().trim().min(1).max(60).optional(),
        query: z.string().optional(),
        expiringWithinDays: z.number().positive().optional(),
      })
      .parse(rawArgs ?? {})

    const householdPantry = await ctx.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(ctx.householdId)) return { pantryEnabled: false, pantryLocations: null }
        const [hh] = await db
          .select({
            pantryEnabled: households.pantryEnabled,
            pantryLocations: households.pantryLocations,
          })
          .from(households)
          .where(eq(households.id, ctx.householdId))
          .limit(1)
        return {
          pantryEnabled: Boolean(hh?.pantryEnabled),
          pantryLocations: hh?.pantryLocations ?? null,
        }
      },
      () => ({
        pantryEnabled: Boolean(
          ctx.householdId && ctx.dbRuntime.memory.householdPantryEnabled.get(ctx.householdId),
        ),
        pantryLocations: ctx.householdId
          ? (ctx.dbRuntime.memory.householdPantryLocations.get(ctx.householdId) ?? null)
          : null,
      }),
    )

    if (!householdPantry.pantryEnabled) {
      return {
        ok: true,
        pantryEnabled: false,
        count: 0,
        items: [],
        note: 'Digital Pantry is disabled for this household in Family & Kitchen Settings.',
      }
    }

    const resolvedLocations = resolveHouseholdPantryLocations(householdPantry.pantryLocations)

    const rows = await ctx.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(ctx.householdId)) return []
        const list = await db
          .select()
          .from(pantryItems)
          .where(eq(pantryItems.householdId, ctx.householdId))
        return list.map((i) => ({
          id: i.id,
          name: i.name,
          location: i.location,
          stockRole: i.stockRole,
          quantityText: i.quantityText,
          percentRemaining: i.percentRemaining,
          expiresAt: i.expiresAt,
          autoRestock: i.autoRestock,
        }))
      },
      () =>
        ctx.dbRuntime.memory.pantryItems.filter(
          (i) => !ctx.householdId || i.householdId === ctx.householdId,
        ),
    )

    const cutoffMs = args.expiringWithinDays ? Date.now() + args.expiringWithinDays * 86_400_000 : null
    const needle = args.query?.toLowerCase().trim()

    const locationNeedle = args.location?.toLowerCase().trim()
    const normalizedNeedle = locationNeedle
      ? locationNeedle.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
      : ''
    const matchedLocationIds = new Set<string>()
    if (locationNeedle) {
      for (const loc of resolvedLocations) {
        const idLower = loc.id.toLowerCase()
        const labelLower = loc.label.toLowerCase()
        const labelSlug = labelLower.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
        const kindLower = (loc.kind ?? '').toLowerCase()
        if (
          idLower === locationNeedle ||
          (normalizedNeedle && idLower === normalizedNeedle) ||
          labelLower === locationNeedle ||
          (normalizedNeedle && labelSlug === normalizedNeedle) ||
          (kindLower && (kindLower === locationNeedle || (normalizedNeedle && kindLower === normalizedNeedle)))
        ) {
          matchedLocationIds.add(idLower)
        }
      }
    }

    const filtered = rows
      .filter((item) => {
        if (locationNeedle) {
          const itemLoc = item.location.toLowerCase()
          if (
            itemLoc !== locationNeedle &&
            (!normalizedNeedle || itemLoc !== normalizedNeedle) &&
            !matchedLocationIds.has(itemLoc)
          ) {
            return false
          }
        }
        if (needle && !item.name.toLowerCase().includes(needle)) return false
        if (cutoffMs !== null && (!item.expiresAt || item.expiresAt.getTime() > cutoffMs)) return false
        return true
      })
      .sort((a, b) => {
        const ta = a.expiresAt ? a.expiresAt.getTime() : Number.MAX_SAFE_INTEGER
        const tb = b.expiresAt ? b.expiresAt.getTime() : Number.MAX_SAFE_INTEGER
        return ta - tb
      })

    return { ok: true, pantryEnabled: true, count: filtered.length, items: filtered }
  },
}

const recipeSearchTool: RegisteredTool = {
  name: 'recipe_search',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      effortLevel: { type: 'string', enum: ['quick_15', 'weeknight_30', 'batch_prep', 'weekend'] },
      equipment: { type: 'string' },
      maxCalories: { type: 'number' },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        query: z.string().optional(),
        effortLevel: z.enum(['quick_15', 'weeknight_30', 'batch_prep', 'weekend']).optional(),
        equipment: z.string().optional(),
        maxCalories: z.number().positive().optional(),
      })
      .parse(rawArgs ?? {})

    const rows = await ctx.dbRuntime.runSafe(
      async (db) => {
        // Strict multi-tenant filter: NEVER dump other households' private recipes!
        const scopeCondition = isUuid(ctx.householdId)
          ? and(isNull(recipes.archivedAt), or(eq(recipes.scope, 'global'), eq(recipes.householdId, ctx.householdId)))
          : and(isNull(recipes.archivedAt), eq(recipes.scope, 'global'))
        const list = await db
          .select()
          .from(recipes)
          .where(scopeCondition)
          .orderBy(desc(recipes.updatedAt))
          .limit(100)
        return list.map((r) => ({
          id: r.id,
          scope: r.scope,
          title: r.title,
          servings: r.servings,
          prepMinutes: r.prepMinutes,
          cookMinutes: r.cookMinutes,
          effortLevel: r.effortLevel,
          equipmentTags: r.equipmentTags ?? [],
          kidFriendlyScore: r.kidFriendlyScore,
          caloriesPerServing: r.caloriesPerServing,
          proteinPerServingG: r.proteinPerServingG,
          carbsPerServingG: r.carbsPerServingG,
          fatPerServingG: r.fatPerServingG,
          fiberPerServingG: r.fiberPerServingG,
          // Only expose private memberTweaksJson for recipes owned by this household
          memberTweaksJson: r.householdId && r.householdId === ctx.householdId ? (r.memberTweaksJson ?? {}) : {},
        }))
      },
      () =>
        ctx.dbRuntime.memory.recipes
          .filter((r) => {
            const isGlobal = r.scope === 'global' || r.householdId === null
            if (ctx.householdId) {
              return isGlobal || r.householdId === ctx.householdId
            }
            return isGlobal
          })
          .map((r) => ({
            id: r.id,
            scope: r.scope ?? (r.householdId ? 'household' : 'global'),
            title: r.title,
            servings: r.servings,
            prepMinutes: r.prepMinutes,
            cookMinutes: r.cookMinutes,
            effortLevel: r.effortLevel,
            equipmentTags: r.equipmentTags ?? [],
            kidFriendlyScore: r.kidFriendlyScore,
            caloriesPerServing: r.caloriesPerServing,
            proteinPerServingG: r.proteinPerServingG,
            carbsPerServingG: r.carbsPerServingG,
            fatPerServingG: r.fatPerServingG,
            fiberPerServingG: r.fiberPerServingG,
            memberTweaksJson: r.householdId && r.householdId === ctx.householdId ? (r.memberTweaksJson ?? {}) : {},
          })),
    )

    const needle = args.query?.toLowerCase().trim()
    const equip = args.equipment?.toLowerCase().trim()
    const filtered = rows.filter((r) => {
      if (needle && !r.title.toLowerCase().includes(needle)) return false
      if (args.effortLevel && r.effortLevel !== args.effortLevel) return false
      if (equip && !r.equipmentTags.some((t) => t.toLowerCase().includes(equip))) return false
      if (args.maxCalories !== undefined && r.caloriesPerServing > args.maxCalories) return false
      return true
    })

    return { ok: true, count: filtered.length, recipes: filtered }
  },
}

const importRecipeUrlTool: RegisteredTool = {
  name: 'import_recipe_url',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Public recipe URL containing schema.org/Recipe JSON-LD' },
    },
    required: ['url'],
  },
  async execute(rawArgs, ctx) {
    const args = z.object({ url: z.string().url() }).parse(rawArgs)
    if (!isUrlAllowedInTurn(args.url, ctx)) {
      return {
        ok: false,
        url: args.url,
        blocked: true,
        error:
          'Blocked URL: import_recipe_url can only fetch URLs explicitly present in the user message or returned by a search tool in this turn.',
      }
    }
    const extracted = (await extractPageTool.execute({ url: args.url }, ctx)) as {
      ok: boolean
      blocked?: boolean
      error?: string
      recipe?: ReturnType<typeof extractRecipeFromJsonLd>
    }
    if (!extracted.ok) return extracted
    if (!extracted.recipe) {
      return { ok: false, error: 'No schema.org/Recipe JSON-LD found on page' }
    }

    const r = extracted.recipe
    const servings = parseFirstNumber(r.servings) || 4
    const prepMinutes = parseIsoDurationMinutes(r.prepTime)
    const cookMinutes = parseIsoDurationMinutes(r.cookTime)
    const totalMins = (prepMinutes ?? 0) + (cookMinutes ?? 0)
    const effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend' =
      totalMins > 0 && totalMins <= 15 ? 'quick_15' : totalMins <= 35 ? 'weeknight_30' : 'weekend'

    const ingredientsJson = r.ingredients.map((line) => ({ name: line, amount: 'as listed' }))
    const caloriesPerServing = parseFirstNumber(r.nutrition?.calories)
    const proteinPerServingG = parseFirstNumber(r.nutrition?.proteinContent)
    const carbsPerServingG = parseFirstNumber(r.nutrition?.carbohydrateContent)
    const fatPerServingG = parseFirstNumber(r.nutrition?.fatContent)
    const fiberPerServingG = parseFirstNumber(r.nutrition?.fiberContent)

    const saved = await ctx.dbRuntime.runSafe<Record<string, unknown> | null>(
      async (db) => {
        const [row] = await db
          .insert(recipes)
          .values({
            householdId: isUuid(ctx.householdId) ? ctx.householdId : null,
            title: r.title,
            sourceUrl: args.url,
            imageUrl: r.imageUrl ?? null,
            servings,
            prepMinutes,
            cookMinutes,
            effortLevel,
            ingredientsJson,
            stepsJson: r.instructions,
            caloriesPerServing,
            proteinPerServingG,
            carbsPerServingG,
            fatPerServingG,
            fiberPerServingG,
          })
          .returning()
        return row ?? null
      },
      () => {
        const entry = {
          id: randomUUID() as string,
          householdId: ctx.householdId ?? null,
          title: r.title,
          sourceUrl: args.url,
          servings,
          prepMinutes,
          cookMinutes,
          effortLevel,
          equipmentTags: [],
          kidFriendlyScore: null,
          ingredientsJson,
          stepsJson: r.instructions,
          memberTweaksJson: {},
          caloriesPerServing,
          proteinPerServingG,
          carbsPerServingG,
          fatPerServingG,
          fiberPerServingG,
        }
        ctx.dbRuntime.memory.recipes.push(entry)
        return entry
      },
    )

    return {
      ok: true,
      recipe: saved,
      untrustedWebData: true,
      untrustedSummary: wrapUntrustedWebText(
        [r.title, ...r.ingredients, ...r.instructions].filter(Boolean).join('\n'),
        args.url,
      ),
    }
  },
}

function deriveMondayIsoDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1))
  const day = dt.getUTCDay()
  const diff = day === 0 ? -6 : 1 - day
  dt.setUTCDate(dt.getUTCDate() + diff)
  return dt.toISOString().slice(0, 10)
}

const saveMealPlanTool: RegisteredTool = {
  name: 'save_meal_plan',
  parameters: {
    type: 'object',
    properties: {
      entries: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            planDate: { type: 'string', description: 'YYYY-MM-DD' },
            mealSlot: { type: 'string', enum: ['breakfast', 'lunch', 'dinner', 'snack'] },
            title: { type: 'string' },
            recipeId: { type: 'string' },
            servings: { type: 'number', description: 'Optional servings count for this planned meal' },
            memberPortionsJson: { type: 'object' },
            memberTweaksJson: {
              type: 'object',
              description:
                'Optional per-member modular plating tweaks keyed by memberId or member displayName (e.g. {"Bill": {"portionMultiplier": 1, "platingNote": "Cauliflower rice base, 35g total carbs", "carbSwap": "cauliflower rice instead of jasmine rice", "targetCarbsG": 35}})',
              additionalProperties: {
                type: 'object',
                properties: {
                  portionMultiplier: { type: 'number' },
                  platingNote: { type: 'string' },
                  carbSwap: { type: 'string' },
                  targetCarbsG: { type: 'number' },
                },
              },
            },
            notes: { type: 'string' },
            items: {
              type: 'array',
              description: 'Optional custom/ad-hoc needed ingredients or items for this meal',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  quantity: { type: 'number' },
                  unit: { type: 'string' },
                  category: { type: 'string' },
                  productId: { type: 'string' },
                  notes: { type: 'string' },
                },
                required: ['name'],
              },
            },
          },
          required: ['planDate', 'mealSlot', 'title'],
        },
      },
    },
    required: ['entries'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        entries: z.array(
          z.object({
            planDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            mealSlot: z.enum(['breakfast', 'lunch', 'dinner', 'snack']),
            title: z.string().min(1),
            recipeId: z.string().nullable().optional(),
            servings: z.number().positive().max(100).nullable().optional(),
            memberPortionsJson: z.record(z.string(), z.number()).default({}),
            memberTweaksJson: z.record(z.string(), MealPlanMemberTweakSchema).optional(),
            notes: z.string().nullable().optional(),
            items: z
              .array(
                z.object({
                  name: z.string().trim().min(1).max(200),
                  quantity: z.number().positive().max(1000).default(1),
                  unit: z.string().trim().max(40).nullable().optional(),
                  category: z.string().trim().max(80).nullable().optional(),
                  productId: z.string().nullable().optional(),
                  notes: z.string().trim().max(300).nullable().optional(),
                }),
              )
              .max(40)
              .optional(),
          }),
        ),
      })
      .parse(rawArgs)

    const effectiveHouseholdId = ctx.householdId ?? 'default-household'

    // Build household member name -> id lookup so memberTweaksJson keys can be memberId OR displayName
    const memberRoster = await ctx.dbRuntime.runSafe<Array<{ id: string; displayName: string }>>(
      async (db) => {
        if (!isUuid(effectiveHouseholdId)) return []
        const rows = await db
          .select({ id: householdMembers.id, displayName: householdMembers.displayName })
          .from(householdMembers)
          .where(and(eq(householdMembers.householdId, effectiveHouseholdId), isNull(householdMembers.archivedAt)))
        return rows
      },
      () =>
        [...getAppWideMemoryStore(ctx.dbRuntime.memory).householdMembers.values()]
          .filter((m) => m.householdId === effectiveHouseholdId)
          .map((m) => ({ id: m.id, displayName: m.displayName })),
    )

    const memberIds = new Set(memberRoster.map((m) => m.id))
    const normalizeMemberTweaks = (
      rawTweaks?: Record<string, MealPlanMemberTweak>,
    ): Record<string, MealPlanMemberTweak> => {
      if (!rawTweaks) return {}
      const normalized: Record<string, MealPlanMemberTweak> = {}
      for (const [rawKey, tweak] of Object.entries(rawTweaks)) {
        const trimmed = rawKey.trim()
        if (!trimmed) continue
        let targetKey = trimmed
        if (!memberIds.has(trimmed)) {
          const lower = trimmed.toLowerCase()
          const matched =
            memberRoster.find((m) => m.displayName.trim().toLowerCase() === lower) ??
            memberRoster.find((m) => {
              const nameLower = m.displayName.trim().toLowerCase()
              const firstWord = nameLower.split(/\s+/)[0] ?? ''
              return firstWord === lower || nameLower.startsWith(lower)
            })
          if (matched) targetKey = matched.id
        }
        normalized[targetKey] = tweak
      }
      return normalized
    }

    const saved = await ctx.dbRuntime.runSafe<Array<Record<string, unknown>>>(
      async (db) => {
        if (!isUuid(effectiveHouseholdId)) throw new Error('NON_UUID_HOUSEHOLD')
        const rows: Array<Record<string, unknown>> = []
        for (const entry of args.entries) {
          const normalizedTweaks = normalizeMemberTweaks(entry.memberTweaksJson)
          const [row] = await db
            .insert(mealPlanEntries)
            .values({
              householdId: effectiveHouseholdId,
              planDate: entry.planDate,
              mealSlot: entry.mealSlot,
              recipeId: isUuid(entry.recipeId) ? entry.recipeId : null,
              title: entry.title,
              servings: entry.servings ?? null,
              memberPortionsJson: entry.memberPortionsJson,
              memberTweaksJson: normalizedTweaks,
              notes: entry.notes ?? null,
            })
            .returning()
          if (row) {
            const weekStartDate = deriveMondayIsoDate(entry.planDate)
            const insertedItems: Array<typeof mealPlanItems.$inferSelect> = []
            for (const item of entry.items ?? []) {
              const canonicalKey = normalizeCanonicalIngredientKey(item.name) || item.name.trim().toLowerCase()
              const category = item.category?.trim() || classifyGroceryAisle(item.name)
              const [savedItem] = await db
                .insert(mealPlanItems)
                .values({
                  householdId: effectiveHouseholdId,
                  mealPlanEntryId: row.id,
                  weekStartDate,
                  productId: isUuid(item.productId) ? item.productId : null,
                  name: item.name.trim(),
                  canonicalKey,
                  quantity: item.quantity,
                  unit: item.unit ?? null,
                  category,
                  notes: item.notes ?? null,
                })
                .returning()
              if (savedItem) insertedItems.push(savedItem)
            }
            rows.push({ ...row, items: insertedItems })
          }
        }
        return rows
      },
      () => {
        const now = new Date()
        const rows = args.entries.map((entry) => {
          const entryId = randomUUID() as string
          const weekStartDate = deriveMondayIsoDate(entry.planDate)
          const normalizedTweaks = normalizeMemberTweaks(entry.memberTweaksJson)
          ctx.dbRuntime.memory.mealPlanEntries.push({
            id: entryId,
            householdId: effectiveHouseholdId,
            planDate: entry.planDate,
            mealSlot: entry.mealSlot,
            recipeId: entry.recipeId ?? null,
            title: entry.title,
            servings: entry.servings ?? null,
            memberPortionsJson: entry.memberPortionsJson,
            memberTweaksJson: normalizedTweaks,
            notes: entry.notes ?? null,
          })
          const insertedItems = (entry.items ?? []).map((item) => {
            const canonicalKey = normalizeCanonicalIngredientKey(item.name) || item.name.trim().toLowerCase()
            const category = item.category?.trim() || classifyGroceryAisle(item.name)
            const rec = {
              id: randomUUID() as string,
              householdId: effectiveHouseholdId,
              mealPlanEntryId: entryId,
              weekStartDate,
              productId: item.productId ?? null,
              name: item.name.trim(),
              canonicalKey,
              quantity: item.quantity,
              unit: item.unit ?? null,
              category,
              notes: item.notes ?? null,
              createdAt: now,
            }
            ctx.dbRuntime.memory.mealPlanItems.push(rec)
            return rec
          })
          return {
            id: entryId,
            householdId: effectiveHouseholdId,
            planDate: entry.planDate,
            mealSlot: entry.mealSlot,
            recipeId: entry.recipeId ?? null,
            title: entry.title,
            servings: entry.servings ?? null,
            memberPortionsJson: entry.memberPortionsJson,
            memberTweaksJson: normalizedTweaks,
            notes: entry.notes ?? null,
            items: insertedItems,
          }
        })
        return rows
      },
    )

    return { ok: true, count: saved.length, entries: saved, url: '/meals' }
  },
}

const getDinnerwareProfilesTool: RegisteredTool = {
  name: 'get_dinnerware_profiles',
  parameters: {
    type: 'object',
    properties: {},
  },
  async execute(_rawArgs, ctx) {
    const targetHouseholdId = ctx.householdId
    const defaults = [
      { id: 'default-dinner', name: 'Standard Dinner Plate (10.5 in)', kind: 'dinner_plate' as const, diameterCm: 26.7 },
      { id: 'default-bowl', name: 'Everyday Bowl (6 in)', kind: 'bowl' as const, diameterCm: 15.2, depthCm: 6.5, capacityMl: 550 },
    ]

    const profiles = await ctx.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(targetHouseholdId)) return defaults
        const [hh] = await db.select().from(households).where(eq(households.id, targetHouseholdId)).limit(1)
        return hh?.dinnerwareProfiles?.length ? hh.dinnerwareProfiles : defaults
      },
      () => defaults,
    )

    return {
      ok: true,
      dinnerwareProfiles: profiles,
      knownScaleReferencesCm: KNOWN_REFERENCE_CM,
    }
  },
}

const runDecisionJudgeTool: RegisteredTool = {
  name: 'run_decision_judge',
  parameters: {
    type: 'object',
    properties: {
      stateText: { type: 'string', description: 'Context text for System-1 decision evaluation' },
      imageBase64: { type: 'string', description: 'Optional base64 image' },
      providerId: { type: 'string', description: 'Optional decision provider override (typesafe-jev or openai-decisions)' },
      model: { type: 'string' },
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            kind: { type: 'string', enum: ['choice', 'score', 'noul', 'box'] },
            prompt: { type: 'string' },
            options: { type: 'array', items: { type: 'string' } },
            min: { type: 'number' },
            max: { type: 'number' },
          },
          required: ['id', 'kind', 'prompt'],
        },
      },
    },
    required: ['stateText', 'questions'],
  },
  async execute(rawArgs, ctx) {
    const questionSchema = z.discriminatedUnion('kind', [
      z.object({ id: z.string(), kind: z.literal('choice'), prompt: z.string(), options: z.array(z.string()).min(2) }),
      z.object({ id: z.string(), kind: z.literal('score'), prompt: z.string(), min: z.number().optional(), max: z.number().optional() }),
      z.object({ id: z.string(), kind: z.literal('noul'), prompt: z.string() }),
      z.object({ id: z.string(), kind: z.literal('box'), prompt: z.string() }),
    ])
    const args = z
      .object({
        stateText: z.string().min(1),
        imageBase64: z.string().optional(),
        providerId: z.string().optional(),
        model: z.string().optional(),
        questions: z.array(questionSchema).min(1),
      })
      .parse(rawArgs)

    const resolved = await ctx.providers.resolveDecisionProvider(
      args.providerId ?? ctx.decisionProviderId,
      args.model ?? ctx.decisionModelId,
      ctx.scope ?? 'site',
    )
    if (!resolved.ok) {
      return { ok: false, unconfigured: true, error: resolved.error }
    }

    const startedAt = Date.now()
    const res = await runDecisionQuery({
      api: resolved.api,
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      customHeaders: resolved.customHeaders,
      model: resolved.model,
      state: { text: args.stateText, ...(args.imageBase64 ? { imageBase64: args.imageBase64 } : {}) },
      questions: args.questions as DecisionQuestion[],
    })

    ctx.trace.push({
      kind: 'decision',
      id: randomUUID(),
      at: startedAt,
      provider: resolved.providerId,
      model: res.model,
      questions: args.questions.length,
      summary: res.ok ? `Answered ${Object.keys(res.answers).length} decision primitives` : `Decision error: ${res.error ?? 'unknown'}`,
      finishedAt: Date.now(),
    })

    return res
  },
}

const runDecisionBoxTool: RegisteredTool = {
  name: 'run_decision_box',
  parameters: {
    type: 'object',
    properties: {
      imageBase64: { type: 'string', description: 'Base64-encoded meal image' },
      prompts: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            prompt: { type: 'string' },
          },
          required: ['id', 'prompt'],
        },
      },
      providerId: { type: 'string' },
      model: { type: 'string' },
    },
    required: ['imageBase64', 'prompts'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        imageBase64: z.string().min(1),
        prompts: z.array(z.object({ id: z.string(), prompt: z.string() })).min(1),
        providerId: z.string().optional(),
        model: z.string().optional(),
      })
      .parse(rawArgs)

    return await runDecisionJudgeTool.execute(
      {
        stateText: 'Locate normalized bounding boxes [xMin, yMin, xMax, yMax] for scale references and food portions.',
        imageBase64: args.imageBase64,
        providerId: args.providerId,
        model: args.model,
        questions: args.prompts.map((p) => ({ id: p.id, kind: 'box' as const, prompt: p.prompt })),
      },
      ctx,
    )
  },
}

const SCOUT_NON_FOOD_RE =
  /\b(remodel\w*|plumb\w*|plump\w*|hvac|roofing|electri\w*|construct\w*|contractor|landscap\w*|auto(?:motive|body)?|motors|tire|muffler|collision|car\s*wash|towing|mechanic|repair|realty|real\s*estate|insurance|attorney|dental|clinic|hospital|salon|barber|tattoo|laundromat|dry\s*clean\w*|self\s*storage|u-?haul|bank|credit\s*union|church|school|funeral|hotel|motel|vape|smoke\s*shop|tobacco|dispensary|pawn|gun\s*shop|lumber|sign\s*shop|printing|kennel|mattress|furniture|appliance|gasoline|gas\s*station|fuel\s*center|food\s*court|photo\s*center|pharmacy|optical|demonstration\s*service|flea\s*market|feed\s*(?:&|and)\s*supply|tractor\s*supply|ciderworks|brewery|winery|shopping\s*center|growers\s*association|product\s*company|t-?shirts|gem\s*&\s*float|world\s*of\s*healing|livestock\s*exchange)\b/i

function inferScoutStoreCapabilities(name: string, role: ScoutDiscoveredStore['storeRole']): {
  chainSlug: string
  supportsPickup: boolean
  supportsDelivery: boolean
} {
  const lower = name.toLowerCase()
  const pickupChains = ['walmart', "martin's", 'martin’s', 'martins', 'aldi', 'food lion', 'wegmans', 'kroger', 'giant', 'weis', 'target', "sam's club", "bj's", 'publix', 'safeway', 'harris teeter', 'whole foods', 'sprouts']
  const deliveryChains = [...pickupChains, 'costco', 'lidl']
  return {
    chainSlug: slugify(name),
    supportsPickup: pickupChains.some((c) => lower.includes(c)) || role === 'delivery',
    supportsDelivery: deliveryChains.some((c) => lower.includes(c)) || role === 'delivery',
  }
}

async function queryArcgisPois(params: {
  category?: string
  singleLine?: string
  center: { lat: number; lng: number }
  bb: { south: number; west: number; north: number; east: number }
  maxLocations?: number
}): Promise<Array<{ name: string; address: string | null; zipCode: string | null; type: string; lat: number; lng: number }>> {
  const u = new URL('https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates')
  u.searchParams.set('f', 'json')
  if (params.category) u.searchParams.set('category', params.category)
  if (params.singleLine) u.searchParams.set('SingleLine', params.singleLine)
  u.searchParams.set(
    'searchExtent',
    `${params.bb.west.toFixed(5)},${params.bb.south.toFixed(5)},${params.bb.east.toFixed(5)},${params.bb.north.toFixed(5)}`,
  )
  u.searchParams.set('location', `${params.center.lng.toFixed(5)},${params.center.lat.toFixed(5)}`)
  u.searchParams.set('maxLocations', String(params.maxLocations ?? 30))
  u.searchParams.set('outFields', 'PlaceName,Place_addr,Type,Postal')
  const res = await fetch(u, { signal: AbortSignal.timeout(8000) })
  if (!res.ok) return []
  const json = (await res.json()) as {
    candidates?: Array<{
      address?: string
      location?: { x?: number; y?: number }
      attributes?: { PlaceName?: string; Place_addr?: string; Type?: string; Postal?: string }
    }>
  }
  const out: Array<{ name: string; address: string | null; zipCode: string | null; type: string; lat: number; lng: number }> = []
  for (const c of json.candidates ?? []) {
    const lat = c.location?.y
    const lng = c.location?.x
    const name = (c.attributes?.PlaceName || '').trim()
    if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) continue
    out.push({
      name,
      address: (c.attributes?.Place_addr || c.address || '').trim() || null,
      zipCode: (c.attributes?.Postal || '').trim() || null,
      type: (c.attributes?.Type || '').trim(),
      lat,
      lng,
    })
  }
  return out
}

const discoverLocalStoresTool: RegisteredTool = {
  name: 'discover_local_stores',
  parameters: {
    type: 'object',
    properties: {
      latitude: { type: 'number' },
      longitude: { type: 'number' },
      zipCode: { type: 'string' },
      maxTravelMiles: { type: 'number', description: 'Max Haversine travel radius in miles (default 15)' },
      includeSeasonalProduce: { type: 'boolean' },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        latitude: z.number().optional(),
        longitude: z.number().optional(),
        zipCode: z.string().optional(),
        maxTravelMiles: z.number().positive().max(100).optional(),
        includeSeasonalProduce: z.boolean().default(true),
      })
      .parse(rawArgs ?? {})

    let lat = args.latitude ?? null
    let lng = args.longitude ?? null
    let maxMiles = args.maxTravelMiles ?? 15
    let boundary: ShoppingBoundary | null = null

    if (isUuid(ctx.householdId)) {
      await ctx.dbRuntime.runSafe(
        async (db) => {
          const [hh] = await db.select().from(households).where(eq(households.id, ctx.householdId!)).limit(1)
          if (hh) {
            if (lat === null && hh.latitude !== null) lat = hh.latitude
            if (lng === null && hh.longitude !== null) lng = hh.longitude
            if (!args.maxTravelMiles && hh.maxTravelMiles) maxMiles = hh.maxTravelMiles
            boundary = (hh.shoppingBoundary as ShoppingBoundary | null) ?? null
          }
        },
        () => undefined,
      )
    }

    const activeBoundary = boundary as ShoppingBoundary | null
    const seasonalProduce = args.includeSeasonalProduce
      ? getSeasonalProduceForMonth(new Date().getMonth() + 1)
      : []

    if ((lat === null || lng === null) && activeBoundary?.mode === 'polygon' && activeBoundary.polygon?.length) {
      const c = polygonCentroid(activeBoundary.polygon)
      if (c) {
        lat = c.lat
        lng = c.lng
      }
    }

    if (lat === null || lng === null) {
      return {
        ok: true,
        discovered: [],
        seasonalProduce,
        note: 'Set household latitude/longitude or draw a shopping boundary to discover nearby stores.',
      }
    }

    const home = { lat, lng }
    const bb =
      activeBoundary?.mode === 'polygon' && activeBoundary.polygon && activeBoundary.polygon.length >= 3
        ? polygonBoundingBox(activeBoundary.polygon) ?? {
            south: lat - maxMiles / 69,
            north: lat + maxMiles / 69,
            west: lng - maxMiles / 54,
            east: lng + maxMiles / 54,
          }
        : {
            south: lat - maxMiles / 69,
            north: lat + maxMiles / 69,
            west: lng - maxMiles / 54,
            east: lng + maxMiles / 54,
          }

    try {
      const [groceries, markets, specialty] = await Promise.all([
        queryArcgisPois({ category: 'Grocery', center: home, bb, maxLocations: 35 }),
        queryArcgisPois({ category: 'Market', center: home, bb, maxLocations: 25 }),
        queryArcgisPois({ category: 'Food and Beverage Shop', center: home, bb, maxLocations: 15 }),
      ])

      const seen = new Set<string>()
      const discovered = [...groceries, ...markets, ...specialty]
        .map((item) => {
          if (!item.name || SCOUT_NON_FOOD_RE.test(item.name)) return null
          const pt = { lat: item.lat, lng: item.lng }
          if (!isWithinShoppingBoundary(home, pt, maxMiles, boundary)) return null
          const dist = haversineMiles(home, pt)
          const key = `${item.name.toLowerCase().replace(/[^a-z0-9]/g, '')}@${Math.round(item.lat * 80)},${Math.round(item.lng * 80)}`
          if (seen.has(key)) return null
          seen.add(key)
          const lower = item.name.toLowerCase()
          const storeRole: ScoutDiscoveredStore['storeRole'] =
            lower.includes('farmer') || lower.includes('farm ') || lower.includes('orchard')
              ? 'farmers_market'
              : lower.includes('costco') || lower.includes('sam') || lower.includes("bj's")
                ? 'bulk'
                : lower.includes('aldi') || lower.includes('lidl') || lower.includes('sharp shopper')
                  ? 'deals'
                  : lower.includes('butcher') || lower.includes('meat') || lower.includes('seafood')
                    ? 'specialty'
                    : 'primary'
          return {
            name: item.name,
            chainSlug: slugify(item.name),
            storeRole,
            latitude: item.lat,
            longitude: item.lng,
            distanceMiles: dist,
            address: item.address,
          }
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
        .sort((a, b) => a.distanceMiles - b.distanceMiles)
        .slice(0, 35)

      return { ok: true, maxTravelMiles: maxMiles, count: discovered.length, discovered, seasonalProduce }
    } catch (error) {
      return {
        ok: true,
        maxTravelMiles: maxMiles,
        discovered: [],
        seasonalProduce,
        note: `Geo lookup offline (${error instanceof Error ? error.message : String(error)}).`,
      }
    }
  },
}

const reportDiscoveredStoreTool: RegisteredTool = {
  name: 'report_discovered_store',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Official grocery store, warehouse club, farmers market, orchard, or butcher name' },
      address: { type: 'string', description: 'Street address + city + state (helps accurate geocoding)' },
      city: { type: 'string' },
      state: { type: 'string' },
      storeRole: {
        type: 'string',
        enum: ['primary', 'bulk', 'deals', 'farmers_market', 'specialty', 'delivery'],
      },
      reason: { type: 'string', description: 'Short 5-12 word note on why this grocery/food store is worth adding' },
      websiteUrl: { type: 'string' },
    },
    required: ['name', 'storeRole'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        name: z.string().trim().min(2).max(120),
        address: z.string().trim().max(240).optional(),
        city: z.string().trim().max(80).optional(),
        state: z.string().trim().max(40).optional(),
        storeRole: z.enum(['primary', 'bulk', 'deals', 'farmers_market', 'specialty', 'delivery']).default('primary'),
        reason: z.string().trim().max(180).optional(),
        websiteUrl: z.string().trim().max(300).optional(),
      })
      .parse(rawArgs ?? {})

    if (SCOUT_NON_FOOD_RE.test(args.name)) {
      return { ok: false, skipped: true, reason: `"${args.name}" is not a grocery/food store.` }
    }

    let lat: number | null = null
    let lng: number | null = null
    let maxMiles = 15
    let boundary: ShoppingBoundary | null = null

    if (isUuid(ctx.householdId)) {
      await ctx.dbRuntime.runSafe(
        async (db) => {
          const [hh] = await db.select().from(households).where(eq(households.id, ctx.householdId!)).limit(1)
          if (hh) {
            lat = hh.latitude
            lng = hh.longitude
            if (hh.maxTravelMiles) maxMiles = hh.maxTravelMiles
            boundary = (hh.shoppingBoundary as ShoppingBoundary | null) ?? null
          }
        },
        () => undefined,
      )
    }

    const activeBoundary = boundary as ShoppingBoundary | null
    if ((lat === null || lng === null) && activeBoundary?.mode === 'polygon' && activeBoundary.polygon?.length) {
      const c = polygonCentroid(activeBoundary.polygon)
      if (c) {
        lat = c.lat
        lng = c.lng
      }
    }
    if (lat === null || lng === null) {
      return { ok: false, error: 'Household shopping boundary/location is not set.' }
    }

    const home = { lat, lng }
    const bb =
      activeBoundary?.mode === 'polygon' && activeBoundary.polygon && activeBoundary.polygon.length >= 3
        ? polygonBoundingBox(activeBoundary.polygon) ?? {
            south: lat - 0.3,
            north: lat + 0.3,
            west: lng - 0.35,
            east: lng + 0.35,
          }
        : {
            south: lat - Math.max(0.25, maxMiles / 60),
            north: lat + Math.max(0.25, maxMiles / 60),
            west: lng - Math.max(0.3, maxMiles / 45),
            east: lng + Math.max(0.3, maxMiles / 45),
          }

    // Verify the geocoded POI actually matches the requested store name (never fall back to a generic city centroid)
    const normStore = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    const targetTokens = normStore(args.name)
      .split(' ')
      .filter((t) => t.length >= 3 && !['the', 'and', 'inc', 'llc', 'market', 'store', 'food', 'foods'].includes(t))

    const queries = [
      args.address ? `${args.name}, ${args.address}` : null,
      [args.name, args.city, args.state].filter(Boolean).join(', '),
      args.name,
    ].filter((q): q is string => Boolean(q && q.trim().length >= 3))

    const ADMIN_PLACE_TYPE_RE =
      /^(city|town|village|hamlet|county|state|region|country|locality|neighborhood|neighbourhood|postal|street|streetaddress|pointaddress|subaddress|district|municipality|zone)$/i
    const ADMIN_PLACE_NAME_RE = /^(city|town|county|village|borough)\s+of\b/i

    let matched: { name: string; lat: number; lng: number; address: string | null; zipCode: string | null } | null = null
    for (const q of queries) {
      const hits = await queryArcgisPois({ singleLine: q, center: home, bb, maxLocations: 8 }).catch(() => [])
      const inside = hits.find((h) => {
        if (!h.name) return false
        if (!h.type || ADMIN_PLACE_TYPE_RE.test(h.type) || ADMIN_PLACE_NAME_RE.test(h.name)) return false
        if (/gas\s*station|pharmacy|photo\s*center|restaurant|fast\s*food|bar/i.test(h.type)) return false
        if (SCOUT_NON_FOOD_RE.test(h.name)) return false
        if (!isWithinShoppingBoundary(home, { lat: h.lat, lng: h.lng }, maxMiles, boundary)) return false
        const hitNorm = normStore(h.name)
        const nameMatch =
          hitNorm.includes(normStore(args.name)) ||
          normStore(args.name).includes(hitNorm) ||
          (targetTokens.length > 0 && targetTokens.some((tok) => hitNorm.includes(tok)))
        return nameMatch
      })
      if (inside) {
        matched = {
          name: inside.name,
          lat: inside.lat,
          lng: inside.lng,
          address: inside.address || args.address || null,
          zipCode: inside.zipCode,
        }
        break
      }
    }

    if (!matched) {
      return {
        ok: false,
        outsideBoundary: true,
        name: args.name,
        note: `Could not verify "${args.name}" as a real store inside the selected map boundary — skipped.`,
      }
    }

    const finalName = matched.name || args.name
    const caps = inferScoutStoreCapabilities(finalName, args.storeRole)
    const store: ScoutDiscoveredStore = {
      name: finalName,
      chainSlug: caps.chainSlug,
      storeRole: args.storeRole,
      address: matched.address,
      zipCode: matched.zipCode,
      latitude: matched.lat,
      longitude: matched.lng,
      distanceMiles: haversineMiles(home, { lat: matched.lat, lng: matched.lng }),
      websiteUrl: args.websiteUrl ?? null,
      supportsPickup: caps.supportsPickup,
      supportsDelivery: caps.supportsDelivery,
      insideBoundary: true,
      reason: args.reason ?? null,
      source: 'store-scout',
    }

    ctx.collectedStores?.push(store)
    ctx.onStoreFound?.(store)

    return {
      ok: true,
      added: true,
      store: {
        name: store.name,
        storeRole: store.storeRole,
        distanceMiles: Number(store.distanceMiles.toFixed(1)),
        address: store.address,
      },
    }
  },
}

const flagNonGroceryStoresTool: RegisteredTool = {
  name: 'flag_non_grocery_stores',
  parameters: {
    type: 'object',
    properties: {
      entries: {
        type: 'array',
        description: 'List of non-grocery businesses (restaurants, foodservice distributors, corporate offices, gift/kitchen shops, bars, etc.) to remove from the discovered map list',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            reason: { type: 'string', description: 'Short 3-8 word reason, e.g. "Taco restaurant, not a grocery store"' },
          },
          required: ['name', 'reason'],
        },
      },
    },
    required: ['entries'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        entries: z
          .array(
            z.object({
              name: z.string().trim().min(1),
              reason: z.string().trim().min(1).max(140),
            }),
          )
          .max(40),
      })
      .parse(rawArgs ?? {})

    if (args.entries.length > 0) {
      ctx.rejectedStores?.push(...args.entries)
      ctx.onStoresRejected?.(args.entries)
    }

    return { ok: true, flaggedCount: args.entries.length }
  },
}

const getStoreDealsTool: RegisteredTool = {
  name: 'get_store_deals',
  parameters: {
    type: 'object',
    properties: {
      storeId: { type: 'string' },
      activeOnly: { type: 'boolean' },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        storeId: z.string().optional(),
        activeOnly: z.boolean().default(true),
      })
      .parse(rawArgs ?? {})

    const rows = await ctx.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(ctx.householdId)) return []
        const list = await db
          .select()
          .from(storeDeals)
          .where(eq(storeDeals.householdId, ctx.householdId))
          .orderBy(desc(storeDeals.createdAt))
        return list
      },
      () =>
        ctx.dbRuntime.memory.storeDeals.filter(
          (d) => !ctx.householdId || d.householdId === ctx.householdId,
        ),
    )

    const now = Date.now()
    const filtered = rows.filter((d) => {
      if (args.storeId && d.storeId !== args.storeId) return false
      if (args.activeOnly && d.endsAt && d.endsAt.getTime() < now) return false
      return true
    })

    return { ok: true, count: filtered.length, deals: filtered }
  },
}

const saveStoreDealTool: RegisteredTool = {
  name: 'save_store_deal',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      description: { type: 'string' },
      storeId: { type: 'string' },
      productId: { type: 'string' },
      dealPriceCents: { type: 'number' },
      regularPriceCents: { type: 'number' },
      couponCode: { type: 'string' },
      dealUrl: { type: 'string' },
      endsAt: { type: 'string' },
    },
    required: ['title'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        title: z.string().min(1),
        description: z.string().nullable().optional(),
        storeId: z.string().nullable().optional(),
        productId: z.string().nullable().optional(),
        dealPriceCents: z.number().int().min(0).nullable().optional(),
        regularPriceCents: z.number().int().min(0).nullable().optional(),
        couponCode: z.string().nullable().optional(),
        dealUrl: z.string().nullable().optional(),
        endsAt: z.string().nullable().optional(),
      })
      .parse(rawArgs)

    const endsAtDate = args.endsAt ? new Date(args.endsAt) : null
    const validEndsAt = endsAtDate && !Number.isNaN(endsAtDate.getTime()) ? endsAtDate : null

    const saved = await ctx.dbRuntime.runSafe<Record<string, unknown> | undefined>(
      async (db) => {
        if (!isUuid(ctx.householdId)) throw new Error('NON_UUID_HOUSEHOLD')
        const [row] = await db
          .insert(storeDeals)
          .values({
            householdId: ctx.householdId,
            storeId: isUuid(args.storeId) ? args.storeId : null,
            productId: isUuid(args.productId) ? args.productId : null,
            title: args.title,
            description: args.description ?? null,
            dealPriceCents: args.dealPriceCents ?? null,
            regularPriceCents: args.regularPriceCents ?? null,
            couponCode: args.couponCode ?? null,
            dealUrl: args.dealUrl ?? null,
            endsAt: validEndsAt,
          })
          .returning()
        return row
      },
      () => {
        const deal = {
          id: randomUUID() as string,
          householdId: ctx.householdId ?? 'default-household',
          storeId: args.storeId ?? null,
          productId: args.productId ?? null,
          title: args.title,
          description: args.description ?? null,
          dealPriceCents: args.dealPriceCents ?? null,
          regularPriceCents: args.regularPriceCents ?? null,
          couponCode: args.couponCode ?? null,
          dealUrl: args.dealUrl ?? null,
          endsAt: validEndsAt,
        }
        ctx.dbRuntime.memory.storeDeals.push(deal)
        return deal
      },
    )

    return { ok: true, deal: saved }
  },
}

const optimizeHaulTool: RegisteredTool = {
  name: 'optimize_haul',
  parameters: {
    type: 'object',
    properties: {
      shoppingListId: { type: 'string', description: 'Optional shopping list ID to optimize and update in DB' },
      items: {
        type: 'array',
        description: 'Optional direct items when not loading from shoppingListId',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            quantity: { type: 'number' },
            isBulkStaple: { type: 'boolean' },
            isSeasonalProduce: { type: 'boolean' },
            listings: { type: 'array', items: { type: 'object' } },
          },
          required: ['id', 'name', 'quantity'],
        },
      },
      approvedStores: {
        type: 'array',
        description: 'Optional explicit Approved Stores list',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            chainSlug: { type: 'string' },
            storeRole: { type: 'string', enum: ['primary', 'bulk', 'deals', 'farmers_market', 'specialty', 'delivery'] },
          },
          required: ['id', 'name', 'chainSlug', 'storeRole'],
        },
      },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        shoppingListId: z.string().optional(),
        items: z
          .array(
            z.object({
              id: z.string(),
              name: z.string(),
              quantity: z.number().positive(),
              isBulkStaple: z.boolean().optional(),
              isSeasonalProduce: z.boolean().optional(),
              listings: z
                .array(
                  z.object({
                    storeId: z.string().nullable().optional(),
                    chainSlug: z.string(),
                    priceCents: z.number().int().min(0),
                    salePriceCents: z.number().int().min(0).nullable().optional(),
                    productUrl: z.string().nullable().optional(),
                    storeProductId: z.string().nullable().optional(),
                  }),
                )
                .default([]),
            }),
          )
          .optional(),
        approvedStores: z
          .array(
            z.object({
              id: z.string(),
              name: z.string(),
              chainSlug: z.string(),
              storeRole: z.enum(['primary', 'bulk', 'deals', 'farmers_market', 'specialty', 'delivery']),
              distanceMiles: z.number().nullable().optional(),
            }),
          )
          .optional(),
      })
      .parse(rawArgs ?? {})

    let stores: ApprovedStore[] = args.approvedStores ?? []
    if (!stores.length) {
      stores = await ctx.dbRuntime.runSafe(
        async (db) => {
          if (!isUuid(ctx.householdId)) return []
          const rows = await db
            .select()
            .from(localStores)
            .where(and(eq(localStores.householdId, ctx.householdId), eq(localStores.approved, true)))
          return rows.map((s) => ({
            id: s.id,
            name: s.name,
            chainSlug: s.chainSlug,
            storeRole: s.storeRole,
            distanceMiles: s.distanceMiles,
          }))
        },
        () =>
          ctx.dbRuntime.memory.localStores
            .filter((s) => s.approved && (!ctx.householdId || s.householdId === ctx.householdId))
            .map((s) => ({
              id: s.id,
              name: s.name,
              chainSlug: s.chainSlug,
              storeRole: s.storeRole,
              distanceMiles: s.distanceMiles,
            })),
      )
    }

    if (!stores.length) {
      return { ok: false, error: 'No Approved Stores configured for this household yet.' }
    }

    let items: ShoppingCandidateItem[] = args.items ?? []
    if (!items.length && isUuid(args.shoppingListId)) {
      items = await ctx.dbRuntime.runSafe(
        async (db) => {
          const listItems = await db
            .select()
            .from(shoppingListItems)
            .where(eq(shoppingListItems.listId, args.shoppingListId!))
          const out: ShoppingCandidateItem[] = []
          for (const li of listItems) {
            const listings = li.productId
              ? await db
                  .select()
                  .from(productStoreListings)
                  .where(eq(productStoreListings.productId, li.productId))
              : []
            out.push({
              id: li.id,
              name: li.name,
              quantity: li.quantity,
              listings: listings
                .filter((l) => l.priceCents !== null || l.salePriceCents !== null)
                .map((l) => ({
                  storeId: l.storeId,
                  chainSlug: l.chainSlug,
                  priceCents: l.priceCents ?? l.salePriceCents ?? 0,
                  salePriceCents: l.salePriceCents,
                  productUrl: l.productUrl,
                  storeProductId: l.storeProductId,
                })),
            })
          }
          return out
        },
        () => [],
      )
    }

    const assigned = splitShoppingHaulByApprovedStores(items, stores)

    // Persist assignments if operating on a persisted shopping list
    if (isUuid(args.shoppingListId) && assigned.length > 0) {
      await ctx.dbRuntime.runSafe(
        async (db) => {
          for (const a of assigned) {
            if (!isUuid(a.itemId)) continue
            await db
              .update(shoppingListItems)
              .set({
                assignedStoreId: isUuid(a.storeId) ? a.storeId : null,
                estimatedPriceCents: a.unitPriceCents,
                storeItemUrl: a.deepLinkUrl,
                storeSku: a.storeProductId,
              })
              .where(eq(shoppingListItems.id, a.itemId))
          }
        },
        () => undefined,
      )
    }

    const groupedByStore: Record<string, { storeName: string; chainSlug: string; estimatedSubtotalCents: number; items: typeof assigned }> = {}
    for (const item of assigned) {
      const bucket =
        groupedByStore[item.storeId] ??
        (groupedByStore[item.storeId] = {
          storeName: item.storeName,
          chainSlug: item.chainSlug,
          estimatedSubtotalCents: 0,
          items: [],
        })
      bucket.items.push(item)
      if (item.unitPriceCents !== null) {
        bucket.estimatedSubtotalCents += Math.round(item.unitPriceCents * item.quantity)
      }
    }

    return {
      ok: true,
      assignedCount: assigned.length,
      assignments: assigned,
      byStore: Object.values(groupedByStore),
    }
  },
}

const listCookbooksTool: RegisteredTool = {
  name: 'list_cookbooks',
  parameters: {
    type: 'object',
    properties: {
      scope: { type: 'string', enum: ['all', 'global', 'household', 'personal', 'shared'] },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        scope: z.enum(['all', 'global', 'household', 'personal', 'shared']).default('all'),
      })
      .parse(rawArgs ?? {})

    const rows = await ctx.dbRuntime.runSafe(
      async (db) => {
        const hhId = isUuid(ctx.householdId) ? ctx.householdId : null
        const now = new Date()
        const ownCond = hhId
          ? or(eq(cookbooks.scope, 'global'), eq(cookbooks.householdId, hhId))!
          : eq(cookbooks.scope, 'global')

        const baseBooks = await db
          .select()
          .from(cookbooks)
          .where(and(isNull(cookbooks.archivedAt), ownCond))
          .orderBy(desc(cookbooks.isDefault), asc(cookbooks.title))
          .limit(60)

        const sharedBooks = hhId
          ? await db
              .select({ book: cookbooks })
              .from(cookbookShares)
              .innerJoin(cookbooks, eq(cookbooks.id, cookbookShares.cookbookId))
              .where(
                and(
                  eq(cookbookShares.shareKind, 'household'),
                  eq(cookbookShares.targetHouseholdId, hhId),
                  isNull(cookbookShares.revokedAt),
                  or(isNull(cookbookShares.expiresAt), gt(cookbookShares.expiresAt, now))!,
                  isNull(cookbooks.archivedAt),
                ),
              )
              .limit(30)
          : []

        const byId = new Map<string, { book: typeof cookbooks.$inferSelect; shared: boolean }>()
        for (const b of baseBooks) byId.set(b.id, { book: b, shared: false })
        for (const s of sharedBooks) {
          if (!byId.has(s.book.id)) byId.set(s.book.id, { book: s.book, shared: true })
        }

        const counts = await db
          .select({ cookbookId: cookbookRecipes.cookbookId, count: sql<number>`count(*)::int` })
          .from(cookbookRecipes)
          .groupBy(cookbookRecipes.cookbookId)
        const countMap = new Map(counts.map((c) => [c.cookbookId, Number(c.count ?? 0)]))

        return [...byId.values()]
          .filter(({ book, shared }) => {
            if (args.scope === 'all') return true
            if (args.scope === 'shared') return shared
            return !shared && book.scope === args.scope
          })
          .map(({ book, shared }) => ({
            id: book.id,
            scope: book.scope,
            shared,
            title: book.title,
            slug: book.slug,
            description: book.description,
            isDefault: book.isDefault,
            chapters: book.chaptersJson ?? [],
            currentRevision: book.currentRevision,
            recipeCount: countMap.get(book.id) ?? 0,
          }))
      },
      () => [],
    )

    return { ok: true, count: rows.length, cookbooks: rows }
  },
}

const searchDishFamiliesTool: RegisteredTool = {
  name: 'search_dish_families',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Optional dish family or category keyword (e.g. tuna, sandwiches, bowls)' },
      nodeKind: { type: 'string', enum: ['category', 'dish_family'] },
      limit: { type: 'number', description: 'Max taxonomy nodes to return (default 25)' },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        query: z.string().optional(),
        nodeKind: z.enum(['category', 'dish_family']).optional(),
        limit: z.number().int().min(1).max(100).default(25),
      })
      .parse(rawArgs ?? {})

    const needle = args.query?.trim().toLowerCase() ?? ''
    const rows = await ctx.dbRuntime.runSafe(
      async (db) => {
        const list = await db
          .select()
          .from(dishFamilies)
          .orderBy(asc(dishFamilies.depth), asc(dishFamilies.sortOrder), asc(dishFamilies.name))
          .limit(200)
        return list.map((f) => ({
          id: f.id,
          parentId: f.parentId,
          nodeKind: f.nodeKind,
          slug: f.slug,
          path: f.path,
          depth: f.depth,
          name: f.name,
          aliases: f.aliases ?? [],
          description: f.description,
        }))
      },
      () =>
        [...ctx.dbRuntime.memory.dishFamilies.values()].map((f) => ({
          id: f.id,
          parentId: f.parentId,
          nodeKind: f.nodeKind,
          slug: f.slug,
          path: f.path,
          depth: f.depth,
          name: f.name,
          aliases: f.aliases ?? [],
          description: f.description,
        })),
    )

    const filtered = rows
      .filter((f) => {
        if (args.nodeKind && f.nodeKind !== args.nodeKind) return false
        if (!needle) return true
        const hay = `${f.name} ${f.slug} ${f.path} ${f.aliases.join(' ')} ${f.description ?? ''}`.toLowerCase()
        return hay.includes(needle)
      })
      .slice(0, args.limit)

    return { ok: true, count: filtered.length, dishFamilies: filtered }
  },
}

const defaultFoodLogTools = buildFoodLogTools()
const defaultCookbookTools = buildCookbookTools()
const defaultAppWideTools = buildAppWideTools()

function wrapFoodLogTool(name: keyof typeof defaultFoodLogTools): RegisteredTool {
  const base = defaultFoodLogTools[name]!
  return {
    name: base.name,
    description: base.description,
    parameters: base.parameters,
    async execute(args, ctx) {
      if (ctx.enqueueSolidify) {
        const runtimeTools = buildFoodLogTools({ enqueueSolidify: ctx.enqueueSolidify })
        return await runtimeTools[name]!.execute(args, ctx)
      }
      return await base.execute(args, ctx)
    },
  }
}

function wrapCookbookTool(name: keyof typeof defaultCookbookTools): RegisteredTool {
  const base = defaultCookbookTools[name]!
  return {
    name: base.name,
    description: base.description,
    parameters: base.parameters,
    async execute(args, ctx) {
      const hasRuntimeDeps = Boolean(
        ctx.jobs || ctx.runner || ctx.docsManager || ctx.canonicalizer || ctx.hunter || ctx.storeMatcher,
      )
      const tool = hasRuntimeDeps
        ? buildCookbookTools({
            jobs: ctx.jobs,
            runner: ctx.runner,
            docsManager: ctx.docsManager,
            canonicalizer: ctx.canonicalizer,
            hunter: ctx.hunter,
            storeMatcher: ctx.storeMatcher,
          })[name]!
        : base
      const res = await tool.execute(args, ctx)
      if (res && typeof res === 'object' && (res as { ok?: unknown }).ok) {
        if (name === 'hunt_recipes' && Array.isArray((res as { cards?: unknown }).cards)) {
          ctx.collectedHuntedRecipes?.push(...((res as { cards: unknown[] }).cards))
        } else if (name === 'match_recipe_to_stores') {
          ctx.collectedRecipeMatches?.push(res)
        }
      }
      return res
    },
  }
}

export const TOOL_REGISTRY: Record<string, RegisteredTool> = {
  search_catalog: searchCatalogTool,
  research_product: researchProductTool,
  search_web: searchWebTool,
  extract_page: extractPageTool,
  browser_session: browserSessionTool,
  save_product_card: saveProductCardTool,
  compare_swaps: compareSwapsTool,
  log_food: logFoodTool,
  solidify_log_item: solidifyLogItemTool,
  solidify_meal_log: wrapFoodLogTool('solidify_meal_log'),
  log_meal_capture: wrapFoodLogTool('log_meal_capture'),
  decompose_meal_capture: wrapFoodLogTool('decompose_meal_capture'),
  save_meal_items: wrapFoodLogTool('save_meal_items'),
  get_day_food_logs: wrapFoodLogTool('get_day_food_logs'),
  update_food_log: wrapFoodLogTool('update_food_log'),
  delete_food_log: wrapFoodLogTool('delete_food_log'),
  ...defaultAppWideTools,
  medical_rag: medicalRagTool,
  pantry_lookup: pantryLookupTool,
  recipe_search: recipeSearchTool,
  list_cookbooks: listCookbooksTool,
  search_dish_families: searchDishFamiliesTool,
  get_recipe_wiki: wrapCookbookTool('get_recipe_wiki'),
  hunt_recipes: wrapCookbookTool('hunt_recipes'),
  match_recipe_to_stores: wrapCookbookTool('match_recipe_to_stores'),
  propose_recipe_promotion: wrapCookbookTool('propose_recipe_promotion'),
  import_recipe_url: importRecipeUrlTool,
  save_meal_plan: saveMealPlanTool,
  get_dinnerware_profiles: getDinnerwareProfilesTool,
  run_decision_judge: runDecisionJudgeTool,
  run_decision_box: runDecisionBoxTool,
  discover_local_stores: discoverLocalStoresTool,
  report_discovered_store: reportDiscoveredStoreTool,
  flag_non_grocery_stores: flagNonGroceryStoresTool,
  get_store_deals: getStoreDealsTool,
  save_store_deal: saveStoreDealTool,
  optimize_haul: optimizeHaulTool,
  ...EXERCISE_TOOLS,
  ...TODO_TOOLS,
  ...GLUCOSE_TOOLS,
  ...BUG_REPORT_TOOLS,
}

export function buildPiTools(params: {
  enabledToolNames: readonly string[]
  docsManager: AgentDocsManager
  registry: AgentDocsRegistry
  templateValues: Record<string, TemplateValue>
}) {
  return buildPiToolsFromRegistry(TOOL_REGISTRY, params)
}

export async function dispatchTool(
  name: string,
  args: unknown,
  ctx: ToolExecutionContext,
): Promise<{ ok: boolean; output: string; raw: unknown }> {
  return await dispatchToolFromRegistry(TOOL_REGISTRY, name, args, ctx)
}
