import type { RequestHandler } from './$types'
import {
  householdIngredientDefaults,
  householdRecipeBindings,
  localStores,
  productStoreListings,
  recipeIngredients,
} from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import {
  assertActiveProduct,
  assertAdultOrAdmin,
  assertRecipeReadable,
} from '$lib/server/auth-guards'
import { hydrateRecipesForHousehold } from '$lib/server/cookbook-recipes'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpsertIngredientBindingSchema = z.object({
  productId: z.string().uuid('Valid productId is required'),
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
  /** When true, also remembers this product as the household's staple default for `canonicalKey`. */
  updateDefault: z.boolean().default(false),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await assertAdultOrAdmin(locals)
    if (!isUuid(params.ingredientId)) {
      throw new ApiError(400, 'Invalid ingredient ID', { code: 'INVALID_ID' })
    }
    const body = await parseJsonBody(request, UpsertIngredientBindingSchema)
    const db = getDb()

    const recipe = await assertRecipeReadable(db, params.id, householdId)

    const [ingredient] = await db
      .select()
      .from(recipeIngredients)
      .where(
        and(
          eq(recipeIngredients.id, params.ingredientId),
          eq(recipeIngredients.recipeId, recipe.id),
        ),
      )
      .limit(1)

    if (!ingredient) {
      throw new ApiError(404, 'Recipe ingredient not found', { code: 'NOT_FOUND' })
    }

    // Verify product is active & readable by household
    await assertActiveProduct(db, body.productId, householdId)

    // Verify preferredStoreId belongs to caller's household
    if (body.preferredStoreId) {
      const [store] = await db
        .select({ id: localStores.id })
        .from(localStores)
        .where(
          and(eq(localStores.id, body.preferredStoreId), eq(localStores.householdId, householdId)),
        )
        .limit(1)
      if (!store) {
        throw new ApiError(404, 'Preferred store not found in your household', {
          code: 'INVALID_STORE',
        })
      }
    }

    // Verify optional storeListingId belongs to the product (and household store if store-scoped)
    if (body.storeListingId) {
      const [listing] = await db
        .select()
        .from(productStoreListings)
        .where(eq(productStoreListings.id, body.storeListingId))
        .limit(1)
      if (!listing || listing.productId !== body.productId) {
        throw new ApiError(400, 'storeListingId does not match the selected product', {
          code: 'INVALID_LISTING',
        })
      }
      if (listing.storeId) {
        const [ownedStore] = await db
          .select({ id: localStores.id })
          .from(localStores)
          .where(and(eq(localStores.id, listing.storeId), eq(localStores.householdId, householdId)))
          .limit(1)
        if (!ownedStore) {
          throw new ApiError(404, 'Store listing belongs to another household', {
            code: 'INVALID_LISTING',
          })
        }
      }
    }

    const now = new Date()
    const [binding] = await db.transaction(async (tx) => {
      const rows = await tx
        .insert(householdRecipeBindings)
        .values({
          householdId,
          recipeId: recipe.id,
          recipeIngredientId: ingredient.id,
          productId: body.productId,
          preferredStoreId: body.preferredStoreId ?? null,
          storeListingId: body.storeListingId ?? null,
          overrideQuantity: body.overrideQuantity ?? null,
          overrideUnit: body.overrideUnit ?? null,
          overrideGrams: body.overrideGrams ?? null,
          substitutionNote: body.substitutionNote ?? null,
          bindingSource: body.bindingSource,
          confidence: body.confidence ?? null,
          lockedByUser: body.lockedByUser,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            householdRecipeBindings.householdId,
            householdRecipeBindings.recipeIngredientId,
          ],
          set: {
            productId: body.productId,
            preferredStoreId: body.preferredStoreId ?? null,
            storeListingId: body.storeListingId ?? null,
            overrideQuantity: body.overrideQuantity ?? null,
            overrideUnit: body.overrideUnit ?? null,
            overrideGrams: body.overrideGrams ?? null,
            substitutionNote: body.substitutionNote ?? null,
            bindingSource: body.bindingSource,
            confidence: body.confidence ?? null,
            lockedByUser: body.lockedByUser,
            updatedAt: now,
          },
        })
        .returning()

      if (body.updateDefault && ingredient.canonicalKey) {
        await tx
          .insert(householdIngredientDefaults)
          .values({
            householdId,
            canonicalKey: ingredient.canonicalKey.trim().toLowerCase(),
            productId: body.productId,
            preferredStoreId: body.preferredStoreId ?? null,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              householdIngredientDefaults.householdId,
              householdIngredientDefaults.canonicalKey,
            ],
            set: {
              productId: body.productId,
              preferredStoreId: body.preferredStoreId ?? null,
              updatedAt: now,
            },
          })
      }

      return rows
    })

    const [hydrated] = await hydrateRecipesForHousehold(db, [recipe], householdId)

    return apiOk({
      binding: binding ?? null,
      updatedDefault: Boolean(body.updateDefault && ingredient.canonicalKey),
      recipe: hydrated ?? null,
    })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/recipes/[id]/bindings/[ingredientId]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await assertAdultOrAdmin(locals)
    if (!isUuid(params.ingredientId)) {
      throw new ApiError(400, 'Invalid ingredient ID', { code: 'INVALID_ID' })
    }
    const db = getDb()

    const recipe = await assertRecipeReadable(db, params.id, householdId)

    const deleted = await db
      .delete(householdRecipeBindings)
      .where(
        and(
          eq(householdRecipeBindings.householdId, householdId),
          eq(householdRecipeBindings.recipeId, recipe.id),
          eq(householdRecipeBindings.recipeIngredientId, params.ingredientId),
        ),
      )
      .returning({ id: householdRecipeBindings.id })

    const [hydrated] = await hydrateRecipesForHousehold(db, [recipe], householdId)

    return apiOk({
      deletedBindingId: deleted[0]?.id ?? null,
      ingredientId: params.ingredientId,
      recipe: hydrated ?? null,
    })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/recipes/[id]/bindings/[ingredientId]')
  }
}
