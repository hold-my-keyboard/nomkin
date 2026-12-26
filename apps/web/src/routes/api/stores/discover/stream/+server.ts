import { randomUUID } from 'node:crypto'
import type { RequestHandler } from './$types'
import { agentConfigs, householdAiProviders, households, localStores } from '@meal-plan/db'
import { inferCountryFromTimeZone, normalizeCountryCode } from '@meal-plan/domain'
import {
  haversineMiles,
  isWithinShoppingBoundary,
  polygonCentroid,
  type ShoppingBoundary,
} from '@meal-plan/stores'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold, requireHouseholdAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { getAgentsAuthHeaders, getAgentsUrl } from '$lib/server/env'
import { handleApiError, ApiError, parseOptionalJsonBody } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'
import {
  computeZoneBoundingBox,
  geocodeZipCode,
  getNonFoodRejectionReason,
  inferChainAndRole,
  normalizeStreetKey,
  queryArcgisStores,
  reverseGeocodeAreaNames,
  seedRegionalStoreCache,
  type DiscoveredStore,
  type FilteredPlaceNotice,
} from '$lib/server/stores'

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

const StreamDiscoverSchema = z.object({
  zipCode: z.string().trim().max(20).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  maxTravelMiles: z.number().positive().max(100).optional(),
  boundary: ShoppingBoundarySchema.optional(),
  useAgent: z.boolean().default(false),
})

interface ActivityPayload {
  id: string
  at: number
  kind: 'geo' | 'scan' | 'search' | 'ai_think' | 'store' | 'filter' | 'note' | 'error'
  title: string
  detail: string
  items?: Array<{ label: string; sub?: string; url?: string }>
}

function normKey(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’'`.,/_-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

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
    const body = await parseOptionalJsonBody(request, StreamDiscoverSchema)
    const db = getDb()

    const [household] = await db
      .select()
      .from(households)
      .where(eq(households.id, householdId))
      .limit(1)

    if (!household) throw new ApiError(404, 'Household not found')

    const encoder = new TextEncoder()

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false
        const safeEnqueue = (chunk: string) => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(chunk))
          } catch {
            closed = true
          }
        }
        const send = (event: string, data: unknown) => {
          safeEnqueue(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        }
        const emitActivity = (
          kind: ActivityPayload['kind'],
          title: string,
          detail: string,
          items?: ActivityPayload['items'],
          stableId?: string,
        ) => {
          send('activity', {
            id: stableId ?? randomUUID(),
            at: Date.now(),
            kind,
            title,
            detail,
            ...(items && items.length > 0 ? { items } : {}),
          } satisfies ActivityPayload)
        }

        const heartbeat = setInterval(() => {
          safeEnqueue(': keepalive\n\n')
        }, 2500)

        const startedAll = Date.now()
        try {
          // STEP 1: Resolve location, drawn polygon & towns inside region
          send('step', {
            id: 'geo',
            label: 'Resolving Selected Map Region',
            status: 'running',
            detail: 'Checking home pin, boundary coordinates & local towns...',
          })

          const zipCode = (isHouseholdAdmin ? body.zipCode : null) || household.zipCode || null
          const maxTravelMiles = (isHouseholdAdmin ? body.maxTravelMiles : undefined) ?? household.maxTravelMiles ?? 15
          const boundary: ShoppingBoundary | null =
            isHouseholdAdmin && body.boundary !== undefined ? body.boundary : (household.shoppingBoundary ?? null)

          let lat = (isHouseholdAdmin ? body.latitude : null) ?? household.latitude ?? null
          let lng = (isHouseholdAdmin ? body.longitude : null) ?? household.longitude ?? null
          let geocodedAddress: string | null | undefined

          if ((lat === null || lng === null) && boundary?.mode === 'polygon' && boundary.polygon?.length) {
            const c = polygonCentroid(boundary.polygon)
            if (c) {
              lat = c.lat
              lng = c.lng
            }
          }

          const effectiveCountry =
            normalizeCountryCode(household.countryCode) ?? inferCountryFromTimeZone(household.timezone)

          if ((lat === null || lng === null) && zipCode) {
            const geo = await geocodeZipCode(zipCode, { countryCode: effectiveCountry })
            if (geo) {
              lat = geo.lat
              lng = geo.lng
              geocodedAddress = geo.displayName?.trim().slice(0, 240) || null
            }
          }

          if (lat === null || lng === null) {
            send('step', {
              id: 'geo',
              label: 'Resolving Selected Map Region',
              status: 'error',
              detail: 'No home pin, postal/ZIP code, or drawn boundary provided.',
            })
            send('error', { message: 'Set a home location or draw a boundary on the map first.' })
            return
          }

          const home = { lat, lng }
          const coordsChanged = lat !== household.latitude || lng !== household.longitude
          const [areaNames] = await Promise.all([
            reverseGeocodeAreaNames(home, boundary),
            isHouseholdAdmin
              ? db
                  .update(households)
                  .set({
                    ...(zipCode ? { zipCode } : {}),
                    latitude: lat,
                    longitude: lng,
                    ...(geocodedAddress !== undefined
                      ? { homeAddress: geocodedAddress }
                      : coordsChanged
                        ? { homeAddress: null }
                        : {}),
                    maxTravelMiles,
                    ...(body.boundary !== undefined ? { shoppingBoundary: boundary } : {}),
                    updatedAt: new Date(),
                  })
                  .where(eq(households.id, householdId))
              : Promise.resolve(),
          ])

          const areaLabel = areaNames.length > 0 ? areaNames.join(' · ') : zipCode ? `Postal ${zipCode}` : `${lat.toFixed(4)}, ${lng.toFixed(4)}`
          const zoneSummary =
            boundary?.mode === 'polygon' && boundary.polygon && boundary.polygon.length >= 3
              ? `Custom drawn zone covering ${areaLabel}`
              : `${boundary?.radiusMiles ?? maxTravelMiles}-mile radius around ${areaLabel}`

          send('step', {
            id: 'geo',
            label: 'Resolving Selected Map Region',
            status: 'done',
            detail: zoneSummary,
            elapsedMs: Date.now() - startedAll,
          })
          emitActivity('geo', 'Mapped selected shopping region', zoneSummary)

          const existingStores = await db
            .select({
              id: localStores.id,
              name: localStores.name,
              latitude: localStores.latitude,
              longitude: localStores.longitude,
              approved: localStores.approved,
            })
            .from(localStores)
            .where(eq(localStores.householdId, householdId))

          const bb = computeZoneBoundingBox(home, maxTravelMiles, boundary)
          const seenNameCoord = new Set<string>()
          const seenStreet = new Set<string>()
          const seenFiltered = new Set<string>()
          let emittedCount = 0
          let newCount = 0
          let filteredCount = 0
          const emittedStores: Array<
            DiscoveredStore & { existingStoreId: string | null; alreadyApproved: boolean }
          > = []

          const emitFiltered = (notice: FilteredPlaceNotice) => {
            const fk = `${normKey(notice.name)}:${normKey(notice.address ?? '')}`
            if (seenFiltered.has(fk)) return
            seenFiltered.add(fk)
            filteredCount += 1
            send('filtered', notice)
          }

          const emitCandidate = (raw: {
            name: string
            elLat: number
            elLng: number
            address: string | null
            zipCode: string | null
            websiteUrl: string | null
            tags: Record<string, string>
            arcgisType?: string
            aiReason?: string | null
            source: DiscoveredStore['source']
          }): boolean => {
            if (emittedCount >= 140) return false
            const cleanName = raw.name.trim()
            if (!cleanName || !Number.isFinite(raw.elLat) || !Number.isFinite(raw.elLng)) return false

            const pt = { lat: raw.elLat, lng: raw.elLng }
            if (!isWithinShoppingBoundary(home, pt, maxTravelMiles, boundary)) return false

            const rejectReason = getNonFoodRejectionReason(cleanName, raw.tags, {
              arcgisType: raw.arcgisType,
            })
            if (rejectReason) {
              emitFiltered({
                name: cleanName,
                reason: rejectReason,
                address: raw.address,
                source: raw.source,
              })
              return false
            }

            const nName = normKey(cleanName)
            const nameCoordKey = `${nName}@${Math.round(raw.elLat * 80)},${Math.round(raw.elLng * 80)}`
            if (seenNameCoord.has(nameCoordKey)) return false

            const streetKey = normalizeStreetKey(raw.address)
            if (streetKey && seenStreet.has(streetKey)) return false

            seenNameCoord.add(nameCoordKey)
            if (streetKey) seenStreet.add(streetKey)

            const inferred = inferChainAndRole(cleanName, raw.tags)
            const match = existingStores.find((s) => {
              const sNorm = normKey(s.name)
              const sameName = sNorm === nName || sNorm.includes(nName) || nName.includes(sNorm)
              const nearCoord =
                s.latitude !== null &&
                s.longitude !== null &&
                Math.abs(s.latitude - raw.elLat) < 0.008 &&
                Math.abs(s.longitude - raw.elLng) < 0.008
              return (sameName && (s.latitude === null || nearCoord)) || (nearCoord && sameName)
            })

            const candidate: DiscoveredStore & {
              existingStoreId: string | null
              alreadyApproved: boolean
            } = {
              name: cleanName,
              chainSlug: inferred.chainSlug,
              storeRole: inferred.storeRole,
              address: raw.address,
              zipCode: raw.zipCode,
              latitude: raw.elLat,
              longitude: raw.elLng,
              distanceMiles: haversineMiles(home, pt),
              websiteUrl: raw.websiteUrl,
              supportsPickup: inferred.supportsPickup,
              supportsDelivery: inferred.supportsDelivery,
              insideBoundary: true,
              aiReason: raw.aiReason ?? null,
              source: raw.source,
              existingStoreId: match?.id ?? null,
              alreadyApproved: Boolean(match?.approved),
            }

            emittedCount += 1
            if (!match) newCount += 1
            emittedStores.push(candidate)
            send('store', { store: candidate, index: emittedCount })
            return true
          }

          // STEP 2 & 3 IN PARALLEL: Supermarkets/Clubs + Farmers Markets/Orchards/Butchers
          const scanStart = Date.now()
          send('step', {
            id: 'chains',
            label: 'Scanning Supermarkets, Groceries & Warehouse Clubs',
            status: 'running',
            detail: 'Querying grocery directory, big-box supermarkets & warehouse clubs inside your polygon...',
          })
          send('step', {
            id: 'markets',
            label: 'Scanning Markets, Butchers, Convenience & Drugstores',
            status: 'running',
            detail: 'Checking farmers markets, orchards, butchers, gas-food marts, CVS, Walgreens & dollar markets...',
          })

          let chainsAdded = 0
          let marketsAdded = 0

          const regionalPrimarySweeps: Array<{ label: string; promise: ReturnType<typeof queryArcgisStores> }> =
            effectiveCountry === 'MX'
              ? [
                  { label: 'Soriana', promise: queryArcgisStores({ singleLine: 'Soriana', bb, center: home, maxLocations: 8 }) },
                  { label: 'Chedraui', promise: queryArcgisStores({ singleLine: 'Chedraui', bb, center: home, maxLocations: 8 }) },
                  { label: 'Bodega Aurrera', promise: queryArcgisStores({ singleLine: 'Bodega Aurrera', bb, center: home, maxLocations: 8 }) },
                  { label: 'La Comer / Fresko', promise: queryArcgisStores({ singleLine: 'Fresko', bb, center: home, maxLocations: 6 }) },
                  { label: 'Walmart', promise: queryArcgisStores({ singleLine: 'Walmart', bb, center: home, maxLocations: 8 }) },
                  { label: 'Costco', promise: queryArcgisStores({ singleLine: 'Costco', bb, center: home, maxLocations: 5 }) },
                  { label: "Sam's Club", promise: queryArcgisStores({ singleLine: "Sam's Club", bb, center: home, maxLocations: 5 }) },
                  { label: 'City Club', promise: queryArcgisStores({ singleLine: 'City Club', bb, center: home, maxLocations: 5 }) },
                  { label: 'H-E-B', promise: queryArcgisStores({ singleLine: 'H-E-B', bb, center: home, maxLocations: 6 }) },
                ]
              : effectiveCountry === 'US' || !effectiveCountry
                ? [
                    { label: 'Costco', promise: queryArcgisStores({ singleLine: 'Costco', bb, center: home, maxLocations: 5 }) },
                    { label: "Sam's Club", promise: queryArcgisStores({ singleLine: "Sam's Club", bb, center: home, maxLocations: 5 }) },
                    { label: "BJ's Wholesale", promise: queryArcgisStores({ singleLine: "BJ's Wholesale", bb, center: home, maxLocations: 5 }) },
                    { label: 'Target', promise: queryArcgisStores({ singleLine: 'Target', bb, center: home, maxLocations: 6 }) },
                    { label: 'Food Lion', promise: queryArcgisStores({ singleLine: 'Food Lion', bb, center: home, maxLocations: 6 }) },
                    { label: 'Lidl', promise: queryArcgisStores({ singleLine: 'Lidl', bb, center: home, maxLocations: 4 }) },
                    { label: 'Whole Foods / Trader Joe', promise: queryArcgisStores({ singleLine: 'Whole Foods', bb, center: home, maxLocations: 4 }) },
                  ]
                : [
                    { label: 'Costco', promise: queryArcgisStores({ singleLine: 'Costco', bb, center: home, maxLocations: 5 }) },
                    { label: 'Walmart', promise: queryArcgisStores({ singleLine: 'Walmart', bb, center: home, maxLocations: 6 }) },
                    { label: 'Aldi', promise: queryArcgisStores({ singleLine: 'Aldi', bb, center: home, maxLocations: 6 }) },
                    { label: 'Lidl', promise: queryArcgisStores({ singleLine: 'Lidl', bb, center: home, maxLocations: 6 }) },
                    { label: 'Carrefour', promise: queryArcgisStores({ singleLine: 'Carrefour', bb, center: home, maxLocations: 6 }) },
                  ]

          const primarySweeps: Array<{ label: string; promise: ReturnType<typeof queryArcgisStores> }> = [
            { label: 'Grocery Directory', promise: queryArcgisStores({ category: 'Grocery', bb, center: home, maxLocations: 50 }) },
            { label: 'Big-Box Supercenters', promise: queryArcgisStores({ category: 'Department Store', bb, center: home, maxLocations: 25 }) },
            ...regionalPrimarySweeps,
          ]

          const regionalMarketSweeps: Array<{ label: string; promise: ReturnType<typeof queryArcgisStores> }> =
            effectiveCountry === 'MX'
              ? [
                  { label: 'Tiendas 3B', promise: queryArcgisStores({ singleLine: 'Tiendas 3B', bb, center: home, maxLocations: 8 }) },
                  { label: 'Farmacias Guadalajara', promise: queryArcgisStores({ singleLine: 'Farmacias Guadalajara', bb, center: home, maxLocations: 8 }) },
                  { label: 'OXXO', promise: queryArcgisStores({ singleLine: 'OXXO', bb, center: home, maxLocations: 8 }) },
                  { label: 'Mercados Locales', promise: queryArcgisStores({ singleLine: 'Mercado', bb, center: home, maxLocations: 12 }) },
                ]
              : effectiveCountry === 'US' || !effectiveCountry
                ? [
                    { label: 'Handy Mart / Sheetz / 7-Eleven', promise: queryArcgisStores({ singleLine: 'Handy Mart', bb, center: home, maxLocations: 8 }) },
                    { label: 'Sheetz', promise: queryArcgisStores({ singleLine: 'Sheetz', bb, center: home, maxLocations: 8 }) },
                    { label: 'CVS / Walgreens / Dollar Markets', promise: queryArcgisStores({ singleLine: 'CVS', bb, center: home, maxLocations: 8 }) },
                    { label: 'Walgreens', promise: queryArcgisStores({ singleLine: 'Walgreens', bb, center: home, maxLocations: 8 }) },
                    { label: 'Dollar General', promise: queryArcgisStores({ singleLine: 'Dollar General', bb, center: home, maxLocations: 10 }) },
                  ]
                : []

          const marketSweeps: Array<{ label: string; promise: ReturnType<typeof queryArcgisStores> }> = [
            { label: 'Farmers Markets & Local Markets', promise: queryArcgisStores({ category: 'Market', bb, center: home, maxLocations: 40 }) },
            { label: 'Butchers & Specialty Food', promise: queryArcgisStores({ category: 'Food and Beverage Shop', bb, center: home, maxLocations: 25 }) },
            { label: 'Orchards & Farm Stands', promise: queryArcgisStores({ category: 'Farm', bb, center: home, maxLocations: 30 }) },
            { label: 'Convenience & Grab-and-Go Food', promise: queryArcgisStores({ category: 'Convenience Store', bb, center: home, maxLocations: 40 }) },
            ...regionalMarketSweeps,
          ]

          const runPrimary = Promise.all(
            primarySweeps.map(async ({ label, promise }) => {
              const res = await promise
              let addedHere = 0
              const addedNames: string[] = []
              const sortedValid = [...res.valid].sort(
                (a, b) =>
                  haversineMiles(home, { lat: a.elLat, lng: a.elLng }) -
                  haversineMiles(home, { lat: b.elLat, lng: b.elLng }),
              )
              for (const item of sortedValid) {
                if (emitCandidate(item)) {
                  addedHere += 1
                  chainsAdded += 1
                  addedNames.push(item.name)
                }
              }
              let rejectedInside = 0
              for (const r of res.rejected) {
                if (
                  typeof r.latitude === 'number' &&
                  typeof r.longitude === 'number' &&
                  !isWithinShoppingBoundary(home, { lat: r.latitude, lng: r.longitude }, maxTravelMiles, boundary)
                ) {
                  continue
                }
                emitFiltered(r)
                rejectedInside += 1
              }
              if (addedHere > 0) {
                emitActivity(
                  'scan',
                  `${label}: +${addedHere} store${addedHere === 1 ? '' : 's'}`,
                  addedNames.slice(0, 5).join(', ') + (addedNames.length > 5 ? ` +${addedNames.length - 5} more` : ''),
                  rejectedInside > 0
                    ? [{ label: `Skipped ${rejectedInside} non-grocery places inside your zone` }]
                    : undefined,
                )
              }
            }),
          ).then(() => {
            send('step', {
              id: 'chains',
              label: 'Scanning Supermarkets, Groceries & Warehouse Clubs',
              status: 'done',
              detail: `Found ${chainsAdded} supermarkets, grocers & warehouse clubs (${filteredCount} non-grocery skipped)`,
              elapsedMs: Date.now() - scanStart,
            })
          })

          const runMarkets = Promise.all(
            marketSweeps.map(async ({ label, promise }) => {
              const res = await promise
              let addedHere = 0
              const addedNames: string[] = []
              const sortedValid = [...res.valid].sort(
                (a, b) =>
                  haversineMiles(home, { lat: a.elLat, lng: a.elLng }) -
                  haversineMiles(home, { lat: b.elLat, lng: b.elLng }),
              )
              for (const item of sortedValid) {
                if (emitCandidate(item)) {
                  addedHere += 1
                  marketsAdded += 1
                  addedNames.push(item.name)
                }
              }
              for (const r of res.rejected) {
                if (
                  typeof r.latitude === 'number' &&
                  typeof r.longitude === 'number' &&
                  !isWithinShoppingBoundary(home, { lat: r.latitude, lng: r.longitude }, maxTravelMiles, boundary)
                ) {
                  continue
                }
                emitFiltered(r)
              }
              if (addedHere > 0) {
                emitActivity(
                  'scan',
                  `${label}: +${addedHere} found`,
                  addedNames.slice(0, 5).join(', ') + (addedNames.length > 5 ? ` +${addedNames.length - 5} more` : ''),
                )
              }
            }),
          ).then(() => {
            send('step', {
              id: 'markets',
              label: 'Scanning Markets, Butchers, Convenience & Drugstores',
              status: 'done',
              detail:
                marketsAdded > 0
                  ? `Added ${marketsAdded} local markets, convenience marts & drugstores (${emittedCount} total)`
                  : `Checked local markets, convenience marts & drugstores (${emittedCount} stores total)`,
              elapsedMs: Date.now() - scanStart,
            })
          })

          await Promise.all([runPrimary, runMarkets])

          // STEP 4: Real-Time Streaming AI Store Scout (Web Verification & Missing Store Hunt)
          let agentNotes: string | null = null
          if (body.useAgent) {
            const aiStart = Date.now()
            send('step', {
              id: 'ai',
              label: 'AI Store Scout — Live Verification & Web Search',
              status: 'running',
              detail: 'Starting AI Store Scout to check for missing local grocers & prune non-food listings...',
            })

            const mapListSummary = emittedStores
              .slice(0, 55)
              .map((s) => `${s.name} (${s.storeRole})`)
              .join(', ')

            // Pick a fast/non-reasoning model from the household provider's OWN live-discovered model list (never hardcoded)
            let fastModelOverride: { provider?: string; model?: string } = {}
            try {
              const [cfg] = await db
                .select({ providerId: agentConfigs.providerId })
                .from(agentConfigs)
                .where(eq(agentConfigs.agentId, 'store-scout'))
                .limit(1)
              const targetProviderId = cfg?.providerId ?? 'xai'
              const [hhProv] = await db
                .select({
                  providerId: householdAiProviders.providerId,
                  configJson: householdAiProviders.configJson,
                })
                .from(householdAiProviders)
                .where(
                  and(
                    eq(householdAiProviders.householdId, householdId),
                    eq(householdAiProviders.providerId, targetProviderId),
                    eq(householdAiProviders.enabled, true),
                  ),
                )
                .limit(1)
              const discoveredIds = (hhProv?.configJson as { modelIds?: string[] } | null)?.modelIds ?? []
              const fastId = discoveredIds.find((id) => /non-reasoning|flash|mini|haiku|fast/i.test(id))
              if (fastId && hhProv?.providerId) {
                fastModelOverride = { provider: hhProv.providerId, model: fastId }
              }
            } catch {
              // Keep agent's default configured model
            }

            const scoutPrompt = `FAST MAP DISCOVERY MODE for ${zoneSummary} (${areaLabel}).
Already found ${emittedStores.length} stores inside the drawn polygon:
${mapListSummary || '(none)'}

Execute in 3 fast steps:
1. Run 2 focused \`search_web\` queries for notable grocery stores, supermarkets, Asian/international markets, discount/Amish grocers, orchards, and farmers markets in ${areaLabel} to catch anything missing from the list above.
2. Call \`report_discovered_store\` for up to 6 real grocery/food stores NOT already in the list above — pass name, city, state, storeRole, and a short reason (only include street address if shown in results; our geocoder automatically verifies coordinates and polygon membership!). Also call \`flag_non_grocery_stores\` if any entry above is clearly NOT a consumer grocery/food store (e.g. processing facility, bakery/cafe, non-retail). Do NOT search again after step 2.
3. Finish with 4 short bullets: Best Primary, Best Bulk, Best Deals, Best Local Produce/Butcher.`

            try {
              const agentRes = await fetch(`${getAgentsUrl()}/api/agents/store-scout/turn/stream`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Accept: 'text/event-stream',
                  ...getAgentsAuthHeaders(),
                },
                body: JSON.stringify({
                  householdId,
                  scope: householdScope(householdId),
                  message: scoutPrompt,
                  maxSteps: 5,
                  allowedTools: ['search_web', 'report_discovered_store', 'flag_non_grocery_stores'],
                  sessionOverrides: {
                    effort: 'off',
                    maxTokens: 1500,
                    model: { ...fastModelOverride, effort: 'off', maxTokens: 1500 },
                    systemPrompt:
                      'FAST MAP DISCOVERY MODE: Be fast and decisive. Strictly real consumer grocery stores, warehouse clubs, farmers markets, orchards, and butchers. Never crawl websites with Playwright or search for weekly coupons during discovery.',
                  },
                }),
                signal: AbortSignal.timeout(60_000),
              })

              if (!agentRes.ok || !agentRes.body) {
                const errJson = (await agentRes.json().catch(() => ({}))) as { error?: string }
                throw new Error(errJson.error ?? `Agents service returned HTTP ${agentRes.status}`)
              }

              const reader = agentRes.body.getReader()
              const decoder = new TextDecoder()
              let buf = ''
              let aiFoundCount = 0
              let aiRemovedCount = 0
              let aiSearches = 0

              while (true) {
                const { done, value } = await reader.read()
                if (done) break
                buf += decoder.decode(value, { stream: true })
                let idx = buf.indexOf('\n\n')
                while (idx !== -1) {
                  const frame = buf.slice(0, idx)
                  buf = buf.slice(idx + 2)
                  idx = buf.indexOf('\n\n')

                  let evName = 'message'
                  const dataLines: string[] = []
                  for (const line of frame.split('\n')) {
                    if (line.startsWith('event:')) evName = line.slice(6).trim()
                    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
                  }
                  if (!dataLines.length) continue
                  const payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>

                  if (evName === 'model_start') {
                    const stepNum = Number(payload.step ?? 1)
                    const model = String(payload.model ?? 'AI')
                    const msg =
                      stepNum === 1
                        ? `Analyzing ${emittedStores.length} map pins & planning local web search (${model})...`
                        : `Reviewing web results & verifying stores (step ${stepNum}, ${model})...`
                    send('step', {
                      id: 'ai',
                      label: 'AI Store Scout — Live Verification & Web Search',
                      status: 'running',
                      detail: msg,
                    })
                    emitActivity('ai_think', `AI Scout step ${stepNum} (${model})`, msg)
                  } else if (evName === 'thinking') {
                    const stepNum = Number(payload.step ?? 1)
                    const snippet = String(payload.text ?? '').replace(/\s+/g, ' ').trim()
                    if (snippet) {
                      send('step', {
                        id: 'ai',
                        label: 'AI Store Scout — Live Verification & Web Search',
                        status: 'running',
                        detail: `Thinking: ${snippet.slice(0, 140)}${snippet.length > 140 ? '…' : ''}`,
                      })
                      emitActivity(
                        'ai_think',
                        `AI Reasoning (step ${stepNum})`,
                        snippet.slice(0, 280),
                        undefined,
                        `ai-think-step-${stepNum}`,
                      )
                    }
                  } else if (evName === 'tool_start') {
                    const tName = String(payload.name ?? '')
                    const tArgs = (payload.args ?? {}) as Record<string, unknown>
                    if (tName === 'search_web') {
                      aiSearches += 1
                      const qStr = String(tArgs.query ?? '')
                      send('step', {
                        id: 'ai',
                        label: 'AI Store Scout — Live Verification & Web Search',
                        status: 'running',
                        detail: `Searching web: "${qStr}"`,
                      })
                      emitActivity('search', `Searching web`, `"${qStr}"`)
                    } else if (tName === 'report_discovered_store') {
                      const sName = String(tArgs.name ?? 'store')
                      send('step', {
                        id: 'ai',
                        label: 'AI Store Scout — Live Verification & Web Search',
                        status: 'running',
                        detail: `Geocoding & verifying "${sName}" inside your drawn zone...`,
                      })
                    } else if (tName === 'flag_non_grocery_stores') {
                      send('step', {
                        id: 'ai',
                        label: 'AI Store Scout — Live Verification & Web Search',
                        status: 'running',
                        detail: 'Filtering out non-grocery entries...',
                      })
                    }
                  } else if (evName === 'tool_end') {
                    const tName = String(payload.name ?? '')
                    const summary = String(payload.summary ?? '')
                    const durMs = Number(payload.durationMs ?? 0)
                    if (tName === 'search_web') {
                      const rawObj = (payload.raw ?? {}) as {
                        hits?: Array<{ title?: string; url?: string; snippet?: string }>
                        results?: Array<{ title?: string; url?: string; snippet?: string }>
                      }
                      const rawList = rawObj.hits ?? rawObj.results ?? []
                      const items = rawList.slice(0, 5).map((r) => ({
                        label: r.title || r.url || 'Result',
                        sub: r.snippet?.slice(0, 140),
                        url: r.url,
                      }))
                      emitActivity(
                        'search',
                        `${summary} (${durMs}ms)`,
                        items.length > 0 ? `Top ${items.length} local web sources (click to expand)` : 'No web results returned',
                        items,
                      )
                    } else if (tName === 'report_discovered_store' && !payload.ok) {
                      emitActivity('filter', 'Skipped outside-zone suggestion', summary)
                    }
                  } else if (evName === 'store_found') {
                    const s = payload.store as {
                      name: string
                      latitude: number
                      longitude: number
                      address: string | null
                      zipCode: string | null
                      websiteUrl: string | null
                      storeRole: DiscoveredStore['storeRole']
                      reason?: string | null
                    }
                    const added = emitCandidate({
                      name: s.name,
                      elLat: s.latitude,
                      elLng: s.longitude,
                      address: s.address,
                      zipCode: s.zipCode,
                      websiteUrl: s.websiteUrl,
                      tags:
                        s.storeRole === 'farmers_market'
                          ? { amenity: 'marketplace' }
                          : s.storeRole === 'specialty'
                            ? { shop: 'butcher' }
                            : { shop: 'supermarket' },
                      aiReason: s.reason ?? 'Found by AI Store Scout',
                      source: 'store-scout',
                    })
                    if (added) {
                      aiFoundCount += 1
                      emitActivity(
                        'store',
                        `AI Found: ${s.name}`,
                        [s.address, s.reason].filter(Boolean).join(' — ') || 'Verified inside your selected zone',
                      )
                    }
                  } else if (evName === 'stores_rejected') {
                    const entries = (payload.entries ?? []) as Array<{ name: string; reason: string }>
                    for (const entry of entries) {
                      const targetNorm = normKey(entry.name)
                      const matchIdx = emittedStores.findIndex(
                        (st) => normKey(st.name) === targetNorm || normKey(st.name).includes(targetNorm),
                      )
                      if (matchIdx >= 0) {
                        const removed = emittedStores[matchIdx]!
                        emittedStores.splice(matchIdx, 1)
                        emittedCount = Math.max(0, emittedCount - 1)
                        aiRemovedCount += 1
                        send('remove_store', {
                          name: removed.name,
                          latitude: removed.latitude,
                          longitude: removed.longitude,
                          reason: entry.reason,
                        })
                        emitFiltered({
                          name: removed.name,
                          reason: `AI Scout: ${entry.reason}`,
                          address: removed.address,
                          source: 'store-scout',
                        })
                      }
                    }
                    if (entries.length > 0) {
                      emitActivity(
                        'filter',
                        `AI pruned ${entries.length} non-grocery listing${entries.length === 1 ? '' : 's'}`,
                        entries.map((e) => `${e.name} (${e.reason})`).join(' · '),
                      )
                    }
                  } else if (evName === 'done') {
                    const ok = Boolean(payload.ok)
                    if (ok && typeof payload.response === 'string' && payload.response.trim()) {
                      agentNotes = payload.response.trim()
                    } else if (!ok && typeof payload.error === 'string') {
                      throw new Error(payload.error)
                    }
                  } else if (evName === 'error') {
                    throw new Error(String(payload.message ?? 'AI Store Scout error'))
                  }
                }
              }

              const aiSummaryParts = [
                aiSearches > 0 ? `${aiSearches} web search${aiSearches === 1 ? '' : 'es'}` : null,
                aiFoundCount > 0 ? `+${aiFoundCount} new store${aiFoundCount === 1 ? '' : 's'} added` : null,
                aiRemovedCount > 0 ? `${aiRemovedCount} non-grocery removed` : null,
              ].filter(Boolean)

              send('step', {
                id: 'ai',
                label: 'AI Store Scout — Live Verification & Web Search',
                status: 'done',
                detail:
                  aiSummaryParts.length > 0
                    ? `Complete — ${aiSummaryParts.join(' · ')}`
                    : 'Verified map stores & prepared local recommendations',
                elapsedMs: Date.now() - aiStart,
              })
              emitActivity('note', 'AI Store Scout complete', aiSummaryParts.join(' · ') || 'Local store brief ready')
            } catch (aiErr) {
              const msg = aiErr instanceof Error ? aiErr.message : String(aiErr)
              send('step', {
                id: 'ai',
                label: 'AI Store Scout — Live Verification & Web Search',
                status: 'error',
                detail: msg,
                elapsedMs: Date.now() - aiStart,
              })
              emitActivity('error', 'AI Store Scout warning', `${msg} — keeping ${emittedCount} verified map stores`)
            }
          }

          if (emittedStores.length > 0) {
            seedRegionalStoreCache(home, maxTravelMiles, emittedStores)
          }

          send('done', {
            home: { lat, lng, zipCode, maxTravelMiles, boundary },
            areaLabel,
            totalFound: emittedCount,
            newCount,
            filteredCount,
            agentNotes,
            elapsedMs: Date.now() - startedAll,
          })
        } catch (err) {
          send('error', { message: err instanceof Error ? err.message : 'Discovery failed' })
        } finally {
          clearInterval(heartbeat)
          if (!closed) {
            closed = true
            try {
              controller.close()
            } catch {
              // Already closed
            }
          }
        }
      },
    })

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/stores/discover/stream')
  }
}
