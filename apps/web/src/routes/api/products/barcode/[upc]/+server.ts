import type { RequestHandler } from './$types'
import { products, productStoreListings } from '@meal-plan/db'
import { normalizeCanonicalIngredientKey, proteinPer100Kcal } from '@meal-plan/domain'
import { lookupOpenFoodFactsByBarcode } from '@meal-plan/nutrition'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { requireUser } from '$lib/server/auth'
import { getDb, syncProductsToMeili } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid } from '$lib/server/http'
import { ensureSeeded } from '$lib/server/seed'

export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    requireUser(locals ?? ({} as App.Locals))
    const clean = params.upc.replace(/[^0-9]/g, '')
    if (!clean || clean.length < 4 || clean.length > 18) {
      throw new ApiError(400, 'Please enter a valid numeric UPC / EAN barcode')
    }

    await ensureSeeded()

    // Check variants (UPC-A 12 digits vs EAN-13 with leading zero)
    const variants = [...new Set([clean, clean.padStart(13, '0'), clean.replace(/^0+/, '')].filter(Boolean))]

    // 1. Check Postgres cache first (active & tenant-visible products ONLY)
    let dbAvailable = true
    try {
      const db = getDb()
      const tenantCond = isUuid(locals?.householdId)
        ? or(isNull(products.householdId), eq(products.householdId, locals.householdId!))!
        : isNull(products.householdId)
      const [cached] = await db
        .select()
        .from(products)
        .where(and(inArray(products.upc, variants), eq(products.status, 'active'), tenantCond))
        .limit(1)

      if (cached) {
        const listings = await db
          .select()
          .from(productStoreListings)
          .where(eq(productStoreListings.productId, cached.id))

        // Backfill a real product photo from Open Food Facts for cards cached without one
        let cardRow = cached
        if (!cached.imageUrl) {
          const offImage = await lookupOpenFoodFactsByBarcode(clean)
            .then((r) => r?.imageUrl ?? null)
            .catch(() => null)
          if (offImage) {
            const [patched] = await db
              .update(products)
              .set({ imageUrl: offImage, updatedAt: new Date() })
              .where(eq(products.id, cached.id))
              .returning()
              .catch(() => [])
            cardRow = patched ?? { ...cached, imageUrl: offImage }
            void syncProductsToMeili([{ product: cardRow, stores: listings.map((l) => l.chainSlug) }])
          }
        }

        return apiOk({
          product: {
            ...cardRow,
            listings,
            proteinPer100Kcal: proteinPer100Kcal({ calories: cardRow.calories, proteinG: cardRow.proteinG }),
          },
          listings,
          source: 'cache',
        })
      }
    } catch {
      dbAvailable = false
    }

    // 2. Fallback to Open Food Facts API
    const external = await lookupOpenFoodFactsByBarcode(clean)
    if (!external) {
      throw new ApiError(404, `No product found for barcode ${clean}`, { code: 'BARCODE_NOT_FOUND' })
    }

    // 3. Auto-cache into Postgres + Meilisearch
    if (dbAvailable) {
      try {
        const db = getDb()
        const [saved] = await db
          .insert(products)
          .values({
            externalId: external.externalId,
            source: external.source,
            householdId: null,
            productKind: 'packaged_sku',
            status: 'active',
            canonicalKey: normalizeCanonicalIngredientKey(external.name) || null,
            name: external.name,
            brand: external.brand,
            category: external.category,
            upc: external.upc,
            imageUrl: external.imageUrl,
            servingSizeText: external.servingSizeText,
            servingWeightGrams: external.servingWeightGrams,
            calories: external.calories,
            proteinG: external.proteinG,
            carbsG: external.carbsG,
            fatG: external.fatG,
            fiberG: external.fiberG,
            sugarG: external.sugarG,
            addedSugarG: external.addedSugarG,
            saturatedFatG: external.saturatedFatG,
            sodiumMg: external.sodiumMg,
            cholesterolMg: external.cholesterolMg,
            micronutrients: external.micronutrients,
            ingredientsText: external.ingredientsText,
            ingredientFlags: external.ingredientFlags,
            novaGroup: external.novaGroup,
            allergens: external.allergens,
            verified: external.verified,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: products.externalId,
            targetWhere: sql`household_id IS NULL AND external_id IS NOT NULL`,
            set: {
              name: external.name,
              brand: external.brand,
              upc: external.upc,
              ...(external.imageUrl ? { imageUrl: external.imageUrl } : {}),
              servingSizeText: external.servingSizeText,
              servingWeightGrams: external.servingWeightGrams,
              calories: external.calories,
              proteinG: external.proteinG,
              carbsG: external.carbsG,
              fatG: external.fatG,
              fiberG: external.fiberG,
              sugarG: external.sugarG,
              sodiumMg: external.sodiumMg,
              ingredientsText: external.ingredientsText,
              ingredientFlags: external.ingredientFlags,
              novaGroup: external.novaGroup,
              allergens: external.allergens,
              updatedAt: new Date(),
            },
          })
          .returning()

        if (saved) {
          void syncProductsToMeili([{ product: saved, stores: [] }])
          return apiOk({
            product: {
              ...saved,
              listings: [],
              proteinPer100Kcal: proteinPer100Kcal({ calories: saved.calories, proteinG: saved.proteinG }),
            },
            listings: [],
            source: 'openfoodfacts',
          })
        }
      } catch {
        // Return external record even if caching failed
      }
    }

    return apiOk({
      product: {
        ...external,
        listings: [],
        proteinPer100Kcal: proteinPer100Kcal({ calories: external.calories, proteinG: external.proteinG }),
      },
      listings: [],
      source: 'openfoodfacts',
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/products/barcode/[upc]')
  }
}
