import type { RequestHandler } from './$types'
import { households, localStores } from '@meal-plan/db'
import { getSeasonalProduceForMonth, haversineMiles } from '@meal-plan/stores'
import { and, asc, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { inferChainAndRole, slugifyStoreName, warmRegionalStoreCache } from '$lib/server/stores'

const CreateStoreSchema = z.object({
  name: z.string().trim().min(1, 'Store name is required').max(150),
  chainSlug: z.string().trim().max(64).optional(),
  storeRole: z
    .enum(['primary', 'bulk', 'deals', 'farmers_market', 'specialty', 'delivery'])
    .optional(),
  approved: z.boolean().default(true),
  address: z.string().trim().max(300).nullable().optional(),
  zipCode: z.string().trim().max(20).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  distanceMiles: z.number().min(0).max(500).nullable().optional(),
  websiteUrl: z.string().url().nullable().optional(),
  supportsPickup: z.boolean().optional(),
  supportsDelivery: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const approvedOnly = url.searchParams.get('approved') === 'true'
    const db = getDb()

    const [stores, hhRows] = await Promise.all([
      db
        .select()
        .from(localStores)
        .where(
          approvedOnly
            ? and(eq(localStores.householdId, householdId), eq(localStores.approved, true))
            : eq(localStores.householdId, householdId),
        )
        .orderBy(desc(localStores.approved), asc(localStores.distanceMiles), asc(localStores.name)),
      db
        .select({ latitude: households.latitude, longitude: households.longitude, maxTravelMiles: households.maxTravelMiles })
        .from(households)
        .where(eq(households.id, householdId))
        .limit(1),
    ])

    const hh = hhRows[0]
    if (hh && typeof hh.latitude === 'number' && typeof hh.longitude === 'number') {
      warmRegionalStoreCache({ lat: hh.latitude, lng: hh.longitude }, hh.maxTravelMiles ?? 18)
    }

    return apiOk({
      stores,
      approvedCount: stores.filter((s) => s.approved).length,
      seasonalProduce: getSeasonalProduceForMonth(new Date().getMonth() + 1),
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/stores')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateStoreSchema)
    const db = getDb()

    const inferred = inferChainAndRole(body.name)
    let distanceMiles = body.distanceMiles ?? null

    if (
      distanceMiles === null &&
      typeof body.latitude === 'number' &&
      typeof body.longitude === 'number'
    ) {
      const [hh] = await db
        .select({ latitude: households.latitude, longitude: households.longitude })
        .from(households)
        .where(eq(households.id, householdId))
        .limit(1)

      if (typeof hh?.latitude === 'number' && typeof hh?.longitude === 'number') {
        distanceMiles = haversineMiles(
          { lat: hh.latitude, lng: hh.longitude },
          { lat: body.latitude, lng: body.longitude },
        )
      }
    }

    const [created] = await db
      .insert(localStores)
      .values({
        householdId,
        name: body.name,
        chainSlug: body.chainSlug?.trim().toLowerCase() || inferred.chainSlug || slugifyStoreName(body.name),
        storeRole: body.storeRole ?? inferred.storeRole,
        approved: body.approved,
        address: body.address ?? null,
        zipCode: body.zipCode ?? null,
        latitude: body.latitude ?? null,
        longitude: body.longitude ?? null,
        distanceMiles,
        websiteUrl: body.websiteUrl ?? null,
        supportsPickup: body.supportsPickup ?? inferred.supportsPickup,
        supportsDelivery: body.supportsDelivery ?? inferred.supportsDelivery,
        metadata: body.metadata,
        updatedAt: new Date(),
      })
      .returning()

    return apiOk({ store: created }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/stores')
  }
}
