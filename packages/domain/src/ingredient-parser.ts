/**
 * Typed Recipe Ingredient Line Parser & 3-Tier Product Serving Multiplier Resolver.
 *
 * Solves the classic unit-conversion drift bug (e.g. Duke's Light Mayo having
 * `servingSizeText: "1 tbsp (15g)"` while legacy `servingWeightGrams` defaults to `100g`):
 * Tier 1 matches explicit serving units FIRST before falling back to mass/volume
 * conversions (Tier 2) or safe serving fallback (Tier 3).
 */

import { isStapleIngredientKey, normalizeCanonicalIngredientKey } from './recipe-fingerprint'

/* ============================================================================
 * Unit Normalization & Conversion Tables
 * ============================================================================ */

const UNIT_ALIASES: Record<string, string> = {
  tsp: 'tsp',
  'tsp.': 'tsp',
  teaspoon: 'tsp',
  teaspoons: 'tsp',
  t: 'tsp',
  tbsp: 'tbsp',
  'tbsp.': 'tbsp',
  tbs: 'tbsp',
  tablespoon: 'tbsp',
  tablespoons: 'tbsp',
  cup: 'cup',
  cups: 'cup',
  c: 'cup',
  'fl oz': 'fl_oz',
  'fl. oz': 'fl_oz',
  'fl. oz.': 'fl_oz',
  floz: 'fl_oz',
  'fluid oz': 'fl_oz',
  'fluid ounce': 'fl_oz',
  'fluid ounces': 'fl_oz',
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
  pt: 'pint',
  pint: 'pint',
  pints: 'pint',
  qt: 'quart',
  quart: 'quart',
  quarts: 'quart',
  gal: 'gallon',
  gallon: 'gallon',
  gallons: 'gallon',
  g: 'g',
  gm: 'g',
  gms: 'g',
  gram: 'g',
  grams: 'g',
  kg: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  oz: 'oz',
  'oz.': 'oz',
  ounce: 'oz',
  ounces: 'oz',
  lb: 'lb',
  'lb.': 'lb',
  lbs: 'lb',
  'lbs.': 'lb',
  pound: 'lb',
  pounds: 'lb',
  slice: 'slice',
  slices: 'slice',
  piece: 'piece',
  pieces: 'piece',
  pc: 'piece',
  pcs: 'piece',
  can: 'can',
  cans: 'can',
  bottle: 'bottle',
  bottles: 'bottle',
  jar: 'jar',
  jars: 'jar',
  container: 'container',
  containers: 'container',
  pouch: 'pouch',
  pouches: 'pouch',
  pack: 'pack',
  packs: 'pack',
  packet: 'packet',
  packets: 'packet',
  package: 'package',
  packages: 'package',
  scoop: 'scoop',
  scoops: 'scoop',
  bar: 'bar',
  bars: 'bar',
  egg: 'egg',
  eggs: 'egg',
  clove: 'clove',
  cloves: 'clove',
  stalk: 'stalk',
  stalks: 'stalk',
  strip: 'strip',
  strips: 'strip',
  patty: 'patty',
  patties: 'patty',
  fillet: 'fillet',
  fillets: 'fillet',
  filet: 'fillet',
  filets: 'fillet',
  link: 'link',
  links: 'link',
  tortilla: 'tortilla',
  tortillas: 'tortilla',
  wrap: 'wrap',
  wraps: 'wrap',
  bun: 'bun',
  buns: 'bun',
  roll: 'roll',
  rolls: 'roll',
  muffin: 'muffin',
  muffins: 'muffin',
  bagel: 'bagel',
  bagels: 'bagel',
  serving: 'serving',
  servings: 'serving',
  each: 'each',
  whole: 'whole',
  pinch: 'pinch',
  pinches: 'pinch',
  dash: 'dash',
  dashes: 'dash',
  sprig: 'sprig',
  sprigs: 'sprig',
  bunch: 'bunch',
  bunches: 'bunch',
  head: 'head',
  heads: 'head',
  large: 'large',
  medium: 'medium',
  small: 'small',
}

export const MASS_TO_GRAMS: Record<string, number> = {
  g: 1,
  kg: 1000,
  oz: 28.3495,
  lb: 453.592,
}

export const VOLUME_TO_ML: Record<string, number> = {
  ml: 1,
  l: 1000,
  tsp: 4.92892,
  tbsp: 14.7868,
  fl_oz: 29.5735,
  cup: 236.588,
  pint: 473.176,
  quart: 946.353,
  gallon: 3785.41,
}

const CULINARY_DENSITY_G_PER_ML: ReadonlyArray<[RegExp, number]> = [
  [/\b(?:mayo|mayonnaise)\b/i, 0.95],
  [/\b(?:oil|olive oil|avocado oil|canola|vegetable oil)\b/i, 0.92],
  [/\b(?:butter|margarine|ghee)\b/i, 0.96],
  [/\b(?:honey|maple syrup|syrup|molasses|agave)\b/i, 1.42],
  [/\b(?:peanut butter|almond butter|nut butter)\b/i, 1.09],
  [/\b(?:milk|cream|half and half|creamer|buttermilk)\b/i, 1.03],
  [/\b(?:yogurt|sour cream|greek yogurt)\b/i, 1.04],
  [/\b(?:flour|all purpose flour|wheat flour)\b/i, 0.53],
  [/\b(?:sugar|brown sugar|powdered sugar)\b/i, 0.85],
  [/\b(?:oats|oatmeal)\b/i, 0.41],
  [/\b(?:rice|quinoa)\b/i, 0.85],
  [/\b(?:ketchup|bbq sauce|marinara|salsa|sauce)\b/i, 1.12],
  [/\b(?:mustard|relish)\b/i, 1.05],
  [/\b(?:soy sauce|vinegar|broth|stock|water|juice|soda|cola|pepsi|coke)\b/i, 1.01],
]

export function normalizeUnit(unit: string | null | undefined): string | null {
  if (!unit) return null
  const trimmed = unit.trim()
  if (!trimmed) return null
  if (trimmed === 'T') return 'tbsp'
  const lower = trimmed.toLowerCase().replace(/\s+/g, ' ')
  return UNIT_ALIASES[lower] ?? lower
}

export function estimateDensityGPerMl(nameOrHint: string | null | undefined): number {
  if (!nameOrHint) return 1.0
  for (const [re, density] of CULINARY_DENSITY_G_PER_ML) {
    if (re.test(nameOrHint)) return density
  }
  return 1.0
}

/* ============================================================================
 * Ingredient Line Parser
 * ============================================================================ */

const UNICODE_FRACTIONS: Record<string, string> = {
  '½': ' 1/2',
  '⅓': ' 1/3',
  '⅔': ' 2/3',
  '¼': ' 1/4',
  '¾': ' 3/4',
  '⅕': ' 1/5',
  '⅖': ' 2/5',
  '⅗': ' 3/5',
  '⅘': ' 4/5',
  '⅙': ' 1/6',
  '⅚': ' 5/6',
  '⅛': ' 1/8',
  '⅜': ' 3/8',
  '⅝': ' 5/8',
  '⅞': ' 7/8',
}

const WORD_NUMBERS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
  half: 0.5,
  quarter: 0.25,
}

function replaceUnicodeFractions(input: string): string {
  let out = input
  for (const [glyph, replacement] of Object.entries(UNICODE_FRACTIONS)) {
    out = out.replaceAll(glyph, replacement)
  }
  return out.replace(/\s+/g, ' ').trim()
}

export function parseFractionNumber(raw: string): number | null {
  const s = replaceUnicodeFractions(raw).trim().toLowerCase()
  if (!s) return null
  if (s in WORD_NUMBERS) return WORD_NUMBERS[s]!
  // Mixed fraction: "1 1/2"
  const mixed = s.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/)
  if (mixed) {
    const den = Number(mixed[3])
    if (den > 0) return Number(mixed[1]) + Number(mixed[2]) / den
  }
  // Simple fraction: "3/4"
  const frac = s.match(/^(\d+)\s*\/\s*(\d+)$/)
  if (frac) {
    const den = Number(frac[2])
    if (den > 0) return Number(frac[1]) / den
  }
  const num = Number(s)
  return Number.isFinite(num) && num > 0 ? num : null
}

export interface ParsedIngredientLine {
  raw: string
  canonicalName: string
  canonicalKey: string
  quantity: number | null
  quantityMax: number | null
  unit: string | null
  amountText: string
  packageSizeText: string | null
  grams: number | null
  prepNote: string | null
  groupName: string | null
  isOptional: boolean
  isStaple: boolean
}

const UNIT_PATTERN =
  '(?:fl\\.?\\s*oz\\.?|fluid\\s+ounces?|tablespoons?|tbsp\\.?|tbs|teaspoons?|tsp\\.?|cups?|ounces?|oz\\.?|pounds?|lbs?\\.?|grams?|gms?|kg|milliliters?|ml|liters?|pints?|quarts?|gallons?|slices?|pieces?|pcs?|cans?|bottles?|jars?|containers?|pouches?|packages?|packets?|packs?|scoops?|bars?|cloves?|stalks?|strips?|patties|patty|fillets?|filets?|links?|tortillas?|wraps?|buns?|rolls?|muffins?|bagels?|servings?|pinch(?:es)?|dash(?:es)?|sprigs?|bunch(?:es)?|heads?|large|medium|small|each|whole|g|l|c|T|t)'

const NUM_TOKEN = '(?:\\d+\\s+\\d+/\\d+|\\d+/\\d+|\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|half|quarter|a|an)'

export function parseTypedIngredientLine(
  line: string,
  section?: string | null,
): ParsedIngredientLine {
  const raw = line.trim()
  const normalized = replaceUnicodeFractions(raw)

  let working = normalized
  let isOptional = /\b(?:optional|to\s+taste|for\s+garnish|if\s+desired)\b/i.test(working)
  let prepNote: string | null = null
  let packageSizeText: string | null = null
  let explicitGrams: number | null = null

  // Extract inline parentheticals: e.g. "(5 oz)", "(142g)", "(optional)", "(drained)"
  working = working.replace(/\(([^)]+)\)/g, (_full, inner: string) => {
    const trimmedInner = inner.trim()
    if (/^\s*optional\s*$/i.test(trimmedInner)) {
      isOptional = true
      return ' '
    }
    const gramMatch = trimmedInner.match(/^(\d+(?:\.\d+)?)\s*(?:g|grams?)$/i)
    if (gramMatch) {
      explicitGrams = Number(gramMatch[1])
      packageSizeText = packageSizeText ?? trimmedInner
      return ' '
    }
    if (/^\d+(?:\.\d+)?\s*(?:oz|fl\.?\s*oz|lb|lbs|kg|ml|l|g)\b/i.test(trimmedInner)) {
      packageSizeText = trimmedInner
      return ' '
    }
    prepNote = prepNote ? `${prepNote}; ${trimmedInner}` : trimmedInner
    return ' '
  })

  working = working.replace(/\s+/g, ' ').trim()

  // Split trailing prep note after comma (e.g. "2 cloves garlic, finely minced")
  const commaIdx = working.indexOf(',')
  if (commaIdx > 0) {
    const afterComma = working.slice(commaIdx + 1).trim()
    if (afterComma) {
      if (/\b(?:optional|to\s+taste|for\s+garnish)\b/i.test(afterComma)) {
        isOptional = true
      }
      prepNote = prepNote ? `${prepNote}; ${afterComma}` : afterComma
    }
    working = working.slice(0, commaIdx).trim()
  }

  let quantity: number | null = null
  let quantityMax: number | null = null
  let unit: string | null = null
  let rest = working

  // Match leading quantity (or range like "1-2" or "1 to 2")
  const qtyRe = new RegExp(
    `^(${NUM_TOKEN})(?:\\s*(?:-|–|—|to)\\s*(${NUM_TOKEN}))?\\s+(.*)$`,
    'i',
  )
  const qtyMatch = rest.match(qtyRe)
  if (qtyMatch) {
    const q1 = parseFractionNumber(qtyMatch[1]!)
    if (q1 !== null) {
      quantity = q1
      if (qtyMatch[2]) {
        const q2 = parseFractionNumber(qtyMatch[2])
        if (q2 !== null && q2 >= q1) quantityMax = q2
      }
      rest = (qtyMatch[3] ?? '').trim()
    }
  } else {
    // Attached number+unit like "100g chicken breast" or "15ml olive oil"
    const attached = rest.match(/^(\d+(?:\.\d+)?)(g|kg|ml|l|oz|lb|lbs|tbsp|tsp)\b\s*(.*)$/i)
    if (attached) {
      quantity = Number(attached[1])
      unit = normalizeUnit(attached[2])
      rest = (attached[3] ?? '').trim()
    }
  }

  // Match unit right after quantity if not already attached
  if (!unit && quantity !== null) {
    const unitRe = new RegExp(`^(${UNIT_PATTERN})(?![-\\w])(?:\\s+of\\b)?\\s*(.*)$`, 'i')
    const uMatch = rest.match(unitRe)
    if (uMatch && uMatch[2] && uMatch[2].trim().length > 0) {
      const rawMatchedUnit = uMatch[1]!.toLowerCase()
      const nextRest = uMatch[2].trim()
      // Only treat size words (large/medium/small) as count units for eggs; otherwise keep as descriptor
      const isSizeWord = rawMatchedUnit === 'large' || rawMatchedUnit === 'medium' || rawMatchedUnit === 'small'
      if (!isSizeWord || /\beggs?\b/i.test(nextRest)) {
        const candidateUnit = normalizeUnit(uMatch[1])
        if (candidateUnit) {
          unit = candidateUnit
          rest = nextRest
        }
      }
    }
  }

  // Strip leading "of " if left behind (e.g., "1 can of tuna" -> "tuna")
  rest = rest.replace(/^of\s+/i, '').trim()

  // Handle "tuna can" / "can of tuna" when no leading number was given
  if (quantity === null && /\bcan\b/i.test(rest) && !/\bcan\b/i.test(unit ?? '')) {
    const trailingCan = rest.match(/^(.+?)\s+can$/i)
    if (trailingCan && trailingCan[1]) {
      quantity = 1
      unit = 'can'
      rest = trailingCan[1].trim()
    }
  }

  const canonicalName = rest || working || raw
  const canonicalKey = normalizeCanonicalIngredientKey(canonicalName)

  // Compute grams when directly mass-based or package size provides grams/oz
  let grams: number | null =
    explicitGrams !== null
      ? unit && unit in MASS_TO_GRAMS
        ? Math.round(explicitGrams * 10) / 10
        : Math.round(explicitGrams * (quantity ?? 1) * 10) / 10
      : null
  const resolvedPkgSize = packageSizeText as string | null
  if (grams === null && quantity !== null && unit && unit in MASS_TO_GRAMS) {
    grams = Math.round(quantity * MASS_TO_GRAMS[unit]! * 10) / 10
  } else if (grams === null && resolvedPkgSize) {
    const pkgMass = resolvedPkgSize.match(/(\d+(?:\.\d+)?)\s*(g|kg|oz|lb|lbs)\b/i)
    if (pkgMass) {
      const n = Number(pkgMass[1])
      const u = normalizeUnit(pkgMass[2])
      if (Number.isFinite(n) && u && u in MASS_TO_GRAMS) {
        grams = Math.round(n * MASS_TO_GRAMS[u]! * (quantity ?? 1) * 10) / 10
      }
    }
  }

  const amountParts: string[] = []
  if (quantity !== null) {
    amountParts.push(quantityMax !== null ? `${quantity}-${quantityMax}` : String(quantity))
  }
  if (packageSizeText) amountParts.push(`(${packageSizeText})`)
  if (unit) amountParts.push(unit)
  const amountText = amountParts.join(' ').trim() || (quantity !== null ? String(quantity) : '1')

  const isStaple = isStapleIngredientKey(canonicalKey) || /\bto\s+taste\b/i.test(raw)

  return {
    raw,
    canonicalName,
    canonicalKey,
    quantity,
    quantityMax,
    unit,
    amountText,
    packageSizeText,
    grams,
    prepNote,
    groupName: section?.trim() || null,
    isOptional,
    isStaple,
  }
}

/* ============================================================================
 * 3-Tier Unit Resolver: resolveProductServingMultiplier()
 * ============================================================================ */

export interface ParsedServingSize {
  count: number
  unit: string | null
  grams: number | null
  ml: number | null
  raw: string
}

export function parseServingSizeText(text: string | null | undefined): ParsedServingSize {
  const raw = (text ?? '').trim()
  if (!raw) return { count: 1, unit: null, grams: null, ml: null, raw: '' }

  const normalized = replaceUnicodeFractions(raw)

  let grams: number | null = null
  let ml: number | null = null

  // Extract parenthetical or explicit grams / ml: e.g. "(52g)", "(15 g)", "(240 ml)", "(14g)"
  const parenGram = normalized.match(/\(\s*(\d+(?:\.\d+)?)\s*(?:g|grams?)\s*\)/i)
  if (parenGram) grams = Number(parenGram[1])

  const parenMl = normalized.match(/\(\s*(\d+(?:\.\d+)?)\s*(?:ml|milliliters?)\s*\)/i)
  if (parenMl) ml = Number(parenMl[1])

  // Parse leading count + unit (strip parenthetical first)
  const withoutParen = normalized.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()

  let count = 1
  let unit: string | null = null

  // Case 1: Attached like "100g", "240ml", "12oz", "1tbsp"
  const attached = withoutParen.match(/^(\d+(?:\.\d+)?)\s*(fl\.?\s*oz\.?|g|kg|ml|l|oz|lb|lbs|tbsp|tsp)\b/i)
  if (attached) {
    count = Number(attached[1])
    unit = normalizeUnit(attached[2])
  } else {
    // Case 2: Number/fraction + unit word like "2 slices", "1 tbsp", "1/2 cup", "1 large egg"
    const leadQty = withoutParen.match(
      new RegExp(`^(${NUM_TOKEN})\\s+(?:(?:large|medium|small)\\s+)?([a-z][a-z.\\s]*?)\\s*$`, 'i'),
    )
    if (leadQty) {
      const parsedCount = parseFractionNumber(leadQty[1]!)
      if (parsedCount !== null) count = parsedCount
      const tokens = leadQty[2]!.trim().split(/\s+/)
      // Try two-word unit first (e.g. "fl oz"), then first word
      const twoWord = tokens.length >= 2 ? normalizeUnit(`${tokens[0]} ${tokens[1]}`) : null
      if (twoWord && (twoWord in VOLUME_TO_ML || twoWord in MASS_TO_GRAMS)) {
        unit = twoWord
      } else {
        unit = normalizeUnit(tokens[0])
      }
    }
  }

  if (grams === null && unit && unit in MASS_TO_GRAMS) {
    grams = Math.round(count * MASS_TO_GRAMS[unit]! * 10) / 10
  }
  if (ml === null && unit && unit in VOLUME_TO_ML) {
    ml = Math.round(count * VOLUME_TO_ML[unit]! * 10) / 10
  }

  return {
    count: Number.isFinite(count) && count > 0 ? count : 1,
    unit,
    grams: grams !== null && Number.isFinite(grams) && grams > 0 ? grams : null,
    ml: ml !== null && Number.isFinite(ml) && ml > 0 ? ml : null,
    raw,
  }
}

export interface ProductServingSpec {
  name?: string | null
  servingSizeText?: string | null
  servingWeightGrams?: number | null
}

export interface ServingMultiplierResult {
  servings: number
  grams: number | null
  tier: 1 | 2 | 3
  conversionConfidence: 'exact' | 'converted' | 'estimated'
  reason: string
}

const COMPATIBLE_COUNT_UNIT_GROUPS: readonly (readonly string[])[] = [
  ['slice', 'piece'],
  ['can', 'container'],
  ['egg', 'large', 'medium', 'small', 'whole', 'each', 'piece'],
  ['bottle', 'can'],
  ['tortilla', 'wrap', 'piece'],
  ['patty', 'piece', 'each'],
  ['bar', 'piece', 'each'],
  ['scoop', 'serving'],
  ['fillet', 'piece', 'each'],
]

const EGG_RELATED_UNITS = new Set(['egg', 'large', 'medium', 'small'])

function areCompatibleCountUnits(a: string, b: string, productName?: string | null): boolean {
  if (a === b) return true
  for (const group of COMPATIBLE_COUNT_UNIT_GROUPS) {
    if (group.includes(a) && group.includes(b)) {
      // Only treat 'egg'/'large'/'medium'/'small' as compatible count units when product is egg-like
      if (
        (EGG_RELATED_UNITS.has(a) || EGG_RELATED_UNITS.has(b)) &&
        productName &&
        !/\beggs?\b/i.test(productName)
      ) {
        continue
      }
      return true
    }
  }
  return false
}

const round2 = (v: number) => Math.round(v * 100) / 100
const round1 = (v: number) => Math.round(v * 10) / 10

/**
 * Resolves how many product servings correspond to `(qty, unit, grams)`.
 *
 * - **Tier 1 (Exact Unit Match):** matches normalized unit against `product.servingSizeText`
 *   directly (`servings = qty / servingText.count`), immune to broken `100g` default weights!
 * - **Tier 2 (Mass/Volume Conversion):** uses parenthetical serving grams/ml or validated
 *   `servingWeightGrams`, converting mass-to-mass, volume-to-volume, or volume-via-density.
 * - **Tier 3 (Safe Fallback):** `'serving'` / count fallback with strict finite-positive guards.
 */
export function resolveProductServingMultiplier(
  product: ProductServingSpec,
  qty: number | null | undefined,
  unit?: string | null,
  explicitGrams?: number | null,
): ServingMultiplierResult {
  const safeQty = typeof qty === 'number' && Number.isFinite(qty) && qty > 0 ? qty : 1
  const normUnit = normalizeUnit(unit)
  const parsed = parseServingSizeText(product.servingSizeText)
  const rawWeight =
    typeof product.servingWeightGrams === 'number' &&
    Number.isFinite(product.servingWeightGrams) &&
    product.servingWeightGrams > 0
      ? product.servingWeightGrams
      : null

  // Detect suspicious untrusted default 100g when servingSizeText names a non-100g household unit
  const isSuspiciousDefault100g =
    rawWeight === 100 &&
    parsed.grams === null &&
    parsed.unit !== null &&
    parsed.unit !== 'g'

  const trustedServingGrams =
    parsed.grams ?? (isSuspiciousDefault100g ? null : rawWeight)

  // --- TIER 1: Exact unit match from servingSizeText ---
  const hasExplicitScaleGrams =
    typeof explicitGrams === 'number' && Number.isFinite(explicitGrams) && explicitGrams > 0
  if (
    normUnit &&
    parsed.unit &&
    parsed.count > 0 &&
    !(hasExplicitScaleGrams && normUnit === 'serving' && (trustedServingGrams ?? rawWeight) !== null)
  ) {
    const exactMatch =
      normUnit === parsed.unit ||
      areCompatibleCountUnits(normUnit, parsed.unit, product.name)

    if (exactMatch) {
      const rawServings = round2(safeQty / parsed.count)
      const servings = rawServings > 0 ? rawServings : 0.01
      const grams =
        hasExplicitScaleGrams
          ? round1(explicitGrams!)
          : trustedServingGrams !== null
            ? round1(servings * trustedServingGrams)
            : null
      return {
        servings,
        grams,
        tier: 1,
        conversionConfidence: normUnit === parsed.unit ? 'exact' : 'converted',
        reason: `Matched ${safeQty} ${normUnit} against serving size "${parsed.raw}"`,
      }
    }
  }

  // --- TIER 2A: Explicit grams or mass unit ---
  const requestedGrams =
    typeof explicitGrams === 'number' && Number.isFinite(explicitGrams) && explicitGrams > 0
      ? explicitGrams
      : normUnit && normUnit in MASS_TO_GRAMS
        ? safeQty * MASS_TO_GRAMS[normUnit]!
        : null

  if (requestedGrams !== null && requestedGrams > 0) {
    const denom = trustedServingGrams ?? rawWeight
    if (denom !== null && denom > 0) {
      const servings = round2(requestedGrams / denom)
      return {
        servings: servings > 0 ? servings : 0.01,
        grams: round1(requestedGrams),
        tier: 2,
        conversionConfidence: isSuspiciousDefault100g ? 'estimated' : 'converted',
        reason: isSuspiciousDefault100g
          ? `Converted ${round1(requestedGrams)}g against default ${denom}g serving weight (estimated)`
          : `Converted ${round1(requestedGrams)}g against ${denom}g serving`,
      }
    }
  }

  // --- TIER 2B: Volume-to-volume directly ---
  if (normUnit && normUnit in VOLUME_TO_ML) {
    const requestedMl = safeQty * VOLUME_TO_ML[normUnit]!
    if (parsed.ml !== null && parsed.ml > 0) {
      const servings = round2(requestedMl / parsed.ml)
      const grams =
        trustedServingGrams !== null
          ? round1(servings * trustedServingGrams)
          : round1(requestedMl * estimateDensityGPerMl(product.name))
      return {
        servings: servings > 0 ? servings : 0.01,
        grams,
        tier: 2,
        conversionConfidence: 'converted',
        reason: `Converted ${round1(requestedMl)}ml against ${round1(parsed.ml)}ml serving`,
      }
    }

    // Volume-to-grams via culinary density table
    const density = estimateDensityGPerMl(product.name)
    const estGrams = requestedMl * density
    const denom = trustedServingGrams ?? rawWeight
    if (denom !== null && denom > 0) {
      const servings = round2(estGrams / denom)
      return {
        servings: servings > 0 ? servings : 0.01,
        grams: round1(estGrams),
        tier: 2,
        conversionConfidence: 'estimated',
        reason: `Estimated ${round1(estGrams)}g from ${safeQty} ${normUnit} (density ${density} g/ml) vs ${denom}g serving`,
      }
    }
  }

  // --- TIER 3: Safe Fallback ---
  const isExplicitServing = !normUnit || normUnit === 'serving' || normUnit === 'each' || normUnit === 'whole'
  const fallbackGrams =
    trustedServingGrams !== null ? round1(safeQty * trustedServingGrams) : null

  return {
    servings: round2(safeQty),
    grams: fallbackGrams,
    tier: 3,
    conversionConfidence: isExplicitServing ? 'converted' : 'estimated',
    reason: isExplicitServing
      ? `Used ${safeQty} serving(s) directly`
      : `Could not convert unit "${normUnit}" to "${parsed.raw || 'serving'}"; defaulted to ${safeQty} serving(s)`,
  }
}
