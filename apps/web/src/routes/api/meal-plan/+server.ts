import type { RequestHandler } from './$types'
import { cookbookRecipes, cookbookShares, mealPlanEntries, recipes } from '@meal-plan/db'
import { and, asc, eq, gt, gte, inArray, isNull, lte, or } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { assertAdultOrAdmin, assertRecipeReadable } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function getCurrentMondayIso(): string {
  const now = new Date()
  const day = now.getUTCDay()
  const diff = day === 0 ? -6 : 1 - day
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + diff))
  return monday.toISOString().slice(0, 10)
}

function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

const CreateMealPlanEntrySchema = z.object({
  planDate: z.string().regex(ISO_DATE_RE, 'planDate must be YYYY-MM-DD'),
  mealSlot: z.enum(['breakfast', 'lunch', 'dinner', 'snack']),
  recipeId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1, 'Meal title is required').max(250),
  memberPortionsJson: z.record(z.string(), z.number().min(0).max(20)).default({}),
  notes: z.string().max(2000).nullable().optional(),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const weekStart = url.searchParams.get('weekStart')?.trim() || getCurrentMondayIso()
    if (!ISO_DATE_RE.test(weekStart)) {
      throw new ApiError(400, 'weekStart must be formatted as YYYY-MM-DD')
    }
    const endDateParam = url.searchParams.get('endDate')?.trim()
    const weekEnd =
      endDateParam && ISO_DATE_RE.test(endDateParam) ? endDateParam : addDays(weekStart, 6)

    const db = getDb()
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

    const recipeIds = [...new Set(entries.map((e) => e.recipeId).filter((id): id is string => Boolean(id)))]
    const recipeMap = new Map<string, typeof recipes.$inferSelect>()
    if (recipeIds.length > 0) {
      // Strictly tenant-filter linked recipes (Global, own household, or active household share)
      const now = new Date()
      const activeTimeCond = or(isNull(cookbookShares.expiresAt), gt(cookbookShares.expiresAt, now))!

      const [directAccessible, directShared, cookbookShared] = await Promise.all([
        db
          .select()
          .from(recipes)
          .where(
            and(
              inArray(recipes.id, recipeIds),
              isNull(recipes.archivedAt),
              or(eq(recipes.scope, 'global'), eq(recipes.householdId, householdId))!,
            ),
          ),
        db
          .select({ recipeId: cookbookShares.recipeId })
          .from(cookbookShares)
          .where(
            and(
              eq(cookbookShares.shareKind, 'household'),
              eq(cookbookShares.targetHouseholdId, householdId),
              inArray(cookbookShares.recipeId, recipeIds),
              isNull(cookbookShares.revokedAt),
              activeTimeCond,
            ),
          ),
        db
          .select({ recipeId: cookbookRecipes.recipeId })
          .from(cookbookShares)
          .innerJoin(cookbookRecipes, eq(cookbookRecipes.cookbookId, cookbookShares.cookbookId))
          .where(
            and(
              eq(cookbookShares.shareKind, 'household'),
              eq(cookbookShares.targetHouseholdId, householdId),
              inArray(cookbookRecipes.recipeId, recipeIds),
              isNull(cookbookShares.revokedAt),
              activeTimeCond,
            ),
          ),
      ])

      for (const r of directAccessible) recipeMap.set(r.id, r)

      const sharedOnlyIds = [
        ...new Set([
          ...directShared.map((s) => s.recipeId).filter((id): id is string => Boolean(id)),
          ...cookbookShared.map((s) => s.recipeId),
        ]),
      ].filter((id) => !recipeMap.has(id))

      if (sharedOnlyIds.length > 0) {
        const sharedRows = await db
          .select()
          .from(recipes)
          .where(and(inArray(recipes.id, sharedOnlyIds), isNull(recipes.archivedAt)))
        for (const r of sharedRows) recipeMap.set(r.id, r)
      }
    }

    const enriched = entries.map((e) => ({
      ...e,
      recipe: e.recipeId ? (recipeMap.get(e.recipeId) ?? null) : null,
    }))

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

    // Plug cross-household IDOR: verify recipe is readable by caller's household before linking
    if (body.recipeId) {
      await assertRecipeReadable(db, body.recipeId, householdId)
    }

    const [created] = await db
      .insert(mealPlanEntries)
      .values({
        householdId,
        planDate: body.planDate,
        mealSlot: body.mealSlot,
        recipeId: body.recipeId ?? null,
        title: body.title,
        memberPortionsJson: body.memberPortionsJson,
        notes: body.notes ?? null,
      })
      .returning()

    return apiOk({ entry: created }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/meal-plan')
  }
}
