/**
 * Product Atomicity Guard — enforces Invariant #1:
 * `products` MUST only store atomic, real-world purchasable or single commercial items.
 * AI pipelines and APIs MUST NEVER create "HOMEMADE" or "ASSEMBLED" multi-dish Product Cards.
 */

export type ProductKind =
  | 'packaged_sku'
  | 'whole_food'
  | 'prepared_retail'
  | 'restaurant_menu'
  | 'supplement'

export type ProductStatus = 'active' | 'quarantined' | 'archived'

export const PRODUCT_KINDS: readonly ProductKind[] = [
  'packaged_sku',
  'whole_food',
  'prepared_retail',
  'restaurant_menu',
  'supplement',
] as const

export const PRODUCT_STATUSES: readonly ProductStatus[] = [
  'active',
  'quarantined',
  'archived',
] as const

export type ProductGuardErrorCode = 'NON_ATOMIC_PRODUCT' | 'INVALID_ZERO_CALORIE_PRODUCT'

export class NonAtomicProductError extends Error {
  readonly code: ProductGuardErrorCode
  readonly reason: string

  constructor(reason: string, code: ProductGuardErrorCode = 'NON_ATOMIC_PRODUCT') {
    super(reason)
    this.name = 'NonAtomicProductError'
    this.code = code
    this.reason = reason
  }
}

export interface AtomicProductCandidateInput {
  name: string
  brand?: string | null
  category?: string | null
  source?: string | null
  productKind?: ProductKind | null
  calories?: number | null
  proteinG?: number | null
  carbsG?: number | null
  fatG?: number | null
}

export type AtomicProductCheckResult =
  | { ok: true }
  | { ok: false; code: ProductGuardErrorCode; reason: string }

const FORBIDDEN_BRAND_PATTERNS: readonly RegExp[] = [
  /^\s*(homemade|home[\s-]*made|home[\s-]*cooked)\s*$/i,
  /^\s*(assembled|assembled\s+meal|composed\s+meal|composite\s+meal|custom\s+meal|mixed\s+meal|diy|user\s+meal|my\s+meal|family\s+meal)\s*$/i,
  /\b(homemade|home-made|assembled\s+meal|composed\s+meal|custom\s+meal)\b/i,
]

const FORBIDDEN_NAME_PATTERNS: ReadonlyArray<{ re: RegExp; reason: string }> = [
  {
    re: /\b(homemade|home-made|home\s+cooked|assembled\s+meal|composed\s+meal|custom\s+meal)\b/i,
    reason: 'Homemade or assembled dishes belong in Food Logs or Recipes, not atomic Product Cards.',
  },
  {
    re: /\s+\+\s+/,
    reason: 'Composite "+" meal strings must be decomposed into individual atomic Products or a Recipe.',
  },
  {
    re: /\b(?:with|and)\s+(?:a|an|one|two|three|\d+)\s+(?:cans?|bottles?|glasses?|cups?|sides?|orders?|slices?|pieces?|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?)\s+(?:of\s+)?[a-z]/i,
    reason: 'Multi-item meal combos with side/drink/ingredient measurements cannot be saved as a single Product Card.',
  },
  {
    re: /\bon\s+(?:one|two|three|four|\d+)\s+(?:slices?|pieces?)\s+(?:of\s+)?[a-z]/i,
    reason: 'Assembled sandwich/toast descriptions cannot be saved as an atomic Product Card.',
  },
  {
    re: /,\s*(?:one|a|an|two|\d+)\s+(?:cans?|bottles?|glasses?|cups?|slices?|pieces?|tbsp|tsp|oz)\b/i,
    reason: 'Comma-separated multi-item captures with quantities cannot be saved as an atomic Product Card.',
  },
  {
    re: /\b\d+\s*(?:tbsp|tablespoons?|tsp|teaspoons?|slices?|pieces?)\b.+\b\d+\s*(?:eggs?|slices?|pieces?|cans?|cups?|tbsp|tsp)\b/i,
    reason: 'Ingredient lists with multiple measured quantities belong in Recipes or Food Log Items, not Product Cards.',
  },
]

const ZERO_CALORIE_ALLOWLIST_RE = new RegExp(
  [
    '\\bwater\\b',
    '\\bsparkling\\b',
    '\\bseltzer\\b',
    '\\bclub\\s+soda\\b',
    '\\bmineral\\s+water\\b',
    '\\blacroix\\b',
    '\\bbubly\\b',
    '\\btopo\\s+chico\\b',
    '\\bpolar\\b',
    '\\bice\\b',
    '\\bcoffee\\b',
    '\\bespresso\\b',
    '\\bcold\\s+brew\\b',
    '\\bamericano\\b',
    '\\btea\\b',
    '\\bmatcha\\b',
    '\\bdiet\\b',
    '\\bzero\\s+sugar\\b',
    '\\bsugar\\s+free\\b',
    '\\bzero\\s+cal(?:orie)?\\b',
    '\\bcoke\\s+zero\\b',
    '\\bpepsi\\s+zero\\b',
    '\\bsprite\\s+zero\\b',
    '\\bdr\\.?\\s*pepper\\s+zero\\b',
    '\\bzevia\\b',
    '\\bmonster\\s+(?:ultra|zero)\\b',
    '\\breign\\b',
    '\\bcelsius\\b',
    '\\bbang\\b',
    '\\bghost\\s+energy\\b',
    '\\belectrolyte\\b',
    '\\blmnt\\b',
    '\\bcrystal\\s+light\\b',
    '\\bmio\\b',
    '\\bsalt\\b',
    '\\bpepper\\b',
    '\\bspice\\b',
    '\\bseasoning\\b',
    '\\bherbs?\\b',
    '\\bbasil\\b',
    '\\boregano\\b',
    '\\bthyme\\b',
    '\\brosemary\\b',
    '\\bcumin\\b',
    '\\bpaprika\\b',
    '\\bcinnamon\\b',
    '\\bgarlic\\s+powder\\b',
    '\\bonion\\s+powder\\b',
    '\\bchili\\s+powder\\b',
    '\\bcayenne\\b',
    '\\bturmeric\\b',
    '\\bginger\\b',
    '\\bmustard\\b',
    '\\bhot\\s+sauce\\b',
    '\\btabasco\\b',
    "\\bfrank'?s\\s+redhot\\b",
    '\\bsriracha\\b',
    '\\bvinegar\\b',
    '\\blemon\\s+juice\\b',
    '\\blime\\s+juice\\b',
    '\\bstevia\\b',
    '\\bmonk\\s+fruit\\b',
    '\\berythritol\\b',
    '\\bsplenda\\b',
    '\\bsucralose\\b',
    '\\baspartame\\b',
    '\\btruvia\\b',
    '\\ballulose\\b',
    '\\bsweetener\\b',
    '\\bbaking\\s+(?:soda|powder)\\b',
    '\\bcooking\\s+spray\\b',
    '\\bpam\\b',
    '\\bwalden\\s+farms\\b',
    '\\bgum\\b',
    '\\bmints?\\b',
    '\\bvitamin\\b',
    '\\bmineral\\b',
    '\\bsupplement\\b',
    '\\bcreatine\\b',
    '\\bmagnesium\\b',
    '\\bzinc\\b',
    '\\bcalcium\\b',
    '\\bprobiotic\\b',
    '\\bmelatonin\\b',
    '\\bcaffeine\\b',
  ].join('|'),
  'i',
)

export function checkAtomicProductCandidate(input: AtomicProductCandidateInput): AtomicProductCheckResult {
  const name = (input.name ?? '').trim()
  const brand = (input.brand ?? '').trim()
  const category = (input.category ?? '').trim()

  if (!name) {
    return { ok: false, code: 'NON_ATOMIC_PRODUCT', reason: 'Product name cannot be empty.' }
  }

  if (brand) {
    for (const re of FORBIDDEN_BRAND_PATTERNS) {
      if (re.test(brand)) {
        return {
          ok: false,
          code: 'NON_ATOMIC_PRODUCT',
          reason: `Brand "${brand}" indicates a homemade or assembled meal rather than an atomic purchasable product.`,
        }
      }
    }
  }

  for (const rule of FORBIDDEN_NAME_PATTERNS) {
    if (rule.re.test(name)) {
      return { ok: false, code: 'NON_ATOMIC_PRODUCT', reason: rule.reason }
    }
  }

  if (input.calories !== undefined && input.calories !== null) {
    if (typeof input.calories !== 'number' || !Number.isFinite(input.calories) || input.calories < 0) {
      return {
        ok: false,
        code: 'INVALID_ZERO_CALORIE_PRODUCT',
        reason: 'Product calories must be a non-negative finite number.',
      }
    }

    const macroSum =
      (typeof input.proteinG === 'number' && Number.isFinite(input.proteinG) ? input.proteinG : 0) +
      (typeof input.carbsG === 'number' && Number.isFinite(input.carbsG) ? input.carbsG : 0) +
      (typeof input.fatG === 'number' && Number.isFinite(input.fatG) ? input.fatG : 0)

    if (input.calories === 0 && macroSum <= 0.1) {
      const combined = `${name} ${brand} ${category}`
      const isSupplement = input.productKind === 'supplement'
      if (!isSupplement && !ZERO_CALORIE_ALLOWLIST_RE.test(combined)) {
        return {
          ok: false,
          code: 'INVALID_ZERO_CALORIE_PRODUCT',
          reason: `"${name}" cannot be saved with 0 calories unless it is water, black coffee/tea, diet/zero-calorie drink, spice/condiment, or supplement.`,
        }
      }
    }
  }

  return { ok: true }
}

/**
 * Throws `NonAtomicProductError` if the candidate violates product atomicity or zero-calorie rules.
 */
export function assertAtomicProductCandidate(input: AtomicProductCandidateInput): void {
  const res = checkAtomicProductCandidate(input)
  if (!res.ok) {
    throw new NonAtomicProductError(res.reason, res.code)
  }
}
