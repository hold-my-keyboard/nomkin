import { describe, expect, test } from 'bun:test'
import {
  buildPantryStockIndex,
  inferPantryLocationFromAisle,
  matchPantryItemForNeed,
  resolveEffectiveNeedStatus,
} from '../src/meal-plan-needs'
import {
  getPantryLocationLabel,
  isFrozenPantryLocation,
  resolveHouseholdPantryLocations,
  resolveInferredPantryLocation,
  slugifyPantryLocationId,
} from '../src/pantry-locations'
import {
  computeRecipeEconomics,
  resolveRecipeIngredientsForHousehold,
  type ProductNutritionSource,
  type RecipeIngredientSlot,
} from '../src/recipe-macros'

describe('Digital Pantry toggle in recipe resolution and economics', () => {
  const productsById = new Map<string, ProductNutritionSource>([
    [
      'prod-tuna',
      {
        id: 'prod-tuna',
        name: 'StarKist Chunk Light Tuna 5 oz',
        brand: 'StarKist',
        status: 'active',
        servingSizeText: '1 can (142g)',
        servingWeightGrams: 142,
        servingsPerContainer: 1,
        packageWeightGrams: 142,
        calories: 110,
        proteinG: 26,
        carbsG: 0,
        fatG: 1,
        listings: [{ id: 'l1', chainSlug: 'walmart', priceCents: 148 }],
      },
    ],
    [
      'prod-mayo',
      {
        id: 'prod-mayo',
        name: "Duke's Light Mayonnaise 30 fl oz",
        brand: "Duke's",
        status: 'active',
        servingSizeText: '1 tbsp (15g)',
        servingWeightGrams: 15,
        servingsPerContainer: 30,
        packageWeightGrams: 450,
        calories: 50,
        proteinG: 0,
        carbsG: 1,
        fatG: 5,
        listings: [{ id: 'l2', chainSlug: 'walmart', priceCents: 549 }],
      },
    ],
  ])

  const ingredients: RecipeIngredientSlot[] = [
    {
      id: 'ing-tuna',
      canonicalName: 'canned tuna',
      canonicalKey: 'tuna',
      quantity: 1,
      unit: 'can',
      grams: 142,
    },
    {
      id: 'ing-mayo',
      canonicalName: 'light mayonnaise',
      canonicalKey: 'mayonnaise',
      quantity: 2,
      unit: 'tbsp',
      grams: 30,
    },
  ]

  test('when pantryEnabled is false (default), pantryCoverage is null and all priced items count toward outOfPocketToShopCents', () => {
    const resolved = resolveRecipeIngredientsForHousehold({
      recipeScope: 'global',
      ingredients,
      productsById,
      bindings: [
        { recipeIngredientId: 'ing-tuna', productId: 'prod-tuna' },
        { recipeIngredientId: 'ing-mayo', productId: 'prod-mayo' },
      ],
    })

    expect(resolved.every((r) => r.inPantry === false && r.pantryItemId === null)).toBe(true)

    const economics = computeRecipeEconomics({
      servings: 2,
      resolvedIngredients: resolved,
      pantryEnabled: false,
    })

    expect(economics.pantryCoverage).toBeNull()
    expect(economics.outOfPocketToShopCents).toBe(148 + 549)
  })

  test('when pantryEnabled is true, pantry_auto resolves in-stock products, computes pantryCoverage, and excludes in-pantry items from outOfPocketToShopCents', () => {
    const resolved = resolveRecipeIngredientsForHousehold({
      recipeScope: 'global',
      ingredients,
      productsById,
      bindings: [{ recipeIngredientId: 'ing-mayo', productId: 'prod-mayo' }],
      pantryItems: [
        {
          id: 'pantry-tuna-1',
          productId: 'prod-tuna',
          canonicalKey: 'tuna',
          name: 'StarKist Chunk Light Tuna',
          percentRemaining: 100,
        },
        {
          id: 'pantry-mayo-empty',
          productId: 'prod-mayo',
          canonicalKey: 'mayonnaise',
          name: "Duke's Light Mayo",
          percentRemaining: 0,
        },
      ],
    })

    const tuna = resolved.find((r) => r.ingredientId === 'ing-tuna')!
    const mayo = resolved.find((r) => r.ingredientId === 'ing-mayo')!

    expect(tuna.resolutionTier).toBe('pantry_auto')
    expect(tuna.productId).toBe('prod-tuna')
    expect(tuna.inPantry).toBe(true)
    expect(tuna.pantryItemId).toBe('pantry-tuna-1')

    expect(mayo.inPantry).toBe(false)
    expect(mayo.pantryItemId).toBeNull()

    const economics = computeRecipeEconomics({
      servings: 2,
      resolvedIngredients: resolved,
      pantryEnabled: true,
    })

    expect(economics.pantryCoverage).toEqual({
      inPantryCount: 1,
      totalNonStapleCount: 2,
      missingKeys: ['mayonnaise'],
    })
    expect(economics.outOfPocketToShopCents).toBe(549)
  })

  test('meal-plan needs pantry matching, status defaults, user overrides, and aisle location inference', () => {
    const idx = buildPantryStockIndex([
      {
        id: 'p1',
        productId: 'prod-tuna',
        canonicalKey: 'tuna',
        name: 'StarKist Tuna',
        quantityText: '3 cans',
        percentRemaining: 75,
      },
      {
        id: 'p2',
        productId: null,
        canonicalKey: 'olive oil',
        name: 'Olive Oil',
        quantityText: '0 bottles',
        percentRemaining: 0,
      },
    ])

    // In-stock item matches; out-of-stock item (0%) does not
    const tunaMatch = matchPantryItemForNeed({ productId: 'prod-tuna', canonicalKey: 'tuna', name: 'Tuna' }, idx)
    expect(tunaMatch?.id).toBe('p1')
    const oilMatch = matchPantryItemForNeed({ productId: null, canonicalKey: 'olive oil', name: 'Olive Oil' }, idx)
    expect(oilMatch).toBeNull()

    // Status resolution: pantry disabled -> needed; pantry enabled -> have_it; unset/null/empty does not override; explicit override wins
    expect(resolveEffectiveNeedStatus(undefined, true, false)).toBe('needed')
    expect(resolveEffectiveNeedStatus(undefined, true, true)).toBe('have_it')
    expect(resolveEffectiveNeedStatus(null, true, true)).toBe('have_it')
    expect(resolveEffectiveNeedStatus('', true, true)).toBe('have_it')
    expect(resolveEffectiveNeedStatus(undefined, false, true)).toBe('needed')
    expect(resolveEffectiveNeedStatus('needed', true, true)).toBe('needed')
    expect(resolveEffectiveNeedStatus('have_it', false, false)).toBe('have_it')

    // Aisle -> pantry location inference
    expect(inferPantryLocationFromAisle('Frozen', 'Peas')).toBe('freezer')
    expect(inferPantryLocationFromAisle('Dairy & Eggs', 'Greek Yogurt')).toBe('fridge')
    expect(inferPantryLocationFromAisle('Produce', 'Spinach')).toBe('fridge')
    expect(inferPantryLocationFromAisle('Dry Goods & Staples', 'Brown Rice')).toBe('pantry')
  })

  test('per-kitchen pantry location helpers support custom locations like Outdoor Fridge and Garage Freezer', () => {
    const defaults = resolveHouseholdPantryLocations(null)
    expect(defaults.map((l) => l.id)).toEqual(['fridge', 'freezer', 'pantry', 'counter'])

    const outdoorId = slugifyPantryLocationId('Outdoor Fridge', defaults.map((l) => l.id))
    expect(outdoorId).toBe('outdoor_fridge')
    expect(slugifyPantryLocationId('Outdoor Fridge', [...defaults.map((l) => l.id), outdoorId])).toBe('outdoor_fridge_2')
    expect(slugifyPantryLocationId('All')).not.toBe('all')

    const custom = resolveHouseholdPantryLocations([
      ...defaults,
      { id: outdoorId, label: 'Outdoor Fridge', kind: 'fridge' },
      { id: 'garage_freezer', label: 'Garage Freezer', kind: 'freezer' },
    ])
    expect(getPantryLocationLabel('outdoor_fridge', custom)).toBe('Outdoor Fridge')
    expect(getPantryLocationLabel('removed_cellar', custom)).toBe('Removed Cellar')
    expect(isFrozenPantryLocation('garage_freezer', custom)).toBe(true)
    expect(isFrozenPantryLocation('outdoor_fridge', custom)).toBe(false)

    // When default 'freezer' is removed, inferred freezer items fall back to another freezer location
    const noDefaultFreezer = custom.filter((l) => l.id !== 'freezer')
    expect(resolveInferredPantryLocation('freezer', noDefaultFreezer)).toBe('garage_freezer')
    expect(resolveInferredPantryLocation('fridge', noDefaultFreezer)).toBe('fridge')
  })
})
