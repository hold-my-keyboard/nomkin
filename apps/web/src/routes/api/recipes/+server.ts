import type { RequestHandler } from './$types'
import {
  cookbookRecipes,
  cookbookShares,
  dishFamilies,
  MEILI_INDEXES,
  recipeCategoryLinks,
  recipes,
  type RecipeSearchDocument,
} from '@meal-plan/db'
import { and, desc, eq, gt, ilike, inArray, isNull, like, lte, gte, or, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { assertAdultOrAdmin } from '$lib/server/auth-guards'
import {
  createRecipeWithIngredientsAndRevision,
  hydrateRecipesForHousehold,
} from '$lib/server/cookbook-recipes'
import { assertCookbookReadable } from '$lib/server/cookbooks'
import { ensureMeiliReady, getDb, getMeili } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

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

const CreateRecipeSchema = z.object({
  scope: z.enum(['global', 'household']).default('household'),
  title: z.string().trim().min(1, 'Recipe title is required').max(250),
  summary: z.string().max(1000).nullable().optional(),
  dishFamilyId: z.string().uuid().nullable().optional(),
  categoryIds: z.array(z.string().uuid()).max(20).optional(),
  canonicalRecipeId: z.string().uuid().nullable().optional(),
  variantDiffSummary: z.string().max(500).nullable().optional(),
  originType: z
    .enum(['original', 'promoted', 'imported_url', 'ai_hunted', 'forked', 'from_log'])
    .default('original'),
  sourceName: z.string().trim().max(150).nullable().optional(),
  sourceAuthor: z.string().trim().max(150).nullable().optional(),
  sourceUrl: z.string().url().nullable().optional(),
  imageUrl: z.string().url().nullable().optional(),
  servings: z.number().positive().max(100).default(4),
  prepMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  cookMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  effortLevel: z.enum(['quick_15', 'weeknight_30', 'batch_prep', 'weekend']).default('weeknight_30'),
  equipmentTags: z.array(z.string().trim().min(1)).default([]),
  kidFriendlyScore: z.number().int().min(1).max(5).nullable().optional(),
  ingredients: z.array(StructuredIngredientSchema).optional(),
  ingredientsJson: z.array(LegacyIngredientSchema).default([]),
  stepsJson: z.array(z.string().trim().min(1)).default([]),
  memberTweaksJson: z.record(z.string(), z.string()).default({}),
  tags: z.array(z.string().trim().min(1).max(60)).default([]),
  allergens: z.array(z.string().trim().min(1).max(60)).default([]),
  caloriesPerServing: z.number().min(0).default(0),
  proteinPerServingG: z.number().min(0).default(0),
  carbsPerServingG: z.number().min(0).default(0),
  fatPerServingG: z.number().min(0).default(0),
  fiberPerServingG: z.number().min(0).default(0),
  sugarPerServingG: z.number().min(0).default(0),
  addedSugarPerServingG: z.number().min(0).default(0),
  saturatedFatPerServingG: z.number().min(0).default(0),
  sodiumPerServingMg: z.number().min(0).default(0),
  totalWeightGrams: z.number().min(0).nullable().optional(),
  macroSource: z
    .enum(['computed_ingredients', 'computed_local_bindings', 'imported_schema', 'manual_override'])
    .default('manual_override'),
  estimatedCostPerServingCents: z.number().int().min(0).nullable().optional(),
  wikiMarkdown: z.string().max(100_000).default(''),
  cookbookId: z.string().uuid().nullable().optional(),
  cookbookIds: z.array(z.string().uuid()).max(20).optional(),
  sectionName: z.string().trim().max(120).nullable().optional(),
  revisionSummary: z.string().max(300).optional(),
})

function escapeMeiliString(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const db = getDb()

    const q = url.searchParams.get('q')?.trim() || ''
    const scope = (url.searchParams.get('scope')?.trim() || 'all') as
      | 'all'
      | 'household'
      | 'global'
      | 'shared'
    const cookbookId = url.searchParams.get('cookbookId')?.trim() || null
    const dishFamilyId = url.searchParams.get('dishFamilyId')?.trim() || null
    const dishFamilyPath = url.searchParams.get('dishFamilyPath')?.trim() || null
    const effortLevel = url.searchParams.get('effortLevel')?.trim() || null
    const tag = url.searchParams.get('tag')?.trim() || null
    const equipment = url.searchParams.get('equipment')?.trim() || null
    const maxCaloriesParam = url.searchParams.get('maxCalories')
    const minProteinParam = url.searchParams.get('minProtein')
    const maxMinutesParam = url.searchParams.get('maxMinutes')
    const maxCalories = maxCaloriesParam ? Number(maxCaloriesParam) : null
    const minProtein = minProteinParam ? Number(minProteinParam) : null
    const maxMinutes = maxMinutesParam ? Number(maxMinutesParam) : null
    const pantryReady = url.searchParams.get('pantryReady') === 'true'
    const boundOnly = url.searchParams.get('boundOnly') === 'true'
    const sort = url.searchParams.get('sort')?.trim() || 'newest'
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 60) || 60))
    const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0) || 0)

    // Intersect cookbookId via Postgres (enforcing readable check so household cookbooks never leak)
    let cookbookRecipeIdSet: Set<string> | null = null
    if (cookbookId) {
      await assertCookbookReadable(db, cookbookId, householdId)
      const links = await db
        .select({ recipeId: cookbookRecipes.recipeId })
        .from(cookbookRecipes)
        .where(eq(cookbookRecipes.cookbookId, cookbookId))
      cookbookRecipeIdSet = new Set(links.map((l) => l.recipeId))
      if (cookbookRecipeIdSet.size === 0) {
        return apiOk({ recipes: [], total: 0, engine: 'postgres' })
      }
    }

    // Resolve dishFamily subtree IDs if dishFamilyId or dishFamilyPath is specified
    let familyIdFilter: string[] | null = null
    if (dishFamilyId || dishFamilyPath) {
      let targetPath = dishFamilyPath
      if (dishFamilyId) {
        if (!isUuid(dishFamilyId)) throw new ApiError(400, 'Invalid dishFamilyId')
        const [fam] = await db
          .select({ id: dishFamilies.id, path: dishFamilies.path })
          .from(dishFamilies)
          .where(eq(dishFamilies.id, dishFamilyId))
          .limit(1)
        if (!fam) return apiOk({ recipes: [], total: 0, engine: 'postgres' })
        targetPath = fam.path
      }
      if (targetPath) {
        const matchingFamilies = await db
          .select({ id: dishFamilies.id })
          .from(dishFamilies)
          .where(
            or(
              eq(dishFamilies.path, targetPath),
              like(dishFamilies.path, `${targetPath}/%`),
            )!,
          )
        familyIdFilter = matchingFamilies.map((f) => f.id)
        if (familyIdFilter.length === 0) {
          return apiOk({ recipes: [], total: 0, engine: 'postgres' })
        }
      }
    }

    // Collect shared-with-us recipe IDs when scope is 'shared' or 'all'
    let sharedRecipeIds: string[] = []
    if (scope === 'shared' || scope === 'all') {
      const now = new Date()
      const activeTimeCond = or(isNull(cookbookShares.expiresAt), gt(cookbookShares.expiresAt, now))!
      const [directShared, cookbookShared] = await Promise.all([
        db
          .select({ recipeId: cookbookShares.recipeId })
          .from(cookbookShares)
          .where(
            and(
              eq(cookbookShares.shareKind, 'household'),
              eq(cookbookShares.targetHouseholdId, householdId),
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
              isNull(cookbookShares.revokedAt),
              activeTimeCond,
            ),
          ),
      ])
      sharedRecipeIds = [
        ...new Set([
          ...directShared.map((r) => r.recipeId).filter((id): id is string => Boolean(id)),
          ...cookbookShared.map((r) => r.recipeId),
        ]),
      ]
    }

    if (scope === 'shared' && sharedRecipeIds.length === 0) {
      return apiOk({ recipes: [], total: 0, engine: 'postgres' })
    }

    // Build mandatory Postgres tenant + attribute conditions
    const buildPgConditions = (restrictIds?: string[]): SQL[] => {
      const conds: SQL[] = [isNull(recipes.archivedAt)]

      if (scope === 'global') {
        conds.push(eq(recipes.scope, 'global'))
      } else if (scope === 'household') {
        conds.push(and(eq(recipes.scope, 'household'), eq(recipes.householdId, householdId))!)
      } else if (scope === 'shared') {
        conds.push(inArray(recipes.id, sharedRecipeIds))
      } else {
        const tenantOrs: SQL[] = [
          eq(recipes.scope, 'global'),
          eq(recipes.householdId, householdId),
        ]
        if (sharedRecipeIds.length > 0) tenantOrs.push(inArray(recipes.id, sharedRecipeIds))
        conds.push(or(...tenantOrs)!)
      }

      if (restrictIds) {
        conds.push(inArray(recipes.id, restrictIds))
      }
      if (cookbookRecipeIdSet) {
        conds.push(inArray(recipes.id, [...cookbookRecipeIdSet]))
      }
      if (effortLevel && ['quick_15', 'weeknight_30', 'batch_prep', 'weekend'].includes(effortLevel)) {
        conds.push(eq(recipes.effortLevel, effortLevel as typeof recipes.$inferSelect.effortLevel))
      }
      if (maxCalories !== null && Number.isFinite(maxCalories)) {
        conds.push(lte(recipes.caloriesPerServing, maxCalories))
      }
      if (minProtein !== null && Number.isFinite(minProtein)) {
        conds.push(gte(recipes.proteinPerServingG, minProtein))
      }
      if (maxMinutes !== null && Number.isFinite(maxMinutes)) {
        conds.push(
          sql`(coalesce(${recipes.prepMinutes}, 0) + coalesce(${recipes.cookMinutes}, 0)) <= ${maxMinutes}`,
        )
      }
      if (tag) {
        conds.push(sql`${recipes.tags} @> ${JSON.stringify([tag])}::jsonb`)
      }
      if (equipment) {
        conds.push(sql`${recipes.equipmentTags} @> ${JSON.stringify([equipment])}::jsonb`)
      }
      return conds
    }

    // Intersect dishFamily filter across primary `dish_family_id` AND `recipe_category_links`
    let familyMatchedRecipeIds: Set<string> | null = null
    if (familyIdFilter) {
      const [primaryMatches, secondaryMatches] = await Promise.all([
        db
          .select({ id: recipes.id })
          .from(recipes)
          .where(and(isNull(recipes.archivedAt), inArray(recipes.dishFamilyId, familyIdFilter))),
        db
          .select({ recipeId: recipeCategoryLinks.recipeId })
          .from(recipeCategoryLinks)
          .where(inArray(recipeCategoryLinks.dishFamilyId, familyIdFilter)),
      ])
      familyMatchedRecipeIds = new Set([
        ...primaryMatches.map((r) => r.id),
        ...secondaryMatches.map((r) => r.recipeId),
      ])
      if (familyMatchedRecipeIds.size === 0) {
        return apiOk({ recipes: [], total: 0, engine: 'postgres' })
      }
    }

    // 1. Primary path: Meilisearch search when query is present and scope != 'shared'
    let matchedRows: Array<typeof recipes.$inferSelect> = []
    let engine: 'meilisearch' | 'postgres' = 'postgres'
    let meiliOrder: Map<string, number> | null = null

    if (q && scope !== 'shared') {
      try {
        const ready = await ensureMeiliReady()
        if (ready) {
          const filters: string[] = ['archived = false']
          if (scope === 'global') {
            filters.push('scope = "global"')
          } else if (scope === 'household') {
            filters.push(`scope = "household" AND householdId = "${escapeMeiliString(householdId)}"`)
          } else {
            filters.push(
              `(scope = "global" OR householdId = "${escapeMeiliString(householdId)}")`,
            )
          }
          if (effortLevel && ['quick_15', 'weeknight_30', 'batch_prep', 'weekend'].includes(effortLevel)) {
            filters.push(`effortLevel = "${escapeMeiliString(effortLevel)}"`)
          }
          if (maxCalories !== null && Number.isFinite(maxCalories)) {
            filters.push(`caloriesPerServing <= ${maxCalories}`)
          }
          if (minProtein !== null && Number.isFinite(minProtein)) {
            filters.push(`proteinPerServingG >= ${minProtein}`)
          }
          if (maxMinutes !== null && Number.isFinite(maxMinutes)) {
            filters.push(`totalMinutes <= ${maxMinutes}`)
          }
          if (tag) {
            filters.push(`tags = "${escapeMeiliString(tag)}"`)
          }
          if (equipment) {
            filters.push(`equipmentTags = "${escapeMeiliString(equipment)}"`)
          }

          const searchRes = await getMeili()
            .index<RecipeSearchDocument>(MEILI_INDEXES.recipes)
            .search(q, {
              filter: filters.join(' AND '),
              limit: 200,
            })

          const hitIds = searchRes.hits
            .map((h) => h.id)
            .filter((id) => {
              if (cookbookRecipeIdSet && !cookbookRecipeIdSet.has(id)) return false
              if (familyMatchedRecipeIds && !familyMatchedRecipeIds.has(id)) return false
              return true
            })

          if (hitIds.length > 0) {
            matchedRows = await db
              .select()
              .from(recipes)
              .where(and(...buildPgConditions(hitIds)))
            meiliOrder = new Map(hitIds.map((id, idx) => [id, idx]))
            engine = 'meilisearch'
          }
        }
      } catch {
        // Cold-start / invalid_search_filter / Meilisearch offline -> transparently fall back to Postgres
      }
    }

    // 2. Fallback or non-search listing via Postgres (with pg_trgm / ILIKE support on cold start)
    if (matchedRows.length === 0) {
      const conds = buildPgConditions()
      if (familyMatchedRecipeIds) {
        conds.push(inArray(recipes.id, [...familyMatchedRecipeIds]))
      }
      if (q) {
        const pattern = `%${q}%`
        conds.push(
          or(
            ilike(recipes.title, pattern),
            ilike(recipes.summary, pattern),
            ilike(recipes.wikiMarkdown, pattern),
            sql`${recipes.ingredientsJson}::text ILIKE ${pattern}`,
            sql`${recipes.tags}::text ILIKE ${pattern}`,
            sql`${recipes.ingredientCoreKeys}::text ILIKE ${pattern}`,
          )!,
        )
      }
      matchedRows = await db
        .select()
        .from(recipes)
        .where(and(...conds))
        .orderBy(desc(recipes.updatedAt), desc(recipes.createdAt))
        .limit(250)
      engine = 'postgres'
    }

    let hydrated = await hydrateRecipesForHousehold(db, matchedRows, householdId)

    // Intersect household-private filters (pantryReady, boundOnly) strictly in app/Postgres layer
    if (pantryReady) {
      hydrated = hydrated.filter(
        (r) =>
          r.pantryCoverage !== null &&
          r.pantryCoverage.totalNonStapleCount > 0 &&
          r.pantryCoverage.inPantryCount >= r.pantryCoverage.totalNonStapleCount,
      )
    }
    if (boundOnly) {
      hydrated = hydrated.filter((r) => r.bindingCoverage.boundCount > 0)
    }

    // Apply requested sort
    hydrated.sort((a, b) => {
      if (meiliOrder && sort === 'newest') {
        return (meiliOrder.get(a.id) ?? 9999) - (meiliOrder.get(b.id) ?? 9999)
      }
      switch (sort) {
        case 'calories_asc':
          return a.localMacrosPerServing.calories - b.localMacrosPerServing.calories
        case 'protein_desc':
          return b.localMacrosPerServing.proteinG - a.localMacrosPerServing.proteinG
        case 'protein_density': {
          const dA =
            a.localMacrosPerServing.calories > 0
              ? a.localMacrosPerServing.proteinG / a.localMacrosPerServing.calories
              : 0
          const dB =
            b.localMacrosPerServing.calories > 0
              ? b.localMacrosPerServing.proteinG / b.localMacrosPerServing.calories
              : 0
          return dB - dA
        }
        case 'time_asc': {
          const tA = (a.prepMinutes ?? 0) + (a.cookMinutes ?? 0) || 9999
          const tB = (b.prepMinutes ?? 0) + (b.cookMinutes ?? 0) || 9999
          return tA - tB
        }
        default:
          return (
            new Date(b.updatedAt ?? b.createdAt).getTime() -
            new Date(a.updatedAt ?? a.createdAt).getTime()
          )
      }
    })

    const total = hydrated.length
    const page = hydrated.slice(offset, offset + limit)

    return apiOk({ recipes: page, total, engine })
  } catch (err) {
    return handleApiError(err, 'GET /api/recipes')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const auth = await assertAdultOrAdmin(locals)
    const body = await parseJsonBody(request, CreateRecipeSchema)

    if (body.scope === 'global' && !auth.isSiteAdmin) {
      throw new ApiError(
        403,
        'Only site administrators can create Global Official recipes directly. Create a Family recipe and use Promote to Global instead.',
        { code: 'FORBIDDEN' },
      )
    }

    const db = getDb()
    const created = await createRecipeWithIngredientsAndRevision(db, {
      scope: body.scope,
      householdId: body.scope === 'global' ? null : auth.householdId,
      title: body.title,
      summary: body.summary ?? null,
      dishFamilyId: body.dishFamilyId ?? null,
      categoryIds: body.categoryIds,
      canonicalRecipeId: body.canonicalRecipeId ?? null,
      variantDiffSummary: body.variantDiffSummary ?? null,
      originType: body.originType,
      sourceName: body.sourceName ?? null,
      sourceAuthor: body.sourceAuthor ?? null,
      sourceUrl: body.sourceUrl ?? null,
      imageUrl: body.imageUrl ?? null,
      servings: body.servings,
      prepMinutes: body.prepMinutes ?? null,
      cookMinutes: body.cookMinutes ?? null,
      effortLevel: body.effortLevel,
      equipmentTags: body.equipmentTags,
      kidFriendlyScore: body.kidFriendlyScore ?? null,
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
      totalWeightGrams: body.totalWeightGrams ?? null,
      macroSource: body.macroSource,
      estimatedCostPerServingCents: body.estimatedCostPerServingCents ?? null,
      wikiMarkdown: body.wikiMarkdown,
      cookbookId: body.cookbookId ?? null,
      cookbookIds: body.cookbookIds,
      sectionName: body.sectionName ?? null,
      authorUserId: auth.user.id,
      revisionSummary: body.revisionSummary,
    })

    const [hydrated] = await hydrateRecipesForHousehold(db, [created.recipe], auth.householdId)

    return apiOk(
      {
        recipe: hydrated ?? created.recipe,
        revision: created.revision,
        cookbookIds: created.cookbookIds,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/recipes')
  }
}
