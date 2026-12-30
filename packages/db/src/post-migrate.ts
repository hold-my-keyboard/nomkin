/**
 * Phase C — Post-Migration Extensions, Triggers, Backfills & Bounded Meilisearch Sync
 * (`bun src/post-migrate.ts`)
 *
 * Runs AFTER `drizzle-kit push --force` under a dedicated single-session (`max: 1`)
 * Postgres advisory lock (`88421001`).
 *
 * 1. UNCONDITIONAL every boot (never skipped by `schema_data_migrations`, because
 *    `drizzle-kit push --force` can drop/miss out-of-band PG triggers & trigram/GIN indexes):
 *    - `CREATE EXTENSION IF NOT EXISTS pg_trgm`
 *    - Custom trigram/prefix/GIN indexes on `recipes` and `dish_families`
 *    - Trigger `enforce_global_recipe_ingredient_no_product()` preventing `default_product_id`
 *      on global recipes (`scope = 'global'`).
 * 2. ONE-TIME idempotent transactional data migrations tracked in `schema_data_migrations`:
 *    - Seed baseline `dish_families` taxonomy
 *    - Seed `Global Master Cookbook` + default Household Cookbook (rev #1) per household
 *    - Backfill existing `recipes` -> `recipe_ingredients`, `cookbook_recipes`, `recipe_revisions` #1,
 *      fingerprints & household bindings
 *    - Backfill `food_logs.entry_kind`
 *    - Backfill `households.country_code = 'US'` for pre-existing households
 *    - Non-destructively quarantine legacy `HOMEMADE / ASSEMBLED` products (`status = 'quarantined'`)
 * 3. Bounded Meilisearch sync (`< 8s` hard cap, well inside Docker's 30s healthcheck):
 *    - `ensureMeiliIndexes()` -> prune quarantined products -> bulk index active recipes & dish_families.
 */

import {
  computeRecipeFingerprint,
  normalizeCanonicalIngredientKey,
  parseTypedIngredientLine,
} from '@meal-plan/domain'
import postgres from 'postgres'
import {
  MEILI_INDEXES,
  createMeiliClient,
  ensureMeiliIndexes,
  type DishFamilySearchDocument,
  type RecipeSearchDocument,
} from './meilisearch'
import { MIGRATION_ADVISORY_LOCK_KEY } from './pre-migrate'
import { SEED_EXERCISE_CATALOG } from './seed-exercises'
import { BASELINE_DISH_FAMILIES } from './seed-taxonomy'

function slugify(input: string, fallback: string): string {
  const s = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72)
  return s || fallback
}

async function hasMigration(sql: postgres.Sql, id: string): Promise<boolean> {
  const rows = await sql`SELECT 1 FROM schema_data_migrations WHERE id = ${id} LIMIT 1`
  return rows.length > 0
}

async function ensureUnconditionalPgObjects(sql: postgres.Sql): Promise<void> {
  let hasTrgm = false
  try {
    await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`
    hasTrgm = true
  } catch (err) {
    console.warn(
      '[post-migrate] pg_trgm extension unavailable (continuing without trigram indexes):',
      err instanceof Error ? err.message : String(err),
    )
  }

  if (hasTrgm) {
    await sql`
      CREATE INDEX IF NOT EXISTS recipes_title_trgm_idx
      ON recipes USING gin (title gin_trgm_ops)
    `.catch(() => {})
    await sql`
      CREATE INDEX IF NOT EXISTS dish_families_name_trgm_idx
      ON dish_families USING gin (name gin_trgm_ops)
    `.catch(() => {})
  }

  await sql`
    CREATE INDEX IF NOT EXISTS dish_families_path_prefix_idx
    ON dish_families (path text_pattern_ops)
  `.catch(() => {})

  await sql`
    CREATE INDEX IF NOT EXISTS recipes_core_keys_gin_idx
    ON recipes USING gin (ingredient_core_keys)
  `.catch(() => {})

  await sql`
    CREATE TABLE IF NOT EXISTS family_messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      from_member_id uuid REFERENCES household_members(id) ON DELETE SET NULL,
      to_member_id uuid REFERENCES household_members(id) ON DELETE CASCADE,
      from_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      sender_kind text NOT NULL DEFAULT 'member',
      category text NOT NULL DEFAULT 'note',
      body text NOT NULL,
      linked_href text,
      read_at timestamp with time zone,
      created_at timestamp with time zone NOT NULL DEFAULT now()
    )
  `

  await sql`
    CREATE INDEX IF NOT EXISTS family_messages_household_to_idx
    ON family_messages (household_id, to_member_id, created_at)
  `.catch(() => {})

  await sql`
    CREATE INDEX IF NOT EXISTS family_messages_household_created_idx
    ON family_messages (household_id, created_at)
  `.catch(() => {})

  await sql`
    CREATE INDEX IF NOT EXISTS agent_conversations_household_user_idx
    ON agent_conversations (household_id, user_id, kind, updated_at)
  `.catch(() => {})

  await sql`
    ALTER TABLE agent_conversations
    ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'private'
  `.catch(() => {})

  await sql`
    CREATE INDEX IF NOT EXISTS agent_conversations_household_visibility_idx
    ON agent_conversations (household_id, kind, visibility, updated_at)
  `.catch(() => {})

  await sql`
    ALTER TABLE agent_messages
    ADD COLUMN IF NOT EXISTS sender_user_id uuid REFERENCES users(id) ON DELETE SET NULL
  `.catch(() => {})

  await sql`
    ALTER TABLE agent_messages
    ADD COLUMN IF NOT EXISTS sender_member_id uuid REFERENCES household_members(id) ON DELETE SET NULL
  `.catch(() => {})

  await sql`
    ALTER TABLE agent_messages
    ADD COLUMN IF NOT EXISTS sender_display_name text
  `.catch(() => {})

  await sql`
    CREATE TABLE IF NOT EXISTS bug_reports (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      reporter_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      reporter_member_id uuid REFERENCES household_members(id) ON DELETE SET NULL,
      reporter_display_name text,
      title text NOT NULL,
      description text NOT NULL,
      repro_steps text,
      expected_behavior text,
      actual_behavior text,
      page_url text,
      severity text NOT NULL DEFAULT 'medium',
      category text NOT NULL DEFAULT 'other',
      status text NOT NULL DEFAULT 'open',
      conversation_id uuid REFERENCES agent_conversations(id) ON DELETE SET NULL,
      github_issue_url text,
      metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamp with time zone NOT NULL DEFAULT now(),
      updated_at timestamp with time zone NOT NULL DEFAULT now()
    )
  `.catch(() => {})

  await sql`
    CREATE INDEX IF NOT EXISTS bug_reports_household_status_idx
    ON bug_reports (household_id, status, created_at)
  `.catch(() => {})

  await sql`
    CREATE INDEX IF NOT EXISTS bug_reports_status_created_idx
    ON bug_reports (status, created_at)
  `.catch(() => {})

  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uidx
    ON users (lower(email))
  `.catch(() => {})

  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS products_global_external_id_uidx
    ON products (external_id)
    WHERE household_id IS NULL AND external_id IS NOT NULL
  `.catch(() => {})

  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS products_household_external_id_uidx
    ON products (household_id, external_id)
    WHERE household_id IS NOT NULL AND external_id IS NOT NULL
  `.catch(() => {})

  await sql`
    CREATE OR REPLACE FUNCTION set_recipes_updated_at()
    RETURNS trigger AS $$
    BEGIN
      NEW.updated_at := now();
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
  `.catch(() => {})

  await sql`
    DROP TRIGGER IF EXISTS trg_recipes_set_updated_at ON recipes
  `.catch(() => {})

  await sql`
    CREATE TRIGGER trg_recipes_set_updated_at
    BEFORE UPDATE ON recipes
    FOR EACH ROW
    EXECUTE FUNCTION set_recipes_updated_at()
  `.catch(() => {})

  // Trigger enforcing Global recipes NEVER store a household/brand default_product_id
  await sql`
    CREATE OR REPLACE FUNCTION enforce_global_recipe_ingredient_no_product()
    RETURNS trigger AS $$
    DECLARE
      parent_scope text;
    BEGIN
      IF NEW.default_product_id IS NOT NULL THEN
        SELECT scope INTO parent_scope FROM recipes WHERE id = NEW.recipe_id;
        IF parent_scope = 'global' THEN
          RAISE EXCEPTION 'Global recipes cannot bind default_product_id directly; use household_recipe_bindings instead.'
            USING ERRCODE = '23514';
        END IF;
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
  `

  await sql`
    DROP TRIGGER IF EXISTS trg_enforce_global_recipe_ingredient_no_product ON recipe_ingredients
  `
  await sql`
    CREATE TRIGGER trg_enforce_global_recipe_ingredient_no_product
    BEFORE INSERT OR UPDATE ON recipe_ingredients
    FOR EACH ROW
    EXECUTE FUNCTION enforce_global_recipe_ingredient_no_product()
  `
}

async function seedTaxonomyStep(sql: postgres.Sql): Promise<void> {
  const id = '2026_12_seed_baseline_dish_families_v1'
  if (await hasMigration(sql, id)) return

  await sql.begin(async (tx) => {
    const slugToId = new Map<string, string>()

    // Insert top-level categories first (depth 0), then children (depth 1)
    const ordered = [...BASELINE_DISH_FAMILIES].sort((a, b) => a.depth - b.depth || a.sortOrder - b.sortOrder)
    for (const node of ordered) {
      const parentId = node.parentSlug ? (slugToId.get(node.parentSlug) ?? null) : null
      const rows = await tx.unsafe<Array<{ id: string }>>(
        `INSERT INTO dish_families (
           parent_id, node_kind, slug, path, depth, name, aliases, description, icon, sort_order, is_system
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
         ON CONFLICT (slug) DO NOTHING
         RETURNING id`,
        [
          parentId,
          node.nodeKind,
          node.slug,
          node.path,
          node.depth,
          node.name,
          JSON.stringify(node.aliases),
          node.description,
          node.icon,
          node.sortOrder,
          node.isSystem,
        ],
      )
      if (rows[0]?.id) {
        slugToId.set(node.slug, rows[0].id)
      } else {
        const existing = await tx.unsafe<Array<{ id: string }>>(
          `SELECT id FROM dish_families WHERE slug = $1 LIMIT 1`,
          [node.slug],
        )
        if (existing[0]?.id) slugToId.set(node.slug, existing[0].id)
      }
    }

    await tx.unsafe(
      `INSERT INTO schema_data_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`,
      [id],
    )
  })
  console.log('[post-migrate] Seeded baseline dish_families taxonomy.')
}

async function seedDefaultCookbooksStep(sql: postgres.Sql): Promise<void> {
  const id = '2026_12_seed_default_cookbooks_v1'
  if (await hasMigration(sql, id)) return

  await sql.begin(async (tx) => {
    // 1. Global Master Cookbook
    const existingGlobal = await tx.unsafe<Array<{ id: string }>>(
      `SELECT id FROM cookbooks WHERE scope = 'global' AND is_default = true AND archived_at IS NULL LIMIT 1`,
    )
    if (!existingGlobal[0]) {
      const [globalBook] = await tx.unsafe<Array<{ id: string; title: string; wiki_markdown: string }>>(
        `INSERT INTO cookbooks (
           scope, household_id, slug, title, description, wiki_markdown, visibility, is_default, current_revision
         )
         VALUES (
           'global', NULL, 'global-official-cookbook', 'Global Official Cookbook',
           'Store-agnostic community and canonical recipes curated for every family.',
           '# Global Official Cookbook\n\nCanonical recipes stay brand-free so every household can bind them to their own local stores.',
           'public_homelab', true, 1
         )
         ON CONFLICT DO NOTHING
         RETURNING id, title, wiki_markdown`,
      )
      if (globalBook) {
        await tx.unsafe(
          `INSERT INTO cookbook_revisions (
             cookbook_id, revision_number, author_type, change_type, summary, snapshot_json, wiki_markdown
           )
           VALUES ($1, 1, 'system', 'create', 'Initial Global Official Cookbook', $2::jsonb, $3)
           ON CONFLICT (cookbook_id, revision_number) DO NOTHING`,
          [
            globalBook.id,
            JSON.stringify({ title: globalBook.title, scope: 'global' }),
            globalBook.wiki_markdown,
          ],
        )
      }
    }

    // 2. Default Household Cookbook for every existing household
    const allHouseholds = await tx.unsafe<Array<{ id: string; name: string }>>(
      `SELECT id, name FROM households`,
    )
    for (const hh of allHouseholds) {
      const existingHh = await tx.unsafe<Array<{ id: string }>>(
        `SELECT id FROM cookbooks
         WHERE household_id = $1 AND scope = 'household' AND is_default = true AND archived_at IS NULL
         LIMIT 1`,
        [hh.id],
      )
      if (existingHh[0]) continue

      const title = `${hh.name} Family Cookbook`
      const wiki = `# ${title}\n\nYour household's favorite meals, tweaks, and store-bound recipes.`
      const [book] = await tx.unsafe<Array<{ id: string }>>(
        `INSERT INTO cookbooks (
           scope, household_id, slug, title, description, wiki_markdown, visibility, is_default, current_revision
         )
         VALUES ($1, $2, $3, $4, $5, $6, 'household', true, 1)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [
          'household',
          hh.id,
          'family-cookbook',
          title,
          `Default recipe collection for ${hh.name}.`,
          wiki,
        ],
      )
      if (book) {
        await tx.unsafe(
          `INSERT INTO cookbook_revisions (
             cookbook_id, revision_number, author_type, change_type, summary, snapshot_json, wiki_markdown
           )
           VALUES ($1, 1, 'system', 'create', 'Initial Family Cookbook', $2::jsonb, $3)
           ON CONFLICT (cookbook_id, revision_number) DO NOTHING`,
          [book.id, JSON.stringify({ title, scope: 'household', householdId: hh.id }), wiki],
        )
      }
    }

    await tx.unsafe(
      `INSERT INTO schema_data_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`,
      [id],
    )
  })
  console.log('[post-migrate] Seeded Global Master & default Household cookbooks.')
}

async function backfillRecipesStep(sql: postgres.Sql): Promise<void> {
  const id = '2026_12_backfill_recipes_ingredients_revisions_v1'
  if (await hasMigration(sql, id)) return

  await sql.begin(async (tx) => {
    const globalBookRows = await tx.unsafe<Array<{ id: string }>>(
      `SELECT id FROM cookbooks WHERE scope = 'global' AND is_default = true AND archived_at IS NULL LIMIT 1`,
    )
    const globalCookbookId = globalBookRows[0]?.id ?? null

    const hhBooks = await tx.unsafe<Array<{ id: string; household_id: string }>>(
      `SELECT id, household_id FROM cookbooks WHERE scope = 'household' AND is_default = true AND archived_at IS NULL`,
    )
    const hhBookByHhId = new Map<string, string>()
    for (const b of hhBooks) hhBookByHhId.set(b.household_id, b.id)

    const existingRecipes = await tx.unsafe<
      Array<{
        id: string
        household_id: string | null
        scope: 'global' | 'household'
        slug: string | null
        title: string
        servings: number
        ingredients_json: Array<{ name: string; amount: string; grams?: number; productId?: string }> | null
        steps_json: string[] | null
        wiki_markdown: string | null
        calories_per_serving: number
        protein_per_serving_g: number
        carbs_per_serving_g: number
        fat_per_serving_g: number
        fiber_per_serving_g: number
      }>
    >(
      `SELECT id, household_id, scope, slug, title, servings, ingredients_json, steps_json, wiki_markdown,
              calories_per_serving, protein_per_serving_g, carbs_per_serving_g, fat_per_serving_g, fiber_per_serving_g
       FROM recipes`,
    )

    const activeProducts = await tx.unsafe<Array<{ id: string }>>(
      `SELECT id FROM products WHERE status = 'active'`,
    )
    const activeProductIds = new Set(activeProducts.map((p) => p.id))

    for (const rec of existingRecipes) {
      const legacyIngs = Array.isArray(rec.ingredients_json) ? rec.ingredients_json : []
      const existingIngCount = await tx.unsafe<Array<{ cnt: string }>>(
        `SELECT count(*)::text AS cnt FROM recipe_ingredients WHERE recipe_id = $1`,
        [rec.id],
      )

      const parsedForFp: Array<{ canonicalName: string; canonicalKey: string; isStaple: boolean; isOptional: boolean }> = []

      if (Number(existingIngCount[0]?.cnt ?? 0) === 0 && legacyIngs.length > 0) {
        for (let idx = 0; idx < legacyIngs.length; idx++) {
          const item = legacyIngs[idx]!
          const line = item.amount && item.amount !== '1' ? `${item.amount} ${item.name}` : item.name
          const parsed = parseTypedIngredientLine(line)
          const canonicalKey = parsed.canonicalKey || normalizeCanonicalIngredientKey(item.name) || 'ingredient'
          const validProductId =
            item.productId && activeProductIds.has(item.productId) ? item.productId : null
          const defaultProductId = rec.scope === 'household' ? validProductId : null

          const [insertedIng] = await tx.unsafe<Array<{ id: string }>>(
            `INSERT INTO recipe_ingredients (
               recipe_id, sort_order, canonical_name, canonical_key,
               quantity, quantity_max, unit, amount_text, package_size_text,
               grams, prep_note, is_optional, is_staple, default_product_id
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
             RETURNING id`,
            [
              rec.id,
              idx,
              parsed.canonicalName || item.name,
              canonicalKey,
              parsed.quantity,
              parsed.quantityMax,
              parsed.unit,
              item.amount || parsed.amountText || '1',
              parsed.packageSizeText,
              typeof item.grams === 'number' && Number.isFinite(item.grams) ? item.grams : parsed.grams,
              parsed.prepNote,
              parsed.isOptional,
              parsed.isStaple,
              defaultProductId,
            ],
          )

          if (insertedIng && rec.household_id && validProductId) {
            await tx.unsafe(
              `INSERT INTO household_recipe_bindings (
                 household_id, recipe_id, recipe_ingredient_id, product_id, binding_source
               )
               VALUES ($1, $2, $3, $4, 'user_selected')
               ON CONFLICT (household_id, recipe_ingredient_id) DO NOTHING`,
              [rec.household_id, rec.id, insertedIng.id, validProductId],
            )
          }

          parsedForFp.push({
            canonicalName: parsed.canonicalName || item.name,
            canonicalKey,
            isStaple: parsed.isStaple,
            isOptional: parsed.isOptional,
          })
        }
      } else {
        const dbIngs = await tx.unsafe<
          Array<{ canonical_name: string; canonical_key: string; is_staple: boolean; is_optional: boolean }>
        >(
          `SELECT canonical_name, canonical_key, is_staple, is_optional FROM recipe_ingredients WHERE recipe_id = $1`,
          [rec.id],
        )
        for (const r of dbIngs) {
          parsedForFp.push({
            canonicalName: r.canonical_name,
            canonicalKey: r.canonical_key,
            isStaple: r.is_staple,
            isOptional: r.is_optional,
          })
        }
      }

      const fp = computeRecipeFingerprint(parsedForFp)
      const nextSlug = rec.slug || `${slugify(rec.title, 'recipe')}-${rec.id.slice(0, 6)}`

      await tx.unsafe(
        `UPDATE recipes
         SET slug = COALESCE(slug, $2),
             ingredient_fingerprint = $3,
             anchor_fingerprint = $4,
             ingredient_core_keys = $5::jsonb,
             updated_at = COALESCE(updated_at, now())
         WHERE id = $1`,
        [
          rec.id,
          nextSlug,
          fp.ingredientFingerprint,
          fp.anchorFingerprint,
          JSON.stringify(fp.coreKeys),
        ],
      )

      // Link to default cookbook
      const targetCookbookId =
        rec.scope === 'global'
          ? globalCookbookId
          : rec.household_id
            ? (hhBookByHhId.get(rec.household_id) ?? null)
            : null
      if (targetCookbookId) {
        await tx.unsafe(
          `INSERT INTO cookbook_recipes (cookbook_id, recipe_id, sort_order)
           VALUES ($1, $2, 0)
           ON CONFLICT (cookbook_id, recipe_id) DO NOTHING`,
          [targetCookbookId, rec.id],
        )
      }

      // Seed initial revision #1
      await tx.unsafe(
        `INSERT INTO recipe_revisions (
           recipe_id, revision_number, author_type, change_type, summary, snapshot_json, wiki_markdown
         )
         VALUES ($1, 1, 'system', 'create', 'Initial backfill snapshot', $2::jsonb, $3)
         ON CONFLICT (recipe_id, revision_number) DO NOTHING`,
        [
          rec.id,
          JSON.stringify({
            title: rec.title,
            servings: rec.servings,
            stepsJson: rec.steps_json ?? [],
            ingredientsJson: legacyIngs,
            caloriesPerServing: rec.calories_per_serving,
            proteinPerServingG: rec.protein_per_serving_g,
            carbsPerServingG: rec.carbs_per_serving_g,
            fatPerServingG: rec.fat_per_serving_g,
            fiberPerServingG: rec.fiber_per_serving_g,
          }),
          rec.wiki_markdown ?? '',
        ],
      )
    }

    await tx.unsafe(
      `INSERT INTO schema_data_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`,
      [id],
    )
  })
  console.log('[post-migrate] Backfilled existing recipes -> ingredients, cookbooks, revisions & fingerprints.')
}

async function backfillFoodLogEntryKindStep(sql: postgres.Sql): Promise<void> {
  const id = '2026_12_backfill_food_logs_entry_kind_v1'
  if (await hasMigration(sql, id)) return

  await sql.begin(async (tx) => {
    await tx.unsafe(`
      UPDATE food_logs
      SET entry_kind = CASE
        WHEN recipe_id IS NOT NULL THEN 'recipe'
        WHEN product_id IS NOT NULL THEN 'product'
        ELSE 'quick_manual'
      END
      WHERE entry_kind = 'quick_manual'
        AND (recipe_id IS NOT NULL OR product_id IS NOT NULL)
    `)
    await tx.unsafe(
      `INSERT INTO schema_data_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`,
      [id],
    )
  })
  console.log('[post-migrate] Backfilled food_logs.entry_kind.')
}

async function backfillHouseholdCountryCodeStep(sql: postgres.Sql): Promise<void> {
  const id = '2026-12-21-backfill-household-country-us'
  if (await hasMigration(sql, id)) return

  await sql.begin(async (tx) => {
    await tx.unsafe(`
      UPDATE households
      SET country_code = 'US'
      WHERE country_code IS NULL
    `)
    await tx.unsafe(
      `INSERT INTO schema_data_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`,
      [id],
    )
  })
  console.log('[post-migrate] Backfilled households.country_code = US for existing households.')
}

async function quarantineLegacyAssembledProductsStep(sql: postgres.Sql): Promise<string[]> {
  const id = '2026_12_quarantine_legacy_assembled_products_v1'
  if (await hasMigration(sql, id)) {
    const alreadyQuarantined = await sql<Array<{ id: string }>>`
      SELECT id FROM products WHERE status <> 'active' LIMIT 2000
    `
    return alreadyQuarantined.map((r) => r.id)
  }

  let quarantinedIds: string[] = []
  await sql.begin(async (tx) => {
    const updated = await tx.unsafe<Array<{ id: string }>>(
      `UPDATE products
       SET status = 'quarantined',
           quarantine_reason = COALESCE(quarantine_reason, 'legacy_assembled_meal_product'),
           updated_at = now()
       WHERE status = 'active'
         AND (
           lower(coalesce(brand, '')) ~ '^(homemade|home[ -]?made|home[ -]?cooked|assembled|assembled meal|composed meal|custom meal|diy)$'
           OR lower(name) ~ '\\b(homemade|home-made|assembled meal|composed meal|custom meal)\\b'
           OR name LIKE '% + %'
         )
       RETURNING id`,
    )
    quarantinedIds = updated.map((r) => r.id)
    await tx.unsafe(
      `INSERT INTO schema_data_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`,
      [id],
    )
  })
  if (quarantinedIds.length > 0) {
    console.log(`[post-migrate] Quarantined ${quarantinedIds.length} legacy homemade/assembled product(s).`)
  }
  return quarantinedIds
}

async function quarantineBrokenUsdaProductsStep(sql: postgres.Sql): Promise<string[]> {
  const id = '2026_12_15_quarantine_broken_usda_products_v1'
  if (await hasMigration(sql, id)) return []

  let quarantinedIds: string[] = []
  await sql.begin(async (tx) => {
    const updated = await tx.unsafe<Array<{ id: string }>>(
      `UPDATE products
       SET status = 'quarantined',
           quarantine_reason = 'broken_usda_unscaled_or_mg_serving',
           updated_at = now()
       WHERE status = 'active'
         AND source = 'usda'
         AND (
           serving_size_text ~* '\\bmg\\b'
           OR (brand IS NOT NULL AND serving_weight_grams < 50 AND calories >= 400 AND name ~* '\\begg')
           OR (lower(name) = 'bread, fruit' AND calories >= 300)
         )
       RETURNING id`,
    )
    quarantinedIds = updated.map((r) => r.id)
    await tx.unsafe(
      `INSERT INTO schema_data_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`,
      [id],
    )
  })
  if (quarantinedIds.length > 0) {
    console.log(`[post-migrate] Quarantined ${quarantinedIds.length} broken/unscaled USDA product(s).`)
  }
  return quarantinedIds
}

async function runBoundedMeiliSync(sql: postgres.Sql, quarantinedProductIds: string[]): Promise<void> {
  if (process.env.SKIP_MEILI_SYNC === 'true') return

  const deadlineMs = 7_500
  const startedAt = Date.now()
  const remaining = () => Math.max(250, deadlineMs - (Date.now() - startedAt))

  const withTimeout = <T>(p: Promise<T>, label: string): Promise<T> =>
    Promise.race([
      p,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Meilisearch step "${label}" timed out`)), remaining()),
      ),
    ])

  try {
    const client = createMeiliClient()
    await withTimeout(ensureMeiliIndexes(client), 'ensureMeiliIndexes')

    // Prune non-active (quarantined/archived) products from Meilisearch
    if (quarantinedProductIds.length > 0 && remaining() > 500) {
      await withTimeout(
        client.index(MEILI_INDEXES.products).deleteDocuments(quarantinedProductIds),
        'pruneQuarantinedProducts',
      )
    }

    // Bulk index dish_families
    if (remaining() > 1000) {
      const famRows = await sql<
        Array<{
          id: string
          parent_id: string | null
          node_kind: 'category' | 'dish_family'
          slug: string
          path: string
          depth: number
          name: string
          aliases: string[] | null
          description: string | null
          sort_order: number
          recipe_count: string
        }>
      >`
        SELECT
          df.id, df.parent_id, df.node_kind, df.slug, df.path, df.depth, df.name,
          df.aliases, df.description, df.sort_order,
          (SELECT count(*)::text FROM recipes r WHERE r.dish_family_id = df.id AND r.archived_at IS NULL) AS recipe_count
        FROM dish_families df
        LIMIT 2000
      `
      if (famRows.length > 0) {
        const docs: DishFamilySearchDocument[] = famRows.map((r) => ({
          id: r.id,
          parentId: r.parent_id,
          nodeKind: r.node_kind,
          slug: r.slug,
          path: r.path,
          depth: r.depth,
          name: r.name,
          aliases: Array.isArray(r.aliases) ? r.aliases : [],
          description: r.description,
          sortOrder: r.sort_order,
          recipeCount: Number(r.recipe_count ?? 0),
        }))
        await withTimeout(
          client.index(MEILI_INDEXES.dishFamilies).addDocuments(docs, { primaryKey: 'id' }),
          'indexDishFamilies',
        )
      }
    }

    // Bulk index active recipes (strictly keeping global docs free of private household cookbook IDs)
    if (remaining() > 1000) {
      const recRows = await sql<
        Array<{
          id: string
          scope: 'global' | 'household'
          household_id: string | null
          title: string
          slug: string | null
          summary: string | null
          dish_family_id: string | null
          dish_family_name: string | null
          dish_family_path: string | null
          canonical_recipe_id: string | null
          origin_type: RecipeSearchDocument['originType']
          source_name: string | null
          ingredient_fingerprint: string | null
          anchor_fingerprint: string | null
          ingredient_core_keys: string[] | null
          ingredients_json: Array<{ name: string }> | null
          tags: string[] | null
          allergens: string[] | null
          effort_level: RecipeSearchDocument['effortLevel']
          equipment_tags: string[] | null
          kid_friendly_score: number | null
          prep_minutes: number | null
          cook_minutes: number | null
          calories_per_serving: number
          protein_per_serving_g: number
          fiber_per_serving_g: number
          estimated_cost_per_serving_cents: number | null
          wiki_markdown: string | null
          archived_at: Date | null
          updated_at: Date
        }>
      >`
        SELECT
          r.id, r.scope, r.household_id, r.title, r.slug, r.summary,
          r.dish_family_id, df.name AS dish_family_name, df.path AS dish_family_path,
          r.canonical_recipe_id, r.origin_type, r.source_name,
          r.ingredient_fingerprint, r.anchor_fingerprint, r.ingredient_core_keys,
          r.ingredients_json, r.tags, r.allergens, r.effort_level, r.equipment_tags,
          r.kid_friendly_score, r.prep_minutes, r.cook_minutes,
          r.calories_per_serving, r.protein_per_serving_g, r.fiber_per_serving_g,
          r.estimated_cost_per_serving_cents, r.wiki_markdown, r.archived_at, r.updated_at
        FROM recipes r
        LEFT JOIN dish_families df ON df.id = r.dish_family_id
        WHERE r.archived_at IS NULL
        ORDER BY r.updated_at DESC
        LIMIT 1000
      `

      if (recRows.length > 0) {
        const recipeIds = recRows.map((r) => r.id)
        const links = await sql<Array<{ recipe_id: string; cookbook_id: string; cookbook_scope: string }>>`
          SELECT cr.recipe_id, cr.cookbook_id, c.scope AS cookbook_scope
          FROM cookbook_recipes cr
          INNER JOIN cookbooks c ON c.id = cr.cookbook_id
          WHERE cr.recipe_id = ANY(${recipeIds})
            AND c.archived_at IS NULL
        `
        const cookbooksByRecipe = new Map<string, Array<{ id: string; scope: string }>>()
        for (const l of links) {
          const arr = cookbooksByRecipe.get(l.recipe_id) ?? []
          arr.push({ id: l.cookbook_id, scope: l.cookbook_scope })
          cookbooksByRecipe.set(l.recipe_id, arr)
        }

        const docs: RecipeSearchDocument[] = recRows.map((r) => {
          const linked = cookbooksByRecipe.get(r.id) ?? []
          // Multi-tenant rule: Global docs ONLY include global cookbook IDs!
          const cookbookIds =
            r.scope === 'global'
              ? linked.filter((c) => c.scope === 'global').map((c) => c.id)
              : linked.map((c) => c.id)

          const totalMinutes =
            r.prep_minutes !== null || r.cook_minutes !== null
              ? (r.prep_minutes ?? 0) + (r.cook_minutes ?? 0)
              : null
          const cal = Number(r.calories_per_serving ?? 0)
          const prot = Number(r.protein_per_serving_g ?? 0)
          const proteinPer100Kcal = cal > 0 ? Math.round((prot / cal) * 1000) / 10 : 0

          return {
            id: r.id,
            scope: r.scope,
            householdId: r.scope === 'global' ? null : r.household_id,
            title: r.title,
            slug: r.slug,
            summary: r.summary,
            dishFamilyId: r.dish_family_id,
            dishFamilyName: r.dish_family_name,
            dishFamilyPath: r.dish_family_path,
            canonicalRecipeId: r.canonical_recipe_id,
            cookbookIds,
            originType: r.origin_type,
            sourceName: r.source_name,
            ingredientFingerprint: r.ingredient_fingerprint,
            anchorFingerprint: r.anchor_fingerprint,
            ingredientCoreKeys: Array.isArray(r.ingredient_core_keys) ? r.ingredient_core_keys : [],
            ingredients: Array.isArray(r.ingredients_json) ? r.ingredients_json.map((i) => i.name) : [],
            tags: Array.isArray(r.tags) ? r.tags : [],
            allergens: Array.isArray(r.allergens) ? r.allergens : [],
            effortLevel: r.effort_level,
            equipmentTags: Array.isArray(r.equipment_tags) ? r.equipment_tags : [],
            kidFriendlyScore: r.kid_friendly_score,
            prepMinutes: r.prep_minutes,
            cookMinutes: r.cook_minutes,
            totalMinutes,
            caloriesPerServing: cal,
            proteinPerServingG: prot,
            proteinPer100Kcal,
            fiberPerServingG: Number(r.fiber_per_serving_g ?? 0),
            estimatedCostPerServingCents: r.scope === 'global' ? null : r.estimated_cost_per_serving_cents,
            wikiExcerpt: r.wiki_markdown ? r.wiki_markdown.slice(0, 600) : null,
            archived: Boolean(r.archived_at),
            updatedAtTs: r.updated_at ? new Date(r.updated_at).getTime() : Date.now(),
          }
        })

        await withTimeout(
          client.index(MEILI_INDEXES.recipes).addDocuments(docs, { primaryKey: 'id' }),
          'indexRecipes',
        )
      }
    }

    console.log(`[post-migrate] Bounded Meilisearch sync complete in ${Date.now() - startedAt}ms.`)
  } catch (err) {
    console.warn(
      '[post-migrate] Bounded Meilisearch sync skipped/partial (non-fatal):',
      err instanceof Error ? err.message : String(err),
    )
  }
}

async function seedExercisesStep(sql: ReturnType<typeof postgres>): Promise<void> {
  try {
    for (const ex of SEED_EXERCISE_CATALOG) {
      await sql`
        INSERT INTO exercise_catalog (
          slug, name, category, muscle_group, equipment, met_value, is_bodyweight, kid_friendly, instructions
        )
        VALUES (
          ${ex.slug},
          ${ex.name},
          ${ex.category},
          ${ex.muscleGroup},
          ${ex.equipment},
          ${ex.metValue},
          ${ex.isBodyweight},
          ${ex.kidFriendly},
          ${ex.instructions}
        )
        ON CONFLICT (slug) DO NOTHING
      `
    }
  } catch (err) {
    console.warn('[post-migrate] Exercise seed skipped/partial:', err instanceof Error ? err.message : String(err))
  }
}

async function backfillLegacyAgentMessageSenderUserId(sql: postgres.Sql): Promise<void> {
  const id = 'backfill_legacy_agent_message_sender_user_id_v1'
  if (await hasMigration(sql, id)) return

  await sql.begin(async (tx) => {
    await tx.unsafe(`
      UPDATE agent_messages am
      SET sender_user_id = ac.user_id
      FROM agent_conversations ac
      WHERE am.conversation_id = ac.id
        AND am.role = 'user'
        AND am.sender_user_id IS NULL
        AND am.sender_member_id IS NULL
        AND am.sender_display_name IS NULL
        AND ac.user_id IS NOT NULL
        AND ac.visibility = 'private'
    `)
    await tx.unsafe(
      `INSERT INTO schema_data_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`,
      [id],
    )
  })
}

export async function runPostMigrate(databaseUrl?: string): Promise<void> {
  const url =
    databaseUrl ?? process.env.DATABASE_URL ?? 'postgres://mealplan:mealplan_dev@localhost:5435/mealplan'
  const sql = postgres(url, { max: 1, connect_timeout: 15 })

  try {
    await sql`SELECT pg_advisory_lock(${MIGRATION_ADVISORY_LOCK_KEY})`

    await ensureUnconditionalPgObjects(sql)
    await seedTaxonomyStep(sql)
    await seedExercisesStep(sql)
    await seedDefaultCookbooksStep(sql)
    await backfillRecipesStep(sql)
    await backfillFoodLogEntryKindStep(sql)
    await backfillHouseholdCountryCodeStep(sql)
    await backfillLegacyAgentMessageSenderUserId(sql)
    const quarantinedIds = [
      ...(await quarantineLegacyAssembledProductsStep(sql)),
      ...(await quarantineBrokenUsdaProductsStep(sql)),
    ]
    await runBoundedMeiliSync(sql, quarantinedIds)

    console.log('[post-migrate] Complete.')
  } finally {
    await sql`SELECT pg_advisory_unlock(${MIGRATION_ADVISORY_LOCK_KEY})`.catch(() => {})
    await sql.end({ timeout: 5 }).catch(() => {})
  }
}

if (import.meta.main) {
  runPostMigrate().catch((err) => {
    console.error('[post-migrate] FAILED:', err)
    process.exit(1)
  })
}
