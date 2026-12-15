# Cookbooks, Recipe Wiki, Hunter & Local Store Tools

## Tool: get_recipe_wiki

Load a full tenant-safe Recipe Wiki view for a single `recipeId` (Global Official, owned Family recipe, or actively shared household recipe). Returns canonical recipe metadata, normalized `recipe_ingredients`, Markdown Wiki + revision number, sibling variants in the same Dish Family, the household's local Product Card bindings (`household_recipe_bindings`), honest amortized local cost per serving (`estimatedLocalCostPerServingCents` + `costCoverage`), `outOfPocketToShopCents`, and live `pantryCoverage`.

## Tool: hunt_recipes

Run Pipeline 3 (AI Recipe Hunter) to search trusted culinary sites, transparently filter out social/video/paywall/listicle junk, extract structured recipes using fast SSRF-safe Layers 1–3 (JSON-LD & Microdata/RDFa — never starving Playwright), verify hero images, enforce household allergen safety, and attach instant Family + Global Cookbook dedup badges. Returns `HuntedRecipePreviewCard[]` ready for the user to review and batch-import.

## Tool: match_recipe_to_stores

Run Pipeline 4 (Local Store Auto-Matcher) for a `recipeId` in the current household. Step 1 executes synchronously in <200ms, resolving non-staple ingredients against in-stock Pantry items, `household_ingredient_defaults`, and active catalog products carried at the household's approved `local_stores` (strictly respecting `lockedByUser = true` unless `force: true` and `status = 'active'` products only). If unmatched ingredients remain and `enqueueBackgroundResearch` is true, Step 2 automatically queues a background `product-researcher` job in `ai_jobs` while immediately returning Step 1 matches, honest amortized cost coverage, `pantryCoverage`, and pre-routed `missingShoppingItems[]`.

## Tool: propose_recipe_promotion

Run a strictly **dry-run** Pipeline 2 Promote-to-Global canonicalization analysis for a household `recipeId`. Strips possessive prefixes (e.g. `"Ryan's ... #1"`) and retail brands while preserving `sourceIngredientId`, retrieves Global Official Cookbook candidates via exact hash + GIN core keys + Meilisearch + `dish_families` taxonomy, enforces the Day-1 Empty Global Guard (`distinct_dish` when Global has 0 matches), flags any `0 kcal` or missing-weight ingredients, and recommends `new_canonical`, `linked_variant`, or `wiki_merge`. NEVER auto-publishes — the user must review and confirm in Promote-to-Global Studio.

## Tool: list_cookbooks

List all Cookbooks readable by the current household across Global Official, Family/Personal Cookbooks, and active Household Shares, including recipe counts, chapters, and current Wiki revision numbers.

## Tool: save_recipe_to_cookbook

Create or save a structured recipe with normalized ingredients, instructions, and optional Wiki Markdown into a household Cookbook (auto-assigning the default Family Cookbook when omitted), computing deterministic ingredient fingerprints and syncing Meilisearch.

## Tool: search_dish_families

Search or browse the hierarchical `dish_families` taxonomy (categories and canonical dish families such as *Sandwiches & Wraps → Tuna Fish Meals*) by keyword, alias, or parent path to classify recipes and explore related variants.
