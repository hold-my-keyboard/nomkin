import type { RequestHandler } from './$types'
import { insulinLogs } from '@meal-plan/db'
import { INSULIN_KINDS } from '@meal-plan/domain'
import { and, desc, eq, gte, lte } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { resolveHouseholdTimeZone } from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import {
  ISO_DATE_RE,
  TIME_HHMM_RE,
  assertFoodLogInHousehold,
  assertGlucoseReadingInHousehold,
  clampDays,
  deriveDateAndTime,
  parseIsoTimestampOrNow,
  resolveDateWindow,
  resolveDiabetesMember,
} from '$lib/server/diabetes'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const CreateInsulinLogSchema = z.object({
  memberId: z.string().uuid().optional(),
  units: z.number().gt(0, 'Insulin units must be greater than 0').max(200),
  insulinKind: z.enum(INSULIN_KINDS).default('bolus'),
  insulinName: z.string().trim().max(80).nullable().optional(),
  carbsCoveredG: z.number().min(0).max(500).nullable().optional(),
  glucoseReadingId: z.string().uuid().nullable().optional(),
  foodLogId: z.string().uuid().nullable().optional(),
  injectionSite: z.string().trim().max(80).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  administeredAt: z.string().trim().min(1).optional(),
  logDate: z.string().regex(ISO_DATE_RE, 'logDate must be YYYY-MM-DD').optional(),
  logTime: z.string().regex(TIME_HHMM_RE, 'logTime must be HH:MM').optional(),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const db = getDb()
    const member = await resolveDiabetesMember(
      db,
      householdId,
      user.id,
      url.searchParams.get('memberId'),
      { preferDiabetic: true },
    )

    const days = clampDays(url.searchParams.get('days'), 14)
    const tz = await resolveHouseholdTimeZone(db, householdId)
    const { fromDate, toDate } = resolveDateWindow({
      days,
      fromParam: url.searchParams.get('from'),
      toParam: url.searchParams.get('to'),
      timeZone: tz,
    })

    const rows = await db
      .select()
      .from(insulinLogs)
      .where(
        and(
          eq(insulinLogs.householdId, householdId),
          eq(insulinLogs.memberId, member.id),
          gte(insulinLogs.logDate, fromDate),
          ...(toDate ? [lte(insulinLogs.logDate, toDate)] : []),
        ),
      )
      .orderBy(desc(insulinLogs.administeredAt))

    return apiOk({
      memberId: member.id,
      days,
      insulinLogs: rows,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/insulin')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateInsulinLogSchema)
    const db = getDb()

    const member = await resolveDiabetesMember(db, householdId, user.id, body.memberId, {
      preferDiabetic: false,
    })

    if (body.glucoseReadingId) {
      await assertGlucoseReadingInHousehold(db, householdId, body.glucoseReadingId)
    }
    if (body.foodLogId) {
      await assertFoodLogInHousehold(db, householdId, body.foodLogId)
    }

    const administeredAt = parseIsoTimestampOrNow(body.administeredAt)
    const tz =
      body.logDate && body.logTime ? null : await resolveHouseholdTimeZone(db, householdId)
    const { date: logDate, time: logTime } = deriveDateAndTime(
      administeredAt,
      tz,
      body.logDate,
      body.logTime,
    )

    const [created] = await db
      .insert(insulinLogs)
      .values({
        householdId,
        memberId: member.id,
        administeredAt,
        logDate,
        logTime,
        insulinKind: body.insulinKind,
        insulinName: body.insulinName ?? null,
        units: body.units,
        carbsCoveredG: body.carbsCoveredG ?? null,
        glucoseReadingId: body.glucoseReadingId ?? null,
        foodLogId: body.foodLogId ?? null,
        injectionSite: body.injectionSite ?? null,
        notes: body.notes ?? null,
      })
      .returning()

    if (!created) {
      throw new ApiError(500, 'Failed to save insulin log')
    }

    return apiOk({ insulinLog: created }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/insulin')
  }
}
