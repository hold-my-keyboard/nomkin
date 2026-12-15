import type { RequestHandler } from './$types'
import { cookbookRecipes, cookbooks, recipes } from '@meal-plan/db'
import { and, eq, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { assertRecipeMutable, assertRecipeReadable } from '$lib/server/auth-guards'
import {
  hydrateRecipesForHousehold,
  updateRecipeWithIngredientsAndRevision,
} from '$lib/server/cookbook-recipes'
import { deleteRecipeFromMeili, getDb } from '$lib/server/db'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const LegacyIngredientSchema = z.object({
  name: z.string().trim().min(1),
  amount: z.string().trim().default('1'),
  grams: z.number().min(0).optional(),
  productId: z.string().uuid().optional(),
})

const StructuredIngredientSchema = z.object({
  id: z.string().uuid().nullable().optional(),
  sortOrder: z.number().int().min(0).optional(),
  groupName: z.string().trim().max(120).nullable().optional(),
  canonicalName: z.string().trim().min(1).max(200),
  canonicalKey: z.string().trim().max(100).nullable().optional(),
  quantity: z.number().min(0).nullable().optional(),
  quantityMax: z.number().min(0).nullable().optional(),
  unit: z.string().trim().max(40).nullable().optional(),
  amountText: z.string().trim().max(80).nullable().optional(),
  packageSizeText: z.string().trim().max(80).nullable().optional(),
  grams: z.number().min(0).nullable().optional(),
  prepNote: z.string().trim().max(200).nullable().optional(),
  isOptional: z.boolean().optional(),
  isStaple: z.boolean().optional(),
  defaultProductId: z.string().uuid().nullable().optional(),
  fallbackCalories: z.number().min(0).optional(),
  fallbackProteinG: z.number().min(0).optional(),
  fallbackCarbsG: z.number().min(0).optional(),
  fallbackFatG: z.number().min(0).optional(),
  fallbackFiberG: z.number().min(0).optional(),
  fallbackSugarG: z.number().min(0).optional(),
  fallbackAddedSugarG: z.number().min(0).optional(),
  fallbackSaturatedFatG: z.number().min(0).optional(),
  fallbackSodiumMg: z.number().min(0).optional(),
  fallbackSource: z.string().trim().max(80).nullable().optional(),
})

const UpdateRecipeSchema = z.object({
  expectedRevision: z.number().int().min(1),
  title: z.string().trim().min(1).max(250).optional(),
  summary: z.string().max(1000).nullable().optional(),
  dishFamilyId: z.string().uuid().nullable().optional(),
  categoryIds: z.array(z.string().uuid()).max(20).optional(),
  variantDiffSummary: z.string().max(500).nullable().optional(),
  sourceName: z.string().trim().max(150).nullable().optional(),
  sourceAuthor: z.string().trim().max(150).nullable().optional(),
  sourceUrl: z.string().url().nullable().optional(),
  imageUrl: z.string().url().nullable().optional(),
  servings: z.number().positive().max(100).optional(),
  prepMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  cookMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  effortLevel: z.enum(['quick_15', 'weeknight_30', 'batch_prep', 'weekend']).optional(),
  equipmentTags: z.array(z.string().trim().min(1)).optional(),
  kidFriendlyScore: z.number().int().min(1).max(5).nullable().optional(),
  ingredients: z.array(StructuredIngredientSchema).optional(),
  ingredientsJson: z.array(LegacyIngredientSchema).optional(),
  stepsJson: z.array(z.string().trim().min(1)).optional(),
  memberTweaksJson: z.record(z.string(), z.string()).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).optional(),
  allergens: z.array(z.string().trim().min(1).max(60)).optional(),
  caloriesPerServing: z.number().min(0).optional(),
  proteinPerServingG: z.number().min(0).optional(),
  carbsPerServingG: z.number().min(0).optional(),
  fatPerServingG: z.number().min(0).optional(),
  fiberPerServingG: z.number().min(0).optional(),
  sugarPerServingG: z.number().min(0).optional(),
  addedSugarPerServingG: z.number().min(0).optional(),
  saturatedFatPerServingG: z.number().min(0).optional(),
  sodiumPerServingMg: z.number().min(0).optional(),
  totalWeightGrams: z.number().min(0).nullable().optional(),
  macroSource: z
    .enum(['computed_ingredients', 'computed_local_bindings', 'imported_schema', 'manual_override'])
    .optional(),
  estimatedCostPerServingCents: z.number().int().min(0).nullable().optional(),
  wikiMarkdown: z.string().max(100_000).optional(),
  summaryNote: z.string().max(300).optional(),
  revisionSummary: z.string().max(300).optional(),
})

const STRUCTURAL_KEYS: ReadonlyArray<keyof z.infer<typeof UpdateRecipeSchema>> = [
  'title',
  'summary',
  'dishFamilyId',
  'categoryIds',
  'variantDiffSummary',
  'sourceName',
  'sourceAuthor',
  'sourceUrl',
  'imageUrl',
  'servings',
  'prepMinutes',
  'cookMinutes',
  'effortLevel',
  'equipmentTags',
  'kidFriendlyScore',
  'ingredients',
  'ingredientsJson',
  'stepsJson',
  'memberTweaksJson',
  'tags',
  'allergens',
  'caloriesPerServing',
  'proteinPerServingG',
  'carbsPerServingG',
  'fatPerServingG',
  'fiberPerServingG',
  'sugarPerServingG',
  'addedSugarPerServingG',
  'saturatedFatPerServingG',
  'sodiumPerServingMg',
  'totalWeightGrams',
  'macroSource',
  'estimatedCostPerServingCents',
]

export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const db = getDb()
    const recipe = await assertRecipeReadable(db, params.id, householdId)

    const [hydrated] = await hydrateRecipesForHousehold(db, [recipe], householdId, {
      includeSiblings: true,
    })

    const [canonicalRow, memberCookbooks] = await Promise.all([
      recipe.canonicalRecipeId
        ? db
            .select({
              id: recipes.id,
              title: recipes.title,
              scope: recipes.scope,
              caloriesPerServing: recipes.caloriesPerServing,
              proteinPerServingG: recipes.proteinPerServingG,
            })
            .from(recipes)
            .where(
              and(
                eq(recipes.id, recipe.canonicalRecipeId),
                isNull(recipes.archivedAt),
                or(eq(recipes.scope, 'global'), eq(recipes.householdId, householdId))!,
              ),
            )
            .limit(1)
        : Promise.resolve([]),
      db
        .select({
          id: cookbooks.id,
          title: cookbooks.title,
          scope: cookbooks.scope,
          sectionName: cookbookRecipes.sectionName,
          pinned: cookbookRecipes.pinned,
        })
        .from(cookbookRecipes)
        .innerJoin(cookbooks, eq(cookbooks.id, cookbookRecipes.cookbookId))
        .where(
          and(
            eq(cookbookRecipes.recipeId, recipe.id),
            isNull(cookbooks.archivedAt),
            or(eq(cookbooks.scope, 'global'), eq(cookbooks.householdId, householdId))!,
          ),
        ),
    ])

    const isAdultOrAdmin =
      !locals.isManagedProfile &&
      (locals.householdRole === 'owner' || locals.householdRole === 'adult' || Boolean(user.isAdmin))
    const isOwnHousehold = recipe.householdId === householdId

    return apiOk({
      recipe: hydrated ?? recipe,
      canonicalRecipe: canonicalRow[0] ?? null,
      cookbooks: memberCookbooks,
      canEdit:
        recipe.scope === 'global' ? Boolean(user.isAdmin) : isOwnHousehold && isAdultOrAdmin,
      canEditWiki:
        recipe.scope === 'global' ? isAdultOrAdmin : isOwnHousehold && isAdultOrAdmin,
      canDelete:
        recipe.scope === 'global' ? Boolean(user.isAdmin) : isOwnHousehold && isAdultOrAdmin,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/recipes/[id]')
  }
}

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const body = await parseJsonBody(request, UpdateRecipeSchema)
    const db = getDb()

    const hasStructuralChange = STRUCTURAL_KEYS.some((k) => body[k] !== undefined)
    const isWikiOnly = !hasStructuralChange && body.wikiMarkdown !== undefined

    // Enforces Section 5.1: Adults may edit Global Wiki only; Site Admins may edit Global structurally; Children 403
    const { recipe, user, householdId } = await assertRecipeMutable(db, params.id, locals, {
      wikiOnly: isWikiOnly,
    })

    const updated = await updateRecipeWithIngredientsAndRevision(db, {
      recipeId: recipe.id,
      expectedRevision: body.expectedRevision,
      wikiOnly: isWikiOnly,
      title: body.title,
      summary: body.summary,
      dishFamilyId: body.dishFamilyId,
      categoryIds: body.categoryIds,
      variantDiffSummary: body.variantDiffSummary,
      sourceName: body.sourceName,
      sourceAuthor: body.sourceAuthor,
      sourceUrl: body.sourceUrl,
      imageUrl: body.imageUrl,
      servings: body.servings,
      prepMinutes: body.prepMinutes,
      cookMinutes: body.cookMinutes,
      effortLevel: body.effortLevel,
      equipmentTags: body.equipmentTags,
      kidFriendlyScore: body.kidFriendlyScore,
      ingredients: body.ingredients,
      ingredientsJson: body.ingredientsJson,
      stepsJson: body.stepsJson,
      memberTweaksJson: body.memberTweaksJson,
      tags: body.tags,
      allergens: body.allergens,
      caloriesPerServing: body.caloriesPerServing,
      proteinPerServingG: body.proteinPerServingG,
      carbsPerServingG: body.carbsPerServingG,
      fatPerServingG: body.fatPerServingG,
      fiberPerServingG: body.fiberPerServingG,
      sugarPerServingG: body.sugarPerServingG,
      addedSugarPerServingG: body.addedSugarPerServingG,
      saturatedFatPerServingG: body.saturatedFatPerServingG,
      sodiumPerServingMg: body.sodiumPerServingMg,
      totalWeightGrams: body.totalWeightGrams,
      macroSource: body.macroSource,
      estimatedCostPerServingCents: body.estimatedCostPerServingCents,
      wikiMarkdown: body.wikiMarkdown,
      authorUserId: user.id,
      revisionSummary: body.revisionSummary ?? body.summaryNote,
    })

    const [hydrated] = await hydrateRecipesForHousehold(db, [updated.recipe], householdId, {
      includeSiblings: true,
    })

    return apiOk({
      recipe: hydrated ?? updated.recipe,
      revision: updated.revision,
    })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/recipes/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const db = getDb()
    // Soft-archive only; Site Admin required for Global, Adult/Owner for household, 403 for child
    const { recipe, user } = await assertRecipeMutable(db, params.id, locals, { wikiOnly: false })

    const [archived] = await db
      .update(recipes)
      .set({
        archivedAt: new Date(),
        updatedByUserId: user.id,
        updatedAt: new Date(),
      })
      .where(eq(recipes.id, recipe.id))
      .returning()

    void deleteRecipeFromMeili(recipe.id)

    return apiOk({
      deletedId: recipe.id,
      archivedId: recipe.id,
      recipe: archived,
    })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/recipes/[id]')
  }
}
