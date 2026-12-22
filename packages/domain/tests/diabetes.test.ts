import { describe, expect, test } from 'bun:test'
import {
  assessMealGlycemicImpact,
  classifyGlucoseLevel,
  classifyKetones,
  computeCarbChoices,
  computeGlycemicStats,
  computeNetCarbsG,
  correlateMealsWithGlucose,
  DEFAULT_DIABETES_PROFILE,
  formatGlucose,
  hasDiabetesManagement,
  mgdlToMmol,
  mmolToMgdl,
  normalizeDiabetesProfile,
  type GlucoseReadingPoint,
  type MealLogForCorrelation,
} from '../src/diabetes'

describe('Type 1 Diabetes domain math & clinical analytics', () => {
  test('converts cleanly between mg/dL and mmol/L', () => {
    expect(mgdlToMmol(180)).toBe(10)
    expect(mgdlToMmol(70)).toBe(3.9)
    expect(mmolToMgdl(10.0)).toBe(180)
    expect(mmolToMgdl(3.9)).toBe(70)
    expect(formatGlucose(124, 'mg/dL')).toBe('124 mg/dL')
    expect(formatGlucose(126, 'mmol/L')).toBe('7.0 mmol/L')
  })

  test('normalizes diabetes profiles and keeps threshold ordering safe', () => {
    const normalized = normalizeDiabetesProfile({
      diabetesType: 'type1',
      targetLowMgDl: 75,
      targetHighMgDl: 170,
      urgentLowMgDl: 70,
      veryHighMgDl: 180,
      perMealCarbTargetG: 45,
    })
    expect(normalized.diabetesType).toBe('type1')
    expect(normalized.urgentLowMgDl).toBeLessThanOrEqual(70)
    expect(normalized.targetHighMgDl).toBe(170)
    expect(normalized.veryHighMgDl).toBeGreaterThanOrEqual(190)
    expect(normalized.perMealCarbTargetG).toBe(45)
  })

  test('detects diabetes management from either structured profile or medical notes', () => {
    expect(hasDiabetesManagement({ diabetesProfileJson: { ...DEFAULT_DIABETES_PROFILE, diabetesType: 'type1' } })).toBe(true)
    expect(hasDiabetesManagement({ diabetesProfileJson: null, medicalNotes: ['Type 1 insulin dependent'] })).toBe(true)
    expect(hasDiabetesManagement({ diabetesProfileJson: null, medicalNotes: ['Type 1 diabetes'] })).toBe(true)
    expect(hasDiabetesManagement({ diabetesProfileJson: null, medicalNotes: ['diabetic'] })).toBe(true)
    expect(hasDiabetesManagement({ diabetesProfileJson: null, medicalNotes: ['prediabetes'] })).toBe(true)
    expect(hasDiabetesManagement({ diabetesProfileJson: null, medicalNotes: ['low sodium'] })).toBe(false)
  })

  test('classifies ADA glucose zones with clinical safety alerts for lows and very highs', () => {
    const urgentLow = classifyGlucoseLevel(48)
    expect(urgentLow.level).toBe('urgent_low')
    expect(urgentLow.tone).toBe('danger')
    expect(urgentLow.safetyAlert).toContain('glucagon')

    const low = classifyGlucoseLevel(64)
    expect(low.level).toBe('low')
    expect(low.tone).toBe('danger')
    expect(low.safetyAlert).toContain('15-15')

    const inRange = classifyGlucoseLevel(118)
    expect(inRange.level).toBe('in_range')
    expect(inRange.tone).toBe('success')
    expect(inRange.safetyAlert).toBeNull()

    const high = classifyGlucoseLevel(215)
    expect(high.level).toBe('high')
    expect(high.tone).toBe('warning')
    expect(high.safetyAlert).toBeNull()

    const veryHigh = classifyGlucoseLevel(285)
    expect(veryHigh.level).toBe('very_high')
    expect(veryHigh.tone).toBe('danger')
    expect(veryHigh.safetyAlert).toContain('ketones')

    const exactVeryHigh = classifyGlucoseLevel(250)
    expect(exactVeryHigh.level).toBe('very_high')
    expect(exactVeryHigh.safetyAlert).toContain('250 mg/dL')

    const mmolLow = classifyGlucoseLevel(75, { glucoseUnit: 'mmol/L', targetLowMgDl: 80 })
    expect(mmolLow.level).toBe('low')
    expect(mmolLow.safetyAlert).toContain('4.4 mmol/L')
  })

  test('classifies blood ketones thresholds for DKA safety alerts', () => {
    expect(classifyKetones(null)).toBeNull()
    expect(classifyKetones(0.3)).toBeNull()
    expect(classifyKetones(0.8)?.level).toBe('trace_moderate')
    expect(classifyKetones(1.8)?.level).toBe('high')
    expect(classifyKetones(3.2)?.level).toBe('urgent')
    expect(classifyKetones(3.2)?.safetyAlert).toContain('DKA')
  })

  test('computes net carbs, 15g carb choices, and glycemic meal impact with fat+protein delay warning', () => {
    expect(computeNetCarbsG(48, 8)).toBe(40)
    expect(computeNetCarbsG(5, 10)).toBe(0)
    expect(computeCarbChoices(45, 15)).toBe(3)
    expect(computeCarbChoices(38, 15)).toBe(2.5)

    const pizza = assessMealGlycemicImpact({
      carbsG: 62,
      fiberG: 3,
      addedSugarG: 6,
      proteinG: 34,
      fatG: 26,
      perMealCarbTargetG: 45,
    })
    expect(pizza.netCarbsG).toBe(59)
    expect(pizza.carbChoices).toBe(4)
    expect(pizza.targetStatus).toBe('over_target')
    expect(pizza.fatProteinDelayWarning).toBe(true)
    expect(pizza.glycemicImpact).toBe('high')

    const salmonBowl = assessMealGlycemicImpact({
      carbsG: 28,
      fiberG: 8,
      addedSugarG: 1,
      proteinG: 38,
      fatG: 14,
      perMealCarbTargetG: 45,
    })
    expect(salmonBowl.netCarbsG).toBe(20)
    expect(salmonBowl.targetStatus).toBe('within_target')
    expect(salmonBowl.fatProteinDelayWarning).toBe(false)
    expect(salmonBowl.glycemicImpact).toBe('low')
  })

  test('computes ADA TIR 5-bucket breakdown, GMI, %CV, context stats, and 24h AGP hourly buckets', () => {
    const readings: GlucoseReadingPoint[] = [
      { id: '1', recordedAt: '2026-12-18T07:15:00Z', readingDate: '2026-12-18', readingTime: '07:15', valueMgDl: 105, context: 'fasting' },
      { id: '2', recordedAt: '2026-12-18T12:00:00Z', readingDate: '2026-12-18', readingTime: '12:00', valueMgDl: 122, context: 'pre_meal' },
      { id: '3', recordedAt: '2026-12-18T14:00:00Z', readingDate: '2026-12-18', readingTime: '14:00', valueMgDl: 164, context: 'post_meal_2h' },
      { id: '4', recordedAt: '2026-12-18T18:30:00Z', readingDate: '2026-12-18', readingTime: '18:30', valueMgDl: 62, context: 'pre_meal' },
      { id: '5', recordedAt: '2026-12-18T20:30:00Z', readingDate: '2026-12-18', readingTime: '20:30', valueMgDl: 198, context: 'post_meal_2h' },
      { id: '6', recordedAt: '2026-12-19T07:20:00Z', readingDate: '2026-12-19', readingTime: '07:20', valueMgDl: 115, context: 'fasting' },
      { id: '7', recordedAt: '2026-12-19T22:00:00Z', readingDate: '2026-12-19', readingTime: '22:00', valueMgDl: 265, context: 'bedtime' },
      { id: '8', recordedAt: '2026-12-20T03:00:00Z', readingDate: '2026-12-20', readingTime: '03:00', valueMgDl: 50, context: 'overnight' },
    ]

    const stats = computeGlycemicStats(readings)
    expect(stats.count).toBe(8)
    expect(stats.minMgDl).toBe(50)
    expect(stats.maxMgDl).toBe(265)
    expect(stats.meanMgDl).toBe(135)
    // GMI = 3.31 + 0.02392 * 135.125 = 6.54 -> 6.5
    expect(stats.gmiPct).toBe(6.5)
    expect(stats.cvPct).toBeGreaterThan(36)

    // 1 urgent_low (50), 1 low (62), 4 in_range (105,122,164,115), 1 high (198), 1 very_high (265)
    expect(stats.tir.urgentLowCount).toBe(1)
    expect(stats.tir.lowCount).toBe(1)
    expect(stats.tir.inRangeCount).toBe(4)
    expect(stats.tir.highCount).toBe(1)
    expect(stats.tir.veryHighCount).toBe(1)
    expect(stats.tir.inRangePct).toBe(50)
    expect(stats.tir.belowRangePct).toBe(25)
    expect(stats.tir.aboveRangePct).toBe(25)

    // Hour 7 has two readings (105, 115) -> mean 110
    const hour7 = stats.hourlyProfile[7]!
    expect(hour7.count).toBe(2)
    expect(hour7.meanMgDl).toBe(110)

    const fastingCtx = stats.byContext.find((c) => c.context === 'fasting')
    expect(fastingCtx?.count).toBe(2)
    expect(fastingCtx?.meanMgDl).toBe(110)
    expect(fastingCtx?.inRangePct).toBe(100)
  })

  test('correlates logged meals with nearest pre-meal and 2h post-meal readings', () => {
    const meals: MealLogForCorrelation[] = [
      {
        id: 'meal-1',
        title: 'Grilled Salmon + Cauliflower Rice',
        mealSlot: 'dinner',
        logDate: '2026-12-20',
        loggedAt: '2026-12-20T18:00:00Z',
        calories: 520,
        carbsG: 22,
        fiberG: 7,
        proteinG: 42,
        fatG: 24,
      },
      {
        id: 'meal-2',
        title: 'Pasta Alfredo',
        mealSlot: 'lunch',
        logDate: '2026-12-20',
        loggedAt: '2026-12-20T12:00:00Z',
        calories: 780,
        carbsG: 78,
        fiberG: 3,
        proteinG: 26,
        fatG: 32,
      },
    ]

    const readings: GlucoseReadingPoint[] = [
      { id: 'r1', recordedAt: '2026-12-20T11:50:00Z', readingDate: '2026-12-20', readingTime: '11:50', valueMgDl: 112, context: 'pre_meal' },
      { id: 'r2', recordedAt: '2026-12-20T14:05:00Z', readingDate: '2026-12-20', readingTime: '14:05', valueMgDl: 214, context: 'post_meal_2h' },
      { id: 'r3', recordedAt: '2026-12-20T17:55:00Z', readingDate: '2026-12-20', readingTime: '17:55', valueMgDl: 118, context: 'pre_meal' },
      { id: 'r4', recordedAt: '2026-12-20T20:00:00Z', readingDate: '2026-12-20', readingTime: '20:00', valueMgDl: 136, context: 'post_meal_2h' },
    ]

    const impacts = correlateMealsWithGlucose(meals, readings)
    expect(impacts).toHaveLength(2)

    const dinner = impacts.find((i) => i.foodLogId === 'meal-1')!
    expect(dinner.preMgDl).toBe(118)
    expect(dinner.postMgDl).toBe(136)
    expect(dinner.deltaMgDl).toBe(18)
    expect(dinner.netCarbsG).toBe(15)
    expect(dinner.outcome).toBe('steady')

    const lunch = impacts.find((i) => i.foodLogId === 'meal-2')!
    expect(lunch.preMgDl).toBe(112)
    expect(lunch.postMgDl).toBe(214)
    expect(lunch.deltaMgDl).toBe(102)
    expect(lunch.outcome).toBe('spike')
  })
})
