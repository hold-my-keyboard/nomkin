import type { RequestHandler } from './$types'
import { workoutRoutines } from '@meal-plan/db'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { resolveMemberForHousehold } from '$lib/server/food-logs'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const RoutineSchema = z.object({
  memberId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(160),
  description: z.string().max(600).nullable().optional(),
  scheduleDaysJson: z.array(z.number().int().min(0).max(6)).max(7).optional().default([]),
  exercisesJson: z
    .array(
      z.object({
        exerciseName: z.string().trim().min(1).max(160),
        targetSets: z.number().int().min(1).max(20).optional(),
        targetReps: z.number().int().min(1).max(200).optional(),
        targetDurationSec: z.number().int().min(5).max(7200).optional(),
      }),
    )
    .max(30)
    .optional()
    .default([]),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const member = await resolveMemberForHousehold(householdId, user.id, url.searchParams.get('memberId') ?? undefined)
    const db = getDb()
    const rows = await db
      .select()
      .from(workoutRoutines)
      .where(
        and(
          eq(workoutRoutines.householdId, householdId),
          eq(workoutRoutines.memberId, member.id),
          isNull(workoutRoutines.archivedAt),
        ),
      )
      .orderBy(desc(workoutRoutines.updatedAt))
    return apiOk({ routines: rows })
  } catch (err) {
    return handleApiError(err, 'GET /api/workouts/routines')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, RoutineSchema)
    const member = await resolveMemberForHousehold(householdId, user.id, body.memberId)
    const db = getDb()

    const [routine] = await db
      .insert(workoutRoutines)
      .values({
        householdId,
        memberId: member.id,
        name: body.name,
        description: body.description ?? null,
        scheduleDaysJson: body.scheduleDaysJson,
        exercisesJson: body.exercisesJson,
      })
      .returning()

    return apiOk({ routine }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/workouts/routines')
  }
}

export const DELETE: RequestHandler = async ({ locals, url }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const id = url.searchParams.get('id')
    if (!isUuid(id)) throw new ApiError(400, 'Valid routine id query parameter is required')
    const db = getDb()
    const [archived] = await db
      .update(workoutRoutines)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(workoutRoutines.id, id), eq(workoutRoutines.householdId, householdId)))
      .returning({ id: workoutRoutines.id })

    if (!archived) throw new ApiError(404, 'Routine not found')
    return apiOk({ deletedId: archived.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/workouts/routines')
  }
}
