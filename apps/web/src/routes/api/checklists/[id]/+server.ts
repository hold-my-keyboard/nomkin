import type { RequestHandler } from './$types'
import { checklists } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const PatchChecklistSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  kind: z.enum(['daily', 'prep', 'packing', 'chore', 'custom']).optional(),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid checklist id')
    const body = await parseJsonBody(request, PatchChecklistSchema)
    const db = getDb()

    const [updated] = await db
      .update(checklists)
      .set({ ...body, updatedAt: new Date() })
      .where(and(eq(checklists.id, params.id), eq(checklists.householdId, householdId)))
      .returning()

    if (!updated) throw new ApiError(404, 'Checklist not found')
    return apiOk({ checklist: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/checklists/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid checklist id')
    const db = getDb()

    const [archived] = await db
      .update(checklists)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(checklists.id, params.id), eq(checklists.householdId, householdId)))
      .returning({ id: checklists.id })

    if (!archived) throw new ApiError(404, 'Checklist not found')
    return apiOk({ deletedId: archived.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/checklists/[id]')
  }
}
