import type { RequestHandler } from './$types'
import {
  householdIngredientDefaults,
  householdRecipeBindings,
  localStores,
  productStoreListings,
  recipeIngredients,
} from '@meal-plan/db'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import {
  assertActiveProduct,
  assertAdultOrAdmin,
  assertRecipeReadable,
} from '$lib/server/auth-guards'
import { hydrateRecipesForHousehold } from '$lib/server/cookbook-recipes'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const SingleBindingInputSchema = z.object({
  recipeIngredientId: z.string().uuid(),
  productId: z.string().uuid(),
  preferredStoreId: z.string().uuid().nullable().optional(),
  storeListingId: z.string().uuid().nullable().optional(),
  overrideQuantity: z.number().positive().max(10_000).nullable().optional(),
  overrideUnit: z.string().trim().max(40).nullable().optional(),
  overrideGrams: z.number().positive().max(100_000).nullable().optional(),
  substitutionNote: z.string().max(400).nullable().optional(),
  bindingSource: z
    .enum(['user_selected', 'pantry_auto', 'prior_binding', 'catalog_auto', 'ai_researched'])
    .default('user_selected'),
  confidence: z.number().min(0).max(1).nullable().optional(),
  lockedByUser: z.boolean().default(true),
  updateDefault: z.boolean().optional(),
})

const BulkBindingsSchema = z.object({
  bindings: z.array(SingleBindingInputSchema).min(1).max(200),
  updateDefault: z.boolean().default(false),
})

export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const db = getDb()
    const recipe = await assertRecipeReadable(db, params.id, householdId)
    const [hydrated] = await hydrateRecipesForHousehold(db, [recipe], householdId)

    return apiOk({
      recipeId: recipe.id,
      bindings: hydrated?.bindings ?? [],
      ingredients: hydrated?.ingredients ?? [],
      canonicalMacrosPerServing: hydrated?.canonicalMacrosPerServing ?? null,
      localMacrosPerServing: hydrated?.localMacrosPerServing ?? null,
      bindingCoverage: hydrated?.bindingCoverage ?? null,
      costCoverage: hydrated?.costCoverage ?? null,
      estimatedLocalCostPerServingCents: hydrated?.estimatedLocalCostPerServingCents ?? null,
      outOfPocketToShopCents: hydrated?.outOfPocketToShopCents ?? null,
      pantryCoverage: hydrated?.pantryCoverage ?? null,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/recipes/[id]/bindings')
  }
}

export const PUT: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await assertAdultOrAdmin(locals)
    const body = await parseJsonBody(request, BulkBindingsSchema)
    const db = getDb()

    const recipe = await assertRecipeReadable(db, params.id, householdId)

    const ingRows = await db
      .select()
      .from(recipeIngredients)
      .where(eq(recipeIngredients.recipeId, recipe.id))
    const ingById = new Map(ingRows.map((i) => [i.id, i]))

    // Verify all referenced ingredients belong to this recipe
    for (const b of body.bindings) {
      if (!ingById.has(b.recipeIngredientId)) {
        throw new ApiError(
          400,
          `Ingredient ${b.recipeIngredientId} does not belong to recipe ${recipe.id}`,
          { code: 'INVALID_INGREDIENT' },
        )
      }
    }

    // Verify all products are active & readable by household
    const uniqueProductIds = [...new Set(body.bindings.map((b) => b.productId))]
    for (const pid of uniqueProductIds) {
      await assertActiveProduct(db, pid, householdId)
    }

    // Verify all preferredStoreIds belong to caller's household
    const storeIds = [
      ...new Set(body.bindings.map((b) => b.preferredStoreId).filter((id): id is string => Boolean(id))),
    ]
    if (storeIds.length > 0) {
      const ownedStores = await db
        .select({ id: localStores.id })
        .from(localStores)
        .where(and(eq(localStores.householdId, householdId), inArray(localStores.id, storeIds)))
      const ownedStoreSet = new Set(ownedStores.map((s) => s.id))
      for (const sid of storeIds) {
        if (!ownedStoreSet.has(sid)) {
          throw new ApiError(404, `Store ${sid} not found in your household`, {
            code: 'INVALID_STORE',
          })
        }
      }
    }

    // Verify optional storeListingIds match product & household store scope
    const listingIds = [
      ...new Set(body.bindings.map((b) => b.storeListingId).filter((id): id is string => Boolean(id))),
    ]
    const listingById = new Map<string, typeof productStoreListings.$inferSelect>()
    if (listingIds.length > 0) {
      const listings = await db
        .select()
        .from(productStoreListings)
        .where(inArray(productStoreListings.id, listingIds))
      for (const l of listings) listingById.set(l.id, l)
      for (const b of body.bindings) {
        if (!b.storeListingId) continue
        const l = listingById.get(b.storeListingId)
        if (!l || l.productId !== b.productId) {
          throw new ApiError(400, `storeListingId ${b.storeListingId} does not match productId`, {
            code: 'INVALID_LISTING',
          })
        }
      }
    }

    await db.transaction(async (tx) => {
      for (const b of body.bindings) {
        const now = new Date()
        await tx
          .insert(householdRecipeBindings)
          .values({
            householdId,
            recipeId: recipe.id,
            recipeIngredientId: b.recipeIngredientId,
            productId: b.productId,
            preferredStoreId: b.preferredStoreId ?? null,
            storeListingId: b.storeListingId ?? null,
            overrideQuantity: b.overrideQuantity ?? null,
            overrideUnit: b.overrideUnit ?? null,
            overrideGrams: b.overrideGrams ?? null,
            substitutionNote: b.substitutionNote ?? null,
            bindingSource: b.bindingSource,
            confidence: b.confidence ?? null,
            lockedByUser: b.lockedByUser,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              householdRecipeBindings.householdId,
              householdRecipeBindings.recipeIngredientId,
            ],
            set: {
              productId: b.productId,
              preferredStoreId: b.preferredStoreId ?? null,
              storeListingId: b.storeListingId ?? null,
              overrideQuantity: b.overrideQuantity ?? null,
              overrideUnit: b.overrideUnit ?? null,
              overrideGrams: b.overrideGrams ?? null,
              substitutionNote: b.substitutionNote ?? null,
              bindingSource: b.bindingSource,
              confidence: b.confidence ?? null,
              lockedByUser: b.lockedByUser,
              updatedAt: now,
            },
          })

        const shouldUpdateDefault = b.updateDefault ?? body.updateDefault
        const ing = ingById.get(b.recipeIngredientId)
        if (shouldUpdateDefault && ing?.canonicalKey) {
          await tx
            .insert(householdIngredientDefaults)
            .values({
              householdId,
              canonicalKey: ing.canonicalKey.trim().toLowerCase(),
              productId: b.productId,
              preferredStoreId: b.preferredStoreId ?? null,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: [
                householdIngredientDefaults.householdId,
                householdIngredientDefaults.canonicalKey,
              ],
              set: {
                productId: b.productId,
                preferredStoreId: b.preferredStoreId ?? null,
                updatedAt: now,
              },
            })
        }
      }
    })

    const [hydrated] = await hydrateRecipesForHousehold(db, [recipe], householdId)

    return apiOk({
      recipeId: recipe.id,
      bindings: hydrated?.bindings ?? [],
      ingredients: hydrated?.ingredients ?? [],
      canonicalMacrosPerServing: hydrated?.canonicalMacrosPerServing ?? null,
      localMacrosPerServing: hydrated?.localMacrosPerServing ?? null,
      bindingCoverage: hydrated?.bindingCoverage ?? null,
      costCoverage: hydrated?.costCoverage ?? null,
      estimatedLocalCostPerServingCents: hydrated?.estimatedLocalCostPerServingCents ?? null,
      outOfPocketToShopCents: hydrated?.outOfPocketToShopCents ?? null,
      pantryCoverage: hydrated?.pantryCoverage ?? null,
    })
  } catch (err) {
    return handleApiError(err, 'PUT /api/recipes/[id]/bindings')
  }
}
