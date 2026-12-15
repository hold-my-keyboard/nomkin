import type { RequestHandler } from './$types'
import { z } from 'zod'
import { assertAdultOrAdmin } from '$lib/server/auth-guards'
import {
  forkRecipeToHousehold,
  hydrateRecipesForHousehold,
} from '$lib/server/cookbook-recipes'
import { getDb } from '$lib/server/db'
import { apiOk, handleApiError, parseOptionalJsonBody } from '$lib/server/http'

const ForkRecipeSchema = z.object({
  targetCookbookId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(250).optional(),
  sectionName: z.string().trim().max(120).nullable().optional(),
})

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { user, householdId } = await assertAdultOrAdmin(locals)
    const body = await parseOptionalJsonBody(request, ForkRecipeSchema)
    const db = getDb()

    const forked = await forkRecipeToHousehold(db, {
      sourceRecipeId: params.id,
      targetHouseholdId: householdId,
      userId: user.id,
      targetCookbookId: body.targetCookbookId ?? null,
      title: body.title,
      sectionName: body.sectionName ?? null,
    })

    const [hydrated] = await hydrateRecipesForHousehold(db, [forked.recipe], householdId, {
      includeSiblings: true,
    })

    return apiOk(
      {
        recipe: hydrated ?? forked.recipe,
        cookbookId: forked.cookbookId,
        revision: forked.revision,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/recipes/[id]/fork')
  }
}
