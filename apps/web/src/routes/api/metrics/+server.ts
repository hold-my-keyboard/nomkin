import type { RequestHandler } from './$types'
import { memberBodyMetrics } from '@meal-plan/db'
import { and, desc, eq, gte, lte } from 'drizzle-orm'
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

const UpsertMetricsSchema = z.object({
  memberId: z.string().uuid().optional(),
  metricDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  weightKg: z.number().min(20).max(350).nullable().optional(),
  bodyFatPct: z.number().min(3).max(60).nullable().optional(),
  waistCm: z.number().min(30).max(250).nullable().optional(),
  restingHrBpm: z.number().int().min(30).max(220).nullable().optional(),
  steps: z.number().int().min(0).max(150000).nullable().optional(),
  sleepMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  waterMl: z.number().int().min(0).max(15000).nullable().optional(),
  moodScore: z.number().int().min(1).max(5).nullable().optional(),
  energyScore: z.number().int().min(1).max(5).nullable().optional(),
  notes: z.string().max(600).nullable().optional(),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const member = await resolveMemberForHousehold(householdId, user.id, url.searchParams.get('memberId') ?? undefined)
    const db = getDb()
    const tz = await resolveHouseholdTimeZone(db, householdId)
    const today = getTodayDateString(tz)
    const dateParam = url.searchParams.get('date')
    const days = Math.max(1, Math.min(90, Number(url.searchParams.get('days') ?? 14) || 14))
    const cutoffDt = new Date()
    cutoffDt.setDate(cutoffDt.getDate() - days)
    const cutoffIso = cutoffDt.toISOString().slice(0, 10)
    const isChild = isPediatricMember(member)

    const rows = await db
      .select()
      .from(memberBodyMetrics)
      .where(
        dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
          ? and(
              eq(memberBodyMetrics.householdId, householdId),
              eq(memberBodyMetrics.memberId, member.id),
              eq(memberBodyMetrics.metricDate, dateParam),
            )
          : and(
              eq(memberBodyMetrics.householdId, householdId),
              eq(memberBodyMetrics.memberId, member.id),
              gte(memberBodyMetrics.metricDate, cutoffIso),
              lte(memberBodyMetrics.metricDate, today),
            ),
      )
      .orderBy(desc(memberBodyMetrics.metricDate))

    const sanitized = rows.map((r) =>
      isChild
        ? { ...r, weightKg: null, bodyFatPct: null, waistCm: null }
        : r,
    )

    return apiOk({
      memberId: member.id,
      isChild,
      today,
      todayMetric: sanitized.find((r) => r.metricDate === (dateParam ?? today)) ?? null,
      history: sanitized,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/metrics')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, UpsertMetricsSchema)
    const member = await resolveMemberForHousehold(householdId, user.id, body.memberId)
    const db = getDb()
    const tz = body.metricDate ? null : await resolveHouseholdTimeZone(db, householdId)
    const metricDate = body.metricDate ?? getTodayDateString(tz)
    const isChild = isPediatricMember(member)

    const [existing] = await db
      .select()
      .from(memberBodyMetrics)
      .where(and(eq(memberBodyMetrics.memberId, member.id), eq(memberBodyMetrics.metricDate, metricDate)))
      .limit(1)

    const payload = {
      // Pediatric guardrail: never store child weight/body-fat/waist goals via self-check-in
      weightKg: isChild ? null : (body.weightKg !== undefined ? body.weightKg : existing?.weightKg ?? null),
      bodyFatPct: isChild ? null : (body.bodyFatPct !== undefined ? body.bodyFatPct : existing?.bodyFatPct ?? null),
      waistCm: isChild ? null : (body.waistCm !== undefined ? body.waistCm : existing?.waistCm ?? null),
      restingHrBpm: body.restingHrBpm !== undefined ? body.restingHrBpm : existing?.restingHrBpm ?? null,
      steps: body.steps !== undefined ? body.steps : existing?.steps ?? null,
      sleepMinutes: body.sleepMinutes !== undefined ? body.sleepMinutes : existing?.sleepMinutes ?? null,
      waterMl: body.waterMl !== undefined ? body.waterMl : existing?.waterMl ?? null,
      moodScore: body.moodScore !== undefined ? body.moodScore : existing?.moodScore ?? null,
      energyScore: body.energyScore !== undefined ? body.energyScore : existing?.energyScore ?? null,
      notes: body.notes !== undefined ? body.notes : existing?.notes ?? null,
    }

    const [saved] = await db
      .insert(memberBodyMetrics)
      .values({
        householdId,
        memberId: member.id,
        metricDate,
        ...payload,
      })
      .onConflictDoUpdate({
        target: [memberBodyMetrics.memberId, memberBodyMetrics.metricDate],
        set: payload,
      })
      .returning()

    if ((payload.waterMl ?? 0) >= 2000) {
      try {
        await awardMemberXp({
          db,
          householdId,
          memberId: member.id,
          eventKey: `hydration:${metricDate}`,
          category: 'hydration',
          xpDelta: 15,
          coinsDelta: 5,
          label: 'Hit daily hydration milestone (2,000ml+)',
          activityDate: metricDate,
          incrementFamilyQuest: false,
        })
      } catch {
        // non-fatal
      }
    }

    return apiOk({
      metric: isChild && saved ? { ...saved, weightKg: null, bodyFatPct: null, waistCm: null } : saved,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/metrics')
  }
}
