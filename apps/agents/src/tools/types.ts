import type { AgentTraceEntry } from '@meal-plan/ai'
import type { SecretScope } from '@meal-plan/ai/secrets'
import type { BrowserServiceClient } from '@meal-plan/crawler'
import type { RecipeCanonicalizer } from '../canonicalizer'
import type { AgentDbRuntime } from '../db'
import type { AgentDocsManager } from '../docs'
import type { AiJobManager } from '../jobs'
import type { ProviderManager } from '../providers'
import type { RecipeHunter } from '../recipe-hunter'
import type { AgentRunner } from '../runner'
import type { LocalStoreMatcher } from '../store-matcher'
import type { SolidifyEnqueuer } from '../tools-food-log'

export interface ProductCardSummary {
  id: string
  externalId: string | null
  source: string
  name: string
  brand: string | null
  category: string | null
  upc: string | null
  imageUrl: string | null
  servingSizeText: string
  servingWeightGrams: number
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  sugarG: number
  addedSugarG: number
  sodiumMg: number
  proteinPer100Kcal: number
  novaGroup: number | null
  ingredientFlags: string[]
  allergens: string[]
  verified: boolean
  aiResearchNotes: string | null
}

export interface LoggedItemSummary {
  id: string
  title: string
  logDate: string
  mealSlot: string
  servings: number
  grams: number | null
  calories: number
  proteinG: number
  carbsG: number
  fatG: number
  fiberG: number
  addedSugarG: number
  sodiumMg: number
  enrichmentStatus: string
  productId: string | null
}

export interface ScoutDiscoveredStore {
  name: string
  chainSlug: string
  storeRole: 'primary' | 'bulk' | 'deals' | 'farmers_market' | 'specialty' | 'delivery'
  address: string | null
  zipCode: string | null
  latitude: number
  longitude: number
  distanceMiles: number
  websiteUrl: string | null
  supportsPickup: boolean
  supportsDelivery: boolean
  insideBoundary: boolean
  reason?: string | null
  source: 'store-scout'
}

export interface ScoutRejectedStore {
  name: string
  reason: string
}

export interface ToolExecutionContext {
  dbRuntime: AgentDbRuntime
  providers: ProviderManager
  browserClient: BrowserServiceClient
  docsManager?: AgentDocsManager
  jobs?: AiJobManager
  runner?: AgentRunner
  canonicalizer?: RecipeCanonicalizer
  hunter?: RecipeHunter
  storeMatcher?: LocalStoreMatcher
  enqueueSolidify?: SolidifyEnqueuer
  householdId?: string
  userId?: string | null
  scope?: SecretScope
  memberId?: string
  /** Optional IANA timezone for the active user/browser (e.g. "America/New_York"). */
  timeZone?: string
  sessionId: string
  conversationVisibility?: 'private' | 'household'
  decisionProviderId?: string | null
  decisionModelId?: string | null
  collectedProductCards: ProductCardSummary[]
  collectedLoggedItems: LoggedItemSummary[]
  collectedFamilyMessages?: Array<Record<string, unknown>>
  collectedHuntedRecipes?: unknown[]
  collectedRecipeMatches?: unknown[]
  collectedStores?: ScoutDiscoveredStore[]
  rejectedStores?: ScoutRejectedStore[]
  onStoreFound?: (store: ScoutDiscoveredStore) => void
  onStoresRejected?: (entries: ScoutRejectedStore[]) => void
  /** Tools enabled in the active turn (Defense 2: redact raw medical data when web tools are present). */
  enabledToolNames?: ReadonlySet<string>
  /** Turn-scoped normalized URL allowlist (Defense 3: user message URLs + search tool result URLs). */
  allowedFetchUrls?: Set<string>
  trace: AgentTraceEntry[]
}

export interface RegisteredTool {
  name: string
  description?: string
  parameters: Record<string, unknown>
  /** Enforces a non-empty householdId (and UUID format when DB is enabled) before executing. */
  requiresHouseholdId?: boolean
  execute(args: unknown, ctx: ToolExecutionContext): Promise<unknown>
}
