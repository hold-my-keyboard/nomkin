export interface ApprovedStore {
  id: string
  name: string
  chainSlug: string
  storeRole: 'primary' | 'bulk' | 'deals' | 'farmers_market' | 'specialty' | 'delivery'
  distanceMiles?: number | null
}

export interface ShoppingCandidateItem {
  id: string
  name: string
  quantity: number
  isBulkStaple?: boolean
  isSeasonalProduce?: boolean
  listings: Array<{
    storeId?: string | null
    chainSlug: string
    priceCents: number
    salePriceCents?: number | null
    productUrl?: string | null
    storeProductId?: string | null
  }>
}

export interface AssignedHaulItem {
  itemId: string
  name: string
  quantity: number
  storeId: string
  storeName: string
  chainSlug: string
  unitPriceCents: number | null
  reason: string
  deepLinkUrl: string | null
  storeProductId: string | null
}

export function buildStoreSearchDeepLink(chainSlug: string, query: string, storeProductId?: string | null): string {
  const q = encodeURIComponent(query)
  switch (chainSlug) {
    case 'walmart':
      return storeProductId ? `https://www.walmart.com/ip/${encodeURIComponent(storeProductId)}` : `https://www.walmart.com/search?q=${q}`
    case 'costco':
      return `https://www.costco.com/CatalogSearch?keyword=${q}`
    case 'martins':
      return `https://www.martins-supermarkets.com/shop/search?q=${q}`
    case 'meijer':
      return `https://www.meijer.com/shopping/search.html?text=${q}`
    case 'aldi':
      return `https://new.aldi.us/results?q=${q}`
    default:
      return `https://www.google.com/search?q=${encodeURIComponent(`${chainSlug} ${query}`)}`
  }
}

/**
 * Splits a household shopping list strictly across the user's Approved Stores using
 * lowest verified sale/regular price first, then bulk/seasonal/primary store roles.
 */
export function splitShoppingHaulByApprovedStores(
  items: readonly ShoppingCandidateItem[],
  approvedStores: readonly ApprovedStore[],
): AssignedHaulItem[] {
  if (!approvedStores.length) return []

  const byChain = new Map<string, ApprovedStore>()
  for (const s of approvedStores) byChain.set(s.chainSlug, s)

  const primary = approvedStores.find((s) => s.storeRole === 'primary') ?? approvedStores[0]!
  const bulk = approvedStores.find((s) => s.storeRole === 'bulk')
  const market = approvedStores.find((s) => s.storeRole === 'farmers_market')

  return items.map((item) => {
    const eligibleListings = item.listings
      .map((l) => ({
        listing: l,
        store: (l.storeId ? approvedStores.find((s) => s.id === l.storeId) : undefined) ?? byChain.get(l.chainSlug),
        effectivePrice: l.salePriceCents ?? l.priceCents,
      }))
      .filter((x): x is { listing: typeof x.listing; store: ApprovedStore; effectivePrice: number } => Boolean(x.store))
      .sort((a, b) => a.effectivePrice - b.effectivePrice)

    if (eligibleListings.length > 0) {
      const best = eligibleListings[0]!
      const onSale = best.listing.salePriceCents !== null && best.listing.salePriceCents !== undefined
      return {
        itemId: item.id,
        name: item.name,
        quantity: item.quantity,
        storeId: best.store.id,
        storeName: best.store.name,
        chainSlug: best.store.chainSlug,
        unitPriceCents: best.effectivePrice,
        reason: onSale ? `Active sale at ${best.store.name}` : `Lowest verified price at ${best.store.name}`,
        deepLinkUrl: best.listing.productUrl ?? buildStoreSearchDeepLink(best.store.chainSlug, item.name, best.listing.storeProductId),
        storeProductId: best.listing.storeProductId ?? null,
      }
    }

    const chosen = item.isSeasonalProduce && market ? market : item.isBulkStaple && bulk ? bulk : primary
    const reason =
      chosen === market
        ? 'Seasonal local produce'
        : chosen === bulk
          ? 'Bulk warehouse staple'
          : 'Default primary grocer'

    return {
      itemId: item.id,
      name: item.name,
      quantity: item.quantity,
      storeId: chosen.id,
      storeName: chosen.name,
      chainSlug: chosen.chainSlug,
      unitPriceCents: null,
      reason,
      deepLinkUrl: buildStoreSearchDeepLink(chosen.chainSlug, item.name),
      storeProductId: null,
    }
  })
}
