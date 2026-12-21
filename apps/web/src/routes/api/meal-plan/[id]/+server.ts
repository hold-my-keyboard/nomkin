import type { RequestHandler } from './$types'
import { mealPlanEntries, mealPlanItems } from '@meal-plan/db'
import { MealPlanMemberTweakSchema } from '@meal-plan/domain'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { assertAdultOrAdmin, assertRecipeReadable } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'
import { ISO_DATE_RE, loadAccessibleRecipesByIds, toUtcMondayIso } from '$lib/server/meal-plan-needs'

const UpdateMealPlanSchema = z.object({
  planDate: z.string().regex(ISO_DATE_RE, 'planDate must be YYYY-MM-DD').optional(),
  mealSlot: z.enum(['breakfast', 'lunch', 'dinner', 'snack']).optional(),
  recipeId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(250).optional(),
  servings: z.number().positive().max(200).nullable().optional(),
  memberPortionsJson: z.record(z.string(), z.number().min(0).max(20)).optional(),
  memberTweaksJson: z.record(z.string(), MealPlanMemberTweakSchema).optional(),
  notes: z.string().max(2000).nullable().optional(),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await assertAdultOrAdmin(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid meal plan entry ID')
    const body = await parseJsonBody(request, UpdateMealPlanSchema)
    const db = getDb()

    // Plug cross-household IDOR: verify newly linked recipe is readable by caller's household
    if (body.recipeId) {
      await assertRecipeReadable(db, body.recipeId, householdId)
    }

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(mealPlanEntries)
        .set(body)
        .where(and(eq(mealPlanEntries.id, params.id), eq(mealPlanEntries.householdId, householdId)))
        .returning()

      if (!row) return null

      if (body.planDate) {
        const newWeekStart = toUtcMondayIso(body.planDate)
        await tx
          .update(mealPlanItems)
          .set({ weekStartDate: newWeekStart })
          .where(
            and(
              eq(mealPlanItems.mealPlanEntryId, params.id),
              eq(mealPlanItems.householdId, householdId),
            ),
          )
      }

      return row
    })

    if (!updated) throw new ApiError(404, 'Meal plan entry not found')

    const [recipeMap, items] = await Promise.all([
      updated.recipeId
        ? loadAccessibleRecipesByIds(db, householdId, [updated.recipeId])
        : Promise.resolve(new Map()),
      db
        .select()
        .from(mealPlanItems)
        .where(
          and(
            eq(mealPlanItems.mealPlanEntryId, updated.id),
            eq(mealPlanItems.householdId, householdId),
          ),
        )
        .orderBy(asc(mealPlanItems.createdAt)),
    ])

    return apiOk({
      entry: {
        ...updated,
        memberTweaksJson: updated.memberTweaksJson ?? {},
        recipe: updated.recipeId ? (recipeMap.get(updated.recipeId) ?? null) : null,
        items,
      },
    })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/meal-plan/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await assertAdultOrAdmin(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid meal plan entry ID')

    const deleted = await getDb()
      .delete(mealPlanEntries)
      .where(and(eq(mealPlanEntries.id, params.id), eq(mealPlanEntries.householdId, householdId)))
      .returning({ id: mealPlanEntries.id })

    if (deleted.length === 0) throw new ApiError(404, 'Meal plan entry not found')
    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/meal-plan/[id]')
  }
}
