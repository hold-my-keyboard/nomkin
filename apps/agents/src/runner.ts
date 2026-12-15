import { randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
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
  householdMembers,
  households,
  localStores,
} from '@meal-plan/db'
import { getSeasonalProduceForMonth } from '@meal-plan/stores'
import type { RecipeCanonicalizer } from './canonicalizer'
import { isUuid, type AgentDbRuntime } from './db'
import type { AgentDocsManager } from './docs'
import type { AiJobManager } from './jobs'
import { parseProviderScope, type ProviderManager } from './providers'
import type { RecipeHunter } from './recipe-hunter'
import type { LocalStoreMatcher } from './store-matcher'
import {
  buildPiTools,
  dispatchTool,
  TOOL_REGISTRY,
  type LoggedItemSummary,
  type ProductCardSummary,
  type ScoutDiscoveredStore,
  type ScoutRejectedStore,
  type ToolExecutionContext,
} from './tools'
import type { SolidifyEnqueuer } from './tools-food-log'

export type AgentProgressEvent =
  | { type: 'model_start'; step: number; provider: string; model: string }
  | { type: 'thinking'; step: number; text: string }
  | { type: 'tool_start'; step: number; id: string; name: string; args: Record<string, unknown> }
  | {
      type: 'tool_end'
      step: number
      id: string
      name: string
      ok: boolean
      durationMs: number
      summary: string
      raw?: unknown
    }
  | { type: 'store_found'; store: ScoutDiscoveredStore }
  | { type: 'stores_rejected'; entries: ScoutRejectedStore[] }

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
  scope?: SecretScope
  memberId?: string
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
  onEvent?: (event: AgentProgressEvent) => void
}

export type AgentConversationKind = 'user_chat' | 'background_job'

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
    voiceMode?: boolean
  }): Promise<Record<string, TemplateValue>>
  setRuntimeToolDeps?(deps: AgentRunnerToolDeps): void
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
    voiceMode?: boolean
  }): Promise<Record<string, TemplateValue>> {
    const todayDate = new Date().toISOString().slice(0, 10)
    const seasonalProduce = getSeasonalProduceForMonth(new Date().getMonth() + 1).join(', ')

    const defaults: Record<string, TemplateValue> = {
      familyName: 'Your Family',
      activeMember: 'Primary Household Member',
      todayDate,
      approvedStores: 'Not yet configured',
      kitchenEquipment: 'oven, stovetop, microwave',
      dinnerwareSummary: 'Standard Dinner Plate (26.7 cm / 10.5 in), Everyday Bowl (15.2 cm / 6 in)',
      dietaryContext: 'No specific allergies or restrictions recorded yet.',
      travelRadiusMiles: 15,
      seasonalProduce,
      voiceMode: opts.voiceMode ? 'ACTIVE (keep responses short, natural, spoken-friendly)' : 'inactive (text chat)',
    }

    if (!isUuid(opts.householdId) && !isUuid(opts.memberId)) {
      return defaults
    }

    return await dbRuntime.runSafe(
      async (db) => {
        const out = { ...defaults }

        if (isUuid(opts.householdId)) {
          const [hh] = await db.select().from(households).where(eq(households.id, opts.householdId)).limit(1)
          if (hh) {
            out.familyName = hh.name
            out.travelRadiusMiles = hh.maxTravelMiles ?? 15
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
        }

        if (isUuid(opts.memberId)) {
          const [member] = await db
            .select()
            .from(householdMembers)
            .where(eq(householdMembers.id, opts.memberId))
            .limit(1)
          if (member) {
            const pediatricTag = member.role === 'child' || member.isManagedProfile ? ' [CHILD — GROWTH-POSITIVE ONLY]' : ''
            out.activeMember = `${member.displayName} (role: ${member.role}${pediatricTag})`
            const parts: string[] = []
            if (member.dailyCalorieTarget && member.role !== 'child') {
              parts.push(`Daily targets: ${member.dailyCalorieTarget} kcal, ${member.dailyProteinTargetG ?? '-'}g protein, ${member.dailyFiberTargetG ?? '-'}g fiber`)
            } else if (member.role === 'child') {
              parts.push('Pediatric growth-positive nutrition profile — NEVER suggest calorie deficits or weight loss.')
            }
            if (member.allergies?.length) parts.push(`Allergies: ${member.allergies.join(', ')}`)
            if (member.dislikes?.length) parts.push(`Dislikes: ${member.dislikes.join(', ')}`)
            if (member.medicalNotes?.length) parts.push(`Medical notes: ${member.medicalNotes.join(', ')}`)
            if (member.dietaryPreferences?.length) parts.push(`Preferences: ${member.dietaryPreferences.join(', ')}`)
            if (parts.length) out.dietaryContext = parts.join(' | ')
          }
        }

        return out
      },
      () => defaults,
    )
  }

  async function loadConversationHistory(conversationId: string): Promise<PiMessage[]> {
    return await dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(conversationId)) return []
        const rows = await db
          .select()
          .from(agentMessages)
          .where(eq(agentMessages.conversationId, conversationId))
          .orderBy(asc(agentMessages.createdAt))
          .limit(30)

        return rows.map<PiMessage>((row) => {
          const ts = row.createdAt.getTime()
          if (row.role === 'user') {
            return { role: 'user', content: row.content, timestamp: ts }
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
        const list = dbRuntime.memory.messages.get(conversationId) ?? []
        return list.slice(-30).map<PiMessage>((row) => {
          const ts = row.createdAt.getTime()
          if (row.role === 'user') {
            return { role: 'user', content: row.content, timestamp: ts }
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
  }): Promise<void> {
    const now = new Date()
    const title = data.userMessage.trim().slice(0, 72) || 'New Conversation'

    // Always store in memory fallback too
    if (!dbRuntime.memory.conversations.has(data.conversationId)) {
      dbRuntime.memory.conversations.set(data.conversationId, {
        id: data.conversationId,
        agentId: data.agentId,
        title,
        sessionOverrides: (data.sessionOverrides ?? {}) as Record<string, unknown>,
      })
    }
    const memMsgs = dbRuntime.memory.messages.get(data.conversationId) ?? []
    memMsgs.push(
      {
        id: randomUUID(),
        conversationId: data.conversationId,
        role: 'user',
        content: data.userMessage,
        providerId: null,
        modelId: null,
        effort: null,
        reasoning: null,
        traceJson: [],
        attachmentsJson: (data.attachments ?? []).map((a) => ({ mimeType: a.mimeType, filename: a.filename })),
        createdAt: now,
      },
      {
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
      },
    )
    dbRuntime.memory.messages.set(data.conversationId, memMsgs)

    await dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(data.conversationId)) return
        await db
          .insert(agentConversations)
          .values({
            id: data.conversationId,
            householdId: isUuid(data.householdId) ? data.householdId : null,
            agentId: data.agentId,
            kind: data.kind,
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

        await db.insert(agentMessages).values([
          {
            conversationId: data.conversationId,
            role: 'user',
            content: data.userMessage,
            attachmentsJson: (data.attachments ?? []).map((a) => ({ mimeType: a.mimeType, filename: a.filename })),
            createdAt: now,
          },
          {
            conversationId: data.conversationId,
            role: 'assistant',
            content: data.assistantMessage,
            providerId: data.providerId,
            modelId: data.modelId,
            effort: data.effort,
            reasoning: data.reasoning || null,
            traceJson: data.trace,
            createdAt: new Date(now.getTime() + 1),
          },
        ])
      },
      () => undefined,
    )
  }

  async function runTurn(req: AgentTurnRequest): Promise<AgentTurnResponse> {
    const conversationId = req.conversationId && req.conversationId.trim() ? req.conversationId.trim() : randomUUID()
    const agentConfig = await providers.getAgentConfig(req.agentId)
    if (!agentConfig) {
      return {
        ok: false,
        conversationId,
        response: '',
        reasoning: '',
        provider: 'xai',
        model: 'grok-4',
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

    // Merge tool toggles: agent defaults -> DB config -> live per-session overrides -> optional explicit allowedTools filter
    const mergedToolMap: Record<string, boolean> = {
      ...agentConfig.enabledTools,
      ...(req.sessionOverrides?.tools ?? {}),
    }
    // Auto-enable timeline inspection & safe updates whenever food logging is enabled on kitchen-chat
    if (mergedToolMap.log_food || mergedToolMap.log_meal_capture) {
      if (mergedToolMap.get_day_food_logs === undefined) mergedToolMap.get_day_food_logs = true
      if (mergedToolMap.update_food_log === undefined) mergedToolMap.update_food_log = true
      if (mergedToolMap.log_meal_capture === undefined) mergedToolMap.log_meal_capture = true
    }
    const enabledToolNames = req.allowedTools?.length
      ? req.allowedTools.filter((name) => Boolean(TOOL_REGISTRY[name]))
      : Object.entries(mergedToolMap)
          .filter(([, enabled]) => Boolean(enabled))
          .map(([toolName]) => toolName)

    // Layer 1 (source) + Layer 2 (DB overrides) + Layer 3 (per-session overlays)
    const registry = await docsManager.getEffectiveRegistry(req.sessionOverrides?.sections)
    const templateValues = await buildHouseholdTemplateValues({
      householdId: req.householdId,
      memberId: req.memberId,
      voiceMode: req.voiceMode,
    })

    const systemPrompt = docsManager.renderAgentSystemPrompt({
      agentId: req.agentId,
      registry,
      templateValues,
      enabledToolNames,
      extraSystemPrompt: req.sessionOverrides?.systemPrompt,
    })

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
    if (!overrides.modelId) {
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
    if (!resolved.ok && !overrides.providerId && scope !== 'site') {
      const householdChatRows = await providers.listProviderRecords('chat', scope)
      const candidateRows = householdChatRows.filter(
        (r) => r.enabled && !isResearchProviderId(r.id) && r.id !== providerId,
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
        const builtin = BUILTIN_CHAT_PROVIDERS.find((p) => p.id === candidate.id)
        const candidateModel =
          candidate.configJson?.defaultModel ||
          candidate.configJson?.modelIds?.[0] ||
          builtin?.fallbackModels[0]?.id ||
          modelId
        const attempt = await providers.resolveChatExecution(candidate.id, candidateModel, scope)
        if (attempt.ok) {
          resolved = attempt
          break
        }
      }
    }
    const clampedEffort = clampEffort(resolved.supportedEfforts, wantedEffort)
    const estimatedInputTokens = estimateTokens(systemPrompt + req.message)

    if (!resolved.ok) {
      return {
        ok: false,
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
        error: resolved.error ?? `Provider "${providerId}" is not configured.`,
      }
    }

    const piTools = buildPiTools({
      enabledToolNames,
      docsManager,
      registry,
      templateValues,
    })

    const priorMessages = await loadConversationHistory(conversationId)
    const imageAttachments = normalizeUserAttachments(req.attachments)
    const userContent: UserMessage['content'] =
      imageAttachments.length > 0
        ? [{ type: 'text', text: req.message } satisfies TextContent, ...imageAttachments]
        : req.message

    const messages: PiMessage[] = [
      ...priorMessages,
      {
        role: 'user',
        content: userContent,
        timestamp: Date.now(),
      },
    ]

    const trace: AgentTraceEntry[] = []
    const collectedProductCards: ProductCardSummary[] = []
    const collectedLoggedItems: LoggedItemSummary[] = []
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
      scope,
      memberId: req.memberId,
      sessionId: conversationId,
      decisionProviderId: agentConfig.decisionProviderId,
      decisionModelId: agentConfig.decisionModelId,
      collectedProductCards,
      collectedLoggedItems,
      collectedHuntedRecipes,
      collectedRecipeMatches,
      collectedStores,
      rejectedStores,
      onStoreFound: (store) => req.onEvent?.({ type: 'store_found', store }),
      onStoresRejected: (entries) => req.onEvent?.({ type: 'stores_rejected', entries }),
      trace,
    }

    const reasoningParts: string[] = []
    let finalResponseText = ''
    let latestContextTokens = estimatedInputTokens
    let lastError: string | undefined

    for (let step = 0; step < maxSteps; step++) {
      const piContext: PiContext = {
        systemPrompt,
        messages,
        tools: piTools.length > 0 ? piTools : undefined,
      }

      const streamOpts: SimpleStreamOptions = {
        sessionId: conversationId,
        reasoning: effortToThinkingLevel(clampedEffort),
        temperature: overrides.temperature,
        maxTokens: overrides.maxTokens,
      }

      req.onEvent?.({
        type: 'model_start',
        step: step + 1,
        provider: resolved.providerId,
        model: resolved.modelId,
      })

      const stepStartedAt = Date.now()
      let assistantMsg
      let streamedThinking = false
      try {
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
            }
          }
          assistantMsg = await eventStream.result()
        } else {
          assistantMsg = await providers.models.completeSimple(resolved.piModel, piContext, streamOpts)
        }
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
        break
      }

      if (assistantMsg.stopReason === 'error') {
        lastError = assistantMsg.errorMessage || 'Model request failed.'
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

      const stepText = textChunks.join('\n').trim()
      const stepThinking = thinkingChunks.join('\n').trim()
      if (stepThinking) {
        reasoningParts.push(stepThinking)
        if (!streamedThinking) {
          req.onEvent?.({ type: 'thinking', step: step + 1, text: stepThinking.slice(0, 320) })
        }
      }
      if (stepText) finalResponseText = stepText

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

      if (toolCalls.length === 0 || assistantMsg.stopReason !== 'toolUse') {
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
              id: call.id,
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

        const result = await dispatchTool(call.name, call.arguments, toolCtx)
        const finishedAt = Date.now()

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
          } else if (typeof r.note === 'string') {
            summary = r.note.slice(0, 140)
          } else if (typeof r.error === 'string') {
            summary = r.error.slice(0, 140)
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
          raw: call.name === 'search_web' ? result.raw : undefined,
        })

        return {
          traceEntry: {
            kind: 'tool',
            id: call.id,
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
            content: [{ type: 'text', text: result.output }],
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

    const combinedReasoning = reasoningParts.join('\n\n')

    if (lastError) {
      return {
        ok: false,
        conversationId,
        response: finalResponseText,
        reasoning: combinedReasoning,
        provider: resolved.providerId,
        model: resolved.modelId,
        effort: clampedEffort,
        speed,
        trace,
        productCards: collectedProductCards,
        loggedItems: collectedLoggedItems,
        ...(collectedHuntedRecipes.length > 0 ? { huntedRecipes: collectedHuntedRecipes } : {}),
        ...(collectedRecipeMatches.length > 0 ? { recipeMatches: collectedRecipeMatches } : {}),
        discoveredStores: collectedStores,
        rejectedStores,
        contextTokens: latestContextTokens,
        contextWindow: resolved.contextWindow,
        error: lastError,
      }
    }

    await persistTurn({
      conversationId,
      agentId: req.agentId,
      householdId: req.householdId,
      userMessage: req.message,
      attachments: req.attachments,
      assistantMessage: finalResponseText,
      providerId: resolved.providerId,
      modelId: resolved.modelId,
      effort: clampedEffort,
      reasoning: combinedReasoning,
      trace,
      sessionOverrides: req.sessionOverrides,
      kind: defaultConversationKind(req.agentId, req.conversationKind),
    })

    return {
      ok: true,
      conversationId,
      response: finalResponseText,
      reasoning: combinedReasoning,
      provider: resolved.providerId,
      model: resolved.modelId,
      effort: clampedEffort,
      speed,
      trace,
      productCards: collectedProductCards,
      loggedItems: collectedLoggedItems,
      ...(collectedHuntedRecipes.length > 0 ? { huntedRecipes: collectedHuntedRecipes } : {}),
      ...(collectedRecipeMatches.length > 0 ? { recipeMatches: collectedRecipeMatches } : {}),
      discoveredStores: collectedStores,
      rejectedStores,
      contextTokens: latestContextTokens,
      contextWindow: resolved.contextWindow,
    }
  }

  return runnerApi
}
