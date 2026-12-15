import type { RequestHandler } from './$types'
import { mealPlanEntries, mealPlanItems } from '@meal-plan/db'
import { classifyGroceryAisle, normalizeCanonicalIngredientKey } from '@meal-plan/domain'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { assertActiveProduct } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'
import { ISO_DATE_RE, toUtcMondayIso } from '$lib/server/meal-plan-needs'

const CreateMealPlanItemSchema = z.object({
  weekStartDate: z.string().regex(ISO_DATE_RE, 'weekStartDate must be YYYY-MM-DD'),
  mealPlanEntryId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1, 'Item name is required').max(200),
  quantity: z.number().positive().max(10_000).default(1),
  unit: z.string().trim().max(40).nullable().optional(),
  category: z.string().trim().max(100).nullable().optional(),
  productId: z.string().uuid().nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
})

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateMealPlanItemSchema)
    const db = getDb()

    let normalizedWeekStart = toUtcMondayIso(body.weekStartDate)
    if (body.mealPlanEntryId) {
      const [entry] = await db
        .select({ id: mealPlanEntries.id, planDate: mealPlanEntries.planDate })
        .from(mealPlanEntries)
        .where(
          and(
            eq(mealPlanEntries.id, body.mealPlanEntryId),
            eq(mealPlanEntries.householdId, householdId),
          ),
        )
        .limit(1)
      if (!entry) {
        throw new ApiError(404, 'Meal plan entry not found')
      }
      normalizedWeekStart = toUtcMondayIso(entry.planDate)
    }

    let productCategory: string | null = null
    if (body.productId) {
      const prod = await assertActiveProduct(db, body.productId, householdId)
      productCategory = prod.category ?? null
    }

    const canonicalKey =
      normalizeCanonicalIngredientKey(body.name) || body.name.trim().toLowerCase()
    const category = body.category?.trim() || classifyGroceryAisle(body.name, productCategory)

    const [created] = await db
      .insert(mealPlanItems)
      .values({
        householdId,
        mealPlanEntryId: body.mealPlanEntryId ?? null,
        weekStartDate: normalizedWeekStart,
        productId: body.productId ?? null,
        name: body.name,
        canonicalKey,
        quantity: body.quantity,
        unit: body.unit?.trim() || null,
        category,
        notes: body.notes ?? null,
      })
      .returning()

    return apiOk({ item: created }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/meal-plan/items')
  }
}

export const DELETE: RequestHandler = async ({ locals, url }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const id = url.searchParams.get('id')?.trim()
    if (!isUuid(id)) {
      throw new ApiError(400, 'Valid item id query parameter is required')
    }

    const deleted = await getDb()
      .delete(mealPlanItems)
      .where(and(eq(mealPlanItems.id, id), eq(mealPlanItems.householdId, householdId)))
      .returning({ id: mealPlanItems.id })

    if (deleted.length === 0) {
      throw new ApiError(404, 'Meal plan item not found')
    }

    return apiOk({ deletedId: id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/meal-plan/items')
  }
}
