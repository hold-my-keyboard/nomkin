import { describe, expect, test } from 'bun:test'
import { buildGoogleMapsUrl, normalizeSafeHttpUrl } from '../src/lib/client/store-links'

describe('Store External Links (Google Maps & Website URLs)', () => {
  test('buildGoogleMapsUrl builds accurate place queries with name, address, or coordinates', () => {
    const withAddress = buildGoogleMapsUrl({
      name: 'Mini Super Sussy',
      address: 'Carretera Poniente 45, Ajijic, Jalisco',
      latitude: 20.2991,
      longitude: -103.2634,
    })
    expect(withAddress).toBe(
      'https://www.google.com/maps/search/?api=1&query=Mini%20Super%20Sussy%2C%20Carretera%20Poniente%2045%2C%20Ajijic%2C%20Jalisco',
    )

    const withCoordsOnly = buildGoogleMapsUrl({
      name: 'Tianguis Ajijic',
      address: null,
      latitude: 20.298123,
      longitude: -103.261456,
    })
    expect(withCoordsOnly).toBe(
      'https://www.google.com/maps/search/?api=1&query=Tianguis%20Ajijic%2020.298123%2C-103.261456',
    )

    const rawCoords = buildGoogleMapsUrl({ latitude: 20.3, longitude: -103.26 })
    expect(rawCoords).toBe('https://www.google.com/maps/search/?api=1&query=20.300000%2C-103.260000')

    expect(buildGoogleMapsUrl({})).toBeNull()
  })

  test('normalizeSafeHttpUrl allows valid http/https links and rejects unsafe schemes', () => {
    expect(normalizeSafeHttpUrl('https://www.soriana.com/')).toBe('https://www.soriana.com/')
    expect(normalizeSafeHttpUrl('http://superlake.com.mx/menu')).toBe('http://superlake.com.mx/menu')
    expect(normalizeSafeHttpUrl('superlake.com.mx')).toBe('https://superlake.com.mx/')

    expect(normalizeSafeHttpUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeSafeHttpUrl('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(normalizeSafeHttpUrl('   ')).toBeNull()
    expect(normalizeSafeHttpUrl(null)).toBeNull()
  })
})
