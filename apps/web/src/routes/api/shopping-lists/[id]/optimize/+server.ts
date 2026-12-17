import type { RequestHandler } from './$types'
import {
  localStores,
  productStoreListings,
  shoppingListItems,
  shoppingLists,
  storeDeals,
} from '@meal-plan/db'
import { estimateShoppingLineTotalCents } from '@meal-plan/domain'
import {
  getSeasonalProduceForMonth,
  splitShoppingHaulByApprovedStores,
  type ApprovedStore,
  type ShoppingCandidateItem,
} from '@meal-plan/stores'
import { and, eq, inArray } from 'drizzle-orm'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid } from '$lib/server/http'

const BULK_KEYWORDS = [
  'bulk',
  'pack',
  'case',
  'kirkland',
  'rotisserie',
  'chicken breast',
  'protein shake',
  'fairlife',
  'greek yogurt',
  'oats',
  'rice',
  'paper towels',
  'olive oil',
  'coffee beans',
]

export const POST: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid shopping list ID')
    const db = getDb()

    const [list] = await db
      .select()
      .from(shoppingLists)
      .where(and(eq(shoppingLists.id, params.id), eq(shoppingLists.householdId, householdId)))
      .limit(1)

    if (!list) throw new ApiError(404, 'Shopping list not found')

    const approvedStoreRows = await db
      .select()
      .from(localStores)
      .where(and(eq(localStores.householdId, householdId), eq(localStores.approved, true)))

    if (approvedStoreRows.length === 0) {
      throw new ApiError(
        400,
        'No Approved Stores found for your household. Approve at least one local store before optimizing your haul.',
        { code: 'NO_APPROVED_STORES' },
      )
    }

    const items = await db
      .select()
      .from(shoppingListItems)
      .where(eq(shoppingListItems.listId, list.id))

    if (items.length === 0) {
      return apiOk({
        listId: list.id,
        assignments: [],
        byStore: [],
        totalEstimatedCents: 0,
      })
    }

    const productIds = [
      ...new Set(items.map((i) => i.productId).filter((id): id is string => Boolean(id))),
    ]

    const [listings, deals] = await Promise.all([
      productIds.length > 0
        ? db
            .select()
            .from(productStoreListings)
            .where(inArray(productStoreListings.productId, productIds))
        : Promise.resolve([]),
      db.select().from(storeDeals).where(eq(storeDeals.householdId, householdId)),
    ])

    const approvedStores: ApprovedStore[] = approvedStoreRows.map((s) => ({
      id: s.id,
      name: s.name,
      chainSlug: s.chainSlug,
      storeRole: s.storeRole,
      distanceMiles: s.distanceMiles,
    }))
    const storeById = new Map(approvedStores.map((s) => [s.id, s]))

    const approvedStoreIds = new Set(approvedStores.map((s) => s.id))
    const listingsByProduct = new Map<string, Array<typeof productStoreListings.$inferSelect>>()
    for (const l of listings) {
      if (l.storeId && !approvedStoreIds.has(l.storeId)) continue
      const arr = listingsByProduct.get(l.productId) ?? []
      arr.push(l)
      listingsByProduct.set(l.productId, arr)
    }

    const now = Date.now()
    const activeDeals = deals.filter((d) => !d.endsAt || d.endsAt.getTime() >= now)
    const seasonalProduce = getSeasonalProduceForMonth(new Date().getMonth() + 1)

    const candidates: ShoppingCandidateItem[] = items.map((item) => {
      const lower = item.name.toLowerCase()
      const isSeasonalProduce = seasonalProduce.some((p) => lower.includes(p.toLowerCase()))
      const isBulkStaple =
        item.quantity >= 3 || BULK_KEYWORDS.some((kw) => lower.includes(kw))

      const productListings = item.productId ? (listingsByProduct.get(item.productId) ?? []) : []
      const mappedListings = productListings
        .filter((l) => typeof l.priceCents === 'number' || typeof l.salePriceCents === 'number')
        .map((l) => ({
          storeId: l.storeId,
          chainSlug: l.chainSlug,
          priceCents: l.priceCents ?? l.salePriceCents ?? 0,
          salePriceCents: l.salePriceCents,
          productUrl: l.productUrl,
          storeProductId: l.storeProductId,
        }))

      // Merge any active household deal that matches by productId or title substring
      for (const deal of activeDeals) {
        if (!deal.storeId || typeof deal.dealPriceCents !== 'number') continue
        const store = storeById.get(deal.storeId)
        if (!store) continue
        const matches =
          (item.productId && deal.productId === item.productId) ||
          deal.title.toLowerCase().includes(lower) ||
          lower.includes(deal.title.toLowerCase())
        if (matches) {
          mappedListings.push({
            storeId: store.id,
            chainSlug: store.chainSlug,
            priceCents: deal.regularPriceCents ?? deal.dealPriceCents,
            salePriceCents: deal.dealPriceCents,
            productUrl: deal.dealUrl,
            storeProductId: null,
          })
        }
      }

      return {
        id: item.id,
        name: item.name,
        quantity: item.quantity,
        isBulkStaple,
        isSeasonalProduce,
        listings: mappedListings,
      }
    })

    const assignments = splitShoppingHaulByApprovedStores(candidates, approvedStores)

    const itemMetaById = new Map(
      items.map((i) => [
        i.id,
        {
          unit: i.unit ?? 'each',
          sourceRecipeId: i.sourceRecipeId ?? null,
          sourceMealPlanEntryId: i.sourceMealPlanEntryId ?? null,
          canonicalKey: i.canonicalKey ?? null,
        },
      ]),
    )

    // Persist assignments atomically inside a transaction
    await db.transaction(async (tx) => {
      for (const assignment of assignments) {
        const meta = itemMetaById.get(assignment.itemId)
        await tx
          .update(shoppingListItems)
          .set({
            assignedStoreId: assignment.storeId,
            estimatedPriceCents: assignment.unitPriceCents ?? undefined,
            storeItemUrl: assignment.deepLinkUrl,
            storeSku: assignment.storeProductId,
            ...(meta
              ? {
                  sourceRecipeId: meta.sourceRecipeId,
                  sourceMealPlanEntryId: meta.sourceMealPlanEntryId,
                  canonicalKey: meta.canonicalKey,
                }
              : {}),
          })
          .where(eq(shoppingListItems.id, assignment.itemId))
      }
    })

    const enrichedAssignments = assignments.map((a) => {
      const meta = itemMetaById.get(a.itemId)
      return {
        ...a,
        sourceRecipeId: meta?.sourceRecipeId ?? null,
        sourceMealPlanEntryId: meta?.sourceMealPlanEntryId ?? null,
        canonicalKey: meta?.canonicalKey ?? null,
      }
    })

    const groupedMap = new Map<
      string,
      {
        storeId: string
        storeName: string
        chainSlug: string
        itemCount: number
        estimatedTotalCents: number
        items: typeof enrichedAssignments
      }
    >()

    for (const a of enrichedAssignments) {
      const meta = itemMetaById.get(a.itemId)
      const group = groupedMap.get(a.storeId) ?? {
        storeId: a.storeId,
        storeName: a.storeName,
        chainSlug: a.chainSlug,
        itemCount: 0,
        estimatedTotalCents: 0,
        items: [],
      }
      group.itemCount += 1
      group.estimatedTotalCents += estimateShoppingLineTotalCents({
        estimatedPriceCents: a.unitPriceCents,
        quantity: a.quantity,
        unit: meta?.unit,
      })
      group.items.push(a)
      groupedMap.set(a.storeId, group)
    }

    const byStore = [...groupedMap.values()]
    const totalEstimatedCents = byStore.reduce((s, g) => s + g.estimatedTotalCents, 0)

    const updatedItems = await db
      .select()
      .from(shoppingListItems)
      .where(eq(shoppingListItems.listId, list.id))

    return apiOk({
      listId: list.id,
      approvedStoresCount: approvedStores.length,
      assignments: enrichedAssignments,
      items: updatedItems.map((item) => {
        const s = item.assignedStoreId ? (storeById.get(item.assignedStoreId) ?? null) : null
        return {
          ...item,
          sourceRecipeId: item.sourceRecipeId ?? null,
          sourceMealPlanEntryId: item.sourceMealPlanEntryId ?? null,
          canonicalKey: item.canonicalKey ?? null,
          assignedStoreName: s?.name ?? null,
          chainSlug: s?.chainSlug ?? null,
          assignedChainSlug: s?.chainSlug ?? null,
        }
      }),
      byStore,
      totalEstimatedCents,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/shopping-lists/[id]/optimize')
  }
}
