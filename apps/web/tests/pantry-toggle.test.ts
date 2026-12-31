import { describe, expect, test } from 'bun:test'
import { households, pantryItems } from '@meal-plan/db'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { buildMealPlanGenerationPrompt } from '../src/lib/server/dietary-instructions'
import {
  MAX_PANTRY_EXPIRING_DAYS,
  assertValidPantryLocation,
  computePantryExpiringCutoff,
  parsePantryExpiresAt,
  shouldClearRestockExpiry,
} from '../src/lib/server/pantry'
import * as pantryIdRoute from '../src/routes/api/pantry/[id]/+server'
import * as pantryRestockRoute from '../src/routes/api/pantry/restock/+server'
import * as pantryRoute from '../src/routes/api/pantry/+server'

function anonEvent(urlPath: string, method = 'GET', params: Record<string, string> = {}) {
  return {
    locals: { user: null, sessionId: null },
    params,
    request: new Request(`http://localhost${urlPath}`, { method }),
    url: new URL(`http://localhost${urlPath}`),
  } as never
}

describe('Digital Pantry schema default, API auth guards, and prompt integration', () => {
  test('households.pantry_enabled defaults to false and pantry_items table exists in schema', () => {
    const hhCfg = getTableConfig(households)
    const pantryCol = hhCfg.columns.find((c) => c.name === 'pantry_enabled')
    expect(pantryCol).toBeDefined()
    expect(pantryCol?.notNull).toBe(true)
    expect(pantryCol?.default).toBe(false)

    const pantryLocationsCol = hhCfg.columns.find((c) => c.name === 'pantry_locations')
    expect(pantryLocationsCol).toBeDefined()
    expect(pantryLocationsCol?.notNull).toBe(true)

    const locations = [
      { id: 'fridge', label: 'Fridge', kind: 'fridge' as const },
      { id: 'outdoor_fridge', label: 'Outdoor Fridge', kind: 'fridge' as const },
    ]
    expect(assertValidPantryLocation('outdoor_fridge', locations)).toBe('outdoor_fridge')
    expect(() => assertValidPantryLocation('basement', locations)).toThrow()

    const pantryCfg = getTableConfig(pantryItems)
    expect(pantryCfg.name).toBe('pantry_items')
    expect(pantryCfg.columns.some((c) => c.name === 'percent_remaining')).toBe(true)
    expect(pantryCfg.columns.some((c) => c.name === 'expires_at')).toBe(true)
  })

  test('all /api/pantry routes reject unauthenticated access (401)', async () => {
    const fakeId = '00000000-0000-4000-8000-000000000001'
    const cases: Array<[string, string, (e: never) => Promise<Response>, Record<string, string>?]> = [
      ['/api/pantry', 'GET', pantryRoute.GET as never],
      ['/api/pantry', 'POST', pantryRoute.POST as never],
      [`/api/pantry/${fakeId}`, 'PATCH', pantryIdRoute.PATCH as never, { id: fakeId }],
      [`/api/pantry/${fakeId}`, 'DELETE', pantryIdRoute.DELETE as never, { id: fakeId }],
      ['/api/pantry/restock', 'POST', pantryRestockRoute.POST as never],
    ]

    for (const [path, method, handler, params] of cases) {
      const res = await handler(anonEvent(path, method, params ?? {}))
      expect(res.status).toBe(401)
    }
  })

  test('buildMealPlanGenerationPrompt omits pantry lines unless pantryItems are passed', () => {
    const basePrompt = buildMealPlanGenerationPrompt({
      days: 5,
      weekStart: '2026-12-21',
      members: [],
      cookbook: [],
      deals: [],
      seasonalProduce: ['kale', 'oranges'],
    })
    expect(basePrompt).not.toContain('Digital Pantry')

    const withPantryPrompt = buildMealPlanGenerationPrompt({
      days: 5,
      weekStart: '2026-12-21',
      members: [],
      cookbook: [],
      deals: [],
      pantryItems: [
        {
          name: 'Chicken Breast',
          quantityText: '2 lb',
          percentRemaining: 100,
          expiresAt: new Date('2026-12-24T00:00:00.000Z'),
        },
      ],
      prioritizePantry: true,
      seasonalProduce: ['kale', 'oranges'],
    })
    expect(withPantryPrompt).toContain('On-hand Digital Pantry items')
    expect(withPantryPrompt).toContain('Chicken Breast')
    expect(withPantryPrompt).toContain('2026-12-24')
  })

  test('parsePantryExpiresAt rejects impossible calendar dates and accepts valid dates', () => {
    expect(parsePantryExpiresAt(null)).toBeNull()
    expect(parsePantryExpiresAt(undefined)).toBeNull()
    expect(parsePantryExpiresAt('2026-12-31')?.toISOString().slice(0, 10)).toBe('2026-12-31')
    expect(parsePantryExpiresAt('2026-12-31T12:00:00.000Z')?.toISOString()).toBe('2026-12-31T12:00:00.000Z')
    expect(() => parsePantryExpiresAt('2026-99-99')).toThrow('Invalid expiresAt date')
    expect(() => parsePantryExpiresAt('2026-02-31')).toThrow('Invalid expiresAt date')
    expect(() => parsePantryExpiresAt('not-a-date')).toThrow('Invalid expiresAt date')
  })

  test('computePantryExpiringCutoff clamps huge values so Date never overflows', () => {
    const now = Date.UTC(2026, 11, 30)
    expect(computePantryExpiringCutoff(null, now)).toBeNull()
    expect(computePantryExpiringCutoff('0', now)).toBeNull()
    expect(computePantryExpiringCutoff('-5', now)).toBeNull()
    const huge = computePantryExpiringCutoff('1e12', now)
    expect(huge).not.toBeNull()
    expect(Number.isNaN(huge!.getTime())).toBe(false)
    expect(huge!.getTime()).toBe(now + MAX_PANTRY_EXPIRING_DAYS * 86_400_000)
  })

  test('shouldClearRestockExpiry clears expired or depleted items and preserves future dates', () => {
    const now = new Date('2026-12-30T12:00:00.000Z')
    expect(shouldClearRestockExpiry({ percentRemaining: 0, expiresAt: new Date('2027-01-10T00:00:00.000Z') }, now)).toBe(true)
    expect(shouldClearRestockExpiry({ percentRemaining: 50, expiresAt: new Date('2026-12-20T00:00:00.000Z') }, now)).toBe(true)
    expect(shouldClearRestockExpiry({ percentRemaining: 50, expiresAt: new Date('2027-01-10T00:00:00.000Z') }, now)).toBe(false)
    expect(shouldClearRestockExpiry({ percentRemaining: 50, expiresAt: null }, now)).toBe(false)
  })
})
