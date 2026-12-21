import type { RequestHandler } from './$types'
import { households, localStores } from '@meal-plan/db'
import { inferCountryFromTimeZone, normalizeCountryCode } from '@meal-plan/domain'
import { eq } from 'drizzle-orm'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { apiOk, handleApiError } from '$lib/server/http'
import { searchLocationsAutocomplete, searchStoreSuggestions } from '$lib/server/stores'

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const q = url.searchParams.get('q')?.trim() ?? ''
    const mode = url.searchParams.get('mode')?.trim() === 'location' ? 'location' : 'stores'

    if (q.length < 2) {
      return apiOk({ mode, locations: [], stores: [] })
    }

    if (mode === 'location') {
      const db = getDb()
      const explicitCountry = normalizeCountryCode(url.searchParams.get('countryCode'))
      let countryCode = explicitCountry
      if (!countryCode) {
        const [hh] = await db
          .select({ countryCode: households.countryCode, timezone: households.timezone })
          .from(households)
          .where(eq(households.id, householdId))
          .limit(1)
        countryCode = normalizeCountryCode(hh?.countryCode) ?? inferCountryFromTimeZone(hh?.timezone)
      }
      const locations = await searchLocationsAutocomplete(q, 6, { countryCode })
      return apiOk({ mode, locations })
    }

    const db = getDb()
    const [household] = await db
      .select()
      .from(households)
      .where(eq(households.id, householdId))
      .limit(1)

    const latParam = Number(url.searchParams.get('lat'))
    const lngParam = Number(url.searchParams.get('lng'))
    const radiusParam = Number(url.searchParams.get('radiusMiles'))

    const lat = Number.isFinite(latParam) && url.searchParams.has('lat') ? latParam : household?.latitude ?? null
    const lng = Number.isFinite(lngParam) && url.searchParams.has('lng') ? lngParam : household?.longitude ?? null
    const maxTravelMiles =
      Number.isFinite(radiusParam) && radiusParam > 0 ? radiusParam : household?.maxTravelMiles ?? 15

    const existing = await db
      .select({
        id: localStores.id,
        name: localStores.name,
        latitude: localStores.latitude,
        longitude: localStores.longitude,
        approved: localStores.approved,
      })
      .from(localStores)
      .where(eq(localStores.householdId, householdId))

    const suggestions = await searchStoreSuggestions({
      query: q,
      home: lat !== null && lng !== null ? { lat, lng } : null,
      maxTravelMiles,
      boundary: household?.shoppingBoundary ?? null,
      limit: 12,
    })

    const enriched = suggestions.map((s) => {
      const match = existing.find(
        (e) =>
          e.name.toLowerCase() === s.name.toLowerCase() &&
          (e.latitude === null ||
            e.longitude === null ||
            (Math.abs(e.latitude - s.latitude) < 0.01 && Math.abs(e.longitude - s.longitude) < 0.01)),
      )
      return {
        ...s,
        existingStoreId: match?.id ?? null,
        alreadyApproved: Boolean(match?.approved),
      }
    })

    return apiOk({ mode, stores: enriched })
  } catch (err) {
    return handleApiError(err, 'GET /api/stores/search')
  }
}
