import type { RequestHandler } from './$types'
import { habitCompletions, habitDefinitions } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { awardMemberXp, getTodayDateString, resolveHouseholdTimeZone } from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import { resolveMemberForHousehold } from '$lib/server/food-logs'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const ToggleSchema = z.object({
  memberId: z.string().uuid().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
})

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid habit id')
    const body = await parseJsonBody(request, ToggleSchema)
    const member = await resolveMemberForHousehold(householdId, user.id, body.memberId)
    const db = getDb()
    const tz = body.date ? null : await resolveHouseholdTimeZone(db, householdId)
    const date = body.date ?? getTodayDateString(tz)

    const [habit] = await db
      .select()
      .from(habitDefinitions)
      .where(and(eq(habitDefinitions.id, params.id), eq(habitDefinitions.householdId, householdId)))
      .limit(1)

    if (!habit) throw new ApiError(404, 'Habit not found')

    const [existing] = await db
      .select()
      .from(habitCompletions)
      .where(
        and(
          eq(habitCompletions.habitId, habit.id),
          eq(habitCompletions.memberId, member.id),
          eq(habitCompletions.completedDate, date),
        ),
      )
      .limit(1)

    if (existing) {
      await db.delete(habitCompletions).where(eq(habitCompletions.id, existing.id))
      return apiOk({ completed: false, date, habitId: habit.id, xpAwarded: 0 })
    }

    await db.insert(habitCompletions).values({
      habitId: habit.id,
      householdId,
      memberId: member.id,
      completedDate: date,
      count: 1,
      autoCompleted: false,
    })

    let xpAwarded = 0
    try {
      const xpRes = await awardMemberXp({
        db,
        householdId,
        memberId: member.id,
        eventKey: `habit:${habit.id}:${date}`,
        category: 'habit',
        xpDelta: habit.xpValue,
        coinsDelta: 5,
        label: `Habit: ${habit.title}`,
        activityDate: date,
      })
      if (xpRes.awarded) xpAwarded = habit.xpValue
    } catch {
      // non-fatal
    }

    return apiOk({ completed: true, date, habitId: habit.id, xpAwarded })
  } catch (err) {
    return handleApiError(err, 'POST /api/habits/[id]/toggle')
  }
}
