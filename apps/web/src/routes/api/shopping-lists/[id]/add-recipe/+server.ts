import type { RequestHandler } from './$types'
import {
  localStores,
  productStoreListings,
  shoppingListItems,
  shoppingLists,
  storeDeals,
} from '@meal-plan/db'
import {
  getSeasonalProduceForMonth,
  splitShoppingHaulByApprovedStores,
  type ApprovedStore,
  type ShoppingCandidateItem,
} from '@meal-plan/stores'
import { classifyGroceryAisle, estimateShoppingLineTotalCents } from '@meal-plan/domain'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { assertAdultOrAdmin, assertRecipeReadable } from '$lib/server/auth-guards'
import { hydrateRecipesForHousehold } from '$lib/server/cookbook-recipes'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const AddRecipeToShoppingListSchema = z.object({
  recipeId: z.string().uuid('Valid recipeId is required'),
  servings: z.number().positive().max(200).optional(),
  scale: z.number().positive().max(50).optional(),
  includePantry: z.boolean().default(false),
  includeStaples: z.boolean().default(false),
  includeOptional: z.boolean().default(false),
  ingredientIds: z.array(z.string().uuid()).optional(),
  sourceMealPlanEntryId: z.string().uuid().nullable().optional(),
})

const BULK_KEYWORDS = [
  'bulk',
  'pack',
  'case',
  'kirkland',
  'chicken breast',
  'greek yogurt',
  'oats',
  'rice',
  'olive oil',
]

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await assertAdultOrAdmin(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid shopping list ID')
    const body = await parseJsonBody(request, AddRecipeToShoppingListSchema)
    const db = getDb()

    const [list] = await db
      .select()
      .from(shoppingLists)
      .where(and(eq(shoppingLists.id, params.id), eq(shoppingLists.householdId, householdId)))
      .limit(1)
    if (!list) throw new ApiError(404, 'Shopping list not found')

    const recipeRow = await assertRecipeReadable(db, body.recipeId, householdId)
    const [hydrated] = await hydrateRecipesForHousehold(db, [recipeRow], householdId)
    if (!hydrated) throw new ApiError(404, 'Recipe not found')

    const baseServings = hydrated.servings > 0 ? hydrated.servings : 1
    const scaleFactor =
      body.scale ?? (body.servings ? body.servings / baseServings : 1)

    const selectedIdSet = body.ingredientIds ? new Set(body.ingredientIds) : null
    const skippedInPantry: Array<{ ingredientId: string; canonicalName: string; canonicalKey: string }> = []
    const skippedStaples: Array<{ ingredientId: string; canonicalName: string; canonicalKey: string }> = []

    const eligible = hydrated.ingredients.filter((ing) => {
      if (selectedIdSet && !selectedIdSet.has(ing.id)) return false
      if (ing.resolved.isStaple && !body.includeStaples) {
        skippedStaples.push({
          ingredientId: ing.id,
          canonicalName: ing.canonicalName,
          canonicalKey: ing.resolved.canonicalKey,
        })
        return false
      }
      if (ing.resolved.isOptional && !body.includeOptional) return false
      if (ing.resolved.inPantry && !body.includePantry) {
        skippedInPantry.push({
          ingredientId: ing.id,
          canonicalName: ing.canonicalName,
          canonicalKey: ing.resolved.canonicalKey,
        })
        return false
      }
      return true
    })

    if (eligible.length === 0) {
      return apiOk({
        listId: list.id,
        recipeId: hydrated.id,
        scaleFactor,
        addedItems: [],
        skippedInPantry,
        skippedStaples,
        byStore: [],
        totalEstimatedCents: 0,
      })
    }

    const [approvedStoreRows, deals, existingListItems] = await Promise.all([
      db
        .select()
        .from(localStores)
        .where(and(eq(localStores.householdId, householdId), eq(localStores.approved, true))),
      db.select().from(storeDeals).where(eq(storeDeals.householdId, householdId)),
      db.select().from(shoppingListItems).where(eq(shoppingListItems.listId, list.id)),
    ])

    const productIds = [
      ...new Set(eligible.map((i) => i.resolved.productId).filter((id): id is string => Boolean(id))),
    ]
    const listings =
      productIds.length > 0
        ? await db
            .select()
            .from(productStoreListings)
            .where(inArray(productStoreListings.productId, productIds))
        : []

    const approvedStoreIdSet = new Set(approvedStoreRows.map((s) => s.id))
    const listingsByProduct = new Map<string, typeof listings>()
    for (const l of listings) {
      if (l.storeId && !approvedStoreIdSet.has(l.storeId)) continue
      const arr = listingsByProduct.get(l.productId) ?? []
      arr.push(l)
      listingsByProduct.set(l.productId, arr)
    }

    const approvedStores: ApprovedStore[] = approvedStoreRows.map((s) => ({
      id: s.id,
      name: s.name,
      chainSlug: s.chainSlug,
      storeRole: s.storeRole,
      distanceMiles: s.distanceMiles,
    }))
    const approvedStoreById = new Map(approvedStores.map((s) => [s.id, s]))

    const now = Date.now()
    const activeDeals = deals.filter((d) => !d.endsAt || d.endsAt.getTime() >= now)
    const seasonalProduce = getSeasonalProduceForMonth(new Date().getMonth() + 1)

    const candidates: ShoppingCandidateItem[] = eligible.map((ing) => {
      const displayName = ing.resolved.productName
        ? ing.resolved.productBrand
          ? `${ing.resolved.productBrand} ${ing.resolved.productName}`
          : ing.resolved.productName
        : ing.canonicalName
      const scaledQty = Math.max(0.25, Math.round(ing.resolved.usedQuantity * scaleFactor * 100) / 100)
      const lower = displayName.toLowerCase()
      const isSeasonalProduce = seasonalProduce.some((p) => lower.includes(p.toLowerCase()))
      const isBulkStaple = scaledQty >= 3 || BULK_KEYWORDS.some((kw) => lower.includes(kw))

      const prodListings = ing.resolved.productId
        ? (listingsByProduct.get(ing.resolved.productId) ?? [])
        : []

      const mappedListings = prodListings
        .filter((l) => typeof l.priceCents === 'number' || typeof l.salePriceCents === 'number')
        .map((l) => ({
          storeId: l.storeId,
          chainSlug: l.chainSlug,
          priceCents: l.priceCents ?? l.salePriceCents ?? 0,
          salePriceCents: l.salePriceCents,
          productUrl: l.productUrl,
          storeProductId: l.storeProductId,
        }))

      for (const deal of activeDeals) {
        if (!deal.storeId || typeof deal.dealPriceCents !== 'number') continue
        const store = approvedStoreById.get(deal.storeId)
        if (!store) continue
        const matches =
          (ing.resolved.productId && deal.productId === ing.resolved.productId) ||
          deal.title.toLowerCase().includes(ing.canonicalName.toLowerCase())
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
        id: ing.id,
        name: displayName,
        quantity: scaledQty,
        isBulkStaple,
        isSeasonalProduce,
        listings: mappedListings,
      }
    })

    const routed =
      approvedStores.length > 0
        ? splitShoppingHaulByApprovedStores(candidates, approvedStores)
        : []
    const routedByIngId = new Map(routed.map((r) => [r.itemId, r]))

    // Track existing unchecked items on list by productId or canonicalKey to avoid duplicate lines
    const existingByProductId = new Map<string, typeof shoppingListItems.$inferSelect>()
    const existingByCanonicalKey = new Map<string, typeof shoppingListItems.$inferSelect>()
    for (const item of existingListItems) {
      if (item.checked) continue
      if (item.productId) existingByProductId.set(item.productId, item)
      if (item.canonicalKey) existingByCanonicalKey.set(item.canonicalKey.toLowerCase(), item)
    }

    const addedOrUpdatedItems = await db.transaction(async (tx) => {
      const results: Array<typeof shoppingListItems.$inferSelect> = []
      for (const ing of eligible) {
        const scaledQty = Math.max(
          0.25,
          Math.round(ing.resolved.usedQuantity * scaleFactor * 100) / 100,
        )
        const displayName = ing.resolved.productName
          ? ing.resolved.productBrand
            ? `${ing.resolved.productBrand} ${ing.resolved.productName}`
            : ing.resolved.productName
          : ing.canonicalName
        const assignment = routedByIngId.get(ing.id)
        const preferredApprovedStoreId =
          ing.resolved.preferredStoreId && approvedStoreById.has(ing.resolved.preferredStoreId)
            ? ing.resolved.preferredStoreId
            : null
        const assignedStoreId = preferredApprovedStoreId ?? assignment?.storeId ?? null
        const unitPriceCents = assignment?.unitPriceCents ?? ing.resolved.packagePriceCents ?? null

        const existing =
          (ing.resolved.productId ? existingByProductId.get(ing.resolved.productId) : undefined) ??
          (ing.resolved.canonicalKey
            ? existingByCanonicalKey.get(ing.resolved.canonicalKey.toLowerCase())
            : undefined)

        const aisle = classifyGroceryAisle(displayName, ing.groupName ?? null)

        if (existing) {
          const nextQty = Math.round((existing.quantity + scaledQty) * 100) / 100
          const [updated] = await tx
            .update(shoppingListItems)
            .set({
              quantity: nextQty,
              aisle: existing.aisle || aisle,
              assignedStoreId: existing.assignedStoreId ?? assignedStoreId,
              estimatedPriceCents: existing.estimatedPriceCents ?? unitPriceCents,
              sourceRecipeId: existing.sourceRecipeId ?? hydrated.id,
              sourceMealPlanEntryId: existing.sourceMealPlanEntryId ?? body.sourceMealPlanEntryId ?? null,
              canonicalKey: existing.canonicalKey ?? ing.resolved.canonicalKey,
              notes: existing.notes
                ? existing.notes.includes(hydrated.title)
                  ? existing.notes
                  : `${existing.notes}; ${hydrated.title}`
                : `For ${hydrated.title}`,
            })
            .where(eq(shoppingListItems.id, existing.id))
            .returning()
          if (updated) results.push(updated)
        } else {
          const [inserted] = await tx
            .insert(shoppingListItems)
            .values({
              listId: list.id,
              productId: ing.resolved.productId,
              assignedStoreId,
              sourceRecipeId: hydrated.id,
              sourceMealPlanEntryId: body.sourceMealPlanEntryId ?? null,
              canonicalKey: ing.resolved.canonicalKey,
              name: displayName,
              quantity: scaledQty,
              unit: ing.resolved.usedUnit ?? 'each',
              aisle,
              estimatedPriceCents: unitPriceCents,
              storeItemUrl: assignment?.deepLinkUrl ?? null,
              storeSku: assignment?.storeProductId ?? null,
              checked: false,
              notes: `For ${hydrated.title}`,
            })
            .returning()
          if (inserted) results.push(inserted)
        }
      }
      return results
    })

    const byStoreMap = new Map<
      string,
      {
        storeId: string | null
        storeName: string
        chainSlug: string | null
        itemCount: number
        estimatedTotalCents: number
      }
    >()
    for (const item of addedOrUpdatedItems) {
      const store = item.assignedStoreId ? approvedStoreById.get(item.assignedStoreId) : null
      const key = store?.id ?? 'unassigned'
      const group = byStoreMap.get(key) ?? {
        storeId: store?.id ?? null,
        storeName: store?.name ?? 'Unassigned Store',
        chainSlug: store?.chainSlug ?? null,
        itemCount: 0,
        estimatedTotalCents: 0,
      }
      group.itemCount++
      group.estimatedTotalCents += estimateShoppingLineTotalCents({
        estimatedPriceCents: item.estimatedPriceCents,
        quantity: item.quantity,
        unit: item.unit,
      })
      byStoreMap.set(key, group)
    }

    const byStore = [...byStoreMap.values()]
    const totalEstimatedCents = byStore.reduce((s, g) => s + g.estimatedTotalCents, 0)

    return apiOk(
      {
        listId: list.id,
        recipeId: hydrated.id,
        scaleFactor,
        addedItems: addedOrUpdatedItems.map((item) => {
          const s = item.assignedStoreId ? (approvedStoreById.get(item.assignedStoreId) ?? null) : null
          return {
            ...item,
            assignedStoreName: s?.name ?? null,
            chainSlug: s?.chainSlug ?? null,
          }
        }),
        skippedInPantry,
        skippedStaples,
        byStore,
        totalEstimatedCents,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/shopping-lists/[id]/add-recipe')
  }
}
