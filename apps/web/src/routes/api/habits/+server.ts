import type { RequestHandler } from './$types'
import {
  foodLogs,
  habitCompletions,
  habitDefinitions,
  memberBodyMetrics,
  workoutSessions,
} from '@meal-plan/db'
import {
  computeStreakWithGrace,
  evaluateAutoHabits,
  type HabitCadence,
} from '@meal-plan/domain'
import { and, asc, eq, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import {
  awardMemberXp,
  getTodayDateString,
  isPediatricMember,
  resolveHouseholdTimeZone,
} from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import { resolveMemberForHousehold } from '$lib/server/food-logs'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const CreateHabitSchema = z.object({
  memberId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(160),
  icon: z.string().trim().min(1).max(40).default('sparkles'),
  category: z.enum(['nutrition', 'movement', 'hydration', 'sleep', 'mindfulness', 'chore', 'custom']).default('custom'),
  cadence: z.enum(['daily', 'weekdays', 'weekends', 'weekly_target']).default('daily'),
  targetCount: z.number().int().min(1).max(20).default(1),
  autoRuleType: z
    .enum(['log_meals', 'hit_protein', 'hit_fiber', 'workout_minutes', 'water_ml'])
    .nullable()
    .optional(),
  autoRuleThreshold: z.number().min(1).max(10000).nullable().optional(),
  xpValue: z.number().int().min(5).max(100).default(15),
  isFamilyShared: z.boolean().default(false),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const member = await resolveMemberForHousehold(householdId, user.id, url.searchParams.get('memberId') ?? undefined)
    const db = getDb()
    const tz = await resolveHouseholdTimeZone(db, householdId)
    const today = url.searchParams.get('date') && /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('date')!)
      ? url.searchParams.get('date')!
      : getTodayDateString(tz)
    const isChild = isPediatricMember(member)

    const defs = await db
      .select()
      .from(habitDefinitions)
      .where(
        and(
          eq(habitDefinitions.householdId, householdId),
          isNull(habitDefinitions.archivedAt),
          or(eq(habitDefinitions.memberId, member.id), eq(habitDefinitions.isFamilyShared, true)),
        ),
      )
      .orderBy(asc(habitDefinitions.sortOrder), asc(habitDefinitions.createdAt))

    // Evaluate Auto-Habits against today's logs, workouts, and water metrics
    const [dayLogs, dayWorkouts, dayMetricRows] = await Promise.all([
      db
        .select()
        .from(foodLogs)
        .where(and(eq(foodLogs.householdId, householdId), eq(foodLogs.memberId, member.id), eq(foodLogs.logDate, today))),
      db
        .select()
        .from(workoutSessions)
        .where(
          and(
            eq(workoutSessions.householdId, householdId),
            eq(workoutSessions.memberId, member.id),
            eq(workoutSessions.workoutDate, today),
          ),
        ),
      db
        .select()
        .from(memberBodyMetrics)
        .where(and(eq(memberBodyMetrics.memberId, member.id), eq(memberBodyMetrics.metricDate, today)))
        .limit(1),
    ])

    const autoEligibleIds = evaluateAutoHabits(defs, {
      mealsLogged: dayLogs.length,
      proteinG: dayLogs.reduce((s, r) => s + (r.proteinG || 0), 0),
      fiberG: dayLogs.reduce((s, r) => s + (r.fiberG || 0), 0),
      workoutMinutes: dayWorkouts.reduce((s, w) => s + (w.durationMinutes || 0), 0),
      waterMl: dayMetricRows[0]?.waterMl ?? 0,
      isChild,
    })

    for (const hId of autoEligibleIds) {
      const inserted = await db
        .insert(habitCompletions)
        .values({
          habitId: hId,
          householdId,
          memberId: member.id,
          completedDate: today,
          count: 1,
          autoCompleted: true,
        })
        .onConflictDoNothing()
        .returning({ id: habitCompletions.id })

      if (inserted.length > 0) {
        const def = defs.find((d) => d.id === hId)
        try {
          await awardMemberXp({
            db,
            householdId,
            memberId: member.id,
            eventKey: `habit:${hId}:${today}`,
            category: 'habit',
            xpDelta: def?.xpValue ?? 15,
            coinsDelta: 5,
            label: `Auto-habit: ${def?.title ?? 'Habit'}`,
            activityDate: today,
          })
        } catch {
          // non-fatal
        }
      }
    }

    const completions = await db
      .select()
      .from(habitCompletions)
      .where(and(eq(habitCompletions.householdId, householdId), eq(habitCompletions.memberId, member.id)))

    const datesByHabit = new Map<string, string[]>()
    const todayCompletionByHabit = new Map<string, typeof habitCompletions.$inferSelect>()
    for (const c of completions) {
      const list = datesByHabit.get(c.habitId) ?? []
      list.push(c.completedDate)
      datesByHabit.set(c.habitId, list)
      if (c.completedDate === today) {
        todayCompletionByHabit.set(c.habitId, c)
      }
    }

    const enriched = defs
      .filter((d) => !(isChild && d.autoRuleType === 'hit_protein'))
      .map((d) => {
        const todayComp = todayCompletionByHabit.get(d.id) ?? null
        const streak = computeStreakWithGrace({
          completedDates: datesByHabit.get(d.id) ?? [],
          todayDate: today,
          graceDays: 1,
          cadence: d.cadence as HabitCadence,
        })
        return {
          ...d,
          completedToday: Boolean(todayComp),
          autoCompletedToday: Boolean(todayComp?.autoCompleted),
          streak,
        }
      })

    return apiOk({
      memberId: member.id,
      today,
      isChild,
      habits: enriched,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/habits')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateHabitSchema)
    const member = await resolveMemberForHousehold(householdId, user.id, body.memberId)
    const db = getDb()
    const isChild = isPediatricMember(member)

    const safeAutoRule = isChild && body.autoRuleType === 'hit_protein' ? null : (body.autoRuleType ?? null)

    const [created] = await db
      .insert(habitDefinitions)
      .values({
        householdId,
        memberId: body.isFamilyShared ? null : member.id,
        title: body.title,
        icon: body.icon,
        category: body.category,
        cadence: body.cadence,
        targetCount: body.targetCount,
        autoRuleType: safeAutoRule,
        autoRuleThreshold: safeAutoRule ? (body.autoRuleThreshold ?? 1) : null,
        xpValue: body.xpValue,
        isFamilyShared: body.isFamilyShared,
      })
      .returning()

    return apiOk({ habit: created }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/habits')
  }
}
