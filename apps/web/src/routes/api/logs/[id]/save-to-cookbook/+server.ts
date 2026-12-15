import type { RequestHandler } from './$types'
import { z } from 'zod'
import { assertAdultOrAdmin } from '$lib/server/auth-guards'
import { hydrateRecipesForHousehold, saveFoodLogAsRecipe } from '$lib/server/cookbook-recipes'
import { getDb } from '$lib/server/db'
import { apiOk, handleApiError, parseOptionalJsonBody } from '$lib/server/http'

const SaveToCookbookSchema = z.object({
  title: z.string().trim().min(1).max(250).optional(),
  summary: z.string().max(1000).nullable().optional(),
  cookbookId: z.string().uuid().nullable().optional(),
  dishFamilyId: z.string().uuid().nullable().optional(),
  servings: z.number().positive().max(100).optional(),
  effortLevel: z.enum(['quick_15', 'weeknight_30', 'batch_prep', 'weekend']).optional(),
  stepsJson: z.array(z.string().trim().min(1)).max(100).optional(),
  wikiMarkdown: z.string().max(100_000).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  sectionName: z.string().trim().max(120).nullable().optional(),
})

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { user, householdId } = await assertAdultOrAdmin(locals)
    const body = await parseOptionalJsonBody(request, SaveToCookbookSchema)
    const db = getDb()

    const saved = await saveFoodLogAsRecipe(db, {
      foodLogId: params.id,
      householdId,
      userId: user.id,
      title: body.title,
      summary: body.summary,
      cookbookId: body.cookbookId ?? null,
      dishFamilyId: body.dishFamilyId ?? null,
      servings: body.servings,
      effortLevel: body.effortLevel,
      stepsJson: body.stepsJson,
      wikiMarkdown: body.wikiMarkdown,
      tags: body.tags,
      sectionName: body.sectionName ?? null,
    })

    const [hydrated] = await hydrateRecipesForHousehold(db, [saved.recipe], householdId, {
      includeSiblings: false,
    })

    return apiOk(
      {
        recipe: hydrated ?? saved.recipe,
        ingredients: saved.ingredients,
        bindings: saved.bindings,
        cookbookId: saved.cookbookId,
        revision: saved.revision,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/logs/[id]/save-to-cookbook')
  }
}
