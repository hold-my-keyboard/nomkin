import { describe, expect, test } from 'bun:test'
import {
  aggregateMealPlanNeeds,
  calculateDailyTargets,
  classifyGroceryAisle,
  computeAgeYearsFromBirthDate,
  estimateShoppingLineTotalCents,
  formatLocalDateKey,
  getLocalMondayDateKey,
} from '../src'

describe('Phase 1 Domain Hardening (Pricing, Timezones, Pediatrics, Aisles)', () => {
  test('estimateShoppingLineTotalCents prevents package-price × raw-cooking-unit explosions', () => {
    // 200g chicken breast at $6.99/pack (~907g pack) = 1 pack ($6.99), never 200 * $6.99 ($1,398.00)
    expect(
      estimateShoppingLineTotalCents({
        estimatedPriceCents: 699,
        quantity: 200,
        unit: 'g',
        packageWeightGrams: 907,
      }),
    ).toBe(699)

    // 2000g (~4.4 lb) across 907g packs requires 3 packs = 3 * 699
    expect(
      estimateShoppingLineTotalCents({
        estimatedPriceCents: 699,
        quantity: 2000,
        unit: 'g',
        packageWeightGrams: 907,
      }),
    ).toBe(2097)

    // Cooking volume with unknown package size stays 1 package
    expect(
      estimateShoppingLineTotalCents({
        estimatedPriceCents: 549,
        quantity: 3,
        unit: 'tbsp',
      }),
    ).toBe(549)

    // Discrete retail units multiply normally
    expect(
      estimateShoppingLineTotalCents({
        estimatedPriceCents: 499,
        quantity: 2,
        unit: 'each',
      }),
    ).toBe(998)
  })

  test('formatLocalDateKey & getLocalMondayDateKey honor IANA timezone boundaries', () => {
    // 2026-04-06T03:30:00Z is still 2026-04-05 (Sunday) at 11:30 PM EDT in America/New_York
    const instant = new Date('2026-04-06T03:30:00.000Z')
    expect(formatLocalDateKey(instant, 'UTC')).toBe('2026-04-06')
    expect(formatLocalDateKey(instant, 'America/New_York')).toBe('2026-04-05')
    expect(getLocalMondayDateKey(instant, 'America/New_York')).toBe('2026-03-30')
    expect(getLocalMondayDateKey(instant, 'UTC')).toBe('2026-04-06')
  })

  test('nutrition targets sanitize NaN inputs and enforce 0g added sugar for children < 2 years', () => {
    const toddler = calculateDailyTargets({
      ageYears: 1,
      sex: 'female',
      heightCm: 80,
      weightKg: 11,
      activityLevel: 'moderate',
      goal: 'child_growth',
      isChild: true,
    })
    expect(toddler.mode).toBe('pediatric_growth')
    expect(toddler.maxAddedSugarG).toBe(0)

    const corrupted = calculateDailyTargets({
      ageYears: Number.NaN,
      sex: 'unspecified',
      heightCm: Number.NaN,
      weightKg: -5,
      activityLevel: 'moderate',
      goal: 'maintain',
    })
    expect(Number.isFinite(corrupted.dailyCalories)).toBe(true)
    expect(Number.isFinite(corrupted.proteinG)).toBe(true)
    expect(corrupted.dailyCalories).toBeGreaterThanOrEqual(1200)

    expect(computeAgeYearsFromBirthDate('2012-06-15', new Date('2026-06-14T12:00:00Z'))).toBe(13)
    expect(computeAgeYearsFromBirthDate('2012-06-15', new Date('2026-06-15T12:00:00Z'))).toBe(14)
  })

  test('classifyGroceryAisle keeps spices/canned pantry staples in Dry Goods and stabilizes needKey', () => {
    expect(classifyGroceryAisle('Garlic Powder')).toBe('Dry Goods & Staples')
    expect(classifyGroceryAisle('Canned Diced Tomatoes')).toBe('Dry Goods & Staples')
    expect(classifyGroceryAisle('Unsweetened Applesauce')).toBe('Dry Goods & Staples')
    expect(classifyGroceryAisle('Fresh Garlic')).toBe('Produce')

    const single = aggregateMealPlanNeeds([
      { name: 'Rolled Oats', quantity: 1, unit: 'cup', mealTitle: 'Breakfast' },
    ])
    const combined = aggregateMealPlanNeeds([
      { name: 'Rolled Oats', quantity: 1, unit: 'cup', mealTitle: 'Breakfast' },
      { name: 'Rolled Oats', quantity: 100, unit: 'g', mealTitle: 'Baking' },
    ])
    const cupKeyBefore = single[0]?.needKey
    const cupKeyAfter = combined.find((n) => n.unit === 'cup')?.needKey
    expect(cupKeyBefore).toBeTruthy()
    expect(cupKeyAfter).toBe(cupKeyBefore)
  })
})
