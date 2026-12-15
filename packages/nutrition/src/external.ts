import { analyzeIngredients } from '@meal-plan/domain'
import type { NormalizedProductRecord } from './opennutrition'

export async function lookupOpenFoodFactsByBarcode(upc: string): Promise<NormalizedProductRecord | null> {
  const clean = upc.replace(/[^0-9]/g, '')
  if (!clean) return null
  const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${clean}.json`, {
    headers: { 'User-Agent': 'MealPlanOS/0.1 (self-hosted family nutrition)' },
    signal: AbortSignal.timeout(10000),
  })
  if (!res.ok) return null
  const json = (await res.json()) as { status?: number; product?: Record<string, unknown> }
  if (json.status !== 1 || !json.product) return null

  const p = json.product
  const nutr = (p.nutriments as Record<string, number> | undefined) ?? {}
  const servingG = Number(p.serving_quantity) || 100
  const calories = Number(nutr['energy-kcal_serving'] ?? ((nutr['energy-kcal_100g'] ?? 0) * servingG) / 100)
  const proteinG = Number(nutr.proteins_serving ?? ((nutr.proteins_100g ?? 0) * servingG) / 100)
  const carbsG = Number(nutr.carbohydrates_serving ?? ((nutr.carbohydrates_100g ?? 0) * servingG) / 100)
  const fatG = Number(nutr.fat_serving ?? ((nutr.fat_100g ?? 0) * servingG) / 100)
  const fiberG = Number(nutr.fiber_serving ?? ((nutr.fiber_100g ?? 0) * servingG) / 100)
  const sugarG = Number(nutr.sugars_serving ?? ((nutr.sugars_100g ?? 0) * servingG) / 100)
  const sodiumMg = Number((nutr.sodium_serving ?? ((nutr.sodium_100g ?? 0) * servingG) / 100) * 1000)
  const ingredientsText = typeof p.ingredients_text === 'string' ? p.ingredients_text : null

  const analysis = analyzeIngredients({ ingredientsText, calories, proteinG, fiberG, sodiumMg })

  return {
    externalId: `off:${clean}`,
    source: 'openfoodfacts',
    name: String(p.product_name ?? p.generic_name ?? `Product ${clean}`),
    brand: typeof p.brands === 'string' ? p.brands.split(',')[0]!.trim() : null,
    category: typeof p.categories === 'string' ? p.categories.split(',')[0]!.trim() : null,
    upc: clean,
    imageUrl: typeof p.image_front_url === 'string' ? p.image_front_url : null,
    servingSizeText: typeof p.serving_size === 'string' ? p.serving_size : `${servingG}g`,
    servingWeightGrams: servingG,
    calories: Math.round(calories),
    proteinG: Math.round(proteinG * 10) / 10,
    carbsG: Math.round(carbsG * 10) / 10,
    fatG: Math.round(fatG * 10) / 10,
    fiberG: Math.round(fiberG * 10) / 10,
    sugarG: Math.round(sugarG * 10) / 10,
    addedSugarG: 0,
    saturatedFatG: Math.round(Number(nutr['saturated-fat_serving'] ?? 0) * 10) / 10,
    sodiumMg: Math.round(sodiumMg),
    cholesterolMg: 0,
    micronutrients: {},
    ingredientsText,
    ingredientFlags: analysis.flags,
    novaGroup: Number(p.nova_group) || analysis.estimatedNovaGroup,
    allergens: Array.isArray(p.allergens_tags) ? (p.allergens_tags as string[]).map((t) => t.replace(/^en:/, '')) : [],
    verified: true,
  }
}

export type UsdaDataType = 'Foundation' | 'SR Legacy' | 'Survey (FNDDS)' | 'Branded'

export interface UsdaSearchOptions {
  dataTypes?: UsdaDataType[]
}

interface UsdaFoodMeasure {
  disseminationText?: string
  gramWeight?: number
  rank?: number
}

interface UsdaFoodSearchItem {
  fdcId: number
  dataType?: string
  description: string
  brandOwner?: string
  brandName?: string
  foodCategory?: string
  gtinUpc?: string
  servingSize?: number
  servingSizeUnit?: string
  householdServingFullText?: string
  ingredients?: string
  foodMeasures?: UsdaFoodMeasure[]
  foodNutrients?: Array<{
    nutrientName?: string
    unitName?: string
    value?: number
  }>
}

function pickPreferredWholeFoodMeasure(
  measures: UsdaFoodMeasure[] | undefined,
  description: string,
): { label: string; grams: number } | null {
  if (!Array.isArray(measures) || measures.length === 0) return null
  const valid = measures
    .filter(
      (m) =>
        typeof m.gramWeight === 'number' &&
        Number.isFinite(m.gramWeight) &&
        m.gramWeight >= 5 &&
        m.gramWeight <= 400 &&
        typeof m.disseminationText === 'string' &&
        m.disseminationText.trim().length > 0 &&
        !/quantity not specified/i.test(m.disseminationText),
    )
    .map((m) => ({
      text: m.disseminationText!.trim(),
      grams: Math.round(m.gramWeight! * 10) / 10,
      rank: typeof m.rank === 'number' ? m.rank : 99,
    }))
  if (valid.length === 0) return null

  const isEgg = /\beggs?\b/i.test(description)
  const isBread = /\bbread\b/i.test(description)

  const scoreMeasure = (m: { text: string; grams: number; rank: number }): number => {
    const t = m.text.toLowerCase()
    let score = 0
    if (isEgg && /\b1\s+large\b|^large\b/.test(t)) score += 100
    if (isBread && /\b1\s+slice\b|^slice\b/.test(t)) score += 100
    if (/^1\s+(large|medium|slice|piece|can|tbsp|tablespoon|cup|egg|serving|patty|fillet|tortilla|wrap|oz)\b/.test(t)) {
      score += 60
    } else if (/^(large|medium|slice|piece|egg|tbsp|tablespoon|cup)\b/.test(t)) {
      score += 45
    }
    if (/\b(100\s*g|1\s*g|1\s*oz|1\s*lb|1\s*package|1\s*carton|1\s*loaf|1\s*dozen)\b/.test(t)) {
      score -= 40
    }
    score += Math.max(0, 20 - m.rank)
    return score
  }

  valid.sort((a, b) => scoreMeasure(b) - scoreMeasure(a))
  const best = valid[0]
  if (!best || scoreMeasure(best) < 30) return null
  const cleanLabel = /^\d/.test(best.text) ? best.text : `1 ${best.text}`
  return { label: `${cleanLabel} (${Math.round(best.grams)}g)`, grams: best.grams }
}

export async function searchUsdaFoodDataCentral(
  query: string,
  apiKey = process.env.USDA_FDC_API_KEY ?? 'DEMO_KEY',
  pageSize = 8,
  options?: UsdaSearchOptions,
): Promise<NormalizedProductRecord[]> {
  const url = new URL('https://api.nal.usda.gov/fdc/v1/foods/search')
  url.searchParams.set('api_key', apiKey)
  url.searchParams.set('query', query)
  url.searchParams.set('pageSize', String(pageSize))
  if (options?.dataTypes?.length) {
    for (const dt of options.dataTypes) {
      url.searchParams.append('dataType', dt)
    }
  }

  const res = await fetch(url, { signal: AbortSignal.timeout(10000) })
  if (!res.ok) return []
  const json = (await res.json()) as { foods?: UsdaFoodSearchItem[] }

  return (json.foods ?? []).map((f) => {
    const nutrients = f.foodNutrients ?? []
    const getN = (match: string) =>
      nutrients.find((n) => n.nutrientName?.toLowerCase().includes(match))?.value ?? 0

    // Prefer KCAL explicitly so kJ Energy entries never masquerade as kcal!
    const kcalEntry = nutrients.find(
      (n) =>
        n.nutrientName?.toLowerCase().includes('energy') &&
        (n.unitName ?? '').toUpperCase() === 'KCAL',
    )
    const kjEntry = nutrients.find(
      (n) =>
        n.nutrientName?.toLowerCase().includes('energy') &&
        (n.unitName ?? '').toUpperCase() === 'KJ',
    )
    const kcalPer100 =
      kcalEntry?.value ??
      (typeof kjEntry?.value === 'number' ? kjEntry.value / 4.184 : getN('energy'))

    const proteinPer100 = getN('protein')
    const carbsPer100 = getN('carbohydrate')
    const fatPer100 = getN('total lipid')
    const fiberPer100 = getN('fiber')
    const sugarPer100 = getN('sugars, total')
    const addedSugarPer100 = getN('sugars, added')
    const satFatPer100 = getN('fatty acids, total saturated')
    const sodiumPer100 = getN('sodium')
    const cholPer100 = getN('cholesterol')

    // USDA FoodData Central foodNutrients are ALWAYS per 100g.
    // Resolve a trustworthy per-serving weight & scale per-100g nutrients cleanly!
    const isBranded = (f.dataType ?? '').toLowerCase() === 'branded' || Boolean(f.brandName || f.brandOwner)
    const unitLower = (f.servingSizeUnit ?? '').trim().toLowerCase()
    const isValidMassOrVolUnit = unitLower === 'g' || unitLower === 'grm' || unitLower === 'ml' || unitLower === 'mlt'

    let servingWeightGrams = 100
    let servingSizeText = '100g'

    if (isBranded) {
      if (
        typeof f.servingSize === 'number' &&
        Number.isFinite(f.servingSize) &&
        f.servingSize >= 3 &&
        f.servingSize <= 1000 &&
        isValidMassOrVolUnit
      ) {
        servingWeightGrams = Math.round(f.servingSize * 10) / 10
        const household = f.householdServingFullText?.trim()
        const unitDisplay = unitLower.startsWith('ml') ? 'ml' : 'g'
        servingSizeText = household
          ? `${household} (${Math.round(servingWeightGrams)}${unitDisplay})`
          : `${Math.round(servingWeightGrams)}${unitDisplay}`
      }
    } else {
      const preferredMeasure = pickPreferredWholeFoodMeasure(f.foodMeasures, f.description)
      if (preferredMeasure) {
        servingWeightGrams = preferredMeasure.grams
        servingSizeText = preferredMeasure.label
      }
    }

    const scale = servingWeightGrams / 100
    const calories = Math.round(kcalPer100 * scale)
    const proteinG = Math.round(proteinPer100 * scale * 10) / 10
    const carbsG = Math.round(carbsPer100 * scale * 10) / 10
    const fatG = Math.round(fatPer100 * scale * 10) / 10
    const fiberG = Math.round(fiberPer100 * scale * 10) / 10
    const sugarG = Math.round(sugarPer100 * scale * 10) / 10
    const addedSugarG = Math.round(addedSugarPer100 * scale * 10) / 10
    const saturatedFatG = Math.round(satFatPer100 * scale * 10) / 10
    const sodiumMg = Math.round(sodiumPer100 * scale)
    const cholesterolMg = Math.round(cholPer100 * scale)

    const analysis = analyzeIngredients({
      ingredientsText: f.ingredients,
      calories,
      proteinG,
      fiberG,
      addedSugarG,
      sodiumMg,
    })

    return {
      externalId: `usda:${f.fdcId}`,
      source: 'usda',
      name: f.description,
      brand: f.brandName ?? f.brandOwner ?? null,
      category: f.foodCategory ?? null,
      upc: f.gtinUpc ?? null,
      imageUrl: null,
      servingSizeText,
      servingWeightGrams,
      calories,
      proteinG,
      carbsG,
      fatG,
      fiberG,
      sugarG,
      addedSugarG,
      saturatedFatG,
      sodiumMg,
      cholesterolMg,
      micronutrients: {},
      ingredientsText: f.ingredients ?? null,
      ingredientFlags: analysis.flags,
      novaGroup: analysis.estimatedNovaGroup,
      allergens: [],
      verified: true,
    }
  })
}
