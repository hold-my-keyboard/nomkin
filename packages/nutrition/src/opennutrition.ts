import { analyzeIngredients } from '@meal-plan/domain'

export interface NormalizedProductRecord {
  externalId: string
  source: 'opennutrition' | 'usda' | 'openfoodfacts'
  name: string
  brand: string | null
  category: string | null
  upc: string | null
  imageUrl: string | null
  servingSizeText: string
  servingWeightGrams: number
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
  micronutrients: Record<string, number>
  ingredientsText: string | null
  ingredientFlags: string[]
  novaGroup: number | null
  allergens: string[]
  verified: boolean
}

function num(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : fallback
}

function parseJsonSafe<T>(raw: string | undefined): T | null {
  if (!raw || raw === '\\N' || raw === 'null') return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/**
 * Parses a single TSV row from the OpenNutrition Foods ODbL dataset (`opennutrition.app/download`)
 * into a strongly typed Product Card record ready for Postgres + Meilisearch bulk ingestion.
 */
export function parseOpenNutritionTsvRow(
  headers: readonly string[],
  rowLine: string,
): NormalizedProductRecord | null {
  const cols = rowLine.split('\t')
  if (cols.length < 3) return null
  const map: Record<string, string> = {}
  for (let i = 0; i < headers.length; i++) {
    map[headers[i]!] = cols[i] ?? ''
  }

  const id = map.id?.trim()
  const name = map.name?.trim()
  if (!id || !name) return null

  const nutrition = parseJsonSafe<Record<string, unknown>>(map.nutrition_100g) ?? {}
  const serving = parseJsonSafe<{ metric?: { quantity?: number; unit?: string }; common?: { quantity?: number; unit?: string } }>(map.serving)
  const ean = map.ean_13?.trim() || null
  const ingredientsText = map.ingredients?.trim() || null

  const servingWeightGrams = num(serving?.metric?.quantity, 100) || 100
  const scale = servingWeightGrams / 100

  const calories = num(nutrition.calories) * scale
  const proteinG = num(nutrition.protein) * scale
  const carbsG = num(nutrition.carbohydrates) * scale
  const fatG = num(nutrition.total_fat ?? nutrition.fat) * scale
  const fiberG = num(nutrition.dietary_fiber ?? nutrition.fiber) * scale
  const sugarG = num(nutrition.total_sugars ?? nutrition.sugars) * scale
  const addedSugarG = num(nutrition.added_sugars) * scale
  const saturatedFatG = num(nutrition.saturated_fat) * scale
  const sodiumMg = num(nutrition.sodium) * scale
  const cholesterolMg = num(nutrition.cholesterol) * scale

  const micronutrients: Record<string, number> = {}
  for (const [k, key] of [
    ['potassium', 'potassiumMg'],
    ['calcium', 'calciumMg'],
    ['iron', 'ironMg'],
    ['vitamin_d', 'vitaminDMcg'],
    ['vitamin_c', 'vitaminCMg'],
    ['vitamin_b12', 'vitaminB12Mcg'],
    ['magnesium', 'magnesiumMg'],
    ['zinc', 'zincMg'],
  ] as const) {
    const val = num(nutrition[k], -1)
    if (val >= 0) micronutrients[key] = Math.round(val * scale * 100) / 100
  }

  const analysis = analyzeIngredients({
    ingredientsText,
    calories,
    proteinG,
    fiberG,
    addedSugarG,
    sodiumMg,
  })

  const servingSizeText =
    serving?.common?.quantity && serving?.common?.unit
      ? `${serving.common.quantity} ${serving.common.unit} (${servingWeightGrams}g)`
      : `${servingWeightGrams}g`

  const brand = map.brand?.trim() || null
  const category = map.type?.trim() || map.labels?.trim() || null

  return {
    externalId: `opennutrition:${id}`,
    source: 'opennutrition',
    name,
    brand,
    category,
    upc: ean,
    imageUrl: null,
    servingSizeText,
    servingWeightGrams,
    calories: Math.round(calories),
    proteinG: Math.round(proteinG * 10) / 10,
    carbsG: Math.round(carbsG * 10) / 10,
    fatG: Math.round(fatG * 10) / 10,
    fiberG: Math.round(fiberG * 10) / 10,
    sugarG: Math.round(sugarG * 10) / 10,
    addedSugarG: Math.round(addedSugarG * 10) / 10,
    saturatedFatG: Math.round(saturatedFatG * 10) / 10,
    sodiumMg: Math.round(sodiumMg),
    cholesterolMg: Math.round(cholesterolMg),
    micronutrients,
    ingredientsText,
    ingredientFlags: analysis.flags,
    novaGroup: analysis.estimatedNovaGroup,
    allergens: [],
    verified: true,
  }
}
