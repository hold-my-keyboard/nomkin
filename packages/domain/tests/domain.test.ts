import { describe, expect, test } from 'bun:test'
import {
  analyzeIngredients,
  calculateDailyTargets,
  computeSwapSavings,
  computeUnitPricing,
  estimateGramsFromBox,
  exponentialMovingAverage,
  inchesToCm,
  proteinPer100Kcal,
  scaleMacros,
  sumMacros,
} from '../src/index'

describe('@meal-plan/domain', () => {
  test('never assigns calorie-deficit targets to children', () => {
    const child = calculateDailyTargets({
      ageYears: 8,
      sex: 'male',
      heightCm: 130,
      weightKg: 27,
      activityLevel: 'active',
      goal: 'lose_moderate',
    })
    expect(child.mode).toBe('pediatric_growth')
    expect(child.dailyCalories).toBeGreaterThanOrEqual(1500)
    expect(child.bmr).toBeNull()
  })

  test('computes adult fat-loss targets with high-protein satiety split', () => {
    const adult = calculateDailyTargets({
      ageYears: 36,
      sex: 'male',
      heightCm: 180,
      weightKg: 95,
      activityLevel: 'moderate',
      goal: 'lose_moderate',
    })
    expect(adult.mode).toBe('adult')
    expect(adult.tdee).toBeGreaterThan(2500)
    expect(adult.dailyCalories).toBe(adult.tdee! - 500)
    expect(adult.proteinG).toBeGreaterThanOrEqual(150)
  })

  test('scales and sums macros accurately', () => {
    const base = {
      calories: 165,
      proteinG: 31,
      carbsG: 0,
      fatG: 3.6,
      fiberG: 0,
      sugarG: 0,
      addedSugarG: 0,
      saturatedFatG: 1,
      sodiumMg: 74,
      cholesterolMg: 85,
    }
    const doubled = scaleMacros(base, 2)
    expect(doubled.calories).toBe(330)
    expect(doubled.proteinG).toBe(62)
    expect(proteinPer100Kcal(base)).toBe(18.8)

    const summed = sumMacros([base, doubled])
    expect(summed.calories).toBe(495)
    expect(summed.proteinG).toBe(93)
  })

  test('computes calibrated plate-photo grams from reference dinnerware box', () => {
    const plateCm = inchesToCm(10.5)
    const estimate = estimateGramsFromBox({
      foodBox: { xMin: 0.25, yMin: 0.25, xMax: 0.5, yMax: 0.5 },
      referenceBox: { xMin: 0.1, yMin: 0.1, xMax: 0.9, yMax: 0.9 },
      referenceWidthCm: plateCm,
      estimatedHeightCm: 2.5,
      densityGPerCm3: 1.05,
    })
    expect(estimate.confidence).toBe('high')
    expect(estimate.estimatedGrams).toBeGreaterThan(80)
    expect(estimate.estimatedGrams).toBeLessThan(200)
  })

  test('computes unit pricing, coffee creamer swap savings, and ingredient flags', () => {
    const pricing = computeUnitPricing({
      priceCents: 498,
      servingsPerPackage: 32,
      proteinPerServingG: 1,
      caloriesPerServing: 15,
      packageWeightGrams: 946,
    })
    expect(pricing.pricePerServingCents).toBe(16)

    const swap = computeSwapSavings({
      currentCaloriesPerServing: 35,
      swapCaloriesPerServing: 10,
      currentAddedSugarPerServingG: 5,
      swapAddedSugarPerServingG: 0,
      currentPricePerServingCents: 20,
      swapPricePerServingCents: 16,
      servingsPerWeek: 14,
    })
    expect(swap.caloriesSavedPerWeek).toBe(350)
    expect(swap.addedSugarSavedPerWeekG).toBe(70)
    expect(swap.estimatedMonthlySavingsCents).toBeGreaterThan(200)

    const analysis = analyzeIngredients({
      ingredientsText: 'Water, Sugar, Soybean Oil, Dipotassium Phosphate, Natural Flavor, Carrageenan',
      addedSugarG: 10,
      sodiumMg: 40,
    })
    expect(analysis.flags).toContain('seed_oils')
    expect(analysis.flags).toContain('ultra_processed_markers')
    expect(analysis.estimatedNovaGroup).toBe(4)

    const ema = exponentialMovingAverage([210, 209, 211, 208.5])
    expect(ema.length).toBe(4)
  })
})
