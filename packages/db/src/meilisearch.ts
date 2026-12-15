import { Meilisearch } from 'meilisearch'
import type { DishFamilyNodeKind, ProductKind, RecipeOriginType, RecipeScope } from './schema'

export const MEILI_INDEXES = {
  products: 'products',
  recipes: 'recipes',
  dishFamilies: 'dish_families',
  nutritionKb: 'nutrition_kb',
} as const

export interface ProductSearchDocument {
  id: string
  externalId: string | null
  source: string
  householdId: string | null
  productKind: ProductKind
  canonicalKey: string | null
  name: string
  brand: string | null
  category: string | null
  upc: string | null
  imageUrl: string | null
  ingredientsText: string | null
  servingSizeText: string
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  addedSugarG: number
  sodiumMg: number
  novaGroup: number | null
  ingredientFlags: string[]
  allergens: string[]
  stores: string[]
  verified: boolean
}

/**
 * Multi-tenant rule (Section 2.5):
 * Global recipe docs (`scope === 'global'`) MUST NEVER carry any household's private
 * `boundProductIds` or private household `cookbookIds` (`cookbookIds` contains ONLY
 * global cookbook IDs on global docs).
 */
export interface RecipeSearchDocument {
  id: string
  scope: RecipeScope
  householdId: string | null
  title: string
  slug: string | null
  summary: string | null
  dishFamilyId: string | null
  dishFamilyName: string | null
  dishFamilyPath: string | null
  canonicalRecipeId: string | null
  cookbookIds: string[]
  originType: RecipeOriginType
  sourceName: string | null
  ingredientFingerprint: string | null
  anchorFingerprint: string | null
  ingredientCoreKeys: string[]
  ingredients: string[]
  tags: string[]
  allergens: string[]
  effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
  equipmentTags: string[]
  kidFriendlyScore: number | null
  prepMinutes: number | null
  cookMinutes: number | null
  totalMinutes: number | null
  caloriesPerServing: number
  proteinPerServingG: number
  proteinPer100Kcal: number
  fiberPerServingG: number
  estimatedCostPerServingCents: number | null
  wikiExcerpt: string | null
  archived: boolean
  updatedAtTs: number
}

export interface DishFamilySearchDocument {
  id: string
  parentId: string | null
  nodeKind: DishFamilyNodeKind
  slug: string
  path: string
  depth: number
  name: string
  aliases: string[]
  description: string | null
  sortOrder: number
  recipeCount: number
}

export const RECIPE_SEARCH_SYNONYMS: Record<string, string[]> = {
  mayo: ['mayonnaise'],
  mayonnaise: ['mayo'],
  tuna: ['tuna fish', 'canned tuna', 'albacore'],
  'tuna fish': ['tuna'],
  sandwich: ['sando', 'sub', 'melt', 'panini'],
  wrap: ['burrito', 'tortilla', 'roll-up'],
  chicken: ['poultry'],
  'air fryer': ['airfryer', 'air-fryer'],
  'instant pot': ['pressure cooker', 'instapot'],
  'slow cooker': ['crockpot', 'crock pot'],
  'sheet pan': ['sheetpan', 'one pan', 'baked'],
  'high protein': ['protein packed', 'lean'],
  'low carb': ['keto', 'keto friendly'],
  scallions: ['green onions', 'spring onions'],
  'green onions': ['scallions'],
  cilantro: ['coriander'],
  chickpeas: ['garbanzo beans'],
  'garbanzo beans': ['chickpeas'],
  yogurt: ['greek yogurt'],
  oats: ['oatmeal', 'overnight oats'],
}

export function createMeiliClient(params?: { host?: string; apiKey?: string }): Meilisearch {
  return new Meilisearch({
    host: params?.host ?? process.env.MEILISEARCH_URL ?? 'http://localhost:7700',
    apiKey: params?.apiKey ?? process.env.MEILISEARCH_MASTER_KEY ?? 'mealplan-meili-dev-key',
  })
}

export async function ensureMeiliIndexes(client: Meilisearch): Promise<void> {
  await Promise.all([
    client.createIndex(MEILI_INDEXES.products, { primaryKey: 'id' }).catch(() => {}),
    client.createIndex(MEILI_INDEXES.recipes, { primaryKey: 'id' }).catch(() => {}),
    client.createIndex(MEILI_INDEXES.dishFamilies, { primaryKey: 'id' }).catch(() => {}),
    client.createIndex(MEILI_INDEXES.nutritionKb, { primaryKey: 'id' }).catch(() => {}),
  ])

  const productsIndex = client.index(MEILI_INDEXES.products)
  const recipesIndex = client.index(MEILI_INDEXES.recipes)
  const dishFamiliesIndex = client.index(MEILI_INDEXES.dishFamilies)
  const kbIndex = client.index(MEILI_INDEXES.nutritionKb)

  await Promise.all([
    productsIndex.updateSettings({
      searchableAttributes: ['name', 'brand', 'canonicalKey', 'upc', 'category', 'ingredientsText'],
      filterableAttributes: [
        'householdId',
        'productKind',
        'canonicalKey',
        'source',
        'category',
        'novaGroup',
        'ingredientFlags',
        'allergens',
        'stores',
        'verified',
        'calories',
        'proteinG',
        'addedSugarG',
      ],
      sortableAttributes: ['calories', 'proteinG', 'fiberG', 'addedSugarG', 'sodiumMg'],
      rankingRules: ['words', 'typo', 'proximity', 'attribute', 'sort', 'exactness'],
    }),
    recipesIndex.updateSettings({
      searchableAttributes: [
        'title',
        'dishFamilyName',
        'ingredientCoreKeys',
        'ingredients',
        'tags',
        'summary',
        'equipmentTags',
        'wikiExcerpt',
        'sourceName',
      ],
      filterableAttributes: [
        'scope',
        'householdId',
        'dishFamilyId',
        'dishFamilyPath',
        'canonicalRecipeId',
        'cookbookIds',
        'originType',
        'ingredientFingerprint',
        'anchorFingerprint',
        'ingredientCoreKeys',
        'tags',
        'allergens',
        'effortLevel',
        'equipmentTags',
        'kidFriendlyScore',
        'caloriesPerServing',
        'proteinPerServingG',
        'fiberPerServingG',
        'totalMinutes',
        'archived',
      ],
      sortableAttributes: [
        'totalMinutes',
        'prepMinutes',
        'caloriesPerServing',
        'proteinPerServingG',
        'proteinPer100Kcal',
        'fiberPerServingG',
        'kidFriendlyScore',
        'updatedAtTs',
      ],
      typoTolerance: {
        enabled: true,
        disableOnAttributes: ['ingredientFingerprint', 'anchorFingerprint'],
      },
      synonyms: RECIPE_SEARCH_SYNONYMS,
      rankingRules: ['words', 'typo', 'proximity', 'attribute', 'sort', 'exactness'],
    }),
    dishFamiliesIndex.updateSettings({
      searchableAttributes: ['name', 'aliases', 'description', 'path'],
      filterableAttributes: ['parentId', 'nodeKind', 'depth', 'slug'],
      sortableAttributes: ['sortOrder', 'recipeCount', 'depth'],
    }),
    kbIndex.updateSettings({
      searchableAttributes: ['title', 'topic', 'summary', 'bodyMarkdown', 'tags'],
      filterableAttributes: ['topic', 'tags'],
    }),
  ])
}
