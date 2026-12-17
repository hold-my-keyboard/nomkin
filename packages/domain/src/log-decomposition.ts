/**
 * Smart Food Log Decomposition Contracts, Structured User-Override Locks,
 * Deterministic Constraint Extractor, Offline Heuristic Splitter & Macro Reconciler.
 */

import { z } from 'zod'
import { parseFractionNumber, parseTypedIngredientLine } from './ingredient-parser'
import type { ProductKind } from './product-guard'
import { normalizeCanonicalIngredientKey } from './recipe-fingerprint'

/* ============================================================================
 * Structured User-Override Locks (Single Source of Truth — Section 2.2)
 * ============================================================================ */

export const LOCKABLE_NUTRITION_FIELDS = [
  'calories',
  'proteinG',
  'carbsG',
  'fatG',
  'fiberG',
  'sugarG',
  'addedSugarG',
  'saturatedFatG',
  'sodiumMg',
  'cholesterolMg',
  'grams',
  'servings',
  'productId',
  'title',
] as const

export type LockableNutritionField = (typeof LOCKABLE_NUTRITION_FIELDS)[number]

export const LockableNutritionFieldSchema = z.enum(LOCKABLE_NUTRITION_FIELDS)

export const FieldLockEntrySchema = z.object({
  mode: z.enum(['total', 'per_unit']),
  value: z.union([z.number(), z.string(), z.null()]),
  unit: z.string().nullable().optional(),
  source: z.enum(['utterance', 'manual_edit', 'scale_reading', 'label_override']),
  lockedAt: z.string(),
  reason: z.string().optional(),
})

export type FieldLockEntry = z.infer<typeof FieldLockEntrySchema>

export type UserMacroLocks = Partial<Record<LockableNutritionField, FieldLockEntry>>

export const UserMacroLocksSchema: z.ZodType<UserMacroLocks> = z.record(
  LockableNutritionFieldSchema,
  FieldLockEntrySchema,
)

/* ============================================================================
 * Zod Schemas for Decomposition Plans, Official Labels & Clarifications
 * ============================================================================ */

export const UserDeclaredConstraintSchema = z.object({
  field: LockableNutritionFieldSchema,
  mode: z.enum(['total', 'per_unit']),
  value: z.number().finite().nonnegative(),
  unit: z.string().nullable().optional(),
  rawFragment: z.string(),
  appliesToHint: z.string().nullable().optional(),
  source: z.enum(['utterance', 'manual_edit', 'scale_reading', 'label_override']).default('utterance'),
})

export type UserDeclaredConstraint = z.infer<typeof UserDeclaredConstraintSchema>

export const OfficialLabelNoticeSchema = z.object({
  sourceLabel: z.string().optional(),
  productId: z.string().nullable().optional(),
  productName: z.string().nullable().optional(),
  labelCalories: z.number().finite().nonnegative(),
  labelProteinG: z.number().finite().nonnegative(),
  labelCarbsG: z.number().finite().nonnegative(),
  labelFatG: z.number().finite().nonnegative(),
  labelFiberG: z.number().finite().nonnegative().optional(),
  labelSugarG: z.number().finite().nonnegative().optional(),
  labelAddedSugarG: z.number().finite().nonnegative().optional(),
  labelSaturatedFatG: z.number().finite().nonnegative().optional(),
  labelSodiumMg: z.number().finite().nonnegative().optional(),
  labelCholesterolMg: z.number().finite().nonnegative().optional(),
  userLockedFields: z.array(LockableNutritionFieldSchema).default([]),
  deltaCalories: z.number().finite(),
  note: z.string().optional(),
  detectedAt: z.string().optional(),
})

export type OfficialLabelNotice = z.infer<typeof OfficialLabelNoticeSchema>

export const ClarificationPromptSchema = z.object({
  itemIndex: z.number().int().nonnegative().optional(),
  itemName: z.string().min(1),
  reason: z.string().min(1),
  question: z.string().min(1),
  suggestedBrands: z.array(z.string()).optional(),
  candidateProductIds: z.array(z.string()).optional(),
})

export type ClarificationPrompt = z.infer<typeof ClarificationPromptSchema>

export const ProductKindSchema = z.enum([
  'packaged_sku',
  'whole_food',
  'prepared_retail',
  'restaurant_menu',
  'supplement',
])

export const DecomposedComponentSchema = z.object({
  name: z.string().min(1),
  canonicalKey: z.string().optional(),
  rawText: z.string().optional(),
  quantity: z.number().finite().positive().default(1),
  unit: z.string().default('serving'),
  grams: z.number().finite().positive().nullable().optional(),
  brandHint: z.string().nullable().optional(),
  productKind: ProductKindSchema.optional(),
  isAmbiguous: z.boolean().optional(),
  ambiguityReason: z.string().nullable().optional(),
  clarifyingQuestion: z.string().nullable().optional(),
  userConstraints: z.array(UserDeclaredConstraintSchema).default([]),
  estimatedMacros: z
    .object({
      calories: z.number().finite().nonnegative().default(0),
      proteinG: z.number().finite().nonnegative().default(0),
      carbsG: z.number().finite().nonnegative().default(0),
      fatG: z.number().finite().nonnegative().default(0),
      fiberG: z.number().finite().nonnegative().optional(),
      sugarG: z.number().finite().nonnegative().optional(),
      addedSugarG: z.number().finite().nonnegative().optional(),
      saturatedFatG: z.number().finite().nonnegative().optional(),
      sodiumMg: z.number().finite().nonnegative().optional(),
      cholesterolMg: z.number().finite().nonnegative().optional(),
    })
    .optional(),
})

export type DecomposedComponent = z.infer<typeof DecomposedComponentSchema>

export const RecipeModificationSchema = z.object({
  action: z.enum(['add', 'remove', 'scale', 'substitute']),
  ingredientName: z.string().min(1),
  factor: z.number().finite().positive().optional(),
  replacementName: z.string().optional(),
  note: z.string().optional(),
})

export const DecomposedEntrySchema = z.object({
  entryKind: z.enum(['product', 'meal', 'recipe', 'quick_manual']),
  title: z.string().min(1),
  mealSlotHint: z.enum(['breakfast', 'lunch', 'dinner', 'snack', 'drink']).nullable().optional(),
  servings: z.number().finite().positive().default(1),
  productKind: ProductKindSchema.optional(),
  isStandaloneSideOrDrink: z.boolean().optional(),
  components: z.array(DecomposedComponentSchema).default([]),
  userConstraints: z.array(UserDeclaredConstraintSchema).default([]),
  recipeMatch: z
    .object({
      recipeId: z.string(),
      title: z.string(),
      confidence: z.number().min(0).max(1),
      modifications: z.array(RecipeModificationSchema).optional(),
    })
    .nullable()
    .optional(),
})

export type DecomposedEntry = z.infer<typeof DecomposedEntrySchema>

export const LogDecompositionPlanSchema = z.object({
  classification: z.enum([
    'single_product',
    'composed_meal',
    'compound_multi_entry',
    'existing_recipe_match',
  ]),
  rawInput: z.string(),
  entries: z.array(DecomposedEntrySchema).min(1),
  globalConstraints: z.array(UserDeclaredConstraintSchema).default([]),
  clarifications: z.array(ClarificationPromptSchema).default([]),
  notes: z.string().optional(),
})

export type LogDecompositionPlan = z.infer<typeof LogDecompositionPlanSchema>

const PRODUCT_KIND_ALIASES: Record<string, ProductKind> = {
  packaged_sku: 'packaged_sku',
  packaged: 'packaged_sku',
  branded: 'packaged_sku',
  brand: 'packaged_sku',
  condiment: 'packaged_sku',
  drink: 'packaged_sku',
  beverage: 'packaged_sku',
  snack: 'packaged_sku',
  whole_food: 'whole_food',
  whole: 'whole_food',
  fresh: 'whole_food',
  generic: 'whole_food',
  homemade: 'whole_food',
  produce: 'whole_food',
  meat: 'whole_food',
  poultry: 'whole_food',
  seafood: 'whole_food',
  dairy: 'whole_food',
  prepared_retail: 'prepared_retail',
  deli: 'prepared_retail',
  bakery: 'prepared_retail',
  prepared: 'prepared_retail',
  restaurant_menu: 'restaurant_menu',
  restaurant: 'restaurant_menu',
  fast_food: 'restaurant_menu',
  takeout: 'restaurant_menu',
  supplement: 'supplement',
}

function coercePositiveNum(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim()) : Number.NaN
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function coerceNonNegNum(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim()) : Number.NaN
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

function normalizeProductKind(v: unknown): ProductKind | undefined {
  if (typeof v !== 'string') return undefined
  const key = v.trim().toLowerCase().replace(/[\s-]+/g, '_')
  return PRODUCT_KIND_ALIASES[key]
}

function normalizeMealSlotHint(v: unknown): 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink' | null {
  if (typeof v !== 'string') return null
  const low = v.trim().toLowerCase()
  if (low === 'breakfast' || low === 'lunch' || low === 'dinner' || low === 'snack' || low === 'drink') {
    return low
  }
  if (low === 'beverage' || low === 'soda' || low === 'coffee') return 'drink'
  return null
}

function normalizeConstraintList(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) return []
  const validFields = new Set<string>(LOCKABLE_NUTRITION_FIELDS)
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((c) => {
      const fieldRaw = typeof c.field === 'string' ? c.field.trim() : ''
      const field = validFields.has(fieldRaw) ? fieldRaw : fieldRaw === 'kcal' ? 'calories' : null
      const val = coerceNonNegNum(c.value)
      if (!field || val === undefined) return null
      const mode = c.mode === 'per_unit' ? 'per_unit' : 'total'
      return {
        field,
        mode,
        value: val,
        unit: typeof c.unit === 'string' ? c.unit : field === 'calories' ? 'kcal' : 'g',
        rawFragment: typeof c.rawFragment === 'string' && c.rawFragment.trim() ? c.rawFragment : `${val}`,
        appliesToHint: typeof c.appliesToHint === 'string' ? c.appliesToHint : null,
        source:
          c.source === 'manual_edit' || c.source === 'scale_reading' || c.source === 'label_override'
            ? c.source
            : 'utterance',
      }
    })
    .filter(Boolean)
}

/**
 * Coerces common LLM JSON quirks (string numbers, synonym productKinds, `grams: 0`,
 * omitted optional arrays/rawInput) before strict Zod validation so Stage A never
 * silently discards a good AI meal decomposition!
 */
export function normalizeStageAPlanJson(raw: unknown, rawInput: string): unknown {
  if (!raw || typeof raw !== 'object') return raw
  const obj = raw as Record<string, unknown>
  const rawEntries = Array.isArray(obj.entries) ? obj.entries : []

  const entries = rawEntries
    .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
    .map((entry) => {
      const rawComps = Array.isArray(entry.components) ? entry.components : []
      const components = rawComps
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
        .map((comp) => {
          const name = typeof comp.name === 'string' ? cleanClausePrefix(comp.name) : ''
          if (!name) return null
          const gramsRaw = coercePositiveNum(comp.grams, 0)
          const estRaw =
            comp.estimatedMacros && typeof comp.estimatedMacros === 'object'
              ? (comp.estimatedMacros as Record<string, unknown>)
              : null
          const estCal = estRaw ? coerceNonNegNum(estRaw.calories) : undefined
          const estimatedMacros =
            estRaw && estCal !== undefined
              ? {
                  calories: estCal,
                  proteinG: coerceNonNegNum(estRaw.proteinG) ?? 0,
                  carbsG: coerceNonNegNum(estRaw.carbsG) ?? 0,
                  fatG: coerceNonNegNum(estRaw.fatG) ?? 0,
                  ...(coerceNonNegNum(estRaw.fiberG) !== undefined ? { fiberG: coerceNonNegNum(estRaw.fiberG) } : {}),
                  ...(coerceNonNegNum(estRaw.sugarG) !== undefined ? { sugarG: coerceNonNegNum(estRaw.sugarG) } : {}),
                  ...(coerceNonNegNum(estRaw.addedSugarG) !== undefined
                    ? { addedSugarG: coerceNonNegNum(estRaw.addedSugarG) }
                    : {}),
                  ...(coerceNonNegNum(estRaw.saturatedFatG) !== undefined
                    ? { saturatedFatG: coerceNonNegNum(estRaw.saturatedFatG) }
                    : {}),
                  ...(coerceNonNegNum(estRaw.sodiumMg) !== undefined
                    ? { sodiumMg: coerceNonNegNum(estRaw.sodiumMg) }
                    : {}),
                  ...(coerceNonNegNum(estRaw.cholesterolMg) !== undefined
                    ? { cholesterolMg: coerceNonNegNum(estRaw.cholesterolMg) }
                    : {}),
                }
              : undefined

          return {
            name,
            canonicalKey:
              typeof comp.canonicalKey === 'string' && comp.canonicalKey.trim()
                ? comp.canonicalKey.trim().toLowerCase()
                : normalizeCanonicalIngredientKey(name),
            rawText: typeof comp.rawText === 'string' && comp.rawText.trim() ? comp.rawText.trim() : name,
            quantity: coercePositiveNum(comp.quantity, 1),
            unit: typeof comp.unit === 'string' && comp.unit.trim() ? comp.unit.trim() : 'serving',
            grams: gramsRaw > 0 ? gramsRaw : null,
            brandHint: typeof comp.brandHint === 'string' && comp.brandHint.trim() ? comp.brandHint.trim() : null,
            productKind: normalizeProductKind(comp.productKind),
            isAmbiguous: typeof comp.isAmbiguous === 'boolean' ? comp.isAmbiguous : undefined,
            ambiguityReason:
              typeof comp.ambiguityReason === 'string' && comp.ambiguityReason.trim()
                ? comp.ambiguityReason.trim()
                : null,
            clarifyingQuestion:
              typeof comp.clarifyingQuestion === 'string' && comp.clarifyingQuestion.trim()
                ? comp.clarifyingQuestion.trim()
                : null,
            userConstraints: normalizeConstraintList(comp.userConstraints),
            ...(estimatedMacros ? { estimatedMacros } : {}),
          }
        })
        .filter(Boolean)

      const entryKindRaw = typeof entry.entryKind === 'string' ? entry.entryKind.trim().toLowerCase() : ''
      const entryKind =
        entryKindRaw === 'product' ||
        entryKindRaw === 'meal' ||
        entryKindRaw === 'recipe' ||
        entryKindRaw === 'quick_manual'
          ? entryKindRaw
          : components.length > 1
            ? 'meal'
            : 'product'

      const title =
        typeof entry.title === 'string' && entry.title.trim()
          ? entry.title.trim()
          : (components[0] as { name?: string } | undefined)?.name ?? rawInput.trim()

      return {
        entryKind,
        title,
        mealSlotHint: normalizeMealSlotHint(entry.mealSlotHint),
        servings: coercePositiveNum(entry.servings, 1),
        productKind: normalizeProductKind(entry.productKind),
        isStandaloneSideOrDrink: Boolean(entry.isStandaloneSideOrDrink),
        components,
        userConstraints: normalizeConstraintList(entry.userConstraints),
        recipeMatch: entry.recipeMatch && typeof entry.recipeMatch === 'object' ? entry.recipeMatch : null,
      }
    })

  const classRaw = typeof obj.classification === 'string' ? obj.classification.trim().toLowerCase() : ''
  const classification =
    classRaw === 'single_product' ||
    classRaw === 'composed_meal' ||
    classRaw === 'compound_multi_entry' ||
    classRaw === 'existing_recipe_match'
      ? classRaw
      : entries.length > 1
        ? 'compound_multi_entry'
        : entries[0]?.entryKind === 'meal'
          ? 'composed_meal'
          : 'single_product'

  return {
    classification,
    rawInput: typeof obj.rawInput === 'string' && obj.rawInput.trim() ? obj.rawInput : rawInput,
    entries,
    globalConstraints: normalizeConstraintList(obj.globalConstraints),
    clarifications: Array.isArray(obj.clarifications) ? obj.clarifications : [],
    ...(typeof obj.notes === 'string' ? { notes: obj.notes } : {}),
  }
}

/* ============================================================================
 * Deterministic User-Stated Constraint Extraction
 * ============================================================================ */

const PER_UNIT_SUFFIX_RE =
  /^\s*(?:each|a\s+(?:piece|slice|can|bottle|egg|serving|cup|tbsp|tsp|scoop|bar|tortilla|wrap|bun|roll|bagel|patty|cookie|cracker)|per\s+(?:piece|slice|can|bottle|egg|serving|cup|tbsp|tsp|scoop|bar|tortilla|wrap|bun|roll|bagel|patty|oz|cookie|cracker|unit)|\/\s*(?:ea|each|piece|slice|can|bottle|egg|tortilla|wrap|bun|roll|bagel|patty|serving|unit))\b/i

const PER_UNIT_CAPTURE_SOURCE =
  '(each|per\\s+[a-z]+|a\\s+(?:piece|slice|can|bottle|egg|serving|cup|tbsp|tsp|scoop|bar|tortilla|wrap|bun|roll|bagel|patty|cookie|cracker)\\b|\\/[ \\t]*[a-z]+)'

interface ConstraintPatternSpec {
  field: LockableNutritionField
  unit: string
  re: RegExp
}

const CONSTRAINT_PATTERNS: readonly ConstraintPatternSpec[] = [
  {
    field: 'calories',
    unit: 'kcal',
    re: new RegExp(`\\(?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:k?cal(?:ories?)?|cals?)\\s*${PER_UNIT_CAPTURE_SOURCE}?\\s*\\)?`, 'gi'),
  },
  {
    field: 'proteinG',
    unit: 'g',
    re: new RegExp(`\\(?\\s*(\\d+(?:\\.\\d+)?)\\s*g(?:rams?)?\\s*(?:of\\s+)?protein\\s*${PER_UNIT_CAPTURE_SOURCE}?\\s*\\)?`, 'gi'),
  },
  {
    field: 'carbsG',
    unit: 'g',
    re: new RegExp(`\\(?\\s*(\\d+(?:\\.\\d+)?)\\s*g(?:rams?)?\\s*(?:of\\s+)?(?:net\\s+)?carb(?:s|ohydrates?)?\\s*${PER_UNIT_CAPTURE_SOURCE}?\\s*\\)?`, 'gi'),
  },
  {
    field: 'fatG',
    unit: 'g',
    re: new RegExp(`\\(?\\s*(\\d+(?:\\.\\d+)?)\\s*g(?:rams?)?\\s*(?:of\\s+)?fat\\s*${PER_UNIT_CAPTURE_SOURCE}?\\s*\\)?`, 'gi'),
  },
  {
    field: 'fiberG',
    unit: 'g',
    re: new RegExp(`\\(?\\s*(\\d+(?:\\.\\d+)?)\\s*g(?:rams?)?\\s*(?:of\\s+)?fiber\\s*${PER_UNIT_CAPTURE_SOURCE}?\\s*\\)?`, 'gi'),
  },
  {
    field: 'addedSugarG',
    unit: 'g',
    re: new RegExp(`\\(?\\s*(\\d+(?:\\.\\d+)?)\\s*g(?:rams?)?\\s*(?:of\\s+)?added\\s+sugars?\\s*${PER_UNIT_CAPTURE_SOURCE}?\\s*\\)?`, 'gi'),
  },
  {
    field: 'sugarG',
    unit: 'g',
    re: new RegExp(`\\(?\\s*(\\d+(?:\\.\\d+)?)\\s*g(?:rams?)?\\s*(?:of\\s+)?(?<!added\\s)sugars?\\s*${PER_UNIT_CAPTURE_SOURCE}?\\s*\\)?`, 'gi'),
  },
  {
    field: 'sodiumMg',
    unit: 'mg',
    re: new RegExp(`\\(?\\s*(\\d+(?:\\.\\d+)?)\\s*mg\\s*(?:of\\s+)?sodium\\s*${PER_UNIT_CAPTURE_SOURCE}?\\s*\\)?`, 'gi'),
  },
]

function inferAppliesToHint(fullText: string, matchStart: number): string | null {
  const before = fullText.slice(0, matchStart)
  // Look back to the nearest clause separator (+, comma, semicolon, "on ", "with ")
  const clause = before
    .split(/[+,;]|\bon\b|\bwith\b/i)
    .pop()
    ?.replace(/\b(?:one|two|three|four|five|\d+)\s+(?:pieces?|slices?|cans?|bottles?|cups?|tbsp|tsp|oz)\s+(?:of\s+)?/gi, '')
    .replace(/[()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return clause && clause.length >= 2 ? clause : null
}

/**
 * Deterministically extracts user-declared numeric macro constraints from raw capture text.
 * Distinguishes `per_unit` (e.g. "100 calories each", "80 cal per slice") from
 * `total` (e.g. "(160 calories)", "30g protein").
 */
export function extractUserStatedConstraints(rawText: string): UserDeclaredConstraint[] {
  if (!rawText || !rawText.trim()) return []
  const constraints: UserDeclaredConstraint[] = []
  const seenSpans = new Set<string>()

  for (const spec of CONSTRAINT_PATTERNS) {
    const re = new RegExp(spec.re.source, spec.re.flags)
    let match: RegExpExecArray | null
    while ((match = re.exec(rawText)) !== null) {
      const value = Number(match[1])
      if (!Number.isFinite(value) || value < 0) continue

      const spanKey = `${spec.field}:${match.index}:${value}`
      if (seenSpans.has(spanKey)) continue
      seenSpans.add(spanKey)

      const capturedSuffix = match[2] ?? ''
      const trailingWindow = rawText.slice(match.index + match[0].length, match.index + match[0].length + 24)
      const isPerUnit =
        Boolean(capturedSuffix && PER_UNIT_SUFFIX_RE.test(capturedSuffix)) ||
        PER_UNIT_SUFFIX_RE.test(trailingWindow)

      const rawFragment = match[0].trim()
      constraints.push({
        field: spec.field,
        mode: isPerUnit ? 'per_unit' : 'total',
        value,
        unit: spec.unit,
        rawFragment,
        appliesToHint: inferAppliesToHint(rawText, match.index),
        source: 'utterance',
      })
    }
  }

  return constraints
}

export function stripConstraintFragments(text: string, constraints: readonly UserDeclaredConstraint[]): string {
  let out = text
  for (const c of constraints) {
    if (c.rawFragment) {
      out = out.replace(c.rawFragment, ' ')
    }
  }
  return out
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function constraintsToUserMacroLocks(
  constraints: readonly UserDeclaredConstraint[],
  source: FieldLockEntry['source'] = 'utterance',
  nowIso = new Date().toISOString(),
): UserMacroLocks {
  const locks: UserMacroLocks = {}
  for (const c of constraints) {
    locks[c.field] = {
      mode: c.mode,
      value: c.value,
      unit: c.unit ?? null,
      source: c.source ?? source,
      lockedAt: nowIso,
      reason: c.rawFragment,
    }
  }
  return locks
}

/* ============================================================================
 * Offline Deterministic Heuristic Decomposer (Zero-AI Fallback)
 * ============================================================================ */

const STANDALONE_DRINK_RE =
  /\b(?:pepsi|coke|coca[- ]?cola|diet\s+coke|coke\s+zero|pepsi\s+zero|sprite|dr\.?\s*pepper|mountain\s+dew|root\s+beer|ginger\s+ale|soda|pop|gatorade|powerade|bodyarmor|water|sparkling\s+water|lacroix|bubly|seltzer|iced\s+coffee|coffee|latte|cappuccino|espresso|tea|iced\s+tea|lemonade|orange\s+juice|apple\s+juice|juice|milk|fairlife|protein\s+shake|shake|smoothie|beer|wine|seltzer|monster|red\s+bull|celsius|ghost\s+energy|reign|energy\s+drink)\b/i

const RESTAURANT_COMBO_RE =
  /\b(?:big\s+mac|quarter\s+pounder|mcchicken|mcnuggets?|whopper|chick-fil-a|wendy'?s|baconator|crunchwrap|chalupa|burrito\s+bowl|sub(?:way)?|footlong|jersey\s+mike|panera|chipotle|in-n-out|five\s+guys|popeyes|culver'?s|sonic|arby'?s|taco\s+bell|mcdonald'?s|burger\s+king)\b/i

const RESTAURANT_SIDE_RE =
  /\b(?:fries|french\s+fries|onion\s+rings|hash\s*browns?|tots|tater\s+tots|cole\s*slaw|biscuit|mac\s+and\s+cheese|chips|mozzarella\s+sticks|nuggets?)\b/i

function toTitleCase(input: string): string {
  return input
    .trim()
    .split(/\s+/)
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : ''))
    .join(' ')
}

export function normalizeCommonFoodTypos(input: string): string {
  return input
    .replace(/\bmayonaise\b/gi, 'mayonnaise')
    .replace(/\bhome\s+made\b/gi, 'homemade')
    .replace(/\bavacado\b/gi, 'avocado')
    .replace(/\bbrocoli\b/gi, 'broccoli')
    .replace(/\byogart\b/gi, 'yogurt')
    .replace(/\bchiken\b/gi, 'chicken')
    .replace(/\bsandwhich\b/gi, 'sandwich')
}

export function cleanClausePrefix(input: string): string {
  return normalizeCommonFoodTypos(input)
    .replace(/^(?:and|with|plus|on|in|some|my|a\s+side\s+of|side\s+of|made\s+with)\s+/i, '')
    // Strip stray dimension/size prefixes like `8": `, `10" `, `12-inch `
    .replace(/^\d+(?:\.\d+)?\s*(?:"|''|in(?:ch(?:es)?)?)?\s*[:\-–—]?\s*/i, (m, offset, str) => {
      // Only strip if it actually had quotes, inches, or colon (preserve real counts like "2 slices")
      return /["':\-–—]|in(?:ch)?/i.test(m) ? '' : m
    })
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const PURE_MACRO_NAME_RE =
  /^(?:k?cal(?:ories?)?|cals?|protein|net\s+carbs?|carbs?|carbohydrates?|fat|saturated\s+fat|fiber|fibre|sugar|sugars|added\s+sugar|sodium|cholesterol|grams?|g|mg|oz)$/i

const WRAPPER_FOOD_RE = /\b(tortilla|wrap|pita|flatbread|bread|bun|roll|bagel|lavash)\b/i
const GENEROUS_PORTION_RE = /\b(?:heavy|full\s*filled|fully\s*filled|stuffed|loaded|packed|generous|heaping|thick|large|big|extra\s+full)\b/i

function extractParentheticalBrand(text: string): { brandHint: string | null; cleaned: string } {
  let brandHint: string | null = null
  const cleaned = text.replace(/\(([^()]{2,36})\)/g, (full, inner: string) => {
    const trimmed = inner.trim()
    // Ignore numeric/macro parentheticals like "(160 calories)" or "(100g)"
    if (/\d/.test(trimmed) || /\b(?:cal|kcal|protein|carb|fat|fiber|gram|oz|tbsp|tsp)\b/i.test(trimmed)) {
      return full
    }
    const lower = trimmed.toLowerCase()
    if (!brandHint && /^[a-z][a-z0-9'’&\s.-]{1,32}$/i.test(trimmed)) {
      brandHint = lower === 'dukes' || lower === "duke's" ? "Duke's" : toTitleCase(trimmed)
      return ' '
    }
    return full
  })
  return { brandHint, cleaned: cleaned.replace(/\s+/g, ' ').trim() }
}

function isPureMacroSegment(seg: string): { isPureMacro: boolean; constraints: UserDeclaredConstraint[] } {
  const constraints = extractUserStatedConstraints(seg)
  if (constraints.length === 0) return { isPureMacro: false, constraints }
  const stripped = stripConstraintFragments(seg, constraints)
    .replace(/[\d.,:;"'()\-–—/]+/g, ' ')
    .replace(/\b(?:of|with|and|about|approx|approximately|around|total|each|per)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return {
    isPureMacro: stripped.length === 0 || PURE_MACRO_NAME_RE.test(stripped),
    constraints,
  }
}

const SIZE_VOLUME_UNIT_RE =
  /^(\d+(?:\.\d+)?)\s*(fl\.?\s*oz\.?|fluid\s+ounces?|floz|ml|milliliters?|millilitres?|l|liters?|litres?|oz\.?|ounces?|g|grams?|gms?|kg|kilograms?|lb|lbs\.?|pounds?|cups?|tbsp\.?|tablespoons?|tsp\.?|teaspoons?|pints?|quarts?|gallons?)(?:\s+(?:can|bottle|glass|cup|jar|pack|packet|pouch|container|box|bag|size|each|total|of))*\s*$/i

const SIZE_UNIT_ALIAS: Record<string, string> = {
  'fl oz': 'fl_oz',
  'fl. oz': 'fl_oz',
  'fl. oz.': 'fl_oz',
  'fluid ounce': 'fl_oz',
  'fluid ounces': 'fl_oz',
  floz: 'fl_oz',
  ml: 'ml',
  milliliter: 'ml',
  milliliters: 'ml',
  millilitre: 'ml',
  millilitres: 'ml',
  l: 'l',
  liter: 'l',
  liters: 'l',
  litre: 'l',
  litres: 'l',
  oz: 'oz',
  'oz.': 'oz',
  ounce: 'oz',
  ounces: 'oz',
  g: 'g',
  gm: 'g',
  gms: 'g',
  gram: 'g',
  grams: 'g',
  kg: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  lb: 'lb',
  'lb.': 'lb',
  lbs: 'lb',
  'lbs.': 'lb',
  pound: 'lb',
  pounds: 'lb',
  cup: 'cup',
  cups: 'cup',
  tbsp: 'tbsp',
  'tbsp.': 'tbsp',
  tablespoon: 'tbsp',
  tablespoons: 'tbsp',
  tsp: 'tsp',
  'tsp.': 'tsp',
  teaspoon: 'tsp',
  teaspoons: 'tsp',
  pint: 'pint',
  pints: 'pint',
  quart: 'quart',
  quarts: 'quart',
  gallon: 'gallon',
  gallons: 'gallon',
}

function parsePureSizeOrVolumeSegment(seg: string): {
  quantity: number
  unit: string
  grams: number | null
  constraints: UserDeclaredConstraint[]
} | null {
  const constraints = extractUserStatedConstraints(seg)
  const withoutConstraints = stripConstraintFragments(seg, constraints)
    .replace(/^(?:about|approx\.?|approximately|around|size|with|at)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  const m = withoutConstraints.match(SIZE_VOLUME_UNIT_RE)
  if (!m) return null
  const qty = Number(m[1])
  if (!Number.isFinite(qty) || qty <= 0) return null
  const rawUnit = m[2]!.toLowerCase().replace(/\s+/g, ' ').trim()
  const unit = SIZE_UNIT_ALIAS[rawUnit] ?? SIZE_UNIT_ALIAS[rawUnit.replace(/\.$/, '')] ?? rawUnit
  const massMap: Record<string, number> = { g: 1, kg: 1000, oz: 28.3495, lb: 453.592 }
  const grams = unit in massMap ? Math.round(qty * massMap[unit]! * 10) / 10 : null
  return { quantity: qty, unit, grams, constraints }
}

function attachConstraintsToTarget(
  targetComp: DecomposedComponent | undefined,
  parentEntry: DecomposedEntry | undefined,
  constraints: readonly UserDeclaredConstraint[],
): void {
  if (!targetComp || constraints.length === 0) return
  const existingFields = new Set(targetComp.userConstraints.map((c) => c.field))
  for (const c of constraints) {
    if (!existingFields.has(c.field)) {
      targetComp.userConstraints.push(c)
      existingFields.add(c.field)
    }
  }
  if (parentEntry && parentEntry.components[0] === targetComp) {
    const entryFields = new Set(parentEntry.userConstraints.map((c) => c.field))
    for (const c of constraints) {
      if (!entryFields.has(c.field)) {
        parentEntry.userConstraints.push(c)
        entryFields.add(c.field)
      }
    }
  }
}

const HOMEMADE_SALAD_RE = /\b(?:homemade\s+)?(chicken|tuna|egg)\s+salad\b/i
const LIGHT_MAYO_MODIFIER_RE =
  /\b(light|lite|low[- ]?fat|reduced[- ]?fat|regular|real|duke'?s?|hellmann'?s?)?\s*(?:mayo|mayonnaise)\b/i

function maybeExpandHomemadeCompositeClause(clause: string): DecomposedComponent[] | null {
  const { brandHint: parenBrand, cleaned: withoutParen } = extractParentheticalBrand(clause)
  const cleaned = cleanClausePrefix(withoutParen)
  const saladMatch = cleaned.match(HOMEMADE_SALAD_RE)
  if (!saladMatch) return null
  const isHomemadeOrModified = /\bhomemade\b/i.test(cleaned) || /\b(?:with|using|made\s+with)\b/i.test(cleaned)
  if (!isHomemadeOrModified) return null

  const baseKind = saladMatch[1]!.toLowerCase()
  const mayoMatch = cleaned.match(LIGHT_MAYO_MODIFIER_RE)
  const mayoLabel = mayoMatch
    ? mayoMatch[1]
      ? `${mayoMatch[1].toLowerCase().startsWith('l') ? 'light' : mayoMatch[1].trim()} mayonnaise`
      : 'mayonnaise'
    : 'mayonnaise'

  const baseComp: DecomposedComponent =
    baseKind === 'chicken'
      ? {
          name: 'cooked chicken breast',
          canonicalKey: 'cooked_chicken_breast',
          rawText: 'cooked chicken breast',
          quantity: 4,
          unit: 'oz',
          grams: 113,
          productKind: 'whole_food',
          isAmbiguous: false,
          userConstraints: [],
          estimatedMacros: { calories: 186, proteinG: 35, carbsG: 0, fatG: 4, fiberG: 0 },
        }
      : baseKind === 'tuna'
        ? {
            name: 'canned light tuna in water',
            canonicalKey: 'canned_tuna',
            rawText: 'canned tuna',
            quantity: 1,
            unit: 'can',
            grams: 113,
            productKind: 'whole_food',
            isAmbiguous: false,
            userConstraints: [],
            estimatedMacros: { calories: 100, proteinG: 22, carbsG: 0, fatG: 1, fiberG: 0 },
          }
        : {
            name: 'hard-boiled eggs',
            canonicalKey: 'eggs',
            rawText: 'hard-boiled eggs',
            quantity: 2,
            unit: 'egg',
            grams: 100,
            productKind: 'whole_food',
            isAmbiguous: false,
            userConstraints: [],
            estimatedMacros: { calories: 144, proteinG: 12.6, carbsG: 1.1, fatG: 9.5, fiberG: 0 },
          }

  const isLightMayo = /\b(?:light|lite|low[- ]?fat|reduced[- ]?fat)\b/i.test(mayoLabel)
  const mayoBrandHint =
    parenBrand ??
    (/\bduke'?s?\b/i.test(cleaned) ? "Duke's" : /\bhellmann'?s?\b/i.test(cleaned) ? "Hellmann's" : null)
  const mayoComp: DecomposedComponent = {
    name: mayoLabel,
    canonicalKey: isLightMayo ? 'light_mayonnaise' : 'mayonnaise',
    rawText: mayoBrandHint ? `${mayoBrandHint} ${mayoLabel}` : mayoLabel,
    brandHint: mayoBrandHint,
    quantity: 1.5,
    unit: 'tbsp',
    grams: 22,
    productKind: 'packaged_sku',
    isAmbiguous: false,
    userConstraints: [],
    estimatedMacros: isLightMayo
      ? { calories: 55, proteinG: 0, carbsG: 1.5, fatG: 5, fiberG: 0 }
      : { calories: 140, proteinG: 0, carbsG: 0, fatG: 15, fiberG: 0 },
  }

  return [baseComp, mayoComp]
}

function buildComponentFromClause(clause: string, productKind?: ProductKind): DecomposedComponent {
  const { brandHint, cleaned: noParen } = extractParentheticalBrand(clause)
  const cleanedClause = cleanClausePrefix(noParen)
  const constraints = extractUserStatedConstraints(cleanedClause)
  const stripped = stripConstraintFragments(cleanedClause, constraints)
    .replace(/\b\d+(?:\.\d+)?\s*(?:"|''|in(?:ch(?:es)?)?)\b/gi, ' ')
    .replace(/[:;,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const parsed = parseTypedIngredientLine(stripped || cleanedClause)

  const qty = parsed.quantity ?? 1
  const unit = parsed.unit ?? 'serving'
  const cleanName = cleanClausePrefix(parsed.canonicalName.trim() || stripped || cleanedClause)

  return {
    name: cleanName,
    canonicalKey: parsed.canonicalKey || normalizeCanonicalIngredientKey(cleanName),
    rawText: cleanedClause,
    quantity: qty > 0 ? qty : 1,
    unit,
    grams: parsed.grams,
    ...(brandHint ? { brandHint } : {}),
    productKind,
    userConstraints: constraints,
  }
}

function deriveMealTitle(components: readonly DecomposedComponent[]): string {
  const names = components.map((c) => c.name.toLowerCase())
  const joined = names.join(' ')
  const hasBread = /\b(?:bread|toast|bun|bagel|muffin|roll)\b/i.test(joined)
  const hasWrap = /\b(?:tortilla|wrap|pita)\b/i.test(joined)
  const hasTuna = /\btuna\b/i.test(joined)
  const hasEgg = /\begg/i.test(joined)
  const hasChicken = /\bchicken\b/i.test(joined)
  const hasTurkey = /\bturkey\b/i.test(joined)

  if (hasTuna && hasBread) return hasEgg ? 'Tuna & Egg Salad Sandwich' : 'Tuna Fish Sandwich'
  if (hasTuna && hasWrap) return 'Tuna Wrap'
  if (hasChicken && hasWrap) return 'Chicken Wrap'
  if (hasChicken && hasBread) return 'Chicken Sandwich'
  if (hasTurkey && hasBread) return 'Turkey Sandwich'
  if (hasEgg && hasBread) return 'Egg Sandwich'

  const top = components
    .slice(0, 2)
    .map((c) => toTitleCase(c.name.replace(/\b(?:can|jar|bag)\b/gi, '').trim()))
    .filter(Boolean)
  return top.length >= 2 ? `${top[0]} & ${top[1]} Meal` : toTitleCase(top[0] || 'Composed Meal')
}

function splitRestaurantCombo(rawText: string): DecomposedEntry[] {
  const normalized = rawText
    .replace(/\bcombo\b|\bmeal\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const parts = normalized
    .split(/\s*(?:,|;|\+|\bwith\b|\band\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean)

  return parts.map((part) => {
    const comp = buildComponentFromClause(part, 'restaurant_menu')
    const isDrink = STANDALONE_DRINK_RE.test(part)
    return {
      entryKind: 'product' as const,
      title: toTitleCase(comp.name),
      mealSlotHint: isDrink ? ('drink' as const) : null,
      servings: comp.quantity,
      productKind: 'restaurant_menu' as const,
      isStandaloneSideOrDrink: isDrink || RESTAURANT_SIDE_RE.test(part),
      components: [comp],
      userConstraints: comp.userConstraints,
    }
  })
}

const TRAILING_MEAL_TOTAL_RE =
  /(?:^|[\s.;,]+)\(?\s*(?:meal\s+total|total\s+meal|overall\s+total|total\s+macros?|total\s+nutrition|nutrition\s+total|estimated\s+total)\s*(?:[:=–—-]|\()\s*([\s\S]+?)\)?\s*\.?$/i

const LEADING_MACRO_HEADER_RE =
  /^(?:meal\s+total|total|macros?|nutrition|calories|kcal|protein|carbs?|fat|fiber|sugar|sodium)$/i

function stripTrailingMealTotalClause(raw: string): {
  text: string
  mealTotalConstraints: UserDeclaredConstraint[]
} {
  const match = raw.match(TRAILING_MEAL_TOTAL_RE)
  if (!match || match.index === undefined) {
    return { text: raw, mealTotalConstraints: [] }
  }
  const tail = match[1]?.trim() ?? ''
  const extracted = extractUserStatedConstraints(tail)
  if (extracted.length === 0) {
    return { text: raw, mealTotalConstraints: [] }
  }
  const before = raw.slice(0, match.index).replace(/[\s.;,]+$/g, '').trim()
  if (!before) {
    return { text: raw, mealTotalConstraints: [] }
  }
  return {
    text: before,
    mealTotalConstraints: extracted.map((c) => ({ ...c, mode: 'total', appliesToHint: null })),
  }
}

function splitColonDishHeader(raw: string): {
  explicitTitle: string | null
  ingredientsText: string
} {
  // Find first colon that is NOT part of a clock time (6:30), ratio (85:15), or inch notation (8":)
  let colonIdx = -1
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== ':') continue
    const prev = i > 0 ? raw[i - 1]! : ''
    const next = i + 1 < raw.length ? raw[i + 1]! : ''
    if (/\d/.test(prev) && /\d/.test(next)) continue
    if (prev === '"' || prev === "'") continue
    colonIdx = i
    break
  }
  if (colonIdx <= 0) return { explicitTitle: null, ingredientsText: raw }

  const headerPart = raw.slice(0, colonIdx).trim()
  const bodyPart = raw.slice(colonIdx + 1).trim()
  if (headerPart.length < 3 || headerPart.length > 120 || bodyPart.length < 5) {
    return { explicitTitle: null, ingredientsText: raw }
  }
  if (LEADING_MACRO_HEADER_RE.test(headerPart)) {
    return { explicitTitle: null, ingredientsText: raw }
  }
  // Only treat as "<Dish Title>: <ingredient list>" when the right side actually lists multiple items
  // or a concrete quantified ingredient (not a short note).
  const bodyHasList = /[,;+]|\band\b|\bwith\b/i.test(bodyPart)
  if (!bodyHasList) {
    return { explicitTitle: null, ingredientsText: raw }
  }

  const headerSegments = headerPart
    .split(/\s*[,–—-]\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
  const explicitTitle =
    headerSegments.length >= 2
      ? `${toTitleCase(headerSegments[0]!)} (${toTitleCase(headerSegments.slice(1).join(', '))})`
      : toTitleCase(headerPart)

  return { explicitTitle, ingredientsText: bodyPart }
}

/**
 * Deterministic offline meal/capture splitter.
 * Separates standalone drinks/sides, detects restaurant combos as atomic menu items,
 * and groups homemade meal ingredients while preserving exact user macro constraints.
 */
export function heuristicDecomposeCapture(rawText: string): LogDecompositionPlan {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return {
      classification: 'single_product',
      rawInput: rawText,
      entries: [
        {
          entryKind: 'quick_manual',
          title: 'Quick Entry',
          servings: 1,
          components: [],
          userConstraints: [],
        },
      ],
      globalConstraints: [],
      clarifications: [],
    }
  }

  // 0. Strip trailing "Meal total (1146 calories, 72g protein, ...)" summaries so they never
  // attach onto the last ingredient (e.g. salsa = 1146 kcal!) and split "<Dish Title>: <ingredients>".
  const { text: withoutMealTotal, mealTotalConstraints } = stripTrailingMealTotalClause(trimmed)
  const { explicitTitle, ingredientsText } = splitColonDishHeader(withoutMealTotal)
  const workingText = ingredientsText

  // 1. Restaurant combo check (e.g. "Big Mac meal with medium fries and Diet Coke")
  if (
    !explicitTitle &&
    RESTAURANT_COMBO_RE.test(workingText) &&
    (/(?:,|;|\+|\bwith\b|\band\b)/i.test(workingText) || /\b(?:meal|combo)\b/i.test(workingText))
  ) {
    const comboEntries = splitRestaurantCombo(workingText)
    if (comboEntries.length > 1) {
      return {
        classification: 'compound_multi_entry',
        rawInput: rawText,
        entries: comboEntries,
        globalConstraints: mealTotalConstraints,
        clarifications: [],
        notes: 'Restaurant combo decomposed into atomic restaurant menu items.',
      }
    }
  }

  // 2. Top-level split by comma / semicolon first (often separates dish from standalone drink/side)
  const majorSegments = workingText
    .split(/\s*[;,]\s*/)
    .map((s) => s.trim())
    .filter(Boolean)

  const mealComponents: DecomposedComponent[] = []
  const standaloneEntries: DecomposedEntry[] = []

  for (const seg of majorSegments) {
    // 2a. NEVER create fake ingredients named "calories", "fiber", "protein" from comma-separated macro specs!
    // Attach them directly to the immediately preceding component instead!
    const macroCheck = isPureMacroSegment(seg)
    if (macroCheck.isPureMacro) {
      const lastStandalone = standaloneEntries[standaloneEntries.length - 1]
      const targetComp =
        mealComponents[mealComponents.length - 1] ?? lastStandalone?.components[0]
      attachConstraintsToTarget(
        targetComp,
        mealComponents.length > 0 ? undefined : lastStandalone,
        macroCheck.constraints,
      )
      continue
    }

    // 2a-bis. NEVER turn standalone size/volume modifiers (e.g. "16 fluid ounces", "500 ml") into food entries!
    const sizeMod = parsePureSizeOrVolumeSegment(seg)
    if (sizeMod) {
      const lastStandalone = standaloneEntries[standaloneEntries.length - 1]
      const targetComp =
        mealComponents[mealComponents.length - 1] ?? lastStandalone?.components[0]
      if (targetComp) {
        targetComp.rawText = `${targetComp.rawText ?? targetComp.name}, ${seg}`
        if (targetComp.unit === 'serving' && targetComp.quantity === 1) {
          targetComp.quantity = sizeMod.quantity
          targetComp.unit = sizeMod.unit
        }
        if (targetComp.grams == null && sizeMod.grams !== null) {
          targetComp.grams = sizeMod.grams
        }
        attachConstraintsToTarget(
          targetComp,
          mealComponents.length > 0 ? undefined : lastStandalone,
          sizeMod.constraints,
        )
        continue
      }
    }

    // 2b. Descriptive portion/wrapper note referencing an already-added wrapper (e.g. "heavy full filled 10\" tortilla")
    // should NOT create a duplicate second tortilla — scale the filling generously instead!
    const segWrapMatch = seg.match(WRAPPER_FOOD_RE)
    if (
      segWrapMatch &&
      GENEROUS_PORTION_RE.test(seg) &&
      mealComponents.some((c) => WRAPPER_FOOD_RE.test(c.name))
    ) {
      for (const comp of mealComponents) {
        if (!WRAPPER_FOOD_RE.test(comp.name) && comp.estimatedMacros) {
          comp.quantity = Math.round(comp.quantity * 1.35 * 10) / 10
          if (comp.grams) comp.grams = Math.round(comp.grams * 1.35)
          comp.estimatedMacros = {
            ...comp.estimatedMacros,
            calories: Math.round(comp.estimatedMacros.calories * 1.35),
            proteinG: Math.round(comp.estimatedMacros.proteinG * 1.35 * 10) / 10,
            carbsG: Math.round(comp.estimatedMacros.carbsG * 1.35 * 10) / 10,
            fatG: Math.round(comp.estimatedMacros.fatG * 1.35 * 10) / 10,
            ...(comp.estimatedMacros.fiberG !== undefined
              ? { fiberG: Math.round(comp.estimatedMacros.fiberG * 1.35 * 10) / 10 }
              : {}),
            ...(comp.estimatedMacros.sugarG !== undefined
              ? { sugarG: Math.round(comp.estimatedMacros.sugarG * 1.35 * 10) / 10 }
              : {}),
            ...(comp.estimatedMacros.addedSugarG !== undefined
              ? { addedSugarG: Math.round(comp.estimatedMacros.addedSugarG * 1.35 * 10) / 10 }
              : {}),
            ...(comp.estimatedMacros.saturatedFatG !== undefined
              ? { saturatedFatG: Math.round(comp.estimatedMacros.saturatedFatG * 1.35 * 10) / 10 }
              : {}),
            ...(comp.estimatedMacros.sodiumMg !== undefined
              ? { sodiumMg: Math.round(comp.estimatedMacros.sodiumMg * 1.35) }
              : {}),
            ...(comp.estimatedMacros.cholesterolMg !== undefined
              ? { cholesterolMg: Math.round(comp.estimatedMacros.cholesterolMg * 1.35) }
              : {}),
          }
        }
      }
      continue
    }

    // Check if segment itself is a standalone drink/beverage clause (and we have multiple segments or explicit beverage)
    const hasInnerPlusOrOn = /\s+\+\s+|\s+on\s+(?:a|an|one|two|three|four|\d+)\s+/i.test(seg)
    if (!hasInnerPlusOrOn && majorSegments.length > 1 && STANDALONE_DRINK_RE.test(seg)) {
      const comp = buildComponentFromClause(seg, 'packaged_sku')
      standaloneEntries.push({
        entryKind: 'product',
        title: toTitleCase(comp.name),
        mealSlotHint: 'drink',
        servings: 1,
        productKind: 'packaged_sku',
        isStandaloneSideOrDrink: true,
        components: [comp],
        userConstraints: [...comp.userConstraints],
      })
      continue
    }

    // Split inner components on "+", " on <qty>", " and a <drink>", and " with <homemade/qty>"
    const normalizedSeg = normalizeCommonFoodTypos(seg)
    const innerParts = normalizedSeg
      .split(/\s*\+\s*|\s+\bon\s+(?=(?:a|an|one|two|three|four|\d+)\s+)/i)
      .flatMap((part) =>
        part.split(/\s+\band\s+(?=(?:a|an|one|two|three|\d+)\s+(?:can|bottle|glass|cup|side|order)\b)/i),
      )
      .flatMap((part) =>
        part.split(
          /\s+\bwith\s+(?=(?:homemade\b|(?:a|an|one|two|three|\d+)\s+(?:can|bottle|glass|cup|side|order|tbsp|tsp|oz|slices?|pieces?)\b))/i,
        ),
      )
      .map((s) => cleanClausePrefix(s))
      .filter(Boolean)

    for (const part of innerParts) {
      const innerMacro = isPureMacroSegment(part)
      if (innerMacro.isPureMacro) {
        const lastStandalone = standaloneEntries[standaloneEntries.length - 1]
        const targetComp =
          mealComponents[mealComponents.length - 1] ?? lastStandalone?.components[0]
        attachConstraintsToTarget(
          targetComp,
          mealComponents.length > 0 ? undefined : lastStandalone,
          innerMacro.constraints,
        )
        continue
      }
      const innerSize = parsePureSizeOrVolumeSegment(part)
      if (innerSize) {
        const lastStandalone = standaloneEntries[standaloneEntries.length - 1]
        const targetComp =
          mealComponents[mealComponents.length - 1] ?? lastStandalone?.components[0]
        if (targetComp) {
          targetComp.rawText = `${targetComp.rawText ?? targetComp.name}, ${part}`
          if (targetComp.unit === 'serving' && targetComp.quantity === 1) {
            targetComp.quantity = innerSize.quantity
            targetComp.unit = innerSize.unit
          }
          if (targetComp.grams == null && innerSize.grams !== null) {
            targetComp.grams = innerSize.grams
          }
          attachConstraintsToTarget(
            targetComp,
            mealComponents.length > 0 ? undefined : lastStandalone,
            innerSize.constraints,
          )
          continue
        }
      }
      // Check if an inner split part is a standalone drink like "a can of pepsi"
      const isExplicitDrinkUnit =
        STANDALONE_DRINK_RE.test(part) &&
        (/\b(?:can|bottle|glass|cup|fl\s*oz|oz)\b/i.test(part) || innerParts.length > 1)
      if (isExplicitDrinkUnit && (majorSegments.length > 1 || innerParts.length > 1)) {
        const comp = buildComponentFromClause(part, 'packaged_sku')
        standaloneEntries.push({
          entryKind: 'product',
          title: toTitleCase(comp.name),
          mealSlotHint: 'drink',
          servings: comp.quantity,
          productKind: 'packaged_sku',
          isStandaloneSideOrDrink: true,
          components: [comp],
          userConstraints: comp.userConstraints,
        })
      } else {
        const expanded = maybeExpandHomemadeCompositeClause(part)
        if (expanded) {
          mealComponents.push(...expanded)
        } else {
          const built = buildComponentFromClause(part)
          if (!PURE_MACRO_NAME_RE.test(built.name)) {
            mealComponents.push(built)
          }
        }
      }
    }
  }

  // Case A: Only 1 component total and no standalone splits -> single_product
  if (mealComponents.length <= 1 && standaloneEntries.length === 0) {
    const single = mealComponents[0] ?? buildComponentFromClause(workingText)
    const isDrink = STANDALONE_DRINK_RE.test(workingText)
    return {
      classification: 'single_product',
      rawInput: rawText,
      entries: [
        {
          entryKind: 'product',
          title: explicitTitle || toTitleCase(single.name),
          mealSlotHint: isDrink ? 'drink' : null,
          servings: single.quantity,
          components: [single],
          userConstraints: single.userConstraints.length > 0 ? single.userConstraints : mealTotalConstraints,
        },
      ],
      globalConstraints: mealTotalConstraints,
      clarifications: [],
    }
  }

  const entries: DecomposedEntry[] = []

  if (mealComponents.length === 1) {
    const comp = mealComponents[0]!
    entries.push({
      entryKind: 'product',
      title: explicitTitle || toTitleCase(comp.name),
      servings: comp.quantity,
      components: [comp],
      userConstraints: comp.userConstraints,
    })
  } else if (mealComponents.length > 1) {
    entries.push({
      entryKind: 'meal',
      title: explicitTitle || deriveMealTitle(mealComponents),
      servings: 1,
      components: mealComponents,
      userConstraints: [],
    })
  }

  entries.push(...standaloneEntries)

  const classification: LogDecompositionPlan['classification'] =
    entries.length > 1
      ? 'compound_multi_entry'
      : entries[0]?.entryKind === 'meal'
        ? 'composed_meal'
        : 'single_product'

  return {
    classification,
    rawInput: rawText,
    entries,
    globalConstraints: mealTotalConstraints,
    clarifications: [],
  }
}

/* ============================================================================
 * Pure Component Macro Reconciler (Respects Locks, Clamps Scaling [0.5, 2.0])
 * ============================================================================ */

export interface ComponentMacros {
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG: number
  addedSugarG: number
  saturatedFatG: number
  sodiumMg: number
  cholesterolMg: number
}

export interface ReconcileComponentMacrosOptions {
  quantity?: number
  productId?: string | null
  productName?: string | null
  sourceLabel?: string
  nowIso?: string
}

export interface ReconcileComponentMacrosResult {
  effectiveMacros: ComponentMacros
  userLocks: UserMacroLocks
  scaleFactorApplied: number
  officialLabelNotice: OfficialLabelNotice | null
  switchToOfficialMacros: ComponentMacros
}

const round1 = (v: number) => Math.round(v * 10) / 10
const safeNum = (v: number | null | undefined) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0

function normalizeComponentMacros(raw: Partial<ComponentMacros>): ComponentMacros {
  return {
    calories: Math.round(safeNum(raw.calories)),
    proteinG: round1(safeNum(raw.proteinG)),
    carbsG: round1(safeNum(raw.carbsG)),
    fatG: round1(safeNum(raw.fatG)),
    fiberG: round1(safeNum(raw.fiberG)),
    sugarG: round1(safeNum(raw.sugarG)),
    addedSugarG: round1(safeNum(raw.addedSugarG)),
    saturatedFatG: round1(safeNum(raw.saturatedFatG)),
    sodiumMg: Math.round(safeNum(raw.sodiumMg)),
    cholesterolMg: Math.round(safeNum(raw.cholesterolMg)),
  }
}

function resolveLockNumericValue(lock: FieldLockEntry | undefined, quantity: number): number | null {
  if (!lock || typeof lock.value !== 'number' || !Number.isFinite(lock.value) || lock.value < 0) {
    return null
  }
  const q = Number.isFinite(quantity) && quantity > 0 ? quantity : 1
  return lock.mode === 'per_unit' ? lock.value * q : lock.value
}

/**
 * Reconciles official product label macros against user-stated constraints or locks.
 * - Never overwrites locked fields.
 * - Guards `labelMacros.calories > 0` against divide-by-zero / NaN / Infinity.
 * - Clamps proportional secondary-macro scaling strictly to `[0.5, 2.0]`.
 * - Produces an `officialLabelNotice` and `switchToOfficialMacros` payload when values diverge.
 */
export function reconcileComponentMacros(
  labelMacrosInput: Partial<ComponentMacros>,
  constraintsOrLocks: readonly UserDeclaredConstraint[] | UserMacroLocks | null | undefined,
  options?: ReconcileComponentMacrosOptions,
): ReconcileComponentMacrosResult {
  const nowIso = options?.nowIso ?? new Date().toISOString()
  const qty =
    typeof options?.quantity === 'number' && Number.isFinite(options.quantity) && options.quantity > 0
      ? options.quantity
      : 1

  const official = normalizeComponentMacros(labelMacrosInput)
  const locks: UserMacroLocks = Array.isArray(constraintsOrLocks)
    ? constraintsToUserMacroLocks(constraintsOrLocks as readonly UserDeclaredConstraint[], 'utterance', nowIso)
    : { ...((constraintsOrLocks as UserMacroLocks | null | undefined) ?? {}) }

  const lockedCal = resolveLockNumericValue(locks.calories, qty)

  // Compute clamped secondary-macro scale factor ONLY when official.calories > 0
  let scaleFactor = 1
  if (lockedCal !== null && official.calories > 0) {
    if (lockedCal === 0) {
      scaleFactor = 0
    } else {
      const rawRatio = lockedCal / official.calories
      if (Number.isFinite(rawRatio) && rawRatio > 0) {
        scaleFactor = Math.max(0.5, Math.min(2.0, rawRatio))
      }
    }
  }

  const pick = (
    field: keyof ComponentMacros,
    roundFn: (n: number) => number,
  ): number => {
    const locked = resolveLockNumericValue(locks[field], qty)
    if (locked !== null) return roundFn(locked)
    return roundFn(official[field] * scaleFactor)
  }

  const effectiveMacros: ComponentMacros = {
    calories: lockedCal !== null ? Math.round(lockedCal) : official.calories,
    proteinG: pick('proteinG', round1),
    carbsG: pick('carbsG', round1),
    fatG: pick('fatG', round1),
    fiberG: pick('fiberG', round1),
    sugarG: pick('sugarG', round1),
    addedSugarG: pick('addedSugarG', round1),
    saturatedFatG: pick('saturatedFatG', round1),
    sodiumMg: pick('sodiumMg', Math.round),
    cholesterolMg: pick('cholesterolMg', Math.round),
  }

  const userLockedFields = (Object.keys(locks) as LockableNutritionField[]).filter(
    (k) => locks[k] !== undefined,
  )

  const hasOfficialLabelValues =
    official.calories > 0 || official.proteinG > 0 || official.carbsG > 0 || official.fatG > 0
  const deltaCalories = effectiveMacros.calories - official.calories
  const hasMaterialDifference =
    hasOfficialLabelValues &&
    userLockedFields.length > 0 &&
    (Math.abs(deltaCalories) >= 5 ||
      Math.abs(effectiveMacros.proteinG - official.proteinG) >= 2 ||
      Math.abs(effectiveMacros.carbsG - official.carbsG) >= 2 ||
      Math.abs(effectiveMacros.fatG - official.fatG) >= 2)

  const officialLabelNotice: OfficialLabelNotice | null = hasMaterialDifference
    ? {
        sourceLabel: options?.sourceLabel ?? 'Official nutrition label',
        productId: options?.productId ?? null,
        productName: options?.productName ?? null,
        labelCalories: official.calories,
        labelProteinG: official.proteinG,
        labelCarbsG: official.carbsG,
        labelFatG: official.fatG,
        labelFiberG: official.fiberG,
        labelSugarG: official.sugarG,
        labelAddedSugarG: official.addedSugarG,
        labelSaturatedFatG: official.saturatedFatG,
        labelSodiumMg: official.sodiumMg,
        labelCholesterolMg: official.cholesterolMg,
        userLockedFields,
        deltaCalories,
        note: `Keeping your locked value (${effectiveMacros.calories} kcal). Official label lists ${official.calories} kcal.`,
        detectedAt: nowIso,
      }
    : null

  return {
    effectiveMacros,
    userLocks: locks,
    scaleFactorApplied: Math.round(scaleFactor * 1000) / 1000,
    officialLabelNotice,
    switchToOfficialMacros: official,
  }
}

export { parseFractionNumber }
