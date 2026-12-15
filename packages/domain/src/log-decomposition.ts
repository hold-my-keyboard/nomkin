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

/* ============================================================================
 * Deterministic User-Stated Constraint Extraction
 * ============================================================================ */

const PER_UNIT_SUFFIX_RE =
  /^\s*(?:each|a\s+(?:piece|slice|can|bottle|egg|serving|cup|tbsp|tsp|scoop|bar)|per\s+(?:piece|slice|can|bottle|egg|serving|cup|tbsp|tsp|scoop|bar|unit)|\/\s*(?:ea|each|piece|slice|can|serving|unit))\b/i

interface ConstraintPatternSpec {
  field: LockableNutritionField
  unit: string
  re: RegExp
}

const CONSTRAINT_PATTERNS: readonly ConstraintPatternSpec[] = [
  {
    field: 'calories',
    unit: 'kcal',
    re: /\(?\s*(\d+(?:\.\d+)?)\s*(?:k?cal(?:ories?)?|cals?)\s*(each|per\s+[a-z]+|a\s+[a-z]+|\/\s*[a-z]+)?\s*\)?/gi,
  },
  {
    field: 'proteinG',
    unit: 'g',
    re: /\(?\s*(\d+(?:\.\d+)?)\s*g(?:rams?)?\s*(?:of\s+)?protein\s*(each|per\s+[a-z]+|a\s+[a-z]+|\/\s*[a-z]+)?\s*\)?/gi,
  },
  {
    field: 'carbsG',
    unit: 'g',
    re: /\(?\s*(\d+(?:\.\d+)?)\s*g(?:rams?)?\s*(?:of\s+)?(?:net\s+)?carb(?:s|ohydrates?)?\s*(each|per\s+[a-z]+|a\s+[a-z]+|\/\s*[a-z]+)?\s*\)?/gi,
  },
  {
    field: 'fatG',
    unit: 'g',
    re: /\(?\s*(\d+(?:\.\d+)?)\s*g(?:rams?)?\s*(?:of\s+)?fat\s*(each|per\s+[a-z]+|a\s+[a-z]+|\/\s*[a-z]+)?\s*\)?/gi,
  },
  {
    field: 'fiberG',
    unit: 'g',
    re: /\(?\s*(\d+(?:\.\d+)?)\s*g(?:rams?)?\s*(?:of\s+)?fiber\s*(each|per\s+[a-z]+|a\s+[a-z]+|\/\s*[a-z]+)?\s*\)?/gi,
  },
  {
    field: 'addedSugarG',
    unit: 'g',
    re: /\(?\s*(\d+(?:\.\d+)?)\s*g(?:rams?)?\s*(?:of\s+)?added\s+sugars?\s*(each|per\s+[a-z]+|a\s+[a-z]+|\/\s*[a-z]+)?\s*\)?/gi,
  },
  {
    field: 'sugarG',
    unit: 'g',
    re: /\(?\s*(\d+(?:\.\d+)?)\s*g(?:rams?)?\s*(?:of\s+)?(?<!added\s)sugars?\s*(each|per\s+[a-z]+|a\s+[a-z]+|\/\s*[a-z]+)?\s*\)?/gi,
  },
  {
    field: 'sodiumMg',
    unit: 'mg',
    re: /\(?\s*(\d+(?:\.\d+)?)\s*mg\s*(?:of\s+)?sodium\s*(each|per\s+[a-z]+|a\s+[a-z]+|\/\s*[a-z]+)?\s*\)?/gi,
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

function buildComponentFromClause(clause: string, productKind?: ProductKind): DecomposedComponent {
  const constraints = extractUserStatedConstraints(clause)
  const stripped = stripConstraintFragments(clause, constraints)
  const parsed = parseTypedIngredientLine(stripped || clause)

  const qty = parsed.quantity ?? 1
  const unit = parsed.unit ?? 'serving'
  const cleanName = parsed.canonicalName.trim() || stripped || clause.trim()

  return {
    name: cleanName,
    canonicalKey: parsed.canonicalKey || normalizeCanonicalIngredientKey(cleanName),
    rawText: clause.trim(),
    quantity: qty > 0 ? qty : 1,
    unit,
    grams: parsed.grams,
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

  // 1. Restaurant combo check (e.g. "Big Mac meal with medium fries and Diet Coke")
  if (
    RESTAURANT_COMBO_RE.test(trimmed) &&
    (/(?:,|;|\+|\bwith\b|\band\b)/i.test(trimmed) || /\b(?:meal|combo)\b/i.test(trimmed))
  ) {
    const comboEntries = splitRestaurantCombo(trimmed)
    if (comboEntries.length > 1) {
      return {
        classification: 'compound_multi_entry',
        rawInput: rawText,
        entries: comboEntries,
        globalConstraints: [],
        clarifications: [],
        notes: 'Restaurant combo decomposed into atomic restaurant menu items.',
      }
    }
  }

  // 2. Top-level split by comma / semicolon first (often separates dish from standalone drink/side)
  const majorSegments = trimmed
    .split(/\s*[;,]\s*/)
    .map((s) => s.trim())
    .filter(Boolean)

  const mealComponents: DecomposedComponent[] = []
  const standaloneEntries: DecomposedEntry[] = []

  for (const seg of majorSegments) {
    // Check if segment itself is a standalone drink/beverage clause (and we have multiple segments or explicit beverage)
    const hasInnerPlusOrOn = /\s+\+\s+|\s+on\s+(?:a|an|one|two|three|four|\d+)\s+/i.test(seg)
    if (!hasInnerPlusOrOn && majorSegments.length > 1 && STANDALONE_DRINK_RE.test(seg)) {
      const comp = buildComponentFromClause(seg, 'packaged_sku')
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
      continue
    }

    // Split inner components on "+", " on <qty>", and " and a <drink>"
    const innerParts = seg
      .split(/\s*\+\s*|\s+\bon\s+(?=(?:a|an|one|two|three|four|\d+)\s+)/i)
      .flatMap((part) =>
        part.split(/\s+\band\s+(?=(?:a|an|one|two|three|\d+)\s+(?:can|bottle|glass|cup|side|order)\b)/i),
      )
      .flatMap((part) =>
        part.split(/\s+\bwith\s+(?=(?:a|an|one|two|three|\d+)\s+(?:can|bottle|glass|cup|side|order)\b)/i),
      )
      .map((s) => s.trim())
      .filter(Boolean)

    for (const part of innerParts) {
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
        mealComponents.push(buildComponentFromClause(part))
      }
    }
  }

  // Case A: Only 1 component total and no standalone splits -> single_product
  if (mealComponents.length <= 1 && standaloneEntries.length === 0) {
    const single = mealComponents[0] ?? buildComponentFromClause(trimmed)
    const isDrink = STANDALONE_DRINK_RE.test(trimmed)
    return {
      classification: 'single_product',
      rawInput: rawText,
      entries: [
        {
          entryKind: 'product',
          title: toTitleCase(single.name),
          mealSlotHint: isDrink ? 'drink' : null,
          servings: single.quantity,
          components: [single],
          userConstraints: single.userConstraints,
        },
      ],
      globalConstraints: [],
      clarifications: [],
    }
  }

  const entries: DecomposedEntry[] = []

  if (mealComponents.length === 1) {
    const comp = mealComponents[0]!
    entries.push({
      entryKind: 'product',
      title: toTitleCase(comp.name),
      servings: comp.quantity,
      components: [comp],
      userConstraints: comp.userConstraints,
    })
  } else if (mealComponents.length > 1) {
    entries.push({
      entryKind: 'meal',
      title: deriveMealTitle(mealComponents),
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
    globalConstraints: [],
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
    const rawRatio = lockedCal / official.calories
    if (Number.isFinite(rawRatio) && rawRatio > 0) {
      scaleFactor = Math.max(0.5, Math.min(2.0, rawRatio))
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

  const deltaCalories = effectiveMacros.calories - official.calories
  const hasMaterialDifference =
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
