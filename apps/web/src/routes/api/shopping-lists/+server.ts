import type { RequestHandler } from './$types'
import { localStores, products, shoppingListItems, shoppingLists } from '@meal-plan/db'
import { classifyGroceryAisle, estimateShoppingLineTotalCents, normalizeCanonicalIngredientKey } from '@meal-plan/domain'
import { and, asc, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const SeedItemSchema = z.object({
  productId: z.string().uuid().nullable().optional(),
  assignedStoreId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(200),
  quantity: z.number().positive().max(1000).default(1),
  unit: z.string().trim().max(40).default('each'),
  aisle: z.string().trim().max(100).nullable().optional(),
  estimatedPriceCents: z.number().int().min(0).nullable().optional(),
  storeItemUrl: z.string().url().nullable().optional(),
  storeSku: z.string().trim().max(120).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
})

const CreateShoppingListSchema = z.object({
  title: z.string().trim().min(1, 'Shopping list title is required').max(160),
  status: z.enum(['draft', 'active', 'completed']).default('active'),
  weekStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  items: z.array(SeedItemSchema).optional(),
})

export const GET: RequestHandler = async ({ locals }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const db = getDb()

    const [lists, stores] = await Promise.all([
      db
        .select()
        .from(shoppingLists)
        .where(eq(shoppingLists.householdId, householdId))
        .orderBy(desc(shoppingLists.createdAt)),
      db.select().from(localStores).where(eq(localStores.householdId, householdId)),
    ])

    const storeMap = new Map(stores.map((s) => [s.id, s]))
    const listIds = lists.map((l) => l.id)
    const allItems =
      listIds.length > 0
        ? await db
            .select()
            .from(shoppingListItems)
            .where(inArray(shoppingListItems.listId, listIds))
            .orderBy(asc(shoppingListItems.aisle), asc(shoppingListItems.name))
        : []

    const byList = new Map<
      string,
      Array<
        typeof shoppingListItems.$inferSelect & {
          assignedStore: typeof localStores.$inferSelect | null
          assignedStoreName: string | null
          chainSlug: string | null
          assignedChainSlug: string | null
        }
      >
    >()
    for (const item of allItems) {
      const assignedStore = item.assignedStoreId ? (storeMap.get(item.assignedStoreId) ?? null) : null
      const arr = byList.get(item.listId) ?? []
      arr.push({
        ...item,
        assignedStore,
        assignedStoreName: assignedStore?.name ?? null,
        chainSlug: assignedStore?.chainSlug ?? null,
        assignedChainSlug: assignedStore?.chainSlug ?? null,
      })
      byList.set(item.listId, arr)
    }

    const enriched = lists.map((list) => {
      const items = byList.get(list.id) ?? []
      const estimatedTotalCents = items.reduce(
        (sum, i) =>
          sum +
          estimateShoppingLineTotalCents({
            estimatedPriceCents: i.estimatedPriceCents,
            quantity: i.quantity,
            unit: i.unit,
          }),
        0,
      )
      return {
        ...list,
        items,
        itemCount: items.length,
        checkedCount: items.filter((i) => i.checked).length,
        estimatedTotalCents,
      }
    })

    return apiOk({ lists: enriched })
  } catch (err) {
    return handleApiError(err, 'GET /api/shopping-lists')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateShoppingListSchema)
    const db = getDb()

    const requestedStoreIds = [
      ...new Set((body.items ?? []).map((i) => i.assignedStoreId).filter((id): id is string => Boolean(id))),
    ]
    if (requestedStoreIds.length > 0) {
      const ownedStores = await db
        .select({ id: localStores.id })
        .from(localStores)
        .where(and(eq(localStores.householdId, householdId), inArray(localStores.id, requestedStoreIds)))
      if (ownedStores.length !== requestedStoreIds.length) {
        throw new ApiError(404, 'Referenced local store not found in your household')
      }
    }

    const requestedProductIds = [
      ...new Set((body.items ?? []).map((i) => i.productId).filter((id): id is string => Boolean(id))),
    ]
    if (requestedProductIds.length > 0) {
      const visibleProducts = await db
        .select({ id: products.id })
        .from(products)
        .where(
          and(
            inArray(products.id, requestedProductIds),
            or(isNull(products.householdId), eq(products.householdId, householdId)),
          ),
        )
      if (visibleProducts.length !== requestedProductIds.length) {
        throw new ApiError(404, 'Referenced product not found')
      }
    }

    const { created, insertedItems } = await db.transaction(async (tx) => {
      const [createdRow] = await tx
        .insert(shoppingLists)
        .values({
          householdId,
          title: body.title,
          status: body.status,
          weekStartDate: body.weekStartDate ?? null,
        })
        .returning()

      let itemsInserted: Array<typeof shoppingListItems.$inferSelect> = []
      if (createdRow && body.items?.length) {
        itemsInserted = await tx
          .insert(shoppingListItems)
          .values(
            body.items.map((item) => ({
              listId: createdRow.id,
              productId: item.productId ?? null,
              assignedStoreId: item.assignedStoreId ?? null,
              canonicalKey:
                normalizeCanonicalIngredientKey(item.name) || item.name.trim().toLowerCase(),
              name: item.name,
              quantity: item.quantity,
              unit: item.unit,
              aisle: item.aisle?.trim() || classifyGroceryAisle(item.name),
              estimatedPriceCents: item.estimatedPriceCents ?? null,
              storeItemUrl: item.storeItemUrl ?? null,
              storeSku: item.storeSku ?? null,
              checked: false,
              notes: item.notes ?? null,
            })),
          )
          .returning()
      }
      return { created: createdRow!, insertedItems: itemsInserted }
    })

    return apiOk(
      {
        list: {
          ...created!,
          items: insertedItems,
        },
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/shopping-lists')
  }
}
