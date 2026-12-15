import { randomUUID } from 'node:crypto'
import { describe, expect, spyOn, test } from 'bun:test'
import { safePublicFetch } from '@meal-plan/crawler'
import {
  cookbookRecipes,
  cookbooks,
  dishFamilies,
  foodLogItems,
  foodLogs,
  householdRecipeBindings,
  productStoreListings,
  products,
  recipeCategoryLinks,
  recipeIngredients,
  recipePromotions,
  recipeRevisions,
  recipes,
} from '@meal-plan/db'
import {
  assertAtomicProductCandidate,
  constraintsToUserMacroLocks,
  heuristicDecomposeCapture,
  multiplyServingMacros,
  reconcileComponentMacros,
  recomputeFoodLogRollup,
  resolveProductServingMultiplier,
  scaleMealItemsForServings,
} from '@meal-plan/domain'
import * as dbModule from '../src/lib/server/db'
import { sanitizeSharedCookbookPayload } from '../src/lib/server/cookbooks'
import { rollbackRecipeToRevision, updateRecipeWithIngredientsAndRevision } from '../src/lib/server/cookbook-recipes'
import { GET as getQuarantinedAdmin } from '../src/routes/api/admin/products/quarantined/+server'
import { POST as postLogItem } from '../src/routes/api/logs/[id]/items/+server'
import { POST as postMealPlan } from '../src/routes/api/meal-plan/+server'
import { GET as getProducts, POST as postProduct } from '../src/routes/api/products/+server'
import { PATCH as patchProduct } from '../src/routes/api/products/[id]/+server'
import { PUT as putProductImage } from '../src/routes/api/products/[id]/find-image/+server'
import { GET as getBarcode } from '../src/routes/api/products/barcode/[upc]/+server'
import { GET as getImageProxy } from '../src/routes/api/products/image-proxy/+server'
import { GET as searchProducts } from '../src/routes/api/products/search/+server'
import { POST as importRecipeUrl } from '../src/routes/api/recipes/import-url/+server'
import { PATCH as patchRecipe } from '../src/routes/api/recipes/[id]/+server'
import { POST as promoteCommit } from '../src/routes/api/recipes/[id]/promote/commit/+server'
import { GET as getPublicShare } from '../src/routes/api/share/cookbooks/[token]/+server'

const HH_A = '11111111-1111-4111-8111-111111111111'
const HH_B = '22222222-2222-4222-8222-222222222222'
const USER_ADULT = '33333333-3333-4333-8333-333333333333'
const USER_ADMIN = '44444444-4444-4444-8444-444444444444'
const MEMBER_A = '55555555-5555-4555-8555-555555555555'
const LOG_STANDALONE = '66666666-6666-4666-8666-666666666661'
const PROD_TUNA = '77777777-7777-4777-8777-777777777771'
const PROD_MAYO = '77777777-7777-4777-8777-777777777772'
const PROD_PEPSI = '77777777-7777-4777-8777-777777777773'
const PROD_SHARED = '77777777-7777-4777-8777-777777777774'
const RECIPE_H1 = '88888888-8888-4888-8888-888888888881'
const RECIPE_G_ROOT = '88888888-8888-4888-8888-888888888882'
const RECIPE_HH_B = '88888888-8888-4888-8888-888888888883'
const ING_1 = '99999999-9999-4999-8999-999999999991'
const ING_2 = '99999999-9999-4999-8999-999999999992'
const GLOBAL_COOKBOOK_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const FAMILY_TUNA_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const STORE_WALMART_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

const unauthLocals: App.Locals = {
  user: null,
  householdId: null,
  sessionToken: null,
}

const childLocals: App.Locals = {
  user: {
    id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    email: 'kid@family.test',
    name: 'Kid',
    isAdmin: false,
    themePreference: null,
  },
  householdId: HH_A,
  householdRole: 'child',
  isManagedProfile: true,
  sessionToken: 'kid-token',
}

const adultLocals: App.Locals = {
  user: {
    id: USER_ADULT,
    email: 'ryan@family.test',
    name: 'Ryan',
    isAdmin: false,
    themePreference: null,
  },
  householdId: HH_A,
  householdRole: 'owner',
  isManagedProfile: false,
  sessionToken: 'adult-token',
}

const adminLocals: App.Locals = {
  user: {
    id: USER_ADMIN,
    email: 'admin@family.test',
    name: 'Admin',
    isAdmin: true,
    themePreference: null,
  },
  householdId: HH_A,
  householdRole: 'owner',
  isManagedProfile: false,
  sessionToken: 'admin-token',
}

describe('Phase 2D Gate — End-to-End Backend Integration Verification', () => {
  /* --------------------------------------------------------------------------
   * Gate #1: Product Atomicity Guard rejects HOMEMADE / ASSEMBLED composite meals
   * -------------------------------------------------------------------------- */
  test('Gate #1: assertAtomicProductCandidate & POST /api/products block HOMEMADE / ASSEMBLED composite meals while allowing real atomic SKUs', async () => {
    expect(() =>
      assertAtomicProductCandidate({
        name: 'Tuna Egg Salad Sandwich',
        brand: 'HOMEMADE',
        calories: 520,
      }),
    ).toThrow()

    expect(() =>
      assertAtomicProductCandidate({
        name: 'Tuna Can + 1 tbsp mayo + 2 eggs on two slices of wheat bread',
        brand: 'ASSEMBLED',
        calories: 600,
      }),
    ).toThrow()

    // Real commercial SKUs with "with ..." flavor names MUST remain allowed
    expect(() =>
      assertAtomicProductCandidate({
        name: 'Chobani Greek Yogurt with Strawberries',
        brand: 'Chobani',
        productKind: 'packaged_sku',
        calories: 140,
      }),
    ).not.toThrow()

    const badRes = await postProduct({
      locals: adultLocals,
      request: new Request('http://localhost/api/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Tuna Can + 1 tbsp light dukes mayo + 2 eggs on two pieces of wheat bread',
          brand: 'HOMEMADE',
          calories: 540,
          proteinG: 44,
          carbsG: 32,
          fatG: 18,
        }),
      }),
    } as never)
    expect(badRes.status).toBe(400)
    const badJson = (await badRes.json()) as { ok: boolean; code?: string }
    expect(badJson.ok).toBe(false)
    expect(badJson.code).toBe('NON_ATOMIC_PRODUCT')
  })

  /* --------------------------------------------------------------------------
   * Gate #2: Tuna Sandwich + 160-cal Pepsi decomposition, locks & scaling
   * -------------------------------------------------------------------------- */
  test('Gate #2: Tuna Sandwich + 160-cal Pepsi decomposes into 2 separate entries (meal with 4 components + standalone Pepsi), preserves 160 kcal lock with 150 kcal official notice, and scales per_unit bread locks', () => {
    const raw =
      'Tuna Can + 1 tbsp light dukes mayo + 2 eggs on two pieces of wheat bread 100 calories each, one can of pepsi (160 calories)'
    const plan = heuristicDecomposeCapture(raw)

    expect(plan.classification).toBe('compound_multi_entry')
    expect(plan.entries.length).toBe(2)

    const mealEntry = plan.entries[0]!
    const pepsiEntry = plan.entries[1]!
    expect(mealEntry.entryKind).toBe('meal')
    expect(mealEntry.components.length).toBe(4)
    expect(pepsiEntry.entryKind).toBe('product')
    expect(pepsiEntry.mealSlotHint).toBe('drink')
    expect(pepsiEntry.isStandaloneSideOrDrink).toBe(true)

    // Reconcile Pepsi against real 150 kcal official label: 160 kcal lock preserved + 150 kcal notice surfaced
    const pepsiLocks = constraintsToUserMacroLocks(
      [...pepsiEntry.userConstraints, ...(pepsiEntry.components[0]?.userConstraints ?? [])],
      'utterance',
    )
    const pepsiReconciled = reconcileComponentMacros(
      { calories: 150, proteinG: 0, carbsG: 41, fatG: 0, sugarG: 41, addedSugarG: 41, sodiumMg: 30 },
      pepsiLocks,
      { quantity: 1, productId: PROD_PEPSI, productName: 'Pepsi 12 oz Can' },
    )
    expect(pepsiReconciled.effectiveMacros.calories).toBe(160)
    expect(pepsiReconciled.userLocks.calories?.mode).toBe('total')
    expect(pepsiReconciled.userLocks.calories?.value).toBe(160)
    expect(pepsiReconciled.officialLabelNotice?.labelCalories).toBe(150)

    // Reconcile 2 slices wheat bread (100 cal each -> 200 kcal), then scale 2 -> 3 slices = 300 kcal!
    const breadComp = mealEntry.components.find((c) => /bread/i.test(c.name))!
    expect(breadComp).toBeDefined()
    const breadLocks = constraintsToUserMacroLocks(breadComp.userConstraints, 'utterance')
    expect(breadLocks.calories?.mode).toBe('per_unit')
    expect(breadLocks.calories?.value).toBe(100)

    const breadProduct = {
      servingSizeText: '1 slice (26g)',
      servingWeightGrams: 26,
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
    }
    const mult = resolveProductServingMultiplier(breadProduct, breadComp.quantity, breadComp.unit, null)
    const scaledBread = multiplyServingMacros(breadProduct, mult.servings)
    const breadReconciled = reconcileComponentMacros(scaledBread, breadLocks, {
      quantity: breadComp.quantity,
      productName: 'Whole Wheat Bread',
    })
    expect(breadReconciled.effectiveMacros.calories).toBe(200)

    const scaledItems = scaleMealItemsForServings(
      [
        {
          id: 'item-bread',
          quantity: 2,
          unit: 'slice',
          servings: 2,
          grams: 52,
          ...breadReconciled.effectiveMacros,
          userLocksJson: breadReconciled.userLocks,
        },
      ],
      1,
      1.5, // 2 slices -> 3 slices
    )
    expect(scaledItems[0]?.quantity).toBe(3)
    expect(scaledItems[0]?.calories).toBe(300)

    const rollup = recomputeFoodLogRollup({ servings: 1, userLocksJson: {} }, scaledItems)
    expect(rollup.effectiveMacros.calories).toBe(300)
  })

  /* --------------------------------------------------------------------------
   * Gate #3: Promoting standalone `product` log to `meal` preserves item #0
   * -------------------------------------------------------------------------- */
  test('Gate #3: POST /api/logs/[id]/items materializes standalone product log as item #0, clears food_logs.productId, and rolls up accurately', async () => {
    const now = new Date()
    let logRow: Record<string, unknown> = {
      id: LOG_STANDALONE,
      householdId: HH_A,
      memberId: MEMBER_A,
      logDate: '2026-12-14',
      mealSlot: 'lunch',
      productId: PROD_TUNA,
      recipeId: null,
      recipeRevisionUsed: null,
      captureGroupId: null,
      captureGroupIndex: null,
      entryKind: 'product',
      title: 'StarKist Chunk Light Tuna',
      rawInputText: '1 can StarKist tuna',
      photoUrl: null,
      captureMethod: 'db_search',
      enrichmentStatus: 'verified',
      enrichmentNotes: 'Matched catalog',
      calibrationJson: null,
      servings: 1,
      grams: 113,
      calories: 120,
      proteinG: 26,
      carbsG: 0,
      fatG: 1,
      fiberG: 0,
      sugarG: 0,
      addedSugarG: 0,
      saturatedFatG: 0,
      sodiumMg: 320,
      cholesterolMg: 35,
      userLocksJson: {
        calories: { mode: 'total', value: 120, source: 'manual_edit', lockedAt: now.toISOString() },
      },
      computedMacrosJson: null,
      officialLabelMacrosJson: null,
      hasAmbiguousItems: false,
      loggedAt: now,
      updatedAt: now,
    }
    const storedItems: Array<Record<string, unknown>> = []
    const mayoProduct = {
      id: PROD_MAYO,
      householdId: null,
      status: 'active',
      productKind: 'packaged_sku',
      canonicalKey: 'mayonnaise',
      name: 'Light Mayonnaise',
      brand: "Duke's",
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
      imageUrl: null,
    }
    const tunaProduct = {
      ...mayoProduct,
      id: PROD_TUNA,
      canonicalKey: 'tuna',
      name: 'Chunk Light Tuna',
      brand: 'StarKist',
      servingSizeText: '1 can (113g)',
      servingWeightGrams: 113,
      calories: 120,
      proteinG: 26,
      carbsG: 0,
      fatG: 1,
    }

    function makeQueryBuilder(table: unknown) {
      const resolveRows = () => {
        if (table === products) return [mayoProduct, tunaProduct]
        if (table === productStoreListings) return []
        if (table === foodLogs) return [logRow]
        if (table === foodLogItems) return [...storedItems].sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder))
        return []
      }
      const chain: Record<string, unknown> = {
        where() {
          return chain
        },
        orderBy() {
          return chain
        },
        for() {
          return chain
        },
        limit(n: number) {
          if (table === products) return Promise.resolve([mayoProduct].slice(0, n))
          return Promise.resolve(resolveRows().slice(0, n))
        },
        then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
          return Promise.resolve(resolveRows()).then(onFulfilled, onRejected)
        },
      }
      return chain
    }

    const fakeDb: Record<string, unknown> = {
      select() {
        return {
          from(table: unknown) {
            return makeQueryBuilder(table)
          },
        }
      },
      insert(table: unknown) {
        return {
          values(vals: Record<string, unknown> | Array<Record<string, unknown>>) {
            const arr = Array.isArray(vals) ? vals : [vals]
            const inserted = arr.map((v) => ({ id: randomUUID(), ...v }))
            if (table === foodLogItems) {
              storedItems.push(...inserted)
            }
            return {
              returning: async () => inserted,
              then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
                return Promise.resolve(inserted).then(onFulfilled, onRejected)
              },
            }
          },
        }
      },
      update(table: unknown) {
        return {
          set(patch: Record<string, unknown>) {
            if (table === foodLogs) {
              logRow = { ...logRow, ...patch }
            }
            return {
              where() {
                return {
                  returning: async () => [logRow],
                  then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
                    return Promise.resolve([logRow]).then(onFulfilled, onRejected)
                  },
                }
              },
            }
          },
        }
      },
      async transaction<T>(fn: (tx: Record<string, unknown>) => Promise<T>): Promise<T> {
        return await fn(fakeDb)
      },
    }

    const spy = spyOn(dbModule, 'getDb').mockReturnValue(fakeDb as never)
    try {
      const res = await postLogItem({
        locals: adultLocals,
        params: { id: LOG_STANDALONE },
        request: new Request(`http://localhost/api/logs/${LOG_STANDALONE}/items`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            productId: PROD_MAYO,
            name: "Duke's Light Mayonnaise",
            quantity: 1,
            unit: 'tbsp',
          }),
        }),
      } as never)

      expect(res.status).toBe(201)
      const body = (await res.json()) as {
        ok: boolean
        materializedStandalone: boolean
        log: { entryKind: string; productId: string | null; calories: number; proteinG: number }
        items: Array<{ sortOrder: number; productId: string | null; name: string; calories: number; userLocksJson: Record<string, unknown> }>
      }
      expect(body.ok).toBe(true)
      expect(body.materializedStandalone).toBe(true)
      expect(body.items.length).toBe(2)

      // Item #0 preserves the original standalone Tuna product, macros, and lock!
      expect(body.items[0]?.sortOrder).toBe(0)
      expect(body.items[0]?.productId).toBe(PROD_TUNA)
      expect(body.items[0]?.calories).toBe(120)
      expect(body.items[0]?.userLocksJson).toHaveProperty('calories')

      // Item #1 is the newly added Mayo
      expect(body.items[1]?.sortOrder).toBe(1)
      expect(body.items[1]?.productId).toBe(PROD_MAYO)
      expect(body.items[1]?.calories).toBe(50)

      // Parent promoted to 'meal', productId cleared, rolled up to 170 kcal (zero double counting!)
      expect(body.log.entryKind).toBe('meal')
      expect(body.log.productId).toBeNull()
      expect(body.log.calories).toBe(170)
      expect(body.log.proteinG).toBe(26)
    } finally {
      spy.mockRestore()
    }
  })

  /* --------------------------------------------------------------------------
   * Gate #4: Copy-on-Promote (`new_canonical` & `linked_variant`) preserves H1 & clones bindings
   * -------------------------------------------------------------------------- */
  test('Gate #4: Copy-on-promote (new_canonical & linked_variant) keeps household recipe H1 intact, creates sanitized Global G1, and clones bindings', async () => {
    const runPromoteCase = async (decision: 'new_canonical' | 'linked_variant') => {
      const now = new Date()
      let sourceH1: Record<string, unknown> = {
        id: RECIPE_H1,
        householdId: HH_A,
        scope: 'household',
        slug: 'ryans-tuna-fish-sandwich-1',
        title: "Ryan's Tuna Fish Sandwich #1",
        summary: 'High-protein family lunch',
        dishFamilyId: FAMILY_TUNA_ID,
        canonicalRecipeId: null,
        sourceFoodLogId: LOG_STANDALONE,
        originType: 'from_log',
        sourceName: null,
        sourceAuthor: null,
        sourceUrl: null,
        imageUrl: null,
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
        stepsJson: ['Drain tuna, mix with mayo, assemble.'],
        memberTweaksJson: { Ryan: 'Extra cracked pepper, toast bread dark' },
        tags: ['high-protein'],
        allergens: ['fish', 'egg'],
        caloriesPerServing: 340,
        proteinPerServingG: 32,
        carbsPerServingG: 24,
        fatPerServingG: 11,
        fiberPerServingG: 4,
        sugarPerServingG: 2,
        addedSugarPerServingG: 0,
        saturatedFatPerServingG: 2,
        sodiumPerServingMg: 440,
        totalWeightGrams: 200,
        macroSource: 'computed_local_bindings',
        estimatedCostPerServingCents: 215,
        wikiMarkdown: 'Chill tuna mix 5 minutes before assembling.',
        currentRevision: 2,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
      }

      const globalRootTarget: Record<string, unknown> = {
        ...sourceH1,
        id: RECIPE_G_ROOT,
        householdId: null,
        scope: 'global',
        slug: 'tuna-fish-sandwich',
        title: 'Tuna Fish Sandwich',
        canonicalRecipeId: null,
        memberTweaksJson: {},
      }

      const h1Ingredients = [
        {
          id: ING_1,
          recipeId: RECIPE_H1,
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
          recipeId: RECIPE_H1,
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
      ]

      const h1Bindings = [
        {
          id: randomUUID(),
          householdId: HH_A,
          recipeId: RECIPE_H1,
          recipeIngredientId: ING_1,
          productId: PROD_TUNA,
          preferredStoreId: STORE_WALMART_ID,
          storeListingId: null,
          overrideQuantity: null,
          overrideUnit: null,
          overrideGrams: null,
          substitutionNote: null,
          bindingSource: 'user_selected',
          confidence: 1,
          lockedByUser: true,
        },
        {
          id: randomUUID(),
          householdId: HH_A,
          recipeId: RECIPE_H1,
          recipeIngredientId: ING_2,
          productId: PROD_MAYO,
          preferredStoreId: STORE_WALMART_ID,
          storeListingId: null,
          overrideQuantity: null,
          overrideUnit: null,
          overrideGrams: null,
          substitutionNote: null,
          bindingSource: 'user_selected',
          confidence: 1,
          lockedByUser: true,
        },
      ]

      const activeProds = [
        { id: PROD_TUNA, status: 'active', brand: 'StarKist', name: 'Chunk Light Tuna', calories: 90, proteinG: 20, carbsG: 0, fatG: 0.5, fiberG: 0, sugarG: 0, addedSugarG: 0, saturatedFatG: 0, sodiumMg: 320 },
        { id: PROD_MAYO, status: 'active', brand: "Duke's", name: 'Light Mayonnaise', calories: 50, proteinG: 0, carbsG: 1, fatG: 5, fiberG: 0, sugarG: 0, addedSugarG: 0, saturatedFatG: 1, sodiumMg: 120 },
      ]

      let recipeSelectCall = 0
      const insertedGlobalRecipes: Array<Record<string, unknown>> = []
      const insertedGlobalIngs: Array<Record<string, unknown>> = []
      const clonedBindings: Array<Record<string, unknown>> = []

      function makeSelectChain(table: unknown) {
        const resolve = () => {
          if (table === recipes) {
            recipeSelectCall++
            if (recipeSelectCall === 1) return [sourceH1]
            if (decision === 'linked_variant' && recipeSelectCall === 2) return [globalRootTarget]
            return [] // slug collision check returns empty
          }
          if (table === dishFamilies) {
            return [{ id: FAMILY_TUNA_ID, name: 'Tuna Fish Meals', path: 'sandwiches-wraps/tuna-fish-meals' }]
          }
          if (table === recipeIngredients) return h1Ingredients
          if (table === householdRecipeBindings) return h1Bindings
          if (table === products) return activeProds
          if (table === cookbooks) return [{ id: GLOBAL_COOKBOOK_ID }]
          return []
        }
        const chain: Record<string, unknown> = {
          where() {
            return chain
          },
          orderBy() {
            return chain
          },
          limit() {
            return Promise.resolve(resolve())
          },
          then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
            return Promise.resolve(resolve()).then(onFulfilled, onRejected)
          },
        }
        return chain
      }

      const fakeDb: Record<string, unknown> = {
        select() {
          return {
            from(table: unknown) {
              return makeSelectChain(table)
            },
          }
        },
        insert(table: unknown) {
          return {
            values(vals: Record<string, unknown> | Array<Record<string, unknown>>) {
              const arr = Array.isArray(vals) ? vals : [vals]
              const withIds = arr.map((v) => ({ id: randomUUID(), ...v }))
              if (table === recipes) insertedGlobalRecipes.push(...withIds)
              if (table === recipeIngredients) insertedGlobalIngs.push(...withIds)
              if (table === householdRecipeBindings) clonedBindings.push(...withIds)
              if (table === recipePromotions || table === recipeRevisions || table === cookbookRecipes || table === recipeCategoryLinks) {
                // captured
              }
              return {
                returning: async () => withIds,
                onConflictDoNothing: async () => withIds,
                then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
                  return Promise.resolve(withIds).then(onFulfilled, onRejected)
                },
              }
            },
          }
        },
        update(table: unknown) {
          return {
            set(patch: Record<string, unknown>) {
              if (table === recipes) {
                sourceH1 = { ...sourceH1, ...patch }
              }
              return {
                where() {
                  return {
                    returning: async () => [sourceH1],
                  }
                },
              }
            },
          }
        },
        async transaction<T>(fn: (tx: Record<string, unknown>) => Promise<T>): Promise<T> {
          return await fn(fakeDb)
        },
      }

      const spy = spyOn(dbModule, 'getDb').mockReturnValue(fakeDb as never)
      const meiliSpy = spyOn(dbModule, 'syncRecipeToMeili').mockResolvedValue(true)
      try {
        const res = await promoteCommit({
          locals: adultLocals,
          params: { id: RECIPE_H1 },
          request: new Request(`http://localhost/api/recipes/${RECIPE_H1}/promote/commit`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              decision,
              ...(decision === 'linked_variant'
                ? { targetGlobalRecipeId: RECIPE_G_ROOT, variantDiffSummary: 'High-protein light mayo version' }
                : {}),
              dishFamilyId: FAMILY_TUNA_ID,
            }),
          }),
        } as never)

        expect(res.status).toBe(201)
        const body = (await res.json()) as {
          ok: boolean
          decision: string
          globalRecipe: {
            id: string
            scope: string
            householdId: string | null
            title: string
            canonicalRecipeId: string | null
            sourceFoodLogId: string | null
            memberTweaksJson: Record<string, string>
            estimatedCostPerServingCents: number | null
          }
          globalIngredients: Array<{ id: string; canonicalName: string; defaultProductId: string | null }>
          householdRecipe: {
            id: string
            scope: string
            householdId: string | null
            canonicalRecipeId: string | null
            memberTweaksJson: Record<string, string>
          }
          clonedBindingsCount: number
        }

        expect(body.ok).toBe(true)
        expect(body.decision).toBe(decision)

        // Brand-new sanitized Global recipe G1
        expect(insertedGlobalRecipes.length).toBe(1)
        expect(body.globalRecipe.id).not.toBe(RECIPE_H1)
        expect(body.globalRecipe.scope).toBe('global')
        expect(body.globalRecipe.householdId).toBeNull()
        expect(body.globalRecipe.title).toBe('Tuna Fish Sandwich')
        expect(body.globalRecipe.memberTweaksJson).toEqual({})
        expect(body.globalRecipe.sourceFoodLogId).toBeNull()
        expect(body.globalRecipe.estimatedCostPerServingCents).toBeNull()

        if (decision === 'linked_variant') {
          expect(body.globalRecipe.canonicalRecipeId).toBe(RECIPE_G_ROOT)
          expect(body.householdRecipe.canonicalRecipeId).toBe(RECIPE_G_ROOT)
        } else {
          expect(body.globalRecipe.canonicalRecipeId).toBeNull()
          expect(body.householdRecipe.canonicalRecipeId).toBe(body.globalRecipe.id)
        }

        // Every Global ingredient has defaultProductId === null and brands stripped!
        expect(insertedGlobalIngs.length).toBe(2)
        for (const gIng of body.globalIngredients) {
          expect(gIng.defaultProductId).toBeNull()
          expect(gIng.canonicalName).not.toMatch(/StarKist|Duke/i)
        }

        // Household recipe H1 stays completely intact (NEVER flipped to global!)
        expect(body.householdRecipe.id).toBe(RECIPE_H1)
        expect(body.householdRecipe.scope).toBe('household')
        expect(body.householdRecipe.householdId).toBe(HH_A)
        expect(body.householdRecipe.memberTweaksJson).toEqual({
          Ryan: 'Extra cracked pepper, toast bread dark',
        })

        // Household bindings cloned onto G1's new ingredient slots!
        expect(body.clonedBindingsCount).toBe(2)
        expect(clonedBindings.length).toBe(2)
        expect(clonedBindings.every((b) => b.recipeId === body.globalRecipe.id && b.householdId === HH_A)).toBe(true)
      } finally {
        spy.mockRestore()
        meiliSpy.mockRestore()
      }
    }

    await runPromoteCase('new_canonical')
    await runPromoteCase('linked_variant')
  })

  /* --------------------------------------------------------------------------
   * Gate #5: Optimistic concurrency 409 REVISION_CONFLICT + non-destructive rollback
   * -------------------------------------------------------------------------- */
  test('Gate #5: stale expectedRevision triggers 409 REVISION_CONFLICT and rollback restores rev #2 by appending new rev #6 non-destructively', async () => {
    const now = new Date()
    let currentRecipeRow: Record<string, unknown> = {
      id: RECIPE_H1,
      householdId: HH_A,
      scope: 'household',
      title: 'Tuna Fish Sandwich v5',
      summary: 'Edited 5 times',
      servings: 1,
      prepMinutes: 5,
      cookMinutes: 0,
      effortLevel: 'quick_15',
      equipmentTags: [],
      stepsJson: ['Step v5'],
      tags: ['lunch'],
      allergens: ['fish'],
      ingredientsJson: [],
      memberTweaksJson: {},
      caloriesPerServing: 350,
      proteinPerServingG: 34,
      carbsPerServingG: 26,
      fatPerServingG: 12,
      fiberPerServingG: 4,
      sugarPerServingG: 2,
      addedSugarPerServingG: 0,
      saturatedFatPerServingG: 2,
      sodiumPerServingMg: 450,
      wikiMarkdown: '# Revision 5 Wiki (broken edit)',
      currentRevision: 5,
      updatedByUserId: USER_ADULT,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    }

    const storedRevisions: Array<Record<string, unknown>> = [
      {
        id: randomUUID(),
        recipeId: RECIPE_H1,
        revisionNumber: 2,
        authorUserId: USER_ADULT,
        authorType: 'user',
        changeType: 'edit',
        summary: 'Good version #2',
        snapshotJson: { title: 'Tuna Fish Sandwich', wikiMarkdown: '# Revision 2 Good Wiki' },
        wikiMarkdown: '# Revision 2 Good Wiki',
        createdAt: now,
      },
      {
        id: randomUUID(),
        recipeId: RECIPE_H1,
        revisionNumber: 5,
        authorUserId: USER_ADULT,
        authorType: 'user',
        changeType: 'edit',
        summary: 'Current version #5',
        snapshotJson: { title: 'Tuna Fish Sandwich v5', wikiMarkdown: '# Revision 5 Wiki (broken edit)' },
        wikiMarkdown: '# Revision 5 Wiki (broken edit)',
        createdAt: now,
      },
    ]

    const fakeTxDb: Record<string, unknown> = {
      select() {
        return {
          from(table: unknown) {
            const resolve = () => {
              if (table === recipes) return [currentRecipeRow]
              if (table === recipeRevisions) return [storedRevisions[0]!] // rev #2
              if (table === recipeIngredients) return []
              return []
            }
            const chain: Record<string, unknown> = {
              where() {
                return chain
              },
              orderBy() {
                return chain
              },
              for() {
                return Promise.resolve(resolve())
              },
              limit() {
                return Promise.resolve(resolve())
              },
              then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
                return Promise.resolve(resolve()).then(onFulfilled, onRejected)
              },
            }
            return chain
          },
        }
      },
      update(table: unknown) {
        return {
          set(patch: Record<string, unknown>) {
            if (table === recipes) {
              currentRecipeRow = { ...currentRecipeRow, ...patch }
            }
            return {
              where() {
                return {
                  returning: async () => [currentRecipeRow],
                }
              },
            }
          },
        }
      },
      insert(table: unknown) {
        return {
          values(vals: Record<string, unknown>) {
            const row = { id: randomUUID(), createdAt: new Date(), ...vals }
            if (table === recipeRevisions) storedRevisions.push(row)
            return {
              returning: async () => [row],
            }
          },
        }
      },
      async transaction<T>(fn: (tx: Record<string, unknown>) => Promise<T>): Promise<T> {
        return await fn(fakeTxDb)
      },
    }

    // 1. Stale expectedRevision (3 != 5) MUST fail with 409 REVISION_CONFLICT
    await expect(
      updateRecipeWithIngredientsAndRevision(fakeTxDb as never, {
        recipeId: RECIPE_H1,
        expectedRevision: 3,
        wikiOnly: true,
        wikiMarkdown: 'Stale overwrite attempt',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' })

    // Also via PATCH /api/recipes/[id] route handler -> HTTP 409 JSON
    const spy = spyOn(dbModule, 'getDb').mockReturnValue(fakeTxDb as never)
    const meiliSpy = spyOn(dbModule, 'syncRecipeToMeili').mockResolvedValue(true)
    try {
      const patchConflict = await patchRecipe({
        locals: adultLocals,
        params: { id: RECIPE_H1 },
        request: new Request(`http://localhost/api/recipes/${RECIPE_H1}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expectedRevision: 3, wikiMarkdown: 'Stale HTTP edit' }),
        }),
      } as never)
      expect(patchConflict.status).toBe(409)
      const conflictBody = (await patchConflict.json()) as { ok: boolean; code?: string }
      expect(conflictBody.code).toBe('REVISION_CONFLICT')

      // 2. Non-destructive rollback from rev 5 -> rev 2 writes a NEW revision #6 and preserves rev #2 & #5!
      const rolled = await rollbackRecipeToRevision(fakeTxDb as never, {
        recipeId: RECIPE_H1,
        targetRevisionNumber: 2,
        expectedRevision: 5,
        wikiOnly: true,
        authorUserId: USER_ADULT,
      })
      expect(rolled.recipe.currentRevision).toBe(6)
      expect(rolled.recipe.wikiMarkdown).toBe('# Revision 2 Good Wiki')
      expect(rolled.revision.revisionNumber).toBe(6)
      expect(rolled.revision.changeType).toBe('rollback')
      // Previous revisions were NEVER deleted or overwritten!
      expect(storedRevisions.map((r) => r.revisionNumber)).toEqual([2, 5, 6])
    } finally {
      spy.mockRestore()
      meiliSpy.mockRestore()
    }
  })

  /* --------------------------------------------------------------------------
   * Gate #6: RBAC/IDOR + Public Share Allowlist DTO + SSRF Single-Label / Redirect Rejection
   * -------------------------------------------------------------------------- */
  test('Gate #6: enforces RBAC/IDOR across products/admin/meal-plan, strict public share allowlist DTO, and SSRF single-label/redirect blocking', async () => {
    // 1. Unauthenticated requests to all GET /api/products* endpoints MUST return 401
    expect(
      (await getProducts({ locals: unauthLocals, url: new URL('http://localhost/api/products') } as never)).status,
    ).toBe(401)
    expect(
      (await searchProducts({ locals: unauthLocals, url: new URL('http://localhost/api/products/search?q=tuna') } as never)).status,
    ).toBe(401)
    expect(
      (await getBarcode({ locals: unauthLocals, params: { upc: '012000001314' } } as never)).status,
    ).toBe(401)
    expect(
      (await getImageProxy({ locals: unauthLocals, url: new URL('http://localhost/api/products/image-proxy?url=https://example.com/a.jpg') } as never)).status,
    ).toBe(401)

    // 2. Non-admin adult blocked from admin quarantined endpoint (403) & editing shared global product (403)
    expect(
      (await getQuarantinedAdmin({ locals: adultLocals, url: new URL('http://localhost/api/admin/products/quarantined') } as never)).status,
    ).toBe(403)
    expect(
      (await getQuarantinedAdmin({ locals: childLocals, url: new URL('http://localhost/api/admin/products/quarantined') } as never)).status,
    ).toBe(403)

    const fakeSharedProductDb = {
      select() {
        return {
          from() {
            return {
              where() {
                return {
                  limit: async () => [
                    {
                      id: PROD_SHARED,
                      householdId: null,
                      status: 'active',
                      productKind: 'packaged_sku',
                      name: 'Shared Global Product',
                      brand: 'Pepsi',
                      calories: 150,
                      proteinG: 0,
                      carbsG: 41,
                      fatG: 0,
                      source: 'openfoodfacts',
                    },
                  ],
                }
              },
            }
          },
        }
      },
    }
    const prodSpy = spyOn(dbModule, 'getDb').mockReturnValue(fakeSharedProductDb as never)
    try {
      const adultEditShared = await patchProduct({
        locals: adultLocals,
        params: { id: PROD_SHARED },
        request: new Request(`http://localhost/api/products/${PROD_SHARED}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Hijacked' }),
        }),
      } as never)
      expect(adultEditShared.status).toBe(403)

      const adultImgShared = await putProductImage({
        locals: adultLocals,
        params: { id: PROD_SHARED },
        request: new Request(`http://localhost/api/products/${PROD_SHARED}/find-image`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageUrl: 'https://cdn.example.com/a.jpg' }),
        }),
      } as never)
      expect(adultImgShared.status).toBe(403)
    } finally {
      prodSpy.mockRestore()
    }

    // 3. Cross-household IDOR blocked on meal-plan (404)
    let qIdx = 0
    const fakeIdorDb = {
      select() {
        return {
          from() {
            return {
              innerJoin() {
                return { where: () => ({ limit: async () => [] }) }
              },
              where() {
                return {
                  limit: async () => {
                    qIdx++
                    if (qIdx === 1) {
                      return [{ id: RECIPE_HH_B, scope: 'household', householdId: HH_B, archivedAt: null }]
                    }
                    return []
                  },
                }
              },
            }
          },
        }
      },
    }
    const idorSpy = spyOn(dbModule, 'getDb').mockReturnValue(fakeIdorDb as never)
    try {
      const idorRes = await postMealPlan({
        locals: adultLocals,
        request: new Request('http://localhost/api/meal-plan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            planDate: '2026-12-15',
            mealSlot: 'dinner',
            recipeId: RECIPE_HH_B,
            title: 'Other Family Secret Dinner',
          }),
        }),
      } as never)
      expect(idorRes.status).toBe(404)
    } finally {
      idorSpy.mockRestore()
    }

    // 4. Public share allowlist DTO strips all private fields + uniform 404 on invalid token
    const shareDto = sanitizeSharedCookbookPayload({
      token: 'public-token-xyz',
      share: {
        cookbookId: null,
        recipeId: RECIPE_H1,
        allowFork: true,
        label: 'Shared Lunch',
        viewCount: 1,
        forkCount: 0,
        expiresAt: null,
      },
      cookbook: null,
      recipes: [
        {
          id: RECIPE_H1,
          householdId: HH_A,
          scope: 'household',
          slug: 'tuna-sandwich',
          title: 'Tuna Sandwich',
          summary: 'Quick lunch',
          dishFamilyId: FAMILY_TUNA_ID,
          canonicalRecipeId: null,
          variantDiffSummary: null,
          forkedFromRecipeId: null,
          forkedViaShareId: null,
          sourceFoodLogId: LOG_STANDALONE,
          originType: 'from_log',
          sourceName: null,
          sourceAuthor: null,
          sourceUrl: null,
          imageUrl: 'https://cdn.example.com/tuna.jpg',
          servings: 1,
          prepMinutes: 5,
          cookMinutes: 0,
          effortLevel: 'quick_15',
          equipmentTags: [],
          kidFriendlyScore: 4,
          ingredientsJson: [{ name: 'tuna', amount: '1 can', productId: PROD_TUNA }],
          stepsJson: ['Mix and serve.'],
          memberTweaksJson: { 'ryan@family.test': 'Private note' },
          ingredientFingerprint: 'fp1',
          anchorFingerprint: 'afp1',
          ingredientCoreKeys: ['tuna'],
          tags: ['high-protein'],
          allergens: ['fish'],
          caloriesPerServing: 340,
          proteinPerServingG: 32,
          carbsPerServingG: 24,
          fatPerServingG: 11,
          fiberPerServingG: 4,
          sugarPerServingG: 2,
          addedSugarPerServingG: 0,
          saturatedFatPerServingG: 2,
          sodiumPerServingMg: 440,
          totalWeightGrams: 200,
          macroSource: 'computed_local_bindings',
          estimatedCostPerServingCents: 215,
          wikiMarkdown: 'Toast lightly.',
          currentRevision: 1,
          createdByUserId: USER_ADULT,
          updatedByUserId: USER_ADULT,
          archivedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      ingredientsByRecipeId: new Map(),
    })
    const serializedShare = JSON.stringify(shareDto)
    expect(serializedShare).not.toContain(HH_A)
    expect(serializedShare).not.toContain(USER_ADULT)
    expect(serializedShare).not.toContain(PROD_TUNA)
    expect(serializedShare).not.toContain('memberTweaksJson')
    expect(serializedShare).not.toContain('ryan@family.test')

    const emptyShareDb = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    }
    const shareSpy = spyOn(dbModule, 'getDb').mockReturnValue(emptyShareDb as never)
    try {
      const missingShare = await getPublicShare({ params: { token: 'nonexistent-token' } } as never)
      expect(missingShare.status).toBe(404)
      expect(missingShare.headers.get('referrer-policy')).toBe('no-referrer')
      expect(missingShare.headers.get('cache-control')).toBe('no-store')
    } finally {
      shareSpy.mockRestore()
    }

    // 5. SSRF single-label Docker hostnames & private redirect rejection on image-proxy, import-url & safePublicFetch
    const proxyDocker = await getImageProxy({
      locals: adminLocals,
      url: new URL('http://localhost/api/products/image-proxy?url=http://agents:4100/health'),
    } as never)
    expect(proxyDocker.status).toBe(400)

    const importDocker = await importRecipeUrl({
      locals: adultLocals,
      request: new Request('http://localhost/api/recipes/import-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'http://meilisearch:7700/keys', previewOnly: true }),
      }),
    } as never)
    expect(importDocker.status).toBe(400)

    // Redirect hop from public URL to AWS metadata / Docker internal service MUST be blocked
    const redirectRes = await safePublicFetch('https://public-recipes.example/photo.jpg', {
      skipDnsCheck: true,
      fetchImpl: (async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/iam' },
        })) as unknown as typeof fetch,
    })
    expect(redirectRes.ok).toBe(false)
    if (!redirectRes.ok) {
      expect(redirectRes.blocked).toBe(true)
    }

    const dockerRedirectRes = await safePublicFetch('https://public-recipes.example/photo.jpg', {
      skipDnsCheck: true,
      fetchImpl: (async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://agents:4100/api/agents' },
        })) as unknown as typeof fetch,
    })
    expect(dockerRedirectRes.ok).toBe(false)
    if (!dockerRedirectRes.ok) {
      expect(dockerRedirectRes.blocked).toBe(true)
    }
  })
})
