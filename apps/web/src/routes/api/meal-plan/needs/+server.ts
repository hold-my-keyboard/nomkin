import type { RequestHandler } from './$types'
import { households, mealPlanNeedStates } from '@meal-plan/db'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import {
  ISO_DATE_RE,
  addDaysIso,
  computeMealPlanNeeds,
  getCurrentMondayIso,
} from '$lib/server/meal-plan-needs'

const NeedUpdateItemSchema = z.object({
  needKey: z.string().trim().min(1, 'needKey is required').max(300),
  status: z.enum(['needed', 'have_it', 'skipped']).optional(),
  adjustedQuantity: z.number().positive().max(10_000).nullable().optional(),
  adjustedUnit: z.string().trim().max(40).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
})

const PatchMealPlanNeedsSchema = z.union([
  z.object({
    weekStart: z.string().regex(ISO_DATE_RE, 'weekStart must be YYYY-MM-DD'),
    updates: z.array(NeedUpdateItemSchema).min(1).max(200),
  }),
  NeedUpdateItemSchema.extend({
    weekStart: z.string().regex(ISO_DATE_RE, 'weekStart must be YYYY-MM-DD'),
  }),
])

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const db = getDb()
    const explicitWeekStart = url.searchParams.get('weekStart')?.trim()
    let tz: string | null = null
    if (!explicitWeekStart) {
      const [hh] = await db
        .select({ timezone: households.timezone })
        .from(households)
        .where(eq(households.id, householdId))
        .limit(1)
      tz = hh?.timezone ?? null
    }
    const weekStart = explicitWeekStart || getCurrentMondayIso(new Date(), tz)
    if (!ISO_DATE_RE.test(weekStart)) {
      throw new ApiError(400, 'weekStart must be formatted as YYYY-MM-DD')
    }

    const endDateParam = url.searchParams.get('endDate')?.trim()
    if (endDateParam && !ISO_DATE_RE.test(endDateParam)) {
      throw new ApiError(400, 'endDate must be formatted as YYYY-MM-DD')
    }
    const weekEnd = endDateParam || addDaysIso(weekStart, 6)

    const result = await computeMealPlanNeeds(db, householdId, weekStart, weekEnd)

    return apiOk({
      weekStart: result.weekStart,
      weekEnd: result.weekEnd,
      needs: result.needs,
      summary: result.summary,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/meal-plan/needs')
  }
}

export const PATCH: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const parsed = await parseJsonBody(request, PatchMealPlanNeedsSchema)
    const db = getDb()

    const weekStart = parsed.weekStart
    const updates =
      'updates' in parsed
        ? parsed.updates
        : [
            {
              needKey: parsed.needKey,
              status: parsed.status,
              adjustedQuantity: parsed.adjustedQuantity,
              adjustedUnit: parsed.adjustedUnit,
              notes: parsed.notes,
            },
          ]

    const needKeys = [...new Set(updates.map((u) => u.needKey))]
    const existingRows = await db
      .select()
      .from(mealPlanNeedStates)
      .where(
        and(
          eq(mealPlanNeedStates.householdId, householdId),
          eq(mealPlanNeedStates.weekStartDate, weekStart),
          inArray(mealPlanNeedStates.needKey, needKeys),
        ),
      )

    const existingByKey = new Map(existingRows.map((r) => [r.needKey, r]))
    const now = new Date()
    const savedRows: Array<typeof mealPlanNeedStates.$inferSelect> = []

    await db.transaction(async (tx) => {
      for (const u of updates) {
        const prev = existingByKey.get(u.needKey)
        const insertStatus = (u.status ?? prev?.status ?? '') as typeof mealPlanNeedStates.$inferInsert.status
        const nextAdjustedQty =
          u.adjustedQuantity !== undefined ? u.adjustedQuantity : (prev?.adjustedQuantity ?? null)
        const nextAdjustedUnit =
          u.adjustedUnit !== undefined ? u.adjustedUnit : (prev?.adjustedUnit ?? null)
        const nextNotes = u.notes !== undefined ? u.notes : (prev?.notes ?? null)

        const [row] = await tx
          .insert(mealPlanNeedStates)
          .values({
            householdId,
            weekStartDate: weekStart,
            needKey: u.needKey,
            status: insertStatus,
            adjustedQuantity: nextAdjustedQty,
            adjustedUnit: nextAdjustedUnit,
            notes: nextNotes,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              mealPlanNeedStates.householdId,
              mealPlanNeedStates.weekStartDate,
              mealPlanNeedStates.needKey,
            ],
            set: {
              ...(u.status !== undefined ? { status: u.status } : {}),
              adjustedQuantity: nextAdjustedQty,
              adjustedUnit: nextAdjustedUnit,
              notes: nextNotes,
              updatedAt: now,
            },
          })
          .returning()

        if (row) {
          existingByKey.set(u.needKey, row)
          savedRows.push(row)
        }
      }
    })

    return apiOk({
      weekStart,
      state: savedRows[0] ?? null,
      states: savedRows,
    })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/meal-plan/needs')
  }
}
