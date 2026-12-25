import {
  compileStructuredDietaryInstructions,
  computeAgeYearsFromBirthDate,
  extractConditionTermsFromAllergies,
  formatDietaryInstructionsForPrompt,
  formatDietaryLimit,
  mergeDietaryInstructions,
  normalizeDiabetesProfile,
  resolveEffectiveDietaryInstructions,
  sanitizeDietaryInstructions,
  type DiabetesProfile,
  type DietaryInstructions,
  type DietaryLimit,
  type MemberProfileForDietaryInstructions,
} from '@meal-plan/domain'
import { callAgentsJson } from './agents-proxy'
import { householdScope, type SecretScope } from './providers'

export type MemberWithMedicalNotes = MemberProfileForDietaryInstructions & {
  medicalNotes?: string[] | null
}

export interface MemberDietaryInputsSnapshot {
  role?: string | null
  goalKind?: string | null
  birthYear?: number | null
  birthDate?: string | null
  allergies?: readonly string[] | null
  dislikes?: readonly string[] | null
  medicalNotes?: readonly string[] | null
  dietaryPreferences?: readonly string[] | null
  diabetesProfileJson?: Partial<DiabetesProfile> | null
  dailyCalorieTarget?: number | null
  dailyProteinTargetG?: number | null
  dailyCarbsTargetG?: number | null
  dailyFatTargetG?: number | null
  dailyFiberTargetG?: number | null
}

export interface MemberDietaryTargetOverrides {
  dailyCalorieTarget?: number | null
  dailyProteinTargetG?: number | null
  dailyCarbsTargetG?: number | null
  dailyFatTargetG?: number | null
  dailyFiberTargetG?: number | null
}

export interface MemberDietaryInputsUpdate extends MemberDietaryInputsSnapshot {
  weightKg?: number | null
  heightCm?: number | null
  bodyFatPct?: number | null
  activityLevel?: string | null
  recalculateTargets?: boolean
  customTargetOverrides?: MemberDietaryTargetOverrides | null
}

function normalizeStringList(items: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(items)) return []
  return items
    .map((item) => (typeof item === 'string' ? item.replace(/\s+/g, ' ').trim() : ''))
    .filter((item) => item.length > 0)
}

function stringListsEqual(
  a: readonly string[] | null | undefined,
  b: readonly string[] | null | undefined,
): boolean {
  const normA = normalizeStringList(a)
  const normB = normalizeStringList(b)
  if (normA.length !== normB.length) return false
  for (let i = 0; i < normA.length; i++) {
    if (normA[i] !== normB[i]) return false
  }
  return true
}

function diabetesProfilesEqual(
  a: Partial<DiabetesProfile> | null | undefined,
  b: Partial<DiabetesProfile> | null | undefined,
): boolean {
  const normA = normalizeDiabetesProfile(a ?? null)
  const normB = normalizeDiabetesProfile(b ?? null)
  const keys = Object.keys(normA) as Array<keyof DiabetesProfile>
  for (const key of keys) {
    if (normA[key] !== normB[key]) return false
  }
  return true
}

function isChildMemberForDietary(member: {
  role?: string | null
  goalKind?: string | null
  birthYear?: number | null
  birthDate?: string | null
}): boolean {
  if (member.role === 'child' || member.goalKind === 'child_growth') return true
  const birthDateAge = computeAgeYearsFromBirthDate(member.birthDate)
  if (birthDateAge !== null) return birthDateAge < 18
  const currentYear = new Date().getUTCFullYear()
  if (
    typeof member.birthYear === 'number' &&
    member.birthYear > 1900 &&
    member.birthYear <= currentYear
  ) {
    return currentYear - member.birthYear < 18
  }
  return false
}

/**
 * Determines whether a member update actually changed any dietary input that
 * requires regenerating `dietaryInstructionsJson`.
 *
 * Biometric-only updates (weigh-ins, height, body fat, activity level, formula
 * target recalculations, or saving identical profile fields) return `false` so
 * manual corrections to `dietaryInstructionsJson` are preserved without LLM calls.
 */
export function haveDietaryInputsChanged(
  existing: MemberDietaryInputsSnapshot,
  next: MemberDietaryInputsUpdate,
): boolean {
  if (next.allergies !== undefined && !stringListsEqual(existing.allergies, next.allergies)) {
    return true
  }
  if (next.dislikes !== undefined && !stringListsEqual(existing.dislikes, next.dislikes)) {
    return true
  }
  if (
    next.medicalNotes !== undefined &&
    !stringListsEqual(existing.medicalNotes, next.medicalNotes)
  ) {
    return true
  }
  if (
    next.dietaryPreferences !== undefined &&
    !stringListsEqual(existing.dietaryPreferences, next.dietaryPreferences)
  ) {
    return true
  }
  if (
    next.diabetesProfileJson !== undefined &&
    !diabetesProfilesEqual(existing.diabetesProfileJson, next.diabetesProfileJson)
  ) {
    return true
  }

  const existingIsChild = isChildMemberForDietary(existing)
  const nextIsChild = isChildMemberForDietary({
    role: next.role !== undefined ? next.role : existing.role,
    goalKind: next.goalKind !== undefined ? next.goalKind : existing.goalKind,
    birthYear: next.birthYear !== undefined ? next.birthYear : existing.birthYear,
    birthDate: next.birthDate !== undefined ? next.birthDate : existing.birthDate,
  })
  if (existingIsChild !== nextIsChild) {
    return true
  }

  const isFormulaRecalc = Boolean(next.recalculateTargets) || next.customTargetOverrides === null
  if (!isFormulaRecalc && !nextIsChild) {
    const overrides = next.customTargetOverrides ?? null
    const targetFields = [
      'dailyCalorieTarget',
      'dailyProteinTargetG',
      'dailyCarbsTargetG',
      'dailyFiberTargetG',
    ] as const
    for (const field of targetFields) {
      const explicitVal =
        overrides && overrides[field] !== undefined ? overrides[field] : next[field]
      if (explicitVal !== undefined && explicitVal !== (existing[field] ?? null)) {
        return true
      }
    }
  }

  return false
}

const DAILY_TARGET_LIMIT_KEYS = new Set([
  'calories|kcal|per_day',
  'protein|g|per_day',
  'carbohydrates|g|per_day',
  'fiber|g|per_day',
])

function isDailyTargetLimit(limit: DietaryLimit): boolean {
  const key = `${limit.nutrient.toLowerCase().trim()}|${limit.unit.toLowerCase().trim()}|${limit.period}`
  return DAILY_TARGET_LIMIT_KEYS.has(key)
}

/**
 * Synchronizes only the four daily macro target limits (`calories`, `protein`,
 * `carbohydrates`, `fiber` `per_day`) inside stored `DietaryInstructions` after
 * a formula target recalculation (such as a weigh-in), while preserving all
 * exclusions, preferences, and non-daily-target limits (per-meal/per-snack carb
 * caps, added sugar, sodium, etc.) with zero LLM calls.
 */
export function syncDailyTargetLimitsInDietaryInstructions(
  stored: DietaryInstructions,
  member: MemberProfileForDietaryInstructions,
): DietaryInstructions {
  const sanitizedStored = sanitizeDietaryInstructions(stored)
  const freshDailyLimits = compileStructuredDietaryInstructions(member).limits.filter(
    isDailyTargetLimit,
  )
  const preservedLimits = sanitizedStored.limits.filter((limit) => !isDailyTargetLimit(limit))

  return sanitizeDietaryInstructions({
    exclusions: sanitizedStored.exclusions,
    limits: [...preservedLimits, ...freshDailyLimits],
    preferences: sanitizedStored.preferences,
  })
}

/**
 * Pass 1 dietary instructions generator.
 *
 * Always computes deterministic condition-free instructions from structured
 * profile fields first. When free-text `medicalNotes` or medical condition terms
 * in `allergies` are present, calls the agents service's toolless synthesis
 * endpoint using ONLY household scope (never `'site'`) and merges + sanitizes
 * the result via Zod and the medical-term blocklist.
 *
 * If the household provider fails or is unavailable, preserves any existing
 * stored instructions (on member edits) instead of overwriting them with
 * structured-only rules, or falls back to deterministic structured instructions
 * when creating a new member with no prior instructions.
 */
export async function generateMemberDietaryInstructions(
  params: {
    member: MemberWithMedicalNotes
    householdId?: string | null
    scope?: SecretScope
    existingInstructions?: DietaryInstructions | null
  },
  deps?: {
    callAgents?: typeof callAgentsJson
  },
): Promise<DietaryInstructions> {
  const structured = compileStructuredDietaryInstructions(params.member)
  const hasMedicalNotes = (params.member.medicalNotes ?? []).some(
    (note) => typeof note === 'string' && note.trim().length > 0,
  )
  const allergyConditionTerms = extractConditionTermsFromAllergies(params.member.allergies)
  const hasFreeTextMedicalInputs = hasMedicalNotes || allergyConditionTerms.length > 0

  if (!hasFreeTextMedicalInputs) {
    return structured
  }

  const fallbackInstructions = (): DietaryInstructions =>
    params.existingInstructions != null
      ? sanitizeDietaryInstructions(params.existingInstructions)
      : structured

  const trimmedHouseholdId = params.householdId?.trim() || undefined
  const requestedScope = params.scope
  const resolvedScope: SecretScope | undefined =
    requestedScope && requestedScope !== 'site'
      ? requestedScope
      : !requestedScope && trimmedHouseholdId
        ? householdScope(trimmedHouseholdId)
        : undefined

  if (!resolvedScope) {
    return fallbackInstructions()
  }

  const callAgents = deps?.callAgents ?? callAgentsJson

  try {
    const res = await callAgents<{
      ok?: boolean
      dietaryInstructions?: DietaryInstructions
      synthesizedWithLlm?: boolean
      householdProviderUnavailable?: boolean
    }>('/api/agents/synthesize-dietary-instructions', {
      method: 'POST',
      body: {
        ...(trimmedHouseholdId ? { householdId: trimmedHouseholdId } : {}),
        scope: resolvedScope,
        member: params.member,
      },
      timeoutMs: 8000,
    })

    const providerUnavailable =
      res.data?.householdProviderUnavailable === true || res.data?.synthesizedWithLlm === false

    if (res.ok && res.data?.ok !== false && !providerUnavailable && res.data?.dietaryInstructions) {
      return mergeDietaryInstructions(structured, res.data.dietaryInstructions)
    }
  } catch {
    // Non-fatal: preserve existing instructions if present, else fall back to structured rules
  }

  return fallbackInstructions()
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

export interface MealPlanPromptPantryItem {
  name: string
  quantityText: string
  percentRemaining: number
  expiresAt: Date | null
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
  pantryItems?: MealPlanPromptPantryItem[]
  prioritizePantry?: boolean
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
    params.pantryItems && params.pantryItems.length > 0
      ? `On-hand Digital Pantry items${params.prioritizePantry ? ' (prioritize using these, especially soon-to-expire items)' : ''}: ${params.pantryItems
          .slice(0, 20)
          .map((p) => {
            const exp = p.expiresAt ? ` exp ${p.expiresAt.toISOString().slice(0, 10)}` : ''
            return `${p.name} (${p.quantityText}, ${p.percentRemaining}%${exp})`
          })
          .join(', ')}.`
      : '',
    `In-season produce right now: ${params.seasonalProduce.join(', ')}.`,
    params.kidFriendly ? 'Ensure every dinner has an easy, kid-friendly plating option.' : '',
    params.notes ? `Additional family requests: ${params.notes}` : '',
    'Use one shared base dinner with per-member tweaks in memberTweaksJson (adult high-protein, per-meal carbohydrate-limit swaps where applicable, and growth-positive kid plating — never calorie deficits for children). Save entries via save_meal_plan.',
  ].filter(Boolean)

  return promptLines.join('\n')
}
