import type { RequestHandler } from './$types'
import { memberAiMemories } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const PatchMemorySchema = z.object({
  fact: z.string().trim().min(2).max(280).optional(),
  active: z.boolean().optional(),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid memory id')
    const body = await parseJsonBody(request, PatchMemorySchema)
    const db = getDb()

    const [updated] = await db
      .update(memberAiMemories)
      .set({ ...body, updatedAt: new Date() })
      .where(and(eq(memberAiMemories.id, params.id), eq(memberAiMemories.householdId, householdId)))
      .returning()

    if (!updated) throw new ApiError(404, 'Memory not found')
    return apiOk({ memory: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/memories/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid memory id')
    const db = getDb()

    const [deleted] = await db
      .delete(memberAiMemories)
      .where(and(eq(memberAiMemories.id, params.id), eq(memberAiMemories.householdId, householdId)))
      .returning({ id: memberAiMemories.id })

    if (!deleted) throw new ApiError(404, 'Memory not found')
    return apiOk({ deletedId: deleted.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/memories/[id]')
  }
}
