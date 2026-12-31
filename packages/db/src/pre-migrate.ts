/**
 * Phase A — Pre-Migration Hygiene Script (`bun src/pre-migrate.ts`)
 *
 * Runs BEFORE `drizzle-kit push --force` under a dedicated single-session (`max: 1`)
 * Postgres advisory lock (`88421001`).
 *
 * Safe on BOTH brand-new empty databases (`to_regclass` guards) and populated production DBs:
 * 1. Nulls orphaned `food_logs.recipe_id` rows referencing deleted recipes (before FK creation).
 * 2. Ensures pre-existing `recipes` rows with `household_id IS NULL` have `scope = 'global'`
 *    before the `recipes_scope_household_chk` CHECK constraint is pushed.
 * 3. Normalizes `product_store_listings.chain_slug = lower(trim(chain_slug))` and deduplicates
 *    conflicting `(product_id, chain_slug) WHERE store_id IS NULL` and
 *    `(product_id, store_id) WHERE store_id IS NOT NULL` keeping the newest `last_checked_at`.
 * 4. Drops deprecated `pantry_items` table (`DROP TABLE IF EXISTS pantry_items CASCADE`).
 * 5. Migrates legacy `household_recipe_bindings.binding_source = 'pantry_auto'` to `'catalog_auto'`.
 * 6. Strips stale `'pantry_lookup'` keys from `agent_configs.enabled_tools`.
 */

import postgres from 'postgres'

export const MIGRATION_ADVISORY_LOCK_KEY = 88421001

export async function runPreMigrate(databaseUrl?: string): Promise<void> {
  const url =
    databaseUrl ?? process.env.DATABASE_URL ?? 'postgres://mealplan:mealplan_dev@localhost:5435/mealplan'
  const sql = postgres(url, { max: 1, connect_timeout: 15 })

  try {
    await sql`SELECT pg_advisory_lock(${MIGRATION_ADVISORY_LOCK_KEY})`

    const [reg] = await sql<
      Array<{
        hasFoodLogs: string | null
        hasRecipes: string | null
        hasListings: string | null
        hasBindings: string | null
        hasAgentConfigs: string | null
        hasAiProviders: string | null
        hasHouseholdProviders: string | null
      }>
    >`
      SELECT
        to_regclass('public.food_logs')::text AS "hasFoodLogs",
        to_regclass('public.recipes')::text AS "hasRecipes",
        to_regclass('public.product_store_listings')::text AS "hasListings",
        to_regclass('public.household_recipe_bindings')::text AS "hasBindings",
        to_regclass('public.agent_configs')::text AS "hasAgentConfigs",
        to_regclass('public.ai_providers')::text AS "hasAiProviders",
        to_regclass('public.household_ai_providers')::text AS "hasHouseholdProviders"
    `
    const hasFoodLogs = reg?.hasFoodLogs ?? null
    const hasRecipes = reg?.hasRecipes ?? null
    const hasListings = reg?.hasListings ?? null
    const hasBindings = reg?.hasBindings ?? null
    const hasAgentConfigs = reg?.hasAgentConfigs ?? null
    const hasAiProviders = reg?.hasAiProviders ?? null
    const hasHouseholdProviders = reg?.hasHouseholdProviders ?? null

    // 1. Null orphaned food_logs.recipe_id before adding FK -> recipes.id
    if (hasFoodLogs && hasRecipes) {
      const cleaned = await sql`
        UPDATE food_logs fl
        SET recipe_id = NULL
        WHERE fl.recipe_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM recipes r WHERE r.id = fl.recipe_id)
      `
      if (cleaned.count > 0) {
        console.log(`[pre-migrate] Nulled ${cleaned.count} orphaned food_logs.recipe_id reference(s).`)
      }
    } else if (hasFoodLogs && !hasRecipes) {
      await sql`UPDATE food_logs SET recipe_id = NULL WHERE recipe_id IS NOT NULL`
    }

    // 2. Ensure existing recipes with household_id IS NULL satisfy recipes_scope_household_chk
    if (hasRecipes) {
      await sql`ALTER TABLE recipes ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'household'`
      const promotedScope = await sql`
        UPDATE recipes
        SET scope = 'global'
        WHERE household_id IS NULL AND scope <> 'global'
      `
      if (promotedScope.count > 0) {
        console.log(`[pre-migrate] Marked ${promotedScope.count} existing global recipe(s) with scope='global'.`)
      }
    }

    // 3. Normalize chain_slug and deduplicate product_store_listings before partial unique indexes
    if (hasListings) {
      await sql`
        UPDATE product_store_listings
        SET chain_slug = lower(trim(chain_slug))
        WHERE chain_slug <> lower(trim(chain_slug))
      `

      const dedupChain = await sql`
        WITH ranked AS (
          SELECT
            id,
            ROW_NUMBER() OVER (
              PARTITION BY product_id, chain_slug
              ORDER BY last_checked_at DESC NULLS LAST, id DESC
            ) AS rn
          FROM product_store_listings
          WHERE store_id IS NULL
        )
        DELETE FROM product_store_listings
        WHERE id IN (SELECT id FROM ranked WHERE rn > 1)
      `
      if (dedupChain.count > 0) {
        console.log(
          `[pre-migrate] Deduplicated ${dedupChain.count} global (product_id, chain_slug) store listing(s).`,
        )
      }

      const dedupStore = await sql`
        WITH ranked AS (
          SELECT
            id,
            ROW_NUMBER() OVER (
              PARTITION BY product_id, store_id
              ORDER BY last_checked_at DESC NULLS LAST, id DESC
            ) AS rn
          FROM product_store_listings
          WHERE store_id IS NOT NULL
        )
        DELETE FROM product_store_listings
        WHERE id IN (SELECT id FROM ranked WHERE rn > 1)
      `
      if (dedupStore.count > 0) {
        console.log(
          `[pre-migrate] Deduplicated ${dedupStore.count} per-store (product_id, store_id) store listing(s).`,
        )
      }
    }

    // 4. Drop deprecated pantry_items table
    await sql`DROP TABLE IF EXISTS pantry_items CASCADE`

    // 5. Migrate legacy binding_source = 'pantry_auto' rows -> 'catalog_auto'
    if (hasBindings) {
      const migratedBindings = await sql`
        UPDATE household_recipe_bindings
        SET binding_source = 'catalog_auto'
        WHERE binding_source = 'pantry_auto'
      `
      if (migratedBindings.count > 0) {
        console.log(
          `[pre-migrate] Migrated ${migratedBindings.count} legacy 'pantry_auto' household_recipe_bindings row(s) to 'catalog_auto'.`,
        )
      }
    }

    // 6. Strip stale 'pantry_lookup' key from agent_configs.enabled_tools
    if (hasAgentConfigs) {
      const cleanedAgentTools = await sql`
        UPDATE agent_configs
        SET enabled_tools = enabled_tools - 'pantry_lookup'
        WHERE enabled_tools ? 'pantry_lookup'
      `
      if (cleanedAgentTools.count > 0) {
        console.log(
          `[pre-migrate] Removed stale 'pantry_lookup' tool flag from ${cleanedAgentTools.count} agent_configs row(s).`,
        )
      }
    }

    // 7. Strip legacy OAuth app client credentials from household_ai_providers (Site Admin only)
    if (hasHouseholdProviders) {
      const stripped = await sql`
        UPDATE household_ai_providers
        SET config_json = config_json - 'oauthClientId' - 'oauthClientSecretEncrypted' - 'oauthClientSecretMask'
        WHERE config_json ?| array['oauthClientId', 'oauthClientSecretEncrypted', 'oauthClientSecretMask']
      `
      if (stripped.count > 0) {
        console.log(
          `[pre-migrate] Stripped legacy OAuth client fields from ${stripped.count} household_ai_providers row(s).`,
        )
      }
    }

    // 8. Clear legacy xai/grok-4 defaults on agent_configs when no enabled site xai provider exists
    if (hasAgentConfigs && hasAiProviders) {
      const hasEnvXai = Boolean(process.env.XAI_API_KEY?.trim())
      const clearedDefaults = hasEnvXai
        ? await sql`
            UPDATE agent_configs
            SET provider_id = '', model_id = ''
            WHERE provider_id = 'xai'
              AND model_id IN ('grok-4', 'grok-4-fast')
              AND EXISTS (
                SELECT 1 FROM ai_providers WHERE id = 'xai' AND enabled = false
              )
          `
        : await sql`
            UPDATE agent_configs
            SET provider_id = '', model_id = ''
            WHERE provider_id = 'xai'
              AND model_id IN ('grok-4', 'grok-4-fast')
              AND NOT EXISTS (
                SELECT 1 FROM ai_providers WHERE id = 'xai' AND enabled = true
              )
          `
      if (clearedDefaults.count > 0) {
        console.log(
          `[pre-migrate] Cleared legacy xai default assignment on ${clearedDefaults.count} agent_configs row(s).`,
        )
      }
    }

    // 9. Drop legacy global-unique products_external_id_idx so drizzle-kit + post-migrate can apply scoped partial unique indexes
    await sql`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1
          FROM pg_indexes
          WHERE schemaname = 'public'
            AND tablename = 'products'
            AND indexname = 'products_external_id_idx'
            AND indexdef ILIKE '%UNIQUE%'
        ) THEN
          DROP INDEX IF EXISTS public.products_external_id_idx;
        END IF;
      END $$;
    `.catch(() => {})

    console.log('[pre-migrate] Complete.')
  } finally {
    await sql`SELECT pg_advisory_unlock(${MIGRATION_ADVISORY_LOCK_KEY})`.catch(() => {})
    await sql.end({ timeout: 5 }).catch(() => {})
  }
}

if (import.meta.main) {
  runPreMigrate().catch((err) => {
    console.error('[pre-migrate] FAILED:', err)
    process.exit(1)
  })
}
