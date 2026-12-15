import { describe, expect, test } from 'bun:test'
import {
  extractJsonLdBlocks,
  extractRecipeFromJsonLd,
  extractRecipeFromMicrodataHtml,
  isBlockedRecipeSourceUrl,
  isLikelySoftPaywallOrBotGate,
  safePublicFetch,
  validatePublicHttpUrl,
  validatePublicHttpUrlWithDns,
} from '../src/index'

describe('SSRF URL Policy, DNS validation & safePublicFetch', () => {
  test('rejects single-label Docker Compose hostnames and private/reserved IPs', () => {
    const blockedUrls = [
      'http://agents:4100/health',
      'http://meilisearch:7700/indexes',
      'http://browser:4200/sessions',
      'http://searxng:8080/search',
      'http://postgres:5432',
      'http://agents.:4100/api',
      'http://localhost/admin',
      'http://127.0.0.1:8080',
      'http://169.254.169.254/latest/meta-data/',
      'http://172.18.0.4:4100/',
      'http://100.64.0.12/',
      'http://[::ffff:127.0.0.1]/',
      'http://[fd12:3456:789a::1]/',
      'https://user:pass@example.com/secret',
      'http://2130706433/',
    ]
    for (const u of blockedUrls) {
      const res = validatePublicHttpUrl(u)
      expect(res.ok).toBe(false)
    }

    expect(validatePublicHttpUrl('https://www.seriouseats.com/tuna-salad-recipe').ok).toBe(true)
  })

  test('validatePublicHttpUrlWithDns blocks domains resolving to private/Docker/metadata IPs', async () => {
    const blockedDns = await validatePublicHttpUrlWithDns('https://rebind.nip.io/recipe', {
      lookupFn: async () => [{ address: '172.18.0.5', family: 4 }],
    })
    expect(blockedDns.ok).toBe(false)

    const mixedDns = await validatePublicHttpUrlWithDns('https://dual.example.com/recipe', {
      lookupFn: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ],
    })
    expect(mixedDns.ok).toBe(false)

    const okDns = await validatePublicHttpUrlWithDns('https://www.example.com/recipe', {
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    })
    expect(okDns.ok).toBe(true)
  })

  test('safePublicFetch blocks redirects to private/single-label internal services and enforces maxBytes', async () => {
    const redirectMock = (async () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'http://agents:4100/internal' },
      })) as unknown as typeof fetch

    const redirectBlocked = await safePublicFetch('https://example.com/start', {
      fetchImpl: redirectMock,
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    })
    expect(redirectBlocked.ok).toBe(false)
    if (!redirectBlocked.ok) {
      expect(redirectBlocked.blocked).toBe(true)
      expect(redirectBlocked.status).toBe(400)
    }

    const hugeBody = 'A'.repeat(20_000)
    const capMock = (async () =>
      new Response(hugeBody, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })) as unknown as typeof fetch

    const capped = await safePublicFetch('https://example.com/huge', {
      fetchImpl: capMock,
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      maxBytes: 2048,
    })
    expect(capped.ok).toBe(true)
    if (capped.ok) {
      expect(capped.bytes.byteLength).toBe(2048)
      expect(capped.truncated).toBe(true)
    }
  })
})

describe('Upgraded JSON-LD, Microdata & Recipe Source Filtering', () => {
  test('extractRecipeFromJsonLd unwraps @graph, HowToSection nested steps, ImageObject, author & nutrition', () => {
    const html = `
      <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@graph": [
            { "@type": "WebSite", "name": "Family Kitchen" },
            {
              "@type": "Recipe",
              "name": "Classic Tuna &amp; Egg Salad Sandwich",
              "description": "High-protein <b>weeknight</b> lunch.",
              "author": { "@type": "Person", "name": "Chef Alex" },
              "publisher": { "@type": "Organization", "name": "Family Kitchen" },
              "image": [
                { "@type": "ImageObject", "url": "https://cdn.example.com/thumb.jpg", "width": 300 },
                { "@type": "ImageObject", "url": "https://cdn.example.com/hero.jpg", "width": 1200 }
              ],
              "recipeYield": ["2 servings"],
              "prepTime": "PT10M",
              "totalTime": "PT15M",
              "aggregateRating": { "@type": "AggregateRating", "ratingValue": "4.8", "ratingCount": "142" },
              "recipeIngredient": ["1 can tuna", "1 tbsp light mayo", "2 hard-boiled eggs", "2 slices wheat bread"],
              "recipeInstructions": [
                {
                  "@type": "HowToSection",
                  "name": "Prepare Salad",
                  "itemListElement": [
                    { "@type": "HowToStep", "text": "Drain tuna and chop hard-boiled eggs." },
                    { "@type": "HowToStep", "text": "Fold together with light mayo." }
                  ]
                },
                {
                  "@type": "HowToSection",
                  "name": "Assemble",
                  "itemListElement": [
                    { "@type": "HowToStep", "text": "Toast wheat bread and pile tuna salad on top." }
                  ]
                }
              ],
              "nutrition": {
                "@type": "NutritionInformation",
                "calories": "480 kcal",
                "proteinContent": "42 g",
                "sodiumContent": "620 mg"
              }
            }
          ]
        }
      </script>
    `
    const blocks = extractJsonLdBlocks(html)
    const recipe = extractRecipeFromJsonLd(blocks)

    expect(recipe).not.toBeNull()
    expect(recipe?.title).toBe('Classic Tuna & Egg Salad Sandwich')
    expect(recipe?.description).toBe('High-protein weeknight lunch.')
    expect(recipe?.author).toBe('Chef Alex')
    expect(recipe?.publisher).toBe('Family Kitchen')
    expect(recipe?.imageUrl).toBe('https://cdn.example.com/hero.jpg')
    expect(recipe?.ratingValue).toBe(4.8)
    expect(recipe?.ratingCount).toBe(142)
    expect(recipe?.instructions).toEqual([
      'Drain tuna and chop hard-boiled eggs.',
      'Fold together with light mayo.',
      'Toast wheat bread and pile tuna salad on top.',
    ])
    expect(recipe?.instructionSections).toHaveLength(2)
    expect(recipe?.instructionSections?.[0]?.name).toBe('Prepare Salad')
    expect(recipe?.nutrition?.calories).toBe('480 kcal')
    expect(recipe?.nutrition?.sodiumContent).toBe('620 mg')
  })

  test('extractRecipeFromMicrodataHtml extracts recipes when JSON-LD is absent', () => {
    const html = `
      <div itemscope itemtype="https://schema.org/Recipe">
        <h1 itemprop="name">Garlic Butter Salmon</h1>
        <img itemprop="image" src="https://cdn.example.com/salmon.jpg" />
        <span itemprop="recipeYield">4</span>
        <ul>
          <li itemprop="recipeIngredient">4 salmon fillets</li>
          <li itemprop="recipeIngredient">2 tbsp butter</li>
        </ul>
        <ol>
          <li itemprop="recipeInstructions">Sear salmon for 4 minutes per side.</li>
        </ol>
      </div>
    `
    const recipe = extractRecipeFromMicrodataHtml(html)
    expect(recipe?.title).toBe('Garlic Butter Salmon')
    expect(recipe?.imageUrl).toBe('https://cdn.example.com/salmon.jpg')
    expect(recipe?.ingredients).toEqual(['4 salmon fillets', '2 tbsp butter'])
    expect(recipe?.instructions).toEqual(['Sear salmon for 4 minutes per side.'])
  })

  test('filters social, paywall & listicle sources and detects soft paywalls', () => {
    expect(isBlockedRecipeSourceUrl('https://www.pinterest.com/pin/12345').blocked).toBe(true)
    expect(isBlockedRecipeSourceUrl('https://cooking.nytimes.com/recipes/123').blocked).toBe(true)
    expect(isBlockedRecipeSourceUrl('https://example.com/25-best-chicken-recipes/').blocked).toBe(true)
    expect(isBlockedRecipeSourceUrl('https://www.budgetbytes.com/tuna-salad/').blocked).toBe(false)

    expect(isLikelySoftPaywallOrBotGate('<html>Just a moment... cf-browser-verification</html>').blocked).toBe(true)
    expect(isLikelySoftPaywallOrBotGate('Please subscribe to read this recipe.').blocked).toBe(true)
    expect(isLikelySoftPaywallOrBotGate('Normal recipe text', 200).blocked).toBe(false)
  })
})
