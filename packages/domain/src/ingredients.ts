export type IngredientFlag =
  | 'high_added_sugar'
  | 'seed_oils'
  | 'artificial_sweeteners'
  | 'artificial_dyes'
  | 'hydrogenated_oils'
  | 'high_sodium'
  | 'ultra_processed_markers'
  | 'high_protein'
  | 'high_fiber'

export interface IngredientAnalysis {
  flags: IngredientFlag[]
  estimatedNovaGroup: 1 | 2 | 3 | 4
  matchedTerms: string[]
}

const SEED_OIL_RE = /\b(soybean oil|canola oil|corn oil|cottonseed oil|sunflower oil|safflower oil|vegetable oil|rapeseed oil)\b/gi
const HYDROGENATED_RE = /\b(partially hydrogenated|hydrogenated .*? oil)\b/gi
const SWEETENER_RE = /\b(sucralose|aspartame|acesulfame potassium|acesulfame k|saccharin|neotame)\b/gi
const DYE_RE = /\b(red 40|yellow 5|yellow 6|blue 1|blue 2|caramel color)\b/gi
const UPF_RE = /\b(high fructose corn syrup|corn syrup solids|maltodextrin|mono- and diglycerides|sodium stearoyl lactylate|carrageenan|dipotassium phosphate|polysorbate)\b/gi

export function analyzeIngredients(params: {
  ingredientsText?: string | null
  calories?: number
  proteinG?: number
  fiberG?: number
  addedSugarG?: number
  sodiumMg?: number
}): IngredientAnalysis {
  const text = params.ingredientsText ?? ''
  const flags = new Set<IngredientFlag>()
  const matchedTerms = new Set<string>()

  const collect = (re: RegExp, flag: IngredientFlag) => {
    const matches = text.match(re)
    if (matches?.length) {
      flags.add(flag)
      for (const m of matches) matchedTerms.add(m.toLowerCase())
    }
  }

  collect(SEED_OIL_RE, 'seed_oils')
  collect(HYDROGENATED_RE, 'hydrogenated_oils')
  collect(SWEETENER_RE, 'artificial_sweeteners')
  collect(DYE_RE, 'artificial_dyes')
  collect(UPF_RE, 'ultra_processed_markers')

  if ((params.addedSugarG ?? 0) >= 8) flags.add('high_added_sugar')
  if ((params.sodiumMg ?? 0) >= 600) flags.add('high_sodium')
  if ((params.calories ?? 0) > 0 && ((params.proteinG ?? 0) / (params.calories ?? 1)) * 100 >= 10) {
    flags.add('high_protein')
  }
  if ((params.fiberG ?? 0) >= 5) flags.add('high_fiber')

  let estimatedNovaGroup: 1 | 2 | 3 | 4 = 1
  if (flags.has('ultra_processed_markers') || flags.has('hydrogenated_oils') || flags.has('artificial_dyes') || flags.has('artificial_sweeteners')) {
    estimatedNovaGroup = 4
  } else if (text.split(',').length >= 5 || flags.has('seed_oils')) {
    estimatedNovaGroup = 3
  } else if (text.split(',').length >= 2) {
    estimatedNovaGroup = 2
  }

  return {
    flags: [...flags],
    estimatedNovaGroup,
    matchedTerms: [...matchedTerms],
  }
}
