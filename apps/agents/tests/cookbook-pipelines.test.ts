import { describe, expect, test } from 'bun:test'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from '@earendil-works/pi-ai'
import { createRecipeCanonicalizer, buildCanonicalTitleSuggestion, stripBrandsFromIngredientName } from '../src/canonicalizer'
import { createAgentDbRuntime } from '../src/db'
import { createAgentDocsManager } from '../src/docs'
import { createAiJobManager } from '../src/jobs'
import { createProviderManager } from '../src/providers'
import { createRecipeHunter, isListicleTitle } from '../src/recipe-hunter'
import {
  createAgentRunner,
  defaultConversationKind,
  PARALLEL_READ_ONLY_TOOLS,
  partitionToolCallRuns,
} from '../src/runner'
import { createLocalStoreMatcher, isSkippableStapleSlot } from '../src/store-matcher'
import { buildCookbookTools } from '../src/tools-cookbook'
import type { ToolExecutionContext } from '../src/tools'
import { BrowserServiceClient, type ExtractRecipeFromUrlOptions, type ExtractRecipeFromUrlResult } from '@meal-plan/crawler'

const HH_A = '11111111-1111-4111-8111-111111111111'
const HH_B = '22222222-2222-4222-8222-222222222222'
const RECIPE_TUNA = '33333333-3333-4333-8333-333333333333'
const RECIPE_GLOBAL_TUNA = '44444444-4444-4444-8444-444444444444'
const FAMILY_TUNA = '55555555-5555-4555-8555-555555555555'
const ING_1 = '66666666-6666-4666-8666-666666666661'
const ING_2 = '66666666-6666-4666-8666-666666666662'
const ING_3 = '66666666-6666-4666-8666-666666666663'
const ING_SALT = '66666666-6666-4666-8666-666666666664'
const PROD_MAYO = '77777777-7777-4777-8777-777777777771'
const PROD_TUNA = '77777777-7777-4777-8777-777777777772'
const PROD_QUARANTINED = '77777777-7777-4777-8777-777777777773'
const PROD_EGGS = '77777777-7777-4777-8777-777777777774'
const STORE_WALMART = '88888888-8888-4888-8888-888888888881'

function makeTestEnv() {
  const dbRuntime = createAgentDbRuntime({ disableDb: true, disableMeili: true })
  const docsManager = createAgentDocsManager(dbRuntime)
  const providers = createProviderManager(dbRuntime)
  const jobs = createAiJobManager({ dbRuntime })
  const browserClient = new BrowserServiceClient()
  const runner = createAgentRunner({ dbRuntime, docsManager, providers, browserClient })
  return { dbRuntime, docsManager, providers, jobs, browserClient, runner }
}

function seedTunaHouseholdRecipe(env: ReturnType<typeof makeTestEnv>) {
  env.dbRuntime.memory.dishFamilies.set(FAMILY_TUNA, {
    id: FAMILY_TUNA,
    parentId: null,
    nodeKind: 'dish_family',
    slug: 'tuna-fish-meals',
    path: 'sandwiches-wraps/tuna-fish-meals',
    depth: 1,
    name: 'Tuna Fish Meals',
    aliases: ['tuna sandwich', 'tuna melt', 'tuna salad'],
    description: 'Canned tuna sandwiches, wraps, and melts.',
  })

  env.dbRuntime.memory.products.set(PROD_MAYO, {
    id: PROD_MAYO,
    externalId: 'ai:dukes-light-mayo',
    source: 'ai_researched',
    householdId: null,
    status: 'active',
    productKind: 'packaged_sku',
    canonicalKey: 'mayonnaise',
    name: "Duke's Light Mayonnaise",
    brand: "Duke's",
    category: 'Condiments',
    upc: null,
    imageUrl: null,
    servingSizeText: '1 tbsp (15g)',
    servingWeightGrams: 15,
    servingsPerContainer: 30,
    packageWeightGrams: 450,
    calories: 50,
    proteinG: 0,
    carbsG: 1,
    fatG: 5,
    fiberG: 0,
    sugarG: 0,
    addedSugarG: 0,
    saturatedFatG: 1,
    sodiumMg: 120,
    cholesterolMg: 5,
    micronutrients: {},
    ingredientsText: null,
    ingredientFlags: [],
    novaGroup: 3,
    allergens: ['egg'],
    aiResearchNotes: null,
    verified: true,
    listings: [{ storeId: STORE_WALMART, chainSlug: 'walmart', priceCents: 450 }],
  })

  env.dbRuntime.memory.products.set(PROD_TUNA, {
    id: PROD_TUNA,
    externalId: 'ai:starkist-tuna',
    source: 'ai_researched',
    householdId: null,
    status: 'active',
    productKind: 'packaged_sku',
    canonicalKey: 'tuna',
    name: 'StarKist Chunk Light Tuna in Water 5 oz Can',
    brand: 'StarKist',
    category: 'Canned Seafood',
    upc: null,
    imageUrl: null,
    servingSizeText: '1 can (113g)',
    servingWeightGrams: 113,
    servingsPerContainer: 1,
    packageWeightGrams: 113,
    calories: 90,
    proteinG: 20,
    carbsG: 0,
    fatG: 0.5,
    fiberG: 0,
    sugarG: 0,
    addedSugarG: 0,
    saturatedFatG: 0,
    sodiumMg: 320,
    cholesterolMg: 35,
    micronutrients: {},
    ingredientsText: null,
    ingredientFlags: ['high_protein'],
    novaGroup: 1,
    allergens: ['fish'],
    aiResearchNotes: null,
    verified: true,
    listings: [{ storeId: STORE_WALMART, chainSlug: 'walmart', priceCents: 128 }],
  })

  env.dbRuntime.memory.products.set(PROD_QUARANTINED, {
    id: PROD_QUARANTINED,
    externalId: 'legacy:homemade-eggs',
    source: 'manual',
    householdId: null,
    status: 'quarantined',
    quarantineReason: 'legacy_assembled_meal_product',
    productKind: 'whole_food',
    canonicalKey: 'egg',
    name: 'Quarantined Bad Egg Combo',
    brand: 'Homemade',
    category: 'Dairy & Eggs',
    upc: null,
    imageUrl: null,
    servingSizeText: '1 egg (50g)',
    servingWeightGrams: 50,
    servingsPerContainer: 12,
    packageWeightGrams: 600,
    calories: 70,
    proteinG: 6,
    carbsG: 0,
    fatG: 5,
    fiberG: 0,
    sugarG: 0,
    addedSugarG: 0,
    saturatedFatG: 1.5,
    sodiumMg: 70,
    cholesterolMg: 185,
    micronutrients: {},
    ingredientsText: null,
    ingredientFlags: [],
    novaGroup: 1,
    allergens: ['egg'],
    aiResearchNotes: null,
    verified: false,
  })

  env.dbRuntime.memory.localStores.push({
    id: STORE_WALMART,
    householdId: HH_A,
    name: 'Walmart Supercenter',
    chainSlug: 'walmart',
    storeRole: 'primary',
    approved: true,
    address: '100 Main St',
    latitude: 39.1,
    longitude: -78.2,
    distanceMiles: 3.1,
  })

  env.dbRuntime.memory.recipes.push({
    id: RECIPE_TUNA,
    householdId: HH_A,
    scope: 'household',
    title: "Ryan's Tuna Fish Sandwich #1",
    sourceUrl: null,
    servings: 1,
    prepMinutes: 5,
    cookMinutes: 0,
    effortLevel: 'quick_15',
    equipmentTags: [],
    kidFriendlyScore: 4,
    ingredientsJson: [
      { name: 'StarKist Chunk Light Tuna', amount: '1 can', grams: 113, productId: PROD_TUNA },
      { name: "Duke's Light Mayonnaise", amount: '1 tbsp', grams: 15, productId: PROD_MAYO },
      { name: 'Hard-Boiled Eggs', amount: '2 large' },
    ],
    stepsJson: ['Drain tuna and mix with mayo and chopped eggs.', 'Assemble on toasted bread.'],
    memberTweaksJson: { Ryan: 'Extra black pepper & toasted sourdough' },
    wikiMarkdown: 'Chill the tuna mix for 5 minutes for best texture.',
    caloriesPerServing: 480,
    proteinPerServingG: 42,
    carbsPerServingG: 34,
    fatPerServingG: 16,
    fiberPerServingG: 5,
  })

  env.dbRuntime.memory.recipeIngredients.set(RECIPE_TUNA, [
    {
      id: ING_1,
      recipeId: RECIPE_TUNA,
      sortOrder: 0,
      groupName: null,
      canonicalName: 'StarKist Chunk Light Tuna',
      canonicalKey: 'tuna',
      quantity: 1,
      quantityMax: null,
      unit: 'can',
      amountText: '1 can',
      packageSizeText: '5 oz',
      grams: 113,
      prepNote: 'drained',
      isOptional: false,
      isStaple: false,
      defaultProductId: PROD_TUNA,
      fallbackCalories: 90,
      fallbackProteinG: 20,
      fallbackCarbsG: 0,
      fallbackFatG: 0.5,
      fallbackFiberG: 0,
      fallbackSugarG: 0,
      fallbackAddedSugarG: 0,
      fallbackSaturatedFatG: 0,
      fallbackSodiumMg: 320,
      fallbackSource: 'product',
    },
    {
      id: ING_2,
      recipeId: RECIPE_TUNA,
      sortOrder: 1,
      groupName: null,
      canonicalName: "Duke's Light Mayonnaise",
      canonicalKey: 'mayonnaise',
      quantity: 1,
      quantityMax: null,
      unit: 'tbsp',
      amountText: '1 tbsp',
      packageSizeText: null,
      grams: 15,
      prepNote: null,
      isOptional: false,
      isStaple: false,
      defaultProductId: PROD_MAYO,
      fallbackCalories: 50,
      fallbackProteinG: 0,
      fallbackCarbsG: 1,
      fallbackFatG: 5,
      fallbackFiberG: 0,
      fallbackSugarG: 0,
      fallbackAddedSugarG: 0,
      fallbackSaturatedFatG: 1,
      fallbackSodiumMg: 120,
      fallbackSource: 'product',
    },
    {
      id: ING_3,
      recipeId: RECIPE_TUNA,
      sortOrder: 2,
      groupName: null,
      canonicalName: 'Hard-Boiled Eggs',
      canonicalKey: 'egg',
      quantity: 2,
      quantityMax: null,
      unit: 'egg',
      amountText: '2 eggs',
      packageSizeText: null,
      grams: null,
      prepNote: 'chopped',
      isOptional: false,
      isStaple: false,
      defaultProductId: null,
      fallbackCalories: 0,
      fallbackProteinG: 0,
      fallbackCarbsG: 0,
      fallbackFatG: 0,
      fallbackFiberG: 0,
      fallbackSugarG: 0,
      fallbackAddedSugarG: 0,
      fallbackSaturatedFatG: 0,
      fallbackSodiumMg: 0,
      fallbackSource: null,
    },
    {
      id: ING_SALT,
      recipeId: RECIPE_TUNA,
      sortOrder: 3,
      groupName: null,
      canonicalName: 'Kosher Salt',
      canonicalKey: 'salt',
      quantity: 1,
      quantityMax: null,
      unit: 'pinch',
      amountText: '1 pinch',
      packageSizeText: null,
      grams: null,
      prepNote: null,
      isOptional: false,
      isStaple: true,
      defaultProductId: null,
      fallbackCalories: 0,
      fallbackProteinG: 0,
      fallbackCarbsG: 0,
      fallbackFatG: 0,
      fallbackFiberG: 0,
      fallbackSugarG: 0,
      fallbackAddedSugarG: 0,
      fallbackSaturatedFatG: 0,
      fallbackSodiumMg: 0,
      fallbackSource: null,
    },
  ])
}

describe('Pipeline 2 — Recipe Canonicalizer & Dedup Engine', () => {
  test('strips possessive prefixes and retail brands cleanly while preserving sourceIngredientId', () => {
    const title = buildCanonicalTitleSuggestion("Ryan's Tuna Fish Sandwich #1")
    expect(title.canonicalTitle).toBe('Tuna Fish Sandwich')
    expect(title.variantDisplayName).toBe("Ryan's Tuna Fish Sandwich #1")

    const stripped = stripBrandsFromIngredientName("Duke's Light Mayonnaise", "Duke's")
    expect(stripped.canonicalName).toBe('Light Mayonnaise')
    expect(stripped.canonicalKey).toBe('mayonnaise')
    expect(stripped.wasBrandStripped).toBe(true)
  })

  test('Day-1 Empty Global Guard locks verdict=distinct_dish, preserves sourceIngredientId, flags 0-kcal warnings & matches Dish Family', async () => {
    const env = makeTestEnv()
    seedTunaHouseholdRecipe(env)

    const canonicalizer = createRecipeCanonicalizer({
      dbRuntime: env.dbRuntime,
      providers: env.providers,
      docsManager: env.docsManager,
    })

    const events: string[] = []
    const res = await canonicalizer.analyzePromotion({
      recipeId: RECIPE_TUNA,
      householdId: HH_A,
      onEvent: (ev) => events.push(ev.type),
    })

    expect(res.ok).toBe(true)
    if (!res.ok) return

    // Day-1 Empty Global Guard invariants
    expect(res.isEmptyGlobalCatalog).toBe(true)
    expect(res.allowVariantOrWikiMerge).toBe(false)
    expect(res.verdict).toBe('distinct_dish')
    expect(res.recommendedAction).toBe('new_canonical')
    expect(res.matchedCanonicalRecipeId).toBeNull()
    expect(res.usedAiJudge).toBe(false)

    // Title & Dish Family matching
    expect(res.globalPreview.canonicalTitle).toBe('Tuna Fish Sandwich')
    expect(res.variantDisplayName).toBe("Ryan's Tuna Fish Sandwich #1")
    expect(res.suggestedDishFamilyId).toBe(FAMILY_TUNA)
    expect(res.suggestedDishFamilyName).toBe('Tuna Fish Meals')

    // Brand stripping preserves sourceIngredientId & strips private items
    expect(res.globalPreview.strippedLocalProductCount).toBe(2)
    expect(res.globalPreview.ingredients[0]?.sourceIngredientId).toBe(ING_1)
    expect(res.globalPreview.ingredients[1]?.sourceIngredientId).toBe(ING_2)
    expect(res.globalPreview.ingredients[1]?.canonicalName).toBe('Light Mayonnaise')
    expect(res.globalPreview.strippedPrivateItems.some((s) => s.kind === 'member_tweaks')).toBe(true)

    // Unresolved warning for ING_3 (0 kcal & missing grams), NOT for ING_SALT (staple)
    expect(res.unresolvedWarnings.length).toBe(1)
    expect(res.unresolvedWarnings[0]?.sourceIngredientId).toBe(ING_3)
    expect(res.unresolvedWarnings[0]?.reason).toBe('zero_calories_and_missing_grams')
    expect(events).toContain('analysis')
  })

  test('server deterministically validates AI candidate IDs (blocks hallucinated IDs) and computes exact DB macro deltas', async () => {
    const env = makeTestEnv()
    seedTunaHouseholdRecipe(env)

    // Seed an existing Global recipe sharing core keys
    env.dbRuntime.memory.recipes.push({
      id: RECIPE_GLOBAL_TUNA,
      householdId: null,
      scope: 'global',
      title: 'Classic Tuna Fish Sandwich',
      dishFamilyId: FAMILY_TUNA,
      sourceUrl: null,
      servings: 1,
      prepMinutes: 5,
      cookMinutes: 0,
      effortLevel: 'quick_15',
      equipmentTags: [],
      kidFriendlyScore: 4,
      ingredientsJson: [],
      stepsJson: ['Mix tuna and mayo.'],
      memberTweaksJson: {},
      ingredientCoreKeys: ['tuna', 'mayonnaise', 'egg'],
      caloriesPerServing: 400,
      proteinPerServingG: 35,
      carbsPerServingG: 30,
      fatPerServingG: 14,
      fiberPerServingG: 4,
    })

    // Mock AI judge returning a HALLUCINATED UUID
    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false }],
    })
    faux.setResponses([
      fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            verdict: 'variant',
            matchedCanonicalRecipeId: '99999999-9999-4999-8999-999999999999', // hallucinated!
            suggestedCanonicalTitle: 'High-Protein Egg & Tuna Sandwich',
            suggestedDishFamilyId: FAMILY_TUNA,
            variantDiffSummary: 'Adds hard-boiled eggs',
            rationale: 'Shares tuna & mayo core with higher protein.',
            confidence: 0.88,
          }),
        ),
      ]),
    ])
    env.providers.registerRuntimeProvider(faux.provider, 'site')

    const canonicalizer = createRecipeCanonicalizer({
      dbRuntime: env.dbRuntime,
      providers: env.providers,
      docsManager: env.docsManager,
    })

    const res = await canonicalizer.analyzePromotion({
      recipeId: RECIPE_TUNA,
      householdId: HH_A,
      scope: 'site',
    })

    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(res.usedAiJudge).toBe(true)
    expect(res.allowVariantOrWikiMerge).toBe(true)
    // Hallucinated UUID MUST be replaced with real retrieved candidate ID
    expect(res.matchedCanonicalRecipeId).toBe(RECIPE_GLOBAL_TUNA)
    expect(res.candidates[0]?.macroDelta.calories).toBe(80) // 480 - 400 exact DB delta!
    expect(res.candidates[0]?.macroDelta.proteinG).toBe(7) // 42 - 35 exact DB delta!
  })
})

describe('Pipeline 3 — Streaming AI Recipe Hunter', () => {
  test('short-circuits Kagi on first failure, filters junk/listicles, uses Layers 1-3 ONLY, checks dedup & short-circuits at targetCount', async () => {
    const env = makeTestEnv()
    seedTunaHouseholdRecipe(env)

    // Configure a Kagi key in memory so hunter attempts Kagi first
    env.dbRuntime.memory.providers.set('site:kagi', {
      id: 'kagi',
      lane: 'chat',
      label: 'Kagi',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://kagi.com/api/v1',
      authMode: 'api-key',
      encryptedSecret: null,
      secretMask: null,
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })

    let kagiCalls = 0
    let searxCalls = 0
    const seenExtractOpts: Array<ExtractRecipeFromUrlOptions | undefined> = []

    const hunter = createRecipeHunter({
      dbRuntime: env.dbRuntime,
      providers: {
        ...env.providers,
        resolveKagiApiKey: async () => 'fake-kagi-key',
        resolveSearxngUrl: async () => 'http://searxng.test',
      },
      jobs: env.jobs,
      kagiSearchFn: async () => {
        kagiCalls++
        return { ok: false, hits: [], error: 'HTTP 401 Invalid Kagi token' }
      },
      searxngSearchFn: async () => {
        searxCalls++
        return {
          ok: true,
          hits: [
            { title: 'Tuna Pin', url: 'https://pinterest.com/pin/123', snippet: '', source: 'searxng' },
            { title: 'NYT Tuna Melt', url: 'https://cooking.nytimes.com/recipes/123', snippet: '', source: 'searxng' },
            { title: '25 Best Tuna Recipes for Lunch', url: 'https://foodblog.example/tuna-ideas', snippet: '', source: 'searxng' },
            { title: 'Peanut Tuna Bowl', url: 'https://budgetbytes.com/peanut-tuna-bowl', snippet: '', source: 'searxng' },
            { title: 'Mediterranean Tuna Salad', url: 'https://seriouseats.com/mediterranean-tuna', snippet: '', source: 'searxng' },
            { title: 'Crispy Tuna Melt', url: 'https://skinnytaste.com/crispy-tuna-melt', snippet: '', source: 'searxng' },
            { title: 'Extra Tuna Wrap', url: 'https://simplyrecipes.com/tuna-wrap', snippet: '', source: 'searxng' },
          ],
        }
      },
      extractRecipeFn: async (url, opts): Promise<ExtractRecipeFromUrlResult> => {
        seenExtractOpts.push(opts)
        if (url.includes('peanut-tuna')) {
          return {
            ok: true,
            layer: 'jsonld',
            finalUrl: url,
            recipe: {
              title: 'Peanut Tuna Bowl',
              servings: '2',
              prepTime: 'PT10M',
              ingredients: ['1 can tuna', '2 tbsp peanut butter', '1 cup rice'],
              instructions: ['Mix and serve.'],
              nutrition: { calories: '420', proteinContent: '32g' },
            },
          }
        }
        const isMed = url.includes('mediterranean')
        return {
          ok: true,
          layer: 'jsonld',
          finalUrl: url,
          recipe: {
            title: isMed ? 'Mediterranean Tuna Salad' : 'Crispy Tuna Melt',
            imageUrl: 'https://images.example.com/tuna.jpg',
            servings: '2',
            prepTime: 'PT10M',
            cookTime: 'PT5M',
            ingredients: isMed
              ? ['1 can tuna', '1 tbsp olive oil', '1/2 cup cucumber']
              : ['1 can tuna', '2 slices sourdough bread', '1 slice cheddar cheese'],
            instructions: ['Combine ingredients and serve.'],
            nutrition: { calories: '340 kcal', proteinContent: '34 g' },
          },
        }
      },
      verifyImageFn: async () => true,
    })

    const filteredEvents: string[] = []
    const streamedCards: string[] = []

    const res = await hunter.hunt({
      query: 'high protein tuna lunch',
      householdId: HH_A,
      targetCount: 2,
      excludeAllergens: ['peanuts'],
      onEvent: (ev) => {
        if (ev.type === 'filtered') filteredEvents.push(`${ev.item.stage}:${ev.item.url}`)
        if (ev.type === 'recipe') streamedCards.push(ev.card.title)
      },
    })

    // Single-failure Kagi short-circuit: called ONLY ONCE across all queries!
    expect(kagiCalls).toBe(1)
    expect(res.kagiShortCircuited).toBe(true)
    expect(searxCalls).toBeGreaterThanOrEqual(1)

    // Strictly Layers 1–3 ONLY (NEVER Playwright browser or AI fallback!)
    expect(seenExtractOpts.length).toBeGreaterThan(0)
    for (const o of seenExtractOpts) {
      expect(o?.allowBrowserFallback).toBe(false)
      expect(o?.allowAiFallback).toBe(false)
      expect(o?.rejectJunkSources).toBe(true)
      expect(o?.timeoutMs).toBe(6000)
    }

    // Filtered social, paywall, listicle title, and allergen hit transparently
    expect(isListicleTitle('25 Best Tuna Recipes for Lunch')).toBe(true)
    expect(filteredEvents.some((e) => e.includes('pinterest.com'))).toBe(true)
    expect(filteredEvents.some((e) => e.includes('cooking.nytimes.com'))).toBe(true)
    expect(filteredEvents.some((e) => e.startsWith('listicle_title:'))).toBe(true)
    expect(filteredEvents.some((e) => e.startsWith('allergen_block:'))).toBe(true)

    // Short-circuited cleanly at targetCount = 2
    expect(res.cards.length).toBe(2)
    expect(streamedCards.length).toBe(2)
    expect(res.partial).toBe(false)
    expect(res.cards[0]?.imageVerified).toBe(true)
    expect(res.cards[0]?.dedupBadge.status).toBe('new')
  })
})

describe('Pipeline 4 — Local Store Auto-Matcher', () => {
  test('skips staples & quarantined products, preserves lockedByUser, coalesces concurrent research & routes missing items', async () => {
    const env = makeTestEnv()
    seedTunaHouseholdRecipe(env)

    // Lock ING_1 (tuna) by user so store matcher NEVER overwrites it when force=false
    env.dbRuntime.memory.householdRecipeBindings.set(RECIPE_TUNA, [
      {
        id: '99999999-9999-4999-8999-999999999991',
        householdId: HH_A,
        recipeId: RECIPE_TUNA,
        recipeIngredientId: ING_1,
        productId: PROD_TUNA,
        preferredStoreId: STORE_WALMART,
        storeListingId: null,
        overrideQuantity: null,
        overrideUnit: null,
        overrideGrams: null,
        substitutionNote: null,
        bindingSource: 'user_selected',
        confidence: 1,
        lockedByUser: true,
      },
    ])

    // Pantry has Duke's Mayo in stock (100%)
    env.dbRuntime.memory.pantryItems.push({
      id: '99999999-9999-4999-8999-999999999992',
      householdId: HH_A,
      productId: PROD_MAYO,
      canonicalKey: 'mayonnaise',
      name: "Duke's Light Mayonnaise",
      location: 'fridge',
      stockRole: 'flavor_multiplier',
      quantityText: '1 jar',
      percentRemaining: 80,
      expiresAt: null,
      autoRestock: false,
    })

    let researchCalls = 0
    const matcher = createLocalStoreMatcher({
      dbRuntime: env.dbRuntime,
      providers: env.providers,
      jobs: env.jobs,
      researchIngredientFn: async ({ canonicalKey }) => {
        researchCalls++
        await new Promise((r) => setTimeout(r, 40))
        if (canonicalKey === 'egg') {
          // Simulate product-researcher saving the newly discovered active Product Card
          env.dbRuntime.memory.products.set(PROD_EGGS, {
            id: PROD_EGGS,
            externalId: 'ai:walmart-eggs-12',
            source: 'ai_researched',
            householdId: null,
            status: 'active',
            productKind: 'whole_food',
            canonicalKey: 'egg',
            name: 'Great Value Large White Eggs 12 ct',
            brand: 'Great Value',
            category: 'Dairy & Eggs',
            upc: null,
            imageUrl: null,
            servingSizeText: '1 egg (50g)',
            servingWeightGrams: 50,
            servingsPerContainer: 12,
            packageWeightGrams: 600,
            calories: 70,
            proteinG: 6,
            carbsG: 0,
            fatG: 5,
            fiberG: 0,
            sugarG: 0,
            addedSugarG: 0,
            saturatedFatG: 1.5,
            sodiumMg: 70,
            cholesterolMg: 185,
            micronutrients: {},
            ingredientsText: null,
            ingredientFlags: [],
            novaGroup: 1,
            allergens: ['egg'],
            aiResearchNotes: null,
            verified: true,
            listings: [{ storeId: STORE_WALMART, chainSlug: 'walmart', priceCents: 360 }],
          })
          return {
            productId: PROD_EGGS,
            name: 'Great Value Large White Eggs 12 ct',
            brand: 'Great Value',
            preferredStoreId: STORE_WALMART,
            storeListingId: null,
            priceCents: 360,
            confidence: 0.9,
          }
        }
        return null
      },
    })

    expect(isSkippableStapleSlot({ canonicalName: 'Salt', canonicalKey: 'salt', unit: 'pinch', isStaple: true })).toBe(true)

    // Fire TWO concurrent match calls to verify single-flight coalescing!
    const [resA, resB] = await Promise.all([
      matcher.matchRecipe({ recipeId: RECIPE_TUNA, householdId: HH_A }),
      matcher.matchRecipe({ recipeId: RECIPE_TUNA, householdId: HH_A }),
    ])

    expect(resA.ok).toBe(true)
    expect(resB.ok).toBe(true)
    if (!resA.ok) return

    // Single-flight coalescer ensures egg research ran ONLY ONCE across concurrent runs!
    expect(researchCalls).toBe(1)

    const tunaItem = resA.items.find((i) => i.recipeIngredientId === ING_1)
    const mayoItem = resA.items.find((i) => i.recipeIngredientId === ING_2)
    const eggItem = resA.items.find((i) => i.recipeIngredientId === ING_3)
    const saltItem = resA.items.find((i) => i.recipeIngredientId === ING_SALT)

    expect(tunaItem?.status).toBe('locked')
    expect(tunaItem?.lockedByUser).toBe(true)
    expect(mayoItem?.status).toBe('matched')
    expect(mayoItem?.bindingSource).toBe('pantry_auto')
    expect(eggItem?.status).toBe('matched')
    expect(eggItem?.productId).toBe(PROD_EGGS)
    expect(eggItem?.productId).not.toBe(PROD_QUARANTINED) // quarantined product NEVER bound!
    expect(saltItem?.status).toBe('skipped_staple')

    // Honest amortized cost: Tuna ($1.28) + 1 tbsp Mayo ($4.50 * 15/450 = $0.15) + 2 eggs ($3.60 * 2/12 = $0.60) = 203 cents
    expect(resA.economics.estimatedLocalCostPerServingCents).toBe(203)
    expect(resA.economics.costCoverage.isPartial).toBe(false)
    expect(resA.economics.pantryCoverage.inPantryCount).toBe(1) // mayo in pantry
    expect(resA.missingShoppingItems.length).toBe(2) // tuna + eggs routed to Walmart
    expect(resA.missingShoppingItems[0]?.storeId).toBe(STORE_WALMART)
  })

  test('backgroundStep2 hands off remaining unmatched ingredients to ai_jobs immediately after Step 1', async () => {
    const env = makeTestEnv()
    seedTunaHouseholdRecipe(env)

    const events: string[] = []
    const matcher = createLocalStoreMatcher({
      dbRuntime: env.dbRuntime,
      providers: env.providers,
      jobs: env.jobs,
      researchIngredientFn: async () => null,
    })

    const res = await matcher.matchRecipe({
      recipeId: RECIPE_TUNA,
      householdId: HH_A,
      backgroundStep2: true,
      onEvent: (ev) => events.push(ev.type),
    })

    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.handedOffToBackground).toBe(true)
    expect(res.remainingResearchCount).toBe(1) // eggs unmatched locally
    expect(events).toContain('handoff')
    expect(res.jobId).toBeTruthy()
  })
})

describe('Cookbook Agent Tools, Runner Parallelism & Markdown Docs', () => {
  test('get_recipe_wiki enforces tenant readability and propose_recipe_promotion is strictly dry-run', async () => {
    const env = makeTestEnv()
    seedTunaHouseholdRecipe(env)

    const tools = buildCookbookTools({ jobs: env.jobs, docsManager: env.docsManager })
    const makeCtx = (householdId: string): ToolExecutionContext => ({
      dbRuntime: env.dbRuntime,
      providers: env.providers,
      browserClient: env.browserClient,
      householdId,
      sessionId: 'test-session',
      collectedProductCards: [],
      collectedLoggedItems: [],
      trace: [],
    })

    // Cross-household IDOR blocked cleanly!
    const denied = (await tools.get_recipe_wiki!.execute({ recipeId: RECIPE_TUNA }, makeCtx(HH_B))) as {
      ok: boolean
      error?: string
    }
    expect(denied.ok).toBe(false)

    // Owner household reads full wiki + bindings + economics
    const allowed = (await tools.get_recipe_wiki!.execute({ recipeId: RECIPE_TUNA }, makeCtx(HH_A))) as {
      ok: boolean
      recipe?: { title: string; memberTweaksJson?: Record<string, string> }
      ingredients?: unknown[]
      economics?: { servings: number }
    }
    expect(allowed.ok).toBe(true)
    expect(allowed.recipe?.title).toBe("Ryan's Tuna Fish Sandwich #1")
    expect(allowed.recipe?.memberTweaksJson?.Ryan).toBeTruthy()
    expect(allowed.ingredients?.length).toBe(4)

    // propose_recipe_promotion is strictly dry-run (does NOT insert a Global recipe!)
    const beforeCount = env.dbRuntime.memory.recipes.length
    const promo = (await tools.propose_recipe_promotion!.execute({ recipeId: RECIPE_TUNA }, makeCtx(HH_A))) as {
      ok: boolean
      dryRun?: boolean
      analysis?: { verdict: string }
    }
    expect(promo.ok).toBe(true)
    expect(promo.dryRun).toBe(true)
    expect(promo.analysis?.verdict).toBe('distinct_dish')
    expect(env.dbRuntime.memory.recipes.length).toBe(beforeCount)
  })

  test('runner partitionToolCallRuns parallelizes ONLY contiguous stateless read runs (excluding browser_session & mutating tools)', () => {
    expect(PARALLEL_READ_ONLY_TOOLS.has('browser_session')).toBe(false)
    expect(PARALLEL_READ_ONLY_TOOLS.has('save_product_card')).toBe(false)
    expect(PARALLEL_READ_ONLY_TOOLS.has('log_food')).toBe(false)
    expect(PARALLEL_READ_ONLY_TOOLS.has('get_recipe_wiki')).toBe(true)

    const calls = [
      { id: '1', name: 'search_catalog' },
      { id: '2', name: 'pantry_lookup' },
      { id: '3', name: 'recipe_search' },
      { id: '4', name: 'save_product_card' },
      { id: '5', name: 'browser_session' },
      { id: '6', name: 'medical_rag' },
      { id: '7', name: 'get_store_deals' },
    ]
    const runs = partitionToolCallRuns(calls)
    expect(runs.length).toBe(4)
    expect(runs[0]).toEqual({ parallel: true, calls: [calls[0]!, calls[1]!, calls[2]!] })
    expect(runs[1]).toEqual({ parallel: false, calls: [calls[3]!] })
    expect(runs[2]).toEqual({ parallel: false, calls: [calls[4]!] })
    expect(runs[3]).toEqual({ parallel: true, calls: [calls[5]!, calls[6]!] })

    // defaultConversationKind delegates to @meal-plan/ai isBackgroundAgent()
    expect(defaultConversationKind('recipe-canonicalizer')).toBe('background_job')
    expect(defaultConversationKind('recipe-hunter')).toBe('background_job')
    expect(defaultConversationKind('log-solidifier')).toBe('background_job')
    expect(defaultConversationKind('store-scout')).toBe('background_job')
    expect(defaultConversationKind('kitchen-chat')).toBe('user_chat')
    expect(defaultConversationKind('meal-planner')).toBe('user_chat')
  })

  test('runner preserves exact toolCalls order across parallel read-only tool calls', async () => {
    const env = makeTestEnv()
    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false }],
    })
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('pantry_lookup', {}, { id: 'call-a' }),
          fauxToolCall('recipe_search', { query: 'tuna' }, { id: 'call-b' }),
          fauxToolCall('medical_rag', { query: 'protein' }, { id: 'call-c' }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage([fauxText('All three checks completed in order.')]),
    ])
    env.providers.registerRuntimeProvider(faux.provider, 'site')

    const turn = await env.runner.runTurn({
      agentId: 'kitchen-chat',
      scope: 'site',
      message: 'Check pantry, recipes, and protein science.',
      allowedTools: ['pantry_lookup', 'recipe_search', 'medical_rag'],
    })

    expect(turn.ok).toBe(true)
    const toolTraceIds = turn.trace.filter((t) => t.kind === 'tool').map((t) => t.id)
    expect(toolTraceIds).toEqual(['call-a', 'call-b', 'call-c'])
  })

  test('new cookbook & profile agent Markdown docs load and render tool descriptions cleanly', async () => {
    const env = makeTestEnv()
    const docs = await env.docsManager.listDocs()
    const ids = docs.map((d) => d.id)
    expect(ids).toContain('profiles/recipe-canonicalizer')
    expect(ids).toContain('profiles/recipe-hunter')
    expect(ids).toContain('tools/cookbook')

    const registry = await env.docsManager.getEffectiveRegistry()
    expect(env.docsManager.getToolDescription(registry, 'get_recipe_wiki', {})).toContain('Recipe Wiki')
    expect(env.docsManager.getToolDescription(registry, 'hunt_recipes', {})).toContain('Layers 1–3')
    expect(env.docsManager.getToolDescription(registry, 'match_recipe_to_stores', {})).toContain('Step 1')
    expect(env.docsManager.getToolDescription(registry, 'propose_recipe_promotion', {})).toContain('dry-run')
  })
})
