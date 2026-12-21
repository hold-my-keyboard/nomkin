import type { RequestHandler } from './$types'
import { a1cLogs } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid } from '$lib/server/http'

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid A1C log ID')

    const deleted = await getDb()
      .delete(a1cLogs)
      .where(and(eq(a1cLogs.id, params.id), eq(a1cLogs.householdId, householdId)))
      .returning({ id: a1cLogs.id })

    if (deleted.length === 0) throw new ApiError(404, 'A1C log not found')
    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/a1c/[id]')
  }
}
