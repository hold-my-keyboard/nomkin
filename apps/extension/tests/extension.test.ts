import { describe, expect, test } from 'bun:test'
import {
  formatCents,
  isSafeWalmartUrl,
  normalizeAppUrl,
  normalizeExtensionPayload,
  resolveWalmartItemUrl,
} from '../src/shared'

describe('@meal-plan/extension shared helpers', () => {
  test('normalizeAppUrl handles localhost, home.lab, and trailing slashes', () => {
    expect(normalizeAppUrl('http://localhost:5173/')).toBe('http://localhost:5173')
    expect(normalizeAppUrl('localhost:5173')).toBe('http://localhost:5173')
    expect(normalizeAppUrl('meal.home.lab/')).toBe('https://meal.home.lab')
    expect(normalizeAppUrl('https://meal.home.lab///')).toBe('https://meal.home.lab')
  })

  test('isSafeWalmartUrl strictly restricts navigation to https://www.walmart.com', () => {
    expect(isSafeWalmartUrl('https://www.walmart.com/ip/123456')).toBe(true)
    expect(isSafeWalmartUrl('https://walmart.com/search?q=milk')).toBe(true)
    expect(isSafeWalmartUrl('http://www.walmart.com/ip/123456')).toBe(false)
    expect(isSafeWalmartUrl('https://evil.example.com/walmart')).toBe(false)
    expect(isSafeWalmartUrl('javascript:alert(1)')).toBe(false)
  })

  test('resolveWalmartItemUrl prefers verified direct URL, then SKU, then search', () => {
    expect(
      resolveWalmartItemUrl({
        name: 'Fairlife Milk',
        storeItemUrl: 'https://www.walmart.com/ip/43984342',
        storeSku: '43984342',
      }),
    ).toBe('https://www.walmart.com/ip/43984342')

    expect(
      resolveWalmartItemUrl({
        name: 'Chobani Zero Sugar',
        storeItemUrl: 'https://not-walmart.example/item',
        storeSku: '99887766',
      }),
    ).toBe('https://www.walmart.com/ip/99887766')

    expect(
      resolveWalmartItemUrl({
        name: 'Organic Spinach 16oz',
        storeItemUrl: null,
        storeSku: null,
      }),
    ).toBe('https://www.walmart.com/search?q=Organic%20Spinach%2016oz')
  })

  test('normalizeExtensionPayload handles API payload cleanly', () => {
    const normalized = normalizeExtensionPayload(
      {
        ok: true,
        listId: 'list-123',
        listTitle: 'Weekly Haul',
        store: 'Walmart',
        items: [
          {
            id: 'item-1',
            name: 'Fairlife 2% Ultra-Filtered Milk',
            quantity: 2,
            unit: 'bottle',
            estimatedPriceCents: 448,
            storeSku: '43984342',
            aisle: 'Dairy',
          },
          {
            id: 'item-2',
            name: 'Fresh Strawberries',
            quantity: 1,
            estimatedPriceCents: 398,
          },
        ],
      },
      'fallback',
    )

    expect(normalized.listId).toBe('list-123')
    expect(normalized.listTitle).toBe('Weekly Haul')
    expect(normalized.items).toHaveLength(2)
    expect(normalized.items[0]!.targetUrl).toBe('https://www.walmart.com/ip/43984342')
    expect(normalized.items[1]!.targetUrl).toBe('https://www.walmart.com/search?q=Fresh%20Strawberries')
    expect(formatCents(448)).toBe('$4.48')
    expect(formatCents(null)).toBe('—')
  })
})
