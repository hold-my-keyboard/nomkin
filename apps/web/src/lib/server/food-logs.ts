import {
  foodLogItems,
  foodLogs,
  householdIngredientDefaults,
  householdMembers,
  householdRecipeBindings,
  pantryItems,
  productStoreListings,
  products,
  recipeIngredients,
  recipes,
  type MealPlanDb,
  type ProductStatus,
  type UserMacroLocks,
} from '@meal-plan/db'
import {
  normalizeCanonicalIngredientKey,
  proteinPer100Kcal,
  recomputeFoodLogRollup,
  resolveRecipeIngredientsForHousehold,
  type FoodLogRollupResult,
  type LockableNutritionField,
  type ServingMacros,
} from '@meal-plan/domain'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { getDb } from './db'
import { ApiError, isUuid } from './http'
import { isHouseholdPantryEnabled } from './pantry'

export type FoodLogRow = typeof foodLogs.$inferSelect
export type FoodLogItemRow = typeof foodLogItems.$inferSelect
export type RecipeRow = typeof recipes.$inferSelect
type ProductRow = typeof products.$inferSelect
type ListingRow = typeof productStoreListings.$inferSelect

export interface HydratedProductPreview extends ProductRow {
  listings: ListingRow[]
  lowestPriceCents: number | null
  proteinPer100Kcal: number
}

export interface HydratedFoodLogItem extends FoodLogItemRow {
  product: HydratedProductPreview | null
}

export interface HydratedFoodLog extends FoodLogRow {
  items: HydratedFoodLogItem[]
  productStatus: ProductStatus | null
  productImageUrl: string | null
  product: HydratedProductPreview | null
}

const round1 = (v: number) => Math.round(v * 10) / 10
const round2 = (v: number) => Math.round(v * 100) / 100
const safePos = (v: number | null | undefined) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0

export const NUTRITION_LOCK_FIELDS = [
  'calories',
  'proteinG',
  'carbsG',
  'fatG',
  'fiberG',
  'sugarG',
  'addedSugarG',
  'saturatedFatG',
  'sodiumMg',
  'cholesterolMg',
  'grams',
] as const

export type NumericLockField = (typeof NUTRITION_LOCK_FIELDS)[number]

export async function resolveMemberForHousehold(
  householdId: string,
  userId: string,
  requestedMemberId?: string | null,
) {
  const db = getDb()
  const members = await db
    .select()
    .from(householdMembers)
    .where(eq(householdMembers.householdId, householdId))
    .orderBy(asc(householdMembers.createdAt))

  if (members.length === 0) {
    throw new ApiError(400, 'No family members exist in this household yet')
  }

  if (requestedMemberId) {
    if (!isUuid(requestedMemberId)) {
      throw new ApiError(400, 'Invalid memberId')
    }
    const found = members.find((m) => m.id === requestedMemberId)
    if (!found) {
      throw new ApiError(404, 'Household member not found')
    }
    return found
  }

  return members.find((m) => m.userId === userId) ?? members[0]!
}

function lowestPriceFromListings(listings: readonly ListingRow[]): number | null {
  let best: number | null = null
  for (const l of listings) {
    const p =
      typeof l.salePriceCents === 'number' && l.salePriceCents > 0
        ? l.salePriceCents
        : typeof l.priceCents === 'number' && l.priceCents > 0
          ? l.priceCents
          : null
    if (p !== null && (best === null || p < best)) best = p
  }
  return best
}

/**
 * Batched hydration for `food_logs`: attaches sorted `food_log_items`, compact `product`
 * previews (thumb, brand, price, listings), and parent `productStatus` (so legacy quarantined
 * products render transparently in history).
 */
export async function hydrateFoodLogsWithItems(
  db: MealPlanDb,
  logRows: readonly FoodLogRow[],
): Promise<HydratedFoodLog[]> {
  if (logRows.length === 0) return []
  const logIds = logRows.map((l) => l.id)

  const itemRows = await db
    .select()
    .from(foodLogItems)
    .where(inArray(foodLogItems.foodLogId, logIds))
    .orderBy(asc(foodLogItems.sortOrder), asc(foodLogItems.createdAt))

  const productIds = new Set<string>()
  for (const l of logRows) {
    if (l.productId) productIds.add(l.productId)
  }
  for (const it of itemRows) {
    if (it.productId) productIds.add(it.productId)
  }

  const productPreviewById = new Map<string, HydratedProductPreview>()
  if (productIds.size > 0) {
    const ids = [...productIds]
    const [prodRows, listingRows] = await Promise.all([
      db.select().from(products).where(inArray(products.id, ids)),
      db.select().from(productStoreListings).where(inArray(productStoreListings.productId, ids)),
    ])
    const listingsByProd = new Map<string, ListingRow[]>()
    for (const l of listingRows) {
      const arr = listingsByProd.get(l.productId) ?? []
      arr.push(l)
      listingsByProd.set(l.productId, arr)
    }
    for (const p of prodRows) {
      const listings = listingsByProd.get(p.id) ?? []
      productPreviewById.set(p.id, {
        ...p,
        listings,
        lowestPriceCents: lowestPriceFromListings(listings),
        proteinPer100Kcal: proteinPer100Kcal({ calories: p.calories, proteinG: p.proteinG }),
      })
    }
  }

  const itemsByLogId = new Map<string, HydratedFoodLogItem[]>()
  for (const it of itemRows) {
    const list = itemsByLogId.get(it.foodLogId) ?? []
    list.push({
      ...it,
      product: it.productId ? (productPreviewById.get(it.productId) ?? null) : null,
    })
    itemsByLogId.set(it.foodLogId, list)
  }

  return logRows.map((log) => {
    const parentProd = log.productId ? (productPreviewById.get(log.productId) ?? null) : null
    return {
      ...log,
      items: itemsByLogId.get(log.id) ?? [],
      productStatus: parentProd?.status ?? null,
      productImageUrl: parentProd?.imageUrl ?? null,
      product: parentProd,
    }
  })
}

export async function hydrateSingleFoodLog(
  db: MealPlanDb,
  logRow: FoodLogRow,
): Promise<HydratedFoodLog> {
  const [hydrated] = await hydrateFoodLogsWithItems(db, [logRow])
  return hydrated!
}

/**
 * Instantiates scaled `food_log_items` from a saved Recipe (`global` or `household`)
 * using the 4-tier household binding resolver (`resolveRecipeIngredientsForHousehold`),
 * storing exact consumed amounts scaled by `servings / recipe.servings`.
 */
export async function instantiateRecipeFoodLogItems(
  db: MealPlanDb,
  params: {
    recipe: RecipeRow
    householdId: string
    servings: number
  },
): Promise<{
  itemsToInsert: Array<Omit<typeof foodLogItems.$inferInsert, 'foodLogId'>>
  rollup: FoodLogRollupResult
}> {
  const { recipe, householdId, servings } = params
  const baseServings = recipe.servings > 0 && Number.isFinite(recipe.servings) ? recipe.servings : 1
  const scaleRatio = servings / baseServings

  const ingRows = await db
    .select()
    .from(recipeIngredients)
    .where(eq(recipeIngredients.recipeId, recipe.id))
    .orderBy(asc(recipeIngredients.sortOrder))

  if (ingRows.length > 0) {
    const pantryEnabled = await isHouseholdPantryEnabled(db, householdId)
    const [bindings, pantry, defs] = await Promise.all([
      db
        .select()
        .from(householdRecipeBindings)
        .where(
          and(
            eq(householdRecipeBindings.householdId, householdId),
            eq(householdRecipeBindings.recipeId, recipe.id),
          ),
        ),
      pantryEnabled
        ? db.select().from(pantryItems).where(eq(pantryItems.householdId, householdId))
        : Promise.resolve([]),
      db
        .select()
        .from(householdIngredientDefaults)
        .where(eq(householdIngredientDefaults.householdId, householdId)),
    ])

    const prodIds = new Set<string>()
    for (const b of bindings) prodIds.add(b.productId)
    for (const i of ingRows) if (i.defaultProductId) prodIds.add(i.defaultProductId)
    for (const p of pantry) if (p.productId && p.percentRemaining > 0) prodIds.add(p.productId)
    for (const d of defs) prodIds.add(d.productId)

    const prodRows = prodIds.size
      ? await db
          .select()
          .from(products)
          .where(and(inArray(products.id, [...prodIds]), eq(products.status, 'active')))
      : []

    const productsById = new Map(
      prodRows.map((p) => [
        p.id,
        {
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
        },
      ]),
    )

    const resolved = resolveRecipeIngredientsForHousehold({
      recipeScope: recipe.scope,
      ingredients: ingRows,
      productsById,
      bindings,
      pantryItems: pantryEnabled ? pantry : undefined,
      householdDefaults: defs,
    })

    const itemsToInsert: Array<Omit<typeof foodLogItems.$inferInsert, 'foodLogId'>> = resolved.map((ri, idx) => {
      const scaledQty = Math.max(0.01, round2(ri.usedQuantity * scaleRatio))
      const scaledServings = Math.max(0.01, round2(ri.usedServings * scaleRatio))
      const scaledGrams = ri.usedGrams !== null ? round1(ri.usedGrams * scaleRatio) : null
      return {
        sortOrder: idx,
        productId: ri.productId,
        recipeIngredientId: ri.ingredientId,
        name: ri.productName
          ? ri.productBrand
            ? `${ri.productBrand} ${ri.productName}`
            : ri.productName
          : ri.canonicalName,
        canonicalKey: ri.canonicalKey,
        rawText: `${scaledQty} ${ri.usedUnit ?? ''} ${ri.canonicalName}`.trim(),
        quantity: scaledQty,
        unit: ri.usedUnit ?? 'serving',
        servings: scaledServings,
        grams: scaledGrams,
        calories: Math.round(ri.macros.calories * scaleRatio),
        proteinG: round1(ri.macros.proteinG * scaleRatio),
        carbsG: round1(ri.macros.carbsG * scaleRatio),
        fatG: round1(ri.macros.fatG * scaleRatio),
        fiberG: round1(ri.macros.fiberG * scaleRatio),
        sugarG: round1(ri.macros.sugarG * scaleRatio),
        addedSugarG: round1(ri.macros.addedSugarG * scaleRatio),
        saturatedFatG: round1(ri.macros.saturatedFatG * scaleRatio),
        sodiumMg: Math.round(ri.macros.sodiumMg * scaleRatio),
        cholesterolMg: Math.round(ri.macros.cholesterolMg * scaleRatio),
        enrichmentStatus: ri.productId ? 'verified' : 'estimated',
        matchConfidence:
          ri.resolutionTier === 'explicit_binding'
            ? 'exact'
            : ri.productId
              ? 'high'
              : 'medium',
        isAmbiguous: false,
        userLocksJson: {},
        notes: `Instantiated from recipe (${ri.resolutionTier})`,
      }
    })

    // If all ingredient macros summed to 0 (e.g. unpopulated fallbacks on legacy recipe), scale from recipe per-serving macros
    const rawSumCal = itemsToInsert.reduce((s, it) => s + (it.calories ?? 0), 0)
    if (rawSumCal === 0 && recipe.caloriesPerServing > 0) {
      const targetCal = Math.round(recipe.caloriesPerServing * servings)
      const rollup = recomputeFoodLogRollup({ servings, userLocksJson: {} }, [])
      rollup.effectiveMacros = {
        calories: targetCal,
        proteinG: round1(recipe.proteinPerServingG * servings),
        carbsG: round1(recipe.carbsPerServingG * servings),
        fatG: round1(recipe.fatPerServingG * servings),
        fiberG: round1(recipe.fiberPerServingG * servings),
        sugarG: round1((recipe.sugarPerServingG ?? 0) * servings),
        addedSugarG: round1((recipe.addedSugarPerServingG ?? 0) * servings),
        saturatedFatG: round1((recipe.saturatedFatPerServingG ?? 0) * servings),
        sodiumMg: Math.round((recipe.sodiumPerServingMg ?? 0) * servings),
        cholesterolMg: 0,
        grams: recipe.totalWeightGrams ? round1(recipe.totalWeightGrams * scaleRatio) : null,
      }
      return { itemsToInsert, rollup }
    }

    const rollup = recomputeFoodLogRollup(
      { servings, userLocksJson: {} },
      itemsToInsert.map((it) => ({
        quantity: it.quantity ?? 1,
        unit: it.unit,
        servings: it.servings ?? 1,
        grams: it.grams ?? null,
        calories: it.calories ?? 0,
        proteinG: it.proteinG ?? 0,
        carbsG: it.carbsG ?? 0,
        fatG: it.fatG ?? 0,
        fiberG: it.fiberG ?? 0,
        sugarG: it.sugarG ?? 0,
        addedSugarG: it.addedSugarG ?? 0,
        saturatedFatG: it.saturatedFatG ?? 0,
        sodiumMg: it.sodiumMg ?? 0,
        cholesterolMg: it.cholesterolMg ?? 0,
        isAmbiguous: Boolean(it.isAmbiguous),
        userLocksJson: it.userLocksJson,
      })),
    )
    return { itemsToInsert, rollup }
  }

  // Fallback for legacy recipes without normalized `recipe_ingredients` rows
  const effectiveMacros = {
    calories: Math.round(safePos(recipe.caloriesPerServing) * servings),
    proteinG: round1(safePos(recipe.proteinPerServingG) * servings),
    carbsG: round1(safePos(recipe.carbsPerServingG) * servings),
    fatG: round1(safePos(recipe.fatPerServingG) * servings),
    fiberG: round1(safePos(recipe.fiberPerServingG) * servings),
    sugarG: round1(safePos(recipe.sugarPerServingG) * servings),
    addedSugarG: round1(safePos(recipe.addedSugarPerServingG) * servings),
    saturatedFatG: round1(safePos(recipe.saturatedFatPerServingG) * servings),
    sodiumMg: Math.round(safePos(recipe.sodiumPerServingMg) * servings),
    cholesterolMg: 0,
    grams: recipe.totalWeightGrams ? round1(recipe.totalWeightGrams * scaleRatio) : null,
  }
  return {
    itemsToInsert: [],
    rollup: {
      effectiveMacros,
      computedMacros: { ...effectiveMacros, itemCount: 0, hasAmbiguousItems: false },
      hasAmbiguousItems: false,
      lockedFieldsRespected: [],
    },
  }
}

/**
 * CRITICAL P0 FIX (Section 5.2 / Defect #11):
 * When adding a new component to an existing standalone `product` (or `quick_manual`) food log
 * that currently has 0 `food_log_items`, FIRST materialize the existing log as `food_log_items`
 * row #0 (migrating its productId, macros, official label notice, and structured locks; clearing
 * `food_logs.productId` and `food_logs.userLocksJson`), and promote `entryKind = 'meal'`.
 */
export async function materializeStandaloneLogAsItemZero(
  tx: Parameters<Parameters<MealPlanDb['transaction']>[0]>[0],
  existingLog: FoodLogRow,
): Promise<{ materialized: boolean; existingItemCount: number }> {
  const existingItems = await tx
    .select({ id: foodLogItems.id })
    .from(foodLogItems)
    .where(eq(foodLogItems.foodLogId, existingLog.id))

  if (existingItems.length > 0) {
    return { materialized: false, existingItemCount: existingItems.length }
  }

  const hasExistingContent =
    existingLog.entryKind === 'product' ||
    existingLog.productId !== null ||
    existingLog.calories > 0 ||
    existingLog.proteinG > 0 ||
    existingLog.carbsG > 0 ||
    existingLog.fatG > 0

  if (!hasExistingContent) {
    await tx
      .update(foodLogs)
      .set({ entryKind: 'meal', productId: null, updatedAt: new Date() })
      .where(eq(foodLogs.id, existingLog.id))
    return { materialized: false, existingItemCount: 0 }
  }

  const now = new Date()
  await tx.insert(foodLogItems).values({
    foodLogId: existingLog.id,
    sortOrder: 0,
    productId: existingLog.productId,
    name: existingLog.title,
    canonicalKey: normalizeCanonicalIngredientKey(existingLog.title) || null,
    rawText: existingLog.rawInputText ?? existingLog.title,
    quantity: existingLog.servings > 0 ? round2(existingLog.servings) : 1,
    unit: 'serving',
    servings: existingLog.servings > 0 ? round2(existingLog.servings) : 1,
    grams: existingLog.grams,
    calories: Math.round(safePos(existingLog.calories)),
    proteinG: round1(safePos(existingLog.proteinG)),
    carbsG: round1(safePos(existingLog.carbsG)),
    fatG: round1(safePos(existingLog.fatG)),
    fiberG: round1(safePos(existingLog.fiberG)),
    sugarG: round1(safePos(existingLog.sugarG)),
    addedSugarG: round1(safePos(existingLog.addedSugarG)),
    saturatedFatG: round1(safePos(existingLog.saturatedFatG)),
    sodiumMg: Math.round(safePos(existingLog.sodiumMg)),
    cholesterolMg: Math.round(safePos(existingLog.cholesterolMg)),
    enrichmentStatus: existingLog.enrichmentStatus,
    matchConfidence: existingLog.productId ? 'high' : 'medium',
    isAmbiguous: Boolean(existingLog.hasAmbiguousItems),
    officialLabelMacrosJson: existingLog.officialLabelMacrosJson,
    userLocksJson: existingLog.userLocksJson ?? {},
    notes: existingLog.enrichmentNotes,
    createdAt: now,
    updatedAt: now,
  })

  await tx
    .update(foodLogs)
    .set({
      entryKind: 'meal',
      productId: null,
      userLocksJson: {},
      officialLabelMacrosJson: null,
      servings: 1,
      updatedAt: now,
    })
    .where(eq(foodLogs.id, existingLog.id))

  return { materialized: true, existingItemCount: 1 }
}

/**
 * Recomputes parent `food_logs` macros from its `food_log_items` inside a transaction
 * while respecting any explicit parent-level `userLocksJson`.
 */
export async function recomputeAndPersistLogRollup(
  tx: Parameters<Parameters<MealPlanDb['transaction']>[0]>[0],
  foodLogId: string,
): Promise<{ log: FoodLogRow; items: FoodLogItemRow[]; rollup: FoodLogRollupResult }> {
  const [parent] = await tx
    .select()
    .from(foodLogs)
    .where(eq(foodLogs.id, foodLogId))
    .limit(1)
  if (!parent) throw new ApiError(404, 'Food log entry not found')

  const items = await tx
    .select()
    .from(foodLogItems)
    .where(eq(foodLogItems.foodLogId, foodLogId))
    .orderBy(asc(foodLogItems.sortOrder), asc(foodLogItems.createdAt))

  const rollup = recomputeFoodLogRollup(
    { servings: parent.servings, userLocksJson: parent.userLocksJson ?? {} },
    items,
  )

  const [updated] = await tx
    .update(foodLogs)
    .set({
      calories: rollup.effectiveMacros.calories,
      proteinG: rollup.effectiveMacros.proteinG,
      carbsG: rollup.effectiveMacros.carbsG,
      fatG: rollup.effectiveMacros.fatG,
      fiberG: rollup.effectiveMacros.fiberG,
      sugarG: rollup.effectiveMacros.sugarG,
      addedSugarG: rollup.effectiveMacros.addedSugarG,
      saturatedFatG: rollup.effectiveMacros.saturatedFatG,
      sodiumMg: rollup.effectiveMacros.sodiumMg,
      cholesterolMg: rollup.effectiveMacros.cholesterolMg,
      grams: rollup.effectiveMacros.grams,
      computedMacrosJson: rollup.computedMacros,
      hasAmbiguousItems: rollup.hasAmbiguousItems,
      updatedAt: new Date(),
    })
    .where(eq(foodLogs.id, foodLogId))
    .returning()

  return { log: updated!, items, rollup }
}

/**
 * Dirty-only lock update helper (Section 1 Invariant #3 & Section 5.2):
 * Only adds locks for fields explicitly named in `lockFields` OR genuinely modified
 * compared to the existing row values (never locking macros when only title/mealSlot/notes changed!).
 */
export function computeDirtyUpdatedLocks(params: {
  existingLocks: UserMacroLocks | null | undefined
  existingValues: Partial<Record<NumericLockField, number | null | undefined>>
  incomingPatch: Partial<Record<NumericLockField, number | null | undefined>>
  unitCount: number
  lockFields?: readonly LockableNutritionField[]
  lockMode?: 'total' | 'per_unit'
  unlockFields?: readonly LockableNutritionField[]
  clearLocks?: boolean
  skipImplicitLocks?: boolean
  nowIso?: string
}): UserMacroLocks {
  const nowIso = params.nowIso ?? new Date().toISOString()
  const next: UserMacroLocks = params.clearLocks ? {} : { ...(params.existingLocks ?? {}) }

  if (params.unlockFields?.length) {
    for (const f of params.unlockFields) {
      delete next[f]
    }
  }

  const explicitSet = new Set<LockableNutritionField>(params.lockFields ?? [])
  const unlockedSet = new Set<LockableNutritionField>(params.unlockFields ?? [])
  const mode = params.lockMode ?? 'total'
  const denom = params.unitCount > 0 && Number.isFinite(params.unitCount) ? params.unitCount : 1

  for (const field of NUTRITION_LOCK_FIELDS) {
    if (unlockedSet.has(field)) continue
    const incomingVal = params.incomingPatch[field]
    if (incomingVal === undefined || incomingVal === null || !Number.isFinite(incomingVal)) continue

    const oldVal = params.existingValues[field]
    const genuinelyChanged =
      oldVal === undefined || oldVal === null || !Number.isFinite(oldVal)
        ? true
        : Math.abs(incomingVal - oldVal) > 0.05

    if (explicitSet.has(field) || (!params.skipImplicitLocks && genuinelyChanged)) {
      next[field] = {
        mode,
        value: mode === 'per_unit' ? round2(incomingVal / denom) : incomingVal,
        source: 'manual_edit',
        lockedAt: nowIso,
      }
    }
  }

  return next
}

/**
 * Applies structured locks (`per_unit` scaled by `unitCount`, `total` held fixed) onto a
 * rescaled macro bundle for standalone entries.
 */
export function applyLocksToStandaloneMacros(
  scaled: ServingMacros,
  locks: UserMacroLocks | null | undefined,
  unitCount: number,
): ServingMacros {
  if (!locks || Object.keys(locks).length === 0) return scaled
  const units = unitCount > 0 && Number.isFinite(unitCount) ? unitCount : 1
  const resolve = (field: NumericLockField, fallback: number, roundFn: (n: number) => number): number => {
    const lock = locks[field]
    if (!lock || typeof lock.value !== 'number' || !Number.isFinite(lock.value) || lock.value < 0) {
      return fallback
    }
    return roundFn(lock.mode === 'per_unit' ? lock.value * units : lock.value)
  }

  const gramsLock = locks.grams
  const nextGrams =
    gramsLock && typeof gramsLock.value === 'number' && Number.isFinite(gramsLock.value) && gramsLock.value >= 0
      ? round1(gramsLock.mode === 'per_unit' ? gramsLock.value * units : gramsLock.value)
      : scaled.grams

  return {
    calories: resolve('calories', scaled.calories, Math.round),
    proteinG: resolve('proteinG', scaled.proteinG, round1),
    carbsG: resolve('carbsG', scaled.carbsG, round1),
    fatG: resolve('fatG', scaled.fatG, round1),
    fiberG: resolve('fiberG', scaled.fiberG, round1),
    sugarG: resolve('sugarG', scaled.sugarG ?? 0, round1),
    addedSugarG: resolve('addedSugarG', scaled.addedSugarG, round1),
    saturatedFatG: resolve('saturatedFatG', scaled.saturatedFatG ?? 0, round1),
    sodiumMg: resolve('sodiumMg', scaled.sodiumMg, Math.round),
    cholesterolMg: resolve('cholesterolMg', scaled.cholesterolMg ?? 0, Math.round),
    grams: nextGrams,
  }
}
