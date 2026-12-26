import type { RequestHandler } from './$types'
import { households, localStores } from '@meal-plan/db'
import { inferCountryFromTimeZone, normalizeCountryCode } from '@meal-plan/domain'
import { getSeasonalProduceForMonth, polygonCentroid } from '@meal-plan/stores'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { callAgentsJson } from '$lib/server/agents-proxy'
import { requireHousehold, requireHouseholdAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseOptionalJsonBody } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'
import { discoverStoresViaOverpass, geocodeZipCode } from '$lib/server/stores'

const ShoppingBoundarySchema = z
  .object({
    mode: z.enum(['circle', 'polygon']),
    radiusMiles: z.number().positive().max(100).optional(),
    polygon: z
      .array(
        z.object({
          lat: z.number().min(-90).max(90),
          lng: z.number().min(-180).max(180),
        }),
      )
      .max(500)
      .optional(),
  })
  .nullable()

const DiscoverStoresSchema = z.object({
  zipCode: z.string().trim().max(20).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  maxTravelMiles: z.number().positive().max(100).optional(),
  boundary: ShoppingBoundarySchema.optional(),
  saveDiscovered: z.boolean().default(true),
  useAgent: z.boolean().default(false),
})

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    let isHouseholdAdmin = false
    try {
      await requireHouseholdAdmin(locals)
      isHouseholdAdmin = true
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 403) throw err
    }
    const body = await parseOptionalJsonBody(request, DiscoverStoresSchema)
    const db = getDb()

    const [household] = await db
      .select()
      .from(households)
      .where(eq(households.id, householdId))
      .limit(1)

    if (!household) throw new ApiError(404, 'Household not found')

    const zipCode = (isHouseholdAdmin ? body.zipCode : null) || household.zipCode || null
    const maxTravelMiles = (isHouseholdAdmin ? body.maxTravelMiles : undefined) ?? household.maxTravelMiles ?? 15
    const boundary =
      isHouseholdAdmin && body.boundary !== undefined ? body.boundary : (household.shoppingBoundary ?? null)

    let lat = (isHouseholdAdmin ? body.latitude : null) ?? household.latitude ?? null
    let lng = (isHouseholdAdmin ? body.longitude : null) ?? household.longitude ?? null
    let geocodedAddress: string | null | undefined

    if ((lat === null || lng === null) && boundary?.mode === 'polygon' && boundary.polygon?.length) {
      const center = polygonCentroid(boundary.polygon)
      if (center) {
        lat = center.lat
        lng = center.lng
      }
    }

    if ((lat === null || lng === null) && zipCode) {
      const effectiveCountry =
        normalizeCountryCode(household.countryCode) ?? inferCountryFromTimeZone(household.timezone)
      const geo = await geocodeZipCode(zipCode, { countryCode: effectiveCountry })
      if (geo) {
        lat = geo.lat
        lng = geo.lng
        geocodedAddress = geo.displayName?.trim().slice(0, 240) || null
        if (isHouseholdAdmin) {
          await db
            .update(households)
            .set({
              zipCode,
              homeAddress: geocodedAddress,
              latitude: lat,
              longitude: lng,
              maxTravelMiles,
              ...(body.boundary !== undefined ? { shoppingBoundary: boundary } : {}),
              updatedAt: new Date(),
            })
            .where(eq(households.id, householdId))
        }
      }
    } else if (isHouseholdAdmin && body.boundary !== undefined && lat !== null && lng !== null) {
      const coordsChanged = lat !== household.latitude || lng !== household.longitude
      await db
        .update(households)
        .set({
          latitude: lat,
          longitude: lng,
          ...(coordsChanged ? { homeAddress: null } : {}),
          maxTravelMiles,
          shoppingBoundary: boundary,
          updatedAt: new Date(),
        })
        .where(eq(households.id, householdId))
    }

    if (lat === null || lng === null) {
      throw new ApiError(
        400,
        'Drop your home pin on the map, enter a postal/ZIP code or city, or draw a boundary first.',
        { code: 'MISSING_LOCATION' },
      )
    }

    const discovered = await discoverStoresViaOverpass({
      home: { lat, lng },
      maxTravelMiles,
      boundary,
    })

    const existingStores = await db
      .select()
      .from(localStores)
      .where(eq(localStores.householdId, householdId))

    const existingKeys = new Set(
      existingStores.map(
        (s) =>
          `${s.name.toLowerCase()}::${s.latitude ? Math.round(s.latitude * 100) : 0},${s.longitude ? Math.round(s.longitude * 100) : 0}`,
      ),
    )

    const newlySaved: Array<typeof localStores.$inferSelect> = []
    if (body.saveDiscovered && discovered.length > 0) {
      for (const candidate of discovered) {
        const key = `${candidate.name.toLowerCase()}::${Math.round(candidate.latitude * 100)},${Math.round(candidate.longitude * 100)}`
        if (existingKeys.has(key)) continue
        existingKeys.add(key)

        const [inserted] = await db
          .insert(localStores)
          .values({
            householdId,
            name: candidate.name,
            chainSlug: candidate.chainSlug,
            storeRole: candidate.storeRole,
            approved: false,
            address: candidate.address,
            zipCode: candidate.zipCode,
            latitude: candidate.latitude,
            longitude: candidate.longitude,
            distanceMiles: candidate.distanceMiles,
            websiteUrl: candidate.websiteUrl,
            supportsPickup: candidate.supportsPickup,
            supportsDelivery: candidate.supportsDelivery,
            metadata: { discoveredBy: candidate.source },
          })
          .returning()
        if (inserted) newlySaved.push(inserted)
      }
    }

    let agentNotes: string | null = null
    if (body.useAgent) {
      const boundaryDesc =
        boundary?.mode === 'polygon' && boundary.polygon?.length
          ? `inside the custom drawn ${boundary.polygon.length}-point shopping zone centered near ${lat.toFixed(4)},${lng.toFixed(4)}`
          : `within ${maxTravelMiles} miles of ${zipCode ?? `${lat.toFixed(4)},${lng.toFixed(4)}`}`

      const agentRes = await callAgentsJson<{ response?: string }>('/api/agents/store-scout/turn', {
        method: 'POST',
        body: {
          householdId,
          scope: householdScope(householdId),
          message: `Discover local grocery stores, warehouse clubs, discount grocers, and farmers markets ${boundaryDesc}. Summarize the best options for primary groceries, bulk staples, weekly deals, and local produce.`,
        },
        timeoutMs: 60_000,
      })
      if (agentRes.ok && agentRes.data?.response) {
        agentNotes = agentRes.data.response
      }
    }

    const allStores = await db
      .select()
      .from(localStores)
      .where(eq(localStores.householdId, householdId))

    return apiOk({
      home: { lat, lng, zipCode, maxTravelMiles, boundary },
      discovered,
      savedCount: newlySaved.length,
      stores: allStores,
      seasonalProduce: getSeasonalProduceForMonth(new Date().getMonth() + 1),
      agentNotes,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/stores/discover')
  }
}
