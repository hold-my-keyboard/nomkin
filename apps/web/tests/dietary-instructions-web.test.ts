import { describe, expect, test } from 'bun:test'
import {
  containsMedicalConditionTerm,
  type DietaryInstructions,
} from '@meal-plan/domain'
import type { AgentsProxyResult } from '../src/lib/server/agents-proxy'
import {
  buildMealPlanGenerationPrompt,
  generateMemberDietaryInstructions,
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

    expect(result.exclusions).toEqual(['shellfish'])
    expect(result.exclusions).not.toContain('celiac disease')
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
