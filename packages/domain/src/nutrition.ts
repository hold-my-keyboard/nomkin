import { z } from 'zod'

export const MacroProfileSchema = z.object({
  calories: z.number().min(0),
  proteinG: z.number().min(0),
  carbsG: z.number().min(0),
  fatG: z.number().min(0),
  fiberG: z.number().min(0).default(0),
  sugarG: z.number().min(0).default(0),
  addedSugarG: z.number().min(0).default(0),
  saturatedFatG: z.number().min(0).default(0),
  sodiumMg: z.number().min(0).default(0),
  cholesterolMg: z.number().min(0).default(0),
})

export type MacroProfile = z.infer<typeof MacroProfileSchema>

export const MicronutrientsSchema = z.object({
  potassiumMg: z.number().min(0).optional(),
  calciumMg: z.number().min(0).optional(),
  ironMg: z.number().min(0).optional(),
  vitaminDMcg: z.number().min(0).optional(),
  vitaminCMg: z.number().min(0).optional(),
  vitaminB12Mcg: z.number().min(0).optional(),
  omega3Mg: z.number().min(0).optional(),
  magnesiumMg: z.number().min(0).optional(),
  zincMg: z.number().min(0).optional(),
  folateMcg: z.number().min(0).optional(),
})

export type Micronutrients = z.infer<typeof MicronutrientsSchema>

export type ActivityLevel = 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active'
export type GoalKind = 'lose_slow' | 'lose_moderate' | 'maintain' | 'lean_gain' | 'child_growth'

export const ACTIVITY_MULTIPLIERS: Record<ActivityLevel, number> = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
}

export interface BiometricInput {
  ageYears: number
  birthDate?: string | null
  sex: 'male' | 'female' | 'unspecified'
  heightCm: number
  weightKg: number
  bodyFatPct?: number | null
  activityLevel: ActivityLevel
  goal: GoalKind
  isChild?: boolean
}

export function computeAgeYearsFromBirthDate(
  birthDate: string | null | undefined,
  now: Date = new Date(),
): number | null {
  if (typeof birthDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate.trim())) return null
  const [y, m, d] = birthDate.trim().split('-').map(Number) as [number, number, number]
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  let age = now.getUTCFullYear() - y
  const monthDiff = now.getUTCMonth() + 1 - m
  if (monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < d)) {
    age -= 1
  }
  return age >= 0 && age <= 120 ? age : null
}

export interface TargetMethodology {
  formulaUsed: string
  proteinBasis: string
  weeklyRateLbs: number
  bmi: number | null
  leanMassKg: number | null
  citations: string[]
}

export interface TargetCalculation {
  mode: 'adult' | 'pediatric_growth'
  bmr: number | null
  tdee: number | null
  dailyCalories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  maxAddedSugarG: number
  maxSodiumMg: number
  note: string
  methodology: TargetMethodology
}

/**
 * Unit conversion helpers for imperial/metric profile entry & display.
 */
export function cmToFeetInches(cm: number): { feet: number; inches: number } {
  if (!Number.isFinite(cm) || cm <= 0) return { feet: 0, inches: 0 }
  const totalInches = Math.round(cm / 2.54)
  return {
    feet: Math.floor(totalInches / 12),
    inches: totalInches % 12,
  }
}

export function feetInchesToCm(feet: number, inches = 0): number {
  const safeFeet = Number.isFinite(feet) && feet > 0 ? feet : 0
  const safeInches = Number.isFinite(inches) && inches > 0 ? inches : 0
  return Math.round((safeFeet * 12 + safeInches) * 2.54 * 10) / 10
}

export function kgToLbs(kg: number): number {
  if (!Number.isFinite(kg) || kg <= 0) return 0
  return Math.round(kg * 2.2046226218 * 10) / 10
}

export function lbsToKg(lbs: number): number {
  if (!Number.isFinite(lbs) || lbs <= 0) return 0
  return Math.round((lbs / 2.2046226218) * 10) / 10
}

function hasValidBodyFatPct(bodyFatPct: number | null | undefined): bodyFatPct is number {
  return (
    typeof bodyFatPct === 'number' &&
    Number.isFinite(bodyFatPct) &&
    bodyFatPct >= 3 &&
    bodyFatPct <= 60
  )
}

function computeBmi(heightCm: number, weightKg: number): number | null {
  if (!Number.isFinite(heightCm) || !Number.isFinite(weightKg) || heightCm <= 30 || weightKg <= 2) {
    return null
  }
  const heightM = heightCm / 100
  return Math.round((weightKg / (heightM * heightM)) * 10) / 10
}

/**
 * Computes BMR using Katch-McArdle when valid body fat % (3..60) is known, else Mifflin-St Jeor (1990).
 */
export function computeAdultBmr(input: Pick<BiometricInput, 'ageYears' | 'sex' | 'heightCm' | 'weightKg' | 'bodyFatPct'>): number {
  if (hasValidBodyFatPct(input.bodyFatPct)) {
    const leanMassKg = input.weightKg * (1 - input.bodyFatPct / 100)
    return Math.round(370 + 21.6 * leanMassKg)
  }
  const base = 10 * input.weightKg + 6.25 * input.heightCm - 5 * input.ageYears
  const offset = input.sex === 'male' ? 5 : input.sex === 'female' ? -161 : -78
  return Math.round(base + offset)
}

/**
 * NASEM / IOM 2023 Dietary Reference Intakes (DRI) Estimated Energy Requirement (EER)
 * for children & adolescents (< 18 years) including growth energy deposition allowance.
 */
function computePediatricEer2023(input: {
  ageYears: number
  sex: 'male' | 'female' | 'unspecified'
  heightCm: number
  weightKg: number
  activityLevel: ActivityLevel
}): number {
  const age = Math.max(1, Math.min(17.9, input.ageYears))
  const heightCm = Math.max(60, Math.min(220, input.heightCm))
  const weightKg = Math.max(7, Math.min(150, input.weightKg))

  const boysEer = (): number => {
    if (age < 3) {
      return -716.45 - 1.0 * age + 17.82 * heightCm + 15.06 * weightKg + 20
    }
    const growthDeposition = age < 4 ? 20 : age <= 8 ? 15 : age <= 13 ? 25 : 20
    switch (input.activityLevel) {
      case 'sedentary':
        return -447.51 + 3.68 * age + 13.01 * heightCm + 13.15 * weightKg + growthDeposition
      case 'light':
        return 19.12 + 3.68 * age + 8.62 * heightCm + 20.28 * weightKg + growthDeposition
      case 'moderate':
        return -388.19 + 3.68 * age + 12.66 * heightCm + 20.46 * weightKg + growthDeposition
      case 'active':
      case 'very_active':
        return -671.75 + 3.68 * age + 15.38 * heightCm + 23.25 * weightKg + growthDeposition
    }
  }

  const girlsEer = (): number => {
    if (age < 3) {
      return -69.15 + 80.0 * age + 2.65 * heightCm + 54.15 * weightKg + 20
    }
    const growthDeposition = age < 4 ? 15 : age <= 8 ? 15 : age <= 13 ? 30 : 20
    switch (input.activityLevel) {
      case 'sedentary':
        return 55.59 - 22.25 * age + 8.43 * heightCm + 17.07 * weightKg + growthDeposition
      case 'light':
        return -297.54 - 22.25 * age + 12.77 * heightCm + 14.73 * weightKg + growthDeposition
      case 'moderate':
        return -189.55 - 22.25 * age + 11.74 * heightCm + 18.34 * weightKg + growthDeposition
      case 'active':
      case 'very_active':
        return -709.59 - 22.25 * age + 18.22 * heightCm + 14.25 * weightKg + growthDeposition
    }
  }

  const rawEer =
    input.sex === 'male'
      ? boysEer()
      : input.sex === 'female'
        ? girlsEer()
        : (boysEer() + girlsEer()) / 2

  const floor = age <= 3 ? 950 : age <= 8 ? 1200 : age <= 13 ? 1500 : 1700
  const ceiling = age <= 3 ? 1600 : age <= 8 ? 2400 : age <= 13 ? 3200 : 4000
  return Math.round(Math.max(floor, Math.min(ceiling, rawEer)))
}

/**
 * Calculates daily targets with medically backed standards and a strict pediatric safety guardrail:
 * profiles under 18 (or explicitly marked as child) NEVER receive weight-loss/deficit targets;
 * they instead receive growth-positive nutritional adequacy targets per NASEM/IOM 2023 DRI EER.
 */
export function calculateDailyTargets(input: BiometricInput): TargetCalculation {
  const birthDateAge = computeAgeYearsFromBirthDate(input.birthDate)
  const rawAge =
    birthDateAge !== null
      ? birthDateAge
      : Number.isFinite(input.ageYears) && input.ageYears > 0
        ? input.ageYears
        : input.isChild
          ? 8
          : 34

  const pediatric = Boolean(input.isChild) || rawAge < 18 || input.goal === 'child_growth'
  const safeHeightCm =
    Number.isFinite(input.heightCm) && input.heightCm >= 45 && input.heightCm <= 250
      ? input.heightCm
      : pediatric
        ? 128
        : 172
  const safeWeightKg =
    Number.isFinite(input.weightKg) && input.weightKg >= 5 && input.weightKg <= 350
      ? input.weightKg
      : pediatric
        ? 27
        : 75

  const safeInput: BiometricInput = {
    ...input,
    ageYears: Math.max(1, Math.min(115, rawAge)),
    heightCm: safeHeightCm,
    weightKg: safeWeightKg,
  }

  const bmi = computeBmi(safeInput.heightCm, safeInput.weightKg)

  if (pediatric) {
    const age = Math.max(1, Math.min(17, Math.round(safeInput.ageYears)))
    const dailyCalories = computePediatricEer2023({
      ageYears: age,
      sex: safeInput.sex,
      heightCm: safeInput.heightCm,
      weightKg: safeInput.weightKg,
      activityLevel: safeInput.activityLevel,
    })

    // NASEM/IOM Pediatric Protein DRI (0.95–1.1 g/kg) bounded within pediatric AMDR (10–30% kcal)
    const proteinPerKg = age <= 3 ? 1.1 : age <= 13 ? 1.0 : 0.95
    const minProtein = Math.max(16, Math.round((dailyCalories * 0.1) / 4))
    const maxProtein = Math.round((dailyCalories * 0.3) / 4)
    const proteinG = Math.max(minProtein, Math.min(maxProtein, Math.round(safeInput.weightKg * proteinPerKg)))

    // IOM Pediatric Fat AMDR (30% kcal; 25–35% range for 4–18y)
    const fatG = Math.round((dailyCalories * 0.3) / 9)
    const minCarbs = age <= 3 ? 100 : 130
    const carbsG = Math.max(minCarbs, Math.round((dailyCalories - proteinG * 4 - fatG * 9) / 4))

    // IOM Fiber AI: 14g / 1000 kcal, clamped cleanly by pediatric age band
    const rawFiber = Math.round((dailyCalories / 1000) * 14)
    const maxFiber = age <= 8 ? 25 : age <= 13 ? 31 : 34
    const fiberG = Math.max(14, Math.min(maxFiber, rawFiber))

    // NASEM 2019 Sodium CDRR for children & adolescents
    const maxSodiumMg = age <= 3 ? 1200 : age <= 8 ? 1500 : age <= 13 ? 1800 : 2300
    // AHA/AAP guideline: avoid added sugars entirely under 2 years old
    const maxAddedSugarG = age < 2 ? 0 : 25

    return {
      mode: 'pediatric_growth',
      bmr: null,
      tdee: null,
      dailyCalories,
      proteinG,
      carbsG,
      fatG,
      fiberG,
      maxAddedSugarG,
      maxSodiumMg,
      note: 'Growth-positive pediatric nutrition baseline via NASEM/IOM 2023 DRI EER (deficit tracking is strictly disabled for child profiles).',
      methodology: {
        formulaUsed: 'NASEM / IOM 2023 Pediatric DRI EER',
        proteinBasis: `NASEM/IOM Pediatric DRI (${proteinPerKg} g/kg, AMDR 10–30%)`,
        weeklyRateLbs: 0,
        bmi,
        leanMassKg: null,
        citations: [
          'NASEM (2023) Dietary Reference Intakes for Energy (Pediatric EER Equations)',
          'IOM / NASEM Acceptable Macronutrient Distribution Ranges (AMDR) & Fiber AI (14g/1000 kcal)',
          'AHA Pediatric Added Sugar Scientific Statement (0g <2y; ≤25g/day for ages 2–18)',
          'NASEM (2019) Dietary Reference Intakes for Sodium CDRR',
        ],
      },
    }
  }

  const useKatchMcArdle = hasValidBodyFatPct(safeInput.bodyFatPct)
  const leanMassKg = useKatchMcArdle
    ? Math.round(safeInput.weightKg * (1 - safeInput.bodyFatPct! / 100) * 10) / 10
    : null
  const bmr = computeAdultBmr(safeInput)
  const tdee = Math.round(bmr * ACTIVITY_MULTIPLIERS[safeInput.activityLevel])

  const deltaByGoal: Record<Exclude<GoalKind, 'child_growth'>, number> = {
    lose_slow: -300,
    lose_moderate: -500,
    maintain: 0,
    lean_gain: 250,
  }
  const effectiveGoal = safeInput.goal as Exclude<GoalKind, 'child_growth'>
  const rawCalories = tdee + deltaByGoal[effectiveGoal]
  const floorCalories = safeInput.sex === 'female' ? 1200 : 1500
  const dailyCalories = Math.max(floorCalories, rawCalories)
  const weeklyRateLbs = Math.round((((dailyCalories - tdee) * 7) / 3500) * 100) / 100

  // ISSN / Academy of Nutrition & Dietetics lean/adjusted-mass protein targeting, bounded by IOM AMDR (10–35% kcal)
  const isDeficit = effectiveGoal === 'lose_slow' || effectiveGoal === 'lose_moderate'
  let rawProteinG: number
  let proteinBasis: string

  if (leanMassKg !== null) {
    const lbmRate = isDeficit ? 2.2 : 2.0
    rawProteinG = Math.round(leanMassKg * lbmRate)
    proteinBasis = `ISSN Lean Body Mass (${lbmRate.toFixed(1)} g/kg LBM)`
  } else if (bmi !== null && bmi > 27) {
    const heightM = safeInput.heightCm / 100
    const referenceWeightKg = 25 * heightM * heightM
    const adjustedWeightKg = referenceWeightKg + 0.25 * (safeInput.weightKg - referenceWeightKg)
    const rate = isDeficit ? 1.85 : 1.65
    rawProteinG = Math.round(adjustedWeightKg * rate)
    proteinBasis = `AND/ISSN Adjusted Body Weight (BMI ${bmi} > 27; ${rate} g/kg ref+25% excess)`
  } else {
    const rate = isDeficit ? 1.85 : 1.65
    rawProteinG = Math.round(safeInput.weightKg * rate)
    proteinBasis = `ISSN Body Weight (${rate} g/kg)`
  }

  const minAmdrProteinG = Math.max(50, Math.round((dailyCalories * 0.1) / 4))
  const maxAmdrProteinG = Math.round((dailyCalories * 0.35) / 4)
  const proteinG = Math.max(minAmdrProteinG, Math.min(maxAmdrProteinG, rawProteinG))

  const fatG = Math.max(45, Math.round((dailyCalories * 0.27) / 9))
  const carbsG = Math.max(50, Math.round((dailyCalories - proteinG * 4 - fatG * 9) / 4))

  // IOM Adequate Intake: 14g fiber per 1,000 kcal, clamped sensibly by sex
  const rawFiberG = Math.round((dailyCalories / 1000) * 14)
  const [minFiber, maxFiber] =
    safeInput.sex === 'male' ? [28, 45] : safeInput.sex === 'female' ? [22, 36] : [25, 40]
  const fiberG = Math.max(minFiber, Math.min(maxFiber, rawFiberG))

  const formulaUsed = useKatchMcArdle ? 'Katch-McArdle (LBM)' : 'Mifflin-St Jeor (1990)'
  const citations = [
    useKatchMcArdle
      ? 'Katch & McArdle Lean Body Mass BMR Equation (370 + 21.6 × LBM_kg)'
      : 'Mifflin MD et al. (1990) Am J Clin Nutr — Predictive Equation for Resting Energy Expenditure',
    'ISSN Position Stand: Protein & Exercise (Jager et al., 2017) & AND Weight Management EAL',
    'IOM / NASEM Acceptable Macronutrient Distribution Ranges (Protein 10–35% kcal) & Fiber AI (14g/1000 kcal)',
    'AHA Added Sugar Limit (≤25g F / ≤36g M) & Sodium Limit (≤2300mg/day)',
  ]

  return {
    mode: 'adult',
    bmr,
    tdee,
    dailyCalories,
    proteinG,
    carbsG,
    fatG,
    fiberG,
    maxAddedSugarG: safeInput.sex === 'male' ? 36 : 25,
    maxSodiumMg: 2300,
    note:
      isDeficit
        ? 'High-protein, high-fiber satiety split calibrated via clinical reference equations for sustainable fat loss.'
        : effectiveGoal === 'lean_gain'
          ? 'Controlled surplus calibrated for lean tissue accretion with adequate protein and fiber.'
          : 'Balanced whole-food maintenance split calibrated to clinical DRI guardrails.',
    methodology: {
      formulaUsed,
      proteinBasis,
      weeklyRateLbs,
      bmi,
      leanMassKg,
      citations,
    },
  }
}

export function scaleMacros(base: MacroProfile, multiplier: number): MacroProfile {
  const safe = Math.max(0, multiplier)
  const r = (v: number) => Math.round(v * safe * 10) / 10
  return {
    calories: Math.round(base.calories * safe),
    proteinG: r(base.proteinG),
    carbsG: r(base.carbsG),
    fatG: r(base.fatG),
    fiberG: r(base.fiberG),
    sugarG: r(base.sugarG),
    addedSugarG: r(base.addedSugarG),
    saturatedFatG: r(base.saturatedFatG),
    sodiumMg: Math.round(base.sodiumMg * safe),
    cholesterolMg: Math.round(base.cholesterolMg * safe),
  }
}

export function sumMacros(items: readonly MacroProfile[]): MacroProfile {
  return items.reduce<MacroProfile>(
    (acc, item) => ({
      calories: Math.round(acc.calories + item.calories),
      proteinG: Math.round((acc.proteinG + item.proteinG) * 10) / 10,
      carbsG: Math.round((acc.carbsG + item.carbsG) * 10) / 10,
      fatG: Math.round((acc.fatG + item.fatG) * 10) / 10,
      fiberG: Math.round((acc.fiberG + item.fiberG) * 10) / 10,
      sugarG: Math.round((acc.sugarG + item.sugarG) * 10) / 10,
      addedSugarG: Math.round((acc.addedSugarG + item.addedSugarG) * 10) / 10,
      saturatedFatG: Math.round((acc.saturatedFatG + item.saturatedFatG) * 10) / 10,
      sodiumMg: Math.round(acc.sodiumMg + item.sodiumMg),
      cholesterolMg: Math.round(acc.cholesterolMg + item.cholesterolMg),
    }),
    {
      calories: 0,
      proteinG: 0,
      carbsG: 0,
      fatG: 0,
      fiberG: 0,
      sugarG: 0,
      addedSugarG: 0,
      saturatedFatG: 0,
      sodiumMg: 0,
      cholesterolMg: 0,
    },
  )
}

/**
 * Grams of protein per 100 kcal — key metric for identifying high-satiety, lean-protein foods.
 * >= 10g per 100 kcal is elite (chicken breast, egg whites, nonfat Greek yogurt, whey).
 */
export function proteinPer100Kcal(macros: Pick<MacroProfile, 'calories' | 'proteinG'>): number {
  if (macros.calories <= 0) return 0
  return Math.round((macros.proteinG / macros.calories) * 1000) / 10
}

/**
 * Exponential moving average for smoothing daily weight or rolling calorie adherence.
 */
export function exponentialMovingAverage(values: readonly number[], alpha = 0.25): number[] {
  if (!values.length) return []
  const result: number[] = [values[0]!]
  for (let i = 1; i < values.length; i++) {
    const prev = result[i - 1]!
    result.push(Math.round((alpha * values[i]! + (1 - alpha) * prev) * 100) / 100)
  }
  return result
}
