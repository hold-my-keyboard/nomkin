import { describe, expect, test } from 'bun:test'
import { AGENT_ROSTER } from '@meal-plan/ai'
import { BrowserServiceClient } from '@meal-plan/crawler'
import { createAgentDbRuntime } from '../src/db'
import { createAgentDocsManager } from '../src/docs'
import { createProviderManager, type ProviderManager } from '../src/providers'
import { createRecipeHunter } from '../src/recipe-hunter'
import { createAgentRunner, PARALLEL_READ_ONLY_TOOLS } from '../src/runner'
import { createLocalStoreMatcher } from '../src/store-matcher'
import { dispatchTool, type ToolExecutionContext } from '../src/tools'
import { createVoiceService } from '../src/voice'

const HH_ID = '11111111-1111-4111-8111-111111111111'
const RECIPE_ID = '33333333-3333-4333-8333-333333333333'
const ING_TUNA = '66666666-6666-4666-8666-666666666661'
const PROD_TUNA = '77777777-7777-4777-8777-777777777772'

function makeEnv() {
  const dbRuntime = createAgentDbRuntime({ disableDb: true, disableMeili: true })
  const docsManager = createAgentDocsManager(dbRuntime)
  const providers = createProviderManager(dbRuntime)
  const browserClient = new BrowserServiceClient()
  const ctx: ToolExecutionContext = {
    dbRuntime,
    providers,
    browserClient,
    householdId: HH_ID,
    memberId: undefined,
    sessionId: 'test-session',
    collectedProductCards: [],
    collectedLoggedItems: [],
    trace: [],
  }
  return { dbRuntime, docsManager, providers, browserClient, ctx }
}

describe('Digital Pantry kitchen config toggle in agents', () => {
  test('AGENT_ROSTER and PARALLEL_READ_ONLY_TOOLS include pantry_lookup', () => {
    const kitchenChat = AGENT_ROSTER.find((a) => a.id === 'kitchen-chat')
    const mealPlanner = AGENT_ROSTER.find((a) => a.id === 'meal-planner')
    expect(kitchenChat?.defaultTools).toContain('pantry_lookup')
    expect(mealPlanner?.defaultTools).toContain('pantry_lookup')
    expect(PARALLEL_READ_ONLY_TOOLS.has('pantry_lookup')).toBe(true)
  })

  test('pantry_lookup returns empty with pantryEnabled=false by default even when items exist, and returns items when enabled', async () => {
    const { dbRuntime, ctx } = makeEnv()

    dbRuntime.memory.pantryItems.push(
      {
        id: 'p1',
        householdId: HH_ID,
        productId: PROD_TUNA,
        canonicalKey: 'tuna',
        name: 'StarKist Chunk Light Tuna',
        location: 'pantry',
        stockRole: 'anchor',
        quantityText: '4 cans',
        percentRemaining: 100,
        expiresAt: new Date(Date.now() + 2 * 86_400_000),
        autoRestock: true,
      },
      {
        id: 'p2',
        householdId: HH_ID,
        productId: null,
        canonicalKey: 'greek yogurt',
        name: 'Fage 0% Greek Yogurt',
        location: 'fridge',
        stockRole: 'anchor',
        quantityText: '1 tub',
        percentRemaining: 50,
        expiresAt: new Date(Date.now() + 5 * 86_400_000),
        autoRestock: false,
      },
    )

    // Default off
    const disabledCall = await dispatchTool('pantry_lookup', {}, ctx)
    const disabledRes = disabledCall.raw as {
      ok: boolean
      pantryEnabled: boolean
      count: number
      items: unknown[]
    }
    expect(disabledRes.ok).toBe(true)
    expect(disabledRes.pantryEnabled).toBe(false)
    expect(disabledRes.count).toBe(0)
    expect(disabledRes.items).toHaveLength(0)

    // Toggle on in kitchen config
    dbRuntime.memory.householdPantryEnabled.set(HH_ID, true)
    const enabledCall = await dispatchTool('pantry_lookup', {}, ctx)
    const enabledRes = enabledCall.raw as {
      ok: boolean
      pantryEnabled: boolean
      count: number
      items: Array<{ id: string; name: string }>
    }
    expect(enabledRes.ok).toBe(true)
    expect(enabledRes.pantryEnabled).toBe(true)
    expect(enabledRes.count).toBe(2)
    expect(enabledRes.items[0]?.id).toBe('p1')

    // Location filter works when enabled
    const fridgeCall = await dispatchTool('pantry_lookup', { location: 'fridge' }, ctx)
    const fridgeOnly = fridgeCall.raw as {
      count: number
      items: Array<{ id: string }>
    }
    expect(fridgeOnly.count).toBe(1)
    expect(fridgeOnly.items[0]?.id).toBe('p2')
  })

  test('pantry_lookup matches custom kitchen storage locations by id, label, and kind', async () => {
    const { dbRuntime, ctx } = makeEnv()
    dbRuntime.memory.householdPantryEnabled.set(HH_ID, true)
    dbRuntime.memory.householdPantryLocations.set(HH_ID, [
      { id: 'fridge', label: 'Fridge', kind: 'fridge' },
      { id: 'outdoor_fridge', label: 'Outdoor Fridge', kind: 'fridge' },
      { id: 'garage_deep_freeze', label: 'Garage Freezer', kind: 'freezer' },
      { id: 'pantry', label: 'Pantry', kind: 'pantry' },
    ])

    dbRuntime.memory.pantryItems.push(
      {
        id: 'p-main-fridge',
        householdId: HH_ID,
        productId: null,
        canonicalKey: 'milk',
        name: 'Whole Milk',
        location: 'fridge',
        stockRole: 'staple',
        quantityText: '1 gallon',
        percentRemaining: 80,
        expiresAt: new Date(Date.now() + 3 * 86_400_000),
        autoRestock: true,
      },
      {
        id: 'p-outdoor',
        householdId: HH_ID,
        productId: null,
        canonicalKey: 'sparkling water',
        name: 'Lime Sparkling Water',
        location: 'outdoor_fridge',
        stockRole: 'smart_snack',
        quantityText: '12 cans',
        percentRemaining: 100,
        expiresAt: null,
        autoRestock: false,
      },
      {
        id: 'p-garage',
        householdId: HH_ID,
        productId: null,
        canonicalKey: 'chicken thighs',
        name: 'Frozen Chicken Thighs',
        location: 'garage_deep_freeze',
        stockRole: 'anchor',
        quantityText: '4 lb',
        percentRemaining: 100,
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
        autoRestock: false,
      },
    )

    // Match custom location by label even when id differs from slugified label
    const byLabel = (await dispatchTool('pantry_lookup', { location: 'Garage Freezer' }, ctx)).raw as {
      count: number
      items: Array<{ id: string }>
    }
    expect(byLabel.count).toBe(1)
    expect(byLabel.items[0]?.id).toBe('p-garage')

    // Match custom location by kind ('freezer' matches garage_deep_freeze)
    const byFreezerKind = (await dispatchTool('pantry_lookup', { location: 'freezer' }, ctx)).raw as {
      count: number
      items: Array<{ id: string }>
    }
    expect(byFreezerKind.count).toBe(1)
    expect(byFreezerKind.items[0]?.id).toBe('p-garage')

    // Match kind ('fridge' matches both built-in fridge and custom Outdoor Fridge)
    const byFridgeKind = (await dispatchTool('pantry_lookup', { location: 'fridge' }, ctx)).raw as {
      count: number
      items: Array<{ id: string }>
    }
    expect(byFridgeKind.count).toBe(2)
    expect(byFridgeKind.items.map((i) => i.id).sort()).toEqual(['p-main-fridge', 'p-outdoor'])
  })

  test('store-matcher ignores pantry when disabled and uses pantry_auto + pantryCoverage when enabled', async () => {
    const { dbRuntime, providers } = makeEnv()

    dbRuntime.memory.products.set(PROD_TUNA, {
      id: PROD_TUNA,
      externalId: 'ai:starkist-tuna',
      source: 'ai_researched',
      householdId: null,
      status: 'active',
      productKind: 'packaged_sku',
      canonicalKey: 'tuna',
      name: 'StarKist Chunk Light Tuna',
      brand: 'StarKist',
      category: 'Canned Fish',
      upc: null,
      imageUrl: null,
      servingSizeText: '1 can (142g)',
      servingWeightGrams: 142,
      servingsPerContainer: 1,
      packageWeightGrams: 142,
      calories: 110,
      proteinG: 26,
      carbsG: 0,
      fatG: 1,
      fiberG: 0,
      sugarG: 0,
      addedSugarG: 0,
      saturatedFatG: 0,
      sodiumMg: 360,
      cholesterolMg: 35,
      micronutrients: {},
      ingredientsText: null,
      novaGroup: null,
      aiResearchNotes: null,
      ingredientFlags: [],
      allergens: ['fish'],
      verified: true,
      listings: [{ chainSlug: 'walmart', priceCents: 148 }],
    })

    dbRuntime.memory.recipes.push({
      id: RECIPE_ID,
      householdId: HH_ID,
      scope: 'household',
      title: 'Quick Tuna Bowl',
      sourceUrl: null,
      servings: 1,
      prepMinutes: 5,
      cookMinutes: 0,
      effortLevel: 'quick_15',
      equipmentTags: [],
      kidFriendlyScore: 4,
      ingredientsJson: [{ name: 'canned tuna', amount: '1 can' }],
      stepsJson: ['Open and serve.'],
      memberTweaksJson: {},
      caloriesPerServing: 110,
      proteinPerServingG: 26,
      carbsPerServingG: 0,
      fatPerServingG: 1,
      fiberPerServingG: 0,
    })

    dbRuntime.memory.recipeIngredients.set(RECIPE_ID, [
      {
        id: ING_TUNA,
        recipeId: RECIPE_ID,
        sortOrder: 0,
        groupName: null,
        canonicalName: 'canned tuna',
        canonicalKey: 'tuna',
        quantity: 1,
        quantityMax: null,
        unit: 'can',
        amountText: '1 can',
        packageSizeText: null,
        grams: 142,
        prepNote: null,
        isOptional: false,
        isStaple: false,
        defaultProductId: null,
        fallbackCalories: 110,
        fallbackProteinG: 26,
        fallbackCarbsG: 0,
        fallbackFatG: 1,
        fallbackFiberG: 0,
        fallbackSugarG: 0,
        fallbackAddedSugarG: 0,
        fallbackSaturatedFatG: 0,
        fallbackSodiumMg: 360,
        fallbackSource: null,
      },
    ])

    dbRuntime.memory.pantryItems.push({
      id: 'p-tuna',
      householdId: HH_ID,
      productId: PROD_TUNA,
      canonicalKey: 'tuna',
      name: 'StarKist Chunk Light Tuna',
      location: 'pantry',
      stockRole: 'anchor',
      quantityText: '2 cans',
      percentRemaining: 100,
      expiresAt: null,
      autoRestock: true,
    })

    const matcher = createLocalStoreMatcher({ dbRuntime, providers })

    // Default off -> matches via catalog_auto, pantryCoverage is null, inPantry is false
    const offRes = await matcher.matchRecipe({
      recipeId: RECIPE_ID,
      householdId: HH_ID,
      allowResearch: false,
    })
    expect(offRes.ok).toBe(true)
    if (offRes.ok) {
      expect(offRes.items[0]?.bindingSource).toBe('catalog_auto')
      expect(offRes.items[0]?.inPantry).toBe(false)
      expect(offRes.economics.pantryCoverage).toBeNull()
    }

    // Enable pantry -> force re-match -> pantry_auto, inPantry=true & pantryCoverage populated
    dbRuntime.memory.householdPantryEnabled.set(HH_ID, true)
    const onRes = await matcher.matchRecipe({
      recipeId: RECIPE_ID,
      householdId: HH_ID,
      force: true,
      allowResearch: false,
    })
    expect(onRes.ok).toBe(true)
    if (onRes.ok) {
      expect(onRes.items[0]?.bindingSource).toBe('pantry_auto')
      expect(onRes.items[0]?.inPantry).toBe(true)
      expect(onRes.economics.pantryCoverage).toEqual({
        inPantryCount: 1,
        totalNonStapleCount: 1,
        missingKeys: [],
      })
      expect(onRes.economics.outOfPocketToShopCents).toBe(0)
    }

    // Depleted pantry item (percentRemaining = 0) -> inPantry is false even with existing pantry_auto binding
    dbRuntime.memory.pantryItems[0]!.percentRemaining = 0
    const depletedRes = await matcher.matchRecipe({
      recipeId: RECIPE_ID,
      householdId: HH_ID,
      allowResearch: false,
    })
    expect(depletedRes.ok).toBe(true)
    if (depletedRes.ok) {
      expect(depletedRes.items[0]?.inPantry).toBe(false)
    }
  })

  test('recipe-hunter with usePantry prioritizes soonest-expiring in-stock items of any role', async () => {
    const { dbRuntime, providers } = makeEnv()
    dbRuntime.memory.householdPantryEnabled.set(HH_ID, true)

    const now = Date.now()
    dbRuntime.memory.pantryItems.push(
      {
        id: 'p-no-expiry',
        householdId: HH_ID,
        productId: null,
        canonicalKey: 'chicken breast',
        name: 'Chicken Breast',
        location: 'freezer',
        stockRole: 'anchor',
        quantityText: '2 lb',
        percentRemaining: 100,
        expiresAt: null,
        autoRestock: false,
      },
      {
        id: 'p-depleted',
        householdId: HH_ID,
        productId: null,
        canonicalKey: 'milk',
        name: 'Expired Empty Milk',
        location: 'fridge',
        stockRole: 'staple',
        quantityText: '0',
        percentRemaining: 0,
        expiresAt: new Date(now + 1 * 86_400_000),
        autoRestock: false,
      },
      {
        id: 'p-soon-2',
        householdId: HH_ID,
        productId: null,
        canonicalKey: 'cilantro',
        name: 'Fresh Cilantro',
        location: 'fridge',
        stockRole: 'flavor_multiplier',
        quantityText: '1 bunch',
        percentRemaining: 80,
        expiresAt: new Date(now + 3 * 86_400_000),
        autoRestock: false,
      },
      {
        id: 'p-soon-1',
        householdId: HH_ID,
        productId: null,
        canonicalKey: 'baby spinach',
        name: 'Baby Spinach',
        location: 'fridge',
        stockRole: 'smart_snack',
        quantityText: '1 clamshell',
        percentRemaining: 50,
        expiresAt: new Date(now + 1 * 86_400_000),
        autoRestock: false,
      },
    )

    const hunter = createRecipeHunter({
      dbRuntime,
      providers,
      searxngSearchFn: async () => ({ ok: true, hits: [] }),
    })

    const res = await hunter.hunt({
      query: 'weeknight bowls',
      householdId: HH_ID,
      usePantry: true,
      targetCount: 1,
    })

    expect(res.ok).toBe(true)
    expect(res.queriesExecuted.some((q) => q.includes('with Baby Spinach Fresh Cilantro recipe'))).toBe(true)
  })

  test('get_meal_plan_needs and add_to_shopping_list(fromMealPlan) respect pantryEnabled both off and on (plus explicit overrides)', async () => {
    const { dbRuntime, ctx } = makeEnv()

    // Schedule a meal with two items: chicken breast (in pantry) and broccoli (not in pantry)
    dbRuntime.memory.mealPlanEntries.push({
      id: 'entry-1',
      householdId: HH_ID,
      planDate: '2026-12-21',
      mealSlot: 'dinner',
      recipeId: null,
      title: 'Chicken & Broccoli Skillet',
      servings: 4,
      memberPortionsJson: {},
      notes: null,
    })
    dbRuntime.memory.mealPlanItems.push(
      {
        id: 'mpi-1',
        householdId: HH_ID,
        mealPlanEntryId: 'entry-1',
        weekStartDate: '2026-12-21',
        productId: null,
        name: 'Chicken Breast',
        canonicalKey: 'chicken breast',
        quantity: 2,
        unit: 'lb',
        category: 'Meat & Seafood',
        notes: null,
        createdAt: new Date(),
      },
      {
        id: 'mpi-2',
        householdId: HH_ID,
        mealPlanEntryId: 'entry-1',
        weekStartDate: '2026-12-21',
        productId: null,
        name: 'Broccoli',
        canonicalKey: 'broccoli',
        quantity: 2,
        unit: 'lb',
        category: 'Produce',
        notes: null,
        createdAt: new Date(),
      },
    )
    dbRuntime.memory.pantryItems.push({
      id: 'p-chicken',
      householdId: HH_ID,
      productId: null,
      canonicalKey: 'chicken breast',
      name: 'Chicken Breast',
      location: 'fridge',
      stockRole: 'anchor',
      quantityText: '2 lb',
      percentRemaining: 100,
      expiresAt: null,
      autoRestock: false,
    })

    // 1. Pantry OFF (default): both items are needed and both go to the grocery list
    const offNeedsCall = await dispatchTool('get_meal_plan_needs', { weekStart: '2026-12-21' }, ctx)
    const offNeeds = offNeedsCall.raw as {
      summary: { neededCount: number; haveItCount: number; pantryCoveredCount: number }
      needs: Array<{ name: string; status: string; inPantry: boolean; needKey: string }>
    }
    expect(offNeeds.summary.neededCount).toBe(2)
    expect(offNeeds.summary.haveItCount).toBe(0)
    expect(offNeeds.summary.pantryCoveredCount).toBe(0)
    expect(offNeeds.needs.every((n) => n.inPantry === false)).toBe(true)

    const offListCall = await dispatchTool(
      'add_to_shopping_list',
      { fromMealPlan: true, weekStart: '2026-12-21', listTitle: 'Off List' },
      ctx,
    )
    const offList = offListCall.raw as { ok: boolean; addedCount: number }
    expect(offList.ok).toBe(true)
    expect(offList.addedCount).toBe(2)

    // 2. Pantry ON: chicken breast is auto-marked have_it (inPantry=true), only broccoli is needed
    dbRuntime.memory.householdPantryEnabled.set(HH_ID, true)
    const onNeedsCall = await dispatchTool('get_meal_plan_needs', { weekStart: '2026-12-21' }, ctx)
    const onNeeds = onNeedsCall.raw as {
      summary: { neededCount: number; haveItCount: number; pantryCoveredCount: number }
      needs: Array<{ name: string; status: string; inPantry: boolean; needKey: string }>
    }
    expect(onNeeds.summary.neededCount).toBe(1)
    expect(onNeeds.summary.haveItCount).toBe(1)
    expect(onNeeds.summary.pantryCoveredCount).toBe(1)
    const chickenNeed = onNeeds.needs.find((n) => n.name === 'Chicken Breast')!
    const broccoliNeed = onNeeds.needs.find((n) => n.name === 'Broccoli')!
    expect(chickenNeed.status).toBe('have_it')
    expect(chickenNeed.inPantry).toBe(true)
    expect(broccoliNeed.status).toBe('needed')
    expect(broccoliNeed.inPantry).toBe(false)

    // Syncing meal plan to a new grocery list (onlyUnsent: false) only adds broccoli (skips in-pantry chicken)
    const onListCall = await dispatchTool(
      'add_to_shopping_list',
      { fromMealPlan: true, weekStart: '2026-12-21', listTitle: 'On List', listId: '__new__', onlyUnsent: false },
      ctx,
    )
    const onList = onListCall.raw as { ok: boolean; addedCount: number; items: Array<{ name: string }> }
    expect(onList.ok).toBe(true)
    expect(onList.addedCount).toBe(1)
    expect(onList.items[0]?.name).toBe('Broccoli')

    // 3. Explicit user override ('needed') overrides pantry default even when pantry is ON
    dbRuntime.memory.mealPlanNeedStates.push({
      id: 'state-override',
      householdId: HH_ID,
      weekStartDate: '2026-12-21',
      needKey: chickenNeed.needKey,
      status: 'needed',
      adjustedQuantity: null,
      adjustedUnit: null,
      notes: 'Need extra for guests',
      updatedAt: new Date(),
    })
    const overrideNeedsCall = await dispatchTool('get_meal_plan_needs', { weekStart: '2026-12-21' }, ctx)
    const overrideNeeds = overrideNeedsCall.raw as {
      summary: { neededCount: number; haveItCount: number }
      needs: Array<{ name: string; status: string; inPantry: boolean }>
    }
    expect(overrideNeeds.summary.neededCount).toBe(2)
    expect(overrideNeeds.summary.haveItCount).toBe(0)
    expect(overrideNeeds.needs.find((n) => n.name === 'Chicken Breast')?.inPantry).toBe(true)
  })

  test('voice session gates pantry_lookup on household pantryEnabled toggle', async () => {
    const { dbRuntime, docsManager, providers, browserClient } = makeEnv()
    const voiceProviders = {
      ...providers,
      resolveSttProvider: async () => ({
        ok: true,
        verified: true,
        providerId: 'test-stt',
        model: 'whisper-1',
        api: 'openai-stt',
        baseUrl: 'https://example.test',
        apiKey: 'test-key',
        customHeaders: {},
        label: 'Test STT',
      }),
      resolveVoiceProvider: async () => ({
        ok: true,
        verified: true,
        providerId: 'test-tts',
        model: 'tts-1',
        voice: 'alloy',
        api: 'openai-tts',
        baseUrl: 'https://example.test',
        apiKey: 'test-key',
        customHeaders: {},
        label: 'Test TTS',
      }),
      resolveChatExecution: async () => ({
        ok: true,
        providerId: 'test-chat',
        modelId: 'test-model',
      }),
      hasReadyChatProvider: async () => true,
    } as unknown as ProviderManager
    const runner = createAgentRunner({ dbRuntime, docsManager, providers: voiceProviders, browserClient })
    const voice = createVoiceService({
      dbRuntime,
      docsManager,
      providers: voiceProviders,
      runner,
      browserClient,
    })

    const offSession = await voice.handleVoiceSession({
      agentId: 'kitchen-chat',
      mode: 'modular',
      householdId: HH_ID,
    })
    expect(offSession.ok).toBe(true)
    const offTools = (offSession as { tools?: Array<{ name: string }>; instructions?: string }).tools ?? []
    expect(offTools.some((t) => t.name === 'pantry_lookup')).toBe(false)

    dbRuntime.memory.householdPantryEnabled.set(HH_ID, true)
    const onSession = await voice.handleVoiceSession({
      agentId: 'kitchen-chat',
      mode: 'modular',
      householdId: HH_ID,
    })
    expect(onSession.ok).toBe(true)
    const onTools = (onSession as { tools?: Array<{ name: string }>; instructions?: string }).tools ?? []
    expect(onTools.some((t) => t.name === 'pantry_lookup')).toBe(true)
  })
})
