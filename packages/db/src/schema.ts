import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import type {
  ComputedRollupMacros,
  OfficialLabelNotice,
  ProductKind,
  ProductStatus,
  UserMacroLocks,
} from '@meal-plan/domain'

export type {
  ComputedRollupMacros,
  OfficialLabelNotice,
  ProductKind,
  ProductStatus,
  UserMacroLocks,
}

/* ============================================================================
 * 0. SHARED CANONICAL ENUM TYPES & MIGRATION LEDGER
 * ============================================================================ */

export type FoodLogEntryKind = 'product' | 'meal' | 'recipe' | 'quick_manual'
export type FoodLogItemMatchConfidence = 'exact' | 'high' | 'medium' | 'low' | 'unresolved'
export type CookbookScope = 'global' | 'household' | 'personal'
export type CookbookVisibility = 'private' | 'household' | 'shared_link' | 'public_homelab'
export type RecipeScope = 'global' | 'household'
export type RecipeOriginType =
  | 'original'
  | 'promoted'
  | 'imported_url'
  | 'ai_hunted'
  | 'forked'
  | 'from_log'
export type RecipeMacroSource =
  | 'computed_ingredients'
  | 'computed_local_bindings'
  | 'imported_schema'
  | 'manual_override'
export type HouseholdBindingSource =
  | 'user_selected'
  | 'prior_binding'
  | 'catalog_auto'
  | 'ai_researched'
export type DishFamilyNodeKind = 'category' | 'dish_family'
export type RevisionAuthorType = 'user' | 'ai' | 'system'
export type RevisionChangeType = 'create' | 'edit' | 'wiki_merge' | 'import' | 'rollback' | 'promote'
export type RecipePromotionDecision =
  | 'pending'
  | 'new_canonical'
  | 'linked_variant'
  | 'wiki_merge'
  | 'rejected'
export type CookbookShareKind = 'link' | 'household'
export type CookbookSharePermission = 'read' | 'fork' | 'collaborate'

/**
 * Declared directly inside Drizzle schema so `drizzle-kit push --force` never drops it.
 * Records idempotent one-time post-migration data steps.
 */
export const schemaDataMigrations = pgTable('schema_data_migrations', {
  id: text('id').primaryKey(),
  appliedAt: timestamp('applied_at', { withTimezone: true }).defaultNow().notNull(),
})

/* ============================================================================
 * 1. AUTHENTICATION & USERS (compatible with Better Auth / self-hosted sessions)
 * ============================================================================ */

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    emailVerified: boolean('email_verified').notNull().default(false),
    name: text('name').notNull(),
    passwordHash: text('password_hash'),
    avatarUrl: text('avatar_url'),
    isAdmin: boolean('is_admin').notNull().default(false),
    themePreference: jsonb('theme_preference')
      .$type<{ mode: 'system' | 'light' | 'dark'; lightTheme: string; darkTheme: string }>()
      .default({ mode: 'system', lightTheme: 'nomkin-meadow', darkTheme: 'nomkin-arcade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('users_email_idx').on(t.email)],
)

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('sessions_token_hash_idx').on(t.tokenHash), index('sessions_user_id_idx').on(t.userId)],
)

/* ============================================================================
 * 2. HOUSEHOLDS, FAMILY PROFILES (SELF, WIFE, MANAGED KID) & INVITES
 * ============================================================================ */

export const households = pgTable('households', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  zipCode: text('zip_code'),
  latitude: doublePrecision('latitude'),
  longitude: doublePrecision('longitude'),
  maxTravelMiles: doublePrecision('max_travel_miles').notNull().default(15),
  shoppingBoundary: jsonb('shopping_boundary').$type<{
    mode: 'circle' | 'polygon'
    radiusMiles?: number
    polygon?: Array<{ lat: number; lng: number }>
  } | null>(),
  weeklyGroceryBudgetCents: integer('weekly_grocery_budget_cents'),
  kitchenEquipment: jsonb('kitchen_equipment').$type<string[]>().notNull().default(['oven', 'stovetop', 'microwave']),
  dinnerwareProfiles: jsonb('dinnerware_profiles')
    .$type<
      Array<{
        id: string
        name: string
        kind: 'dinner_plate' | 'salad_plate' | 'bowl' | 'mug' | 'glass' | 'container'
        diameterCm: number
        depthCm?: number
        capacityMl?: number
      }>
    >()
    .notNull()
    .default([
      { id: 'default-dinner', name: 'Standard Dinner Plate (10.5 in)', kind: 'dinner_plate', diameterCm: 26.7 },
      { id: 'default-bowl', name: 'Everyday Bowl (6 in)', kind: 'bowl', diameterCm: 15.2, depthCm: 6.5, capacityMl: 550 },
    ]),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const householdMembers = pgTable(
  'household_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    /** Null until pre-added email signs in, or stays null for managed child profiles. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** Pre-provisioned email: auto-binds when a user logs in with this verified email. */
    pendingEmail: text('pending_email'),
    displayName: text('display_name').notNull(),
    role: text('role').$type<'owner' | 'adult' | 'child'>().notNull().default('adult'),
    isManagedProfile: boolean('is_managed_profile').notNull().default(false),
    birthYear: integer('birth_year'),
    sex: text('sex').$type<'male' | 'female' | 'unspecified'>().default('unspecified'),
    heightCm: doublePrecision('height_cm'),
    weightKg: doublePrecision('weight_kg'),
    activityLevel: text('activity_level').$type<'sedentary' | 'light' | 'moderate' | 'active' | 'very_active'>().default('moderate'),
    goalKind: text('goal_kind').$type<'lose_slow' | 'lose_moderate' | 'maintain' | 'lean_gain' | 'child_growth'>().default('maintain'),
    dailyCalorieTarget: integer('daily_calorie_target'),
    dailyProteinTargetG: integer('daily_protein_target_g'),
    dailyCarbsTargetG: integer('daily_carbs_target_g'),
    dailyFatTargetG: integer('daily_fat_target_g'),
    dailyFiberTargetG: integer('daily_fiber_target_g'),
    allergies: jsonb('allergies').$type<string[]>().notNull().default([]),
    dislikes: jsonb('dislikes').$type<string[]>().notNull().default([]),
    medicalNotes: jsonb('medical_notes').$type<string[]>().notNull().default([]),
    dietaryPreferences: jsonb('dietary_preferences').$type<string[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('household_members_household_idx').on(t.householdId),
    index('household_members_pending_email_idx').on(t.pendingEmail),
    index('household_members_user_idx').on(t.userId),
  ],
)

export const householdInvites = pgTable(
  'household_invites',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id').references(() => householdMembers.id, { onDelete: 'set null' }),
    email: text('email'),
    token: text('token').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('household_invites_token_idx').on(t.token)],
)

export type FamilyMessageSenderKind = 'member' | 'pip'
export type FamilyMessageCategory = 'note' | 'meal_idea' | 'grocery' | 'nudge'

export const familyMessages = pgTable(
  'family_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    fromMemberId: uuid('from_member_id').references(() => householdMembers.id, { onDelete: 'set null' }),
    /** NULL = broadcast to whole family. */
    toMemberId: uuid('to_member_id').references(() => householdMembers.id, { onDelete: 'cascade' }),
    fromUserId: uuid('from_user_id').references(() => users.id, { onDelete: 'set null' }),
    senderKind: text('sender_kind').$type<FamilyMessageSenderKind>().notNull().default('member'),
    category: text('category').$type<FamilyMessageCategory>().notNull().default('note'),
    body: text('body').notNull(),
    /** Optional internal route like `/meals/recipes/...` or `/log?date=...`. */
    linkedHref: text('linked_href'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('family_messages_household_to_idx').on(t.householdId, t.toMemberId, t.createdAt),
    index('family_messages_household_created_idx').on(t.householdId, t.createdAt),
  ],
)

/* ============================================================================
 * 3. 4-LANE AI PROVIDER HARNESS, AGENT DEFAULTS & MARKDOWN DOC OVERRIDES
 * ============================================================================ */

export type AiProviderConfigJson = {
  modelIds?: string[]
  defaultModel?: string
  defaultVoice?: string
  visionCapable?: boolean
  reasoning?: boolean
  maxParallel?: number
  vocabularyPrompt?: string
  customHeaders?: Record<string, string>
  customCaPem?: string
  oauthClientId?: string
  oauthClientSecretEncrypted?: string
  oauthClientSecretMask?: string
}

export const aiProviders = pgTable(
  'ai_providers',
  {
    id: text('id').primaryKey(),
    lane: text('lane').$type<'chat' | 'decision' | 'stt' | 'voice'>().notNull(),
    label: text('label').notNull(),
    runtimeApi: text('runtime_api').notNull(),
    baseUrl: text('base_url').notNull(),
    authMode: text('auth_mode').$type<'api-key' | 'oauth' | 'none' | 'custom-header'>().notNull().default('api-key'),
    /** AES-256-GCM encrypted API key or OAuth JSON blob (never returned raw to clients). */
    encryptedSecret: text('encrypted_secret'),
    secretMask: text('secret_mask'),
    oauthAccountEmail: text('oauth_account_email'),
    oauthExpiresAt: timestamp('oauth_expires_at', { withTimezone: true }),
    isCustom: boolean('is_custom').notNull().default(false),
    enabled: boolean('enabled').notNull().default(true),
    verified: boolean('verified').notNull().default(false),
    lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
    lastTestLatencyMs: integer('last_test_latency_ms'),
    lastTestMessage: text('last_test_message'),
    lastTestError: text('last_test_error'),
    configJson: jsonb('config_json').$type<AiProviderConfigJson>().notNull().default({}),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('ai_providers_lane_idx').on(t.lane)],
)

export const householdAiProviders = pgTable(
  'household_ai_providers',
  {
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    lane: text('lane').$type<'chat' | 'decision' | 'stt' | 'voice'>().notNull(),
    label: text('label').notNull(),
    runtimeApi: text('runtime_api').notNull(),
    baseUrl: text('base_url').notNull(),
    authMode: text('auth_mode').$type<'api-key' | 'oauth' | 'none' | 'custom-header'>().notNull().default('api-key'),
    /** AES-256-GCM v2 tenant-bound encrypted API key or OAuth JSON blob (never returned raw to clients). */
    encryptedSecret: text('encrypted_secret'),
    secretMask: text('secret_mask'),
    oauthAccountEmail: text('oauth_account_email'),
    oauthExpiresAt: timestamp('oauth_expires_at', { withTimezone: true }),
    isCustom: boolean('is_custom').notNull().default(false),
    enabled: boolean('enabled').notNull().default(true),
    verified: boolean('verified').notNull().default(false),
    lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
    lastTestLatencyMs: integer('last_test_latency_ms'),
    lastTestMessage: text('last_test_message'),
    lastTestError: text('last_test_error'),
    configJson: jsonb('config_json').$type<AiProviderConfigJson>().notNull().default({}),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.householdId, t.providerId] }),
    index('household_ai_providers_household_idx').on(t.householdId),
    index('household_ai_providers_household_lane_idx').on(t.householdId, t.lane),
  ],
)

export const agentConfigs = pgTable('agent_configs', {
  agentId: text('agent_id').primaryKey(),
  providerId: text('provider_id').notNull().default('xai'),
  modelId: text('model_id').notNull().default('grok-4'),
  effort: text('effort').$type<'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'>().notNull().default('medium'),
  speed: text('speed').$type<'standard' | 'flex' | 'priority'>().notNull().default('standard'),
  decisionProviderId: text('decision_provider_id'),
  decisionModelId: text('decision_model_id'),
  enabledTools: jsonb('enabled_tools').$type<Record<string, boolean>>().notNull().default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const agentDocOverrides = pgTable('agent_doc_overrides', {
  docId: text('doc_id').primaryKey(),
  markdownContent: text('markdown_content').notNull(),
  updatedByUserId: uuid('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const agentConversations = pgTable(
  'agent_conversations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id').references(() => households.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    agentId: text('agent_id').notNull(),
    /** `user_chat` = human-facing Kitchen AI thread; `background_job` = internal worker run (never shown in /chat). */
    kind: text('kind').$type<AgentConversationKind>().notNull().default('user_chat'),
    title: text('title').notNull().default('New Conversation'),
    sessionOverrides: jsonb('session_overrides').$type<Record<string, unknown>>().notNull().default({}),
    memorySummary: text('memory_summary'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('agent_conversations_household_idx').on(t.householdId),
    index('agent_conversations_household_kind_idx').on(t.householdId, t.kind, t.updatedAt),
    index('agent_conversations_household_user_idx').on(t.householdId, t.userId, t.kind, t.updatedAt),
  ],
)

export type AgentConversationKind = 'user_chat' | 'background_job'

/* ============================================================================
 * 3b. UNIFIED PERSISTENT AI JOB QUEUE (every async AI operation is a tracked job)
 * ============================================================================ */

export type AiJobType =
  | 'solidify_log'
  | 'research_product'
  | 'analyze_meal_photo'
  | 'scout_stores'
  | 'scout_deals'
  | 'generate_meal_plan'
  | 'import_recipe'
  | 'hunt_recipes'
  | 'match_recipe_stores'
  | 'promote_recipe'

export type AiJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'canceled'

export type AiJobEntityType =
  | 'food_log'
  | 'product'
  | 'store'
  | 'meal_plan'
  | 'recipe'
  | 'cookbook'
  | 'dish_family'

export type AiJobStep = {
  at: number
  label: string
  detail?: string
  status: 'running' | 'done' | 'error'
  meta?: Record<string, unknown>
}

export const aiJobs = pgTable(
  'ai_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id').references(() => households.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id'),
    jobType: text('job_type').$type<AiJobType>().notNull(),
    status: text('status').$type<AiJobStatus>().notNull().default('queued'),
    title: text('title').notNull(),
    summary: text('summary'),
    progressPct: integer('progress_pct').notNull().default(0),
    currentStep: text('current_step'),
    stepsJson: jsonb('steps_json').$type<AiJobStep[]>().notNull().default([]),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default({}),
    resultJson: jsonb('result_json').$type<Record<string, unknown> | null>(),
    errorText: text('error_text'),
    conversationId: uuid('conversation_id'),
    entityType: text('entity_type').$type<AiJobEntityType>(),
    entityId: text('entity_id'),
    attempts: integer('attempts').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('ai_jobs_household_status_created_idx').on(t.householdId, t.status, t.createdAt),
    index('ai_jobs_entity_idx').on(t.entityType, t.entityId),
  ],
)

export const agentMessages = pgTable(
  'agent_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => agentConversations.id, { onDelete: 'cascade' }),
    role: text('role').$type<'user' | 'assistant'>().notNull(),
    content: text('content').notNull(),
    providerId: text('provider_id'),
    modelId: text('model_id'),
    effort: text('effort'),
    reasoning: text('reasoning'),
    traceJson: jsonb('trace_json').$type<unknown[]>(),
    attachmentsJson: jsonb('attachments_json').$type<unknown[]>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('agent_messages_conversation_idx').on(t.conversationId)],
)

/* ============================================================================
 * 4. SELF-GROWING PRODUCT CATALOG (Atomic Real-World Products ONLY)
 * ============================================================================ */

export const products = pgTable(
  'products',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    /** External stable source key e.g. `opennutrition:fd_1234`, `usda:171477`, `off:0041220576`, `ai:kirkland-...` */
    externalId: text('external_id'),
    source: text('source').$type<'opennutrition' | 'usda' | 'openfoodfacts' | 'ai_researched' | 'manual' | 'label_ocr'>().notNull(),
    householdId: uuid('household_id').references(() => households.id, { onDelete: 'cascade' }),
    productKind: text('product_kind').$type<ProductKind>().notNull().default('packaged_sku'),
    status: text('status').$type<ProductStatus>().notNull().default('active'),
    quarantineReason: text('quarantine_reason'),
    canonicalKey: text('canonical_key'),
    name: text('name').notNull(),
    brand: text('brand'),
    category: text('category'),
    upc: text('upc'),
    imageUrl: text('image_url'),
    servingSizeText: text('serving_size_text').notNull().default('100g'),
    servingWeightGrams: doublePrecision('serving_weight_grams').notNull().default(100),
    servingsPerContainer: doublePrecision('servings_per_container'),
    packageWeightGrams: doublePrecision('package_weight_grams'),
    calories: doublePrecision('calories').notNull().default(0),
    proteinG: doublePrecision('protein_g').notNull().default(0),
    carbsG: doublePrecision('carbs_g').notNull().default(0),
    fatG: doublePrecision('fat_g').notNull().default(0),
    fiberG: doublePrecision('fiber_g').notNull().default(0),
    sugarG: doublePrecision('sugar_g').notNull().default(0),
    addedSugarG: doublePrecision('added_sugar_g').notNull().default(0),
    saturatedFatG: doublePrecision('saturated_fat_g').notNull().default(0),
    sodiumMg: doublePrecision('sodium_mg').notNull().default(0),
    cholesterolMg: doublePrecision('cholesterol_mg').notNull().default(0),
    micronutrients: jsonb('micronutrients').$type<Record<string, number>>().notNull().default({}),
    ingredientsText: text('ingredients_text'),
    ingredientFlags: jsonb('ingredient_flags').$type<string[]>().notNull().default([]),
    novaGroup: integer('nova_group'),
    allergens: jsonb('allergens').$type<string[]>().notNull().default([]),
    aiResearchNotes: text('ai_research_notes'),
    verified: boolean('verified').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('products_external_id_idx').on(t.externalId),
    index('products_upc_idx').on(t.upc),
    index('products_name_idx').on(t.name),
    index('products_source_idx').on(t.source),
    index('products_status_kind_idx').on(t.status, t.productKind),
    index('products_canonical_key_idx').on(t.canonicalKey),
  ],
)

/* ============================================================================
 * 5. GEO-RADIUS STORES, APPROVED STORES, PRODUCT LISTINGS & DEALS
 * ============================================================================ */

export const localStores = pgTable(
  'local_stores',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    chainSlug: text('chain_slug').notNull(),
    storeRole: text('store_role').$type<'primary' | 'bulk' | 'deals' | 'farmers_market' | 'specialty' | 'delivery'>().notNull().default('primary'),
    approved: boolean('approved').notNull().default(false),
    address: text('address'),
    zipCode: text('zip_code'),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    distanceMiles: doublePrecision('distance_miles'),
    websiteUrl: text('website_url'),
    supportsPickup: boolean('supports_pickup').notNull().default(false),
    supportsDelivery: boolean('supports_delivery').notNull().default(false),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('local_stores_household_idx').on(t.householdId)],
)

export const productStoreListings = pgTable(
  'product_store_listings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    storeId: uuid('store_id').references(() => localStores.id, { onDelete: 'set null' }),
    chainSlug: text('chain_slug').notNull(),
    storeProductId: text('store_product_id'),
    productUrl: text('product_url'),
    priceCents: integer('price_cents'),
    salePriceCents: integer('sale_price_cents'),
    inStock: boolean('in_stock').notNull().default(true),
    aisleHint: text('aisle_hint'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('product_store_listings_product_idx').on(t.productId),
    index('product_store_listings_chain_idx').on(t.chainSlug),
    uniqueIndex('product_store_listings_product_chain_global_uniq')
      .on(t.productId, t.chainSlug)
      .where(sql`${t.storeId} IS NULL`),
    uniqueIndex('product_store_listings_product_store_uniq')
      .on(t.productId, t.storeId)
      .where(sql`${t.storeId} IS NOT NULL`),
  ],
)

export const storeDeals = pgTable(
  'store_deals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    storeId: uuid('store_id').references(() => localStores.id, { onDelete: 'set null' }),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description'),
    dealPriceCents: integer('deal_price_cents'),
    regularPriceCents: integer('regular_price_cents'),
    couponCode: text('coupon_code'),
    dealUrl: text('deal_url'),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('store_deals_household_idx').on(t.householdId)],
)

/* ============================================================================
 * 6. DISH FAMILIES TAXONOMY, COOKBOOKS, RECIPES, INGREDIENTS & WIKI REVISIONS
 * ============================================================================ */

export const dishFamilies = pgTable(
  'dish_families',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    parentId: uuid('parent_id').references((): AnyPgColumn => dishFamilies.id, { onDelete: 'set null' }),
    nodeKind: text('node_kind').$type<DishFamilyNodeKind>().notNull().default('dish_family'),
    slug: text('slug').notNull(),
    path: text('path').notNull(),
    depth: integer('depth').notNull().default(0),
    name: text('name').notNull(),
    aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
    description: text('description'),
    icon: text('icon'),
    coverImageUrl: text('cover_image_url'),
    wikiMarkdown: text('wiki_markdown').notNull().default(''),
    sortOrder: integer('sort_order').notNull().default(0),
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('dish_families_slug_uniq').on(t.slug),
    uniqueIndex('dish_families_path_uniq').on(t.path),
    index('dish_families_parent_idx').on(t.parentId),
    index('dish_families_kind_depth_idx').on(t.nodeKind, t.depth),
  ],
)

export const cookbooks = pgTable(
  'cookbooks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    scope: text('scope').$type<CookbookScope>().notNull().default('household'),
    householdId: uuid('household_id').references(() => households.id, { onDelete: 'cascade' }),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    ownerMemberId: uuid('owner_member_id').references(() => householdMembers.id, { onDelete: 'set null' }),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    coverImageUrl: text('cover_image_url'),
    coverTheme: text('cover_theme'),
    chaptersJson: jsonb('chapters_json').$type<string[]>().notNull().default([]),
    wikiMarkdown: text('wiki_markdown').notNull().default(''),
    visibility: text('visibility').$type<CookbookVisibility>().notNull().default('household'),
    isDefault: boolean('is_default').notNull().default(false),
    forkedFromCookbookId: uuid('forked_from_cookbook_id').references((): AnyPgColumn => cookbooks.id, {
      onDelete: 'set null',
    }),
    currentRevision: integer('current_revision').notNull().default(1),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check(
      'cookbooks_scope_household_chk',
      sql`(${t.scope} = 'global' AND ${t.householdId} IS NULL) OR (${t.scope} <> 'global' AND ${t.householdId} IS NOT NULL)`,
    ),
    index('cookbooks_household_scope_idx').on(t.householdId, t.scope, t.archivedAt),
    uniqueIndex('cookbooks_global_slug_uniq')
      .on(t.slug)
      .where(sql`${t.scope} = 'global' AND ${t.archivedAt} IS NULL`),
    uniqueIndex('cookbooks_household_slug_uniq')
      .on(t.householdId, t.slug)
      .where(sql`${t.scope} <> 'global' AND ${t.archivedAt} IS NULL`),
    uniqueIndex('cookbooks_global_default_uniq')
      .on(t.scope)
      .where(sql`${t.scope} = 'global' AND ${t.isDefault} = true AND ${t.archivedAt} IS NULL`),
    uniqueIndex('cookbooks_household_default_uniq')
      .on(t.householdId)
      .where(sql`${t.scope} = 'household' AND ${t.isDefault} = true AND ${t.archivedAt} IS NULL`),
  ],
)

export const recipes = pgTable(
  'recipes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id').references(() => households.id, { onDelete: 'cascade' }),
    scope: text('scope').$type<RecipeScope>().notNull().default('household'),
    slug: text('slug'),
    title: text('title').notNull(),
    summary: text('summary'),
    dishFamilyId: uuid('dish_family_id').references(() => dishFamilies.id, { onDelete: 'set null' }),
    canonicalRecipeId: uuid('canonical_recipe_id').references((): AnyPgColumn => recipes.id, {
      onDelete: 'set null',
    }),
    variantDiffSummary: text('variant_diff_summary'),
    forkedFromRecipeId: uuid('forked_from_recipe_id').references((): AnyPgColumn => recipes.id, {
      onDelete: 'set null',
    }),
    /** Plain indexed provenance UUID (no reverse FK to cookbook_shares to avoid circular FKs). */
    forkedViaShareId: uuid('forked_via_share_id'),
    /** Plain indexed provenance UUID (no reverse FK to food_logs to avoid circular FKs). */
    sourceFoodLogId: uuid('source_food_log_id'),
    originType: text('origin_type').$type<RecipeOriginType>().notNull().default('original'),
    sourceName: text('source_name'),
    sourceAuthor: text('source_author'),
    sourceUrl: text('source_url'),
    imageUrl: text('image_url'),
    servings: doublePrecision('servings').notNull().default(4),
    prepMinutes: integer('prep_minutes'),
    cookMinutes: integer('cook_minutes'),
    effortLevel: text('effort_level').$type<'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'>().notNull().default('weeknight_30'),
    equipmentTags: jsonb('equipment_tags').$type<string[]>().notNull().default([]),
    kidFriendlyScore: integer('kid_friendly_score'),
    /** Preserved for backwards compatibility and kept synced with `recipe_ingredients`. */
    ingredientsJson: jsonb('ingredients_json')
      .$type<Array<{ name: string; amount: string; grams?: number; productId?: string }>>()
      .notNull()
      .default([]),
    stepsJson: jsonb('steps_json').$type<string[]>().notNull().default([]),
    memberTweaksJson: jsonb('member_tweaks_json').$type<Record<string, string>>().notNull().default({}),
    ingredientFingerprint: text('ingredient_fingerprint'),
    anchorFingerprint: text('anchor_fingerprint'),
    ingredientCoreKeys: jsonb('ingredient_core_keys').$type<string[]>().notNull().default([]),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    allergens: jsonb('allergens').$type<string[]>().notNull().default([]),
    caloriesPerServing: doublePrecision('calories_per_serving').notNull().default(0),
    proteinPerServingG: doublePrecision('protein_per_serving_g').notNull().default(0),
    carbsPerServingG: doublePrecision('carbs_per_serving_g').notNull().default(0),
    fatPerServingG: doublePrecision('fat_per_serving_g').notNull().default(0),
    fiberPerServingG: doublePrecision('fiber_per_serving_g').notNull().default(0),
    sugarPerServingG: doublePrecision('sugar_per_serving_g').notNull().default(0),
    addedSugarPerServingG: doublePrecision('added_sugar_per_serving_g').notNull().default(0),
    saturatedFatPerServingG: doublePrecision('saturated_fat_per_serving_g').notNull().default(0),
    sodiumPerServingMg: doublePrecision('sodium_per_serving_mg').notNull().default(0),
    totalWeightGrams: doublePrecision('total_weight_grams'),
    macroSource: text('macro_source').$type<RecipeMacroSource>().notNull().default('manual_override'),
    estimatedCostPerServingCents: integer('estimated_cost_per_serving_cents'),
    wikiMarkdown: text('wiki_markdown').notNull().default(''),
    currentRevision: integer('current_revision').notNull().default(1),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check(
      'recipes_scope_household_chk',
      sql`(${t.scope} = 'global' AND ${t.householdId} IS NULL) OR (${t.scope} = 'household' AND ${t.householdId} IS NOT NULL)`,
    ),
    index('recipes_household_idx').on(t.householdId),
    index('recipes_scope_archived_idx').on(t.scope, t.archivedAt),
    index('recipes_household_scope_archived_idx').on(t.householdId, t.scope, t.archivedAt),
    index('recipes_dish_family_idx').on(t.dishFamilyId),
    index('recipes_canonical_recipe_idx').on(t.canonicalRecipeId),
    index('recipes_ingredient_fp_scope_idx').on(t.ingredientFingerprint, t.scope),
    index('recipes_anchor_fp_scope_idx').on(t.anchorFingerprint, t.scope),
    index('recipes_source_food_log_idx').on(t.sourceFoodLogId),
    index('recipes_forked_via_share_idx').on(t.forkedViaShareId),
    uniqueIndex('recipes_global_slug_uniq')
      .on(t.slug)
      .where(sql`${t.scope} = 'global' AND ${t.slug} IS NOT NULL AND ${t.archivedAt} IS NULL`),
    uniqueIndex('recipes_household_slug_uniq')
      .on(t.householdId, t.slug)
      .where(sql`${t.scope} = 'household' AND ${t.slug} IS NOT NULL AND ${t.archivedAt} IS NULL`),
  ],
)

export const cookbookRecipes = pgTable(
  'cookbook_recipes',
  {
    cookbookId: uuid('cookbook_id')
      .notNull()
      .references(() => cookbooks.id, { onDelete: 'cascade' }),
    recipeId: uuid('recipe_id')
      .notNull()
      .references(() => recipes.id, { onDelete: 'cascade' }),
    sectionName: text('section_name'),
    sortOrder: integer('sort_order').notNull().default(0),
    pinned: boolean('pinned').notNull().default(false),
    addedByUserId: uuid('added_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    addedAt: timestamp('added_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.cookbookId, t.recipeId] }),
    index('cookbook_recipes_recipe_idx').on(t.recipeId),
  ],
)

export const recipeCategoryLinks = pgTable(
  'recipe_category_links',
  {
    recipeId: uuid('recipe_id')
      .notNull()
      .references(() => recipes.id, { onDelete: 'cascade' }),
    dishFamilyId: uuid('dish_family_id')
      .notNull()
      .references(() => dishFamilies.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.recipeId, t.dishFamilyId] }),
    index('recipe_category_links_family_idx').on(t.dishFamilyId),
  ],
)

export const recipeIngredients = pgTable(
  'recipe_ingredients',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    recipeId: uuid('recipe_id')
      .notNull()
      .references(() => recipes.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    groupName: text('group_name'),
    canonicalName: text('canonical_name').notNull(),
    canonicalKey: text('canonical_key').notNull(),
    quantity: doublePrecision('quantity'),
    quantityMax: doublePrecision('quantity_max'),
    unit: text('unit'),
    amountText: text('amount_text').notNull().default('1'),
    packageSizeText: text('package_size_text'),
    grams: doublePrecision('grams'),
    prepNote: text('prep_note'),
    isOptional: boolean('is_optional').notNull().default(false),
    isStaple: boolean('is_staple').notNull().default(false),
    /** Enforced NULL when parent `recipes.scope = 'global'` via Postgres BEFORE INSERT/UPDATE trigger. */
    defaultProductId: uuid('default_product_id').references(() => products.id, { onDelete: 'set null' }),
    fallbackCalories: doublePrecision('fallback_calories').notNull().default(0),
    fallbackProteinG: doublePrecision('fallback_protein_g').notNull().default(0),
    fallbackCarbsG: doublePrecision('fallback_carbs_g').notNull().default(0),
    fallbackFatG: doublePrecision('fallback_fat_g').notNull().default(0),
    fallbackFiberG: doublePrecision('fallback_fiber_g').notNull().default(0),
    fallbackSugarG: doublePrecision('fallback_sugar_g').notNull().default(0),
    fallbackAddedSugarG: doublePrecision('fallback_added_sugar_g').notNull().default(0),
    fallbackSaturatedFatG: doublePrecision('fallback_saturated_fat_g').notNull().default(0),
    fallbackSodiumMg: doublePrecision('fallback_sodium_mg').notNull().default(0),
    fallbackSource: text('fallback_source'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('recipe_ingredients_recipe_sort_idx').on(t.recipeId, t.sortOrder),
    index('recipe_ingredients_canonical_key_idx').on(t.canonicalKey),
    index('recipe_ingredients_default_product_idx').on(t.defaultProductId),
  ],
)

export const householdRecipeBindings = pgTable(
  'household_recipe_bindings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    recipeId: uuid('recipe_id')
      .notNull()
      .references(() => recipes.id, { onDelete: 'cascade' }),
    recipeIngredientId: uuid('recipe_ingredient_id').notNull(),
    /** ON DELETE RESTRICT: products are soft-archived, never hard-deleted out from under bindings. */
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    preferredStoreId: uuid('preferred_store_id').references(() => localStores.id, { onDelete: 'set null' }),
    storeListingId: uuid('store_listing_id'),
    overrideQuantity: doublePrecision('override_quantity'),
    overrideUnit: text('override_unit'),
    overrideGrams: doublePrecision('override_grams'),
    substitutionNote: text('substitution_note'),
    bindingSource: text('binding_source').$type<HouseholdBindingSource>().notNull().default('user_selected'),
    confidence: doublePrecision('confidence'),
    lockedByUser: boolean('locked_by_user').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({
      columns: [t.recipeIngredientId],
      foreignColumns: [recipeIngredients.id],
      name: 'hh_recipe_bindings_ing_fk',
    }).onDelete('cascade'),
    foreignKey({
      columns: [t.storeListingId],
      foreignColumns: [productStoreListings.id],
      name: 'hh_recipe_bindings_listing_fk',
    }).onDelete('set null'),
    uniqueIndex('household_recipe_bindings_hh_ing_uniq').on(t.householdId, t.recipeIngredientId),
    index('household_recipe_bindings_hh_recipe_idx').on(t.householdId, t.recipeId),
    index('household_recipe_bindings_product_idx').on(t.productId),
  ],
)

export const householdIngredientDefaults = pgTable(
  'household_ingredient_defaults',
  {
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    canonicalKey: text('canonical_key').notNull(),
    /** ON DELETE RESTRICT: products are soft-archived, never hard-deleted out from under defaults. */
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    preferredStoreId: uuid('preferred_store_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.householdId, t.canonicalKey] }),
    foreignKey({
      columns: [t.preferredStoreId],
      foreignColumns: [localStores.id],
      name: 'hh_ing_defaults_pref_store_fk',
    }).onDelete('set null'),
    index('household_ingredient_defaults_product_idx').on(t.productId),
  ],
)

export const recipeRevisions = pgTable(
  'recipe_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    recipeId: uuid('recipe_id')
      .notNull()
      .references(() => recipes.id, { onDelete: 'cascade' }),
    revisionNumber: integer('revision_number').notNull(),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    authorMemberId: uuid('author_member_id').references(() => householdMembers.id, { onDelete: 'set null' }),
    authorType: text('author_type').$type<RevisionAuthorType>().notNull().default('user'),
    changeType: text('change_type').$type<RevisionChangeType>().notNull().default('edit'),
    summary: text('summary'),
    snapshotJson: jsonb('snapshot_json').$type<Record<string, unknown>>().notNull().default({}),
    wikiMarkdown: text('wiki_markdown').notNull().default(''),
    diffMetaJson: jsonb('diff_meta_json').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('recipe_revisions_recipe_rev_uniq').on(t.recipeId, t.revisionNumber),
    index('recipe_revisions_recipe_created_idx').on(t.recipeId, t.createdAt),
  ],
)

export const cookbookRevisions = pgTable(
  'cookbook_revisions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cookbookId: uuid('cookbook_id')
      .notNull()
      .references(() => cookbooks.id, { onDelete: 'cascade' }),
    revisionNumber: integer('revision_number').notNull(),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    authorMemberId: uuid('author_member_id').references(() => householdMembers.id, { onDelete: 'set null' }),
    authorType: text('author_type').$type<RevisionAuthorType>().notNull().default('user'),
    changeType: text('change_type').$type<RevisionChangeType>().notNull().default('edit'),
    summary: text('summary'),
    snapshotJson: jsonb('snapshot_json').$type<Record<string, unknown>>().notNull().default({}),
    wikiMarkdown: text('wiki_markdown').notNull().default(''),
    diffMetaJson: jsonb('diff_meta_json').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('cookbook_revisions_cookbook_rev_uniq').on(t.cookbookId, t.revisionNumber),
    index('cookbook_revisions_cookbook_created_idx').on(t.cookbookId, t.createdAt),
  ],
)

export const recipePromotions = pgTable(
  'recipe_promotions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sourceRecipeId: uuid('source_recipe_id')
      .notNull()
      .references(() => recipes.id, { onDelete: 'cascade' }),
    sourceHouseholdId: uuid('source_household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    initiatedByUserId: uuid('initiated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    sourceFingerprint: text('source_fingerprint'),
    matchedCandidatesJson: jsonb('matched_candidates_json').$type<unknown[]>().notNull().default([]),
    decision: text('decision').$type<RecipePromotionDecision>().notNull().default('pending'),
    targetGlobalRecipeId: uuid('target_global_recipe_id').references(() => recipes.id, { onDelete: 'set null' }),
    targetDishFamilyId: uuid('target_dish_family_id').references(() => dishFamilies.id, { onDelete: 'set null' }),
    mergedRevisionNumber: integer('merged_revision_number'),
    strippedLocalProductCount: integer('stripped_local_product_count').notNull().default(0),
    decisionReason: text('decision_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => [
    index('recipe_promotions_source_idx').on(t.sourceRecipeId),
    index('recipe_promotions_hh_created_idx').on(t.sourceHouseholdId, t.createdAt),
  ],
)

export const cookbookShares = pgTable(
  'cookbook_shares',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sourceHouseholdId: uuid('source_household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    cookbookId: uuid('cookbook_id').references(() => cookbooks.id, { onDelete: 'cascade' }),
    recipeId: uuid('recipe_id').references(() => recipes.id, { onDelete: 'cascade' }),
    shareKind: text('share_kind').$type<CookbookShareKind>().notNull(),
    targetHouseholdId: uuid('target_household_id').references(() => households.id, { onDelete: 'cascade' }),
    shareToken: text('share_token'),
    permission: text('permission').$type<CookbookSharePermission>().notNull().default('read'),
    allowFork: boolean('allow_fork').notNull().default(true),
    label: text('label'),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    viewCount: integer('view_count').notNull().default(0),
    forkCount: integer('fork_count').notNull().default(0),
    lastAccessedAt: timestamp('last_accessed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check(
      'cookbook_shares_target_xor_chk',
      sql`(${t.cookbookId} IS NOT NULL) <> (${t.recipeId} IS NOT NULL)`,
    ),
    check(
      'cookbook_shares_kind_chk',
      sql`(${t.shareKind} = 'link' AND ${t.shareToken} IS NOT NULL) OR (${t.shareKind} = 'household' AND ${t.targetHouseholdId} IS NOT NULL)`,
    ),
    uniqueIndex('cookbook_shares_token_uniq')
      .on(t.shareToken)
      .where(sql`${t.shareToken} IS NOT NULL`),
    index('cookbook_shares_source_hh_idx').on(t.sourceHouseholdId),
    index('cookbook_shares_target_hh_idx').on(t.targetHouseholdId),
    index('cookbook_shares_cookbook_idx').on(t.cookbookId),
    index('cookbook_shares_recipe_idx').on(t.recipeId),
  ],
)

/* ============================================================================
 * 7. FOOD LOGS, NORMALIZED MEAL ITEMS & ASYNC "RESEARCH & SOLIDIFY" QUEUE
 * ============================================================================ */

export const foodLogs = pgTable(
  'food_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => householdMembers.id, { onDelete: 'cascade' }),
    /** YYYY-MM-DD local date for easy day-by-day desktop & mobile history editing */
    logDate: text('log_date').notNull(),
    mealSlot: text('meal_slot').$type<'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink'>().notNull().default('snack'),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    recipeId: uuid('recipe_id').references((): AnyPgColumn => recipes.id, { onDelete: 'set null' }),
    recipeRevisionUsed: integer('recipe_revision_used'),
    /** Links sibling split entries created from a single compound utterance or plate photo. */
    captureGroupId: uuid('capture_group_id'),
    /** `0` for primary entry, `1..N` for split siblings — enforces idempotent retries. */
    captureGroupIndex: integer('capture_group_index'),
    entryKind: text('entry_kind').$type<FoodLogEntryKind>().notNull().default('quick_manual'),
    title: text('title').notNull(),
    /** Raw user capture: spoken transcript, rough mobile text, or photo caption */
    rawInputText: text('raw_input_text'),
    photoUrl: text('photo_url'),
    captureMethod: text('capture_method')
      .$type<'manual' | 'db_search' | 'barcode' | 'photo' | 'voice' | 'planned_meal' | 'routine'>()
      .notNull()
      .default('manual'),
    enrichmentStatus: text('enrichment_status')
      .$type<'verified' | 'queued' | 'researching' | 'needs_confirm' | 'estimated'>()
      .notNull()
      .default('verified'),
    enrichmentNotes: text('enrichment_notes'),
    calibrationJson: jsonb('calibration_json').$type<Record<string, unknown>>(),
    servings: doublePrecision('servings').notNull().default(1),
    grams: doublePrecision('grams'),
    calories: doublePrecision('calories').notNull().default(0),
    proteinG: doublePrecision('protein_g').notNull().default(0),
    carbsG: doublePrecision('carbs_g').notNull().default(0),
    fatG: doublePrecision('fat_g').notNull().default(0),
    fiberG: doublePrecision('fiber_g').notNull().default(0),
    sugarG: doublePrecision('sugar_g').notNull().default(0),
    addedSugarG: doublePrecision('added_sugar_g').notNull().default(0),
    saturatedFatG: doublePrecision('saturated_fat_g').notNull().default(0),
    sodiumMg: doublePrecision('sodium_mg').notNull().default(0),
    cholesterolMg: doublePrecision('cholesterol_mg').notNull().default(0),
    userLocksJson: jsonb('user_locks_json').$type<UserMacroLocks>().notNull().default({}),
    computedMacrosJson: jsonb('computed_macros_json').$type<ComputedRollupMacros | null>(),
    officialLabelMacrosJson: jsonb('official_label_macros_json').$type<OfficialLabelNotice | null>(),
    hasAmbiguousItems: boolean('has_ambiguous_items').notNull().default(false),
    loggedAt: timestamp('logged_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('food_logs_member_date_idx').on(t.memberId, t.logDate),
    index('food_logs_household_member_date_idx').on(t.householdId, t.memberId, t.logDate),
    index('food_logs_enrichment_status_idx').on(t.enrichmentStatus),
    index('food_logs_recipe_idx').on(t.recipeId),
    index('food_logs_capture_group_idx').on(t.captureGroupId),
    index('food_logs_entry_kind_idx').on(t.entryKind),
    uniqueIndex('food_logs_capture_group_slot_uniq')
      .on(t.captureGroupId, t.captureGroupIndex)
      .where(sql`${t.captureGroupId} IS NOT NULL AND ${t.captureGroupIndex} IS NOT NULL`),
  ],
)

export const foodLogItems = pgTable(
  'food_log_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    foodLogId: uuid('food_log_id')
      .notNull()
      .references(() => foodLogs.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    recipeIngredientId: uuid('recipe_ingredient_id').references(() => recipeIngredients.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    canonicalKey: text('canonical_key'),
    rawText: text('raw_text'),
    quantity: doublePrecision('quantity').notNull().default(1),
    unit: text('unit'),
    servings: doublePrecision('servings').notNull().default(1),
    grams: doublePrecision('grams'),
    calories: doublePrecision('calories').notNull().default(0),
    proteinG: doublePrecision('protein_g').notNull().default(0),
    carbsG: doublePrecision('carbs_g').notNull().default(0),
    fatG: doublePrecision('fat_g').notNull().default(0),
    fiberG: doublePrecision('fiber_g').notNull().default(0),
    sugarG: doublePrecision('sugar_g').notNull().default(0),
    addedSugarG: doublePrecision('added_sugar_g').notNull().default(0),
    saturatedFatG: doublePrecision('saturated_fat_g').notNull().default(0),
    sodiumMg: doublePrecision('sodium_mg').notNull().default(0),
    cholesterolMg: doublePrecision('cholesterol_mg').notNull().default(0),
    enrichmentStatus: text('enrichment_status')
      .$type<'verified' | 'queued' | 'researching' | 'needs_confirm' | 'estimated'>()
      .notNull()
      .default('verified'),
    matchConfidence: text('match_confidence')
      .$type<FoodLogItemMatchConfidence>()
      .notNull()
      .default('high'),
    isAmbiguous: boolean('is_ambiguous').notNull().default(false),
    ambiguityReason: text('ambiguity_reason'),
    clarifyingQuestion: text('clarifying_question'),
    candidateProductIds: jsonb('candidate_product_ids').$type<string[]>().notNull().default([]),
    officialLabelMacrosJson: jsonb('official_label_macros_json').$type<OfficialLabelNotice | null>(),
    userLocksJson: jsonb('user_locks_json').$type<UserMacroLocks>().notNull().default({}),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('food_log_items_food_log_sort_idx').on(t.foodLogId, t.sortOrder),
    index('food_log_items_product_idx').on(t.productId),
    index('food_log_items_canonical_key_idx').on(t.canonicalKey),
  ],
)

/* ============================================================================
 * 8. MEAL PLANS, MEAL PLAN NEEDS, SHOPPING LISTS & CLINICAL NUTRITION KB
 * ============================================================================ */

export const mealPlanEntries = pgTable(
  'meal_plan_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    planDate: text('plan_date').notNull(), // YYYY-MM-DD
    mealSlot: text('meal_slot').$type<'breakfast' | 'lunch' | 'dinner' | 'snack'>().notNull(),
    recipeId: uuid('recipe_id').references(() => recipes.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    servings: doublePrecision('servings'),
    memberPortionsJson: jsonb('member_portions_json').$type<Record<string, number>>().notNull().default({}),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('meal_plan_entries_household_date_idx').on(t.householdId, t.planDate)],
)

export const mealPlanItems = pgTable(
  'meal_plan_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    mealPlanEntryId: uuid('meal_plan_entry_id').references(() => mealPlanEntries.id, {
      onDelete: 'cascade',
    }),
    weekStartDate: text('week_start_date').notNull(), // YYYY-MM-DD (Monday)
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    canonicalKey: text('canonical_key'),
    quantity: doublePrecision('quantity').notNull().default(1),
    unit: text('unit'),
    category: text('category'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('meal_plan_items_hh_week_idx').on(t.householdId, t.weekStartDate),
    index('meal_plan_items_entry_idx').on(t.mealPlanEntryId),
  ],
)

export type MealPlanNeedStatus = 'needed' | 'have_it' | 'skipped'

export const mealPlanNeedStates = pgTable(
  'meal_plan_need_states',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    householdId: uuid('household_id')
      .notNull()
      .references(() => households.id, { onDelete: 'cascade' }),
    weekStartDate: text('week_start_date').notNull(), // YYYY-MM-DD
    needKey: text('need_key').notNull(),
    status: text('status').$type<MealPlanNeedStatus>().notNull().default('needed'),
    adjustedQuantity: doublePrecision('adjusted_quantity'),
    adjustedUnit: text('adjusted_unit'),
    notes: text('notes'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('meal_plan_need_states_hh_week_key_uniq').on(
      t.householdId,
      t.weekStartDate,
      t.needKey,
    ),
  ],
)

export const shoppingLists = pgTable('shopping_lists', {
  id: uuid('id').defaultRandom().primaryKey(),
  householdId: uuid('household_id')
    .notNull()
    .references(() => households.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  status: text('status').$type<'draft' | 'active' | 'completed'>().notNull().default('active'),
  weekStartDate: text('week_start_date'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

export const shoppingListItems = pgTable(
  'shopping_list_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    listId: uuid('list_id')
      .notNull()
      .references(() => shoppingLists.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
    assignedStoreId: uuid('assigned_store_id').references(() => localStores.id, { onDelete: 'set null' }),
    sourceRecipeId: uuid('source_recipe_id').references(() => recipes.id, { onDelete: 'set null' }),
    sourceMealPlanEntryId: uuid('source_meal_plan_entry_id'),
    sourceNeedKey: text('source_need_key'),
    sourceWeekStartDate: text('source_week_start_date'),
    canonicalKey: text('canonical_key'),
    name: text('name').notNull(),
    quantity: doublePrecision('quantity').notNull().default(1),
    unit: text('unit').default('each'),
    aisle: text('aisle'),
    estimatedPriceCents: integer('estimated_price_cents'),
    storeItemUrl: text('store_item_url'),
    storeSku: text('store_sku'),
    checked: boolean('checked').notNull().default(false),
    notes: text('notes'),
  },
  (t) => [
    foreignKey({
      columns: [t.sourceMealPlanEntryId],
      foreignColumns: [mealPlanEntries.id],
      name: 'shopping_items_meal_plan_fk',
    }).onDelete('set null'),
    index('shopping_list_items_list_idx').on(t.listId),
  ],
)

export const nutritionKnowledgeDocs = pgTable('nutrition_knowledge_docs', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  topic: text('topic').notNull(),
  citation: text('citation').notNull(),
  summary: text('summary').notNull(),
  bodyMarkdown: text('body_markdown').notNull(),
  tags: jsonb('tags').$type<string[]>().notNull().default([]),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})
