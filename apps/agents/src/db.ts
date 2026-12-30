import {
  createDb,
  createMeiliClient,
  type ComputedRollupMacros,
  type FamilyMessageCategory,
  type FamilyMessageSenderKind,
  type FoodLogEntryKind,
  type FoodLogItemMatchConfidence,
  type HouseholdBindingSource,
  type MealPlanDb,
  type MealPlanNeedStatus,
  type OfficialLabelNotice,
  type ProductKind,
  type ProductStatus,
  type RecipeOriginType,
  type RecipeScope,
  type UserMacroLocks,
} from '@meal-plan/db'
import type { MealPlanMemberTweak, PantryLocationConfig } from '@meal-plan/domain'
import type { AgentEffort, AgentSpeed, AuthMode, ProviderLane } from '@meal-plan/ai'

export type MeiliClient = ReturnType<typeof createMeiliClient>

/**
 * Distinguishes true database connectivity/unavailability failures from normal SQL
 * constraint, validation, or application errors (23505, 23503, 23514, 22P02, etc.).
 * Prevents a single constraint error from tripping the global 5s Postgres blackhole!
 */
export function isDbUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const anyErr = err as { code?: string; message?: string; cause?: unknown }
  const code = String(anyErr.code ?? '')
  const msg = String(anyErr.message ?? '').toLowerCase()

  const unavailableCodes = new Set([
    'ECONNREFUSED',
    'ENOTFOUND',
    'ETIMEDOUT',
    'CONNECT_TIMEOUT',
    'ECONNRESET',
    'EHOSTUNREACH',
    'EPIPE',
    '57P01', // admin_shutdown
    '57P02', // crash_shutdown
    '57P03', // cannot_connect_now
    '08000', // connection_exception
    '08001', // sqlclient_unable_to_establish_sqlconnection
    '08003', // connection_does_not_exist
    '08006', // connection_failure
    '3D000', // invalid_catalog_name
    '42P01', // undefined_table
    '28P01', // invalid_password
  ])
  if (unavailableCodes.has(code)) return true
  if (
    msg.includes('db_query_timeout') ||
    msg.includes('econnrefused') ||
    msg.includes('connect_timeout') ||
    msg.includes('connection refused') ||
    msg.includes('failed to connect') ||
    msg.includes('the database system is starting') ||
    msg.includes('connection terminated unexpectedly') ||
    msg.includes('does not exist')
  ) {
    return true
  }
  if (anyErr.cause && anyErr.cause !== err) {
    return isDbUnavailableError(anyErr.cause)
  }
  return false
}

export interface StoredProviderRecord {
  id: string
  lane: ProviderLane
  label: string
  runtimeApi: string
  baseUrl: string
  authMode: AuthMode
  encryptedSecret: string | null
  secretMask: string | null
  oauthAccountEmail: string | null
  oauthExpiresAt: Date | null
  isCustom: boolean
  enabled: boolean
  verified: boolean
  lastTestedAt: Date | null
  lastTestLatencyMs: number | null
  lastTestMessage: string | null
  lastTestError: string | null
  configJson: {
    modelIds?: string[]
    defaultModel?: string
    defaultVoice?: string
    visionCapable?: boolean
    reasoning?: boolean
    maxParallel?: number
    vocabularyPrompt?: string
    customHeaders?: Record<string, string>
    customCaPem?: string
  }
  updatedAt: Date
}

export interface StoredAgentConfigRecord {
  agentId: string
  providerId: string
  modelId: string
  effort: AgentEffort
  speed: AgentSpeed
  decisionProviderId: string | null
  decisionModelId: string | null
  enabledTools: Record<string, boolean>
  updatedAt: Date
}

export interface StoredFoodLogRecord {
  id: string
  householdId: string
  memberId: string
  logDate: string
  mealSlot: 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink'
  productId: string | null
  recipeId: string | null
  recipeRevisionUsed?: number | null
  captureGroupId?: string | null
  captureGroupIndex?: number | null
  entryKind?: FoodLogEntryKind
  title: string
  rawInputText: string | null
  photoUrl: string | null
  captureMethod: 'manual' | 'db_search' | 'barcode' | 'photo' | 'voice' | 'planned_meal' | 'routine'
  enrichmentStatus: 'verified' | 'queued' | 'researching' | 'needs_confirm' | 'estimated'
  enrichmentNotes: string | null
  calibrationJson: Record<string, unknown> | null
  servings: number
  grams: number | null
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG?: number
  addedSugarG: number
  saturatedFatG?: number
  sodiumMg: number
  cholesterolMg?: number
  userLocksJson?: UserMacroLocks
  computedMacrosJson?: ComputedRollupMacros | null
  officialLabelMacrosJson?: OfficialLabelNotice | null
  hasAmbiguousItems?: boolean
  loggedAt: Date
  updatedAt: Date
}

export interface StoredFoodLogItemRecord {
  id: string
  foodLogId: string
  sortOrder: number
  productId: string | null
  recipeIngredientId: string | null
  name: string
  canonicalKey: string | null
  rawText: string | null
  quantity: number
  unit: string | null
  servings: number
  grams: number | null
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG: number
  addedSugarG: number
  saturatedFatG: number
  sodiumMg: number
  cholesterolMg: number
  enrichmentStatus: 'verified' | 'queued' | 'researching' | 'needs_confirm' | 'estimated'
  matchConfidence: FoodLogItemMatchConfidence
  isAmbiguous: boolean
  ambiguityReason: string | null
  clarifyingQuestion: string | null
  candidateProductIds: string[]
  officialLabelMacrosJson: OfficialLabelNotice | null
  userLocksJson: UserMacroLocks
  notes: string | null
  createdAt: Date
  updatedAt: Date
}

export interface StoredProductRecord {
  id: string
  externalId: string | null
  source: 'opennutrition' | 'usda' | 'openfoodfacts' | 'ai_researched' | 'manual' | 'label_ocr'
  householdId: string | null
  productKind?: ProductKind
  status?: ProductStatus
  quarantineReason?: string | null
  canonicalKey?: string | null
  name: string
  brand: string | null
  category: string | null
  upc: string | null
  imageUrl: string | null
  servingSizeText: string
  servingWeightGrams: number
  servingsPerContainer: number | null
  packageWeightGrams: number | null
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG: number
  addedSugarG: number
  saturatedFatG: number
  sodiumMg: number
  cholesterolMg: number
  micronutrients: Record<string, number>
  ingredientsText: string | null
  ingredientFlags: string[]
  novaGroup: number | null
  allergens: string[]
  aiResearchNotes: string | null
  verified: boolean
  listings?: Array<{
    storeId?: string | null
    chainSlug: string
    storeProductId?: string | null
    productUrl?: string | null
    priceCents?: number | null
    salePriceCents?: number | null
    aisleHint?: string | null
  }>
}

export interface StoredRecipeIngredientRecord {
  id: string
  recipeId: string
  sortOrder: number
  groupName: string | null
  canonicalName: string
  canonicalKey: string
  quantity: number | null
  quantityMax: number | null
  unit: string | null
  amountText: string
  packageSizeText: string | null
  grams: number | null
  prepNote: string | null
  isOptional: boolean
  isStaple: boolean
  defaultProductId: string | null
  fallbackCalories: number
  fallbackProteinG: number
  fallbackCarbsG: number
  fallbackFatG: number
  fallbackFiberG: number
  fallbackSugarG: number
  fallbackAddedSugarG: number
  fallbackSaturatedFatG: number
  fallbackSodiumMg: number
  fallbackSource: string | null
}

export interface StoredHouseholdRecipeBindingRecord {
  id: string
  householdId: string
  recipeId: string
  recipeIngredientId: string
  productId: string
  preferredStoreId: string | null
  storeListingId: string | null
  overrideQuantity: number | null
  overrideUnit: string | null
  overrideGrams: number | null
  substitutionNote: string | null
  bindingSource: HouseholdBindingSource
  confidence: number | null
  lockedByUser: boolean
}

export interface StoredMealPlanItemRecord {
  id: string
  householdId: string
  mealPlanEntryId: string | null
  weekStartDate: string
  productId: string | null
  name: string
  canonicalKey: string | null
  quantity: number
  unit: string | null
  category: string | null
  notes: string | null
  createdAt: Date
}

export interface StoredMealPlanNeedStateRecord {
  id: string
  householdId: string
  weekStartDate: string
  needKey: string
  status: MealPlanNeedStatus
  adjustedQuantity: number | null
  adjustedUnit: string | null
  notes: string | null
  updatedAt: Date
}

export interface StoredDishFamilyRecord {
  id: string
  parentId: string | null
  nodeKind: 'category' | 'dish_family'
  slug: string
  path: string
  depth: number
  name: string
  aliases: string[]
  description: string | null
}

export interface StoredCookbookRecord {
  id: string
  scope: 'global' | 'household' | 'personal'
  householdId: string | null
  slug: string
  title: string
  description: string | null
  wikiMarkdown: string
  isDefault: boolean
  currentRevision: number
}

export interface StoredConversationMessage {
  id: string
  conversationId: string
  role: 'user' | 'assistant'
  senderUserId?: string | null
  senderMemberId?: string | null
  senderDisplayName?: string | null
  content: string
  providerId: string | null
  modelId: string | null
  effort: string | null
  reasoning: string | null
  traceJson: unknown[]
  attachmentsJson: unknown[]
  createdAt: Date
}

export interface StoredFamilyMessageRecord {
  id: string
  householdId: string
  fromMemberId: string | null
  toMemberId: string | null
  fromUserId: string | null
  senderKind: FamilyMessageSenderKind
  category: FamilyMessageCategory
  body: string
  linkedHref: string | null
  readAt: Date | null
  createdAt: Date
}

export interface InMemoryAgentStore {
  docOverrides: Map<string, string>
  agentConfigs: Map<string, StoredAgentConfigRecord>
  /** Keyed by `${scope}:${providerId}` (e.g. `site:xai` or `household:<uuid>:xai`). */
  providers: Map<string, StoredProviderRecord>
  products: Map<string, StoredProductRecord>
  foodLogs: Map<string, StoredFoodLogRecord>
  foodLogItems: Map<string, StoredFoodLogItemRecord[]>
  cookbooks: Map<string, StoredCookbookRecord>
  dishFamilies: Map<string, StoredDishFamilyRecord>
  recipeIngredients: Map<string, StoredRecipeIngredientRecord[]>
  householdRecipeBindings: Map<string, StoredHouseholdRecipeBindingRecord[]>
  conversations: Map<
    string,
    {
      id: string
      agentId: string
      title: string
      visibility?: 'private' | 'household'
      sessionOverrides: Record<string, unknown>
    }
  >
  messages: Map<string, StoredConversationMessage[]>
  familyMessages: Map<string, StoredFamilyMessageRecord>
  /** Household feature toggle map for in-memory test runs (default false when absent). */
  householdPantryEnabled: Map<string, boolean>
  /** Household custom pantry storage locations map for in-memory test runs. */
  householdPantryLocations: Map<string, PantryLocationConfig[]>
  pantryItems: Array<{
    id: string
    householdId: string
    productId?: string | null
    canonicalKey?: string | null
    name: string
    location: string
    stockRole: 'anchor' | 'flavor_multiplier' | 'smart_snack' | 'staple'
    quantityText: string
    percentRemaining: number
    expiresAt: Date | null
    autoRestock: boolean
  }>
  recipes: Array<{
    id: string
    householdId: string | null
    scope?: RecipeScope
    slug?: string | null
    title: string
    summary?: string | null
    dishFamilyId?: string | null
    canonicalRecipeId?: string | null
    originType?: RecipeOriginType
    sourceUrl: string | null
    imageUrl?: string | null
    servings: number
    prepMinutes: number | null
    cookMinutes: number | null
    effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
    equipmentTags: string[]
    kidFriendlyScore: number | null
    ingredientsJson: Array<{ name: string; amount: string; grams?: number; productId?: string }>
    stepsJson: string[]
    memberTweaksJson: Record<string, string>
    ingredientFingerprint?: string | null
    anchorFingerprint?: string | null
    ingredientCoreKeys?: string[]
    tags?: string[]
    wikiMarkdown?: string
    currentRevision?: number
    caloriesPerServing: number
    proteinPerServingG: number
    carbsPerServingG: number
    fatPerServingG: number
    fiberPerServingG: number
  }>
  mealPlanEntries: Array<{
    id: string
    householdId: string
    planDate: string
    mealSlot: 'breakfast' | 'lunch' | 'dinner' | 'snack'
    recipeId: string | null
    title: string
    servings?: number | null
    memberPortionsJson: Record<string, number>
    memberTweaksJson?: Record<string, MealPlanMemberTweak>
    notes: string | null
  }>
  mealPlanItems: StoredMealPlanItemRecord[]
  mealPlanNeedStates: StoredMealPlanNeedStateRecord[]
  localStores: Array<{
    id: string
    householdId: string
    name: string
    chainSlug: string
    storeRole: 'primary' | 'bulk' | 'deals' | 'farmers_market' | 'specialty' | 'delivery'
    approved: boolean
    address: string | null
    latitude: number | null
    longitude: number | null
    distanceMiles: number | null
  }>
  storeDeals: Array<{
    id: string
    householdId: string
    storeId: string | null
    productId: string | null
    title: string
    description: string | null
    dealPriceCents: number | null
    regularPriceCents: number | null
    couponCode: string | null
    dealUrl: string | null
    endsAt: Date | null
  }>
}

export function createInMemoryAgentStore(): InMemoryAgentStore {
  return {
    docOverrides: new Map(),
    agentConfigs: new Map(),
    providers: new Map(),
    products: new Map(),
    foodLogs: new Map(),
    foodLogItems: new Map(),
    cookbooks: new Map(),
    dishFamilies: new Map(),
    recipeIngredients: new Map(),
    householdRecipeBindings: new Map(),
    conversations: new Map(),
    messages: new Map(),
    familyMessages: new Map(),
    householdPantryEnabled: new Map(),
    householdPantryLocations: new Map(),
    pantryItems: [],
    recipes: [],
    mealPlanEntries: [],
    mealPlanItems: [],
    mealPlanNeedStates: [],
    localStores: [],
    storeDeals: [],
  }
}

export interface AgentDbRuntime {
  readonly enabled: boolean
  readonly meili: MeiliClient | null
  readonly memory: InMemoryAgentStore
  getDb(): MealPlanDb | null
  runSafe<T>(
    op: (db: MealPlanDb) => Promise<T>,
    fallback: () => T | Promise<T>,
    options?: { timeoutMs?: number },
  ): Promise<T>
  close(): Promise<void>
}

export function createAgentDbRuntime(options?: {
  databaseUrl?: string
  disableDb?: boolean
  disableMeili?: boolean
  memoryStore?: InMemoryAgentStore
}): AgentDbRuntime {
  const memory = options?.memoryStore ?? createInMemoryAgentStore()
  const disableDb = options?.disableDb ?? false
  const disableMeili = options?.disableMeili ?? disableDb

  let dbHandle: ReturnType<typeof createDb> | null = null
  let dbUnavailableUntil = 0

  const meili: MeiliClient | null = disableMeili
    ? null
    : createMeiliClient({
        host: process.env.MEILISEARCH_URL ?? 'http://localhost:7700',
        apiKey: process.env.MEILISEARCH_MASTER_KEY ?? 'mealplan-meili-dev-key',
      })

  function getDb(): MealPlanDb | null {
    if (disableDb) return null
    if (Date.now() < dbUnavailableUntil) return null
    if (!dbHandle) {
      try {
        dbHandle = createDb(options?.databaseUrl)
      } catch {
        dbUnavailableUntil = Date.now() + 10_000
        return null
      }
    }
    return dbHandle.db
  }

  async function runSafe<T>(
    op: (db: MealPlanDb) => Promise<T>,
    fallback: () => T | Promise<T>,
    runOptions?: { timeoutMs?: number },
  ): Promise<T> {
    const db = getDb()
    if (!db) return await fallback()
    const timeoutMs = Math.max(500, runOptions?.timeoutMs ?? 3000)
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('DB_QUERY_TIMEOUT')), timeoutMs)
      })
      return await Promise.race([op(db), timeoutPromise])
    } catch (err) {
      // Only trip the circuit-breaker / fall back to memory when Postgres itself is unavailable or timed out.
      // SQL constraint/data errors (23505, 23503, 23514, 22P02, etc.) MUST propagate to the caller!
      if (isDbUnavailableError(err)) {
        dbUnavailableUntil = Date.now() + 5_000
        return await fallback()
      }
      throw err
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async function close(): Promise<void> {
    if (dbHandle) {
      const sql = dbHandle.sql
      dbHandle = null
      await sql.end({ timeout: 2 }).catch(() => {})
    }
  }

  return {
    enabled: !disableDb,
    meili,
    memory,
    getDb,
    runSafe,
    close,
  }
}

export function isUuid(value: string | undefined | null): value is string {
  if (!value) return false
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

/**
 * Inserts/updates an entry in an in-memory fallback Map with LRU eviction so long-running
 * degraded/memory-mode instances stay bounded. Returns evicted keys (if any).
 */
export function setBoundedMapEntry<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxEntries = 250,
): K[] {
  const cap = Math.max(1, Math.floor(maxEntries))
  if (map.has(key)) {
    map.delete(key)
  }
  map.set(key, value)
  const evicted: K[] = []
  while (map.size > cap) {
    const oldest = map.keys().next()
    if (oldest.done) break
    map.delete(oldest.value)
    evicted.push(oldest.value)
  }
  return evicted
}
