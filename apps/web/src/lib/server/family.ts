import {
  calculateDailyTargets,
  computeAgeYearsFromBirthDate,
  type ActivityLevel,
  type GoalKind,
  type TargetCalculation,
} from '@meal-plan/domain'
import { z } from 'zod'

/**
 * Optional email field for household member profiles: accepts omitted, null,
 * empty/whitespace string (normalized to null), or a valid email address.
 */
export const OptionalMemberEmailSchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.string().trim().email().nullable().optional(),
)

export interface MemberBiometricDraft {
  role: 'owner' | 'adult' | 'child'
  isManagedProfile?: boolean
  birthYear?: number | null
  birthDate?: string | null
  sex?: 'male' | 'female' | 'unspecified' | null
  heightCm?: number | null
  weightKg?: number | null
  bodyFatPct?: number | null
  activityLevel?: ActivityLevel | null
  goalKind?: GoalKind | null
  dailyCalorieTarget?: number | null
  dailyProteinTargetG?: number | null
  dailyCarbsTargetG?: number | null
  dailyFatTargetG?: number | null
  dailyFiberTargetG?: number | null
}

export interface ComputedMemberTargets {
  effectiveRole: 'owner' | 'adult' | 'child'
  effectiveGoalKind: GoalKind
  isPediatric: boolean
  targetCalculation: TargetCalculation
  dailyCalorieTarget: number
  dailyProteinTargetG: number
  dailyCarbsTargetG: number
  dailyFatTargetG: number
  dailyFiberTargetG: number
}

/**
 * Computes member macro targets via `@meal-plan/domain` `calculateDailyTargets` while
 * strictly enforcing pediatric safety guardrails (children / <18 NEVER receive
 * calorie-deficit goals).
 */
export function computeMemberTargets(
  draft: MemberBiometricDraft,
  opts?: { preserveExplicitAdultTargets?: boolean },
): ComputedMemberTargets {
  const currentYear = new Date().getFullYear()
  const birthDateAge = computeAgeYearsFromBirthDate(draft.birthDate)
  const rawAge =
    birthDateAge !== null
      ? birthDateAge
      : typeof draft.birthYear === 'number' && draft.birthYear > 1900 && draft.birthYear <= currentYear
        ? currentYear - draft.birthYear
        : null

  const isPediatric =
    draft.role === 'child' ||
    draft.goalKind === 'child_growth' ||
    (rawAge !== null && rawAge < 18)

  const effectiveRole: 'owner' | 'adult' | 'child' =
    isPediatric && draft.role !== 'owner' ? 'child' : draft.role

  const effectiveGoalKind: GoalKind = isPediatric
    ? 'child_growth'
    : (draft.goalKind ?? 'maintain')

  const ageYears = rawAge ?? (isPediatric ? 8 : 34)
  const heightCm = draft.heightCm && draft.heightCm > 40 ? draft.heightCm : isPediatric ? 128 : 172
  const weightKg = draft.weightKg && draft.weightKg > 8 ? draft.weightKg : isPediatric ? 27 : 75
  const sex = draft.sex ?? 'unspecified'
  const activityLevel: ActivityLevel = draft.activityLevel ?? 'moderate'

  const targetCalculation = calculateDailyTargets({
    ageYears,
    birthDate: draft.birthDate,
    sex,
    heightCm,
    weightKg,
    bodyFatPct: isPediatric ? null : draft.bodyFatPct,
    activityLevel,
    goal: effectiveGoalKind,
    isChild: isPediatric,
  })

  const preserveAdult = Boolean(opts?.preserveExplicitAdultTargets) && !isPediatric

  return {
    effectiveRole,
    effectiveGoalKind,
    isPediatric,
    targetCalculation,
    dailyCalorieTarget:
      preserveAdult && typeof draft.dailyCalorieTarget === 'number' && draft.dailyCalorieTarget >= 1200
        ? Math.round(draft.dailyCalorieTarget)
        : targetCalculation.dailyCalories,
    dailyProteinTargetG:
      preserveAdult && typeof draft.dailyProteinTargetG === 'number' && draft.dailyProteinTargetG > 0
        ? Math.round(draft.dailyProteinTargetG)
        : targetCalculation.proteinG,
    dailyCarbsTargetG:
      preserveAdult && typeof draft.dailyCarbsTargetG === 'number' && draft.dailyCarbsTargetG > 0
        ? Math.round(draft.dailyCarbsTargetG)
        : targetCalculation.carbsG,
    dailyFatTargetG:
      preserveAdult && typeof draft.dailyFatTargetG === 'number' && draft.dailyFatTargetG > 0
        ? Math.round(draft.dailyFatTargetG)
        : targetCalculation.fatG,
    dailyFiberTargetG:
      preserveAdult && typeof draft.dailyFiberTargetG === 'number' && draft.dailyFiberTargetG > 0
        ? Math.round(draft.dailyFiberTargetG)
        : targetCalculation.fiberG,
  }
}
