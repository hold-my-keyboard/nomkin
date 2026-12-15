export interface NutritionKnowledgeSeed {
  id: string
  title: string
  topic: string
  citation: string
  summary: string
  tags: string[]
  bodyMarkdown: string
}

/**
 * Curated evidence-based clinical nutrition & habit research library seeded into Postgres + Meilisearch
 * so Meal Planner and Kitchen Chat ground recommendations in peer-reviewed nutrition science.
 */
export const SEED_NUTRITION_KB: readonly NutritionKnowledgeSeed[] = [
  {
    id: 'protein-leverage-satiety',
    title: 'Protein Leverage & High-Satiety Energy Density',
    topic: 'satiety',
    citation: 'Holt et al. Satiety Index; Morton et al. (Br J Sports Med 2018); Hall et al. (Cell Metabolism 2019)',
    summary: 'Prioritizing 1.6–2.0 g/kg protein and low energy-density whole foods reduces hunger during a calorie deficit.',
    tags: ['protein', 'satiety', 'fat-loss', 'lean-mass'],
    bodyMarkdown: `## Core Mechanism
- Protein delivers the highest satiety per calorie and preserves lean muscle mass during fat loss (1.6–2.2 g/kg lean/target body weight).
- Foods with >=10g protein per 100 kcal (chicken breast, turkey, egg whites, nonfat Greek yogurt, cottage cheese, white fish, lean sirloin) anchor meals so families feel full on fewer calories.
- Boiled/roasted potatoes, oats, berries, legumes, and high-volume vegetables deliver peak satiety per calorie.`,
  },
  {
    id: 'liquid-calories-and-condiment-leaks',
    title: 'Eliminating Silent Liquid & Condiment Calorie Leaks',
    topic: 'calorie-leaks',
    citation: 'DiMeglio & Mattes (Int J Obes); Dietary Guidelines for Americans 2020–2025',
    summary: 'Liquid calories (coffee creamers, sugary drinks) and oils/sauces register poorly on satiety signals and commonly add 250–600 hidden kcal/day.',
    tags: ['creamers', 'sauces', 'junk-calories', 'swaps'],
    bodyMarkdown: `## High-ROI Kitchen Swaps
- Standard coffee creamers (35–50 kcal + 5–7g added sugar per tbsp; most pours are 3–4 tbsp = 150–200 kcal) -> Swap to ultra-filtered milk (Fairlife), zero-sugar dairy/nut creamers, or protein-shake coffee (adds 15g protein while cutting 120+ kcal).
- Oil pouring (1 tbsp = 120 kcal) -> Measure with a spray mister or 1 tsp measure for cooking; use air fryer/sheet-pan roasting.
- Heavy mayo/ranch/BBQ sauces -> Swap to Greek-yogurt herb dips, light mayo, salsa, mustard, pickled jalapeños, and no-sugar-added BBQ.`,
  },
  {
    id: 'ultra-processed-nova-reduction',
    title: 'Ultra-Processed Food (NOVA 4) Reduction & Default Kitchen Design',
    topic: 'habits',
    citation: 'Hall et al., Ultra-Processed Diets Cause Excess Calorie Intake and Weight Gain (Cell Metabolism 2019)',
    summary: 'In controlled metabolic-ward trials, ultra-processed foods drove ~500 extra kcal/day even when matched for presented macros.',
    tags: ['upf', 'nova', 'habits', 'pantry'],
    bodyMarkdown: `## Environmental Design Beats Willpower
- Stock the house with **High-Satiety Anchors** (pre-cooked lean proteins, Greek yogurt, berries, baby carrots, potatoes, bagged salads) at eye level.
- Pre-portion or replace hyper-palatable snacks (chips, pastries, candy) with satisfying smart snacks (air-popped popcorn, jerky/meat sticks, cottage cheese, fruit + PB powder, Quest/protein chips).`,
  },
  {
    id: 'fiber-glycemic-cardiometabolic',
    title: 'Dietary Fiber, Added Sugar & Cardiometabolic Health',
    topic: 'clinical',
    citation: 'AHA Added Sugar Guidelines; Reynolds et al. (The Lancet 2019)',
    summary: 'Targeting 28–38g fiber/day and keeping added sugars under 25–36g/day strongly improves glycemic stability, lipids, and fullness.',
    tags: ['fiber', 'sugar', 'heart-health', 'glycemic'],
    bodyMarkdown: `## Practical Targets
- Fiber: 28g/day (women), 38g/day (men) via beans, lentils, oats, berries, chia/flax, whole grains, and fibrous vegetables.
- Added sugar: <=25g/day (women & children), <=36g/day (men).
- Sodium: <=2300 mg/day baseline (1500 mg if blood-pressure focused).`,
  },
  {
    id: 'pediatric-family-modular-meals',
    title: 'Pediatric Growth-Positive Nutrition & Modular Family Dinners',
    topic: 'family',
    citation: 'AAP Pediatric Nutrition Handbook; Ellyn Satter Division of Responsibility',
    summary: 'Children should never be placed on adult calorie deficits; use one shared family base meal with easy adult/kid plating tweaks.',
    tags: ['kids', 'family', 'modular-meals', 'pediatric'],
    bodyMarkdown: `## One Dinner, Three Goals
- Never display calorie-deficit restrictions to children; prioritize iron, calcium, healthy fats, protein, and repeated no-pressure exposure to vegetables.
- Build modular meals (taco bowls, fajita sheet pans, stir-fry, build-your-own flatbreads/pasta) where adults scale lean protein + veggies and kids add familiar comfort toppings (cheese, tortilla, mild fruit side).`,
  },
]
