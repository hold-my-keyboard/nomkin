import type { RequestHandler } from './$types'
import { exerciseCatalog, workoutRoutines, workoutSessions, workoutSets } from '@meal-plan/db'
import {
  CATEGORY_DEFAULT_MET,
  detectPersonalRecords,
  estimateWorkoutBurnKcal,
  summarizeWeeklyMovement,
} from '@meal-plan/domain'
import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm'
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
import { apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const CreateSetSchema = z.object({
  exerciseId: z.string().uuid().nullable().optional(),
  exerciseName: z.string().trim().min(1).max(160),
  reps: z.number().int().min(0).max(5000).nullable().optional(),
  weightKg: z.number().min(0).max(1000).nullable().optional(),
  durationSec: z.number().int().min(0).max(86400).nullable().optional(),
  distanceMeters: z.number().min(0).max(500000).nullable().optional(),
  rpe: z.number().int().min(1).max(10).nullable().optional(),
  notes: z.string().max(400).nullable().optional(),
})

const CreateWorkoutSchema = z.object({
  memberId: z.string().uuid().optional(),
  routineId: z.string().uuid().nullable().optional(),
  workoutDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  title: z.string().trim().min(1).max(180),
  category: z.enum(['strength', 'cardio', 'mobility', 'sports', 'walk', 'hiit', 'play']).default('strength'),
  durationMinutes: z.number().int().min(1).max(600).default(25),
  rpe: z.number().int().min(1).max(10).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
  source: z.enum(['manual', 'agent', 'routine']).default('manual'),
  sets: z.array(CreateSetSchema).max(60).optional().default([]),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const memberIdParam = url.searchParams.get('memberId') ?? undefined
    const member = await resolveMemberForHousehold(householdId, user.id, memberIdParam)
    const db = getDb()
    const tz = await resolveHouseholdTimeZone(db, householdId)
    const today = getTodayDateString(tz)
    const dateParam = url.searchParams.get('date')
    const daysParam = Math.max(1, Math.min(90, Number(url.searchParams.get('days') ?? 14) || 14))

    const cutoffDt = new Date()
    cutoffDt.setDate(cutoffDt.getDate() - daysParam)
    const cutoffIso = cutoffDt.toISOString().slice(0, 10)

    const sessions = await db
      .select()
      .from(workoutSessions)
      .where(
        dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
          ? and(
              eq(workoutSessions.householdId, householdId),
              eq(workoutSessions.memberId, member.id),
              eq(workoutSessions.workoutDate, dateParam),
            )
          : and(
              eq(workoutSessions.householdId, householdId),
              eq(workoutSessions.memberId, member.id),
              gte(workoutSessions.workoutDate, cutoffIso),
              lte(workoutSessions.workoutDate, today),
            ),
      )
      .orderBy(desc(workoutSessions.workoutDate), desc(workoutSessions.startedAt))
      .limit(100)

    const sessionIds = sessions.map((s) => s.id)
    const sets =
      sessionIds.length > 0
        ? await db
            .select()
            .from(workoutSets)
            .where(inArray(workoutSets.sessionId, sessionIds))
            .orderBy(asc(workoutSets.setIndex))
        : []

    const setsBySession = new Map<string, Array<typeof workoutSets.$inferSelect>>()
    for (const s of sets) {
      const list = setsBySession.get(s.sessionId) ?? []
      list.push(s)
      setsBySession.set(s.sessionId, list)
    }

    const isChild = isPediatricMember(member)
    const hydratedSessions = sessions.map((s) => ({
      ...s,
      caloriesBurnedEst: isChild ? null : s.caloriesBurnedEst,
      sets: setsBySession.get(s.id) ?? [],
    }))

    // Trailing 7 days weekly movement summary
    const weekCutoffDt = new Date()
    weekCutoffDt.setDate(weekCutoffDt.getDate() - 6)
    const weekCutoffIso = weekCutoffDt.toISOString().slice(0, 10)
    const weekSessions = hydratedSessions.filter((s) => s.workoutDate >= weekCutoffIso)
    const weeklySummary = summarizeWeeklyMovement(weekSessions, { isChild })

    const routines = await db
      .select()
      .from(workoutRoutines)
      .where(and(eq(workoutRoutines.householdId, householdId), eq(workoutRoutines.memberId, member.id)))
      .orderBy(desc(workoutRoutines.updatedAt))

    return apiOk({
      memberId: member.id,
      isChild,
      today,
      sessions: hydratedSessions,
      weeklySummary,
      routines: routines.filter((r) => !r.archivedAt),
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/workouts')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateWorkoutSchema)
    const member = await resolveMemberForHousehold(householdId, user.id, body.memberId)
    const db = getDb()
    const tz = body.workoutDate ? null : await resolveHouseholdTimeZone(db, householdId)
    const workoutDate = body.workoutDate ?? getTodayDateString(tz)
    const isChild = isPediatricMember(member)

    // Compute MET burn strictly for adult members (NEVER for child profiles)
    let metValue = CATEGORY_DEFAULT_MET[body.category] ?? 5.0
    const firstExId = body.sets.find((s) => isUuid(s.exerciseId))?.exerciseId
    if (firstExId) {
      const [catRow] = await db
        .select({ metValue: exerciseCatalog.metValue })
        .from(exerciseCatalog)
        .where(eq(exerciseCatalog.id, firstExId))
        .limit(1)
      if (catRow?.metValue) metValue = catRow.metValue
    }

    const caloriesBurnedEst = estimateWorkoutBurnKcal({
      metValue,
      durationMinutes: body.durationMinutes,
      weightKg: member.weightKg,
      isChild,
    })

    // Fetch prior sets for member PR comparison
    const priorSessions = await db
      .select({ id: workoutSessions.id })
      .from(workoutSessions)
      .where(and(eq(workoutSessions.householdId, householdId), eq(workoutSessions.memberId, member.id)))
      .orderBy(desc(workoutSessions.startedAt))
      .limit(80)

    const priorSessionIds = priorSessions.map((p) => p.id)
    const priorSets =
      priorSessionIds.length > 0
        ? await db.select().from(workoutSets).where(inArray(workoutSets.sessionId, priorSessionIds))
        : []

    const prFlags = detectPersonalRecords(body.sets, priorSets)
    const prCount = prFlags.filter((p) => p.isPr).length

    const created = await db.transaction(async (tx) => {
      const [session] = await tx
        .insert(workoutSessions)
        .values({
          householdId,
          memberId: member.id,
          routineId: body.routineId ?? null,
          workoutDate,
          title: body.title,
          category: body.category,
          durationMinutes: body.durationMinutes,
          rpe: body.rpe ?? null,
          caloriesBurnedEst,
          notes: body.notes ?? null,
          source: body.source,
        })
        .returning()

      const insertedSets =
        body.sets.length > 0 && session
          ? await tx
              .insert(workoutSets)
              .values(
                body.sets.map((s, idx) => ({
                  sessionId: session.id,
                  exerciseId: s.exerciseId ?? null,
                  exerciseName: s.exerciseName,
                  setIndex: idx,
                  reps: s.reps ?? null,
                  weightKg: s.weightKg ?? null,
                  durationSec: s.durationSec ?? null,
                  distanceMeters: s.distanceMeters ?? null,
                  rpe: s.rpe ?? null,
                  isPr: Boolean(prFlags[idx]?.isPr),
                  notes: s.notes ?? null,
                })),
              )
              .returning()
          : []

      return { ...session!, sets: insertedSets }
    })

    let xpAwarded = 0
    try {
      const xpRes = await awardMemberXp({
        db,
        householdId,
        memberId: member.id,
        eventKey: `workout:${created.id}`,
        category: 'workout',
        xpDelta: 30 + (prCount > 0 ? 10 : 0),
        coinsDelta: 12 + (prCount > 0 ? 5 : 0),
        label: prCount > 0 ? `Workout PR: ${created.title}` : `Workout: ${created.title}`,
        activityDate: workoutDate,
        workoutMinutes: created.durationMinutes,
      })
      if (xpRes.awarded) xpAwarded = 30 + (prCount > 0 ? 10 : 0)
    } catch {
      // non-fatal
    }

    return apiOk(
      {
        session: {
          ...created,
          caloriesBurnedEst: isChild ? null : created.caloriesBurnedEst,
        },
        prCount,
        xpAwarded,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/workouts')
  }
}
