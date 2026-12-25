import {
  cookbookRecipes,
  cookbookShares,
  households,
  localStores,
  mealPlanEntries,
  mealPlanItems,
  mealPlanNeedStates,
  pantryItems,
  productStoreListings,
  products,
  recipes,
  shoppingListItems,
  shoppingLists,
  type MealPlanDb,
  type MealPlanNeedStatus,
} from '@meal-plan/db'
import {
  aggregateMealPlanNeeds,
  buildPantryStockIndex,
  getLocalMondayDateKey,
  matchPantryItemForNeed,
  resolveEffectiveNeedStatus,
  type AggregatedMealPlanNeed,
  type MealPlanNeedInput,
} from '@meal-plan/domain'
import { and, asc, eq, gt, gte, inArray, isNull, lte, ne, or } from 'drizzle-orm'
import { hydrateRecipesForHousehold } from './cookbook-recipes'

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function getCurrentMondayIso(now = new Date(), timeZone?: string | null): string {
  return getLocalMondayDateKey(now, timeZone)
}

export function toUtcMondayIso(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number]
  const dt = new Date(Date.UTC(y, m - 1, d))
  const day = dt.getUTCDay()
  const diff = day === 0 ? -6 : 1 - day
  dt.setUTCDate(dt.getUTCDate() + diff)
  return dt.toISOString().slice(0, 10)
}

export function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

export interface HydratedMealPlanNeed extends AggregatedMealPlanNeed {
  status: MealPlanNeedStatus
  adjustedQuantity: number | null
  adjustedUnit: string | null
  effectiveQuantity: number
  effectiveUnit: string | null
  notes: string | null
  onShoppingList: boolean
  shoppingListIds: string[]
  inPantry: boolean
  pantryItemId: string | null
  pantryItemName: string | null
  pantryPercentRemaining: number | null
  pantryQuantityText: string | null
}

export interface MealPlanNeedsSummary {
  totalCount: number
  neededCount: number
  haveItCount: number
  pantryCoveredCount: number
  onListCount: number
  unsentNeededCount: number
  estimatedTotalCents: number | null
}

export interface MealPlanNeedsResult {
  weekStart: string
  weekEnd: string
  needs: HydratedMealPlanNeed[]
  summary: MealPlanNeedsSummary
}

export async function loadAccessibleRecipesByIds(
  db: MealPlanDb,
  householdId: string,
  recipeIds: readonly string[],
): Promise<Map<string, typeof recipes.$inferSelect>> {
  const recipeMap = new Map<string, typeof recipes.$inferSelect>()
  if (recipeIds.length === 0) return recipeMap

  const now = new Date()
  const activeTimeCond = or(isNull(cookbookShares.expiresAt), gt(cookbookShares.expiresAt, now))!

  const [directAccessible, directShared, cookbookShared] = await Promise.all([
    db
      .select()
      .from(recipes)
      .where(
        and(
          inArray(recipes.id, [...recipeIds]),
          isNull(recipes.archivedAt),
          or(eq(recipes.scope, 'global'), eq(recipes.householdId, householdId))!,
        ),
      ),
    db
      .select({ recipeId: cookbookShares.recipeId })
      .from(cookbookShares)
      .where(
        and(
          eq(cookbookShares.shareKind, 'household'),
          eq(cookbookShares.targetHouseholdId, householdId),
          inArray(cookbookShares.recipeId, [...recipeIds]),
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
          inArray(cookbookRecipes.recipeId, [...recipeIds]),
          isNull(cookbookShares.revokedAt),
          activeTimeCond,
        ),
      ),
  ])

  for (const r of directAccessible) recipeMap.set(r.id, r)

  const sharedOnlyIds = [
    ...new Set([
      ...directShared.map((s) => s.recipeId).filter((id): id is string => Boolean(id)),
      ...cookbookShared.map((s) => s.recipeId),
    ]),
  ].filter((id) => !recipeMap.has(id))

  if (sharedOnlyIds.length > 0) {
    const sharedRows = await db
      .select()
      .from(recipes)
      .where(and(inArray(recipes.id, sharedOnlyIds), isNull(recipes.archivedAt)))
    for (const r of sharedRows) recipeMap.set(r.id, r)
  }

  return recipeMap
}

function selectBestListingForProduct(
  listings: ReadonlyArray<typeof productStoreListings.$inferSelect>,
  approvedStoreIds: ReadonlySet<string>,
  approvedChains: ReadonlySet<string>,
): { priceCents: number | null; preferredStoreId: string | null } {
  const validPrice = (l: typeof productStoreListings.$inferSelect): number | null => {
    if (typeof l.salePriceCents === 'number' && Number.isFinite(l.salePriceCents) && l.salePriceCents > 0) {
      return l.salePriceCents
    }
    if (typeof l.priceCents === 'number' && Number.isFinite(l.priceCents) && l.priceCents > 0) {
      return l.priceCents
    }
    return null
  }

  let bestPrice: number | null = null
  let bestStoreId: string | null = null

  for (const l of listings) {
    const matchesStore =
      l.storeId === null
        ? approvedChains.size === 0 || approvedChains.has(l.chainSlug.toLowerCase())
        : approvedStoreIds.has(l.storeId)
    if (!matchesStore) continue

    const p = validPrice(l)
    if (p !== null && (bestPrice === null || p < bestPrice)) {
      bestPrice = p
      bestStoreId = l.storeId ?? bestStoreId
    }
  }

  return { priceCents: bestPrice, preferredStoreId: bestStoreId }
}

export async function computeMealPlanNeeds(
  db: MealPlanDb,
  householdId: string,
  weekStart: string,
  weekEnd: string,
): Promise<MealPlanNeedsResult> {
  const mondayStart = toUtcMondayIso(weekStart)
  const mondayEnd = toUtcMondayIso(weekEnd)
  const stateKeys = [...new Set([weekStart, mondayStart])]

  const [entries, needStateRows, activeLists, approvedStores, hhRow] = await Promise.all([
    db
      .select()
      .from(mealPlanEntries)
      .where(
        and(
          eq(mealPlanEntries.householdId, householdId),
          gte(mealPlanEntries.planDate, weekStart),
          lte(mealPlanEntries.planDate, weekEnd),
        ),
      )
      .orderBy(asc(mealPlanEntries.planDate), asc(mealPlanEntries.createdAt)),
    db
      .select()
      .from(mealPlanNeedStates)
      .where(
        and(
          eq(mealPlanNeedStates.householdId, householdId),
          inArray(mealPlanNeedStates.weekStartDate, stateKeys),
        ),
      ),
    db
      .select()
      .from(shoppingLists)
      .where(and(eq(shoppingLists.householdId, householdId), ne(shoppingLists.status, 'completed'))),
    db
      .select({ id: localStores.id, chainSlug: localStores.chainSlug })
      .from(localStores)
      .where(and(eq(localStores.householdId, householdId), eq(localStores.approved, true))),
    db
      .select({ pantryEnabled: households.pantryEnabled })
      .from(households)
      .where(eq(households.id, householdId))
      .limit(1),
  ])

  const pantryEnabled = Boolean(hhRow[0]?.pantryEnabled)
  const hhPantryRows = pantryEnabled
    ? await db
        .select({
          id: pantryItems.id,
          productId: pantryItems.productId,
          canonicalKey: pantryItems.canonicalKey,
          name: pantryItems.name,
          quantityText: pantryItems.quantityText,
          percentRemaining: pantryItems.percentRemaining,
        })
        .from(pantryItems)
        .where(eq(pantryItems.householdId, householdId))
    : []
  const pantryIndex = buildPantryStockIndex(hhPantryRows)

  const entryIds = entries.map((e) => e.id)
  const standaloneItemCond = and(
    isNull(mealPlanItems.mealPlanEntryId),
    gte(mealPlanItems.weekStartDate, mondayStart),
    lte(mealPlanItems.weekStartDate, mondayEnd),
  )!

  const [planItems, activeListItems] = await Promise.all([
    db
      .select()
      .from(mealPlanItems)
      .where(
        and(
          eq(mealPlanItems.householdId, householdId),
          entryIds.length > 0
            ? or(inArray(mealPlanItems.mealPlanEntryId, entryIds), standaloneItemCond)!
            : standaloneItemCond,
        ),
      )
      .orderBy(asc(mealPlanItems.createdAt)),
    activeLists.length > 0
      ? db
          .select()
          .from(shoppingListItems)
          .where(inArray(shoppingListItems.listId, activeLists.map((l) => l.id)))
      : Promise.resolve([]),
  ])

  const recipeIds = [...new Set(entries.map((e) => e.recipeId).filter((id): id is string => Boolean(id)))]
  const recipeMap = await loadAccessibleRecipesByIds(db, householdId, recipeIds)
  const hydratedRecipes = await hydrateRecipesForHousehold(db, [...recipeMap.values()], householdId)
  const hydratedRecipeById = new Map(hydratedRecipes.map((r) => [r.id, r]))

  // Collect all productIds across hydrated recipe ingredients and custom meal_plan_items
  const allProductIds = new Set<string>()
  for (const hr of hydratedRecipes) {
    for (const ing of hr.ingredients) {
      if (ing.resolved.productId) allProductIds.add(ing.resolved.productId)
    }
  }
  for (const item of planItems) {
    if (item.productId) allProductIds.add(item.productId)
  }

  const productIdList = [...allProductIds]
  const [productRows, listingRows] =
    productIdList.length > 0
      ? await Promise.all([
          db
            .select({
              id: products.id,
              name: products.name,
              brand: products.brand,
              category: products.category,
            })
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

  const productMetaById = new Map(productRows.map((p) => [p.id, p]))
  const listingsByProductId = new Map<string, Array<typeof productStoreListings.$inferSelect>>()
  for (const l of listingRows) {
    const arr = listingsByProductId.get(l.productId) ?? []
    arr.push(l)
    listingsByProductId.set(l.productId, arr)
  }
  const approvedStoreIdSet = new Set(approvedStores.map((s) => s.id))
  const approvedChainSet = new Set(approvedStores.map((s) => s.chainSlug.toLowerCase()))

  const itemsByEntryId = new Map<string, Array<typeof mealPlanItems.$inferSelect>>()
  const standaloneItems: Array<typeof mealPlanItems.$inferSelect> = []
  for (const item of planItems) {
    if (item.mealPlanEntryId) {
      const arr = itemsByEntryId.get(item.mealPlanEntryId) ?? []
      arr.push(item)
      itemsByEntryId.set(item.mealPlanEntryId, arr)
    } else {
      standaloneItems.push(item)
    }
  }

  const needInputs: MealPlanNeedInput[] = []

  for (const entry of entries) {
    const recipe = entry.recipeId ? hydratedRecipeById.get(entry.recipeId) : undefined
    if (recipe) {
      const baseServings =
        typeof recipe.servings === 'number' && Number.isFinite(recipe.servings) && recipe.servings > 0
          ? recipe.servings
          : 1
      const effectiveServings =
        typeof entry.servings === 'number' && Number.isFinite(entry.servings) && entry.servings > 0
          ? entry.servings
          : baseServings
      const scale = effectiveServings / baseServings

      for (const ing of recipe.ingredients) {
        const displayName = ing.resolved.productName
          ? ing.resolved.productBrand
            ? `${ing.resolved.productBrand} ${ing.resolved.productName}`
            : ing.resolved.productName
          : ing.canonicalName
        const prodMeta = ing.resolved.productId ? productMetaById.get(ing.resolved.productId) : undefined

        needInputs.push({
          name: displayName,
          canonicalKey: ing.resolved.canonicalKey,
          quantity: Math.max(0.01, ing.resolved.usedQuantity * scale),
          unit: ing.resolved.usedUnit,
          category: ing.groupName ?? null,
          productCategory: prodMeta?.category ?? null,
          isStaple: ing.resolved.isStaple,
          isOptional: ing.resolved.isOptional,
          productId: ing.resolved.productId,
          preferredStoreId: ing.resolved.preferredStoreId,
          estimatedPriceCents: ing.resolved.packagePriceCents,
          entryId: entry.id,
          mealTitle: entry.title,
          planDate: entry.planDate,
          mealSlot: entry.mealSlot,
        })
      }
    }

    const linkedCustomItems = itemsByEntryId.get(entry.id) ?? []
    for (const item of linkedCustomItems) {
      const prodMeta = item.productId ? productMetaById.get(item.productId) : undefined
      const listingInfo = prodMeta
        ? selectBestListingForProduct(
            listingsByProductId.get(prodMeta.id) ?? [],
            approvedStoreIdSet,
            approvedChainSet,
          )
        : { priceCents: null, preferredStoreId: null }

      needInputs.push({
        name: item.name,
        canonicalKey: item.canonicalKey,
        quantity: item.quantity,
        unit: item.unit,
        category: item.category,
        productCategory: prodMeta?.category ?? null,
        productId: prodMeta?.id ?? null,
        preferredStoreId: listingInfo.preferredStoreId,
        estimatedPriceCents: listingInfo.priceCents,
        entryId: entry.id,
        mealTitle: entry.title,
        planDate: entry.planDate,
        mealSlot: entry.mealSlot,
        customItemId: item.id,
      })
    }
  }

  for (const item of standaloneItems) {
    const prodMeta = item.productId ? productMetaById.get(item.productId) : undefined
    const listingInfo = prodMeta
      ? selectBestListingForProduct(
          listingsByProductId.get(prodMeta.id) ?? [],
          approvedStoreIdSet,
          approvedChainSet,
        )
      : { priceCents: null, preferredStoreId: null }

    needInputs.push({
      name: item.name,
      canonicalKey: item.canonicalKey,
      quantity: item.quantity,
      unit: item.unit,
      category: item.category,
      productCategory: prodMeta?.category ?? null,
      productId: prodMeta?.id ?? null,
      preferredStoreId: listingInfo.preferredStoreId,
      estimatedPriceCents: listingInfo.priceCents,
      entryId: null,
      mealTitle: 'Week extra',
      planDate: item.weekStartDate,
      mealSlot: null,
      customItemId: item.id,
    })
  }

  const aggregated = aggregateMealPlanNeeds(needInputs)

  // Prefer exact weekStart over mondayStart if both exist
  const stateByKey = new Map<string, typeof mealPlanNeedStates.$inferSelect>()
  for (const row of needStateRows) {
    const existing = stateByKey.get(row.needKey)
    if (!existing || row.weekStartDate === weekStart) {
      stateByKey.set(row.needKey, row)
    }
  }

  const uncheckedActiveItems = activeListItems.filter((li) => !li.checked)

  const needs: HydratedMealPlanNeed[] = aggregated.map((need) => {
    const state = stateByKey.get(need.needKey)
    const pantryMatch = pantryEnabled ? matchPantryItemForNeed(need, pantryIndex) : null
    const inPantry = Boolean(pantryMatch)
    const status: MealPlanNeedStatus = resolveEffectiveNeedStatus(
      state?.status,
      inPantry,
      pantryEnabled,
    )
    const adjustedQuantity = state?.adjustedQuantity ?? null
    const adjustedUnit = state?.adjustedUnit ?? null
    const effectiveQuantity =
      typeof adjustedQuantity === 'number' && Number.isFinite(adjustedQuantity) && adjustedQuantity > 0
        ? adjustedQuantity
        : need.quantity
    const effectiveUnit =
      adjustedUnit !== null && adjustedUnit !== undefined ? adjustedUnit || null : need.unit

    const matchingListIds = new Set<string>()
    for (const li of uncheckedActiveItems) {
      const needKeyMatches =
        Boolean(li.sourceNeedKey) &&
        li.sourceNeedKey === need.needKey &&
        (!li.sourceWeekStartDate || li.sourceWeekStartDate === weekStart)
      const productMatches = Boolean(need.productId) && li.productId === need.productId
      const canonicalMatches =
        Boolean(need.canonicalKey) &&
        Boolean(li.canonicalKey) &&
        li.canonicalKey!.toLowerCase() === need.canonicalKey.toLowerCase()

      if (needKeyMatches || productMatches || canonicalMatches) {
        matchingListIds.add(li.listId)
      }
    }

    const shoppingListIds = [...matchingListIds]
    return {
      ...need,
      status,
      adjustedQuantity,
      adjustedUnit,
      effectiveQuantity,
      effectiveUnit,
      notes: state?.notes ?? null,
      onShoppingList: shoppingListIds.length > 0,
      shoppingListIds,
      inPantry,
      pantryItemId: pantryMatch?.id ?? null,
      pantryItemName: pantryMatch?.name ?? null,
      pantryPercentRemaining: pantryMatch?.percentRemaining ?? null,
      pantryQuantityText: pantryMatch?.quantityText ?? null,
    }
  })

  let estimatedSum = 0
  let hasAnyPriced = false
  const countedPriceKeys = new Set<string>()
  for (const need of needs) {
    if (need.status !== 'needed') continue
    if (typeof need.estimatedPriceCents === 'number' && Number.isFinite(need.estimatedPriceCents) && need.estimatedPriceCents > 0) {
      const dedupeKey = need.productId ? `product:${need.productId}` : need.needKey
      if (!countedPriceKeys.has(dedupeKey)) {
        countedPriceKeys.add(dedupeKey)
        estimatedSum += need.estimatedPriceCents
        hasAnyPriced = true
      }
    }
  }

  const summary: MealPlanNeedsSummary = {
    totalCount: needs.length,
    neededCount: needs.filter((n) => n.status === 'needed').length,
    haveItCount: needs.filter((n) => n.status === 'have_it').length,
    pantryCoveredCount: needs.filter((n) => n.inPantry && n.status === 'have_it').length,
    onListCount: needs.filter((n) => n.onShoppingList).length,
    unsentNeededCount: needs.filter((n) => n.status === 'needed' && !n.onShoppingList).length,
    estimatedTotalCents: hasAnyPriced ? estimatedSum : null,
  }

  return {
    weekStart,
    weekEnd,
    needs,
    summary,
  }
}
