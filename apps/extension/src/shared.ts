export interface ExtensionConfig {
  appUrl: string
  listId: string
}

export interface WalmartPayloadItem {
  id: string
  name: string
  quantity: number
  unit: string
  aisle: string | null
  estimatedPriceCents: number | null
  storeSku: string | null
  storeItemUrl: string | null
  targetUrl: string
  checked: boolean
  notes: string | null
}

export interface NormalizedExtensionPayload {
  listId: string
  listTitle: string
  storeName: string
  items: WalmartPayloadItem[]
}

export type ItemProgressStatus =
  | 'pending'
  | 'navigating'
  | 'adding'
  | 'added'
  | 'needs_action'
  | 'skipped'
  | 'failed'

export interface TrackedCartItem extends WalmartPayloadItem {
  status: ItemProgressStatus
  addedQuantity?: number
  note?: string
}

export type JobPhase =
  | 'idle'
  | 'running'
  | 'paused_auth'
  | 'paused_verification'
  | 'completed'
  | 'cancelled'
  | 'error'

export interface CartLoadJobState {
  status: JobPhase
  tabId: number | null
  listId: string
  listTitle: string
  currentIndex: number
  items: TrackedCartItem[]
  message: string
  updatedAt: number
}

export type ContentAddStatus =
  | 'added'
  | 'needs_signin'
  | 'needs_verification'
  | 'out_of_stock'
  | 'needs_action'
  | 'failed'

export interface ContentAddResult {
  status: ContentAddStatus
  addedQuantity?: number
  reason?: string
}

export type BackgroundMessage =
  | { type: 'GET_JOB_STATE' }
  | { type: 'START_CART_LOAD'; listId: string; listTitle: string; items: WalmartPayloadItem[] }
  | { type: 'RESUME_CART_LOAD' }
  | { type: 'SKIP_CURRENT_ITEM' }
  | { type: 'CANCEL_CART_LOAD' }
  | { type: 'FOCUS_WALMART_TAB' }
  | { type: 'OPEN_WALMART_CART' }

export type ContentMessage = {
  type: 'WALMART_ADD_ITEM'
  item: WalmartPayloadItem
}

export const STORAGE_KEYS = {
  config: 'mealPlanExtConfig',
  jobState: 'mealPlanCartJobState',
} as const

export const DEFAULT_CONFIG: ExtensionConfig = {
  appUrl: 'http://localhost:5173',
  listId: '',
}

export const WALMART_CART_URL = 'https://www.walmart.com/cart'

export function normalizeAppUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return DEFAULT_CONFIG.appUrl
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (trimmed.startsWith('localhost') || trimmed.startsWith('127.0.0.1')) {
    return `http://${trimmed}`
  }
  return `https://${trimmed}`
}

export function isSafeWalmartUrl(url: string | null | undefined): boolean {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && (parsed.hostname === 'www.walmart.com' || parsed.hostname === 'walmart.com')
  } catch {
    return false
  }
}

export function resolveWalmartItemUrl(item: {
  name: string
  storeItemUrl?: string | null
  storeSku?: string | null
}): string {
  if (isSafeWalmartUrl(item.storeItemUrl)) {
    return item.storeItemUrl!
  }
  const sku = item.storeSku?.trim()
  if (sku && /^[a-zA-Z0-9_-]{3,40}$/.test(sku)) {
    return `https://www.walmart.com/ip/${encodeURIComponent(sku)}`
  }
  return `https://www.walmart.com/search?q=${encodeURIComponent(item.name.trim())}`
}

function asNumber(val: unknown, fallback: number): number {
  const n = typeof val === 'number' ? val : Number(val)
  return Number.isFinite(n) ? n : fallback
}

export function normalizeExtensionPayload(raw: unknown, fallbackListId: string): NormalizedExtensionPayload {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const listObj = (obj.list && typeof obj.list === 'object' ? obj.list : null) as Record<string, unknown> | null

  const listId = String(obj.listId ?? listObj?.id ?? fallbackListId)
  const listTitle = String(obj.listTitle ?? obj.title ?? listObj?.title ?? 'Nomkin Shopping List')
  const storeName = String(obj.storeName ?? obj.store ?? 'Walmart')

  const rawItems = Array.isArray(obj.items)
    ? obj.items
    : Array.isArray(obj.walmartItems)
      ? obj.walmartItems
      : []

  const items: WalmartPayloadItem[] = rawItems
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry, idx) => {
      const name = String(entry.name ?? entry.title ?? `Item ${idx + 1}`).trim()
      const storeSku =
        typeof entry.storeSku === 'string'
          ? entry.storeSku
          : typeof entry.storeProductId === 'string'
            ? entry.storeProductId
            : typeof entry.walmartItemId === 'string'
              ? entry.walmartItemId
              : null
      const storeItemUrl =
        typeof entry.storeItemUrl === 'string'
          ? entry.storeItemUrl
          : typeof entry.productUrl === 'string'
            ? entry.productUrl
            : typeof entry.url === 'string'
              ? entry.url
              : null

      return {
        id: String(entry.id ?? entry.itemId ?? `item-${idx}`),
        name,
        quantity: Math.max(1, Math.round(asNumber(entry.quantity, 1))),
        unit: typeof entry.unit === 'string' && entry.unit.trim() ? entry.unit.trim() : 'each',
        aisle: typeof entry.aisle === 'string' && entry.aisle.trim() ? entry.aisle.trim() : null,
        estimatedPriceCents:
          typeof entry.estimatedPriceCents === 'number'
            ? entry.estimatedPriceCents
            : typeof entry.priceCents === 'number'
              ? entry.priceCents
              : null,
        storeSku,
        storeItemUrl,
        targetUrl: resolveWalmartItemUrl({ name, storeItemUrl, storeSku }),
        checked: Boolean(entry.checked),
        notes: typeof entry.notes === 'string' ? entry.notes : null,
      }
    })

  return { listId, listTitle, storeName, items }
}

export function formatCents(cents: number | null | undefined): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return '—'
  return `$${(cents / 100).toFixed(2)}`
}
