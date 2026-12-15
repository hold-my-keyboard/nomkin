import { describe, expect, test } from 'bun:test'
import { BrowserServiceClient } from '@meal-plan/crawler'
import { createAgentsApp } from '../src/app'
import { dispatchTool, TOOL_REGISTRY, type ToolExecutionContext } from '../src/tools'

const HH_A = '11111111-1111-4111-8111-111111111111'
const HH_B = '22222222-2222-4222-8222-222222222222'
const MEMBER_A = '33333333-3333-4333-8333-333333333333'
const RECIPE_A = '44444444-4444-4444-8444-444444444441'
const RECIPE_B = '44444444-4444-4444-8444-444444444442'
const RECIPE_GLOBAL = '44444444-4444-4444-8444-444444444443'
const LOG_TUNA = '55555555-5555-4555-8555-555555555551'
const PROD_TUNA = '66666666-6666-4666-8666-666666666661'
const PROD_MAYO = '66666666-6666-4666-8666-666666666662'
const PROD_EGGS = '66666666-6666-4666-8666-666666666663'
const PROD_BREAD = '66666666-6666-4666-8666-666666666664'
const PROD_PEPSI = '66666666-6666-4666-8666-666666666665'
const PROD_QUARANTINED = '66666666-6666-4666-8666-666666666666'
const PROD_HH_B = '66666666-6666-4666-8666-666666666667'
const STORE_WALMART = '77777777-7777-4777-8777-777777777771'
const ING_TUNA = '88888888-8888-4888-8888-888888888881'
const ING_MAYO = '88888888-8888-4888-8888-888888888882'
const FAMILY_TUNA = '99999999-9999-4999-8999-999999999991'

function makeApp(extra?: Parameters<typeof createAgentsApp>[0]) {
  return createAgentsApp({
    disableDb: true,
    disableMeili: true,
    startSolidifierPoller: false,
    ...extra,
  })
}

function makeToolCtx(ctx: ReturnType<typeof makeApp>, householdId?: string): ToolExecutionContext {
  return {
    dbRuntime: ctx.dbRuntime,
    providers: ctx.providers,
    browserClient: new BrowserServiceClient(),
    docsManager: ctx.docsManager,
    jobs: ctx.solidifier.jobs,
    runner: ctx.runner,
    canonicalizer: ctx.canonicalizer,
    hunter: ctx.recipeHunter,
    storeMatcher: ctx.storeMatcher,
    enqueueSolidify: ctx.solidifier.enqueue,
    householdId,
    memberId: MEMBER_A,
    sessionId: 'phase2d-test-session',
    collectedProductCards: [],
    collectedLoggedItems: [],
    collectedHuntedRecipes: [],
    collectedRecipeMatches: [],
    trace: [],
  }
}

function seedTunaMealCatalog(ctx: ReturnType<typeof makeApp>) {
  ctx.dbRuntime.memory.products.set(PROD_TUNA, {
    id: PROD_TUNA,
    externalId: 'upc:080000516724',
    source: 'ai_researched',
    householdId: null,
    productKind: 'packaged_sku',
    status: 'active',
    canonicalKey: 'tuna',
    name: 'Chunk Light Tuna in Water 5 oz Can',
    brand: 'StarKist',
    category: 'Canned Seafood',
    upc: '080000516724',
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
    ingredientsText: 'Light Tuna, Water, Vegetable Broth, Salt',
    ingredientFlags: ['high_protein'],
    novaGroup: 1,
    allergens: ['fish'],
    aiResearchNotes: null,
    verified: true,
    listings: [{ storeId: STORE_WALMART, chainSlug: 'walmart', priceCents: 128 }],
  })

  ctx.dbRuntime.memory.products.set(PROD_MAYO, {
    id: PROD_MAYO,
    externalId: 'upc:070670001053',
    source: 'ai_researched',
    householdId: null,
    productKind: 'packaged_sku',
    status: 'active',
    canonicalKey: 'mayonnaise',
    name: "Light Mayonnaise",
    brand: "Duke's",
    category: 'Condiments',
    upc: '070670001053',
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
    ingredientsText: 'Water, Soybean Oil, Eggs, Vinegar',
    ingredientFlags: [],
    novaGroup: 3,
    allergens: ['egg'],
    aiResearchNotes: null,
    verified: true,
    listings: [{ storeId: STORE_WALMART, chainSlug: 'walmart', priceCents: 448 }],
  })

  ctx.dbRuntime.memory.products.set(PROD_EGGS, {
    id: PROD_EGGS,
    externalId: 'usda:large-egg',
    source: 'usda',
    householdId: null,
    productKind: 'whole_food',
    status: 'active',
    canonicalKey: 'egg',
    name: 'Large Hard-Boiled Eggs',
    brand: null,
    category: 'Dairy & Eggs',
    upc: null,
    imageUrl: null,
    servingSizeText: '1 egg (50g)',
    servingWeightGrams: 50,
    servingsPerContainer: 12,
    packageWeightGrams: 600,
    calories: 70,
    proteinG: 6,
    carbsG: 0.5,
    fatG: 5,
    fiberG: 0,
    sugarG: 0,
    addedSugarG: 0,
    saturatedFatG: 1.5,
    sodiumMg: 70,
    cholesterolMg: 185,
    micronutrients: {},
    ingredientsText: 'Egg',
    ingredientFlags: [],
    novaGroup: 1,
    allergens: ['egg'],
    aiResearchNotes: null,
    verified: true,
  })

  ctx.dbRuntime.memory.products.set(PROD_BREAD, {
    id: PROD_BREAD,
    externalId: 'ai:wheat-bread',
    source: 'ai_researched',
    householdId: null,
    productKind: 'packaged_sku',
    status: 'active',
    canonicalKey: 'wheat_bread',
    name: '100% Whole Wheat Bread',
    brand: "Nature's Own",
    category: 'Bakery',
    upc: null,
    imageUrl: null,
    servingSizeText: '1 slice (26g)',
    servingWeightGrams: 26,
    servingsPerContainer: 20,
    packageWeightGrams: 567,
    calories: 60,
    proteinG: 4,
    carbsG: 11,
    fatG: 0.5,
    fiberG: 2,
    sugarG: 1,
    addedSugarG: 1,
    saturatedFatG: 0,
    sodiumMg: 115,
    cholesterolMg: 0,
    micronutrients: {},
    ingredientsText: 'Whole Wheat Flour, Water, Yeast',
    ingredientFlags: [],
    novaGroup: 3,
    allergens: ['wheat'],
    aiResearchNotes: null,
    verified: true,
  })

  ctx.dbRuntime.memory.products.set(PROD_PEPSI, {
    id: PROD_PEPSI,
    externalId: 'upc:012000001314',
    source: 'openfoodfacts',
    householdId: null,
    productKind: 'packaged_sku',
    status: 'active',
    canonicalKey: 'pepsi',
    name: 'Pepsi Cola 12 oz Can',
    brand: 'Pepsi',
    category: 'Beverages',
    upc: '012000001314',
    imageUrl: null,
    servingSizeText: '1 can (355ml)',
    servingWeightGrams: 355,
    servingsPerContainer: 1,
    packageWeightGrams: 355,
    calories: 150,
    proteinG: 0,
    carbsG: 41,
    fatG: 0,
    fiberG: 0,
    sugarG: 41,
    addedSugarG: 41,
    saturatedFatG: 0,
    sodiumMg: 30,
    cholesterolMg: 0,
    micronutrients: {},
    ingredientsText: 'Carbonated Water, High Fructose Corn Syrup, Caramel Color',
    ingredientFlags: ['high_added_sugar'],
    novaGroup: 4,
    allergens: [],
    aiResearchNotes: null,
    verified: true,
  })
}

describe('Phase 2D — Backend Registration Glue, Purity Guards & Pipeline Routes', () => {
  test('TOOL_REGISTRY registers all food-log and cookbook tools cleanly', () => {
    const expectedTools = [
      'solidify_meal_log',
      'log_meal_capture',
      'decompose_meal_capture',
      'save_meal_items',
      'get_recipe_wiki',
      'hunt_recipes',
      'match_recipe_to_stores',
      'propose_recipe_promotion',
      'list_cookbooks',
      'search_dish_families',
    ]
    for (const name of expectedTools) {
      expect(TOOL_REGISTRY[name], `TOOL_REGISTRY missing ${name}`).toBeDefined()
    }
  })

  test('Gate #1: save_product_card enforces assertAtomicProductCandidate (blocks HOMEMADE/ASSEMBLED with COMPOSITE_MEAL_NOT_ALLOWED_AS_PRODUCT), deduplicates & upserts normalized listings', async () => {
    const ctx = makeApp()
    const toolCtx = makeToolCtx(ctx, HH_A)

    const homemadeAttempt = await dispatchTool(
      'save_product_card',
      {
        name: 'Tuna Fish Sandwich',
        brand: 'HOMEMADE',
        calories: 520,
        proteinG: 44,
        carbsG: 32,
        fatG: 18,
      },
      toolCtx,
    )
    expect(homemadeAttempt.ok).toBe(false)
    const homemadeRaw = homemadeAttempt.raw as { ok: boolean; code: string; error: string }
    expect(homemadeRaw.code).toBe('COMPOSITE_MEAL_NOT_ALLOWED_AS_PRODUCT')

    const assembledAttempt = await dispatchTool(
      'save_product_card',
      {
        name: 'Tuna Can + 1 tbsp mayo + 2 eggs on two slices of wheat bread',
        brand: 'ASSEMBLED',
        calories: 610,
        proteinG: 45,
        carbsG: 36,
        fatG: 22,
      },
      toolCtx,
    )
    expect(assembledAttempt.ok).toBe(false)
    expect((assembledAttempt.raw as { code: string }).code).toBe('COMPOSITE_MEAL_NOT_ALLOWED_AS_PRODUCT')
    expect(ctx.dbRuntime.memory.products.size).toBe(0)

    // Valid atomic packaged SKU with mixed-case chainSlug + duplicate upsert check
    const first = await dispatchTool(
      'save_product_card',
      {
        name: 'Pepsi 12 oz Can',
        brand: 'Pepsi',
        upc: '012000-001314',
        productKind: 'packaged_sku',
        servingSizeText: '1 can (355ml)',
        servingWeightGrams: 355,
        calories: 150,
        proteinG: 0,
        carbsG: 41,
        fatG: 0,
        storeListing: {
          chainSlug: '  WALMART  ',
          priceCents: 149,
        },
      },
      toolCtx,
    )
    expect(first.ok).toBe(true)
    const firstId = (first.raw as { product: { id: string } }).product.id
    expect(ctx.dbRuntime.memory.products.size).toBe(1)

    // Second call with same UPC (different externalId) deduplicates to exact same product ID & upserts listing without duplicating
    const second = await dispatchTool(
      'save_product_card',
      {
        name: 'Pepsi Cola 12 fl oz Can',
        brand: 'Pepsi',
        upc: '012000001314',
        externalId: 'custom:pepsi-dup-attempt',
        productKind: 'packaged_sku',
        servingSizeText: '1 can (355ml)',
        servingWeightGrams: 355,
        calories: 150,
        proteinG: 0,
        carbsG: 41,
        fatG: 0,
        storeListing: {
          chainSlug: 'walmart',
          priceCents: 129,
        },
      },
      toolCtx,
    )
    expect(second.ok).toBe(true)
    expect((second.raw as { product: { id: string } }).product.id).toBe(firstId)
    expect(ctx.dbRuntime.memory.products.size).toBe(1)
    const savedRec = ctx.dbRuntime.memory.products.get(firstId)!
    expect(savedRec.listings?.length).toBe(1)
    expect(savedRec.listings?.[0]?.chainSlug).toBe('walmart')
    expect(savedRec.listings?.[0]?.priceCents).toBe(129)

    await ctx.close()
  })

  test('Gate #2: Tuna Sandwich + 160-cal Pepsi decomposition produces 2 entries, 4 components, zero HOMEMADE products, preserves 160 kcal lock with 150 kcal notice, and is idempotent on re-run', async () => {
    const ctx = makeApp()
    seedTunaMealCatalog(ctx)

    const rawUtterance =
      'Tuna Can + 1 tbsp light dukes mayo + 2 eggs on two pieces of wheat bread 100 calories each, one can of pepsi (160 calories)'
    const now = new Date()

    ctx.dbRuntime.memory.foodLogs.set(LOG_TUNA, {
      id: LOG_TUNA,
      householdId: HH_A,
      memberId: MEMBER_A,
      logDate: '2026-12-14',
      mealSlot: 'lunch',
      productId: null,
      recipeId: null,
      entryKind: 'quick_manual',
      title: rawUtterance,
      rawInputText: rawUtterance,
      photoUrl: null,
      captureMethod: 'manual',
      enrichmentStatus: 'queued',
      enrichmentNotes: null,
      calibrationJson: null,
      servings: 1,
      grams: null,
      calories: 0,
      proteinG: 0,
      carbsG: 0,
      fatG: 0,
      fiberG: 0,
      addedSugarG: 0,
      sodiumMg: 0,
      userLocksJson: {},
      loggedAt: now,
      updatedAt: now,
    })

    const run1 = await ctx.solidifier.solidify(LOG_TUNA, { allowExternal: false })
    expect(run1.ok).toBe(true)

    // Verify 2 separate entries: 1 composed meal + 1 standalone Pepsi sibling
    const allLogs = [...ctx.dbRuntime.memory.foodLogs.values()]
    expect(allLogs.length).toBe(2)

    const mealLog = ctx.dbRuntime.memory.foodLogs.get(LOG_TUNA)!
    expect(mealLog.entryKind).toBe('meal')
    expect(mealLog.productId).toBeNull()
    expect(mealLog.captureGroupId).toBe(LOG_TUNA)
    expect(mealLog.captureGroupIndex).toBe(0)

    const mealItems = ctx.dbRuntime.memory.foodLogItems.get(LOG_TUNA) ?? []
    expect(mealItems.length).toBe(4)

    // Bread per-unit lock: 2 pieces x 100 cal each = 200 kcal
    const breadItem = mealItems.find((i) => i.name.toLowerCase().includes('bread'))
    expect(breadItem).toBeDefined()
    expect(breadItem!.calories).toBe(200)
    expect(breadItem!.userLocksJson.calories?.mode).toBe('per_unit')
    expect(breadItem!.userLocksJson.calories?.value).toBe(100)

    // Standalone Pepsi sibling entry: 160 kcal user lock preserved + 150 kcal official label notice
    const pepsiLog = allLogs.find((l) => l.id !== LOG_TUNA)!
    expect(pepsiLog).toBeDefined()
    expect(pepsiLog.entryKind).toBe('product')
    expect(pepsiLog.productId).toBe(PROD_PEPSI)
    expect(pepsiLog.captureGroupId).toBe(LOG_TUNA)
    expect(pepsiLog.captureGroupIndex).toBe(1)
    expect(pepsiLog.calories).toBe(160)
    expect(pepsiLog.userLocksJson?.calories?.mode).toBe('total')
    expect(pepsiLog.userLocksJson?.calories?.value).toBe(160)
    expect(pepsiLog.officialLabelMacrosJson?.labelCalories).toBe(150)

    // ZERO HOMEMADE/ASSEMBLED products in catalog
    const badProducts = [...ctx.dbRuntime.memory.products.values()].filter((p) =>
      /homemade|assembled/i.test(`${p.brand ?? ''} ${p.name}`),
    )
    expect(badProducts.length).toBe(0)

    // Idempotent re-run MUST produce ZERO duplicate Pepsi rows (both normal re-run and forceReset!)
    const run2 = await ctx.solidifier.solidify(LOG_TUNA, { allowExternal: false })
    expect(run2.ok).toBe(true)
    expect(ctx.dbRuntime.memory.foodLogs.size).toBe(2)

    const run3 = await ctx.solidifier.solidify(LOG_TUNA, { allowExternal: false, forceReset: true })
    expect(run3.ok).toBe(true)
    expect(ctx.dbRuntime.memory.foodLogs.size).toBe(2)
    const pepsiAfterReset = [...ctx.dbRuntime.memory.foodLogs.values()].find((l) => l.id !== LOG_TUNA)!
    expect(pepsiAfterReset.id).toBe(pepsiLog.id)
    expect(pepsiAfterReset.calories).toBe(160)

    await ctx.close()
  })

  test('search_catalog, recipe_search, log_food delegation, and extract_page SSRF enforce strict tenant & security boundaries', async () => {
    const ctx = makeApp()
    seedTunaMealCatalog(ctx)

    // Add quarantined product & private HH_B product
    ctx.dbRuntime.memory.products.set(PROD_QUARANTINED, {
      ...ctx.dbRuntime.memory.products.get(PROD_TUNA)!,
      id: PROD_QUARANTINED,
      externalId: 'legacy:quarantined-tuna',
      name: 'Homemade Tuna Sandwich Combo',
      brand: 'HOMEMADE',
      status: 'quarantined',
      quarantineReason: 'legacy_assembled_meal_product',
    })
    ctx.dbRuntime.memory.products.set(PROD_HH_B, {
      ...ctx.dbRuntime.memory.products.get(PROD_TUNA)!,
      id: PROD_HH_B,
      externalId: 'hhb:secret-tuna',
      householdId: HH_B,
      name: 'Household B Secret Tuna',
      status: 'active',
    })

    // search_catalog under HH_A sees active shared tuna, NEVER quarantined or HH_B private product
    const catRes = await dispatchTool('search_catalog', { query: 'tuna', includeExternal: false }, makeToolCtx(ctx, HH_A))
    expect(catRes.ok).toBe(true)
    const catIds = (catRes.raw as { products: Array<{ id: string }> }).products.map((p) => p.id)
    expect(catIds).toContain(PROD_TUNA)
    expect(catIds).not.toContain(PROD_QUARANTINED)
    expect(catIds).not.toContain(PROD_HH_B)

    // recipe_search tenant filter: unset householdId MUST only see global recipes (NEVER private HH_A/HH_B!)
    ctx.dbRuntime.memory.recipes.push(
      {
        id: RECIPE_A,
        householdId: HH_A,
        scope: 'household',
        title: 'Household A Private Tuna',
        sourceUrl: null,
        servings: 1,
        prepMinutes: 5,
        cookMinutes: 0,
        effortLevel: 'quick_15',
        equipmentTags: [],
        kidFriendlyScore: 4,
        ingredientsJson: [],
        stepsJson: [],
        memberTweaksJson: { Ryan: 'Secret tweak' },
        caloriesPerServing: 400,
        proteinPerServingG: 35,
        carbsPerServingG: 30,
        fatPerServingG: 12,
        fiberPerServingG: 4,
      },
      {
        id: RECIPE_B,
        householdId: HH_B,
        scope: 'household',
        title: 'Household B Private Tuna',
        sourceUrl: null,
        servings: 1,
        prepMinutes: 5,
        cookMinutes: 0,
        effortLevel: 'quick_15',
        equipmentTags: [],
        kidFriendlyScore: 4,
        ingredientsJson: [],
        stepsJson: [],
        memberTweaksJson: { Bob: 'Other family secret' },
        caloriesPerServing: 410,
        proteinPerServingG: 32,
        carbsPerServingG: 32,
        fatPerServingG: 14,
        fiberPerServingG: 4,
      },
      {
        id: RECIPE_GLOBAL,
        householdId: null,
        scope: 'global',
        title: 'Global Official Tuna Salad',
        sourceUrl: null,
        servings: 1,
        prepMinutes: 5,
        cookMinutes: 0,
        effortLevel: 'quick_15',
        equipmentTags: [],
        kidFriendlyScore: 4,
        ingredientsJson: [],
        stepsJson: [],
        memberTweaksJson: {},
        caloriesPerServing: 380,
        proteinPerServingG: 36,
        carbsPerServingG: 20,
        fatPerServingG: 15,
        fiberPerServingG: 3,
      },
    )

    const anonRecipes = await dispatchTool('recipe_search', { query: 'tuna' }, makeToolCtx(ctx, undefined))
    const anonIds = (anonRecipes.raw as { recipes: Array<{ id: string }> }).recipes.map((r) => r.id)
    expect(anonIds).toEqual([RECIPE_GLOBAL])

    const hhARecipes = await dispatchTool('recipe_search', { query: 'tuna' }, makeToolCtx(ctx, HH_A))
    const hhAIds = (hhARecipes.raw as { recipes: Array<{ id: string }> }).recipes.map((r) => r.id)
    expect(hhAIds).toContain(RECIPE_A)
    expect(hhAIds).toContain(RECIPE_GLOBAL)
    expect(hhAIds).not.toContain(RECIPE_B)

    // log_food delegates multi-item compound meal cleanly to log_meal_capture
    const compoundLog = await dispatchTool(
      'log_food',
      {
        title: 'Tuna Can + 1 tbsp light dukes mayo + 2 eggs on two pieces of wheat bread 100 calories each, one can of pepsi (160 calories)',
        mealSlot: 'lunch',
        calories: 500,
        proteinG: 40,
        carbsG: 40,
        fatG: 15,
      },
      makeToolCtx(ctx, HH_A),
    )
    expect(compoundLog.ok).toBe(true)
    const compRaw = compoundLog.raw as { delegatedTo?: string; siblingLogs?: unknown[]; items?: unknown[] }
    expect(compRaw.delegatedTo).toBe('log_meal_capture')
    expect(compRaw.items?.length).toBe(4)
    expect(compRaw.siblingLogs?.length).toBe(1)

    // extract_page blocks single-label Docker service hostnames via safePublicFetch
    const ssrfDocker = await dispatchTool('extract_page', { url: 'http://agents:4100/health' }, makeToolCtx(ctx, HH_A))
    expect(ssrfDocker.ok).toBe(false)
    expect((ssrfDocker.raw as { blocked?: boolean }).blocked).toBe(true)

    await ctx.close()
  })

  test('Agents HTTP endpoints mount canonicalize, hunt/stream, match-stores, background solidify (202+jobId), voice tool execution & job retries cleanly', async () => {
    const ctx = makeApp({
      hunterOptions: {
        kagiSearchFn: async () => ({ ok: false, provider: 'kagi', hits: [], error: 'disabled' }),
        searxngSearchFn: async () => ({
          ok: true,
          hits: [
            { title: '15 Best Tuna Recipes Roundup', url: 'https://foodblog.example/15-best-tuna', snippet: 'Listicle', source: 'searxng' as const },
            { title: 'Classic Tuna Melt', url: 'https://seriouseats.com/classic-tuna-melt', snippet: 'Recipe', source: 'searxng' as const },
          ],
        }),
        extractRecipeFn: async (url) => ({
          ok: true,
          layer: 'jsonld',
          finalUrl: url,
          recipe: {
            title: 'Classic Tuna Melt',
            servings: '2 servings',
            prepTime: 'PT10M',
            cookTime: 'PT5M',
            ingredients: ['1 can tuna', '1 tbsp light mayo', '4 slices wheat bread'],
            instructions: ['Mix tuna and mayo.', 'Grill on bread until golden.'],
            nutrition: { calories: '380 kcal', proteinContent: '32g', carbohydrateContent: '28g', fatContent: '14g' },
          },
        }),
        verifyImageFn: async () => false,
      },
    })
    seedTunaMealCatalog(ctx)

    // Seed household recipe + dish family + approved store for canonicalizer & store-matcher
    ctx.dbRuntime.memory.dishFamilies.set(FAMILY_TUNA, {
      id: FAMILY_TUNA,
      parentId: null,
      nodeKind: 'dish_family',
      slug: 'tuna-fish-meals',
      path: 'sandwiches-wraps/tuna-fish-meals',
      depth: 1,
      name: 'Tuna Fish Meals',
      aliases: ['tuna sandwich', 'tuna salad'],
      description: 'Tuna sandwiches and wraps.',
    })
    ctx.dbRuntime.memory.localStores.push({
      id: STORE_WALMART,
      householdId: HH_A,
      name: 'Walmart Supercenter',
      chainSlug: 'walmart',
      storeRole: 'primary',
      approved: true,
      address: '100 Main St',
      latitude: 39.1,
      longitude: -78.2,
      distanceMiles: 2.5,
    })
    ctx.dbRuntime.memory.recipes.push({
      id: RECIPE_A,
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
      ],
      stepsJson: ['Mix and assemble.'],
      memberTweaksJson: { Ryan: 'Extra pepper' },
      wikiMarkdown: 'Toast lightly.',
      caloriesPerServing: 340,
      proteinPerServingG: 32,
      carbsPerServingG: 24,
      fatPerServingG: 11,
      fiberPerServingG: 4,
    })
    ctx.dbRuntime.memory.recipeIngredients.set(RECIPE_A, [
      {
        id: ING_TUNA,
        recipeId: RECIPE_A,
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
        id: ING_MAYO,
        recipeId: RECIPE_A,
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
    ])

    // 1. POST /api/solidify/:logId with background: true -> 202 + jobId immediately
    const bgSolidify = await ctx.app.request(`/api/solidify/${LOG_TUNA}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ background: true, householdId: HH_A, memberId: MEMBER_A }),
    })
    expect(bgSolidify.status).toBe(202)
    const bgSolidifyBody = (await bgSolidify.json()) as { ok: boolean; jobId: string | null; status: string }
    expect(bgSolidifyBody.ok).toBe(true)
    expect(bgSolidifyBody.status).toBe('queued')
    expect(typeof bgSolidifyBody.jobId).toBe('string')

    // 2. POST /api/recipes/canonicalize (JSON + SSE)
    const canonJson = await ctx.app.request('/api/recipes/canonicalize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipeId: RECIPE_A, householdId: HH_A }),
    })
    expect(canonJson.status).toBe(200)
    const canonBody = (await canonJson.json()) as {
      ok: boolean
      verdict: string
      isEmptyGlobalCatalog: boolean
      globalPreview: { canonicalTitle: string }
    }
    expect(canonBody.ok).toBe(true)
    expect(canonBody.isEmptyGlobalCatalog).toBe(true)
    expect(canonBody.verdict).toBe('distinct_dish')
    expect(canonBody.globalPreview.canonicalTitle).toBe('Tuna Fish Sandwich')

    const canonSse = await ctx.app.request('/api/recipes/canonicalize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipeId: RECIPE_A, householdId: HH_A, stream: true }),
    })
    expect(canonSse.status).toBe(200)
    expect(canonSse.headers.get('x-accel-buffering')).toBe('no')
    const canonText = await canonSse.text()
    expect(canonText).toContain(': connected')
    expect(canonText).toContain('event: analysis')
    expect(canonText).toContain('event: done')

    // 3. POST /api/recipes/hunt/stream SSE
    const huntRes = await ctx.app.request('/api/recipes/hunt/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'classic tuna melt', householdId: HH_A, targetCount: 2 }),
    })
    expect(huntRes.status).toBe(200)
    expect(huntRes.headers.get('x-accel-buffering')).toBe('no')
    const huntText = await huntRes.text()
    expect(huntText).toContain('event: filtered')
    expect(huntText).toContain('event: recipe')
    expect(huntText).toContain('Classic Tuna Melt')
    expect(huntText).toContain('event: done')

    // 4. POST /api/recipes/:id/match-stores (SSE + background 202)
    const matchSse = await ctx.app.request(`/api/recipes/${RECIPE_A}/match-stores?stream=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ householdId: HH_A, allowResearch: false }),
    })
    expect(matchSse.status).toBe(200)
    expect(matchSse.headers.get('x-accel-buffering')).toBe('no')
    const matchSseText = await matchSse.text()
    expect(matchSseText).toContain('event: item')
    expect(matchSseText).toContain('event: done')

    const matchBg = await ctx.app.request(`/api/recipes/${RECIPE_A}/match-stores`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ householdId: HH_A, background: true, allowResearch: false }),
    })
    expect(matchBg.status).toBe(202)
    const matchBgBody = (await matchBg.json()) as { ok: boolean; jobId: string | null }
    expect(matchBgBody.ok).toBe(true)
    expect(typeof matchBgBody.jobId).toBe('string')

    // 5. Retry handlers for match_recipe_stores and promote_recipe are registered & work
    const failedPromote = await ctx.solidifier.jobs.createAiJob({
      householdId: HH_A,
      jobType: 'promote_recipe',
      title: 'Retry promote test',
      entityType: 'recipe',
      entityId: RECIPE_A,
      payload: { recipeId: RECIPE_A, householdId: HH_A },
    })
    await ctx.solidifier.jobs.failAiJob(failedPromote.id, 'Transient error')
    const retryRes = await ctx.app.request(`/api/jobs/${failedPromote.id}/retry`, { method: 'POST' })
    expect(retryRes.status).toBe(200)
    const retryBody = (await retryRes.json()) as { ok: boolean; job: { status: string } }
    expect(retryBody.ok).toBe(true)
    expect(retryBody.job.status).toBe('completed')

    // 6. Voice service wired with dbRuntime & enqueueSolidify executes log_meal_capture immediately
    const voiceCall = await ctx.voiceService.executeVoiceToolCall({
      name: 'log_meal_capture',
      args: { rawInputText: '1 can StarKist tuna and 1 can Pepsi (160 calories)', mealSlot: 'lunch' },
      householdId: HH_A,
      memberId: MEMBER_A,
    })
    expect(voiceCall.ok).toBe(true)
    expect(voiceCall.immediateConfirmation).toBeTruthy()

    await ctx.close()
  })
})
