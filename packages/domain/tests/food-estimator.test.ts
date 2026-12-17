import { describe, expect, test } from 'bun:test'
import { estimateFoodMacros, isNaturallyZeroCalorieFood } from '../src/food-estimator'

describe('Phase 5 Food Nutrition Estimator (Casual & Approximate Descriptions)', () => {
  test('estimates every item of a casual BBQ Chicken Bowl with realistic non-zero calories and protein', () => {
    const chicken = estimateFoodMacros({ name: 'cooked skinless chicken breast', quantity: 5, unit: 'oz' })
    expect(chicken.calories).toBeGreaterThan(180)
    expect(chicken.proteinG).toBeGreaterThan(35)
    expect(chicken.grams).toBeGreaterThan(130)

    const bbq = estimateFoodMacros({ name: 'barbecue sauce', quantity: 2, unit: 'tbsp' })
    expect(bbq.calories).toBeGreaterThan(40)
    expect(bbq.carbsG).toBeGreaterThan(8)

    const rice = estimateFoodMacros({ name: 'cooked white rice', quantity: 0.75, unit: 'cup' })
    expect(rice.calories).toBeGreaterThan(120)
    expect(rice.carbsG).toBeGreaterThan(25)

    const cheesyPacket = estimateFoodMacros({ name: 'cheesy rice, in a packet', quantity: 1, unit: 'serving' })
    expect(cheesyPacket.calories).toBeGreaterThan(180)
    expect(cheesyPacket.carbsG).toBeGreaterThan(25)

    const cheddar = estimateFoodMacros({ name: 'shredded cheddar cheese', quantity: 1, unit: 'oz' })
    expect(cheddar.calories).toBeGreaterThan(90)
    expect(cheddar.proteinG).toBeGreaterThan(5)

    const broccoli = estimateFoodMacros({ name: 'cooked broccoli', quantity: 1, unit: 'cup' })
    expect(broccoli.calories).toBeGreaterThan(30)
    expect(broccoli.fiberG).toBeGreaterThan(3)
  })

  test('honors explicit grams and handles naturally zero-cal items accurately', () => {
    const weighted = estimateFoodMacros({ name: 'Mystery Savory Food', quantity: 1, unit: 'serving', grams: 200 })
    expect(weighted.grams).toBe(200)
    expect(weighted.calories).toBeGreaterThan(200)

    expect(isNaturallyZeroCalorieFood('Water')).toBe(true)
    expect(isNaturallyZeroCalorieFood('Black coffee')).toBe(true)
    expect(isNaturallyZeroCalorieFood('cheesy rice, in a packet')).toBe(false)

    const water = estimateFoodMacros({ name: 'sparkling water', quantity: 1, unit: 'can' })
    expect(water.calories).toBe(0)
  })
})
