import { describe, expect, test } from 'bun:test'
import {
  geocodePostalCode,
  getNonFoodRejectionReason,
  inferChainAndRole,
  searchLocationsAutocomplete,
} from '../src/lib/server/stores'

describe('International Geocoding & Mexican Grocery Store Discovery', () => {
  test('geocodePostalCode scopes to Mexico (MEX/mx) instead of forcing USA when countryCode is MX', async () => {
    const requestedUrls: string[] = []
    const fakeFetch: typeof fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      requestedUrls.push(url)
      if (url.includes('geocode.arcgis.com')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                address: '44100, Guadalajara, Jalisco, MEX',
                location: { x: -103.3496, y: 20.6736 },
                attributes: { Country: 'MEX' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('[]', { status: 200 })
    }) as unknown as typeof fetch

    const hit = await geocodePostalCode('44100', { countryCode: 'MX', fetchImpl: fakeFetch })
    expect(hit).not.toBeNull()
    expect(hit!.lat).toBeCloseTo(20.6736, 3)
    expect(hit!.lng).toBeCloseTo(-103.3496, 3)
    expect(hit!.countryCode).toBe('MX')
    expect(requestedUrls[0]).toContain('countryCode=MEX')
    expect(requestedUrls[0]).not.toContain('countryCode=USA')
  })

  test('geocodePostalCode falls back to Nominatim with countrycodes=mx and omits US lock when global', async () => {
    const requestedUrls: string[] = []
    const fakeFetch: typeof fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      requestedUrls.push(url)
      if (url.includes('geocode.arcgis.com')) {
        return new Response(JSON.stringify({ candidates: [] }), { status: 200 })
      }
      return new Response(
        JSON.stringify([
          {
            lat: '20.6736',
            lon: '-103.3496',
            display_name: '44100, Guadalajara, Jalisco, México',
            address: { country_code: 'mx' },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const mxHit = await geocodePostalCode('44100', { countryCode: 'MX', fetchImpl: fakeFetch })
    expect(mxHit?.countryCode).toBe('MX')
    const nominatimUrl = requestedUrls.find((u) => u.includes('nominatim'))!
    expect(nominatimUrl).toContain('postalcode=44100')
    expect(nominatimUrl).toContain('countrycodes=mx')

    requestedUrls.length = 0
    await geocodePostalCode('Guadalajara, Jalisco', { fetchImpl: fakeFetch })
    expect(requestedUrls[0]).not.toContain('countryCode=USA')
    expect(requestedUrls[1]).not.toContain('countrycodes=us')
  })

  test('searchLocationsAutocomplete returns non-US results and prioritizes preferred country', async () => {
    const fakeFetch: typeof fetch = (async () => {
      return new Response(
        JSON.stringify({
          features: [
            {
              geometry: { coordinates: [-3.1641, 40.6337] },
              properties: {
                name: 'Guadalajara',
                state: 'Castile-La Mancha',
                country: 'Spain',
                countrycode: 'ES',
                postcode: '19001',
              },
            },
            {
              geometry: { coordinates: [-103.3496, 20.6736] },
              properties: {
                name: 'Guadalajara',
                state: 'Jalisco',
                country: 'Mexico',
                countrycode: 'MX',
                postcode: '44100',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const results = await searchLocationsAutocomplete('Guadalajara', 6, {
      countryCode: 'MX',
      fetchImpl: fakeFetch,
    })
    expect(results.length).toBe(2)
    expect(results[0]?.countryCode).toBe('MX')
    expect(results[0]?.zipCode).toBe('44100')
    expect(results[1]?.countryCode).toBe('ES')
  })

  test('recognizes and accepts Mexican & Guadalajara grocery chains and markets', () => {
    expect(inferChainAndRole('Soriana Híper Plaza Patria').storeRole).toBe('primary')
    expect(inferChainAndRole('Chedraui Selecto').storeRole).toBe('primary')
    expect(inferChainAndRole('Bodega Aurrera Express').storeRole).toBe('deals')
    expect(inferChainAndRole('Tiendas 3B').storeRole).toBe('deals')
    expect(inferChainAndRole('City Club Guadalajara').storeRole).toBe('bulk')
    expect(inferChainAndRole('Mercado de Abastos Guadalajara').storeRole).toBe('farmers_market')
    expect(inferChainAndRole('Tianguis del Sol').storeRole).toBe('farmers_market')
    expect(inferChainAndRole('Farmacias Guadalajara').storeRole).toBe('specialty')
    expect(inferChainAndRole('OXXO Chapultepec').storeRole).toBe('specialty')
    expect(inferChainAndRole('Carnicería San Juan').storeRole).toBe('specialty')

    // Ensure non-food filter does NOT reject Mexican chains (even with "Plaza" or pharmacy arcgisType)
    expect(getNonFoodRejectionReason('Soriana Híper Plaza Patria', {}, { arcgisType: 'Grocery' })).toBeNull()
    expect(getNonFoodRejectionReason('Farmacias Guadalajara', {}, { arcgisType: 'Pharmacy' })).toBeNull()
    expect(getNonFoodRejectionReason('Bodega Aurrera', {}, { arcgisType: 'Department Store' })).toBeNull()
    expect(getNonFoodRejectionReason('OXXO', {}, { arcgisType: 'Convenience Store' })).toBeNull()
  })

  test('uses whole-word matching for Alsuper and Super Che without misclassifying unrelated stores', () => {
    expect(inferChainAndRole('Alsuper')).toEqual({
      chainSlug: 'alsuper',
      storeRole: 'primary',
      supportsPickup: true,
      supportsDelivery: true,
    })
    expect(inferChainAndRole('Al Super')).toEqual({
      chainSlug: 'al-super',
      storeRole: 'primary',
      supportsPickup: true,
      supportsDelivery: true,
    })
    expect(inferChainAndRole('Super Che')).toEqual({
      chainSlug: 'chedraui',
      storeRole: 'primary',
      supportsPickup: true,
      supportsDelivery: true,
    })
    expect(inferChainAndRole('SuperChe')).toEqual({
      chainSlug: 'chedraui',
      storeRole: 'primary',
      supportsPickup: true,
      supportsDelivery: true,
    })

    expect(inferChainAndRole('Local Supermarket')).toEqual({
      chainSlug: 'local-supermarket',
      storeRole: 'primary',
      supportsPickup: false,
      supportsDelivery: false,
    })
    expect(inferChainAndRole('Central Supermarket')).toEqual({
      chainSlug: 'central-supermarket',
      storeRole: 'primary',
      supportsPickup: false,
      supportsDelivery: false,
    })
    expect(inferChainAndRole('Natural Superfoods')).toEqual({
      chainSlug: 'natural-superfoods',
      storeRole: 'primary',
      supportsPickup: false,
      supportsDelivery: false,
    })
    expect(inferChainAndRole('Super Cheap Groceries')).toEqual({
      chainSlug: 'super-cheap-groceries',
      storeRole: 'primary',
      supportsPickup: false,
      supportsDelivery: false,
    })
  })

  test('classifies specialty farm/butcher/deli stores as specialty while Mexican public markets stay farmers_market', () => {
    expect(inferChainAndRole('Smith Farm Meats')).toEqual({
      chainSlug: 'smith-farm-meats',
      storeRole: 'specialty',
      supportsPickup: false,
      supportsDelivery: false,
    })
    expect(inferChainAndRole('Homestead Butcher')).toEqual({
      chainSlug: 'homestead-butcher',
      storeRole: 'specialty',
      supportsPickup: false,
      supportsDelivery: false,
    })
    expect(inferChainAndRole('Orchard Deli')).toEqual({
      chainSlug: 'orchard-deli',
      storeRole: 'specialty',
      supportsPickup: false,
      supportsDelivery: false,
    })

    expect(inferChainAndRole('Mercado de Abastos Guadalajara')).toEqual({
      chainSlug: 'farmers-market',
      storeRole: 'farmers_market',
      supportsPickup: false,
      supportsDelivery: false,
    })
    expect(inferChainAndRole('Tianguis del Sol')).toEqual({
      chainSlug: 'farmers-market',
      storeRole: 'farmers_market',
      supportsPickup: false,
      supportsDelivery: false,
    })
    expect(inferChainAndRole('Mercado Municipal')).toEqual({
      chainSlug: 'farmers-market',
      storeRole: 'farmers_market',
      supportsPickup: false,
      supportsDelivery: false,
    })
  })
})
