/**
 * 5-Tier Household Recipe Ingredient Binding Resolver & Honest Amortized Cost Calculator.
 *
 * Enforces:
 * - Non-active products (`status !== 'active'`) are NEVER bound or priced.
 * - Global recipes (`scope === 'global'`) ignore `defaultProductId` and bind strictly
 *   through the caller's household bindings / optional pantry / staple defaults / generic fallback.
 * - Cost amortization NEVER assumes 1 tbsp = whole $5.49 jar and NEVER emits NaN/Infinity;
 *   when package size is unknown, `amortizedCents` is strictly `null` with transparent `costCoverage`.
 */

import {
  MASS_TO_GRAMS,
  VOLUME_TO_ML,
  estimateDensityGPerMl,
  normalizeUnit,
  resolveProductServingMultiplier,
} from './ingredient-parser'
import type { ProductStatus } from './product-guard'
import { isStapleIngredientKey, normalizeCanonicalIngredientKey } from './recipe-fingerprint'

export type BindingResolutionTier =
  | 'explicit_binding'
  | 'household_default_product'
  | 'pantry_auto'
  | 'household_staple_default'
  | 'fallback'

export interface RecipeIngredientSlot {
  id: string
  canonicalName: string
  canonicalKey?: string | null
  quantity: number | null
  unit: string | null
  grams: number | null
  isOptional?: boolean
  isStaple?: boolean
  defaultProductId?: string | null
  fallbackCalories?: number | null
  fallbackProteinG?: number | null
  fallbackCarbsG?: number | null
  fallbackFatG?: number | null
  fallbackFiberG?: number | null
  fallbackSugarG?: number | null
  fallbackAddedSugarG?: number | null
  fallbackSaturatedFatG?: number | null
  fallbackSodiumMg?: number | null
}

export interface ProductStorePriceOption {
  id?: string
  storeId?: string | null
  chainSlug: string
  priceCents?: number | null
  salePriceCents?: number | null
  inStock?: boolean
}

export interface ProductNutritionSource {
  id: string
  name: string
  brand?: string | null
  status?: ProductStatus | null
  servingSizeText?: string | null
  servingWeightGrams?: number | null
  servingsPerContainer?: number | null
  packageWeightGrams?: number | null
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG?: number
  sugarG?: number
  addedSugarG?: number
  saturatedFatG?: number
  sodiumMg?: number
  cholesterolMg?: number
  listings?: readonly ProductStorePriceOption[]
}

export interface HouseholdBindingInput {
  recipeIngredientId: string
  productId: string
  preferredStoreId?: string | null
  storeListingId?: string | null
  overrideQuantity?: number | null
  overrideUnit?: string | null
  overrideGrams?: number | null
  substitutionNote?: string | null
  bindingSource?: string | null
  lockedByUser?: boolean
}

export interface PantryMatchInput {
  id: string
  productId?: string | null
  canonicalKey?: string | null
  name: string
  percentRemaining: number
}

export interface HouseholdDefaultInput {
  canonicalKey: string
  productId: string
  preferredStoreId?: string | null
}

export interface IngredientMacrosTotals {
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG: number
  addedSugarG: number
  saturatedFatG: number
  sodiumMg: number
  cholesterolMg: number
}

export interface ResolvedRecipeIngredient {
  ingredientId: string
  canonicalName: string
  canonicalKey: string
  isStaple: boolean
  isOptional: boolean
  resolutionTier: BindingResolutionTier
  productId: string | null
  productName: string | null
  productBrand: string | null
  preferredStoreId: string | null
  usedQuantity: number
  usedUnit: string | null
  usedServings: number
  usedGrams: number | null
  inPantry: boolean
  pantryItemId: string | null
  macros: IngredientMacrosTotals
  packagePriceCents: number | null
  amortizedCents: number | null
  amortizationMethod: 'package_weight' | 'servings_per_container' | 'parsed_package_size' | 'unknown'
}

export interface RecipeEconomicsSummary {
  servings: number
  resolvedIngredients: ResolvedRecipeIngredient[]
  totalMacros: IngredientMacrosTotals
  perServingMacros: IngredientMacrosTotals
  estimatedTotalRecipeCostCents: number | null
  estimatedLocalCostPerServingCents: number | null
  costCoverage: {
    pricedCount: number
    totalNonStapleCount: number
    isPartial: boolean
  }
  outOfPocketToShopCents: number | null
  pantryCoverage: {
    inPantryCount: number
    totalNonStapleCount: number
    missingKeys: string[]
  } | null
}

const round1 = (v: number) => Math.round(v * 10) / 10
const safePos = (v: number | null | undefined) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0

function isActiveProduct(p: ProductNutritionSource | undefined): p is ProductNutritionSource {
  if (!p) return false
  return (p.status ?? 'active') === 'active'
}

function selectBestListingPriceCents(
  product: ProductNutritionSource,
  preferredStoreId?: string | null,
  preferredListingId?: string | null,
): number | null {
  const listings = product.listings ?? []
  if (listings.length === 0) return null

  const validPrice = (l: ProductStorePriceOption): number | null => {
    const p =
      typeof l.salePriceCents === 'number' && Number.isFinite(l.salePriceCents) && l.salePriceCents > 0
        ? l.salePriceCents
        : typeof l.priceCents === 'number' && Number.isFinite(l.priceCents) && l.priceCents > 0
          ? l.priceCents
          : null
    return p
  }

  if (preferredListingId) {
    const exact = listings.find((l) => l.id === preferredListingId)
    const p = exact ? validPrice(exact) : null
    if (p !== null) return p
  }

  if (preferredStoreId) {
    const storeMatch = listings.find((l) => l.storeId === preferredStoreId)
    const p = storeMatch ? validPrice(storeMatch) : null
    if (p !== null) return p
  }

  let lowest: number | null = null
  for (const l of listings) {
    const p = validPrice(l)
    if (p !== null && (lowest === null || p < lowest)) {
      lowest = p
    }
  }
  return lowest
}

/**
 * Attempts to parse package size (in grams or ml) from a product's name or servingSizeText.
 * Examples: "Duke's Light Mayonnaise 30 fl oz", "StarKist Tuna 5 oz Can", "Bread 24 oz Loaf".
 */
export function parsePackageSizeFromProductText(
  productName: string | null | undefined,
  servingSizeText?: string | null,
): { grams: number | null; ml: number | null } {
  const text = `${productName ?? ''} ${servingSizeText ?? ''}`.trim()
  if (!text) return { grams: null, ml: null }

  // Match fluid volume first: "30 fl oz", "12 fl. oz", "1 L", "750 ml"
  const volMatch = text.match(/(\d+(?:\.\d+)?)\s*(fl\.?\s*oz\.?|ml|milliliters?|l|liters?|qt|quart|gal|gallon)\b/i)
  if (volMatch) {
    const n = Number(volMatch[1])
    const u = normalizeUnit(volMatch[2])
    if (Number.isFinite(n) && n > 0 && u && u in VOLUME_TO_ML) {
      const ml = n * VOLUME_TO_ML[u]!
      return { grams: Math.round(ml * estimateDensityGPerMl(productName) * 10) / 10, ml }
    }
  }

  // Match mass: "18 oz", "5 oz", "1.5 lb", "500 g", "1 kg"
  const massMatch = text.match(/(\d+(?:\.\d+)?)\s*(oz|ounces?|lb|lbs|pounds?|g|grams?|kg)\b/i)
  if (massMatch) {
    const n = Number(massMatch[1])
    const u = normalizeUnit(massMatch[2])
    // Avoid mistaking "100g" default serving text for package weight
    if (
      Number.isFinite(n) &&
      n > 0 &&
      u &&
      u in MASS_TO_GRAMS &&
      !(servingSizeText && text.trim() === servingSizeText.trim())
    ) {
      return { grams: Math.round(n * MASS_TO_GRAMS[u]! * 10) / 10, ml: null }
    }
  }

  return { grams: null, ml: null }
}

/**
 * Strictly amortizes a package price over the amount used in a recipe.
 * Order:
 *  1. `usedGrams / product.packageWeightGrams`
 *  2. `usedServings / product.servingsPerContainer`
 *  3. Parsed package size from `product.name`
 *  4. Otherwise returns `null` (NEVER returns full-package price or NaN!)
 */
export function computeAmortizedIngredientCost(params: {
  product: ProductNutritionSource
  packagePriceCents: number | null
  usedServings: number
  usedGrams: number | null
  usedQuantity: number
  usedUnit: string | null
}): {
  amortizedCents: number | null
  method: ResolvedRecipeIngredient['amortizationMethod']
} {
  const { product, packagePriceCents, usedServings, usedGrams, usedQuantity, usedUnit } = params
  if (typeof packagePriceCents !== 'number' || !Number.isFinite(packagePriceCents) || packagePriceCents <= 0) {
    return { amortizedCents: null, method: 'unknown' }
  }

  // Step 1: packageWeightGrams
  if (
    typeof usedGrams === 'number' &&
    Number.isFinite(usedGrams) &&
    usedGrams > 0 &&
    typeof product.packageWeightGrams === 'number' &&
    Number.isFinite(product.packageWeightGrams) &&
    product.packageWeightGrams > 0
  ) {
    const ratio = usedGrams / product.packageWeightGrams
    const cents = Math.round(packagePriceCents * ratio)
    if (Number.isFinite(cents) && cents >= 0) {
      return { amortizedCents: cents, method: 'package_weight' }
    }
  }

  // Step 2: servingsPerContainer
  if (
    Number.isFinite(usedServings) &&
    usedServings > 0 &&
    typeof product.servingsPerContainer === 'number' &&
    Number.isFinite(product.servingsPerContainer) &&
    product.servingsPerContainer > 0
  ) {
    const ratio = usedServings / product.servingsPerContainer
    const cents = Math.round(packagePriceCents * ratio)
    if (Number.isFinite(cents) && cents >= 0) {
      return { amortizedCents: cents, method: 'servings_per_container' }
    }
  }

  // Step 3: Parsed package size from product name (not bare default servingSizeText)
  const parsedPkg = parsePackageSizeFromProductText(product.name)
  const normUnit = normalizeUnit(usedUnit)
  if (parsedPkg.ml && parsedPkg.ml > 0 && normUnit && normUnit in VOLUME_TO_ML) {
    const usedMl = usedQuantity * VOLUME_TO_ML[normUnit]!
    const ratio = usedMl / parsedPkg.ml
    const cents = Math.round(packagePriceCents * ratio)
    if (Number.isFinite(cents) && cents >= 0) {
      return { amortizedCents: cents, method: 'parsed_package_size' }
    }
  }
  if (parsedPkg.grams && parsedPkg.grams > 0 && typeof usedGrams === 'number' && usedGrams > 0) {
    const ratio = usedGrams / parsedPkg.grams
    const cents = Math.round(packagePriceCents * ratio)
    if (Number.isFinite(cents) && cents >= 0) {
      return { amortizedCents: cents, method: 'parsed_package_size' }
    }
  }

  // Step 4: Unknown package size -> strictly null
  return { amortizedCents: null, method: 'unknown' }
}

export interface ResolveRecipeIngredientsInput {
  recipeScope: 'global' | 'household'
  ingredients: readonly RecipeIngredientSlot[]
  productsById: ReadonlyMap<string, ProductNutritionSource>
  bindings?: readonly HouseholdBindingInput[]
  pantryItems?: readonly PantryMatchInput[]
  householdDefaults?: readonly HouseholdDefaultInput[]
}

/**
 * Resolves every ingredient slot in a recipe against the household's local products & optional pantry
 * using the strict 5-tier cascade. Skips any non-active (`status !== 'active'`) products.
 */
export function resolveRecipeIngredientsForHousehold(
  input: ResolveRecipeIngredientsInput,
): ResolvedRecipeIngredient[] {
  const bindingsByIng = new Map<string, HouseholdBindingInput>()
  for (const b of input.bindings ?? []) {
    bindingsByIng.set(b.recipeIngredientId, b)
  }

  const inStockPantryByKey = new Map<string, PantryMatchInput>()
  const inStockPantryByProduct = new Map<string, PantryMatchInput>()
  for (const p of input.pantryItems ?? []) {
    if (p.percentRemaining <= 0) continue
    const key = p.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(p.name)
    if (key && !inStockPantryByKey.has(key)) inStockPantryByKey.set(key, p)
    if (p.productId && !inStockPantryByProduct.has(p.productId)) {
      inStockPantryByProduct.set(p.productId, p)
    }
  }

  const defaultsByKey = new Map<string, HouseholdDefaultInput>()
  for (const d of input.householdDefaults ?? []) {
    const k = d.canonicalKey.trim().toLowerCase()
    if (k) defaultsByKey.set(k, d)
  }

  return input.ingredients.map((ing) => {
    const canonicalKey =
      ing.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(ing.canonicalName)
    const isStaple = Boolean(ing.isStaple) || isStapleIngredientKey(canonicalKey)
    const isOptional = Boolean(ing.isOptional)

    const binding = bindingsByIng.get(ing.id)
    const usedQuantity =
      typeof binding?.overrideQuantity === 'number' &&
      Number.isFinite(binding.overrideQuantity) &&
      binding.overrideQuantity > 0
        ? binding.overrideQuantity
        : typeof ing.quantity === 'number' && Number.isFinite(ing.quantity) && ing.quantity > 0
          ? ing.quantity
          : 1
    const usedUnit = binding?.overrideUnit ?? ing.unit ?? null
    const explicitGrams = binding?.overrideGrams ?? ing.grams ?? null

    let resolutionTier: BindingResolutionTier = 'fallback'
    let product: ProductNutritionSource | undefined
    let preferredStoreId: string | null = binding?.preferredStoreId ?? null
    let preferredListingId: string | null = binding?.storeListingId ?? null

    // Tier 1: Explicit household binding (only if active)
    if (binding?.productId) {
      const candidate = input.productsById.get(binding.productId)
      if (isActiveProduct(candidate)) {
        product = candidate
        resolutionTier = 'explicit_binding'
      }
    }

    // Tier 2: Household recipe defaultProductId (ONLY for household-scoped recipes; active only)
    if (!product && input.recipeScope === 'household' && ing.defaultProductId) {
      const candidate = input.productsById.get(ing.defaultProductId)
      if (isActiveProduct(candidate)) {
        product = candidate
        resolutionTier = 'household_default_product'
      }
    }

    // Tier 3: In-stock Pantry item with active product (only when pantryItems are supplied)
    const pantryMatch =
      (product ? inStockPantryByProduct.get(product.id) : undefined) ??
      (canonicalKey ? inStockPantryByKey.get(canonicalKey) : undefined)

    if (!product && pantryMatch?.productId) {
      const candidate = input.productsById.get(pantryMatch.productId)
      if (isActiveProduct(candidate)) {
        product = candidate
        resolutionTier = 'pantry_auto'
      }
    }

    // Tier 4: Household ingredient default staple memory (active only)
    if (!product && canonicalKey) {
      const def = defaultsByKey.get(canonicalKey)
      if (def?.productId) {
        const candidate = input.productsById.get(def.productId)
        if (isActiveProduct(candidate)) {
          product = candidate
          preferredStoreId = preferredStoreId ?? def.preferredStoreId ?? null
          resolutionTier = 'household_staple_default'
        }
      }
    }

    const inPantry = Boolean(
      (product && inStockPantryByProduct.has(product.id)) ||
        (canonicalKey && inStockPantryByKey.has(canonicalKey)),
    )
    const pantryItemId =
      (product ? inStockPantryByProduct.get(product.id)?.id : undefined) ??
      (canonicalKey ? inStockPantryByKey.get(canonicalKey)?.id : undefined) ??
      null

    if (product) {
      const mult = resolveProductServingMultiplier(product, usedQuantity, usedUnit, explicitGrams)
      const f = mult.servings
      const macros: IngredientMacrosTotals = {
        calories: Math.round(safePos(product.calories) * f),
        proteinG: round1(safePos(product.proteinG) * f),
        carbsG: round1(safePos(product.carbsG) * f),
        fatG: round1(safePos(product.fatG) * f),
        fiberG: round1(safePos(product.fiberG) * f),
        sugarG: round1(safePos(product.sugarG) * f),
        addedSugarG: round1(safePos(product.addedSugarG) * f),
        saturatedFatG: round1(safePos(product.saturatedFatG) * f),
        sodiumMg: Math.round(safePos(product.sodiumMg) * f),
        cholesterolMg: Math.round(safePos(product.cholesterolMg) * f),
      }

      const packagePriceCents = selectBestListingPriceCents(product, preferredStoreId, preferredListingId)
      const { amortizedCents, method } = computeAmortizedIngredientCost({
        product,
        packagePriceCents,
        usedServings: f,
        usedGrams: mult.grams,
        usedQuantity,
        usedUnit,
      })

      return {
        ingredientId: ing.id,
        canonicalName: ing.canonicalName,
        canonicalKey,
        isStaple,
        isOptional,
        resolutionTier,
        productId: product.id,
        productName: product.name,
        productBrand: product.brand ?? null,
        preferredStoreId,
        usedQuantity,
        usedUnit,
        usedServings: f,
        usedGrams: mult.grams,
        inPantry,
        pantryItemId,
        macros,
        packagePriceCents,
        amortizedCents,
        amortizationMethod: method,
      }
    }

    // Tier 5: Canonical generic fallback macros
    return {
      ingredientId: ing.id,
      canonicalName: ing.canonicalName,
      canonicalKey,
      isStaple,
      isOptional,
      resolutionTier: 'fallback',
      productId: null,
      productName: null,
      productBrand: null,
      preferredStoreId: null,
      usedQuantity,
      usedUnit,
      usedServings: usedQuantity,
      usedGrams: explicitGrams,
      inPantry,
      pantryItemId,
      macros: {
        calories: Math.round(safePos(ing.fallbackCalories)),
        proteinG: round1(safePos(ing.fallbackProteinG)),
        carbsG: round1(safePos(ing.fallbackCarbsG)),
        fatG: round1(safePos(ing.fallbackFatG)),
        fiberG: round1(safePos(ing.fallbackFiberG)),
        sugarG: round1(safePos(ing.fallbackSugarG)),
        addedSugarG: round1(safePos(ing.fallbackAddedSugarG)),
        saturatedFatG: round1(safePos(ing.fallbackSaturatedFatG)),
        sodiumMg: Math.round(safePos(ing.fallbackSodiumMg)),
        cholesterolMg: 0,
      },
      packagePriceCents: null,
      amortizedCents: null,
      amortizationMethod: 'unknown',
    }
  })
}

/**
 * Computes total + per-serving recipe macros, honest amortized cost coverage,
 * optional pantry coverage, and out-of-pocket shopping estimate.
 */
export function computeRecipeEconomics(params: {
  servings: number | null | undefined
  resolvedIngredients: readonly ResolvedRecipeIngredient[]
  pantryEnabled?: boolean
}): RecipeEconomicsSummary {
  const pantryEnabled = Boolean(params.pantryEnabled)
  const servings =
    typeof params.servings === 'number' && Number.isFinite(params.servings) && params.servings > 0
      ? params.servings
      : 1

  const totals: IngredientMacrosTotals = {
    calories: 0,
    proteinG: 0,
    carbsG: 0,
    fatG: 0,
    fiberG: 0,
    sugarG: 0,
    addedSugarG: 0,
    saturatedFatG: 0,
    sodiumMg: 0,
    cholesterolMg: 0,
  }

  let totalNonStapleCount = 0
  let pricedCount = 0
  let amortizedSum = 0
  let inPantryCount = 0
  const missingKeys: string[] = []
  let outOfPocketSum = 0
  let hasMissingWithoutPrice = false
  let missingWithPriceCount = 0

  for (const ing of params.resolvedIngredients) {
    totals.calories += safePos(ing.macros.calories)
    totals.proteinG += safePos(ing.macros.proteinG)
    totals.carbsG += safePos(ing.macros.carbsG)
    totals.fatG += safePos(ing.macros.fatG)
    totals.fiberG += safePos(ing.macros.fiberG)
    totals.sugarG += safePos(ing.macros.sugarG)
    totals.addedSugarG += safePos(ing.macros.addedSugarG)
    totals.saturatedFatG += safePos(ing.macros.saturatedFatG)
    totals.sodiumMg += safePos(ing.macros.sodiumMg)
    totals.cholesterolMg += safePos(ing.macros.cholesterolMg)

    if (!ing.isStaple && !ing.isOptional) {
      totalNonStapleCount++
      if (ing.amortizedCents !== null && Number.isFinite(ing.amortizedCents)) {
        pricedCount++
        amortizedSum += ing.amortizedCents
      }
      if (pantryEnabled && ing.inPantry) {
        inPantryCount++
      } else {
        if (pantryEnabled && ing.canonicalKey) missingKeys.push(ing.canonicalKey)
        if (ing.packagePriceCents !== null && Number.isFinite(ing.packagePriceCents)) {
          outOfPocketSum += ing.packagePriceCents
          missingWithPriceCount++
        } else {
          hasMissingWithoutPrice = true
        }
      }
    }
  }

  const totalMacros: IngredientMacrosTotals = {
    calories: Math.round(totals.calories),
    proteinG: round1(totals.proteinG),
    carbsG: round1(totals.carbsG),
    fatG: round1(totals.fatG),
    fiberG: round1(totals.fiberG),
    sugarG: round1(totals.sugarG),
    addedSugarG: round1(totals.addedSugarG),
    saturatedFatG: round1(totals.saturatedFatG),
    sodiumMg: Math.round(totals.sodiumMg),
    cholesterolMg: Math.round(totals.cholesterolMg),
  }

  const perServingMacros: IngredientMacrosTotals = {
    calories: Math.round(totals.calories / servings),
    proteinG: round1(totals.proteinG / servings),
    carbsG: round1(totals.carbsG / servings),
    fatG: round1(totals.fatG / servings),
    fiberG: round1(totals.fiberG / servings),
    sugarG: round1(totals.sugarG / servings),
    addedSugarG: round1(totals.addedSugarG / servings),
    saturatedFatG: round1(totals.saturatedFatG / servings),
    sodiumMg: Math.round(totals.sodiumMg / servings),
    cholesterolMg: Math.round(totals.cholesterolMg / servings),
  }

  const estimatedTotalRecipeCostCents =
    pricedCount > 0 && Number.isFinite(amortizedSum) ? Math.round(amortizedSum) : null
  const estimatedLocalCostPerServingCents =
    estimatedTotalRecipeCostCents !== null
      ? Math.round(estimatedTotalRecipeCostCents / servings)
      : null

  const noItemsToBuy = pantryEnabled ? totalNonStapleCount === inPantryCount : totalNonStapleCount === 0
  const outOfPocketToShopCents = noItemsToBuy
    ? 0
    : missingWithPriceCount > 0
      ? Math.round(outOfPocketSum)
      : hasMissingWithoutPrice
        ? null
        : 0

  return {
    servings,
    resolvedIngredients: [...params.resolvedIngredients],
    totalMacros,
    perServingMacros,
    estimatedTotalRecipeCostCents,
    estimatedLocalCostPerServingCents,
    costCoverage: {
      pricedCount,
      totalNonStapleCount,
      isPartial: pricedCount > 0 && pricedCount < totalNonStapleCount,
    },
    outOfPocketToShopCents,
    pantryCoverage: pantryEnabled
      ? {
          inPantryCount,
          totalNonStapleCount,
          missingKeys,
        }
      : null,
  }
}
