import type { RequestHandler } from './$types'
import { localStores, productStoreListings, shoppingListItems, shoppingLists } from '@meal-plan/db'
import { buildStoreSearchDeepLink } from '@meal-plan/stores'
import { asc, eq, inArray } from 'drizzle-orm'
import { getDb } from '$lib/server/db'
import {
  ApiError,
  apiOk,
  buildExtensionCorsHeaders,
  handleApiError,
  isUuid,
} from '$lib/server/http'

export const OPTIONS: RequestHandler = async ({ request }) => {
  return new Response(null, {
    status: 204,
    headers: buildExtensionCorsHeaders(request),
  })
}

export const GET: RequestHandler = async ({ locals, params, request, url }) => {
  const corsHeaders = buildExtensionCorsHeaders(request)
  try {
    if (!isUuid(params.id)) {
      throw new ApiError(400, 'Invalid shopping list ID (UUID required)')
    }

    const db = getDb()
    const [list] = await db
      .select()
      .from(shoppingLists)
      .where(eq(shoppingLists.id, params.id))
      .limit(1)

    if (!list) {
      throw new ApiError(404, 'Shopping list not found')
    }

    // If caller is authenticated, enforce household isolation strictly
    if (locals.user && locals.householdId && list.householdId !== locals.householdId) {
      throw new ApiError(403, 'This shopping list belongs to a different household')
    }

    const includeChecked = url.searchParams.get('includeChecked') === 'true'
    const storeFilter = (url.searchParams.get('store') || 'walmart').toLowerCase()

    const [items, stores] = await Promise.all([
      db
        .select()
        .from(shoppingListItems)
        .where(eq(shoppingListItems.listId, list.id))
        .orderBy(asc(shoppingListItems.aisle), asc(shoppingListItems.name)),
      db.select().from(localStores).where(eq(localStores.householdId, list.householdId)),
    ])

    const storeMap = new Map(stores.map((s) => [s.id, s]))
    const productIds = [
      ...new Set(items.map((i) => i.productId).filter((id): id is string => Boolean(id))),
    ]
    const walmartListings =
      productIds.length > 0
        ? await db
            .select()
            .from(productStoreListings)
            .where(inArray(productStoreListings.productId, productIds))
        : []

    const walmartListingByProduct = new Map<string, typeof productStoreListings.$inferSelect>()
    for (const l of walmartListings) {
      if (l.chainSlug.toLowerCase() === storeFilter) {
        walmartListingByProduct.set(l.productId, l)
      }
    }

    const mapped = items
      .filter((item) => includeChecked || !item.checked)
      .map((item) => {
        const assignedStore = item.assignedStoreId ? storeMap.get(item.assignedStoreId) : undefined
        const listing = item.productId ? walmartListingByProduct.get(item.productId) : undefined
        const chainSlug = assignedStore?.chainSlug?.toLowerCase() ?? (listing ? storeFilter : null)
        const storeSku = item.storeSku ?? listing?.storeProductId ?? null
        const directUrl =
          item.storeItemUrl ??
          listing?.productUrl ??
          (storeSku && storeFilter === 'walmart'
            ? `https://www.walmart.com/ip/${encodeURIComponent(storeSku)}`
            : null)
        const searchUrl = buildStoreSearchDeepLink(storeFilter, item.name, storeSku)

        return {
          id: item.id,
          itemId: item.id,
          name: item.name,
          quantity: Math.max(1, Math.round(item.quantity)),
          unit: item.unit ?? 'each',
          aisle: item.aisle ?? 'General',
          estimatedPriceCents: item.estimatedPriceCents ?? listing?.salePriceCents ?? listing?.priceCents ?? null,
          checked: item.checked,
          notes: item.notes ?? null,
          storeName: assignedStore?.name ?? null,
          chainSlug,
          storeSku,
          productUrl: directUrl,
          storeItemUrl: directUrl ?? searchUrl,
          searchUrl,
        }
      })

    const storeMatched = mapped.filter(
      (i) =>
        i.chainSlug === storeFilter ||
        (i.storeItemUrl?.toLowerCase().includes(`${storeFilter}.com`) ?? false),
    )

    // If user hasn't run haul optimization yet, still expose items with clean Walmart search/item URLs
    const targetItems = storeMatched.length > 0 ? storeMatched : mapped
    const estimatedTotalCents = targetItems.reduce(
      (sum, i) => sum + Math.round((i.estimatedPriceCents ?? 0) * i.quantity),
      0,
    )

    return apiOk(
      {
        listId: list.id,
        listTitle: list.title,
        title: list.title,
        status: list.status,
        weekStartDate: list.weekStartDate,
        store: storeFilter,
        storeName: storeFilter === 'walmart' ? 'Walmart' : storeFilter,
        cartUrl:
          storeFilter === 'walmart' ? 'https://www.walmart.com/cart' : undefined,
        items: targetItems,
        walmartItems: targetItems,
        allItemsCount: mapped.length,
        estimatedTotalCents,
        generatedAt: new Date().toISOString(),
      },
      200,
      corsHeaders,
    )
  } catch (err) {
    return handleApiError(err, 'GET /api/shopping-lists/[id]/extension-payload', corsHeaders)
  }
}
