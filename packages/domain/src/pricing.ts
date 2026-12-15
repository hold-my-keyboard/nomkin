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
  const servings = Math.max(0.01, input.servingsPerPackage)
  const pricePerServingCents = Math.round(input.priceCents / servings)
  const totalProteinG = servings * input.proteinPerServingG
  const totalCalories = servings * input.caloriesPerServing

  return {
    pricePerServingCents,
    pricePer10gProteinCents: totalProteinG > 0 ? Math.round((input.priceCents / totalProteinG) * 10) : null,
    pricePer100gCents:
      input.packageWeightGrams && input.packageWeightGrams > 0
        ? Math.round((input.priceCents / input.packageWeightGrams) * 100)
        : null,
    pricePer1000KcalCents: totalCalories > 0 ? Math.round((input.priceCents / totalCalories) * 1000) : null,
  }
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
