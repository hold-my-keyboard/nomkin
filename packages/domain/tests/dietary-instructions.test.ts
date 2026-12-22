import { describe, expect, test } from 'bun:test'
import {
  compileStructuredDietaryInstructions,
  containsMedicalConditionTerm,
  DietaryInstructionsSchema,
  extractConditionTermsFromAllergies,
  formatDietaryInstructionsForPrompt,
  MealPlanMemberTweakSchema,
  mergeDietaryInstructions,
  resolveEffectiveDietaryInstructions,
  sanitizeDietaryInstructions,
} from '../src/index'

describe('MealPlanMemberTweakSchema portion range parity (0..20)', () => {
  test('accepts stored portions of 0, 0.5, 8, and 20 and rejects out-of-range values', () => {
    expect(MealPlanMemberTweakSchema.safeParse({ portionMultiplier: 0, carbSwap: 'skip starch' }).success).toBe(true)
    expect(MealPlanMemberTweakSchema.safeParse({ portionMultiplier: 8, platingNote: 'family batch' }).success).toBe(true)
    expect(MealPlanMemberTweakSchema.safeParse({ portionMultiplier: 20 }).success).toBe(true)
    expect(MealPlanMemberTweakSchema.safeParse({ portionMultiplier: -0.1 }).success).toBe(false)
    expect(MealPlanMemberTweakSchema.safeParse({ portionMultiplier: 20.1 }).success).toBe(false)
  })
})

describe('Dietary Instructions (Pass 1 deterministic compilation & condition-name filtering)', () => {
  test('compiles allergies, dislikes, diabetes limits, macro targets, and preferences without naming conditions', () => {
    const instructions = compileStructuredDietaryInstructions({
      role: 'adult',
      goalKind: 'maintain',
      dailyCalorieTarget: 2100,
      dailyProteinTargetG: 140,
      dailyCarbsTargetG: 150,
      dailyFiberTargetG: 35,
      allergies: ['peanuts', 'tree nuts'],
      dislikes: ['olives'],
      dietaryPreferences: ['high protein', 'Type 1 diabetic friendly', 'low sodium'],
      diabetesProfileJson: {
        diabetesType: 'type1',
        targetLowMgDl: 70,
        targetHighMgDl: 180,
        perMealCarbTargetG: 45,
        snackCarbTargetG: 15,
        maxAddedSugarG: 20,
        rapidInsulinName: 'Humalog',
        careTeamRefNotes: 'Type 1 insulin ratio 1:10',
      },
    })

    expect(instructions.exclusions).toEqual(['peanuts', 'tree nuts'])
    expect(instructions.limits).toEqual(
      expect.arrayContaining([
        { nutrient: 'carbohydrates', direction: 'max', amount: 45, unit: 'g', period: 'per_meal' },
        { nutrient: 'carbohydrates', direction: 'max', amount: 15, unit: 'g', period: 'per_snack' },
        { nutrient: 'added_sugar', direction: 'max', amount: 20, unit: 'g', period: 'per_day' },
        { nutrient: 'carbohydrates', direction: 'max', amount: 150, unit: 'g', period: 'per_day' },
        { nutrient: 'fiber', direction: 'min', amount: 35, unit: 'g', period: 'per_day' },
      ]),
    )
    expect(instructions.preferences).toContain('avoid olives')
    expect(instructions.preferences).toContain('high protein')
    expect(instructions.preferences).toContain('low sodium')
    expect(instructions.preferences).toContain('low added sugar')
    // Must strip condition names like "Type 1 diabetic friendly"
    expect(instructions.preferences.some((p) => /diabet|insulin|humalog|t1d|glucose/i.test(p))).toBe(false)

    const formatted = formatDietaryInstructionsForPrompt(instructions)
    expect(formatted).toContain('no peanuts, no tree nuts')
    expect(formatted).toContain('at most 45 g carbohydrates per meal')
    expect(formatted).not.toMatch(/diabet|insulin|humalog|t1d|glucose/i)
  })

  test('sanitizeDietaryInstructions and mergeDietaryInstructions reject condition terms and enforce fixed schema', () => {
    expect(containsMedicalConditionTerm('This person has Type 1 diabetes')).toBe(true)
    expect(containsMedicalConditionTerm('celiac safe')).toBe(true)
    expect(containsMedicalConditionTerm('avoid gluten')).toBe(false)
    expect(containsMedicalConditionTerm('low sodium')).toBe(false)

    const structured = compileStructuredDietaryInstructions({
      allergies: ['shellfish'],
    })
    const merged = mergeDietaryInstructions(structured, {
      exclusions: ['gluten', 'diabetes sugar'],
      limits: [
        { nutrient: 'sodium', direction: 'max', amount: 1500, unit: 'mg', period: 'per_day' },
        { nutrient: 'glucose', direction: 'max', amount: 180, unit: 'mg', period: 'per_day' },
        { nutrient: 'blood_sugar', direction: 'max', amount: 180, unit: 'mg', period: 'per_day' },
      ],
      preferences: ['low saturated fat', 'patient takes metformin'],
    })

    expect(DietaryInstructionsSchema.safeParse(merged).success).toBe(true)
    expect(merged.exclusions).toEqual(['shellfish', 'gluten'])
    expect(merged.limits).toEqual([
      { nutrient: 'sodium', direction: 'max', amount: 1500, unit: 'mg', period: 'per_day' },
    ])
    expect(merged.preferences).toEqual(['low saturated fat'])
  })

  test('resolveEffectiveDietaryInstructions prefers sanitized stored instructions over compiled defaults', () => {
    const effective = resolveEffectiveDietaryInstructions({
      allergies: ['peanuts'],
      dietaryInstructionsJson: {
        exclusions: ['peanuts', 'sesame'],
        limits: [{ nutrient: 'carbohydrates', direction: 'max', amount: 40, unit: 'g', period: 'per_meal' }],
        preferences: ['low added sugar', 'Type 1 diabetes'],
      },
    })

    expect(effective.exclusions).toEqual(['peanuts', 'sesame'])
    expect(effective.limits).toHaveLength(1)
    expect(effective.limits[0]!.amount).toBe(40)
    expect(effective.preferences).toEqual(['low added sugar'])
  })

  test('maps conditions entered in allergies (e.g. celiac, ibs, hypertension) to dietary restrictions without leaking condition names', () => {
    const condTerms = extractConditionTermsFromAllergies(['peanuts', 'celiac', 'IBS'])
    expect(condTerms).toEqual(['celiac', 'IBS'])

    const compiled = compileStructuredDietaryInstructions({
      allergies: ['peanuts', 'celiac', 'hypertension'],
    })
    expect(compiled.exclusions).toEqual(expect.arrayContaining(['peanuts', 'gluten', 'wheat', 'barley', 'rye']))
    expect(compiled.exclusions.some((e) => /celiac|hypertension/i.test(e))).toBe(false)
    expect(compiled.limits).toEqual(
      expect.arrayContaining([{ nutrient: 'sodium', direction: 'max', amount: 1500, unit: 'mg', period: 'per_day' }]),
    )
    expect(compiled.preferences).toContain('strict gluten-free preparation')
    expect(compiled.preferences).toContain('low sodium')
  })

  test('sanitizeDietaryInstructions handles invalid/malformed inputs safely', () => {
    expect(sanitizeDietaryInstructions(null)).toEqual({ exclusions: [], limits: [], preferences: [] })
    expect(sanitizeDietaryInstructions({ exclusions: [123, '  ', 'soy'] })).toEqual({
      exclusions: ['soy'],
      limits: [],
      preferences: [],
    })
  })
})
