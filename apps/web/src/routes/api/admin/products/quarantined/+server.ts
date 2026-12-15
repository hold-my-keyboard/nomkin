import type { RequestHandler } from './$types'
import { foodLogs, products, recipeRevisions, recipes } from '@meal-plan/db'
import {
  NonAtomicProductError,
  assertAtomicProductCandidate,
  proteinPer100Kcal,
} from '@meal-plan/domain'
import { desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireSiteAdmin } from '$lib/server/auth'
import { deleteProductFromMeili, getDb, syncProductsToMeili } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const QuarantinedActionSchema = z.object({
  productId: z.string().uuid(),
  action: z.enum(['archive', 'restore', 'convert_to_recipe']),
  /** Optional householdId when converting a shared quarantined item into a household recipe. */
  householdId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(250).optional(),
})

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    requireSiteAdmin(locals ?? ({} as App.Locals))
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 100)))
    const db = getDb()

    const rows = await db
      .select()
      .from(products)
      .where(eq(products.status, 'quarantined'))
      .orderBy(desc(products.updatedAt))
      .limit(limit)

    const ids = rows.map((r) => r.id)
    const refCounts = new Map<string, number>()
    if (ids.length > 0) {
      const counts = await db
        .select({
          productId: foodLogs.productId,
          count: sql<number>`count(*)::int`,
        })
        .from(foodLogs)
        .where(inArray(foodLogs.productId, ids))
        .groupBy(foodLogs.productId)

      for (const c of counts) {
        if (c.productId) refCounts.set(c.productId, Number(c.count ?? 0))
      }
    }

    return apiOk({
      products: rows.map((r) => ({
        ...r,
        proteinPer100Kcal: proteinPer100Kcal({ calories: r.calories, proteinG: r.proteinG }),
        referencedLogCount: refCounts.get(r.id) ?? 0,
      })),
      total: rows.length,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/admin/products/quarantined')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const admin = requireSiteAdmin(locals ?? ({} as App.Locals))
    const body = await parseJsonBody(request, QuarantinedActionSchema)
    const db = getDb()

    const [prod] = await db
      .select()
      .from(products)
      .where(eq(products.id, body.productId))
      .limit(1)

    if (!prod) throw new ApiError(404, 'Product not found')
    if (prod.status !== 'quarantined') {
      throw new ApiError(400, `Product "${prod.name}" is "${prod.status}", not quarantined`, {
        code: 'NOT_QUARANTINED',
      })
    }

    const now = new Date()

    if (body.action === 'archive') {
      const [archived] = await db
        .update(products)
        .set({ status: 'archived', updatedAt: now })
        .where(eq(products.id, prod.id))
        .returning()
      void deleteProductFromMeili(prod.id)
      return apiOk({ action: 'archive', product: archived })
    }

    if (body.action === 'restore') {
      try {
        assertAtomicProductCandidate({
          name: body.title ?? prod.name,
          brand: prod.brand,
          category: prod.category,
          source: prod.source,
          productKind: prod.productKind,
          calories: prod.calories,
          proteinG: prod.proteinG,
          carbsG: prod.carbsG,
          fatG: prod.fatG,
        })
      } catch (err) {
        if (err instanceof NonAtomicProductError) {
          throw new ApiError(400, err.reason, { code: err.code })
        }
        throw err
      }

      const [restored] = await db
        .update(products)
        .set({
          ...(body.title ? { name: body.title } : {}),
          status: 'active',
          quarantineReason: null,
          updatedAt: now,
        })
        .where(eq(products.id, prod.id))
        .returning()

      if (restored) {
        void syncProductsToMeili([{ product: restored, stores: [] }])
      }
      return apiOk({ action: 'restore', product: restored })
    }

    // action === 'convert_to_recipe'
    const targetHouseholdId = isUuid(body.householdId)
      ? body.householdId
      : isUuid(prod.householdId)
        ? prod.householdId
        : isUuid(locals.householdId)
          ? locals.householdId
          : null
    const scope: 'global' | 'household' = targetHouseholdId ? 'household' : 'global'
    const recipeTitle = (body.title ?? prod.name).replace(/^\s*(homemade|assembled)\s+/i, '').trim() || prod.name

    const result = await db.transaction(async (tx) => {
      const [createdRecipe] = await tx
        .insert(recipes)
        .values({
          householdId: targetHouseholdId,
          scope,
          slug: `${slugify(recipeTitle)}-${prod.id.slice(0, 6)}`,
          title: recipeTitle,
          summary: `Converted from legacy quarantined product "${prod.name}".`,
          originType: 'original',
          imageUrl: prod.imageUrl,
          servings: 1,
          caloriesPerServing: prod.calories,
          proteinPerServingG: prod.proteinG,
          carbsPerServingG: prod.carbsG,
          fatPerServingG: prod.fatG,
          fiberPerServingG: prod.fiberG,
          sugarPerServingG: prod.sugarG,
          addedSugarPerServingG: prod.addedSugarG,
          saturatedFatPerServingG: prod.saturatedFatG,
          sodiumPerServingMg: prod.sodiumMg,
          totalWeightGrams: prod.servingWeightGrams,
          macroSource: 'manual_override',
          wikiMarkdown: prod.aiResearchNotes
            ? `## Notes\n\n${prod.aiResearchNotes}\n`
            : `Converted from quarantined legacy entry **${prod.name}**.`,
          currentRevision: 1,
          createdByUserId: admin.id,
          updatedByUserId: admin.id,
          createdAt: now,
          updatedAt: now,
        })
        .returning()

      if (createdRecipe) {
        await tx.insert(recipeRevisions).values({
          recipeId: createdRecipe.id,
          revisionNumber: 1,
          authorUserId: admin.id,
          authorType: 'user',
          changeType: 'create',
          summary: `Converted from quarantined product ${prod.id}`,
          snapshotJson: {
            title: createdRecipe.title,
            servings: createdRecipe.servings,
            caloriesPerServing: createdRecipe.caloriesPerServing,
          },
          wikiMarkdown: createdRecipe.wikiMarkdown,
          createdAt: now,
        })
      }

      const [archived] = await tx
        .update(products)
        .set({
          status: 'archived',
          quarantineReason: `${prod.quarantineReason ?? 'quarantined'} -> converted_to_recipe:${createdRecipe?.id ?? ''}`,
          updatedAt: now,
        })
        .where(eq(products.id, prod.id))
        .returning()

      return { createdRecipe: createdRecipe!, archived: archived! }
    })

    void deleteProductFromMeili(prod.id)

    return apiOk({
      action: 'convert_to_recipe',
      recipe: result.createdRecipe,
      product: result.archived,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/admin/products/quarantined')
  }
}
