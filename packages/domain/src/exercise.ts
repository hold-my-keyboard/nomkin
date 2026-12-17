/**
 * Exercise, Strength PR, MET Calorie Burn & Pediatric-Safe Movement Domain Engine.
 */

export interface WorkoutBurnInput {
  metValue: number | null | undefined
  durationMinutes: number | null | undefined
  weightKg: number | null | undefined
  /** Mandatory pediatric safety flag — NEVER computes calorie burn for minors or child profiles. */
  isChild: boolean
}

/**
 * Estimates net workout energy expenditure via Compendium MET formula:
 * `kcal = MET * 3.5 * weightKg / 200 * minutes`.
 * Strictly returns `null` when `isChild === true` or inputs are non-finite / non-positive.
 */
export function estimateWorkoutBurnKcal(input: WorkoutBurnInput): number | null {
  if (input.isChild) return null
  const met = input.metValue
  const mins = input.durationMinutes
  const wt = input.weightKg
  if (
    met == null ||
    mins == null ||
    wt == null ||
    !Number.isFinite(met) ||
    !Number.isFinite(mins) ||
    !Number.isFinite(wt) ||
    met <= 0 ||
    mins <= 0 ||
    wt <= 0
  ) {
    return null
  }
  const clampedMet = Math.min(20, Math.max(1, met))
  const clampedMins = Math.min(600, mins)
  const clampedWt = Math.min(350, Math.max(25, wt))
  return Math.max(1, Math.round(((clampedMet * 3.5 * clampedWt) / 200) * clampedMins))
}

/** Default MET values by workout category when no specific catalog exercise is attached. */
export const CATEGORY_DEFAULT_MET: Record<string, number> = {
  strength: 5.0,
  cardio: 7.5,
  mobility: 2.8,
  sports: 6.5,
  walk: 3.5,
  hiit: 8.0,
  play: 5.2,
}

/**
 * Epley 1-Rep Max estimation: `weight * (1 + reps / 30)` for `reps > 1`.
 */
export function estimateOneRepMaxEpley(
  weightKg: number | null | undefined,
  reps: number | null | undefined,
): number | null {
  if (
    weightKg == null ||
    reps == null ||
    !Number.isFinite(weightKg) ||
    !Number.isFinite(reps) ||
    weightKg <= 0 ||
    reps <= 0
  ) {
    return null
  }
  const r = Math.min(30, reps)
  if (r === 1) return Math.round(weightKg * 10) / 10
  return Math.round(weightKg * (1 + r / 30) * 10) / 10
}

export interface WorkoutSetCandidate {
  exerciseName: string
  reps?: number | null
  weightKg?: number | null
  durationSec?: number | null
  distanceMeters?: number | null
}

export interface PersonalRecordResult {
  index: number
  isPr: boolean
  reason: 'weight' | 'estimated_1rm' | 'distance' | 'duration' | null
}

/**
 * Compares new workout sets against historical sets for the same member and flags any new PRs
 * (heaviest weight, highest estimated 1RM, longest distance, or longest hold duration).
 */
export function detectPersonalRecords(
  newSets: readonly WorkoutSetCandidate[],
  priorSets: readonly WorkoutSetCandidate[],
): PersonalRecordResult[] {
  const bestByExercise = new Map<
    string,
    { maxWeight: number; max1Rm: number; maxDist: number; maxDur: number }
  >()

  const normKey = (name: string) => name.trim().toLowerCase()

  for (const s of priorSets) {
    const k = normKey(s.exerciseName)
    if (!k) continue
    const prev = bestByExercise.get(k) ?? { maxWeight: 0, max1Rm: 0, maxDist: 0, maxDur: 0 }
    const w = s.weightKg && Number.isFinite(s.weightKg) && s.weightKg > 0 ? s.weightKg : 0
    const e1 = estimateOneRepMaxEpley(w, s.reps ?? 1) ?? 0
    const d = s.distanceMeters && Number.isFinite(s.distanceMeters) && s.distanceMeters > 0 ? s.distanceMeters : 0
    const dur = s.durationSec && Number.isFinite(s.durationSec) && s.durationSec > 0 ? s.durationSec : 0
    bestByExercise.set(k, {
      maxWeight: Math.max(prev.maxWeight, w),
      max1Rm: Math.max(prev.max1Rm, e1),
      maxDist: Math.max(prev.maxDist, d),
      maxDur: Math.max(prev.maxDur, dur),
    })
  }

  return newSets.map((s, index) => {
    const k = normKey(s.exerciseName)
    if (!k) return { index, isPr: false, reason: null }
    const best = bestByExercise.get(k) ?? { maxWeight: 0, max1Rm: 0, maxDist: 0, maxDur: 0 }

    const w = s.weightKg && Number.isFinite(s.weightKg) && s.weightKg > 0 ? s.weightKg : 0
    const e1 = estimateOneRepMaxEpley(w, s.reps ?? 1) ?? 0
    const d = s.distanceMeters && Number.isFinite(s.distanceMeters) && s.distanceMeters > 0 ? s.distanceMeters : 0
    const dur = s.durationSec && Number.isFinite(s.durationSec) && s.durationSec > 0 ? s.durationSec : 0

    let reason: PersonalRecordResult['reason'] = null
    if (w > 0 && w > best.maxWeight) {
      reason = 'weight'
    } else if (e1 > 0 && e1 > best.max1Rm) {
      reason = 'estimated_1rm'
    } else if (d > 0 && d > best.maxDist) {
      reason = 'distance'
    } else if (w === 0 && d === 0 && dur > 0 && dur > best.maxDur) {
      reason = 'duration'
    }

    if (reason) {
      bestByExercise.set(k, {
        maxWeight: Math.max(best.maxWeight, w),
        max1Rm: Math.max(best.max1Rm, e1),
        maxDist: Math.max(best.maxDist, d),
        maxDur: Math.max(best.maxDur, dur),
      })
    }

    return { index, isPr: reason !== null, reason }
  })
}

export interface WorkoutSummaryRow {
  workoutDate: string
  category: string
  durationMinutes: number
  caloriesBurnedEst?: number | null
}

export interface WeeklyMovementSummary {
  totalSessions: number
  totalMinutes: number
  activeDays: number
  byCategory: Record<string, { sessions: number; minutes: number }>
  /** Always null when `isChild === true`. */
  totalCaloriesBurned: number | null
}

export function summarizeWeeklyMovement(
  sessions: readonly WorkoutSummaryRow[],
  options: { isChild: boolean },
): WeeklyMovementSummary {
  const days = new Set<string>()
  const byCategory: Record<string, { sessions: number; minutes: number }> = {}
  let totalMinutes = 0
  let totalBurn = 0
  let anyBurn = false

  for (const s of sessions) {
    if (s.workoutDate) days.add(s.workoutDate)
    const mins = Number.isFinite(s.durationMinutes) && s.durationMinutes > 0 ? Math.round(s.durationMinutes) : 0
    totalMinutes += mins
    const cat = s.category || 'custom'
    if (!byCategory[cat]) byCategory[cat] = { sessions: 0, minutes: 0 }
    byCategory[cat]!.sessions += 1
    byCategory[cat]!.minutes += mins
    if (!options.isChild && typeof s.caloriesBurnedEst === 'number' && Number.isFinite(s.caloriesBurnedEst) && s.caloriesBurnedEst > 0) {
      totalBurn += Math.round(s.caloriesBurnedEst)
      anyBurn = true
    }
  }

  return {
    totalSessions: sessions.length,
    totalMinutes,
    activeDays: days.size,
    byCategory,
    totalCaloriesBurned: options.isChild ? null : anyBurn ? totalBurn : null,
  }
}
