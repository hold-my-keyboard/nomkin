import type { RequestHandler } from './$types'
import { z } from 'zod'
import { assertRecipeMutable } from '$lib/server/auth-guards'
import {
  hydrateRecipesForHousehold,
  rollbackRecipeToRevision,
} from '$lib/server/cookbook-recipes'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseOptionalJsonBody } from '$lib/server/http'

const RollbackRecipeSchema = z.object({
  expectedRevision: z.number().int().min(1).optional(),
  wikiOnly: z.boolean().optional(),
  summary: z.string().max(300).optional(),
})

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const revNum = Number(params.rev)
    if (!Number.isInteger(revNum) || revNum < 1) {
      throw new ApiError(400, 'Invalid revision number')
    }
    const body = await parseOptionalJsonBody(request, RollbackRecipeSchema)
    const db = getDb()

    // Non-admin adults can roll back Global Wiki (`wikiOnly: true`); Site Admins can do full rollback; children 403
    const wikiOnlyRequested = Boolean(body.wikiOnly)
    const { recipe, user, householdId, isSiteAdmin } = await assertRecipeMutable(
      db,
      params.id,
      locals,
      { wikiOnly: wikiOnlyRequested || !locals.user?.isAdmin },
    )

    if (recipe.scope === 'global' && !isSiteAdmin && body.wikiOnly === false) {
      throw new ApiError(
        403,
        'Only site administrators can perform a full structural rollback on Global Official recipes. Use wikiOnly: true to roll back Wiki notes.',
        { code: 'FORBIDDEN' },
      )
    }

    const effectiveWikiOnly =
      recipe.scope === 'global' && !isSiteAdmin ? true : wikiOnlyRequested

    const rolled = await rollbackRecipeToRevision(db, {
      recipeId: recipe.id,
      targetRevisionNumber: revNum,
      expectedRevision: body.expectedRevision,
      wikiOnly: effectiveWikiOnly,
      authorUserId: user.id,
      summary: body.summary,
    })

    const [hydrated] = await hydrateRecipesForHousehold(db, [rolled.recipe], householdId, {
      includeSiblings: true,
    })

    return apiOk({
      recipe: hydrated ?? rolled.recipe,
      revision: rolled.revision,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/recipes/[id]/revisions/[rev]/rollback')
  }
}
