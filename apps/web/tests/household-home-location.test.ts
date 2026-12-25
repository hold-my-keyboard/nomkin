import { describe, expect, spyOn, test } from 'bun:test'
import * as dbModule from '../src/lib/server/db'
import * as storesModule from '../src/lib/server/stores'
import { PATCH as updateHousehold } from '../src/routes/api/household/+server'

const HOUSEHOLD_ID = '11111111-1111-4111-8111-111111111111'

const adminLocals: App.Locals = {
  user: {
    id: '22222222-2222-4222-8222-222222222222',
    email: 'dad@family.test',
    name: 'Dad',
    isAdmin: false,
    themePreference: null,
  },
  householdId: HOUSEHOLD_ID,
  householdRole: 'owner',
  isManagedProfile: false,
  sessionToken: 'test-session',
}

function makeFakeDb(existingHousehold: {
  id: string
  name: string
  zipCode: string | null
  countryCode: string | null
  timezone: string
  latitude: number | null
  longitude: number | null
}) {
  let updatedValues: Record<string, unknown> | null = null

  const db = {
    select() {
      return {
        from() {
          return {
            where() {
              return {
                limit: async () => [existingHousehold],
              }
            },
          }
        },
      }
    },
    update() {
      return {
        set(vals: Record<string, unknown>) {
          updatedValues = vals
          return {
            where() {
              return {
                returning: async () => [{ ...existingHousehold, ...vals }],
              }
            },
          }
        },
      }
    },
  }

  return {
    db,
    getUpdatedValues: () => updatedValues,
  }
}

describe('PATCH /api/household home pin preservation', () => {
  test('preserves custom home pin when Family Settings saves unchanged zipCode without lat/lng', async () => {
    const fake = makeFakeDb({
      id: HOUSEHOLD_ID,
      name: 'Family Kitchen',
      zipCode: '45920',
      countryCode: 'MX',
      timezone: 'America/Mexico_City',
      latitude: 20.299512,
      longitude: -103.262544,
    })
    const dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fake.db as never)
    const geocodeSpy = spyOn(storesModule, 'geocodePostalCode').mockResolvedValue({
      lat: 20.305,
      lng: -103.25,
      displayName: '45920, Ajijic, Jalisco, MX',
      countryCode: 'MX',
    })

    try {
      const res = await updateHousehold({
        locals: adminLocals,
        request: new Request('http://localhost:5173/api/household', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Family Kitchen',
            countryCode: 'MX',
            zipCode: '45920',
            timezone: 'America/Mexico_City',
            weeklyGroceryBudgetCents: 25000,
          }),
        }),
      } as never)

      expect(res.status).toBe(200)
      expect(geocodeSpy).not.toHaveBeenCalled()
      const vals = fake.getUpdatedValues()!
      expect(vals.latitude).toBeUndefined()
      expect(vals.longitude).toBeUndefined()

      const json = (await res.json()) as {
        ok: boolean
        household: { latitude: number; longitude: number }
      }
      expect(json.ok).toBe(true)
      expect(json.household.latitude).toBe(20.299512)
      expect(json.household.longitude).toBe(-103.262544)
    } finally {
      dbSpy.mockRestore()
      geocodeSpy.mockRestore()
    }
  })

  test('geocodes when zipCode actually changes without explicit lat/lng', async () => {
    const fake = makeFakeDb({
      id: HOUSEHOLD_ID,
      name: 'Family Kitchen',
      zipCode: '45920',
      countryCode: 'MX',
      timezone: 'America/Mexico_City',
      latitude: 20.299512,
      longitude: -103.262544,
    })
    const dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fake.db as never)
    const geocodeSpy = spyOn(storesModule, 'geocodePostalCode').mockResolvedValue({
      lat: 20.6736,
      lng: -103.3496,
      displayName: '44100, Guadalajara, MX',
      countryCode: 'MX',
    })

    try {
      const res = await updateHousehold({
        locals: adminLocals,
        request: new Request('http://localhost:5173/api/household', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            zipCode: '44100',
            countryCode: 'MX',
          }),
        }),
      } as never)

      expect(res.status).toBe(200)
      expect(geocodeSpy).toHaveBeenCalledTimes(1)
      expect(geocodeSpy).toHaveBeenCalledWith('44100', { countryCode: 'MX' })
      const vals = fake.getUpdatedValues()!
      expect(vals.latitude).toBe(20.6736)
      expect(vals.longitude).toBe(-103.3496)
    } finally {
      dbSpy.mockRestore()
      geocodeSpy.mockRestore()
    }
  })

  test('geocodes when household has no home pin yet and zipCode is provided', async () => {
    const fake = makeFakeDb({
      id: HOUSEHOLD_ID,
      name: 'Family Kitchen',
      zipCode: '44100',
      countryCode: 'MX',
      timezone: 'America/Mexico_City',
      latitude: null,
      longitude: null,
    })
    const dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fake.db as never)
    const geocodeSpy = spyOn(storesModule, 'geocodePostalCode').mockResolvedValue({
      lat: 20.6736,
      lng: -103.3496,
      displayName: '44100, Guadalajara, MX',
      countryCode: 'MX',
    })

    try {
      const res = await updateHousehold({
        locals: adminLocals,
        request: new Request('http://localhost:5173/api/household', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            zipCode: '44100',
          }),
        }),
      } as never)

      expect(res.status).toBe(200)
      expect(geocodeSpy).toHaveBeenCalledTimes(1)
      const vals = fake.getUpdatedValues()!
      expect(vals.latitude).toBe(20.6736)
      expect(vals.longitude).toBe(-103.3496)
    } finally {
      dbSpy.mockRestore()
      geocodeSpy.mockRestore()
    }
  })

  test('geocodes when countryCode changes for an existing zipCode without explicit lat/lng', async () => {
    const fake = makeFakeDb({
      id: HOUSEHOLD_ID,
      name: 'Family Kitchen',
      zipCode: '44100',
      countryCode: 'US',
      timezone: 'America/Mexico_City',
      latitude: 41.4993,
      longitude: -81.6944,
    })
    const dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fake.db as never)
    const geocodeSpy = spyOn(storesModule, 'geocodePostalCode').mockResolvedValue({
      lat: 20.6736,
      lng: -103.3496,
      displayName: '44100, Guadalajara, MX',
      countryCode: 'MX',
    })

    try {
      const res = await updateHousehold({
        locals: adminLocals,
        request: new Request('http://localhost:5173/api/household', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            zipCode: '44100',
            countryCode: 'MX',
          }),
        }),
      } as never)

      expect(res.status).toBe(200)
      expect(geocodeSpy).toHaveBeenCalledTimes(1)
      expect(geocodeSpy).toHaveBeenCalledWith('44100', { countryCode: 'MX' })
      const vals = fake.getUpdatedValues()!
      expect(vals.latitude).toBe(20.6736)
      expect(vals.longitude).toBe(-103.3496)
    } finally {
      dbSpy.mockRestore()
      geocodeSpy.mockRestore()
    }
  })

  test('saves explicit lat/lng directly without re-geocoding', async () => {
    const fake = makeFakeDb({
      id: HOUSEHOLD_ID,
      name: 'Family Kitchen',
      zipCode: '45920',
      countryCode: 'MX',
      timezone: 'America/Mexico_City',
      latitude: 20.305,
      longitude: -103.25,
    })
    const dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fake.db as never)
    const geocodeSpy = spyOn(storesModule, 'geocodePostalCode').mockResolvedValue({
      lat: 20.305,
      lng: -103.25,
      displayName: '45920, Ajijic, Jalisco, MX',
      countryCode: 'MX',
    })

    try {
      const res = await updateHousehold({
        locals: adminLocals,
        request: new Request('http://localhost:5173/api/household', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            zipCode: '45920',
            latitude: 20.299512,
            longitude: -103.262544,
          }),
        }),
      } as never)

      expect(res.status).toBe(200)
      expect(geocodeSpy).not.toHaveBeenCalled()
      const vals = fake.getUpdatedValues()!
      expect(vals.latitude).toBe(20.299512)
      expect(vals.longitude).toBe(-103.262544)
    } finally {
      dbSpy.mockRestore()
      geocodeSpy.mockRestore()
    }
  })

  test('sets homeAddress from geo.displayName on zipCode change unless request provides homeAddress', async () => {
    const fake = makeFakeDb({
      id: HOUSEHOLD_ID,
      name: 'Family Kitchen',
      zipCode: '45920',
      countryCode: 'MX',
      timezone: 'America/Mexico_City',
      latitude: 20.305,
      longitude: -103.25,
    })
    const dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fake.db as never)
    const geocodeSpy = spyOn(storesModule, 'geocodePostalCode').mockResolvedValue({
      lat: 20.6736,
      lng: -103.3496,
      displayName: '44100, Guadalajara, MX',
      countryCode: 'MX',
    })

    try {
      const derivedRes = await updateHousehold({
        locals: adminLocals,
        request: new Request('http://localhost:5173/api/household', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            zipCode: '44100',
            countryCode: 'MX',
          }),
        }),
      } as never)
      expect(derivedRes.status).toBe(200)
      expect(geocodeSpy).toHaveBeenCalledTimes(1)
      expect(fake.getUpdatedValues()!.homeAddress).toBe('44100, Guadalajara, MX')

      const explicitRes = await updateHousehold({
        locals: adminLocals,
        request: new Request('http://localhost:5173/api/household', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            zipCode: '44100',
            countryCode: 'MX',
            homeAddress: 'Custom Label, Guadalajara',
          }),
        }),
      } as never)
      expect(explicitRes.status).toBe(200)
      expect(fake.getUpdatedValues()!.homeAddress).toBe('Custom Label, Guadalajara')

      const clearedRes = await updateHousehold({
        locals: adminLocals,
        request: new Request('http://localhost:5173/api/household', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            zipCode: '44100',
            countryCode: 'MX',
            homeAddress: null,
          }),
        }),
      } as never)
      expect(clearedRes.status).toBe(200)
      expect(fake.getUpdatedValues()!.homeAddress).toBeNull()
    } finally {
      dbSpy.mockRestore()
      geocodeSpy.mockRestore()
    }
  })
})
