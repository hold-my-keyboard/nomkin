import { describe, expect, test } from 'bun:test'
import { parseOpenNutritionTsvRow, SEED_NUTRITION_KB } from '../src/index'

describe('@meal-plan/nutrition', () => {
  test('parses OpenNutrition TSV rows into normalized Product Card records', () => {
    const headers = ['id', 'name', 'brand', 'type', 'ean_13', 'ingredients', 'serving', 'nutrition_100g']
    const row = [
      'fd_99123',
      'Fairlife Core Power Chocolate 26g',
      'Fairlife',
      'beverage',
      '0811620021456',
      'Filtered Lowfat Grade A Milk, Cocoa, Monk Fruit Juice, Stevia Leaf Extract',
      JSON.stringify({ metric: { quantity: 414, unit: 'ml' }, common: { quantity: 1, unit: 'bottle' } }),
      JSON.stringify({ calories: 41.06, protein: 6.28, carbohydrates: 1.93, total_fat: 1.09, dietary_fiber: 0.24, total_sugars: 1.45, sodium: 62.8 }),
    ].join('\t')

    const parsed = parseOpenNutritionTsvRow(headers, row)
    expect(parsed).not.toBeNull()
    expect(parsed!.externalId).toBe('opennutrition:fd_99123')
    expect(parsed!.calories).toBe(170)
    expect(parsed!.proteinG).toBe(26)
    expect(parsed!.upc).toBe('0811620021456')
    expect(parsed!.ingredientFlags).toContain('high_protein')
  })

  test('includes curated evidence-based clinical nutrition knowledge docs', () => {
    expect(SEED_NUTRITION_KB.length).toBeGreaterThanOrEqual(5)
    expect(SEED_NUTRITION_KB.some((d) => d.id === 'liquid-calories-and-condiment-leaks')).toBe(true)
  })
})
