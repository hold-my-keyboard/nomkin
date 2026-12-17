import { createHash } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import {
  NonAtomicProductError,
  assertAtomicProductCandidate,
  computeRecipeEconomics,
  computeRecipeFingerprint,
  extractUserStatedConstraints,
  formatCents,
  heuristicDecomposeCapture,
  multiplyServingMacros,
  normalizeCanonicalIngredientKey,
  parseTypedIngredientLine,
  recomputeFoodLogRollup,
  reconcileComponentMacros,
  rescaleMacrosForServings,
  resolveProductServingMultiplier,
  resolveRecipeIngredientsForHousehold,
  scaleMealItemsForServings,
  scaleSingleItemQuantity,
  scorePromotionCandidate,
  sha256Hex,
  type ProductNutritionSource,
  type RecipeIngredientSlot,
} from '../src/index'

describe('assertAtomicProductCandidate (Product Purity Guard)', () => {
  test('rejects HOMEMADE / ASSEMBLED brands and multi-dish composite names', () => {
    expect(() =>
      assertAtomicProductCandidate({ name: 'Tuna Fish Sandwich', brand: 'HOMEMADE', calories: 520 }),
    ).toThrow(NonAtomicProductError)

    expect(() =>
      assertAtomicProductCandidate({ name: 'Lunch Plate', brand: 'ASSEMBLED', calories: 640 }),
    ).toThrow(NonAtomicProductError)

    expect(() =>
      assertAtomicProductCandidate({ name: 'Tuna + Mayo + Pepsi', calories: 480 }),
    ).toThrow(NonAtomicProductError)

    expect(() =>
      assertAtomicProductCandidate({
        name: 'Tuna salad on two slices of wheat bread',
        calories: 500,
      }),
    ).toThrow(NonAtomicProductError)

    expect(() =>
      assertAtomicProductCandidate({
        name: 'Chicken wrap with a can of pepsi',
        calories: 650,
      }),
    ).toThrow(NonAtomicProductError)
  })

  test('allows real packaged SKU flavor names and single restaurant menu items', () => {
    expect(() =>
      assertAtomicProductCandidate({
        name: 'Chobani Greek Yogurt with Strawberries',
        brand: 'Chobani',
        calories: 110,
        proteinG: 11,
      }),
    ).not.toThrow()

    expect(() =>
      assertAtomicProductCandidate({
        name: 'Kraft Mac & Cheese',
        brand: 'Kraft',
        calories: 350,
      }),
    ).not.toThrow()

    expect(() =>
      assertAtomicProductCandidate({
        name: "Duke's Light Mayonnaise",
        brand: "Duke's",
        calories: 50,
      }),
    ).not.toThrow()

    expect(() =>
      assertAtomicProductCandidate({
        name: "McDonald's Big Mac",
        brand: "McDonald's",
        productKind: 'restaurant_menu',
        calories: 590,
      }),
    ).not.toThrow()
  })

  test('rejects non-allowlisted 0 kcal foods while allowing water, diet soda, spices & supplements', () => {
    expect(() =>
      assertAtomicProductCandidate({
        name: 'Chicken Breast',
        calories: 0,
        proteinG: 0,
        carbsG: 0,
        fatG: 0,
      }),
    ).toThrow(NonAtomicProductError)

    expect(() =>
      assertAtomicProductCandidate({ name: 'Diet Coke 12 oz Can', brand: 'Coca-Cola', calories: 0 }),
    ).not.toThrow()
    expect(() =>
      assertAtomicProductCandidate({ name: 'Sparkling Water', brand: 'LaCroix', calories: 0 }),
    ).not.toThrow()
    expect(() =>
      assertAtomicProductCandidate({ name: 'Kosher Sea Salt', calories: 0 }),
    ).not.toThrow()
    expect(() =>
      assertAtomicProductCandidate({
        name: 'Creatine Monohydrate',
        productKind: 'supplement',
        calories: 0,
      }),
    ).not.toThrow()
  })
})

describe('extractUserStatedConstraints, heuristicDecomposeCapture & reconcileComponentMacros', () => {
  test('distinguishes per_unit ("100 calories each") vs total ("(160 calories)") constraints', () => {
    const raw =
      'Tuna Can + 1 tbsp light dukes mayo + 2 eggs on two pieces of wheat bread 100 calories each, one can of pepsi (160 calories)'
    const constraints = extractUserStatedConstraints(raw)
    expect(constraints.length).toBe(2)

    const breadConstraint = constraints.find((c) => c.value === 100)
    expect(breadConstraint?.field).toBe('calories')
    expect(breadConstraint?.mode).toBe('per_unit')

    const pepsiConstraint = constraints.find((c) => c.value === 160)
    expect(pepsiConstraint?.field).toBe('calories')
    expect(pepsiConstraint?.mode).toBe('total')
  })

  test('heuristicDecomposeCapture splits homemade meal (4 components) + separate Pepsi product cleanly', () => {
    const plan = heuristicDecomposeCapture(
      'Tuna Can + 1 tbsp light dukes mayo + 2 eggs on two pieces of wheat bread 100 calories each, one can of pepsi (160 calories)',
    )
    expect(plan.classification).toBe('compound_multi_entry')
    expect(plan.entries).toHaveLength(2)

    const meal = plan.entries[0]!
    expect(meal.entryKind).toBe('meal')
    expect(meal.components).toHaveLength(4)

    const bread = meal.components.find((c) => c.name.toLowerCase().includes('bread'))
    expect(bread?.quantity).toBe(2)
    expect(bread?.userConstraints[0]?.mode).toBe('per_unit')
    expect(bread?.userConstraints[0]?.value).toBe(100)

    const pepsi = plan.entries[1]!
    expect(pepsi.entryKind).toBe('product')
    expect(pepsi.isStandaloneSideOrDrink).toBe(true)
    expect(pepsi.title.toLowerCase()).toContain('pepsi')
    expect(pepsi.userConstraints[0]?.mode).toBe('total')
    expect(pepsi.userConstraints[0]?.value).toBe(160)
  })

  test('heuristicDecomposeCapture keeps restaurant combos as separate atomic restaurant_menu entries', () => {
    const plan = heuristicDecomposeCapture('Big Mac meal with medium fries and Diet Coke')
    expect(plan.classification).toBe('compound_multi_entry')
    expect(plan.entries).toHaveLength(3)
    expect(plan.entries.every((e) => e.entryKind === 'product')).toBe(true)
    expect(plan.entries.every((e) => e.productKind === 'restaurant_menu')).toBe(true)
  })

  test('heuristicDecomposeCapture attaches standalone size/volume segments ("16 fluid ounces") to preceding drink without phantom entries', () => {
    const plan = heuristicDecomposeCapture(
      'Celsius Essentials Sparkling Dragonberry energy drink, 16 fluid ounces, 10 cal',
    )
    expect(plan.entries).toHaveLength(1)
    const drink = plan.entries[0]!
    expect(drink.entryKind).toBe('product')
    expect(drink.title.toLowerCase()).toContain('celsius')
    expect(drink.title.toLowerCase()).not.toContain('fluid ounces')
    expect(drink.components).toHaveLength(1)
    expect(drink.components[0]?.unit).toBe('fl_oz')
    expect(drink.components[0]?.quantity).toBe(16)
    expect(drink.userConstraints.find((c) => c.field === 'calories')?.value).toBe(10)

    const tunaLine = parseTypedIngredientLine('2 cans (142g) StarKist Chunk Light Tuna')
    expect(tunaLine.quantity).toBe(2)
    expect(tunaLine.grams).toBe(284)
  })

  test('reconcileComponentMacros preserves locks, clamps scaling to [0.5, 2.0], and guards 0 kcal division', () => {
    // Normal divergence: official Pepsi 150 kcal vs user locked 160 kcal
    const pepsiRes = reconcileComponentMacros(
      { calories: 150, carbsG: 41, sugarG: 41, addedSugarG: 41, sodiumMg: 30 },
      [{ field: 'calories', mode: 'total', value: 160, rawFragment: '(160 calories)', source: 'utterance' }],
      { productName: 'Pepsi 12 fl oz Can' },
    )
    expect(pepsiRes.effectiveMacros.calories).toBe(160)
    expect(pepsiRes.scaleFactorApplied).toBeCloseTo(1.067, 2)
    expect(pepsiRes.officialLabelNotice?.labelCalories).toBe(150)
    expect(pepsiRes.officialLabelNotice?.deltaCalories).toBe(10)
    expect(pepsiRes.switchToOfficialMacros.calories).toBe(150)

    // Extreme ratio clamped at 2.0 (never blows up secondary macros)
    const clampedHigh = reconcileComponentMacros(
      { calories: 50, proteinG: 5, carbsG: 10 },
      [{ field: 'calories', mode: 'total', value: 500, rawFragment: '500 cal', source: 'utterance' }],
    )
    expect(clampedHigh.effectiveMacros.calories).toBe(500)
    expect(clampedHigh.scaleFactorApplied).toBe(2.0)
    expect(clampedHigh.effectiveMacros.proteinG).toBe(10)

    // Label calories = 0 must never divide by zero or produce NaN / Infinity
    const zeroGuard = reconcileComponentMacros(
      { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 },
      [{ field: 'calories', mode: 'per_unit', value: 100, rawFragment: '100 cal each', source: 'utterance' }],
      { quantity: 2 },
    )
    expect(zeroGuard.effectiveMacros.calories).toBe(200)
    expect(Number.isFinite(zeroGuard.scaleFactorApplied)).toBe(true)
    expect(Number.isNaN(zeroGuard.effectiveMacros.proteinG)).toBe(false)
  })
})

describe('parseTypedIngredientLine & 3-tier resolveProductServingMultiplier', () => {
  test('parses unicode fractions, ranges, package parens, prep notes & staple flags', () => {
    const a = parseTypedIngredientLine('½ cup Greek yogurt')
    expect(a.quantity).toBe(0.5)
    expect(a.unit).toBe('cup')
    expect(a.canonicalKey).toBe('greek_yogurt')

    const b = parseTypedIngredientLine('1-2 tbsp olive oil, divided', 'Dressing')
    expect(b.quantity).toBe(1)
    expect(b.quantityMax).toBe(2)
    expect(b.unit).toBe('tbsp')
    expect(b.prepNote).toBe('divided')
    expect(b.groupName).toBe('Dressing')

    const c = parseTypedIngredientLine('1 (5 oz) can StarKist Chunk Light Tuna, drained')
    expect(c.quantity).toBe(1)
    expect(c.unit).toBe('can')
    expect(c.packageSizeText).toBe('5 oz')
    expect(c.grams).toBeCloseTo(141.7, 0)
    expect(c.canonicalKey).toBe('tuna')

    const d = parseTypedIngredientLine('Kosher salt, to taste')
    expect(d.isStaple).toBe(true)
    expect(d.isOptional).toBe(true)
  })

  test('Tier 1 prevents the mayo 1 tbsp != 14/100g bug even when servingWeightGrams defaults to 100g', () => {
    const brokenMayo = {
      name: "Duke's Light Mayonnaise",
      servingSizeText: '1 tbsp (15g)',
      servingWeightGrams: 100, // Classic broken default weight
    }
    const res = resolveProductServingMultiplier(brokenMayo, 1, 'tbsp')
    expect(res.tier).toBe(1)
    expect(res.servings).toBe(1) // NOT 0.14!
    expect(res.grams).toBe(15)
    expect(res.conversionConfidence).toBe('exact')

    // Bread: 2 slices per serving, user logs 3 slices -> 1.5 servings
    const bread = {
      name: "Nature's Own Honey Wheat Bread",
      servingSizeText: '2 slices (52g)',
      servingWeightGrams: 52,
    }
    const breadRes = resolveProductServingMultiplier(bread, 3, 'slices')
    expect(breadRes.tier).toBe(1)
    expect(breadRes.servings).toBe(1.5)
    expect(breadRes.grams).toBe(78)
  })

  test('Tier 2 mass/volume conversion & Tier 3 safe fallback never produce NaN', () => {
    const chicken = {
      name: 'Chicken Breast',
      servingSizeText: '4 oz (112g)',
      servingWeightGrams: 112,
    }
    const massRes = resolveProductServingMultiplier(chicken, 224, 'g')
    expect(massRes.tier).toBe(2)
    expect(massRes.servings).toBe(2)

    const fallback = resolveProductServingMultiplier(
      { name: 'Mystery Item', servingSizeText: '', servingWeightGrams: 0 },
      2,
      'serving',
    )
    expect(fallback.tier).toBe(3)
    expect(fallback.servings).toBe(2)
    expect(Number.isFinite(fallback.servings)).toBe(true)
  })
})

describe('recomputeFoodLogRollup & lock-aware scaling', () => {
  test('scales per_unit bread lock 2 -> 3 slices = 300 kcal while preserving total locks', () => {
    const now = '2026-12-14T12:00:00Z'
    const breadItem = {
      id: 'item-bread',
      name: 'Wheat Bread',
      quantity: 2,
      unit: 'slice',
      servings: 2,
      grams: 56,
      calories: 200,
      proteinG: 8,
      carbsG: 36,
      fatG: 2,
      fiberG: 4,
      sugarG: 4,
      addedSugarG: 2,
      saturatedFatG: 0,
      sodiumMg: 280,
      cholesterolMg: 0,
      userLocksJson: {
        calories: { mode: 'per_unit' as const, value: 100, source: 'utterance' as const, lockedAt: now },
      },
    }

    const scaledBread = scaleSingleItemQuantity(breadItem, 3)
    expect(scaledBread.quantity).toBe(3)
    expect(scaledBread.calories).toBe(300) // 100 kcal each × 3 slices = 300!
    expect(scaledBread.proteinG).toBe(12)

    // Total lock stays fixed when parent servings scale 1 -> 2
    const fixedItem = {
      ...breadItem,
      id: 'item-sauce',
      name: 'Custom Sauce',
      quantity: 1,
      servings: 1,
      calories: 160,
      userLocksJson: {
        calories: { mode: 'total' as const, value: 160, source: 'manual_edit' as const, lockedAt: now },
      },
    }
    const [scaledMealBread, scaledMealSauce] = scaleMealItemsForServings([breadItem, fixedItem], 1, 1.5)
    expect(scaledMealBread!.quantity).toBe(3)
    expect(scaledMealBread!.calories).toBe(300)
    expect(scaledMealSauce!.calories).toBe(160) // total lock preserved!

    const rollup = recomputeFoodLogRollup({ servings: 1.5, userLocksJson: {} }, [
      scaledMealBread!,
      scaledMealSauce!,
    ])
    expect(rollup.effectiveMacros.calories).toBe(460)
    expect(rollup.computedMacros.calories).toBe(460)
  })
})

describe('computeRecipeFingerprint & scorePromotionCandidate', () => {
  test('pure-TS SHA-256 matches node:crypto sha256 exactly and brand-stripped recipes match fingerprints', () => {
    const sample = 'ing:v1:egg|mayonnaise|tuna|wheat_bread'
    expect(sha256Hex(sample)).toBe(createHash('sha256').update(sample).digest('hex'))

    expect(normalizeCanonicalIngredientKey("Duke's Light Mayonnaise")).toBe('mayonnaise')
    expect(normalizeCanonicalIngredientKey("Hellmann's Real Mayo")).toBe('mayonnaise')
    expect(normalizeCanonicalIngredientKey('StarKist Chunk Light Tuna in Water')).toBe('tuna')

    const fpA = computeRecipeFingerprint([
      { canonicalName: 'StarKist Chunk Light Tuna' },
      { canonicalName: "Duke's Light Mayonnaise" },
      { canonicalName: 'Hard-Boiled Eggs' },
      { canonicalName: "Nature's Own Honey Wheat Bread" },
      { canonicalName: 'Kosher Salt' },
      { canonicalName: 'Black Pepper' },
    ])
    const fpB = computeRecipeFingerprint([
      { canonicalName: 'Bumble Bee Solid White Tuna' },
      { canonicalName: "Hellmann's Mayonnaise" },
      { canonicalName: 'Eggs' },
      { canonicalName: 'Whole Wheat Bread' },
    ])

    expect(fpA.coreKeys).toEqual(['egg', 'mayonnaise', 'tuna', 'wheat_bread'])
    expect(fpA.ingredientFingerprint).toBe(fpB.ingredientFingerprint)
    expect(fpA.anchorFingerprint).toBe(fpB.anchorFingerprint)

    const exactScore = scorePromotionCandidate(
      { title: "Ryan's Tuna Fish Sandwich #1", coreKeys: fpA.coreKeys, ingredientFingerprint: fpA.ingredientFingerprint, anchorFingerprint: fpA.anchorFingerprint },
      { title: 'Classic Tuna Fish Sandwich', coreKeys: fpB.coreKeys, ingredientFingerprint: fpB.ingredientFingerprint, anchorFingerprint: fpB.anchorFingerprint },
    )
    expect(exactScore.exactFingerprintMatch).toBe(true)
    expect(exactScore.suggestedAction).toBe('wiki_merge')

    const variantScore = scorePromotionCandidate(
      { title: 'Spicy Tuna Avocado Wrap', ingredients: [{ canonicalName: 'tuna' }, { canonicalName: 'avocado' }, { canonicalName: 'tortilla' }, { canonicalName: 'jalapeno' }] },
      { title: 'Tuna Fish Sandwich', ingredients: [{ canonicalName: 'tuna' }, { canonicalName: 'mayonnaise' }, { canonicalName: 'wheat bread' }] },
    )
    expect(variantScore.exactFingerprintMatch).toBe(false)
    expect(variantScore.exactAnchorMatch).toBe(true)

    const distinctScore = scorePromotionCandidate(
      { title: 'Sheet Pan Lemon Chicken', ingredients: [{ canonicalName: 'chicken breast' }, { canonicalName: 'broccoli' }, { canonicalName: 'lemon' }] },
      { title: 'Tuna Fish Sandwich', ingredients: [{ canonicalName: 'tuna' }, { canonicalName: 'mayonnaise' }, { canonicalName: 'wheat bread' }] },
    )
    expect(distinctScore.suggestedAction).toBe('new_canonical')
    expect(distinctScore.combinedScore).toBeLessThan(0.3)
  })
})

describe('resolveRecipeIngredientsForHousehold, computeRecipeEconomics, formatCents & servings.ts', () => {
  test('skips non-active products, amortizes honestly, and returns null (never $NaN or $5.49/tbsp) when package size is unknown', () => {
    const activeMayo: ProductNutritionSource = {
      id: 'p-mayo',
      name: "Duke's Light Mayonnaise",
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
      listings: [{ chainSlug: 'walmart', priceCents: 549 }],
    }

    const unknownSizeSpice: ProductNutritionSource = {
      id: 'p-mystery',
      name: 'Artisan Seasoning Paste',
      brand: 'Local',
      status: 'active',
      servingSizeText: '1 tbsp',
      servingWeightGrams: 15,
      servingsPerContainer: null,
      packageWeightGrams: null, // Unknown package size!
      calories: 30,
      proteinG: 1,
      carbsG: 3,
      fatG: 1,
      listings: [{ chainSlug: 'walmart', priceCents: 549 }],
    }

    const quarantinedProduct: ProductNutritionSource = {
      id: 'p-quarantined',
      name: 'Legacy Homemade Tuna',
      brand: 'HOMEMADE',
      status: 'quarantined',
      servingSizeText: '1 serving',
      servingWeightGrams: 100,
      calories: 999,
      proteinG: 99,
      carbsG: 0,
      fatG: 0,
    }

    const productsById = new Map<string, ProductNutritionSource>([
      [activeMayo.id, activeMayo],
      [unknownSizeSpice.id, unknownSizeSpice],
      [quarantinedProduct.id, quarantinedProduct],
    ])

    const slots: RecipeIngredientSlot[] = [
      {
        id: 'ing-1',
        canonicalName: 'Mayonnaise',
        canonicalKey: 'mayonnaise',
        quantity: 1,
        unit: 'tbsp',
        grams: 15,
        fallbackCalories: 100,
      },
      {
        id: 'ing-2',
        canonicalName: 'Artisan Seasoning Paste',
        canonicalKey: 'artisan_seasoning_paste',
        quantity: 1,
        unit: 'tbsp',
        grams: 15,
        fallbackCalories: 30,
      },
      {
        id: 'ing-3',
        canonicalName: 'Tuna',
        canonicalKey: 'tuna',
        quantity: 1,
        unit: 'can',
        grams: 142,
        defaultProductId: quarantinedProduct.id, // Quarantined -> must be skipped -> falls back!
        fallbackCalories: 120,
        fallbackProteinG: 26,
      },
    ]

    const resolved = resolveRecipeIngredientsForHousehold({
      recipeScope: 'household',
      ingredients: slots,
      productsById,
      bindings: [
        { recipeIngredientId: 'ing-1', productId: activeMayo.id },
        { recipeIngredientId: 'ing-2', productId: unknownSizeSpice.id },
      ],
    })

    // Mayo: $5.49 / 30 servings = ~18 cents (NOT 549 cents!)
    expect(resolved[0]!.amortizedCents).toBe(18)
    expect(resolved[0]!.resolutionTier).toBe('explicit_binding')

    // Unknown package size: MUST be null (never 549 cents or NaN!)
    expect(resolved[1]!.amortizedCents).toBeNull()
    expect(resolved[1]!.amortizationMethod).toBe('unknown')

    // Quarantined product MUST be skipped and fall back to canonical fallback macros
    expect(resolved[2]!.resolutionTier).toBe('fallback')
    expect(resolved[2]!.productId).toBeNull()
    expect(resolved[2]!.macros.calories).toBe(120)

    const econ = computeRecipeEconomics({ servings: 1, resolvedIngredients: resolved })
    expect(econ.estimatedLocalCostPerServingCents).toBe(18)
    expect(econ.costCoverage.pricedCount).toBe(1)
    expect(econ.costCoverage.totalNonStapleCount).toBe(3)
    expect(econ.costCoverage.isPartial).toBe(true)

    // If ONLY unknown-size item is present, estimatedLocalCostPerServingCents MUST be null
    const unknownOnly = computeRecipeEconomics({ servings: 1, resolvedIngredients: [resolved[1]!] })
    expect(unknownOnly.estimatedLocalCostPerServingCents).toBeNull()
    expect(formatCents(unknownOnly.estimatedLocalCostPerServingCents)).toBe('—')
  })

  test('formatCents guards NaN / Infinity / null and servings.ts scales sugarG, saturatedFatG, cholesterolMg', () => {
    expect(formatCents(Number.NaN)).toBe('—')
    expect(formatCents(Number.POSITIVE_INFINITY)).toBe('—')
    expect(formatCents(null)).toBe('—')
    expect(formatCents(undefined)).toBe('—')
    expect(formatCents(549)).toBe('$5.49')

    const scaled = multiplyServingMacros(
      {
        calories: 140,
        proteinG: 12,
        carbsG: 1,
        fatG: 10,
        fiberG: 0,
        sugarG: 1.5,
        addedSugarG: 0,
        saturatedFatG: 3.2,
        sodiumMg: 140,
        cholesterolMg: 372,
        grams: 100,
      },
      1.5,
    )
    expect(scaled.sugarG).toBe(2.3)
    expect(scaled.saturatedFatG).toBe(4.8)
    expect(scaled.cholesterolMg).toBe(558)

    const rescaled = rescaleMacrosForServings(scaled, 1.5, 3)
    expect(rescaled.sugarG).toBe(4.6)
    expect(rescaled.cholesterolMg).toBe(1116)
  })
})
