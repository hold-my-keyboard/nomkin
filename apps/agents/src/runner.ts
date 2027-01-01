import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, isNull, or, type SQL } from 'drizzle-orm'
import type {
  Context as PiContext,
  ImageContent,
  Message as PiMessage,
  SimpleStreamOptions,
  TextContent,
  ThinkingLevel,
  ToolCall,
  ToolResultMessage,
  UserMessage,
} from '@earendil-works/pi-ai'
import {
  AGENT_ROSTER,
  BACKGROUND_AGENT_IDS as SHARED_BACKGROUND_AGENT_IDS,
  BUILTIN_CHAT_PROVIDERS,
  clampEffort,
  isBackgroundAgent,
  isResearchProviderId,
  type AgentEffort,
  type AgentSessionOverrides,
  type AgentSpeed,
  type AgentTraceEntry,
  type TemplateValue,
} from '@meal-plan/ai'
import type { SecretScope } from '@meal-plan/ai/secrets'
import { BrowserServiceClient } from '@meal-plan/crawler'
import {
  agentConversations,
  agentMessages,
  familyMessages,
  householdMembers,
  households,
  localStores,
  memberAiMemories,
} from '@meal-plan/db'
import { getSeasonalProduceForMonth } from '@meal-plan/stores'
import {
  formatDietaryInstructionsForPrompt,
  hasDiabetesManagement,
  normalizeDiabetesProfile,
  resolveEffectiveDietaryInstructions,
  type DiabetesProfile,
  type DietaryInstructions,
} from '@meal-plan/domain'
import type { RecipeCanonicalizer } from './canonicalizer'
import { isUuid, setBoundedMapEntry, type AgentDbRuntime } from './db'
import type { AgentDocsManager } from './docs'
import type { AiJobManager } from './jobs'
import { parseProviderScope, type ProviderManager } from './providers'
import type { RecipeHunter } from './recipe-hunter'
import type { LocalStoreMatcher } from './store-matcher'
import {
  formatClock12hInTimeZone,
  formatDateInTimeZone,
  getZonedParts,
  resolveEffectiveTimeZone,
} from './timezone'
import {
  WEB_CAPABLE_TOOL_NAMES,
  buildPiTools,
  dispatchTool,
  extractUrlsFromText,
  TOOL_REGISTRY,
  wrapUntrustedWebText,
  type LoggedItemSummary,
  type ProductCardSummary,
  type ScoutDiscoveredStore,
  type ScoutRejectedStore,
  type ToolExecutionContext,
} from './tools/index'
import {
  getAppWideMemoryStore,
  isPediatricMember,
  resolveAuthorizedDirectMessageMemberId,
} from './tools-app-wide'
import {
  activateToolPacks,
  buildLoadToolsPiTool,
  FAMILY_MESSAGE_TOOL_NAMES,
  getPackIdForTool,
  GLUCOSE_TOOL_NAMES,
  LOAD_TOOLS_NAME,
  selectLazyToolsForTurn,
  formatDeferredPacksPromptNote,
  type ToolPackId,
} from './tool-packs'
import type { SolidifyEnqueuer } from './tools-food-log'

export type AgentProgressEvent =
  | { type: 'model_start'; step: number; provider: string; model: string }
  | { type: 'thinking'; step: number; text: string }
  | { type: 'text_delta'; step: number; delta: string }
  | { type: 'tool_start'; step: number; id: string; name: string; args: Record<string, unknown> }
  | {
      type: 'tool_end'
      step: number
      id: string
      name: string
      ok: boolean
      durationMs: number
      summary: string
      productId?: string
      raw?: unknown
    }
  | { type: 'store_found'; store: ScoutDiscoveredStore }
  | { type: 'stores_rejected'; entries: ScoutRejectedStore[] }

export type AgentStreamEvent = AgentProgressEvent

export interface AgentTurnAttachment {
  type?: 'image' | 'file'
  mimeType: string
  data?: string
  imageBase64?: string
  filename?: string
}

export interface AgentTurnRequest {
  agentId: string
  conversationId?: string
  householdId?: string
  userId?: string | null
  scope?: SecretScope
  memberId?: string
  /** Optional IANA timezone for the active user/browser (e.g. "America/New_York"). */
  timeZone?: string
  message: string
  attachments?: AgentTurnAttachment[]
  sessionOverrides?: AgentSessionOverrides
  voiceMode?: boolean
  maxSteps?: number
  allowedTools?: string[]
  /**
   * `user_chat` threads appear in the Kitchen AI `/chat` sidebar; `background_job` runs are internal worker
   * traces (only visible in Site Admin). Defaults via `defaultConversationKind(agentId)`.
   * Only applied when the conversation row is first created (never flips an existing thread).
   */
  conversationKind?: AgentConversationKind
  visibility?: AgentConversationVisibility
  userMessageAlreadyPersisted?: boolean
  userMessageId?: string | null
  senderUserId?: string | null
  senderMemberId?: string | null
  senderDisplayName?: string | null
  signal?: AbortSignal
  /** Optional per-conversation lock wait timeout in ms (defaults to 25_000). */
  lockTimeoutMs?: number
  /** Optional per-step model timeout in ms (defaults to 90_000). */
  stepTimeoutMs?: number
  /** Optional base retry delay in ms for transient 429/5xx retries (defaults to 400). */
  retryBaseDelayMs?: number
  onEvent?: (event: AgentProgressEvent) => void
}

export type AgentConversationKind = 'user_chat' | 'background_job'
export type AgentConversationVisibility = 'private' | 'household'

/**
 * Strictly stateless read-only tools safe for contiguous parallel execution (cap = 4).
 * Explicitly EXCLUDES stateful `browser_session` and ALL mutating tools.
 */
export const PARALLEL_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'search_catalog',
  'search_web',
  'extract_page',
  'pantry_lookup',
  'recipe_search',
  'list_cookbooks',
  'search_dish_families',
  'get_recipe_wiki',
  'research_product',
  'medical_rag',
  'get_store_deals',
  'get_day_food_logs',
  'get_household_overview',
  'get_meal_plan',
  'get_meal_plan_needs',
  'get_shopping_lists',
  'get_family_messages',
  'get_workouts',
  'suggest_workout',
  'get_habits_today',
  'get_diabetes_profile',
  'get_glucose_summary',
  'list_bug_reports',
])

export const MAX_PARALLEL_READ_TOOLS = 4

export interface ToolCallRun<T extends { name: string }> {
  parallel: boolean
  calls: T[]
}

/**
 * Partitions an ordered list of tool calls into contiguous runs so ONLY adjacent
 * stateless read-only tools execute concurrently, while stateful (`browser_session`)
 * and mutating tools form strict sequential barriers preserving exact semantics.
 */
export function partitionToolCallRuns<T extends { name: string }>(calls: readonly T[]): ToolCallRun<T>[] {
  const runs: ToolCallRun<T>[] = []
  let readBuf: T[] = []

  const flushReadBuf = () => {
    if (readBuf.length === 0) return
    runs.push({ parallel: readBuf.length > 1, calls: readBuf })
    readBuf = []
  }

  for (const call of calls) {
    if (PARALLEL_READ_ONLY_TOOLS.has(call.name)) {
      readBuf.push(call)
    } else {
      flushReadBuf()
      runs.push({ parallel: false, calls: [call] })
    }
  }
  flushReadBuf()
  return runs
}

/** Internal worker agents whose runs must never leak into the user's `/chat` sidebar (sourced from `@meal-plan/ai`). */
export const BACKGROUND_AGENT_IDS: readonly string[] = SHARED_BACKGROUND_AGENT_IDS

/**
 * Default conversation kind for an agent run. Background workers default to `background_job`; human
 * Kitchen AI threads are pre-created as `user_chat` by the web `/api/ai/chat` route, so a pre-existing
 * row always keeps its kind.
 */
export function defaultConversationKind(agentId: string, explicit?: AgentConversationKind): AgentConversationKind {
  if (explicit === 'user_chat' || explicit === 'background_job') return explicit
  const normalized = agentId.trim().toLowerCase()
  return isBackgroundAgent(normalized) || normalized === 'store-scout' ? 'background_job' : 'user_chat'
}

export interface AgentTurnResponse {
  ok: boolean
  persisted?: boolean
  httpStatus?: number
  conversationId: string
  response: string
  reasoning: string
  provider: string
  model: string
  effort: AgentEffort | null
  speed: AgentSpeed
  trace: AgentTraceEntry[]
  productCards: ProductCardSummary[]
  loggedItems: LoggedItemSummary[]
  familyMessages?: Array<Record<string, unknown>>
  huntedRecipes?: unknown[]
  recipeMatches?: unknown[]
  discoveredStores?: ScoutDiscoveredStore[]
  rejectedStores?: ScoutRejectedStore[]
  contextTokens: number
  contextWindow: number
  error?: string
}

export interface AgentRunnerToolDeps {
  jobs?: AiJobManager
  canonicalizer?: RecipeCanonicalizer
  hunter?: RecipeHunter
  storeMatcher?: LocalStoreMatcher
  enqueueSolidify?: SolidifyEnqueuer
}

export interface AgentRunner {
  runTurn(req: AgentTurnRequest): Promise<AgentTurnResponse>
  buildHouseholdTemplateValues(params: {
    householdId?: string
    memberId?: string
    userId?: string | null
    timeZone?: string
    voiceMode?: boolean
    agentId?: string
    enabledToolNames?: readonly string[] | ReadonlySet<string>
    hasWebTools?: boolean
    visibility?: AgentConversationVisibility
    senderDisplayName?: string | null
  }): Promise<Record<string, TemplateValue>>
  setRuntimeToolDeps?(deps: AgentRunnerToolDeps): void
}

export function formatProviderErrorMessage(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return 'Model request failed.'
  const isRateOrQuota = /\b429\b|resource_exhausted|rate[\s_-]?limit|too many requests|quota/i.test(trimmed)
  if (!isRateOrQuota) return trimmed
  const hasReadableGuidance =
    /resets in\s+\d|not available on the .*plan|choose another model/i.test(trimmed)
  const looksLikeRawPayload =
    trimmed.includes('{') ||
    /\b(RESOURCE_EXHAUSTED|rate_limit_exceeded|QuotaFailure|googleapis\.com)\b/i.test(trimmed) ||
    /\n\s*at\s+\S+/m.test(trimmed)
  if (looksLikeRawPayload && !hasReadableGuidance) {
    return 'Rate limit reached on this AI model. Wait a minute for per-minute quota to reset, or switch to another model/provider in the header.'
  }
  return trimmed
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4))
}

function effortToThinkingLevel(effort: AgentEffort | null): ThinkingLevel | undefined {
  if (!effort || effort === 'off') return undefined
  return effort
}

export interface ResolvedSessionOverrides {
  providerId?: string
  modelId?: string
  effort?: AgentEffort
  speed?: AgentSpeed
  temperature?: number
  maxTokens?: number
}

export function resolveSessionOverrides(raw?: unknown): ResolvedSessionOverrides {
  if (!raw || typeof raw !== 'object') return {}
  const rec = raw as Record<string, unknown>
  const modelField = rec.model
  const modelObj =
    modelField && typeof modelField === 'object' && !Array.isArray(modelField)
      ? (modelField as Record<string, unknown>)
      : null

  const rawProvider =
    (typeof modelObj?.provider === 'string' && modelObj.provider.trim()) ||
    (typeof rec.providerId === 'string' && rec.providerId.trim()) ||
    (typeof rec.provider === 'string' && rec.provider.trim()) ||
    undefined

  const rawModel =
    (typeof modelObj?.model === 'string' && modelObj.model.trim()) ||
    (typeof modelField === 'string' && modelField.trim()) ||
    (typeof rec.modelId === 'string' && rec.modelId.trim()) ||
    undefined

  return {
    providerId: rawProvider || undefined,
    modelId: rawModel || undefined,
    effort:
      typeof modelObj?.effort === 'string'
        ? (modelObj.effort as AgentEffort)
        : typeof rec.effort === 'string'
          ? (rec.effort as AgentEffort)
          : undefined,
    speed:
      typeof modelObj?.speed === 'string'
        ? (modelObj.speed as AgentSpeed)
        : typeof rec.speed === 'string'
          ? (rec.speed as AgentSpeed)
          : undefined,
    temperature:
      typeof modelObj?.temperature === 'number'
        ? modelObj.temperature
        : typeof rec.temperature === 'number'
          ? rec.temperature
          : undefined,
    maxTokens:
      typeof modelObj?.maxTokens === 'number'
        ? modelObj.maxTokens
        : typeof rec.maxTokens === 'number'
          ? rec.maxTokens
          : undefined,
  }
}

function normalizeUserAttachments(attachments?: AgentTurnAttachment[]): ImageContent[] {
  if (!attachments?.length) return []
  const images: ImageContent[] = []
  for (const att of attachments) {
    const raw = att.data ?? att.imageBase64
    if (!raw) continue
    const cleaned = raw.replace(/^data:[^;]+;base64,/, '')
    if (att.mimeType.startsWith('image/')) {
      images.push({
        type: 'image',
        data: cleaned,
        mimeType: att.mimeType,
      })
    }
  }
  return images
}

export function buildDeterministicToolFallback(
  lastSuccessfulTool: { name: string; raw: unknown } | null,
  collectedLoggedItems: readonly LoggedItemSummary[],
  collectedFamilyMessages: readonly Record<string, unknown>[],
): string {
  if (lastSuccessfulTool && lastSuccessfulTool.raw && typeof lastSuccessfulTool.raw === 'object') {
    const r = lastSuccessfulTool.raw as Record<string, unknown>
    if (lastSuccessfulTool.name === 'get_day_food_logs') {
      const logDate = String(r.logDate ?? 'today')
      const totals = (r.totals ?? {}) as {
        calories?: number
        proteinG?: number
        carbsG?: number
        fatG?: number
        fiberG?: number
      }
      const targets = (r.targets ?? null) as {
        dailyCalorieTarget?: number
        dailyProteinTargetG?: number
      } | null
      const remaining = (r.remaining ?? null) as {
        calories?: number
        proteinG?: number
      } | null
      const entries = Array.isArray(r.entries)
        ? (r.entries as Array<{ title?: string; calories?: number; clockTime?: string; url?: string }>)
        : []

      if (entries.length === 0) {
        const targetBit =
          targets && typeof targets.dailyCalorieTarget === 'number'
            ? ` Your daily target is **${targets.dailyCalorieTarget} kcal** and **${targets.dailyProteinTargetG ?? '-'}g protein**.`
            : ''
        return `Nothing is logged yet for **${logDate}**.${targetBit} Tell me what you had whenever you're ready to log it!`
      }

      const cal = Math.round(Number(totals.calories ?? 0))
      const pro = Number(totals.proteinG ?? 0)
      const carbs = Number(totals.carbsG ?? 0)
      const fat = Number(totals.fatG ?? 0)
      const remPart =
        remaining && typeof remaining.calories === 'number'
          ? remaining.calories >= 0
            ? ` You have **${remaining.calories} kcal** and **${remaining.proteinG ?? 0}g protein** remaining today.`
            : ` You're **${Math.abs(remaining.calories)} kcal** over your daily calorie target.`
          : ''
      const listLines = entries.slice(0, 6).map((e) => {
        const title = e.title || 'Meal'
        const time = e.clockTime ? ` (${e.clockTime})` : ''
        const link = e.url ? `[${title}](${e.url})` : `**${title}**`
        return `- ${link}${time} — ${Math.round(Number(e.calories ?? 0))} kcal`
      })
      return `Here's your summary for **${logDate}**: **${cal} kcal** (${pro}g protein, ${carbs}g carbs, ${fat}g fat) across ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}.${remPart}\n\n${listLines.join('\n')}`
    }

    if (lastSuccessfulTool.name === 'send_family_message') {
      const toName = String(r.toMemberName ?? 'Whole Family')
      const body = String(r.body ?? '')
      return `Sent your message to **${toName}**: "${body}"`
    }

    if (lastSuccessfulTool.name === 'get_family_messages') {
      const msgs = Array.isArray(r.messages)
        ? (r.messages as Array<{ senderName?: string; body?: string; isUnread?: boolean }>)
        : []
      const unread = Number(r.unreadCount ?? 0)
      if (msgs.length === 0) return 'No family messages yet!'
      const preview = msgs
        .slice(0, 4)
        .map((m) => `- **${m.senderName ?? 'Family'}**${m.isUnread ? ' (unread)' : ''}: ${m.body ?? ''}`)
        .join('\n')
      return `You have **${unread}** unread family ${unread === 1 ? 'message' : 'messages'}:\n\n${preview}`
    }

    if (lastSuccessfulTool.name === 'mark_family_message_read') {
      const count = Number(r.markedCount ?? 0)
      return count > 0
        ? `Marked **${count}** family ${count === 1 ? 'message' : 'messages'} as read.`
        : 'All caught up — no unread messages to mark.'
    }

    if (lastSuccessfulTool.name === 'delete_food_log') {
      return `Removed **${String(r.title ?? 'that entry')}** from your food log.`
    }

    if (lastSuccessfulTool.name === 'update_member_targets') {
      const t = (r.targets ?? {}) as { dailyCalorieTarget?: number; dailyProteinTargetG?: number }
      return `Updated daily targets for **${String(r.displayName ?? 'your profile')}**${t.dailyCalorieTarget ? ` (${t.dailyCalorieTarget} kcal, ${t.dailyProteinTargetG ?? '-'}g protein)` : ''}.`
    }

    if (lastSuccessfulTool.name === 'archive_product_card') {
      return `Archived **${String(r.name ?? 'that product')}** from your catalog.`
    }

    if (lastSuccessfulTool.name === 'get_meal_plan_needs') {
      const summary = (r.summary ?? {}) as { neededCount?: number; haveItCount?: number; unsentNeededCount?: number }
      return `Checked meal plan needs for **${String(r.weekStart ?? 'this week')}**: **${Number(summary.neededCount ?? 0)}** needed (${Number(summary.haveItCount ?? 0)} already marked have it, ${Number(summary.unsentNeededCount ?? 0)} not yet on a grocery list).`
    }

    if (lastSuccessfulTool.name === 'add_to_shopping_list') {
      const added = Number(r.addedCount ?? 0)
      const updated = Number(r.updatedCount ?? 0)
      const title = String(r.listTitle ?? 'your grocery list')
      return `Updated **${title}** (+${added} added${updated > 0 ? `, ${updated} updated` : ''}).`
    }

    if (lastSuccessfulTool.name === 'create_bug_report') {
      if (r.ok === true && r.bugReport && typeof r.bugReport === 'object') {
        const report = r.bugReport as { title?: string; severity?: string }
        const title = report.title ? `**${report.title}**` : 'your bug report'
        const severity = report.severity ? ` (${report.severity})` : ''
        return `Saved bug report ${title}${severity}. A site admin will review it.`
      }
      const errText = typeof r.error === 'string' && r.error.trim() ? ` ${r.error.trim()}` : ''
      return `No bug report was saved.${errText}`
    }

    if (lastSuccessfulTool.name === 'list_bug_reports') {
      const reports = Array.isArray(r.bugReports)
        ? (r.bugReports as Array<{ title?: string; severity?: string; status?: string }>)
        : []
      const count = typeof r.count === 'number' ? r.count : reports.length
      if (count === 0) {
        return 'Checked existing bug reports: none found. No new bug report was saved.'
      }
      const lines = reports
        .slice(0, 5)
        .map((item) => `- **${item.title ?? 'Untitled report'}** (${item.severity ?? 'medium'}, ${item.status ?? 'open'})`)
        .join('\n')
      return `Listed **${count}** existing bug ${count === 1 ? 'report' : 'reports'} (no new bug report was saved):\n\n${lines}`
    }

    if (lastSuccessfulTool.name === 'log_glucose_reading') {
      if (r.ok === true) {
        const reading = (r.reading && typeof r.reading === 'object' ? r.reading : r) as {
          valueMgDl?: number
          valueDisplay?: string
          memberName?: string
        }
        const memberName =
          typeof r.memberName === 'string' && r.memberName.trim()
            ? r.memberName.trim()
            : typeof reading.memberName === 'string' && reading.memberName.trim()
              ? reading.memberName.trim()
              : null
        const valueLabel =
          typeof reading.valueDisplay === 'string' && reading.valueDisplay.trim()
            ? reading.valueDisplay.trim()
            : typeof reading.valueMgDl === 'number'
              ? `${reading.valueMgDl} mg/dL`
              : 'your blood glucose reading'
        const forMember = memberName ? ` for **${memberName}**` : ''
        const alertText = typeof r.safetyAlert === 'string' && r.safetyAlert.trim() ? ` ${r.safetyAlert.trim()}` : ''
        return `Logged blood glucose reading of **${valueLabel}**${forMember} in [Blood Sugar](/glucose).${alertText}`
      }
      const errText = typeof r.error === 'string' && r.error.trim() ? ` ${r.error.trim()}` : ''
      return `No blood glucose reading was saved.${errText}`
    }

    if (lastSuccessfulTool.name === 'log_insulin_dose') {
      if (r.ok === true) {
        const log = (r.insulinLog && typeof r.insulinLog === 'object' ? r.insulinLog : r) as {
          units?: number
          insulinKind?: string
          insulinType?: string
          insulinName?: string | null
          memberName?: string
        }
        const memberName =
          typeof r.memberName === 'string' && r.memberName.trim()
            ? r.memberName.trim()
            : typeof log.memberName === 'string' && log.memberName.trim()
              ? log.memberName.trim()
              : null
        const unitsLabel =
          typeof log.units === 'number'
            ? `${log.units} ${log.units === 1 ? 'unit' : 'units'}`
            : 'insulin dose'
        const insulinType =
          (typeof log.insulinName === 'string' && log.insulinName.trim()) ||
          (typeof log.insulinType === 'string' && log.insulinType.trim()) ||
          (typeof log.insulinKind === 'string' && log.insulinKind.trim()) ||
          ''
        const typeSuffix = insulinType ? ` of ${insulinType}` : ''
        const forMember = memberName ? ` for **${memberName}**` : ''
        return `Logged **${unitsLabel}**${typeSuffix}${forMember} in [Blood Sugar](/glucose).`
      }
      const errText = typeof r.error === 'string' && r.error.trim() ? ` ${r.error.trim()}` : ''
      return `No insulin dose was saved.${errText}`
    }

    if (typeof r.immediateConfirmation === 'string' && r.immediateConfirmation.trim()) {
      return r.immediateConfirmation.trim()
    }
  }

  if (collectedFamilyMessages.length > 0) {
    const last = collectedFamilyMessages[collectedFamilyMessages.length - 1]!
    return `Sent your message to **${String(last.toMemberName ?? 'Whole Family')}**: "${String(last.body ?? '')}"`
  }

  if (collectedLoggedItems.length > 0) {
    const last = collectedLoggedItems[collectedLoggedItems.length - 1]!
    return `Updated [${last.title}](/log?date=${encodeURIComponent(last.logDate)}&focus=${encodeURIComponent(last.id)}) (${Math.round(last.calories)} kcal, ${last.proteinG}g protein).`
  }

  return 'I could not finish that response. Please check your log or try again.'
}

interface HouseholdMemberContextLike {
  id: string
  userId?: string | null
  displayName: string
  role: string
  isManagedProfile?: boolean | null
  birthYear?: number | null
  goalKind?: string | null
  dailyCalorieTarget?: number | null
  dailyProteinTargetG?: number | null
  dailyCarbsTargetG?: number | null
  dailyFiberTargetG?: number | null
  allergies?: string[] | null
  dislikes?: string[] | null
  medicalNotes?: string[] | null
  dietaryPreferences?: string[] | null
  diabetesProfileJson?: Partial<DiabetesProfile> | null
  dietaryInstructionsJson?: DietaryInstructions | null
}

function formatDiabetesProfileSummary(raw?: Partial<DiabetesProfile> | null): string | null {
  if (!raw || !raw.diabetesType || raw.diabetesType === 'none') return null
  const p = normalizeDiabetesProfile(raw)
  const typeShort =
    p.diabetesType === 'type1'
      ? 'Type 1'
      : p.diabetesType === 'type2'
        ? 'Type 2'
        : p.diabetesType === 'prediabetes'
          ? 'Prediabetes'
          : 'Gestational'
  const details: string[] = [`target ${p.targetLowMgDl}-${p.targetHighMgDl} mg/dL`]
  if (typeof p.perMealCarbTargetG === 'number') {
    details.push(`per-meal carbs <=${p.perMealCarbTargetG}g`)
  }
  if (typeof p.snackCarbTargetG === 'number') {
    details.push(`snack carbs <=${p.snackCarbTargetG}g`)
  }
  if (typeof p.maxAddedSugarG === 'number') {
    details.push(`added sugar <=${p.maxAddedSugarG}g`)
  }
  return `Diabetes: ${typeShort} (${details.join(', ')})`
}

function formatMemberBriefNeeds(m: HouseholdMemberContextLike): string | null {
  const notes: string[] = []
  const diabetes = formatDiabetesProfileSummary(m.diabetesProfileJson)
  if (diabetes) notes.push(diabetes)
  if (m.allergies?.length) notes.push(`allergies: ${m.allergies.join(', ')}`)
  if (m.medicalNotes?.length) notes.push(`medical: ${m.medicalNotes.join(', ')}`)
  if (!notes.length) return null
  if (typeof m.dailyCarbsTargetG === 'number' && diabetes) {
    notes.push(`daily carbs ${m.dailyCarbsTargetG}g`)
  }
  return notes.join('; ')
}

function formatHouseholdMembersSummary(
  allMembers: readonly HouseholdMemberContextLike[],
  opts: { useDietaryInstructionsOnly: boolean; includeMedicalDetails?: boolean },
): string {
  const roster = allMembers.map((m) => `${m.displayName} (${m.role})`).join(', ')
  if (opts.useDietaryInstructionsOnly) {
    const memberNotes = allMembers
      .map((m) => {
        const formatted = formatDietaryInstructionsForPrompt(resolveEffectiveDietaryInstructions(m))
        return formatted ? `${m.displayName}: ${formatted}` : null
      })
      .filter((v): v is string => Boolean(v))
    return memberNotes.length > 0 ? `${roster} | ${memberNotes.join('; ')}` : roster
  }
  if (!opts.includeMedicalDetails) return roster
  const memberNotes = allMembers
    .map((m) => {
      const brief = formatMemberBriefNeeds(m)
      return brief ? `${m.displayName}: ${brief}` : null
    })
    .filter((v): v is string => Boolean(v))
  return memberNotes.length > 0 ? `${roster} | ${memberNotes.join('; ')}` : roster
}

function getPediatricHouseholdMembers(
  allMembers: readonly HouseholdMemberContextLike[],
): HouseholdMemberContextLike[] {
  return allMembers.filter((m) => isPediatricMember(m) || Boolean(m.isManagedProfile))
}

function buildSharedPediatricGuardrailText(childMembers: readonly HouseholdMemberContextLike[]): string {
  const names = childMembers.map((m) => m.displayName).filter(Boolean)
  const label = names.length > 0 ? ` (${names.join(', ')})` : ''
  return `Shared family thread includes child profile${names.length === 1 ? '' : 's'}${label} — Pediatric growth-positive nutrition profile active: NEVER suggest calorie limits, calorie deficits, restrictive dieting, or weight loss for children.`
}

function buildRoomContext(params: {
  visibility: AgentConversationVisibility
  familyName: string
  activeMember: string
  senderDisplayName?: string | null
}): string {
  if (params.visibility === 'household') {
    const speaker = params.senderDisplayName?.trim() || params.activeMember
    return `a **shared family group chat** for **${params.familyName}** (latest message from **${speaker}**). Every member of the household can read and post in this thread — address the family naturally, attribute who is speaking, and when logging food, glucose, or insulin always confirm or pass the right \`memberName\` rather than assuming the speaker.`
  }
  return `a **private 1-on-1 conversation** with **${params.activeMember}**. Never assume another family member can see this chat — if ${params.activeMember} wants to tell someone else in the family something, use the family messaging tools to send it directly to them.`
}

function formatUserTurnContent(
  content: string,
  visibility: AgentConversationVisibility,
  senderDisplayName?: string | null,
): string {
  if (visibility !== 'household') return content
  const speaker = senderDisplayName?.trim()
  return speaker ? `[Speaker: ${speaker}]: ${content}` : content
}

function buildDietaryContextForHousehold(
  activeMember: HouseholdMemberContextLike | undefined,
  allMembers: readonly HouseholdMemberContextLike[],
  opts: {
    useDietaryInstructionsOnly: boolean
    includeOtherMembersMedical?: boolean
    isSharedHouseholdThread?: boolean
  },
): string | null {
  const sharedChildMembers = opts.isSharedHouseholdThread ? getPediatricHouseholdMembers(allMembers) : []
  if (opts.useDietaryInstructionsOnly) {
    const parts: string[] = []
    let pediatricAdded = false
    if (activeMember) {
      if (isPediatricMember(activeMember)) {
        parts.push('Pediatric growth-positive nutrition profile — NEVER suggest calorie deficits or weight loss.')
        pediatricAdded = true
      }
      const activeFormatted = formatDietaryInstructionsForPrompt(
        resolveEffectiveDietaryInstructions(activeMember),
      )
      if (activeFormatted) {
        parts.push(activeFormatted)
      }
    }
    if (!pediatricAdded && sharedChildMembers.length > 0) {
      parts.push(buildSharedPediatricGuardrailText(sharedChildMembers))
    }
    const otherNeeds: string[] = []
    for (const m of allMembers) {
      if (activeMember && m.id === activeMember.id) continue
      const formatted = formatDietaryInstructionsForPrompt(resolveEffectiveDietaryInstructions(m))
      if (formatted) {
        otherNeeds.push(`${m.displayName}: ${formatted}`)
      }
    }
    if (otherNeeds.length > 0) {
      parts.push(`Household dietary instructions: ${otherNeeds.join(' ; ')}`)
    }
    return parts.length > 0 ? parts.join(' | ') : null
  }

  const parts: string[] = []
  let pediatricAdded = false
  if (activeMember) {
    const isChild = isPediatricMember(activeMember)
    if (activeMember.dailyCalorieTarget && !isChild) {
      parts.push(
        `Daily targets: ${activeMember.dailyCalorieTarget} kcal, ${activeMember.dailyProteinTargetG ?? '-'}g protein, ${activeMember.dailyCarbsTargetG ?? '-'}g carbs, ${activeMember.dailyFiberTargetG ?? '-'}g fiber`,
      )
    } else if (!isChild && (activeMember.dailyCarbsTargetG || activeMember.dailyProteinTargetG || activeMember.dailyFiberTargetG)) {
      parts.push(
        `Daily targets: ${activeMember.dailyProteinTargetG ?? '-'}g protein, ${activeMember.dailyCarbsTargetG ?? '-'}g carbs, ${activeMember.dailyFiberTargetG ?? '-'}g fiber`,
      )
    } else if (isChild) {
      parts.push('Pediatric growth-positive nutrition profile — NEVER suggest calorie deficits or weight loss.')
      pediatricAdded = true
    }
    const activeDiabetes = formatDiabetesProfileSummary(activeMember.diabetesProfileJson)
    if (activeDiabetes) parts.push(activeDiabetes)
    if (activeMember.allergies?.length) parts.push(`Allergies: ${activeMember.allergies.join(', ')}`)
    if (activeMember.dislikes?.length) parts.push(`Dislikes: ${activeMember.dislikes.join(', ')}`)
    if (activeMember.medicalNotes?.length) parts.push(`Medical notes: ${activeMember.medicalNotes.join(', ')}`)
    if (activeMember.dietaryPreferences?.length) parts.push(`Preferences: ${activeMember.dietaryPreferences.join(', ')}`)
  }
  if (!pediatricAdded && sharedChildMembers.length > 0) {
    parts.push(buildSharedPediatricGuardrailText(sharedChildMembers))
  }

  if (opts.includeOtherMembersMedical) {
    const otherNeeds: string[] = []
    for (const m of allMembers) {
      if (activeMember && m.id === activeMember.id) continue
      const brief = formatMemberBriefNeeds(m)
      if (brief) {
        otherNeeds.push(`${m.displayName}: ${brief}`)
      }
    }
    if (otherNeeds.length > 0) {
      parts.push(`Household medical/dietary needs: ${otherNeeds.join(' | ')}`)
    }
  }

  return parts.length > 0 ? parts.join(' | ') : null
}

export function createAgentRunner(params: {
  dbRuntime: AgentDbRuntime
  docsManager: AgentDocsManager
  providers: ProviderManager
  browserClient?: BrowserServiceClient
  runtimeToolDeps?: AgentRunnerToolDeps
}): AgentRunner {
  const { dbRuntime, docsManager, providers } = params
  const browserClient = params.browserClient ?? new BrowserServiceClient()
  let runtimeToolDeps: AgentRunnerToolDeps = { ...(params.runtimeToolDeps ?? {}) }
  // Per-conversation mutex so concurrent turns on the same conversationId run sequentially.
  const conversationLocks = new Map<string, Promise<void>>()
  const conversationLoadedPacks = new Map<string, Set<ToolPackId>>()

  class ConversationLockTimeoutError extends Error {
    constructor() {
      super('Another family member is currently messaging this thread. Please try again in a moment.')
      this.name = 'ConversationLockTimeoutError'
    }
  }

  async function withConversationLock<T>(
    conversationId: string,
    fn: () => Promise<T>,
    timeoutMs = 25_000,
  ): Promise<T> {
    const prev = conversationLocks.get(conversationId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = prev.then(() => current)
    conversationLocks.set(conversationId, tail)

    let timer: ReturnType<typeof setTimeout> | undefined
    const acquired = await Promise.race([
      prev.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(1, timeoutMs))
      }),
    ])
    if (timer !== undefined) clearTimeout(timer)

    if (!acquired) {
      release()
      void tail.finally(() => {
        if (conversationLocks.get(conversationId) === tail) {
          conversationLocks.delete(conversationId)
        }
      })
      throw new ConversationLockTimeoutError()
    }

    try {
      return await fn()
    } finally {
      release()
      if (conversationLocks.get(conversationId) === tail) {
        conversationLocks.delete(conversationId)
      }
    }
  }

  async function resolveConversationVisibility(
    conversationId: string,
    explicit?: AgentConversationVisibility,
  ): Promise<AgentConversationVisibility> {
    if (explicit === 'household' || explicit === 'private') return explicit
    return await dbRuntime.runSafe<AgentConversationVisibility>(
      async (db) => {
        if (!isUuid(conversationId)) {
          return dbRuntime.memory.conversations.get(conversationId)?.visibility ?? 'private'
        }
        const [row] = await db
          .select({ visibility: agentConversations.visibility })
          .from(agentConversations)
          .where(eq(agentConversations.id, conversationId))
          .limit(1)
        return row?.visibility === 'household' ? 'household' : 'private'
      },
      () => dbRuntime.memory.conversations.get(conversationId)?.visibility ?? 'private',
    )
  }

  const runnerApi: AgentRunner = {
    runTurn: (req) => runTurn(req),
    buildHouseholdTemplateValues: (opts) => buildHouseholdTemplateValues(opts),
    setRuntimeToolDeps(deps) {
      runtimeToolDeps = { ...runtimeToolDeps, ...deps }
    },
  }

  async function buildHouseholdTemplateValues(opts: {
    householdId?: string
    memberId?: string
    userId?: string | null
    timeZone?: string
    voiceMode?: boolean
    agentId?: string
    enabledToolNames?: readonly string[] | ReadonlySet<string>
    hasWebTools?: boolean
    visibility?: AgentConversationVisibility
    senderDisplayName?: string | null
  }): Promise<Record<string, TemplateValue>> {
    const visibility: AgentConversationVisibility = opts.visibility === 'household' ? 'household' : 'private'
    const isSharedHouseholdThread = visibility === 'household'
    const hasWebToolEnabled = (() => {
      if (opts.hasWebTools) return true
      if (!opts.enabledToolNames) return false
      for (const name of opts.enabledToolNames) {
        if (WEB_CAPABLE_TOOL_NAMES.has(name)) return true
      }
      return false
    })()
    const useDietaryInstructionsOnly =
      hasWebToolEnabled || opts.agentId === 'meal-planner' || opts.agentId === 'kitchen-chat'
    const now = new Date()
    const effectiveTz = resolveEffectiveTimeZone(opts.timeZone)
    const todayDate = formatDateInTimeZone(now, effectiveTz)
    const currentTime = formatClock12hInTimeZone(now, effectiveTz)
    const timeZoneLabel = effectiveTz ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'
    const seasonalProduce = getSeasonalProduceForMonth(getZonedParts(now, effectiveTz).month).join(', ')

    const defaults: Record<string, TemplateValue> = {
      familyName: 'Your Family',
      activeMember: opts.senderDisplayName?.trim() || 'Primary Household Member',
      familyMembers: 'No other family members recorded yet.',
      unreadMessagesNote: 'None',
      todayDate,
      currentTime,
      timeZone: timeZoneLabel,
      approvedStores: 'Not yet configured',
      kitchenEquipment: 'oven, stovetop, microwave',
      dinnerwareSummary: 'Standard Dinner Plate (26.7 cm / 10.5 in), Everyday Bowl (15.2 cm / 6 in)',
      dietaryContext: 'No specific allergies or restrictions recorded yet.',
      travelRadiusMiles: 15,
      seasonalProduce,
      voiceMode: opts.voiceMode ? 'ACTIVE (keep responses short, natural, spoken-friendly)' : 'inactive (text chat)',
      roomContext: '',
    }
    defaults.roomContext = buildRoomContext({
      visibility,
      familyName: String(defaults.familyName),
      activeMember: String(defaults.activeMember),
      senderDisplayName: opts.senderDisplayName,
    })

    const buildFromMemory = (): Record<string, TemplateValue> => {
      const out = { ...defaults }
      const hhId = opts.householdId
      if (!hhId && !opts.memberId) return out
      const memStore = getAppWideMemoryStore(dbRuntime.memory)
      let allMembers: HouseholdMemberContextLike[] = []
      if (hhId) {
        const hh = memStore.households.get(hhId)
        if (hh) {
          out.familyName = hh.name
          out.travelRadiusMiles = hh.maxTravelMiles ?? 15
          if (hh.kitchenEquipment?.length) out.kitchenEquipment = hh.kitchenEquipment.join(', ')
        }
        const approved = dbRuntime.memory.localStores.filter((s) => s.householdId === hhId && s.approved)
        if (approved.length) {
          out.approvedStores = approved.map((s) => `${s.name} (${s.storeRole})`).join(', ')
        }
        allMembers = [...memStore.householdMembers.values()].filter((m) => m.householdId === hhId)
        if (allMembers.length) {
          out.familyMembers = formatHouseholdMembersSummary(allMembers, { useDietaryInstructionsOnly })
        }
        const authorizedDmMemberId = resolveAuthorizedDirectMessageMemberId({
          members: allMembers,
          requestedMemberId: opts.memberId ?? null,
          userId: opts.userId ?? null,
        })
        const unreadCount = [...dbRuntime.memory.familyMessages.values()].filter((msg) => {
          if (msg.householdId !== hhId || msg.readAt) return false
          const isForMe =
            msg.toMemberId === null ||
            (!isSharedHouseholdThread && Boolean(authorizedDmMemberId) && msg.toMemberId === authorizedDmMemberId)
          if (!isForMe) return false
          const isMine =
            (Boolean(opts.userId) && msg.fromUserId === opts.userId) ||
            (Boolean(authorizedDmMemberId) && msg.fromMemberId === authorizedDmMemberId && msg.fromUserId === null)
          return !isMine
        }).length
        out.unreadMessagesNote =
          unreadCount > 0 ? `${unreadCount} unread family message${unreadCount === 1 ? '' : 's'}` : 'None'
      }
      const member = opts.memberId ? memStore.householdMembers.get(opts.memberId) : undefined
      if (member) {
        const isChild = isPediatricMember(member)
        const pediatricTag = isChild ? ' [CHILD — GROWTH-POSITIVE ONLY]' : ''
        out.activeMember = `${member.displayName} (role: ${member.role}${pediatricTag})`
      }
      const dietaryCtx = buildDietaryContextForHousehold(member, allMembers, {
        useDietaryInstructionsOnly,
        isSharedHouseholdThread,
      })
      if (dietaryCtx) out.dietaryContext = dietaryCtx
      if (isSharedHouseholdThread) {
        const childMembers = getPediatricHouseholdMembers(allMembers)
        if (childMembers.length > 0) {
          out.sharedPediatricGuardrail = buildSharedPediatricGuardrailText(childMembers)
        }
      }
      out.roomContext = buildRoomContext({
        visibility,
        familyName: String(out.familyName),
        activeMember: String(out.activeMember),
        senderDisplayName: opts.senderDisplayName,
      })
      return out
    }

    if (!isUuid(opts.householdId) && !isUuid(opts.memberId)) {
      return buildFromMemory()
    }

    return await dbRuntime.runSafe(
      async (db) => {
        const out = { ...defaults }
        let resolvedMember: typeof householdMembers.$inferSelect | undefined
        let allDbMembers: Array<typeof householdMembers.$inferSelect> = []

        if (isUuid(opts.householdId)) {
          const [hh] = await db.select().from(households).where(eq(households.id, opts.householdId)).limit(1)
          if (hh) {
            out.familyName = hh.name
            out.travelRadiusMiles = hh.maxTravelMiles ?? 15
            if (!opts.timeZone && hh.timezone) {
              const hhTz = resolveEffectiveTimeZone(hh.timezone)
              if (hhTz) {
                out.todayDate = formatDateInTimeZone(now, hhTz)
                out.currentTime = formatClock12hInTimeZone(now, hhTz)
                out.timeZone = hhTz
              }
            }
            if (hh.kitchenEquipment?.length) out.kitchenEquipment = hh.kitchenEquipment.join(', ')
            if (hh.dinnerwareProfiles?.length) {
              out.dinnerwareSummary = hh.dinnerwareProfiles
                .map((d) => `${d.name} (${d.kind}, diameter ${d.diameterCm} cm${d.depthCm ? `, depth ${d.depthCm} cm` : ''})`)
                .join('; ')
            }
          }

          const stores = await db
            .select()
            .from(localStores)
            .where(eq(localStores.householdId, opts.householdId))
          const approved = stores.filter((s) => s.approved)
          if (approved.length) {
            out.approvedStores = approved.map((s) => `${s.name} (${s.storeRole})`).join(', ')
          }

          allDbMembers = await db
            .select()
            .from(householdMembers)
            .where(and(eq(householdMembers.householdId, opts.householdId), isNull(householdMembers.archivedAt)))
            .orderBy(asc(householdMembers.createdAt))
          if (allDbMembers.length) {
            out.familyMembers = formatHouseholdMembersSummary(allDbMembers, { useDietaryInstructionsOnly })
            if (isUuid(opts.memberId)) {
              resolvedMember = allDbMembers.find((m) => m.id === opts.memberId)
            } else if (isUuid(opts.userId)) {
              resolvedMember = allDbMembers.find((m) => m.userId === opts.userId)
            }
          }

          const authorizedDmMemberId = resolveAuthorizedDirectMessageMemberId({
            members: allDbMembers,
            requestedMemberId: opts.memberId ?? null,
            userId: opts.userId ?? null,
          })
          const recipientConds: SQL[] = [isNull(familyMessages.toMemberId)]
          if (!isSharedHouseholdThread && isUuid(authorizedDmMemberId)) {
            recipientConds.push(eq(familyMessages.toMemberId, authorizedDmMemberId))
          }
          const unreadRows = await db
            .select({
              id: familyMessages.id,
              fromMemberId: familyMessages.fromMemberId,
              fromUserId: familyMessages.fromUserId,
            })
            .from(familyMessages)
            .where(
              and(
                eq(familyMessages.householdId, opts.householdId),
                isNull(familyMessages.readAt),
                or(...recipientConds),
              ),
            )
            .limit(50)

          const unreadCount = unreadRows.filter((msg) => {
            const isMine =
              (isUuid(opts.userId) && msg.fromUserId === opts.userId) ||
              (Boolean(authorizedDmMemberId) && msg.fromMemberId === authorizedDmMemberId && msg.fromUserId === null)
            return !isMine
          }).length
          out.unreadMessagesNote =
            unreadCount > 0 ? `${unreadCount} unread family message${unreadCount === 1 ? '' : 's'}` : 'None'
        }

        if (!resolvedMember && isUuid(opts.memberId)) {
          const [member] = await db
            .select()
            .from(householdMembers)
            .where(eq(householdMembers.id, opts.memberId))
            .limit(1)
          resolvedMember = member
        }

        if (resolvedMember) {
          const isChild = isPediatricMember(resolvedMember)
          const pediatricTag = isChild ? ' [CHILD — GROWTH-POSITIVE ONLY]' : ''
          out.activeMember = `${resolvedMember.displayName} (role: ${resolvedMember.role}${pediatricTag})`
        }

        const dietaryCtx = buildDietaryContextForHousehold(resolvedMember, allDbMembers, {
          useDietaryInstructionsOnly,
          isSharedHouseholdThread,
        })
        if (dietaryCtx) out.dietaryContext = dietaryCtx
        if (isSharedHouseholdThread) {
          const childMembers = getPediatricHouseholdMembers(allDbMembers)
          if (childMembers.length > 0) {
            out.sharedPediatricGuardrail = buildSharedPediatricGuardrailText(childMembers)
          }
        }
        out.roomContext = buildRoomContext({
          visibility,
          familyName: String(out.familyName),
          activeMember: String(out.activeMember),
          senderDisplayName: opts.senderDisplayName,
        })

        if (isUuid(opts.householdId)) {
          const activeId = resolvedMember?.id ?? (isUuid(opts.memberId) ? opts.memberId : null)
          const memConds: SQL[] = [
            eq(memberAiMemories.householdId, opts.householdId),
            eq(memberAiMemories.active, true),
          ]
          if (activeId) {
            memConds.push(or(isNull(memberAiMemories.memberId), eq(memberAiMemories.memberId, activeId))!)
          } else {
            memConds.push(isNull(memberAiMemories.memberId))
          }
          const memRows = await db
            .select({ fact: memberAiMemories.fact, category: memberAiMemories.category })
            .from(memberAiMemories)
            .where(and(...memConds))
            .orderBy(desc(memberAiMemories.updatedAt))
            .limit(15)
          if (memRows.length > 0) {
            out.aiMemoriesNote = memRows.map((m) => `- [${m.category}] ${m.fact}`).join('\n')
          }
        }

        return out
      },
      buildFromMemory,
    )
  }

  function filterQueuedUserRows<T extends { id?: string; role: string }>(
    rows: T[],
    excludeFromUserMessageId?: string | null,
  ): T[] {
    if (!excludeFromUserMessageId) return rows
    const cutIdx = rows.findIndex((r) => r.id === excludeFromUserMessageId)
    if (cutIdx < 0) return rows
    return rows.filter((r, idx) => idx < cutIdx || (idx > cutIdx && r.role !== 'user'))
  }

  async function loadConversationHistory(
    conversationId: string,
    visibility: AgentConversationVisibility,
    excludeFromUserMessageId?: string | null,
  ): Promise<PiMessage[]> {
    return await dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(conversationId)) return []
        const rawRows = (
          await db
            .select()
            .from(agentMessages)
            .where(eq(agentMessages.conversationId, conversationId))
            .orderBy(desc(agentMessages.createdAt))
            .limit(30)
        ).reverse()
        const rows = filterQueuedUserRows(rawRows, excludeFromUserMessageId)

        return rows.map<PiMessage>((row) => {
          const ts = row.createdAt.getTime()
          if (row.role === 'user') {
            return {
              role: 'user',
              content: formatUserTurnContent(row.content, visibility, row.senderDisplayName),
              timestamp: ts,
            }
          }
          return {
            role: 'assistant',
            content: [{ type: 'text', text: row.content }],
            api: 'openai-completions',
            provider: row.providerId ?? 'xai',
            model: row.modelId ?? 'grok-4',
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: 'stop',
            timestamp: ts,
          }
        })
      },
      () => {
        const list = filterQueuedUserRows(
          (dbRuntime.memory.messages.get(conversationId) ?? []).slice(-30),
          excludeFromUserMessageId,
        )
        return list.map<PiMessage>((row) => {
          const ts = row.createdAt.getTime()
          if (row.role === 'user') {
            return {
              role: 'user',
              content: formatUserTurnContent(row.content, visibility, row.senderDisplayName),
              timestamp: ts,
            }
          }
          return {
            role: 'assistant',
            content: [{ type: 'text', text: row.content }],
            api: 'openai-completions',
            provider: row.providerId ?? 'xai',
            model: row.modelId ?? 'grok-4',
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: 'stop',
            timestamp: ts,
          }
        })
      },
    )
  }

  async function persistTurn(data: {
    conversationId: string
    agentId: string
    householdId?: string
    userId?: string | null
    visibility: AgentConversationVisibility
    senderUserId?: string | null
    senderMemberId?: string | null
    senderDisplayName?: string | null
    userMessage: string
    attachments?: AgentTurnAttachment[]
    assistantMessage: string
    providerId: string
    modelId: string
    effort: AgentEffort | null
    reasoning: string
    trace: AgentTraceEntry[]
    sessionOverrides?: AgentSessionOverrides
    kind: AgentConversationKind
    userMessageAlreadyPersisted?: boolean
  }): Promise<boolean> {
    const now = new Date()
    const title = data.userMessage.trim().slice(0, 72) || 'New Conversation'
    const normalizedSenderName = data.senderDisplayName?.trim() || null

    // Always store in memory fallback too
    if (!dbRuntime.memory.conversations.has(data.conversationId)) {
      const evictedIds = setBoundedMapEntry(
        dbRuntime.memory.conversations,
        data.conversationId,
        {
          id: data.conversationId,
          agentId: data.agentId,
          title,
          visibility: data.visibility,
          sessionOverrides: (data.sessionOverrides ?? {}) as Record<string, unknown>,
        },
        250,
      )
      for (const oldId of evictedIds) {
        dbRuntime.memory.messages.delete(oldId)
      }
    }
    const memMsgs = dbRuntime.memory.messages.get(data.conversationId) ?? []
    if (!data.userMessageAlreadyPersisted) {
      memMsgs.push({
        id: randomUUID(),
        conversationId: data.conversationId,
        role: 'user',
        senderUserId: data.senderUserId ?? null,
        senderMemberId: data.senderMemberId ?? null,
        senderDisplayName: normalizedSenderName,
        content: data.userMessage,
        providerId: null,
        modelId: null,
        effort: null,
        reasoning: null,
        traceJson: [],
        attachmentsJson: (data.attachments ?? []).map((a) => ({ mimeType: a.mimeType, filename: a.filename })),
        createdAt: now,
      })
    }
    memMsgs.push({
      id: randomUUID(),
      conversationId: data.conversationId,
      role: 'assistant',
      content: data.assistantMessage,
      providerId: data.providerId,
      modelId: data.modelId,
      effort: data.effort,
      reasoning: data.reasoning || null,
      traceJson: data.trace,
      attachmentsJson: [],
      createdAt: new Date(now.getTime() + 1),
    })
    setBoundedMapEntry(dbRuntime.memory.messages, data.conversationId, memMsgs, 250)

    return await dbRuntime.runSafe<boolean>(
      async (db) => {
        if (!isUuid(data.conversationId)) return false
        const mustAlreadyExist = data.visibility === 'household' || Boolean(data.userMessageAlreadyPersisted)
        if (mustAlreadyExist) {
          const [updated] = await db
            .update(agentConversations)
            .set({
              sessionOverrides: (data.sessionOverrides ?? {}) as Record<string, unknown>,
              updatedAt: now,
            })
            .where(
              and(
                eq(agentConversations.id, data.conversationId),
                ...(isUuid(data.householdId) ? [eq(agentConversations.householdId, data.householdId)] : []),
                or(
                  eq(agentConversations.visibility, 'household'),
                  ...(isUuid(data.userId) ? [eq(agentConversations.userId, data.userId)] : []),
                ),
              ),
            )
            .returning({ id: agentConversations.id })
          if (!updated) return false
        } else {
          await db
            .insert(agentConversations)
            .values({
              id: data.conversationId,
              householdId: isUuid(data.householdId) ? data.householdId : null,
              userId: isUuid(data.userId) ? data.userId : null,
              agentId: data.agentId,
              kind: data.kind,
              visibility: data.visibility,
              title,
              sessionOverrides: (data.sessionOverrides ?? {}) as Record<string, unknown>,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: agentConversations.id,
              set: {
                sessionOverrides: (data.sessionOverrides ?? {}) as Record<string, unknown>,
                updatedAt: now,
              },
            })
        }

        const rowsToInsert: Array<typeof agentMessages.$inferInsert> = []
        if (!data.userMessageAlreadyPersisted) {
          rowsToInsert.push({
            conversationId: data.conversationId,
            role: 'user',
            senderUserId: isUuid(data.senderUserId) ? data.senderUserId : null,
            senderMemberId: isUuid(data.senderMemberId) ? data.senderMemberId : null,
            senderDisplayName: normalizedSenderName,
            content: data.userMessage,
            attachmentsJson: (data.attachments ?? []).map((a) => ({ mimeType: a.mimeType, filename: a.filename })),
            createdAt: now,
          })
        }
        rowsToInsert.push({
          conversationId: data.conversationId,
          role: 'assistant',
          content: data.assistantMessage,
          providerId: data.providerId,
          modelId: data.modelId,
          effort: data.effort,
          reasoning: data.reasoning || null,
          traceJson: data.trace,
          createdAt: new Date(now.getTime() + 1),
        })
        await db.insert(agentMessages).values(rowsToInsert)
        return true
      },
      () => true,
    )
  }

  async function rollbackPrePersistedUserMessage(
    conversationId: string,
    userMessageId?: string | null,
  ): Promise<void> {
    if (!userMessageId) return
    const memMsgs = dbRuntime.memory.messages.get(conversationId)
    if (memMsgs) {
      const next = memMsgs.filter((m) => !(m.id === userMessageId && m.role === 'user'))
      if (next.length !== memMsgs.length) {
        dbRuntime.memory.messages.set(conversationId, next)
      }
    }
    await dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(userMessageId) || !isUuid(conversationId)) return
        await db
          .delete(agentMessages)
          .where(
            and(
              eq(agentMessages.id, userMessageId),
              eq(agentMessages.conversationId, conversationId),
              eq(agentMessages.role, 'user'),
            ),
          )
      },
      () => undefined,
    )
  }

  async function runTurn(req: AgentTurnRequest): Promise<AgentTurnResponse> {
    const conversationId = req.conversationId && req.conversationId.trim() ? req.conversationId.trim() : randomUUID()
    try {
      return await withConversationLock(
        conversationId,
        () => runTurnUnlocked(req, conversationId),
        req.lockTimeoutMs ?? 25_000,
      )
    } catch (err) {
      if (req.userMessageAlreadyPersisted && req.userMessageId) {
        await rollbackPrePersistedUserMessage(conversationId, req.userMessageId)
      }
      if (err instanceof ConversationLockTimeoutError) {
        return {
          ok: false,
          persisted: false,
          httpStatus: 409,
          conversationId,
          response: '',
          reasoning: '',
          provider: '',
          model: '',
          effort: null,
          speed: 'standard',
          trace: [],
          productCards: [],
          loggedItems: [],
          contextTokens: 0,
          contextWindow: 128_000,
          error: err.message,
        }
      }
      throw err
    }
  }

  async function runTurnUnlocked(req: AgentTurnRequest, conversationId: string): Promise<AgentTurnResponse> {
    let conversationKind = defaultConversationKind(req.agentId, req.conversationKind)
    let dbVisibilityOverride: AgentConversationVisibility | undefined
    const db = dbRuntime.getDb()
    if (db && isUuid(conversationId)) {
      const [convRow] = await db
        .select({
          kind: agentConversations.kind,
          householdId: agentConversations.householdId,
          userId: agentConversations.userId,
          visibility: agentConversations.visibility,
        })
        .from(agentConversations)
        .where(eq(agentConversations.id, conversationId))
        .limit(1)

      if (convRow?.kind === 'user_chat') {
        conversationKind = 'user_chat'
      }

      if (conversationKind === 'user_chat') {
        if (convRow) {
          if (
            (convRow.householdId ?? null) !== (req.householdId ?? null) ||
            (convRow.visibility === 'private' && req.userId && convRow.userId !== req.userId)
          ) {
            if (req.userMessageAlreadyPersisted && req.userMessageId) {
              await rollbackPrePersistedUserMessage(conversationId, req.userMessageId)
            }
            return {
              ok: false,
              httpStatus: 403,
              conversationId,
              response: '',
              reasoning: '',
              provider: '',
              model: '',
              effort: null,
              speed: 'standard',
              trace: [],
              productCards: [],
              loggedItems: [],
              contextTokens: 0,
              contextWindow: 128_000,
              error: 'You no longer have access to this conversation.',
            }
          }
          dbVisibilityOverride = convRow.visibility === 'household' ? 'household' : 'private'
        } else if (req.visibility === 'household' || req.userMessageAlreadyPersisted) {
          if (req.userMessageAlreadyPersisted && req.userMessageId) {
            await rollbackPrePersistedUserMessage(conversationId, req.userMessageId)
          }
          return {
            ok: false,
            httpStatus: 404,
            conversationId,
            response: '',
            reasoning: '',
            provider: '',
            model: '',
            effort: null,
            speed: 'standard',
            trace: [],
            productCards: [],
            loggedItems: [],
            contextTokens: 0,
            contextWindow: 128_000,
            error: 'This conversation was deleted.',
          }
        }
      }
    }

    const agentConfig = await providers.getAgentConfig(req.agentId)
    if (!agentConfig) {
      if (req.userMessageAlreadyPersisted && req.userMessageId) {
        await rollbackPrePersistedUserMessage(conversationId, req.userMessageId)
      }
      return {
        ok: false,
        persisted: false,
        conversationId,
        response: '',
        reasoning: '',
        provider: '',
        model: '',
        effort: null,
        speed: 'standard',
        trace: [],
        productCards: [],
        loggedItems: [],
        contextTokens: 0,
        contextWindow: 128_000,
        error: `Unknown agentId "${req.agentId}".`,
      }
    }

    const overrides = resolveSessionOverrides(req.sessionOverrides)
    const providerId = overrides.providerId ?? agentConfig.providerId
    const modelId = overrides.modelId ?? agentConfig.modelId
    const wantedEffort: AgentEffort = overrides.effort ?? agentConfig.effort
    const speed: AgentSpeed = overrides.speed ?? agentConfig.speed
    const maxSteps = Math.max(1, Math.min(12, req.maxSteps ?? 8))

    // Merge tool toggles: roster defaults (auto-enabled unless explicitly false) -> DB config (only keys in role.defaultTools) -> live per-session overrides -> optional explicit allowedTools filter
    const rosterDefaults = AGENT_ROSTER.find((r) => r.id === req.agentId)?.defaultTools ?? []
    const rosterDefaultSet = new Set<string>(rosterDefaults)
    const mergedToolMap: Record<string, boolean> = {}
    for (const toolName of rosterDefaults) {
      mergedToolMap[toolName] = true
    }
    for (const [toolName, enabled] of Object.entries(agentConfig.enabledTools ?? {})) {
      if (rosterDefaultSet.has(toolName) && typeof enabled === 'boolean') {
        mergedToolMap[toolName] = enabled
      }
    }
    for (const [toolName, enabled] of Object.entries(req.sessionOverrides?.tools ?? {})) {
      if (typeof enabled === 'boolean') mergedToolMap[toolName] = enabled
    }
    // Auto-enable timeline inspection & safe updates whenever food logging is enabled on kitchen-chat
    if (mergedToolMap.log_food || mergedToolMap.log_meal_capture) {
      if (mergedToolMap.get_day_food_logs === undefined) mergedToolMap.get_day_food_logs = true
      if (mergedToolMap.update_food_log === undefined) mergedToolMap.update_food_log = true
      if (mergedToolMap.delete_food_log === undefined) mergedToolMap.delete_food_log = true
      if (mergedToolMap.log_meal_capture === undefined) mergedToolMap.log_meal_capture = true
    }
    // Gate pantry_lookup on the household's Kitchen Config toggle (households.pantry_enabled, default false)
    if (mergedToolMap.pantry_lookup) {
      const pantryEnabled = await dbRuntime.runSafe(
        async (db) => {
          if (!isUuid(req.householdId)) return false
          const [hh] = await db
            .select({ pantryEnabled: households.pantryEnabled })
            .from(households)
            .where(eq(households.id, req.householdId))
            .limit(1)
          return Boolean(hh?.pantryEnabled)
        },
        () =>
          Boolean(
            req.householdId && dbRuntime.memory.householdPantryEnabled.get(req.householdId),
          ),
      )
      if (!pantryEnabled) {
        mergedToolMap.pantry_lookup = false
      }
    }

    // Household gating skips health-specific tools when no member uses them, and family messages in 1-member households.
    // On web-capable turns, tool presence must not depend on member health data, or untrusted web content can infer that health status through prompt injection.
    const hasWebToolsPlanned = Object.entries(mergedToolMap).some(
      ([toolName, enabled]) => Boolean(enabled) && WEB_CAPABLE_TOOL_NAMES.has(toolName),
    )
    const needsDiabetesToolGate =
      !hasWebToolsPlanned && GLUCOSE_TOOL_NAMES.some((t) => mergedToolMap[t])
    const needsFamilyMessageGate = FAMILY_MESSAGE_TOOL_NAMES.some((t) => mergedToolMap[t])
    const needsHouseholdToolGate =
      Boolean(req.householdId) &&
      !req.allowedTools?.length &&
      (needsDiabetesToolGate || needsFamilyMessageGate)
    if (needsHouseholdToolGate && req.householdId) {
      const hhMembers = await dbRuntime.runSafe(
        async (db) => {
          if (!isUuid(req.householdId)) return []
          return await db
            .select({
              id: householdMembers.id,
              medicalNotes: householdMembers.medicalNotes,
              diabetesProfileJson: householdMembers.diabetesProfileJson,
            })
            .from(householdMembers)
            .where(
              and(
                eq(householdMembers.householdId, req.householdId),
                isNull(householdMembers.archivedAt),
              ),
            )
        },
        () => {
          const memStore = getAppWideMemoryStore(dbRuntime.memory)
          return [...memStore.householdMembers.values()]
            .filter((m) => m.householdId === req.householdId)
            .map((m) => ({
              id: m.id,
              medicalNotes: m.medicalNotes ?? [],
              diabetesProfileJson: m.diabetesProfileJson ?? null,
            }))
        },
      )
      if (hhMembers.length > 0) {
        if (needsDiabetesToolGate) {
          const anyDiabetic = hhMembers.some((m) => hasDiabetesManagement(m))
          if (!anyDiabetic) {
            for (const t of GLUCOSE_TOOL_NAMES) {
              if (req.sessionOverrides?.tools?.[t] !== true) {
                mergedToolMap[t] = false
              }
            }
          }
        }
        if (needsFamilyMessageGate && hhMembers.length === 1) {
          for (const t of FAMILY_MESSAGE_TOOL_NAMES) {
            if (req.sessionOverrides?.tools?.[t] !== true) {
              mergedToolMap[t] = false
            }
          }
        }
      }
    }

    // Enforce strict intersection when caller passes explicit allowedTools so restricted/disabled tools cannot be re-enabled
    const enabledToolNames = Object.entries(mergedToolMap)
      .filter(
        ([toolName, enabled]) =>
          Boolean(enabled) &&
          Boolean(TOOL_REGISTRY[toolName]) &&
          (!req.allowedTools?.length || req.allowedTools.includes(toolName)),
      )
      .map(([toolName]) => toolName)

    const enabledToolSet = new Set(enabledToolNames)
    const hasWebTools = enabledToolNames.some((t) => WEB_CAPABLE_TOOL_NAMES.has(t))
    const allowedFetchUrls = new Set(extractUrlsFromText(req.message))

    // Layer 1 (source) + Layer 2 (DB overrides) + Layer 3 (per-session overlays)
    const visibility = dbVisibilityOverride ?? (await resolveConversationVisibility(conversationId, req.visibility))
    const senderDisplayName = req.senderDisplayName?.trim() || null
    const effectiveTimeZone = resolveEffectiveTimeZone(req.timeZone)
    const registry = await docsManager.getEffectiveRegistry(req.sessionOverrides?.sections)
    const templateValues = await buildHouseholdTemplateValues({
      householdId: req.householdId,
      memberId: req.memberId,
      userId: req.userId,
      timeZone: effectiveTimeZone,
      voiceMode: req.voiceMode,
      agentId: req.agentId,
      enabledToolNames: enabledToolSet,
      hasWebTools,
      visibility,
      senderDisplayName,
    })

    const lazySelection = selectLazyToolsForTurn({
      agentId: req.agentId,
      enabledToolNames,
      message: req.message,
      stickyPacks: conversationLoadedPacks.get(conversationId),
      explicitAllowedTools: req.allowedTools,
    })
    if (lazySelection.enabled && lazySelection.activePacks.size > 0) {
      setBoundedMapEntry(conversationLoadedPacks, conversationId, new Set(lazySelection.activePacks), 250)
    }

    const promptToolNames =
      lazySelection.deferredPacks.length > 0
        ? [...lazySelection.activeToolNames, LOAD_TOOLS_NAME]
        : lazySelection.activeToolNames
    const renderedBasePrompt = docsManager.renderAgentSystemPrompt({
      agentId: req.agentId,
      registry,
      templateValues,
      enabledToolNames: promptToolNames,
      extraSystemPrompt: req.sessionOverrides?.systemPrompt,
      includeToolDocs: false,
    })
    const deferredPacksNote = formatDeferredPacksPromptNote(lazySelection.deferredPacks)
    const deferredPacksBlock = deferredPacksNote ? `\n\n${deferredPacksNote}` : ''
    const pediatricGuardrailBlock =
      typeof templateValues.sharedPediatricGuardrail === 'string' &&
      templateValues.sharedPediatricGuardrail.trim() &&
      !renderedBasePrompt.includes('Pediatric growth-positive')
        ? `\n\n## Shared Family Pediatric Safety\n${templateValues.sharedPediatricGuardrail.trim()}`
        : ''
    const aiMemoriesBlock =
      typeof templateValues.aiMemoriesNote === 'string' && templateValues.aiMemoriesNote.trim()
        ? `\n\n## Remembered Family Preferences\n${templateValues.aiMemoriesNote.trim()}`
        : ''
    const systemPrompt = `${renderedBasePrompt}${deferredPacksBlock}${pediatricGuardrailBlock}${aiMemoriesBlock}`

    const normalizedAgentId = req.agentId.trim().toLowerCase()
    if (normalizedAgentId === 'product-researcher' && req.scope !== undefined && req.scope !== null) {
      let parsedScope: SecretScope
      try {
        parsedScope = parseProviderScope(req.scope)
      } catch (err) {
        return {
          ok: false,
          conversationId,
          response: '',
          reasoning: '',
          provider: providerId,
          model: modelId,
          effort: null,
          speed,
          trace: [],
          productCards: [],
          loggedItems: [],
          contextTokens: 0,
          contextWindow: 128_000,
          error: err instanceof Error ? err.message : 'Invalid scope',
        }
      }
      if (parsedScope !== 'site') {
        return {
          ok: false,
          conversationId,
          response: '',
          reasoning: '',
          provider: providerId,
          model: modelId,
          effort: null,
          speed,
          trace: [],
          productCards: [],
          loggedItems: [],
          contextTokens: 0,
          contextWindow: 128_000,
          error: 'Product Researcher cannot run under a household scope.',
        }
      }
    }

    if (
      normalizedAgentId !== 'product-researcher' &&
      (req.scope === undefined || req.scope === null) &&
      req.householdId !== undefined &&
      req.householdId !== null &&
      req.householdId !== '' &&
      !isUuid(req.householdId)
    ) {
      return {
        ok: false,
        conversationId,
        response: '',
        reasoning: '',
        provider: providerId,
        model: modelId,
        effort: null,
        speed,
        trace: [],
        productCards: [],
        loggedItems: [],
        contextTokens: 0,
        contextWindow: 128_000,
        error: 'Invalid householdId: expected a UUID when scope is omitted.',
      }
    }

    const scope: SecretScope =
      req.scope !== undefined && req.scope !== null
        ? parseProviderScope(req.scope)
        : normalizedAgentId === 'product-researcher'
          ? 'site'
          : isUuid(req.householdId)
            ? parseProviderScope(`household:${req.householdId}`)
            : 'site'

    let effectiveModelId = modelId
    if (!overrides.modelId && providerId) {
      const providerRow = await providers.getProviderRecord(providerId, scope)
      const cachedIds = providerRow?.configJson?.modelIds?.filter(Boolean) ?? []
      const providerChanged = Boolean(overrides.providerId && overrides.providerId !== agentConfig.providerId)
      if (providerChanged) {
        effectiveModelId = providerRow?.configJson?.defaultModel?.trim() || cachedIds[0] || effectiveModelId
      } else if (cachedIds.length > 0 && !cachedIds.includes(effectiveModelId)) {
        effectiveModelId = providerRow?.configJson?.defaultModel?.trim() || cachedIds[0]!
      }
    }

    let resolved = await providers.resolveChatExecution(providerId, effectiveModelId, scope)
    const tryFallbackInScope = async (targetScope: SecretScope, excludeId?: string) => {
      const scopedRows = await providers.listProviderRecords('chat', targetScope)
      const candidateRows = scopedRows.filter(
        (r) => r.enabled && !isResearchProviderId(r.id) && r.id !== excludeId,
      )
      candidateRows.sort((a, b) => {
        if (agentConfig.requiresVision) {
          const av = a.configJson?.visionCapable ? 1 : 0
          const bv = b.configJson?.visionCapable ? 1 : 0
          if (av !== bv) return bv - av
        }
        return (b.verified ? 1 : 0) - (a.verified ? 1 : 0)
      })
      for (const candidate of candidateRows) {
        const builtin = BUILTIN_CHAT_PROVIDERS.find(
          (p) => p.id === (candidate.id === 'openai-codex' ? 'openai' : candidate.id),
        )
        const candidateModel = (
          candidate.configJson?.defaultModel ||
          candidate.configJson?.modelIds?.[0] ||
          builtin?.fallbackModels[0]?.id ||
          modelId
        ).trim()
        if (!candidateModel) continue
        const attempt = await providers.resolveChatExecution(candidate.id, candidateModel, targetScope)
        if (attempt.ok) return attempt
      }
      return null
    }

    // An unassigned site-scoped agent is disabled and must not auto-fallback within site scope.
    const siteAgentUnassigned = scope === 'site' && !overrides.providerId && !providerId.trim()
    if (!resolved.ok && !overrides.providerId) {
      const sameScopeFallback = siteAgentUnassigned ? null : await tryFallbackInScope(scope, providerId)
      if (sameScopeFallback) {
        resolved = sameScopeFallback
      } else if (
        normalizedAgentId === 'product-researcher' &&
        scope === 'site' &&
        isUuid(req.householdId)
      ) {
        // If Site Admin hasn't connected a site-wide chat provider yet, let Product Researcher
        // fall back cleanly to the caller's Family AI provider instead of failing!
        const hhScope = parseProviderScope(`household:${req.householdId}`)
        const hhDirect = providerId.trim()
          ? await providers.resolveChatExecution(providerId, effectiveModelId, hhScope)
          : null
        if (hhDirect?.ok) {
          resolved = hhDirect
        } else {
          const hhFallback = await tryFallbackInScope(hhScope, providerId)
          if (hhFallback) resolved = hhFallback
        }
      }
    }
    const clampedEffort = clampEffort(resolved.supportedEfforts, wantedEffort)
    const estimatedInputTokens = estimateTokens(systemPrompt + req.message)

    if (!resolved.ok) {
      const providerErr = resolved.error ?? `Provider "${providerId}" is not configured.`
      let persisted = false
      if (conversationKind === 'user_chat') {
        persisted = await persistTurn({
          conversationId,
          agentId: req.agentId,
          householdId: req.householdId,
          userId: req.userId ?? null,
          visibility,
          senderUserId: req.senderUserId ?? null,
          senderMemberId: req.senderMemberId ?? null,
          senderDisplayName,
          userMessage: req.message,
          attachments: req.attachments,
          assistantMessage: `I couldn't connect to an AI provider right now (${providerErr}). Check **Family Settings › Family AI Providers** and try again.`,
          providerId: resolved.providerId,
          modelId: resolved.modelId,
          effort: clampedEffort,
          reasoning: '',
          trace: [],
          sessionOverrides: req.sessionOverrides,
          kind: conversationKind,
          userMessageAlreadyPersisted: req.userMessageAlreadyPersisted,
        })
      }
      if (!persisted && req.userMessageAlreadyPersisted && req.userMessageId) {
        await rollbackPrePersistedUserMessage(conversationId, req.userMessageId)
      }
      return {
        ok: false,
        persisted,
        conversationId,
        response: '',
        reasoning: '',
        provider: resolved.providerId,
        model: resolved.modelId,
        effort: clampedEffort,
        speed,
        trace: [],
        productCards: [],
        loggedItems: [],
        contextTokens: estimatedInputTokens,
        contextWindow: resolved.contextWindow,
        error: providerErr,
      }
    }

    const rebuildPiTools = (activeNames: readonly string[], deferredPacks: typeof lazySelection.deferredPacks) => {
      const built = buildPiTools({
        enabledToolNames: [...activeNames],
        docsManager,
        registry,
        templateValues,
      })
      const loaderTool = buildLoadToolsPiTool(deferredPacks)
      return loaderTool ? [...built, loaderTool] : built
    }

    let piTools = rebuildPiTools(lazySelection.activeToolNames, lazySelection.deferredPacks)

    const priorMessages = await loadConversationHistory(conversationId, visibility, req.userMessageId)
    const imageAttachments = normalizeUserAttachments(req.attachments)
    const formattedUserMessage = formatUserTurnContent(req.message, visibility, senderDisplayName)
    if (req.userMessageAlreadyPersisted && !req.userMessageId && priorMessages.length > 0) {
      const lastPrior = priorMessages[priorMessages.length - 1]
      if (lastPrior?.role === 'user' && lastPrior.content === formattedUserMessage) {
        priorMessages.pop()
      }
    }
    const userContent: UserMessage['content'] =
      imageAttachments.length > 0
        ? [{ type: 'text', text: formattedUserMessage } satisfies TextContent, ...imageAttachments]
        : formattedUserMessage

    const messages: PiMessage[] = [
      ...priorMessages,
      {
        role: 'user',
        content: userContent,
        timestamp: Date.now(),
      },
    ]

    const trace: AgentTraceEntry[] = []
    const usedTraceIds = new Set<string>()
    const nextUniqueTraceId = (candidate: string | undefined, fallbackPrefix: string): string => {
      const base = (candidate ?? '').trim()
      if (base && !usedTraceIds.has(base)) {
        usedTraceIds.add(base)
        return base
      }
      const unique = `${base || fallbackPrefix}-${randomUUID().slice(0, 8)}`
      usedTraceIds.add(unique)
      return unique
    }
    const collectedProductCards: ProductCardSummary[] = []
    const collectedLoggedItems: LoggedItemSummary[] = []
    const collectedFamilyMessages: Array<Record<string, unknown>> = []
    const collectedHuntedRecipes: unknown[] = []
    const collectedRecipeMatches: unknown[] = []
    const collectedStores: ScoutDiscoveredStore[] = []
    const rejectedStores: ScoutRejectedStore[] = []

    const toolCtx: ToolExecutionContext = {
      dbRuntime,
      providers,
      browserClient,
      docsManager,
      runner: runnerApi,
      jobs: runtimeToolDeps.jobs,
      canonicalizer: runtimeToolDeps.canonicalizer,
      hunter: runtimeToolDeps.hunter,
      storeMatcher: runtimeToolDeps.storeMatcher,
      enqueueSolidify: runtimeToolDeps.enqueueSolidify,
      householdId: req.householdId,
      userId: req.userId ?? null,
      scope,
      memberId: req.memberId,
      timeZone: effectiveTimeZone,
      sessionId: conversationId,
      conversationVisibility: visibility,
      decisionProviderId: agentConfig.decisionProviderId,
      decisionModelId: agentConfig.decisionModelId,
      collectedProductCards,
      collectedLoggedItems,
      collectedFamilyMessages,
      collectedHuntedRecipes,
      collectedRecipeMatches,
      collectedStores,
      rejectedStores,
      onStoreFound: (store) => req.onEvent?.({ type: 'store_found', store }),
      onStoresRejected: (entries) => req.onEvent?.({ type: 'stores_rejected', entries }),
      enabledToolNames: enabledToolSet,
      allowedFetchUrls,
      trace,
    }

    const reasoningParts: string[] = []
    let finalResponseText = ''
    let latestContextTokens = estimatedInputTokens
    let lastError: string | undefined
    let lastSuccessfulTool: { name: string; raw: unknown } | null = null
    let stepsExecuted = 0
    let lastToolCallSignature = ''
    let consecutiveIdenticalToolSteps = 0

    const stepTimeoutMs = Math.max(50, req.stepTimeoutMs ?? 90_000)
    const retryBaseDelayMs = Math.max(1, req.retryBaseDelayMs ?? 400)

    const isTransientErrorText = (msg: string): boolean => {
      if (!msg || req.signal?.aborted) return false
      return /\b(429|500|502|503|504)\b|rate[\s_-]?limit|too many requests|overloaded|temporarily unavailable|econnreset|etimedout|socket hang up/i.test(
        msg,
      )
    }

    const buildStepSignal = (): AbortSignal => {
      const timeoutSig = AbortSignal.timeout(stepTimeoutMs)
      if (!req.signal) return timeoutSig
      return typeof AbortSignal.any === 'function' ? AbortSignal.any([req.signal, timeoutSig]) : req.signal
    }

    const compactMessagesIfNeeded = () => {
      const threshold = Math.floor(resolved.contextWindow * 0.75)
      if (latestContextTokens <= threshold || messages.length <= 6) return
      const first = messages[0]!
      const tail = messages.slice(-4)
      const omittedCount = messages.length - 5
      const summaryMsg: UserMessage = {
        role: 'user',
        content: `[Context compacted: ${omittedCount} earlier messages summarized to fit window cleanly. Continue from the latest tool results and user request.]`,
        timestamp: Date.now(),
      }
      messages.splice(0, messages.length, first, summaryMsg, ...tail)
      latestContextTokens = estimateTokens(
        systemPrompt + messages.map((m) => JSON.stringify(m.content)).join(' '),
      )
    }

    for (let step = 0; step < maxSteps; step++) {
      stepsExecuted = step + 1
      compactMessagesIfNeeded()

      const piContext: PiContext = {
        systemPrompt,
        messages,
        tools: piTools.length > 0 ? piTools : undefined,
      }

      const forwardServiceTier =
        resolved.serviceTiers?.includes(speed) && speed !== 'standard' ? speed : undefined

      req.onEvent?.({
        type: 'model_start',
        step: step + 1,
        provider: resolved.providerId,
        model: resolved.modelId,
      })

      const stepStartedAt = Date.now()
      let assistantMsg: Awaited<ReturnType<typeof providers.models.completeSimple>> | null = null
      let streamedThinking = false
      let streamedTextBuf = ''
      let stepError: string | undefined

      for (let attempt = 0; attempt <= 2; attempt++) {
        if (req.signal?.aborted) {
          stepError = 'Request aborted.'
          break
        }
        streamedThinking = false
        streamedTextBuf = ''
        const streamOpts = {
          sessionId: conversationId,
          reasoning: effortToThinkingLevel(clampedEffort),
          temperature: overrides.temperature,
          maxTokens: overrides.maxTokens,
          ...(forwardServiceTier ? { serviceTier: forwardServiceTier } : {}),
          signal: buildStepSignal(),
        } as SimpleStreamOptions

        try {
          let candidateMsg
          if (req.onEvent) {
            const eventStream = providers.models.streamSimple(resolved.piModel, piContext, streamOpts)
            let thinkingBuf = ''
            let lastThinkingEmit = 0
            for await (const ev of eventStream) {
              if (ev.type === 'thinking_delta' && ev.delta) {
                thinkingBuf += ev.delta
                const now = Date.now()
                if (now - lastThinkingEmit >= 1600 && thinkingBuf.trim().length >= 30) {
                  streamedThinking = true
                  lastThinkingEmit = now
                  req.onEvent({
                    type: 'thinking',
                    step: step + 1,
                    text: thinkingBuf.trim().slice(-280),
                  })
                }
              } else if (ev.type === 'text_delta' && ev.delta) {
                streamedTextBuf += ev.delta
                req.onEvent({
                  type: 'text_delta',
                  step: step + 1,
                  delta: ev.delta,
                })
              }
            }
            candidateMsg = await eventStream.result()
          } else {
            candidateMsg = await providers.models.completeSimple(resolved.piModel, piContext, streamOpts)
          }

          if (candidateMsg.stopReason === 'error' || candidateMsg.stopReason === 'aborted') {
            const errMsg =
              candidateMsg.errorMessage ||
              (candidateMsg.stopReason === 'aborted'
                ? 'The model took too long to answer.'
                : 'Model request failed.')
            if (attempt < 2 && candidateMsg.stopReason === 'error' && isTransientErrorText(errMsg)) {
              await new Promise((r) => setTimeout(r, retryBaseDelayMs * 2 ** attempt))
              continue
            }
            assistantMsg = candidateMsg
            stepError = errMsg
            break
          }

          assistantMsg = candidateMsg
          stepError = undefined
          break
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          if (attempt < 2 && isTransientErrorText(msg)) {
            await new Promise((r) => setTimeout(r, retryBaseDelayMs * 2 ** attempt))
            continue
          }
          stepError = msg
          break
        }
      }

      if (stepError || !assistantMsg) {
        lastError = formatProviderErrorMessage(stepError || 'Model request failed.')
        break
      }

      if (assistantMsg.usage?.totalTokens > 0) {
        latestContextTokens = assistantMsg.usage.totalTokens
      } else {
        latestContextTokens = estimateTokens(
          systemPrompt + messages.map((m) => JSON.stringify(m.content)).join(' '),
        )
      }

      const textChunks: string[] = []
      const thinkingChunks: string[] = []
      const toolCalls: ToolCall[] = []

      for (const block of assistantMsg.content) {
        if (block.type === 'text' && block.text) textChunks.push(block.text)
        else if (block.type === 'thinking' && block.thinking) thinkingChunks.push(block.thinking)
        else if (block.type === 'toolCall') toolCalls.push(block)
      }

      const stepText = textChunks.join('\n').trim() || streamedTextBuf.trim()
      const stepThinking = thinkingChunks.join('\n').trim()
      if (stepThinking) {
        reasoningParts.push(stepThinking)
        if (!streamedThinking) {
          req.onEvent?.({ type: 'thinking', step: step + 1, text: stepThinking.slice(0, 320) })
        }
      }
      const willRunTools = toolCalls.length > 0 && assistantMsg.stopReason === 'toolUse'
      if (stepText && !willRunTools) {
        finalResponseText = stepText
      }

      trace.push({
        kind: 'model',
        id: randomUUID(),
        at: stepStartedAt,
        agent: req.agentId,
        text: stepText,
        reasoning: stepThinking || undefined,
        provider: resolved.providerId,
        model: resolved.modelId,
        effort: clampedEffort,
      })

      messages.push(assistantMsg)

      if (!willRunTools) {
        break
      }

      const stepSignature = toolCalls
        .map((c) => `${c.name}:${JSON.stringify(c.arguments ?? {})}`)
        .sort()
        .join('|')
      if (stepSignature && stepSignature === lastToolCallSignature) {
        consecutiveIdenticalToolSteps += 1
      } else {
        lastToolCallSignature = stepSignature
        consecutiveIdenticalToolSteps = 1
      }
      if (consecutiveIdenticalToolSteps >= 3) {
        break
      }

      // Execute requested tool calls: parallelize ONLY contiguous runs of strictly stateless
      // read-only tools (cap = 4, excluding browser_session & all mutating tools), always
      // preserving exact original `toolCalls` ordering when appending ToolResultMessages & trace.
      const executeSingleToolCall = async (
        call: ToolCall,
      ): Promise<{ traceEntry: AgentTraceEntry; toolResultMsg: ToolResultMessage }> => {
        const toolStart = Date.now()
        const inputStr = JSON.stringify(call.arguments ?? {})
        const callArgs =
          call.arguments && typeof call.arguments === 'object'
            ? (call.arguments as Record<string, unknown>)
            : {}

        req.onEvent?.({
          type: 'tool_start',
          step: step + 1,
          id: call.id,
          name: call.name,
          args: callArgs,
        })

        if (lazySelection.enabled && call.name === LOAD_TOOLS_NAME) {
          const requestedPacks = Array.isArray(callArgs.packs)
            ? callArgs.packs.filter((p): p is string => typeof p === 'string')
            : []
          const activated = activateToolPacks({
            requestedPacks,
            enabledToolNames,
            activePacks: lazySelection.activePacks,
          })
          lazySelection.activeToolNames = activated.activeToolNames
          lazySelection.deferredPacks = activated.deferredPacks
          if (lazySelection.activePacks.size > 0) {
            setBoundedMapEntry(
              conversationLoadedPacks,
              conversationId,
              new Set(lazySelection.activePacks),
              250,
            )
          }
          piTools = rebuildPiTools(lazySelection.activeToolNames, lazySelection.deferredPacks)
          const hasUnavailable = activated.unavailablePacks.length > 0
          const emptyRequest = requestedPacks.length === 0
          const loaderOk = !hasUnavailable && !emptyRequest
          const loaderError = hasUnavailable
            ? `Pack(s) not available: ${activated.unavailablePacks.join(', ')}`
            : emptyRequest
              ? 'No pack IDs were requested.'
              : undefined
          const loaderOut = JSON.stringify({
            ok: loaderOk,
            ...(loaderError ? { error: loaderError } : {}),
            ...(hasUnavailable ? { unavailablePacks: activated.unavailablePacks } : {}),
            loadedPacks: activated.loadedPacks,
            loadedTools: activated.loadedTools,
            remainingDeferredPacks: activated.deferredPacks.map((p) => p.id),
          })
          const finishedAt = Date.now()
          const loaderSummary = hasUnavailable
            ? `Unavailable packs: ${activated.unavailablePacks.join(', ')}`
            : emptyRequest
              ? 'No pack IDs requested'
              : activated.loadedPacks.length > 0
                ? `Loaded packs: ${activated.loadedPacks.join(', ')}`
                : 'Requested packs already loaded'
          req.onEvent?.({
            type: 'tool_end',
            step: step + 1,
            id: call.id,
            name: call.name,
            ok: loaderOk,
            durationMs: finishedAt - toolStart,
            summary: loaderSummary,
          })
          return {
            traceEntry: {
              kind: 'tool',
              id: nextUniqueTraceId(call.id, LOAD_TOOLS_NAME),
              at: toolStart,
              agent: req.agentId,
              name: call.name,
              input: inputStr,
              output: loaderOut,
              error: !loaderOk,
              finishedAt,
            },
            toolResultMsg: {
              role: 'toolResult',
              toolCallId: call.id,
              toolName: call.name,
              content: [{ type: 'text', text: loaderOut }],
              isError: !loaderOk,
              timestamp: finishedAt,
              durationMs: finishedAt - toolStart,
            },
          }
        }

        if (!enabledToolNames.includes(call.name)) {
          const disabledOut = JSON.stringify({
            ok: false,
            error: `Tool "${call.name}" is disabled for this session.`,
          })
          const finishedAt = Date.now()
          req.onEvent?.({
            type: 'tool_end',
            step: step + 1,
            id: call.id,
            name: call.name,
            ok: false,
            durationMs: finishedAt - toolStart,
            summary: `Tool "${call.name}" is disabled`,
          })
          return {
            traceEntry: {
              kind: 'tool',
              id: nextUniqueTraceId(call.id, call.name || 'tool'),
              at: toolStart,
              agent: req.agentId,
              name: call.name,
              input: inputStr,
              output: disabledOut,
              error: true,
              finishedAt,
            },
            toolResultMsg: {
              role: 'toolResult',
              toolCallId: call.id,
              toolName: call.name,
              content: [{ type: 'text', text: disabledOut }],
              isError: true,
              timestamp: finishedAt,
              durationMs: finishedAt - toolStart,
            },
          }
        }

        // If the model called an allowed tool whose pack was still deferred, auto-activate that pack for subsequent steps
        const calledPackId = getPackIdForTool(call.name)
        if (calledPackId && !lazySelection.activePacks.has(calledPackId) && lazySelection.deferredPacks.length > 0) {
          const autoActivated = activateToolPacks({
            requestedPacks: [calledPackId],
            enabledToolNames,
            activePacks: lazySelection.activePacks,
          })
          lazySelection.activeToolNames = autoActivated.activeToolNames
          lazySelection.deferredPacks = autoActivated.deferredPacks
          setBoundedMapEntry(
            conversationLoadedPacks,
            conversationId,
            new Set(lazySelection.activePacks),
            250,
          )
          piTools = rebuildPiTools(lazySelection.activeToolNames, lazySelection.deferredPacks)
        }

        const result = await dispatchTool(call.name, call.arguments, toolCtx)
        const finishedAt = Date.now()

        if (result.ok) {
          lastSuccessfulTool = { name: call.name, raw: result.raw }
        }

        let summary = result.ok ? 'Completed' : 'Failed'
        if (result.raw && typeof result.raw === 'object') {
          const r = result.raw as Record<string, unknown>
          if (call.name === 'search_web') {
            const list = Array.isArray(r.hits) ? r.hits : Array.isArray(r.results) ? r.results : []
            summary = `Found ${list.length} web result${list.length === 1 ? '' : 's'} via ${String(r.provider ?? r.engine ?? 'web')}`
          } else if (call.name === 'report_discovered_store') {
            summary = r.added
              ? `Verified & added ${String((r.store as { name?: string })?.name ?? callArgs.name ?? 'store')}`
              : String(r.note ?? r.reason ?? 'Outside boundary — skipped')
          } else if (call.name === 'flag_non_grocery_stores') {
            summary = `Filtered ${Number(r.flaggedCount ?? 0)} non-grocery places`
          } else if (call.name === 'get_day_food_logs' && result.ok) {
            const totals = (r.totals ?? {}) as { calories?: number }
            summary = `Checked food log (${Number(r.count ?? 0)} items, ${Math.round(Number(totals.calories ?? 0))} kcal)`
          } else if (call.name === 'delete_food_log' && result.ok) {
            summary = `Removed "${String(r.title ?? 'entry')}" from food log`
          } else if (call.name === 'send_family_message' && result.ok) {
            summary = `Sent message to ${String(r.toMemberName ?? 'Whole Family')}`
          } else if (call.name === 'get_family_messages' && result.ok) {
            summary = `Checked family messages (${Number(r.unreadCount ?? 0)} unread)`
          } else if (call.name === 'mark_family_message_read' && result.ok) {
            summary = `Marked ${Number(r.markedCount ?? 0)} message(s) read`
          } else if (call.name === 'get_household_overview' && result.ok) {
            summary = 'Loaded household profile and preferences'
          } else if (call.name === 'update_member_targets' && result.ok) {
            summary = `Updated targets for ${String(r.displayName ?? 'member')}`
          } else if (call.name === 'get_meal_plan' && result.ok) {
            summary = `Loaded meal plan (${Number(r.count ?? 0)} planned meals)`
          } else if (call.name === 'get_meal_plan_needs' && result.ok) {
            const sum = (r.summary ?? {}) as { neededCount?: number; totalCount?: number }
            summary = `Loaded meal plan needs (${Number(sum.neededCount ?? 0)} needed of ${Number(sum.totalCount ?? 0)})`
          } else if (call.name === 'get_shopping_lists' && result.ok) {
            summary = `Loaded ${Number(r.count ?? 0)} shopping list(s)`
          } else if (call.name === 'add_to_shopping_list' && result.ok) {
            summary = `Updated "${String(r.listTitle ?? 'grocery list')}" (+${Number(r.addedCount ?? 0)}, ${Number(r.updatedCount ?? 0)} updated)`
          } else if (call.name === 'archive_product_card' && result.ok) {
            summary = `Archived "${String(r.name ?? 'product')}"`
          } else if (typeof r.note === 'string') {
            summary = r.note.slice(0, 140)
          } else if (typeof r.error === 'string') {
            summary = r.error.slice(0, 140)
          }
        }
        let savedProductId: string | undefined
        if (call.name === 'save_product_card' && result.ok) {
          const r = result.raw && typeof result.raw === 'object' ? (result.raw as Record<string, unknown>) : null
          const prod = r?.product && typeof r.product === 'object' ? (r.product as Record<string, unknown>) : r
          if (typeof prod?.id === 'string') {
            savedProductId = prod.id
          }
        }
        req.onEvent?.({
          type: 'tool_end',
          step: step + 1,
          id: call.id,
          name: call.name,
          ok: result.ok,
          durationMs: finishedAt - toolStart,
          summary,
          ...(savedProductId ? { productId: savedProductId } : {}),
          raw: call.name === 'search_web' ? result.raw : undefined,
        })

        const toolTextForModel = WEB_CAPABLE_TOOL_NAMES.has(call.name)
          ? wrapUntrustedWebText(result.output, call.name)
          : result.output

        return {
          traceEntry: {
            kind: 'tool',
            id: nextUniqueTraceId(call.id, call.name || 'tool'),
            at: toolStart,
            agent: req.agentId,
            name: call.name,
            input: inputStr,
            output: result.output.slice(0, 8000),
            error: !result.ok,
            finishedAt,
          },
          toolResultMsg: {
            role: 'toolResult',
            toolCallId: call.id,
            toolName: call.name,
            content: [{ type: 'text', text: toolTextForModel }],
            isError: !result.ok,
            timestamp: finishedAt,
            durationMs: finishedAt - toolStart,
          },
        }
      }

      const runs = partitionToolCallRuns(toolCalls)
      for (const run of runs) {
        if (!run.parallel) {
          for (const call of run.calls) {
            const { traceEntry, toolResultMsg } = await executeSingleToolCall(call)
            trace.push(traceEntry)
            messages.push(toolResultMsg)
          }
        } else {
          // Bounded parallel execution (cap = 4) preserving exact original toolCalls ordering
          const outcomes = new Array<{ traceEntry: AgentTraceEntry; toolResultMsg: ToolResultMessage }>(
            run.calls.length,
          )
          let cursor = 0
          const worker = async () => {
            while (cursor < run.calls.length) {
              const idx = cursor++
              outcomes[idx] = await executeSingleToolCall(run.calls[idx]!)
            }
          }
          const workerCount = Math.min(MAX_PARALLEL_READ_TOOLS, run.calls.length)
          await Promise.all(Array.from({ length: workerCount }, () => worker()))

          for (const outcome of outcomes) {
            if (!outcome) continue
            trace.push(outcome.traceEntry)
            messages.push(outcome.toolResultMsg)
          }
        }
      }
    }

    const ranAnyTool = Boolean(
      lastSuccessfulTool ||
      collectedLoggedItems.length > 0 ||
      collectedFamilyMessages.length > 0 ||
      trace.some((entry) => entry.kind === 'tool' && entry.name !== LOAD_TOOLS_NAME),
    )

    if (!finalResponseText.trim() && !lastError && !ranAnyTool) {
      lastError =
        'The AI model returned an empty response and did not run any actions. Nothing was saved. Try again.'
    }

    // Bulletproof empty-response guard: if tools ran and the loop ended with no visible reply and no error,
    // run ONE final no-tools synthesis turn so the model always gives a direct human answer.
    if (!finalResponseText.trim() && !lastError && ranAnyTool) {
      const synthStep = stepsExecuted + 1
      messages.push({
        role: 'user',
        content:
          'Now write a clear, helpful, direct reply to the user summarizing the exact numbers and results from the tools you just ran.',
        timestamp: Date.now(),
      })

      const synthContext: PiContext = {
        systemPrompt,
        messages,
        tools: undefined,
      }
      const synthOpts: SimpleStreamOptions = {
        sessionId: conversationId,
        reasoning: undefined,
        temperature: overrides.temperature,
        maxTokens: Math.max(1200, overrides.maxTokens ?? 1500),
        ...(req.signal ? { signal: req.signal } : {}),
      }

      req.onEvent?.({
        type: 'model_start',
        step: synthStep,
        provider: resolved.providerId,
        model: resolved.modelId,
      })

      const synthStartedAt = Date.now()
      let synthStreamedBuf = ''
      try {
        let synthMsg
        if (req.onEvent) {
          const synthStream = providers.models.streamSimple(resolved.piModel, synthContext, synthOpts)
          for await (const ev of synthStream) {
            if (ev.type === 'text_delta' && ev.delta) {
              synthStreamedBuf += ev.delta
              req.onEvent({
                type: 'text_delta',
                step: synthStep,
                delta: ev.delta,
              })
            }
          }
          synthMsg = await synthStream.result()
        } else {
          synthMsg = await providers.models.completeSimple(resolved.piModel, synthContext, synthOpts)
        }

        if (synthMsg.stopReason !== 'error' && synthMsg.stopReason !== 'aborted') {
          if (synthMsg.usage?.totalTokens > 0) {
            latestContextTokens = synthMsg.usage.totalTokens
          }
          const synthTextChunks: string[] = []
          for (const block of synthMsg.content) {
            if (block.type === 'text' && block.text) synthTextChunks.push(block.text)
          }
          const synthText = synthTextChunks.join('\n').trim() || synthStreamedBuf.trim()
          if (synthText) {
            finalResponseText = synthText
          }
          trace.push({
            kind: 'model',
            id: randomUUID(),
            at: synthStartedAt,
            agent: req.agentId,
            text: synthText,
            provider: resolved.providerId,
            model: resolved.modelId,
            effort: null,
          })
        }
      } catch {
        // Fall through cleanly to deterministic human fallback below.
      }

      if (!finalResponseText.trim()) {
        finalResponseText = buildDeterministicToolFallback(
          lastSuccessfulTool,
          collectedLoggedItems,
          collectedFamilyMessages,
        )
        req.onEvent?.({
          type: 'text_delta',
          step: synthStep,
          delta: finalResponseText,
        })
      }
    }

    const dedupeKeepLatest = <T>(items: readonly T[], keyOf: (item: T) => string | null | undefined): T[] => {
      const order: Array<{ key: string | null; item: T }> = []
      const indexByKey = new Map<string, number>()
      for (const item of items) {
        const key = keyOf(item)
        if (!key) {
          order.push({ key: null, item })
          continue
        }
        const existingIdx = indexByKey.get(key)
        if (existingIdx !== undefined) {
          order[existingIdx] = { key, item }
        } else {
          indexByKey.set(key, order.length)
          order.push({ key, item })
        }
      }
      return order.map((entry) => entry.item)
    }

    const dedupedProductCards = dedupeKeepLatest(collectedProductCards, (c) => c?.id)
    const dedupedLoggedItems = dedupeKeepLatest(collectedLoggedItems, (l) => l?.id)
    const dedupedFamilyMessages = dedupeKeepLatest(collectedFamilyMessages, (m) => {
      const id = typeof m?.id === 'string' ? m.id : ''
      if (id) return id
      const to = typeof m?.toMemberName === 'string' ? m.toMemberName : 'all'
      const body = typeof m?.body === 'string' ? m.body : ''
      return body ? `${to}:${body}` : null
    })
    const dedupedHuntedRecipes = dedupeKeepLatest(collectedHuntedRecipes, (r) => {
      if (!r || typeof r !== 'object') return null
      const obj = r as { id?: unknown; url?: unknown }
      if (typeof obj.id === 'string' && obj.id) return obj.id
      if (typeof obj.url === 'string' && obj.url) return obj.url
      return null
    })
    const dedupedRecipeMatches = dedupeKeepLatest(collectedRecipeMatches, (r) => {
      if (!r || typeof r !== 'object') return null
      const obj = r as { recipeId?: unknown }
      return typeof obj.recipeId === 'string' && obj.recipeId ? obj.recipeId : null
    })

    const combinedReasoning = reasoningParts.join('\n\n')

    if (lastError) {
      const partialActionNote =
        dedupedLoggedItems.length > 0 || dedupedFamilyMessages.length > 0 || lastSuccessfulTool
          ? buildDeterministicToolFallback(lastSuccessfulTool, dedupedLoggedItems, dedupedFamilyMessages)
          : ''
      const persistedErrReply = finalResponseText.trim()
        ? `${finalResponseText.trim()}\n\n*(Interrupted: ${lastError})*`
        : partialActionNote
          ? `${partialActionNote}\n\n*(Hit an issue finishing my reply: ${lastError})*`
          : `I ran into an issue answering that (${lastError}). Try sending another message or check your provider connection.`
      let persisted = false
      if (conversationKind === 'user_chat') {
        persisted = await persistTurn({
          conversationId,
          agentId: req.agentId,
          householdId: req.householdId,
          userId: req.userId ?? null,
          visibility,
          senderUserId: req.senderUserId ?? null,
          senderMemberId: req.senderMemberId ?? null,
          senderDisplayName,
          userMessage: req.message,
          attachments: req.attachments,
          assistantMessage: persistedErrReply,
          providerId: resolved.providerId,
          modelId: resolved.modelId,
          effort: clampedEffort,
          reasoning: combinedReasoning,
          trace,
          sessionOverrides: req.sessionOverrides,
          kind: conversationKind,
          userMessageAlreadyPersisted: req.userMessageAlreadyPersisted,
        })
      }
      if (!persisted && req.userMessageAlreadyPersisted && req.userMessageId) {
        await rollbackPrePersistedUserMessage(conversationId, req.userMessageId)
      }
      return {
        ok: false,
        persisted,
        conversationId,
        response: finalResponseText || partialActionNote,
        reasoning: combinedReasoning,
        provider: resolved.providerId,
        model: resolved.modelId,
        effort: clampedEffort,
        speed,
        trace,
        productCards: dedupedProductCards,
        loggedItems: dedupedLoggedItems,
        ...(dedupedFamilyMessages.length > 0 ? { familyMessages: dedupedFamilyMessages } : {}),
        ...(dedupedHuntedRecipes.length > 0 ? { huntedRecipes: dedupedHuntedRecipes } : {}),
        ...(dedupedRecipeMatches.length > 0 ? { recipeMatches: dedupedRecipeMatches } : {}),
        discoveredStores: collectedStores,
        rejectedStores,
        contextTokens: latestContextTokens,
        contextWindow: resolved.contextWindow,
        error: lastError,
      }
    }

    const persisted = await persistTurn({
      conversationId,
      agentId: req.agentId,
      householdId: req.householdId,
      userId: req.userId ?? null,
      visibility,
      senderUserId: req.senderUserId ?? null,
      senderMemberId: req.senderMemberId ?? null,
      senderDisplayName,
      userMessage: req.message,
      attachments: req.attachments,
      assistantMessage: finalResponseText,
      providerId: resolved.providerId,
      modelId: resolved.modelId,
      effort: clampedEffort,
      reasoning: combinedReasoning,
      trace,
      sessionOverrides: req.sessionOverrides,
      kind: conversationKind,
      userMessageAlreadyPersisted: req.userMessageAlreadyPersisted,
    })

    if (!persisted && req.userMessageAlreadyPersisted && req.userMessageId) {
      await rollbackPrePersistedUserMessage(conversationId, req.userMessageId)
    }

    if (
      conversationKind === 'user_chat' &&
      !persisted &&
      (visibility === 'household' || req.userMessageAlreadyPersisted)
    ) {
      return {
        ok: false,
        persisted: false,
        httpStatus: 403,
        conversationId,
        response: '',
        reasoning: '',
        provider: resolved.providerId,
        model: resolved.modelId,
        effort: clampedEffort,
        speed,
        trace: [],
        productCards: [],
        loggedItems: [],
        contextTokens: latestContextTokens,
        contextWindow: resolved.contextWindow,
        error: 'You no longer have access to this conversation.',
      }
    }

    return {
      ok: true,
      persisted,
      conversationId,
      response: finalResponseText,
      reasoning: combinedReasoning,
      provider: resolved.providerId,
      model: resolved.modelId,
      effort: clampedEffort,
      speed,
      trace,
      productCards: dedupedProductCards,
      loggedItems: dedupedLoggedItems,
      ...(dedupedFamilyMessages.length > 0 ? { familyMessages: dedupedFamilyMessages } : {}),
      ...(dedupedHuntedRecipes.length > 0 ? { huntedRecipes: dedupedHuntedRecipes } : {}),
      ...(dedupedRecipeMatches.length > 0 ? { recipeMatches: dedupedRecipeMatches } : {}),
      discoveredStores: collectedStores,
      rejectedStores,
      contextTokens: latestContextTokens,
      contextWindow: resolved.contextWindow,
    }
  }

  return runnerApi
}
