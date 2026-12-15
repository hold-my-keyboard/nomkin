# Meal Plan OS — Smart Meal Decomposition, Cookbooks, Wiki & AI Recipe Ecosystem
**Final Battle-Tested Design, Changes & `/teamwork` Build-Out Specification (v2.0 — Post-Shake-Out)**  
**Target Repo:** `/data/projects/recktek/meal-plan` (`@meal-plan/*`, `apps/agents`, `apps/web`, `apps/mobile`)  
**Status:** Design & Documentation Complete — Shaken Out by 2 Independent Adversarial Critics (**27 concrete P0/P1/P2 defects caught & resolved**). Zero application code modified yet; ready for phased `/teamwork` build-out.

---

## 1. Core Architectural Invariants (Non-Negotiable Rules)

1. **Strict 3-Entity Separation (No Blurred Boundaries):**
   - **Product (`products`)** = atomic, real-world purchasable or single commercial item ONLY (`packaged_sku`, `whole_food`, `prepared_retail`, `restaurant_menu`, `supplement`). **AI and APIs MUST NEVER create a `"HOMEMADE"` or `"ASSEMBLED"` Product Card.**
   - **Recipe (`recipes`)** = structured culinary composition of normalized `recipe_ingredients` + instructions + versioned Markdown Wiki + taxonomy (`dish_families`). Lives in Global Official and/or Family/Personal Cookbooks (`cookbooks`). One-off casual meals live ONLY in `food_logs` + `food_log_items` (zero throwaway draft rows polluting `recipes`).
   - **Food Log (`food_logs` + `food_log_items`)** = immutable historical record of what a member ate. Homemade dishes log as **one** `entry_kind = 'meal'` (or `'recipe'`) event containing normalized `food_log_items` linked to real atomic Product Cards; standalone drinks/sides (e.g., *Pepsi 12 oz can*) and restaurant combo items (*Big Mac + medium fries + Diet Coke*) split out as **separate** `entry_kind = 'product'` rows linked via `(capture_group_id, capture_group_index)`.
2. **Global Store-Agnosticism + Copy-on-Promote + Per-Household Binding:**
   - Global recipes (`scope = 'global'`, `household_id IS NULL`) store **brand-free canonical ingredients** (`default_product_id` enforced `NULL` by Postgres trigger) plus generic baseline fallback macros.
   - Promoting a household recipe to Global ALWAYS uses **copy-on-promote (NEVER flips `scope` in place)** so household ownership, private `memberTweaksJson`, private revision history, and `household_recipe_bindings` are never leaked or broken — while automatically cloning the family's bindings onto the new Global recipe's ingredients.
   - Each household binds any Global or Family recipe's ingredients to **its own real local store Product Cards & Pantry** via `household_recipe_bindings` and staple memory `household_ingredient_defaults`.
3. **Ironclad Structured User-Override Locks (Per-Unit & Total):**
   - Explicit user numbers (e.g., `"two pieces of wheat bread 100 calories each"` -> `mode: 'per_unit', value: 100`; `"one can of pepsi (160 calories)"` -> `mode: 'total', value: 160`) are stored as structured locks in `user_locks_json` — placed on `food_log_items` for components and ONLY on `food_logs` when the user explicitly overrides the parent total.
   - AI pipelines, relinks, and rollups **NEVER silently overwrite locked fields**. Changing bread from `2 -> 3 slices` scales a `per_unit` lock cleanly (`200 -> 300 kcal`). Existing edit forms only submit dirty/changed fields so renaming a meal or changing its meal slot NEVER accidentally locks macros.
4. **Zero Double Counting & Historical Immutability:**
   - Daily calorie/macro totals ALWAYS sum `food_logs` directly (never `food_log_items`). `food_log_items` stores **exact consumed amounts** for that event so `SUM(items) === parent` for unlocked fields. Editing a saved Recipe later NEVER mutates past `food_logs`.
5. **Wiki Governance with Optimistic Concurrency & Non-Destructive Rollback:**
   - Every Cookbook and Recipe carries a Markdown Wiki + **immutable append-only revision history** (`recipe_revisions` / `cookbook_revisions`) guarded by `expectedRevision` + `SELECT ... FOR UPDATE` (`409 REVISION_CONFLICT` on concurrent collision) and 1-click non-destructive rollback (restoring rev 2 writes a new rev 6).
6. **Zero Hidden Magic, Zero Junk Dumps, Hardened Security:**
   - No dirty scraped public DB dumps. Clean recipes grow via rich creation/Wiki UI, 1-click Save from Food Log, upgraded 5-layer URL Importer, and live-streaming **AI Recipe Hunter** + **Local Store Auto-Matcher**.
   - Isomorphic strict-allowlist HTML sanitization (fixes live SSR Stored XSS), DNS-validated `safePublicFetch()` rejecting single-label Docker hostnames & private redirects (fixes internal Docker SSRF), strict multi-tenant RBAC/IDOR guards, and scoped public share allowlists.

---

## 2. Unified Data, Schema & Search Architecture

### 2.1 Entity-Relationship Overview

```mermaid
erDiagram
    households ||--o{ cookbooks : owns
    households ||--o{ recipes : owns
    households ||--o{ household_recipe_bindings : binds
    households ||--o{ household_ingredient_defaults : remembers
    households ||--o{ food_logs : logs

    dish_families ||--o{ dish_families : parent_of
    dish_families ||--o{ recipes : primary_family
    dish_families ||--o{ recipe_category_links : tags

    cookbooks ||--o{ cookbook_recipes : contains
    cookbooks ||--o{ cookbook_revisions : versions
    cookbooks ||--o{ cookbook_shares : shares

    recipes ||--o{ recipes : canonical_parent_of
    recipes ||--o{ cookbook_recipes : placed_in
    recipes ||--o{ recipe_category_links : categorized_in
    recipes ||--o{ recipe_ingredients : has_slots
    recipes ||--o{ recipe_revisions : versions
    recipes ||--o{ recipe_promotions : promoted_from
    recipes ||--o{ cookbook_shares : shares

    recipe_ingredients ||--o{ household_recipe_bindings : bound_by
    products ||--o{ household_recipe_bindings : fulfills
    products ||--o{ food_log_items : atomic_item

    food_logs ||--o{ food_log_items : decomposed_into
    recipes ||--o{ food_logs : logged_as
```

### 2.2 Unified Type Enums & Structured Lock Type (Single Source of Truth)

| Concept | Canonical Values | Notes |
|---|---|---|
| `products.productKind` | `'packaged_sku' \| 'whole_food' \| 'prepared_retail' \| 'restaurant_menu' \| 'supplement'` | Default `'packaged_sku'`. |
| `products.status` | `'active' \| 'quarantined' \| 'archived'` | Default `'active'`. Only `'active'` appears in catalog & Meilisearch. |
| `food_logs.entryKind` | `'product' \| 'meal' \| 'recipe' \| 'quick_manual'` | Default `'quick_manual'`. |
| `cookbooks.scope` | `'global' \| 'household' \| 'personal'` | `CHECK`: `scope = 'global' ⇔ household_id IS NULL`. |
| `cookbooks.visibility` | `'private' \| 'household' \| 'shared_link' \| 'public_homelab'` | Controls read/share access. |
| `recipes.scope` | `'global' \| 'household'` | `CHECK`: `scope = 'global' ⇔ household_id IS NULL`. No `'draft_meal'`. |
| `recipes.originType` | `'original' \| 'promoted' \| 'imported_url' \| 'ai_hunted' \| 'forked' \| 'from_log'` | Provenance tracking. |
| `recipes.macroSource` | `'computed_ingredients' \| 'computed_local_bindings' \| 'imported_schema' \| 'manual_override'` | Macro transparency. |
| `household_recipe_bindings.bindingSource` | `'user_selected' \| 'pantry_auto' \| 'prior_binding' \| 'catalog_auto' \| 'ai_researched'` | Local SKU provenance. |
| `ai_jobs.jobType` (additions) | `'hunt_recipes' \| 'match_recipe_stores' \| 'promote_recipe'` | `solidify_log` handles decomposition natively. |
| `ai_jobs.entityType` (additions) | `'cookbook' \| 'dish_family'` | Added to both DB union AND `api/jobs/+server.ts` Zod enum! |

**Structured User Lock Schema (`UserMacroLocks` in `packages/domain`):**
```ts
export type LockableNutritionField =
  | 'calories' | 'proteinG' | 'carbsG' | 'fatG' | 'fiberG'
  | 'sugarG' | 'addedSugarG' | 'saturatedFatG' | 'sodiumMg' | 'cholesterolMg'
  | 'grams' | 'servings' | 'productId' | 'title'

export interface FieldLockEntry {
  mode: 'total' | 'per_unit' // 'per_unit' scales cleanly when quantity changes (e.g. "100 kcal each" x 2 -> 3 slices = 300)
  value: number | string | null
  unit?: string | null
  source: 'utterance' | 'manual_edit' | 'scale_reading' | 'label_override'
  lockedAt: string // ISO-8601
  reason?: string
}

export type UserMacroLocks = Partial<Record<LockableNutritionField, FieldLockEntry>>
```

### 2.3 Existing Table Evolutions (100% Additive & Backwards-Compatible)

#### A. `products` (`packages/db/src/schema.ts`)
*(Note: `servingsPerContainer` and `packageWeightGrams` ALREADY exist at `schema.ts:360-361` — do NOT re-declare.)*
- Add columns:
  - `productKind: text('product_kind').$type<ProductKind>().notNull().default('packaged_sku')`
  - `status: text('status').$type<'active' | 'quarantined' | 'archived'>().notNull().default('active')`
  - `quarantineReason: text('quarantine_reason')`
  - `canonicalKey: text('canonical_key')`
- Add indexes: `products_status_kind_idx(status, product_kind)`, `products_canonical_key_idx(canonical_key)`.

#### B. `product_store_listings` (Tenant-Safe Partial Unique Indexes — Prevents Cross-Household Overwrite & `23505` Crash)
- Replace global `(product_id, chain_slug)` concept with **two partial unique indexes**:
  - `product_store_listings_product_chain_global_uniq` on `(product_id, chain_slug) WHERE store_id IS NULL` (chain-wide canonical price)
  - `product_store_listings_product_store_uniq` on `(product_id, store_id) WHERE store_id IS NOT NULL` (per-store household price)
- All writers (`apps/agents/src/tools.ts`, `apps/web/src/routes/api/products/+server.ts`) normalize `chainSlug = chainSlug.trim().toLowerCase()` and use matching `.onConflictDoUpdate(...)` shipped in the **same phase** as the index.

#### C. `food_logs` (`packages/db/src/schema.ts`)
- Update / add columns:
  - `recipeId: uuid('recipe_id').references((): AnyPgColumn => recipes.id, { onDelete: 'set null' })` *(lazy thunk avoids TS7022/TDZ)*
  - `recipeRevisionUsed: integer('recipe_revision_used')`
  - `captureGroupId: uuid('capture_group_id')` *(links sibling split entries from one compound utterance or plate photo)*
  - `captureGroupIndex: integer('capture_group_index')` *(`0` for original primary entry, `1..N` for split siblings — enforces idempotent retries!)*
  - `entryKind: text('entry_kind').$type<FoodLogEntryKind>().notNull().default('quick_manual')`
  - `sugarG`, `saturatedFatG`, `cholesterolMg` (`doublePrecision`, `notNull`, `default(0)`)
  - `userLocksJson: jsonb('user_locks_json').$type<UserMacroLocks>().notNull().default({})`
  - `computedMacrosJson: jsonb('computed_macros_json').$type<ComputedRollupMacros | null>()`
  - `officialLabelMacrosJson: jsonb('official_label_macros_json').$type<OfficialLabelNotice | null>()`
  - `hasAmbiguousItems: boolean('has_ambiguous_items').notNull().default(false)`
- Add indexes:
  - `food_logs_household_member_date_idx(household_id, member_id, log_date)`
  - `food_logs_recipe_idx(recipe_id)`
  - `food_logs_capture_group_idx(capture_group_id)`
  - `food_logs_entry_kind_idx(entry_kind)`
  - Partial unique `food_logs_capture_group_slot_uniq` on `(capture_group_id, capture_group_index) WHERE capture_group_id IS NOT NULL AND capture_group_index IS NOT NULL` *(makes sibling split 100% idempotent across retries/re-research!)*

#### D. `recipes` (`packages/db/src/schema.ts`)
Preserve ALL existing columns (`ingredients_json` kept synced on writes for backwards compatibility) and add:
- `scope: text('scope').$type<'global' | 'household'>().notNull().default('household')`
- `slug: text('slug')`, `summary: text('summary')`
- `dishFamilyId: uuid('dish_family_id').references(() => dishFamilies.id, { onDelete: 'set null' })`
- `canonicalRecipeId: uuid('canonical_recipe_id').references((): AnyPgColumn => recipes.id, { onDelete: 'set null' })`
- `variantDiffSummary: text('variant_diff_summary')`
- `forkedFromRecipeId: uuid('forked_from_recipe_id').references((): AnyPgColumn => recipes.id, { onDelete: 'set null' })`
- `forkedViaShareId: uuid('forked_via_share_id')` *(plain indexed provenance UUID — NO reverse FK, breaking the `recipes <-> cookbook_shares` cycle!)*
- `sourceFoodLogId: uuid('source_food_log_id')` *(plain indexed provenance UUID — NO reverse FK, breaking the `recipes <-> food_logs` cycle!)*
- `originType`, `sourceName`, `sourceAuthor`, `ingredientFingerprint`, `anchorFingerprint`, `ingredientCoreKeys` (`jsonb string[]`), `tags` (`jsonb string[]`), `allergens` (`jsonb string[]`)
- `sugarPerServingG`, `addedSugarPerServingG`, `saturatedFatPerServingG`, `sodiumPerServingMg`, `totalWeightGrams`, `macroSource`
- `wikiMarkdown` (`text`, default `''`), `currentRevision` (`integer`, default `1`)
- `createdByUserId`, `updatedByUserId`, `archivedAt`, `updatedAt`
- **Table `CHECK` constraint:** `(scope = 'global' AND household_id IS NULL) OR (scope = 'household' AND household_id IS NOT NULL)`
- Add indexes: `(scope, archived_at)`, `(household_id, scope, archived_at)`, `(dish_family_id)`, `(canonical_recipe_id)`, `(ingredient_fingerprint, scope)`, `(anchor_fingerprint, scope)`, `(source_food_log_id)`, `(forked_via_share_id)`, plus partial unique slugs for global & household scopes.

#### E. Companion Extensions on `pantry_items` & `shopping_list_items`
- `pantry_items`: add `canonicalKey: text('canonical_key')` + index `(household_id, canonical_key)`.
- `shopping_list_items`: add `sourceRecipeId` (FK `recipes.id`, `SET NULL`), `sourceMealPlanEntryId` (FK `meal_plan_entries.id`, `SET NULL`), `canonicalKey: text('canonical_key')`.

### 2.4 New Tables (`packages/db/src/schema.ts`)

1. **`schema_data_migrations`** *(declared IN `schema.ts` so `drizzle-kit push --force` NEVER drops it!)*: `id` (`text PK`), `appliedAt` (`timestamptz`).
2. **`food_log_items`**: `id`, `foodLogId` (FK `food_logs`, CASCADE), `sortOrder`, `productId` (FK `products`, SET NULL), `recipeIngredientId` (FK `recipe_ingredients`, SET NULL), `name`, `canonicalKey`, `rawText`, `quantity`, `unit`, `servings`, `grams`, `calories`, `proteinG`, `carbsG`, `fatG`, `fiberG`, `sugarG`, `addedSugarG`, `saturatedFatG`, `sodiumMg`, `cholesterolMg`, `enrichmentStatus`, `matchConfidence` (`'exact' | 'high' | 'medium' | 'low' | 'unresolved'`), `isAmbiguous`, `ambiguityReason`, `clarifyingQuestion`, `candidateProductIds` (`jsonb string[]`), `officialLabelMacrosJson`, `userLocksJson`, `notes`, `createdAt`, `updatedAt`.
3. **`cookbooks`**: `id`, `scope` (`'global' | 'household' | 'personal'`), `householdId` (CASCADE), `ownerUserId`, `ownerMemberId`, `slug`, `title`, `description`, `coverImageUrl`, `coverTheme`, `chaptersJson` (`string[]`), `wikiMarkdown`, `visibility`, `isDefault`, `forkedFromCookbookId` (self-FK, SET NULL), `currentRevision`, `archivedAt`, `createdAt`, `updatedAt`.
   - `CHECK`: `(scope = 'global' AND household_id IS NULL) OR (scope <> 'global' AND household_id IS NOT NULL)`.
   - Partial unique indexes: global slug, household slug, **PLUS** `cookbooks_global_default_uniq` on `(scope) WHERE scope = 'global' AND is_default = true AND archived_at IS NULL` and `cookbooks_household_default_uniq` on `(household_id) WHERE scope = 'household' AND is_default = true AND archived_at IS NULL` (prevents duplicate default cookbooks under concurrent signups/starts!).
4. **`dish_families`**: `id`, `parentId` (self-FK, SET NULL), `nodeKind` (`'category' | 'dish_family'`), `slug` (UNIQUE), `path` (UNIQUE materialized slash path), `depth`, `name`, `aliases` (`jsonb string[]`), `description`, `icon`, `coverImageUrl`, `wikiMarkdown`, `sortOrder`, `isSystem`, `createdAt`, `updatedAt`.
5. **`cookbook_recipes`**: composite PK `(cookbookId, recipeId)`, `sectionName`, `sortOrder`, `pinned`, `addedByUserId`, `addedAt`.
6. **`recipe_category_links`**: composite PK `(recipeId, dishFamilyId)`.
7. **`recipe_ingredients`**: `id`, `recipeId` (FK `recipes`, CASCADE), `sortOrder`, `groupName`, `canonicalName`, `canonicalKey`, `quantity`, `quantityMax`, `unit`, `amountText`, `packageSizeText`, `grams`, `prepNote`, `isOptional`, `isStaple`, `defaultProductId` (FK `products`, SET NULL — **enforced `NULL` on `scope = 'global'` via Postgres `BEFORE INSERT OR UPDATE` trigger!**), `fallbackCalories/ProteinG/CarbsG/FatG/FiberG/SugarG/AddedSugarG/SaturatedFatG/SodiumMg`, `fallbackSource`, `createdAt`, `updatedAt`.
   - **ID-Preserving Upsert Invariant:** Editing a recipe updates existing rows by `id`, inserts new rows, and deletes only omitted IDs — preserving `household_recipe_bindings`!
8. **`household_recipe_bindings`**: `id`, `householdId` (CASCADE), `recipeId` (CASCADE), `recipeIngredientId` (CASCADE), `productId` (FK `products`, **`ON DELETE RESTRICT`** — products are soft-archived, never hard-deleted out from under bindings!), `preferredStoreId` (FK `local_stores`, SET NULL), `storeListingId` (FK `product_store_listings`, SET NULL), `overrideQuantity`, `overrideUnit`, `overrideGrams`, `substitutionNote`, `bindingSource`, `confidence`, `lockedByUser` (`boolean`, default `false`), `createdAt`, `updatedAt`.
   - Unique index: `(household_id, recipe_ingredient_id)`. Indexes: `(household_id, recipe_id)`, `(product_id)`.
9. **`household_ingredient_defaults`**: composite PK `(householdId, canonicalKey)`, `productId` (FK `products`, `ON DELETE RESTRICT`), `preferredStoreId` (SET NULL), `updatedAt`.
10. **`recipe_revisions`** & **`cookbook_revisions`**: append-only immutable snapshots: `(id, recipeId/cookbookId, revisionNumber [UNIQUE per entity], authorUserId, authorMemberId, authorType, changeType ['create'|'edit'|'wiki_merge'|'import'|'rollback'|'promote'], summary, snapshotJson, wikiMarkdown, diffMetaJson, createdAt)`.
11. **`recipe_promotions`**: `(id, sourceRecipeId, sourceHouseholdId, initiatedByUserId, sourceFingerprint, matchedCandidatesJson, decision ['pending'|'new_canonical'|'linked_variant'|'wiki_merge'|'rejected'], targetGlobalRecipeId, targetDishFamilyId, mergedRevisionNumber, strippedLocalProductCount, decisionReason, createdAt, decidedAt)`.
12. **`cookbook_shares`**: `(id, sourceHouseholdId, cookbookId [nullable, CASCADE], recipeId [nullable, CASCADE], shareKind ['link'|'household'], targetHouseholdId [nullable, CASCADE], shareToken [nullable for household grants, UNIQUE partial index WHERE share_token IS NOT NULL], permission ['read'|'fork'|'collaborate'], allowFork, label, createdByUserId, expiresAt, revokedAt, viewCount, forkCount, lastAccessedAt, createdAt)`.
    - `CHECK` 1 (XOR): `(cookbook_id IS NOT NULL) <> (recipe_id IS NOT NULL)`.
    - `CHECK` 2: `(share_kind = 'link' AND share_token IS NOT NULL) OR (share_kind = 'household' AND target_household_id IS NOT NULL)`.

### 2.5 Meilisearch v1.12 Multi-Tenant Index Architecture (`packages/db/src/meilisearch.ts`)

Four indexes via `ensureMeiliIndexes()`:
1. **`products`**: **ONLY `status = 'active'` rows indexed.** Adds `productKind`, `canonicalKey`, `householdId`, `imageUrl`, `ingredientsText`. Adds **`householdId` to `filterableAttributes`** and enforces `(householdId IS NULL OR householdId = "<callerHouseholdId>")` on every household product search!
2. **`recipes`**: Global + Household recipes with mandatory tenant filter: `archived = false AND (scope = "global" OR householdId = "<id>")`.
   - **Strict Multi-Tenant Rule:** Global recipe docs (`scope = 'global'`) MUST NEVER contain any household's private `boundProductIds` or private household `cookbookIds` (store `globalCookbookIds` only on Global docs; intersect `"Pantry Ready"` / `"Local Store Bound"` / household `cookbookId` filters via Postgres `household_recipe_bindings` / `cookbook_recipes`!).
   - Searchable: `['title', 'dishFamilyName', 'ingredientCoreKeys', 'ingredients', 'tags', 'summary', 'equipmentTags', 'wikiExcerpt', 'sourceName']`
   - Filterable: `['scope', 'householdId', 'dishFamilyId', 'dishFamilyPath', 'canonicalRecipeId', 'cookbookIds', 'originType', 'ingredientFingerprint', 'anchorFingerprint', 'ingredientCoreKeys', 'tags', 'allergens', 'effortLevel', 'equipmentTags', 'kidFriendlyScore', 'caloriesPerServing', 'proteinPerServingG', 'fiberPerServingG', 'totalMinutes', 'archived']`
   - Sortable: `['totalMinutes', 'prepMinutes', 'caloriesPerServing', 'proteinPerServingG', 'proteinPer100Kcal', 'fiberPerServingG', 'kidFriendlyScore', 'updatedAtTs']`
   - Typo tolerance disabled on `ingredientFingerprint` and `anchorFingerprint`; rich culinary synonyms.
   - **Cold-Start Fallback:** If Meilisearch throws `invalid_search_filter` or returns 0 hits while backfilling, `GET /api/recipes` transparently falls back to Postgres `pg_trgm` + SQL filters!
3. **`dish_families`**: Searchable `['name', 'aliases', 'description', 'path']`, filterable `['parentId', 'nodeKind', 'depth', 'slug']`, sortable `['sortOrder', 'recipeCount', 'depth']`.
4. **`nutrition_kb`**: Unchanged.

### 2.6 Zero-Data-Loss 3-Phase Boot Migration (`apps/agents/docker-entrypoint.sh`)

- Add `"@meal-plan/domain": "workspace:*"` to `packages/db/package.json` (and update `bun.lock` in Phase 1) so `post-migrate.ts` shares the exact same ingredient parser & fingerprinting logic as runtime.
- Both `pre-migrate.ts` and `post-migrate.ts` open a **dedicated `postgres(url, { max: 1 })` single-session connection** for `pg_advisory_lock(88421001)` (`try / finally` unlock + `.end()`) — NEVER using the pooled DB client!
- **Boot Sequence in `apps/agents/docker-entrypoint.sh`:**
  1. **Postgres Readiness Wait Loop** (runs BEFORE Phase A so cold boots never crash with `ECONNREFUSED`).
  2. **Phase A — `bun run --cwd /app/packages/db db:pre-migrate`**:
     - Nulls orphaned `food_logs.recipe_id` rows referencing deleted recipes.
     - Normalizes `UPDATE product_store_listings SET chain_slug = lower(trim(chain_slug))`, then deduplicates `(product_id, chain_slug) WHERE store_id IS NULL` and `(product_id, store_id) WHERE store_id IS NOT NULL` keeping newest `last_checked_at`.
  3. **Phase B — `drizzle-kit push --force`** (additive columns + new tables including `schema_data_migrations`; CI tests running `drizzle-kit push --force` twice consecutively to verify zero churn).
  4. **Phase C — `bun run --cwd /app/packages/db db:post-migrate`**:
     - **Unconditional on every boot (never skipped by `schema_data_migrations` so `drizzle-kit push --force` can never leave indexes/triggers missing!):**
       - `CREATE EXTENSION IF NOT EXISTS pg_trgm;` (wrapped gracefully)
       - `CREATE INDEX IF NOT EXISTS` for `recipes_title_trgm_idx`, `dish_families_name_trgm_idx`, `dish_families_path_prefix_idx`, `recipes_core_keys_gin_idx`
       - `CREATE OR REPLACE FUNCTION/TRIGGER enforce_global_recipe_ingredient_no_product()` rejecting `default_product_id IS NOT NULL` when parent `recipes.scope = 'global'`.
     - **One-time idempotent transactional steps recorded in `schema_data_migrations`:**
       1. Seed baseline `dish_families` taxonomy (`ON CONFLICT (slug) DO NOTHING`, 10 top-level categories + starter dish families including `Sandwiches & Wraps -> Tuna Fish Meals`).
       2. Seed `Global Master Cookbook` + default Household Cookbook (rev #1) for every existing household. *(New signups also call `ensureDefaultHouseholdCookbook()` inside `POST /api/auth/register`!)*
       3. Backfill existing `recipes` -> `recipe_ingredients`, `cookbook_recipes`, `recipe_revisions` #1, fingerprints, and household bindings.
       4. Backfill `food_logs.entry_kind` preserving 100% of historical macros.
       5. **Non-destructively quarantine legacy `HOMEMADE / ASSEMBLED` products** (`status = 'quarantined'`, `quarantine_reason = 'legacy_assembled_meal_product'`), preserving historical `food_logs` FKs while rendering a non-blocking *"Legacy combined entry — Decompose into Real Ingredients"* banner on old logs and blocking any new writes from attaching non-active products (`400 PRODUCT_NOT_ACTIVE`).
     - **Bounded Meilisearch Sync (hard `<8s` cap, well inside Docker's 30s healthcheck):** `ensureMeiliIndexes()` -> prune quarantined product IDs -> bulk index active `recipes` & `dish_families` (overflow continues asynchronously in background).

---

## 3. Unified Domain & Computation Layer (`packages/domain`)

1. **`packages/domain/src/servings.ts` (Upgraded):** Add optional `sugarG`, `saturatedFatG`, `cholesterolMg` to `ServingMacros`, `multiplyServingMacros`, and `rescaleMacrosForServings` (fixing existing hardcoded `0`s in `GET /api/logs`).
2. **`packages/domain/src/pricing.ts` (Hardened):** Guard `formatCents()` with `Number.isFinite` (returns `'—'` instead of `'$NaN'`).
3. **`packages/domain/src/product-guard.ts` (NEW):** `assertAtomicProductCandidate(input)` — rejects homemade/assembled brand markers (`homemade`, `assembled`, `custom meal`, etc.), multi-dish composite strings (`" + "` between distinct foods, `"with a can of"`, `"on two slices of"` — explicitly allowing real packaged SKU flavor names like *"Chobani Greek Yogurt with Strawberries"* or *"Kraft Mac & Cheese"*!), and non-allowlisted `0 kcal` foods.
4. **`packages/domain/src/log-decomposition.ts` (NEW):**
   - Zod schemas including `LogDecompositionPlanSchema` (with `recipeMatch.modifications[]` for tweaked saved recipes like *"Ryan's Tuna Fish Sandwich #1 with double tuna and no bread"*!), `UserDeclaredConstraintSchema` (`mode: 'total' | 'per_unit'`), `OfficialLabelNotice`, `ClarificationPrompt`.
   - Deterministic `extractUserStatedConstraints(rawText)` + deterministic **offline heuristic splitter `heuristicDecomposeCapture(rawText)`** (splits on `+`, `,`, `;`, separates beverage clauses, preserves user constraints when no AI provider is configured!).
   - Pure `reconcileComponentMacros(labelMacros, userConstraints)` — guards `label.calories > 0`, clamps proportional secondary-macro scaling to `[0.5, 2.0]` (never `Infinity`/`NaN`), preserves locked values, and returns `switchToOfficialMacros`.
5. **`packages/domain/src/ingredient-parser.ts` (NEW):**
   - `parseTypedIngredientLine(line, section?)` (unicode fractions, ranges, package parens, prep notes, section headers) + **3-Tier Unit Resolver** (`resolveProductServingMultiplier(product, qty, unit, grams)`):
     - **Tier 1 (Exact Unit Match):** Parses `product.servingSizeText` (e.g. `"2 slices (52g)"`, `"1 tbsp (15g)"`); if unit matches (`slice`, `tbsp`, `can`, `egg`), computes `servings = qty / servingText.count` directly (ignoring untrusted default `100g`!).
     - **Tier 2 (Mass/Volume Conversion):** Uses `parentheticalGrams ?? validatedServingWeightGrams` (flagging default `100g` mismatches as `conversionConfidence = 'estimated'`); volume-to-volume directly; density table for known ingredients.
     - **Tier 3 (Safe Fallback):** `unit = 'serving'` directly, guards all divisions (`> 0 && Number.isFinite`), never overwrites locked fields.
6. **`packages/domain/src/meal-rollup.ts` (NEW):** `recomputeFoodLogRollup(log, items)` + `scaleMealItemsForServings(items, oldServings, newServings)` (scales `per_unit` locks proportionally with quantity, preserves `total` locks, leaves parent unlocked unless explicitly locked).
7. **`packages/domain/src/recipe-fingerprint.ts` (NEW):** Brand stripper, culinary synonym canonicalizer, tiered weights (`anchor = 3.0`, `structural = 1.5`, `accent = 0.5`), SHA-256 `ingredientFingerprint` + `anchorFingerprint`, weighted Jaccard + title Dice bigram `scorePromotionCandidate()`.
8. **`packages/domain/src/recipe-macros.ts` (NEW):**
   - **5-Tier Household Binding Resolver** (explicit binding -> household `defaultProductId` -> in-stock `pantry_items` -> `household_ingredient_defaults` -> canonical `fallback*`; skips any product where `status !== 'active'`).
   - **Honest Amortized Cost Math:** Amortizes strictly via (1) `grams / packageWeightGrams`, (2) `usedServings / servingsPerContainer`, (3) parsed package size from `product.name`/`servingSizeText`, (4) else `amortizedCents = null` (NEVER assumes 1 serving = whole $5.49 jar!). Returns `{ estimatedLocalCostPerServingCents: number | null, costCoverage: { pricedCount, totalNonStapleCount, isPartial }, outOfPocketToShopCents }` so UI shows `—` or `~$X.XX/serv*` cleanly.

---

## 4. Unified AI Pipelines, Omnichannel Capture, Security & Streaming

### 4.1 Security Hardening Layer (Phase 1 Prerequisites)
- **Isomorphic Markdown Sanitizer (`apps/web/src/lib/client/markdown.ts`):** Replace the vulnerable SSR `<script>` regex with a strict-allowlist isomorphic HTML sanitizer (`sanitize-html` or `isomorphic-dompurify`) running identically on SSR and CSR: disable raw HTML tokens in `marked`, allowlist standard Markdown tags (`h1-h6, p, br, ul, ol, li, strong, em, del, code, pre, blockquote, hr, table, thead, tbody, tr, th, td, a`), restrict `href` to `https?:` / `mailto:`, strip `<form>/<input>/<svg>/<iframe>/<img>`, and add `target="_blank" rel="noopener noreferrer"` on external links.
- **SSRF-Proof `safePublicFetch()` (`packages/crawler/src/url-policy.ts`):**
  1. Reject single-label hostnames (must contain `.` — blocks `agents`, `meilisearch`, `browser`, `searxng`, `postgres`).
  2. Async `validatePublicHttpUrlWithDns(url)` using `dns.lookup(host, { all: true })` verifying EVERY resolved IPv4/IPv6 is public (blocks DNS rebinding, `nip.io`, `172.18.0.x`, `169.254.169.254`).
  3. Enforce `redirect: 'manual'` (max 4 hops, DNS-validated per hop) and a streaming byte cap across `recipe-extractor.ts`, `extract_page`, `verifyImageUrl`, `sourcePageImage`, and `/api/products/image-proxy`.
- **Shared SSE Response Helper (`createSseResponse()` in `apps/web` + `apps/agents`):**
  - Sets `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`.
  - Flushes `: connected\n\n` immediately, emits `: keepalive\n\n` every `10s`, plumbs `request.signal` -> upstream `fetch` -> worker `AbortController` (no orphaned runaway LLM/crawler workers!), and normalizes `\r\n` + per-frame `try/catch` in client SSE readers.
- **Agents DB Circuit-Breaker Fix (`apps/agents/src/db.ts`):** Update `runSafe()` to check `isDbUnavailableError(err)` so SQL constraint/data errors propagate instead of tripping the 5s global Postgres blackhole, and allow `timeoutMs: 15_000` for multi-statement transactions.

### 4.2 Pipeline 1 — Omnichannel Smart Food Log Decomposer (`log-solidifier` v2 + Photo + Voice)
- **Stage 0 (`< 60ms`):** Extract structured `UserDeclaredConstraints`, pre-fetch top 6 matching Family/Global recipes + household Pantry/staple defaults.
- **Stage A (1 JSON turn `effort: 'low'`, 1.5–3s — or `heuristicDecomposeCapture()` offline fallback when no AI provider configured):**
  - Classifies `single_product | composed_meal | compound_multi_entry | existing_recipe_match` (with optional `recipeMatch.modifications[]`).
  - Explicitly distinguishes **restaurant combos** (*"Big Mac meal with medium fries and Diet Coke"* -> 3 atomic `restaurant_menu` rows, NOT homemade bun+patty!) vs **homemade meals + standalone drinks** (*Tuna Sandwich* = 1 `meal` row with 4 components + *Pepsi 12oz* = 1 separate `product` row).
- **Stage B (Bounded-Parallel Resolution, `Promise.allSettled`, concurrency = 3, per-item `30s` `AbortController`):**
  - In-process **single-flight coalescing map** keyed by `(canonicalKey | upc | normalizedName)` so concurrent components/jobs never duplicate `product-researcher` calls or insert duplicate Product Cards; `save_product_card` checks `upc -> externalId -> (lower(brand), canonicalKey)` before insert and uses `onConflictDoUpdate` on `product_store_listings`.
  - Cap `findProductImage` at `5s` during Stage B (optional async photo backfill after macros persist) so components resolve cleanly within budget.
  - Partial failure resilience: if 1 of 5 items fails/times out, the 4 resolved components persist cleanly and ONLY the failed item is marked `enrichmentStatus = 'needs_confirm'`, `matchConfidence = 'unresolved'`, `isAmbiguous = true` with a 1-click Retry button.
- **Stage C & Stage D (Idempotent Transactional Split):**
  - Inside `db.transaction` with `FOR UPDATE` on `L1`: update `L1` + replace unlocked `food_log_items` (`captureGroupIndex = 0`); **upsert** split siblings `1..N` by `(capture_group_id, capture_group_index)` (never duplicating Pepsi on re-research/retry, never overwriting already-confirmed siblings!).
  - Re-researching an already-split meal log ONLY re-researches its unlocked/unresolved `food_log_items` (never re-splitting sibling drinks unless `forceReset: true`).
  - Both `triggerSolidifyAsync` and `POST /api/logs/[id]/solidify` pass `{ background: true }` (`202` + `jobId` in `<100ms`), and `solidify()` guards `activeJobs.has(logId)` at entry.
- **Plate Photo & Voice Mode Unification:**
  - **Plate Photo (`vision.ts`, `/api/logs/photo`, `PlatePhotoModal`, `PlatePhotoSheet`):** Add `"Log as 1 Meal (N items)"` vs `"Log separately"` toggle submitting one `POST /api/logs` with `items[]` + `captureGroupId` (and optional background Stage B grounding).
  - **Voice Mode & Kitchen Chat (`voice.ts`, `tools-food-log.ts`, `chat/+page.svelte`):** `log_meal_capture` handles all multi-item captures (with `log_food` delegating multi-item inputs to it). In Voice Mode (`asyncResearch: true`), runs ONLY Stage 0 + Stage A + fast local Pantry/Catalog match (`< 2s`), persists `food_logs` + `food_log_items`, enqueues Stage B asynchronously, and speaks an immediate 1-sentence confirmation! Update `chat/+page.svelte` `hydrateFromTrace` to parse `log_meal_capture`.

### 4.3 Pipeline 2 — Promote-to-Global Canonicalizer & Dedup Engine (`apps/agents/src/canonicalizer.ts`)
- Step 1 (Deterministic fingerprint & brand stripping) -> Step 2 (Parallel Postgres hash + GIN overlap + Meilisearch `scope="global"` + `dish_families` load) -> Step 3 (`recipe-canonicalizer` JSON judge + server macro delta verification + offline fallback).
- **Day-1 Empty Global Guard:** When `candidates.length === 0`, deterministically lock `verdict = 'distinct_dish'`, skip dedup prompt overhead, disable Variant/Wiki-Tip radios in UI, and pre-fill editable Global Canonical Title (stripping `"Ryan's ... #1"` while keeping original as `variantDisplayName`).
- **Unresolved Component Handling:** Saving a meal with `productId = null` writes its consumed macros into `recipe_ingredients.fallback*`; Promotion Studio warns if any ingredient has `fallbackCalories === 0` or missing weight.
- **Step 4 Copy-on-Promote Commit (`POST /api/recipes/[id]/promote/commit`):** Always inserts a fresh sanitized Global recipe `G1` (or appends an optimistic-locked revision on `wiki_merge`), leaves household recipe `H1` untouched, links `H1.canonicalRecipeId`, and clones `H1`'s `household_recipe_bindings` onto `G1`!

### 4.4 Pipeline 3 — 5-Layer URL Importer & Streaming AI Recipe Hunter
- **Single-URL Importer (`POST /api/recipes/import-url`):** Full 5-layer cascade via `safePublicFetch()`: (1) SSRF-safe HTTP, (2) Upgraded JSON-LD (fixes `HowToSection`, `ImageObject`, author/publisher/ratings/nutrition), (3) HTML Microdata/RDFa, (4) Playwright fallback (honors `blocked: true`, checks HTTP 200 soft-paywalls before Layer 5), (5) Bounded AI extraction fallback (`effort: 'off'`). Runs `parseTypedIngredientLine()`, `verifyImageUrl()`, and instant Cookbook dedup check.
- **Bulk AI Recipe Hunter (`POST /api/recipes/hunt/stream`):**
  - Over-fetches 20–25 web results (short-circuiting Kagi -> SearXNG on first auth/timeout failure within a run so it never burns `24s × 3`), strips social/paywall/listicle junk (emitting `event: filtered`), runs **Layers 1–3 ONLY (6s/URL, concurrency = 4, hard 45s budget — NEVER starving the shared Playwright `browser` container!)**, streams each verified `event: recipe` live with Cookbook dedup badges, and finishes gracefully with partial results if sites block.

### 4.5 Pipeline 4 — Local Store Auto-Matcher (`apps/agents/src/store-matcher.ts`)
- Step 1 (`< 200ms` local match: Pantry -> `household_ingredient_defaults` -> Catalog + approved `local_stores`, respecting `lockedByUser = true`) -> Step 2 (Bounded-parallel `product-researcher` fan-out, concurrency = 3, cap 12 items, single-flight coalesced, abort-aware, `145s` stream ceiling handing off any remaining items via `event: handoff` to `ai_jobs` before Traefik/Bun's `180s` idle timeout!) -> Step 3 (Upsert bindings, honest amortized cost rollup, `pantryCoverage`, pre-routed `missingShoppingItems[]`).

### 4.6 Agent Roster & Runner Hygiene
- **Single Background-Agent Flag:** Add `isBackgroundWorker?: boolean` on `AgentRoleDefinition` in `packages/ai/src/providers.ts` and export `isBackgroundAgent(agentId)` / `BACKGROUND_AGENT_IDS` consumed by ALL 5 sites (`runner.ts`, `api/ai/chat`, `api/ai/conversations`, `VoiceModeModal.svelte`, `m/voice/+page.svelte`) — zero drift!
- **Safe Parallel Read-Tool Execution (`apps/agents/src/runner.ts`):** Parallelize ONLY **contiguous runs** of strictly stateless read-only tools (explicitly excluding `browser_session` and all mutating tools, cap = 4), preserving exact original `toolCalls` ordering.

---

## 5. Unified API Contract & RBAC Matrix

### 5.1 Authorization Matrix (Enforced Server-Side on Every Route)

| Action / Resource | Site Admin | Household Owner / Adult | Managed Child (`isManagedProfile`) | Public / Anonymous |
|---|---|---|---|---|
| View Global Cookbooks/Recipes & Dish Families | Allow | Allow | Allow | Via `/share/cookbook/[token]` only |
| Edit/Rollback **Global Recipe Wiki** (`wikiMarkdown` only) | Allow | Allow (attributed & versioned) | **403** | **401** |
| Archive/Delete Global Cookbooks/Recipes or `isSystem` Dish Families | Allow | **403** | **403** | **401** |
| Create non-system `dish_families` | Allow | Allow | **403** | **401** |
| CRUD Household Cookbooks/Recipes/Bindings/Shares & Promote to Global | Allow (own hh) | Allow (own hh) | Read + Log only (**403** on delete/share/promote) | **401** |
| Edit/Soft-Archive Shared (`householdId IS NULL`) Products | Allow | **403** | **403** | **401** |
| Edit/Soft-Archive Household Products (`PATCH/DELETE /api/products/[id]`) | Allow | Allow (own hh only!) | **403** | **401** |
| `GET /api/products*` | Allow | Allow | Allow | **401** (`requireUser`) |
| `GET /api/admin/products/quarantined` | Allow | **403** | **403** | **401** |

- **Shared `assertRecipeReadable(db, recipeId, householdId)`** enforced on `GET /api/recipes/[id]`, `POST /api/cookbooks/[id]/recipes`, `POST /api/recipes/[id]/fork`, `PUT /api/recipes/[id]/bindings`, `POST /api/logs`, and `POST/GET /api/meal-plan` (plugging existing cross-household `meal-plan` IDOR!).
- All `food_log_items` routes verify `item.foodLogId === params.id && log.householdId === householdId`. All binding routes verify `preferredStoreId` belongs to `householdId` and `product.status === 'active'`.

### 5.2 Canonical Endpoint Map

#### Food Logs & Composed Meals
- `GET /api/logs` — Hydrates `dayLogs` + batched `food_log_items` (includes `productStatus: 'quarantined'` metadata for legacy logs so history renders cleanly). Sums `sugarG`, `saturatedFatG`, `cholesterolMg`.
- `POST /api/logs` — Rejects `status !== 'active'` products (`400 PRODUCT_NOT_ACTIVE`); supports standalone product, `recipeId` instantiation, composed `items[]` (from manual/photo/voice), or queued capture (extracting structured `userLocksJson`).
- `PATCH /api/logs/[id]` — Dirty-only lock semantics (only locks fields in explicit `lockFields[]` or genuinely changed outside serving rescale); treats legacy quarantined-product logs as manual on rescale; supports `unlockFields`, `clearLocks`, `acceptOfficialLabel`.
- `POST /api/logs/[id]/items` — **Materializes existing standalone `product` log as `food_log_items` row #0** (preserving its product, macros, and migrating its locks, clearing `food_logs.productId`) BEFORE inserting the new item as row #1 and rolling up!
- `PATCH / DELETE /api/logs/[id]/items/[itemId]` — Edits qty/unit/grams/product/locks, resolves ambiguity, or removes item; recomputes parent rollup atomically.
- `POST /api/logs/[id]/items/[itemId]/research` — Inline/SSE real atomic Product Research for one uncertain component and binds the resulting Product Card.
- `POST /api/logs/[id]/save-to-cookbook` — 1-click conversion (allows `productId = null` items via `fallback*`, binds active products into `household_recipe_bindings`, creates rev #1, links `food_logs.recipe_id`).

#### Cookbooks, Dish Families & Public/Household Sharing
- `GET / POST /api/cookbooks` & `GET / PATCH / DELETE /api/cookbooks/[id]` (optimistic `expectedRevision` -> `409 REVISION_CONFLICT` on `PATCH`)
- `POST /api/cookbooks/[id]/recipes` & `DELETE /api/cookbooks/[id]/recipes/[recipeId]`
- `GET /api/cookbooks/[id]/revisions` & `POST /api/cookbooks/[id]/revisions/[rev]/rollback`
- `GET / POST /api/cookbooks/[id]/shares` & `PATCH / DELETE /api/cookbooks/[id]/shares/[shareId]`
- `GET /api/share/cookbooks/[token]` — Uniform `404` on invalid/expired/revoked; **strict allowlist DTO** (zero `householdId`, `memberTweaksJson`, `defaultProductId`, bindings, or emails); atomic `view_count + 1`; supports both cookbook shares and single-recipe shares; emits `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`.
- `GET /api/share/cookbooks/[token]/image?recipeId=<uuid>` — Scoped non-arbitrary public image proxy verifying active share token and fetching ONLY that recipe's DB-stored `imageUrl` via `safePublicFetch()` (fixes 401 on public share pages!).
- `POST /api/share/cookbooks/[token]/fork` — Requires authenticated adult/owner + `share.allowFork === true` + non-revoked/non-expired.
- `GET / POST /api/dish-families` & `PATCH / DELETE /api/dish-families/[id]` — Rejects cycles (`parentId === id` or descendant), atomically rewrites subtree `path`/`depth` via `regexp_replace`, syncs Meilisearch.

#### Recipes, Wiki, Bindings, Promotion, Hunter & Store Matcher
- `GET / POST /api/recipes` & `GET / PATCH / DELETE /api/recipes/[id]` (`expectedRevision` + `FOR UPDATE` -> `409`, ID-preserving `recipe_ingredients` upsert, Meilisearch fallback on cold start, prune on archive)
- `GET /api/recipes/[id]/revisions` & `POST /api/recipes/[id]/revisions/[rev]/rollback`
- `GET / PUT /api/recipes/[id]/bindings` & `PATCH / DELETE /api/recipes/[id]/bindings/[ingredientId]`
- `POST /api/recipes/[id]/match-stores` (`?stream=true` SSE with 145s handoff, or JSON `202` + `jobId`)
- `POST /api/recipes/[id]/fork`
- `POST /api/recipes/[id]/promote/analyze/stream` (SSE 3-step analysis) & `POST /api/recipes/[id]/promote/commit` (copy-on-promote transactional commit)
- `POST /api/recipes/import-url` (5-layer extractor, `previewOnly` + dedup check + optional `autoMatchStores`)
- `POST /api/recipes/hunt/stream` (SSE bulk hunter, Layers 1–3 only, 45s cap) & `POST /api/recipes/hunt/import-batch`
- `POST /api/shopping-lists/[id]/add-recipe` & `GET /api/admin/products/quarantined`

---

## 6. Product & UX Architecture Summary (Desktop + Android `/m` Mobile Parity)

1. **Food Log Breakdown & Confirm Studio (`/log` + Mobile `/m`):**
   - Decomposed Meal Cards (`[Meal]`, expandable) vs. standalone Product Cards (`[Product]` + `ProductThumb`).
   - For `entryKind === 'meal'`, clicking Edit opens `MealBreakdownStudio` directly (retiring the competing flat macro editor). Draft state keys on `item?.id` so 3.5s background polling NEVER clobbers user typing, and `mealplan:job-finished` filters strictly on `detail?.jobType`.
   - Inline User-Override Respect Banner (total & per-unit locks), visual `MealComponentRow` cards with 3-way uncertain-item resolver (Pantry/Catalog quick-pick, inline brand hint, live `Research Real Product`), live `$derived` totals, `Confirm Meal`, and `Save to Cookbook` (with optional Promote-to-Global handoff).
   - Plate Photo (`PlatePhotoModal` + `PlatePhotoSheet`) adds `"Log as 1 Meal"` vs `"Log separately"` toggle.
2. **Android Mobile App (`/m`) Full Cookbook Parity:**
   - Add **`Cookbook` tab** to `/m/+layout.svelte` bottom nav (moving Voice to compact header orb when needed so all tabs fit cleanly in thumb zone).
   - Thin responsive wrapper routes `/m/cookbook/+page.svelte` and `/m/recipes/[id]/+page.svelte` mount the shared `CookbooksHub`, Recipe Detail panels, `CookModeOverlay`, `PromoteToGlobalModal`, and `RecipeDiscoveryModal` directly inside the `/m` mobile shell — zero need to abandon the Android shell!
3. **Cookbooks & Meals Hub (`/meals` & `/m/cookbook`):**
   - Tabs: **`Cookbooks`** *(default)* | **`Weekly Meal Plan`** | **`Nutrition KB`**.
   - 3-segment Scope Switcher (`Family Cookbooks` | `Global Official` | `Shared With Us`), Family Cookbook shelf with Wiki intro, collapsible `Categories & Dish Families` tree sidebar (bottom sheet on mobile), smart filters, and uniform-height **`RecipeCard.svelte`** (`packages/ui`) matching `ProductCard` grammar.
   - Weekly Meal Plan upgraded with `PlanRecipePickerDialog` and `WeekShoppingPreviewDialog` (grouped by approved store, auto-excluding Pantry items).
4. **Recipe Detail + Interactive Wiki + Cook Mode (`/meals/recipes/[id]` & `/m/recipes/[id]`):**
   - Canonical breadcrumb, Hero card with live **Serving Scaler**, honest local cost/serving (`—` / `~$X.XX/serv*` partial coverage badge), and 4 panels:
     - *Ingredients & Local Store Products* (`Match All to Local Stores` + `Add Missing to Shopping List`)
     - *Instructions & Cook Mode* (`CookModeOverlay`: wall-clock `endsAtMs` timers syncing on `visibilitychange`, `AudioContext` unlocked on timer start + `navigator.vibrate`, `try/catch` Wake Lock re-acquired on `visibilitychange`, completion screen with `Log Meal` + explicit user-confirmed Pantry quick-steps `Unchanged | -25% | 50% | 25% | Used Up (0%) + Add to List` + editable `quantityText`)
     - *Wiki & Notes* (structured Family Member Tweaks + sanitized `MarkdownView` + live editor with `expectedRevision` conflict banner + `WikiHistoryDrawer` with Inline Diff / `CodeDiff` + non-destructive Restore)
     - *Variants & Family Tree* (Dish Family canonical root + sibling variants with macro/ingredient diff chips)
5. **Public Share Viewer (`/share/cookbook/[token]`):**
   - Sanitized allowlist view + scoped `/api/share/cookbooks/[token]/image` proxy + 1-click Fork to Family Cookbook; clear warning in `CookbookShareModal` that Wiki notes are visible to link holders while store bindings, pantry stock, and Family Member Tweaks stay private.
6. **Transparent SSE AI Modals:**
   - `PromoteToGlobalModal.svelte` (Day-1 empty-Global aware, editable Global Canonical Title, unresolved `0 kcal` warning, Global-vs-Private split preview).
   - `RecipeDiscoveryModal.svelte` (`Ask AI to Find Recipes` & `Import from URL`, live `Live Feed` + `Skipped/Filtered`, streaming preview cards with Cookbook dedup badges).
   - `LocalStoreMatcherModal.svelte` (live SSE matching with 145s background handoff support).

---

## 7. Complete File-by-File Changes Matrix (100% Assigned, Zero Overlaps)

### Phase 1 — Shared Foundation, Security & Contracts (Single Owner)
- `packages/db/package.json`, `bun.lock` (add `@meal-plan/domain` workspace dep)
- `packages/db/src/{schema,meilisearch,index}.ts` + **NEW** `packages/db/src/{pre-migrate,post-migrate,seed-taxonomy}.ts`
- `packages/domain/src/{index,servings,pricing}.ts` + **NEW** `packages/domain/src/{product-guard,log-decomposition,meal-rollup,ingredient-parser,recipe-fingerprint,recipe-macros}.ts`
- `packages/crawler/src/{url-policy,structured,index}.ts` + **NEW** `packages/crawler/src/recipe-extractor.ts`
- `packages/ai/src/providers.ts` (add `isBackgroundWorker`, `isBackgroundAgent()`, `recipe-canonicalizer`, `recipe-hunter`)
- `apps/agents/docker-entrypoint.sh`, `apps/agents/src/{db,jobs,sse}.ts` (`sse.ts` NEW)
- `apps/web/src/lib/server/{db,jobs,agents-proxy,sse,auth-guards}.ts` (`sse.ts`, `auth-guards.ts` NEW)
- `apps/web/src/lib/client/{markdown,api,jobs-api}.ts` (SSR sanitizer fix + extended DTOs + shared modal prop types)
- `apps/web/src/routes/api/jobs/{+server,stream/+server}.ts`, `apps/web/src/routes/api/ai/{chat/+server,conversations/+server}.ts`
- `apps/web/src/lib/components/VoiceModeModal.svelte`, `apps/web/src/routes/m/voice/+page.svelte` (switch to `@meal-plan/ai` `isBackgroundAgent()`)

### Phase 2A — Food Log Decomposition, Photo/Voice & Product Purity (Disjoint Owner)
- `apps/agents/src/solidifier.ts`, `apps/agents/src/vision.ts`, `apps/agents/src/voice.ts`, **NEW** `apps/agents/src/tools-food-log.ts`
- `apps/agents/docs/profiles/{log-solidifier,product-researcher}.md`, `apps/agents/docs/tools/nutrition.md`
- `apps/web/src/lib/server/products.ts`, **NEW** `apps/web/src/lib/server/food-logs.ts`
- `apps/web/src/routes/api/products/{+server,[id]/+server,research/+server}.ts` (RBAC + soft-archive + `status = 'active'` + atomic guard + listing upsert)
- `apps/web/src/routes/api/logs/{+server,[id]/+server,[id]/solidify/+server,photo/+server}.ts`
- **NEW** `apps/web/src/routes/api/logs/[id]/items/{+server,[itemId]/+server,[itemId]/research/+server}.ts`
- **NEW** `apps/web/src/routes/api/admin/products/quarantined/+server.ts`

### Phase 2B — Cookbooks, Recipes, Wiki, Taxonomy, Bindings & Sharing (Disjoint Owner)
- **NEW** `apps/web/src/lib/server/{cookbooks,cookbook-recipes,dish-families}.ts`
- `apps/web/src/routes/api/auth/register/+server.ts` (`ensureDefaultHouseholdCookbook`)
- `apps/web/src/routes/api/meal-plan/{+server,[id]/+server}.ts` (`assertRecipeReadable` IDOR fix)
- `apps/web/src/routes/api/shopping-lists/[id]/optimize/+server.ts` + **NEW** `apps/web/src/routes/api/shopping-lists/[id]/add-recipe/+server.ts`
- `apps/web/src/routes/api/recipes/{+server,[id]/+server}.ts`
- **NEW** `apps/web/src/routes/api/logs/[id]/save-to-cookbook/+server.ts`
- **NEW** `apps/web/src/routes/api/cookbooks/{+server,[id]/+server,[id]/recipes/+server,[id]/recipes/[recipeId]/+server,[id]/revisions/+server,[id]/revisions/[rev]/rollback/+server,[id]/shares/+server,[id]/shares/[shareId]/+server}.ts`
- **NEW** `apps/web/src/routes/api/share/cookbooks/[token]/{+server,image/+server,fork/+server}.ts`
- **NEW** `apps/web/src/routes/api/dish-families/{+server,[id]/+server}.ts`
- **NEW** `apps/web/src/routes/api/recipes/[id]/{revisions/+server,revisions/[rev]/rollback/+server,bindings/+server,bindings/[ingredientId]/+server,fork/+server}.ts`

### Phase 2C — AI Canonicalizer, Recipe Hunter, URL Importer & Store Matcher (Disjoint Owner)
- **NEW** `apps/agents/src/{canonicalizer,recipe-hunter,store-matcher,tools-cookbook}.ts`
- `apps/agents/src/runner.ts` (safe contiguous parallel read-only tool execution)
- `apps/agents/docs/profiles/{kitchen-chat,meal-planner}.md`, `apps/agents/docs/tools/research.md` + **NEW** `apps/agents/docs/profiles/{recipe-canonicalizer,recipe-hunter}.md`, `apps/agents/docs/tools/cookbook.md`
- `apps/web/src/lib/server/recipes.ts` (URL importer upgrade), `apps/web/src/routes/api/recipes/import-url/+server.ts`
- **NEW** `apps/web/src/routes/api/recipes/[id]/{promote/analyze/stream/+server,promote/commit/+server,match-stores/+server}.ts`
- **NEW** `apps/web/src/routes/api/recipes/hunt/{stream/+server,import-batch/+server}.ts`

### Phase 2D — Backend Registration Glue (Quick Single Owner)
- `apps/agents/src/tools.ts` (register `tools-food-log.ts` & `tools-cookbook.ts`, enforce `assertAtomicProductCandidate`, `onConflictDoUpdate` on `product_store_listings`, `status = 'active'` in `search_catalog`, fix `recipe_search` tenant filter)
- `apps/agents/src/app.ts` (mount `/api/recipes/canonicalize`, `/api/recipes/hunt/stream`, `/api/recipes/:id/match-stores`, pass `{ background: true }` cleanly)

### Phase 3A — Food Log, Photo & Mobile `/m` Log Breakdown UI (Disjoint Owner)
- **NEW** `apps/web/src/lib/client/meal-breakdown-api.ts`
- **NEW** `apps/web/src/lib/components/log/{MealBreakdownStudio,MealComponentRow,ComponentMatchPopover,SaveMealToCookbookModal}.svelte`
- **NEW** `apps/web/src/routes/m/_components/ComponentPickerSheet.svelte`
- `apps/web/src/routes/(app)/log/+page.svelte`, `apps/web/src/routes/(app)/chat/+page.svelte` (hydrate `log_meal_capture`), `apps/web/src/lib/components/PlatePhotoModal.svelte`
- `apps/web/src/routes/m/{+page.svelte,_lib/types.ts,_components/LogEditSheet.svelte,_components/PlatePhotoSheet.svelte}`

### Phase 3B — Cookbooks Hub, Recipe Detail, Wiki, Cook Mode, Share & Mobile `/m` Cookbook UI (Disjoint Owner)
- `packages/ui/src/index.ts` + **NEW** `packages/ui/src/components/RecipeCard.svelte`
- **NEW** `apps/web/src/lib/client/cookbooks-api.ts`
- **NEW** `apps/web/src/lib/components/cookbooks/{CookbooksHub,CategoryFamilyTree,CookbookEditorModal,CookbookShareModal,PlanRecipePickerDialog,WeekShoppingPreviewDialog,RecipeIngredientsPanel,RecipeInstructionsPanel,CookModeOverlay,RecipeWikiPanel,WikiHistoryDrawer,RecipeVariantsPanel}.svelte`
- `apps/web/src/routes/(app)/meals/+page.svelte` + **NEW** `apps/web/src/routes/(app)/meals/recipes/[id]/+page.svelte`
- **NEW** `apps/web/src/routes/share/cookbook/[token]/+page.svelte`
- `apps/web/src/routes/m/+layout.svelte` (add `Cookbook` bottom-nav tab) + **NEW** `apps/web/src/routes/m/cookbook/+page.svelte`, `apps/web/src/routes/m/recipes/[id]/+page.svelte`

### Phase 3C — Streaming AI Modals & Job Queue UI (Disjoint Owner)
- **NEW** `apps/web/src/lib/components/cookbooks/{PromoteToGlobalModal,RecipeDiscoveryModal,LocalStoreMatcherModal}.svelte`
- `apps/web/src/lib/components/JobQueueDrawer.svelte` (`linkLabel` + `/meals/recipes/${entityId}` deep links)

### Phase 3D — UI Wiring & Compile Gate (Quick Single Owner)
- Mount 3C modals (`PromoteToGlobalModal`, `RecipeDiscoveryModal`, `LocalStoreMatcherModal`) into `SaveMealToCookbookModal`, `CookbooksHub`, `/meals/recipes/[id]`, and `RecipeIngredientsPanel`; update `apps/web/src/routes/(app)/+layout.svelte` (`pageTitle` prefix for `/meals/recipes/[id]`); pass `svelte-check` (0 errors/warnings) + `bun --bun run build`.

---

## 8. Conflict-Free Phased `/teamwork` Execution Plan

```mermaid
flowchart TD
    P1["Phase 1: Core Foundation, Security & Shared Contracts<br/>(1 Worker — DB/Migrations, Domain, SSRF/XSS, SSE, Agent DB)"]
    P2A["Phase 2A: Food Log Decomposer & Products<br/>(solidifier v2, photo/voice, food-logs API)"]
    P2B["Phase 2B: Cookbooks, Wiki, Taxonomy & Shares<br/>(cookbooks/recipes/revisions/bindings/shares APIs)"]
    P2C["Phase 2C: AI Canonicalizer, Hunter & Store Matcher<br/>(canonicalizer, recipe-hunter, store-matcher, URL importer)"]
    P2D["Phase 2D: Backend Registration Glue<br/>(1 Worker — tools.ts + app.ts + integration tests)"]
    P3A["Phase 3A: Food Log & Photo UI<br/>(Desktop /log + Mobile /m + SaveToCookbook)"]
    P3B["Phase 3B: Cookbooks, Wiki, Cook Mode & Mobile /m UI<br/>(RecipeCard, /meals, /meals/recipes/id, /m/cookbook, /share)"]
    P3C["Phase 3C: Streaming AI Modals UI<br/>(PromoteToGlobal, RecipeDiscovery, LocalStoreMatcher)"]
    P3D["Phase 3D: UI Wiring & Build Gate<br/>(1 Worker — mount 3C modals, layout, svelte-check + build)"]
    P4["Phase 4: Full Automated Suite, Live Browser E2E QA & Homelab Deploy"]

    P1 --> P2A
    P1 --> P2B
    P1 --> P2C
    P2A --> P2D
    P2B --> P2D
    P2C --> P2D
    P2D --> P3A
    P2D --> P3B
    P2D --> P3C
    P3A --> P3D
    P3B --> P3D
    P3C --> P3D
    P3D --> P4
```

### Mandatory Verification Gates
1. **Phase 1 Gate:** Double consecutive `drizzle-kit push --force` produces zero table/index drops; `bun run test` + `tsc --noEmit` green; unit tests pass for SSR XSS sanitization, SSRF single-label/DNS/redirect blocks, `assertAtomicProductCandidate`, 3-tier unit conversion, per-unit/total locks, cost amortization (`$NaN`-proof), and fingerprinting.
2. **Phase 2D Gate:** Integration tests green for: (a) Tuna Sandwich + 160-cal Pepsi decomposition (2 separate entries, 4 components, zero `HOMEMADE` products, 160 kcal lock preserved, idempotent retry with zero duplicate Pepsi); (b) promoting standalone `product` log to `meal` preserves item #0; (c) copy-on-promote preserves household bindings & strips private data; (d) `409 REVISION_CONFLICT` on stale `expectedRevision` + non-destructive rollback; (e) RBAC/IDOR & public share allowlist tests.
3. **Phase 3D Gate:** `svelte-check` 0 errors / 0 warnings; `bun --bun run build` green; mobile `/m/cookbook` & `/m/recipes/[id]` verified.
4. **Phase 4 Gate (Live QA + Self-Hosted Ship):** Full test suite green, CI/CD green, and live Browser Subagent E2E verification covering the full journey: log *"Tuna Can + 1 tbsp light dukes mayo + 2 eggs on two pieces of wheat bread 100 calories each, one can of pepsi (160 calories)"* -> verify Meal Card + separate Pepsi line -> resolve brand inline -> confirm -> Save as *"Family Tuna Fish Sandwich #1"* -> Promote to Global -> Wiki edit & rollback -> URL import + AI Recipe Hunter -> Match Local Stores -> Add Missing to Shopping List -> Android `/m/cookbook` & Cook Mode check!

---

## 9. Adversarial Shake-Out Hardening Log (27 Defects Caught & Resolved Before Coding)

| # | Severity | Defect Found in Draft 1 | Hardened Fix Locked in v2.0 |
|---|---|---|---|
| 1 | **P0** | SSR Stored XSS in `markdown.ts:15` (naive `<script>` regex) | Strict-allowlist isomorphic HTML sanitizer on SSR & CSR + disable raw HTML in `marked` |
| 2 | **P0** | SSRF to Docker services (`agents`, `meilisearch`, `browser`) + `redirect: 'follow'` | Reject single-label hosts, DNS IP check (`dns.lookup`), shared `safePublicFetch` with manual hops |
| 3 | **P0** | `drizzle-kit push --force` drops out-of-band `schema_data_migrations` & `pg_trgm` indexes | Declare `schema_data_migrations` in `schema.ts`; run `CREATE INDEX IF NOT EXISTS` unconditionally every boot |
| 4 | **P0** | Dual circular FKs (`recipes <-> food_logs`, `recipes <-> cookbook_shares`) | Plain indexed provenance UUIDs on `recipes.sourceFoodLogId` & `forkedViaShareId`; lazy thunks elsewhere |
| 5 | **P0** | `UNIQUE(product_id, chain_slug)` crashes `tools.ts:1215` & overwrites cross-household prices | Two partial unique indexes (`store_id IS NULL` vs `store_id IS NOT NULL`) + normalized `onConflictDoUpdate` |
| 6 | **P0** | Pooled `pg_advisory_lock`, cold-boot crash before wait loop, missing `@meal-plan/domain` dep, no default cookbook on signup | Dedicated `max: 1` lock session, wait loop before `pre-migrate`, add dep + `bun.lock`, `ensureDefaultHouseholdCookbook` in `/api/auth/register` |
| 7 | **P0** | Concurrent Wiki/Recipe edits collide on `UNIQUE(recipe_id, revision_number)` | Mandatory `expectedRevision` + `SELECT ... FOR UPDATE` -> `409 REVISION_CONFLICT` |
| 8 | **P0** | `solidify_log` retry/re-research duplicates Pepsi sibling row + concurrent duplicate Product Cards | `(capture_group_id, capture_group_index)` partial unique upsert, transactional Stage D, single-flight coalescer, `background: true` fix |
| 9 | **P0** | Copy-on-promote vs flip-in-place ambiguity leaks family tweaks & breaks ownership | Explicit copy-on-promote (`H1` stays household, sanitized `G1` inserted, bindings cloned) + DB `CHECK`s & PG trigger |
| 10 | **P0** | Per-unit lock (`100 cal each`) fails on qty change + existing forms lock all macros on slot edit | Structured `{ mode: 'total' \| 'per_unit', value }` locks on `food_log_items` + dirty-only PATCH |
| 11 | **P0** | Promoting standalone `product` log to `meal` wipes item #0 | Transactionally materialize existing log as `food_log_items` row #0 before inserting row #1 |
| 12 | **P0** | Plate Photo (`/api/logs/photo`) & Voice Mode bypassed meal decomposition | Unified `PlatePhotoModal`/`Sheet` meal-group toggle + fast `<2s` async Voice path + `chat/+page.svelte` trace hydration |
| 13 | **P0** | Android mobile `/m` had zero navigation to Cookbooks/Recipes/Cook Mode | Add `Cookbook` tab to `/m/+layout.svelte` + `/m/cookbook` & `/m/recipes/[id]` wrapper routes |
| 14 | **P0** | Missing RBAC, existing `products`/`meal-plan` IDORs, `ON DELETE CASCADE` wiping bindings, Meili global leak | Full RBAC matrix, soft-archive products + `ON DELETE RESTRICT`, `assertRecipeReadable`, clean Global Meili docs |
| 15 | **P0** | Missing `X-Accel-Buffering: no`, 60s timeout kills, zero abort propagation, `\r\n` SSE bug | Shared `createSseResponse()` with 10s keepalive, signal plumbing, 145s handoff, `\r\n`-safe reader |
| 16 | **P0** | Phase 2/3 parallel worker shared-file merge collisions & wrong DAG edge | Re-layered into Phase 1 -> 2A/2B/2C -> 2D -> 3A/3B/3C -> 3D -> 4 with 100% disjoint ownership |
| 17 | **P1** | Public `/share/cookbook/[token]` image proxy returns 401 | Scoped `GET /api/share/cookbooks/[token]/image?recipeId=...` + `Referrer-Policy: no-referrer` + allowlist DTO |
| 18 | **P1** | Offline no-AI decomposition, restaurant combo atomicity, SKU false positives, tweaked saved recipes | `heuristicDecomposeCapture`, restaurant-combo rules, refined `assertAtomicProductCandidate`, `recipeMatch.modifications[]` |
| 19 | **P1** | Stage B partial failure & `findProductImage` double-hit timeout | `Promise.allSettled`, 30s per-item budget, 5s Stage B image cap, granular unresolved fallback |
| 20 | **P1** | Day-1 empty Global Cookbook & unresolved (`productId=null`) promotion | Lock `distinct_dish` when Global empty, editable Global Title, persist null-product items via `fallback*` |
| 21 | **P1** | Bulk Recipe Hunter Kagi 24s double-timeout + Playwright `browser` pool starvation | Disable Layers 4–5 during bulk `hunt/stream`, 6s/URL + 45s cap, Kagi single-failure short-circuit |
| 22 | **P1** | Cost-per-serving `$NaN` or `$5.49/tbsp` when package size is null (plus duplicate schema columns) | Strict 3-step amortization -> `null` when unknown, `costCoverage.isPartial`, `Number.isFinite` `formatCents`, removed dup columns |
| 23 | **P1** | 3-tier unit conversion drift (`servingSizeText` vs default `100g` `servingWeightGrams`) | Tiered exact-unit -> mass/volume -> safe fallback resolver |
| 24 | **P1** | `/log` competing editors, polling draft clobbering, wrong `job-finished` event property | Unified edit trigger for `meal`, `item?.id`-keyed draft state, `detail?.jobType` filter |
| 25 | **P1** | Cook Mode timer drift, Wake Lock throws, `pantry_items` text-only schema | Wall-clock `endsAtMs` timers, `visibilitychange` Wake Lock re-acquire, explicit Pantry quick-steps |
| 26 | **P1** | 4 drifted background-agent blocklists + `apps/agents/src/db.ts` `runSafe()` 5s blackhole + `servings.ts` missing macros | Single `@meal-plan/ai` `isBackgroundAgent()`, `isDbUnavailableError` check, `sugarG/saturatedFatG/cholesterolMg` in `servings.ts` |
| 27 | **P2** | `runner.ts` mixed read/write parallel ordering, `dish_families` cycle/stale subtree, duplicate default cookbooks | Contiguous stateless read runs only, cycle check + atomic path rewrite, `is_default` partial unique indexes |


---

## 10. Personal Profile, Account-Synced Theme & Clinical Target Engine (Added per User Request)

### 10.1 Clinical Nutrition Engine Upgrades (`packages/domain/src/nutrition.ts`)
- **Adult BMR:** Auto-selects **Katch-McArdle** (`370 + 21.6 × LBM_kg`) when optional `bodyFatPct` is provided, else **Mifflin-St Jeor (1990)** (gold-standard clinical accuracy per AND/EAL).
- **Lean/Adjusted-Mass Protein Targeting (ISSN / Academy of Nutrition & Dietetics):** Prevents over-prescribing protein at higher BMIs by targeting `2.0–2.2 g/kg LBM` when `bodyFatPct` is known, or reference/adjusted body weight (BMI 25 cap when `BMI > 27`) at `1.65–1.85 g/kg`, bounded within IOM AMDR (`10–35%` kcal, high-satiety floor).
- **Pediatric Safety (NASEM / IOM 2023 DRI EER):** Growth-positive EER by age/sex/height/weight/activity for `< 18` or `isChild`; deficit/weight-loss mode strictly disabled.
- **Clinical Guardrails & Citations:** Safe calorie floors (`1,200 F / 1,500 M`), AHA added sugar (`≤25g F / ≤36g M / ≤25g kids`) & sodium (`≤2,300mg` adults) limits, IOM fiber targets (`14g / 1,000 kcal`), projected weekly pace (`~0.6 lb/wk` slow cut, `~1.0 lb/wk` moderate cut, `+0.5 lb/wk` lean gain), and structured `methodology` metadata (`formulaUsed`, `proteinBasis`, `citations[]`) surfaced transparently in UI.
- **Optional Clinician / Custom Target Override:** Users can lock custom calorie/macro targets (e.g., prescribed by doctor/RD) or 1-click reset to formula-computed targets.

### 10.2 Account-Synced Per-User Theme & Personal Profile UI (Shipped in Phase 3D)
- **Per-User Theme Sync:** Root `+layout.svelte` hydrates `ThemePreference` from authenticated `users.themePreference` (`GET /api/auth/me`) and persists changes via `PATCH /api/auth/me` (following each user across desktop & Android phone!). Remove duplicate `"Appearance & Theme"` card from `settings/family/+page.svelte` so theme is clearly personal, never a household/backend setting.
- **New `/settings/profile` ("My Profile & Goals") + Direct Profile Menu & Mobile `/m` Link:**
  - Personal Theme Picker (Light / Dark / System + palette) synced to user account.
  - **Unit System Toggle** (`US Imperial: ft/in, lbs` | `Metric: cm, kg`) persisted per user.
  - Biometrics & Activity cards (age, biological sex, height in `ft/in` or `cm`, weight in `lbs` or `kg`, optional `Body Fat %`, concrete Activity Level descriptors).
  - Live **BMR → TDEE → Daily Target** clinical calculator preview with macro split, projected weekly pace, medical methodology citations, optional custom override, and quick weigh-in sync.
  - Subtle dismissible Dashboard CTA when a member is still on default signup stats (*"Set your stats & goal →"*).
