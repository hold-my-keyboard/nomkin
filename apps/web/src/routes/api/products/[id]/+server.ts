import type { RequestHandler } from './$types'
import { products, productStoreListings } from '@meal-plan/db'
import {
  NonAtomicProductError,
  ProductKindSchema,
  analyzeIngredients,
  assertAtomicProductCandidate,
  normalizeCanonicalIngredientKey,
  proteinPer100Kcal,
} from '@meal-plan/domain'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireUser } from '$lib/server/auth'
import { assertProductMutable } from '$lib/server/auth-guards'
import { deleteProductFromMeili, getDb, syncProductsToMeili } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdateProductSchema = z.object({
  productKind: ProductKindSchema.optional(),
  canonicalKey: z.string().trim().max(160).nullable().optional(),
  name: z.string().trim().min(1).max(250).optional(),
  brand: z.string().trim().max(150).nullable().optional(),
  category: z.string().trim().max(120).nullable().optional(),
  upc: z.string().trim().max(32).nullable().optional(),
  imageUrl: z.string().url().nullable().optional(),
  servingSizeText: z.string().trim().min(1).max(80).optional(),
  servingWeightGrams: z.number().positive().optional(),
  servingsPerContainer: z.number().positive().nullable().optional(),
  packageWeightGrams: z.number().positive().nullable().optional(),
  calories: z.number().min(0).optional(),
  proteinG: z.number().min(0).optional(),
  carbsG: z.number().min(0).optional(),
  fatG: z.number().min(0).optional(),
  fiberG: z.number().min(0).optional(),
  sugarG: z.number().min(0).optional(),
  addedSugarG: z.number().min(0).optional(),
  saturatedFatG: z.number().min(0).optional(),
  sodiumMg: z.number().min(0).optional(),
  cholesterolMg: z.number().min(0).optional(),
  micronutrients: z.record(z.string(), z.number()).optional(),
  ingredientsText: z.string().max(8000).nullable().optional(),
  ingredientFlags: z.array(z.string()).optional(),
  novaGroup: z.number().int().min(1).max(4).nullable().optional(),
  allergens: z.array(z.string()).optional(),
  aiResearchNotes: z.string().max(8000).nullable().optional(),
  verified: z.boolean().optional(),
})

export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    const user = requireUser(locals ?? ({} as App.Locals))
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid product ID')
    const db = getDb()

    const [product] = await db.select().from(products).where(eq(products.id, params.id)).limit(1)
    if (!product) throw new ApiError(404, 'Product not found')

    // Tenant visibility: shared catalog OR caller's own household (Site Admin can inspect all)
    if (product.householdId !== null && product.householdId !== locals.householdId && !user.isAdmin) {
      throw new ApiError(404, 'Product not found')
    }
    if (product.status !== 'active' && !user.isAdmin) {
      throw new ApiError(404, 'Product not found')
    }

    const listings = await db
      .select()
      .from(productStoreListings)
      .where(eq(productStoreListings.productId, product.id))

    return apiOk({
      product: {
        ...product,
        listings,
        proteinPer100Kcal: proteinPer100Kcal({ calories: product.calories, proteinG: product.proteinG }),
      },
      listings,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/products/[id]')
  }
}

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid product ID')
    const db = getDb()
    const { product: existing } = await assertProductMutable(db, params.id, locals ?? ({} as App.Locals))
    const body = await parseJsonBody(request, UpdateProductSchema)

    const nextName = body.name ?? existing.name
    const nextBrand = body.brand !== undefined ? body.brand : existing.brand
    const nextCategory = body.category !== undefined ? body.category : existing.category
    const nextKind = body.productKind ?? existing.productKind
    const nextCalories = body.calories ?? existing.calories
    const nextProteinG = body.proteinG ?? existing.proteinG
    const nextCarbsG = body.carbsG ?? existing.carbsG
    const nextFatG = body.fatG ?? existing.fatG

    // Enforce atomic real-world product purity on every edit
    try {
      assertAtomicProductCandidate({
        name: nextName,
        brand: nextBrand,
        category: nextCategory,
        source: existing.source,
        productKind: nextKind,
        calories: nextCalories,
        proteinG: nextProteinG,
        carbsG: nextCarbsG,
        fatG: nextFatG,
      })
    } catch (err) {
      if (err instanceof NonAtomicProductError) {
        throw new ApiError(400, err.reason, { code: err.code })
      }
      throw err
    }

    const updates: Partial<typeof products.$inferInsert> = {
      updatedAt: new Date(),
    }

    if (body.productKind !== undefined) updates.productKind = body.productKind
    if (body.canonicalKey !== undefined) {
      updates.canonicalKey = body.canonicalKey?.trim().toLowerCase() || null
    } else if (body.name !== undefined) {
      updates.canonicalKey = normalizeCanonicalIngredientKey(body.name) || existing.canonicalKey
    }
    if (body.name !== undefined) updates.name = body.name
    if (body.brand !== undefined) updates.brand = body.brand
    if (body.category !== undefined) updates.category = body.category
    if (body.upc !== undefined) updates.upc = body.upc ? body.upc.replace(/[^0-9]/g, '') || null : null
    if (body.imageUrl !== undefined) updates.imageUrl = body.imageUrl
    if (body.servingSizeText !== undefined) updates.servingSizeText = body.servingSizeText
    if (body.servingWeightGrams !== undefined) updates.servingWeightGrams = body.servingWeightGrams
    if (body.servingsPerContainer !== undefined) updates.servingsPerContainer = body.servingsPerContainer
    if (body.packageWeightGrams !== undefined) updates.packageWeightGrams = body.packageWeightGrams
    if (body.calories !== undefined) updates.calories = body.calories
    if (body.proteinG !== undefined) updates.proteinG = body.proteinG
    if (body.carbsG !== undefined) updates.carbsG = body.carbsG
    if (body.fatG !== undefined) updates.fatG = body.fatG
    if (body.fiberG !== undefined) updates.fiberG = body.fiberG
    if (body.sugarG !== undefined) updates.sugarG = body.sugarG
    if (body.addedSugarG !== undefined) updates.addedSugarG = body.addedSugarG
    if (body.saturatedFatG !== undefined) updates.saturatedFatG = body.saturatedFatG
    if (body.sodiumMg !== undefined) updates.sodiumMg = body.sodiumMg
    if (body.cholesterolMg !== undefined) updates.cholesterolMg = body.cholesterolMg
    if (body.micronutrients !== undefined) updates.micronutrients = body.micronutrients
    if (body.ingredientsText !== undefined) updates.ingredientsText = body.ingredientsText
    if (body.allergens !== undefined) updates.allergens = body.allergens
    if (body.aiResearchNotes !== undefined) updates.aiResearchNotes = body.aiResearchNotes
    if (body.verified !== undefined) updates.verified = body.verified

    if (body.ingredientFlags !== undefined) {
      updates.ingredientFlags = body.ingredientFlags
    } else if (body.ingredientsText !== undefined) {
      const analysis = analyzeIngredients({
        ingredientsText: body.ingredientsText,
        calories: nextCalories,
        proteinG: nextProteinG,
        fiberG: body.fiberG ?? existing.fiberG,
        addedSugarG: body.addedSugarG ?? existing.addedSugarG,
        sodiumMg: body.sodiumMg ?? existing.sodiumMg,
      })
      updates.ingredientFlags = analysis.flags
      if (body.novaGroup === undefined) updates.novaGroup = analysis.estimatedNovaGroup
    }
    if (body.novaGroup !== undefined) updates.novaGroup = body.novaGroup

    const [updated] = await db
      .update(products)
      .set(updates)
      .where(eq(products.id, params.id))
      .returning()

    const listings = await db
      .select()
      .from(productStoreListings)
      .where(eq(productStoreListings.productId, params.id))

    if (updated) {
      void syncProductsToMeili([{ product: updated, stores: listings.map((l) => l.chainSlug) }])
    }

    return apiOk({
      product: {
        ...updated!,
        listings,
        proteinPer100Kcal: proteinPer100Kcal({ calories: updated!.calories, proteinG: updated!.proteinG }),
      },
      listings,
    })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/products/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid product ID')
    const db = getDb()
    await assertProductMutable(db, params.id, locals ?? ({} as App.Locals))

    // Soft-archive (NEVER hard-delete out from under ON DELETE RESTRICT recipe bindings or food log history!)
    await db
      .update(products)
      .set({
        status: 'archived',
        updatedAt: new Date(),
      })
      .where(eq(products.id, params.id))

    void deleteProductFromMeili(params.id)

    return apiOk({ archivedId: params.id, deletedId: params.id, status: 'archived' })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/products/[id]')
  }
}
