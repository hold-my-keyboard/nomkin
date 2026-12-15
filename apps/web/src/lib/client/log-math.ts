/**
 * Client-side serving math for every log entry surface (desktop /log, dashboard, mobile /m).
 * Thin wrapper over the canonical @meal-plan/domain helpers + UI formatting.
 */
import {
  computePerServingFromTotals,
  computeTotalsFromPerServing,
  normalizeServings,
  rescaleMacrosForServings,
  type PartialServingMacros,
  type ServingMacros,
} from '@meal-plan/domain'

export {
  computePerServingFromTotals,
  computeTotalsFromPerServing,
  normalizeServings,
  rescaleMacrosForServings,
}
export type { PartialServingMacros, ServingMacros }

export type MacroInputMode = 'per_serving' | 'total'

export const SERVING_PRESETS = [0.5, 1, 1.5, 2] as const

/** Parse a form input value (string | number | null) into a finite number or null. */
export function parseNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

/** Resolve the totals that should be stored given the manual-entry mode. */
export function resolveEntryTotals(
  values: PartialServingMacros,
  servings: number,
  mode: MacroInputMode,
): ServingMacros {
  return mode === 'per_serving'
    ? computeTotalsFromPerServing(values, servings)
    : computeTotalsFromPerServing(values, 1)
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

export function formatServings(servings: number): string {
  const s = normalizeServings(servings)
  return `${fmt(s)} serving${s === 1 ? '' : 's'}`
}

/**
 * e.g. "410 kcal × 2 servings = 820 kcal total · 36g P · 68g C · 42g F · 200g"
 */
export function formatTotalBanner(
  perServingCalories: number,
  servings: number,
  totals: ServingMacros,
): string {
  const parts = [
    `${Math.round(perServingCalories)} kcal × ${formatServings(servings)} = ${totals.calories} kcal total`,
    `${fmt(totals.proteinG)}g P`,
    `${fmt(totals.carbsG)}g C`,
    `${fmt(totals.fatG)}g F`,
  ]
  if (totals.fiberG > 0) parts.push(`${fmt(totals.fiberG)}g fiber`)
  if (totals.grams !== null && totals.grams > 0) parts.push(`${fmt(totals.grams)}g`)
  return parts.join(' · ')
}
