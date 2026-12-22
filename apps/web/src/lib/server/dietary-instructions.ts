import {
  compileStructuredDietaryInstructions,
  formatDietaryInstructionsForPrompt,
  formatDietaryLimit,
  mergeDietaryInstructions,
  resolveEffectiveDietaryInstructions,
  type DietaryInstructions,
  type MemberProfileForDietaryInstructions,
} from '@meal-plan/domain'
import { callAgentsJson } from './agents-proxy'
import { householdScope, type SecretScope } from './providers'

export type MemberWithMedicalNotes = MemberProfileForDietaryInstructions & {
  medicalNotes?: string[] | null
}

/**
 * Pass 1 dietary instructions generator.
 *
 * Always computes deterministic condition-free instructions from structured
 * profile fields first. When free-text `medicalNotes` are present, makes a
 * best-effort call to the agents service's toolless synthesis endpoint and
 * merges + sanitizes the result via Zod and the medical-term blocklist.
 * If the agents service is offline or errors, seamlessly falls back to the
 * deterministic structured instructions so saving a member profile never fails.
 */
export async function generateMemberDietaryInstructions(
  params: {
    member: MemberWithMedicalNotes
    householdId?: string | null
    scope?: SecretScope
  },
  deps?: {
    callAgents?: typeof callAgentsJson
  },
): Promise<DietaryInstructions> {
  const structured = compileStructuredDietaryInstructions(params.member)
  const hasMedicalNotes = (params.member.medicalNotes ?? []).some(
    (note) => typeof note === 'string' && note.trim().length > 0,
  )

  if (!hasMedicalNotes) {
    return structured
  }

  const trimmedHouseholdId = params.householdId?.trim() || undefined
  const resolvedScope =
    params.scope ?? (trimmedHouseholdId ? householdScope(trimmedHouseholdId) : undefined)
  const callAgents = deps?.callAgents ?? callAgentsJson

  try {
    const res = await callAgents<{ ok?: boolean; dietaryInstructions?: DietaryInstructions }>(
      '/api/agents/synthesize-dietary-instructions',
      {
        method: 'POST',
        body: {
          ...(trimmedHouseholdId ? { householdId: trimmedHouseholdId } : {}),
          ...(resolvedScope ? { scope: resolvedScope } : {}),
          member: params.member,
        },
        timeoutMs: 8000,
      },
    )

    if (res.ok && res.data?.ok !== false && res.data?.dietaryInstructions) {
      return mergeDietaryInstructions(structured, res.data.dietaryInstructions)
    }
  } catch {
    // Non-fatal: fall back seamlessly to deterministic structured instructions
  }

  return structured
}

export interface MealPlanPromptMember extends MemberProfileForDietaryInstructions {
  id: string
  displayName: string
}

export interface MealPlanPromptRecipe {
  title: string
  effortLevel: string
  caloriesPerServing: number
  proteinPerServingG: number
  carbsPerServingG: number
  fiberPerServingG: number
  addedSugarPerServingG: number | null
}

export interface MealPlanPromptDeal {
  title: string
  dealPriceCents: number | null
}

/**
 * Pass 2 prompt builder for `POST /api/meal-plan/generate`.
 *
 * Uses ONLY each member's sanitized DietaryInstructions (exclusions, nutrient
 * limits, and culinary preferences) — never raw `medicalNotes`, raw `allergies`,
 * diagnosis labels, blood glucose targets, or care-team notes.
 */
export function buildMealPlanGenerationPrompt(params: {
  days: number
  weekStart: string
  members: MealPlanPromptMember[]
  cookbook: MealPlanPromptRecipe[]
  deals: MealPlanPromptDeal[]
  seasonalProduce: string[]
  kidFriendly?: boolean
  notes?: string
}): string {
  const resolvedMembers = params.members.map((member) => ({
    member,
    instructions: resolveEffectiveDietaryInstructions(member),
  }))

  const memberSummaries = resolvedMembers.map(({ member: m, instructions }) => {
    const parts = [
      `${m.displayName} (id=${m.id}, role=${m.role ?? 'adult'}, goal=${m.goalKind ?? 'maintain'}`,
      `targets=${m.dailyCalorieTarget ?? 'auto'} kcal / ${m.dailyProteinTargetG ?? 'auto'}g P / ${m.dailyCarbsTargetG ?? 'auto'}g C / ${m.dailyFiberTargetG ?? 'auto'}g fiber`,
    ]
    const formatted = formatDietaryInstructionsForPrompt(instructions)
    if (formatted) {
      parts.push(`dietaryInstructions=[${formatted}]`)
    }
    return `${parts.join(', ')})`
  })

  const carbOrSugarLimitedMembers = resolvedMembers.filter(({ instructions }) =>
    instructions.limits.some(
      (limit) =>
        (limit.nutrient === 'carbohydrates' &&
          (limit.period === 'per_meal' || limit.period === 'per_snack')) ||
        limit.nutrient === 'added_sugar',
    ),
  )

  const differentiationLines: string[] = []
  if (carbOrSugarLimitedMembers.length > 0) {
    differentiationLines.push('PER-MEMBER NUTRITION & PORTION DIFFERENTIATION REQUIREMENTS:')
    for (const { member: m, instructions } of carbOrSugarLimitedMembers) {
      const limitSummaries = instructions.limits.map(formatDietaryLimit)
      differentiationLines.push(
        `- ${m.displayName} (memberId=${m.id}): ${limitSummaries.join('; ')}.`,
      )
    }
    differentiationLines.push(
      '- Differentiated family plating: keep ONE shared family base meal whenever possible, and populate `memberTweaksJson` keyed by `memberId` (with `portionMultiplier`, `platingNote`, `carbSwap`, and `targetCarbsG`) so members with per-meal carbohydrate or added-sugar limits get predictable, measured starch portions or higher-fiber side swaps (e.g., cauliflower rice, extra roasted vegetables, smaller starch side) while other family members get standard or growth-appropriate portions.',
      '- Include accurate total carbohydrates, dietary fiber, and added sugar estimates in meal descriptions/notes; prioritize slow-digesting high-fiber carbohydrates and keep added sugars low.',
    )
  }

  const promptLines = [
    `Build a modular ${params.days}-day family meal plan starting ${params.weekStart}.`,
    `Family members: ${memberSummaries.join('; ') || 'Default adult profile'}.`,
    ...differentiationLines,
    params.cookbook.length
      ? `Saved household recipes: ${params.cookbook
          .slice(0, 15)
          .map(
            (r) =>
              `${r.title} (${r.effortLevel}, ${r.caloriesPerServing} kcal / ${r.proteinPerServingG}g P / ${r.carbsPerServingG}g C / ${r.fiberPerServingG}g fiber${r.addedSugarPerServingG ? ` / ${r.addedSugarPerServingG}g added sugar` : ''})`,
          )
          .join(', ')}.`
      : '',
    params.deals.length
      ? `Active store deals: ${params.deals
          .slice(0, 10)
          .map((d) => `${d.title}${d.dealPriceCents ? ` ($${(d.dealPriceCents / 100).toFixed(2)})` : ''}`)
          .join(', ')}.`
      : '',
    `In-season produce right now: ${params.seasonalProduce.join(', ')}.`,
    params.kidFriendly ? 'Ensure every dinner has an easy, kid-friendly plating option.' : '',
    params.notes ? `Additional family requests: ${params.notes}` : '',
    'Use one shared base dinner with per-member tweaks in memberTweaksJson (adult high-protein, per-meal carbohydrate-limit swaps where applicable, and growth-positive kid plating — never calorie deficits for children). Save entries via save_meal_plan.',
  ].filter(Boolean)

  return promptLines.join('\n')
}
