import type { RequestHandler } from './$types'
import { insulinLogs } from '@meal-plan/db'
import { INSULIN_KINDS } from '@meal-plan/domain'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { resolveHouseholdTimeZone } from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import {
  ISO_DATE_RE,
  TIME_HHMM_RE,
  assertFoodLogInHousehold,
  assertGlucoseReadingInHousehold,
  deriveDateAndTime,
  parseIsoTimestampOrNow,
} from '$lib/server/diabetes'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdateInsulinLogSchema = z.object({
  units: z.number().gt(0, 'Insulin units must be greater than 0').max(200).optional(),
  insulinKind: z.enum(INSULIN_KINDS).optional(),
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

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid insulin log ID')
    const body = await parseJsonBody(request, UpdateInsulinLogSchema)
    const db = getDb()

    if (body.glucoseReadingId) {
      await assertGlucoseReadingInHousehold(db, householdId, body.glucoseReadingId)
    }
    if (body.foodLogId) {
      await assertFoodLogInHousehold(db, householdId, body.foodLogId)
    }

    const updates: Partial<typeof insulinLogs.$inferInsert> = {
      updatedAt: new Date(),
    }

    if (body.units !== undefined) updates.units = body.units
    if (body.insulinKind !== undefined) updates.insulinKind = body.insulinKind
    if (body.insulinName !== undefined) updates.insulinName = body.insulinName
    if (body.carbsCoveredG !== undefined) updates.carbsCoveredG = body.carbsCoveredG
    if (body.glucoseReadingId !== undefined) updates.glucoseReadingId = body.glucoseReadingId
    if (body.foodLogId !== undefined) updates.foodLogId = body.foodLogId
    if (body.injectionSite !== undefined) updates.injectionSite = body.injectionSite
    if (body.notes !== undefined) updates.notes = body.notes

    if (body.administeredAt !== undefined) {
      const administeredAt = parseIsoTimestampOrNow(body.administeredAt)
      updates.administeredAt = administeredAt
      if (!body.logDate || !body.logTime) {
        const tz = await resolveHouseholdTimeZone(db, householdId)
        const derived = deriveDateAndTime(administeredAt, tz, body.logDate, body.logTime)
        updates.logDate = derived.date
        updates.logTime = derived.time
      }
    }
    if (body.logDate !== undefined) updates.logDate = body.logDate
    if (body.logTime !== undefined) updates.logTime = body.logTime

    const [updated] = await db
      .update(insulinLogs)
      .set(updates)
      .where(and(eq(insulinLogs.id, params.id), eq(insulinLogs.householdId, householdId)))
      .returning()

    if (!updated) throw new ApiError(404, 'Insulin log not found')
    return apiOk({ insulinLog: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/insulin/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid insulin log ID')

    const deleted = await getDb()
      .delete(insulinLogs)
      .where(and(eq(insulinLogs.id, params.id), eq(insulinLogs.householdId, householdId)))
      .returning({ id: insulinLogs.id })

    if (deleted.length === 0) throw new ApiError(404, 'Insulin log not found')
    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/insulin/[id]')
  }
}
