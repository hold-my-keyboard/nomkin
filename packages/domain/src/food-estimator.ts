/**
 * Deterministic USDA-grounded nutrition estimator for casual / approximate food descriptions.
 * Ensures everyday meals, sides, sauces, packets, and whole foods ALWAYS resolve to sensible
 * realistic calories & macros instead of 0 kcal when exact brand SKUs aren't specified.
 */

export interface EstimatedFoodMacros {
  name: string
  grams: number
  servingSizeText: string
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG: number
  addedSugarG: number
  saturatedFatG: number
  sodiumMg: number
  note: string
}

interface NutritionProfilePer100g {
  pattern: RegExp
  label: string
  /** Typical single serving weight in grams when quantity unit is generic ("serving", "packet", etc.) */
  defaultServingGrams: number
  defaultServingText: string
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG?: number
  addedSugarG?: number
  saturatedFatG?: number
  sodiumMg?: number
  /** Typical unit-specific gram weights */
  cupGrams?: number
  tbspGrams?: number
  pieceGrams?: number
}

const NATURAL_ZERO_CAL_RE =
  /^(?:plain\s+|sparkling\s+|mineral\s+|tap\s+|filtered\s+|ice\s+|hot\s+|iced\s+)?(?:water|black\s+coffee|coffee|unsweetened\s+tea|green\s+tea|black\s+tea|herbal\s+tea|iced\s+tea|diet\s+\w+|zero\s+sugar\s+\w+|salt|sea\s+salt|black\s+pepper|peppercorns?|vinegar|apple\s+cider\s+vinegar|mustard\s+seed|dried\s+(?:oregano|basil|thyme|rosemary|parsley|cilantro|dill)|garlic\s+powder|onion\s+powder|paprika|cumin|cinnamon|chili\s+flakes|red\s+pepper\s+flakes)$/i

export function isNaturallyZeroCalorieFood(name: string): boolean {
  const clean = name.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!clean) return false
  if (NATURAL_ZERO_CAL_RE.test(clean)) return true
  if (/\b(?:water|seltzer|la\s+croix|bubly)\b/.test(clean) && !/\b(?:coconut|vitamin|sugar|tonic)\b/.test(clean)) {
    return true
  }
  if (/\b(?:diet|zero\s+sugar|sugar[- ]free)\b/.test(clean) && /\b(?:soda|cola|coke|pepsi|sprite|dr\.?\s*pepper|tea|lemonade)\b/.test(clean)) {
    return true
  }
  return false
}

const PROFILES: readonly NutritionProfilePer100g[] = [
  // Condiments & Sauces
  {
    pattern: /\b(?:bbq|barbecue|barbeque)\b.*\bsauce\b|\b(?:bbq|barbecue)\b/i,
    label: 'Barbecue sauce',
    defaultServingGrams: 34,
    defaultServingText: '2 tbsp (34g)',
    calories: 172,
    proteinG: 0.8,
    carbsG: 41,
    fatG: 0.4,
    fiberG: 0.9,
    sugarG: 33,
    addedSugarG: 30,
    sodiumMg: 1020,
    cupGrams: 272,
    tbspGrams: 17,
  },
  {
    pattern: /\b(?:light|reduced[- ]fat)\s+(?:mayo|mayonnaise)\b/i,
    label: 'Light mayonnaise',
    defaultServingGrams: 15,
    defaultServingText: '1 tbsp (15g)',
    calories: 240,
    proteinG: 0.5,
    carbsG: 7,
    fatG: 23,
    fiberG: 0,
    saturatedFatG: 3.5,
    sodiumMg: 710,
    tbspGrams: 15,
  },
  {
    pattern: /\b(?:mayo|mayonnaise|aioli)\b/i,
    label: 'Mayonnaise',
    defaultServingGrams: 14,
    defaultServingText: '1 tbsp (14g)',
    calories: 680,
    proteinG: 1,
    carbsG: 0.6,
    fatG: 75,
    fiberG: 0,
    saturatedFatG: 11.7,
    sodiumMg: 635,
    tbspGrams: 14,
  },
  {
    pattern: /\b(?:ranch|caesar|blue\s+cheese|thousand\s+island|honey\s+mustard|chipotle\s+sauce|chick-?fil-?a\s+sauce)\b/i,
    label: 'Creamy dressing / sauce',
    defaultServingGrams: 30,
    defaultServingText: '2 tbsp (30g)',
    calories: 430,
    proteinG: 1.5,
    carbsG: 8,
    fatG: 44,
    fiberG: 0,
    sugarG: 5,
    addedSugarG: 4,
    saturatedFatG: 7,
    sodiumMg: 820,
    tbspGrams: 15,
  },
  {
    pattern: /\b(?:teriyaki|hoisin|sweet\s+chili|honey\s+garlic)\b/i,
    label: 'Glaze / sweet sauce',
    defaultServingGrams: 18,
    defaultServingText: '1 tbsp (18g)',
    calories: 150,
    proteinG: 3,
    carbsG: 33,
    fatG: 0.2,
    fiberG: 0.2,
    sugarG: 25,
    addedSugarG: 24,
    sodiumMg: 2100,
    tbspGrams: 18,
  },
  {
    pattern: /\b(?:ketchup|catsup)\b/i,
    label: 'Ketchup',
    defaultServingGrams: 17,
    defaultServingText: '1 tbsp (17g)',
    calories: 101,
    proteinG: 1.3,
    carbsG: 27.4,
    fatG: 0.1,
    fiberG: 0.3,
    sugarG: 21.3,
    addedSugarG: 18,
    sodiumMg: 907,
    tbspGrams: 17,
  },
  {
    pattern: /\b(?:salsa|pico\s+de\s+gallo|marinara|tomato\s+sauce|enchilada\s+sauce)\b/i,
    label: 'Tomato sauce / salsa',
    defaultServingGrams: 60,
    defaultServingText: '1/4 cup (60g)',
    calories: 45,
    proteinG: 1.5,
    carbsG: 9.5,
    fatG: 0.5,
    fiberG: 1.8,
    sugarG: 5,
    sodiumMg: 480,
    cupGrams: 245,
    tbspGrams: 16,
  },
  {
    pattern: /\b(?:soy\s+sauce|tamari|hot\s+sauce|buffalo|sriracha|mustard)\b/i,
    label: 'Savory condiment',
    defaultServingGrams: 15,
    defaultServingText: '1 tbsp (15g)',
    calories: 55,
    proteinG: 4,
    carbsG: 6,
    fatG: 1,
    fiberG: 0.5,
    sodiumMg: 3200,
    tbspGrams: 15,
  },
  {
    pattern: /\b(?:olive\s+oil|avocado\s+oil|vegetable\s+oil|canola\s+oil|sesame\s+oil|coconut\s+oil|cooking\s+oil)\b/i,
    label: 'Cooking oil',
    defaultServingGrams: 14,
    defaultServingText: '1 tbsp (14g)',
    calories: 884,
    proteinG: 0,
    carbsG: 0,
    fatG: 100,
    fiberG: 0,
    saturatedFatG: 14,
    sodiumMg: 0,
    tbspGrams: 13.5,
  },
  {
    pattern: /\bbutter\b|\bmargarine\b|\bghee\b/i,
    label: 'Butter',
    defaultServingGrams: 14,
    defaultServingText: '1 tbsp (14g)',
    calories: 717,
    proteinG: 0.9,
    carbsG: 0.1,
    fatG: 81,
    fiberG: 0,
    saturatedFatG: 51,
    sodiumMg: 643,
    tbspGrams: 14.2,
  },
  {
    pattern: /\bgravy\b/i,
    label: 'Gravy',
    defaultServingGrams: 60,
    defaultServingText: '1/4 cup (60g)',
    calories: 80,
    proteinG: 2.2,
    carbsG: 7.5,
    fatG: 4.5,
    fiberG: 0.2,
    saturatedFatG: 1.5,
    sodiumMg: 540,
    cupGrams: 240,
    tbspGrams: 15,
  },

  // Rice, Cheesy Rice Packets, Grains & Starches
  {
    pattern: /\b(?:cheesy|cheese|cheddar|broccoli\s+cheddar|parmesan|alfredo)\s+(?:rice|risotto)\b|\bknorr\b.*\brice\b|\brice[- ]a[- ]roni\b/i,
    label: 'Cheesy rice side (prepared)',
    defaultServingGrams: 155,
    defaultServingText: '3/4 cup prepared (155g)',
    calories: 168,
    proteinG: 4.4,
    carbsG: 29,
    fatG: 3.8,
    fiberG: 0.8,
    sugarG: 1.8,
    saturatedFatG: 1.8,
    sodiumMg: 460,
    cupGrams: 195,
    pieceGrams: 230,
  },
  {
    pattern: /\b(?:fried\s+rice|spanish\s+rice|cilantro\s+lime\s+rice|dirty\s+rice|pilaf|risotto)\b/i,
    label: 'Seasoned / fried rice (cooked)',
    defaultServingGrams: 160,
    defaultServingText: '1 cup cooked (160g)',
    calories: 165,
    proteinG: 3.8,
    carbsG: 27,
    fatG: 4.5,
    fiberG: 1.1,
    saturatedFatG: 1,
    sodiumMg: 360,
    cupGrams: 165,
  },
  {
    pattern: /\b(?:brown\s+rice|quinoa|farro|couscous)\b/i,
    label: 'Cooked whole grain / rice',
    defaultServingGrams: 158,
    defaultServingText: '1 cup cooked (158g)',
    calories: 123,
    proteinG: 3.4,
    carbsG: 23.5,
    fatG: 1.4,
    fiberG: 2.2,
    sodiumMg: 6,
    cupGrams: 185,
  },
  {
    pattern: /\b(?:white\s+rice|jasmine\s+rice|basmati\s+rice|rice)\b/i,
    label: 'Cooked white rice',
    defaultServingGrams: 158,
    defaultServingText: '1 cup cooked (158g)',
    calories: 130,
    proteinG: 2.7,
    carbsG: 28.2,
    fatG: 0.3,
    fiberG: 0.4,
    sodiumMg: 1,
    cupGrams: 158,
  },
  {
    pattern: /\b(?:mac\s*(?:and|&|n)\s*cheese|macaroni\s+and\s+cheese)\b/i,
    label: 'Mac & cheese',
    defaultServingGrams: 200,
    defaultServingText: '1 cup (200g)',
    calories: 190,
    proteinG: 7.5,
    carbsG: 22,
    fatG: 8,
    fiberG: 1.2,
    saturatedFatG: 4.2,
    sodiumMg: 420,
    cupGrams: 200,
  },
  {
    pattern: /\b(?:pasta|spaghetti|penne|fettuccine|noodles|macaroni|ramen)\b/i,
    label: 'Cooked pasta / noodles',
    defaultServingGrams: 140,
    defaultServingText: '1 cup cooked (140g)',
    calories: 157,
    proteinG: 5.8,
    carbsG: 30.9,
    fatG: 0.9,
    fiberG: 1.8,
    sodiumMg: 6,
    cupGrams: 140,
  },
  {
    pattern: /\b(?:mashed\s+potato|potatoes|french\s+fries|tater\s+tots|hash\s*browns)\b/i,
    label: 'Prepared potatoes',
    defaultServingGrams: 150,
    defaultServingText: '1 serving (150g)',
    calories: 125,
    proteinG: 2.2,
    carbsG: 20,
    fatG: 4.2,
    fiberG: 2,
    sodiumMg: 260,
    cupGrams: 210,
  },
  {
    pattern: /\bsweet\s+potato\b/i,
    label: 'Sweet potato',
    defaultServingGrams: 130,
    defaultServingText: '1 medium (130g)',
    calories: 90,
    proteinG: 2,
    carbsG: 20.7,
    fatG: 0.2,
    fiberG: 3.3,
    sugarG: 6.5,
    sodiumMg: 36,
    cupGrams: 200,
    pieceGrams: 130,
  },
  {
    pattern: /\boatmeal\b|\boats\b/i,
    label: 'Oatmeal',
    defaultServingGrams: 40,
    defaultServingText: '1/2 cup dry (40g)',
    calories: 379,
    proteinG: 13.2,
    carbsG: 67.7,
    fatG: 6.5,
    fiberG: 10.1,
    sodiumMg: 6,
    cupGrams: 81,
  },
  {
    pattern: /\btortilla\b|\bwrap\b/i,
    label: 'Flour tortilla',
    defaultServingGrams: 45,
    defaultServingText: '1 tortilla (45g)',
    calories: 295,
    proteinG: 8,
    carbsG: 49,
    fatG: 7.5,
    fiberG: 3,
    sodiumMg: 590,
    pieceGrams: 45,
  },
  {
    pattern: /\b(?:bread|toast|bagel|english\s+muffin|bun|roll|croissant)\b/i,
    label: 'Bread / bun',
    defaultServingGrams: 38,
    defaultServingText: '1 slice / roll (38g)',
    calories: 266,
    proteinG: 9,
    carbsG: 49,
    fatG: 3.4,
    fiberG: 3.2,
    sugarG: 5,
    sodiumMg: 480,
    pieceGrams: 38,
  },

  // Proteins (Meats, Poultry, Fish, Eggs, Tofu)
  {
    pattern: /\bchicken\s+(?:thigh|drumstick|wing|dark\s+meat)\b/i,
    label: 'Cooked chicken dark meat',
    defaultServingGrams: 113,
    defaultServingText: '4 oz cooked (113g)',
    calories: 209,
    proteinG: 26,
    carbsG: 0,
    fatG: 10.9,
    fiberG: 0,
    saturatedFatG: 3,
    sodiumMg: 84,
    cupGrams: 140,
    pieceGrams: 100,
  },
  {
    pattern: /\bchicken\b/i,
    label: 'Cooked skinless chicken breast',
    defaultServingGrams: 113,
    defaultServingText: '4 oz cooked (113g)',
    calories: 165,
    proteinG: 31,
    carbsG: 0,
    fatG: 3.6,
    fiberG: 0,
    saturatedFatG: 1,
    sodiumMg: 74,
    cupGrams: 140,
    pieceGrams: 150,
  },
  {
    pattern: /\b(?:ground\s+turkey|turkey\s+breast|deli\s+turkey|turkey)\b/i,
    label: 'Cooked turkey',
    defaultServingGrams: 113,
    defaultServingText: '4 oz (113g)',
    calories: 157,
    proteinG: 29,
    carbsG: 0.4,
    fatG: 3.5,
    fiberG: 0,
    saturatedFatG: 1,
    sodiumMg: 260,
    cupGrams: 140,
    pieceGrams: 28,
  },
  {
    pattern: /\b(?:steak|sirloin|ribeye|filet|ground\s+beef|beef|brisket|roast\s+beef)\b/i,
    label: 'Cooked beef',
    defaultServingGrams: 113,
    defaultServingText: '4 oz cooked (113g)',
    calories: 245,
    proteinG: 26,
    carbsG: 0,
    fatG: 15,
    fiberG: 0,
    saturatedFatG: 6,
    sodiumMg: 72,
    cupGrams: 140,
  },
  {
    pattern: /\bbacon\b/i,
    label: 'Cooked bacon',
    defaultServingGrams: 16,
    defaultServingText: '2 slices cooked (16g)',
    calories: 541,
    proteinG: 37,
    carbsG: 1.4,
    fatG: 41.8,
    fiberG: 0,
    saturatedFatG: 13.7,
    sodiumMg: 1717,
    pieceGrams: 8,
  },
  {
    pattern: /\b(?:pork|ham|sausage|pulled\s+pork|carnitas)\b/i,
    label: 'Cooked pork / ham',
    defaultServingGrams: 113,
    defaultServingText: '4 oz (113g)',
    calories: 215,
    proteinG: 25,
    carbsG: 1,
    fatG: 12,
    fiberG: 0,
    saturatedFatG: 4.2,
    sodiumMg: 480,
    cupGrams: 145,
  },
  {
    pattern: /\bsalmon\b/i,
    label: 'Cooked salmon',
    defaultServingGrams: 113,
    defaultServingText: '4 oz cooked (113g)',
    calories: 206,
    proteinG: 22.1,
    carbsG: 0,
    fatG: 12.4,
    fiberG: 0,
    saturatedFatG: 2.5,
    sodiumMg: 59,
  },
  {
    pattern: /\b(?:tuna|shrimp|cod|tilapia|halibut|mahi|fish|crab)\b/i,
    label: 'Lean seafood',
    defaultServingGrams: 113,
    defaultServingText: '4 oz cooked (113g)',
    calories: 118,
    proteinG: 25,
    carbsG: 0.2,
    fatG: 1.4,
    fiberG: 0,
    sodiumMg: 180,
    pieceGrams: 142,
  },
  {
    pattern: /\begg\s+whites?\b/i,
    label: 'Egg whites',
    defaultServingGrams: 46,
    defaultServingText: '1 serving (46g)',
    calories: 52,
    proteinG: 10.9,
    carbsG: 0.7,
    fatG: 0.2,
    fiberG: 0,
    sodiumMg: 166,
    cupGrams: 243,
    tbspGrams: 15,
    pieceGrams: 33,
  },
  {
    pattern: /\beggs?\b/i,
    label: 'Whole egg',
    defaultServingGrams: 50,
    defaultServingText: '1 large egg (50g)',
    calories: 143,
    proteinG: 12.6,
    carbsG: 0.7,
    fatG: 9.5,
    fiberG: 0,
    saturatedFatG: 3.1,
    sodiumMg: 142,
    pieceGrams: 50,
    cupGrams: 243,
  },
  {
    pattern: /\btofu\b|\btempeh\b/i,
    label: 'Tofu / tempeh',
    defaultServingGrams: 100,
    defaultServingText: '1 serving (100g)',
    calories: 144,
    proteinG: 15.8,
    carbsG: 3.5,
    fatG: 8.7,
    fiberG: 1.2,
    sodiumMg: 14,
    cupGrams: 160,
  },

  // Cheese & Dairy
  {
    pattern: /\b(?:cottage\s+cheese)\b/i,
    label: 'Cottage cheese',
    defaultServingGrams: 113,
    defaultServingText: '1/2 cup (113g)',
    calories: 98,
    proteinG: 11.1,
    carbsG: 3.4,
    fatG: 4.3,
    fiberG: 0,
    saturatedFatG: 1.7,
    sodiumMg: 364,
    cupGrams: 226,
  },
  {
    pattern: /\b(?:cream\s+cheese)\b/i,
    label: 'Cream cheese',
    defaultServingGrams: 28,
    defaultServingText: '2 tbsp (28g)',
    calories: 342,
    proteinG: 5.9,
    carbsG: 4.1,
    fatG: 34.2,
    fiberG: 0,
    saturatedFatG: 19.3,
    sodiumMg: 321,
    tbspGrams: 14.5,
  },
  {
    pattern: /\b(?:greek\s+yogurt)\b/i,
    label: 'Greek yogurt',
    defaultServingGrams: 170,
    defaultServingText: '1 container / 3/4 cup (170g)',
    calories: 73,
    proteinG: 10,
    carbsG: 3.9,
    fatG: 1.9,
    fiberG: 0,
    sugarG: 3.6,
    sodiumMg: 36,
    cupGrams: 227,
  },
  {
    pattern: /\byogurt\b/i,
    label: 'Yogurt',
    defaultServingGrams: 150,
    defaultServingText: '1 cup (150g)',
    calories: 85,
    proteinG: 5,
    carbsG: 12,
    fatG: 2,
    fiberG: 0,
    sugarG: 10,
    sodiumMg: 60,
    cupGrams: 227,
  },
  {
    pattern: /\b(?:cheddar|mozzarella|parmesan|monterey\s+jack|colby|swiss|provolone|gouda|feta|cheese)\b/i,
    label: 'Shredded / sliced cheese',
    defaultServingGrams: 28,
    defaultServingText: '1 oz / 1/4 cup (28g)',
    calories: 402,
    proteinG: 24.9,
    carbsG: 1.3,
    fatG: 33.1,
    fiberG: 0,
    saturatedFatG: 21,
    sodiumMg: 621,
    cupGrams: 113,
    tbspGrams: 7,
    pieceGrams: 28,
  },
  {
    pattern: /\b(?:milk|almond\s+milk|oat\s+milk|soy\s+milk|half\s+and\s+half|creamer)\b/i,
    label: 'Milk / creamer',
    defaultServingGrams: 240,
    defaultServingText: '1 cup (240ml)',
    calories: 52,
    proteinG: 3.4,
    carbsG: 5,
    fatG: 2,
    fiberG: 0,
    sugarG: 4.8,
    sodiumMg: 44,
    cupGrams: 244,
    tbspGrams: 15,
  },

  // Vegetables & Legumes
  {
    pattern: /\b(?:broccoli|cauliflower|brussels\s+sprouts|cabbage|asparagus|green\s+beans|zucchini|bell\s+pepper|spinach|kale|lettuce|arugula|cucumber|celery)\b/i,
    label: 'Non-starchy vegetable (cooked/fresh)',
    defaultServingGrams: 156,
    defaultServingText: '1 cup cooked (156g)',
    calories: 35,
    proteinG: 2.4,
    carbsG: 7.2,
    fatG: 0.4,
    fiberG: 3.3,
    sugarG: 1.4,
    sodiumMg: 41,
    cupGrams: 156,
  },
  {
    pattern: /\b(?:carrot|carrots|onion|tomato|mushrooms|mixed\s+veggies|vegetables)\b/i,
    label: 'Vegetables',
    defaultServingGrams: 130,
    defaultServingText: '1 cup (130g)',
    calories: 42,
    proteinG: 1.4,
    carbsG: 9.2,
    fatG: 0.3,
    fiberG: 2.6,
    sugarG: 4.4,
    sodiumMg: 48,
    cupGrams: 135,
  },
  {
    pattern: /\b(?:corn|peas)\b/i,
    label: 'Corn / sweet peas',
    defaultServingGrams: 154,
    defaultServingText: '1 cup (154g)',
    calories: 96,
    proteinG: 3.4,
    carbsG: 21,
    fatG: 1.2,
    fiberG: 2.8,
    sugarG: 4.5,
    sodiumMg: 15,
    cupGrams: 154,
  },
  {
    pattern: /\b(?:beans|black\s+beans|kidney\s+beans|pinto\s+beans|chickpeas|garbanzo|lentils|edamame)\b/i,
    label: 'Cooked beans / legumes',
    defaultServingGrams: 130,
    defaultServingText: '3/4 cup cooked (130g)',
    calories: 132,
    proteinG: 8.9,
    carbsG: 23.7,
    fatG: 0.5,
    fiberG: 8.7,
    sodiumMg: 120,
    cupGrams: 172,
  },
  {
    pattern: /\bavocado\b|\bguacamole\b/i,
    label: 'Avocado',
    defaultServingGrams: 75,
    defaultServingText: '1/2 avocado (75g)',
    calories: 160,
    proteinG: 2,
    carbsG: 8.5,
    fatG: 14.7,
    fiberG: 6.7,
    saturatedFatG: 2.1,
    sodiumMg: 7,
    cupGrams: 150,
    tbspGrams: 15,
    pieceGrams: 150,
  },

  // Fruit
  {
    pattern: /\b(?:banana|apple|orange|mango|pear|peach|berries|strawberry|strawberries|blueberry|blueberries|pineapple|grapes|fruit)\b/i,
    label: 'Fresh fruit',
    defaultServingGrams: 140,
    defaultServingText: '1 medium serving (140g)',
    calories: 62,
    proteinG: 0.8,
    carbsG: 15.4,
    fatG: 0.3,
    fiberG: 2.8,
    sugarG: 11.4,
    sodiumMg: 1,
    cupGrams: 145,
    pieceGrams: 130,
  },

  // Nuts, Seeds, Peanut Butter & Snacks
  {
    pattern: /\b(?:peanut\s+butter|almond\s+butter|cashew\s+butter|nutella)\b/i,
    label: 'Nut butter',
    defaultServingGrams: 32,
    defaultServingText: '2 tbsp (32g)',
    calories: 588,
    proteinG: 25,
    carbsG: 20,
    fatG: 50,
    fiberG: 6,
    sugarG: 9,
    addedSugarG: 3,
    saturatedFatG: 10,
    sodiumMg: 420,
    tbspGrams: 16,
  },
  {
    pattern: /\b(?:almonds|walnuts|peanuts|cashews|pecans|pistachios|mixed\s+nuts|trail\s+mix|seeds)\b/i,
    label: 'Nuts / seeds',
    defaultServingGrams: 28,
    defaultServingText: '1 oz (28g)',
    calories: 585,
    proteinG: 20,
    carbsG: 21,
    fatG: 50,
    fiberG: 8,
    saturatedFatG: 6,
    sodiumMg: 90,
    cupGrams: 140,
    tbspGrams: 9,
  },
  {
    pattern: /\b(?:protein\s+powder|whey|casein|protein\s+shake|fairlife)\b/i,
    label: 'Protein powder / shake',
    defaultServingGrams: 32,
    defaultServingText: '1 scoop / serving (32g)',
    calories: 380,
    proteinG: 75,
    carbsG: 10,
    fatG: 4,
    fiberG: 1,
    sugarG: 3,
    sodiumMg: 280,
    pieceGrams: 32,
  },
  {
    pattern: /\b(?:chips|crackers|pretzels|popcorn|granola)\b/i,
    label: 'Crunchy snack',
    defaultServingGrams: 28,
    defaultServingText: '1 oz / snack bag (28g)',
    calories: 495,
    proteinG: 6.5,
    carbsG: 58,
    fatG: 26,
    fiberG: 4,
    sodiumMg: 520,
    cupGrams: 30,
  },
  {
    pattern: /\b(?:honey|maple\s+syrup|jam|jelly|sugar|agave)\b/i,
    label: 'Sweetener / syrup',
    defaultServingGrams: 21,
    defaultServingText: '1 tbsp (21g)',
    calories: 304,
    proteinG: 0.3,
    carbsG: 82.4,
    fatG: 0,
    fiberG: 0.2,
    sugarG: 82,
    addedSugarG: 82,
    sodiumMg: 4,
    tbspGrams: 21,
  },
  {
    pattern: /\b(?:bowl|casserole|stew|soup|chili|curry|stir[- ]?fry|burrito|taco|sandwich|wrap|salad)\b/i,
    label: 'Prepared dish',
    defaultServingGrams: 280,
    defaultServingText: '1 bowl / serving (280g)',
    calories: 145,
    proteinG: 10,
    carbsG: 14,
    fatG: 5.5,
    fiberG: 2.2,
    sodiumMg: 420,
    cupGrams: 240,
    pieceGrams: 220,
  },
]

const GENERIC_FALLBACK_PROFILE: NutritionProfilePer100g = {
  pattern: /.*/,
  label: 'Everyday food estimate',
  defaultServingGrams: 120,
  defaultServingText: '1 serving (120g)',
  calories: 165,
  proteinG: 7,
  carbsG: 19,
  fatG: 6.5,
  fiberG: 2,
  sugarG: 3,
  addedSugarG: 1,
  saturatedFatG: 1.8,
  sodiumMg: 290,
  cupGrams: 160,
  tbspGrams: 15,
  pieceGrams: 120,
}

function round1(n: number): number {
  return Math.round(n * 10) / 10
}

function resolveEstimatedGrams(
  profile: NutritionProfilePer100g,
  quantity: number,
  unit: string | null | undefined,
  explicitGrams: number | null | undefined,
): { grams: number; servingSizeText: string } {
  const safeQty = Number.isFinite(quantity) && quantity > 0 ? quantity : 1
  if (typeof explicitGrams === 'number' && Number.isFinite(explicitGrams) && explicitGrams > 0) {
    return {
      grams: round1(explicitGrams),
      servingSizeText: `${Math.round(explicitGrams)}g (${safeQty} ${unit?.trim() || 'serving'})`,
    }
  }

  const u = (unit ?? 'serving').trim().toLowerCase()
  let grams = profile.defaultServingGrams * safeQty

  if (u === 'g' || u === 'gram' || u === 'grams') {
    grams = safeQty
  } else if (u === 'kg') {
    grams = safeQty * 1000
  } else if (u === 'oz' || u === 'ounce' || u === 'ounces' || u === 'fl oz') {
    grams = safeQty * 28.3495
  } else if (u === 'lb' || u === 'lbs' || u === 'pound' || u === 'pounds') {
    grams = safeQty * 453.592
  } else if (u === 'ml') {
    grams = safeQty
  } else if (u === 'cup' || u === 'cups') {
    grams = safeQty * (profile.cupGrams ?? profile.defaultServingGrams)
  } else if (u === 'tbsp' || u === 'tablespoon' || u === 'tablespoons') {
    grams = safeQty * (profile.tbspGrams ?? 15)
  } else if (u === 'tsp' || u === 'teaspoon' || u === 'teaspoons') {
    grams = safeQty * ((profile.tbspGrams ?? 15) / 3)
  } else if (
    u === 'piece' ||
    u === 'pieces' ||
    u === 'slice' ||
    u === 'slices' ||
    u === 'packet' ||
    u === 'pouch' ||
    u === 'scoop' ||
    u === 'can' ||
    u === 'bottle'
  ) {
    grams = safeQty * (profile.pieceGrams ?? profile.defaultServingGrams)
  } else {
    grams = safeQty * profile.defaultServingGrams
  }

  const roundedGrams = Math.max(1, round1(grams))
  return {
    grams: roundedGrams,
    servingSizeText: `${safeQty} ${u || 'serving'} (~${Math.round(roundedGrams)}g)`,
  }
}

export function estimateFoodMacros(input: {
  name: string
  quantity?: number
  unit?: string | null
  grams?: number | null
}): EstimatedFoodMacros {
  const cleanName = input.name.trim() || 'Food item'
  const qty = typeof input.quantity === 'number' && Number.isFinite(input.quantity) && input.quantity > 0 ? input.quantity : 1

  if (isNaturallyZeroCalorieFood(cleanName)) {
    const g =
      typeof input.grams === 'number' && Number.isFinite(input.grams) && input.grams > 0
        ? round1(input.grams)
        : 240
    return {
      name: cleanName,
      grams: g,
      servingSizeText: `${qty} ${input.unit?.trim() || 'serving'}`,
      calories: 0,
      proteinG: 0,
      carbsG: 0,
      fatG: 0,
      fiberG: 0,
      sugarG: 0,
      addedSugarG: 0,
      saturatedFatG: 0,
      sodiumMg: 0,
      note: 'Zero-calorie beverage / seasoning estimate',
    }
  }

  const profile = PROFILES.find((p) => p.pattern.test(cleanName)) ?? GENERIC_FALLBACK_PROFILE
  const { grams, servingSizeText } = resolveEstimatedGrams(profile, qty, input.unit, input.grams)
  const factor = grams / 100

  return {
    name: cleanName,
    grams,
    servingSizeText,
    calories: Math.max(1, Math.round(profile.calories * factor)),
    proteinG: round1(profile.proteinG * factor),
    carbsG: round1(profile.carbsG * factor),
    fatG: round1(profile.fatG * factor),
    fiberG: round1(profile.fiberG * factor),
    sugarG: round1((profile.sugarG ?? 0) * factor),
    addedSugarG: round1((profile.addedSugarG ?? 0) * factor),
    saturatedFatG: round1((profile.saturatedFatG ?? 0) * factor),
    sodiumMg: Math.round((profile.sodiumMg ?? 0) * factor),
    note: `Estimated from ${profile.label} (${servingSizeText})`,
  }
}
