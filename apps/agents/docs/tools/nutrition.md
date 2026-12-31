# Nutrition, Logging, Meal Planning & Clinical RAG Tools

## Tool: get_day_food_logs

Inspect all food & meal entries already logged for a household member on `logDate` (`YYYY-MM-DD`, defaults to {{todayDate}}), including exact clock times (`10:05 AM`), calories, macros, ingredients, and clickable app links (`/log?date=YYYY-MM-DD&focus=<id>`). ALWAYS check this (or respect `possibleDuplicate` responses) before logging when a user mentions something they ate earlier today so you never create accidental duplicates!

## Tool: update_food_log

Update an existing food log entry (`logId`) cleanly without creating a duplicate — supports changing `title`, `eatenTime` (e.g. `"10:00"`, `"1:30 PM"`), `servings`, `calories`, `proteinG`, `carbsG`, `fatG`, `fiberG`, `enrichmentStatus`, and `enrichmentNotes`.

## Tool: log_food

Record a single structured food log entry into Postgres `food_logs` for a household member on a specific `logDate` (`YYYY-MM-DD`, defaults to {{todayDate}}) and `mealSlot` (`breakfast`, `lunch`, `dinner`, `snack`, `drink`). Supports linking an active verified `productId`, specifying `servings` and `grams`, and recording exact calories, protein, carbs, fat, fiber, added sugar, and sodium. For multi-item captures, homemade composed meals, or voice dictation, prefer `log_meal_capture`!

## Tool: log_meal_capture

Unified omnichannel food capture tool for Kitchen Chat and Voice Mode. Accepts natural multi-item meal descriptions (`rawInputText`) including homemade composed meals (grouped into 1 `meal` entry with atomic `food_log_items`), standalone drinks/sides (split into separate `product` entries via `captureGroupId`), restaurant combos (atomic `restaurant_menu` rows), and user-declared calorie/macro locks (`"100 calories each"` as `per_unit`, `"(160 calories)"` as `total`). When `asyncResearch: true` (REQUIRED in Voice Mode!), performs fast `<2s` Stage 0 + local Catalog/Defaults match, persists the capture immediately, queues background Stage B research asynchronously, and returns a concise 1-sentence `immediateConfirmation` to speak aloud without stalling.

## Tool: solidify_meal_log

Transactional multi-entry and component-aware persistence tool for the Background Log Solidifier. Updates primary `food_logs` row `logId` (`captureGroupIndex = 0`) with normalized `food_log_items` (`SUM(items) === parent` for unlocked fields) and idempotently upserts split sibling entries (`captureGroupIndex = 1..N`) without duplicating confirmed siblings or overwriting `userLocksJson`. Supports attaching `officialLabelMacrosJson` notices whenever verified label values differ from locked user values, and enforces active-only atomic Product Cards.

## Tool: decompose_meal_capture

Deterministic Stage 0 pre-processor that extracts structured user-declared numeric constraints (`mode: 'per_unit' | 'total'`) and produces a heuristic multi-entry decomposition preview (separating homemade meal components, standalone drinks/sides, and restaurant combos) before catalog matching.

## Tool: save_meal_items

Persist or update normalized `food_log_items` components on an existing composed `meal` food log without altering split sibling entries. Automatically recomputes the parent log rollup while respecting structured `userLocksJson` locks.

## Tool: solidify_log_item

Finalize an asynchronous **Research & Solidify** job on an existing single-item `food_logs` row by `logId`. Updates the row's active `productId`, normalized `title`, `servings`, `grams`, exact macros, `enrichmentStatus` (`verified` or `needs_confirm`), and concise `enrichmentNotes` documenting the source and portion math. For composed meals or multi-entry captures, use `solidify_meal_log`.

## Tool: medical_rag

Search the curated evidence-based **Clinical Nutrition & Habit Knowledge Base** (`nutrition_knowledge_docs` + peer-reviewed seed corpus covering protein leverage, satiety index, liquid calorie leaks, NOVA ultra-processed metabolic trials, fiber/glycemic/AHA targets, and AAP pediatric nutrition guidelines). Always cite the returned `citation` when making clinical recommendations.

## Tool: pantry_lookup

Inspect the household's Digital Pantry inventory (`pantry_items`) when Digital Pantry is enabled in Family & Kitchen Settings. Supports filtering by `location` (matching built-in or kitchen-configured custom storage location IDs, labels, or kinds such as `fridge`, `freezer`, `pantry`, `counter`, or custom spaces like `Outdoor Fridge`), `query` (item name), and `expiringWithinDays`. Returns matching items ordered soonest-expiry-first with quantities, `percentRemaining`, stocking roles (`anchor`, `flavor_multiplier`, `smart_snack`, `staple`), and `autoRestock` flags.

## Tool: recipe_search

Search Family and Global Official cookbooks (`recipes`) by keyword, `effortLevel` (`quick_15`, `weeknight_30`, `batch_prep`, `weekend`), `equipment` tag, or `maxCalories`. Returns macros per serving, prep/cook times, kid-friendly score, and per-member tweak notes.

## Tool: import_recipe_url

Validate a public recipe URL via SSRF-safe DNS policy, fetch the HTML, parse `schema.org/Recipe` JSON-LD (`title`, `ingredients`, `instructions`, `servings`, `prepTime`, `cookTime`, `nutrition`), and persist it into the household cookbook (`recipes`).

## Tool: save_meal_plan

Persist one or more modular family meal plan entries into `meal_plan_entries` for specific `planDate` (`YYYY-MM-DD`) and `mealSlot` (`breakfast`, `lunch`, `dinner`, `snack`), including optional `servings`, `memberPortionsJson` portion scaling multipliers, plating tweak `notes`, and optional ad-hoc `items[]` (`meal_plan_items`) for quick meals without a formal recipe.

## Tool: get_meal_plan_needs

Compute the aggregated ingredients and items needed for a meal plan week (`weekStart`–`weekEnd`), scaling recipe ingredients by planned `servings` and merging custom `meal_plan_items`. Returns quantities, units, grocery aisles, meal provenance (`For: ...`), week-scoped `"needed"` / `"have_it"` status, and whether each item is already on an active grocery list.

## Tool: add_to_shopping_list

Add explicit manual grocery items OR sync remaining needed items from a meal plan week (`fromMealPlan: true`) into an active or new grocery list (`shopping_lists` / `shopping_list_items`), with idempotent `sourceNeedKey` deduplication and automatic grocery aisle classification.

## Tool: run_decision_judge

Invoke the configured **System-1 Decision AI** lane (TypeSafe Jev `/systemone` or OpenAI Decisions `/decisions`) to run fast, parallel structured `choice`, `score`, or `noul` evaluations—such as judging product match confidence, NOVA classification certainty, or whether a rough mobile food capture should be marked `verified` vs `needs_confirm`. Gracefully returns `{ ok: false, unconfigured: true }` if no Decision provider is configured.
