/**
 * Complete typed client & DTOs for Cookbooks, Dish Families, Recipes, Wiki Revisions,
 * Household Store Bindings, Public Share Viewer, and Streaming AI Pipelines (Promote, Hunt, Store Match).
 */
import type {
  IngredientMacrosTotals,
  ParsedIngredientLine,
  PromotionScoreResult,
  ResolvedRecipeIngredient,
} from '@meal-plan/domain'
import type { RecipeCardData } from '@meal-plan/ui'
import {
  ApiError,
  extractErrorMessage,
  type CookbookDTO,
  type CookbookRevisionDTO,
  type CookbookScope,
  type CookbookShareDTO,
  type CookbookVisibility,
  type DishFamilyDTO,
  type HouseholdBindingSource,
  type HouseholdRecipeBindingDTO,
  type RecipeDTO,
  type RecipeIngredientDTO,
  type RecipeMacroSource,
  type RecipeOriginType,
  type RecipeRevisionDTO,
  type RecipeScope,
  type ShoppingListItemDTO,
} from './api'

/* ============================================================================
 * Botanical Cover Gradient Presets (Shared by CookbookEditorModal & CookbooksHub)
 * ============================================================================ */

export interface CookbookCoverThemePreset {
  id: string
  label: string
  gradient: string
  accentText: string
}

export const COOKBOOK_COVER_THEMES: CookbookCoverThemePreset[] = [
  {
    id: 'sage',
    label: 'Botanical Sage',
    gradient: 'from-emerald-700 via-teal-600 to-lime-700',
    accentText: 'text-emerald-50',
  },
  {
    id: 'terracotta',
    label: 'Warm Terracotta',
    gradient: 'from-orange-700 via-amber-600 to-rose-700',
    accentText: 'text-orange-50',
  },
  {
    id: 'forest',
    label: 'Deep Forest',
    gradient: 'from-green-900 via-emerald-800 to-teal-900',
    accentText: 'text-emerald-50',
  },
  {
    id: 'saffron',
    label: 'Golden Saffron',
    gradient: 'from-amber-600 via-yellow-600 to-orange-700',
    accentText: 'text-amber-50',
  },
  {
    id: 'coastal',
    label: 'Coastal Slate',
    gradient: 'from-sky-800 via-cyan-700 to-teal-800',
    accentText: 'text-sky-50',
  },
  {
    id: 'berry',
    label: 'Wild Berry',
    gradient: 'from-rose-800 via-fuchsia-800 to-purple-900',
    accentText: 'text-rose-50',
  },
]

export function getCookbookCoverTheme(id: string | null | undefined): CookbookCoverThemePreset {
  return COOKBOOK_COVER_THEMES.find((t) => t.id === id) ?? COOKBOOK_COVER_THEMES[0]!
}

/* ============================================================================
 * Typed Errors (409 Optimistic Concurrency Conflict)
 * ============================================================================ */

export class RevisionConflictError extends ApiError {
  readonly code = 'REVISION_CONFLICT'
  readonly currentRevision: number | null
  readonly expectedRevision: number | null

  constructor(
    message: string,
    payload?: unknown,
    currentRevision?: number | null,
    expectedRevision?: number | null,
  ) {
    super(message, 409, payload)
    this.name = 'RevisionConflictError'
    this.currentRevision = currentRevision ?? null
    this.expectedRevision = expectedRevision ?? null
  }
}

export function isRevisionConflictError(err: unknown): err is RevisionConflictError {
  if (err instanceof RevisionConflictError) return true
  if (err instanceof ApiError && err.status === 409) return true
  return false
}

/* ============================================================================
 * Hydrated Recipe, Cookbook, Diff & Share DTOs
 * ============================================================================ */

export interface HydratedRecipeIngredientDTO extends RecipeIngredientDTO {
  resolved: ResolvedRecipeIngredient
}

export interface HydratedBindingProductSummaryDTO {
  id: string
  name: string
  brand: string | null
  servingSizeText: string
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  imageUrl?: string | null
  status?: string
}

export interface HydratedRecipeBindingDTO extends Omit<HouseholdRecipeBindingDTO, 'product'> {
  product: HydratedBindingProductSummaryDTO | null
}

export interface RecipeSiblingDTO {
  id: string
  title: string
  scope: RecipeScope
  canonicalRecipeId: string | null
  variantDiffSummary: string | null
  caloriesPerServing: number
  proteinPerServingG: number
  carbsPerServingG: number
  fatPerServingG: number
  fiberPerServingG: number
  prepMinutes: number | null
  cookMinutes: number | null
  imageUrl: string | null
}

export interface RecipeDishFamilySummaryDTO {
  id: string
  name: string
  slug: string
  path: string
  depth: number
  icon: string | null
  nodeKind: 'category' | 'dish_family'
}

export interface HydratedRecipeDTO extends Omit<RecipeDTO, 'ingredients' | 'bindings'> {
  scope: RecipeScope
  ingredients: HydratedRecipeIngredientDTO[]
  bindings: HydratedRecipeBindingDTO[]
  canonicalMacrosPerServing: IngredientMacrosTotals
  localMacrosPerServing: IngredientMacrosTotals
  bindingCoverage: {
    boundCount: number
    totalNonStapleCount: number
    totalCount: number
    percent: number
    isComplete: boolean
  }
  costCoverage: {
    pricedCount: number
    totalNonStapleCount: number
    isPartial: boolean
  }
  estimatedLocalCostPerServingCents: number | null
  outOfPocketToShopCents: number | null
  pantryCoverage: {
    inPantryCount: number
    totalNonStapleCount: number
    missingKeys: string[]
  } | null
  dishFamily: RecipeDishFamilySummaryDTO | null
  variantCount: number
  siblings: RecipeSiblingDTO[]
  cookbookIds: string[]
  sectionName?: string | null
  sortOrder?: number
  pinned?: boolean
}

export interface CanonicalRecipeSummaryDTO {
  id: string
  title: string
  scope: RecipeScope
  caloriesPerServing: number
  proteinPerServingG: number
}

export interface RecipeCookbookMembershipDTO {
  id: string
  title: string
  scope: CookbookScope
  sectionName: string | null
  pinned: boolean
}

export interface RecipeDetailResponseDTO {
  ok: boolean
  recipe: HydratedRecipeDTO
  canonicalRecipe: CanonicalRecipeSummaryDTO | null
  cookbooks: RecipeCookbookMembershipDTO[]
  canEdit: boolean
  canEditWiki: boolean
  canDelete: boolean
}

export interface SharedWithUsCookbookDTO {
  id: string
  slug: string
  title: string
  description: string | null
  coverImageUrl: string | null
  coverTheme: string | null
  chaptersJson: string[]
  wikiMarkdown: string
  currentRevision: number
  recipeCount: number
  shareId: string
  permission: 'read' | 'fork' | 'collaborate'
  allowFork: boolean
  label: string | null
}

export interface CookbookDetailResponseDTO {
  ok: boolean
  cookbook: CookbookDTO
  recipes: HydratedRecipeDTO[]
  shares: CookbookShareDTO[]
  viaShare: { id: string; permission: string; allowFork: boolean } | null
  canEdit: boolean
  canEditWiki: boolean
  canDelete: boolean
}

export interface LineDiffEntryDTO {
  type: 'context' | 'added' | 'removed'
  line: string
  oldLineNumber: number | null
  newLineNumber: number | null
}

export interface LineDiffResultDTO {
  lines: LineDiffEntryDTO[]
  addedLines: number
  removedLines: number
  unchangedLines: number
}

export interface RecipeRevisionComparisonDTO {
  fromRevision: number
  toRevision: number
  wikiDiff: LineDiffResultDTO
  stepsDiff: LineDiffResultDTO
  ingredientDiff: { added: string[]; removed: string[] }
  macroDelta: {
    calories: number
    proteinG: number
    carbsG: number
    fatG: number
  }
  fromSnapshot: Record<string, unknown>
  toSnapshot: Record<string, unknown>
}

export interface CookbookRevisionComparisonDTO {
  fromRevision: number
  toRevision: number
  wikiDiff: LineDiffResultDTO
  fromSnapshot: Record<string, unknown>
  toSnapshot: Record<string, unknown>
}

/* ============================================================================
 * Public Share Allowlist DTOs (Strictly Sanitized)
 * ============================================================================ */

export interface PublicSharedIngredientDTO {
  id: string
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
  fallbackCalories: number
  fallbackProteinG: number
  fallbackCarbsG: number
  fallbackFatG: number
  fallbackFiberG: number
  fallbackSugarG: number
  fallbackAddedSugarG: number
  fallbackSaturatedFatG: number
  fallbackSodiumMg: number
}

export interface PublicSharedRecipeDTO {
  id: string
  slug: string | null
  title: string
  summary: string | null
  dishFamilyId: string | null
  dishFamilyName: string | null
  dishFamilyPath: string | null
  variantDiffSummary: string | null
  originType: RecipeOriginType
  sourceName: string | null
  sourceAuthor: string | null
  sourceUrl: string | null
  hasImage: boolean
  imageProxyUrl: string | null
  servings: number
  prepMinutes: number | null
  cookMinutes: number | null
  effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
  equipmentTags: string[]
  kidFriendlyScore: number | null
  ingredients: PublicSharedIngredientDTO[]
  ingredientsJson: Array<{ name: string; amount: string; grams?: number }>
  stepsJson: string[]
  tags: string[]
  allergens: string[]
  caloriesPerServing: number
  proteinPerServingG: number
  carbsPerServingG: number
  fatPerServingG: number
  fiberPerServingG: number
  sugarPerServingG: number
  addedSugarPerServingG: number
  saturatedFatPerServingG: number
  sodiumPerServingMg: number
  totalWeightGrams: number | null
  macroSource: RecipeMacroSource
  wikiMarkdown: string
  currentRevision: number
  sectionName: string | null
  sortOrder: number
  pinned: boolean
}

export interface PublicSharedCookbookDTO {
  id: string
  slug: string
  title: string
  description: string | null
  hasCoverImage: boolean
  coverImageProxyUrl: string | null
  coverTheme: string | null
  chaptersJson: string[]
  wikiMarkdown: string
  currentRevision: number
  recipeCount: number
}

export interface PublicSharedPayloadDTO {
  ok?: boolean
  share: {
    targetType: 'cookbook' | 'recipe'
    allowFork: boolean
    label: string | null
    viewCount: number
    forkCount: number
    expiresAt: string | null
  }
  cookbook: PublicSharedCookbookDTO | null
  recipe: PublicSharedRecipeDTO | null
  recipes: PublicSharedRecipeDTO[]
}

/* ============================================================================
 * Inputs for Create / Update / Bindings / Shopping
 * ============================================================================ */

export interface StructuredIngredientWriteInput {
  id?: string | null
  sortOrder?: number
  groupName?: string | null
  canonicalName: string
  canonicalKey?: string | null
  quantity?: number | null
  quantityMax?: number | null
  unit?: string | null
  amountText?: string | null
  packageSizeText?: string | null
  grams?: number | null
  prepNote?: string | null
  isOptional?: boolean
  isStaple?: boolean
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

export interface CreateRecipeInput {
  scope?: RecipeScope
  title: string
  summary?: string | null
  dishFamilyId?: string | null
  categoryIds?: string[]
  canonicalRecipeId?: string | null
  variantDiffSummary?: string | null
  originType?: RecipeOriginType
  sourceName?: string | null
  sourceAuthor?: string | null
  sourceUrl?: string | null
  imageUrl?: string | null
  servings?: number
  prepMinutes?: number | null
  cookMinutes?: number | null
  effortLevel?: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
  equipmentTags?: string[]
  kidFriendlyScore?: number | null
  ingredients?: StructuredIngredientWriteInput[]
  ingredientsJson?: Array<{ name: string; amount: string; grams?: number; productId?: string }>
  stepsJson?: string[]
  memberTweaksJson?: Record<string, string>
  tags?: string[]
  allergens?: string[]
  caloriesPerServing?: number
  proteinPerServingG?: number
  carbsPerServingG?: number
  fatPerServingG?: number
  fiberPerServingG?: number
  sugarPerServingG?: number
  addedSugarPerServingG?: number
  saturatedFatPerServingG?: number
  sodiumPerServingMg?: number
  totalWeightGrams?: number | null
  macroSource?: RecipeMacroSource
  estimatedCostPerServingCents?: number | null
  wikiMarkdown?: string
  cookbookId?: string | null
  cookbookIds?: string[]
  sectionName?: string | null
  revisionSummary?: string
}

export interface UpdateRecipeInput extends Partial<Omit<CreateRecipeInput, 'scope' | 'originType' | 'cookbookId' | 'cookbookIds' | 'sectionName'>> {
  expectedRevision: number
  summaryNote?: string
}

export interface RecipeSearchParams {
  q?: string
  scope?: 'all' | 'household' | 'global' | 'shared'
  cookbookId?: string | null
  dishFamilyId?: string | null
  dishFamilyPath?: string | null
  effortLevel?: string | null
  tag?: string | null
  equipment?: string | null
  maxCalories?: number | null
  minProtein?: number | null
  maxMinutes?: number | null
  pantryReady?: boolean
  boundOnly?: boolean
  sort?: 'newest' | 'calories_asc' | 'protein_desc' | 'protein_density' | 'time_asc'
  limit?: number
  offset?: number
}

export interface SingleBindingWriteInput {
  recipeIngredientId: string
  productId: string
  preferredStoreId?: string | null
  storeListingId?: string | null
  overrideQuantity?: number | null
  overrideUnit?: string | null
  overrideGrams?: number | null
  substitutionNote?: string | null
  bindingSource?: HouseholdBindingSource
  confidence?: number | null
  lockedByUser?: boolean
  updateDefault?: boolean
}

export interface AddRecipeToShoppingListInput {
  recipeId: string
  servings?: number
  scale?: number
  includePantry?: boolean
  includeStaples?: boolean
  includeOptional?: boolean
  ingredientIds?: string[]
  sourceMealPlanEntryId?: string | null
}

export interface AddRecipeToShoppingListResponseDTO {
  ok: boolean
  listId: string
  recipeId: string
  scaleFactor: number
  addedItems: ShoppingListItemDTO[]
  skippedInPantry?: Array<{ ingredientId: string; canonicalName: string; canonicalKey: string }>
  skippedStaples: Array<{ ingredientId: string; canonicalName: string; canonicalKey: string }>
  byStore: Array<{
    storeId: string | null
    storeName: string
    chainSlug: string | null
    itemCount: number
    estimatedTotalCents: number
  }>
  totalEstimatedCents: number
}

/* ============================================================================
 * Phase 2C Streaming AI Pipeline DTOs (Promote, Recipe Hunt, URL Import, Store Match)
 * ============================================================================ */

export type CanonicalizeVerdict = 'distinct_dish' | 'variant' | 'same_recipe_wiki_tip'
export type RecommendedPromoteAction = 'new_canonical' | 'linked_variant' | 'wiki_merge'

export interface CanonicalPreviewIngredientDTO {
  sourceIngredientId: string | null
  sortOrder: number
  groupName: string | null
  originalName: string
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
  wasBrandStripped: boolean
  strippedProductId: string | null
  strippedProductLabel: string | null
  fallbackCalories: number
  fallbackProteinG: number
  fallbackCarbsG: number
  fallbackFatG: number
  fallbackFiberG: number
  fallbackSugarG: number
  fallbackAddedSugarG: number
  fallbackSaturatedFatG: number
  fallbackSodiumMg: number
  fallbackSource: string
}

export interface PromotionCandidateMatchDTO {
  recipeId: string
  title: string
  slug: string | null
  dishFamilyId: string | null
  dishFamilyName: string | null
  canonicalRecipeId: string | null
  currentRevision: number
  imageUrl: string | null
  servings: number
  caloriesPerServing: number
  proteinPerServingG: number
  carbsPerServingG: number
  fatPerServingG: number
  fiberPerServingG: number
  macroDelta: {
    calories: number
    proteinG: number
    carbsG: number
    fatG: number
    fiberG: number
  }
  score: PromotionScoreResult
  retrievedVia: Array<'exact_fingerprint' | 'exact_anchor' | 'core_keys_gin' | 'meilisearch'>
}

export interface PromoteAnalysisResultDTO {
  ok: true
  sourceRecipeId: string
  sourceTitle: string
  variantDisplayName: string
  isEmptyGlobalCatalog: boolean
  allowVariantOrWikiMerge: boolean
  verdict: CanonicalizeVerdict
  recommendedAction: RecommendedPromoteAction
  matchedCanonicalRecipeId: string | null
  matchedCanonicalTitle: string | null
  suggestedDishFamilyId: string | null
  suggestedDishFamilyName: string | null
  suggestedDishFamilyPath: string | null
  variantDiffSummary: string | null
  suggestedWikiTip: string | null
  rationale: string
  confidence: number
  usedAiJudge: boolean
  fingerprint: {
    ingredientFingerprint: string
    anchorFingerprint: string
    coreKeys: string[]
    anchorKeys: string[]
  }
  globalPreview: {
    canonicalTitle: string
    summary: string | null
    servings: number
    prepMinutes: number | null
    cookMinutes: number | null
    effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
    equipmentTags: string[]
    tags: string[]
    allergens: string[]
    stepsJson: string[]
    wikiMarkdown: string
    ingredients: CanonicalPreviewIngredientDTO[]
    strippedPrivateItems: Array<{
      kind: 'member_tweaks' | 'local_product_binding' | 'source_food_log' | 'household_scope'
      label: string
      detail: string
    }>
    strippedLocalProductCount: number
    perServingMacros: {
      calories: number
      proteinG: number
      carbsG: number
      fatG: number
      fiberG: number
      sugarG: number
      addedSugarG: number
      saturatedFatG: number
      sodiumMg: number
    }
  }
  unresolvedWarnings: Array<{
    sourceIngredientId: string | null
    canonicalName: string
    canonicalKey: string
    reason: 'zero_calories' | 'missing_grams' | 'zero_calories_and_missing_grams'
    message: string
  }>
  candidates: PromotionCandidateMatchDTO[]
  dishFamilies: Array<{
    id: string
    parentId: string | null
    nodeKind: 'category' | 'dish_family'
    slug: string
    path: string
    depth: number
    name: string
    aliases: string[]
  }>
}

export type PromoteAnalyzeStreamEvent =
  | { event: 'step'; data: { step: number; totalSteps: number; stage: string; label: string; status: 'running' | 'done'; detail?: string } }
  | { event: 'activity'; data: { stage: string; message: string } }
  | { event: 'analysis'; data: PromoteAnalysisResultDTO }
  | { event: 'done'; data: { ok: boolean; analysis?: PromoteAnalysisResultDTO } }
  | { event: 'error'; data: { message: string } }

export interface PromoteCommitInput {
  decision: RecommendedPromoteAction
  canonicalTitle?: string
  summary?: string | null
  dishFamilyId?: string | null
  targetGlobalRecipeId?: string | null
  variantDiffSummary?: string | null
  wikiMarkdown?: string
  wikiTipMarkdown?: string
  expectedRevision?: number
  decisionReason?: string | null
  ingredients?: Array<Partial<CanonicalPreviewIngredientDTO> & { canonicalName: string }>
  matchedCandidates?: unknown[]
}

export interface PromoteCommitResultDTO {
  ok: boolean
  decision: RecommendedPromoteAction
  globalRecipe: RecipeDTO
  householdRecipe: RecipeDTO
  mergedRevisionNumber?: number
  clonedBindingsCount?: number
  strippedLocalProductCount?: number
  promotion: Record<string, unknown>
}

export interface RecipeDedupBadgeDTO {
  status: 'new' | 'already_in_family' | 'already_in_global' | 'similar_in_cookbook'
  matchedRecipeId?: string | null
  matchedRecipeTitle?: string | null
  matchedScope?: 'global' | 'household' | null
  similarity?: number | null
}

export interface HuntedRecipePreviewCardDTO {
  id: string
  url: string
  sourceName: string
  sourceAuthor: string | null
  title: string
  summary: string | null
  imageUrl: string | null
  imageVerified: boolean
  servings: number
  prepMinutes: number | null
  cookMinutes: number | null
  totalMinutes: number | null
  effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
  caloriesPerServing: number
  proteinPerServingG: number
  carbsPerServingG: number
  fatPerServingG: number
  fiberPerServingG: number
  sugarPerServingG: number
  saturatedFatPerServingG: number
  sodiumPerServingMg: number
  ratingValue: number | null
  ratingCount: number | null
  tags: string[]
  equipmentTags: string[]
  ingredients: ParsedIngredientLine[]
  rawIngredients: string[]
  stepsJson: string[]
  ingredientFingerprint: string
  anchorFingerprint: string
  ingredientCoreKeys: string[]
  extractionLayer: 'jsonld' | 'microdata' | 'browser_jsonld' | 'ai'
  dedupBadge: RecipeDedupBadgeDTO
  pantryMatchCount?: number
  pantryMatchedKeys?: string[]
}

export interface FilteredHuntHitDTO {
  url: string
  title: string
  reason: string
  stage: 'url_filter' | 'listicle_title' | 'extract_failed' | 'allergen_block' | 'constraint_filter'
}

export interface RecipeHuntResultDTO {
  ok: true
  query: string
  queriesExecuted: string[]
  cards: HuntedRecipePreviewCardDTO[]
  filtered: FilteredHuntHitDTO[]
  filteredCount: number
  attemptedCount: number
  partial: boolean
  aborted: boolean
  elapsedMs: number
  jobId: string | null
  kagiShortCircuited: boolean
  message: string
}

export interface RecipeHuntRequestInput {
  query: string
  targetCount?: number
  usePantry?: boolean
  maxMinutes?: number | null
  maxCalories?: number | null
  minProteinG?: number | null
  dietaryTags?: string[]
  equipment?: string[]
  excludeAllergens?: string[]
  memberId?: string | null
}

export type RecipeHuntStreamEvent =
  | { event: 'job'; data: { job: Record<string, unknown> } }
  | { event: 'step'; data: { step: number; totalSteps: number; stage: string; label: string; status: 'running' | 'done'; detail?: string } }
  | { event: 'activity'; data: { stage: string; message: string } }
  | { event: 'filtered'; data: { item: FilteredHuntHitDTO } }
  | { event: 'recipe'; data: { index: number; totalFound: number; targetCount: number; card: HuntedRecipePreviewCardDTO } }
  | { event: 'done'; data: { result?: RecipeHuntResultDTO } & Partial<RecipeHuntResultDTO> }
  | { event: 'error'; data: { message: string } }

export interface ImportRecipeUrlInput {
  url: string
  previewOnly?: boolean
  save?: boolean
  cookbookId?: string | null
  sectionName?: string | null
  dishFamilyId?: string | null
  autoMatchStores?: boolean
  allowAiFallback?: boolean
}

export interface ImportRecipeUrlResponseDTO {
  ok: boolean
  recipe?: RecipeDTO
  ingredients?: RecipeIngredientDTO[]
  cookbookId?: string
  draft?: {
    title: string
    summary: string | null
    sourceName: string | null
    sourceAuthor: string | null
    imageUrl: string | null
    servings: number
    prepMinutes: number | null
    cookMinutes: number | null
    effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
    equipmentTags: string[]
    tags: string[]
    parsedIngredients: ParsedIngredientLine[]
    stepsJson: string[]
    caloriesPerServing: number
    proteinPerServingG: number
    carbsPerServingG: number
    fatPerServingG: number
    fiberPerServingG: number
    sugarPerServingG: number
    saturatedFatPerServingG: number
    sodiumPerServingMg: number
  }
  layer?: string
  finalUrl?: string
  dedup?: RecipeDedupBadgeDTO
  autoMatchTriggered?: boolean
  error?: string
}

export interface ImportHuntedBatchInput {
  recipes: Array<{
    title: string
    url?: string | null
    sourceUrl?: string | null
    sourceName?: string | null
    sourceAuthor?: string | null
    summary?: string | null
    imageUrl?: string | null
    servings?: number
    prepMinutes?: number | null
    cookMinutes?: number | null
    effortLevel?: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
    equipmentTags?: string[]
    tags?: string[]
    ingredients: Array<string | Partial<ParsedIngredientLine> & { canonicalName: string }>
    stepsJson?: string[]
    wikiMarkdown?: string
    dishFamilyId?: string | null
    caloriesPerServing?: number
    proteinPerServingG?: number
    carbsPerServingG?: number
    fatPerServingG?: number
    fiberPerServingG?: number
    sugarPerServingG?: number
    saturatedFatPerServingG?: number
    sodiumPerServingMg?: number
  }>
  cookbookId?: string | null
  sectionName?: string | null
  dishFamilyId?: string | null
  autoMatchStores?: boolean
}

export interface ImportHuntedBatchResponseDTO {
  ok: boolean
  importedCount: number
  failedCount: number
  recipes: Array<{ id: string; title: string; slug: string | null; cookbookId: string; ingredientCount: number; recipe: RecipeDTO }>
  failed: Array<{ title: string; error: string }>
  autoMatchTriggered: boolean
}

export interface MatchedIngredientItemDTO {
  recipeIngredientId: string
  canonicalName: string
  canonicalKey: string
  status: 'matched' | 'locked' | 'skipped_staple' | 'unmatched'
  bindingSource: HouseholdBindingSource | null
  productId: string | null
  productName: string | null
  productBrand: string | null
  preferredStoreId: string | null
  preferredStoreName: string | null
  storeListingId: string | null
  priceCents: number | null
  confidence: number | null
  lockedByUser: boolean
  inPantry?: boolean
}

export interface StoreMatchResultDTO {
  ok: true
  recipeId: string
  recipeTitle: string
  householdId: string
  jobId: string | null
  handedOffToBackground: boolean
  remainingResearchCount: number
  step1MatchedCount: number
  step2ResearchedCount: number
  unmatchedCount: number
  items: MatchedIngredientItemDTO[]
  approvedStoresCount: number
  elapsedMs: number
}

export type StoreMatchStreamEvent =
  | { event: 'job'; data: { job: Record<string, unknown> } }
  | { event: 'step'; data: { step: number; totalSteps: number; stage: string; label: string; status: 'running' | 'done'; detail?: string } }
  | { event: 'activity'; data: { stage: string; message: string } }
  | { event: 'item'; data: { item: MatchedIngredientItemDTO } }
  | { event: 'handoff'; data: { jobId?: string | null; recipeId: string; matchedSoFar?: number; remainingCount?: number; message: string } }
  | { event: 'done'; data: { result?: StoreMatchResultDTO } & Partial<StoreMatchResultDTO> }
  | { event: 'error'; data: { status?: number; message: string } }

/* ============================================================================
 * Core Request & \r\n-Safe SSE Stream Reader
 * ============================================================================ */

async function cbRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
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
  if (!isJson && typeof payload === 'string' && /^\s*[{[]/.test(payload)) {
    try {
      payload = JSON.parse(payload)
    } catch {
      // keep raw string
    }
  }

  if (!res.ok) {
    const msg = extractErrorMessage(payload, res)
    if (res.status === 409) {
      const obj = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
      const currentRev = typeof obj.currentRevision === 'number' ? obj.currentRevision : null
      const expectedRev = typeof obj.expectedRevision === 'number' ? obj.expectedRevision : null
      throw new RevisionConflictError(msg, payload, currentRev, expectedRev)
    }
    throw new ApiError(msg, res.status, payload)
  }

  return payload as T
}

export interface ParsedSseFrame {
  event: string
  data: unknown
  raw: string
}

/**
 * Hardened SSE stream parser (Section 4.1 & 9 #15):
 * - Normalizes `\r\n` to `\n` cleanly across chunk boundaries
 * - Wraps every frame JSON parse & callback in per-frame `try/catch`
 * - Plumbs `AbortSignal` & cancels/releases reader cleanly on exit
 */
export async function consumeSseStream(
  url: string,
  options: {
    method?: 'POST' | 'GET'
    body?: unknown
    signal?: AbortSignal
    onFrame: (frame: ParsedSseFrame) => void
  },
): Promise<void> {
  const headers: Record<string, string> = {
    Accept: 'text/event-stream',
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }

  const res = await fetch(url, {
    method: options.method ?? 'POST',
    credentials: 'include',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let payload: unknown = text
    try {
      payload = text ? JSON.parse(text) : {}
    } catch {
      // plain text
    }
    throw new ApiError(extractErrorMessage(payload, res), res.status, payload)
  }

  // Fallback if proxy/server replied with direct JSON
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
  if (!contentType.includes('text/event-stream')) {
    const json = await res.json().catch(() => ({}))
    try {
      options.onFrame({ event: 'done', data: json, raw: JSON.stringify(json) })
    } catch {
      // swallow listener error
    }
    return
  }

  if (!res.body) return
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  const dispatchFrame = (rawFrame: string) => {
    const trimmed = rawFrame.trim()
    if (!trimmed) return
    let eventName = 'message'
    const dataLines: string[] = []
    for (const line of rawFrame.split('\n')) {
      if (!line || line.startsWith(':')) continue // comment / keepalive
      const colonIdx = line.indexOf(':')
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx)
      let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'event') eventName = value.trim() || 'message'
      else if (field === 'data') dataLines.push(value)
    }
    if (dataLines.length === 0) return
    const rawData = dataLines.join('\n')
    try {
      const parsed: unknown = JSON.parse(rawData)
      options.onFrame({ event: eventName, data: parsed, raw: rawData })
    } catch {
      try {
        options.onFrame({ event: eventName, data: rawData, raw: rawData })
      } catch {
        // isolate per-frame errors
      }
    }
  }

  try {
    while (true) {
      if (options.signal?.aborted) break
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        dispatchFrame(frame)
        boundary = buffer.indexOf('\n\n')
      }
    }
    const tail = decoder.decode().replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    if (tail) buffer += tail
    if (buffer.trim()) dispatchFrame(buffer)
  } finally {
    await reader.cancel().catch(() => {})
    try {
      reader.releaseLock()
    } catch {
      // already released
    }
  }
}

/* ============================================================================
 * Cookbooks, Dish Families, Recipes, Wiki, Bindings, Shares & SSE API Client
 * ============================================================================ */

export const cookbooksApi = {
  // --- Cookbooks CRUD & Placements ---
  async listCookbooks(scope: 'all' | 'household' | 'personal' | 'global' | 'shared' = 'all') {
    const qs = scope !== 'all' ? `?scope=${encodeURIComponent(scope)}` : ''
    const res = await cbRequest<{
      ok: boolean
      cookbooks: CookbookDTO[]
      sharedWithUs: SharedWithUsCookbookDTO[]
      total: number
    }>(`/api/cookbooks${qs}`)
    return {
      cookbooks: Array.isArray(res.cookbooks) ? res.cookbooks : [],
      sharedWithUs: Array.isArray(res.sharedWithUs) ? res.sharedWithUs : [],
      total: res.total ?? 0,
    }
  },

  getCookbook(id: string) {
    return cbRequest<CookbookDetailResponseDTO>(`/api/cookbooks/${encodeURIComponent(id)}`)
  },

  createCookbook(body: {
    scope?: CookbookScope
    title: string
    slug?: string
    description?: string | null
    coverImageUrl?: string | null
    coverTheme?: string | null
    chaptersJson?: string[]
    wikiMarkdown?: string
    visibility?: CookbookVisibility
    ownerMemberId?: string | null
    summary?: string
  }) {
    return cbRequest<{ ok: boolean; cookbook: CookbookDTO; revision: CookbookRevisionDTO }>(
      '/api/cookbooks',
      { method: 'POST', body: JSON.stringify(body) },
    )
  },

  updateCookbook(
    id: string,
    body: {
      expectedRevision: number
      title?: string
      description?: string | null
      coverImageUrl?: string | null
      coverTheme?: string | null
      chaptersJson?: string[]
      wikiMarkdown?: string
      visibility?: CookbookVisibility
      summary?: string
    },
  ) {
    return cbRequest<{ ok: boolean; cookbook: CookbookDTO; revision: CookbookRevisionDTO }>(
      `/api/cookbooks/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    )
  },

  deleteCookbook(id: string) {
    return cbRequest<{ ok: boolean; archivedId: string }>(`/api/cookbooks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
  },

  addRecipeToCookbook(
    cookbookId: string,
    body: { recipeId: string; sectionName?: string | null; sortOrder?: number; pinned?: boolean },
  ) {
    return cbRequest<{ ok: boolean; placement: Record<string, unknown> }>(
      `/api/cookbooks/${encodeURIComponent(cookbookId)}/recipes`,
      { method: 'POST', body: JSON.stringify(body) },
    )
  },

  updateCookbookRecipePlacement(
    cookbookId: string,
    recipeId: string,
    body: { sectionName?: string | null; sortOrder?: number; pinned?: boolean },
  ) {
    return cbRequest<{ ok: boolean; placement: Record<string, unknown> }>(
      `/api/cookbooks/${encodeURIComponent(cookbookId)}/recipes/${encodeURIComponent(recipeId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    )
  },

  removeRecipeFromCookbook(cookbookId: string, recipeId: string) {
    return cbRequest<{ ok: boolean; removedRecipeId: string }>(
      `/api/cookbooks/${encodeURIComponent(cookbookId)}/recipes/${encodeURIComponent(recipeId)}`,
      { method: 'DELETE' },
    )
  },

  // --- Cookbook Revisions ---
  listCookbookRevisions(cookbookId: string, compare?: [number, number]) {
    const qs = compare ? `?compare=${compare[0]},${compare[1]}` : ''
    return cbRequest<{
      ok: boolean
      cookbookId: string
      currentRevision: number
      revisions: CookbookRevisionDTO[]
      comparison: CookbookRevisionComparisonDTO | null
    }>(`/api/cookbooks/${encodeURIComponent(cookbookId)}/revisions${qs}`)
  },

  rollbackCookbookRevision(
    cookbookId: string,
    rev: number,
    body?: { expectedRevision?: number; wikiOnly?: boolean; summary?: string },
  ) {
    return cbRequest<{ ok: boolean; cookbook: CookbookDTO; revision: CookbookRevisionDTO }>(
      `/api/cookbooks/${encodeURIComponent(cookbookId)}/revisions/${rev}/rollback`,
      { method: 'POST', body: JSON.stringify(body ?? {}) },
    )
  },

  // --- Cookbook & Recipe Shares ---
  async listCookbookShares(cookbookId: string) {
    const res = await cbRequest<{ ok: boolean; shares: CookbookShareDTO[] }>(
      `/api/cookbooks/${encodeURIComponent(cookbookId)}/shares`,
    )
    return Array.isArray(res.shares) ? res.shares : []
  },

  createCookbookShare(
    cookbookId: string,
    body: {
      shareKind?: 'link' | 'household'
      targetHouseholdId?: string | null
      recipeId?: string | null
      permission?: 'read' | 'fork' | 'collaborate'
      allowFork?: boolean
      label?: string | null
      expiresInDays?: number | null
      expiresAt?: string | null
    },
  ) {
    return cbRequest<{ ok: boolean; share: CookbookShareDTO; shareUrl: string | null }>(
      `/api/cookbooks/${encodeURIComponent(cookbookId)}/shares`,
      { method: 'POST', body: JSON.stringify(body) },
    )
  },

  updateCookbookShare(
    cookbookId: string,
    shareId: string,
    body: {
      label?: string | null
      permission?: 'read' | 'fork' | 'collaborate'
      allowFork?: boolean
      expiresAt?: string | null
      revoked?: boolean
    },
  ) {
    return cbRequest<{ ok: boolean; share: CookbookShareDTO }>(
      `/api/cookbooks/${encodeURIComponent(cookbookId)}/shares/${encodeURIComponent(shareId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    )
  },

  revokeCookbookShare(cookbookId: string, shareId: string) {
    return cbRequest<{ ok: boolean; revokedShareId: string; share: CookbookShareDTO }>(
      `/api/cookbooks/${encodeURIComponent(cookbookId)}/shares/${encodeURIComponent(shareId)}`,
      { method: 'DELETE' },
    )
  },

  /** Rotates an active share link by revoking the old link and issuing a fresh token with the same settings. */
  async rotateCookbookShare(
    cookbookId: string,
    existing: CookbookShareDTO,
  ): Promise<{ ok: boolean; share: CookbookShareDTO; shareUrl: string | null }> {
    await this.revokeCookbookShare(cookbookId, existing.id)
    return this.createCookbookShare(cookbookId, {
      shareKind: 'link',
      recipeId: existing.recipeId ?? null,
      permission: existing.permission,
      allowFork: existing.allowFork,
      label: existing.label ?? null,
      expiresAt: existing.expiresAt ?? null,
    })
  },

  // --- Public Share Viewer (Unauthenticated GET + Auth Fork) ---
  getPublicShare(token: string) {
    return cbRequest<PublicSharedPayloadDTO>(`/api/share/cookbooks/${encodeURIComponent(token)}`)
  },

  forkPublicShare(token: string, body?: { targetCookbookId?: string | null; recipeId?: string | null }) {
    return cbRequest<
      | { ok: boolean; kind: 'recipe'; cookbookId: string; recipe: RecipeDTO }
      | { ok: boolean; kind: 'cookbook'; cookbook: CookbookDTO; recipes: RecipeDTO[] }
    >(`/api/share/cookbooks/${encodeURIComponent(token)}/fork`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    })
  },

  // --- Dish Families Tree & CRUD ---
  async listDishFamilies(q?: string) {
    const qs = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''
    const res = await cbRequest<{
      ok: boolean
      tree: DishFamilyDTO[]
      families: DishFamilyDTO[]
      total: number
    }>(`/api/dish-families${qs}`)
    return {
      tree: Array.isArray(res.tree) ? res.tree : [],
      families: Array.isArray(res.families) ? res.families : [],
      total: res.total ?? 0,
    }
  },

  createDishFamily(body: {
    parentId?: string | null
    nodeKind?: 'category' | 'dish_family'
    name: string
    slug?: string
    aliases?: string[]
    description?: string | null
    icon?: string | null
    wikiMarkdown?: string
    sortOrder?: number
  }) {
    return cbRequest<{ ok: boolean; family: DishFamilyDTO }>('/api/dish-families', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  updateDishFamily(
    id: string,
    body: {
      parentId?: string | null
      nodeKind?: 'category' | 'dish_family'
      name?: string
      aliases?: string[]
      description?: string | null
      icon?: string | null
      wikiMarkdown?: string
      sortOrder?: number
    },
  ) {
    return cbRequest<{ ok: boolean; family: DishFamilyDTO; updatedDescendantCount: number }>(
      `/api/dish-families/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    )
  },

  deleteDishFamily(id: string) {
    return cbRequest<{ ok: boolean; deletedId: string }>(
      `/api/dish-families/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    )
  },

  // --- Recipes CRUD, Search, Revisions & Fork ---
  async listRecipes(params: RecipeSearchParams = {}) {
    const qs = new URLSearchParams()
    if (params.q?.trim()) qs.set('q', params.q.trim())
    if (params.scope) qs.set('scope', params.scope)
    if (params.cookbookId) qs.set('cookbookId', params.cookbookId)
    if (params.dishFamilyId) qs.set('dishFamilyId', params.dishFamilyId)
    if (params.dishFamilyPath) qs.set('dishFamilyPath', params.dishFamilyPath)
    if (params.effortLevel) qs.set('effortLevel', params.effortLevel)
    if (params.tag) qs.set('tag', params.tag)
    if (params.equipment) qs.set('equipment', params.equipment)
    if (typeof params.maxCalories === 'number' && params.maxCalories > 0) qs.set('maxCalories', String(params.maxCalories))
    if (typeof params.minProtein === 'number' && params.minProtein > 0) qs.set('minProtein', String(params.minProtein))
    if (typeof params.maxMinutes === 'number' && params.maxMinutes > 0) qs.set('maxMinutes', String(params.maxMinutes))
    if (params.pantryReady) qs.set('pantryReady', 'true')
    if (params.boundOnly) qs.set('boundOnly', 'true')
    if (params.sort) qs.set('sort', params.sort)
    if (params.limit) qs.set('limit', String(params.limit))
    if (params.offset) qs.set('offset', String(params.offset))
    const query = qs.toString()
    const res = await cbRequest<{
      ok: boolean
      recipes: HydratedRecipeDTO[]
      total: number
      engine: 'meilisearch' | 'postgres'
    }>(`/api/recipes${query ? `?${query}` : ''}`)
    return {
      recipes: Array.isArray(res.recipes) ? res.recipes : [],
      total: res.total ?? 0,
      engine: res.engine ?? 'postgres',
    }
  },

  getRecipe(id: string) {
    return cbRequest<RecipeDetailResponseDTO>(`/api/recipes/${encodeURIComponent(id)}`)
  },

  createRecipe(body: CreateRecipeInput) {
    return cbRequest<{
      ok: boolean
      recipe: HydratedRecipeDTO
      revision: RecipeRevisionDTO
      cookbookIds: string[]
    }>('/api/recipes', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  updateRecipe(id: string, body: UpdateRecipeInput) {
    return cbRequest<{
      ok: boolean
      recipe: HydratedRecipeDTO
      revision: RecipeRevisionDTO
    }>(`/api/recipes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    })
  },

  archiveRecipe(id: string) {
    return cbRequest<{ ok: boolean; deletedId: string; archivedId: string }>(
      `/api/recipes/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    )
  },

  listRecipeRevisions(recipeId: string, compare?: [number, number]) {
    const qs = compare ? `?compare=${compare[0]},${compare[1]}` : ''
    return cbRequest<{
      ok: boolean
      recipeId: string
      currentRevision: number
      revisions: RecipeRevisionDTO[]
      comparison: RecipeRevisionComparisonDTO | null
    }>(`/api/recipes/${encodeURIComponent(recipeId)}/revisions${qs}`)
  },

  rollbackRecipeRevision(
    recipeId: string,
    rev: number,
    body?: { expectedRevision?: number; wikiOnly?: boolean; summary?: string },
  ) {
    return cbRequest<{ ok: boolean; recipe: HydratedRecipeDTO; revision: RecipeRevisionDTO }>(
      `/api/recipes/${encodeURIComponent(recipeId)}/revisions/${rev}/rollback`,
      { method: 'POST', body: JSON.stringify(body ?? {}) },
    )
  },

  forkRecipe(
    recipeId: string,
    body?: { targetCookbookId?: string | null; title?: string; sectionName?: string | null },
  ) {
    return cbRequest<{
      ok: boolean
      recipe: HydratedRecipeDTO
      cookbookId: string
      revision: RecipeRevisionDTO
    }>(`/api/recipes/${encodeURIComponent(recipeId)}/fork`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    })
  },

  // --- Household Recipe Bindings ---
  getRecipeBindings(recipeId: string) {
    return cbRequest<{
      ok: boolean
      recipeId: string
      bindings: HydratedRecipeBindingDTO[]
      ingredients: HydratedRecipeIngredientDTO[]
      canonicalMacrosPerServing: IngredientMacrosTotals | null
      localMacrosPerServing: IngredientMacrosTotals | null
      bindingCoverage: HydratedRecipeDTO['bindingCoverage'] | null
      costCoverage: HydratedRecipeDTO['costCoverage'] | null
      estimatedLocalCostPerServingCents: number | null
      outOfPocketToShopCents: number | null
      pantryCoverage: HydratedRecipeDTO['pantryCoverage']
    }>(`/api/recipes/${encodeURIComponent(recipeId)}/bindings`)
  },

  putRecipeBindings(
    recipeId: string,
    body: { bindings: SingleBindingWriteInput[]; updateDefault?: boolean },
  ) {
    return cbRequest<{
      ok: boolean
      recipeId: string
      bindings: HydratedRecipeBindingDTO[]
      ingredients: HydratedRecipeIngredientDTO[]
    }>(`/api/recipes/${encodeURIComponent(recipeId)}/bindings`, {
      method: 'PUT',
      body: JSON.stringify(body),
    })
  },

  patchRecipeIngredientBinding(
    recipeId: string,
    ingredientId: string,
    body: Omit<SingleBindingWriteInput, 'recipeIngredientId'>,
  ) {
    return cbRequest<{
      ok: boolean
      binding: HydratedRecipeBindingDTO | null
      updatedDefault: boolean
      recipe: HydratedRecipeDTO | null
    }>(
      `/api/recipes/${encodeURIComponent(recipeId)}/bindings/${encodeURIComponent(ingredientId)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    )
  },

  deleteRecipeIngredientBinding(recipeId: string, ingredientId: string) {
    return cbRequest<{
      ok: boolean
      deletedBindingId: string | null
      ingredientId: string
      recipe: HydratedRecipeDTO | null
    }>(
      `/api/recipes/${encodeURIComponent(recipeId)}/bindings/${encodeURIComponent(ingredientId)}`,
      { method: 'DELETE' },
    )
  },

  // --- Shopping List Integration ---
  addRecipeToShoppingList(listId: string, body: AddRecipeToShoppingListInput) {
    return cbRequest<AddRecipeToShoppingListResponseDTO>(
      `/api/shopping-lists/${encodeURIComponent(listId)}/add-recipe`,
      { method: 'POST', body: JSON.stringify(body) },
    )
  },

  // --- Phase 2C AI Pipelines & Streaming SSE Helpers ---
  async streamPromoteAnalyze(
    recipeId: string,
    onEvent: (ev: PromoteAnalyzeStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<PromoteAnalysisResultDTO | null> {
    let finalAnalysis: PromoteAnalysisResultDTO | null = null
    await consumeSseStream(
      `/api/recipes/${encodeURIComponent(recipeId)}/promote/analyze/stream`,
      {
        method: 'POST',
        body: {},
        signal,
        onFrame: ({ event, data }) => {
          if (event === 'analysis' && data && typeof data === 'object') {
            finalAnalysis = data as PromoteAnalysisResultDTO
            onEvent({ event: 'analysis', data: finalAnalysis })
          } else if (event === 'done' && data && typeof data === 'object') {
            const payload = data as { ok?: boolean; analysis?: PromoteAnalysisResultDTO }
            if (payload.analysis) finalAnalysis = payload.analysis
            onEvent({ event: 'done', data: { ok: Boolean(payload.ok ?? true), analysis: payload.analysis } })
          } else if (event === 'step' && data && typeof data === 'object') {
            onEvent({
              event: 'step',
              data: data as Extract<PromoteAnalyzeStreamEvent, { event: 'step' }>['data'],
            })
          } else if (event === 'activity' && data && typeof data === 'object') {
            onEvent({
              event: 'activity',
              data: data as Extract<PromoteAnalyzeStreamEvent, { event: 'activity' }>['data'],
            })
          } else if (event === 'error') {
            const msg =
              data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string'
                ? (data as { message: string }).message
                : String(data || 'Promotion analysis failed')
            onEvent({ event: 'error', data: { message: msg } })
          }
        },
      },
    )
    return finalAnalysis
  },

  commitPromote(recipeId: string, body: PromoteCommitInput) {
    return cbRequest<PromoteCommitResultDTO>(
      `/api/recipes/${encodeURIComponent(recipeId)}/promote/commit`,
      { method: 'POST', body: JSON.stringify(body) },
    )
  },

  async streamRecipeHunt(
    input: RecipeHuntRequestInput,
    onEvent: (ev: RecipeHuntStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<RecipeHuntResultDTO | null> {
    let finalResult: RecipeHuntResultDTO | null = null
    await consumeSseStream('/api/recipes/hunt/stream', {
      method: 'POST',
      body: input,
      signal,
      onFrame: ({ event, data }) => {
        if (!data || typeof data !== 'object') return
        const obj = data as Record<string, unknown>
        if (event === 'done') {
          const res = (obj.result ?? obj) as RecipeHuntResultDTO
          finalResult = res
          onEvent({ event: 'done', data: { ...res, result: res } })
        } else if (event === 'recipe') {
          onEvent({
            event: 'recipe',
            data: obj as Extract<RecipeHuntStreamEvent, { event: 'recipe' }>['data'],
          })
        } else if (event === 'filtered') {
          onEvent({
            event: 'filtered',
            data: obj as Extract<RecipeHuntStreamEvent, { event: 'filtered' }>['data'],
          })
        } else if (event === 'step') {
          onEvent({
            event: 'step',
            data: obj as Extract<RecipeHuntStreamEvent, { event: 'step' }>['data'],
          })
        } else if (event === 'activity') {
          onEvent({
            event: 'activity',
            data: obj as Extract<RecipeHuntStreamEvent, { event: 'activity' }>['data'],
          })
        } else if (event === 'job') {
          onEvent({ event: 'job', data: { job: (obj.job ?? obj) as Record<string, unknown> } })
        } else if (event === 'error') {
          onEvent({
            event: 'error',
            data: { message: typeof obj.message === 'string' ? obj.message : 'Recipe hunt failed' },
          })
        }
      },
    })
    return finalResult
  },

  importRecipeUrl(body: ImportRecipeUrlInput) {
    return cbRequest<ImportRecipeUrlResponseDTO>('/api/recipes/import-url', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  importHuntedBatch(body: ImportHuntedBatchInput) {
    return cbRequest<ImportHuntedBatchResponseDTO>('/api/recipes/hunt/import-batch', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  },

  async streamLocalStoreMatch(
    recipeId: string,
    opts: {
      force?: boolean
      allowResearch?: boolean
      maxResearchItems?: number
      memberId?: string | null
    },
    onEvent: (ev: StoreMatchStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<StoreMatchResultDTO | null> {
    let finalResult: StoreMatchResultDTO | null = null
    await consumeSseStream(
      `/api/recipes/${encodeURIComponent(recipeId)}/match-stores?stream=true`,
      {
        method: 'POST',
        body: { ...opts, stream: true },
        signal,
        onFrame: ({ event, data }) => {
          if (!data || typeof data !== 'object') return
          const obj = data as Record<string, unknown>
          if (event === 'done') {
            const res = (obj.result ?? obj) as StoreMatchResultDTO
            finalResult = res
            onEvent({ event: 'done', data: { ...res, result: res } })
          } else if (event === 'item') {
            onEvent({
              event: 'item',
              data: obj as Extract<StoreMatchStreamEvent, { event: 'item' }>['data'],
            })
          } else if (event === 'handoff') {
            onEvent({
              event: 'handoff',
              data: obj as Extract<StoreMatchStreamEvent, { event: 'handoff' }>['data'],
            })
          } else if (event === 'step') {
            onEvent({
              event: 'step',
              data: obj as Extract<StoreMatchStreamEvent, { event: 'step' }>['data'],
            })
          } else if (event === 'activity') {
            onEvent({
              event: 'activity',
              data: obj as Extract<StoreMatchStreamEvent, { event: 'activity' }>['data'],
            })
          } else if (event === 'job') {
            onEvent({ event: 'job', data: { job: (obj.job ?? obj) as Record<string, unknown> } })
          } else if (event === 'error') {
            onEvent({
              event: 'error',
              data: {
                status: typeof obj.status === 'number' ? obj.status : undefined,
                message: typeof obj.message === 'string' ? obj.message : 'Local store matching failed',
              },
            })
          }
        },
      },
    )
    return finalResult
  },

  queueLocalStoreMatch(
    recipeId: string,
    opts: {
      force?: boolean
      allowResearch?: boolean
      maxResearchItems?: number
      memberId?: string | null
    } = {},
  ) {
    return cbRequest<{
      ok: boolean
      recipeId: string
      jobId: string | null
      job: Record<string, unknown> | null
      status: string
    }>(`/api/recipes/${encodeURIComponent(recipeId)}/match-stores`, {
      method: 'POST',
      body: JSON.stringify({ ...opts, stream: false }),
    })
  },
}

/* ============================================================================
 * UI Mapping & Formatting Utilities
 * ============================================================================ */

export function toRecipeCardData(
  recipe: HydratedRecipeDTO,
  opts?: { scopeOverride?: 'global' | 'household' | 'shared'; canonicalTitle?: string | null },
): RecipeCardData {
  const macros = recipe.localMacrosPerServing ?? recipe.canonicalMacrosPerServing
  return {
    id: recipe.id,
    title: recipe.title,
    summary: recipe.summary ?? null,
    imageUrl: recipe.imageUrl ?? null,
    scope: opts?.scopeOverride ?? recipe.scope,
    dishFamilyName: recipe.dishFamily?.name ?? recipe.dishFamilyName ?? null,
    dishFamilyPath: recipe.dishFamily?.path ?? recipe.dishFamilyPath ?? null,
    canonicalRecipeTitle: opts?.canonicalTitle ?? null,
    variantDiffSummary: recipe.variantDiffSummary ?? null,
    servings: recipe.servings,
    prepMinutes: recipe.prepMinutes ?? null,
    cookMinutes: recipe.cookMinutes ?? null,
    effortLevel: recipe.effortLevel,
    kidFriendlyScore: recipe.kidFriendlyScore ?? null,
    caloriesPerServing: macros?.calories ?? recipe.caloriesPerServing ?? 0,
    proteinPerServingG: macros?.proteinG ?? recipe.proteinPerServingG ?? 0,
    carbsPerServingG: macros?.carbsG ?? recipe.carbsPerServingG ?? 0,
    fatPerServingG: macros?.fatG ?? recipe.fatPerServingG ?? 0,
    fiberPerServingG: macros?.fiberG ?? recipe.fiberPerServingG ?? 0,
    pantryCoverage: recipe.pantryCoverage ?? null,
    bindingCoverage: recipe.bindingCoverage ?? null,
    estimatedLocalCostPerServingCents:
      recipe.estimatedLocalCostPerServingCents ?? recipe.estimatedCostPerServingCents ?? null,
    costCoverage: recipe.costCoverage ?? null,
    variantCount: recipe.variantCount ?? 0,
    sourceName: recipe.sourceName ?? null,
    tags: recipe.tags ?? [],
    equipmentTags: recipe.equipmentTags ?? [],
    sectionName: recipe.sectionName ?? null,
    pinned: Boolean(recipe.pinned),
  }
}

export function publicRecipeToCardData(recipe: PublicSharedRecipeDTO): RecipeCardData {
  return {
    id: recipe.id,
    title: recipe.title,
    summary: recipe.summary ?? null,
    imageUrl: recipe.hasImage ? recipe.imageProxyUrl : null,
    scope: 'shared',
    dishFamilyName: recipe.dishFamilyName ?? null,
    dishFamilyPath: recipe.dishFamilyPath ?? null,
    variantDiffSummary: recipe.variantDiffSummary ?? null,
    servings: recipe.servings,
    prepMinutes: recipe.prepMinutes ?? null,
    cookMinutes: recipe.cookMinutes ?? null,
    effortLevel: recipe.effortLevel,
    kidFriendlyScore: recipe.kidFriendlyScore ?? null,
    caloriesPerServing: recipe.caloriesPerServing ?? 0,
    proteinPerServingG: recipe.proteinPerServingG ?? 0,
    carbsPerServingG: recipe.carbsPerServingG ?? 0,
    fatPerServingG: recipe.fatPerServingG ?? 0,
    fiberPerServingG: recipe.fiberPerServingG ?? 0,
    pantryCoverage: null,
    bindingCoverage: null,
    estimatedLocalCostPerServingCents: null,
    costCoverage: null,
    variantCount: 0,
    sourceName: recipe.sourceName ?? null,
    tags: recipe.tags ?? [],
    equipmentTags: recipe.equipmentTags ?? [],
    sectionName: recipe.sectionName ?? null,
    pinned: Boolean(recipe.pinned),
  }
}

const NICE_FRACTIONS: Array<[number, string]> = [
  [0.125, '⅛'],
  [0.25, '¼'],
  [1 / 3, '⅓'],
  [0.375, '⅜'],
  [0.5, '½'],
  [0.625, '⅝'],
  [2 / 3, '⅔'],
  [0.75, '¾'],
  [0.875, '⅞'],
]

export function formatCulinaryNumber(val: number): string {
  if (!Number.isFinite(val)) return '0'
  if (val === 0) return '0'
  const whole = Math.floor(val + 1e-6)
  const rem = val - whole
  if (rem < 0.06) return String(whole || Math.round(val * 100) / 100)
  for (const [f, sym] of NICE_FRACTIONS) {
    if (Math.abs(rem - f) < 0.045) {
      return whole > 0 ? `${whole} ${sym}` : sym
    }
  }
  return String(Math.round(val * 100) / 100)
}

export function formatScaledIngredientAmount(
  ing: {
    quantity: number | null
    quantityMax?: number | null
    unit: string | null
    amountText: string
    grams?: number | null
  },
  scaleFactor: number,
): string {
  if (typeof ing.quantity === 'number' && Number.isFinite(ing.quantity) && ing.quantity > 0) {
    const q1 = formatCulinaryNumber(ing.quantity * scaleFactor)
    const q2 =
      typeof ing.quantityMax === 'number' && Number.isFinite(ing.quantityMax) && ing.quantityMax > ing.quantity
        ? `–${formatCulinaryNumber(ing.quantityMax * scaleFactor)}`
        : ''
    const unit = ing.unit?.trim() ? ` ${ing.unit.trim()}` : ''
    return `${q1}${q2}${unit}`.trim()
  }
  if (scaleFactor === 1) return ing.amountText || ''
  if (typeof ing.grams === 'number' && Number.isFinite(ing.grams) && ing.grams > 0) {
    return `${Math.round(ing.grams * scaleFactor)}g`
  }
  return ing.amountText ? `${ing.amountText} (×${Math.round(scaleFactor * 100) / 100})` : ''
}

export interface DetectedStepTimer {
  id: string
  label: string
  seconds: number
  matchText: string
}

/**
 * Extracts clickable kitchen timers from a step instruction string.
 * Handles forms like "10 minutes", "15-20 mins", "1 hour 30 minutes", "45 seconds", "1.5 hrs".
 */
export function extractStepTimers(stepText: string, stepIndex: number): DetectedStepTimer[] {
  const timers: DetectedStepTimer[] = []
  const seen = new Set<string>()

  // Compound "1 hour 30 minutes" / "1 hr 15 min"
  const compoundRe = /\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\s*(?:and\s*)?(\d+(?:\.\d+)?)\s*(?:minutes?|mins?)\b/gi
  let m: RegExpExecArray | null
  while ((m = compoundRe.exec(stepText)) !== null) {
    const h = Number(m[1])
    const min = Number(m[2])
    const seconds = Math.round(h * 3600 + min * 60)
    if (seconds > 0 && seconds <= 24 * 3600) {
      const key = `${seconds}-${m[0].toLowerCase()}`
      if (!seen.has(key)) {
        seen.add(key)
        timers.push({
          id: `s${stepIndex}-${timers.length}`,
          label: `Step ${stepIndex + 1} (${m[0].trim()})`,
          seconds,
          matchText: m[0].trim(),
        })
      }
    }
  }

  // Simple & range durations: "10 minutes", "12-15 mins", "45 sec", "2 hours"
  const simpleRe =
    /\b(\d+(?:\.\d+)?)(?:\s*(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?)\b/gi
  while ((m = simpleRe.exec(stepText)) !== null) {
    const startVal = Number(m[1])
    const unitRaw = (m[3] ?? '').toLowerCase()
    let mult = 60
    if (unitRaw.startsWith('h')) mult = 3600
    else if (unitRaw.startsWith('s')) mult = 1
    const seconds = Math.round(startVal * mult)
    if (seconds <= 0 || seconds > 24 * 3600) continue
    // Skip if already covered as part of compound match
    const alreadyInCompound = timers.some((t) => t.matchText.toLowerCase().includes(m![0].toLowerCase()))
    if (alreadyInCompound) continue
    const key = `${seconds}`
    if (!seen.has(key)) {
      seen.add(key)
      timers.push({
        id: `s${stepIndex}-${timers.length}`,
        label: `Step ${stepIndex + 1} (${m[0].trim()})`,
        seconds,
        matchText: m[0].trim(),
      })
    }
  }

  return timers
}

export function formatTimerClock(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds))
  const hrs = Math.floor(s / 3600)
  const mins = Math.floor((s % 3600) / 60)
  const secs = s % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`
}
