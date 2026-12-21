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
  {
    id: 't1d-glycemic-targets-carb-counting',
    title: 'Type 1 Diabetes Glycemic Targets, Carb Counting & Safety Boundaries',
    topic: 'diabetes',
    citation: 'ADA Standards of Care in Diabetes (2024–2026); Bergenstal et al. GMI (Diabetes Care 2018)',
    summary: 'Standard adult T1D targets are >70% Time in Range (70–180 mg/dL), <4% below 70 mg/dL, <1% below 54 mg/dL, and %CV <=36%, paired with accurate carbohydrate counting and care-team-guided insulin management.',
    tags: ['diabetes', 'type1', 't1d', 'glycemic', 'carb-counting', 'tir', 'hypoglycemia'],
    bodyMarkdown: `## Core ADA Glycemic Benchmarks (Non-Pregnant Adults, Individualized by Care Team)
- **Time in Range (TIR):** >70% between **70–180 mg/dL** (3.9–10.0 mmol/L).
- **Time Below Range (TBR):** <4% below **70 mg/dL** (Level 1 low) and <1% below **54 mg/dL** (Level 2 urgent low).
- **Time Above Range (TAR):** <25% above **180 mg/dL** and <5% above **250 mg/dL**.
- **Glycemic Variability:** Coefficient of Variation (**%CV <= 36%**) indicates stable day-to-day glucose control.
- **Glucose Management Indicator (GMI):** Estimated A1C = 3.31 + 0.02392 × mean glucose (mg/dL).

## Practical Meal Planning for Type 1 Diabetes
- **Accurate Carbohydrate Counting:** Always state exact **Total Carbs**, **Dietary Fiber**, **Net Carbs**, and **15g Carb Choices** per serving so the person with T1D and caregiver can plan confidently.
- **Fat & Protein Delayed Rise:** Meals high in both fat (>=20g) and protein (>=30g) — like pizza, creamy pasta, or heavy burgers — slow gastric emptying and can cause a delayed glucose rise 3–5 hours later. Flag these clearly.
- **Meal Sequencing & Fiber Buffering:** Pairing carbohydrates with lean protein, healthy fats, and >=6–8g fiber (and eating vegetables/protein before starches) blunts post-meal glucose spikes.
- **Hypoglycemia & Hyperglycemia Safety:**
  - Below 70 mg/dL: ADA 15-15 rule (15g fast-acting carbs, recheck in 15 minutes) per care plan; severe lows require emergency glucagon readiness.
  - Above 250 mg/dL in T1D: check blood/urine ketones and hydrate per care team's sick-day protocol.
- **Strict Non-Dosing Boundary:** Nutrition apps and AI assistants NEVER calculate, recommend, or modify insulin doses. Always defer insulin dosing changes to the endocrinologist or diabetes care team.`,
  },
  {
    id: 'diabetic-differentiated-family-meals',
    title: 'Differentiated Family Meal Planning for Type 1 Diabetes Households',
    topic: 'diabetes',
    citation: 'ADA Nutrition Consensus Report (Evert et al., Diabetes Care); ADCES Caregiver Meal Planning Guide',
    summary: 'Use one shared whole-food protein + vegetable base with effortless side/starch differentiation so the person with T1D gets predictable, lower-glycemic carbs while other family members enjoy their preferred portions.',
    tags: ['diabetes', 'type1', 'differentiated-meals', 'family', 'low-glycemic', 'swaps'],
    bodyMarkdown: `## One Kitchen, Differentiated Plates
- **Anchor on a Shared Zero/Low-Carb Base:** Grilled/roasted proteins (chicken, salmon, lean beef, tofu, eggs) + non-starchy vegetables (broccoli, roasted zucchini, green beans, leafy salads) work for everyone without extra cooking.
- **Separate the Starch for Exact Carb Measurement:** Serve rice, pasta, potatoes, tortillas, and sauces *on the side* rather than mixed into casseroles so the T1D member's carbohydrate grams can be measured accurately (e.g., 1/2 cup cooked brown rice = ~22g carbs, or cauliflower-rice blend = ~6g carbs).
- **High-ROI Diabetic Plate Swaps:**
  - Regular pasta -> Chickpea/lentil pasta (higher fiber/protein) or 50/50 zucchini noodles + measured pasta.
  - White rice -> Half cauliflower rice + half basmati/quinoa, or measured 1/2 cup portion.
  - Flour tortillas -> High-fiber low-carb tortillas or lettuce-wrapped taco bowls.
  - Sweetened glazes/BBQ/teriyaki -> Sugar-free or herb/garlic/citrus marinades (eliminating hidden fast-acting liquid sugars).`,
  },
]
