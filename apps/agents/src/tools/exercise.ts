import { randomUUID } from 'node:crypto'
import { and, desc, eq, gte, inArray } from 'drizzle-orm'
import { z } from 'zod'
import {
  SEED_EXERCISE_CATALOG,
  exerciseCatalog,
  householdMembers,
  memberBodyMetrics,
  workoutSessions,
  workoutSets,
} from '@meal-plan/db'
import {
  CATEGORY_DEFAULT_MET,
  detectPersonalRecords,
  estimateWorkoutBurnKcal,
  summarizeWeeklyMovement,
} from '@meal-plan/domain'
import { isUuid, type InMemoryAgentStore } from '../db'
import { formatDateInTimeZone } from '../timezone'
import { getAppWideMemoryStore, isPediatricMember } from '../tools-app-wide'
import type { RegisteredTool, ToolExecutionContext } from './types'

interface MemWorkoutSession {
  id: string
  householdId: string
  memberId: string
  workoutDate: string
  title: string
  category: string
  durationMinutes: number
  caloriesBurnedEst: number | null
  notes: string | null
  sets: Array<{
    exerciseName: string
    reps: number | null
    weightKg: number | null
    durationSec: number | null
    distanceMeters: number | null
    isPr: boolean
  }>
}

interface MemMetric {
  householdId: string
  memberId: string
  metricDate: string
  steps: number | null
  sleepMinutes: number | null
  waterMl: number | null
  moodScore: number | null
  energyScore: number | null
  weightKg: number | null
  notes: string | null
}

const exerciseMemStores = new WeakMap<
  InMemoryAgentStore,
  { sessions: MemWorkoutSession[]; metrics: MemMetric[] }
>()

function getMemStore(mem: InMemoryAgentStore) {
  let s = exerciseMemStores.get(mem)
  if (!s) {
    s = { sessions: [], metrics: [] }
    exerciseMemStores.set(mem, s)
  }
  return s
}

async function resolveActiveMemberInfo(
  ctx: ToolExecutionContext,
  requestedMemberId?: string,
): Promise<{ memberId: string; isChild: boolean; weightKg: number | null }> {
  const targetId = requestedMemberId || ctx.memberId
  return await ctx.dbRuntime.runSafe(
    async (db) => {
      if (!isUuid(ctx.householdId)) {
        return { memberId: targetId ?? randomUUID(), isChild: false, weightKg: null }
      }
      const rows = await db
        .select()
        .from(householdMembers)
        .where(eq(householdMembers.householdId, ctx.householdId))
      const found = rows.find((r) => r.id === targetId) ?? rows[0]
      if (!found) return { memberId: targetId ?? randomUUID(), isChild: false, weightKg: null }
      return {
        memberId: found.id,
        isChild: isPediatricMember(found),
        weightKg: found.weightKg,
      }
    },
    () => {
      const mem = getAppWideMemoryStore(ctx.dbRuntime.memory)
      const members = [...mem.householdMembers.values()].filter((m) => m.householdId === ctx.householdId)
      const found = members.find((m) => m.id === targetId) ?? members[0]
      return {
        memberId: found?.id ?? targetId ?? 'member-default',
        isChild: found ? isPediatricMember(found) : false,
        weightKg: found?.weightKg ?? null,
      }
    },
  )
}

export const logWorkoutTool: RegisteredTool = {
  name: 'log_workout',
  requiresHouseholdId: true,
  description: 'Log a workout, walk, sport, mobility session, or active play with optional exercise sets and automatic PR detection.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Short workout title, e.g. Upper Body Strength or Evening Walk' },
      category: { type: 'string', enum: ['strength', 'cardio', 'mobility', 'sports', 'walk', 'hiit', 'play'] },
      durationMinutes: { type: 'number', description: 'Workout duration in minutes' },
      workoutDate: { type: 'string', description: 'Optional YYYY-MM-DD local date' },
      rpe: { type: 'number', description: 'Optional effort rating 1-10' },
      notes: { type: 'string' },
      memberId: { type: 'string' },
      sets: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            exerciseName: { type: 'string' },
            reps: { type: 'number' },
            weightKg: { type: 'number' },
            durationSec: { type: 'number' },
            distanceMeters: { type: 'number' },
          },
          required: ['exerciseName'],
        },
      },
    },
    required: ['title', 'durationMinutes'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        title: z.string().min(1),
        category: z.enum(['strength', 'cardio', 'mobility', 'sports', 'walk', 'hiit', 'play']).default('strength'),
        durationMinutes: z.number().int().min(1).max(600),
        workoutDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        rpe: z.number().int().min(1).max(10).optional(),
        notes: z.string().optional(),
        memberId: z.string().optional(),
        sets: z
          .array(
            z.object({
              exerciseName: z.string().min(1),
              reps: z.number().int().min(0).optional(),
              weightKg: z.number().min(0).optional(),
              durationSec: z.number().int().min(0).optional(),
              distanceMeters: z.number().min(0).optional(),
            }),
          )
          .default([]),
      })
      .parse(rawArgs)

    const workoutDate = args.workoutDate ?? formatDateInTimeZone(new Date(), ctx.timeZone)
    const { memberId, isChild, weightKg } = await resolveActiveMemberInfo(ctx, args.memberId)
    const met = CATEGORY_DEFAULT_MET[args.category] ?? 5.0
    const caloriesBurnedEst = estimateWorkoutBurnKcal({
      metValue: met,
      durationMinutes: args.durationMinutes,
      weightKg,
      isChild,
    })

    return await ctx.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(ctx.householdId) || !isUuid(memberId)) {
          throw new Error('UUID_REQUIRED')
        }
        const priorSessions = await db
          .select({ id: workoutSessions.id })
          .from(workoutSessions)
          .where(and(eq(workoutSessions.householdId, ctx.householdId), eq(workoutSessions.memberId, memberId)))
          .limit(50)
        const priorIds = priorSessions.map((p) => p.id)
        const priorSets =
          priorIds.length > 0
            ? await db.select().from(workoutSets).where(inArray(workoutSets.sessionId, priorIds))
            : []

        const prFlags = detectPersonalRecords(args.sets, priorSets)
        const prCount = prFlags.filter((p) => p.isPr).length

        const [session] = await db
          .insert(workoutSessions)
          .values({
            householdId: ctx.householdId,
            memberId,
            workoutDate,
            title: args.title,
            category: args.category,
            durationMinutes: args.durationMinutes,
            rpe: args.rpe ?? null,
            caloriesBurnedEst,
            notes: args.notes ?? null,
            source: 'agent',
          })
          .returning()

        if (session && args.sets.length > 0) {
          await db.insert(workoutSets).values(
            args.sets.map((s, idx) => ({
              sessionId: session.id,
              exerciseName: s.exerciseName,
              setIndex: idx,
              reps: s.reps ?? null,
              weightKg: s.weightKg ?? null,
              durationSec: s.durationSec ?? null,
              distanceMeters: s.distanceMeters ?? null,
              isPr: Boolean(prFlags[idx]?.isPr),
            })),
          )
        }

        return {
          ok: true,
          isChild,
          sessionId: session?.id,
          workoutDate,
          title: args.title,
          category: args.category,
          durationMinutes: args.durationMinutes,
          caloriesBurnedEst: isChild ? null : caloriesBurnedEst,
          prCount,
        }
      },
      () => {
        const store = getMemStore(ctx.dbRuntime.memory)
        const priorSets = store.sessions.filter((s) => s.memberId === memberId).flatMap((s) => s.sets)
        const prFlags = detectPersonalRecords(args.sets, priorSets)
        const id = randomUUID()
        store.sessions.push({
          id,
          householdId: ctx.householdId!,
          memberId,
          workoutDate,
          title: args.title,
          category: args.category,
          durationMinutes: args.durationMinutes,
          caloriesBurnedEst: isChild ? null : caloriesBurnedEst,
          notes: args.notes ?? null,
          sets: args.sets.map((s, i) => ({
            exerciseName: s.exerciseName,
            reps: s.reps ?? null,
            weightKg: s.weightKg ?? null,
            durationSec: s.durationSec ?? null,
            distanceMeters: s.distanceMeters ?? null,
            isPr: Boolean(prFlags[i]?.isPr),
          })),
        })
        return {
          ok: true,
          isChild,
          sessionId: id,
          workoutDate,
          title: args.title,
          category: args.category,
          durationMinutes: args.durationMinutes,
          caloriesBurnedEst: isChild ? null : caloriesBurnedEst,
          prCount: prFlags.filter((p) => p.isPr).length,
        }
      },
    )
  },
}

export const getWorkoutsTool: RegisteredTool = {
  name: 'get_workouts',
  requiresHouseholdId: true,
  description: 'Fetch recent workouts and weekly movement totals for the active member.',
  parameters: {
    type: 'object',
    properties: {
      days: { type: 'number', description: 'Lookback days (default 7)' },
      memberId: { type: 'string' },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        days: z.number().int().min(1).max(60).default(7),
        memberId: z.string().optional(),
      })
      .parse(rawArgs ?? {})
    const { memberId, isChild } = await resolveActiveMemberInfo(ctx, args.memberId)
    const cutoffDt = new Date(Date.now() - args.days * 86_400_000)
    const cutoffIso = cutoffDt.toISOString().slice(0, 10)

    return await ctx.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(ctx.householdId) || !isUuid(memberId)) throw new Error('UUID_REQUIRED')
        const rows = await db
          .select()
          .from(workoutSessions)
          .where(
            and(
              eq(workoutSessions.householdId, ctx.householdId),
              eq(workoutSessions.memberId, memberId),
              gte(workoutSessions.workoutDate, cutoffIso),
            ),
          )
          .orderBy(desc(workoutSessions.workoutDate), desc(workoutSessions.startedAt))
          .limit(30)

        const cleanRows = rows.map((r) => ({
          id: r.id,
          workoutDate: r.workoutDate,
          title: r.title,
          category: r.category,
          durationMinutes: r.durationMinutes,
          caloriesBurnedEst: isChild ? null : r.caloriesBurnedEst,
        }))
        return {
          ok: true,
          isChild,
          summary: summarizeWeeklyMovement(cleanRows, { isChild }),
          sessions: cleanRows,
        }
      },
      () => {
        const store = getMemStore(ctx.dbRuntime.memory)
        const rows = store.sessions
          .filter((s) => s.householdId === ctx.householdId && s.memberId === memberId && s.workoutDate >= cutoffIso)
          .map((s) => ({
            id: s.id,
            workoutDate: s.workoutDate,
            title: s.title,
            category: s.category,
            durationMinutes: s.durationMinutes,
            caloriesBurnedEst: isChild ? null : s.caloriesBurnedEst,
          }))
        return {
          ok: true,
          isChild,
          summary: summarizeWeeklyMovement(rows, { isChild }),
          sessions: rows,
        }
      },
    )
  },
}

export const suggestWorkoutTool: RegisteredTool = {
  name: 'suggest_workout',
  requiresHouseholdId: true,
  description: 'Suggest exercises from the catalog filtered by category, equipment, and kid-safety.',
  parameters: {
    type: 'object',
    properties: {
      category: { type: 'string', enum: ['strength', 'cardio', 'mobility', 'sports', 'walk', 'hiit', 'play'] },
      equipment: { type: 'string', description: 'e.g. bodyweight, dumbbell, mat, none' },
      minutesAvailable: { type: 'number' },
      memberId: { type: 'string' },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        category: z.enum(['strength', 'cardio', 'mobility', 'sports', 'walk', 'hiit', 'play']).optional(),
        equipment: z.string().optional(),
        minutesAvailable: z.number().int().min(5).max(120).default(20),
        memberId: z.string().optional(),
      })
      .parse(rawArgs ?? {})
    const { isChild } = await resolveActiveMemberInfo(ctx, args.memberId)

    const catalog = await ctx.dbRuntime.runSafe(
      async (db) => {
        const rows = await db.select().from(exerciseCatalog).limit(100)
        return rows.length > 0 ? rows : SEED_EXERCISE_CATALOG
      },
      () => SEED_EXERCISE_CATALOG,
    )

    const filtered = catalog.filter((ex) => {
      if (isChild && !ex.kidFriendly) return false
      if (args.category && ex.category !== args.category) return false
      if (args.equipment && !ex.equipment.toLowerCase().includes(args.equipment.toLowerCase())) return false
      return true
    })

    return {
      ok: true,
      isChild,
      minutesAvailable: args.minutesAvailable,
      exercises: filtered.slice(0, 6).map((ex) => ({
        name: ex.name,
        category: ex.category,
        equipment: ex.equipment,
        muscleGroup: ex.muscleGroup,
        instructions: ex.instructions,
      })),
    }
  },
}

export const logBodyMetricsTool: RegisteredTool = {
  name: 'log_body_metrics',
  requiresHouseholdId: true,
  description: 'Record hydration (waterMl), steps, sleepMinutes, mood (1-5), or energy (1-5) for today.',
  parameters: {
    type: 'object',
    properties: {
      waterMl: { type: 'number' },
      steps: { type: 'number' },
      sleepMinutes: { type: 'number' },
      moodScore: { type: 'number' },
      energyScore: { type: 'number' },
      weightKg: { type: 'number', description: 'Adults only' },
      metricDate: { type: 'string' },
      memberId: { type: 'string' },
    },
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        waterMl: z.number().int().min(0).max(15000).optional(),
        steps: z.number().int().min(0).max(150000).optional(),
        sleepMinutes: z.number().int().min(0).max(1440).optional(),
        moodScore: z.number().int().min(1).max(5).optional(),
        energyScore: z.number().int().min(1).max(5).optional(),
        weightKg: z.number().min(20).max(350).optional(),
        metricDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        memberId: z.string().optional(),
      })
      .parse(rawArgs ?? {})
    const metricDate = args.metricDate ?? formatDateInTimeZone(new Date(), ctx.timeZone)
    const { memberId, isChild } = await resolveActiveMemberInfo(ctx, args.memberId)

    return await ctx.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(ctx.householdId) || !isUuid(memberId)) throw new Error('UUID_REQUIRED')
        const [existing] = await db
          .select()
          .from(memberBodyMetrics)
          .where(and(eq(memberBodyMetrics.memberId, memberId), eq(memberBodyMetrics.metricDate, metricDate)))
          .limit(1)
        const payload = {
          waterMl: args.waterMl !== undefined ? args.waterMl : existing?.waterMl ?? null,
          steps: args.steps !== undefined ? args.steps : existing?.steps ?? null,
          sleepMinutes: args.sleepMinutes !== undefined ? args.sleepMinutes : existing?.sleepMinutes ?? null,
          moodScore: args.moodScore !== undefined ? args.moodScore : existing?.moodScore ?? null,
          energyScore: args.energyScore !== undefined ? args.energyScore : existing?.energyScore ?? null,
          weightKg: isChild ? null : args.weightKg !== undefined ? args.weightKg : existing?.weightKg ?? null,
        }
        await db
          .insert(memberBodyMetrics)
          .values({
            householdId: ctx.householdId,
            memberId,
            metricDate,
            ...payload,
          })
          .onConflictDoUpdate({
            target: [memberBodyMetrics.memberId, memberBodyMetrics.metricDate],
            set: payload,
          })
        return { ok: true, isChild, metricDate, ...payload }
      },
      () => {
        const store = getMemStore(ctx.dbRuntime.memory)
        const idx = store.metrics.findIndex((m) => m.memberId === memberId && m.metricDate === metricDate)
        const prev = idx >= 0 ? store.metrics[idx] : undefined
        const next: MemMetric = {
          householdId: ctx.householdId!,
          memberId,
          metricDate,
          waterMl: args.waterMl ?? prev?.waterMl ?? null,
          steps: args.steps ?? prev?.steps ?? null,
          sleepMinutes: args.sleepMinutes ?? prev?.sleepMinutes ?? null,
          moodScore: args.moodScore ?? prev?.moodScore ?? null,
          energyScore: args.energyScore ?? prev?.energyScore ?? null,
          weightKg: isChild ? null : args.weightKg ?? prev?.weightKg ?? null,
          notes: prev?.notes ?? null,
        }
        if (idx >= 0) store.metrics[idx] = next
        else store.metrics.push(next)
        return { ok: true, isChild, ...next }
      },
    )
  },
}

export const EXERCISE_TOOLS: Record<string, RegisteredTool> = {
  log_workout: logWorkoutTool,
  get_workouts: getWorkoutsTool,
  suggest_workout: suggestWorkoutTool,
  log_body_metrics: logBodyMetricsTool,
}
