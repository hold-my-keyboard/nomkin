import { describe, expect, test } from 'bun:test'
import {
  extractedRecipeToDraft,
  fetchAndExtractRecipeFromUrl,
  stripBrandsFromIngredientWeb,
  stripPossessiveTitleWeb,
  verifyRecipeHeroImage,
} from '../src/lib/server/recipes'
import { POST as importRecipeUrl } from '../src/routes/api/recipes/import-url/+server'
import { POST as promoteAnalyzeStream } from '../src/routes/api/recipes/[id]/promote/analyze/stream/+server'
import { POST as promoteCommit } from '../src/routes/api/recipes/[id]/promote/commit/+server'
import { POST as matchStores } from '../src/routes/api/recipes/[id]/match-stores/+server'
import { POST as huntStream } from '../src/routes/api/recipes/hunt/stream/+server'
import { POST as huntImportBatch } from '../src/routes/api/recipes/hunt/import-batch/+server'

const HH_ID = '22222222-2222-4222-8222-222222222222'
const RECIPE_ID = '33333333-3333-4333-8333-333333333333'

const unauthLocals: App.Locals = {
  user: null,
  householdId: null,
  sessionToken: null,
}

const childLocals: App.Locals = {
  user: {
    id: '44444444-4444-4444-8444-444444444444',
    email: 'kid@family.test',
    name: 'Kid',
    isAdmin: false,
    themePreference: null,
  },
  householdId: HH_ID,
  householdRole: 'child',
  isManagedProfile: true,
  sessionToken: 'kid-token',
}

const adultLocals: App.Locals = {
  user: {
    id: '55555555-5555-4555-8555-555555555555',
    email: 'adult@family.test',
    name: 'Adult',
    isAdmin: false,
    themePreference: null,
  },
  householdId: HH_ID,
  householdRole: 'adult',
  isManagedProfile: false,
  sessionToken: 'adult-token',
}

describe('Upgraded 5-Layer URL Recipe Importer & Helpers', () => {
  test('extractedRecipeToDraft parses typed ingredients, sections, fingerprints, and full nutrition', () => {
    const draft = extractedRecipeToDraft('https://seriouseats.com/chicken-fajitas', {
      title: 'Sheet-Pan Chicken Fajitas',
      description: 'Fast 30-minute weeknight dinner.',
      publisher: 'Serious Eats',
      author: 'Kenji',
      servings: '4 servings',
      prepTime: 'PT10M',
      cookTime: 'PT20M',
      imageUrl: 'https://images.seriouseats.com/fajitas.jpg',
      keywords: ['weeknight', 'high protein'],
      ingredients: [
        'For the chicken:',
        '1.5 lbs boneless skinless chicken breast, sliced',
        '2 tbsp olive oil',
        '1 pinch kosher salt',
      ],
      instructions: ['Toss chicken with oil.', 'Roast at 425F for 20 minutes.'],
      nutrition: {
        calories: '420 kcal',
        proteinContent: '44g',
        carbohydrateContent: '18g',
        fatContent: '16g',
        fiberContent: '5g',
        sugarContent: '4g',
        saturatedFatContent: '3g',
        sodiumContent: '580mg',
      },
    })

    expect(draft.parsedIngredients.length).toBe(3)
    expect(draft.parsedIngredients[0]?.groupName).toBe('For the chicken')
    expect(draft.parsedIngredients[0]?.canonicalKey).toBe('chicken_breast')
    expect(draft.parsedIngredients[2]?.isStaple).toBe(true)
    expect(draft.ingredientFingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(draft.anchorFingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(draft.ingredientCoreKeys).toContain('chicken_breast')
    expect(draft.sugarPerServingG).toBe(4)
    expect(draft.sodiumPerServingMg).toBe(580)
    expect(draft.sourceName).toBe('Serious Eats')
    expect(draft.sourceAuthor).toBe('Kenji')
  })

  test('fetchAndExtractRecipeFromUrl blocks SSRF internal Docker hostnames and extracts Microdata/JSON-LD + verifies hero image', async () => {
    // 1. Single-label Docker service hostname MUST be blocked with 400
    const ssrfDocker = await fetchAndExtractRecipeFromUrl('http://meilisearch:7700/keys')
    expect(ssrfDocker.ok).toBe(false)
    if (!ssrfDocker.ok) {
      expect(ssrfDocker.status).toBe(400)
      expect(ssrfDocker.blocked).toBe(true)
    }

    // 2. Microdata Layer 3 + verified hero image via mocked fetchImpl
    const microdataHtml = `<!doctype html><html><head><title>Quick Tuna Bowl</title></head><body>
      <div itemscope itemtype="https://schema.org/Recipe">
        <h1 itemprop="name">Quick Tuna Bowl</h1>
        <img itemprop="image" src="https://cdn.recipes.example/tuna.jpg" />
        <meta itemprop="recipeYield" content="2 servings" />
        <meta itemprop="prepTime" content="PT10M" />
        <ul>
          <li itemprop="recipeIngredient">1 (5 oz) can tuna, drained</li>
          <li itemprop="recipeIngredient">1 tbsp light mayonnaise</li>
        </ul>
        <p itemprop="recipeInstructions">Mix tuna and mayo in a bowl.</p>
      </div>
    </body></html>`

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('tuna.jpg')) {
        expect(init?.method).toBe('HEAD')
        return new Response(null, { status: 200, headers: { 'content-type': 'image/jpeg' } })
      }
      return new Response(microdataHtml, { status: 200, headers: { 'content-type': 'text/html' } })
    }) as unknown as typeof fetch

    const extracted = await fetchAndExtractRecipeFromUrl('https://recipes.example/quick-tuna-bowl', {
      allowBrowserFallback: false,
      allowAiFallback: false,
      extractorOptions: { fetchImpl: mockFetch, skipDnsCheck: true },
    })

    expect(extracted.ok).toBe(true)
    if (!extracted.ok) return
    expect(extracted.layer).toBe('microdata')
    expect(extracted.draft.title).toBe('Quick Tuna Bowl')
    expect(extracted.draft.imageVerified).toBe(true)
    expect(extracted.draft.imageUrl).toBe('https://cdn.recipes.example/tuna.jpg')
    expect(extracted.draft.parsedIngredients.length).toBe(2)
    expect(extracted.draft.parsedIngredients[0]?.canonicalKey).toBe('tuna')
  })

  test('verifyRecipeHeroImage rejects SVG and non-image HTML responses', async () => {
    const svgCheck = await verifyRecipeHeroImage('https://cdn.example.com/icon.svg', { skipDnsCheck: true })
    expect(svgCheck.verified).toBe(false)

    const htmlFetch = (async () =>
      new Response('<html>blocked</html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })) as unknown as typeof fetch

    const htmlCheck = await verifyRecipeHeroImage('https://cdn.example.com/photo.jpg', {
      skipDnsCheck: true,
      fetchImpl: htmlFetch,
    })
    expect(htmlCheck.verified).toBe(false)
  })

  test('web brand & possessive strippers match canonicalizer rules', () => {
    expect(stripPossessiveTitleWeb("Ryan's Tuna Fish Sandwich #1")).toEqual({
      canonicalTitle: 'Tuna Fish Sandwich',
      variantDisplayName: "Ryan's Tuna Fish Sandwich #1",
    })
    expect(stripBrandsFromIngredientWeb("Duke's Light Mayonnaise", "Duke's").canonicalName).toBe('Light Mayonnaise')
  })
})

describe('RBAC, Validation & SSRF Guards on Phase 2C Web API Endpoints', () => {
  test('POST /api/recipes/import-url enforces RBAC (401/403) and blocks SSRF Docker hostnames (400)', async () => {
    const unauthRes = await importRecipeUrl({
      locals: unauthLocals,
      request: new Request('http://localhost/api/recipes/import-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://example.com/recipe' }),
      }),
    } as never)
    expect(unauthRes.status).toBe(401)

    const childSaveRes = await importRecipeUrl({
      locals: childLocals,
      request: new Request('http://localhost/api/recipes/import-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://example.com/recipe', save: true }),
      }),
    } as never)
    expect(childSaveRes.status).toBe(403)

    const ssrfRes = await importRecipeUrl({
      locals: adultLocals,
      request: new Request('http://localhost/api/recipes/import-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'http://agents:4100/health', previewOnly: true }),
      }),
    } as never)
    expect(ssrfRes.status).toBe(400)
  })

  test('Promote-to-Global analyze & commit routes enforce 401/403 RBAC and UUID/schema validation', async () => {
    const req = () =>
      new Request(`http://localhost/api/recipes/${RECIPE_ID}/promote/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'new_canonical' }),
      })

    expect(
      (await promoteAnalyzeStream({ locals: unauthLocals, params: { id: RECIPE_ID }, request: req() } as never)).status,
    ).toBe(401)
    expect(
      (await promoteAnalyzeStream({ locals: childLocals, params: { id: RECIPE_ID }, request: req() } as never)).status,
    ).toBe(403)
    expect(
      (await promoteAnalyzeStream({ locals: adultLocals, params: { id: 'not-a-uuid' }, request: req() } as never)).status,
    ).toBe(400)

    expect(
      (await promoteCommit({ locals: unauthLocals, params: { id: RECIPE_ID }, request: req() } as never)).status,
    ).toBe(401)
    expect(
      (await promoteCommit({ locals: childLocals, params: { id: RECIPE_ID }, request: req() } as never)).status,
    ).toBe(403)
    expect(
      (await promoteCommit({ locals: adultLocals, params: { id: 'bad-id' }, request: req() } as never)).status,
    ).toBe(400)

    // wiki_merge without targetGlobalRecipeId or expectedRevision -> 400
    const badWikiMerge = await promoteCommit({
      locals: adultLocals,
      params: { id: RECIPE_ID },
      request: new Request(`http://localhost/api/recipes/${RECIPE_ID}/promote/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'wiki_merge', wikiTipMarkdown: 'Add lemon zest.' }),
      }),
    } as never)
    expect(badWikiMerge.status).toBe(400)
  })

  test('Match-stores, hunt/stream, and hunt/import-batch enforce RBAC & payload validation', async () => {
    const matchReq = () =>
      new Request(`http://localhost/api/recipes/${RECIPE_ID}/match-stores`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    const matchUrl = new URL(`http://localhost/api/recipes/${RECIPE_ID}/match-stores`)

    expect(
      (await matchStores({ locals: unauthLocals, params: { id: RECIPE_ID }, request: matchReq(), url: matchUrl } as never))
        .status,
    ).toBe(401)
    expect(
      (await matchStores({ locals: childLocals, params: { id: RECIPE_ID }, request: matchReq(), url: matchUrl } as never))
        .status,
    ).toBe(403)

    expect(
      (
        await huntStream({
          locals: unauthLocals,
          request: new Request('http://localhost/api/recipes/hunt/stream', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: 'chicken soup' }),
          }),
        } as never)
      ).status,
    ).toBe(401)

    expect(
      (
        await huntStream({
          locals: adultLocals,
          request: new Request('http://localhost/api/recipes/hunt/stream', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: 'a' }),
          }),
        } as never)
      ).status,
    ).toBe(400)

    expect(
      (
        await huntImportBatch({
          locals: childLocals,
          request: new Request('http://localhost/api/recipes/hunt/import-batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              recipes: [{ title: 'Tuna Salad', ingredients: ['1 can tuna'] }],
            }),
          }),
        } as never)
      ).status,
    ).toBe(403)
  })
})
