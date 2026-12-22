import { z } from 'zod'
import { normalizeDiabetesProfile, type DiabetesProfile } from './diabetes'

/* ============================================================================
 * Dietary Instructions (Pass 1 & Pass 2 Privacy-Preserving Nutrition Limits)
 *
 * Translates structured member profile fields and optional free-text medical
 * notes into condition-free culinary exclusions, nutrient limits, and style
 * preferences. Web-capable agents (meal-planner, kitchen-chat, hunt_recipes)
 * receive ONLY these structured instructions — never raw medicalNotes,
 * raw allergies text, or diabetesProfileJson.
 * ============================================================================ */

export const DIETARY_LIMIT_DIRECTIONS = ['max', 'min', 'target'] as const
export type DietaryLimitDirection = (typeof DIETARY_LIMIT_DIRECTIONS)[number]

export const DIETARY_LIMIT_UNITS = ['g', 'mg', 'kcal'] as const
export type DietaryLimitUnit = (typeof DIETARY_LIMIT_UNITS)[number]

export const DIETARY_LIMIT_PERIODS = ['per_meal', 'per_snack', 'per_day'] as const
export type DietaryLimitPeriod = (typeof DIETARY_LIMIT_PERIODS)[number]

export const DietaryLimitSchema = z.object({
  nutrient: z.string().trim().min(1).max(40),
  direction: z.enum(DIETARY_LIMIT_DIRECTIONS),
  amount: z.number().min(0).max(20000),
  unit: z.enum(DIETARY_LIMIT_UNITS),
  period: z.enum(DIETARY_LIMIT_PERIODS),
})

export type DietaryLimit = z.infer<typeof DietaryLimitSchema>

/**
 * Fixed structured schema with no free-text prose field so stored instructions
 * cannot carry narrative medical diagnoses or notes into web-capable agents.
 */
export const DietaryInstructionsSchema = z.object({
  exclusions: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  limits: z.array(DietaryLimitSchema).max(20).default([]),
  preferences: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
})

export type DietaryInstructions = z.infer<typeof DietaryInstructionsSchema>

export const EMPTY_DIETARY_INSTRUCTIONS: DietaryInstructions = {
  exclusions: [],
  limits: [],
  preferences: [],
}

/**
 * Rejects strings that name medical conditions, diagnoses, biomarkers, or
 * prescription medications so neither structured mapping nor Pass 1 synthesis
 * can pass condition names to web-capable agents.
 */
const MEDICAL_CONDITION_TERM_RE =
  /\b(?:(?:pre)?diabet\w*|t1d|t2d|insulin|glucagon|blood\s*sugar|glucose|glycemi[ac]|hypoglycemi\w*|hyperglycemi\w*|ketone\w*|ketoacidosis|dka|a1c|hba1c|cgm|mdi|bolus|basal|celiac|crohn\w*|colitis|ibs|ibd|gerd|hypertension|hypotension|heart\s*disease|cardiovascular|coronary|hyperlipidemia|dyslipidemia|high\s*cholesterol|kidney\s*disease|renal|ckd|gout|thyroid|hypothyroid\w*|hyperthyroid\w*|pcos|anemia|anemic|asthma|epilepsy|cancer|oncology|pregnan\w*|gestational|metformin|humalog|novolog|fiasp|lantus|tresiba|levemir|ozempic|wegovy|mounjaro|zepbound|glp-?1|statin\w*|warfarin|diagnosis|diagnosed|condition|medical|clinical|patient|endocrinolog\w*|doctor|physician|prescription|medication)\b/i

export function containsMedicalConditionTerm(text: string): boolean {
  if (typeof text !== 'string') return false
  return MEDICAL_CONDITION_TERM_RE.test(text)
}

function dedupeSanitizedStrings(items: readonly string[], maxLen: number, maxCount: number): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of items) {
    if (typeof raw !== 'string') continue
    const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, maxLen)
    if (!cleaned) continue
    if (containsMedicalConditionTerm(cleaned)) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
    if (out.length >= maxCount) break
  }
  return out
}

function dedupeSanitizedLimits(limits: readonly DietaryLimit[]): DietaryLimit[] {
  const map = new Map<string, DietaryLimit>()
  for (const l of limits) {
    const parsed = DietaryLimitSchema.safeParse(l)
    if (!parsed.success) continue
    const item = parsed.data
    const normNutrient = item.nutrient.toLowerCase().replace(/\s+/g, '_')
    if (containsMedicalConditionTerm(item.nutrient) || containsMedicalConditionTerm(normNutrient.replace(/_/g, ' '))) {
      continue
    }
    const key = `${normNutrient}|${item.direction}|${item.period}|${item.unit}`
    map.set(key, {
      ...item,
      nutrient: normNutrient,
      amount: Math.round(item.amount * 10) / 10,
    })
    if (map.size >= 20) break
  }
  return [...map.values()]
}

/**
 * Validates and sanitizes a raw DietaryInstructions payload, dropping any item
 * that fails schema checks or mentions a medical condition/medication term.
 */
export function sanitizeDietaryInstructions(
  raw: unknown,
): DietaryInstructions {
  if (!raw || typeof raw !== 'object') {
    return { exclusions: [], limits: [], preferences: [] }
  }
  const obj = raw as Record<string, unknown>
  const rawExclusions = Array.isArray(obj.exclusions)
    ? obj.exclusions.filter((x): x is string => typeof x === 'string')
    : []
  const rawPreferences = Array.isArray(obj.preferences)
    ? obj.preferences.filter((x): x is string => typeof x === 'string')
    : []
  const rawLimits = Array.isArray(obj.limits)
    ? obj.limits.filter((x): x is DietaryLimit => Boolean(x && typeof x === 'object'))
    : []

  const sanitized: DietaryInstructions = {
    exclusions: dedupeSanitizedStrings(rawExclusions, 60, 30),
    limits: dedupeSanitizedLimits(rawLimits),
    preferences: dedupeSanitizedStrings(rawPreferences, 80, 30),
  }

  const parsed = DietaryInstructionsSchema.safeParse(sanitized)
  return parsed.success ? parsed.data : { exclusions: [], limits: [], preferences: [] }
}

export interface MemberProfileForDietaryInstructions {
  role?: string | null
  goalKind?: string | null
  birthYear?: number | null
  isManagedProfile?: boolean | null
  dailyCalorieTarget?: number | null
  dailyProteinTargetG?: number | null
  dailyCarbsTargetG?: number | null
  dailyFatTargetG?: number | null
  dailyFiberTargetG?: number | null
  allergies?: string[] | null
  dislikes?: string[] | null
  dietaryPreferences?: string[] | null
  diabetesProfileJson?: Partial<DiabetesProfile> | null
  dietaryInstructionsJson?: DietaryInstructions | null
}

function isChildProfileForLimits(m: MemberProfileForDietaryInstructions): boolean {
  if (m.role === 'child' || m.goalKind === 'child_growth') return true
  if (typeof m.birthYear === 'number' && new Date().getUTCFullYear() - m.birthYear < 18) return true
  return false
}

/**
 * Deterministic dietary restrictions for common medical conditions entered in
 * the allergies field (e.g. "celiac", "ibs", "crohn", "gerd", "hypertension")
 * so condition-named entries yield actionable restrictions without leaking
 * condition names into web-capable agents.
 */
const CONDITION_ALLERGY_MAPPINGS: ReadonlyArray<{
  pattern: RegExp
  exclusions?: readonly string[]
  limits?: readonly DietaryLimit[]
  preferences?: readonly string[]
}> = [
  {
    pattern: /\bceliac\b/i,
    exclusions: ['gluten', 'wheat', 'barley', 'rye'],
    preferences: ['strict gluten-free preparation'],
  },
  {
    pattern: /\bibs\b/i,
    preferences: ['low FODMAP friendly', 'avoid high-FODMAP triggers like onion and garlic'],
  },
  {
    pattern: /\b(?:crohn\w*|colitis|ibd)\b/i,
    preferences: ['gentle low-residue whole foods', 'avoid heavy fried and very spicy foods'],
  },
  {
    pattern: /\bgerd\b/i,
    preferences: ['avoid acidic spicy and high-fat trigger foods'],
  },
  {
    pattern: /\bhypertension\b/i,
    limits: [{ nutrient: 'sodium', direction: 'max', amount: 1500, unit: 'mg', period: 'per_day' }],
    preferences: ['low sodium'],
  },
  {
    pattern: /\b(?:high\s*cholesterol|hyperlipidemia|dyslipidemia|heart\s*disease|cardiovascular|coronary)\b/i,
    preferences: ['low saturated fat', 'high soluble fiber'],
  },
  {
    pattern: /\bgout\b/i,
    exclusions: ['organ meats'],
    preferences: ['low purine foods', 'limit shellfish and sugary drinks'],
  },
  {
    pattern: /\b(?:kidney\s*disease|renal|ckd)\b/i,
    preferences: ['moderate sodium and potassium', 'avoid high-phosphorus additives'],
  },
  {
    pattern: /\b(?:(?:pre)?diabet\w*|t1d|t2d|insulin|hypoglycemi\w*|hyperglycemi\w*)\b/i,
    preferences: ['low added sugar', 'prefer slow-digesting high-fiber carbohydrates'],
  },
]

/**
 * Returns entries from an allergies list that match medical condition terms
 * (used to prompt users toward Medical Notes and forward to Pass 1 synthesis).
 */
export function extractConditionTermsFromAllergies(allergies: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(allergies)) return []
  return allergies
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => Boolean(item) && containsMedicalConditionTerm(item))
}

/**
 * Deterministically maps structured member fields (allergies, dislikes,
 * diabetes profile limits, macro targets, and preferences) to condition-free
 * DietaryInstructions with no LLM call.
 */
export function compileStructuredDietaryInstructions(
  member: MemberProfileForDietaryInstructions | null | undefined,
): DietaryInstructions {
  if (!member) return { exclusions: [], limits: [], preferences: [] }

  const exclusions: string[] = []
  const limits: DietaryLimit[] = []
  const preferences: string[] = []

  // 1. Allergies -> strict exclusions (and condition-to-dietary mapping when a condition is entered)
  for (const item of member.allergies ?? []) {
    if (typeof item !== 'string' || !item.trim()) continue
    const trimmed = item.trim()
    if (containsMedicalConditionTerm(trimmed)) {
      for (const mapping of CONDITION_ALLERGY_MAPPINGS) {
        if (!mapping.pattern.test(trimmed)) continue
        if (mapping.exclusions) exclusions.push(...mapping.exclusions)
        if (mapping.limits) limits.push(...mapping.limits)
        if (mapping.preferences) preferences.push(...mapping.preferences)
      }
    } else {
      exclusions.push(trimmed)
    }
  }

  // 2. Dislikes -> avoid preferences
  for (const item of member.dislikes ?? []) {
    if (typeof item === 'string' && item.trim()) {
      preferences.push(`avoid ${item.trim()}`)
    }
  }

  // 3. Structured carb/sugar limits (never naming any medical condition)
  const dpRaw = member.diabetesProfileJson
  if (dpRaw && dpRaw.diabetesType && dpRaw.diabetesType !== 'none') {
    const dp = normalizeDiabetesProfile(dpRaw)
    if (typeof dp.perMealCarbTargetG === 'number' && dp.perMealCarbTargetG > 0) {
      limits.push({
        nutrient: 'carbohydrates',
        direction: 'max',
        amount: dp.perMealCarbTargetG,
        unit: 'g',
        period: 'per_meal',
      })
    }
    if (typeof dp.snackCarbTargetG === 'number' && dp.snackCarbTargetG >= 0) {
      limits.push({
        nutrient: 'carbohydrates',
        direction: 'max',
        amount: dp.snackCarbTargetG,
        unit: 'g',
        period: 'per_snack',
      })
    }
    if (typeof dp.maxAddedSugarG === 'number' && dp.maxAddedSugarG >= 0) {
      limits.push({
        nutrient: 'added_sugar',
        direction: 'max',
        amount: dp.maxAddedSugarG,
        unit: 'g',
        period: 'per_day',
      })
    }
    preferences.push(
      'low added sugar',
      'prefer slow-digesting high-fiber carbohydrates',
      'keep starches separate on the side for easy portioning',
      'include accurate per-serving carbohydrate and fiber counts',
    )
  }

  // 4. Adult daily macro targets (children never receive calorie-deficit targets)
  if (!isChildProfileForLimits(member)) {
    if (typeof member.dailyCalorieTarget === 'number' && member.dailyCalorieTarget > 0) {
      limits.push({
        nutrient: 'calories',
        direction: 'target',
        amount: member.dailyCalorieTarget,
        unit: 'kcal',
        period: 'per_day',
      })
    }
    if (typeof member.dailyProteinTargetG === 'number' && member.dailyProteinTargetG > 0) {
      limits.push({
        nutrient: 'protein',
        direction: 'target',
        amount: member.dailyProteinTargetG,
        unit: 'g',
        period: 'per_day',
      })
    }
    if (typeof member.dailyCarbsTargetG === 'number' && member.dailyCarbsTargetG > 0) {
      limits.push({
        nutrient: 'carbohydrates',
        direction: dpRaw?.diabetesType && dpRaw.diabetesType !== 'none' ? 'max' : 'target',
        amount: member.dailyCarbsTargetG,
        unit: 'g',
        period: 'per_day',
      })
    }
    if (typeof member.dailyFiberTargetG === 'number' && member.dailyFiberTargetG > 0) {
      limits.push({
        nutrient: 'fiber',
        direction: 'min',
        amount: member.dailyFiberTargetG,
        unit: 'g',
        period: 'per_day',
      })
    }
  } else {
    preferences.push('growth-positive balanced family portions')
  }

  // 5. Culinary preferences (sanitized against condition terms)
  for (const pref of member.dietaryPreferences ?? []) {
    if (typeof pref === 'string' && pref.trim()) {
      preferences.push(pref.trim())
    }
  }

  return sanitizeDietaryInstructions({ exclusions, limits, preferences })
}

/**
 * Merges deterministic structured instructions with optional Pass 1 synthesized
 * instructions extracted from free-text notes, re-validating and stripping any
 * condition names.
 */
export function mergeDietaryInstructions(
  structured: DietaryInstructions,
  synthesized: Partial<DietaryInstructions> | null | undefined,
): DietaryInstructions {
  if (!synthesized) return sanitizeDietaryInstructions(structured)
  return sanitizeDietaryInstructions({
    exclusions: [...structured.exclusions, ...(synthesized.exclusions ?? [])],
    limits: [...structured.limits, ...(synthesized.limits ?? [])],
    preferences: [...structured.preferences, ...(synthesized.preferences ?? [])],
  })
}

/**
 * Returns a member's stored DietaryInstructions (sanitized) when present,
 * otherwise compiles them deterministically from structured profile fields.
 */
export function resolveEffectiveDietaryInstructions(
  member: MemberProfileForDietaryInstructions | null | undefined,
): DietaryInstructions {
  if (!member) return { exclusions: [], limits: [], preferences: [] }
  if (member.dietaryInstructionsJson) {
    return sanitizeDietaryInstructions(member.dietaryInstructionsJson)
  }
  return compileStructuredDietaryInstructions(member)
}

export function formatDietaryLimit(limit: DietaryLimit): string {
  const dirLabel =
    limit.direction === 'max' ? 'at most' : limit.direction === 'min' ? 'at least' : 'target'
  const periodLabel =
    limit.period === 'per_meal'
      ? 'per meal'
      : limit.period === 'per_snack'
        ? 'per snack'
        : 'per day'
  const nutrientLabel = limit.nutrient.replace(/_/g, ' ')
  return `${dirLabel} ${limit.amount} ${limit.unit} ${nutrientLabel} ${periodLabel}`
}

export function formatDietaryInstructionsForPrompt(instructions: DietaryInstructions): string {
  const clean = sanitizeDietaryInstructions(instructions)
  const parts: string[] = []
  if (clean.exclusions.length > 0) {
    parts.push(`Exclusions (strict): no ${clean.exclusions.join(', no ')}`)
  }
  if (clean.limits.length > 0) {
    parts.push(`Limits: ${clean.limits.map(formatDietaryLimit).join(', ')}`)
  }
  if (clean.preferences.length > 0) {
    parts.push(`Preferences: ${clean.preferences.join(', ')}`)
  }
  return parts.join(' | ')
}

export function isDietaryInstructionsEmpty(instructions: DietaryInstructions | null | undefined): boolean {
  if (!instructions) return true
  return (
    instructions.exclusions.length === 0 &&
    instructions.limits.length === 0 &&
    instructions.preferences.length === 0
  )
}
