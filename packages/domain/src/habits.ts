/**
 * Checklists, Daily Routines & Anti-Punishment Grace-Day Habits Engine.
 */

export type HabitCadence = 'daily' | 'weekdays' | 'weekends' | 'weekly_target'

export interface StreakComputationInput {
  /** ISO YYYY-MM-DD dates when this habit was completed. */
  completedDates: readonly string[]
  /** Local YYYY-MM-DD date representing "today". */
  todayDate: string
  /** Number of missed scheduled days tolerated before resetting a streak (default 1 = rest/grace day). */
  graceDays?: number
  cadence?: HabitCadence
}

export interface StreakComputationResult {
  currentStreak: number
  longestStreak: number
  completedToday: boolean
  graceUsed: boolean
  atRisk: boolean
}

function shiftIso(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, (d ?? 1) + deltaDays))
  const yy = dt.getUTCFullYear()
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(dt.getUTCDate()).padStart(2, '0')
  return `${yy}-${mm}-${dd}`
}

function dayOfWeekUtc(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1)).getUTCDay()
}

function isScheduledDay(iso: string, cadence: HabitCadence): boolean {
  if (cadence === 'weekdays') {
    const dow = dayOfWeekUtc(iso)
    return dow >= 1 && dow <= 5
  }
  if (cadence === 'weekends') {
    const dow = dayOfWeekUtc(iso)
    return dow === 0 || dow === 6
  }
  return true
}

/**
 * Computes compassionate streaks that never nuke a week-long effort over 1 rest/busy day.
 */
export function computeStreakWithGrace(input: StreakComputationInput): StreakComputationResult {
  const dateSet = new Set(input.completedDates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))
  const cadence = input.cadence ?? 'daily'
  const graceBudget = Math.max(0, Math.min(3, Math.floor(input.graceDays ?? 1)))
  const completedToday = dateSet.has(input.todayDate)

  if (dateSet.size === 0) {
    return { currentStreak: 0, longestStreak: 0, completedToday: false, graceUsed: false, atRisk: false }
  }

  // Walk backwards from today (today itself doesn't burn grace yet if not completed yet today)
  let currentStreak = 0
  let missesLeft = graceBudget
  let graceUsed = false
  let missedPrevScheduled = 0

  for (let offset = 0; offset < 365; offset++) {
    const day = shiftIso(input.todayDate, -offset)
    if (dateSet.has(day)) {
      currentStreak += 1
      missedPrevScheduled = 0
      continue
    }
    if (!isScheduledDay(day, cadence)) {
      continue
    }
    if (offset === 0) {
      // Today hasn't ended yet — don't break yesterday's streak!
      continue
    }
    if (missesLeft > 0) {
      missesLeft -= 1
      graceUsed = true
      missedPrevScheduled += 1
      continue
    }
    break
  }

  // Compute longest historical streak across sorted unique dates
  const sorted = [...dateSet].sort()
  let longestStreak = 0
  let run = 0
  let prevDay: string | null = null
  for (const d of sorted) {
    if (!prevDay) {
      run = 1
    } else {
      let gapScheduled = 0
      let probe = shiftIso(prevDay, 1)
      let guard = 0
      while (probe < d && guard < 14) {
        if (isScheduledDay(probe, cadence)) gapScheduled += 1
        probe = shiftIso(probe, 1)
        guard += 1
      }
      run = gapScheduled <= graceBudget && guard < 14 ? run + 1 : 1
    }
    if (run > longestStreak) longestStreak = run
    prevDay = d
  }

  return {
    currentStreak,
    longestStreak: Math.max(longestStreak, currentStreak),
    completedToday,
    graceUsed,
    atRisk: currentStreak > 0 && !completedToday && (missedPrevScheduled > 0 || !dateSet.has(shiftIso(input.todayDate, -1))),
  }
}

export interface AutoHabitCandidate {
  id: string
  autoRuleType: string | null
  autoRuleThreshold: number | null
}

export interface DayAutoHabitMetrics {
  mealsLogged: number
  proteinG: number
  fiberG: number
  workoutMinutes: number
  waterMl: number
  isChild: boolean
}

/**
 * Evaluates which habits qualify for automatic completion from today's logged food, movement & water.
 * Keeps child profiles strictly on positive nutrition/movement/hydration rules (never calorie deficits).
 */
export function evaluateAutoHabits(
  habits: readonly AutoHabitCandidate[],
  metrics: DayAutoHabitMetrics,
): string[] {
  const matched: string[] = []
  for (const h of habits) {
    if (!h.autoRuleType) continue
    const threshold = h.autoRuleThreshold ?? 1
    switch (h.autoRuleType) {
      case 'log_meals':
        if (metrics.mealsLogged >= Math.max(1, threshold)) matched.push(h.id)
        break
      case 'hit_protein':
        if (!metrics.isChild && metrics.proteinG >= Math.max(1, threshold)) matched.push(h.id)
        break
      case 'hit_fiber':
        if (metrics.fiberG >= Math.max(1, threshold)) matched.push(h.id)
        break
      case 'workout_minutes':
        if (metrics.workoutMinutes >= Math.max(1, threshold)) matched.push(h.id)
        break
      case 'water_ml':
        if (metrics.waterMl >= Math.max(100, threshold)) matched.push(h.id)
        break
      default:
        break
    }
  }
  return matched
}

export function computeChecklistProgress(
  items: readonly { checked: boolean }[],
): { completed: number; total: number; pct: number } {
  const total = items.length
  if (total === 0) return { completed: 0, total: 0, pct: 0 }
  const completed = items.filter((i) => i.checked).length
  return {
    completed,
    total,
    pct: Math.round((completed / total) * 100),
  }
}
