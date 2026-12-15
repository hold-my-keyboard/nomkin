import { describe, expect, test } from 'bun:test'
import {
  LogDecompositionPlanSchema,
  heuristicDecomposeCapture,
  normalizeStageAPlanJson,
} from '@meal-plan/domain'
import {
  NOMKIN_STAFF_LIST,
  friendlyJobError,
  humanizeJobTitle,
  staffForJobType,
} from '../src/lib/client/nomkin-staff'
import { itemNeedsBrand } from '../src/lib/client/meal-breakdown-api'

describe('Smart homemade meal decomposition & crew helpers', () => {
  test('heuristicDecomposeCapture decomposes homemade chicken salad with light mayonnaise into atomic ingredients', () => {
    const plan = heuristicDecomposeCapture('2 slices wheat bread with home made chicken salad with light mayonaise')
    expect(plan.entries).toHaveLength(1)
    expect(plan.entries[0]?.entryKind).toBe('meal')
    const names = plan.entries[0]!.components.map((c) => c.name.toLowerCase())
    expect(names.some((n) => n.startsWith('with '))).toBe(false)
    expect(names.some((n) => n.includes('chicken'))).toBe(true)
    expect(names.some((n) => n.includes('light mayonnaise'))).toBe(true)
    expect(names.some((n) => n.includes('bread'))).toBe(true)
    const chicken = plan.entries[0]!.components.find((c) => c.name.toLowerCase().includes('chicken'))
    expect(chicken?.isAmbiguous).toBe(false)
    expect(chicken?.estimatedMacros?.calories).toBeGreaterThan(100)
  })

  test('normalizeStageAPlanJson coerces common LLM quirks so valid AI plans never fall back silently', () => {
    const quirkyAiOutput = {
      entries: [
        {
          entryKind: 'meal',
          title: 'Homemade Chicken Salad',
          servings: '1',
          components: [
            {
              name: 'with cooked chicken breast',
              quantity: '4',
              unit: 'oz',
              grams: 0,
              productKind: 'homemade',
              isAmbiguous: false,
              estimatedMacros: { calories: '185', proteinG: '35', carbsG: 0, fatG: 4 },
            },
            {
              name: 'light mayonaise',
              quantity: 1.5,
              unit: 'tbsp',
              productKind: 'condiment',
              isAmbiguous: false,
              estimatedMacros: { calories: 55, proteinG: 0, carbsG: 1.5, fatG: 5 },
            },
          ],
        },
      ],
    }

    const normalized = normalizeStageAPlanJson(quirkyAiOutput, 'homemade chicken salad with light mayo')
    const parsed = LogDecompositionPlanSchema.safeParse(normalized)
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.classification).toBe('composed_meal')
      expect(parsed.data.entries[0]!.components[0]!.name).toBe('cooked chicken breast')
      expect(parsed.data.entries[0]!.components[0]!.productKind).toBe('whole_food')
      expect(parsed.data.entries[0]!.components[0]!.grams).toBeNull()
      expect(parsed.data.entries[0]!.components[1]!.name).toBe('light mayonnaise')
      expect(parsed.data.entries[0]!.components[1]!.productKind).toBe('packaged_sku')
    }
  })

  test('verified whole-food / homemade items without a branded SKU never trigger brand nagging', () => {
    expect(
      itemNeedsBrand({
        isAmbiguous: false,
        enrichmentStatus: 'verified',
        productId: null,
      }),
    ).toBe(false)
    expect(
      itemNeedsBrand({
        isAmbiguous: true,
        enrichmentStatus: 'needs_confirm',
        productId: null,
      }),
    ).toBe(true)
  })

  test('crew has cute individual names with no Nomkin suffix and humanizes raw UUID job titles & errors', () => {
    const names = NOMKIN_STAFF_LIST.map((m) => m.name)
    expect(names).toEqual(expect.arrayContaining(['Pip', 'Miso', 'Scout', 'Snap', 'Dash', 'Quill']))
    for (const n of names) {
      expect(n.toLowerCase()).not.toContain('nomkin')
    }
    expect(staffForJobType('research_product').name).toBe('Scout')
    expect(staffForJobType('solidify_log').name).toBe('Miso')
    expect(humanizeJobTitle('Researching food log 767c7672')).toBe('your meal')
    expect(humanizeJobTitle('Researching "Homemade chicken salad"')).toBe('Homemade chicken salad')
    expect(friendlyJobError('HTTP 401 invalid_api_key')).toContain('401')
    expect(friendlyJobError('STAGE_A timed out')).toContain('timed out')
  })
})
