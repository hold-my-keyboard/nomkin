import type { RequestHandler } from './$types'
import { cookbookRecipes, recipes } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { syncRecipeFullToMeili } from '$lib/server/cookbook-recipes'
import { assertCookbookMutable } from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdatePlacementSchema = z.object({
  sectionName: z.string().trim().max(120).nullable().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  pinned: z.boolean().optional(),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    if (!isUuid(params.recipeId)) throw new ApiError(400, 'Invalid recipe ID', { code: 'INVALID_ID' })
    const body = await parseJsonBody(request, UpdatePlacementSchema)
    const db = getDb()

    const { cookbook } = await assertCookbookMutable(db, params.id, locals, { wikiOnly: false })

    const updates: Partial<typeof cookbookRecipes.$inferInsert> = {}
    if (body.sectionName !== undefined) updates.sectionName = body.sectionName
    if (body.sortOrder !== undefined) updates.sortOrder = body.sortOrder
    if (body.pinned !== undefined) updates.pinned = body.pinned

    const [updated] = await db
      .update(cookbookRecipes)
      .set(updates)
      .where(
        and(
          eq(cookbookRecipes.cookbookId, cookbook.id),
          eq(cookbookRecipes.recipeId, params.recipeId),
        ),
      )
      .returning()

    if (!updated) throw new ApiError(404, 'Recipe is not in this cookbook', { code: 'NOT_FOUND' })
    return apiOk({ placement: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/cookbooks/[id]/recipes/[recipeId]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    if (!isUuid(params.recipeId)) throw new ApiError(400, 'Invalid recipe ID', { code: 'INVALID_ID' })
    const db = getDb()

    const { cookbook } = await assertCookbookMutable(db, params.id, locals, { wikiOnly: false })

    const deleted = await db
      .delete(cookbookRecipes)
      .where(
        and(
          eq(cookbookRecipes.cookbookId, cookbook.id),
          eq(cookbookRecipes.recipeId, params.recipeId),
        ),
      )
      .returning({ recipeId: cookbookRecipes.recipeId })

    if (deleted.length === 0) {
      throw new ApiError(404, 'Recipe is not in this cookbook', { code: 'NOT_FOUND' })
    }

    const [recipeRow] = await db
      .select()
      .from(recipes)
      .where(eq(recipes.id, params.recipeId))
      .limit(1)
    if (recipeRow) {
      void syncRecipeFullToMeili(db, recipeRow)
    }

    return apiOk({ removedRecipeId: params.recipeId, cookbookId: cookbook.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/cookbooks/[id]/recipes/[recipeId]')
  }
}
