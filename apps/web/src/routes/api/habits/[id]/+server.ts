import type { RequestHandler } from './$types'
import { habitDefinitions } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const PatchHabitSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  cadence: z.enum(['daily', 'weekdays', 'weekends', 'weekly_target']).optional(),
  targetCount: z.number().int().min(1).max(20).optional(),
  xpValue: z.number().int().min(5).max(100).optional(),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid habit id')
    const body = await parseJsonBody(request, PatchHabitSchema)
    const db = getDb()

    const [updated] = await db
      .update(habitDefinitions)
      .set(body)
      .where(and(eq(habitDefinitions.id, params.id), eq(habitDefinitions.householdId, householdId)))
      .returning()

    if (!updated) throw new ApiError(404, 'Habit not found')
    return apiOk({ habit: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/habits/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid habit id')
    const db = getDb()

    const [archived] = await db
      .update(habitDefinitions)
      .set({ archivedAt: new Date() })
      .where(and(eq(habitDefinitions.id, params.id), eq(habitDefinitions.householdId, householdId)))
      .returning({ id: habitDefinitions.id })

    if (!archived) throw new ApiError(404, 'Habit not found')
    return apiOk({ deletedId: archived.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/habits/[id]')
  }
}
