import type { BackgroundMessage, WalmartPayloadItem } from './shared'

interface CartBridgeMessage {
  type?: string
  listId?: string
  listTitle?: string
  items?: Array<{
    id?: string
    itemId?: string
    name?: string
    quantity?: number
    unit?: string
    aisle?: string | null
    estimatedPriceCents?: number | null
    storeSku?: string | null
    storeItemUrl?: string | null
    searchUrl?: string | null
    checked?: boolean
    notes?: string | null
  }>
}

window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data || typeof event.data !== 'object') return
  const msg = event.data as CartBridgeMessage
  if (msg.type !== 'MEAL_PLAN_LOAD_WALMART_CART' || !msg.listId || !Array.isArray(msg.items)) return

  const normalizedItems: WalmartPayloadItem[] = msg.items
    .filter((i) => typeof i.name === 'string' && i.name.trim().length > 0)
    .map((i, idx) => ({
      id: String(i.itemId ?? i.id ?? `item-${idx}`),
      name: String(i.name).trim(),
      quantity: Math.max(1, Math.round(Number(i.quantity) || 1)),
      unit: typeof i.unit === 'string' && i.unit.trim() ? i.unit.trim() : 'each',
      aisle: typeof i.aisle === 'string' ? i.aisle : null,
      estimatedPriceCents: typeof i.estimatedPriceCents === 'number' ? i.estimatedPriceCents : null,
      storeSku: typeof i.storeSku === 'string' ? i.storeSku : null,
      storeItemUrl: typeof i.storeItemUrl === 'string' ? i.storeItemUrl : null,
      targetUrl:
        typeof i.storeItemUrl === 'string' && i.storeItemUrl
          ? i.storeItemUrl
          : typeof i.searchUrl === 'string' && i.searchUrl
            ? i.searchUrl
            : `https://www.walmart.com/search?q=${encodeURIComponent(String(i.name).trim())}`,
      checked: Boolean(i.checked),
      notes: typeof i.notes === 'string' ? i.notes : null,
    }))

  const bgMsg: BackgroundMessage = {
    type: 'START_CART_LOAD',
    listId: msg.listId,
    listTitle: msg.listTitle || 'Nomkin Grocery List',
    items: normalizedItems,
  }

  void chrome.runtime
    .sendMessage(bgMsg)
    .then(() => {
      window.postMessage({ type: 'MEAL_PLAN_LOAD_WALMART_CART_ACK', ok: true, listId: msg.listId }, window.location.origin)
    })
    .catch((err) => {
      window.postMessage(
        {
          type: 'MEAL_PLAN_LOAD_WALMART_CART_ACK',
          ok: false,
          error: err instanceof Error ? err.message : 'Extension unreachable',
        },
        window.location.origin,
      )
    })
})
