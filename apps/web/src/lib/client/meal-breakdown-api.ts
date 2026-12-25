/**
 * Typed client API & pure computation helpers for the Food Log Meal Breakdown Studio,
 * inline component resolution, plate photo grouping, and Save-to-Cookbook flows.
 */
import {
  formatCents,
  recomputeFoodLogRollup,
  scaleSingleItemQuantity,
  type ComputedRollupMacros,
  type FieldLockEntry,
  type FoodLogRollupResult,
  type LockableNutritionField,
  type OfficialLabelNotice,
  type ProductStatus,
  type ScaleReferenceKind,
  type UserMacroLocks,
} from '@meal-plan/domain'
import type {
  CaptureMethod,
  CookbookDTO,
  DailyMacroTotals,
  DishFamilyDTO,
  EnrichmentStatus,
  FoodLogDTO,
  FoodLogEntryKind,
  FoodLogItemDTO,
  FoodLogItemMatchConfidence,
  MealSlot,
  ProductDTO,
  ProductStoreListingDTO,
  RecipeDTO,
  RollingDaySummary,
} from './api'

export type {
  ComputedRollupMacros,
  CookbookDTO,
  DishFamilyDTO,
  FieldLockEntry,
  FoodLogEntryKind,
  FoodLogItemDTO,
  FoodLogItemMatchConfidence,
  LockableNutritionField,
  OfficialLabelNotice,
  ProductStatus,
  UserMacroLocks,
}

/* ============================================================================
 * Extended Hydrated DTOs matching Phase 2A / 2B Server Responses
 * ============================================================================ */

export interface HydratedProductPreviewDTO extends ProductDTO {
  lowestPriceCents?: number | null
  proteinPer100Kcal?: number
}

export interface HydratedFoodLogItemDTO extends FoodLogItemDTO {
  product?: HydratedProductPreviewDTO | null
}

export interface FoodLogWithItemsDTO extends Omit<FoodLogDTO, 'items'> {
  entryKind: FoodLogEntryKind
  items: HydratedFoodLogItemDTO[]
  productStatus: ProductStatus | null
  productImageUrl: string | null
  product?: HydratedProductPreviewDTO | null
  userLocksJson: UserMacroLocks
  computedMacrosJson: ComputedRollupMacros | null
  officialLabelMacrosJson: OfficialLabelNotice | null
  hasAmbiguousItems: boolean
}

export interface HydratedDayLogsResponse {
  ok: boolean
  date: string
  memberId: string | null
  logs: FoodLogWithItemsDTO[]
  totals: DailyMacroTotals
  target: {
    calories: number
    proteinG: number
    carbsG: number
    fatG: number
    fiberG: number
  } | null
  rolling7Days: RollingDaySummary[]
  pendingQueueCount: number
}

export interface CatalogProductMatch {
  product: HydratedProductPreviewDTO
  isCandidate: boolean
  inPantry?: boolean
  pantryPercentRemaining?: number | null
  lowestPriceCents: number | null
  storeChain: string | null
}

export interface AddFoodLogItemPayload {
  productId?: string | null
  recipeIngredientId?: string | null
  name: string
  canonicalKey?: string | null
  rawText?: string | null
  quantity?: number
  unit?: string | null
  servings?: number
  grams?: number | null
  calories?: number
  proteinG?: number
  carbsG?: number
  fatG?: number
  fiberG?: number
  sugarG?: number
  addedSugarG?: number
  saturatedFatG?: number
  sodiumMg?: number
  cholesterolMg?: number
  enrichmentStatus?: EnrichmentStatus
  matchConfidence?: FoodLogItemMatchConfidence
  isAmbiguous?: boolean
  ambiguityReason?: string | null
  clarifyingQuestion?: string | null
  userLocksJson?: UserMacroLocks
  notes?: string | null
}

export interface PatchFoodLogItemPayload {
  productId?: string | null
  name?: string
  canonicalKey?: string | null
  rawText?: string | null
  quantity?: number
  unit?: string | null
  servings?: number
  grams?: number | null
  calories?: number
  proteinG?: number
  carbsG?: number
  fatG?: number
  fiberG?: number
  sugarG?: number
  addedSugarG?: number
  saturatedFatG?: number
  sodiumMg?: number
  cholesterolMg?: number
  enrichmentStatus?: EnrichmentStatus
  matchConfidence?: FoodLogItemMatchConfidence
  isAmbiguous?: boolean
  ambiguityReason?: string | null
  clarifyingQuestion?: string | null
  clearAmbiguity?: boolean
  notes?: string | null
  recalculateFromProduct?: boolean
  rescaleOnQuantityChange?: boolean
  lockFields?: LockableNutritionField[]
  lockMode?: 'total' | 'per_unit'
  unlockFields?: LockableNutritionField[]
  clearLocks?: boolean
  acceptOfficialLabel?: boolean
}

export interface PatchFoodLogDirtyPayload {
  memberId?: string
  logDate?: string
  loggedAt?: string
  mealSlot?: MealSlot
  productId?: string | null
  title?: string
  rawInputText?: string | null
  enrichmentStatus?: EnrichmentStatus
  enrichmentNotes?: string | null
  servings?: number
  grams?: number | null
  calories?: number
  proteinG?: number
  carbsG?: number
  fatG?: number
  fiberG?: number
  sugarG?: number
  addedSugarG?: number
  saturatedFatG?: number
  sodiumMg?: number
  cholesterolMg?: number
  recalculateFromProduct?: boolean
  rescaleOnServingChange?: boolean
  lockFields?: LockableNutritionField[]
  lockMode?: 'total' | 'per_unit'
  unlockFields?: LockableNutritionField[]
  clearLocks?: boolean
  acceptOfficialLabel?: boolean
}

export interface CreateMealOrProductLogPayload {
  memberId?: string | null
  logDate: string
  loggedAt?: string
  mealSlot?: MealSlot
  productId?: string | null
  recipeId?: string | null
  captureGroupId?: string | null
  captureGroupIndex?: number | null
  entryKind?: FoodLogEntryKind
  title: string
  rawInputText?: string | null
  photoUrl?: string | null
  captureMethod?: CaptureMethod
  enrichmentStatus?: EnrichmentStatus
  enrichmentNotes?: string | null
  calibrationJson?: Record<string, unknown> | null
  servings?: number
  grams?: number | null
  calories?: number
  proteinG?: number
  carbsG?: number
  fatG?: number
  fiberG?: number
  sugarG?: number
  addedSugarG?: number
  saturatedFatG?: number
  sodiumMg?: number
  cholesterolMg?: number
  userLocksJson?: UserMacroLocks
  items?: AddFoodLogItemPayload[]
  enqueueSolidify?: boolean
  macroInputMode?: 'per_serving' | 'total'
}

export interface ResearchLogItemResult {
  ok: boolean
  matched: boolean
  via: 'product-researcher' | 'catalog' | 'ai-estimate' | 'none'
  warning?: string
  item: HydratedFoodLogItemDTO
  product: HydratedProductPreviewDTO | null
  log: FoodLogWithItemsDTO
}

export interface SaveToCookbookPayload {
  title: string
  summary?: string | null
  cookbookId?: string | null
  dishFamilyId?: string | null
  servings?: number
  prepMinutes?: number | null
  effortLevel?: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
  stepsJson?: string[]
  wikiMarkdown?: string
  tags?: string[]
  sectionName?: string | null
  /** Optional subset of `food_log_items` IDs to include in the saved recipe. */
  includedItemIds?: string[]
}

export interface SaveToCookbookResult {
  ok: boolean
  recipe: RecipeDTO
  cookbookId: string
}

export interface VisionMealComponentDTO {
  name: string
  canonicalKey?: string
  rawText?: string
  quantity: number
  unit: string
  servings: number
  grams: number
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
  productId: string | null
  enrichmentStatus?: EnrichmentStatus
  matchConfidence?: FoodLogItemMatchConfidence
  isAmbiguous?: boolean
  ambiguityReason?: string | null
  clarifyingQuestion?: string | null
  isStandaloneSideOrDrink?: boolean
  confidence?: 'high' | 'medium' | 'low'
  notes?: string | null
}

export interface PlatePhotoAnalyzeResult {
  ok: boolean
  mealTitle: string
  recommendedGrouping: 'meal' | 'separate'
  components: VisionMealComponentDTO[]
  calibrationSummary?: string
  summary?: string
  provider?: string
  model?: string
  error?: string
}

/* ============================================================================
 * Unit Options & Formatting Helpers
 * ============================================================================ */

export const COMPONENT_UNITS = [
  { value: 'serving', label: 'serving' },
  { value: 'slice', label: 'slice' },
  { value: 'tbsp', label: 'tbsp' },
  { value: 'tsp', label: 'tsp' },
  { value: 'cup', label: 'cup' },
  { value: 'oz', label: 'oz' },
  { value: 'g', label: 'g' },
  { value: 'can', label: 'can' },
  { value: 'each', label: 'each' },
] as const

export type ComponentUnit = (typeof COMPONENT_UNITS)[number]['value']

export function proxiedProductImageUrl(src: string | null | undefined): string | null {
  if (!src || !/^https?:\/\//i.test(src.trim())) return null
  return `/api/products/image-proxy?url=${encodeURIComponent(src.trim())}`
}

function finiteNonNeg(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

function round1(v: number): number {
  return Math.round(v * 10) / 10
}

export function fmtMacro1(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '0'
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

export function getLowestProductPriceCents(
  product: Pick<HydratedProductPreviewDTO, 'lowestPriceCents' | 'listings' | 'stores'> | null | undefined,
): { priceCents: number | null; storeChain: string | null } {
  if (!product) return { priceCents: null, storeChain: null }

  let bestPrice: number | null = null
  let bestChain: string | null = null

  const listings = (product.listings ?? []) as ProductStoreListingDTO[]
  for (const l of listings) {
    const p =
      typeof l.salePriceCents === 'number' && Number.isFinite(l.salePriceCents) && l.salePriceCents > 0
        ? l.salePriceCents
        : typeof l.priceCents === 'number' && Number.isFinite(l.priceCents) && l.priceCents > 0
          ? l.priceCents
          : null
    if (p !== null && (bestPrice === null || p < bestPrice)) {
      bestPrice = p
      bestChain = l.chain ?? l.chainSlug ?? null
    }
  }

  for (const s of product.stores ?? []) {
    const p =
      typeof s.priceCents === 'number' && Number.isFinite(s.priceCents) && s.priceCents > 0
        ? s.priceCents
        : null
    if (p !== null && (bestPrice === null || p < bestPrice)) {
      bestPrice = p
      bestChain = s.chain ?? null
    }
  }

  if (
    bestPrice === null &&
    typeof product.lowestPriceCents === 'number' &&
    Number.isFinite(product.lowestPriceCents) &&
    product.lowestPriceCents > 0
  ) {
    bestPrice = product.lowestPriceCents
  }

  return { priceCents: bestPrice, storeChain: bestChain }
}

/**
 * Honest amortized cost for ONE `food_log_item` when a linked product has a valid package size/servings.
 * Returns `null` when package size is unknown (never pretends 1 tbsp = whole $5.49 jar!).
 */
export function estimateItemAmortizedCostCents(item: HydratedFoodLogItemDTO): number | null {
  const prod = item.product
  if (!prod) return null
  const { priceCents } = getLowestProductPriceCents(prod)
  if (priceCents === null || priceCents <= 0) return null

  if (
    typeof prod.packageWeightGrams === 'number' &&
    Number.isFinite(prod.packageWeightGrams) &&
    prod.packageWeightGrams > 0 &&
    typeof item.grams === 'number' &&
    Number.isFinite(item.grams) &&
    item.grams > 0
  ) {
    const ratio = item.grams / prod.packageWeightGrams
    if (Number.isFinite(ratio) && ratio > 0) return Math.round(priceCents * ratio)
  }

  if (
    typeof prod.servingsPerContainer === 'number' &&
    Number.isFinite(prod.servingsPerContainer) &&
    prod.servingsPerContainer > 0 &&
    typeof item.servings === 'number' &&
    Number.isFinite(item.servings) &&
    item.servings > 0
  ) {
    const ratio = item.servings / prod.servingsPerContainer
    if (Number.isFinite(ratio) && ratio > 0) return Math.round(priceCents * ratio)
  }

  return null
}

/* ============================================================================
 * Pure Meal Breakdown State & Math Helpers
 * ============================================================================ */

export function isMealLikeLog(
  log: Pick<FoodLogDTO, 'entryKind' | 'items'> | null | undefined,
): boolean {
  if (!log) return false
  return (
    log.entryKind === 'meal' ||
    log.entryKind === 'recipe' ||
    (Array.isArray(log.items) && log.items.length > 0)
  )
}

export function itemNeedsBrand(
  item: Pick<FoodLogItemDTO, 'isAmbiguous' | 'enrichmentStatus' | 'productId'>,
): boolean {
  if ((item.enrichmentStatus === 'verified' || item.enrichmentStatus === 'estimated') && !item.isAmbiguous) {
    return false
  }
  if (item.enrichmentStatus === 'queued' || item.enrichmentStatus === 'researching') return false
  return Boolean(item.isAmbiguous || item.enrichmentStatus === 'needs_confirm' || !item.productId)
}

export function countItemsNeedingBrand(
  log: Pick<FoodLogDTO, 'items'> | null | undefined,
): number {
  if (!log || !Array.isArray(log.items)) return 0
  return log.items.filter(itemNeedsBrand).length
}

export interface LockBadgeDescriptor {
  field: LockableNutritionField
  mode: 'total' | 'per_unit'
  label: string
  value: number | string | null
}

const LOCK_FIELD_LABELS: Partial<Record<LockableNutritionField, { unit: string; short: string }>> = {
  calories: { unit: 'kcal', short: 'cal' },
  proteinG: { unit: 'g P', short: 'P' },
  carbsG: { unit: 'g C', short: 'C' },
  fatG: { unit: 'g F', short: 'F' },
  fiberG: { unit: 'g Fib', short: 'Fib' },
  sugarG: { unit: 'g sugar', short: 'sugar' },
  addedSugarG: { unit: 'g added sugar', short: 'add. sugar' },
  sodiumMg: { unit: 'mg Na', short: 'Na' },
  grams: { unit: 'g', short: 'wt' },
}

export function extractLockBadges(
  locks: UserMacroLocks | null | undefined,
  unitLabel?: string | null,
): LockBadgeDescriptor[] {
  if (!locks) return []
  const unitSuffix = unitLabel?.trim() ? `/${unitLabel.trim()}` : '/unit'
  const out: LockBadgeDescriptor[] = []
  for (const [k, entry] of Object.entries(locks)) {
    if (!entry || entry.value === null || entry.value === undefined) continue
    const field = k as LockableNutritionField
    const meta = LOCK_FIELD_LABELS[field]
    if (!meta) continue
    const valStr = typeof entry.value === 'number' ? fmtMacro1(entry.value) : String(entry.value)
    const label =
      entry.mode === 'per_unit'
        ? `${valStr} ${meta.unit}${unitSuffix}`
        : `${valStr} ${meta.unit} locked`
    out.push({
      field,
      mode: entry.mode,
      label,
      value: entry.value,
    })
  }
  return out
}

export interface LiveMealTotals {
  rollup: FoodLogRollupResult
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
  totalItemCount: number
  verifiedProductCount: number
  needsBrandCount: number
  estimatedCostCents: number | null
  costPricedCount: number
  costIsPartial: boolean
}

/**
 * Pure client-side live total calculator backed by `@meal-plan/domain`'s `recomputeFoodLogRollup`,
 * cleanly honoring `per_unit` vs `total` locks across components and parent log.
 */
export function computeLiveMealTotals(
  log: Pick<FoodLogDTO, 'servings' | 'userLocksJson' | 'calories' | 'proteinG' | 'carbsG' | 'fatG' | 'fiberG'> & {
    grams?: number | null
  },
  items: readonly HydratedFoodLogItemDTO[],
): LiveMealTotals {
  const rollup = recomputeFoodLogRollup(
    {
      servings: log.servings,
      userLocksJson: log.userLocksJson ?? {},
    },
    items.map((it) => ({
      id: it.id,
      name: it.name,
      quantity: it.quantity,
      unit: it.unit,
      servings: it.servings,
      grams: it.grams,
      calories: it.calories,
      proteinG: it.proteinG,
      carbsG: it.carbsG,
      fatG: it.fatG,
      fiberG: it.fiberG,
      sugarG: it.sugarG,
      addedSugarG: it.addedSugarG,
      saturatedFatG: it.saturatedFatG,
      sodiumMg: it.sodiumMg,
      cholesterolMg: it.cholesterolMg,
      isAmbiguous: it.isAmbiguous,
      userLocksJson: it.userLocksJson,
    })),
  )

  let verifiedProductCount = 0
  let needsBrandCount = 0
  let costSum = 0
  let costPricedCount = 0

  for (const it of items) {
    if (it.productId && !it.isAmbiguous && it.enrichmentStatus === 'verified') {
      verifiedProductCount++
    }
    if (itemNeedsBrand(it)) {
      needsBrandCount++
    }
    const itemCost = estimateItemAmortizedCostCents(it)
    if (itemCost !== null && Number.isFinite(itemCost)) {
      costSum += itemCost
      costPricedCount++
    }
  }

  return {
    rollup,
    calories: rollup.effectiveMacros.calories,
    proteinG: rollup.effectiveMacros.proteinG,
    carbsG: rollup.effectiveMacros.carbsG,
    fatG: rollup.effectiveMacros.fatG,
    fiberG: rollup.effectiveMacros.fiberG,
    sugarG: rollup.effectiveMacros.sugarG,
    addedSugarG: rollup.effectiveMacros.addedSugarG,
    saturatedFatG: rollup.effectiveMacros.saturatedFatG,
    sodiumMg: rollup.effectiveMacros.sodiumMg,
    cholesterolMg: rollup.effectiveMacros.cholesterolMg,
    grams: rollup.effectiveMacros.grams,
    totalItemCount: items.length,
    verifiedProductCount,
    needsBrandCount,
    estimatedCostCents: costPricedCount > 0 ? Math.round(costSum) : null,
    costPricedCount,
    costIsPartial: costPricedCount > 0 && costPricedCount < items.length,
  }
}

export function previewScaledComponent(
  item: HydratedFoodLogItemDTO,
  nextQuantity: number,
): HydratedFoodLogItemDTO {
  return scaleSingleItemQuantity(item, nextQuantity)
}

export function formatEstimatedCost(cents: number | null | undefined, isPartial = false): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return '—'
  return `${isPartial ? '~' : ''}${formatCents(cents)}${isPartial ? '*' : ''}`
}

export interface OfficialDivergenceBannerData {
  userCalories: number
  labelCalories: number
  labelProteinG: number
  labelCarbsG: number
  labelFatG: number
  sourceLabel: string
  canAcceptOfficialLabel: boolean
  canClearParentLocks: boolean
}

/**
 * Checks whether a log has a visible mismatch between user-locked calories and
 * either its `officialLabelMacrosJson` or its `computedMacrosJson` rollup.
 */
export function getLogOverrideBanner(
  log: Pick<
    FoodLogDTO,
    'calories' | 'userLocksJson' | 'officialLabelMacrosJson' | 'computedMacrosJson'
  >,
): OfficialDivergenceBannerData | null {
  const notice = log.officialLabelMacrosJson
  if (notice && Math.abs(Math.round(log.calories) - Math.round(notice.labelCalories)) >= 1) {
    return {
      userCalories: Math.round(log.calories),
      labelCalories: Math.round(notice.labelCalories),
      labelProteinG: round1(notice.labelProteinG),
      labelCarbsG: round1(notice.labelCarbsG),
      labelFatG: round1(notice.labelFatG),
      sourceLabel: notice.sourceLabel || notice.productName || 'Official nutrition label',
      canAcceptOfficialLabel: true,
      canClearParentLocks: false,
    }
  }

  const computed = log.computedMacrosJson
  const hasParentCalLock = Boolean(log.userLocksJson?.calories)
  if (
    computed &&
    hasParentCalLock &&
    Math.abs(Math.round(log.calories) - Math.round(computed.calories)) >= 2
  ) {
    return {
      userCalories: Math.round(log.calories),
      labelCalories: Math.round(computed.calories),
      labelProteinG: round1(computed.proteinG),
      labelCarbsG: round1(computed.carbsG),
      labelFatG: round1(computed.fatG),
      sourceLabel: 'Sum of verified ingredients',
      canAcceptOfficialLabel: false,
      canClearParentLocks: true,
    }
  }

  return null
}

/**
 * Builds a dirty-only `PATCH /api/logs/[id]` payload so renaming an entry or changing its
 * mealSlot NEVER sends unchanged macros or silently locks them!
 */
export function buildDirtyLogPatch(
  original: Pick<
    FoodLogDTO,
    | 'title'
    | 'mealSlot'
    | 'servings'
    | 'calories'
    | 'proteinG'
    | 'carbsG'
    | 'fatG'
    | 'fiberG'
    | 'addedSugarG'
    | 'sodiumMg'
  > & { grams?: number | null },
  draft: {
    title: string
    mealSlot: MealSlot
    servings: number
    grams: number | null
    calories: number
    proteinG: number
    carbsG: number
    fatG: number
    fiberG: number
    addedSugarG?: number
    sodiumMg?: number
  },
  options?: {
    autoScale?: boolean
    enrichmentStatus?: EnrichmentStatus
  },
): PatchFoodLogDirtyPayload {
  const patch: PatchFoodLogDirtyPayload = {}
  const trimmedTitle = draft.title.trim()
  if (trimmedTitle && trimmedTitle !== original.title) {
    patch.title = trimmedTitle
  }
  if (draft.mealSlot !== original.mealSlot) {
    patch.mealSlot = draft.mealSlot
  }

  const servingsChanged = Math.abs(draft.servings - original.servings) > 0.001
  if (servingsChanged) {
    patch.servings = draft.servings
    patch.rescaleOnServingChange = options?.autoScale !== false
  }

  const diffNum = (a: number, b: number, eps = 0.05) => Math.abs(a - b) > eps

  // If servings changed AND autoScale was ON, check whether the user ALSO hand-edited macros
  // beyond proportional rescaling; if not, let the server rescale cleanly without locking!
  const ratio = servingsChanged && original.servings > 0 ? draft.servings / original.servings : 1
  const expectedCal = options?.autoScale !== false && servingsChanged ? Math.round(original.calories * ratio) : Math.round(original.calories)
  const expectedP = options?.autoScale !== false && servingsChanged ? round1(original.proteinG * ratio) : round1(original.proteinG)
  const expectedC = options?.autoScale !== false && servingsChanged ? round1(original.carbsG * ratio) : round1(original.carbsG)
  const expectedF = options?.autoScale !== false && servingsChanged ? round1(original.fatG * ratio) : round1(original.fatG)
  const expectedFib = options?.autoScale !== false && servingsChanged ? round1(original.fiberG * ratio) : round1(original.fiberG)
  const expectedGrams =
    original.grams !== null && original.grams !== undefined
      ? options?.autoScale !== false && servingsChanged
        ? round1(original.grams * ratio)
        : round1(original.grams)
      : null

  const macroEdited =
    diffNum(Math.round(draft.calories), expectedCal, 1) ||
    diffNum(round1(draft.proteinG), expectedP, 0.2) ||
    diffNum(round1(draft.carbsG), expectedC, 0.2) ||
    diffNum(round1(draft.fatG), expectedF, 0.2) ||
    diffNum(round1(draft.fiberG), expectedFib, 0.2)

  if (macroEdited || (servingsChanged && options?.autoScale === false)) {
    if (diffNum(Math.round(draft.calories), Math.round(original.calories), 0.5) || !servingsChanged) {
      if (diffNum(Math.round(draft.calories), expectedCal, 1) || options?.autoScale === false) {
        patch.calories = Math.round(draft.calories)
      }
    }
    if (diffNum(round1(draft.proteinG), expectedP, 0.2) || options?.autoScale === false) {
      patch.proteinG = round1(draft.proteinG)
    }
    if (diffNum(round1(draft.carbsG), expectedC, 0.2) || options?.autoScale === false) {
      patch.carbsG = round1(draft.carbsG)
    }
    if (diffNum(round1(draft.fatG), expectedF, 0.2) || options?.autoScale === false) {
      patch.fatG = round1(draft.fatG)
    }
    if (diffNum(round1(draft.fiberG), expectedFib, 0.2) || options?.autoScale === false) {
      patch.fiberG = round1(draft.fiberG)
    }
    if (draft.addedSugarG !== undefined && diffNum(round1(draft.addedSugarG), round1(original.addedSugarG), 0.2)) {
      patch.addedSugarG = round1(draft.addedSugarG)
    }
    if (draft.sodiumMg !== undefined && diffNum(Math.round(draft.sodiumMg), Math.round(original.sodiumMg), 1)) {
      patch.sodiumMg = Math.round(draft.sodiumMg)
    }
  }

  const gramsEdited =
    draft.grams !== expectedGrams &&
    !(draft.grams !== null && expectedGrams !== null && Math.abs(draft.grams - expectedGrams) <= 0.6)
  if (gramsEdited) {
    patch.grams = draft.grams
  }

  if (options?.enrichmentStatus) {
    patch.enrichmentStatus = options.enrichmentStatus
  }

  return patch
}

/* ============================================================================
 * Normalization & Core Request Helper
 * ============================================================================ */

function normalizeFoodLogItem(raw: Record<string, unknown>): HydratedFoodLogItemDTO {
  const prodRaw =
    raw.product && typeof raw.product === 'object' ? (raw.product as HydratedProductPreviewDTO) : null
  return {
    id: String(raw.id ?? ''),
    foodLogId: String(raw.foodLogId ?? ''),
    sortOrder: typeof raw.sortOrder === 'number' ? raw.sortOrder : 0,
    productId: typeof raw.productId === 'string' ? raw.productId : null,
    recipeIngredientId: typeof raw.recipeIngredientId === 'string' ? raw.recipeIngredientId : null,
    name: String(raw.name ?? 'Ingredient'),
    canonicalKey: typeof raw.canonicalKey === 'string' ? raw.canonicalKey : null,
    rawText: typeof raw.rawText === 'string' ? raw.rawText : null,
    quantity: Math.max(0.01, finiteNonNeg(raw.quantity, 1)),
    unit: typeof raw.unit === 'string' && raw.unit.trim() ? raw.unit.trim() : 'serving',
    servings: Math.max(0.01, finiteNonNeg(raw.servings, 1)),
    grams: raw.grams != null && Number.isFinite(Number(raw.grams)) ? Number(raw.grams) : null,
    calories: finiteNonNeg(raw.calories),
    proteinG: finiteNonNeg(raw.proteinG),
    carbsG: finiteNonNeg(raw.carbsG),
    fatG: finiteNonNeg(raw.fatG),
    fiberG: finiteNonNeg(raw.fiberG),
    sugarG: finiteNonNeg(raw.sugarG),
    addedSugarG: finiteNonNeg(raw.addedSugarG),
    saturatedFatG: finiteNonNeg(raw.saturatedFatG),
    sodiumMg: finiteNonNeg(raw.sodiumMg),
    cholesterolMg: finiteNonNeg(raw.cholesterolMg),
    enrichmentStatus: (typeof raw.enrichmentStatus === 'string'
      ? raw.enrichmentStatus
      : 'estimated') as EnrichmentStatus,
    matchConfidence: (typeof raw.matchConfidence === 'string'
      ? raw.matchConfidence
      : 'medium') as FoodLogItemMatchConfidence,
    isAmbiguous: Boolean(raw.isAmbiguous),
    ambiguityReason: typeof raw.ambiguityReason === 'string' ? raw.ambiguityReason : null,
    clarifyingQuestion: typeof raw.clarifyingQuestion === 'string' ? raw.clarifyingQuestion : null,
    candidateProductIds: Array.isArray(raw.candidateProductIds)
      ? raw.candidateProductIds.filter((id): id is string => typeof id === 'string')
      : [],
    officialLabelMacrosJson:
      raw.officialLabelMacrosJson && typeof raw.officialLabelMacrosJson === 'object'
        ? (raw.officialLabelMacrosJson as OfficialLabelNotice)
        : null,
    userLocksJson:
      raw.userLocksJson && typeof raw.userLocksJson === 'object'
        ? (raw.userLocksJson as UserMacroLocks)
        : {},
    notes: typeof raw.notes === 'string' ? raw.notes : null,
    product: prodRaw,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
  }
}

export function normalizeHydratedFoodLog(raw: Record<string, unknown>): FoodLogWithItemsDTO {
  const rawItems = Array.isArray(raw.items) ? raw.items : []
  const items = rawItems
    .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === 'object'))
    .map(normalizeFoodLogItem)

  const prod =
    raw.product && typeof raw.product === 'object' ? (raw.product as HydratedProductPreviewDTO) : null

  const entryKind: FoodLogEntryKind =
    raw.entryKind === 'product' ||
    raw.entryKind === 'meal' ||
    raw.entryKind === 'recipe' ||
    raw.entryKind === 'quick_manual'
      ? raw.entryKind
      : items.length > 0
        ? 'meal'
        : raw.productId
          ? 'product'
          : 'quick_manual'

  return {
    id: String(raw.id ?? ''),
    householdId: String(raw.householdId ?? ''),
    memberId: String(raw.memberId ?? ''),
    logDate: String(raw.logDate ?? ''),
    mealSlot: (typeof raw.mealSlot === 'string' ? raw.mealSlot : 'snack') as MealSlot,
    productId: typeof raw.productId === 'string' ? raw.productId : null,
    recipeId: typeof raw.recipeId === 'string' ? raw.recipeId : null,
    recipeRevisionUsed: typeof raw.recipeRevisionUsed === 'number' ? raw.recipeRevisionUsed : null,
    captureGroupId: typeof raw.captureGroupId === 'string' ? raw.captureGroupId : null,
    captureGroupIndex: typeof raw.captureGroupIndex === 'number' ? raw.captureGroupIndex : null,
    entryKind,
    title: String(raw.title ?? raw.rawInputText ?? 'Food entry'),
    rawInputText: typeof raw.rawInputText === 'string' ? raw.rawInputText : null,
    photoUrl: typeof raw.photoUrl === 'string' ? raw.photoUrl : null,
    captureMethod: (typeof raw.captureMethod === 'string' ? raw.captureMethod : 'manual') as CaptureMethod,
    enrichmentStatus: (typeof raw.enrichmentStatus === 'string'
      ? raw.enrichmentStatus
      : 'verified') as EnrichmentStatus,
    enrichmentNotes: typeof raw.enrichmentNotes === 'string' ? raw.enrichmentNotes : null,
    calibrationJson:
      raw.calibrationJson && typeof raw.calibrationJson === 'object'
        ? (raw.calibrationJson as Record<string, unknown>)
        : null,
    servings: Math.max(0.05, finiteNonNeg(raw.servings, 1)),
    grams: raw.grams != null && Number.isFinite(Number(raw.grams)) ? Number(raw.grams) : null,
    calories: finiteNonNeg(raw.calories),
    proteinG: finiteNonNeg(raw.proteinG),
    carbsG: finiteNonNeg(raw.carbsG),
    fatG: finiteNonNeg(raw.fatG),
    fiberG: finiteNonNeg(raw.fiberG),
    sugarG: finiteNonNeg(raw.sugarG),
    addedSugarG: finiteNonNeg(raw.addedSugarG),
    saturatedFatG: finiteNonNeg(raw.saturatedFatG),
    sodiumMg: finiteNonNeg(raw.sodiumMg),
    cholesterolMg: finiteNonNeg(raw.cholesterolMg),
    userLocksJson:
      raw.userLocksJson && typeof raw.userLocksJson === 'object'
        ? (raw.userLocksJson as UserMacroLocks)
        : {},
    computedMacrosJson:
      raw.computedMacrosJson && typeof raw.computedMacrosJson === 'object'
        ? (raw.computedMacrosJson as ComputedRollupMacros)
        : null,
    officialLabelMacrosJson:
      raw.officialLabelMacrosJson && typeof raw.officialLabelMacrosJson === 'object'
        ? (raw.officialLabelMacrosJson as OfficialLabelNotice)
        : null,
    hasAmbiguousItems: Boolean(raw.hasAmbiguousItems) || items.some((i) => i.isAmbiguous),
    items,
    productStatus:
      raw.productStatus === 'active' || raw.productStatus === 'quarantined' || raw.productStatus === 'archived'
        ? raw.productStatus
        : prod?.status ?? null,
    productImageUrl:
      typeof raw.productImageUrl === 'string' ? raw.productImageUrl : prod?.imageUrl ?? null,
    product: prod,
    loggedAt: typeof raw.loggedAt === 'string' ? raw.loggedAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
  }
}

async function apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const res = await fetch(path, { credentials: 'include', ...init, headers })
  const text = await res.text()
  let parsed: Record<string, unknown> | null = null
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null
  } catch {
    parsed = null
  }
  if (!res.ok) {
    const errMsg =
      (typeof parsed?.error === 'string' && parsed.error.trim()) ||
      (typeof parsed?.message === 'string' && parsed.message.trim()) ||
      `Request failed (${res.status})`
    throw new Error(errMsg)
  }
  return (parsed ?? {}) as T
}

/* ============================================================================
 * Food Log & Meal Breakdown Endpoints
 * ============================================================================ */

export async function fetchDayLogsWithItems(
  date: string,
  memberId?: string | null,
): Promise<HydratedDayLogsResponse> {
  const qs = new URLSearchParams({ date })
  if (memberId) qs.set('memberId', memberId)
  const res = await apiJson<Record<string, unknown>>(`/api/logs?${qs.toString()}`)
  const rawLogs = Array.isArray(res.logs) ? res.logs : []
  const logs = rawLogs
    .filter((l): l is Record<string, unknown> => Boolean(l && typeof l === 'object'))
    .map(normalizeHydratedFoodLog)

  const targetRaw = (res.target ?? res.targets ?? null) as HydratedDayLogsResponse['target']
  return {
    ok: Boolean(res.ok ?? true),
    date: typeof res.date === 'string' ? res.date : date,
    memberId: typeof res.memberId === 'string' ? res.memberId : memberId ?? null,
    logs,
    totals: (res.totals as DailyMacroTotals) ?? {
      calories: 0,
      proteinG: 0,
      carbsG: 0,
      fatG: 0,
      fiberG: 0,
      addedSugarG: 0,
      sodiumMg: 0,
    },
    target: targetRaw,
    rolling7Days: Array.isArray(res.rolling7Days) ? (res.rolling7Days as RollingDaySummary[]) : [],
    pendingQueueCount:
      typeof res.pendingQueueCount === 'number'
        ? res.pendingQueueCount
        : typeof res.pendingSolidifyCount === 'number'
          ? res.pendingSolidifyCount
          : 0,
  }
}

export function isFoodLogNotFoundError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase()
  return msg.includes('food log entry not found')
}

export function isFoodLogItemNotFoundError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase()
  return msg.includes('food log item not found')
}

export async function fetchSingleFoodLog(logId: string): Promise<FoodLogWithItemsDTO> {
  const res = await apiJson<{ ok?: boolean; log: Record<string, unknown> }>(
    `/api/logs/${encodeURIComponent(logId)}`,
  )
  return normalizeHydratedFoodLog(res.log)
}

export async function createMealOrProductLog(
  payload: CreateMealOrProductLogPayload,
): Promise<{ ok: boolean; log: FoodLogWithItemsDTO; solidifyQueued?: boolean }> {
  const res = await apiJson<{ ok: boolean; log: Record<string, unknown>; solidifyQueued?: boolean }>(
    '/api/logs',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  )
  return {
    ok: Boolean(res.ok ?? true),
    log: normalizeHydratedFoodLog(res.log),
    solidifyQueued: res.solidifyQueued,
  }
}

export async function patchFoodLog(
  logId: string,
  patch: PatchFoodLogDirtyPayload,
): Promise<{ ok: boolean; log: FoodLogWithItemsDTO }> {
  const res = await apiJson<{ ok: boolean; log: Record<string, unknown> }>(
    `/api/logs/${encodeURIComponent(logId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    },
  )
  return { ok: Boolean(res.ok ?? true), log: normalizeHydratedFoodLog(res.log) }
}

export async function acceptOfficialLabel(
  logId: string,
): Promise<{ ok: boolean; log: FoodLogWithItemsDTO }> {
  return patchFoodLog(logId, { acceptOfficialLabel: true })
}

export async function addLogItem(
  logId: string,
  item: AddFoodLogItemPayload,
): Promise<{ ok: boolean; item: HydratedFoodLogItemDTO; log: FoodLogWithItemsDTO; materializedStandalone?: boolean }> {
  const res = await apiJson<{
    ok: boolean
    item: Record<string, unknown>
    log: Record<string, unknown>
    materializedStandalone?: boolean
  }>(`/api/logs/${encodeURIComponent(logId)}/items`, {
    method: 'POST',
    body: JSON.stringify(item),
  })
  return {
    ok: Boolean(res.ok ?? true),
    item: normalizeFoodLogItem(res.item),
    log: normalizeHydratedFoodLog(res.log),
    materializedStandalone: res.materializedStandalone,
  }
}

export async function updateLogItem(
  logId: string,
  itemId: string,
  patch: PatchFoodLogItemPayload,
): Promise<{ ok: boolean; item: HydratedFoodLogItemDTO; log: FoodLogWithItemsDTO }> {
  const res = await apiJson<{
    ok: boolean
    item: Record<string, unknown>
    log: Record<string, unknown>
  }>(`/api/logs/${encodeURIComponent(logId)}/items/${encodeURIComponent(itemId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
  return {
    ok: Boolean(res.ok ?? true),
    item: normalizeFoodLogItem(res.item),
    log: normalizeHydratedFoodLog(res.log),
  }
}

export async function acceptItemOfficialLabel(
  logId: string,
  itemId: string,
): Promise<{ ok: boolean; item: HydratedFoodLogItemDTO; log: FoodLogWithItemsDTO }> {
  return updateLogItem(logId, itemId, { acceptOfficialLabel: true })
}

export async function deleteLogItem(
  logId: string,
  itemId: string,
): Promise<{ ok: boolean; deletedItemId: string; log: FoodLogWithItemsDTO }> {
  const res = await apiJson<{
    ok: boolean
    deletedItemId: string
    log: Record<string, unknown>
  }>(`/api/logs/${encodeURIComponent(logId)}/items/${encodeURIComponent(itemId)}`, {
    method: 'DELETE',
  })
  return {
    ok: Boolean(res.ok ?? true),
    deletedItemId: res.deletedItemId,
    log: normalizeHydratedFoodLog(res.log),
  }
}

export interface ResearchLogItemStep {
  id: 'catalog' | 'search' | 'verify' | 'bind'
  label: string
  status: 'pending' | 'running' | 'done' | 'error'
  detail: string
  elapsedMs?: number
}

export interface ResearchLogItemActivity {
  id: string
  at: number
  kind: 'catalog' | 'search' | 'verify' | 'note' | 'error'
  title: string
  detail: string
}

export interface StreamResearchLogItemHandlers {
  onStep?: (step: ResearchLogItemStep) => void
  onActivity?: (activity: ResearchLogItemActivity) => void
}

export async function researchLogItem(
  logId: string,
  itemId: string,
  body?: { query?: string; brandHint?: string },
): Promise<ResearchLogItemResult> {
  const res = await apiJson<{
    ok: boolean
    matched: boolean
    via: 'product-researcher' | 'catalog' | 'ai-estimate' | 'none'
    warning?: string
    item: Record<string, unknown>
    product: HydratedProductPreviewDTO | null
    log: Record<string, unknown>
  }>(`/api/logs/${encodeURIComponent(logId)}/items/${encodeURIComponent(itemId)}/research`, {
    method: 'POST',
    body: JSON.stringify(body ?? {}),
  })
  return {
    ok: Boolean(res.ok ?? true),
    matched: Boolean(res.matched),
    via: res.via ?? 'none',
    warning: res.warning,
    item: normalizeFoodLogItem(res.item),
    product: res.product ?? null,
    log: normalizeHydratedFoodLog(res.log),
  }
}

export async function streamResearchLogItem(
  logId: string,
  itemId: string,
  body: { query?: string; brandHint?: string },
  handlers: StreamResearchLogItemHandlers,
  signal?: AbortSignal,
): Promise<ResearchLogItemResult> {
  const res = await fetch(
    `/api/logs/${encodeURIComponent(logId)}/items/${encodeURIComponent(itemId)}/research?stream=true`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      credentials: 'same-origin',
      body: JSON.stringify(body ?? {}),
      signal,
    },
  )

  if (!res.ok) {
    const text = await res.text().catch(() => `HTTP ${res.status}`)
    let errMessage = text || `Research failed (HTTP ${res.status})`
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string }
      if (typeof parsed?.error === 'string' && parsed.error.trim()) {
        errMessage = parsed.error.trim()
      } else if (typeof parsed?.message === 'string' && parsed.message.trim()) {
        errMessage = parsed.message.trim()
      }
    } catch {
      // keep raw text fallback
    }
    throw new Error(errMessage)
  }

  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.includes('text/event-stream') || !res.body) {
    const json = (await res.json()) as {
      ok?: boolean
      matched?: boolean
      via?: 'product-researcher' | 'catalog' | 'none'
      warning?: string
      item: Record<string, unknown>
      product?: HydratedProductPreviewDTO | null
      log: Record<string, unknown>
    }
    return {
      ok: Boolean(json.ok ?? true),
      matched: Boolean(json.matched),
      via: json.via ?? 'none',
      warning: json.warning,
      item: normalizeFoodLogItem(json.item),
      product: json.product ?? null,
      log: normalizeHydratedFoodLog(json.log),
    }
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let finalResult: ResearchLogItemResult | null = null
  let streamError: string | null = null

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    const frames = buf.split('\n\n')
    buf = frames.pop() ?? ''

    for (const frame of frames) {
      const trimmed = frame.trim()
      if (!trimmed || trimmed.startsWith(':')) continue
      let evName = 'message'
      const dataLines: string[] = []
      for (const line of trimmed.split('\n')) {
        if (line.startsWith('event:')) evName = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
      }
      if (dataLines.length === 0) continue
      let payload: Record<string, unknown> | null = null
      try {
        payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>
      } catch {
        continue
      }

      if (evName === 'step') {
        handlers.onStep?.(payload as unknown as ResearchLogItemStep)
      } else if (evName === 'activity') {
        handlers.onActivity?.(payload as unknown as ResearchLogItemActivity)
      } else if (evName === 'done') {
        finalResult = {
          ok: Boolean(payload.ok ?? true),
          matched: Boolean(payload.matched),
          via: (payload.via as ResearchLogItemResult['via']) ?? 'none',
          warning: typeof payload.warning === 'string' ? payload.warning : undefined,
          item: normalizeFoodLogItem((payload.item ?? {}) as Record<string, unknown>),
          product: (payload.product as HydratedProductPreviewDTO | null) ?? null,
          log: normalizeHydratedFoodLog((payload.log ?? {}) as Record<string, unknown>),
        }
        await reader.cancel().catch(() => {})
        return finalResult
      } else if (evName === 'error') {
        streamError = typeof payload.message === 'string' ? payload.message : 'Research stream failed'
      }
    }
  }

  if (finalResult) return finalResult
  throw new Error(streamError ?? 'Product research ended before returning a result.')
}

export async function confirmMealLog(
  logId: string,
): Promise<{ ok: boolean; log: FoodLogWithItemsDTO; confirmed: boolean }> {
  const res = await apiJson<{ ok: boolean; log: Record<string, unknown>; confirmed?: boolean }>(
    `/api/logs/${encodeURIComponent(logId)}/solidify`,
    {
      method: 'POST',
      body: JSON.stringify({ confirm: true }),
    },
  )
  return {
    ok: Boolean(res.ok ?? true),
    log: normalizeHydratedFoodLog(res.log),
    confirmed: Boolean(res.confirmed ?? true),
  }
}

export async function reResearchMealLog(
  logId: string,
  options?: { forceReset?: boolean },
): Promise<{ ok: boolean; log?: FoodLogWithItemsDTO; jobId?: string | null; note?: string }> {
  const res = await apiJson<{
    ok: boolean
    log?: Record<string, unknown>
    jobId?: string | null
    note?: string
  }>(`/api/logs/${encodeURIComponent(logId)}/solidify`, {
    method: 'POST',
    body: JSON.stringify({ background: true, ...(options?.forceReset ? { forceReset: true } : {}) }),
  })
  return {
    ok: Boolean(res.ok ?? true),
    log: res.log ? normalizeHydratedFoodLog(res.log) : undefined,
    jobId: res.jobId ?? null,
    note: res.note,
  }
}

/* ============================================================================
 * Save-to-Cookbook, Cookbooks & Dish Families
 * ============================================================================ */

export async function fetchHouseholdCookbooks(): Promise<CookbookDTO[]> {
  const res = await apiJson<{ cookbooks?: CookbookDTO[] }>('/api/cookbooks?scope=all')
  const all = Array.isArray(res.cookbooks) ? res.cookbooks : []
  return all.filter((c) => c.scope === 'household' || c.scope === 'personal')
}

export async function fetchDishFamilies(): Promise<{ tree: DishFamilyDTO[]; families: DishFamilyDTO[] }> {
  const res = await apiJson<{ tree?: DishFamilyDTO[]; families?: DishFamilyDTO[] }>('/api/dish-families')
  return {
    tree: Array.isArray(res.tree) ? res.tree : [],
    families: Array.isArray(res.families) ? res.families : [],
  }
}

export async function saveLogToCookbook(
  logId: string,
  payload: SaveToCookbookPayload,
  sourceLogItems?: readonly HydratedFoodLogItemDTO[],
): Promise<SaveToCookbookResult> {
  const effortLevel =
    payload.effortLevel ??
    (typeof payload.prepMinutes === 'number' && Number.isFinite(payload.prepMinutes)
      ? payload.prepMinutes <= 15
        ? 'quick_15'
        : payload.prepMinutes <= 35
          ? 'weeknight_30'
          : 'weekend'
      : 'quick_15')

  const res = await apiJson<{
    ok: boolean
    recipe: RecipeDTO
    cookbookId: string
  }>(`/api/logs/${encodeURIComponent(logId)}/save-to-cookbook`, {
    method: 'POST',
    body: JSON.stringify({
      title: payload.title.trim(),
      summary: payload.summary ?? null,
      cookbookId: payload.cookbookId ?? null,
      dishFamilyId: payload.dishFamilyId ?? null,
      servings: payload.servings ?? 1,
      effortLevel,
      stepsJson: payload.stepsJson,
      wikiMarkdown: payload.wikiMarkdown,
      tags: payload.tags,
      sectionName: payload.sectionName ?? null,
    }),
  })

  let finalRecipe = res.recipe

  // If the user selected a subset of ingredients or specified prepMinutes, refine rev #1 via PATCH /api/recipes/[id]
  const wantsSubset =
    Array.isArray(payload.includedItemIds) &&
    Array.isArray(sourceLogItems) &&
    sourceLogItems.length > 0 &&
    payload.includedItemIds.length < sourceLogItems.length
  const wantsPrepMins =
    typeof payload.prepMinutes === 'number' &&
    Number.isFinite(payload.prepMinutes) &&
    payload.prepMinutes >= 0

  if (finalRecipe?.id && (wantsSubset || wantsPrepMins)) {
    const patchBody: Record<string, unknown> = {
      expectedRevision: finalRecipe.currentRevision ?? 1,
      revisionSummary: 'Customized ingredients & prep time from food log',
    }
    if (wantsPrepMins) {
      patchBody.prepMinutes = Math.round(payload.prepMinutes!)
    }
    if (wantsSubset && sourceLogItems) {
      const keepSet = new Set(payload.includedItemIds)
      const kept = sourceLogItems.filter((it) => keepSet.has(it.id))
      if (kept.length > 0) {
        const servings = Math.max(0.25, payload.servings ?? finalRecipe.servings ?? 1)
        const sumCal = kept.reduce((s, i) => s + i.calories, 0)
        const sumP = kept.reduce((s, i) => s + i.proteinG, 0)
        const sumC = kept.reduce((s, i) => s + i.carbsG, 0)
        const sumF = kept.reduce((s, i) => s + i.fatG, 0)
        const sumFib = kept.reduce((s, i) => s + i.fiberG, 0)
        const sumSug = kept.reduce((s, i) => s + (i.sugarG ?? 0), 0)
        const sumAddSug = kept.reduce((s, i) => s + i.addedSugarG, 0)
        const sumSat = kept.reduce((s, i) => s + (i.saturatedFatG ?? 0), 0)
        const sumSod = kept.reduce((s, i) => s + i.sodiumMg, 0)
        const sumGrams = kept.reduce((s, i) => s + (i.grams ?? 0), 0)

        patchBody.ingredients = kept.map((it, idx) => ({
          sortOrder: idx,
          canonicalName: it.name,
          canonicalKey: it.canonicalKey ?? undefined,
          quantity: it.quantity,
          unit: it.unit ?? null,
          amountText: [it.quantity, it.unit].filter(Boolean).join(' ') || '1',
          grams: it.grams ?? null,
          prepNote: it.notes ?? null,
          defaultProductId: it.productId ?? null,
          fallbackCalories: it.calories,
          fallbackProteinG: it.proteinG,
          fallbackCarbsG: it.carbsG,
          fallbackFatG: it.fatG,
          fallbackFiberG: it.fiberG,
          fallbackSugarG: it.sugarG,
          fallbackAddedSugarG: it.addedSugarG,
          fallbackSaturatedFatG: it.saturatedFatG,
          fallbackSodiumMg: it.sodiumMg,
          fallbackSource: it.productId ? 'food_log_product' : 'food_log_item',
        }))
        patchBody.caloriesPerServing = Math.round(sumCal / servings)
        patchBody.proteinPerServingG = round1(sumP / servings)
        patchBody.carbsPerServingG = round1(sumC / servings)
        patchBody.fatPerServingG = round1(sumF / servings)
        patchBody.fiberPerServingG = round1(sumFib / servings)
        patchBody.sugarPerServingG = round1(sumSug / servings)
        patchBody.addedSugarPerServingG = round1(sumAddSug / servings)
        patchBody.saturatedFatPerServingG = round1(sumSat / servings)
        patchBody.sodiumPerServingMg = Math.round(sumSod / servings)
        if (sumGrams > 0) patchBody.totalWeightGrams = round1(sumGrams)
      }
    }

    try {
      const patched = await apiJson<{ ok: boolean; recipe?: RecipeDTO }>(
        `/api/recipes/${encodeURIComponent(finalRecipe.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(patchBody),
        },
      )
      if (patched.recipe) finalRecipe = patched.recipe
    } catch {
      // Initial save already succeeded; keep the created recipe
    }
  }

  return {
    ok: Boolean(res.ok ?? true),
    recipe: finalRecipe,
    cookbookId: res.cookbookId,
  }
}

/* ============================================================================
 * Ranked Product Catalog Search & Candidate Hydrator
 * ============================================================================ */

export async function fetchProductsByIds(ids: readonly string[]): Promise<HydratedProductPreviewDTO[]> {
  const unique = [...new Set(ids.filter(Boolean))].slice(0, 6)
  if (unique.length === 0) return []
  const settled = await Promise.allSettled(
    unique.map((id) =>
      apiJson<{ product?: HydratedProductPreviewDTO }>(`/api/products/${encodeURIComponent(id)}`),
    ),
  )
  const out: HydratedProductPreviewDTO[] = []
  for (const s of settled) {
    if (s.status === 'fulfilled' && s.value.product && s.value.product.status !== 'quarantined' && s.value.product.status !== 'archived') {
      out.push(s.value.product)
    }
  }
  return out
}

const CLIENT_SEARCH_STOPWORDS = new Set([
  'with',
  'and',
  'for',
  'the',
  'of',
  'on',
  'in',
  'at',
  'to',
  'by',
  'from',
  'some',
  'my',
  'home',
  'made',
  'homemade',
  'fresh',
  'style',
  'plus',
])

function cleanSearchTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\bmayonaise\b/g, 'mayonnaise')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t.length >= 2 && !CLIENT_SEARCH_STOPWORDS.has(t))
}

function productMatchesMeaningfulQuery(queryTokens: readonly string[], prod: HydratedProductPreviewDTO): boolean {
  if (queryTokens.length === 0) return true
  const hayTokens = new Set(cleanSearchTokens(`${prod.brand ?? ''} ${prod.name} ${prod.canonicalKey ?? ''}`))
  if (hayTokens.size === 0) return false
  let hits = 0
  for (const qt of queryTokens) {
    const stem = qt.length > 3 && qt.endsWith('s') ? qt.slice(0, -1) : qt
    for (const ht of hayTokens) {
      const hStem = ht.length > 3 && ht.endsWith('s') ? ht.slice(0, -1) : ht
      if (ht === qt || hStem === stem) {
        hits++
        break
      }
    }
  }
  return hits / queryTokens.length >= 0.45
}

export async function searchCatalogProductsRanked(
  query: string,
  options?: {
    candidateProductIds?: readonly string[]
    includePantry?: boolean
    limit?: number
  },
): Promise<CatalogProductMatch[]> {
  const cleanedTokens = cleanSearchTokens(query)
  const q = cleanedTokens.length > 0 ? cleanedTokens.join(' ') : query.trim()
  const qs = new URLSearchParams()
  if (q) qs.set('q', q)
  qs.set('limit', String(options?.limit ?? 16))

  const [catalogRes, candidateProducts, pantryRes] = await Promise.all([
    apiJson<{ products?: HydratedProductPreviewDTO[]; hits?: HydratedProductPreviewDTO[] }>(
      `/api/products/search?${qs.toString()}`,
    ).catch((): { products?: HydratedProductPreviewDTO[]; hits?: HydratedProductPreviewDTO[] } => ({
      products: [],
    })),
    options?.candidateProductIds?.length
      ? fetchProductsByIds(options.candidateProductIds)
      : Promise.resolve([] as HydratedProductPreviewDTO[]),
    options?.includePantry
      ? apiJson<{ items?: Array<{ productId: string | null; percentRemaining: number }> }>('/api/pantry').catch(
          (): { items?: Array<{ productId: string | null; percentRemaining: number }> } => ({ items: [] }),
        )
      : Promise.resolve({ items: [] as Array<{ productId: string | null; percentRemaining: number }> }),
  ])

  const pantryByProductId = new Map<string, number>()
  for (const item of pantryRes.items ?? []) {
    if (item.productId && item.percentRemaining > 0 && !pantryByProductId.has(item.productId)) {
      pantryByProductId.set(item.productId, item.percentRemaining)
    }
  }

  const catalogProducts = Array.isArray(catalogRes.products)
    ? catalogRes.products
    : Array.isArray(catalogRes.hits)
      ? catalogRes.hits
      : []

  const seenIds = new Set<string>()
  const allProducts: HydratedProductPreviewDTO[] = []

  const pushUnique = (prod: HydratedProductPreviewDTO) => {
    if (!prod?.id || seenIds.has(prod.id)) return
    if (prod.status === 'quarantined' || prod.status === 'archived') return
    // Filter out unrelated stopword hits (e.g. "Ramen bowl with beef" for "chicken salad")
    if (cleanedTokens.length > 0 && !productMatchesMeaningfulQuery(cleanedTokens, prod)) return
    seenIds.add(prod.id)
    allProducts.push(prod)
  }

  for (const c of candidateProducts) pushUnique(c)
  for (const c of catalogProducts) pushUnique(c)

  const candidateSet = new Set(options?.candidateProductIds ?? [])

  const matches: CatalogProductMatch[] = allProducts.map((product) => {
    const { priceCents, storeChain } = getLowestProductPriceCents(product)
    const pantryPct = pantryByProductId.get(product.id)
    return {
      product,
      isCandidate: candidateSet.has(product.id),
      inPantry: pantryPct !== undefined,
      pantryPercentRemaining: pantryPct ?? null,
      lowestPriceCents: priceCents,
      storeChain,
    }
  })

  // Rank: in-pantry matches first (when enabled), then explicit candidateProductIds, then verified catalog hits, then priced items
  matches.sort((a, b) => {
    const score = (m: CatalogProductMatch) =>
      (m.inPantry ? 80 : 0) +
      (m.isCandidate ? 50 : 0) +
      (m.product.verified ? 10 : 0) +
      (m.lowestPriceCents !== null ? 3 : 0)
    return score(b) - score(a)
  })

  return matches
}

/* ============================================================================
 * Plate Photo Analysis with Meal Grouping Metadata
 * ============================================================================ */

export async function analyzePlatePhotoBreakdown(payload: {
  imageBase64: string
  mimeType: string
  householdId?: string | null
  dinnerwareId?: string | null
  scaleReference?: ScaleReferenceKind
  notes?: string
  memberId?: string
}): Promise<PlatePhotoAnalyzeResult> {
  const res = await apiJson<Record<string, unknown>>('/api/logs/photo', {
    method: 'POST',
    body: JSON.stringify(payload),
  })

  const rawComponents = Array.isArray(res.components) ? res.components : []
  const rawItems = Array.isArray(res.items) ? res.items : []

  const sourceList = rawComponents.length > 0 ? rawComponents : rawItems
  const components: VisionMealComponentDTO[] = sourceList
    .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === 'object'))
    .map((item, idx) => {
      const grams = Math.max(1, finiteNonNeg(item.grams ?? item.estimatedGrams, 100))
      const conf =
        item.confidence === 'high' || item.confidence === 'medium' || item.confidence === 'low'
          ? item.confidence
          : item.matchConfidence === 'exact' || item.matchConfidence === 'high'
            ? 'high'
            : item.matchConfidence === 'low' || item.matchConfidence === 'unresolved'
              ? 'low'
              : 'medium'
      return {
        name: String(item.name ?? item.title ?? `Item ${idx + 1}`),
        canonicalKey: typeof item.canonicalKey === 'string' ? item.canonicalKey : undefined,
        rawText: typeof item.rawText === 'string' ? item.rawText : undefined,
        quantity: Math.max(0.01, finiteNonNeg(item.quantity, 1)),
        unit: typeof item.unit === 'string' && item.unit.trim() ? item.unit.trim() : 'serving',
        servings: Math.max(0.01, finiteNonNeg(item.servings, 1)),
        grams: Math.round(grams),
        calories: Math.round(finiteNonNeg(item.calories)),
        proteinG: round1(finiteNonNeg(item.proteinG)),
        carbsG: round1(finiteNonNeg(item.carbsG)),
        fatG: round1(finiteNonNeg(item.fatG)),
        fiberG: round1(finiteNonNeg(item.fiberG)),
        sugarG: round1(finiteNonNeg(item.sugarG)),
        addedSugarG: round1(finiteNonNeg(item.addedSugarG)),
        saturatedFatG: round1(finiteNonNeg(item.saturatedFatG)),
        sodiumMg: Math.round(finiteNonNeg(item.sodiumMg)),
        cholesterolMg: Math.round(finiteNonNeg(item.cholesterolMg)),
        productId: typeof item.productId === 'string' ? item.productId : null,
        enrichmentStatus: (typeof item.enrichmentStatus === 'string'
          ? item.enrichmentStatus
          : item.productId
            ? 'verified'
            : 'estimated') as EnrichmentStatus,
        matchConfidence: (typeof item.matchConfidence === 'string'
          ? item.matchConfidence
          : item.productId
            ? 'high'
            : 'medium') as FoodLogItemMatchConfidence,
        isAmbiguous: Boolean(item.isAmbiguous),
        ambiguityReason: typeof item.ambiguityReason === 'string' ? item.ambiguityReason : null,
        clarifyingQuestion: typeof item.clarifyingQuestion === 'string' ? item.clarifyingQuestion : null,
        isStandaloneSideOrDrink: Boolean(item.isStandaloneSideOrDrink),
        confidence: conf,
        notes: typeof item.notes === 'string' ? item.notes : null,
      }
    })

  const mealTitle =
    typeof res.mealTitle === 'string' && res.mealTitle.trim()
      ? res.mealTitle.trim()
      : components.length > 1
        ? `${components[0]!.name} & ${components[1]!.name}`
        : components[0]?.name ?? 'Meal Photo'

  const recommendedGrouping: 'meal' | 'separate' =
    res.recommendedGrouping === 'meal' || res.recommendedGrouping === 'separate'
      ? res.recommendedGrouping
      : components.length > 1
        ? 'meal'
        : 'separate'

  return {
    ok: Boolean(res.ok ?? true),
    mealTitle,
    recommendedGrouping,
    components,
    calibrationSummary:
      typeof res.calibrationSummary === 'string'
        ? res.calibrationSummary
        : typeof res.summary === 'string'
          ? res.summary
          : undefined,
    summary: typeof res.summary === 'string' ? res.summary : undefined,
    provider: typeof res.provider === 'string' ? res.provider : undefined,
    model: typeof res.model === 'string' ? res.model : undefined,
    error: typeof res.error === 'string' ? res.error : undefined,
  }
}
