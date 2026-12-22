import { describe, expect, spyOn, test } from 'bun:test'
import * as dbModule from '../src/lib/server/db'
import * as storesModule from '../src/lib/server/stores'
import { POST as createStore } from '../src/routes/api/stores/+server'

const HOUSEHOLD_ID = '11111111-1111-4111-8111-111111111111'

const authLocals: App.Locals = {
  user: {
    id: '22222222-2222-4222-8222-222222222222',
    email: 'shopper@family.test',
    name: 'Shopper',
    isAdmin: false,
    themePreference: null,
  },
  householdId: HOUSEHOLD_ID,
  sessionToken: 'test-session',
}

function makeFakeDb(householdRow: {
  latitude: number | null
  longitude: number | null
  countryCode: string | null
  timezone: string | null
}) {
  let insertedValues: Record<string, unknown> | null = null
  let householdSelectCount = 0

  const db = {
    select() {
      householdSelectCount += 1
      return {
        from() {
          return {
            where() {
              return {
                limit: async () => [householdRow],
              }
            },
          }
        },
      }
    },
    insert() {
      return {
        values(vals: Record<string, unknown>) {
          insertedValues = vals
          return {
            returning: async () => [{ id: '33333333-3333-4333-8333-333333333333', ...vals }],
          }
        },
      }
    },
  }

  return {
    db,
    getInsertedValues: () => insertedValues,
    getHouseholdSelectCount: () => householdSelectCount,
  }
}

describe('POST /api/stores custom store geocoding', () => {
  test('does not geocode when address is null or empty even if zipCode is pre-filled', async () => {
    const fake = makeFakeDb({
      latitude: 20.6736,
      longitude: -103.3496,
      countryCode: 'MX',
      timezone: 'America/Mexico_City',
    })
    const dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fake.db as never)
    const geocodeSpy = spyOn(storesModule, 'geocodePostalCode').mockResolvedValue({
      lat: 20.68,
      lng: -103.35,
      displayName: '44100, Guadalajara, MX',
      countryCode: 'MX',
    })

    try {
      for (const address of [null, '', '   ']) {
        const res = await createStore({
          locals: authLocals,
          request: new Request('http://localhost:5173/api/stores', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'Corner Tianguis',
              address,
              zipCode: '44100',
            }),
          }),
        } as never)

        expect(res.status).toBe(201)
        const json = (await res.json()) as {
          ok: boolean
          store: { latitude: number | null; longitude: number | null; distanceMiles: number | null; zipCode: string | null }
        }
        expect(json.ok).toBe(true)
        expect(json.store.latitude).toBeNull()
        expect(json.store.longitude).toBeNull()
        expect(json.store.distanceMiles).toBeNull()
        expect(json.store.zipCode).toBe('44100')
      }

      expect(geocodeSpy).not.toHaveBeenCalled()
    } finally {
      dbSpy.mockRestore()
      geocodeSpy.mockRestore()
    }
  })

  test('geocodes address + zipCode when address is provided without lat/lng and computes distance', async () => {
    const fake = makeFakeDb({
      latitude: 20.6736,
      longitude: -103.3496,
      countryCode: 'MX',
      timezone: 'America/Mexico_City',
    })
    const dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fake.db as never)
    const geocodeSpy = spyOn(storesModule, 'geocodePostalCode').mockResolvedValue({
      lat: 20.6836,
      lng: -103.3596,
      displayName: 'Av. Vallarta 123, 44100',
      countryCode: 'MX',
    })

    try {
      const res = await createStore({
        locals: authLocals,
        request: new Request('http://localhost:5173/api/stores', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Mercado Local',
            address: 'Av. Vallarta 123',
            zipCode: '44100',
          }),
        }),
      } as never)

      expect(res.status).toBe(201)
      expect(geocodeSpy).toHaveBeenCalledTimes(1)
      expect(geocodeSpy).toHaveBeenCalledWith('Av. Vallarta 123, 44100', { countryCode: 'MX' })

      const json = (await res.json()) as {
        ok: boolean
        store: { latitude: number | null; longitude: number | null; distanceMiles: number | null }
      }
      expect(json.ok).toBe(true)
      expect(json.store.latitude).toBeCloseTo(20.6836, 4)
      expect(json.store.longitude).toBeCloseTo(-103.3596, 4)
      expect(typeof json.store.distanceMiles).toBe('number')
      expect(json.store.distanceMiles!).toBeGreaterThan(0)
    } finally {
      dbSpy.mockRestore()
      geocodeSpy.mockRestore()
    }
  })

  test('saves store without coordinates if geocoding fails', async () => {
    const fake = makeFakeDb({
      latitude: 20.6736,
      longitude: -103.3496,
      countryCode: 'MX',
      timezone: 'America/Mexico_City',
    })
    const dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fake.db as never)
    const geocodeSpy = spyOn(storesModule, 'geocodePostalCode').mockRejectedValue(new Error('network error'))

    try {
      const res = await createStore({
        locals: authLocals,
        request: new Request('http://localhost:5173/api/stores', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Farm Stand',
            address: 'Unknown Lane 999',
            zipCode: '44100',
          }),
        }),
      } as never)

      expect(res.status).toBe(201)
      expect(geocodeSpy).toHaveBeenCalledTimes(1)
      const json = (await res.json()) as {
        ok: boolean
        store: { latitude: number | null; longitude: number | null; distanceMiles: number | null }
      }
      expect(json.ok).toBe(true)
      expect(json.store.latitude).toBeNull()
      expect(json.store.longitude).toBeNull()
      expect(json.store.distanceMiles).toBeNull()
    } finally {
      dbSpy.mockRestore()
      geocodeSpy.mockRestore()
    }
  })
})
