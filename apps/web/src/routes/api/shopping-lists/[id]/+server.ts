import type { RequestHandler } from './$types'
import { localStores, shoppingListItems, shoppingLists } from '@meal-plan/db'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdateShoppingListSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  status: z.enum(['draft', 'active', 'completed']).optional(),
  weekStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
})

export const GET: RequestHandler = async ({ locals, params }) => {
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

    const [items, stores] = await Promise.all([
      db
        .select()
        .from(shoppingListItems)
        .where(eq(shoppingListItems.listId, list.id))
        .orderBy(asc(shoppingListItems.aisle), asc(shoppingListItems.name)),
      db.select().from(localStores).where(eq(localStores.householdId, householdId)),
    ])

    const storeMap = new Map(stores.map((s) => [s.id, s]))

    return apiOk({
      list: {
        ...list,
        items: items.map((item) => {
          const assignedStore = item.assignedStoreId ? (storeMap.get(item.assignedStoreId) ?? null) : null
          return {
            ...item,
            assignedStore,
            assignedStoreName: assignedStore?.name ?? null,
            chainSlug: assignedStore?.chainSlug ?? null,
            assignedChainSlug: assignedStore?.chainSlug ?? null,
          }
        }),
      },
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/shopping-lists/[id]')
  }
}

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid shopping list ID')
    const body = await parseJsonBody(request, UpdateShoppingListSchema)

    const [updated] = await getDb()
      .update(shoppingLists)
      .set(body)
      .where(and(eq(shoppingLists.id, params.id), eq(shoppingLists.householdId, householdId)))
      .returning()

    if (!updated) throw new ApiError(404, 'Shopping list not found')
    return apiOk({ list: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/shopping-lists/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid shopping list ID')

    const deleted = await getDb()
      .delete(shoppingLists)
      .where(and(eq(shoppingLists.id, params.id), eq(shoppingLists.householdId, householdId)))
      .returning({ id: shoppingLists.id })

    if (deleted.length === 0) throw new ApiError(404, 'Shopping list not found')
    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/shopping-lists/[id]')
  }
}
