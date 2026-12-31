import { MASS_TO_GRAMS, VOLUME_TO_ML, normalizeUnit } from './ingredient-parser'
import { isStapleIngredientKey, normalizeCanonicalIngredientKey } from './recipe-fingerprint'

export const GROCERY_AISLES = [
  'Produce',
  'Meat & Seafood',
  'Dairy & Eggs',
  'Bakery & Bread',
  'Frozen',
  'Dry Goods & Staples',
  'Beverages',
  'Snacks',
  'Condiments & Sauces',
  'Other',
] as const

export type GroceryAisle = (typeof GROCERY_AISLES)[number]

const AISLE_ORDER = new Map<GroceryAisle, number>(GROCERY_AISLES.map((a, idx) => [a, idx]))

const DIRECT_AISLE_ALIASES: Record<string, GroceryAisle> = {
  produce: 'Produce',
  'fresh produce': 'Produce',
  fruits: 'Produce',
  vegetables: 'Produce',
  'meat & seafood': 'Meat & Seafood',
  meat: 'Meat & Seafood',
  seafood: 'Meat & Seafood',
  poultry: 'Meat & Seafood',
  'dairy & eggs': 'Dairy & Eggs',
  dairy: 'Dairy & Eggs',
  eggs: 'Dairy & Eggs',
  'bakery & bread': 'Bakery & Bread',
  bakery: 'Bakery & Bread',
  bread: 'Bakery & Bread',
  frozen: 'Frozen',
  'frozen foods': 'Frozen',
  'dry goods & staples': 'Dry Goods & Staples',
  'pantry & dry goods': 'Dry Goods & Staples',
  'dry goods': 'Dry Goods & Staples',
  staples: 'Dry Goods & Staples',
  grains: 'Dry Goods & Staples',
  pasta: 'Dry Goods & Staples',
  beverages: 'Beverages',
  drinks: 'Beverages',
  snacks: 'Snacks',
  'condiments & sauces': 'Condiments & Sauces',
  condiments: 'Condiments & Sauces',
  sauces: 'Condiments & Sauces',
  other: 'Other',
  'general / other': 'Other',
}

export function classifyGroceryAisle(name: string, productCategory?: string | null): GroceryAisle {
  if (productCategory) {
    const trimmed = productCategory.trim()
    if ((GROCERY_AISLES as readonly string[]).includes(trimmed)) {
      return trimmed as GroceryAisle
    }
    const aliased = DIRECT_AISLE_ALIASES[trimmed.toLowerCase()]
    if (aliased) return aliased
  }

  const text = `${name} ${productCategory ?? ''}`.trim().toLowerCase()
  if (!text) return 'Other'

  // Check Frozen before meat/produce so "frozen berries" or "frozen chicken" stays Frozen
  if (/\b(?:frozen|ice cream|gelato|sorbet|popsicle|edamame|tater tot|waffle)\b/.test(text)) {
    return 'Frozen'
  }

  // Check dried spices, powders, broths, nut butters, and canned/pantry goods before Produce/Dairy so compound keywords
  // like "garlic powder", "onion powder", "canned diced tomatoes", "tomato paste", or "ground ginger" don't land in Produce
  if (
    /\b(?:broth|stock|bouillon|peanut butter|almond butter|cashew butter|sunflower butter|nut butter|garlic powder|onion powder|chili powder|curry powder|cocoa powder|protein powder|dried\s+[a-z]+|ground\s+[a-z]+|smoked paprika|canned\s+[a-z]+|tomato paste|diced tomato(?:es)?|crushed tomato(?:es)?|stewed tomato(?:es)?|sun[- ]dried tomato(?:es)?|applesauce|coconut milk|seasoning|spice)\b/.test(
      text,
    )
  ) {
    return 'Dry Goods & Staples'
  }

  // Check Condiments, Oils & Sauces before produce/meat ("tomato sauce", "garlic aioli", "fish sauce")
  if (
    /\b(?:sauce|marinara|alfredo|pesto|salsa|ketchup|mustard|mayo|mayonnaise|aioli|relish|vinegar|dressing|vinaigrette|olive oil|avocado oil|vegetable oil|canola oil|sesame oil|coconut oil|cooking spray|soy sauce|tamari|hot sauce|sriracha|bbq|teriyaki|worcestershire|tahini|miso|hummus|guacamole)\b/.test(
      text,
    )
  ) {
    return 'Condiments & Sauces'
  }

  // Beverages
  if (
    /\b(?:coffee|espresso|matcha|tea|water|sparkling|seltzer|soda|cola|juice|lemonade|kombucha|la croix|energy drink|electrolyte|sports drink)\b/.test(
      text,
    )
  ) {
    return 'Beverages'
  }

  // Dairy & Eggs (before Bakery so "cream cheese" or "egg" doesn't collide)
  if (
    /\b(?:milk|yogurt|skyr|kefir|cheese|cheddar|mozzarella|parmesan|feta|ricotta|cottage|brie|gouda|swiss|provolone|egg|eggs|butter|ghee|margarine|cream|sour cream|half and half|creamer|whey)\b/.test(
      text,
    )
  ) {
    return 'Dairy & Eggs'
  }

  // Bakery & Bread (exclude "tortilla/pita/bagel chips" which belong in Snacks)
  if (
    !/\b(?:tortilla|pita|bagel)\s+chips?\b/.test(text) &&
    /\b(?:breads?|bagels?|tortillas?|wraps?|buns?|rolls?|croissants?|muffins?|pitas?|naan|baguettes?|sourdough|ciabatta|flatbreads?|brioche|english muffins?|bakery)\b/.test(
      text,
    )
  ) {
    return 'Bakery & Bread'
  }

  // Meat & Seafood
  if (
    /\b(?:chicken|beef|steak|sirloin|ribeye|roast|pork|bacon|sausage|ham|turkey|lamb|veal|bison|venison|salmon|tuna|shrimp|prawn|cod|tilapia|halibut|mahi|trout|snapper|crab|lobster|scallop|clam|mussel|fish|seafood|meat|deli|pepperoni|salami|prosciutto|chorizo|meatball)\b/.test(
      text,
    )
  ) {
    return 'Meat & Seafood'
  }

  // Produce
  if (
    /\b(?:apple|banana|berr|strawberr|blueberr|raspberr|blackberr|cranberr|avocado|spinach|kale|lettuce|romaine|arugula|greens|broccoli|cauliflower|carrot|celery|onion|shallot|scallion|green onion|garlic|ginger|tomato|pepper|bell pepper|jalapeno|chili|cucumber|zucchini|squash|pumpkin|potato|sweet potato|yam|mushroom|lemon|lime|orange|grapefruit|mandarin|clementine|grape|melon|watermelon|cantaloupe|pineapple|mango|peach|pear|plum|cherry|kiwi|cilantro|parsley|basil|thyme|rosemary|mint|dill|chive|sage|herb|cabbage|coleslaw|asparagus|green bean|snap pea|snow pea|corn|eggplant|radish|beet|leek|fennel|artichoke|sprout|produce|fruit|veggie|vegetable)\b/.test(
      text,
    )
  ) {
    return 'Produce'
  }

  // Snacks
  if (
    /\b(?:chip|chips|cracker|crackers|pretzel|popcorn|granola bar|protein bar|energy bar|trail mix|cookie|cookies|candy|chocolate|almond|almonds|cashew|cashews|walnut|walnuts|pecan|pecans|pistachio|pistachios|peanut|peanuts|mixed nuts|jerky|rice cake|snack)\b/.test(
      text,
    )
  ) {
    return 'Snacks'
  }

  // Dry Goods & Staples
  if (
    /\b(?:rice|pasta|spaghetti|penne|rigatoni|fusilli|macaroni|noodle|ramen|orzo|oat|oats|oatmeal|quinoa|couscous|farro|barley|flour|sugar|brown sugar|powdered sugar|sweetener|stevia|baking powder|baking soda|yeast|cornstarch|breadcrumb|panko|bean|beans|chickpea|garbanzo|lentil|canned|tomato paste|diced tomato|crushed tomato|cereal|granola|honey|maple syrup|agave|molasses|spice|seasoning|salt|black pepper|cumin|paprika|oregano|thyme|cinnamon|nutmeg|turmeric|curry|chili powder|garlic powder|onion powder|italian seasoning|vanilla|cocoa|coconut milk|protein powder|chia|flax|hemp)\b/.test(
      text,
    )
  ) {
    return 'Dry Goods & Staples'
  }

  return 'Other'
}

export interface NeedSourceProvenance {
  entryId: string | null
  mealTitle: string
  planDate: string | null
  mealSlot: string | null
  quantity: number
  unit: string | null
  customItemId?: string | null
}

export interface AggregatedMealPlanNeed {
  needKey: string
  name: string
  canonicalKey: string
  quantity: number
  unit: string | null
  aisle: GroceryAisle
  isStaple: boolean
  isOptional: boolean
  productId: string | null
  preferredStoreId: string | null
  estimatedPriceCents: number | null
  sources: NeedSourceProvenance[]
  customItemIds: string[]
}

export interface MealPlanNeedInput {
  name: string
  canonicalKey?: string | null
  quantity?: number | null
  unit?: string | null
  category?: string | null
  productCategory?: string | null
  isStaple?: boolean
  isOptional?: boolean
  productId?: string | null
  preferredStoreId?: string | null
  estimatedPriceCents?: number | null
  entryId?: string | null
  mealTitle: string
  planDate?: string | null
  mealSlot?: string | null
  customItemId?: string | null
}

type UnitFamily = 'mass' | 'volume' | string

function getUnitFamily(normUnit: string | null): UnitFamily {
  if (!normUnit) return 'unitless'
  if (normUnit in MASS_TO_GRAMS) return 'mass'
  if (normUnit in VOLUME_TO_ML) return 'volume'
  if (normUnit === 'each' || normUnit === 'whole') return 'count'
  return `unit:${normUnit}`
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function resolveMassTotal(
  entries: Array<{ quantity: number; normUnit: string }>,
): { quantity: number; unit: string } {
  let totalGrams = 0
  let hasImperial = false
  let hasOz = false
  let hasMetric = false

  for (const e of entries) {
    const factor = MASS_TO_GRAMS[e.normUnit] ?? 1
    totalGrams += e.quantity * factor
    if (e.normUnit === 'lb') hasImperial = true
    else if (e.normUnit === 'oz') {
      hasImperial = true
      hasOz = true
    } else if (e.normUnit === 'g' || e.normUnit === 'kg') {
      hasMetric = true
    }
  }

  if (hasMetric && !hasImperial) {
    if (totalGrams >= 1000) {
      return { quantity: round2(totalGrams / 1000), unit: 'kg' }
    }
    return { quantity: round2(totalGrams), unit: 'g' }
  }

  if (totalGrams >= MASS_TO_GRAMS.lb!) {
    return { quantity: round2(totalGrams / MASS_TO_GRAMS.lb!), unit: 'lb' }
  }
  if (hasOz || !hasMetric) {
    return { quantity: round2(totalGrams / MASS_TO_GRAMS.oz!), unit: 'oz' }
  }
  return { quantity: round2(totalGrams), unit: 'g' }
}

function resolveVolumeTotal(
  entries: Array<{ quantity: number; normUnit: string }>,
): { quantity: number; unit: string } {
  let totalMl = 0
  let hasMetric = false
  let hasCulinary = false
  const distinctUnits = new Set<string>()

  for (const e of entries) {
    const factor = VOLUME_TO_ML[e.normUnit] ?? 1
    totalMl += e.quantity * factor
    distinctUnits.add(e.normUnit)
    if (e.normUnit === 'ml' || e.normUnit === 'l') hasMetric = true
    else hasCulinary = true
  }

  if (hasMetric && !hasCulinary) {
    if (totalMl >= 1000) {
      return { quantity: round2(totalMl / 1000), unit: 'l' }
    }
    return { quantity: round2(totalMl), unit: 'ml' }
  }

  if (distinctUnits.size === 1) {
    const onlyUnit = Array.from(distinctUnits)[0]!
    const factor = VOLUME_TO_ML[onlyUnit] ?? 1
    // Only keep single unit if it stays natural, or promote tsp -> tbsp / tbsp -> cup when big
    if (onlyUnit === 'tsp' && totalMl >= VOLUME_TO_ML.tbsp! * 2) {
      return { quantity: round2(totalMl / VOLUME_TO_ML.tbsp!), unit: 'tbsp' }
    }
    if (onlyUnit === 'tbsp' && totalMl >= VOLUME_TO_ML.cup! * 0.25) {
      return { quantity: round2(totalMl / VOLUME_TO_ML.cup!), unit: 'cup' }
    }
    return { quantity: round2(totalMl / factor), unit: onlyUnit }
  }

  if (totalMl >= VOLUME_TO_ML.gallon! && distinctUnits.has('gallon')) {
    return { quantity: round2(totalMl / VOLUME_TO_ML.gallon!), unit: 'gallon' }
  }
  if (totalMl >= VOLUME_TO_ML.quart! && (distinctUnits.has('quart') || distinctUnits.has('gallon'))) {
    return { quantity: round2(totalMl / VOLUME_TO_ML.quart!), unit: 'quart' }
  }
  if (totalMl >= VOLUME_TO_ML.cup! * 0.25) {
    return { quantity: round2(totalMl / VOLUME_TO_ML.cup!), unit: 'cup' }
  }
  if (totalMl >= VOLUME_TO_ML.tbsp!) {
    return { quantity: round2(totalMl / VOLUME_TO_ML.tbsp!), unit: 'tbsp' }
  }
  return { quantity: round2(totalMl / VOLUME_TO_ML.tsp!), unit: 'tsp' }
}

const COOKING_UNITS = new Set([
  'g',
  'kg',
  'ml',
  'l',
  'tbsp',
  'tsp',
  'cup',
  'fl_oz',
  'pint',
  'quart',
  'gallon',
  'pinch',
  'dash',
  'clove',
  'sprig',
  'slice',
  'stalk',
  'strip',
  'scoop',
])

export function isCookingMeasurementUnit(
  unit: string | null | undefined,
  quantity?: number | null,
): boolean {
  const norm = normalizeUnit(unit)
  if (!norm) return false
  if (COOKING_UNITS.has(norm)) return true
  if (norm === 'oz' && (typeof quantity !== 'number' || quantity < 8)) return true
  return false
}

interface Bucket {
  baseKey: string
  unitFamily: UnitFamily
  name: string
  canonicalKey: string
  productId: string | null
  preferredStoreId: string | null
  estimatedPriceCents: number | null
  categoryHint: string | null
  isStaple: boolean
  allOptional: boolean
  sources: NeedSourceProvenance[]
  customItemIds: string[]
  rawQuantities: Array<{ quantity: number; normUnit: string | null }>
}

/**
 * Deterministically aggregates recipe ingredients and custom meal-plan items into
 * normalized weekly grocery needs with compatible unit conversions and meal provenance.
 */
export function aggregateMealPlanNeeds(
  inputs: readonly MealPlanNeedInput[],
): AggregatedMealPlanNeed[] {
  const buckets = new Map<string, Bucket>()
  const familiesByBaseKey = new Map<string, Set<UnitFamily>>()

  for (const item of inputs) {
    const cleanName = item.name.trim()
    if (!cleanName) continue

    const canonicalKey =
      item.canonicalKey?.trim().toLowerCase() ||
      normalizeCanonicalIngredientKey(cleanName) ||
      cleanName.toLowerCase()

    const qty =
      typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity > 0
        ? item.quantity
        : 1
    const normUnit = normalizeUnit(item.unit)
    const unitFamily = getUnitFamily(normUnit)
    const productId = item.productId?.trim() || null
    const baseKey = productId ? `product:${productId}` : `key:${canonicalKey}`
    const bucketId = `${baseKey}::${unitFamily}`

    const familySet = familiesByBaseKey.get(baseKey) ?? new Set<UnitFamily>()
    familySet.add(unitFamily)
    familiesByBaseKey.set(baseKey, familySet)

    let bucket = buckets.get(bucketId)
    if (!bucket) {
      bucket = {
        baseKey,
        unitFamily,
        name: cleanName,
        canonicalKey,
        productId,
        preferredStoreId: item.preferredStoreId ?? null,
        estimatedPriceCents:
          typeof item.estimatedPriceCents === 'number' &&
          Number.isFinite(item.estimatedPriceCents) &&
          item.estimatedPriceCents > 0
            ? Math.round(item.estimatedPriceCents)
            : null,
        categoryHint: item.category ?? item.productCategory ?? null,
        isStaple: Boolean(item.isStaple) || isStapleIngredientKey(canonicalKey),
        allOptional: Boolean(item.isOptional),
        sources: [],
        customItemIds: [],
        rawQuantities: [],
      }
      buckets.set(bucketId, bucket)
    } else {
      if (!bucket.preferredStoreId && item.preferredStoreId) {
        bucket.preferredStoreId = item.preferredStoreId
      }
      if (
        bucket.estimatedPriceCents === null &&
        typeof item.estimatedPriceCents === 'number' &&
        Number.isFinite(item.estimatedPriceCents) &&
        item.estimatedPriceCents > 0
      ) {
        bucket.estimatedPriceCents = Math.round(item.estimatedPriceCents)
      }
      if (!bucket.categoryHint && (item.category || item.productCategory)) {
        bucket.categoryHint = item.category ?? item.productCategory ?? null
      }
      if (item.isStaple) {
        bucket.isStaple = true
      }
      if (!item.isOptional) {
        bucket.allOptional = false
      }
    }

    bucket.sources.push({
      entryId: item.entryId ?? null,
      mealTitle: item.mealTitle,
      planDate: item.planDate ?? null,
      mealSlot: item.mealSlot ?? null,
      quantity: round2(qty),
      unit: normUnit,
      ...(item.customItemId ? { customItemId: item.customItemId } : {}),
    })

    if (item.customItemId) {
      bucket.customItemIds.push(item.customItemId)
    }

    bucket.rawQuantities.push({ quantity: qty, normUnit })
  }

  const results: AggregatedMealPlanNeed[] = []

  for (const bucket of buckets.values()) {
    // Keep needKey invariant even when additional unit families are added later
    const needKey = `${bucket.baseKey}:${bucket.unitFamily}`

    let quantity = 0
    let unit: string | null = null

    if (bucket.unitFamily === 'mass') {
      const converted = resolveMassTotal(
        bucket.rawQuantities.map((q) => ({ quantity: q.quantity, normUnit: q.normUnit ?? 'g' })),
      )
      quantity = converted.quantity
      unit = converted.unit
    } else if (bucket.unitFamily === 'volume') {
      const converted = resolveVolumeTotal(
        bucket.rawQuantities.map((q) => ({ quantity: q.quantity, normUnit: q.normUnit ?? 'ml' })),
      )
      quantity = converted.quantity
      unit = converted.unit
    } else {
      for (const q of bucket.rawQuantities) {
        quantity += q.quantity
        if (!unit && q.normUnit) unit = q.normUnit
      }
      quantity = round2(quantity)
    }

    const aisle = classifyGroceryAisle(bucket.name, bucket.categoryHint)

    results.push({
      needKey,
      name: bucket.name,
      canonicalKey: bucket.canonicalKey,
      quantity,
      unit,
      aisle,
      isStaple: bucket.isStaple,
      isOptional: bucket.allOptional,
      productId: bucket.productId,
      preferredStoreId: bucket.preferredStoreId,
      estimatedPriceCents: bucket.estimatedPriceCents,
      sources: bucket.sources,
      customItemIds: bucket.customItemIds,
    })
  }

  results.sort((a, b) => {
    const aisleDiff = (AISLE_ORDER.get(a.aisle) ?? 999) - (AISLE_ORDER.get(b.aisle) ?? 999)
    if (aisleDiff !== 0) return aisleDiff
    return a.name.localeCompare(b.name)
  })

  return results
}

export interface PantryStockEntryLike {
  id: string
  productId?: string | null
  canonicalKey?: string | null
  name: string
  quantityText?: string | null
  percentRemaining: number
}

export interface PantryStockIndex {
  byProductId: Map<string, PantryStockEntryLike>
  byCanonicalKey: Map<string, PantryStockEntryLike>
}

export function buildPantryStockIndex(
  items: readonly PantryStockEntryLike[],
): PantryStockIndex {
  const byProductId = new Map<string, PantryStockEntryLike>()
  const byCanonicalKey = new Map<string, PantryStockEntryLike>()

  for (const item of items) {
    if (item.percentRemaining <= 0) continue
    if (item.productId) {
      const prev = byProductId.get(item.productId)
      if (!prev || item.percentRemaining > prev.percentRemaining) {
        byProductId.set(item.productId, item)
      }
    }
    const key =
      item.canonicalKey?.trim().toLowerCase() ||
      normalizeCanonicalIngredientKey(item.name) ||
      item.name.trim().toLowerCase()
    if (key) {
      const prev = byCanonicalKey.get(key)
      if (!prev || item.percentRemaining > prev.percentRemaining) {
        byCanonicalKey.set(key, item)
      }
    }
  }

  return { byProductId, byCanonicalKey }
}

export function matchPantryItemForNeed(
  need: { productId?: string | null; canonicalKey?: string | null; name: string },
  index: PantryStockIndex,
): PantryStockEntryLike | null {
  if (need.productId) {
    const prodHit = index.byProductId.get(need.productId)
    if (prodHit) return prodHit
  }
  const key =
    need.canonicalKey?.trim().toLowerCase() ||
    normalizeCanonicalIngredientKey(need.name) ||
    need.name.trim().toLowerCase()
  if (key) {
    const keyHit = index.byCanonicalKey.get(key)
    if (keyHit) return keyHit
  }
  return null
}

/**
 * Resolves the effective status of a weekly meal-plan need:
 * - Any explicit user override in `meal_plan_need_states` always wins.
 * - Otherwise, when Digital Pantry is enabled and the item is currently in stock (`percentRemaining > 0`),
 *   defaults to `'have_it'` so it is automatically skipped when syncing to grocery lists.
 * - Otherwise defaults to `'needed'`.
 */
export function resolveEffectiveNeedStatus<T extends 'needed' | 'have_it' | 'skipped'>(
  explicitStatus: T | '' | null | undefined,
  inPantry: boolean,
  pantryEnabled: boolean,
): T {
  const normalized = typeof explicitStatus === 'string' ? explicitStatus.trim() : ''
  if (normalized === 'needed' || normalized === 'have_it' || normalized === 'skipped') {
    return normalized as T
  }
  if (pantryEnabled && inPantry) return 'have_it' as T
  return 'needed' as T
}

export function inferPantryLocationFromAisle(
  aisle: string | null | undefined,
  name?: string | null,
): 'fridge' | 'freezer' | 'pantry' | 'counter' {
  const normAisle = (aisle ?? '').trim().toLowerCase()
  const normName = (name ?? '').trim().toLowerCase()
  if (normAisle.includes('frozen') || /\bfrozen\b|\bice cream\b/.test(normName)) {
    return 'freezer'
  }
  if (
    normAisle.includes('produce') ||
    normAisle.includes('meat') ||
    normAisle.includes('seafood') ||
    normAisle.includes('dairy') ||
    normAisle.includes('egg')
  ) {
    return 'fridge'
  }
  return 'pantry'
}
