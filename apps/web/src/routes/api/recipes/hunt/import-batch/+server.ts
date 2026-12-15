import type { RequestHandler } from './$types'
import { validatePublicHttpUrl } from '@meal-plan/crawler'
import { z } from 'zod'
import { assertAdultOrAdmin, requireHousehold } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import {
  saveNormalizedHouseholdRecipe,
  triggerRecipeStoreMatchAsync,
} from '$lib/server/recipes'

const HuntedIngredientInputSchema = z.union([
  z.string().trim().min(1).max(400),
  z.object({
    canonicalName: z.string().trim().min(1).max(240),
    canonicalKey: z.string().trim().max(120).optional(),
    quantity: z.number().positive().nullable().optional(),
    quantityMax: z.number().positive().nullable().optional(),
    unit: z.string().trim().max(60).nullable().optional(),
    amountText: z.string().trim().max(120).optional(),
    packageSizeText: z.string().trim().max(120).nullable().optional(),
    grams: z.number().min(0).nullable().optional(),
    prepNote: z.string().trim().max(240).nullable().optional(),
    groupName: z.string().trim().max(120).nullable().optional(),
    isOptional: z.boolean().optional(),
    isStaple: z.boolean().optional(),
  }),
])

const HuntedCardImportSchema = z.object({
  title: z.string().trim().min(1, 'Recipe title is required').max(240),
  url: z.string().trim().max(2048).nullable().optional(),
  sourceUrl: z.string().trim().max(2048).nullable().optional(),
  sourceName: z.string().trim().max(160).nullable().optional(),
  sourceAuthor: z.string().trim().max(160).nullable().optional(),
  summary: z.string().trim().max(1000).nullable().optional(),
  imageUrl: z.string().trim().max(2048).nullable().optional(),
  servings: z.number().positive().max(100).default(4),
  prepMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  cookMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  effortLevel: z.enum(['quick_15', 'weeknight_30', 'batch_prep', 'weekend']).default('weeknight_30'),
  equipmentTags: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  ingredients: z.array(HuntedIngredientInputSchema).min(1, 'At least one ingredient is required').max(80),
  stepsJson: z.array(z.string().trim().min(1).max(2000)).max(80).default([]),
  wikiMarkdown: z.string().max(40_000).optional(),
  dishFamilyId: z.string().uuid().nullable().optional(),
  caloriesPerServing: z.number().min(0).default(0),
  proteinPerServingG: z.number().min(0).default(0),
  carbsPerServingG: z.number().min(0).default(0),
  fatPerServingG: z.number().min(0).default(0),
  fiberPerServingG: z.number().min(0).default(0),
  sugarPerServingG: z.number().min(0).default(0),
  saturatedFatPerServingG: z.number().min(0).default(0),
  sodiumPerServingMg: z.number().min(0).default(0),
})

const ImportBatchSchema = z.object({
  recipes: z.array(HuntedCardImportSchema).min(1, 'Select at least one recipe to import').max(20),
  cookbookId: z.string().uuid().nullable().optional(),
  sectionName: z.string().trim().max(120).nullable().optional(),
  dishFamilyId: z.string().uuid().nullable().optional(),
  autoMatchStores: z.boolean().default(false),
})

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    if (!user.isAdmin) {
      await assertAdultOrAdmin(locals)
    }

    const body = await parseJsonBody(request, ImportBatchSchema)
    const db = getDb()

    const imported: Array<{
      id: string
      title: string
      slug: string | null
      cookbookId: string
      ingredientCount: number
      recipe: unknown
    }> = []
    const failed: Array<{ title: string; error: string }> = []

    for (const card of body.recipes) {
      try {
        const rawSourceUrl = card.url ?? card.sourceUrl ?? null
        let safeSourceUrl: string | null = null
        if (rawSourceUrl) {
          const check = validatePublicHttpUrl(rawSourceUrl)
          if (!check.ok) {
            failed.push({ title: card.title, error: `Invalid source URL: ${check.reason}` })
            continue
          }
          safeSourceUrl = check.url.toString()
        }

        let safeImageUrl: string | null = null
        if (card.imageUrl) {
          const imgCheck = validatePublicHttpUrl(card.imageUrl)
          if (imgCheck.ok) {
            safeImageUrl = imgCheck.url.toString()
          }
        }

        const saved = await saveNormalizedHouseholdRecipe(db, {
          householdId,
          userId: user.id,
          cookbookId: body.cookbookId ?? null,
          sectionName: body.sectionName ?? null,
          dishFamilyId: card.dishFamilyId ?? body.dishFamilyId ?? null,
          originType: 'ai_hunted',
          title: card.title,
          summary: card.summary ?? null,
          sourceName: card.sourceName ?? null,
          sourceAuthor: card.sourceAuthor ?? null,
          sourceUrl: safeSourceUrl,
          imageUrl: safeImageUrl,
          servings: card.servings,
          prepMinutes: card.prepMinutes ?? null,
          cookMinutes: card.cookMinutes ?? null,
          effortLevel: card.effortLevel,
          equipmentTags: card.equipmentTags,
          tags: card.tags,
          ingredients: card.ingredients,
          stepsJson: card.stepsJson,
          wikiMarkdown: card.wikiMarkdown,
          caloriesPerServing: card.caloriesPerServing,
          proteinPerServingG: card.proteinPerServingG,
          carbsPerServingG: card.carbsPerServingG,
          fatPerServingG: card.fatPerServingG,
          fiberPerServingG: card.fiberPerServingG,
          sugarPerServingG: card.sugarPerServingG,
          saturatedFatPerServingG: card.saturatedFatPerServingG,
          sodiumPerServingMg: card.sodiumPerServingMg,
        })

        if (body.autoMatchStores) {
          triggerRecipeStoreMatchAsync(saved.recipe.id, householdId)
        }

        imported.push({
          id: saved.recipe.id,
          title: saved.recipe.title,
          slug: saved.recipe.slug,
          cookbookId: saved.cookbookId,
          ingredientCount: saved.ingredients.length,
          recipe: saved.recipe,
        })
      } catch (err) {
        failed.push({
          title: card.title,
          error: err instanceof Error ? err.message : 'Failed to save recipe',
        })
      }
    }

    return apiOk(
      {
        importedCount: imported.length,
        failedCount: failed.length,
        recipes: imported,
        failed,
        autoMatchTriggered: body.autoMatchStores && imported.length > 0,
      },
      imported.length > 0 ? 201 : 400,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/recipes/hunt/import-batch')
  }
}
