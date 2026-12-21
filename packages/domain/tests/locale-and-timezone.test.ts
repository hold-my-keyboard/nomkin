import { describe, expect, test } from 'bun:test'
import {
  formatLocalDateKey,
  getCountryOption,
  inferCountryFromTimeZone,
  iso2ToIso3CountryCode,
  isValidIanaTimeZone,
  listTimeZoneOptions,
  normalizeCountryCode,
} from '../src'

describe('International Timezone & Country Helpers', () => {
  test('listTimeZoneOptions includes Guadalajara / Mexico City and preserves valid extra zones', () => {
    const options = listTimeZoneOptions(['America/Merida', 'Invalid/Zone'])
    const mxCity = options.find((o) => o.value === 'America/Mexico_City')
    expect(mxCity).toBeDefined()
    expect(mxCity!.label).toContain('Guadalajara')

    expect(options.some((o) => o.value === 'America/Merida')).toBe(true)
    expect(options.some((o) => o.value === 'Invalid/Zone')).toBe(false)
    expect(isValidIanaTimeZone('America/Mexico_City')).toBe(true)

    // 2026-07-15T04:30:00Z is 2026-07-14 22:30 in America/Mexico_City (UTC-6 year-round, no DST)
    expect(formatLocalDateKey(new Date('2026-07-15T04:30:00.000Z'), 'America/Mexico_City')).toBe('2026-07-14')
  })

  test('normalizes ISO country codes, maps ISO-2 to ISO-3, and infers country from timezone', () => {
    expect(normalizeCountryCode('mx')).toBe('MX')
    expect(normalizeCountryCode('MEX')).toBe('MX')
    expect(normalizeCountryCode('USA')).toBe('US')
    expect(normalizeCountryCode('  ')).toBeNull()
    expect(normalizeCountryCode('123')).toBeNull()

    expect(iso2ToIso3CountryCode('MX')).toBe('MEX')
    expect(iso2ToIso3CountryCode('ca')).toBe('CAN')
    expect(getCountryOption('MX')?.postalExample).toBe('44100')

    expect(inferCountryFromTimeZone('America/Mexico_City')).toBe('MX')
    expect(inferCountryFromTimeZone('America/Mazatlan')).toBe('MX')
    expect(inferCountryFromTimeZone('America/Bahia_Banderas')).toBe('MX')
    expect(inferCountryFromTimeZone('America/New_York')).toBe('US')
    expect(inferCountryFromTimeZone('UTC')).toBeNull()
  })
})
