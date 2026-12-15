/**
 * Catalog-specific client helpers (visual product cards, image discovery, AI product discovery).
 * Kept separate from `api.ts` so the catalog overhaul has no edit coupling with the shared client.
 */
import type { AgentTraceEntry } from '@meal-plan/ai'
import { ApiError, type ProductDTO } from './api'

export type CatalogProductDTO = ProductDTO & { proteinPer100Kcal?: number }

export type CatalogSort = 'newest' | 'protein' | 'calories' | 'density'

export interface DiscoveryIdea {
  label: string
  prompt: string
}

/** 1-click AI discovery chips (prompts only — the agent researches real products live; nothing hardcoded). */
export const DISCOVERY_IDEAS: DiscoveryIdea[] = [
  { label: 'Low-cal coffee creamer alternatives', prompt: 'Find low-calorie, low-sugar coffee creamer alternatives' },
  { label: 'High-protein grab-and-go snacks', prompt: 'Find high-protein grab-and-go snacks with at least 15g protein' },
  { label: 'Zero-sugar BBQ & marinades', prompt: 'Find zero-sugar BBQ sauces and marinades' },
  { label: 'High-fiber bread & tortillas', prompt: 'Find high-fiber, low-calorie bread and tortilla options' },
  { label: 'Healthy pasta swaps', prompt: 'Find healthy high-protein or high-fiber pasta swaps' },
  { label: 'Protein-packed yogurts', prompt: 'Find the best high-protein, low-sugar yogurt options' },
]

export interface ResearchProductsResponse {
  ok: boolean
  response?: string
  productCards?: CatalogProductDTO[]
  products?: CatalogProductDTO[]
  trace?: AgentTraceEntry[]
  discovery?: boolean
  jobId?: string | null
  via?: string
  warning?: string
  error?: string
}

export interface FindImageResponse {
  ok: boolean
  found: boolean
  imageUrl?: string | null
  imageSource?: string
  message?: string
  product?: CatalogProductDTO
}

async function catalogRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const res = await fetch(path, { credentials: 'include', ...init, headers })
  const isJson = (res.headers.get('content-type') ?? '').includes('application/json')
  const payload: unknown = isJson ? await res.json().catch(() => ({})) : await res.text().catch(() => '')
  if (!res.ok) {
    const msg =
      payload && typeof payload === 'object' && typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `Request failed (${res.status})`
    throw new ApiError(msg, res.status, payload)
  }
  return payload as T
}

export const catalogApi = {
  getProduct(id: string) {
    return catalogRequest<{ ok: boolean; product: CatalogProductDTO }>(`/api/products/${encodeURIComponent(id)}`)
  },

  deleteProduct(id: string) {
    return catalogRequest<{ ok: boolean; deletedId: string }>(`/api/products/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  /** Ask the server to discover / refresh a real photo (OpenFoodFacts → store page → SearXNG images). */
  findProductImage(id: string, opts: { sourceUrl?: string } = {}) {
    return catalogRequest<FindImageResponse>(`/api/products/${encodeURIComponent(id)}/find-image`, {
      method: 'POST',
      body: JSON.stringify(opts),
    })
  },

  /** Set a user-supplied image URL, an uploaded photo (data URL), or clear it with `{ imageUrl: null }`. */
  setProductImage(id: string, body: { imageUrl?: string | null; imageDataUrl?: string }) {
    return catalogRequest<FindImageResponse>(`/api/products/${encodeURIComponent(id)}/find-image`, {
      method: 'PUT',
      body: JSON.stringify(body),
    })
  },

  researchProducts(body: { query: string; householdId?: string | null; mode?: 'auto' | 'single' | 'discover' }) {
    return catalogRequest<ResearchProductsResponse>('/api/products/research', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },
}

/** Same-origin proxied URL for external product images (avoids hotlink blocking / CORS). */
export function productImageSrc(url: string | null | undefined): string | null {
  const raw = url?.trim()
  if (!raw) return null
  if (/^https?:\/\//i.test(raw)) return `/api/products/image-proxy?url=${encodeURIComponent(raw)}`
  return raw
}

export function storeChipsFor(p: ProductDTO): Array<{ chain: string; priceCents?: number | null; url?: string | null }> {
  if (p.stores && p.stores.length > 0) return p.stores
  return (p.listings ?? []).map((l) => ({
    chain: l.chain ?? l.chainSlug,
    priceCents: l.salePriceCents ?? l.priceCents ?? null,
    url: l.url ?? l.productUrl ?? null,
  }))
}

/** ProductDTO → @meal-plan/ui ProductCardData including imageUrl + category for the visual banner. */
export function toCatalogCardData(p: ProductDTO) {
  return {
    id: p.id,
    name: p.name,
    brand: p.brand,
    category: p.category,
    imageUrl: p.imageUrl ?? null,
    servingSizeText: p.servingSizeText || '1 serving',
    calories: p.calories,
    proteinG: p.proteinG,
    carbsG: p.carbsG,
    fatG: p.fatG,
    fiberG: p.fiberG,
    sugarG: p.sugarG ?? null,
    addedSugarG: p.addedSugarG,
    sodiumMg: p.sodiumMg,
    upc: p.upc,
    novaGroup: p.novaGroup,
    ingredientFlags: p.ingredientFlags ?? [],
    verified: p.verified,
    source: p.source,
    stores: storeChipsFor(p),
  }
}

export function proteinDensityOf(p: Pick<ProductDTO, 'calories' | 'proteinG'>): number {
  return p.calories > 0 ? Math.round((p.proteinG / p.calories) * 1000) / 10 : 0
}

/** Client-side sort; `newest` keeps the server order (verified + updatedAt desc). */
export function sortCatalogProducts<T extends ProductDTO>(list: T[], sort: CatalogSort): T[] {
  if (sort === 'newest') return list
  const copy = [...list]
  if (sort === 'protein') copy.sort((a, b) => b.proteinG - a.proteinG)
  else if (sort === 'calories') copy.sort((a, b) => a.calories - b.calories)
  else if (sort === 'density') copy.sort((a, b) => proteinDensityOf(b) - proteinDensityOf(a))
  return copy
}

/** Ingredient-list highlighting: splits ingredients and tags seed oils, sweeteners, UPF markers & allergens. */
const INGREDIENT_MARKERS: Array<{ re: RegExp; kind: 'seed_oil' | 'sweetener' | 'upf' | 'allergen' | 'sugar' }> = [
  { re: /\b(canola|soybean|sunflower|safflower|corn|cottonseed|grapeseed|rice bran|vegetable)\s+oil\b/i, kind: 'seed_oil' },
  { re: /\b(sucralose|aspartame|acesulfame|saccharin|neotame|advantame|erythritol|xylitol|sorbitol|maltitol|stevia|monk fruit|allulose)\b/i, kind: 'sweetener' },
  { re: /\b(high fructose corn syrup|corn syrup|cane sugar|sugar|dextrose|maltodextrin|fructose|glucose syrup|brown rice syrup|honey|agave)\b/i, kind: 'sugar' },
  { re: /\b(carrageenan|gellan|xanthan|guar|cellulose gum|mono-? ?and diglycerides|polysorbate|natural flavors?|artificial flavors?|modified (food )?starch|soy lecithin|sodium benzoate|potassium sorbate|red \d+|yellow \d+|blue \d+|dipotassium phosphate|disodium phosphate|caramel color|tbhq|bha|bht)\b/i, kind: 'upf' },
  { re: /\b(milk|cream|whey|casein|egg|peanut|almond|cashew|walnut|pecan|hazelnut|soy|wheat|gluten|fish|shellfish|shrimp|sesame)\b/i, kind: 'allergen' },
]

export type IngredientMarkerKind = (typeof INGREDIENT_MARKERS)[number]['kind'] | null

export function splitIngredients(text: string | null | undefined): Array<{ text: string; kind: IngredientMarkerKind }> {
  if (!text?.trim()) return []
  const parts: string[] = []
  let depth = 0
  let buf = ''
  for (const ch of text.replace(/^ingredients:\s*/i, '')) {
    if (ch === '(' || ch === '[') depth += 1
    if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    if ((ch === ',' || ch === ';') && depth === 0) {
      if (buf.trim()) parts.push(buf.trim())
      buf = ''
    } else {
      buf += ch
    }
  }
  if (buf.trim()) parts.push(buf.trim().replace(/\.$/, ''))
  return parts.map((part) => ({ text: part, kind: INGREDIENT_MARKERS.find((m) => m.re.test(part))?.kind ?? null }))
}

/** Reads an image file, downsizes it (max side `maxDim`), and returns a compact JPEG/WebP data URL for upload. */
export async function fileToResizedDataUrl(file: File, maxDim = 900, quality = 0.85): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Please choose an image file')
  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Could not read that image'))
      el.src = objectUrl
    })
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
    const w = Math.max(1, Math.round((img.naturalWidth || maxDim) * scale))
    const h = Math.max(1, Math.round((img.naturalHeight || maxDim) * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas is not available in this browser')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    return canvas.toDataURL('image/jpeg', quality)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}
