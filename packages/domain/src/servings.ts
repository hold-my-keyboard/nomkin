/**
 * Deterministic serving-size math used by every food-log entry point
 * (desktop /log, mobile /m, API, agents).
 *
 * Convention: a food log row ALWAYS stores the TOTAL macros eaten
 * (i.e. per-serving values × servings). These helpers make that
 * conversion explicit and identical everywhere.
 */

export interface ServingMacros {
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG?: number
  addedSugarG: number
  saturatedFatG?: number
  sodiumMg: number
  cholesterolMg?: number
  grams: number | null
}

export type PartialServingMacros = Partial<{
  [K in keyof ServingMacros]: ServingMacros[K] | null | undefined
}>

const round1 = (v: number) => Math.round(v * 10) / 10

function num(v: number | null | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/** Clamp a servings value into a sane positive number (falls back to 1). */
export function normalizeServings(servings: number | null | undefined): number {
  if (typeof servings !== 'number' || !Number.isFinite(servings) || servings <= 0) return 1
  return Math.min(100, servings)
}

/** Multiply every macro (and grams) by a factor using the canonical rounding rules. */
export function multiplyServingMacros(base: PartialServingMacros, factor: number): ServingMacros {
  const f = Number.isFinite(factor) && factor > 0 ? factor : 0
  const result: ServingMacros = {
    calories: Math.round(num(base.calories) * f),
    proteinG: round1(num(base.proteinG) * f),
    carbsG: round1(num(base.carbsG) * f),
    fatG: round1(num(base.fatG) * f),
    fiberG: round1(num(base.fiberG) * f),
    addedSugarG: round1(num(base.addedSugarG) * f),
    sodiumMg: Math.round(num(base.sodiumMg) * f),
    grams:
      base.grams === null || base.grams === undefined || !Number.isFinite(base.grams)
        ? null
        : round1(base.grams * f),
  }
  if (typeof base.sugarG === 'number' && Number.isFinite(base.sugarG)) {
    result.sugarG = round1(base.sugarG * f)
  }
  if (typeof base.saturatedFatG === 'number' && Number.isFinite(base.saturatedFatG)) {
    result.saturatedFatG = round1(base.saturatedFatG * f)
  }
  if (typeof base.cholesterolMg === 'number' && Number.isFinite(base.cholesterolMg)) {
    result.cholesterolMg = Math.round(base.cholesterolMg * f)
  }
  return result
}

/**
 * Per-serving values × servings → totals stored on the log row.
 * e.g. Garlic Pizza Bread 410 kcal/serving × 2 servings = 820 kcal.
 */
export function computeTotalsFromPerServing(
  perServing: PartialServingMacros,
  servings: number,
): ServingMacros {
  return multiplyServingMacros(perServing, normalizeServings(servings))
}

/** Totals ÷ servings → per-serving breakdown (for display / inspection). */
export function computePerServingFromTotals(
  totals: PartialServingMacros,
  servings: number,
): ServingMacros {
  return multiplyServingMacros(totals, 1 / normalizeServings(servings))
}

/**
 * Proportionally rescale an existing entry's totals when its servings change
 * (e.g. 2 → 1.5 servings keeps the same per-serving density).
 */
export function rescaleMacrosForServings(
  currentTotals: PartialServingMacros,
  oldServings: number,
  newServings: number,
): ServingMacros {
  const from = normalizeServings(oldServings)
  const to = normalizeServings(newServings)
  return multiplyServingMacros(currentTotals, to / from)
}
