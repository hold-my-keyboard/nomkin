import { describe, expect, test } from 'bun:test'
import {
  containsMedicalConditionTerm,
  type DietaryInstructions,
} from '@meal-plan/domain'
import type { AgentsProxyResult } from '../src/lib/server/agents-proxy'
import {
  buildMealPlanGenerationPrompt,
  generateMemberDietaryInstructions,
  haveDietaryInputsChanged,
  syncDailyTargetLimitsInDietaryInstructions,
} from '../src/lib/server/dietary-instructions'

describe('Pass 1 generateMemberDietaryInstructions (apps/web)', () => {
  test('compiles deterministically without calling agents when medicalNotes is empty', async () => {
    let called = false
    const fakeCallAgents = async () => {
      called = true
      return { ok: true, status: 200, data: {} }
    }

    const result = await generateMemberDietaryInstructions(
      {
        householdId: '11111111-1111-4111-8111-111111111111',
        member: {
          role: 'adult',
          goalKind: 'maintain',
          dailyCalorieTarget: 2100,
          dailyProteinTargetG: 150,
          dailyCarbsTargetG: 140,
          dailyFiberTargetG: 32,
          allergies: ['peanuts', 'tree nuts'],
          dislikes: ['olives'],
          medicalNotes: [],
          dietaryPreferences: ['high protein'],
          diabetesProfileJson: {
            diabetesType: 'type1',
            perMealCarbTargetG: 45,
            snackCarbTargetG: 15,
            maxAddedSugarG: 20,
          },
        },
      },
      { callAgents: fakeCallAgents as never },
    )

    expect(called).toBe(false)
    expect(result.exclusions).toEqual(['peanuts', 'tree nuts'])
    expect(result.limits).toContainEqual({
      nutrient: 'carbohydrates',
      direction: 'max',
      amount: 45,
      unit: 'g',
      period: 'per_meal',
    })
    expect(result.limits).toContainEqual({
      nutrient: 'added_sugar',
      direction: 'max',
      amount: 20,
      unit: 'g',
      period: 'per_day',
    })
    expect(result.preferences).toContain('low added sugar')
    expect(result.preferences).toContain('avoid olives')
    for (const text of [...result.exclusions, ...result.preferences, ...result.limits.map((l) => l.nutrient)]) {
      expect(containsMedicalConditionTerm(text)).toBe(false)
    }
  })

  test('falls back seamlessly to deterministic structured instructions when agents service is offline', async () => {
    let receivedPath = ''
    let receivedBody: unknown = null

    const offlineAgents = async (
      path: string,
      options?: { method?: string; body?: unknown; timeoutMs?: number },
    ): Promise<AgentsProxyResult<Record<string, unknown>>> => {
      receivedPath = path
      receivedBody = options?.body
      return {
        ok: false,
        status: 503,
        offline: true,
        error: 'Agents service unreachable',
      }
    }

    const result = await generateMemberDietaryInstructions(
      {
        householdId: '11111111-1111-4111-8111-111111111111',
        member: {
          role: 'adult',
          goalKind: 'maintain',
          allergies: ['shellfish', 'celiac disease'],
          medicalNotes: ['Type 1 diabetes, watch sodium under 2000mg/day, avoid grapefruit'],
          dietaryPreferences: ['Mediterranean style', 'diabetic friendly'],
          diabetesProfileJson: {
            diabetesType: 'type1',
            perMealCarbTargetG: 40,
          },
        },
      },
      { callAgents: offlineAgents as never },
    )

    expect(receivedPath).toBe('/api/agents/synthesize-dietary-instructions')
    // Must pass a plain object (not double-JSON-stringified) since callAgentsJson stringifies body
    expect(typeof receivedBody).toBe('object')
    expect((receivedBody as Record<string, unknown>).householdId).toBe(
      '11111111-1111-4111-8111-111111111111',
    )
    expect((receivedBody as Record<string, unknown>).scope).toBe(
      'household:11111111-1111-4111-8111-111111111111',
    )

    expect(result.exclusions).toEqual(['shellfish', 'gluten', 'wheat', 'barley', 'rye'])
    expect(result.exclusions).not.toContain('celiac disease')
    expect(result.preferences).toContain('strict gluten-free preparation')
    expect(result.preferences).toContain('Mediterranean style')
    expect(result.preferences).not.toContain('diabetic friendly')
    expect(result.limits).toContainEqual({
      nutrient: 'carbohydrates',
      direction: 'max',
      amount: 40,
      unit: 'g',
      period: 'per_meal',
    })
  })

  test('merges Pass 1 agent synthesis and strips any leaked medical condition terms', async () => {
    const mockAgents = async (): Promise<
      AgentsProxyResult<{ ok: boolean; dietaryInstructions: DietaryInstructions }>
    > => ({
      ok: true,
      status: 200,
      data: {
        ok: true,
        dietaryInstructions: {
          exclusions: ['grapefruit', 'gluten for celiac'],
          limits: [
            {
              nutrient: 'sodium',
              direction: 'max',
              amount: 2000,
              unit: 'mg',
              period: 'per_day',
            },
            {
              nutrient: 'glucose',
              direction: 'max',
              amount: 180,
              unit: 'mg',
              period: 'per_day',
            },
          ],
          preferences: ['low sodium herbs', 'manage Type 1 diabetes with Humalog'],
        },
      },
    })

    const result = await generateMemberDietaryInstructions(
      {
        householdId: '22222222-2222-4222-8222-222222222222',
        member: {
          role: 'adult',
          allergies: ['peanuts'],
          medicalNotes: ['Hypertension, keep sodium under 2000mg, avoid grapefruit'],
        },
      },
      { callAgents: mockAgents as never },
    )

    expect(result.exclusions).toContain('peanuts')
    expect(result.exclusions).toContain('grapefruit')
    expect(result.exclusions).not.toContain('gluten for celiac')
    expect(result.limits).toContainEqual({
      nutrient: 'sodium',
      direction: 'max',
      amount: 2000,
      unit: 'mg',
      period: 'per_day',
    })
    expect(result.limits.some((l) => l.nutrient === 'glucose')).toBe(false)
    expect(result.preferences).toContain('low sodium herbs')
    expect(result.preferences).not.toContain('manage Type 1 diabetes with Humalog')
  })

  test('preserves existingInstructions when household provider is unavailable or call rejects', async () => {
    const existingInstructions: DietaryInstructions = {
      exclusions: ['peanuts', 'grapefruit'],
      limits: [
        {
          nutrient: 'sodium',
          direction: 'max',
          amount: 1800,
          unit: 'mg',
          period: 'per_day',
        },
      ],
      preferences: ['manual clinician note: keep dinner under 30g net carbs'],
    }

    const unavailableAgents = async (): Promise<
      AgentsProxyResult<{
        ok: boolean
        dietaryInstructions: DietaryInstructions
        householdProviderUnavailable: boolean
        synthesizedWithLlm: boolean
      }>
    > => ({
      ok: true,
      status: 200,
      data: {
        ok: true,
        householdProviderUnavailable: true,
        synthesizedWithLlm: false,
        dietaryInstructions: {
          exclusions: ['peanuts'],
          limits: [],
          preferences: [],
        },
      },
    })

    const preservedOnUnavailable = await generateMemberDietaryInstructions(
      {
        householdId: '33333333-3333-4333-8333-333333333333',
        member: {
          role: 'adult',
          allergies: ['peanuts'],
          medicalNotes: ['Hypertension, keep sodium under 1800mg, avoid grapefruit'],
        },
        existingInstructions,
      },
      { callAgents: unavailableAgents as never },
    )

    expect(preservedOnUnavailable).toEqual(existingInstructions)

    const rejectingAgents = async (): Promise<AgentsProxyResult<Record<string, unknown>>> => {
      throw new Error('Network timeout')
    }

    const preservedOnReject = await generateMemberDietaryInstructions(
      {
        householdId: '33333333-3333-4333-8333-333333333333',
        member: {
          role: 'adult',
          allergies: ['peanuts'],
          medicalNotes: ['Hypertension, keep sodium under 1800mg, avoid grapefruit'],
        },
        existingInstructions,
      },
      { callAgents: rejectingAgents as never },
    )

    expect(preservedOnReject).toEqual(existingInstructions)
  })

  test('never calls agents with site scope and preserves existingInstructions when only site scope is given', async () => {
    let called = false
    const spyAgents = async () => {
      called = true
      return { ok: true, status: 200, data: {} }
    }

    const existingInstructions: DietaryInstructions = {
      exclusions: ['grapefruit'],
      limits: [],
      preferences: ['low sodium'],
    }

    const result = await generateMemberDietaryInstructions(
      {
        scope: 'site',
        member: {
          role: 'adult',
          medicalNotes: ['Hypertension, avoid grapefruit'],
        },
        existingInstructions,
      },
      { callAgents: spyAgents as never },
    )

    expect(called).toBe(false)
    expect(result).toEqual(existingInstructions)
  })

  test('maps celiac in allergies to gluten/wheat/barley/rye without leaking celiac when agents is offline and no existingInstructions', async () => {
    let called = false
    const offlineAgents = async (): Promise<AgentsProxyResult<Record<string, unknown>>> => {
      called = true
      return {
        ok: false,
        status: 503,
        offline: true,
        error: 'Agents service offline',
      }
    }

    const result = await generateMemberDietaryInstructions(
      {
        householdId: '44444444-4444-4444-8444-444444444444',
        member: {
          role: 'adult',
          allergies: ['celiac'],
          medicalNotes: [],
        },
        existingInstructions: null,
      },
      { callAgents: offlineAgents as never },
    )

    expect(called).toBe(true)
    expect(result.exclusions).toEqual(['gluten', 'wheat', 'barley', 'rye'])
    expect(result.exclusions).not.toContain('celiac')
    expect(result.preferences).toContain('strict gluten-free preparation')
    for (const text of [...result.exclusions, ...result.preferences]) {
      expect(containsMedicalConditionTerm(text)).toBe(false)
    }
  })
})

describe('haveDietaryInputsChanged (apps/web)', () => {
  const existingAdult = {
    role: 'adult',
    goalKind: 'maintain',
    birthYear: 1990,
    birthDate: null,
    allergies: ['peanuts'],
    dislikes: ['olives'],
    medicalNotes: ['Keep sodium under 2000mg'],
    dietaryPreferences: ['high protein'],
    diabetesProfileJson: {
      diabetesType: 'type1' as const,
      perMealCarbTargetG: 45,
      snackCarbTargetG: 15,
      maxAddedSugarG: 20,
    },
    dailyCalorieTarget: 2100,
    dailyProteinTargetG: 150,
    dailyCarbsTargetG: 140,
    dailyFatTargetG: 65,
    dailyFiberTargetG: 32,
  }

  test('returns false for weigh-in updates (weightKg + recalculateTargets)', () => {
    expect(
      haveDietaryInputsChanged(existingAdult, {
        weightKg: 78.5,
        bodyFatPct: 18,
        recalculateTargets: true,
      }),
    ).toBe(false)
  })

  test('returns false for profile saves sending identical birthYear, goalKind, diabetesProfileJson, and dietary arrays', () => {
    expect(
      haveDietaryInputsChanged(existingAdult, {
        birthYear: 1990,
        goalKind: 'maintain',
        activityLevel: 'active',
        heightCm: 180,
        weightKg: 79,
        allergies: ['peanuts'],
        dislikes: ['olives'],
        medicalNotes: ['Keep sodium under 2000mg'],
        dietaryPreferences: ['high protein'],
        diabetesProfileJson: {
          diabetesType: 'type1',
          glucoseUnit: 'mg/dL',
          targetLowMgDl: 70,
          targetHighMgDl: 180,
          urgentLowMgDl: 54,
          veryHighMgDl: 250,
          preMealTargetHighMgDl: 130,
          postMealTargetHighMgDl: 180,
          perMealCarbTargetG: 45,
          snackCarbTargetG: 15,
          maxAddedSugarG: 20,
          carbChoiceGrams: 15,
          showNetCarbs: true,
          rapidInsulinName: null,
          basalInsulinName: null,
          deliveryMethod: null,
          careTeamRefNotes: null,
          emergencyNotes: null,
        },
        recalculateTargets: true,
        customTargetOverrides: null,
      }),
    ).toBe(false)

    // Identical customTargetOverrides values also do not trigger regeneration
    expect(
      haveDietaryInputsChanged(existingAdult, {
        recalculateTargets: false,
        customTargetOverrides: {
          dailyCalorieTarget: 2100,
          dailyProteinTargetG: 150,
          dailyCarbsTargetG: 140,
          dailyFatTargetG: 70, // fat is not part of dietary instruction limits
          dailyFiberTargetG: 32,
        },
      }),
    ).toBe(false)

    // Changing adult goalKind between non-child goals or adult birthYear does not trigger regeneration
    expect(
      haveDietaryInputsChanged(existingAdult, {
        birthYear: 1989,
        goalKind: 'lose_slow',
        recalculateTargets: true,
      }),
    ).toBe(false)
  })

  test('returns true when allergies, medicalNotes, diabetesProfileJson.perMealCarbTargetG, customTargetOverrides.dailyCarbsTargetG, or child boundary change', () => {
    expect(
      haveDietaryInputsChanged(existingAdult, {
        allergies: ['peanuts', 'shellfish'],
      }),
    ).toBe(true)

    expect(
      haveDietaryInputsChanged(existingAdult, {
        medicalNotes: ['Keep sodium under 1500mg'],
      }),
    ).toBe(true)

    expect(
      haveDietaryInputsChanged(existingAdult, {
        diabetesProfileJson: {
          ...existingAdult.diabetesProfileJson,
          perMealCarbTargetG: 60,
        },
      }),
    ).toBe(true)

    expect(
      haveDietaryInputsChanged(existingAdult, {
        recalculateTargets: false,
        customTargetOverrides: {
          dailyCalorieTarget: 2100,
          dailyProteinTargetG: 150,
          dailyCarbsTargetG: 120,
          dailyFiberTargetG: 32,
        },
      }),
    ).toBe(true)

    // Crossing the <18 child boundary or child_growth triggers regeneration
    expect(
      haveDietaryInputsChanged(existingAdult, {
        birthYear: new Date().getUTCFullYear() - 10,
      }),
    ).toBe(true)

    expect(
      haveDietaryInputsChanged(existingAdult, {
        goalKind: 'child_growth',
      }),
    ).toBe(true)
  })
})

describe('syncDailyTargetLimitsInDietaryInstructions (apps/web)', () => {
  test('updates only the four daily target limits after a weigh-in while preserving exclusions, preferences, and custom limits', () => {
    const stored: DietaryInstructions = {
      exclusions: ['peanuts', 'grapefruit'],
      limits: [
        {
          nutrient: 'carbohydrates',
          direction: 'max',
          amount: 45,
          unit: 'g',
          period: 'per_meal',
        },
        {
          nutrient: 'carbohydrates',
          direction: 'max',
          amount: 15,
          unit: 'g',
          period: 'per_snack',
        },
        {
          nutrient: 'added_sugar',
          direction: 'max',
          amount: 20,
          unit: 'g',
          period: 'per_day',
        },
        {
          nutrient: 'sodium',
          direction: 'max',
          amount: 1800,
          unit: 'mg',
          period: 'per_day',
        },
        {
          nutrient: 'calories',
          direction: 'target',
          amount: 2100,
          unit: 'kcal',
          period: 'per_day',
        },
        {
          nutrient: 'protein',
          direction: 'target',
          amount: 150,
          unit: 'g',
          period: 'per_day',
        },
        {
          nutrient: 'carbohydrates',
          direction: 'max',
          amount: 140,
          unit: 'g',
          period: 'per_day',
        },
        {
          nutrient: 'fiber',
          direction: 'min',
          amount: 32,
          unit: 'g',
          period: 'per_day',
        },
      ],
      preferences: ['manual clinician note: keep dinner light', 'Mediterranean herbs'],
    }

    const memberAfterWeighIn = {
      role: 'adult',
      goalKind: 'lose_slow',
      dailyCalorieTarget: 1920,
      dailyProteinTargetG: 142,
      dailyCarbsTargetG: 128,
      dailyFiberTargetG: 29,
      diabetesProfileJson: {
        diabetesType: 'type1' as const,
        perMealCarbTargetG: 45,
        snackCarbTargetG: 15,
        maxAddedSugarG: 20,
      },
    }

    const synced = syncDailyTargetLimitsInDietaryInstructions(stored, memberAfterWeighIn)

    // Manual exclusions & preferences stay completely intact
    expect(synced.exclusions).toEqual(['peanuts', 'grapefruit'])
    expect(synced.preferences).toEqual([
      'manual clinician note: keep dinner light',
      'Mediterranean herbs',
    ])

    // Per-meal/per-snack/added_sugar/sodium limits stay completely intact
    expect(synced.limits).toContainEqual({
      nutrient: 'carbohydrates',
      direction: 'max',
      amount: 45,
      unit: 'g',
      period: 'per_meal',
    })
    expect(synced.limits).toContainEqual({
      nutrient: 'carbohydrates',
      direction: 'max',
      amount: 15,
      unit: 'g',
      period: 'per_snack',
    })
    expect(synced.limits).toContainEqual({
      nutrient: 'added_sugar',
      direction: 'max',
      amount: 20,
      unit: 'g',
      period: 'per_day',
    })
    expect(synced.limits).toContainEqual({
      nutrient: 'sodium',
      direction: 'max',
      amount: 1800,
      unit: 'mg',
      period: 'per_day',
    })

    // Daily macro targets are updated to the new post-weigh-in values (old values gone)
    expect(synced.limits).toContainEqual({
      nutrient: 'calories',
      direction: 'target',
      amount: 1920,
      unit: 'kcal',
      period: 'per_day',
    })
    expect(synced.limits).toContainEqual({
      nutrient: 'protein',
      direction: 'target',
      amount: 142,
      unit: 'g',
      period: 'per_day',
    })
    expect(synced.limits).toContainEqual({
      nutrient: 'carbohydrates',
      direction: 'max',
      amount: 128,
      unit: 'g',
      period: 'per_day',
    })
    expect(synced.limits).toContainEqual({
      nutrient: 'fiber',
      direction: 'min',
      amount: 29,
      unit: 'g',
      period: 'per_day',
    })
    expect(synced.limits.some((l) => l.nutrient === 'calories' && l.amount === 2100)).toBe(false)
    expect(synced.limits.some((l) => l.nutrient === 'protein' && l.amount === 150)).toBe(false)
    expect(
      synced.limits.some(
        (l) => l.nutrient === 'carbohydrates' && l.period === 'per_day' && l.amount === 140,
      ),
    ).toBe(false)
    expect(synced.limits.some((l) => l.nutrient === 'fiber' && l.amount === 32)).toBe(false)

    // Meal-plan prompt now has consistent targets between targets= and dietaryInstructions=
    const prompt = buildMealPlanGenerationPrompt({
      days: 7,
      weekStart: '2026-12-28',
      members: [
        {
          id: 'member-bill',
          displayName: 'Bill',
          ...memberAfterWeighIn,
          dietaryInstructionsJson: synced,
        },
      ],
      cookbook: [],
      deals: [],
      seasonalProduce: ['broccoli'],
    })
    expect(prompt).toContain('targets=1920 kcal / 142g P / 128g C / 29g fiber')
    expect(prompt).toContain('target 1920 kcal calories per day')
    expect(prompt).toContain('at most 128 g carbohydrates per day')
    expect(prompt).toContain('at most 1800 mg sodium per day')
    expect(prompt).not.toContain('2100 kcal')
    expect(prompt).not.toContain('140 g carbohydrates per day')
  })

  test('never keeps daily calorie-deficit limits on child profiles', () => {
    const synced = syncDailyTargetLimitsInDietaryInstructions(
      {
        exclusions: ['tree nuts'],
        limits: [
          { nutrient: 'calories', direction: 'target', amount: 1500, unit: 'kcal', period: 'per_day' },
          { nutrient: 'sodium', direction: 'max', amount: 1500, unit: 'mg', period: 'per_day' },
        ],
        preferences: ['kid friendly'],
      },
      {
        role: 'child',
        goalKind: 'child_growth',
        dailyCalorieTarget: 1600,
        dailyProteinTargetG: 45,
        dailyCarbsTargetG: 190,
        dailyFiberTargetG: 22,
      },
    )

    expect(synced.exclusions).toEqual(['tree nuts'])
    expect(synced.preferences).toEqual(['kid friendly'])
    expect(synced.limits).toEqual([
      { nutrient: 'sodium', direction: 'max', amount: 1500, unit: 'mg', period: 'per_day' },
    ])
  })
})

describe('Pass 2 buildMealPlanGenerationPrompt (apps/web)', () => {
  test('never leaks medical condition names, glucose targets, or care-team notes into meal-planner prompt', () => {
    const prompt = buildMealPlanGenerationPrompt({
      days: 7,
      weekStart: '2026-12-28',
      members: [
        {
          id: 'member-bill',
          displayName: 'Bill',
          role: 'adult',
          goalKind: 'maintain',
          dailyCalorieTarget: 2200,
          dailyProteinTargetG: 160,
          dailyCarbsTargetG: 135,
          dailyFiberTargetG: 34,
          allergies: ['peanuts', 'celiac'],
          dislikes: ['mushrooms'],
          dietaryPreferences: ['high protein', 'diabetic friendly'],
          diabetesProfileJson: {
            diabetesType: 'type1',
            targetLowMgDl: 70,
            targetHighMgDl: 180,
            preMealTargetHighMgDl: 130,
            postMealTargetHighMgDl: 180,
            perMealCarbTargetG: 45,
            snackCarbTargetG: 15,
            maxAddedSugarG: 20,
            rapidInsulinName: 'Humalog',
            basalInsulinName: 'Lantus',
            careTeamRefNotes: 'Pre-bolus 15 min before dinner per Dr. Smith',
            emergencyNotes: 'Baqsimi glucagon in pantry',
          },
          dietaryInstructionsJson: null,
        },
        {
          id: 'member-leo',
          displayName: 'Leo',
          role: 'child',
          goalKind: 'child_growth',
          birthYear: 2018,
          dailyCalorieTarget: null,
          dailyProteinTargetG: 45,
          dailyCarbsTargetG: 190,
          dailyFiberTargetG: 22,
          allergies: [],
          dislikes: ['olives'],
          dietaryPreferences: [],
          diabetesProfileJson: null,
          dietaryInstructionsJson: {
            exclusions: ['tree nuts'],
            limits: [],
            preferences: ['growth-positive balanced family portions'],
          },
        },
      ],
      cookbook: [
        {
          title: 'Lemon Herb Chicken Bowl',
          effortLevel: 'weeknight_30',
          caloriesPerServing: 520,
          proteinPerServingG: 46,
          carbsPerServingG: 38,
          fiberPerServingG: 7,
          addedSugarPerServingG: 2,
        },
      ],
      deals: [{ title: 'Organic Broccoli Crowns', dealPriceCents: 249 }],
      seasonalProduce: ['broccoli', 'sweet potatoes', 'citrus'],
      kidFriendly: true,
    })

    // Must contain condition-free dietary instructions & per-member differentiation guidance
    expect(prompt).toContain('Exclusions (strict): no peanuts')
    expect(prompt).toContain('at most 45 g carbohydrates per meal')
    expect(prompt).toContain('at most 20 g added sugar per day')
    expect(prompt).toContain('Exclusions (strict): no tree nuts')
    expect(prompt).toContain('PER-MEMBER NUTRITION & PORTION DIFFERENTIATION REQUIREMENTS:')
    expect(prompt).toContain('memberTweaksJson')

    // Must NEVER leak raw medical conditions, BG targets, medications, or care-team notes
    expect(containsMedicalConditionTerm(prompt)).toBe(false)
    expect(prompt.toLowerCase()).not.toContain('diabetes')
    expect(prompt.toLowerCase()).not.toContain('diabetic')
    expect(prompt.toLowerCase()).not.toContain('type 1')
    expect(prompt.toLowerCase()).not.toContain('mg/dl')
    expect(prompt.toLowerCase()).not.toContain('target bg')
    expect(prompt.toLowerCase()).not.toContain('humalog')
    expect(prompt.toLowerCase()).not.toContain('lantus')
    expect(prompt.toLowerCase()).not.toContain('pre-bolus')
    expect(prompt.toLowerCase()).not.toContain('glucagon')
    expect(prompt.toLowerCase()).not.toContain('celiac')
    expect(prompt.toLowerCase()).not.toContain('glycemic')
  })

  test('prefers stored sanitized dietaryInstructionsJson and omits carb differentiation when no limits exist', () => {
    const prompt = buildMealPlanGenerationPrompt({
      days: 5,
      weekStart: '2026-12-28',
      members: [
        {
          id: 'member-mom',
          displayName: 'Sarah',
          role: 'owner',
          goalKind: 'maintain',
          dailyCalorieTarget: 1900,
          dailyProteinTargetG: 130,
          dailyCarbsTargetG: 190,
          dailyFiberTargetG: 30,
          dietaryInstructionsJson: {
            exclusions: ['sesame'],
            limits: [
              {
                nutrient: 'sodium',
                direction: 'max',
                amount: 2200,
                unit: 'mg',
                period: 'per_day',
              },
            ],
            preferences: ['Mediterranean flavors'],
          },
        },
      ],
      cookbook: [],
      deals: [],
      seasonalProduce: ['kale', 'apples'],
    })

    expect(prompt).toContain('Exclusions (strict): no sesame')
    expect(prompt).toContain('at most 2200 mg sodium per day')
    expect(prompt).toContain('Mediterranean flavors')
    expect(prompt).not.toContain('PER-MEMBER NUTRITION & PORTION DIFFERENTIATION REQUIREMENTS:')
    expect(containsMedicalConditionTerm(prompt)).toBe(false)
  })
})
