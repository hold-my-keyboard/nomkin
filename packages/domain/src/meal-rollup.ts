/**
 * Deterministic Food Log Rollup & Lock-Aware Serving Scaling.
 *
 * Enforces Invariants #3 and #4:
 * - `food_log_items` stores exact consumed amounts so `SUM(items) === parent` for unlocked fields.
 * - `per_unit` locks scale cleanly with quantity (e.g. "100 kcal each" × 2 → 3 slices = 300 kcal).
 * - `total` locks stay fixed until explicitly unlocked by the user.
 */

import type { FieldLockEntry, LockableNutritionField, UserMacroLocks } from './log-decomposition'
import { normalizeServings } from './servings'

export interface RollupMacros {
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
  grams: number | null
}

export interface ComputedRollupMacros extends RollupMacros {
  itemCount: number
  hasAmbiguousItems: boolean
}

export interface FoodLogItemRollupInput {
  id?: string
  name?: string
  quantity: number
  unit?: string | null
  servings: number
  grams: number | null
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
  isAmbiguous?: boolean
  userLocksJson?: UserMacroLocks | null
}

export interface ParentFoodLogRollupInput {
  servings?: number | null
  userLocksJson?: UserMacroLocks | null
}

export interface FoodLogRollupResult {
  effectiveMacros: RollupMacros
  computedMacros: ComputedRollupMacros
  hasAmbiguousItems: boolean
  lockedFieldsRespected: LockableNutritionField[]
}

const round1 = (v: number) => Math.round(v * 10) / 10
const round2 = (v: number) => Math.round(v * 100) / 100
const num = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

function resolveNumericLock(lock: FieldLockEntry | undefined, units: number): number | null {
  if (!lock || typeof lock.value !== 'number' || !Number.isFinite(lock.value) || lock.value < 0) {
    return null
  }
  const u = Number.isFinite(units) && units > 0 ? units : 1
  return lock.mode === 'per_unit' ? lock.value * u : lock.value
}

/**
 * Computes the exact sum of all `food_log_items` and merges against any explicit
 * parent-level `userLocksJson` without silently overwriting locked parent fields.
 */
export function recomputeFoodLogRollup(
  parentLog: ParentFoodLogRollupInput,
  items: readonly FoodLogItemRollupInput[],
): FoodLogRollupResult {
  let calories = 0
  let proteinG = 0
  let carbsG = 0
  let fatG = 0
  let fiberG = 0
  let sugarG = 0
  let addedSugarG = 0
  let saturatedFatG = 0
  let sodiumMg = 0
  let cholesterolMg = 0
  let gramsSum = 0
  let hasGrams = false
  let hasAmbiguousItems = false

  for (const item of items) {
    calories += num(item.calories)
    proteinG += num(item.proteinG)
    carbsG += num(item.carbsG)
    fatG += num(item.fatG)
    fiberG += num(item.fiberG)
    sugarG += num(item.sugarG)
    addedSugarG += num(item.addedSugarG)
    saturatedFatG += num(item.saturatedFatG)
    sodiumMg += num(item.sodiumMg)
    cholesterolMg += num(item.cholesterolMg)
    if (typeof item.grams === 'number' && Number.isFinite(item.grams) && item.grams > 0) {
      gramsSum += item.grams
      hasGrams = true
    }
    if (item.isAmbiguous) {
      hasAmbiguousItems = true
    }
  }

  const computedMacros: ComputedRollupMacros = {
    calories: Math.round(calories),
    proteinG: round1(proteinG),
    carbsG: round1(carbsG),
    fatG: round1(fatG),
    fiberG: round1(fiberG),
    sugarG: round1(sugarG),
    addedSugarG: round1(addedSugarG),
    saturatedFatG: round1(saturatedFatG),
    sodiumMg: Math.round(sodiumMg),
    cholesterolMg: Math.round(cholesterolMg),
    grams: hasGrams ? round1(gramsSum) : null,
    itemCount: items.length,
    hasAmbiguousItems,
  }

  const parentLocks = parentLog.userLocksJson ?? {}
  const parentServings = normalizeServings(parentLog.servings)
  const lockedFieldsRespected: LockableNutritionField[] = []

  const pickField = (
    field: Exclude<keyof RollupMacros, 'grams'>,
    roundFn: (n: number) => number,
  ): number => {
    const locked = resolveNumericLock(parentLocks[field], parentServings)
    if (locked !== null) {
      lockedFieldsRespected.push(field)
      return roundFn(locked)
    }
    return computedMacros[field]
  }

  const lockedGrams = resolveNumericLock(parentLocks.grams, parentServings)
  if (lockedGrams !== null) lockedFieldsRespected.push('grams')

  const effectiveMacros: RollupMacros = {
    calories: pickField('calories', Math.round),
    proteinG: pickField('proteinG', round1),
    carbsG: pickField('carbsG', round1),
    fatG: pickField('fatG', round1),
    fiberG: pickField('fiberG', round1),
    sugarG: pickField('sugarG', round1),
    addedSugarG: pickField('addedSugarG', round1),
    saturatedFatG: pickField('saturatedFatG', round1),
    sodiumMg: pickField('sodiumMg', Math.round),
    cholesterolMg: pickField('cholesterolMg', Math.round),
    grams: lockedGrams !== null ? round1(lockedGrams) : computedMacros.grams,
  }

  return {
    effectiveMacros,
    computedMacros,
    hasAmbiguousItems,
    lockedFieldsRespected,
  }
}

/**
 * Scales a single meal component when its quantity changes (e.g. bread 2 → 3 slices).
 * - `per_unit` locks recompute `lock.value * newQuantity` (e.g. 100 kcal × 3 = 300 kcal).
 * - `total` locks stay fixed.
 * - Unlocked fields scale proportionally by `newQuantity / oldQuantity`.
 */
export function scaleSingleItemQuantity<T extends FoodLogItemRollupInput>(
  item: T,
  newQuantity: number,
): T {
  const oldQty = typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity > 0
    ? item.quantity
    : 1
  const nextQty = Number.isFinite(newQuantity) && newQuantity > 0 ? round2(newQuantity) : oldQty
  const ratio = nextQty / oldQty
  const locks = item.userLocksJson ?? {}

  const scaleField = (
    field: Exclude<keyof RollupMacros, 'grams'>,
    currentValue: number | undefined,
    roundFn: (n: number) => number,
  ): number => {
    const lock = locks[field]
    if (lock && typeof lock.value === 'number' && Number.isFinite(lock.value) && lock.value >= 0) {
      return lock.mode === 'per_unit' ? roundFn(lock.value * nextQty) : roundFn(lock.value)
    }
    return roundFn(num(currentValue) * ratio)
  }

  const gramsLock = locks.grams
  let nextGrams: number | null
  if (gramsLock && typeof gramsLock.value === 'number' && Number.isFinite(gramsLock.value) && gramsLock.value >= 0) {
    nextGrams = gramsLock.mode === 'per_unit' ? round1(gramsLock.value * nextQty) : round1(gramsLock.value)
  } else if (typeof item.grams === 'number' && Number.isFinite(item.grams)) {
    nextGrams = round1(item.grams * ratio)
  } else {
    nextGrams = null
  }

  const nextServings = round2(normalizeServings(item.servings) * ratio)

  return {
    ...item,
    quantity: nextQty,
    servings: nextServings > 0 ? nextServings : 0.01,
    grams: nextGrams,
    calories: scaleField('calories', item.calories, Math.round),
    proteinG: scaleField('proteinG', item.proteinG, round1),
    carbsG: scaleField('carbsG', item.carbsG, round1),
    fatG: scaleField('fatG', item.fatG, round1),
    fiberG: scaleField('fiberG', item.fiberG, round1),
    sugarG: scaleField('sugarG', item.sugarG, round1),
    addedSugarG: scaleField('addedSugarG', item.addedSugarG, round1),
    saturatedFatG: scaleField('saturatedFatG', item.saturatedFatG, round1),
    sodiumMg: scaleField('sodiumMg', item.sodiumMg, Math.round),
    cholesterolMg: scaleField('cholesterolMg', item.cholesterolMg, Math.round),
  }
}

/**
 * Scales every component in a composed meal when the parent meal's servings change
 * (e.g. 1 → 1.5 servings), cleanly honoring both `per_unit` and `total` locks.
 */
export function scaleMealItemsForServings<T extends FoodLogItemRollupInput>(
  items: readonly T[],
  oldServings: number,
  newServings: number,
): T[] {
  const from = normalizeServings(oldServings)
  const to = normalizeServings(newServings)
  const ratio = to / from
  if (!Number.isFinite(ratio) || ratio <= 0) return items.map((i) => ({ ...i }))

  return items.map((item) => {
    const oldQty =
      typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity > 0
        ? item.quantity
        : 1
    return scaleSingleItemQuantity(item, oldQty * ratio)
  })
}
