import type { RequestHandler } from './$types'
import { cookbookRecipes } from '@meal-plan/db'
import { z } from 'zod'
import { assertRecipeReadable } from '$lib/server/auth-guards'
import { syncRecipeFullToMeili } from '$lib/server/cookbook-recipes'
import { assertCookbookMutable } from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const AddRecipeToCookbookSchema = z.object({
  recipeId: z.string().uuid('Valid recipeId is required'),
  sectionName: z.string().trim().max(120).nullable().optional(),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  pinned: z.boolean().default(false),
})

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const body = await parseJsonBody(request, AddRecipeToCookbookSchema)
    const db = getDb()

    const { cookbook, user, householdId } = await assertCookbookMutable(db, params.id, locals, {
      wikiOnly: false,
    })

    // Enforce Section 5.1: caller must have read access to the recipe being placed
    const recipe = await assertRecipeReadable(db, body.recipeId, householdId)

    // Global cookbooks may ONLY contain Global recipes (prevents leaking household recipes into Global)
    if (cookbook.scope === 'global' && recipe.scope !== 'global') {
      throw new ApiError(
        400,
        'Only Global Official recipes can be added to a Global cookbook. Use Promote to Global instead.',
        { code: 'GLOBAL_COOKBOOK_REQUIRES_GLOBAL_RECIPE' },
      )
    }

    const [entry] = await db
      .insert(cookbookRecipes)
      .values({
        cookbookId: cookbook.id,
        recipeId: recipe.id,
        sectionName: body.sectionName ?? null,
        sortOrder: body.sortOrder,
        pinned: body.pinned,
        addedByUserId: user.id,
      })
      .onConflictDoUpdate({
        target: [cookbookRecipes.cookbookId, cookbookRecipes.recipeId],
        set: {
          sectionName: body.sectionName ?? null,
          sortOrder: body.sortOrder,
          pinned: body.pinned,
        },
      })
      .returning()

    // Sync Meilisearch (syncRecipeFullToMeili automatically omits private household cookbooks on global recipes)
    void syncRecipeFullToMeili(db, recipe)

    return apiOk({ placement: entry }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/cookbooks/[id]/recipes')
  }
}
