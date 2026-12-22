import { z } from 'zod'

/* ============================================================================
 * Type 1 / Diabetes Care Domain Types, Validation & Clinical Analytics
 *
 * SAFETY BOUNDARY: Nomkin tracks blood glucose, administered insulin, carbs,
 * ketones, and A1C labs for personal & caregiver visibility. It NEVER calculates,
 * prescribes, or recommends insulin doses — dosing decisions belong exclusively
 * to the person with diabetes and their qualified endocrinology care team.
 * ============================================================================ */

export const DIABETES_TYPES = ['none', 'type1', 'type2', 'prediabetes', 'gestational'] as const
export type DiabetesType = (typeof DIABETES_TYPES)[number]

export const GLUCOSE_UNITS = ['mg/dL', 'mmol/L'] as const
export type GlucoseUnit = (typeof GLUCOSE_UNITS)[number]

export const GLUCOSE_READING_CONTEXTS = [
  'fasting',
  'pre_meal',
  'post_meal_1h',
  'post_meal_2h',
  'bedtime',
  'overnight',
  'pre_exercise',
  'post_exercise',
  'hypo_check',
  'other',
] as const
export type GlucoseReadingContext = (typeof GLUCOSE_READING_CONTEXTS)[number]

export const GLUCOSE_SOURCES = ['meter', 'cgm', 'lab', 'manual'] as const
export type GlucoseSource = (typeof GLUCOSE_SOURCES)[number]

export const INSULIN_KINDS = ['bolus', 'basal', 'correction', 'mixed'] as const
export type InsulinKind = (typeof INSULIN_KINDS)[number]

export const INSULIN_DELIVERY_METHODS = ['mdi', 'pump', 'aid_pump', 'other'] as const
export type InsulinDeliveryMethod = (typeof INSULIN_DELIVERY_METHODS)[number]

export const GLUCOSE_SYMPTOMS = [
  'shaky',
  'sweaty',
  'dizzy',
  'irritable',
  'hungry',
  'confused',
  'headache',
  'thirsty',
  'frequent_urination',
  'fatigue',
  'nausea',
  'blurred_vision',
] as const
export type GlucoseSymptom = (typeof GLUCOSE_SYMPTOMS)[number]

export const DiabetesProfileSchema = z.object({
  diabetesType: z.enum(DIABETES_TYPES).default('none'),
  glucoseUnit: z.enum(GLUCOSE_UNITS).default('mg/dL'),
  /** Standard ADA target low boundary in mg/dL (default 70). */
  targetLowMgDl: z.number().int().min(55).max(120).default(70),
  /** Standard ADA target high boundary in mg/dL (default 180). */
  targetHighMgDl: z.number().int().min(120).max(300).default(180),
  /** Level 2 urgent hypoglycemia threshold (ADA standard: 54 mg/dL). */
  urgentLowMgDl: z.number().int().min(40).max(70).default(54),
  /** Level 2 very high hyperglycemia threshold (ADA standard: 250 mg/dL). */
  veryHighMgDl: z.number().int().min(180).max(400).default(250),
  /** ADA pre-meal upper target (default 130 mg/dL). */
  preMealTargetHighMgDl: z.number().int().min(90).max(200).default(130),
  /** ADA 1–2h post-meal upper target (default 180 mg/dL). */
  postMealTargetHighMgDl: z.number().int().min(120).max(260).default(180),
  /** Optional per-meal carb budget in grams (e.g., 45g or 60g) for predictable meal planning. */
  perMealCarbTargetG: z.number().min(5).max(200).nullable().optional(),
  /** Optional snack carb budget in grams (e.g., 15g). */
  snackCarbTargetG: z.number().min(0).max(100).nullable().optional(),
  /** Optional daily added sugar ceiling in grams (e.g., 20g or 25g). */
  maxAddedSugarG: z.number().min(0).max(150).nullable().optional(),
  /** Grams per "carb choice" / exchange (ADA standard: 15g). */
  carbChoiceGrams: z.number().min(5).max(30).default(15),
  /** Whether to highlight Net Carbs (total carbs minus fiber) alongside total carbs. */
  showNetCarbs: z.boolean().default(true),
  /** User-recorded rapid-acting insulin name (tracking only, e.g., Humalog, NovoLog, Fiasp). */
  rapidInsulinName: z.string().trim().max(80).nullable().optional(),
  /** User-recorded basal/long-acting insulin name (tracking only, e.g., Lantus, Tresiba). */
  basalInsulinName: z.string().trim().max(80).nullable().optional(),
  deliveryMethod: z.enum(INSULIN_DELIVERY_METHODS).nullable().optional(),
  /** Free-text reference notes from care team (e.g., endo targets/notes; NEVER auto-dosed). */
  careTeamRefNotes: z.string().trim().max(800).nullable().optional(),
  /** Emergency / hypo readiness notes (e.g., glucagon location, endo phone). */
  emergencyNotes: z.string().trim().max(500).nullable().optional(),
})

export type DiabetesProfile = z.infer<typeof DiabetesProfileSchema>

export const MealPlanMemberTweakSchema = z.object({
  portionMultiplier: z.number().min(0.1).max(6).optional(),
  platingNote: z.string().trim().max(400).optional(),
  carbSwap: z.string().trim().max(240).optional(),
  targetCarbsG: z.number().min(0).max(300).optional(),
})

export type MealPlanMemberTweak = z.infer<typeof MealPlanMemberTweakSchema>

export const DEFAULT_DIABETES_PROFILE: DiabetesProfile = {
  diabetesType: 'none',
  glucoseUnit: 'mg/dL',
  targetLowMgDl: 70,
  targetHighMgDl: 180,
  urgentLowMgDl: 54,
  veryHighMgDl: 250,
  preMealTargetHighMgDl: 130,
  postMealTargetHighMgDl: 180,
  perMealCarbTargetG: null,
  snackCarbTargetG: null,
  maxAddedSugarG: null,
  carbChoiceGrams: 15,
  showNetCarbs: true,
  rapidInsulinName: null,
  basalInsulinName: null,
  deliveryMethod: null,
  careTeamRefNotes: null,
  emergencyNotes: null,
}

export function normalizeDiabetesProfile(
  raw: Partial<DiabetesProfile> | null | undefined,
): DiabetesProfile {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_DIABETES_PROFILE }
  const parsed = DiabetesProfileSchema.safeParse({
    ...DEFAULT_DIABETES_PROFILE,
    ...raw,
  })
  if (!parsed.success) return { ...DEFAULT_DIABETES_PROFILE }
  const p = parsed.data
  // Ensure thresholds remain logically ordered
  const urgentLow = Math.min(p.urgentLowMgDl, p.targetLowMgDl - 5)
  const targetHigh = Math.max(p.targetHighMgDl, p.targetLowMgDl + 20)
  const veryHigh = Math.max(p.veryHighMgDl, targetHigh + 20)
  return {
    ...p,
    urgentLowMgDl: Math.max(40, urgentLow),
    targetHighMgDl: targetHigh,
    veryHighMgDl: veryHigh,
  }
}

export function hasDiabetesManagement(member: {
  diabetesProfileJson?: Partial<DiabetesProfile> | null
  medicalNotes?: string[] | null
} | null | undefined): boolean {
  if (!member) return false
  if (member.diabetesProfileJson?.diabetesType && member.diabetesProfileJson.diabetesType !== 'none') {
    return true
  }
  const notes = member.medicalNotes ?? []
  return notes.some((n) => /\b(?:pre)?diabet|\b(?:t1d|t2d|insulin|glycemic|cgm)\b/i.test(n))
}

/* ============================================================================
 * Unit Conversions & Formatting
 * ============================================================================ */

const MGDL_PER_MMOL = 18.0182

export function mgdlToMmol(mgdl: number): number {
  if (!Number.isFinite(mgdl) || mgdl < 0) return 0
  return Math.round((mgdl / MGDL_PER_MMOL) * 10) / 10
}

export function mmolToMgdl(mmol: number): number {
  if (!Number.isFinite(mmol) || mmol < 0) return 0
  return Math.round(mmol * MGDL_PER_MMOL)
}

export function formatGlucose(mgdl: number, unit: GlucoseUnit = 'mg/dL'): string {
  if (!Number.isFinite(mgdl)) return '—'
  if (unit === 'mmol/L') {
    return `${mgdlToMmol(mgdl).toFixed(1)} mmol/L`
  }
  return `${Math.round(mgdl)} mg/dL`
}

export function formatGlucoseValue(mgdl: number, unit: GlucoseUnit = 'mg/dL'): string {
  if (!Number.isFinite(mgdl)) return '—'
  return unit === 'mmol/L' ? mgdlToMmol(mgdl).toFixed(1) : `${Math.round(mgdl)}`
}

export const GLUCOSE_CONTEXT_LABELS: Record<GlucoseReadingContext, string> = {
  fasting: 'Fasting',
  pre_meal: 'Pre-Meal',
  post_meal_1h: '1h Post-Meal',
  post_meal_2h: '2h Post-Meal',
  bedtime: 'Bedtime',
  overnight: 'Overnight',
  pre_exercise: 'Pre-Exercise',
  post_exercise: 'Post-Exercise',
  hypo_check: 'Low Check',
  other: 'Other',
}

export const DIABETES_TYPE_LABELS: Record<DiabetesType, string> = {
  none: 'None',
  type1: 'Type 1 (Insulin-Dependent)',
  type2: 'Type 2',
  prediabetes: 'Prediabetes',
  gestational: 'Gestational',
}

/* ============================================================================
 * Classification & Safety Guidance
 * ============================================================================ */

export type GlucoseRangeLevel = 'urgent_low' | 'low' | 'in_range' | 'high' | 'very_high'

export interface GlucoseClassification {
  level: GlucoseRangeLevel
  label: string
  tone: 'danger' | 'warning' | 'success'
  safetyAlert: string | null
}

export function classifyGlucoseLevel(
  valueMgDl: number,
  profileInput?: Partial<DiabetesProfile> | null,
): GlucoseClassification {
  const p = normalizeDiabetesProfile(profileInput)
  const urgentLowStr = formatGlucose(p.urgentLowMgDl, p.glucoseUnit)
  const targetLowStr = formatGlucose(p.targetLowMgDl, p.glucoseUnit)
  const veryHighStr = formatGlucose(p.veryHighMgDl, p.glucoseUnit)
  if (valueMgDl < p.urgentLowMgDl) {
    return {
      level: 'urgent_low',
      label: 'Urgent Low',
      tone: 'danger',
      safetyAlert:
        `Level 2 hypoglycemia (<${urgentLowStr}). Follow your care team’s emergency low protocol immediately (fast-acting carbs if conscious & able to swallow, 15-min recheck; use glucagon / call emergency services if severe or unresponsive).`,
    }
  }
  if (valueMgDl < p.targetLowMgDl) {
    return {
      level: 'low',
      label: 'Low',
      tone: 'danger',
      safetyAlert:
        `Hypoglycemia (<${targetLowStr}). Standard ADA 15-15 guidance: consider 15g fast-acting carbohydrates (glucose tabs, 4 oz juice) and recheck blood sugar in 15 minutes per your care plan.`,
    }
  }
  if (valueMgDl <= p.targetHighMgDl) {
    return {
      level: 'in_range',
      label: 'In Range',
      tone: 'success',
      safetyAlert: null,
    }
  }
  if (valueMgDl < p.veryHighMgDl) {
    return {
      level: 'high',
      label: 'High',
      tone: 'warning',
      safetyAlert: null,
    }
  }
  return {
    level: 'very_high',
    label: 'Very High',
    tone: 'danger',
    safetyAlert:
      `Level 2 hyperglycemia (≥${veryHighStr}). For Type 1 diabetes, check blood or urine ketones, hydrate with water, and follow your care team’s sick-day / high-glucose action plan.`,
  }
}

export interface KetoneClassification {
  level: 'trace_moderate' | 'high' | 'urgent'
  tone: 'warning' | 'danger'
  safetyAlert: string
}

export function classifyKetones(ketonesMmol: number | null | undefined): KetoneClassification | null {
  if (typeof ketonesMmol !== 'number' || !Number.isFinite(ketonesMmol) || ketonesMmol < 0.6) {
    return null
  }
  if (ketonesMmol >= 3.0) {
    return {
      level: 'urgent',
      tone: 'danger',
      safetyAlert: `Urgent blood ketones (${ketonesMmol.toFixed(1)} mmol/L ≥3.0). High DKA risk — seek urgent medical evaluation immediately and follow your care team’s emergency sick-day protocol.`,
    }
  }
  if (ketonesMmol >= 1.5) {
    return {
      level: 'high',
      tone: 'danger',
      safetyAlert: `Elevated blood ketones (${ketonesMmol.toFixed(1)} mmol/L ≥1.5). Hydrate with water, contact your diabetes care team promptly, and follow your sick-day / ketone action plan.`,
    }
  }
  return {
    level: 'trace_moderate',
    tone: 'warning',
    safetyAlert: `Trace/moderate blood ketones (${ketonesMmol.toFixed(1)} mmol/L ≥0.6). Hydrate with water, monitor symptoms, and recheck ketones per your care plan.`,
  }
}

/* ============================================================================
 * Carb Counting, Net Carbs & Glycemic Meal Assessment
 * ============================================================================ */

export function computeNetCarbsG(carbsG: number, fiberG: number): number {
  const c = Number.isFinite(carbsG) ? Math.max(0, carbsG) : 0
  const f = Number.isFinite(fiberG) ? Math.max(0, fiberG) : 0
  return Math.round(Math.max(0, c - f) * 10) / 10
}

export function computeCarbChoices(carbsG: number, carbChoiceGrams = 15): number {
  const c = Number.isFinite(carbsG) ? Math.max(0, carbsG) : 0
  const step = Number.isFinite(carbChoiceGrams) && carbChoiceGrams > 0 ? carbChoiceGrams : 15
  return Math.round((c / step) * 2) / 2 // round to nearest 0.5 carb choice
}

export interface MealGlycemicAssessment {
  totalCarbsG: number
  fiberG: number
  netCarbsG: number
  addedSugarG: number
  carbChoices: number
  glycemicImpact: 'low' | 'moderate' | 'high'
  targetStatus: 'within_target' | 'near_limit' | 'over_target' | 'no_target'
  fatProteinDelayWarning: boolean
  notes: string[]
}

/**
 * Evaluates a single meal/serving for diabetic meal planning (carb counting, net carbs,
 * fiber buffering, added sugar, and ADA fat+protein delayed gastric emptying flag).
 */
export function assessMealGlycemicImpact(input: {
  carbsG: number
  fiberG?: number
  sugarG?: number
  addedSugarG?: number
  proteinG?: number
  fatG?: number
  perMealCarbTargetG?: number | null
  carbChoiceGrams?: number
}): MealGlycemicAssessment {
  const totalCarbsG = Math.round(Math.max(0, input.carbsG || 0) * 10) / 10
  const fiberG = Math.round(Math.max(0, input.fiberG || 0) * 10) / 10
  const addedSugarG = Math.round(Math.max(0, input.addedSugarG || 0) * 10) / 10
  const proteinG = Math.max(0, input.proteinG || 0)
  const fatG = Math.max(0, input.fatG || 0)
  const netCarbsG = computeNetCarbsG(totalCarbsG, fiberG)
  const carbChoices = computeCarbChoices(totalCarbsG, input.carbChoiceGrams ?? 15)

  const notes: string[] = []

  let targetStatus: MealGlycemicAssessment['targetStatus'] = 'no_target'
  if (typeof input.perMealCarbTargetG === 'number' && input.perMealCarbTargetG > 0) {
    if (totalCarbsG > input.perMealCarbTargetG) {
      targetStatus = 'over_target'
      notes.push(
        `Exceeds per-meal carb budget (${totalCarbsG}g vs ${input.perMealCarbTargetG}g target) — consider a lower-carb side swap or smaller starch portion.`,
      )
    } else if (totalCarbsG >= input.perMealCarbTargetG * 0.85) {
      targetStatus = 'near_limit'
    } else {
      targetStatus = 'within_target'
    }
  }

  // ADA guidance: meals high in both fat (>=20g) and protein (>=30g) can delay gastric emptying
  // and cause a secondary blood sugar rise 3–5 hours after eating.
  const fatProteinDelayWarning = fatG >= 20 && proteinG >= 30
  if (fatProteinDelayWarning) {
    notes.push('High fat + protein meal: may cause delayed glucose rise 3–5h post-meal.')
  }

  if (addedSugarG >= 12) {
    notes.push(`Higher added sugar (${addedSugarG}g) — rapid glucose spike risk.`)
  } else if (fiberG >= 6 && totalCarbsG > 0) {
    notes.push(`Good fiber buffer (${fiberG}g fiber) helps steady post-meal glucose.`)
  }

  // Heuristic glycemic impact classification from net carbs, added sugar, and fiber ratio
  const fiberRatio = totalCarbsG > 0 ? fiberG / totalCarbsG : 1
  let glycemicImpact: MealGlycemicAssessment['glycemicImpact'] = 'moderate'
  if (netCarbsG <= 25 && addedSugarG <= 5) {
    glycemicImpact = 'low'
  } else if (netCarbsG >= 55 || addedSugarG >= 15 || (netCarbsG >= 40 && fiberRatio < 0.1)) {
    glycemicImpact = 'high'
  }

  return {
    totalCarbsG,
    fiberG,
    netCarbsG,
    addedSugarG,
    carbChoices,
    glycemicImpact,
    targetStatus,
    fatProteinDelayWarning,
    notes,
  }
}

/* ============================================================================
 * ADA Clinical Glycemic Analytics (TIR, GMI, CV%, Context Breakdown, 24h AGP)
 * ============================================================================ */

export interface GlucoseReadingPoint {
  id: string
  recordedAt: Date | string
  readingDate: string
  readingTime: string
  valueMgDl: number
  context: GlucoseReadingContext
  source?: GlucoseSource | string
  foodLogId?: string | null
  carbsConsumedG?: number | null
  rescueCarbsG?: number | null
  ketonesMmol?: number | null
  notes?: string | null
}

export interface TirBreakdown {
  urgentLowCount: number
  lowCount: number
  inRangeCount: number
  highCount: number
  veryHighCount: number
  urgentLowPct: number
  lowPct: number
  inRangePct: number
  highPct: number
  veryHighPct: number
  /** Combined TBR (< targetLowMgDl) */
  belowRangePct: number
  /** Combined TAR (> targetHighMgDl) */
  aboveRangePct: number
}

export interface ContextGlucoseSummary {
  context: GlucoseReadingContext
  label: string
  count: number
  meanMgDl: number
  minMgDl: number
  maxMgDl: number
  inRangePct: number
}

export interface HourlyAgpBucket {
  hour: number // 0..23
  count: number
  meanMgDl: number | null
  medianMgDl: number | null
  p25MgDl: number | null
  p75MgDl: number | null
  minMgDl: number | null
  maxMgDl: number | null
}

export interface GlycemicStats {
  count: number
  meanMgDl: number | null
  medianMgDl: number | null
  minMgDl: number | null
  maxMgDl: number | null
  sdMgDl: number | null
  /** Coefficient of Variation (%CV = SD / Mean * 100). ADA stable target: <= 36%. */
  cvPct: number | null
  /** ADA Glucose Management Indicator (estimated A1C % = 3.31 + 0.02392 * mean_mgdl). */
  gmiPct: number | null
  tir: TirBreakdown
  byContext: ContextGlucoseSummary[]
  hourlyProfile: HourlyAgpBucket[]
  latestReading: {
    valueMgDl: number
    recordedAt: string
    context: GlucoseReadingContext
    level: GlucoseRangeLevel
  } | null
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  if (sorted.length === 1) return sorted[0]!
  const idx = (sorted.length - 1) * p
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return sorted[lo]!
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo)
}

function parseHourFromReading(r: GlucoseReadingPoint): number | null {
  if (typeof r.readingTime === 'string' && /^\d{1,2}:\d{2}/.test(r.readingTime)) {
    const h = Number(r.readingTime.split(':')[0])
    if (Number.isInteger(h) && h >= 0 && h <= 23) return h
  }
  const d = r.recordedAt instanceof Date ? r.recordedAt : new Date(r.recordedAt)
  if (!Number.isNaN(d.getTime())) return d.getHours()
  return null
}

export function computeGlycemicStats(
  readings: readonly GlucoseReadingPoint[],
  profileInput?: Partial<DiabetesProfile> | null,
): GlycemicStats {
  const p = normalizeDiabetesProfile(profileInput)
  const emptyTir: TirBreakdown = {
    urgentLowCount: 0,
    lowCount: 0,
    inRangeCount: 0,
    highCount: 0,
    veryHighCount: 0,
    urgentLowPct: 0,
    lowPct: 0,
    inRangePct: 0,
    highPct: 0,
    veryHighPct: 0,
    belowRangePct: 0,
    aboveRangePct: 0,
  }
  const emptyHourly: HourlyAgpBucket[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    count: 0,
    meanMgDl: null,
    medianMgDl: null,
    p25MgDl: null,
    p75MgDl: null,
    minMgDl: null,
    maxMgDl: null,
  }))

  const valid = readings.filter((r) => Number.isFinite(r.valueMgDl) && r.valueMgDl > 0)
  if (valid.length === 0) {
    return {
      count: 0,
      meanMgDl: null,
      medianMgDl: null,
      minMgDl: null,
      maxMgDl: null,
      sdMgDl: null,
      cvPct: null,
      gmiPct: null,
      tir: emptyTir,
      byContext: [],
      hourlyProfile: emptyHourly,
      latestReading: null,
    }
  }

  const values = valid.map((r) => r.valueMgDl)
  const sorted = [...values].sort((a, b) => a - b)
  const count = values.length
  const sum = values.reduce((acc, v) => acc + v, 0)
  const mean = sum / count
  const median = percentile(sorted, 0.5)
  const min = sorted[0]!
  const max = sorted[sorted.length - 1]!

  const variance =
    count > 1 ? values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (count - 1) : 0
  const sd = Math.sqrt(variance)
  const cvPct = mean > 0 && count > 1 ? Math.round((sd / mean) * 1000) / 10 : null
  // Bergenstal et al. 2018 ADA GMI equation: GMI(%) = 3.31 + 0.02392 × [mean glucose in mg/dL]
  const gmiPct = count >= 3 ? Math.round((3.31 + 0.02392 * mean) * 10) / 10 : null

  let urgentLowCount = 0
  let lowCount = 0
  let inRangeCount = 0
  let highCount = 0
  let veryHighCount = 0

  const contextBuckets = new Map<GlucoseReadingContext, number[]>()
  const hourBuckets: number[][] = Array.from({ length: 24 }, () => [])

  for (const r of valid) {
    const cls = classifyGlucoseLevel(r.valueMgDl, p).level
    if (cls === 'urgent_low') urgentLowCount++
    else if (cls === 'low') lowCount++
    else if (cls === 'in_range') inRangeCount++
    else if (cls === 'high') highCount++
    else veryHighCount++

    const ctxList = contextBuckets.get(r.context) ?? []
    ctxList.push(r.valueMgDl)
    contextBuckets.set(r.context, ctxList)

    const h = parseHourFromReading(r)
    if (h !== null) hourBuckets[h]!.push(r.valueMgDl)
  }

  const pct = (n: number) => Math.round((n / count) * 1000) / 10
  const tir: TirBreakdown = {
    urgentLowCount,
    lowCount,
    inRangeCount,
    highCount,
    veryHighCount,
    urgentLowPct: pct(urgentLowCount),
    lowPct: pct(lowCount),
    inRangePct: pct(inRangeCount),
    highPct: pct(highCount),
    veryHighPct: pct(veryHighCount),
    belowRangePct: pct(urgentLowCount + lowCount),
    aboveRangePct: pct(highCount + veryHighCount),
  }

  const byContext: ContextGlucoseSummary[] = []
  for (const ctx of GLUCOSE_READING_CONTEXTS) {
    const arr = contextBuckets.get(ctx)
    if (!arr || arr.length === 0) continue
    const ctxMean = arr.reduce((a, b) => a + b, 0) / arr.length
    const ctxInRange = arr.filter((v) => v >= p.targetLowMgDl && v <= p.targetHighMgDl).length
    byContext.push({
      context: ctx,
      label: GLUCOSE_CONTEXT_LABELS[ctx],
      count: arr.length,
      meanMgDl: Math.round(ctxMean),
      minMgDl: Math.min(...arr),
      maxMgDl: Math.max(...arr),
      inRangePct: Math.round((ctxInRange / arr.length) * 100),
    })
  }

  const hourlyProfile: HourlyAgpBucket[] = hourBuckets.map((arr, hour) => {
    if (arr.length === 0) {
      return {
        hour,
        count: 0,
        meanMgDl: null,
        medianMgDl: null,
        p25MgDl: null,
        p75MgDl: null,
        minMgDl: null,
        maxMgDl: null,
      }
    }
    const s = [...arr].sort((a, b) => a - b)
    const m = s.reduce((a, b) => a + b, 0) / s.length
    return {
      hour,
      count: s.length,
      meanMgDl: Math.round(m),
      medianMgDl: Math.round(percentile(s, 0.5)),
      p25MgDl: Math.round(percentile(s, 0.25)),
      p75MgDl: Math.round(percentile(s, 0.75)),
      minMgDl: s[0]!,
      maxMgDl: s[s.length - 1]!,
    }
  })

  const latest = [...valid].sort(
    (a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime(),
  )[0]!

  return {
    count,
    meanMgDl: Math.round(mean),
    medianMgDl: Math.round(median),
    minMgDl: min,
    maxMgDl: max,
    sdMgDl: count > 1 ? Math.round(sd * 10) / 10 : null,
    cvPct,
    gmiPct,
    tir,
    byContext,
    hourlyProfile,
    latestReading: {
      valueMgDl: latest.valueMgDl,
      recordedAt:
        latest.recordedAt instanceof Date ? latest.recordedAt.toISOString() : String(latest.recordedAt),
      context: latest.context,
      level: classifyGlucoseLevel(latest.valueMgDl, p).level,
    },
  }
}

/* ============================================================================
 * Meal ↔ Blood Sugar Correlation ("How did this meal affect Bill?")
 * ============================================================================ */

export interface MealLogForCorrelation {
  id: string
  title: string
  mealSlot: string
  logDate: string
  loggedAt: Date | string
  calories: number
  carbsG: number
  fiberG: number
  sugarG?: number
  addedSugarG?: number
  proteinG: number
  fatG: number
}

export interface MealGlucoseImpact {
  foodLogId: string
  title: string
  mealSlot: string
  logDate: string
  loggedAt: string
  carbsG: number
  fiberG: number
  netCarbsG: number
  preMgDl: number | null
  postMgDl: number | null
  postContext: GlucoseReadingContext | null
  deltaMgDl: number | null
  outcome: 'steady' | 'moderate_rise' | 'spike' | 'post_low' | 'incomplete'
}

export function correlateMealsWithGlucose(
  meals: readonly MealLogForCorrelation[],
  readings: readonly GlucoseReadingPoint[],
  profileInput?: Partial<DiabetesProfile> | null,
): MealGlucoseImpact[] {
  const p = normalizeDiabetesProfile(profileInput)
  const parsedReadings = readings
    .map((r) => ({
      ...r,
      ts: new Date(r.recordedAt).getTime(),
    }))
    .filter((r) => Number.isFinite(r.ts))

  const results: MealGlucoseImpact[] = []

  for (const meal of meals) {
    const mealTs = new Date(meal.loggedAt).getTime()
    if (!Number.isFinite(mealTs)) continue

    // Find explicit foodLogId matches first, else nearest reading in clinical windows
    const directPre = parsedReadings.find(
      (r) => r.foodLogId === meal.id && (r.context === 'pre_meal' || r.context === 'fasting'),
    )
    const directPost = parsedReadings.find(
      (r) =>
        r.foodLogId === meal.id && (r.context === 'post_meal_2h' || r.context === 'post_meal_1h'),
    )

    // Pre-meal window: 60 minutes before to 15 minutes after meal timestamp
    const preCandidate =
      directPre ??
      parsedReadings
        .filter((r) => {
          const diffMin = (r.ts - mealTs) / 60_000
          return diffMin >= -60 && diffMin <= 15 && r.context !== 'post_meal_1h' && r.context !== 'post_meal_2h'
        })
        .sort((a, b) => Math.abs(a.ts - mealTs) - Math.abs(b.ts - mealTs))[0]

    // Post-meal window: 60 to 195 minutes after meal timestamp (prefer 2h post-meal)
    const postCandidate =
      directPost ??
      parsedReadings
        .filter((r) => {
          const diffMin = (r.ts - mealTs) / 60_000
          return diffMin >= 60 && diffMin <= 195
        })
        .sort((a, b) => {
          const aScore = Math.abs((a.ts - mealTs) / 60_000 - 120)
          const bScore = Math.abs((b.ts - mealTs) / 60_000 - 120)
          return aScore - bScore
        })[0]

    if (!preCandidate && !postCandidate) continue

    const preMgDl = preCandidate?.valueMgDl ?? null
    const postMgDl = postCandidate?.valueMgDl ?? null
    const deltaMgDl = preMgDl !== null && postMgDl !== null ? postMgDl - preMgDl : null

    let outcome: MealGlucoseImpact['outcome'] = 'incomplete'
    if (postMgDl !== null) {
      if (postMgDl < p.targetLowMgDl) {
        outcome = 'post_low'
      } else if (postMgDl > p.postMealTargetHighMgDl || (deltaMgDl !== null && deltaMgDl >= 60)) {
        outcome = 'spike'
      } else if (deltaMgDl !== null && deltaMgDl >= 35) {
        outcome = 'moderate_rise'
      } else {
        outcome = 'steady'
      }
    }

    results.push({
      foodLogId: meal.id,
      title: meal.title,
      mealSlot: meal.mealSlot,
      logDate: meal.logDate,
      loggedAt: meal.loggedAt instanceof Date ? meal.loggedAt.toISOString() : String(meal.loggedAt),
      carbsG: Math.round(meal.carbsG * 10) / 10,
      fiberG: Math.round(meal.fiberG * 10) / 10,
      netCarbsG: computeNetCarbsG(meal.carbsG, meal.fiberG),
      preMgDl,
      postMgDl,
      postContext: postCandidate?.context ?? null,
      deltaMgDl,
      outcome,
    })
  }

  return results.sort((a, b) => new Date(b.loggedAt).getTime() - new Date(a.loggedAt).getTime())
}
