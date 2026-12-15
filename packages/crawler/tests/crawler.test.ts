import { describe, expect, test } from 'bun:test'
import {
  extractJsonLdBlocks,
  extractProductFromJsonLd,
  extractRecipeFromJsonLd,
  kagiSearch,
  validatePublicHttpUrl,
} from '../src/index'

describe('@meal-plan/crawler', () => {
  test('blocks private, loopback, and homelab addresses in URL policy', () => {
    expect(validatePublicHttpUrl('http://127.0.0.1:8080').ok).toBe(false)
    expect(validatePublicHttpUrl('http://192.168.1.5/admin').ok).toBe(false)
    expect(validatePublicHttpUrl('https://vault.home.lab').ok).toBe(false)
    expect(validatePublicHttpUrl('file:///etc/passwd').ok).toBe(false)
    expect(validatePublicHttpUrl('https://www.opennutrition.app/download').ok).toBe(true)
  })

  test('extracts schema.org Recipe and Product JSON-LD cleanly', () => {
    const html = `
      <script type="application/ld+json">
        {"@type":"Recipe","name":"Sheet Pan Lemon Chicken","prepTime":"PT10M","recipeIngredient":["2 lb chicken breast","1 lb broccoli"],"recipeInstructions":[{"text":"Roast at 425F for 22 minutes."}]}
      </script>
      <script type="application/ld+json">
        {"@type":"Product","name":"Chobani Zero Sugar Sweet Cream Coffee Creamer","brand":{"name":"Chobani"},"gtin12":"818290019991","offers":{"price":"4.98","priceCurrency":"USD"}}
      </script>
    `
    const blocks = extractJsonLdBlocks(html)
    const recipe = extractRecipeFromJsonLd(blocks)
    expect(recipe?.title).toBe('Sheet Pan Lemon Chicken')
    expect(recipe?.ingredients.length).toBe(2)

    const product = extractProductFromJsonLd(blocks)
    expect(product?.brand).toBe('Chobani')
    expect(product?.priceCents).toBe(498)
    expect(product?.gtin).toBe('818290019991')
  })

  test('kagiSearch speaks Kagi v1 POST /api/v1/search with Bearer auth and normalizes legacy /api/v0 baseUrl', async () => {
    const calls: Array<{ url: string; method?: string; auth?: string; body?: unknown }> = []
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      calls.push({
        url: String(input),
        method: init?.method,
        auth: headers.get('Authorization') ?? undefined,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      return new Response(
        JSON.stringify({
          meta: { trace: 'tr-1', ms: 42 },
          data: {
            search: [
              {
                url: 'https://example.com/wrap',
                title: 'Buffalo Chicken Wrap Nutrition',
                snippet: '420 kcal, 28g protein',
                time: '2026-12-10T00:00:00Z',
                image: { url: 'https://p.kagi.com/proxy/th?c=abc' },
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const res = await kagiSearch(
      'buffalo chicken wrap calories',
      { apiKey: 'Bearer kagi_live_test_123', baseUrl: 'https://kagi.com/api/v0', fetchImpl: mockFetch },
      5,
    )
    expect(res.ok).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://kagi.com/api/v1/search')
    expect(calls[0]!.method).toBe('POST')
    expect(calls[0]!.auth).toBe('Bearer kagi_live_test_123')
    expect(calls[0]!.body).toEqual({ query: 'buffalo chicken wrap calories', workflow: 'search', limit: 5 })
    expect(res.hits).toEqual([
      {
        title: 'Buffalo Chicken Wrap Nutrition',
        url: 'https://example.com/wrap',
        snippet: '420 kcal, 28g protein',
        published: '2026-12-10T00:00:00Z',
        thumbnailUrl: 'https://p.kagi.com/proxy/th?c=abc',
        source: 'kagi',
      },
    ])
  })

  test('kagiSearch falls back to legacy v0 Bot auth on v1 401 and surfaces upstream error detail if both fail', async () => {
    let step = 0
    const legacyFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      step += 1
      const headers = new Headers(init?.headers)
      if (step === 1) {
        expect(String(input)).toBe('https://kagi.com/api/v1/search')
        expect(headers.get('Authorization')).toBe('Bearer legacy_v0_token')
        return new Response(JSON.stringify({ error: 'Invalid Bearer token' }), { status: 401 })
      }
      expect(String(input)).toContain('https://kagi.com/api/v0/search')
      expect(headers.get('Authorization')).toBe('Bot legacy_v0_token')
      return new Response(
        JSON.stringify({
          data: [{ t: 0, title: 'Legacy Hit', url: 'https://legacy.example.com', snippet: 'Works' }],
        }),
        { status: 200 },
      )
    }) as unknown as typeof fetch

    const okLegacy = await kagiSearch('test', { apiKey: 'legacy_v0_token', fetchImpl: legacyFetch }, 1)
    expect(okLegacy.ok).toBe(true)
    expect(okLegacy.hits[0]?.title).toBe('Legacy Hit')

    const failFetch = (async () =>
      new Response(JSON.stringify({ message: 'API key missing search scope' }), { status: 401 })) as unknown as typeof fetch
    const failed = await kagiSearch('test', { apiKey: 'bad_key', fetchImpl: failFetch }, 1)
    expect(failed.ok).toBe(false)
    expect(failed.error).toContain('HTTP 401: API key missing search scope')
  })
})
