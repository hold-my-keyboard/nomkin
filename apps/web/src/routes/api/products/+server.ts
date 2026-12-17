import type { RequestHandler } from './$types'
import { localStores, products, productStoreListings } from '@meal-plan/db'
import {
  NonAtomicProductError,
  ProductKindSchema,
  analyzeIngredients,
  assertAtomicProductCandidate,
  normalizeCanonicalIngredientKey,
  proteinPer100Kcal,
} from '@meal-plan/domain'
import { and, desc, eq, isNull, or, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { requireUser } from '$lib/server/auth'
import { getDb, syncProductsToMeili } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'
import { attachListingsToProducts, upsertProductStoreListing } from '$lib/server/products'
import { ensureSeeded } from '$lib/server/seed'

const StoreListingInputSchema = z.object({
  storeId: z.string().uuid().nullable().optional(),
  chainSlug: z.string().trim().min(1).max(64),
  storeProductId: z.string().trim().max(120).nullable().optional(),
  productUrl: z.string().url().nullable().optional(),
  priceCents: z.number().int().min(0).nullable().optional(),
  salePriceCents: z.number().int().min(0).nullable().optional(),
  inStock: z.boolean().default(true),
  aisleHint: z.string().trim().max(120).nullable().optional(),
})

const CreateProductSchema = z.object({
  externalId: z.string().trim().max(200).nullable().optional(),
  source: z
    .enum(['opennutrition', 'usda', 'openfoodfacts', 'ai_researched', 'manual', 'label_ocr'])
    .default('manual'),
  productKind: ProductKindSchema.default('packaged_sku'),
  canonicalKey: z.string().trim().max(160).nullable().optional(),
  name: z.string().trim().min(1, 'Product name is required').max(250),
  brand: z.string().trim().max(150).nullable().optional(),
  category: z.string().trim().max(120).nullable().optional(),
  upc: z.string().trim().max(32).nullable().optional(),
  imageUrl: z.string().url().nullable().optional(),
  servingSizeText: z.string().trim().min(1).max(80).default('100g'),
  servingWeightGrams: z.number().positive().default(100),
  servingsPerContainer: z.number().positive().nullable().optional(),
  packageWeightGrams: z.number().positive().nullable().optional(),
  calories: z.number().min(0).default(0),
  proteinG: z.number().min(0).default(0),
  carbsG: z.number().min(0).default(0),
  fatG: z.number().min(0).default(0),
  fiberG: z.number().min(0).default(0),
  sugarG: z.number().min(0).default(0),
  addedSugarG: z.number().min(0).default(0),
  saturatedFatG: z.number().min(0).default(0),
  sodiumMg: z.number().min(0).default(0),
  cholesterolMg: z.number().min(0).default(0),
  micronutrients: z.record(z.string(), z.number()).default({}),
  ingredientsText: z.string().max(8000).nullable().optional(),
  ingredientFlags: z.array(z.string()).optional(),
  novaGroup: z.number().int().min(1).max(4).nullable().optional(),
  allergens: z.array(z.string()).default([]),
  aiResearchNotes: z.string().max(8000).nullable().optional(),
  verified: z.boolean().default(false),
  listings: z.array(StoreListingInputSchema).optional(),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    requireUser(locals ?? ({} as App.Locals))
    await ensureSeeded()
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 30)))
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0))
    const source = url.searchParams.get('source')?.trim() || undefined
    const productKind = url.searchParams.get('productKind')?.trim() || undefined

    const db = getDb()
    const conditions: SQL[] = [
      eq(products.status, 'active'),
      isUuid(locals.householdId)
        ? or(isNull(products.householdId), eq(products.householdId, locals.householdId))!
        : isNull(products.householdId),
    ]
    if (source) {
      conditions.push(eq(products.source, source as typeof products.$inferSelect.source))
    }
    if (productKind && ProductKindSchema.safeParse(productKind).success) {
      conditions.push(eq(products.productKind, productKind as typeof products.$inferSelect.productKind))
    }

    const rows = await db
      .select()
      .from(products)
      .where(and(...conditions))
      .orderBy(desc(products.verified), desc(products.updatedAt))
      .limit(limit)
      .offset(offset)

    const enriched = await attachListingsToProducts(rows)
    return apiOk({ products: enriched, total: enriched.length })
  } catch (err) {
    return handleApiError(err, 'GET /api/products')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    requireUser(locals ?? ({} as App.Locals))
    const body = await parseJsonBody(request, CreateProductSchema)

    // Strict Invariant #1: Atomic real-world purchasable products ONLY
    try {
      assertAtomicProductCandidate({
        name: body.name,
        brand: body.brand,
        category: body.category,
        source: body.source,
        productKind: body.productKind,
        calories: body.calories,
        proteinG: body.proteinG,
        carbsG: body.carbsG,
        fatG: body.fatG,
      })
    } catch (err) {
      if (err instanceof NonAtomicProductError) {
        throw new ApiError(400, err.reason, { code: err.code })
      }
      throw err
    }

    const db = getDb()

    // Validate any storeId references belong to the caller's household
    if (body.listings?.length) {
      for (const l of body.listings) {
        if (l.storeId) {
          if (!isUuid(locals.householdId)) {
            throw new ApiError(403, 'Cannot attach a household store listing without an active household.', {
              code: 'FORBIDDEN',
            })
          }
          const [store] = await db
            .select({ id: localStores.id })
            .from(localStores)
            .where(and(eq(localStores.id, l.storeId), eq(localStores.householdId, locals.householdId)))
            .limit(1)
          if (!store) {
            throw new ApiError(404, 'Referenced local store not found in your household', { code: 'NOT_FOUND' })
          }
        }
      }
    }

    const analysis = analyzeIngredients({
      ingredientsText: body.ingredientsText,
      calories: body.calories,
      proteinG: body.proteinG,
      fiberG: body.fiberG,
      addedSugarG: body.addedSugarG,
      sodiumMg: body.sodiumMg,
    })

    const ingredientFlags = body.ingredientFlags ?? analysis.flags
    const novaGroup = body.novaGroup !== undefined ? body.novaGroup : analysis.estimatedNovaGroup
    const cleanUpc = body.upc ? body.upc.replace(/[^0-9]/g, '') || null : null
    const canonicalKey =
      body.canonicalKey?.trim().toLowerCase() || normalizeCanonicalIngredientKey(body.name) || null

    const targetHouseholdId =
      locals.user?.isAdmin && !isUuid(locals.householdId)
        ? null
        : isUuid(locals.householdId)
          ? locals.householdId
          : null

    const values: typeof products.$inferInsert = {
      externalId: body.externalId ?? null,
      source: body.source,
      householdId: targetHouseholdId,
      productKind: body.productKind,
      status: 'active',
      canonicalKey,
      name: body.name,
      brand: body.brand ?? null,
      category: body.category ?? null,
      upc: cleanUpc,
      imageUrl: body.imageUrl ?? null,
      servingSizeText: body.servingSizeText,
      servingWeightGrams: body.servingWeightGrams,
      servingsPerContainer: body.servingsPerContainer ?? null,
      packageWeightGrams: body.packageWeightGrams ?? null,
      calories: body.calories,
      proteinG: body.proteinG,
      carbsG: body.carbsG,
      fatG: body.fatG,
      fiberG: body.fiberG,
      sugarG: body.sugarG,
      addedSugarG: body.addedSugarG,
      saturatedFatG: body.saturatedFatG,
      sodiumMg: body.sodiumMg,
      cholesterolMg: body.cholesterolMg,
      micronutrients: body.micronutrients,
      ingredientsText: body.ingredientsText ?? null,
      ingredientFlags,
      novaGroup,
      allergens: body.allergens,
      aiResearchNotes: body.aiResearchNotes ?? null,
      verified: body.verified,
      updatedAt: new Date(),
    }

    let saved: typeof products.$inferSelect
    if (body.externalId) {
      if (targetHouseholdId) {
        const [upserted] = await db
          .insert(products)
          .values(values)
          .onConflictDoUpdate({
            target: [products.householdId, products.externalId],
            targetWhere: sql`household_id IS NOT NULL AND external_id IS NOT NULL`,
            set: {
              ...values,
              householdId: targetHouseholdId,
              updatedAt: new Date(),
            },
          })
          .returning()
        saved = upserted!
      } else {
        const [upserted] = await db
          .insert(products)
          .values(values)
          .onConflictDoUpdate({
            target: products.externalId,
            targetWhere: sql`household_id IS NULL AND external_id IS NOT NULL`,
            set: {
              ...values,
              householdId: null,
              updatedAt: new Date(),
            },
          })
          .returning()
        saved = upserted!
      }
    } else {
      const [inserted] = await db.insert(products).values(values).returning()
      saved = inserted!
    }

    const savedListings: Array<typeof productStoreListings.$inferSelect> = []
    if (body.listings?.length) {
      for (const l of body.listings) {
        const upsertedListing = await upsertProductStoreListing(db, saved.id, l)
        if (upsertedListing) savedListings.push(upsertedListing)
      }
    }

    const storeSlugs = savedListings.map((l) => l.chainSlug)
    void syncProductsToMeili([{ product: saved, stores: storeSlugs }])

    return apiOk(
      {
        product: {
          ...saved,
          listings: savedListings,
          proteinPer100Kcal: proteinPer100Kcal({ calories: saved.calories, proteinG: saved.proteinG }),
        },
        listings: savedListings,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/products')
  }
}
