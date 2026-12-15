import type { RequestHandler } from './$types'
import {
  cookbookRecipes,
  cookbooks,
  cookbookShares,
  dishFamilies,
  recipeIngredients,
  recipes,
} from '@meal-plan/db'
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { sanitizeSharedCookbookPayload } from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { apiError, apiOk, handleApiError } from '$lib/server/http'

const PUBLIC_SHARE_HEADERS: Record<string, string> = {
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
}

function uniformNotFound(): Response {
  return apiError('Shared cookbook or recipe not found', 404, { code: 'NOT_FOUND' }, PUBLIC_SHARE_HEADERS)
}

export const GET: RequestHandler = async ({ params }) => {
  try {
    const token = params.token?.trim()
    if (!token || token.length < 8 || token.length > 160) {
      return uniformNotFound()
    }

    const db = getDb()
    const [share] = await db
      .select()
      .from(cookbookShares)
      .where(and(eq(cookbookShares.shareKind, 'link'), eq(cookbookShares.shareToken, token)))
      .limit(1)

    const now = new Date()
    if (!share || share.revokedAt !== null || (share.expiresAt && share.expiresAt <= now)) {
      return uniformNotFound()
    }

    let cookbookRow: typeof cookbooks.$inferSelect | null = null
    let recipeRows: Array<typeof recipes.$inferSelect> = []
    const placementByRecipeId = new Map<
      string,
      { sectionName: string | null; sortOrder: number; pinned: boolean }
    >()

    if (share.cookbookId) {
      const [cb] = await db
        .select()
        .from(cookbooks)
        .where(and(eq(cookbooks.id, share.cookbookId), isNull(cookbooks.archivedAt)))
        .limit(1)
      if (!cb) return uniformNotFound()
      cookbookRow = cb

      const placements = await db
        .select()
        .from(cookbookRecipes)
        .where(eq(cookbookRecipes.cookbookId, cb.id))
        .orderBy(desc(cookbookRecipes.pinned), asc(cookbookRecipes.sortOrder), asc(cookbookRecipes.addedAt))

      for (const p of placements) {
        placementByRecipeId.set(p.recipeId, {
          sectionName: p.sectionName,
          sortOrder: p.sortOrder,
          pinned: p.pinned,
        })
      }

      const ids = placements.map((p) => p.recipeId)
      if (ids.length > 0) {
        const fetched = await db
          .select()
          .from(recipes)
          .where(and(inArray(recipes.id, ids), isNull(recipes.archivedAt)))
        const byId = new Map(fetched.map((r) => [r.id, r]))
        recipeRows = ids
          .map((id) => byId.get(id))
          .filter((r): r is typeof recipes.$inferSelect => Boolean(r))
      }
    } else if (share.recipeId) {
      const [r] = await db
        .select()
        .from(recipes)
        .where(and(eq(recipes.id, share.recipeId), isNull(recipes.archivedAt)))
        .limit(1)
      if (!r) return uniformNotFound()
      recipeRows = [r]
    } else {
      return uniformNotFound()
    }

    // Atomic viewCount + 1 & lastAccessedAt update
    const [updatedShare] = await db
      .update(cookbookShares)
      .set({
        viewCount: sql`${cookbookShares.viewCount} + 1`,
        lastAccessedAt: now,
      })
      .where(eq(cookbookShares.id, share.id))
      .returning()

    const recipeIds = recipeRows.map((r) => r.id)
    const familyIds = [
      ...new Set(recipeRows.map((r) => r.dishFamilyId).filter((id): id is string => Boolean(id))),
    ]

    const [ingRows, famRows] = await Promise.all([
      recipeIds.length > 0
        ? db
            .select()
            .from(recipeIngredients)
            .where(inArray(recipeIngredients.recipeId, recipeIds))
            .orderBy(asc(recipeIngredients.sortOrder))
        : Promise.resolve([]),
      familyIds.length > 0
        ? db
            .select({ id: dishFamilies.id, name: dishFamilies.name, path: dishFamilies.path })
            .from(dishFamilies)
            .where(inArray(dishFamilies.id, familyIds))
        : Promise.resolve([]),
    ])

    const ingredientsByRecipeId = new Map<string, Array<typeof recipeIngredients.$inferSelect>>()
    for (const ing of ingRows) {
      const arr = ingredientsByRecipeId.get(ing.recipeId) ?? []
      arr.push(ing)
      ingredientsByRecipeId.set(ing.recipeId, arr)
    }

    const dishFamiliesById = new Map(famRows.map((f) => [f.id, f]))

    const payload = sanitizeSharedCookbookPayload({
      token,
      share: updatedShare ?? { ...share, viewCount: share.viewCount + 1 },
      cookbook: cookbookRow,
      recipes: recipeRows,
      ingredientsByRecipeId,
      dishFamiliesById,
      placementByRecipeId,
    })

    return apiOk({ ...payload }, 200, PUBLIC_SHARE_HEADERS)
  } catch (err) {
    return handleApiError(err, 'GET /api/share/cookbooks/[token]', PUBLIC_SHARE_HEADERS)
  }
}
