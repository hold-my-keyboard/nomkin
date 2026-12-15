import type { RequestHandler } from './$types'
import { z } from 'zod'
import { assertAdultOrAdmin, requireHousehold } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import { apiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import {
  checkRecipeCookbookDedup,
  fetchAndExtractRecipeFromUrl,
  saveNormalizedHouseholdRecipe,
  triggerRecipeStoreMatchAsync,
  type CookbookDedupResult,
} from '$lib/server/recipes'

const ImportRecipeUrlSchema = z.object({
  url: z.string().trim().min(1, 'Recipe URL is required').max(2048),
  /** Preview-only mode (preferred). Takes precedence over legacy `save` when provided. */
  previewOnly: z.boolean().optional(),
  /** Legacy flag kept for backwards compatibility (default true when `previewOnly` omitted). */
  save: z.boolean().default(true),
  cookbookId: z.string().uuid().nullable().optional(),
  sectionName: z.string().trim().max(120).nullable().optional(),
  dishFamilyId: z.string().uuid().nullable().optional(),
  autoMatchStores: z.boolean().default(false),
  allowAiFallback: z.boolean().default(true),
})

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, ImportRecipeUrlSchema)

    const shouldSave = body.previewOnly !== undefined ? !body.previewOnly : body.save
    // Enforce Section 5.1 RBAC: managed child profiles cannot mutate household cookbooks
    if (shouldSave && !user.isAdmin) {
      await assertAdultOrAdmin(locals)
    }

    const result = await fetchAndExtractRecipeFromUrl(body.url, {
      householdId,
      allowBrowserFallback: true,
      allowAiFallback: body.allowAiFallback,
      verifyImage: true,
      signal: request.signal,
    })

    if (!result.ok) {
      return apiError(result.error, result.status, {
        blocked: Boolean(result.blocked),
        filtered: Boolean(result.filtered),
      })
    }

    const { draft, layer, finalUrl } = result
    const db = getDb()

    // Instant Family + Global Cookbook dedup check
    let dedup: CookbookDedupResult = {
      status: 'new',
      matchedRecipeId: null,
      matchedRecipeTitle: null,
      matchedScope: null,
      similarity: null,
    }
    try {
      dedup = await checkRecipeCookbookDedup(db, householdId, {
        sourceUrl: finalUrl,
        title: draft.title,
        ingredientFingerprint: draft.ingredientFingerprint,
        anchorFingerprint: draft.anchorFingerprint,
        ingredientCoreKeys: draft.ingredientCoreKeys,
      })
    } catch {
      // Non-fatal in preview mode when DB is offline
    }

    if (!shouldSave) {
      return apiOk({
        draft,
        layer,
        finalUrl,
        dedup,
        extracted: draft.extracted,
      })
    }

    const saved = await saveNormalizedHouseholdRecipe(db, {
      householdId,
      userId: user.id,
      cookbookId: body.cookbookId ?? null,
      sectionName: body.sectionName ?? null,
      dishFamilyId: body.dishFamilyId ?? null,
      originType: 'imported_url',
      title: draft.title,
      summary: draft.summary,
      sourceName: draft.sourceName,
      sourceAuthor: draft.sourceAuthor,
      sourceUrl: finalUrl,
      imageUrl: draft.imageUrl,
      servings: draft.servings,
      prepMinutes: draft.prepMinutes,
      cookMinutes: draft.cookMinutes,
      effortLevel: draft.effortLevel,
      equipmentTags: draft.equipmentTags,
      tags: draft.tags,
      ingredients: draft.parsedIngredients.map((p) => ({
        canonicalName: p.canonicalName,
        canonicalKey: p.canonicalKey,
        quantity: p.quantity,
        quantityMax: p.quantityMax,
        unit: p.unit,
        amountText: p.amountText,
        packageSizeText: p.packageSizeText,
        grams: p.grams,
        prepNote: p.prepNote,
        groupName: p.groupName,
        isOptional: p.isOptional,
        isStaple: p.isStaple,
      })),
      stepsJson: draft.stepsJson,
      caloriesPerServing: draft.caloriesPerServing,
      proteinPerServingG: draft.proteinPerServingG,
      carbsPerServingG: draft.carbsPerServingG,
      fatPerServingG: draft.fatPerServingG,
      fiberPerServingG: draft.fiberPerServingG,
      sugarPerServingG: draft.sugarPerServingG,
      saturatedFatPerServingG: draft.saturatedFatPerServingG,
      sodiumPerServingMg: draft.sodiumPerServingMg,
    })

    if (body.autoMatchStores) {
      triggerRecipeStoreMatchAsync(saved.recipe.id, householdId)
    }

    return apiOk(
      {
        recipe: saved.recipe,
        ingredients: saved.ingredients,
        cookbookId: saved.cookbookId,
        layer,
        finalUrl,
        dedup,
        autoMatchTriggered: body.autoMatchStores,
        extracted: draft.extracted,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/recipes/import-url')
  }
}
