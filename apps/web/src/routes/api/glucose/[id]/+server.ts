import type { RequestHandler } from './$types'
import { glucoseReadings, householdMembers } from '@meal-plan/db'
import {
  GLUCOSE_READING_CONTEXTS,
  GLUCOSE_SOURCES,
  GLUCOSE_UNITS,
  classifyGlucoseLevel,
  classifyKetones,
} from '@meal-plan/domain'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { resolveHouseholdTimeZone } from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import {
  ISO_DATE_RE,
  TIME_HHMM_RE,
  assertFoodLogInHousehold,
  assertMealPlanEntryInHousehold,
  deriveDateAndTime,
  parseIsoTimestampOrNow,
  toValidatedMgDl,
} from '$lib/server/diabetes'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdateGlucoseReadingSchema = z.object({
  value: z.number().positive().optional(),
  valueMgDl: z.number().positive().optional(),
  unit: z.enum(GLUCOSE_UNITS).default('mg/dL'),
  context: z.enum(GLUCOSE_READING_CONTEXTS).optional(),
  source: z.enum(GLUCOSE_SOURCES).optional(),
  recordedAt: z.string().trim().min(1).optional(),
  readingDate: z.string().regex(ISO_DATE_RE, 'readingDate must be YYYY-MM-DD').optional(),
  readingTime: z.string().regex(TIME_HHMM_RE, 'readingTime must be HH:MM').optional(),
  carbsConsumedG: z.number().min(0).max(500).nullable().optional(),
  rescueCarbsG: z.number().min(0).max(200).nullable().optional(),
  ketonesMmol: z.number().min(0).max(20).nullable().optional(),
  symptoms: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  foodLogId: z.string().uuid().nullable().optional(),
  mealPlanEntryId: z.string().uuid().nullable().optional(),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid glucose reading ID')
    const body = await parseJsonBody(request, UpdateGlucoseReadingSchema)
    const db = getDb()

    if (body.foodLogId) {
      await assertFoodLogInHousehold(db, householdId, body.foodLogId)
    }
    if (body.mealPlanEntryId) {
      await assertMealPlanEntryInHousehold(db, householdId, body.mealPlanEntryId)
    }

    const updates: Partial<typeof glucoseReadings.$inferInsert> = {
      updatedAt: new Date(),
    }

    if (body.value !== undefined) {
      updates.valueMgDl = toValidatedMgDl(body.value, body.unit)
    } else if (body.valueMgDl !== undefined) {
      updates.valueMgDl = toValidatedMgDl(body.valueMgDl, 'mg/dL')
    }

    if (body.context !== undefined) updates.context = body.context
    if (body.source !== undefined) updates.source = body.source

    if (body.recordedAt !== undefined) {
      const recordedAt = parseIsoTimestampOrNow(body.recordedAt)
      updates.recordedAt = recordedAt
      if (!body.readingDate || !body.readingTime) {
        const tz = await resolveHouseholdTimeZone(db, householdId)
        const derived = deriveDateAndTime(recordedAt, tz, body.readingDate, body.readingTime)
        updates.readingDate = derived.date
        updates.readingTime = derived.time
      }
    }
    if (body.readingDate !== undefined) updates.readingDate = body.readingDate
    if (body.readingTime !== undefined) updates.readingTime = body.readingTime
    if (body.carbsConsumedG !== undefined) updates.carbsConsumedG = body.carbsConsumedG
    if (body.rescueCarbsG !== undefined) updates.rescueCarbsG = body.rescueCarbsG
    if (body.ketonesMmol !== undefined) updates.ketonesMmol = body.ketonesMmol
    if (body.symptoms !== undefined) updates.symptoms = body.symptoms
    if (body.notes !== undefined) updates.notes = body.notes
    if (body.foodLogId !== undefined) updates.foodLogId = body.foodLogId
    if (body.mealPlanEntryId !== undefined) updates.mealPlanEntryId = body.mealPlanEntryId

    const [updated] = await db
      .update(glucoseReadings)
      .set(updates)
      .where(and(eq(glucoseReadings.id, params.id), eq(glucoseReadings.householdId, householdId)))
      .returning()

    if (!updated) throw new ApiError(404, 'Glucose reading not found')

    const [member] = await db
      .select({ diabetesProfileJson: householdMembers.diabetesProfileJson })
      .from(householdMembers)
      .where(
        and(
          eq(householdMembers.id, updated.memberId),
          eq(householdMembers.householdId, householdId),
        ),
      )
      .limit(1)

    const baseClassification = classifyGlucoseLevel(updated.valueMgDl, member?.diabetesProfileJson)
    const ketoneAlert = classifyKetones(updated.ketonesMmol)
    const combinedAlert = [baseClassification.safetyAlert, ketoneAlert?.safetyAlert]
      .filter(Boolean)
      .join(' ')

    return apiOk({
      reading: updated,
      classification: {
        ...baseClassification,
        tone:
          ketoneAlert?.tone === 'danger' || baseClassification.tone === 'danger'
            ? ('danger' as const)
            : ketoneAlert?.tone === 'warning' || baseClassification.tone === 'warning'
              ? ('warning' as const)
              : ('success' as const),
        safetyAlert: combinedAlert || null,
      },
    })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/glucose/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid glucose reading ID')

    const deleted = await getDb()
      .delete(glucoseReadings)
      .where(and(eq(glucoseReadings.id, params.id), eq(glucoseReadings.householdId, householdId)))
      .returning({ id: glucoseReadings.id })

    if (deleted.length === 0) throw new ApiError(404, 'Glucose reading not found')
    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/glucose/[id]')
  }
}
