import type { RequestHandler } from './$types'
import { localStores, products, shoppingListItems, shoppingLists } from '@meal-plan/db'
import { classifyGroceryAisle, normalizeCanonicalIngredientKey } from '@meal-plan/domain'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const SingleItemSchema = z.object({
  productId: z.string().uuid().nullable().optional(),
  assignedStoreId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  quantity: z.number().positive().max(1000).default(1),
  unit: z.string().trim().max(40).default('each'),
  aisle: z.string().trim().max(100).nullable().optional(),
  estimatedPriceCents: z.number().int().min(0).nullable().optional(),
  storeItemUrl: z.string().url().nullable().optional(),
  storeSku: z.string().trim().max(120).nullable().optional(),
  checked: z.boolean().default(false),
  notes: z.string().max(500).nullable().optional(),
})

const AddItemsPayloadSchema = z.union([
  z.object({ items: z.array(SingleItemSchema).min(1).max(100) }),
  SingleItemSchema,
])

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid shopping list ID')
    const parsed = await parseJsonBody(request, AddItemsPayloadSchema)
    const db = getDb()

    const [list] = await db
      .select({ id: shoppingLists.id })
      .from(shoppingLists)
      .where(and(eq(shoppingLists.id, params.id), eq(shoppingLists.householdId, householdId)))
      .limit(1)

    if (!list) throw new ApiError(404, 'Shopping list not found')

    const incoming = 'items' in parsed ? parsed.items : [parsed]
    const valuesToInsert: Array<typeof shoppingListItems.$inferInsert> = []

    const storeIds = [
      ...new Set(incoming.map((i) => i.assignedStoreId).filter((id): id is string => Boolean(id))),
    ]
    if (storeIds.length > 0) {
      const ownedStores = await db
        .select({ id: localStores.id })
        .from(localStores)
        .where(and(eq(localStores.householdId, householdId), inArray(localStores.id, storeIds)))
      if (ownedStores.length !== storeIds.length) {
        throw new ApiError(404, 'Referenced local store not found in your household')
      }
    }

    for (const item of incoming) {
      let name = item.name?.trim()
      let productCategory: string | null = null
      if (item.productId) {
        const [prod] = await db
          .select({ name: products.name, category: products.category })
          .from(products)
          .where(
            and(
              eq(products.id, item.productId),
              or(isNull(products.householdId), eq(products.householdId, householdId)),
            ),
          )
          .limit(1)
        if (!prod) {
          throw new ApiError(404, 'Referenced product not found')
        }
        if (!name) name = prod.name
        productCategory = prod.category ?? null
      }
      if (!name) {
        throw new ApiError(400, 'Each shopping list item requires a name or valid productId')
      }

      const aisle = item.aisle?.trim() || classifyGroceryAisle(name, productCategory)
      const canonicalKey = normalizeCanonicalIngredientKey(name) || name.toLowerCase()

      valuesToInsert.push({
        listId: list.id,
        productId: item.productId ?? null,
        assignedStoreId: item.assignedStoreId ?? null,
        canonicalKey,
        name,
        quantity: item.quantity,
        unit: item.unit,
        aisle,
        estimatedPriceCents: item.estimatedPriceCents ?? null,
        storeItemUrl: item.storeItemUrl ?? null,
        storeSku: item.storeSku ?? null,
        checked: item.checked,
        notes: item.notes ?? null,
      })
    }

    const inserted = await db.insert(shoppingListItems).values(valuesToInsert).returning()

    return apiOk(
      {
        item: inserted[0] ?? null,
        items: inserted,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/shopping-lists/[id]/items')
  }
}
