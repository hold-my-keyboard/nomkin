import type { RequestHandler } from './$types'
import { households, localStores } from '@meal-plan/db'
import { inferCountryFromTimeZone, normalizeCountryCode } from '@meal-plan/domain'
import { getSeasonalProduceForMonth, haversineMiles } from '@meal-plan/stores'
import { and, asc, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { normalizeSafeHttpUrl } from '$lib/client/store-links'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { geocodePostalCode, inferChainAndRole, slugifyStoreName, warmRegionalStoreCache } from '$lib/server/stores'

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
  websiteUrl: z.string().trim().max(500).nullable().optional(),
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

    let safeWebsiteUrl: string | null = null
    if (body.websiteUrl && body.websiteUrl.trim()) {
      safeWebsiteUrl = normalizeSafeHttpUrl(body.websiteUrl)
      if (!safeWebsiteUrl) {
        throw new ApiError(400, 'Website URL must be a valid http(s) link')
      }
    }

    const inferred = inferChainAndRole(body.name)
    let latitude = body.latitude ?? null
    let longitude = body.longitude ?? null
    let distanceMiles = body.distanceMiles ?? null

    const needsHouseholdGeo =
      (latitude === null || longitude === null) ||
      distanceMiles === null

    const hh = needsHouseholdGeo
      ? (
          await db
            .select({
              latitude: households.latitude,
              longitude: households.longitude,
              countryCode: households.countryCode,
              timezone: households.timezone,
            })
            .from(households)
            .where(eq(households.id, householdId))
            .limit(1)
        )[0]
      : undefined

    // Geocode the store location when the request has an address and no latitude or longitude.
    // If the geocode fails, the store saves with no coordinates.
    if (latitude === null || longitude === null) {
      const cleanAddress = body.address?.trim() ?? ''
      if (cleanAddress) {
        const geoQuery = [cleanAddress, body.zipCode?.trim()].filter(Boolean).join(', ')
        const effectiveCountry =
          normalizeCountryCode(hh?.countryCode) ?? inferCountryFromTimeZone(hh?.timezone)
        const geo = await geocodePostalCode(geoQuery, { countryCode: effectiveCountry }).catch(() => null)
        if (geo) {
          latitude = geo.lat
          longitude = geo.lng
        }
      }
    }

    if (
      distanceMiles === null &&
      typeof latitude === 'number' &&
      typeof longitude === 'number' &&
      typeof hh?.latitude === 'number' &&
      typeof hh?.longitude === 'number'
    ) {
      distanceMiles = haversineMiles(
        { lat: hh.latitude, lng: hh.longitude },
        { lat: latitude, lng: longitude },
      )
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
        latitude,
        longitude,
        distanceMiles,
        websiteUrl: safeWebsiteUrl,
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
