import { describe, expect, test } from 'bun:test'
import {
  calculateDailyTargets,
  cmToFeetInches,
  computeAdultBmr,
  feetInchesToCm,
  kgToLbs,
  lbsToKg,
} from '../src/index'

describe('Clinical Nutrition Engine (Section 10.1)', () => {
  test('switches cleanly between Mifflin-St Jeor and Katch-McArdle when valid bodyFatPct (3..60) is provided', () => {
    const baseInput = {
      ageYears: 34,
      sex: 'male' as const,
      heightCm: 180,
      weightKg: 90,
      activityLevel: 'moderate' as const,
      goal: 'lose_moderate' as const,
    }

    const withoutBf = calculateDailyTargets(baseInput)
    expect(withoutBf.methodology.formulaUsed).toContain('Mifflin-St Jeor')
    expect(withoutBf.methodology.leanMassKg).toBeNull()
    expect(withoutBf.bmr).toBe(1860) // 10*90 + 6.25*180 - 5*34 + 5 = 1860

    const withBf = calculateDailyTargets({ ...baseInput, bodyFatPct: 20 })
    expect(withBf.methodology.formulaUsed).toContain('Katch-McArdle')
    expect(withBf.methodology.leanMassKg).toBe(72)
    expect(withBf.bmr).toBe(Math.round(370 + 21.6 * 72)) // 1925
    expect(withBf.methodology.proteinBasis).toContain('LBM')
    // 72 kg LBM * 2.2 g/kg in deficit = 158 g
    expect(withBf.proteinG).toBe(Math.round(72 * 2.2))

    // Boundary check: 3% and 60% are valid; out-of-range (2%, 65%) falls back to Mifflin-St Jeor
    expect(computeAdultBmr({ ...baseInput, bodyFatPct: 3 })).toBe(Math.round(370 + 21.6 * (90 * 0.97)))
    expect(computeAdultBmr({ ...baseInput, bodyFatPct: 60 })).toBe(Math.round(370 + 21.6 * (90 * 0.4)))
    expect(calculateDailyTargets({ ...baseInput, bodyFatPct: 2 }).methodology.formulaUsed).toContain('Mifflin-St Jeor')
    expect(calculateDailyTargets({ ...baseInput, bodyFatPct: 65 }).methodology.formulaUsed).toContain('Mifflin-St Jeor')
  })

  test('prevents protein over-prescription at high BMI (> 27) via adjusted body weight and IOM AMDR cap (10–35%)', () => {
    const highBmi = calculateDailyTargets({
      ageYears: 40,
      sex: 'male',
      heightCm: 175,
      weightKg: 145, // BMI ~47.3
      activityLevel: 'sedentary',
      goal: 'lose_moderate',
    })

    expect(highBmi.methodology.bmi).toBeGreaterThan(45)
    expect(highBmi.methodology.proteinBasis).toContain('Adjusted Body Weight')
    // Raw 145 * 1.85 would be 268g; adjusted weight keeps it reasonable and <= 35% AMDR
    const maxAmdrProtein = Math.round((highBmi.dailyCalories * 0.35) / 4)
    expect(highBmi.proteinG).toBeLessThan(200)
    expect(highBmi.proteinG).toBeLessThanOrEqual(maxAmdrProtein)
    expect(highBmi.proteinG).toBeGreaterThanOrEqual(Math.round((highBmi.dailyCalories * 0.1) / 4))
    expect(highBmi.methodology.weeklyRateLbs).toBe(-1)
    expect(highBmi.methodology.citations.length).toBeGreaterThanOrEqual(3)
  })

  test('enforces safe calorie floors, IOM fiber (14g/1000 kcal), AHA added sugar & sodium guardrails', () => {
    const smallFemaleCut = calculateDailyTargets({
      ageYears: 32,
      sex: 'female',
      heightCm: 155,
      weightKg: 52,
      activityLevel: 'sedentary',
      goal: 'lose_moderate',
    })
    expect(smallFemaleCut.dailyCalories).toBeGreaterThanOrEqual(1200)
    expect(smallFemaleCut.maxAddedSugarG).toBe(25)
    expect(smallFemaleCut.maxSodiumMg).toBe(2300)
    expect(smallFemaleCut.fiberG).toBeGreaterThanOrEqual(22)

    const leanGainMale = calculateDailyTargets({
      ageYears: 28,
      sex: 'male',
      heightCm: 183,
      weightKg: 78,
      activityLevel: 'active',
      goal: 'lean_gain',
    })
    expect(leanGainMale.dailyCalories).toBe(leanGainMale.tdee! + 250)
    expect(leanGainMale.methodology.weeklyRateLbs).toBe(0.5)
    expect(leanGainMale.maxAddedSugarG).toBe(36)
    expect(leanGainMale.fiberG).toBeGreaterThanOrEqual(28)
    expect(leanGainMale.fiberG).toBeLessThanOrEqual(45)
  })

  test('uses NASEM/IOM 2023 Pediatric DRI EER and strictly blocks weight-loss deficits for < 18 or isChild', () => {
    const childLossAttempt = calculateDailyTargets({
      ageYears: 10,
      sex: 'female',
      heightCm: 140,
      weightKg: 35,
      activityLevel: 'moderate',
      goal: 'lose_moderate',
    })
    const childGrowth = calculateDailyTargets({
      ageYears: 10,
      sex: 'female',
      heightCm: 140,
      weightKg: 35,
      activityLevel: 'moderate',
      goal: 'child_growth',
    })

    expect(childLossAttempt.mode).toBe('pediatric_growth')
    expect(childLossAttempt.bmr).toBeNull()
    expect(childLossAttempt.tdee).toBeNull()
    expect(childLossAttempt.dailyCalories).toBe(childGrowth.dailyCalories)
    expect(childLossAttempt.methodology.weeklyRateLbs).toBe(0)
    expect(childLossAttempt.methodology.formulaUsed).toContain('NASEM')
    expect(childLossAttempt.maxAddedSugarG).toBe(25)
    expect(childLossAttempt.maxSodiumMg).toBe(1800)

    // Higher activity increases pediatric EER cleanly
    const activeChild = calculateDailyTargets({
      ageYears: 10,
      sex: 'male',
      heightCm: 140,
      weightKg: 35,
      activityLevel: 'very_active',
      goal: 'child_growth',
    })
    const sedentaryChild = calculateDailyTargets({
      ageYears: 10,
      sex: 'male',
      heightCm: 140,
      weightKg: 35,
      activityLevel: 'sedentary',
      goal: 'child_growth',
    })
    expect(activeChild.dailyCalories).toBeGreaterThan(sedentaryChild.dailyCalories)
  })

  test('converts imperial and metric height/weight accurately with rollover safety', () => {
    expect(feetInchesToCm(5, 10)).toBe(177.8)
    expect(cmToFeetInches(177.8)).toEqual({ feet: 5, inches: 10 })
    // 182.88 cm = 6'0" (never 5'12")
    expect(cmToFeetInches(182.88)).toEqual({ feet: 6, inches: 0 })
    expect(cmToFeetInches(0)).toEqual({ feet: 0, inches: 0 })

    expect(kgToLbs(100)).toBe(220.5)
    expect(lbsToKg(220.5)).toBe(100)
    expect(lbsToKg(-5)).toBe(0)
  })
})
