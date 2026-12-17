import { MASS_TO_GRAMS, normalizeUnit } from './ingredient-parser'
import { isCookingMeasurementUnit } from './meal-plan-needs'

export interface UnitPricingInput {
  priceCents: number
  servingsPerPackage: number
  proteinPerServingG: number
  caloriesPerServing: number
  packageWeightGrams?: number | null
}

export interface UnitPricingMetrics {
  pricePerServingCents: number
  pricePer10gProteinCents: number | null
  pricePer100gCents: number | null
  pricePer1000KcalCents: number | null
}

export function computeUnitPricing(input: UnitPricingInput): UnitPricingMetrics {
  const priceCents = Number.isFinite(input.priceCents) && input.priceCents > 0 ? input.priceCents : 0
  const servings =
    Number.isFinite(input.servingsPerPackage) && input.servingsPerPackage > 0
      ? Math.max(0.01, input.servingsPerPackage)
      : 1
  const proteinPerServingG =
    Number.isFinite(input.proteinPerServingG) && input.proteinPerServingG > 0 ? input.proteinPerServingG : 0
  const caloriesPerServing =
    Number.isFinite(input.caloriesPerServing) && input.caloriesPerServing > 0 ? input.caloriesPerServing : 0
  const pricePerServingCents = Math.round(priceCents / servings)
  const totalProteinG = servings * proteinPerServingG
  const totalCalories = servings * caloriesPerServing

  return {
    pricePerServingCents,
    pricePer10gProteinCents: totalProteinG > 0 ? Math.round((priceCents / totalProteinG) * 10) : null,
    pricePer100gCents:
      typeof input.packageWeightGrams === 'number' &&
      Number.isFinite(input.packageWeightGrams) &&
      input.packageWeightGrams > 0
        ? Math.round((priceCents / input.packageWeightGrams) * 100)
        : null,
    pricePer1000KcalCents: totalCalories > 0 ? Math.round((priceCents / totalCalories) * 1000) : null,
  }
}

export interface ShoppingLineTotalInput {
  estimatedPriceCents: number | null | undefined
  quantity: number | null | undefined
  unit?: string | null
  packageWeightGrams?: number | null
}

/**
 * Estimates package-aware line cost in cents without multiplying package price by raw cooking units
 * (e.g., `200g` chicken breast at `$6.99/pack` is 1 pack = `$6.99`, NEVER `$1,398.00`).
 */
export function estimateShoppingLineTotalCents(input: ShoppingLineTotalInput): number {
  if (
    typeof input.estimatedPriceCents !== 'number' ||
    !Number.isFinite(input.estimatedPriceCents) ||
    input.estimatedPriceCents <= 0
  ) {
    return 0
  }
  const unitPrice = Math.round(input.estimatedPriceCents)
  const qty =
    typeof input.quantity === 'number' && Number.isFinite(input.quantity) && input.quantity > 0
      ? input.quantity
      : 1
  const normUnit = normalizeUnit(input.unit)

  if (isCookingMeasurementUnit(normUnit, qty)) {
    if (
      normUnit &&
      normUnit in MASS_TO_GRAMS &&
      typeof input.packageWeightGrams === 'number' &&
      Number.isFinite(input.packageWeightGrams) &&
      input.packageWeightGrams > 0
    ) {
      const neededGrams = qty * (MASS_TO_GRAMS[normUnit] ?? 1)
      const packs = Math.max(1, Math.ceil(neededGrams / input.packageWeightGrams))
      return unitPrice * packs
    }
    return unitPrice
  }

  return Math.round(unitPrice * Math.max(1, Math.ceil(qty)))
}

export interface SwapSavingsInput {
  currentCaloriesPerServing: number
  swapCaloriesPerServing: number
  currentAddedSugarPerServingG: number
  swapAddedSugarPerServingG: number
  currentPricePerServingCents?: number | null
  swapPricePerServingCents?: number | null
  servingsPerWeek: number
}

export interface SwapSavingsSummary {
  caloriesSavedPerServing: number
  caloriesSavedPerWeek: number
  addedSugarSavedPerWeekG: number
  estimatedMonthlySavingsCents: number | null
}

export function computeSwapSavings(input: SwapSavingsInput): SwapSavingsSummary {
  const caloriesSavedPerServing = Math.round(input.currentCaloriesPerServing - input.swapCaloriesPerServing)
  const caloriesSavedPerWeek = Math.round(caloriesSavedPerServing * input.servingsPerWeek)
  const addedSugarSavedPerWeekG =
    Math.round((input.currentAddedSugarPerServingG - input.swapAddedSugarPerServingG) * input.servingsPerWeek * 10) / 10

  const estimatedMonthlySavingsCents =
    typeof input.currentPricePerServingCents === 'number' && typeof input.swapPricePerServingCents === 'number'
      ? Math.round((input.currentPricePerServingCents - input.swapPricePerServingCents) * input.servingsPerWeek * 4.33)
      : null

  return {
    caloriesSavedPerServing,
    caloriesSavedPerWeek,
    addedSugarSavedPerWeekG,
    estimatedMonthlySavingsCents,
  }
}

export function formatCents(cents: number | null | undefined): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return '—'
  const sign = cents < 0 ? '-' : ''
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`
}
