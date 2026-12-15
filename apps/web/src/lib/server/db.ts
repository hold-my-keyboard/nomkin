import {
  createDb,
  createMeiliClient,
  ensureMeiliIndexes,
  MEILI_INDEXES,
  type DishFamilySearchDocument,
  type MealPlanDb,
  type ProductSearchDocument,
  type RecipeSearchDocument,
  type dishFamilies,
  type products,
  type recipes,
} from '@meal-plan/db'

type DbHandle = ReturnType<typeof createDb>
type MeiliClient = ReturnType<typeof createMeiliClient>
type ProductRow = typeof products.$inferSelect
type RecipeRow = typeof recipes.$inferSelect
type DishFamilyRow = typeof dishFamilies.$inferSelect

let dbHandle: DbHandle | null = null
let meiliClient: MeiliClient | null = null
let meiliIndexesInitialized = false

export function getDbHandle(): DbHandle {
  if (!dbHandle) {
    dbHandle = createDb()
  }
  return dbHandle
}

export function getDb(): MealPlanDb {
  return getDbHandle().db
}

export function getMeili(): MeiliClient {
  if (!meiliClient) {
    meiliClient = createMeiliClient()
  }
  return meiliClient
}

export async function ensureMeiliReady(): Promise<boolean> {
  try {
    const client = getMeili()
    if (!meiliIndexesInitialized) {
      await ensureMeiliIndexes(client)
      meiliIndexesInitialized = true
    }
    return true
  } catch {
    return false
  }
}

export function toProductSearchDoc(product: ProductRow, stores: string[] = []): ProductSearchDocument {
  return {
    id: product.id,
    externalId: product.externalId ?? null,
    source: product.source,
    householdId: product.householdId ?? null,
    productKind: product.productKind ?? 'packaged_sku',
    canonicalKey: product.canonicalKey ?? null,
    name: product.name,
    brand: product.brand ?? null,
    category: product.category ?? null,
    upc: product.upc ?? null,
    imageUrl: product.imageUrl ?? null,
    ingredientsText: product.ingredientsText ?? null,
    servingSizeText: product.servingSizeText,
    calories: Number(product.calories ?? 0),
    proteinG: Number(product.proteinG ?? 0),
    carbsG: Number(product.carbsG ?? 0),
    fatG: Number(product.fatG ?? 0),
    fiberG: Number(product.fiberG ?? 0),
    addedSugarG: Number(product.addedSugarG ?? 0),
    sodiumMg: Number(product.sodiumMg ?? 0),
    novaGroup: product.novaGroup ?? null,
    ingredientFlags: Array.isArray(product.ingredientFlags) ? product.ingredientFlags : [],
    allergens: Array.isArray(product.allergens) ? product.allergens : [],
    stores,
    verified: Boolean(product.verified),
  }
}

/**
 * Syncs ONLY `status === 'active'` products to Meilisearch; any non-active products
 * in `entries` are automatically pruned from the search index.
 */
export async function syncProductsToMeili(
  entries: Array<{ product: ProductRow; stores?: string[] }>,
): Promise<boolean> {
  if (!entries.length) return true
  try {
    const ready = await ensureMeiliReady()
    if (!ready) return false
    const client = getMeili()
    const activeDocs: ProductSearchDocument[] = []
    const inactiveIds: string[] = []

    for (const e of entries) {
      if ((e.product.status ?? 'active') === 'active') {
        activeDocs.push(toProductSearchDoc(e.product, e.stores ?? []))
      } else {
        inactiveIds.push(e.product.id)
      }
    }

    if (activeDocs.length > 0) {
      await client.index(MEILI_INDEXES.products).addDocuments(activeDocs, { primaryKey: 'id' })
    }
    if (inactiveIds.length > 0) {
      await client.index(MEILI_INDEXES.products).deleteDocuments(inactiveIds)
    }
    return true
  } catch {
    return false
  }
}

export async function pruneProductsFromMeili(productIds: string[]): Promise<void> {
  if (!productIds.length) return
  try {
    const client = getMeili()
    await client.index(MEILI_INDEXES.products).deleteDocuments(productIds)
  } catch {
    // Non-fatal when Meilisearch is offline
  }
}

export async function deleteProductFromMeili(productId: string): Promise<void> {
  try {
    const client = getMeili()
    await client.index(MEILI_INDEXES.products).deleteDocument(productId)
  } catch {
    // Non-fatal when Meilisearch is offline
  }
}

export interface SyncRecipeMeiliMeta {
  dishFamilyName?: string | null
  dishFamilyPath?: string | null
  /** For global recipes, caller MUST only pass global cookbook IDs (never private household cookbook IDs). */
  cookbookIds?: string[]
  ingredientNames?: string[]
}

export function toRecipeSearchDoc(recipe: RecipeRow, meta?: SyncRecipeMeiliMeta): RecipeSearchDocument {
  const isGlobal = recipe.scope === 'global' || recipe.householdId === null
  const prep = recipe.prepMinutes ?? null
  const cook = recipe.cookMinutes ?? null
  const totalMinutes = prep !== null || cook !== null ? (prep ?? 0) + (cook ?? 0) : null
  const cal = Number(recipe.caloriesPerServing ?? 0)
  const prot = Number(recipe.proteinPerServingG ?? 0)
  const proteinPer100Kcal = cal > 0 ? Math.round((prot / cal) * 1000) / 10 : 0

  return {
    id: recipe.id,
    scope: isGlobal ? 'global' : 'household',
    // Multi-tenant rule: Global docs MUST NEVER leak private household fields or private local cost/bindings
    householdId: isGlobal ? null : recipe.householdId,
    title: recipe.title,
    slug: recipe.slug ?? null,
    summary: recipe.summary ?? null,
    dishFamilyId: recipe.dishFamilyId ?? null,
    dishFamilyName: meta?.dishFamilyName ?? null,
    dishFamilyPath: meta?.dishFamilyPath ?? null,
    canonicalRecipeId: recipe.canonicalRecipeId ?? null,
    cookbookIds: meta?.cookbookIds ?? [],
    originType: recipe.originType ?? 'original',
    sourceName: recipe.sourceName ?? null,
    ingredientFingerprint: recipe.ingredientFingerprint ?? null,
    anchorFingerprint: recipe.anchorFingerprint ?? null,
    ingredientCoreKeys: Array.isArray(recipe.ingredientCoreKeys) ? recipe.ingredientCoreKeys : [],
    ingredients:
      meta?.ingredientNames ??
      (Array.isArray(recipe.ingredientsJson) ? recipe.ingredientsJson.map((i) => i.name) : []),
    tags: Array.isArray(recipe.tags) ? recipe.tags : [],
    allergens: Array.isArray(recipe.allergens) ? recipe.allergens : [],
    effortLevel: recipe.effortLevel,
    equipmentTags: Array.isArray(recipe.equipmentTags) ? recipe.equipmentTags : [],
    kidFriendlyScore: recipe.kidFriendlyScore ?? null,
    prepMinutes: prep,
    cookMinutes: cook,
    totalMinutes,
    caloriesPerServing: cal,
    proteinPerServingG: prot,
    proteinPer100Kcal,
    fiberPerServingG: Number(recipe.fiberPerServingG ?? 0),
    estimatedCostPerServingCents: isGlobal ? null : (recipe.estimatedCostPerServingCents ?? null),
    wikiExcerpt: recipe.wikiMarkdown ? recipe.wikiMarkdown.slice(0, 600) : null,
    archived: Boolean(recipe.archivedAt),
    updatedAtTs: recipe.updatedAt ? new Date(recipe.updatedAt).getTime() : Date.now(),
  }
}

export async function syncRecipeToMeili(
  recipe: RecipeRow,
  meta?: SyncRecipeMeiliMeta,
): Promise<boolean> {
  if (recipe.archivedAt) {
    await deleteRecipeFromMeili(recipe.id)
    return true
  }
  try {
    const ready = await ensureMeiliReady()
    if (!ready) return false
    const client = getMeili()
    await client
      .index(MEILI_INDEXES.recipes)
      .addDocuments([toRecipeSearchDoc(recipe, meta)], { primaryKey: 'id' })
    return true
  } catch {
    return false
  }
}

export async function deleteRecipeFromMeili(recipeId: string): Promise<void> {
  try {
    const client = getMeili()
    await client.index(MEILI_INDEXES.recipes).deleteDocument(recipeId)
  } catch {
    // Non-fatal when Meilisearch is offline
  }
}

export async function syncDishFamilyToMeili(
  family: DishFamilyRow,
  recipeCount = 0,
): Promise<boolean> {
  try {
    const ready = await ensureMeiliReady()
    if (!ready) return false
    const client = getMeili()
    const doc: DishFamilySearchDocument = {
      id: family.id,
      parentId: family.parentId ?? null,
      nodeKind: family.nodeKind,
      slug: family.slug,
      path: family.path,
      depth: family.depth,
      name: family.name,
      aliases: Array.isArray(family.aliases) ? family.aliases : [],
      description: family.description ?? null,
      sortOrder: family.sortOrder,
      recipeCount,
    }
    await client.index(MEILI_INDEXES.dishFamilies).addDocuments([doc], { primaryKey: 'id' })
    return true
  } catch {
    return false
  }
}

export async function deleteDishFamilyFromMeili(familyId: string): Promise<void> {
  try {
    const client = getMeili()
    await client.index(MEILI_INDEXES.dishFamilies).deleteDocument(familyId)
  } catch {
    // Non-fatal when Meilisearch is offline
  }
}
