import type { RequestHandler } from './$types'
import { storeDeals } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid } from '$lib/server/http'

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid deal ID')

    const deleted = await getDb()
      .delete(storeDeals)
      .where(and(eq(storeDeals.id, params.id), eq(storeDeals.householdId, householdId)))
      .returning({ id: storeDeals.id })

    if (deleted.length === 0) throw new ApiError(404, 'Deal not found')
    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/deals/[id]')
  }
}
