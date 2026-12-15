/**
 * Mobile product lookups that preserve `imageUrl` + `servingWeightGrams`.
 *
 * The shared `m/_lib/api.ts` normalizer drops those fields, so the catalog / barcode sheets call the
 * same endpoints here and map rows locally. Shapes mirror `m/_lib/api.ts` (`ProductCardData`) plus extras.
 */
import type { ProductCardData } from '../_lib/types'

export type MobileProduct = ProductCardData & {
  imageUrl: string | null
  servingWeightGrams: number | null
}

type Raw = Record<string, unknown>

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) ? n : 0
}

function str(...vals: unknown[]): string | null {
  for (const v of vals) if (typeof v === 'string' && v.trim()) return v.trim()
  return null
}

function isRaw(v: unknown): v is Raw {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v))
}

export function toMobileProduct(raw: Raw): MobileProduct {
  const rawStores = Array.isArray(raw.stores)
    ? raw.stores
    : Array.isArray(raw.listings)
      ? raw.listings
      : Array.isArray(raw.storeListings)
        ? raw.storeListings
        : []
  const servingGrams = num(raw.servingWeightGrams ?? raw.serving_weight_grams)
  const flags = Array.isArray(raw.ingredientFlags)
    ? raw.ingredientFlags
    : Array.isArray(raw.ingredient_flags)
      ? raw.ingredient_flags
      : []
  return {
    id: String(raw.id ?? crypto.randomUUID()),
    name: String(raw.name ?? 'Unnamed Product'),
    brand: typeof raw.brand === 'string' ? raw.brand : null,
    servingSizeText: String(raw.servingSizeText ?? raw.serving_size_text ?? '1 serving'),
    calories: num(raw.calories),
    proteinG: num(raw.proteinG ?? raw.protein_g),
    carbsG: num(raw.carbsG ?? raw.carbs_g),
    fatG: num(raw.fatG ?? raw.fat_g),
    fiberG: num(raw.fiberG ?? raw.fiber_g),
    addedSugarG: num(raw.addedSugarG ?? raw.added_sugar_g),
    sodiumMg: num(raw.sodiumMg ?? raw.sodium_mg),
    upc: typeof raw.upc === 'string' ? raw.upc : null,
    novaGroup:
      typeof raw.novaGroup === 'number' ? raw.novaGroup : typeof raw.nova_group === 'number' ? raw.nova_group : null,
    ingredientFlags: flags.map(String),
    verified: Boolean(raw.verified),
    source: typeof raw.source === 'string' ? raw.source : undefined,
    stores: rawStores.filter(isRaw).map((s) => ({
      chain: String(s.chain ?? s.chainSlug ?? s.chain_slug ?? 'store'),
      priceCents:
        typeof s.salePriceCents === 'number'
          ? s.salePriceCents
          : typeof s.priceCents === 'number'
            ? s.priceCents
            : typeof s.price_cents === 'number'
              ? s.price_cents
              : null,
      url: typeof s.url === 'string' ? s.url : typeof s.productUrl === 'string' ? s.productUrl : null,
    })),
    imageUrl: str(raw.imageUrl, raw.image_url, raw.thumbnailUrl, raw.thumbnail_url),
    servingWeightGrams: servingGrams > 0 ? servingGrams : null,
  }
}

async function getJson(url: string, init?: RequestInit): Promise<{ ok: boolean; data: Raw | null; error?: string }> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body ? { 'content-type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    })
    const text = await res.text()
    let data: Raw | null = null
    try {
      const parsed: unknown = text ? JSON.parse(text) : null
      data = isRaw(parsed) ? parsed : null
    } catch {
      data = null
    }
    if (!res.ok) {
      const msg = str(data?.message, data?.error) ?? `Request failed (${res.status})`
      return { ok: false, data, error: msg }
    }
    return { ok: true, data }
  } catch (err) {
    return { ok: false, data: null, error: err instanceof Error ? err.message : 'Network error' }
  }
}

export async function searchMobileProducts(
  query: string,
  filters?: { minProtein?: number; maxCal?: number; flag?: string },
): Promise<{ products: MobileProduct[]; error?: string }> {
  const qs = new URLSearchParams()
  if (query.trim()) qs.set('q', query.trim())
  if (filters?.minProtein) qs.set('minProtein', String(filters.minProtein))
  if (filters?.maxCal) qs.set('maxCal', String(filters.maxCal))
  if (filters?.flag) qs.set('flag', filters.flag)
  const res = await getJson(`/api/products/search?${qs.toString()}`)
  if (!res.ok || !res.data) return { products: [], error: res.error }
  const list = Array.isArray(res.data.products)
    ? res.data.products
    : Array.isArray(res.data.hits)
      ? res.data.hits
      : Array.isArray(res.data.items)
        ? res.data.items
        : []
  return { products: list.filter(isRaw).map(toMobileProduct) }
}

export async function lookupMobileBarcode(
  upc: string,
): Promise<{ product: MobileProduct | null; source?: string; error?: string }> {
  const clean = upc.replace(/[^0-9A-Za-z]/g, '')
  if (!clean) return { product: null, error: 'Enter a valid UPC or EAN barcode' }
  const res = await getJson(`/api/products/barcode/${encodeURIComponent(clean)}`)
  if (!res.ok || !res.data) return { product: null, error: res.error ?? 'Barcode not found' }
  const raw = res.data.product ?? res.data.item ?? null
  if (!isRaw(raw) || !raw.name) {
    return { product: null, error: str(res.data.error) ?? 'No matching product found for this UPC.' }
  }
  return { product: toMobileProduct(raw), source: str(res.data.source) ?? undefined }
}

export async function researchMobileProduct(
  query: string,
  householdId?: string,
): Promise<{ products: MobileProduct[]; response?: string; error?: string }> {
  const res = await getJson('/api/products/research', {
    method: 'POST',
    body: JSON.stringify({ query, householdId }),
  })
  if (!res.ok || !res.data) return { products: [], error: res.error }
  const cards = Array.isArray(res.data.productCards) ? res.data.productCards : res.data.product ? [res.data.product] : []
  return { products: cards.filter(isRaw).map(toMobileProduct), response: str(res.data.response) ?? undefined }
}

/** Route external images through the SSRF-safe server proxy (used as a fallback when hotlinking fails). */
export function proxiedImageUrl(src: string): string | null {
  if (!/^https?:\/\//i.test(src)) return null
  return `/api/products/image-proxy?url=${encodeURIComponent(src)}`
}
