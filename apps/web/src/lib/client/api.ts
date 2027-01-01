import {
  createDefaultAiCapabilities,
  type AgentEffort,
  type AgentSessionOverrides,
  type AgentSpeed,
  type AgentTraceEntry,
  type AiCapabilities,
  type AuthMode,
  type ProviderLane,
  type ProviderModelInfo,
  type ProviderSignInSpec,
  type SignInStatus,
} from '@meal-plan/ai'
import type {
  BugReportCategory,
  BugReportSeverity,
  BugReportStatus,
} from '$lib/bug-reports'
import type {
  AggregatedMealPlanNeed,
  ComputedRollupMacros,
  DiabetesProfile,
  DietaryInstructions,
  DinnerwareProfile,
  GroceryAisle,
  MealPlanMemberTweak,
  NeedSourceProvenance,
  OfficialLabelNotice,
  PantryLocationConfig,
  ProductKind,
  ProductStatus,
  ScaleReferenceKind,
  UserMacroLocks,
} from '@meal-plan/domain'

export type AiCapabilitiesDTO = AiCapabilities

/* ============================================================================
 * Shared Client DTOs matching PLAN.md Section 2.2 & packages/db schema
 * ============================================================================ */

export interface AuthUser {
  id: string
  email: string
  name: string
  isAdmin: boolean
  avatarUrl?: string | null
  themePreference?: {
    mode: 'system' | 'light' | 'dark'
    lightTheme: string
    darkTheme: string
    unitSystem?: 'imperial' | 'metric'
  } | null
}

export interface AuthProviderDTO {
  id: string
  name: string
  kind: 'oidc'
  preset: string
  icon: 'shield' | 'key' | 'globe'
}

export interface LinkedIdentityDTO {
  id: string
  providerId: string
  providerName: string
  providerEnabled: boolean
  email: string | null
  createdAt: string
  lastLoginAt: string
  canUnlink: boolean
}

export interface AuthIdentitiesResponse {
  ok: boolean
  hasPassword: boolean
  providers: AuthProviderDTO[]
  identities: LinkedIdentityDTO[]
}

export interface ShoppingBoundaryDTO {
  mode: 'circle' | 'polygon'
  radiusMiles?: number
  polygon?: Array<{ lat: number; lng: number }>
}

export interface LocationSuggestionDTO {
  label: string
  city?: string | null
  state?: string | null
  countryCode?: string | null
  zipCode?: string | null
  lat: number
  lng: number
}

export interface StoreSuggestionDTO {
  name: string
  chainSlug: string
  storeRole: LocalStoreDTO['storeRole']
  address: string | null
  zipCode: string | null
  latitude: number
  longitude: number
  distanceMiles: number
  websiteUrl: string | null
  supportsPickup: boolean
  supportsDelivery: boolean
  insideBoundary?: boolean
  aiReason?: string | null
  source: string
  existingStoreId?: string | null
  alreadyApproved?: boolean
}

export interface HouseholdDTO {
  id: string
  name: string
  countryCode?: string | null
  zipCode: string | null
  homeAddress?: string | null
  timezone?: string | null
  latitude: number | null
  longitude: number | null
  maxTravelMiles: number
  shoppingBoundary?: ShoppingBoundaryDTO | null
  weeklyGroceryBudgetCents: number | null
  pantryEnabled: boolean
  pantryLocations?: PantryLocationConfig[]
  kitchenEquipment: string[]
  dinnerwareProfiles: DinnerwareProfile[]
}

export interface HouseholdMemberDTO {
  id: string
  householdId: string
  userId: string | null
  pendingEmail: string | null
  displayName: string
  role: 'owner' | 'adult' | 'child'
  isManagedProfile: boolean
  birthYear: number | null
  birthDate?: string | null
  bodyFatPct?: number | null
  sex: 'male' | 'female' | 'unspecified' | null
  heightCm: number | null
  weightKg: number | null
  activityLevel: 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active' | null
  goalKind: 'lose_slow' | 'lose_moderate' | 'maintain' | 'lean_gain' | 'child_growth' | null
  dailyCalorieTarget: number | null
  dailyProteinTargetG: number | null
  dailyCarbsTargetG: number | null
  dailyFatTargetG: number | null
  dailyFiberTargetG: number | null
  allergies: string[]
  dislikes: string[]
  medicalNotes: string[]
  dietaryPreferences: string[]
  diabetesProfileJson?: DiabetesProfile | null
  dietaryInstructionsJson?: DietaryInstructions | null
}

export interface PendingHouseholdLinkDTO {
  memberId: string
  householdId: string
  householdName: string
  displayName: string
  role: 'owner' | 'adult' | 'child'
  createdAt: string
  opensHouseholdId: string
  opensHouseholdName: string
  inaccessibleHouseholdId: string | null
  inaccessibleHouseholdName: string | null
}

export interface SessionMeResponse {
  ok?: boolean
  user: AuthUser | null
  unitSystem?: 'imperial' | 'metric'
  household: HouseholdDTO | null
  members: HouseholdMemberDTO[]
  activeMemberId: string | null
  householdRole?: 'owner' | 'adult' | 'child' | null
  isHouseholdAdmin?: boolean
  pendingHouseholdLinks?: PendingHouseholdLinkDTO[]
}

export interface ProviderRecordDTO {
  scope?: 'site' | 'household'
  id: string
  lane: ProviderLane
  label: string
  description?: string
  runtimeApi: string
  baseUrl: string
  defaultBaseUrl?: string
  authMode: AuthMode
  apiKeyRequirement?: 'required' | 'optional'
  hasSecret: boolean
  secretMask: string | null
  hasEnvKey?: boolean
  configured?: boolean
  verified: boolean
  lastTestedAt: string | null
  lastTestLatencyMs: number | null
  lastTestMessage: string | null
  lastTestError: string | null
  oauthAccountEmail: string | null
  oauthExpiresAt: string | null
  isCustom: boolean
  enabled: boolean
  supportsOAuth?: boolean
  signIn?: ProviderSignInSpec | null
  authModes?: AuthMode[]
  /** Google AI Ultra: the app's own Desktop-app OAuth client (secret never returned, only its mask). */
  oauthClient?: OAuthClientInfoDTO
  mode?: 'realtime' | 'tts'
  fallbackVoices?: string[]
  models?: ProviderModelInfo[]
  modelIds?: string[]
  serviceTiers?: AgentSpeed[]
  visionCapable?: boolean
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
    oauthClientId?: string
    oauthClientSecretMask?: string
  }
}

export interface OAuthClientInfoDTO {
  clientId: string | null
  hasClientSecret: boolean
  clientSecretMask: string | null
  envConfigured: boolean
  ready: boolean
}

export interface BugReportDTO {
  id: string
  householdId: string
  reporterUserId: string | null
  reporterMemberId: string | null
  reporterDisplayName: string | null
  title: string
  description: string
  reproSteps: string | null
  expectedBehavior: string | null
  actualBehavior: string | null
  pageUrl: string | null
  severity: BugReportSeverity
  category: BugReportCategory
  status: BugReportStatus
  conversationId: string | null
  githubIssueUrl: string | null
  metadataJson: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export type OAuthAction = 'start' | 'status' | 'cancel' | 'signout' | 'input'

export interface OAuthActionResponse {
  ok: boolean
  status?: SignInStatus
  login?: SignInStatus['login']
  signedIn?: boolean
  account?: string | null
  expiresAt?: number | null
  agentsOffline?: boolean
  error?: string
}

/** Provider upsert payload shared by Site Admin and Family Settings. */
export interface ProviderUpsertBody {
  lane?: ProviderLane
  label?: string
  runtimeApi?: string
  baseUrl?: string
  authMode?: AuthMode
  apiKey?: string
  clearSecret?: boolean
  isCustom?: boolean
  enabled?: boolean
  configJson?: ProviderRecordDTO['configJson']
  /** Google AI Ultra Desktop-app OAuth Client ID (stored in config). */
  oauthClientId?: string | null
  /** Google AI Ultra OAuth Client Secret (encrypted server-side; never echoed back). */
  oauthClientSecret?: string | null
  clearOAuthClient?: boolean
}

export interface TranscribeAudioResponse {
  ok: boolean
  text?: string
  provider?: string
  model?: string
  latencyMs?: number
  fallbackBrowser?: boolean
  error?: string
}

export interface AgentConfigDTO {
  agentId: string
  label?: string
  description?: string
  docId?: string
  providerId: string
  modelId: string
  effort: AgentEffort
  speed: AgentSpeed
  decisionProviderId: string | null
  decisionModelId: string | null
  enabledTools: Record<string, boolean>
  defaultTools?: string[]
  requiresVision?: boolean
}

export interface AgentDocSummaryDTO {
  id: string
  title: string
  hasOverride: boolean
  sectionsCount: number
}

export interface AgentDocDetailDTO {
  id: string
  title: string
  sourceMarkdown: string
  effectiveMarkdown: string
  hasOverride: boolean
  sections: Array<{ heading: string; content: string }> | string[]
}

export interface ProductStoreListingDTO {
  id?: string
  storeId?: string | null
  chainSlug: string
  chain?: string
  storeProductId?: string | null
  productUrl?: string | null
  url?: string | null
  priceCents?: number | null
  salePriceCents?: number | null
  inStock?: boolean
  aisleHint?: string | null
}

export interface ProductDTO {
  id: string
  externalId?: string | null
  source: 'opennutrition' | 'usda' | 'openfoodfacts' | 'ai_researched' | 'manual' | 'label_ocr'
  householdId?: string | null
  productKind?: ProductKind
  status?: ProductStatus
  quarantineReason?: string | null
  canonicalKey?: string | null
  name: string
  brand: string | null
  category: string | null
  upc: string | null
  imageUrl?: string | null
  servingSizeText: string
  servingWeightGrams: number
  servingsPerContainer?: number | null
  packageWeightGrams?: number | null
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
  micronutrients?: Record<string, number>
  ingredientsText?: string | null
  ingredientFlags: string[]
  novaGroup: number | null
  allergens?: string[]
  aiResearchNotes?: string | null
  verified: boolean
  stores?: Array<{ chain: string; priceCents?: number | null; url?: string | null }>
  listings?: ProductStoreListingDTO[]
}

export type MealSlot = 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink'
export type EnrichmentStatus = 'verified' | 'queued' | 'researching' | 'needs_confirm' | 'estimated'
export type CaptureMethod = 'manual' | 'db_search' | 'barcode' | 'photo' | 'voice' | 'planned_meal' | 'routine'
export type FoodLogEntryKind = 'product' | 'meal' | 'recipe' | 'quick_manual'
export type FoodLogItemMatchConfidence = 'exact' | 'high' | 'medium' | 'low' | 'unresolved'

export interface FoodLogItemDTO {
  id: string
  foodLogId: string
  sortOrder: number
  productId: string | null
  recipeIngredientId?: string | null
  name: string
  canonicalKey?: string | null
  rawText?: string | null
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
  enrichmentStatus: EnrichmentStatus
  matchConfidence: FoodLogItemMatchConfidence
  isAmbiguous: boolean
  ambiguityReason?: string | null
  clarifyingQuestion?: string | null
  candidateProductIds?: string[]
  officialLabelMacrosJson?: OfficialLabelNotice | null
  userLocksJson?: UserMacroLocks
  notes?: string | null
  product?: ProductDTO | null
  createdAt?: string
  updatedAt?: string
}

export interface FoodLogDTO {
  id: string
  householdId: string
  memberId: string
  logDate: string
  mealSlot: MealSlot
  productId: string | null
  recipeId: string | null
  recipeRevisionUsed?: number | null
  captureGroupId?: string | null
  captureGroupIndex?: number | null
  entryKind?: FoodLogEntryKind
  title: string
  rawInputText: string | null
  photoUrl: string | null
  captureMethod: CaptureMethod
  enrichmentStatus: EnrichmentStatus
  enrichmentNotes: string | null
  calibrationJson?: Record<string, unknown> | null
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
  items?: FoodLogItemDTO[]
  productStatus?: ProductStatus | null
  productImageUrl?: string | null
  loggedAt: string
  updatedAt?: string
}

export interface DailyMacroTotals {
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
}

export interface RollingDaySummary {
  date: string
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  targetCalories?: number
}

export interface LogsDayResponse {
  ok?: boolean
  date: string
  memberId?: string
  logs: FoodLogDTO[]
  totals: DailyMacroTotals
  target?: {
    calories: number
    proteinG: number
    carbsG: number
    fatG: number
    fiberG: number
  } | null
  rolling7Days: RollingDaySummary[]
  pendingQueueCount: number
}

export interface VisionDetectedItem {
  name: string
  estimatedGrams: number
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG?: number
  addedSugarG?: number
  sodiumMg?: number
  confidence?: 'high' | 'medium' | 'low' | number
  productId?: string | null
  notes?: string
}

export interface VisionAnalyzeResponse {
  ok: boolean
  items: VisionDetectedItem[]
  calibrationSummary?: string
  provider?: string
  model?: string
  error?: string
}

export interface PantryItemDTO {
  id: string
  householdId: string
  productId: string | null
  canonicalKey?: string | null
  name: string
  location: string
  stockRole: 'anchor' | 'flavor_multiplier' | 'smart_snack' | 'staple'
  quantityText: string
  percentRemaining: number
  expiresAt: string | null
  autoRestock: boolean
  preferredStoreId: string | null
}

export type RecipeScope = 'global' | 'household'
export type RecipeOriginType = 'original' | 'promoted' | 'imported_url' | 'ai_hunted' | 'forked' | 'from_log'
export type RecipeMacroSource =
  | 'computed_ingredients'
  | 'computed_local_bindings'
  | 'imported_schema'
  | 'manual_override'
export type CookbookScope = 'global' | 'household' | 'personal'
export type CookbookVisibility = 'private' | 'household' | 'shared_link' | 'public_homelab'
export type HouseholdBindingSource =
  | 'user_selected'
  | 'pantry_auto'
  | 'prior_binding'
  | 'catalog_auto'
  | 'ai_researched'

export interface RecipeIngredientDTO {
  id: string
  recipeId: string
  sortOrder: number
  groupName?: string | null
  canonicalName: string
  canonicalKey: string
  quantity: number | null
  quantityMax?: number | null
  unit: string | null
  amountText: string
  packageSizeText?: string | null
  grams: number | null
  prepNote?: string | null
  isOptional: boolean
  isStaple: boolean
  defaultProductId?: string | null
  fallbackCalories?: number
  fallbackProteinG?: number
  fallbackCarbsG?: number
  fallbackFatG?: number
  fallbackFiberG?: number
  fallbackSugarG?: number
  fallbackAddedSugarG?: number
  fallbackSaturatedFatG?: number
  fallbackSodiumMg?: number
  fallbackSource?: string | null
}

export interface HouseholdRecipeBindingDTO {
  id: string
  householdId: string
  recipeId: string
  recipeIngredientId: string
  productId: string
  preferredStoreId?: string | null
  storeListingId?: string | null
  overrideQuantity?: number | null
  overrideUnit?: string | null
  overrideGrams?: number | null
  substitutionNote?: string | null
  bindingSource: HouseholdBindingSource
  confidence?: number | null
  lockedByUser: boolean
  product?: ProductDTO | null
}

export interface DishFamilyDTO {
  id: string
  parentId: string | null
  nodeKind: 'category' | 'dish_family'
  slug: string
  path: string
  depth: number
  name: string
  aliases: string[]
  description: string | null
  icon?: string | null
  coverImageUrl?: string | null
  wikiMarkdown?: string
  sortOrder: number
  isSystem: boolean
  recipeCount?: number
  children?: DishFamilyDTO[]
}

export interface CookbookDTO {
  id: string
  scope: CookbookScope
  householdId: string | null
  ownerUserId?: string | null
  ownerMemberId?: string | null
  slug: string
  title: string
  description: string | null
  coverImageUrl?: string | null
  coverTheme?: string | null
  chaptersJson: string[]
  wikiMarkdown: string
  visibility: CookbookVisibility
  isDefault: boolean
  forkedFromCookbookId?: string | null
  currentRevision: number
  recipeCount?: number
  archivedAt?: string | null
  createdAt?: string
  updatedAt?: string
}

export interface RecipeRevisionDTO {
  id: string
  recipeId: string
  revisionNumber: number
  authorUserId?: string | null
  authorMemberId?: string | null
  authorName?: string | null
  authorType: 'user' | 'ai' | 'system'
  changeType: 'create' | 'edit' | 'wiki_merge' | 'import' | 'rollback' | 'promote'
  summary: string | null
  snapshotJson: Record<string, unknown>
  wikiMarkdown: string
  diffMetaJson?: Record<string, unknown> | null
  createdAt: string
}

export interface CookbookRevisionDTO {
  id: string
  cookbookId: string
  revisionNumber: number
  authorUserId?: string | null
  authorMemberId?: string | null
  authorName?: string | null
  authorType: 'user' | 'ai' | 'system'
  changeType: 'create' | 'edit' | 'wiki_merge' | 'import' | 'rollback' | 'promote'
  summary: string | null
  snapshotJson: Record<string, unknown>
  wikiMarkdown: string
  diffMetaJson?: Record<string, unknown> | null
  createdAt: string
}

export interface CookbookShareDTO {
  id: string
  sourceHouseholdId: string
  cookbookId: string | null
  recipeId: string | null
  shareKind: 'link' | 'household'
  targetHouseholdId?: string | null
  shareToken?: string | null
  permission: 'read' | 'fork' | 'collaborate'
  allowFork: boolean
  label?: string | null
  expiresAt?: string | null
  revokedAt?: string | null
  viewCount: number
  forkCount: number
  lastAccessedAt?: string | null
  createdAt: string
}

export interface RecipeDTO {
  id: string
  householdId: string | null
  scope?: RecipeScope
  slug?: string | null
  title: string
  summary?: string | null
  dishFamilyId?: string | null
  dishFamilyName?: string | null
  dishFamilyPath?: string | null
  canonicalRecipeId?: string | null
  variantDiffSummary?: string | null
  forkedFromRecipeId?: string | null
  forkedViaShareId?: string | null
  sourceFoodLogId?: string | null
  originType?: RecipeOriginType
  sourceName?: string | null
  sourceAuthor?: string | null
  sourceUrl: string | null
  imageUrl: string | null
  servings: number
  prepMinutes: number | null
  cookMinutes: number | null
  effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
  equipmentTags: string[]
  kidFriendlyScore: number | null
  ingredientsJson: Array<{ name: string; amount: string; grams?: number; productId?: string }>
  ingredients?: RecipeIngredientDTO[]
  bindings?: HouseholdRecipeBindingDTO[]
  stepsJson: string[]
  memberTweaksJson: Record<string, string>
  ingredientFingerprint?: string | null
  anchorFingerprint?: string | null
  ingredientCoreKeys?: string[]
  tags?: string[]
  allergens?: string[]
  caloriesPerServing: number
  proteinPerServingG: number
  carbsPerServingG: number
  fatPerServingG: number
  fiberPerServingG: number
  sugarPerServingG?: number
  addedSugarPerServingG?: number
  saturatedFatPerServingG?: number
  sodiumPerServingMg?: number
  totalWeightGrams?: number | null
  macroSource?: RecipeMacroSource
  estimatedCostPerServingCents: number | null
  costCoverage?: {
    pricedCount: number
    totalNonStapleCount: number
    isPartial: boolean
  }
  outOfPocketToShopCents?: number | null
  wikiMarkdown?: string
  currentRevision?: number
  archivedAt?: string | null
  createdAt?: string
  updatedAt?: string
}

export interface MealPlanItemDTO {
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
  createdAt?: string
}

export interface MealPlanEntryDTO {
  id: string
  householdId: string
  planDate: string
  mealSlot: 'breakfast' | 'lunch' | 'dinner' | 'snack'
  recipeId: string | null
  title: string
  servings: number | null
  memberPortionsJson: Record<string, number>
  memberTweaksJson?: Record<string, MealPlanMemberTweak>
  notes: string | null
  recipe?: RecipeDTO | null
  items?: MealPlanItemDTO[]
  createdAt?: string
}

export type MealPlanNeedStatus = 'needed' | 'have_it' | 'skipped'

export interface MealPlanNeedDTO extends AggregatedMealPlanNeed {
  status: MealPlanNeedStatus
  adjustedQuantity: number | null
  adjustedUnit: string | null
  effectiveQuantity: number
  effectiveUnit: string | null
  notes: string | null
  onShoppingList: boolean
  shoppingListIds: string[]
  inPantry?: boolean
  pantryItemId?: string | null
  pantryItemName?: string | null
  pantryPercentRemaining?: number | null
  pantryQuantityText?: string | null
}

export type { GroceryAisle, NeedSourceProvenance }

export interface MealPlanNeedsSummaryDTO {
  totalCount: number
  neededCount: number
  haveItCount: number
  pantryCoveredCount?: number
  onListCount: number
  unsentNeededCount: number
  estimatedTotalCents: number | null
}

export interface MealPlanNeedsResponseDTO {
  ok: boolean
  weekStart: string
  weekEnd: string
  needs: MealPlanNeedDTO[]
  summary: MealPlanNeedsSummaryDTO
}

export interface MealPlanNeedUpdateInput {
  needKey: string
  status?: MealPlanNeedStatus
  adjustedQuantity?: number | null
  adjustedUnit?: string | null
  notes?: string | null
}

export interface SendMealPlanToGroceryListInput {
  weekStart: string
  endDate?: string
  listId?: string | '__new__'
  listTitle?: string
  needKeys?: string[]
  includeStaples?: boolean
  includeOptional?: boolean
  onlyUnsent?: boolean
}

export interface SendMealPlanToGroceryListResponseDTO {
  ok: boolean
  listId: string
  listTitle: string
  addedCount: number
  updatedCount: number
  items: ShoppingListItemDTO[]
}

export interface NutritionKnowledgeDocDTO {
  id: string
  title: string
  topic: string
  citation: string
  summary: string
  bodyMarkdown: string
  tags: string[]
}

export interface LocalStoreDTO {
  id: string
  householdId: string
  name: string
  chainSlug: string
  storeRole: 'primary' | 'bulk' | 'deals' | 'farmers_market' | 'specialty' | 'delivery'
  approved: boolean
  address: string | null
  zipCode: string | null
  latitude: number | null
  longitude: number | null
  distanceMiles: number | null
  websiteUrl: string | null
  supportsPickup: boolean
  supportsDelivery: boolean
}

export interface StoreDealDTO {
  id: string
  householdId: string
  storeId: string | null
  storeName?: string | null
  productId: string | null
  title: string
  description: string | null
  dealPriceCents: number | null
  regularPriceCents: number | null
  couponCode: string | null
  dealUrl: string | null
  startsAt: string | null
  endsAt: string | null
}

export interface ShoppingListItemDTO {
  id: string
  listId: string
  productId: string | null
  assignedStoreId: string | null
  assignedStoreName?: string | null
  chainSlug?: string | null
  assignedChainSlug?: string | null
  sourceRecipeId?: string | null
  sourceMealPlanEntryId?: string | null
  sourceNeedKey?: string | null
  sourceWeekStartDate?: string | null
  canonicalKey?: string | null
  name: string
  quantity: number
  unit: string | null
  aisle: string | null
  estimatedPriceCents: number | null
  storeItemUrl: string | null
  storeSku: string | null
  checked: boolean
  notes: string | null
}

export interface ShoppingListDTO {
  id: string
  householdId: string
  title: string
  status: 'draft' | 'active' | 'completed'
  weekStartDate: string | null
  createdAt: string
  items: ShoppingListItemDTO[]
  itemCount?: number
  checkedCount?: number
  estimatedTotalCents?: number
}

export type ConversationVisibility = 'private' | 'household'

export interface AgentConversationDTO {
  id: string
  householdId: string | null
  userId?: string | null
  agentId: string
  title: string
  visibility?: ConversationVisibility
  sessionOverrides: AgentSessionOverrides
  updatedAt: string
  createdAt: string
}

export type FamilyMessageSenderKind = 'member' | 'pip'
export type FamilyMessageCategory = 'note' | 'meal_idea' | 'grocery' | 'nudge'

export interface FamilyMessageDTO {
  id: string
  householdId: string
  fromMemberId: string | null
  toMemberId: string | null
  fromUserId: string | null
  senderKind: FamilyMessageSenderKind
  category: FamilyMessageCategory
  body: string
  linkedHref: string | null
  readAt: string | null
  createdAt: string
  fromMemberName: string | null
  toMemberName: string | null
  isMine: boolean
  isUnread: boolean
}

export interface AgentMessageDTO {
  id: string
  conversationId: string
  role: 'user' | 'assistant'
  content: string
  senderUserId?: string | null
  senderMemberId?: string | null
  senderDisplayName?: string | null
  providerId?: string | null
  modelId?: string | null
  effort?: AgentEffort | null
  reasoning?: string | null
  traceJson?: AgentTraceEntry[] | null
  productCards?: ProductDTO[]
  loggedItems?: Array<{ id?: string; title: string; calories: number; proteinG: number }>
  contextTokens?: number
  contextWindow?: number
  createdAt: string
}

export interface ChatTurnResponse {
  ok: boolean
  conversationId?: string
  response: string
  reasoning?: string | null
  provider?: string
  model?: string
  effort?: AgentEffort | null
  trace?: AgentTraceEntry[]
  productCards?: ProductDTO[]
  loggedItems?: Array<{ id?: string; title: string; calories: number; proteinG: number }>
  contextTokens?: number
  contextWindow?: number
  error?: string
}

export interface VoiceSessionResponse {
  ok: boolean
  mode: 'realtime' | 'modular'
  configured?: boolean
  providerId?: string
  providerLabel?: string
  model?: string
  voice?: string
  websocketUrl?: string
  realtimeUrl?: string
  wsUrl?: string
  clientSecret?: string | null
  ephemeralToken?: string | null
  ephemeralExpiresAt?: number | null
  sttAvailable?: boolean
  ttsAvailable?: boolean
  sttEndpoint?: string
  ttsEndpoint?: string
  endpoints?: {
    transcribe?: string
    chat?: string
    turn?: string
    speak?: string
  }
  agentId?: string
  fallbackModular?: boolean
  fallbackReason?: string
  message?: string
  warning?: string
  error?: string
}

/* ============================================================================
 * Core Fetch Helper
 * ============================================================================ */

export class ApiError extends Error {
  status: number
  payload: unknown

  constructor(message: string, status: number, payload?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.payload = payload
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers,
  })

  const contentType = res.headers.get('content-type') ?? ''
  const isJson = contentType.includes('application/json')
  let payload: unknown = isJson ? await res.json().catch(() => ({})) : await res.text().catch(() => '')
  // Some proxies / SvelteKit guards answer with JSON but a text/plain content type (or vice versa).
  if (!isJson && typeof payload === 'string' && /^\s*[{[]/.test(payload)) {
    try {
      payload = JSON.parse(payload)
    } catch {
      // keep plain text
    }
  }

  if (!res.ok) {
    throw new ApiError(extractErrorMessage(payload, res), res.status, payload)
  }

  return payload as T
}

/** Human-readable error from JSON `{error|message}` bodies or plain-text/HTML proxy & CSRF responses. */
export function extractErrorMessage(payload: unknown, res: Pick<Response, 'status' | 'statusText'>): string {
  if (typeof payload === 'object' && payload !== null) {
    const p = payload as { error?: unknown; message?: unknown }
    if (typeof p.error === 'string' && p.error.trim()) return p.error.trim()
    if (typeof p.error === 'object' && p.error !== null && typeof (p.error as { message?: unknown }).message === 'string') {
      return String((p.error as { message: string }).message)
    }
    if (typeof p.message === 'string' && p.message.trim()) return p.message.trim()
  }
  if (typeof payload === 'string' && payload.trim()) {
    const text = payload
      .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (text) {
      const hint = /cross-site|csrf|forbidden/i.test(text) && res.status === 403
        ? ' (blocked by a cross-site/CSRF or proxy check)'
        : ''
      return `${text.slice(0, 240)}${hint} [HTTP ${res.status}]`
    }
  }
  return `Request failed (${res.status}${res.statusText ? ` ${res.statusText}` : ''})`
}

/** Encodes a Blob as base64 (no data: prefix) in the browser or Bun/Node. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer())
  if (typeof Buffer !== 'undefined') return Buffer.from(buf).toString('base64')
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function asArray<T>(val: unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : []
}

/* ============================================================================
 * Typed API Client for All PLAN.md Section 2.2 Routes
 * ============================================================================ */

export const api = {
  // --- Auth ---
  async getMe(): Promise<SessionMeResponse> {
    const res = await request<Partial<SessionMeResponse>>('/api/auth/me')
    return {
      ok: res.ok ?? true,
      user: res.user ?? null,
      household: res.household ?? null,
      members: asArray<HouseholdMemberDTO>(res.members),
      activeMemberId: res.activeMemberId ?? res.members?.[0]?.id ?? null,
      householdRole: res.householdRole ?? null,
      isHouseholdAdmin: res.isHouseholdAdmin ?? false,
      pendingHouseholdLinks: asArray<PendingHouseholdLinkDTO>(res.pendingHouseholdLinks),
    }
  },

  getAuthProviders() {
    return request<{
      ok: boolean
      providers: AuthProviderDTO[]
    }>('/api/auth/providers')
  },

  async getAuthIdentities(): Promise<AuthIdentitiesResponse> {
    const res = await request<Partial<AuthIdentitiesResponse>>('/api/auth/identities')
    return {
      ok: res.ok ?? true,
      hasPassword: Boolean(res.hasPassword),
      providers: asArray<AuthProviderDTO>(res.providers),
      identities: asArray<LinkedIdentityDTO>(res.identities),
    }
  },

  startOAuthLink(providerId: string, next = '/settings/profile') {
    return request<{ ok: boolean; authorizationUrl: string }>(
      `/api/auth/oauth/${encodeURIComponent(providerId)}/link`,
      {
        method: 'POST',
        body: JSON.stringify({ next }),
      },
    )
  },

  unlinkAuthIdentity(identityId: string) {
    return request<{ ok: boolean; unlinkedId: string; remainingCount: number }>(
      `/api/auth/identities/${encodeURIComponent(identityId)}`,
      { method: 'DELETE' },
    )
  },

  login(body: { email: string; password: string }) {
    return request<{ ok: boolean; user?: AuthUser; error?: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  register(body: {
    email: string
    password: string
    name: string
    householdName?: string
    inviteToken?: string
  }) {
    return request<{ ok: boolean; user?: AuthUser; error?: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  logout() {
    return request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' })
  },

  // --- Household & Family ---
  async getHousehold(): Promise<{ household: HouseholdDTO | null; members: HouseholdMemberDTO[] }> {
    const res = await request<{ household?: HouseholdDTO | null; members?: HouseholdMemberDTO[] }>('/api/household')
    return { household: res.household ?? null, members: asArray<HouseholdMemberDTO>(res.members) }
  },

  updateHousehold(patch: Partial<HouseholdDTO>) {
    return request<{ ok: boolean; household: HouseholdDTO }>('/api/household', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },

  addMember(
    body: Partial<HouseholdMemberDTO> & {
      displayName: string
      customTargetOverrides?: {
        dailyCalorieTarget?: number | null
        dailyProteinTargetG?: number | null
        dailyCarbsTargetG?: number | null
        dailyFatTargetG?: number | null
        dailyFiberTargetG?: number | null
      } | null
    },
  ) {
    return request<{ ok: boolean; member: HouseholdMemberDTO }>('/api/household/members', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  updateMember(
    id: string,
    patch: Partial<HouseholdMemberDTO> & {
      customTargetOverrides?: {
        dailyCalorieTarget?: number | null
        dailyProteinTargetG?: number | null
        dailyCarbsTargetG?: number | null
        dailyFatTargetG?: number | null
        dailyFiberTargetG?: number | null
      } | null
      recalculateTargets?: boolean
      regenerateDietaryInstructions?: boolean
    },
  ) {
    return request<{ ok: boolean; member: HouseholdMemberDTO }>(`/api/household/members/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },

  deleteMember(id: string) {
    return request<{ ok: boolean }>(`/api/household/members/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },

  createInvite(body: { email?: string; memberId?: string; expiresInHours?: number }) {
    return request<{ ok: boolean; invite?: { id: string; token: string; url?: string; expiresAt: string }; url?: string; token?: string }>(
      '/api/household/invites',
      { method: 'POST', body: JSON.stringify(body) },
    )
  },

  getInvite(token: string) {
    return request<{
      ok: boolean
      invite?: {
        id: string
        householdId: string
        householdName: string
        email: string | null
        memberDisplayName: string | null
        expiresAt: string
        expired: boolean
        accepted: boolean
      }
      error?: string
    }>(`/api/invites/${encodeURIComponent(token)}`)
  },

  acceptInvite(token: string) {
    return request<{ ok: boolean; householdId?: string; error?: string }>(`/api/invites/${encodeURIComponent(token)}/accept`, {
      method: 'POST',
    })
  },

  acceptPendingHouseholdLink(memberId: string) {
    return request<{ ok: boolean; householdId: string; member: HouseholdMemberDTO }>(
      `/api/household/pending-links/${encodeURIComponent(memberId)}/accept`,
      { method: 'POST' },
    )
  },

  declinePendingHouseholdLink(memberId: string) {
    return request<{ ok: boolean; declined: boolean; memberId: string }>(
      `/api/household/pending-links/${encodeURIComponent(memberId)}/decline`,
      { method: 'POST' },
    )
  },

  // --- Family Messages ---
  async listFamilyMessages(): Promise<{
    messages: FamilyMessageDTO[]
    unreadCount: number
    myMemberId: string | null
  }> {
    const res = await request<{
      ok?: boolean
      messages?: FamilyMessageDTO[]
      unreadCount?: number
      myMemberId?: string | null
    }>('/api/family-messages')
    const messages = asArray<FamilyMessageDTO>(res.messages)
    return {
      messages,
      unreadCount: typeof res.unreadCount === 'number' ? res.unreadCount : messages.filter((m) => m.isUnread).length,
      myMemberId: res.myMemberId ?? null,
    }
  },

  sendFamilyMessage(body: {
    toMemberId?: string | null
    body: string
    category?: FamilyMessageCategory
    linkedHref?: string | null
  }) {
    return request<{ ok: boolean; message: FamilyMessageDTO }>('/api/family-messages', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  markFamilyMessageRead(id: string, read = true) {
    return request<{ ok: boolean; message: FamilyMessageDTO }>(
      `/api/family-messages/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ read }),
      },
    )
  },

  deleteFamilyMessage(id: string) {
    return request<{ ok: boolean; deletedId?: string }>(
      `/api/family-messages/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    )
  },

  // --- Admin › 4-Lane AI Providers, Capabilities, Agents & Docs ---
  async getAiCapabilities(): Promise<AiCapabilitiesDTO> {
    const res = await request<{ capabilities?: AiCapabilitiesDTO }>('/api/ai/capabilities')
    return res.capabilities ?? createDefaultAiCapabilities()
  },

  async listProviders(): Promise<ProviderRecordDTO[]> {
    const res = await request<{ providers?: ProviderRecordDTO[] } | ProviderRecordDTO[]>('/api/admin/providers')
    return Array.isArray(res) ? res : asArray<ProviderRecordDTO>(res.providers)
  },

  saveProvider(
    id: string,
    body: ProviderUpsertBody,
  ) {
    return request<{ ok: boolean; provider: ProviderRecordDTO; capabilities?: AiCapabilitiesDTO }>(
      `/api/admin/providers/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      },
    )
  },

  deleteProvider(id: string) {
    return request<{ ok: boolean; deletedId?: string; resetToBuiltin?: boolean; capabilities?: AiCapabilitiesDTO }>(
      `/api/admin/providers/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    )
  },

  testProvider(id: string, body?: { baseUrl?: string; apiKey?: string; runtimeApi?: string }) {
    return request<{
      ok: boolean
      reachable?: boolean
      verified?: boolean
      persisted?: boolean
      provider?: ProviderRecordDTO
      capabilities?: AiCapabilitiesDTO
      source?: 'live' | 'catalog'
      latencyMs?: number
      models?: string[]
      message?: string
      error?: string
    }>(
      `/api/admin/providers/${encodeURIComponent(id)}/test`,
      { method: 'POST', body: JSON.stringify(body ?? {}) },
    )
  },

  fetchProviderModels(id: string, body?: { baseUrl?: string; apiKey?: string; runtimeApi?: string; saveToConfig?: boolean }) {
    return request<{ ok: boolean; live?: boolean; models?: string[]; latencyMs?: number; error?: string }>(
      `/api/admin/providers/${encodeURIComponent(id)}/models`,
      { method: 'POST', body: JSON.stringify(body ?? {}) },
    )
  },

  oauthAction(id: string, action: OAuthAction, input?: string) {
    return request<OAuthActionResponse>(
      `/api/admin/providers/${encodeURIComponent(id)}/oauth`,
      { method: 'POST', body: JSON.stringify(action === 'input' ? { action, input } : { action }) },
    )
  },

  /** Paste the final localhost callback URL (or code) for a waiting loopback sign-in (Google AI Ultra). */
  submitOAuthInput(id: string, input: string) {
    return api.oauthAction(id, 'input', input)
  },

  // --- Family / Household AI Providers ---
  async listHouseholdProviders(): Promise<{
    providers: ProviderRecordDTO[]
    capabilities?: AiCapabilitiesDTO
  }> {
    const res = await request<{ providers?: ProviderRecordDTO[]; capabilities?: AiCapabilitiesDTO }>(
      '/api/household/providers',
    )
    return {
      providers: asArray<ProviderRecordDTO>(res.providers),
      capabilities: res.capabilities,
    }
  },

  getHouseholdProvider(id: string) {
    return request<{ ok: boolean; provider: ProviderRecordDTO }>(
      `/api/household/providers/${encodeURIComponent(id)}`,
    )
  },

  saveHouseholdProvider(
    id: string,
    body: ProviderUpsertBody,
  ) {
    return request<{ ok: boolean; provider: ProviderRecordDTO; capabilities?: AiCapabilitiesDTO }>(
      `/api/household/providers/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
      },
    )
  },

  deleteHouseholdProvider(id: string) {
    return request<{ ok: boolean; deletedId?: string; resetToBuiltin?: boolean; capabilities?: AiCapabilitiesDTO }>(
      `/api/household/providers/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    )
  },

  testHouseholdProvider(id: string, body?: { baseUrl?: string; apiKey?: string; runtimeApi?: string }) {
    return request<{
      ok: boolean
      reachable?: boolean
      verified?: boolean
      persisted?: boolean
      provider?: ProviderRecordDTO
      capabilities?: AiCapabilitiesDTO
      source?: 'live' | 'catalog'
      latencyMs?: number
      models?: string[]
      message?: string
      error?: string
    }>(
      `/api/household/providers/${encodeURIComponent(id)}/test`,
      { method: 'POST', body: JSON.stringify(body ?? {}) },
    )
  },

  fetchHouseholdProviderModels(
    id: string,
    body?: { baseUrl?: string; apiKey?: string; runtimeApi?: string; saveToConfig?: boolean },
  ) {
    return request<{ ok: boolean; live?: boolean; models?: string[]; latencyMs?: number; error?: string }>(
      `/api/household/providers/${encodeURIComponent(id)}/models`,
      { method: 'POST', body: JSON.stringify(body ?? {}) },
    )
  },

  householdProviderOAuth(id: string, action: OAuthAction, input?: string) {
    return request<OAuthActionResponse>(
      `/api/household/providers/${encodeURIComponent(id)}/oauth`,
      { method: 'POST', body: JSON.stringify(action === 'input' ? { action, input } : { action }) },
    )
  },

  submitHouseholdOAuthInput(id: string, input: string) {
    return api.householdProviderOAuth(id, 'input', input)
  },

  async listAgents(): Promise<AgentConfigDTO[]> {
    const res = await request<{ agents?: AgentConfigDTO[] } | AgentConfigDTO[]>('/api/admin/agents')
    return Array.isArray(res) ? res : asArray<AgentConfigDTO>(res.agents)
  },

  updateAgent(agentId: string, body: Partial<AgentConfigDTO>) {
    return request<{ ok: boolean; agent?: AgentConfigDTO }>(`/api/admin/agents/${encodeURIComponent(agentId)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    })
  },

  async listDocs(): Promise<AgentDocSummaryDTO[]> {
    const res = await request<{ docs?: AgentDocSummaryDTO[] } | AgentDocSummaryDTO[]>('/api/admin/docs')
    return Array.isArray(res) ? res : asArray<AgentDocSummaryDTO>(res.docs)
  },

  getDoc(docId: string) {
    return request<AgentDocDetailDTO & { ok?: boolean }>(`/api/admin/docs/${docId}`)
  },

  saveDocOverride(docId: string, markdownContent: string) {
    return request<{ ok: boolean }>(`/api/admin/docs/${docId}`, {
      method: 'PUT',
      body: JSON.stringify({ markdownContent }),
    })
  },

  resetDocOverride(docId: string) {
    return request<{ ok: boolean }>(`/api/admin/docs/${docId}`, {
      method: 'DELETE',
    })
  },

  // --- Products, Meilisearch & Barcode ---
  async searchProducts(params: {
    q?: string
    source?: string
    store?: string
    flag?: string
    maxCal?: number | null
    minProtein?: number | null
    novaGroup?: number | null
    limit?: number
  } = {}): Promise<{ products: ProductDTO[]; total: number; engine?: string }> {
    const qs = new URLSearchParams()
    if (params.q) qs.set('q', params.q)
    if (params.source) qs.set('source', params.source)
    if (params.store) qs.set('store', params.store)
    if (params.flag) qs.set('flag', params.flag)
    if (typeof params.maxCal === 'number' && params.maxCal > 0) qs.set('maxCal', String(params.maxCal))
    if (typeof params.minProtein === 'number' && params.minProtein > 0) qs.set('minProtein', String(params.minProtein))
    if (typeof params.novaGroup === 'number' && params.novaGroup > 0) qs.set('novaGroup', String(params.novaGroup))
    if (params.limit) qs.set('limit', String(params.limit))
    const query = qs.toString()
    const res = await request<{ products?: ProductDTO[]; hits?: ProductDTO[]; total?: number; engine?: string }>(
      `/api/products/search${query ? `?${query}` : ''}`,
    )
    const products = asArray<ProductDTO>(res.products ?? res.hits)
    return { products, total: res.total ?? products.length, engine: res.engine }
  },

  createProduct(body: Partial<ProductDTO> & { name: string }) {
    return request<{ ok: boolean; product: ProductDTO }>('/api/products', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  lookupBarcode(upc: string) {
    return request<{ ok: boolean; product?: ProductDTO | null; source?: string; error?: string }>(
      `/api/products/barcode/${encodeURIComponent(upc.trim())}`,
    )
  },

  researchProduct(body: {
    query: string
    householdId?: string | null
    mode?: 'auto' | 'single' | 'discover'
    sessionOverrides?: AgentSessionOverrides
  }) {
    return request<{
      ok: boolean
      response?: string
      productCards?: ProductDTO[]
      products?: ProductDTO[]
      trace?: AgentTraceEntry[]
      error?: string
    }>('/api/products/research', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  // --- Food Logs & Calibrated Photo ---
  async getLogs(date: string, memberId?: string | null): Promise<LogsDayResponse> {
    const qs = new URLSearchParams({ date })
    if (memberId) qs.set('memberId', memberId)
    const res = await request<Partial<LogsDayResponse>>(`/api/logs?${qs.toString()}`)
    return {
      ok: res.ok ?? true,
      date: res.date ?? date,
      memberId: res.memberId ?? memberId ?? undefined,
      logs: asArray<FoodLogDTO>(res.logs),
      totals: res.totals ?? { calories: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0, addedSugarG: 0, sodiumMg: 0 },
      target: res.target ?? null,
      rolling7Days: asArray<RollingDaySummary>(res.rolling7Days),
      pendingQueueCount: res.pendingQueueCount ?? 0,
    }
  },

  createLog(body: {
    memberId?: string | null
    logDate: string
    loggedAt?: string
    mealSlot?: MealSlot
    productId?: string | null
    recipeId?: string | null
    title: string
    rawInputText?: string | null
    captureMethod?: CaptureMethod
    enqueueSolidify?: boolean
    servings?: number
    grams?: number | null
    calories?: number
    proteinG?: number
    carbsG?: number
    fatG?: number
    fiberG?: number
    addedSugarG?: number
    sodiumMg?: number
    calibrationJson?: Record<string, unknown> | null
  }) {
    return request<{ ok: boolean; log: FoodLogDTO }>('/api/logs', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  updateLog(id: string, patch: Partial<FoodLogDTO>) {
    return request<{ ok: boolean; log: FoodLogDTO }>(`/api/logs/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },

  deleteLog(id: string) {
    return request<{ ok: boolean }>(`/api/logs/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  solidifyLog(id: string, body?: { confirm?: boolean }) {
    return request<{ ok: boolean; log?: FoodLogDTO; error?: string }>(`/api/logs/${encodeURIComponent(id)}/solidify`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    })
  },

  analyzeMealPhoto(body: {
    imageBase64: string
    mimeType: string
    householdId?: string | null
    dinnerwareId?: string | null
    scaleReference?: ScaleReferenceKind
    notes?: string
    sessionOverrides?: AgentSessionOverrides
  }) {
    return request<VisionAnalyzeResponse>('/api/logs/photo', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  // --- Pantry ---
  async listPantry(): Promise<PantryItemDTO[]> {
    const res = await request<{ items?: PantryItemDTO[] } | PantryItemDTO[]>('/api/pantry')
    return Array.isArray(res) ? res : asArray<PantryItemDTO>(res.items)
  },

  createPantryItem(body: Partial<PantryItemDTO> & { name: string }) {
    return request<{ ok: boolean; item: PantryItemDTO }>('/api/pantry', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  updatePantryItem(id: string, patch: Partial<PantryItemDTO>) {
    return request<{ ok: boolean; item: PantryItemDTO }>(`/api/pantry/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },

  deletePantryItem(id: string) {
    return request<{ ok: boolean }>(`/api/pantry/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  restockPantryFromGroceryList(body: { listId: string; clearChecked?: boolean }) {
    return request<{
      ok: boolean
      restockedCount: number
      createdCount: number
      updatedCount: number
      clearedCount: number
    }>('/api/pantry/restock', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  // --- Recipes, Meal Plans & Nutrition KB ---
  async listRecipes(q?: string): Promise<RecipeDTO[]> {
    const qs = q ? `?q=${encodeURIComponent(q)}` : ''
    const res = await request<{ recipes?: RecipeDTO[] } | RecipeDTO[]>(`/api/recipes${qs}`)
    return Array.isArray(res) ? res : asArray<RecipeDTO>(res.recipes)
  },

  createRecipe(body: Partial<RecipeDTO> & { title: string }) {
    return request<{ ok: boolean; recipe: RecipeDTO }>('/api/recipes', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  importRecipeUrl(url: string) {
    return request<{ ok: boolean; recipe?: RecipeDTO; error?: string }>('/api/recipes/import-url', {
      method: 'POST',
      body: JSON.stringify({ url }),
    })
  },

  async getMealPlan(weekStart: string, endDate?: string): Promise<MealPlanEntryDTO[]> {
    const qs = new URLSearchParams({ weekStart })
    if (endDate) qs.set('endDate', endDate)
    const res = await request<{ entries?: MealPlanEntryDTO[]; plan?: MealPlanEntryDTO[] } | MealPlanEntryDTO[]>(
      `/api/meal-plan?${qs.toString()}`,
    )
    return Array.isArray(res) ? res : asArray<MealPlanEntryDTO>(res.entries ?? res.plan)
  },

  createMealPlanEntry(body: {
    planDate: string
    mealSlot: 'breakfast' | 'lunch' | 'dinner' | 'snack'
    recipeId?: string | null
    title: string
    servings?: number | null
    memberPortionsJson?: Record<string, number>
    memberTweaksJson?: Record<string, MealPlanMemberTweak>
    notes?: string | null
    items?: Array<{
      name: string
      quantity?: number
      unit?: string | null
      category?: string | null
      productId?: string | null
      notes?: string | null
    }>
  }) {
    return request<{ ok: boolean; entry: MealPlanEntryDTO }>('/api/meal-plan', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  updateMealPlanEntry(
    id: string,
    patch: {
      planDate?: string
      mealSlot?: 'breakfast' | 'lunch' | 'dinner' | 'snack'
      recipeId?: string | null
      title?: string
      servings?: number | null
      memberPortionsJson?: Record<string, number>
      memberTweaksJson?: Record<string, MealPlanMemberTweak>
      notes?: string | null
    },
  ) {
    return request<{ ok: boolean; entry: MealPlanEntryDTO }>(`/api/meal-plan/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },

  deleteMealPlanEntry(id: string) {
    return request<{ ok: boolean }>(`/api/meal-plan/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  generateMealPlan(body: {
    weekStart: string
    days?: number
    notes?: string
    prioritizePantry?: boolean
    kidFriendly?: boolean
    sessionOverrides?: AgentSessionOverrides
  }) {
    return request<{ ok: boolean; entries?: MealPlanEntryDTO[]; response?: string; error?: string }>('/api/meal-plan/generate', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  async getMealPlanNeeds(weekStart: string, endDate?: string): Promise<MealPlanNeedsResponseDTO> {
    const qs = new URLSearchParams({ weekStart })
    if (endDate) qs.set('endDate', endDate)
    return request<MealPlanNeedsResponseDTO>(`/api/meal-plan/needs?${qs.toString()}`)
  },

  updateMealPlanNeedState(
    body:
      | ({ weekStart: string } & MealPlanNeedUpdateInput)
      | { weekStart: string; updates: MealPlanNeedUpdateInput[] },
  ) {
    return request<{ ok: boolean; weekStart: string }>('/api/meal-plan/needs', {
      method: 'PATCH',
      body: JSON.stringify(body),
    })
  },

  createMealPlanItem(body: {
    weekStartDate: string
    mealPlanEntryId?: string | null
    name: string
    quantity?: number
    unit?: string | null
    category?: string | null
    productId?: string | null
    notes?: string | null
  }) {
    return request<{ ok: boolean; item: MealPlanItemDTO }>('/api/meal-plan/items', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  deleteMealPlanItem(id: string) {
    return request<{ ok: boolean; deletedId: string }>(
      `/api/meal-plan/items?id=${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    )
  },

  sendMealPlanToGroceryList(body: SendMealPlanToGroceryListInput) {
    return request<SendMealPlanToGroceryListResponseDTO>('/api/meal-plan/send-to-grocery-list', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  async searchNutritionKb(q = ''): Promise<NutritionKnowledgeDocDTO[]> {
    const qs = q ? `?q=${encodeURIComponent(q)}` : ''
    const res = await request<{ docs?: NutritionKnowledgeDocDTO[]; articles?: NutritionKnowledgeDocDTO[] } | NutritionKnowledgeDocDTO[]>(
      `/api/nutrition-kb${qs}`,
    )
    return Array.isArray(res) ? res : asArray<NutritionKnowledgeDocDTO>(res.docs ?? res.articles)
  },

  // --- Stores, Deals & Shopping Lists ---
  async listStores(): Promise<LocalStoreDTO[]> {
    const res = await request<{ stores?: LocalStoreDTO[] } | LocalStoreDTO[]>('/api/stores')
    return Array.isArray(res) ? res : asArray<LocalStoreDTO>(res.stores)
  },

  createStore(body: Partial<LocalStoreDTO> & { name: string; metadata?: Record<string, unknown> }) {
    return request<{ ok: boolean; store: LocalStoreDTO }>('/api/stores', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  updateStore(id: string, patch: Partial<LocalStoreDTO>) {
    return request<{ ok: boolean; store: LocalStoreDTO }>(`/api/stores/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },

  deleteStore(id: string) {
    return request<{ ok: boolean }>(`/api/stores/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  discoverStores(body: {
    zipCode?: string | null
    latitude?: number | null
    longitude?: number | null
    maxTravelMiles?: number
    boundary?: ShoppingBoundaryDTO | null
    saveDiscovered?: boolean
    useAgent?: boolean
  }) {
    return request<{
      ok: boolean
      stores?: LocalStoreDTO[]
      discovered?: StoreSuggestionDTO[]
      savedCount?: number
      agentNotes?: string | null
      home?: { lat: number; lng: number; zipCode: string | null; maxTravelMiles: number; boundary?: ShoppingBoundaryDTO | null }
      message?: string
      error?: string
    }>('/api/stores/discover', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  async searchLocations(q: string): Promise<LocationSuggestionDTO[]> {
    const res = await request<{ ok: boolean; locations?: LocationSuggestionDTO[] }>(
      `/api/stores/search?mode=location&q=${encodeURIComponent(q)}`,
    )
    return asArray<LocationSuggestionDTO>(res.locations)
  },

  async searchStoreSuggestions(params: {
    q: string
    lat?: number | null
    lng?: number | null
    radiusMiles?: number
  }): Promise<StoreSuggestionDTO[]> {
    const qs = new URLSearchParams({ mode: 'stores', q: params.q })
    if (typeof params.lat === 'number' && Number.isFinite(params.lat)) qs.set('lat', String(params.lat))
    if (typeof params.lng === 'number' && Number.isFinite(params.lng)) qs.set('lng', String(params.lng))
    if (typeof params.radiusMiles === 'number' && params.radiusMiles > 0) {
      qs.set('radiusMiles', String(params.radiusMiles))
    }
    const res = await request<{ ok: boolean; stores?: StoreSuggestionDTO[] }>(`/api/stores/search?${qs.toString()}`)
    return asArray<StoreSuggestionDTO>(res.stores)
  },

  async listDeals(): Promise<StoreDealDTO[]> {
    const res = await request<{ deals?: StoreDealDTO[] } | StoreDealDTO[]>('/api/deals')
    return Array.isArray(res) ? res : asArray<StoreDealDTO>(res.deals)
  },

  createDeal(body: Partial<StoreDealDTO> & { title: string }) {
    return request<{ ok: boolean; deal: StoreDealDTO }>('/api/deals', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  deleteDeal(id: string) {
    return request<{ ok: boolean }>(`/api/deals/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  async listShoppingLists(): Promise<ShoppingListDTO[]> {
    const res = await request<{ lists?: ShoppingListDTO[] } | ShoppingListDTO[]>('/api/shopping-lists')
    return Array.isArray(res) ? res : asArray<ShoppingListDTO>(res.lists)
  },

  createShoppingList(body: {
    title: string
    status?: 'draft' | 'active' | 'completed'
    weekStartDate?: string | null
    items?: Array<{
      productId?: string | null
      assignedStoreId?: string | null
      name: string
      quantity?: number
      unit?: string
      aisle?: string | null
      estimatedPriceCents?: number | null
      storeItemUrl?: string | null
      storeSku?: string | null
      notes?: string | null
    }>
  }) {
    return request<{ ok: boolean; list: ShoppingListDTO }>('/api/shopping-lists', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  updateShoppingList(
    listId: string,
    body: {
      title?: string
      status?: 'draft' | 'active' | 'completed'
      weekStartDate?: string | null
      action?: 'clear_checked' | 'uncheck_all' | 'check_all'
    },
  ) {
    return request<{
      ok: boolean
      list: ShoppingListDTO
      items: ShoppingListItemDTO[]
      affectedCount: number
    }>(`/api/shopping-lists/${encodeURIComponent(listId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    })
  },

  deleteShoppingList(listId: string) {
    return request<{ ok: boolean; deletedId: string }>(`/api/shopping-lists/${encodeURIComponent(listId)}`, {
      method: 'DELETE',
    })
  },

  addShoppingListItem(
    listId: string,
    body: {
      name: string
      quantity?: number
      unit?: string
      aisle?: string
      productId?: string | null
      assignedStoreId?: string | null
      estimatedPriceCents?: number | null
      storeItemUrl?: string | null
      storeSku?: string | null
      notes?: string | null
    },
  ) {
    return request<{ ok: boolean; item: ShoppingListItemDTO }>(`/api/shopping-lists/${encodeURIComponent(listId)}/items`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  updateShoppingListItem(listId: string, itemId: string, patch: Partial<ShoppingListItemDTO>) {
    return request<{ ok: boolean; item: ShoppingListItemDTO }>(
      `/api/shopping-lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    )
  },

  deleteShoppingListItem(listId: string, itemId: string) {
    return request<{ ok: boolean }>(`/api/shopping-lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}`, {
      method: 'DELETE',
    })
  },

  optimizeShoppingList(listId: string) {
    return request<{ ok: boolean; assignments?: unknown[]; items?: ShoppingListItemDTO[]; error?: string }>(
      `/api/shopping-lists/${encodeURIComponent(listId)}/optimize`,
      { method: 'POST' },
    )
  },

  getExtensionPayload(listId: string) {
    return request<{
      ok?: boolean
      listId: string
      listTitle?: string
      walmartItems: Array<{
        itemId: string
        name: string
        quantity: number
        storeSku?: string | null
        storeItemUrl?: string | null
        estimatedPriceCents?: number | null
      }>
    }>(`/api/shopping-lists/${encodeURIComponent(listId)}/extension-payload`)
  },

  // --- AI Chat, STT & Voice ---
  async listConversations(): Promise<AgentConversationDTO[]> {
    const res = await request<{ conversations?: AgentConversationDTO[] } | AgentConversationDTO[]>('/api/ai/conversations')
    return Array.isArray(res) ? res : asArray<AgentConversationDTO>(res.conversations)
  },

  createConversation(body: {
    agentId: string
    title?: string
    visibility?: ConversationVisibility
    sessionOverrides?: AgentSessionOverrides
  }) {
    return request<{ ok: boolean; conversation: AgentConversationDTO }>('/api/ai/conversations', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  updateConversation(
    id: string,
    patch: {
      title?: string
      visibility?: ConversationVisibility
      sessionOverrides?: AgentSessionOverrides
      memorySummary?: string | null
    },
  ) {
    return request<{ ok: boolean; conversation: AgentConversationDTO }>(
      `/api/ai/conversations/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    )
  },

  getConversation(id: string) {
    return request<{ ok?: boolean; conversation: AgentConversationDTO; messages: AgentMessageDTO[] }>(
      `/api/ai/conversations/${encodeURIComponent(id)}`,
    )
  },

  sendChatTurn(body: {
    agentId: string
    conversationId?: string | null
    memberId?: string | null
    visibility?: ConversationVisibility
    timeZone?: string
    message: string
    sessionOverrides?: AgentSessionOverrides
  }) {
    let browserTimeZone = body.timeZone
    if (!browserTimeZone) {
      try {
        browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
      } catch {
        browserTimeZone = undefined
      }
    }
    return request<ChatTurnResponse>('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify({
        ...body,
        ...(browserTimeZone ? { timeZone: browserTimeZone } : {}),
      }),
    })
  },

  streamChatTurn(
    body: {
      agentId: string
      conversationId?: string | null
      memberId?: string | null
      visibility?: ConversationVisibility
      timeZone?: string
      message: string
      attachments?: Array<{ type: 'image'; mimeType: string; data: string; filename?: string }>
      sessionOverrides?: AgentSessionOverrides
    },
    signal?: AbortSignal,
  ) {
    let browserTimeZone = body.timeZone
    if (!browserTimeZone) {
      try {
        browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
      } catch {
        browserTimeZone = undefined
      }
    }
    return fetch('/api/ai/chat/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(browserTimeZone ? { 'X-Timezone': browserTimeZone } : {}),
      },
      credentials: 'include',
      body: JSON.stringify({
        ...body,
        ...(browserTimeZone ? { timeZone: browserTimeZone } : {}),
      }),
      signal,
    })
  },

  /**
   * Uploads recorded speech for transcription as JSON base64 (`application/json`), which LAN reverse
   * proxies, WAFs and SvelteKit's form-CSRF guard never block. Falls back to multipart/form-data only
   * if the JSON upload is rejected as unsupported (older servers).
   */
  async transcribeAudio(
    blob: Blob,
    filename = 'speech.webm',
    options?: { prompt?: string; providerId?: string; language?: string; transport?: 'json' | 'multipart' },
  ): Promise<TranscribeAudioResponse> {
    const mimeType = (blob.type || 'audio/webm').split(';')[0]!.trim() || 'audio/webm'
    const sendMultipart = () => {
      const form = new FormData()
      form.append('audio', blob, filename)
      if (options?.prompt) form.append('prompt', options.prompt)
      if (options?.providerId) form.append('providerId', options.providerId)
      if (options?.language) form.append('language', options.language)
      return request<TranscribeAudioResponse>('/api/ai/transcribe', { method: 'POST', body: form })
    }
    if (options?.transport === 'multipart') return sendMultipart()

    const audioBase64 = await blobToBase64(blob)
    try {
      return await request<TranscribeAudioResponse>('/api/ai/transcribe', {
        method: 'POST',
        body: JSON.stringify({
          audioBase64,
          mimeType,
          filename,
          ...(options?.prompt ? { prompt: options.prompt } : {}),
          ...(options?.providerId ? { providerId: options.providerId } : {}),
          ...(options?.language ? { language: options.language } : {}),
        }),
      })
    } catch (err) {
      if (err instanceof ApiError && (err.status === 415 || (err.status === 400 && /multipart/i.test(err.message)))) {
        return sendMultipart()
      }
      throw err
    }
  },

  async speakText(body: { text: string; providerId?: string; voice?: string; model?: string }): Promise<Blob> {
    const res = await fetch('/api/ai/speak', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const raw = await res.text().catch(() => '')
      let payload: unknown = raw
      try {
        payload = raw ? JSON.parse(raw) : {}
      } catch {
        // plain-text error body
      }
      throw new ApiError(extractErrorMessage(payload, res).replace(/^Request failed/, 'TTS failed'), res.status, payload)
    }
    return res.blob()
  },

  async createVoiceSession(body: { agentId?: string; mode?: 'realtime' | 'modular'; providerId?: string; voice?: string; timeZone?: string }): Promise<VoiceSessionResponse> {
    let browserTimeZone = body.timeZone
    if (!browserTimeZone) {
      try {
        browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
      } catch {
        browserTimeZone = undefined
      }
    }
    const res = await request<VoiceSessionResponse>('/api/ai/voice/session', {
      method: 'POST',
      body: JSON.stringify({
        ...body,
        ...(browserTimeZone ? { timeZone: browserTimeZone } : {}),
      }),
    })
    const websocketUrl = res.websocketUrl ?? res.realtimeUrl ?? res.wsUrl
    const clientSecret = res.clientSecret ?? res.ephemeralToken ?? null
    return {
      ...res,
      websocketUrl,
      realtimeUrl: res.realtimeUrl ?? websocketUrl,
      wsUrl: res.wsUrl ?? websocketUrl,
      clientSecret,
      ephemeralToken: res.ephemeralToken ?? clientSecret,
    }
  },

  listBugReports(params?: { status?: BugReportStatus; all?: boolean }) {
    const qs = new URLSearchParams()
    if (params?.status) qs.set('status', params.status)
    if (params?.all) qs.set('all', '1')
    const suffix = qs.size > 0 ? `?${qs.toString()}` : ''
    return request<{ ok: true; bugReports: BugReportDTO[] }>(`/api/bug-reports${suffix}`)
  },

  createBugReport(body: {
    title: string
    description: string
    reproSteps?: string | null
    expectedBehavior?: string | null
    actualBehavior?: string | null
    pageUrl?: string | null
    severity?: BugReportSeverity
    category?: BugReportCategory
    conversationId?: string | null
  }) {
    return request<{ ok: true; bugReport: BugReportDTO }>('/api/bug-reports', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  updateBugReport(
    id: string,
    body: {
      status?: BugReportStatus
      severity?: BugReportSeverity
      category?: BugReportCategory
      githubIssueUrl?: string | null
      title?: string
      description?: string
      reproSteps?: string | null
      expectedBehavior?: string | null
      actualBehavior?: string | null
    },
  ) {
    return request<{ ok: true; bugReport: BugReportDTO }>(`/api/bug-reports/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    })
  },

  deleteBugReport(id: string) {
    return request<{ ok: true; deleted: boolean; id: string }>(`/api/bug-reports/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },
}

/** Converts our ProductDTO cleanly to @meal-plan/ui ProductCardData shape. */
export function toProductCardData(p: ProductDTO) {
  const stores =
    p.stores && p.stores.length > 0
      ? p.stores
      : (p.listings ?? []).map((l) => ({
          chain: l.chain ?? l.chainSlug,
          priceCents: l.salePriceCents ?? l.priceCents ?? null,
          url: l.url ?? l.productUrl ?? null,
        }))

  return {
    id: p.id,
    name: p.name,
    brand: p.brand,
    category: p.category ?? null,
    imageUrl: p.imageUrl ?? null,
    servingSizeText: p.servingSizeText || '1 serving',
    calories: p.calories,
    proteinG: p.proteinG,
    carbsG: p.carbsG,
    fatG: p.fatG,
    fiberG: p.fiberG,
    sugarG: p.sugarG ?? null,
    addedSugarG: p.addedSugarG,
    sodiumMg: p.sodiumMg,
    upc: p.upc,
    novaGroup: p.novaGroup,
    ingredientFlags: p.ingredientFlags ?? [],
    verified: p.verified,
    source: p.source,
    stores,
  }
}
