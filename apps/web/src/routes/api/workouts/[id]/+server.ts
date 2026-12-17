import type { RequestHandler } from './$types'
import { workoutSessions, workoutSets } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdateWorkoutSchema = z.object({
  title: z.string().trim().min(1).max(180).optional(),
  durationMinutes: z.number().int().min(1).max(600).optional(),
  rpe: z.number().int().min(1).max(10).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid workout session id')
    const body = await parseJsonBody(request, UpdateWorkoutSchema)
    const db = getDb()

    const [updated] = await db
      .update(workoutSessions)
      .set({
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.durationMinutes !== undefined ? { durationMinutes: body.durationMinutes } : {}),
        ...(body.rpe !== undefined ? { rpe: body.rpe } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(workoutSessions.id, params.id), eq(workoutSessions.householdId, householdId)))
      .returning()

    if (!updated) throw new ApiError(404, 'Workout session not found')
    const sets = await db.select().from(workoutSets).where(eq(workoutSets.sessionId, updated.id))
    return apiOk({ session: { ...updated, sets } })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/workouts/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid workout session id')
    const db = getDb()
    const [deleted] = await db
      .delete(workoutSessions)
      .where(and(eq(workoutSessions.id, params.id), eq(workoutSessions.householdId, householdId)))
      .returning({ id: workoutSessions.id })

    if (!deleted) throw new ApiError(404, 'Workout session not found')
    return apiOk({ deletedId: deleted.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/workouts/[id]')
  }
}
