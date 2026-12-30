import type { AiCapabilitiesDTO } from '@meal-plan/ai'
import type {
  ComputedRollupMacros,
  DinnerwareProfile,
  OfficialLabelNotice,
  ProductStatus,
  ScaleReferenceKind,
  UserMacroLocks,
} from '@meal-plan/domain'
import type { FoodLogEntryKind, FoodLogItemMatchConfidence, ProviderRecordDTO } from '$lib/client/api'
import type {
  HydratedFoodLogItemDTO,
  HydratedProductPreviewDTO,
} from '$lib/client/meal-breakdown-api'

export type {
  AiCapabilitiesDTO,
  ComputedRollupMacros,
  FoodLogEntryKind,
  FoodLogItemMatchConfidence,
  HydratedFoodLogItemDTO,
  HydratedProductPreviewDTO,
  OfficialLabelNotice,
  ProductStatus,
  ProviderRecordDTO,
  UserMacroLocks,
}

export interface ProductCardData {
  id: string
  name: string
  brand?: string | null
  servingSizeText: string
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  addedSugarG: number
  sodiumMg: number
  upc?: string | null
  novaGroup?: number | null
  ingredientFlags?: string[]
  verified?: boolean
  source?: string
  stores?: Array<{ chain: string; priceCents?: number | null; url?: string | null }>
}

export type MealSlot = 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink'
export type CaptureMethod = 'manual' | 'db_search' | 'barcode' | 'photo' | 'voice' | 'planned_meal' | 'routine'
export type EnrichmentStatus = 'verified' | 'queued' | 'researching' | 'needs_confirm' | 'estimated'
export type MemberRole = 'owner' | 'adult' | 'child'
export type GoalKind = 'lose_slow' | 'lose_moderate' | 'maintain' | 'lean_gain' | 'child_growth'

export interface MobileUser {
  id: string
  email: string
  name: string
  isAdmin?: boolean
}

export interface MobileHousehold {
  id: string
  name: string
  zipCode?: string | null
  maxTravelMiles?: number
  weeklyGroceryBudgetCents?: number | null
  pantryEnabled: boolean
  dinnerwareProfiles: DinnerwareProfile[]
}

export interface MobileMember {
  id: string
  householdId: string
  userId?: string | null
  pendingEmail?: string | null
  displayName: string
  role: MemberRole
  isManagedProfile: boolean
  birthYear?: number | null
  sex?: 'male' | 'female' | 'unspecified' | null
  goalKind?: GoalKind | null
  dailyCalorieTarget?: number | null
  dailyProteinTargetG?: number | null
  dailyCarbsTargetG?: number | null
  dailyFatTargetG?: number | null
  dailyFiberTargetG?: number | null
  allergies?: string[]
  dislikes?: string[]
}

export interface AuthMeResponse {
  ok?: boolean
  user: MobileUser | null
  household: MobileHousehold | null
  members: MobileMember[]
  activeMemberId?: string | null
  householdRole?: MemberRole | null
  isHouseholdAdmin?: boolean
}

export interface FoodLogItem {
  id: string
  householdId?: string
  memberId: string
  logDate: string
  mealSlot: MealSlot
  productId?: string | null
  recipeId?: string | null
  captureGroupId?: string | null
  captureGroupIndex?: number | null
  entryKind?: FoodLogEntryKind
  title: string
  rawInputText?: string | null
  photoUrl?: string | null
  captureMethod: CaptureMethod
  enrichmentStatus: EnrichmentStatus
  enrichmentNotes?: string | null
  servings: number
  grams?: number | null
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
  items?: HydratedFoodLogItemDTO[]
  productImageUrl?: string | null
  productStatus?: ProductStatus | null
  product?: HydratedProductPreviewDTO | null
  loggedAt?: string
  updatedAt?: string
  /** Local-only flag for items waiting in offline localStorage queue */
  _offlineLocalId?: string
}

export interface OfflineCaptureItem {
  localId: string
  memberId: string
  logDate: string
  mealSlot: MealSlot
  title: string
  rawInputText: string
  captureMethod: CaptureMethod
  createdAt: string
  attempts: number
  lastError?: string
}

export interface DailyMacroTotals {
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  addedSugarG: number
  sodiumMg: number
}

export interface DayLogsResponse {
  ok?: boolean
  date: string
  memberId: string | null
  logs: FoodLogItem[]
  totals: DailyMacroTotals
  targets: {
    calories: number
    proteinG: number
    carbsG: number
    fatG: number
    fiberG: number
  }
  pendingQueueCount: number
}

export interface VisionDetectedItem {
  id: string
  name: string
  canonicalKey?: string
  rawText?: string
  quantity?: number
  unit?: string
  estimatedGrams: number
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG?: number
  addedSugarG?: number
  saturatedFatG?: number
  sodiumMg?: number
  cholesterolMg?: number
  confidence?: 'high' | 'medium' | 'low'
  matchConfidence?: FoodLogItemMatchConfidence
  isAmbiguous?: boolean
  isStandaloneSideOrDrink?: boolean
  productId?: string | null
  servingSizeText?: string
  notes?: string
  selected: boolean
  /** Base values per gram so sliders recompute macros cleanly */
  calPerG: number
  proteinPerG: number
  carbsPerG: number
  fatPerG: number
  fiberPerG: number
}

export interface VisionAnalysisResponse {
  ok: boolean
  mealTitle?: string
  recommendedGrouping?: 'meal' | 'separate'
  summary?: string
  calibrationUsed?: string
  items: VisionDetectedItem[]
  provider?: string
  model?: string
  error?: string
}

export interface MobileStore {
  id: string
  name: string
  chainSlug: string
  storeRole: 'primary' | 'bulk' | 'deals' | 'farmers_market' | 'specialty' | 'delivery'
  approved: boolean
  distanceMiles?: number | null
  address?: string | null
  websiteUrl?: string | null
  supportsPickup?: boolean
  supportsDelivery?: boolean
}

export interface MobileShoppingItem {
  id: string
  listId: string
  productId?: string | null
  assignedStoreId?: string | null
  assignedStoreName?: string | null
  assignedChainSlug?: string | null
  name: string
  quantity: number
  unit?: string | null
  aisle?: string | null
  estimatedPriceCents?: number | null
  storeItemUrl?: string | null
  storeSku?: string | null
  checked: boolean
  notes?: string | null
}

export interface MobileShoppingList {
  id: string
  title: string
  status: 'draft' | 'active' | 'completed'
  weekStartDate?: string | null
  createdAt?: string
  items: MobileShoppingItem[]
}

export type VoiceModeKind = 'realtime' | 'modular'

export interface VoiceLoggedItemCard {
  id?: string
  title: string
  mealSlot?: string
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  enrichmentStatus?: string
}

export interface VoiceTranscriptEntry {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  timestamp: string
  provider?: string
  model?: string
  productCards?: ProductCardData[]
  loggedItems?: VoiceLoggedItemCard[]
}

export interface VoiceSessionConfig {
  ok: boolean
  configured?: boolean
  agentId?: string
  mode: VoiceModeKind
  providerId?: string
  providerLabel?: string
  model?: string
  voice?: string
  websocketUrl?: string
  realtimeUrl?: string
  wsUrl?: string
  clientSecret?: string | null
  ephemeralToken?: string | null
  fallbackModular?: boolean
  fallbackReason?: string
  sttAvailable?: boolean
  ttsAvailable?: boolean
  message?: string
  error?: string
}

export type ConversationVisibility = 'private' | 'household'

export interface MobileConversationSummary {
  id: string
  agentId: string
  title: string
  userId?: string | null
  visibility: ConversationVisibility
  updatedAt: string
}

export interface MobileChatMessage {
  id?: string
  role: 'user' | 'assistant'
  text: string
  senderUserId?: string | null
  senderMemberId?: string | null
  senderDisplayName?: string | null
  createdAt?: string
}

export type { DinnerwareProfile, ScaleReferenceKind }
