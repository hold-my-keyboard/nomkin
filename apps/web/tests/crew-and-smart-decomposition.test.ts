import { describe, expect, test } from 'bun:test'
import {
  LogDecompositionPlanSchema,
  heuristicDecomposeCapture,
  normalizeStageAPlanJson,
} from '@meal-plan/domain'
import {
  NOMKIN_STAFF,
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

  test('heuristicDecomposeCapture handles messy comma-separated tortilla macro specs + homemade chicken salad (dukes) + heavy wrap cue', () => {
    const raw =
      '8": tortilla 10 g protein, 110 calories, 8g fiber, with home made chicken salad with light mayonaise (dukes), heavy full filled 10" tortilla.'
    const plan = heuristicDecomposeCapture(raw)
    expect(plan.entries).toHaveLength(1)
    expect(plan.entries[0]?.entryKind).toBe('meal')

    const comps = plan.entries[0]!.components
    const names = comps.map((c) => c.name.toLowerCase())

    // NEVER create fake ingredients named "calories" or "fiber", and NEVER duplicate the tortilla!
    expect(names).not.toContain('calories')
    expect(names).not.toContain('fiber')
    expect(names).not.toContain('protein')
    expect(names.filter((n) => n.includes('tortilla'))).toHaveLength(1)

    // All 3 macro locks (10g protein, 110 kcal, 8g fiber) attached cleanly to the ONE tortilla!
    const tortilla = comps.find((c) => c.name.toLowerCase().includes('tortilla'))!
    expect(tortilla).toBeTruthy()
    const lockFields = tortilla.userConstraints.map((c) => `${c.field}:${c.value}`)
    expect(lockFields).toEqual(expect.arrayContaining(['proteinG:10', 'calories:110', 'fiberG:8']))

    // Chicken + Duke's light mayo extracted cleanly with generous ("heavy full filled") portion scaling!
    const chicken = comps.find((c) => c.name.toLowerCase().includes('chicken'))!
    expect(chicken).toBeTruthy()
    expect(chicken.isAmbiguous).toBe(false)
    expect(chicken.quantity).toBeGreaterThan(4)

    const mayo = comps.find((c) => c.name.toLowerCase().includes('mayonnaise'))!
    expect(mayo).toBeTruthy()
    expect(mayo.brandHint).toBe("Duke's")
    expect(mayo.isAmbiguous).toBe(false)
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

  test('verified or estimated items without a branded SKU never trigger brand nagging', () => {
    expect(
      itemNeedsBrand({
        isAmbiguous: false,
        enrichmentStatus: 'verified',
        productId: null,
      }),
    ).toBe(false)
    expect(
      itemNeedsBrand({
        isAmbiguous: false,
        enrichmentStatus: 'estimated',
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

  test('all 8 crew members have distinct matching pixel-art sprites and humanized labels', () => {
    const names = NOMKIN_STAFF_LIST.map((m) => m.name)
    expect(names).toEqual(expect.arrayContaining(['Pip', 'Miso', 'Scout', 'Snap', 'Dash', 'Quill', 'Bolt', 'Tally']))
    for (const n of names) {
      expect(n.toLowerCase()).not.toContain('nomkin')
    }
    const sprites = new Set(NOMKIN_STAFF_LIST.map((m) => m.sprite))
    expect(sprites.size).toBe(NOMKIN_STAFF_LIST.length)
    expect(NOMKIN_STAFF.coach.sprite).toBe('/brand/staff/coach.png')
    expect(NOMKIN_STAFF.keeper.sprite).toBe('/brand/staff/keeper.png')
    expect(staffForJobType('research_product').name).toBe('Scout')
    expect(staffForJobType('solidify_log').name).toBe('Miso')
    expect(humanizeJobTitle('Researching food log 767c7672')).toBe('your meal')
    expect(humanizeJobTitle('Researching "Homemade chicken salad"')).toBe('Homemade chicken salad')
    expect(friendlyJobError('HTTP 401 invalid_api_key')).toContain('401')
    expect(friendlyJobError('STAGE_A timed out')).toContain('timed out')
  })
})
