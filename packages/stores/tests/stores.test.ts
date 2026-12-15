import { describe, expect, test } from 'bun:test'
import { getSeasonalProduceForMonth, haversineMiles, isWithinTravelRadius, splitShoppingHaulByApprovedStores } from '../src/index'

describe('@meal-plan/stores', () => {
  test('computes geo travel radius accurately', () => {
    const home = { lat: 41.6764, lng: -86.252 }
    const nearby = { lat: 41.72, lng: -86.22 }
    const far = { lat: 42.33, lng: -83.04 }
    expect(haversineMiles(home, nearby)).toBeLessThan(5)
    expect(isWithinTravelRadius(home, nearby, 15)).toBe(true)
    expect(isWithinTravelRadius(home, far, 15)).toBe(false)
  })

  test('splits shopping haul strictly across Approved Stores by sale/lowest price and role', () => {
    const approved = [
      { id: 'st-wm', name: 'Walmart Supercenter', chainSlug: 'walmart', storeRole: 'primary' as const },
      { id: 'st-co', name: 'Costco Wholesale', chainSlug: 'costco', storeRole: 'bulk' as const },
      { id: 'st-ma', name: "Martin's Super Market", chainSlug: 'martins', storeRole: 'deals' as const },
    ]
    const split = splitShoppingHaulByApprovedStores(
      [
        {
          id: 'i1',
          name: 'Boneless Chicken Thighs',
          quantity: 4,
          listings: [
            { chainSlug: 'walmart', priceCents: 329 },
            { chainSlug: 'martins', priceCents: 399, salePriceCents: 199 },
          ],
        },
        {
          id: 'i2',
          name: 'Kirkland Olive Oil',
          quantity: 1,
          isBulkStaple: true,
          listings: [],
        },
      ],
      approved,
    )
    expect(split[0]?.chainSlug).toBe('martins')
    expect(split[0]?.unitPriceCents).toBe(199)
    expect(split[1]?.chainSlug).toBe('costco')
    expect(getSeasonalProduceForMonth(7)).toContain('sweet corn')
  })
})
