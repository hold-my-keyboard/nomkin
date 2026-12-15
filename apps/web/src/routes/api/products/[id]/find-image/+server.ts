import type { RequestHandler } from './$types'
import { extractJsonLdBlocks, safePublicFetch, validatePublicHttpUrl } from '@meal-plan/crawler'
import { products, productStoreListings } from '@meal-plan/db'
import { proteinPer100Kcal } from '@meal-plan/domain'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { assertProductMutable } from '$lib/server/auth-guards'
import { getDb, syncProductsToMeili } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'
import { resolveProviderCredentials } from '$lib/server/providers'

/**
 * POST /api/products/:id/find-image  → discover / refresh a real product photo
 *   (OpenFoodFacts barcode → OpenFoodFacts text search → store listing page og:image/JSON-LD → SearXNG images)
 * PUT  /api/products/:id/find-image  → accept a user-provided image URL or an uploaded (base64 data URL) photo
 * Both update Postgres + Meilisearch and return the refreshed product.
 */

const UA = 'MealPlanOS/0.1 (+https://home.lab; product-image-discovery)'
const MAX_DATA_URL_CHARS = 2_800_000 // ~2 MB binary after base64 overhead

const STOPWORDS = new Set([
  'the', 'and', 'with', 'for', 'of', 'a', 'an', 'in', 'on', 'by', 'from', 'to', 'oz', 'fl', 'ml', 'lb', 'lbs', 'g',
  'kg', 'ct', 'pack', 'count', 'pk', 'size', 'product', 'package', 'each', 'new', 'flavored', 'flavor',
])
const WATERMARK_RE =
  /(shutterstock|alamy|dreamstime|istockphoto|gettyimages|depositphotos|123rf|stock\.adobe|vectorstock|freepik|canstockphoto|bigstockphoto|pond5|pinimg|pinterest|fbcdn|tiktok|ytimg)/i
const TRUSTED_RE =
  /(openfoodfacts|walmartimages|kroger|scene7|instacart|amazon|costco|heb\.com|wegmans|publix|safeway|albertsons|giantfood|martinsfoods|meijer|aldi|traderjoes|wholefoodsmarket|samsclub|foodlion|harristeeter|sprouts|smartlabel|ctfassets|shopify|cloudinary)/i

const FindImageSchema = z.object({
  sourceUrl: z.string().url().max(2048).optional(),
  force: z.boolean().optional(),
})

const PutImageSchema = z
  .object({
    imageUrl: z.string().trim().url().max(4096).nullable().optional(),
    imageDataUrl: z.string().max(MAX_DATA_URL_CHARS, 'Uploaded photo is too large (max ~2 MB)').optional(),
  })
  .refine((v) => v.imageUrl !== undefined || v.imageDataUrl !== undefined, 'Provide imageUrl or imageDataUrl')

type ProductRow = typeof products.$inferSelect

function tokens(value: string): string[] {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t.length > 1 && !STOPWORDS.has(t) && !/^\d+$/.test(t))
}

function matchScore(query: string[], candidate: string): number {
  if (!query.length) return 0
  const hay = new Set(tokens(candidate))
  const joined = [...hay].join(' ')
  return query.filter((t) => hay.has(t) || (t.length >= 4 && joined.includes(t))).length / query.length
}

function normalizeImage(raw: unknown, base?: string): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().replace(/&amp;/gi, '&')
  if (!trimmed || trimmed.startsWith('data:')) return null
  try {
    const u = new URL(trimmed.startsWith('//') ? `https:${trimmed}` : trimmed, base)
    if (u.protocol === 'http:') u.protocol = 'https:'
    if (/\.(svg|gif)(\?|$)/i.test(u.pathname)) return null
    return validatePublicHttpUrl(u.toString()).ok ? u.toString() : null
  } catch {
    return null
  }
}

async function getJson<T>(url: string, timeoutMs: number): Promise<T | null> {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) })
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    return null
  }
}

async function verifyImage(url: string): Promise<boolean> {
  try {
    const res = await safePublicFetch(url, {
      method: 'GET',
      headers: { 'User-Agent': UA, Accept: 'image/*' },
      timeoutMs: 6_000,
      maxRedirects: 4,
      maxBytes: 16 * 1024,
      responseMode: 'bytes',
    })
    if (!res.ok) return false
    const type = res.contentType.toLowerCase()
    return type.startsWith('image/') && !type.includes('svg')
  } catch {
    return false
  }
}

function jsonLdImage(blocks: readonly unknown[]): unknown {
  const stack: unknown[] = [...blocks]
  let guard = 0
  while (stack.length && guard++ < 400) {
    const node = stack.shift()
    if (!node || typeof node !== 'object') continue
    if (Array.isArray(node)) {
      stack.push(...node)
      continue
    }
    const rec = node as Record<string, unknown>
    const t = rec['@type']
    const types = Array.isArray(t) ? t.map(String) : [String(t ?? '')]
    if (types.some((x) => /product/i.test(x)) && rec.image) {
      let img: unknown = rec.image
      if (Array.isArray(img)) img = img[0]
      if (img && typeof img === 'object') img = (img as Record<string, unknown>).contentUrl ?? (img as Record<string, unknown>).url
      return img
    }
    if (rec['@graph']) stack.push(rec['@graph'])
  }
  return null
}

function meta(html: string, attr: string, key: string): string | null {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    new RegExp(`<meta[^>]+${attr}=["']${k}["'][^>]*content=["']([^"']+)["']`, 'i').exec(html)?.[1] ??
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*${attr}=["']${k}["']`, 'i').exec(html)?.[1] ??
    null
  )
}

async function fromSourcePage(sourceUrl: string): Promise<string | null> {
  try {
    const res = await safePublicFetch(sourceUrl, {
      method: 'GET',
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
      timeoutMs: 10_000,
      maxRedirects: 4,
      maxBytes: 1_500_000,
      responseMode: 'text',
    })
    if (!res.ok) return null
    const html = res.text
    const base = res.finalUrl
    const candidates: unknown[] = []
    try {
      candidates.push(jsonLdImage(extractJsonLdBlocks(html)))
    } catch {
      // ignore malformed JSON-LD
    }
    candidates.push(
      meta(html, 'property', 'og:image:secure_url'),
      meta(html, 'property', 'og:image'),
      meta(html, 'name', 'twitter:image'),
      meta(html, 'property', 'twitter:image'),
    )
    for (const c of candidates) {
      const img = normalizeImage(c, base)
      if (img && !/(logo|favicon|sprite|placeholder)/i.test(img) && (await verifyImage(img))) return img
    }
  } catch {
    // ignore
  }
  return null
}

async function resolveSearxngUrl(): Promise<string | null> {
  try {
    const creds = await resolveProviderCredentials('searxng', undefined, { scope: 'site' })
    if (creds?.baseUrl?.trim()) return creds.baseUrl.trim()
  } catch {
    // fall through to env
  }
  return process.env.SEARXNG_URL?.trim() || null
}

async function discoverImage(
  product: ProductRow,
  listingUrls: string[],
  sourceUrl?: string,
): Promise<{ imageUrl: string; source: string } | null> {
  const name = product.name.trim()
  const brand = product.brand?.trim() || null
  const nameTokens = tokens(name)
  const brandTokens = brand ? tokens(brand) : []

  // 1. OpenFoodFacts barcode
  if (product.upc) {
    const clean = product.upc.replace(/[^0-9]/g, '')
    for (const code of [...new Set([clean, clean.padStart(13, '0')])].filter((c) => c.length >= 6)) {
      const json = await getJson<{ status?: number; product?: Record<string, unknown> }>(
        `https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=product_name,image_front_url,image_url`,
        8_000,
      )
      const img = json?.status === 1 ? normalizeImage(json.product?.image_front_url) ?? normalizeImage(json.product?.image_url) : null
      if (img) return { imageUrl: img, source: 'openfoodfacts_barcode' }
    }
  }

  // 2. OpenFoodFacts text search with brand + product token matching
  const qs = new URLSearchParams({
    search_terms: `${brand ?? ''} ${name}`.trim(),
    search_simple: '1',
    action: 'process',
    json: '1',
    page_size: '6',
    fields: 'product_name,brands,image_front_url,image_front_small_url',
  })
  const off = await getJson<{ products?: Array<Record<string, unknown>> }>(`https://world.openfoodfacts.org/cgi/search.pl?${qs}`, 9_000)
  for (const p of off?.products ?? []) {
    const title = `${String(p.product_name ?? '')} ${String(p.brands ?? '')}`
    const brandOk = !brandTokens.length || matchScore(brandTokens, title) >= 0.5
    const img = normalizeImage(p.image_front_url) ?? normalizeImage(p.image_front_small_url)
    if (brandOk && img && matchScore(nameTokens, title) >= 0.6) return { imageUrl: img, source: 'openfoodfacts_search' }
  }

  // 3. Source / store listing page (JSON-LD Product.image, og:image, twitter:image)
  for (const pageUrl of [sourceUrl, ...listingUrls].filter((u): u is string => Boolean(u)).slice(0, 3)) {
    const img = await fromSourcePage(pageUrl)
    if (img) return { imageUrl: img, source: 'source_page' }
  }

  // 4. SearXNG image search (branded first, then name-only fallback for local deli/restaurant/gas-station foods)
  const searx = await resolveSearxngUrl()
  if (searx) {
    const searchSearx = async (useBrand: boolean): Promise<{ imageUrl: string; source: string } | null> => {
      try {
        const url = new URL('search', searx.endsWith('/') ? searx : `${searx}/`)
        const q = useBrand && brand
          ? `${brand} ${name} product package`.replace(/\s+/g, ' ').trim()
          : `${name} food`.replace(/\s+/g, ' ').trim()
        url.searchParams.set('q', q)
        url.searchParams.set('categories', 'images')
        url.searchParams.set('format', 'json')
        url.searchParams.set('safesearch', '1')
        const json = await getJson<{
          results?: Array<{ title?: string; content?: string; img_src?: string; thumbnail_src?: string; url?: string; resolution?: string; source?: string }>
        }>(url.toString(), 9_000)
        const activeBrandTokens = useBrand ? brandTokens : []
        const ranked = (json?.results ?? [])
          .slice(0, 30)
          .map((r, idx) => {
            const primary = normalizeImage(r.img_src)
            const thumb = normalizeImage(r.thumbnail_src)
            const hosts = `${r.url ?? ''} ${primary ?? ''} ${r.source ?? ''}`
            if (WATERMARK_RE.test(hosts)) return null
            const title = `${r.title ?? ''} ${r.content ?? ''}`
            const nameScore = matchScore(nameTokens, title)
            const brandScore = activeBrandTokens.length ? matchScore(activeBrandTokens, `${title} ${hosts}`) : 1
            const res = /(\d+)\s*[x×]\s*(\d+)/i.exec(r.resolution ?? '')
            const minDim = res ? Math.min(Number(res[1]), Number(res[2])) : 0
            const score =
              nameScore * 1.2 +
              brandScore * 0.6 +
              (minDim >= 600 ? 0.25 : minDim >= 300 ? 0.15 : minDim > 0 && minDim < 150 ? -0.3 : 0) +
              (TRUSTED_RE.test(hosts) ? 0.3 : 0) -
              idx * 0.01
            return { primary, thumb, nameScore, brandScore, score }
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x && (x.primary || x.thumb) && x.nameScore >= 0.34 && x.brandScore >= 0.5))
          .sort((a, b) => b.score - a.score)

        for (const cand of ranked.slice(0, 4)) {
          for (const img of [cand.primary, cand.thumb]) {
            if (img && (await verifyImage(img))) return { imageUrl: img, source: 'searxng_images' }
          }
        }
      } catch {
        // ignore SearXNG failures
      }
      return null
    }
    const branded = await searchSearx(true)
    if (branded) return branded
    if (brand) {
      const generic = await searchSearx(false)
      if (generic) return generic
    }
  }
  return null
}

async function loadEditableProduct(id: string, locals: App.Locals) {
  const db = getDb()
  const { product } = await assertProductMutable(db, id, locals ?? ({} as App.Locals))
  const listings = await db.select().from(productStoreListings).where(eq(productStoreListings.productId, id))
  return { db, product, listings }
}

async function saveImage(
  db: ReturnType<typeof getDb>,
  product: ProductRow,
  listings: Array<typeof productStoreListings.$inferSelect>,
  imageUrl: string | null,
) {
  const [updated] = await db
    .update(products)
    .set({ imageUrl, updatedAt: new Date() })
    .where(eq(products.id, product.id))
    .returning()
  const row = updated ?? { ...product, imageUrl }
  void syncProductsToMeili([{ product: row, stores: listings.map((l) => l.chainSlug) }])
  return {
    ...row,
    listings,
    proteinPer100Kcal: proteinPer100Kcal({ calories: row.calories, proteinG: row.proteinG }),
  }
}

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid product ID')
    const { db, product, listings } = await loadEditableProduct(params.id, locals ?? ({} as App.Locals))
    const hasBody = (request.headers.get('content-length') ?? '0') !== '0' && request.headers.get('content-type')?.includes('json')
    const body = hasBody ? await parseJsonBody(request, FindImageSchema) : {}

    const listingUrls = listings.map((l) => l.productUrl).filter((u): u is string => Boolean(u))
    const found = await Promise.race([
      discoverImage(product, listingUrls, body.sourceUrl),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 40_000)),
    ])

    if (!found) {
      return apiOk({
        found: false,
        product: { ...product, listings, proteinPer100Kcal: proteinPer100Kcal(product) },
        message: `No reliable photo found for "${product.brand ? `${product.brand} ` : ''}${product.name}". Try pasting an image URL or uploading a photo.`,
      })
    }

    const saved = await saveImage(db, product, listings, found.imageUrl)
    return apiOk({ found: true, imageUrl: found.imageUrl, imageSource: found.source, product: saved })
  } catch (err) {
    return handleApiError(err, 'POST /api/products/[id]/find-image')
  }
}

export const PUT: RequestHandler = async ({ locals, params, request }) => {
  try {
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid product ID')
    const { db, product, listings } = await loadEditableProduct(params.id, locals ?? ({} as App.Locals))
    const body = await parseJsonBody(request, PutImageSchema)

    let imageUrl: string | null
    if (body.imageDataUrl !== undefined) {
      const m = /^data:(image\/(?:png|jpe?g|webp|avif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(body.imageDataUrl.trim())
      if (!m) throw new ApiError(400, 'Uploaded photo must be a PNG, JPEG, WebP, or AVIF base64 data URL')
      imageUrl = `data:${m[1]!.toLowerCase()};base64,${m[2]!.replace(/\s+/g, '')}`
    } else if (body.imageUrl) {
      const check = validatePublicHttpUrl(body.imageUrl)
      if (!check.ok) throw new ApiError(400, `Image URL not allowed: ${check.reason}`)
      imageUrl = check.url.toString()
    } else {
      imageUrl = null
    }

    const saved = await saveImage(db, product, listings, imageUrl)
    return apiOk({ found: Boolean(imageUrl), imageUrl, imageSource: body.imageDataUrl ? 'upload' : 'user_url', product: saved })
  } catch (err) {
    return handleApiError(err, 'PUT /api/products/[id]/find-image')
  }
}
