import type { RequestHandler } from './$types'
import { localStores, products, storeDeals } from '@meal-plan/db'
import { and, desc, eq, gte, isNull, or, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const CreateDealSchema = z.object({
  storeId: z.string().uuid().nullable().optional(),
  productId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1, 'Deal title is required').max(250),
  description: z.string().max(2000).nullable().optional(),
  dealPriceCents: z.number().int().min(0).nullable().optional(),
  regularPriceCents: z.number().int().min(0).nullable().optional(),
  couponCode: z.string().trim().max(80).nullable().optional(),
  dealUrl: z.string().url().nullable().optional(),
  startsAt: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).nullable().optional(),
  endsAt: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).nullable().optional(),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const db = getDb()
    const storeId = url.searchParams.get('storeId')?.trim()
    const activeOnly = url.searchParams.get('activeOnly') === 'true'

    const conditions: SQL[] = [eq(storeDeals.householdId, householdId)]
    if (storeId && isUuid(storeId)) {
      conditions.push(eq(storeDeals.storeId, storeId))
    }
    if (activeOnly) {
      const now = new Date()
      conditions.push(or(isNull(storeDeals.endsAt), gte(storeDeals.endsAt, now))!)
    }

    const [deals, stores] = await Promise.all([
      db
        .select()
        .from(storeDeals)
        .where(and(...conditions))
        .orderBy(desc(storeDeals.createdAt)),
      db.select().from(localStores).where(eq(localStores.householdId, householdId)),
    ])

    const storeMap = new Map(stores.map((s) => [s.id, s]))

    return apiOk({
      deals: deals.map((d) => {
        const store = d.storeId ? (storeMap.get(d.storeId) ?? null) : null
        return {
          ...d,
          storeName: store?.name ?? null,
          store,
        }
      }),
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/deals')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateDealSchema)
    const db = getDb()

    if (body.storeId) {
      const [store] = await db
        .select({ id: localStores.id })
        .from(localStores)
        .where(and(eq(localStores.id, body.storeId), eq(localStores.householdId, householdId)))
        .limit(1)
      if (!store) {
        throw new ApiError(404, 'Referenced local store not found in your household')
      }
    }

    if (body.productId) {
      const [prod] = await db
        .select({ id: products.id })
        .from(products)
        .where(
          and(
            eq(products.id, body.productId),
            or(isNull(products.householdId), eq(products.householdId, householdId)),
          ),
        )
        .limit(1)
      if (!prod) {
        throw new ApiError(404, 'Referenced product not found')
      }
    }

    const [created] = await db
      .insert(storeDeals)
      .values({
        householdId,
        storeId: body.storeId ?? null,
        productId: body.productId ?? null,
        title: body.title,
        description: body.description ?? null,
        dealPriceCents: body.dealPriceCents ?? null,
        regularPriceCents: body.regularPriceCents ?? null,
        couponCode: body.couponCode ?? null,
        dealUrl: body.dealUrl ?? null,
        startsAt: body.startsAt ? new Date(body.startsAt) : null,
        endsAt: body.endsAt ? new Date(body.endsAt) : null,
      })
      .returning()

    return apiOk({ deal: created }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/deals')
  }
}
