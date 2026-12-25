import {
  cookbookRecipes,
  cookbooks,
  dishFamilies,
  foodLogItems,
  foodLogs,
  householdIngredientDefaults,
  householdRecipeBindings,
  households,
  localStores,
  pantryItems,
  products,
  productStoreListings,
  recipeCategoryLinks,
  recipeIngredients,
  recipeRevisions,
  recipes,
  type MealPlanDb,
  type RecipeMacroSource,
  type RecipeOriginType,
  type RecipeScope,
  type RevisionAuthorType,
  type RevisionChangeType,
} from '@meal-plan/db'
import {
  computeRecipeEconomics,
  computeRecipeFingerprint,
  isStapleIngredientKey,
  normalizeCanonicalIngredientKey,
  parseTypedIngredientLine,
  resolveRecipeIngredientsForHousehold,
  type IngredientMacrosTotals,
  type ProductNutritionSource,
  type ResolvedRecipeIngredient,
} from '@meal-plan/domain'
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm'
import { assertActiveProduct, assertRecipeReadable } from './auth-guards'
import {
  computeLineDiff,
  ensureDefaultGlobalCookbook,
  ensureDefaultHouseholdCookbook,
  slugifyText,
} from './cookbooks'
import { deleteRecipeFromMeili, syncRecipeToMeili } from './db'
import { ApiError, isUuid } from './http'

export type RecipeRow = typeof recipes.$inferSelect
export type RecipeIngredientRow = typeof recipeIngredients.$inferSelect
export type RecipeRevisionRow = typeof recipeRevisions.$inferSelect
export type HouseholdRecipeBindingRow = typeof householdRecipeBindings.$inferSelect

export interface NormalizedIngredientInput {
  id?: string | null
  sortOrder?: number
  groupName?: string | null
  canonicalName: string
  canonicalKey?: string | null
  quantity?: number | null
  quantityMax?: number | null
  unit?: string | null
  amountText?: string | null
  packageSizeText?: string | null
  grams?: number | null
  prepNote?: string | null
  isOptional?: boolean
  isStaple?: boolean
  defaultProductId?: string | null
  fallbackCalories?: number
  fallbackProteinG?: number
  fallbackCarbsG?: number
  fallbackFatG?: number
  fallbackFiberG?: number
  fallbackSugarG?: number
  fallbackAddedSugarG?: number
  fallbackSaturatedFatG?: number
  fallbackSodiumMg?: number
  fallbackSource?: string | null
}

export interface LegacyIngredientInput {
  name: string
  amount?: string
  grams?: number
  productId?: string
}

interface PreparedIngredientSlot {
  id?: string
  sortOrder: number
  groupName: string | null
  canonicalName: string
  canonicalKey: string
  quantity: number | null
  quantityMax: number | null
  unit: string | null
  amountText: string
  packageSizeText: string | null
  grams: number | null
  prepNote: string | null
  isOptional: boolean
  isStaple: boolean
  defaultProductId: string | null
  fallbackCalories: number
  fallbackProteinG: number
  fallbackCarbsG: number
  fallbackFatG: number
  fallbackFiberG: number
  fallbackSugarG: number
  fallbackAddedSugarG: number
  fallbackSaturatedFatG: number
  fallbackSodiumMg: number
  fallbackSource: string | null
}

const safeNum = (v: number | null | undefined, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback

function prepareIngredientSlots(
  scope: RecipeScope,
  structured?: readonly NormalizedIngredientInput[] | null,
  legacy?: readonly LegacyIngredientInput[] | null,
): PreparedIngredientSlot[] {
  if (structured && structured.length > 0) {
    return structured.map((ing, idx) => {
      const parsedFallback =
        !ing.canonicalKey || (ing.quantity === undefined && ing.amountText)
          ? parseTypedIngredientLine(
              ing.amountText && ing.amountText !== '1'
                ? `${ing.amountText} ${ing.canonicalName}`
                : ing.canonicalName,
              ing.groupName,
            )
          : null

      const canonicalName = ing.canonicalName.trim() || parsedFallback?.canonicalName || 'Ingredient'
      const canonicalKey =
        ing.canonicalKey?.trim().toLowerCase() ||
        normalizeCanonicalIngredientKey(canonicalName) ||
        parsedFallback?.canonicalKey ||
        'ingredient'
      const quantity =
        ing.quantity !== undefined
          ? ing.quantity
          : (parsedFallback?.quantity ?? null)
      const unit = ing.unit !== undefined ? ing.unit : (parsedFallback?.unit ?? null)
      const amountText =
        ing.amountText?.trim() ||
        [quantity !== null ? String(quantity) : null, unit].filter(Boolean).join(' ') ||
        parsedFallback?.amountText ||
        '1'

      return {
        id: ing.id && isUuid(ing.id) ? ing.id : undefined,
        sortOrder: ing.sortOrder ?? idx,
        groupName: ing.groupName ?? null,
        canonicalName,
        canonicalKey,
        quantity,
        quantityMax: ing.quantityMax ?? parsedFallback?.quantityMax ?? null,
        unit,
        amountText,
        packageSizeText: ing.packageSizeText ?? parsedFallback?.packageSizeText ?? null,
        grams: ing.grams !== undefined ? ing.grams : (parsedFallback?.grams ?? null),
        prepNote: ing.prepNote ?? parsedFallback?.prepNote ?? null,
        isOptional: Boolean(ing.isOptional ?? parsedFallback?.isOptional ?? false),
        isStaple: Boolean(ing.isStaple ?? isStapleIngredientKey(canonicalKey)),
        defaultProductId:
          scope === 'global'
            ? null
            : ing.defaultProductId && isUuid(ing.defaultProductId)
              ? ing.defaultProductId
              : null,
        fallbackCalories: safeNum(ing.fallbackCalories),
        fallbackProteinG: safeNum(ing.fallbackProteinG),
        fallbackCarbsG: safeNum(ing.fallbackCarbsG),
        fallbackFatG: safeNum(ing.fallbackFatG),
        fallbackFiberG: safeNum(ing.fallbackFiberG),
        fallbackSugarG: safeNum(ing.fallbackSugarG),
        fallbackAddedSugarG: safeNum(ing.fallbackAddedSugarG),
        fallbackSaturatedFatG: safeNum(ing.fallbackSaturatedFatG),
        fallbackSodiumMg: safeNum(ing.fallbackSodiumMg),
        fallbackSource: ing.fallbackSource ?? null,
      }
    })
  }

  if (legacy && legacy.length > 0) {
    return legacy.map((item, idx) => {
      const amount = item.amount?.trim() || '1'
      const line = amount !== '1' ? `${amount} ${item.name}` : item.name
      const parsed = parseTypedIngredientLine(line)
      const canonicalName = parsed.canonicalName || item.name.trim()
      const canonicalKey =
        parsed.canonicalKey || normalizeCanonicalIngredientKey(item.name) || 'ingredient'

      return {
        sortOrder: idx,
        groupName: parsed.groupName,
        canonicalName,
        canonicalKey,
        quantity: parsed.quantity,
        quantityMax: parsed.quantityMax,
        unit: parsed.unit,
        amountText: amount || parsed.amountText || '1',
        packageSizeText: parsed.packageSizeText,
        grams: typeof item.grams === 'number' && Number.isFinite(item.grams) ? item.grams : parsed.grams,
        prepNote: parsed.prepNote,
        isOptional: parsed.isOptional,
        isStaple: parsed.isStaple,
        defaultProductId:
          scope === 'global'
            ? null
            : item.productId && isUuid(item.productId)
              ? item.productId
              : null,
        fallbackCalories: 0,
        fallbackProteinG: 0,
        fallbackCarbsG: 0,
        fallbackFatG: 0,
        fallbackFiberG: 0,
        fallbackSugarG: 0,
        fallbackAddedSugarG: 0,
        fallbackSaturatedFatG: 0,
        fallbackSodiumMg: 0,
        fallbackSource: null,
      }
    })
  }

  return []
}

function buildSyncedIngredientsJson(
  slots: readonly Pick<
    PreparedIngredientSlot,
    'canonicalName' | 'amountText' | 'grams' | 'defaultProductId'
  >[],
  scope: RecipeScope,
): Array<{ name: string; amount: string; grams?: number; productId?: string }> {
  return slots.map((s) => ({
    name: s.canonicalName,
    amount: s.amountText || '1',
    ...(typeof s.grams === 'number' && Number.isFinite(s.grams) ? { grams: s.grams } : {}),
    ...(scope === 'household' && s.defaultProductId ? { productId: s.defaultProductId } : {}),
  }))
}

function buildRecipeSnapshot(
  recipe: RecipeRow,
  ingredients: readonly RecipeIngredientRow[],
): Record<string, unknown> {
  return {
    title: recipe.title,
    summary: recipe.summary,
    dishFamilyId: recipe.dishFamilyId,
    variantDiffSummary: recipe.variantDiffSummary,
    servings: recipe.servings,
    prepMinutes: recipe.prepMinutes,
    cookMinutes: recipe.cookMinutes,
    effortLevel: recipe.effortLevel,
    equipmentTags: recipe.equipmentTags,
    kidFriendlyScore: recipe.kidFriendlyScore,
    stepsJson: recipe.stepsJson,
    tags: recipe.tags,
    allergens: recipe.allergens,
    imageUrl: recipe.imageUrl,
    sourceUrl: recipe.sourceUrl,
    sourceName: recipe.sourceName,
    sourceAuthor: recipe.sourceAuthor,
    caloriesPerServing: recipe.caloriesPerServing,
    proteinPerServingG: recipe.proteinPerServingG,
    carbsPerServingG: recipe.carbsPerServingG,
    fatPerServingG: recipe.fatPerServingG,
    fiberPerServingG: recipe.fiberPerServingG,
    sugarPerServingG: recipe.sugarPerServingG,
    addedSugarPerServingG: recipe.addedSugarPerServingG,
    saturatedFatPerServingG: recipe.saturatedFatPerServingG,
    sodiumPerServingMg: recipe.sodiumPerServingMg,
    totalWeightGrams: recipe.totalWeightGrams,
    macroSource: recipe.macroSource,
    wikiMarkdown: recipe.wikiMarkdown,
    ingredientsJson: recipe.ingredientsJson,
    ingredients: ingredients.map((i) => ({
      id: i.id,
      sortOrder: i.sortOrder,
      groupName: i.groupName,
      canonicalName: i.canonicalName,
      canonicalKey: i.canonicalKey,
      quantity: i.quantity,
      quantityMax: i.quantityMax,
      unit: i.unit,
      amountText: i.amountText,
      packageSizeText: i.packageSizeText,
      grams: i.grams,
      prepNote: i.prepNote,
      isOptional: i.isOptional,
      isStaple: i.isStaple,
      defaultProductId: recipe.scope === 'global' ? null : i.defaultProductId,
      fallbackCalories: i.fallbackCalories,
      fallbackProteinG: i.fallbackProteinG,
      fallbackCarbsG: i.fallbackCarbsG,
      fallbackFatG: i.fallbackFatG,
      fallbackFiberG: i.fallbackFiberG,
      fallbackSugarG: i.fallbackSugarG,
      fallbackAddedSugarG: i.fallbackAddedSugarG,
      fallbackSaturatedFatG: i.fallbackSaturatedFatG,
      fallbackSodiumMg: i.fallbackSodiumMg,
      fallbackSource: i.fallbackSource,
    })),
  }
}

/**
 * Syncs a recipe to Meilisearch while enforcing Section 2.5 multi-tenant rules:
 * Global recipe docs ONLY carry global `cookbookIds` (NEVER private household cookbook IDs!).
 */
export async function syncRecipeFullToMeili(db: MealPlanDb, recipe: RecipeRow): Promise<void> {
  if (recipe.archivedAt) {
    await deleteRecipeFromMeili(recipe.id)
    return
  }

  try {
    const isGlobal = recipe.scope === 'global' || recipe.householdId === null
    const [famRow, ingRows, cbRows] = await Promise.all([
      recipe.dishFamilyId
        ? db
            .select({ name: dishFamilies.name, path: dishFamilies.path })
            .from(dishFamilies)
            .where(eq(dishFamilies.id, recipe.dishFamilyId))
            .limit(1)
        : Promise.resolve([]),
      db
        .select({ canonicalName: recipeIngredients.canonicalName })
        .from(recipeIngredients)
        .where(eq(recipeIngredients.recipeId, recipe.id))
        .orderBy(asc(recipeIngredients.sortOrder)),
      isGlobal
        ? db
            .select({ cookbookId: cookbookRecipes.cookbookId })
            .from(cookbookRecipes)
            .innerJoin(cookbooks, eq(cookbooks.id, cookbookRecipes.cookbookId))
            .where(
              and(
                eq(cookbookRecipes.recipeId, recipe.id),
                eq(cookbooks.scope, 'global'),
                isNull(cookbooks.archivedAt),
              ),
            )
        : db
            .select({ cookbookId: cookbookRecipes.cookbookId })
            .from(cookbookRecipes)
            .innerJoin(cookbooks, eq(cookbooks.id, cookbookRecipes.cookbookId))
            .where(
              and(
                eq(cookbookRecipes.recipeId, recipe.id),
                eq(cookbooks.householdId, recipe.householdId!),
                isNull(cookbooks.archivedAt),
              ),
            ),
    ])

    await syncRecipeToMeili(recipe, {
      dishFamilyName: famRow[0]?.name ?? null,
      dishFamilyPath: famRow[0]?.path ?? null,
      cookbookIds: cbRows.map((c) => c.cookbookId),
      ingredientNames:
        ingRows.length > 0
          ? ingRows.map((i) => i.canonicalName)
          : (recipe.ingredientsJson ?? []).map((i) => i.name),
    })
  } catch {
    // Non-fatal if Meilisearch is offline
  }
}

async function resolveUniqueRecipeSlug(
  tx: Parameters<Parameters<MealPlanDb['transaction']>[0]>[0],
  scope: RecipeScope,
  householdId: string | null,
  title: string,
  excludeId?: string,
): Promise<string> {
  const base = slugifyText(title, 'recipe')
  for (let attempt = 0; attempt < 15; attempt++) {
    const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`
    const conds = [eq(recipes.slug, candidate), isNull(recipes.archivedAt)]
    if (scope === 'global') conds.push(eq(recipes.scope, 'global'))
    else if (householdId) conds.push(eq(recipes.householdId, householdId))
    const hit = await tx.select({ id: recipes.id }).from(recipes).where(and(...conds)).limit(1)
    if (!hit[0] || (excludeId && hit[0].id === excludeId)) return candidate
  }
  return `${base}-${crypto.randomUUID().slice(0, 6)}`
}

async function validateIngredientProductIds(
  db: MealPlanDb,
  slots: readonly PreparedIngredientSlot[],
  scope: RecipeScope,
  householdId: string | null,
): Promise<void> {
  if (scope === 'global') return
  const ids = [...new Set(slots.map((s) => s.defaultProductId).filter((id): id is string => Boolean(id)))]
  for (const pid of ids) {
    await assertActiveProduct(db, pid, householdId)
  }
}

/**
 * ID-preserving upsert for `recipe_ingredients` inside a transaction.
 * Existing rows matched by `id` (or 1-to-1 fallback `canonicalKey` when no explicit `id`
 * was provided) are UPDATED in-place so `household_recipe_bindings` are NEVER wiped on edits!
 */
async function upsertRecipeIngredientsPreservingIds(
  tx: Parameters<Parameters<MealPlanDb['transaction']>[0]>[0],
  recipeId: string,
  scope: RecipeScope,
  slots: readonly PreparedIngredientSlot[],
): Promise<RecipeIngredientRow[]> {
  const existingRows = await tx
    .select()
    .from(recipeIngredients)
    .where(eq(recipeIngredients.recipeId, recipeId))
    .orderBy(asc(recipeIngredients.sortOrder))

  const existingById = new Map(existingRows.map((r) => [r.id, r]))
  const matchedExistingIds = new Set<string>()

  // First pass: claim explicit ID matches so fallback canonicalKey matching never steals them
  for (const slot of slots) {
    if (slot.id && existingById.has(slot.id)) {
      matchedExistingIds.add(slot.id)
    }
  }

  const unmatchedByKey = new Map<string, RecipeIngredientRow[]>()
  for (const row of existingRows) {
    if (matchedExistingIds.has(row.id)) continue
    const arr = unmatchedByKey.get(row.canonicalKey) ?? []
    arr.push(row)
    unmatchedByKey.set(row.canonicalKey, arr)
  }

  const finalRows: RecipeIngredientRow[] = []

  for (let idx = 0; idx < slots.length; idx++) {
    const slot = slots[idx]!
    let targetExistingId: string | null = null

    if (slot.id && existingById.has(slot.id)) {
      targetExistingId = slot.id
    } else {
      const keyMatches = unmatchedByKey.get(slot.canonicalKey)
      if (keyMatches && keyMatches.length > 0) {
        const picked = keyMatches.shift()!
        targetExistingId = picked.id
        matchedExistingIds.add(picked.id)
      }
    }

    const rowValues = {
      sortOrder: idx,
      groupName: slot.groupName,
      canonicalName: slot.canonicalName,
      canonicalKey: slot.canonicalKey,
      quantity: slot.quantity,
      quantityMax: slot.quantityMax,
      unit: slot.unit,
      amountText: slot.amountText,
      packageSizeText: slot.packageSizeText,
      grams: slot.grams,
      prepNote: slot.prepNote,
      isOptional: slot.isOptional,
      isStaple: slot.isStaple,
      defaultProductId: scope === 'global' ? null : slot.defaultProductId,
      fallbackCalories: slot.fallbackCalories,
      fallbackProteinG: slot.fallbackProteinG,
      fallbackCarbsG: slot.fallbackCarbsG,
      fallbackFatG: slot.fallbackFatG,
      fallbackFiberG: slot.fallbackFiberG,
      fallbackSugarG: slot.fallbackSugarG,
      fallbackAddedSugarG: slot.fallbackAddedSugarG,
      fallbackSaturatedFatG: slot.fallbackSaturatedFatG,
      fallbackSodiumMg: slot.fallbackSodiumMg,
      fallbackSource: slot.fallbackSource,
      updatedAt: new Date(),
    }

    if (targetExistingId) {
      const [updated] = await tx
        .update(recipeIngredients)
        .set(rowValues)
        .where(
          and(eq(recipeIngredients.id, targetExistingId), eq(recipeIngredients.recipeId, recipeId)),
        )
        .returning()
      if (updated) finalRows.push(updated)
    } else {
      const [inserted] = await tx
        .insert(recipeIngredients)
        .values({
          recipeId,
          ...rowValues,
        })
        .returning()
      if (inserted) finalRows.push(inserted)
    }
  }

  const toDeleteIds = existingRows
    .map((r) => r.id)
    .filter((id) => !matchedExistingIds.has(id))

  if (toDeleteIds.length > 0) {
    await tx
      .delete(recipeIngredients)
      .where(
        and(eq(recipeIngredients.recipeId, recipeId), inArray(recipeIngredients.id, toDeleteIds)),
      )
  }

  return finalRows
}

export interface CreateRecipeServiceInput {
  scope?: RecipeScope
  householdId: string | null
  title: string
  summary?: string | null
  dishFamilyId?: string | null
  categoryIds?: string[]
  canonicalRecipeId?: string | null
  variantDiffSummary?: string | null
  forkedFromRecipeId?: string | null
  forkedViaShareId?: string | null
  sourceFoodLogId?: string | null
  originType?: RecipeOriginType
  sourceName?: string | null
  sourceAuthor?: string | null
  sourceUrl?: string | null
  imageUrl?: string | null
  servings?: number
  prepMinutes?: number | null
  cookMinutes?: number | null
  effortLevel?: RecipeRow['effortLevel']
  equipmentTags?: string[]
  kidFriendlyScore?: number | null
  ingredients?: NormalizedIngredientInput[]
  ingredientsJson?: LegacyIngredientInput[]
  stepsJson?: string[]
  memberTweaksJson?: Record<string, string>
  tags?: string[]
  allergens?: string[]
  caloriesPerServing?: number
  proteinPerServingG?: number
  carbsPerServingG?: number
  fatPerServingG?: number
  fiberPerServingG?: number
  sugarPerServingG?: number
  addedSugarPerServingG?: number
  saturatedFatPerServingG?: number
  sodiumPerServingMg?: number
  totalWeightGrams?: number | null
  macroSource?: RecipeMacroSource
  estimatedCostPerServingCents?: number | null
  wikiMarkdown?: string
  cookbookId?: string | null
  cookbookIds?: string[]
  sectionName?: string | null
  authorUserId?: string | null
  authorMemberId?: string | null
  authorType?: RevisionAuthorType
  changeType?: RevisionChangeType
  revisionSummary?: string
}

export async function createRecipeWithIngredientsAndRevision(
  db: MealPlanDb,
  input: CreateRecipeServiceInput,
): Promise<{
  recipe: RecipeRow
  ingredients: RecipeIngredientRow[]
  revision: RecipeRevisionRow
  cookbookIds: string[]
}> {
  const scope: RecipeScope = input.scope ?? 'household'
  const effectiveHouseholdId = scope === 'global' ? null : input.householdId
  if (scope === 'household' && !effectiveHouseholdId) {
    throw new ApiError(400, 'Household recipes require a householdId')
  }

  if (input.dishFamilyId) {
    if (!isUuid(input.dishFamilyId)) throw new ApiError(400, 'Invalid dishFamilyId')
    const [fam] = await db
      .select({ id: dishFamilies.id })
      .from(dishFamilies)
      .where(eq(dishFamilies.id, input.dishFamilyId))
      .limit(1)
    if (!fam) throw new ApiError(404, 'Dish family not found')
  }

  const preparedSlots = prepareIngredientSlots(scope, input.ingredients, input.ingredientsJson)
  await validateIngredientProductIds(db, preparedSlots, scope, effectiveHouseholdId)

  // Determine destination cookbooks
  const requestedCookbookIds = [
    ...new Set(
      [input.cookbookId, ...(input.cookbookIds ?? [])].filter((id): id is string => Boolean(id)),
    ),
  ]

  const validatedCookbookIds: string[] = []
  for (const cbId of requestedCookbookIds) {
    if (!isUuid(cbId)) throw new ApiError(400, 'Invalid cookbookId')
    const [cb] = await db
      .select()
      .from(cookbooks)
      .where(and(eq(cookbooks.id, cbId), isNull(cookbooks.archivedAt)))
      .limit(1)
    if (!cb) throw new ApiError(404, 'Cookbook not found')
    if (scope === 'global' && cb.scope !== 'global') {
      throw new ApiError(400, 'Global recipes can only be placed into global cookbooks on creation')
    }
    if (scope === 'household' && cb.householdId !== effectiveHouseholdId) {
      throw new ApiError(404, 'Cookbook not found')
    }
    validatedCookbookIds.push(cb.id)
  }

  if (validatedCookbookIds.length === 0) {
    if (scope === 'global') {
      const globalDefault = await ensureDefaultGlobalCookbook(db)
      validatedCookbookIds.push(globalDefault.id)
    } else if (effectiveHouseholdId) {
      const hhDefault = await ensureDefaultHouseholdCookbook(
        db,
        effectiveHouseholdId,
        input.authorUserId,
      )
      validatedCookbookIds.push(hhDefault.id)
    }
  }

  const fp = computeRecipeFingerprint(
    preparedSlots.map((s) => ({
      canonicalName: s.canonicalName,
      canonicalKey: s.canonicalKey,
      isStaple: s.isStaple,
      isOptional: s.isOptional,
    })),
  )
  const syncedLegacy = buildSyncedIngredientsJson(preparedSlots, scope)

  const outcome = await db.transaction(async (tx) => {
    const slug = await resolveUniqueRecipeSlug(tx, scope, effectiveHouseholdId, input.title)

    const [created] = await tx
      .insert(recipes)
      .values({
        householdId: effectiveHouseholdId,
        scope,
        slug,
        title: input.title.trim(),
        summary: input.summary ?? null,
        dishFamilyId: input.dishFamilyId ?? null,
        canonicalRecipeId: input.canonicalRecipeId ?? null,
        variantDiffSummary: input.variantDiffSummary ?? null,
        forkedFromRecipeId: input.forkedFromRecipeId ?? null,
        forkedViaShareId: input.forkedViaShareId ?? null,
        sourceFoodLogId: input.sourceFoodLogId ?? null,
        originType: input.originType ?? 'original',
        sourceName: input.sourceName ?? null,
        sourceAuthor: input.sourceAuthor ?? null,
        sourceUrl: input.sourceUrl ?? null,
        imageUrl: input.imageUrl ?? null,
        servings: input.servings ?? 4,
        prepMinutes: input.prepMinutes ?? null,
        cookMinutes: input.cookMinutes ?? null,
        effortLevel: input.effortLevel ?? 'weeknight_30',
        equipmentTags: input.equipmentTags ?? [],
        kidFriendlyScore: input.kidFriendlyScore ?? null,
        ingredientsJson: syncedLegacy,
        stepsJson: input.stepsJson ?? [],
        memberTweaksJson: scope === 'global' ? {} : (input.memberTweaksJson ?? {}),
        ingredientFingerprint: fp.ingredientFingerprint,
        anchorFingerprint: fp.anchorFingerprint,
        ingredientCoreKeys: fp.coreKeys,
        tags: input.tags ?? [],
        allergens: input.allergens ?? [],
        caloriesPerServing: safeNum(input.caloriesPerServing),
        proteinPerServingG: safeNum(input.proteinPerServingG),
        carbsPerServingG: safeNum(input.carbsPerServingG),
        fatPerServingG: safeNum(input.fatPerServingG),
        fiberPerServingG: safeNum(input.fiberPerServingG),
        sugarPerServingG: safeNum(input.sugarPerServingG),
        addedSugarPerServingG: safeNum(input.addedSugarPerServingG),
        saturatedFatPerServingG: safeNum(input.saturatedFatPerServingG),
        sodiumPerServingMg: safeNum(input.sodiumPerServingMg),
        totalWeightGrams: input.totalWeightGrams ?? null,
        macroSource: input.macroSource ?? 'manual_override',
        estimatedCostPerServingCents:
          scope === 'global' ? null : (input.estimatedCostPerServingCents ?? null),
        wikiMarkdown: input.wikiMarkdown ?? '',
        currentRevision: 1,
        createdByUserId: input.authorUserId ?? null,
        updatedByUserId: input.authorUserId ?? null,
      })
      .returning()

    if (!created) throw new ApiError(500, 'Failed to create recipe')

    const insertedIngs: RecipeIngredientRow[] = []
    if (preparedSlots.length > 0) {
      const rows = await tx
        .insert(recipeIngredients)
        .values(
          preparedSlots.map((s, idx) => ({
            recipeId: created.id,
            sortOrder: idx,
            groupName: s.groupName,
            canonicalName: s.canonicalName,
            canonicalKey: s.canonicalKey,
            quantity: s.quantity,
            quantityMax: s.quantityMax,
            unit: s.unit,
            amountText: s.amountText,
            packageSizeText: s.packageSizeText,
            grams: s.grams,
            prepNote: s.prepNote,
            isOptional: s.isOptional,
            isStaple: s.isStaple,
            defaultProductId: scope === 'global' ? null : s.defaultProductId,
            fallbackCalories: s.fallbackCalories,
            fallbackProteinG: s.fallbackProteinG,
            fallbackCarbsG: s.fallbackCarbsG,
            fallbackFatG: s.fallbackFatG,
            fallbackFiberG: s.fallbackFiberG,
            fallbackSugarG: s.fallbackSugarG,
            fallbackAddedSugarG: s.fallbackAddedSugarG,
            fallbackSaturatedFatG: s.fallbackSaturatedFatG,
            fallbackSodiumMg: s.fallbackSodiumMg,
            fallbackSource: s.fallbackSource,
          })),
        )
        .returning()
      insertedIngs.push(...rows)
    }

    // Seed explicit household_recipe_bindings for any household ingredient with a defaultProductId
    if (scope === 'household' && effectiveHouseholdId) {
      const bindingValues = insertedIngs
        .filter((ing) => Boolean(ing.defaultProductId))
        .map((ing) => ({
          householdId: effectiveHouseholdId,
          recipeId: created.id,
          recipeIngredientId: ing.id,
          productId: ing.defaultProductId!,
          bindingSource: 'user_selected' as const,
          lockedByUser: true,
        }))
      if (bindingValues.length > 0) {
        await tx
          .insert(householdRecipeBindings)
          .values(bindingValues)
          .onConflictDoNothing()
      }
    }

    // Link categories / dish family
    const categorySet = new Set<string>(
      [input.dishFamilyId, ...(input.categoryIds ?? [])].filter((id): id is string =>
        Boolean(id && isUuid(id)),
      ),
    )
    if (categorySet.size > 0) {
      await tx
        .insert(recipeCategoryLinks)
        .values([...categorySet].map((dfId) => ({ recipeId: created.id, dishFamilyId: dfId })))
        .onConflictDoNothing()
    }

    // Place into cookbooks
    for (const cbId of validatedCookbookIds) {
      await tx
        .insert(cookbookRecipes)
        .values({
          cookbookId: cbId,
          recipeId: created.id,
          sectionName: input.sectionName ?? null,
          sortOrder: 0,
          pinned: false,
          addedByUserId: input.authorUserId ?? null,
        })
        .onConflictDoNothing()
    }

    const [revision] = await tx
      .insert(recipeRevisions)
      .values({
        recipeId: created.id,
        revisionNumber: 1,
        authorUserId: input.authorUserId ?? null,
        authorMemberId: input.authorMemberId ?? null,
        authorType: input.authorType ?? 'user',
        changeType: input.changeType ?? 'create',
        summary: input.revisionSummary?.trim() || 'Created recipe',
        snapshotJson: buildRecipeSnapshot(created, insertedIngs),
        wikiMarkdown: created.wikiMarkdown,
      })
      .returning()

    return { recipe: created, ingredients: insertedIngs, revision: revision! }
  })

  void syncRecipeFullToMeili(db, outcome.recipe)
  return { ...outcome, cookbookIds: validatedCookbookIds }
}

export interface UpdateRecipeServiceInput {
  recipeId: string
  expectedRevision: number
  wikiOnly?: boolean
  title?: string
  summary?: string | null
  dishFamilyId?: string | null
  categoryIds?: string[]
  variantDiffSummary?: string | null
  sourceName?: string | null
  sourceAuthor?: string | null
  sourceUrl?: string | null
  imageUrl?: string | null
  servings?: number
  prepMinutes?: number | null
  cookMinutes?: number | null
  effortLevel?: RecipeRow['effortLevel']
  equipmentTags?: string[]
  kidFriendlyScore?: number | null
  ingredients?: NormalizedIngredientInput[]
  ingredientsJson?: LegacyIngredientInput[]
  stepsJson?: string[]
  memberTweaksJson?: Record<string, string>
  tags?: string[]
  allergens?: string[]
  caloriesPerServing?: number
  proteinPerServingG?: number
  carbsPerServingG?: number
  fatPerServingG?: number
  fiberPerServingG?: number
  sugarPerServingG?: number
  addedSugarPerServingG?: number
  saturatedFatPerServingG?: number
  sodiumPerServingMg?: number
  totalWeightGrams?: number | null
  macroSource?: RecipeMacroSource
  estimatedCostPerServingCents?: number | null
  wikiMarkdown?: string
  authorUserId?: string | null
  authorMemberId?: string | null
  authorType?: RevisionAuthorType
  changeType?: RevisionChangeType
  revisionSummary?: string
}

export async function updateRecipeWithIngredientsAndRevision(
  db: MealPlanDb,
  input: UpdateRecipeServiceInput,
): Promise<{
  recipe: RecipeRow
  ingredients: RecipeIngredientRow[]
  revision: RecipeRevisionRow
}> {
  // Pre-validate dishFamilyId if provided
  if (input.dishFamilyId) {
    if (!isUuid(input.dishFamilyId)) throw new ApiError(400, 'Invalid dishFamilyId')
    const [fam] = await db
      .select({ id: dishFamilies.id })
      .from(dishFamilies)
      .where(eq(dishFamilies.id, input.dishFamilyId))
      .limit(1)
    if (!fam) throw new ApiError(404, 'Dish family not found')
  }

  const ingredientsSupplied =
    !input.wikiOnly && (input.ingredients !== undefined || input.ingredientsJson !== undefined)

  // Peek recipe scope/householdId before tx if we need to validate productIds
  let prePreparedSlots: PreparedIngredientSlot[] | null = null
  if (ingredientsSupplied) {
    const [peek] = await db
      .select({ scope: recipes.scope, householdId: recipes.householdId })
      .from(recipes)
      .where(eq(recipes.id, input.recipeId))
      .limit(1)
    if (!peek) throw new ApiError(404, 'Recipe not found', { code: 'NOT_FOUND' })
    prePreparedSlots = prepareIngredientSlots(
      peek.scope,
      input.ingredients,
      input.ingredientsJson,
    )
    await validateIngredientProductIds(db, prePreparedSlots, peek.scope, peek.householdId)
  }

  const outcome = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(recipes)
      .where(eq(recipes.id, input.recipeId))
      .for('update')

    if (!locked || locked.archivedAt !== null) {
      throw new ApiError(404, 'Recipe not found', { code: 'NOT_FOUND' })
    }

    if (locked.currentRevision !== input.expectedRevision) {
      throw new ApiError(
        409,
        `Recipe was modified by someone else (expected revision ${input.expectedRevision}, current is ${locked.currentRevision}).`,
        {
          code: 'REVISION_CONFLICT',
          extra: {
            expectedRevision: input.expectedRevision,
            currentRevision: locked.currentRevision,
            currentRecipe: locked,
          },
        },
      )
    }

    const nextRevision = locked.currentRevision + 1
    const changedFields: string[] = []
    const updates: Partial<typeof recipes.$inferInsert> = {
      currentRevision: nextRevision,
      updatedByUserId: input.authorUserId ?? locked.updatedByUserId,
      updatedAt: new Date(),
    }

    if (input.wikiMarkdown !== undefined && input.wikiMarkdown !== locked.wikiMarkdown) {
      updates.wikiMarkdown = input.wikiMarkdown
      changedFields.push('wikiMarkdown')
    }

    let currentIngredients: RecipeIngredientRow[]

    if (!input.wikiOnly) {
      if (input.title !== undefined && input.title.trim() !== locked.title) {
        updates.title = input.title.trim()
        changedFields.push('title')
      }
      if (input.summary !== undefined && input.summary !== locked.summary) {
        updates.summary = input.summary
        changedFields.push('summary')
      }
      if (input.dishFamilyId !== undefined && input.dishFamilyId !== locked.dishFamilyId) {
        updates.dishFamilyId = input.dishFamilyId
        changedFields.push('dishFamilyId')
      }
      if (
        input.variantDiffSummary !== undefined &&
        input.variantDiffSummary !== locked.variantDiffSummary
      ) {
        updates.variantDiffSummary = input.variantDiffSummary
        changedFields.push('variantDiffSummary')
      }
      if (input.sourceName !== undefined) updates.sourceName = input.sourceName
      if (input.sourceAuthor !== undefined) updates.sourceAuthor = input.sourceAuthor
      if (input.sourceUrl !== undefined) updates.sourceUrl = input.sourceUrl
      if (input.imageUrl !== undefined) updates.imageUrl = input.imageUrl
      if (input.servings !== undefined && input.servings !== locked.servings) {
        updates.servings = input.servings
        changedFields.push('servings')
      }
      if (input.prepMinutes !== undefined) updates.prepMinutes = input.prepMinutes
      if (input.cookMinutes !== undefined) updates.cookMinutes = input.cookMinutes
      if (input.effortLevel !== undefined) updates.effortLevel = input.effortLevel
      if (input.equipmentTags !== undefined) updates.equipmentTags = input.equipmentTags
      if (input.kidFriendlyScore !== undefined) updates.kidFriendlyScore = input.kidFriendlyScore
      if (input.stepsJson !== undefined) {
        updates.stepsJson = input.stepsJson
        changedFields.push('stepsJson')
      }
      if (input.memberTweaksJson !== undefined && locked.scope === 'household') {
        updates.memberTweaksJson = input.memberTweaksJson
        changedFields.push('memberTweaksJson')
      }
      if (input.tags !== undefined) updates.tags = input.tags
      if (input.allergens !== undefined) updates.allergens = input.allergens
      if (input.caloriesPerServing !== undefined) {
        updates.caloriesPerServing = safeNum(input.caloriesPerServing)
        changedFields.push('macros')
      }
      if (input.proteinPerServingG !== undefined) {
        updates.proteinPerServingG = safeNum(input.proteinPerServingG)
      }
      if (input.carbsPerServingG !== undefined) {
        updates.carbsPerServingG = safeNum(input.carbsPerServingG)
      }
      if (input.fatPerServingG !== undefined) {
        updates.fatPerServingG = safeNum(input.fatPerServingG)
      }
      if (input.fiberPerServingG !== undefined) {
        updates.fiberPerServingG = safeNum(input.fiberPerServingG)
      }
      if (input.sugarPerServingG !== undefined) {
        updates.sugarPerServingG = safeNum(input.sugarPerServingG)
      }
      if (input.addedSugarPerServingG !== undefined) {
        updates.addedSugarPerServingG = safeNum(input.addedSugarPerServingG)
      }
      if (input.saturatedFatPerServingG !== undefined) {
        updates.saturatedFatPerServingG = safeNum(input.saturatedFatPerServingG)
      }
      if (input.sodiumPerServingMg !== undefined) {
        updates.sodiumPerServingMg = safeNum(input.sodiumPerServingMg)
      }
      if (input.totalWeightGrams !== undefined) updates.totalWeightGrams = input.totalWeightGrams
      if (input.macroSource !== undefined) updates.macroSource = input.macroSource
      if (input.estimatedCostPerServingCents !== undefined && locked.scope === 'household') {
        updates.estimatedCostPerServingCents = input.estimatedCostPerServingCents
      }

      if (ingredientsSupplied && prePreparedSlots) {
        currentIngredients = await upsertRecipeIngredientsPreservingIds(
          tx,
          locked.id,
          locked.scope,
          prePreparedSlots,
        )
        const fp = computeRecipeFingerprint(
          currentIngredients.map((i) => ({
            canonicalName: i.canonicalName,
            canonicalKey: i.canonicalKey,
            isStaple: i.isStaple,
            isOptional: i.isOptional,
          })),
        )
        updates.ingredientFingerprint = fp.ingredientFingerprint
        updates.anchorFingerprint = fp.anchorFingerprint
        updates.ingredientCoreKeys = fp.coreKeys
        updates.ingredientsJson = buildSyncedIngredientsJson(currentIngredients, locked.scope)
        changedFields.push('ingredients')
      } else {
        currentIngredients = await tx
          .select()
          .from(recipeIngredients)
          .where(eq(recipeIngredients.recipeId, locked.id))
          .orderBy(asc(recipeIngredients.sortOrder))
      }

      if (input.dishFamilyId !== undefined || input.categoryIds !== undefined) {
        const nextPrimary = input.dishFamilyId !== undefined ? input.dishFamilyId : locked.dishFamilyId
        const nextCats = new Set<string>(
          [nextPrimary, ...(input.categoryIds ?? [])].filter((id): id is string =>
            Boolean(id && isUuid(id)),
          ),
        )
        if (input.categoryIds !== undefined) {
          await tx.delete(recipeCategoryLinks).where(eq(recipeCategoryLinks.recipeId, locked.id))
        }
        if (nextCats.size > 0) {
          await tx
            .insert(recipeCategoryLinks)
            .values([...nextCats].map((dfId) => ({ recipeId: locked.id, dishFamilyId: dfId })))
            .onConflictDoNothing()
        }
      }
    } else {
      currentIngredients = await tx
        .select()
        .from(recipeIngredients)
        .where(eq(recipeIngredients.recipeId, locked.id))
        .orderBy(asc(recipeIngredients.sortOrder))
    }

    const [updated] = await tx
      .update(recipes)
      .set(updates)
      .where(eq(recipes.id, locked.id))
      .returning()

    if (!updated) throw new ApiError(500, 'Failed to update recipe')

    const wikiDiff =
      input.wikiMarkdown !== undefined
        ? computeLineDiff(locked.wikiMarkdown, updated.wikiMarkdown)
        : null

    const [revision] = await tx
      .insert(recipeRevisions)
      .values({
        recipeId: updated.id,
        revisionNumber: nextRevision,
        authorUserId: input.authorUserId ?? null,
        authorMemberId: input.authorMemberId ?? null,
        authorType: input.authorType ?? 'user',
        changeType: input.changeType ?? 'edit',
        summary:
          input.revisionSummary?.trim() ||
          (changedFields.length > 0 ? `Updated ${changedFields.join(', ')}` : 'Saved revision'),
        snapshotJson: buildRecipeSnapshot(updated, currentIngredients),
        wikiMarkdown: updated.wikiMarkdown,
        diffMetaJson: {
          changedFields,
          wikiOnly: Boolean(input.wikiOnly),
          ...(wikiDiff
            ? {
                wikiAddedLines: wikiDiff.addedLines,
                wikiRemovedLines: wikiDiff.removedLines,
              }
            : {}),
        },
      })
      .returning()

    return { recipe: updated, ingredients: currentIngredients, revision: revision! }
  })

  void syncRecipeFullToMeili(db, outcome.recipe)
  return outcome
}

/**
 * Non-destructive recipe rollback: restores snapshot from `targetRevisionNumber` (with
 * ID-preserving ingredient reconciliation so household bindings stay intact) and appends
 * a NEW revision (`currentRevision + 1`, `changeType: 'rollback'`).
 */
export async function rollbackRecipeToRevision(
  db: MealPlanDb,
  params: {
    recipeId: string
    targetRevisionNumber: number
    expectedRevision?: number
    wikiOnly?: boolean
    authorUserId?: string | null
    authorMemberId?: string | null
    summary?: string
  },
): Promise<{
  recipe: RecipeRow
  ingredients: RecipeIngredientRow[]
  revision: RecipeRevisionRow
}> {
  const outcome = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(recipes)
      .where(eq(recipes.id, params.recipeId))
      .for('update')

    if (!locked || locked.archivedAt !== null) {
      throw new ApiError(404, 'Recipe not found', { code: 'NOT_FOUND' })
    }

    if (
      params.expectedRevision !== undefined &&
      locked.currentRevision !== params.expectedRevision
    ) {
      throw new ApiError(
        409,
        `Recipe was modified concurrently (expected revision ${params.expectedRevision}, current is ${locked.currentRevision}).`,
        {
          code: 'REVISION_CONFLICT',
          extra: {
            expectedRevision: params.expectedRevision,
            currentRevision: locked.currentRevision,
            currentRecipe: locked,
          },
        },
      )
    }

    const [targetRev] = await tx
      .select()
      .from(recipeRevisions)
      .where(
        and(
          eq(recipeRevisions.recipeId, locked.id),
          eq(recipeRevisions.revisionNumber, params.targetRevisionNumber),
        ),
      )
      .limit(1)

    if (!targetRev) {
      throw new ApiError(404, `Revision #${params.targetRevisionNumber} not found`, {
        code: 'REVISION_NOT_FOUND',
      })
    }

    const snap = (targetRev.snapshotJson ?? {}) as Record<string, unknown>
    const nextRevision = locked.currentRevision + 1

    const updates: Partial<typeof recipes.$inferInsert> = {
      wikiMarkdown: targetRev.wikiMarkdown ?? String(snap.wikiMarkdown ?? ''),
      currentRevision: nextRevision,
      updatedByUserId: params.authorUserId ?? locked.updatedByUserId,
      updatedAt: new Date(),
    }

    let currentIngredients: RecipeIngredientRow[]

    if (!params.wikiOnly) {
      if (typeof snap.title === 'string' && snap.title.trim()) updates.title = snap.title.trim()
      if (snap.summary === null || typeof snap.summary === 'string') updates.summary = snap.summary
      if (typeof snap.servings === 'number' && snap.servings > 0) updates.servings = snap.servings
      if (snap.prepMinutes === null || typeof snap.prepMinutes === 'number') {
        updates.prepMinutes = snap.prepMinutes
      }
      if (snap.cookMinutes === null || typeof snap.cookMinutes === 'number') {
        updates.cookMinutes = snap.cookMinutes
      }
      if (
        snap.effortLevel === 'quick_15' ||
        snap.effortLevel === 'weeknight_30' ||
        snap.effortLevel === 'batch_prep' ||
        snap.effortLevel === 'weekend'
      ) {
        updates.effortLevel = snap.effortLevel
      }
      if (Array.isArray(snap.equipmentTags)) {
        updates.equipmentTags = snap.equipmentTags.filter((s): s is string => typeof s === 'string')
      }
      if (Array.isArray(snap.stepsJson)) {
        updates.stepsJson = snap.stepsJson.filter((s): s is string => typeof s === 'string')
      }
      if (Array.isArray(snap.tags)) {
        updates.tags = snap.tags.filter((s): s is string => typeof s === 'string')
      }
      if (Array.isArray(snap.allergens)) {
        updates.allergens = snap.allergens.filter((s): s is string => typeof s === 'string')
      }
      if (typeof snap.caloriesPerServing === 'number') {
        updates.caloriesPerServing = safeNum(snap.caloriesPerServing)
      }
      if (typeof snap.proteinPerServingG === 'number') {
        updates.proteinPerServingG = safeNum(snap.proteinPerServingG)
      }
      if (typeof snap.carbsPerServingG === 'number') {
        updates.carbsPerServingG = safeNum(snap.carbsPerServingG)
      }
      if (typeof snap.fatPerServingG === 'number') {
        updates.fatPerServingG = safeNum(snap.fatPerServingG)
      }
      if (typeof snap.fiberPerServingG === 'number') {
        updates.fiberPerServingG = safeNum(snap.fiberPerServingG)
      }
      if (typeof snap.sugarPerServingG === 'number') {
        updates.sugarPerServingG = safeNum(snap.sugarPerServingG)
      }
      if (typeof snap.addedSugarPerServingG === 'number') {
        updates.addedSugarPerServingG = safeNum(snap.addedSugarPerServingG)
      }
      if (typeof snap.saturatedFatPerServingG === 'number') {
        updates.saturatedFatPerServingG = safeNum(snap.saturatedFatPerServingG)
      }
      if (typeof snap.sodiumPerServingMg === 'number') {
        updates.sodiumPerServingMg = safeNum(snap.sodiumPerServingMg)
      }

      const snapStructured = Array.isArray(snap.ingredients)
        ? (snap.ingredients as NormalizedIngredientInput[])
        : null
      const snapLegacy = Array.isArray(snap.ingredientsJson)
        ? (snap.ingredientsJson as LegacyIngredientInput[])
        : null

      if (snapStructured || snapLegacy) {
        // Guard against restoring defaultProductIds of products that have since been archived/deleted
        const rawSlots = prepareIngredientSlots(locked.scope, snapStructured, snapLegacy)
        const productIds = rawSlots
          .map((s) => s.defaultProductId)
          .filter((id): id is string => Boolean(id))
        let activeProductIds = new Set<string>()
        if (productIds.length > 0 && locked.scope === 'household') {
          const activeRows = await tx
            .select({ id: products.id })
            .from(products)
            .where(and(inArray(products.id, productIds), eq(products.status, 'active')))
          activeProductIds = new Set(activeRows.map((p) => p.id))
        }
        const sanitizedSlots = rawSlots.map((s) => ({
          ...s,
          defaultProductId:
            s.defaultProductId && activeProductIds.has(s.defaultProductId)
              ? s.defaultProductId
              : null,
        }))

        currentIngredients = await upsertRecipeIngredientsPreservingIds(
          tx,
          locked.id,
          locked.scope,
          sanitizedSlots,
        )
        const fp = computeRecipeFingerprint(
          currentIngredients.map((i) => ({
            canonicalName: i.canonicalName,
            canonicalKey: i.canonicalKey,
            isStaple: i.isStaple,
            isOptional: i.isOptional,
          })),
        )
        updates.ingredientFingerprint = fp.ingredientFingerprint
        updates.anchorFingerprint = fp.anchorFingerprint
        updates.ingredientCoreKeys = fp.coreKeys
        updates.ingredientsJson = buildSyncedIngredientsJson(currentIngredients, locked.scope)
      } else {
        currentIngredients = await tx
          .select()
          .from(recipeIngredients)
          .where(eq(recipeIngredients.recipeId, locked.id))
          .orderBy(asc(recipeIngredients.sortOrder))
      }
    } else {
      currentIngredients = await tx
        .select()
        .from(recipeIngredients)
        .where(eq(recipeIngredients.recipeId, locked.id))
        .orderBy(asc(recipeIngredients.sortOrder))
    }

    const [updated] = await tx
      .update(recipes)
      .set(updates)
      .where(eq(recipes.id, locked.id))
      .returning()

    if (!updated) throw new ApiError(500, 'Failed to roll back recipe')

    const [revision] = await tx
      .insert(recipeRevisions)
      .values({
        recipeId: updated.id,
        revisionNumber: nextRevision,
        authorUserId: params.authorUserId ?? null,
        authorMemberId: params.authorMemberId ?? null,
        authorType: 'user',
        changeType: 'rollback',
        summary:
          params.summary?.trim() ||
          `Rolled back ${params.wikiOnly ? 'wiki ' : ''}to revision #${params.targetRevisionNumber}`,
        snapshotJson: buildRecipeSnapshot(updated, currentIngredients),
        wikiMarkdown: updated.wikiMarkdown,
        diffMetaJson: {
          rolledBackFrom: locked.currentRevision,
          restoredRevision: params.targetRevisionNumber,
          wikiOnly: Boolean(params.wikiOnly),
        },
      })
      .returning()

    return { recipe: updated, ingredients: currentIngredients, revision: revision! }
  })

  void syncRecipeFullToMeili(db, outcome.recipe)
  return outcome
}

/* ============================================================================
 * 4-Tier Household Hydration (Macros, Local Bindings, Cost & Variants)
 * ============================================================================ */

export interface HydratedRecipeIngredient extends RecipeIngredientRow {
  resolved: ResolvedRecipeIngredient
}

export interface RecipeVariantSummary {
  id: string
  title: string
  scope: RecipeScope
  canonicalRecipeId: string | null
  variantDiffSummary: string | null
  caloriesPerServing: number
  proteinPerServingG: number
  carbsPerServingG: number
  fatPerServingG: number
  fiberPerServingG: number
  prepMinutes: number | null
  cookMinutes: number | null
  imageUrl: string | null
}

export interface HydratedRecipe extends RecipeRow {
  ingredients: HydratedRecipeIngredient[]
  bindings: Array<
    HouseholdRecipeBindingRow & {
      product: Pick<
        typeof products.$inferSelect,
        'id' | 'name' | 'brand' | 'servingSizeText' | 'calories' | 'proteinG' | 'carbsG' | 'fatG' | 'imageUrl' | 'status'
      > | null
    }
  >
  canonicalMacrosPerServing: IngredientMacrosTotals
  localMacrosPerServing: IngredientMacrosTotals
  bindingCoverage: {
    boundCount: number
    totalNonStapleCount: number
    totalCount: number
    percent: number
    isComplete: boolean
  }
  costCoverage: {
    pricedCount: number
    totalNonStapleCount: number
    isPartial: boolean
  }
  estimatedLocalCostPerServingCents: number | null
  outOfPocketToShopCents: number | null
  pantryCoverage: {
    inPantryCount: number
    totalNonStapleCount: number
    missingKeys: string[]
  } | null
  dishFamily: {
    id: string
    name: string
    slug: string
    path: string
    depth: number
    icon: string | null
    nodeKind: 'category' | 'dish_family'
  } | null
  dishFamilyName: string | null
  dishFamilyPath: string | null
  variantCount: number
  siblings: RecipeVariantSummary[]
  cookbookIds: string[]
}

export async function hydrateRecipesForHousehold(
  db: MealPlanDb,
  recipeRows: readonly RecipeRow[],
  householdId: string,
  options?: { includeSiblings?: boolean },
): Promise<HydratedRecipe[]> {
  if (recipeRows.length === 0) return []

  const recipeIds = recipeRows.map((r) => r.id)
  const dishFamilyIds = [
    ...new Set(recipeRows.map((r) => r.dishFamilyId).filter((id): id is string => Boolean(id))),
  ]

  const [
    allIngredients,
    allBindings,
    hhRow,
    hhDefaults,
    hhApprovedStores,
    famRows,
    cbLinks,
  ] = await Promise.all([
    db
      .select()
      .from(recipeIngredients)
      .where(inArray(recipeIngredients.recipeId, recipeIds))
      .orderBy(asc(recipeIngredients.sortOrder)),
    db
      .select()
      .from(householdRecipeBindings)
      .where(
        and(
          eq(householdRecipeBindings.householdId, householdId),
          inArray(householdRecipeBindings.recipeId, recipeIds),
        ),
      ),
    db
      .select({ pantryEnabled: households.pantryEnabled })
      .from(households)
      .where(eq(households.id, householdId))
      .limit(1),
    db
      .select()
      .from(householdIngredientDefaults)
      .where(eq(householdIngredientDefaults.householdId, householdId)),
    db
      .select({ id: localStores.id, chainSlug: localStores.chainSlug })
      .from(localStores)
      .where(and(eq(localStores.householdId, householdId), eq(localStores.approved, true))),
    dishFamilyIds.length > 0
      ? db.select().from(dishFamilies).where(inArray(dishFamilies.id, dishFamilyIds))
      : Promise.resolve([]),
    db
      .select({
        recipeId: cookbookRecipes.recipeId,
        cookbookId: cookbookRecipes.cookbookId,
        cbScope: cookbooks.scope,
        cbHouseholdId: cookbooks.householdId,
      })
      .from(cookbookRecipes)
      .innerJoin(cookbooks, eq(cookbooks.id, cookbookRecipes.cookbookId))
      .where(
        and(
          inArray(cookbookRecipes.recipeId, recipeIds),
          isNull(cookbooks.archivedAt),
          or(eq(cookbooks.scope, 'global'), eq(cookbooks.householdId, householdId))!,
        ),
      ),
  ])

  const pantryEnabled = Boolean(hhRow[0]?.pantryEnabled)
  const hhPantry = pantryEnabled
    ? await db
        .select({
          id: pantryItems.id,
          productId: pantryItems.productId,
          canonicalKey: pantryItems.canonicalKey,
          name: pantryItems.name,
          percentRemaining: pantryItems.percentRemaining,
        })
        .from(pantryItems)
        .where(eq(pantryItems.householdId, householdId))
    : []

  // Collect all candidate active product IDs across all resolution tiers
  const candidateProductIds = new Set<string>()
  for (const b of allBindings) candidateProductIds.add(b.productId)
  for (const ing of allIngredients) {
    if (ing.defaultProductId) candidateProductIds.add(ing.defaultProductId)
  }
  for (const p of hhPantry) {
    if (p.productId && p.percentRemaining > 0) candidateProductIds.add(p.productId)
  }
  for (const d of hhDefaults) candidateProductIds.add(d.productId)

  const productIdList = [...candidateProductIds]
  const [activeProductRows, listingRows] =
    productIdList.length > 0
      ? await Promise.all([
          db
            .select()
            .from(products)
            .where(
              and(
                inArray(products.id, productIdList),
                eq(products.status, 'active'),
                or(isNull(products.householdId), eq(products.householdId, householdId))!,
              ),
            ),
          db
            .select()
            .from(productStoreListings)
            .where(inArray(productStoreListings.productId, productIdList)),
        ])
      : [[], []]

  const approvedStoreIdSet = new Set(hhApprovedStores.map((s) => s.id))
  const approvedChainSet = new Set(hhApprovedStores.map((s) => s.chainSlug.toLowerCase()))

  const listingsByProduct = new Map<string, typeof listingRows>()
  for (const l of listingRows) {
    // Only include household's own store listings or global chain listings matching approved stores (or all global if none approved)
    const storeMatches =
      l.storeId === null
        ? approvedChainSet.size === 0 || approvedChainSet.has(l.chainSlug.toLowerCase())
        : approvedStoreIdSet.has(l.storeId)
    if (!storeMatches) continue
    const arr = listingsByProduct.get(l.productId) ?? []
    arr.push(l)
    listingsByProduct.set(l.productId, arr)
  }

  const productRowById = new Map(activeProductRows.map((p) => [p.id, p]))
  const productsById = new Map<string, ProductNutritionSource>()
  for (const p of activeProductRows) {
    productsById.set(p.id, {
      id: p.id,
      name: p.name,
      brand: p.brand,
      status: p.status,
      servingSizeText: p.servingSizeText,
      servingWeightGrams: p.servingWeightGrams,
      servingsPerContainer: p.servingsPerContainer,
      packageWeightGrams: p.packageWeightGrams,
      calories: p.calories,
      proteinG: p.proteinG,
      carbsG: p.carbsG,
      fatG: p.fatG,
      fiberG: p.fiberG,
      sugarG: p.sugarG,
      addedSugarG: p.addedSugarG,
      saturatedFatG: p.saturatedFatG,
      sodiumMg: p.sodiumMg,
      cholesterolMg: p.cholesterolMg,
      listings: (listingsByProduct.get(p.id) ?? []).map((l) => ({
        id: l.id,
        storeId: l.storeId,
        chainSlug: l.chainSlug,
        priceCents: l.priceCents,
        salePriceCents: l.salePriceCents,
        inStock: l.inStock,
      })),
    })
  }

  // Group ingredients, bindings, dish families & cookbooks by recipe
  const ingredientsByRecipe = new Map<string, RecipeIngredientRow[]>()
  for (const ing of allIngredients) {
    const arr = ingredientsByRecipe.get(ing.recipeId) ?? []
    arr.push(ing)
    ingredientsByRecipe.set(ing.recipeId, arr)
  }

  const bindingsByRecipe = new Map<string, HouseholdRecipeBindingRow[]>()
  for (const b of allBindings) {
    const arr = bindingsByRecipe.get(b.recipeId) ?? []
    arr.push(b)
    bindingsByRecipe.set(b.recipeId, arr)
  }

  const famById = new Map(famRows.map((f) => [f.id, f]))

  const cookbookIdsByRecipe = new Map<string, string[]>()
  for (const link of cbLinks) {
    const arr = cookbookIdsByRecipe.get(link.recipeId) ?? []
    arr.push(link.cookbookId)
    cookbookIdsByRecipe.set(link.recipeId, arr)
  }

  // Batch variant / sibling lookup (accessible recipes only)
  const canonicalRoots = [
    ...new Set(
      recipeRows
        .map((r) => r.canonicalRecipeId ?? r.id)
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  const variantConds = []
  if (canonicalRoots.length > 0) {
    variantConds.push(inArray(recipes.canonicalRecipeId, canonicalRoots))
    variantConds.push(inArray(recipes.id, canonicalRoots))
  }
  if (options?.includeSiblings && dishFamilyIds.length > 0) {
    variantConds.push(inArray(recipes.dishFamilyId, dishFamilyIds))
  }

  const variantPool =
    variantConds.length > 0
      ? await db
          .select({
            id: recipes.id,
            title: recipes.title,
            scope: recipes.scope,
            dishFamilyId: recipes.dishFamilyId,
            canonicalRecipeId: recipes.canonicalRecipeId,
            variantDiffSummary: recipes.variantDiffSummary,
            caloriesPerServing: recipes.caloriesPerServing,
            proteinPerServingG: recipes.proteinPerServingG,
            carbsPerServingG: recipes.carbsPerServingG,
            fatPerServingG: recipes.fatPerServingG,
            fiberPerServingG: recipes.fiberPerServingG,
            prepMinutes: recipes.prepMinutes,
            cookMinutes: recipes.cookMinutes,
            imageUrl: recipes.imageUrl,
          })
          .from(recipes)
          .where(
            and(
              isNull(recipes.archivedAt),
              or(eq(recipes.scope, 'global'), eq(recipes.householdId, householdId))!,
              or(...variantConds)!,
            ),
          )
          .limit(300)
      : []

  return recipeRows.map((recipe) => {
    const ings = ingredientsByRecipe.get(recipe.id) ?? []
    const binds = bindingsByRecipe.get(recipe.id) ?? []

    const resolved = resolveRecipeIngredientsForHousehold({
      recipeScope: recipe.scope,
      ingredients: ings.map((i) => ({
        id: i.id,
        canonicalName: i.canonicalName,
        canonicalKey: i.canonicalKey,
        quantity: i.quantity,
        unit: i.unit,
        grams: i.grams,
        isOptional: i.isOptional,
        isStaple: i.isStaple,
        defaultProductId: recipe.scope === 'global' ? null : i.defaultProductId,
        fallbackCalories: i.fallbackCalories,
        fallbackProteinG: i.fallbackProteinG,
        fallbackCarbsG: i.fallbackCarbsG,
        fallbackFatG: i.fallbackFatG,
        fallbackFiberG: i.fallbackFiberG,
        fallbackSugarG: i.fallbackSugarG,
        fallbackAddedSugarG: i.fallbackAddedSugarG,
        fallbackSaturatedFatG: i.fallbackSaturatedFatG,
        fallbackSodiumMg: i.fallbackSodiumMg,
      })),
      productsById,
      bindings: binds,
      pantryItems: pantryEnabled ? hhPantry : undefined,
      householdDefaults: hhDefaults,
    })

    const economics = computeRecipeEconomics({
      servings: recipe.servings,
      resolvedIngredients: resolved,
      pantryEnabled,
    })

    const resolvedByIngId = new Map(resolved.map((r) => [r.ingredientId, r]))
    const hydratedIngredients: HydratedRecipeIngredient[] = ings.map((i) => ({
      ...i,
      resolved: resolvedByIngId.get(i.id)!,
    }))

    const nonStapleResolved = resolved.filter((r) => !r.isStaple && !r.isOptional)
    const boundNonStapleCount = nonStapleResolved.filter((r) => r.productId !== null).length
    const totalNonStapleCount = nonStapleResolved.length
    const anyBound = resolved.some((r) => r.productId !== null)

    const canonicalMacrosPerServing: IngredientMacrosTotals = {
      calories: Math.round(Number(recipe.caloriesPerServing ?? 0)),
      proteinG: Number(recipe.proteinPerServingG ?? 0),
      carbsG: Number(recipe.carbsPerServingG ?? 0),
      fatG: Number(recipe.fatPerServingG ?? 0),
      fiberG: Number(recipe.fiberPerServingG ?? 0),
      sugarG: Number(recipe.sugarPerServingG ?? 0),
      addedSugarG: Number(recipe.addedSugarPerServingG ?? 0),
      saturatedFatG: Number(recipe.saturatedFatPerServingG ?? 0),
      sodiumMg: Math.round(Number(recipe.sodiumPerServingMg ?? 0)),
      cholesterolMg: 0,
    }

    const localMacrosPerServing: IngredientMacrosTotals =
      anyBound || economics.perServingMacros.calories > 0
        ? economics.perServingMacros
        : canonicalMacrosPerServing

    const fam = recipe.dishFamilyId ? (famById.get(recipe.dishFamilyId) ?? null) : null
    const rootId = recipe.canonicalRecipeId ?? recipe.id

    const siblingsPool = variantPool.filter((v) => {
      if (v.id === recipe.id) return false
      if (v.canonicalRecipeId === rootId || v.id === rootId) return true
      if (options?.includeSiblings && recipe.dishFamilyId && v.dishFamilyId === recipe.dishFamilyId) {
        return true
      }
      return false
    })

    const hydratedBindings = binds.map((b) => {
      const p = productRowById.get(b.productId) ?? null
      return {
        ...b,
        product: p
          ? {
              id: p.id,
              name: p.name,
              brand: p.brand,
              servingSizeText: p.servingSizeText,
              calories: p.calories,
              proteinG: p.proteinG,
              carbsG: p.carbsG,
              fatG: p.fatG,
              imageUrl: p.imageUrl,
              status: p.status,
            }
          : null,
      }
    })

    return {
      ...recipe,
      ingredients: hydratedIngredients,
      bindings: hydratedBindings,
      canonicalMacrosPerServing,
      localMacrosPerServing,
      bindingCoverage: {
        boundCount: boundNonStapleCount,
        totalNonStapleCount,
        totalCount: resolved.length,
        percent:
          totalNonStapleCount > 0
            ? Math.round((boundNonStapleCount / totalNonStapleCount) * 100)
            : 100,
        isComplete: totalNonStapleCount > 0 && boundNonStapleCount === totalNonStapleCount,
      },
      costCoverage: economics.costCoverage,
      estimatedLocalCostPerServingCents: economics.estimatedLocalCostPerServingCents,
      estimatedCostPerServingCents:
        economics.estimatedLocalCostPerServingCents ?? recipe.estimatedCostPerServingCents ?? null,
      outOfPocketToShopCents: economics.outOfPocketToShopCents,
      pantryCoverage: economics.pantryCoverage,
      dishFamily: fam
        ? {
            id: fam.id,
            name: fam.name,
            slug: fam.slug,
            path: fam.path,
            depth: fam.depth,
            icon: fam.icon ?? null,
            nodeKind: fam.nodeKind,
          }
        : null,
      dishFamilyName: fam?.name ?? null,
      dishFamilyPath: fam?.path ?? null,
      variantCount: siblingsPool.length,
      siblings: options?.includeSiblings
        ? siblingsPool.map(({ dishFamilyId: _df, ...s }) => s)
        : [],
      cookbookIds: cookbookIdsByRecipe.get(recipe.id) ?? [],
    }
  })
}

/* ============================================================================
 * Fork Recipe to Household Cookbook
 * ============================================================================ */

export async function forkRecipeToHousehold(
  db: MealPlanDb,
  params: {
    sourceRecipeId: string
    targetHouseholdId: string
    userId: string
    targetCookbookId?: string | null
    title?: string
    sectionName?: string | null
  },
): Promise<{
  recipe: RecipeRow
  ingredients: RecipeIngredientRow[]
  cookbookId: string
  revision: RecipeRevisionRow
}> {
  const source = await assertRecipeReadable(db, params.sourceRecipeId, params.targetHouseholdId)
  const sameHousehold = source.householdId === params.targetHouseholdId

  let destCookbookId = params.targetCookbookId ?? null
  if (destCookbookId) {
    if (!isUuid(destCookbookId)) throw new ApiError(400, 'Invalid targetCookbookId')
    const [cb] = await db
      .select({ id: cookbooks.id })
      .from(cookbooks)
      .where(
        and(
          eq(cookbooks.id, destCookbookId),
          eq(cookbooks.householdId, params.targetHouseholdId),
          isNull(cookbooks.archivedAt),
        ),
      )
      .limit(1)
    if (!cb) throw new ApiError(404, 'Target cookbook not found')
  } else {
    const def = await ensureDefaultHouseholdCookbook(db, params.targetHouseholdId, params.userId)
    destCookbookId = def.id
  }

  const [srcIngs, callerBindings] = await Promise.all([
    db
      .select()
      .from(recipeIngredients)
      .where(eq(recipeIngredients.recipeId, source.id))
      .orderBy(asc(recipeIngredients.sortOrder)),
    db
      .select()
      .from(householdRecipeBindings)
      .where(
        and(
          eq(householdRecipeBindings.householdId, params.targetHouseholdId),
          eq(householdRecipeBindings.recipeId, source.id),
        ),
      ),
  ])

  const bindingBySrcIngId = new Map(callerBindings.map((b) => [b.recipeIngredientId, b]))

  const canonicalRecipeId =
    source.scope === 'global' ? source.id : (source.canonicalRecipeId ?? null)
  const title = params.title?.trim() || (sameHousehold ? `${source.title} (Copy)` : source.title)

  const outcome = await db.transaction(async (tx) => {
    const slug = await resolveUniqueRecipeSlug(tx, 'household', params.targetHouseholdId, title)
    const fp = computeRecipeFingerprint(
      srcIngs.map((i) => ({
        canonicalName: i.canonicalName,
        canonicalKey: i.canonicalKey,
        isStaple: i.isStaple,
        isOptional: i.isOptional,
      })),
    )

    const legacyIngs = srcIngs.map((i) => ({
      name: i.canonicalName,
      amount: i.amountText,
      ...(typeof i.grams === 'number' ? { grams: i.grams } : {}),
      ...(sameHousehold && i.defaultProductId ? { productId: i.defaultProductId } : {}),
    }))

    const [created] = await tx
      .insert(recipes)
      .values({
        householdId: params.targetHouseholdId,
        scope: 'household',
        slug,
        title,
        summary: source.summary ?? null,
        dishFamilyId: source.dishFamilyId ?? null,
        canonicalRecipeId,
        variantDiffSummary: source.variantDiffSummary ?? null,
        forkedFromRecipeId: source.id,
        sourceFoodLogId: null,
        originType: 'forked',
        sourceName: source.sourceName ?? null,
        sourceAuthor: source.sourceAuthor ?? null,
        sourceUrl: source.sourceUrl ?? null,
        imageUrl: source.imageUrl ?? null,
        servings: source.servings,
        prepMinutes: source.prepMinutes ?? null,
        cookMinutes: source.cookMinutes ?? null,
        effortLevel: source.effortLevel,
        equipmentTags: Array.isArray(source.equipmentTags) ? [...source.equipmentTags] : [],
        kidFriendlyScore: source.kidFriendlyScore ?? null,
        ingredientsJson: legacyIngs,
        stepsJson: Array.isArray(source.stepsJson) ? [...source.stepsJson] : [],
        memberTweaksJson: sameHousehold ? { ...(source.memberTweaksJson ?? {}) } : {},
        ingredientFingerprint: fp.ingredientFingerprint,
        anchorFingerprint: fp.anchorFingerprint,
        ingredientCoreKeys: fp.coreKeys,
        tags: Array.isArray(source.tags) ? [...source.tags] : [],
        allergens: Array.isArray(source.allergens) ? [...source.allergens] : [],
        caloriesPerServing: source.caloriesPerServing,
        proteinPerServingG: source.proteinPerServingG,
        carbsPerServingG: source.carbsPerServingG,
        fatPerServingG: source.fatPerServingG,
        fiberPerServingG: source.fiberPerServingG,
        sugarPerServingG: source.sugarPerServingG,
        addedSugarPerServingG: source.addedSugarPerServingG,
        saturatedFatPerServingG: source.saturatedFatPerServingG,
        sodiumPerServingMg: source.sodiumPerServingMg,
        totalWeightGrams: source.totalWeightGrams ?? null,
        macroSource: source.macroSource,
        estimatedCostPerServingCents: sameHousehold ? source.estimatedCostPerServingCents : null,
        wikiMarkdown: source.wikiMarkdown ?? '',
        currentRevision: 1,
        createdByUserId: params.userId,
        updatedByUserId: params.userId,
      })
      .returning()

    if (!created) throw new ApiError(500, 'Failed to fork recipe')

    const insertedIngs: RecipeIngredientRow[] = []
    for (let idx = 0; idx < srcIngs.length; idx++) {
      const srcIng = srcIngs[idx]!
      const callerBinding = bindingBySrcIngId.get(srcIng.id)
      const [newIng] = await tx
        .insert(recipeIngredients)
        .values({
          recipeId: created.id,
          sortOrder: idx,
          groupName: srcIng.groupName,
          canonicalName: srcIng.canonicalName,
          canonicalKey: srcIng.canonicalKey,
          quantity: srcIng.quantity,
          quantityMax: srcIng.quantityMax,
          unit: srcIng.unit,
          amountText: srcIng.amountText,
          packageSizeText: srcIng.packageSizeText,
          grams: srcIng.grams,
          prepNote: srcIng.prepNote,
          isOptional: srcIng.isOptional,
          isStaple: srcIng.isStaple,
          defaultProductId:
            sameHousehold ? srcIng.defaultProductId : (callerBinding?.productId ?? null),
          fallbackCalories: srcIng.fallbackCalories,
          fallbackProteinG: srcIng.fallbackProteinG,
          fallbackCarbsG: srcIng.fallbackCarbsG,
          fallbackFatG: srcIng.fallbackFatG,
          fallbackFiberG: srcIng.fallbackFiberG,
          fallbackSugarG: srcIng.fallbackSugarG,
          fallbackAddedSugarG: srcIng.fallbackAddedSugarG,
          fallbackSaturatedFatG: srcIng.fallbackSaturatedFatG,
          fallbackSodiumMg: srcIng.fallbackSodiumMg,
          fallbackSource: srcIng.fallbackSource,
        })
        .returning()

      if (newIng) {
        insertedIngs.push(newIng)
        if (callerBinding) {
          await tx
            .insert(householdRecipeBindings)
            .values({
              householdId: params.targetHouseholdId,
              recipeId: created.id,
              recipeIngredientId: newIng.id,
              productId: callerBinding.productId,
              preferredStoreId: callerBinding.preferredStoreId,
              storeListingId: callerBinding.storeListingId,
              overrideQuantity: callerBinding.overrideQuantity,
              overrideUnit: callerBinding.overrideUnit,
              overrideGrams: callerBinding.overrideGrams,
              substitutionNote: callerBinding.substitutionNote,
              bindingSource: callerBinding.bindingSource,
              confidence: callerBinding.confidence,
              lockedByUser: callerBinding.lockedByUser,
            })
            .onConflictDoNothing()
        }
      }
    }

    if (created.dishFamilyId) {
      await tx
        .insert(recipeCategoryLinks)
        .values({ recipeId: created.id, dishFamilyId: created.dishFamilyId })
        .onConflictDoNothing()
    }

    await tx
      .insert(cookbookRecipes)
      .values({
        cookbookId: destCookbookId!,
        recipeId: created.id,
        sectionName: params.sectionName ?? null,
        sortOrder: 0,
        pinned: false,
        addedByUserId: params.userId,
      })
      .onConflictDoNothing()

    const [revision] = await tx
      .insert(recipeRevisions)
      .values({
        recipeId: created.id,
        revisionNumber: 1,
        authorUserId: params.userId,
        authorType: 'user',
        changeType: 'import',
        summary: `Forked from "${source.title}"`,
        snapshotJson: buildRecipeSnapshot(created, insertedIngs),
        wikiMarkdown: created.wikiMarkdown,
      })
      .returning()

    return { recipe: created, ingredients: insertedIngs, revision: revision! }
  })

  void syncRecipeFullToMeili(db, outcome.recipe)
  return { ...outcome, cookbookId: destCookbookId! }
}

/* ============================================================================
 * 1-Click Save Food Log -> Family Recipe (Section 5.2)
 * ============================================================================ */

export interface SaveFoodLogAsRecipeInput {
  foodLogId: string
  householdId: string
  userId: string
  title?: string
  summary?: string | null
  cookbookId?: string | null
  dishFamilyId?: string | null
  servings?: number
  effortLevel?: RecipeRow['effortLevel']
  stepsJson?: string[]
  wikiMarkdown?: string
  tags?: string[]
  sectionName?: string | null
}

export async function saveFoodLogAsRecipe(
  db: MealPlanDb,
  input: SaveFoodLogAsRecipeInput,
): Promise<{
  recipe: RecipeRow
  ingredients: RecipeIngredientRow[]
  bindings: HouseholdRecipeBindingRow[]
  cookbookId: string
  revision: RecipeRevisionRow
}> {
  if (!isUuid(input.foodLogId)) {
    throw new ApiError(400, 'Invalid food log ID', { code: 'INVALID_ID' })
  }

  const [log] = await db
    .select()
    .from(foodLogs)
    .where(and(eq(foodLogs.id, input.foodLogId), eq(foodLogs.householdId, input.householdId)))
    .limit(1)

  if (!log) throw new ApiError(404, 'Food log not found', { code: 'NOT_FOUND' })

  if (input.dishFamilyId) {
    if (!isUuid(input.dishFamilyId)) throw new ApiError(400, 'Invalid dishFamilyId')
    const [fam] = await db
      .select({ id: dishFamilies.id })
      .from(dishFamilies)
      .where(eq(dishFamilies.id, input.dishFamilyId))
      .limit(1)
    if (!fam) throw new ApiError(404, 'Dish family not found')
  }

  let targetCookbookId = input.cookbookId ?? null
  if (targetCookbookId) {
    if (!isUuid(targetCookbookId)) throw new ApiError(400, 'Invalid cookbookId')
    const [cb] = await db
      .select({ id: cookbooks.id })
      .from(cookbooks)
      .where(
        and(
          eq(cookbooks.id, targetCookbookId),
          eq(cookbooks.householdId, input.householdId),
          isNull(cookbooks.archivedAt),
        ),
      )
      .limit(1)
    if (!cb) throw new ApiError(404, 'Cookbook not found')
  } else {
    const def = await ensureDefaultHouseholdCookbook(db, input.householdId, input.userId)
    targetCookbookId = def.id
  }

  const logItems = await db
    .select()
    .from(foodLogItems)
    .where(eq(foodLogItems.foodLogId, log.id))
    .orderBy(asc(foodLogItems.sortOrder))

  // Verify which referenced products are currently active & accessible to this household
  const candidateProductIds = [
    ...new Set(
      [log.productId, ...logItems.map((i) => i.productId)].filter((id): id is string =>
        Boolean(id),
      ),
    ),
  ]

  const activeProducts =
    candidateProductIds.length > 0
      ? await db
          .select({ id: products.id, name: products.name })
          .from(products)
          .where(
            and(
              inArray(products.id, candidateProductIds),
              eq(products.status, 'active'),
              or(isNull(products.householdId), eq(products.householdId, input.householdId))!,
            ),
          )
      : []
  const activeProductIds = new Set(activeProducts.map((p) => p.id))

  // Allow productId = null items cleanly via fallback* columns
  const sourceSlots: PreparedIngredientSlot[] =
    logItems.length > 0
      ? logItems.map((item, idx) => {
          const validProductId =
            item.productId && activeProductIds.has(item.productId) ? item.productId : null
          const canonicalKey =
            item.canonicalKey?.trim().toLowerCase() ||
            normalizeCanonicalIngredientKey(item.name) ||
            'ingredient'
          const amountText = [
            Number.isFinite(item.quantity) ? String(item.quantity) : '1',
            item.unit?.trim() || null,
          ]
            .filter(Boolean)
            .join(' ')

          return {
            sortOrder: idx,
            groupName: null,
            canonicalName: item.name,
            canonicalKey,
            quantity: item.quantity,
            quantityMax: null,
            unit: item.unit ?? null,
            amountText: amountText || '1',
            packageSizeText: null,
            grams: item.grams ?? null,
            prepNote: item.notes ?? null,
            isOptional: false,
            isStaple: isStapleIngredientKey(canonicalKey),
            defaultProductId: validProductId,
            fallbackCalories: safeNum(item.calories),
            fallbackProteinG: safeNum(item.proteinG),
            fallbackCarbsG: safeNum(item.carbsG),
            fallbackFatG: safeNum(item.fatG),
            fallbackFiberG: safeNum(item.fiberG),
            fallbackSugarG: safeNum(item.sugarG),
            fallbackAddedSugarG: safeNum(item.addedSugarG),
            fallbackSaturatedFatG: safeNum(item.saturatedFatG),
            fallbackSodiumMg: safeNum(item.sodiumMg),
            fallbackSource: validProductId ? 'food_log_product' : 'food_log_item',
          }
        })
      : [
          {
            sortOrder: 0,
            groupName: null,
            canonicalName: log.title,
            canonicalKey: normalizeCanonicalIngredientKey(log.title) || 'ingredient',
            quantity: log.servings || 1,
            quantityMax: null,
            unit: 'serving',
            amountText: `${log.servings || 1} serving`,
            packageSizeText: null,
            grams: log.grams ?? null,
            prepNote: null,
            isOptional: false,
            isStaple: false,
            defaultProductId:
              log.productId && activeProductIds.has(log.productId) ? log.productId : null,
            fallbackCalories: safeNum(log.calories),
            fallbackProteinG: safeNum(log.proteinG),
            fallbackCarbsG: safeNum(log.carbsG),
            fallbackFatG: safeNum(log.fatG),
            fallbackFiberG: safeNum(log.fiberG),
            fallbackSugarG: safeNum(log.sugarG),
            fallbackAddedSugarG: safeNum(log.addedSugarG),
            fallbackSaturatedFatG: safeNum(log.saturatedFatG),
            fallbackSodiumMg: safeNum(log.sodiumMg),
            fallbackSource: 'food_log_entry',
          },
        ]

  const servings =
    typeof input.servings === 'number' && Number.isFinite(input.servings) && input.servings > 0
      ? input.servings
      : log.servings > 0
        ? log.servings
        : 1

  const round1 = (v: number) => Math.round(v * 10) / 10
  const totalGrams = sourceSlots.reduce((acc, s) => acc + (s.grams ?? 0), 0)
  const hasBoundProduct = sourceSlots.some((s) => Boolean(s.defaultProductId))

  const fp = computeRecipeFingerprint(
    sourceSlots.map((s) => ({
      canonicalName: s.canonicalName,
      canonicalKey: s.canonicalKey,
      isStaple: s.isStaple,
      isOptional: s.isOptional,
    })),
  )

  const title = input.title?.trim() || log.title
  const wikiMarkdown =
    input.wikiMarkdown?.trim() ??
    `# ${title}\n\nSaved from food log on ${log.logDate}.${log.rawInputText ? `\n\n> Original capture: ${log.rawInputText}` : ''}`

  const outcome = await db.transaction(async (tx) => {
    const slug = await resolveUniqueRecipeSlug(tx, 'household', input.householdId, title)

    const [created] = await tx
      .insert(recipes)
      .values({
        householdId: input.householdId,
        scope: 'household',
        slug,
        title,
        summary: input.summary ?? null,
        dishFamilyId: input.dishFamilyId ?? null,
        sourceFoodLogId: log.id,
        originType: 'from_log',
        imageUrl: log.photoUrl ?? null,
        servings,
        effortLevel: input.effortLevel ?? 'quick_15',
        equipmentTags: [],
        ingredientsJson: buildSyncedIngredientsJson(sourceSlots, 'household'),
        stepsJson: input.stepsJson ?? ['Assemble ingredients and serve.'],
        memberTweaksJson: {},
        ingredientFingerprint: fp.ingredientFingerprint,
        anchorFingerprint: fp.anchorFingerprint,
        ingredientCoreKeys: fp.coreKeys,
        tags: input.tags ?? [],
        allergens: [],
        caloriesPerServing: Math.round(safeNum(log.calories) / servings),
        proteinPerServingG: round1(safeNum(log.proteinG) / servings),
        carbsPerServingG: round1(safeNum(log.carbsG) / servings),
        fatPerServingG: round1(safeNum(log.fatG) / servings),
        fiberPerServingG: round1(safeNum(log.fiberG) / servings),
        sugarPerServingG: round1(safeNum(log.sugarG) / servings),
        addedSugarPerServingG: round1(safeNum(log.addedSugarG) / servings),
        saturatedFatPerServingG: round1(safeNum(log.saturatedFatG) / servings),
        sodiumPerServingMg: Math.round(safeNum(log.sodiumMg) / servings),
        totalWeightGrams: totalGrams > 0 ? round1(totalGrams) : (log.grams ?? null),
        macroSource: hasBoundProduct ? 'computed_local_bindings' : 'computed_ingredients',
        wikiMarkdown,
        currentRevision: 1,
        createdByUserId: input.userId,
        updatedByUserId: input.userId,
      })
      .returning()

    if (!created) throw new ApiError(500, 'Failed to save food log as recipe')

    const insertedIngs = await tx
      .insert(recipeIngredients)
      .values(
        sourceSlots.map((s, idx) => ({
          recipeId: created.id,
          sortOrder: idx,
          groupName: s.groupName,
          canonicalName: s.canonicalName,
          canonicalKey: s.canonicalKey,
          quantity: s.quantity,
          quantityMax: s.quantityMax,
          unit: s.unit,
          amountText: s.amountText,
          packageSizeText: s.packageSizeText,
          grams: s.grams,
          prepNote: s.prepNote,
          isOptional: s.isOptional,
          isStaple: s.isStaple,
          defaultProductId: s.defaultProductId,
          fallbackCalories: s.fallbackCalories,
          fallbackProteinG: s.fallbackProteinG,
          fallbackCarbsG: s.fallbackCarbsG,
          fallbackFatG: s.fallbackFatG,
          fallbackFiberG: s.fallbackFiberG,
          fallbackSugarG: s.fallbackSugarG,
          fallbackAddedSugarG: s.fallbackAddedSugarG,
          fallbackSaturatedFatG: s.fallbackSaturatedFatG,
          fallbackSodiumMg: s.fallbackSodiumMg,
          fallbackSource: s.fallbackSource,
        })),
      )
      .returning()

    // Create household_recipe_bindings for all items with an active productId
    const bindingRowsToInsert = insertedIngs
      .filter((ing) => Boolean(ing.defaultProductId))
      .map((ing) => ({
        householdId: input.householdId,
        recipeId: created.id,
        recipeIngredientId: ing.id,
        productId: ing.defaultProductId!,
        bindingSource: 'user_selected' as const,
        lockedByUser: true,
      }))

    const insertedBindings =
      bindingRowsToInsert.length > 0
        ? await tx
            .insert(householdRecipeBindings)
            .values(bindingRowsToInsert)
            .onConflictDoNothing()
            .returning()
        : []

    if (created.dishFamilyId) {
      await tx
        .insert(recipeCategoryLinks)
        .values({ recipeId: created.id, dishFamilyId: created.dishFamilyId })
        .onConflictDoNothing()
    }

    await tx
      .insert(cookbookRecipes)
      .values({
        cookbookId: targetCookbookId!,
        recipeId: created.id,
        sectionName: input.sectionName ?? null,
        sortOrder: 0,
        pinned: false,
        addedByUserId: input.userId,
      })
      .onConflictDoNothing()

    const [revision] = await tx
      .insert(recipeRevisions)
      .values({
        recipeId: created.id,
        revisionNumber: 1,
        authorUserId: input.userId,
        authorType: 'user',
        changeType: 'create',
        summary: `Saved from food log (${log.logDate})`,
        snapshotJson: buildRecipeSnapshot(created, insertedIngs),
        wikiMarkdown: created.wikiMarkdown,
      })
      .returning()

    // Link historical food_log -> newly created recipe (does NOT mutate past macros!)
    await tx
      .update(foodLogs)
      .set({
        recipeId: created.id,
        recipeRevisionUsed: 1,
        updatedAt: new Date(),
      })
      .where(eq(foodLogs.id, log.id))

    return {
      recipe: created,
      ingredients: insertedIngs,
      bindings: insertedBindings,
      revision: revision!,
    }
  })

  void syncRecipeFullToMeili(db, outcome.recipe)
  return { ...outcome, cookbookId: targetCookbookId! }
}
