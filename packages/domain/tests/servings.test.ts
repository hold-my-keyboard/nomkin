import { describe, expect, test } from 'bun:test'
import {
  computePerServingFromTotals,
  computeTotalsFromPerServing,
  normalizeServings,
  rescaleMacrosForServings,
} from '../src/index'

const garlicPizzaBread = {
  calories: 410,
  proteinG: 18,
  carbsG: 34,
  fatG: 21,
  fiberG: 1.5,
  addedSugarG: 2,
  sodiumMg: 640,
  grams: 100,
}

describe('calorie × servings math', () => {
  test('410 kcal per serving × 2 servings = 820 kcal total', () => {
    const totals = computeTotalsFromPerServing(garlicPizzaBread, 2)
    expect(totals.calories).toBe(820)
    expect(totals.proteinG).toBe(36)
    expect(totals.carbsG).toBe(68)
    expect(totals.fatG).toBe(42)
    expect(totals.fiberG).toBe(3)
    expect(totals.addedSugarG).toBe(4)
    expect(totals.sodiumMg).toBe(1280)
    expect(totals.grams).toBe(200)
  })

  test('1 serving is identity', () => {
    expect(computeTotalsFromPerServing(garlicPizzaBread, 1)).toEqual(garlicPizzaBread)
  })

  test('fractional servings round macros to 1 decimal and calories to integers', () => {
    const totals = computeTotalsFromPerServing(
      { calories: 133, proteinG: 7.33, carbsG: 10.11, fatG: 3.17, grams: 28.35 },
      1.5,
    )
    expect(totals.calories).toBe(200) // 199.5 → 200
    expect(Number.isInteger(totals.calories)).toBe(true)
    expect(totals.proteinG).toBe(11)
    expect(totals.carbsG).toBe(15.2)
    expect(totals.fatG).toBe(4.8)
    expect(totals.grams).toBe(42.5)
    // missing fields default to 0
    expect(totals.fiberG).toBe(0)
    expect(totals.sodiumMg).toBe(0)
  })

  test('null/undefined grams stays null', () => {
    expect(computeTotalsFromPerServing({ calories: 100, grams: null }, 3).grams).toBeNull()
    expect(computeTotalsFromPerServing({ calories: 100 }, 3).grams).toBeNull()
  })

  test('invalid servings fall back to 1', () => {
    expect(normalizeServings(0)).toBe(1)
    expect(normalizeServings(-2)).toBe(1)
    expect(normalizeServings(Number.NaN)).toBe(1)
    expect(normalizeServings(undefined)).toBe(1)
    expect(normalizeServings(2.5)).toBe(2.5)
    expect(computeTotalsFromPerServing(garlicPizzaBread, 0).calories).toBe(410)
  })

  test('per-serving breakdown from totals inverts the multiplication', () => {
    const per = computePerServingFromTotals({ calories: 820, proteinG: 36, grams: 200 }, 2)
    expect(per.calories).toBe(410)
    expect(per.proteinG).toBe(18)
    expect(per.grams).toBe(100)
  })
})

describe('rescaleMacrosForServings', () => {
  const twoServings = computeTotalsFromPerServing(garlicPizzaBread, 2)

  test('2 → 1 servings halves every total', () => {
    const r = rescaleMacrosForServings(twoServings, 2, 1)
    expect(r.calories).toBe(410)
    expect(r.proteinG).toBe(18)
    expect(r.fatG).toBe(21)
    expect(r.grams).toBe(100)
  })

  test('2 → 1.5 servings scales by 0.75 including grams', () => {
    const r = rescaleMacrosForServings(twoServings, 2, 1.5)
    expect(r.calories).toBe(615)
    expect(r.proteinG).toBe(27)
    expect(r.carbsG).toBe(51)
    expect(r.fatG).toBe(31.5)
    expect(r.fiberG).toBe(2.3) // 2.25 → 2.3
    expect(r.sodiumMg).toBe(960)
    expect(r.grams).toBe(150)
  })

  test('1 → 2.5 servings', () => {
    const r = rescaleMacrosForServings(garlicPizzaBread, 1, 2.5)
    expect(r.calories).toBe(1025)
    expect(r.grams).toBe(250)
  })

  test('unchanged servings is identity', () => {
    expect(rescaleMacrosForServings(twoServings, 2, 2)).toEqual(twoServings)
  })

  test('invalid old servings treated as 1 (no divide-by-zero)', () => {
    const r = rescaleMacrosForServings({ calories: 300 }, 0, 2)
    expect(r.calories).toBe(600)
  })
})
