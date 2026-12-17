import type { RequestHandler } from './$types'
import { localStores, shoppingListItems, shoppingLists } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdateListItemSchema = z.object({
  assignedStoreId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  quantity: z.number().positive().max(1000).optional(),
  unit: z.string().trim().max(40).nullable().optional(),
  aisle: z.string().trim().max(100).nullable().optional(),
  estimatedPriceCents: z.number().int().min(0).nullable().optional(),
  storeItemUrl: z.string().url().nullable().optional(),
  storeSku: z.string().trim().max(120).nullable().optional(),
  checked: z.boolean().optional(),
  notes: z.string().max(500).nullable().optional(),
})

async function assertListOwnership(listId: string, householdId: string) {
  const [list] = await getDb()
    .select({ id: shoppingLists.id })
    .from(shoppingLists)
    .where(and(eq(shoppingLists.id, listId), eq(shoppingLists.householdId, householdId)))
    .limit(1)
  if (!list) throw new ApiError(404, 'Shopping list not found')
}

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id) || !isUuid(params.itemId)) {
      throw new ApiError(400, 'Invalid shopping list or item ID')
    }
    await assertListOwnership(params.id, householdId)
    const body = await parseJsonBody(request, UpdateListItemSchema)

    if (body.assignedStoreId) {
      const [ownedStore] = await getDb()
        .select({ id: localStores.id })
        .from(localStores)
        .where(and(eq(localStores.id, body.assignedStoreId), eq(localStores.householdId, householdId)))
        .limit(1)
      if (!ownedStore) {
        throw new ApiError(404, 'Referenced local store not found in your household')
      }
    }

    const [updated] = await getDb()
      .update(shoppingListItems)
      .set(body)
      .where(
        and(eq(shoppingListItems.id, params.itemId), eq(shoppingListItems.listId, params.id)),
      )
      .returning()

    if (!updated) throw new ApiError(404, 'Shopping list item not found')
    return apiOk({ item: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/shopping-lists/[id]/items/[itemId]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id) || !isUuid(params.itemId)) {
      throw new ApiError(400, 'Invalid shopping list or item ID')
    }
    await assertListOwnership(params.id, householdId)

    const deleted = await getDb()
      .delete(shoppingListItems)
      .where(
        and(eq(shoppingListItems.id, params.itemId), eq(shoppingListItems.listId, params.id)),
      )
      .returning({ id: shoppingListItems.id })

    if (deleted.length === 0) throw new ApiError(404, 'Shopping list item not found')
    return apiOk({ deletedId: params.itemId })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/shopping-lists/[id]/items/[itemId]')
  }
}
