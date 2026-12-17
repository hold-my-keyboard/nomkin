import { describe, expect, test } from 'bun:test'
import {
  computeChecklistProgress,
  computeStreakWithGrace,
  detectPersonalRecords,
  estimateOneRepMaxEpley,
  estimateWorkoutBurnKcal,
  evaluateAutoHabits,
  summarizeWeeklyMovement,
} from '../src/index'

describe('Phase 3 Exercise, PRs, Streaks & Habits Domain Math', () => {
  test('estimateWorkoutBurnKcal computes adult MET burn accurately and strictly returns null for child profiles', () => {
    const adultBurn = estimateWorkoutBurnKcal({
      metValue: 6.0,
      durationMinutes: 45,
      weightKg: 75,
      isChild: false,
    })
    expect(adultBurn).toBeGreaterThan(300)
    expect(adultBurn).toBe(Math.round(((6.0 * 3.5 * 75) / 200) * 45))

    const childBurn = estimateWorkoutBurnKcal({
      metValue: 6.0,
      durationMinutes: 45,
      weightKg: 40,
      isChild: true,
    })
    expect(childBurn).toBeNull()

    expect(estimateWorkoutBurnKcal({ metValue: 0, durationMinutes: 30, weightKg: 70, isChild: false })).toBeNull()
    expect(estimateWorkoutBurnKcal({ metValue: 5, durationMinutes: Number.NaN, weightKg: 70, isChild: false })).toBeNull()
  })

  test('estimateOneRepMaxEpley & detectPersonalRecords flag weight, 1RM, distance, and duration PRs cleanly', () => {
    expect(estimateOneRepMaxEpley(100, 1)).toBe(100)
    expect(estimateOneRepMaxEpley(100, 10)).toBe(133.3)
    expect(estimateOneRepMaxEpley(0, 5)).toBeNull()

    const prs = detectPersonalRecords(
      [
        { exerciseName: 'Barbell Back Squat', weightKg: 110, reps: 5 },
        { exerciseName: 'Push-Ups', weightKg: 0, durationSec: 90 },
        { exerciseName: 'Brisk Walk', distanceMeters: 4200 },
      ],
      [
        { exerciseName: 'Barbell Back Squat', weightKg: 100, reps: 5 },
        { exerciseName: 'Push-Ups', weightKg: 0, durationSec: 60 },
        { exerciseName: 'Brisk Walk', distanceMeters: 5000 },
      ],
    )
    expect(prs[0]!.isPr).toBe(true)
    expect(prs[0]!.reason).toBe('weight')
    expect(prs[1]!.isPr).toBe(true)
    expect(prs[1]!.reason).toBe('duration')
    expect(prs[2]!.isPr).toBe(false)
  })

  test('summarizeWeeklyMovement hides caloriesBurned when isChild is true', () => {
    const sessions = [
      { workoutDate: '2026-12-15', category: 'play', durationMinutes: 40, caloriesBurnedEst: 220 },
      { workoutDate: '2026-12-16', category: 'sports', durationMinutes: 60, caloriesBurnedEst: 350 },
    ]
    const adult = summarizeWeeklyMovement(sessions, { isChild: false })
    expect(adult.totalSessions).toBe(2)
    expect(adult.totalMinutes).toBe(100)
    expect(adult.totalCaloriesBurned).toBe(570)

    const kid = summarizeWeeklyMovement(sessions, { isChild: true })
    expect(kid.totalSessions).toBe(2)
    expect(kid.totalMinutes).toBe(100)
    expect(kid.totalCaloriesBurned).toBeNull()
  })

  test('computeStreakWithGrace protects streaks across 1 rest day and respects weekday cadence', () => {
    const streak = computeStreakWithGrace({
      completedDates: ['2026-12-12', '2026-12-13', '2026-12-15', '2026-12-16'],
      todayDate: '2026-12-16',
      graceDays: 1,
      cadence: 'daily',
    })
    expect(streak.currentStreak).toBe(4)
    expect(streak.graceUsed).toBe(true)
    expect(streak.completedToday).toBe(true)

    const broken = computeStreakWithGrace({
      completedDates: ['2026-12-10', '2026-12-16'],
      todayDate: '2026-12-16',
      graceDays: 1,
    })
    expect(broken.currentStreak).toBe(1)
  })

  test('evaluateAutoHabits honors pediatric guardrails and computeChecklistProgress calculates percentages', () => {
    const habits = [
      { id: 'h-meals', autoRuleType: 'log_meals', autoRuleThreshold: 2 },
      { id: 'h-prot', autoRuleType: 'hit_protein', autoRuleThreshold: 120 },
      { id: 'h-move', autoRuleType: 'workout_minutes', autoRuleThreshold: 25 },
      { id: 'h-water', autoRuleType: 'water_ml', autoRuleThreshold: 1500 },
    ]
    const adultMatches = evaluateAutoHabits(habits, {
      mealsLogged: 3,
      proteinG: 130,
      fiberG: 20,
      workoutMinutes: 30,
      waterMl: 1800,
      isChild: false,
    })
    expect(adultMatches).toEqual(['h-meals', 'h-prot', 'h-move', 'h-water'])

    // Child profile never triggers hit_protein adult rule even with high threshold metrics
    const childMatches = evaluateAutoHabits(habits, {
      mealsLogged: 3,
      proteinG: 130,
      fiberG: 20,
      workoutMinutes: 30,
      waterMl: 1800,
      isChild: true,
    })
    expect(childMatches).toEqual(['h-meals', 'h-move', 'h-water'])

    expect(computeChecklistProgress([{ checked: true }, { checked: false }, { checked: true }])).toEqual({
      completed: 2,
      total: 3,
      pct: 67,
    })
  })
})
