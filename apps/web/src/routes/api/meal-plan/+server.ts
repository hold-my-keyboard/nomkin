import type { RequestHandler } from './$types'
import { households, mealPlanEntries, mealPlanItems, recipes } from '@meal-plan/db'
import {
  MealPlanMemberTweakSchema,
  classifyGroceryAisle,
  normalizeCanonicalIngredientKey,
} from '@meal-plan/domain'
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import {
  assertActiveProduct,
  assertAdultOrAdmin,
  assertRecipeReadable,
} from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import {
  ISO_DATE_RE,
  addDaysIso,
  getCurrentMondayIso,
  loadAccessibleRecipesByIds,
  toUtcMondayIso,
} from '$lib/server/meal-plan-needs'

const InlineMealPlanItemSchema = z.object({
  name: z.string().trim().min(1, 'Item name is required').max(200),
  quantity: z.number().positive().max(10_000).default(1),
  unit: z.string().trim().max(40).nullable().optional(),
  category: z.string().trim().max(100).nullable().optional(),
  productId: z.string().uuid().nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
})

const CreateMealPlanEntrySchema = z.object({
  planDate: z.string().regex(ISO_DATE_RE, 'planDate must be YYYY-MM-DD'),
  mealSlot: z.enum(['breakfast', 'lunch', 'dinner', 'snack']),
  recipeId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1, 'Meal title is required').max(250),
  servings: z.number().positive().max(200).nullable().optional(),
  memberPortionsJson: z.record(z.string(), z.number().min(0).max(20)).default({}),
  memberTweaksJson: z.record(z.string(), MealPlanMemberTweakSchema).optional(),
  notes: z.string().max(2000).nullable().optional(),
  items: z.array(InlineMealPlanItemSchema).max(60).optional(),
})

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

    const entries = await db
      .select()
      .from(mealPlanEntries)
      .where(
        and(
          eq(mealPlanEntries.householdId, householdId),
          gte(mealPlanEntries.planDate, weekStart),
          lte(mealPlanEntries.planDate, weekEnd),
        ),
      )
      .orderBy(asc(mealPlanEntries.planDate), asc(mealPlanEntries.createdAt))

    const entryIds = entries.map((e) => e.id)
    const recipeIds = [...new Set(entries.map((e) => e.recipeId).filter((id): id is string => Boolean(id)))]

    const [recipeMap, entryItems] = await Promise.all([
      loadAccessibleRecipesByIds(db, householdId, recipeIds),
      entryIds.length > 0
        ? db
            .select()
            .from(mealPlanItems)
            .where(
              and(
                eq(mealPlanItems.householdId, householdId),
                inArray(mealPlanItems.mealPlanEntryId, entryIds),
              ),
            )
            .orderBy(asc(mealPlanItems.createdAt))
        : Promise.resolve([]),
    ])

    const itemsByEntryId = new Map<string, Array<typeof mealPlanItems.$inferSelect>>()
    for (const item of entryItems) {
      if (!item.mealPlanEntryId) continue
      const arr = itemsByEntryId.get(item.mealPlanEntryId) ?? []
      arr.push(item)
      itemsByEntryId.set(item.mealPlanEntryId, arr)
    }

    const enriched = entries.map((e) => {
      const r = e.recipeId ? (recipeMap.get(e.recipeId) ?? null) : null
      return {
        ...e,
        memberTweaksJson: e.memberTweaksJson ?? {},
        recipe: r
          ? {
              ...r,
              carbsPerServingG: r.carbsPerServingG,
              fiberPerServingG: r.fiberPerServingG,
              sugarPerServingG: r.sugarPerServingG,
              addedSugarPerServingG: r.addedSugarPerServingG,
              fatPerServingG: r.fatPerServingG,
            }
          : null,
        items: itemsByEntryId.get(e.id) ?? [],
      }
    })

    return apiOk({
      weekStart,
      weekEnd,
      entries: enriched,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/meal-plan')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await assertAdultOrAdmin(locals)
    const body = await parseJsonBody(request, CreateMealPlanEntrySchema)
    const db = getDb()

    let linkedRecipe: typeof recipes.$inferSelect | null = null
    if (body.recipeId) {
      linkedRecipe = await assertRecipeReadable(db, body.recipeId, householdId)
    }

    const productCategoryById = new Map<string, string | null>()
    const inlineItems = body.items ?? []
    for (const item of inlineItems) {
      if (item.productId && !productCategoryById.has(item.productId)) {
        const prod = await assertActiveProduct(db, item.productId, householdId)
        productCategoryById.set(prod.id, prod.category ?? null)
      }
    }

    const weekStartDate = toUtcMondayIso(body.planDate)

    const outcome = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(mealPlanEntries)
        .values({
          householdId,
          planDate: body.planDate,
          mealSlot: body.mealSlot,
          recipeId: body.recipeId ?? null,
          title: body.title,
          servings: body.servings ?? null,
          memberPortionsJson: body.memberPortionsJson,
          memberTweaksJson: body.memberTweaksJson ?? {},
          notes: body.notes ?? null,
        })
        .returning()

      if (!created) throw new ApiError(500, 'Failed to create meal plan entry')

      let insertedItems: Array<typeof mealPlanItems.$inferSelect> = []
      if (inlineItems.length > 0) {
        insertedItems = await tx
          .insert(mealPlanItems)
          .values(
            inlineItems.map((item) => {
              const prodCat = item.productId ? (productCategoryById.get(item.productId) ?? null) : null
              const canonicalKey =
                normalizeCanonicalIngredientKey(item.name) || item.name.trim().toLowerCase()
              const category =
                item.category?.trim() || classifyGroceryAisle(item.name, prodCat)
              return {
                householdId,
                mealPlanEntryId: created.id,
                weekStartDate,
                productId: item.productId ?? null,
                name: item.name,
                canonicalKey,
                quantity: item.quantity,
                unit: item.unit?.trim() || null,
                category,
                notes: item.notes ?? null,
              }
            }),
          )
          .returning()
      }

      return { created, insertedItems }
    })

    return apiOk(
      {
        entry: {
          ...outcome.created,
          recipe: linkedRecipe,
          items: outcome.insertedItems,
        },
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/meal-plan')
  }
}
