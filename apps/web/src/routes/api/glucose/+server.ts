import type { RequestHandler } from './$types'
import { a1cLogs, foodLogs, glucoseReadings, insulinLogs } from '@meal-plan/db'
import {
  GLUCOSE_READING_CONTEXTS,
  GLUCOSE_SOURCES,
  GLUCOSE_UNITS,
  INSULIN_KINDS,
  classifyGlucoseLevel,
  classifyKetones,
  computeGlycemicStats,
  correlateMealsWithGlucose,
  normalizeDiabetesProfile,
} from '@meal-plan/domain'
import { and, asc, desc, eq, gte, lte } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { resolveHouseholdTimeZone } from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import {
  ISO_DATE_RE,
  TIME_HHMM_RE,
  assertFoodLogInHousehold,
  assertMealPlanEntryInHousehold,
  clampDays,
  deriveDateAndTime,
  parseIsoTimestampOrNow,
  resolveDateWindow,
  resolveDiabetesMember,
  toValidatedMgDl,
} from '$lib/server/diabetes'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const CreateGlucoseReadingSchema = z
  .object({
    memberId: z.string().uuid().optional(),
    value: z.number().positive().optional(),
    valueMgDl: z.number().positive().optional(),
    unit: z.enum(GLUCOSE_UNITS).default('mg/dL'),
    context: z.enum(GLUCOSE_READING_CONTEXTS).default('other'),
    source: z.enum(GLUCOSE_SOURCES).default('meter'),
    recordedAt: z.string().trim().min(1).optional(),
    readingDate: z.string().regex(ISO_DATE_RE, 'readingDate must be YYYY-MM-DD').optional(),
    readingTime: z.string().regex(TIME_HHMM_RE, 'readingTime must be HH:MM').optional(),
    foodLogId: z.string().uuid().nullable().optional(),
    mealPlanEntryId: z.string().uuid().nullable().optional(),
    carbsConsumedG: z.number().min(0).max(500).nullable().optional(),
    rescueCarbsG: z.number().min(0).max(200).nullable().optional(),
    ketonesMmol: z.number().min(0).max(20).nullable().optional(),
    symptoms: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
    notes: z.string().trim().max(500).nullable().optional(),
    // Optional simultaneous insulin entry
    insulinUnits: z.number().min(0.1).max(200).nullable().optional(),
    insulinKind: z.enum(INSULIN_KINDS).optional(),
    insulinName: z.string().trim().max(80).nullable().optional(),
    injectionSite: z.string().trim().max(80).nullable().optional(),
  })
  .refine((d) => d.value !== undefined || d.valueMgDl !== undefined, {
    message: 'Glucose value is required',
    path: ['value'],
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

    const readingConds = [
      eq(glucoseReadings.householdId, householdId),
      eq(glucoseReadings.memberId, member.id),
      gte(glucoseReadings.readingDate, fromDate),
      ...(toDate ? [lte(glucoseReadings.readingDate, toDate)] : []),
    ]

    const insulinConds = [
      eq(insulinLogs.householdId, householdId),
      eq(insulinLogs.memberId, member.id),
      gte(insulinLogs.logDate, fromDate),
      ...(toDate ? [lte(insulinLogs.logDate, toDate)] : []),
    ]

    const mealConds = [
      eq(foodLogs.householdId, householdId),
      eq(foodLogs.memberId, member.id),
      gte(foodLogs.logDate, fromDate),
      ...(toDate ? [lte(foodLogs.logDate, toDate)] : []),
    ]

    const [readings, insulin, a1c, meals] = await Promise.all([
      db
        .select()
        .from(glucoseReadings)
        .where(and(...readingConds))
        .orderBy(asc(glucoseReadings.recordedAt)),
      db
        .select()
        .from(insulinLogs)
        .where(and(...insulinConds))
        .orderBy(asc(insulinLogs.administeredAt)),
      db
        .select()
        .from(a1cLogs)
        .where(and(eq(a1cLogs.householdId, householdId), eq(a1cLogs.memberId, member.id)))
        .orderBy(desc(a1cLogs.labDate))
        .limit(20),
      db
        .select({
          id: foodLogs.id,
          title: foodLogs.title,
          mealSlot: foodLogs.mealSlot,
          logDate: foodLogs.logDate,
          loggedAt: foodLogs.loggedAt,
          calories: foodLogs.calories,
          carbsG: foodLogs.carbsG,
          fiberG: foodLogs.fiberG,
          sugarG: foodLogs.sugarG,
          addedSugarG: foodLogs.addedSugarG,
          proteinG: foodLogs.proteinG,
          fatG: foodLogs.fatG,
        })
        .from(foodLogs)
        .where(and(...mealConds))
        .orderBy(desc(foodLogs.loggedAt)),
    ])

    const profile = normalizeDiabetesProfile(member.diabetesProfileJson)
    const stats = computeGlycemicStats(readings, member.diabetesProfileJson)
    const mealImpacts = correlateMealsWithGlucose(meals, readings, member.diabetesProfileJson)

    return apiOk({
      memberId: member.id,
      memberName: member.displayName,
      days,
      profile,
      readings,
      insulinLogs: insulin,
      a1cLogs: a1c,
      stats,
      mealImpacts,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/glucose')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateGlucoseReadingSchema)
    const db = getDb()

    const member = await resolveDiabetesMember(db, householdId, user.id, body.memberId, {
      preferDiabetic: false,
    })

    const valueMgDl =
      body.value !== undefined
        ? toValidatedMgDl(body.value, body.unit)
        : toValidatedMgDl(body.valueMgDl!, 'mg/dL')

    if (body.foodLogId) {
      await assertFoodLogInHousehold(db, householdId, body.foodLogId)
    }
    if (body.mealPlanEntryId) {
      await assertMealPlanEntryInHousehold(db, householdId, body.mealPlanEntryId)
    }

    const recordedAt = parseIsoTimestampOrNow(body.recordedAt)
    const tz =
      body.readingDate && body.readingTime
        ? null
        : await resolveHouseholdTimeZone(db, householdId)
    const { date: readingDate, time: readingTime } = deriveDateAndTime(
      recordedAt,
      tz,
      body.readingDate,
      body.readingTime,
    )

    const { reading, insulinLog } = await db.transaction(async (tx) => {
      const [createdReading] = await tx
        .insert(glucoseReadings)
        .values({
          householdId,
          memberId: member.id,
          recordedAt,
          readingDate,
          readingTime,
          valueMgDl,
          context: body.context,
          source: body.source,
          foodLogId: body.foodLogId ?? null,
          mealPlanEntryId: body.mealPlanEntryId ?? null,
          carbsConsumedG: body.carbsConsumedG ?? null,
          rescueCarbsG: body.rescueCarbsG ?? null,
          ketonesMmol: body.ketonesMmol ?? null,
          symptoms: body.symptoms ?? [],
          notes: body.notes ?? null,
        })
        .returning()

      if (!createdReading) {
        throw new ApiError(500, 'Failed to save glucose reading')
      }

      let createdInsulin: typeof insulinLogs.$inferSelect | null = null
      if (typeof body.insulinUnits === 'number' && body.insulinUnits > 0) {
        const [ins] = await tx
          .insert(insulinLogs)
          .values({
            householdId,
            memberId: member.id,
            administeredAt: recordedAt,
            logDate: readingDate,
            logTime: readingTime,
            insulinKind: body.insulinKind ?? 'bolus',
            insulinName: body.insulinName ?? null,
            units: body.insulinUnits,
            carbsCoveredG: body.carbsConsumedG ?? null,
            glucoseReadingId: createdReading.id,
            foodLogId: body.foodLogId ?? null,
            injectionSite: body.injectionSite ?? null,
            notes: body.notes ?? null,
          })
          .returning()
        createdInsulin = ins ?? null
      }

      return { reading: createdReading, insulinLog: createdInsulin }
    })

    const baseClassification = classifyGlucoseLevel(valueMgDl, member.diabetesProfileJson)
    const ketoneAlert = classifyKetones(reading.ketonesMmol)
    const combinedAlert = [baseClassification.safetyAlert, ketoneAlert?.safetyAlert]
      .filter(Boolean)
      .join(' ')
    const classification = {
      ...baseClassification,
      tone:
        ketoneAlert?.tone === 'danger' || baseClassification.tone === 'danger'
          ? ('danger' as const)
          : ketoneAlert?.tone === 'warning' || baseClassification.tone === 'warning'
            ? ('warning' as const)
            : ('success' as const),
      safetyAlert: combinedAlert || null,
    }

    return apiOk(
      {
        reading,
        insulinLog,
        classification,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/glucose')
  }
}
