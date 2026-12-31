import { and, eq } from 'drizzle-orm'
import { setProvider as flueSetProvider } from '@flue/runtime'
import {
  createModels,
  createProvider,
  type Api,
  type Model,
  type MutableModels,
  type OAuthAuth,
  type OAuthCredential,
  type Provider,
  type ProviderHeaders,
  type ProviderStreams,
} from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { openAICodexResponsesApi } from '@earendil-works/pi-ai/api/openai-codex-responses.lazy'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { googleInteractionsApi } from '@earendil-works/pi-ai/api/google-interactions.lazy'
import { xaiProvider } from '@earendil-works/pi-ai/providers/xai'
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import { googleAiUltraProvider, type GoogleAiUltraClient } from '@earendil-works/pi-ai/providers/google-ai-ultra'
import {
  AGENT_ROSTER,
  BUILTIN_CHAT_PROVIDERS,
  BUILTIN_DECISION_PROVIDERS,
  BUILTIN_STT_PROVIDERS,
  BUILTIN_VOICE_PROVIDERS,
  hasValidCustomHeaders,
  isOAuthOnlyChatProvider,
  isResearchProviderId,
  isValidProviderUrl,
  listGoogleModels,
  listOpenAICompatModels,
  normalizeGoogleBaseUrl,
  normalizeOAuthProviderId,
  readOAuthClientConfig,
  sanitizeCustomHeaders,
  type AgentEffort,
  type AgentSpeed,
  type ChatProviderApi,
  type ChatProviderDefinition,
  type DecisionProviderApi,
  type ProviderLane,
  type SttProviderApi,
  type VoiceProviderApi,
} from '@meal-plan/ai'
import {
  findPiCatalogModel,
  listPiCatalogModelIds,
  supportedEffortsFromPiModel,
  supportedServiceTiersForProvider,
} from '@meal-plan/ai/metadata'
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
  normalizeSecretScope,
  type SecretScope,
} from '@meal-plan/ai/secrets'
import { agentConfigs, aiProviders, householdAiProviders } from '@meal-plan/db'
import { isUuid, type AgentDbRuntime, type StoredAgentConfigRecord, type StoredProviderRecord } from './db'

const DEFAULT_SECRETS_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' && process.env.npm_lifecycle_event !== 'build'
}

export function getSecretsMasterKey(): string {
  const configured = process.env.SECRETS_MASTER_KEY?.trim()
  if (isProductionRuntime() && (!configured || configured === DEFAULT_SECRETS_KEY)) {
    throw new Error('SECRETS_MASTER_KEY must be set to a unique 64-hex secret in production')
  }
  return configured || DEFAULT_SECRETS_KEY
}

export function getAgentsApiToken(): string | null {
  return process.env.AGENTS_API_TOKEN?.trim() || null
}

export function parseProviderScope(raw?: string | null): SecretScope {
  if (raw === undefined || raw === null) {
    return 'site'
  }
  return normalizeSecretScope(raw as SecretScope)
}

function scopeMemoryKey(scope: SecretScope, providerId: string): string {
  return `${scope}:${providerId}`
}

function runtimeProviderIdForScope(scope: SecretScope, providerId: string): string {
  return scope === 'site' ? providerId : `${scope}:${providerId}`
}

export interface AgentEffectiveConfig {
  id: string
  agentId: string
  label: string
  description: string
  docId: string
  requiresVision: boolean
  providerId: string
  modelId: string
  effort: AgentEffort
  speed: AgentSpeed
  decisionProviderId: string | null
  decisionModelId: string | null
  enabledTools: Record<string, boolean>
  defaultTools: string[]
  hasDbOverride: boolean
}

export interface AgentConfigPatch {
  providerId?: string
  modelId?: string
  effort?: AgentEffort
  speed?: AgentSpeed
  decisionProviderId?: string | null
  decisionModelId?: string | null
  enabledTools?: Record<string, boolean>
}

export interface ResolvedChatExecution {
  ok: boolean
  providerId: string
  providerLabel: string
  modelId: string
  runtimeApi: ChatProviderApi
  baseUrl: string
  apiKey: string | null
  authSource: 'db-api-key' | 'db-oauth' | 'env' | 'keyless' | 'runtime-override' | 'unconfigured'
  piModel: Model<Api>
  supportedEfforts: readonly AgentEffort[]
  contextWindow: number
  visionCapable: boolean
  serviceTiers?: readonly AgentSpeed[]
  verified: boolean
  error?: string
}

export interface ResolvedDecisionExecution {
  ok: boolean
  providerId: string
  api: DecisionProviderApi
  baseUrl: string
  apiKey: string | null
  customHeaders?: Record<string, string>
  model: string
  verified: boolean
  error?: string
}

export interface ResolvedSttExecution {
  ok: boolean
  providerId: string
  api: SttProviderApi
  baseUrl: string
  apiKey: string | null
  customHeaders?: Record<string, string>
  model: string
  vocabularyPrompt: string
  verified: boolean
  error?: string
}

export interface ResolvedVoiceExecution {
  ok: boolean
  providerId: string
  label: string
  api: VoiceProviderApi
  mode: 'realtime' | 'tts'
  baseUrl: string
  apiKey: string | null
  customHeaders?: Record<string, string>
  model: string
  voice: string
  verified: boolean
  error?: string
}

export interface StoredOAuthBlob {
  access: string
  refresh: string
  expires: number
  accountEmail?: string | null
  accountId?: string | null
  /**
   * Extra provider-specific credential fields that must survive refreshes, e.g. the Google AI Ultra
   * DPoP private key (`dpopKey`, RFC 9449) and latest `dpopNonce`. Stored encrypted with the blob.
   */
  extra?: Record<string, unknown>
}

export interface ProviderManagerOptions {
  /** Injectable OAuth flow adapters (shared with the OAuth manager) for deterministic tests. */
  oauthFlows?: Partial<Record<string, OAuthAuth>>
  /** Injectable fetch for background live model discovery (tests). */
  fetchImpl?: typeof fetch
}

const KNOWN_OAUTH_CREDENTIAL_KEYS = new Set(['type', 'access', 'refresh', 'expires', 'email', 'accountId'])

function extractCredentialExtras(credential: OAuthCredential): Record<string, unknown> | undefined {
  const extras: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(credential as Record<string, unknown>)) {
    if (KNOWN_OAUTH_CREDENTIAL_KEYS.has(key) || value === undefined) continue
    extras[key] = value
  }
  return Object.keys(extras).length > 0 ? extras : undefined
}

export { findPiCatalogModel, listPiCatalogModelIds }

const DEFAULT_FOOD_VOCABULARY =
  'Fairlife, Chobani, Kirkland, Kodiak Cakes, Oikos, Core Power, Premier Protein, Dave\'s Killer Bread, Kerrygold, Martin\'s, Aldi, Meijer, Walmart, Costco'

function selectLazyApi(api: ChatProviderApi): ProviderStreams {
  switch (api) {
    case 'openai-completions':
      return openAICompletionsApi()
    case 'openai-responses':
      return openAIResponsesApi()
    case 'openai-codex-responses':
      return openAICodexResponsesApi()
    case 'anthropic-messages':
      return anthropicMessagesApi()
    case 'google-generative-ai':
      return googleGenerativeAIApi()
    case 'google-interactions':
      return googleInteractionsApi()
  }
}

function getEnvApiKeyForChatProvider(providerId: string): string | null {
  switch (providerId) {
    case 'xai':
      return process.env.XAI_API_KEY?.trim() || null
    case 'openai':
    case 'openai-codex':
      return process.env.OPENAI_API_KEY?.trim() || null
    case 'deepseek':
      return process.env.DEEPSEEK_API_KEY?.trim() || null
    case 'meta':
      return process.env.META_API_KEY?.trim() || process.env.LLAMA_API_KEY?.trim() || null
    case 'anthropic':
      return process.env.ANTHROPIC_API_KEY?.trim() || null
    case 'google':
      return process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim() || null
    case 'radiance':
    case 'radiance-local':
      return process.env.RADIANCE_API_KEY?.trim() || null
    default:
      return null
  }
}

function getEnvBaseUrlForChatProvider(providerId: string): string | null {
  if ((providerId === 'radiance' || providerId === 'radiance-local') && process.env.RADIANCE_BASE_URL?.trim()) {
    return process.env.RADIANCE_BASE_URL.trim()
  }
  return null
}

function parseOAuthBlob(raw: string): StoredOAuthBlob | null {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredOAuthBlob>
    if (typeof parsed.access === 'string' && parsed.access.length > 0) {
      const extra =
        parsed.extra && typeof parsed.extra === 'object' && !Array.isArray(parsed.extra)
          ? (parsed.extra as Record<string, unknown>)
          : undefined
      return {
        access: parsed.access,
        refresh: typeof parsed.refresh === 'string' ? parsed.refresh : '',
        expires: typeof parsed.expires === 'number' ? parsed.expires : Date.now() + 3600_000,
        accountEmail: typeof parsed.accountEmail === 'string' ? parsed.accountEmail : null,
        accountId: typeof parsed.accountId === 'string' ? parsed.accountId : null,
        ...(extra ? { extra } : {}),
      }
    }
    return null
  } catch {
    return null
  }
}

function safeDecrypt(
  encrypted: string | null | undefined,
  masterKey: string,
  scope: SecretScope = 'site',
): string | null {
  if (!encrypted) return null
  try {
    return decryptSecret(encrypted, masterKey, scope)
  } catch {
    return null
  }
}

function wrapScopedRuntimeProvider(provider: Provider, scopedId: string): Provider {
  if (provider.id === scopedId) return provider
  return {
    ...provider,
    id: scopedId,
    getModels() {
      return provider.getModels().map((m) => ({ ...m, provider: scopedId }))
    },
    ...(provider.getAllModels
      ? {
          getAllModels() {
            return provider.getAllModels!().map((m) => ({ ...m, provider: scopedId }))
          },
        }
      : {}),
  }
}

export interface ProviderManager {
  readonly models: MutableModels
  registerRuntimeProvider(provider: Provider, scope?: SecretScope): void
  listAgents(): Promise<AgentEffectiveConfig[]>
  getAgentConfig(agentId: string): Promise<AgentEffectiveConfig | null>
  updateAgentConfig(agentId: string, patch: AgentConfigPatch): Promise<AgentEffectiveConfig | null>
  getProviderRecord(providerId: string, scope?: SecretScope): Promise<StoredProviderRecord | null>
  listProviderRecords(lane?: ProviderLane, scope?: SecretScope): Promise<StoredProviderRecord[]>
  saveProviderRecord(record: StoredProviderRecord, scope?: SecretScope): Promise<void>
  saveOAuthCredential(params: {
    providerId: string
    credential: OAuthCredential
    accountEmail?: string | null
    resetVerification?: boolean
    scope?: SecretScope
  }): Promise<void>
  clearOAuthCredential(providerId: string, scope?: SecretScope): Promise<void>
  refreshOAuthToken(
    providerId: string,
    scope?: SecretScope,
  ): Promise<{ ok: boolean; refreshed: boolean; expiresAt: number | null; error?: string }>
  /**
   * Returns the Google AI Ultra OAuth client from the site provider row, else from the
   * `GOOGLE_AI_ULTRA_CLIENT_ID` / `GOOGLE_AI_ULTRA_CLIENT_SECRET` env vars. Each source must give both values.
   */
  resolveOAuthClient(providerId: string, scope?: SecretScope): Promise<GoogleAiUltraClient | null>
  /** Returns the pi-ai OAuth implementation for a flow (injected test flow first), or an error. */
  resolveOAuthImpl(providerId: string, scope?: SecretScope): Promise<{ impl: OAuthAuth | null; error?: string }>
  /** Background live model discovery after OAuth sign-in (Google listing / OpenAI-compatible /models). */
  discoverOAuthModels(providerId: string, accessToken: string, scope?: SecretScope): Promise<string[]>
  resolveChatExecution(providerId: string, modelId: string, scope?: SecretScope): Promise<ResolvedChatExecution>
  hasReadyChatProvider(scope?: SecretScope): Promise<boolean>
  resolveDecisionProvider(
    preferredProviderId?: string | null,
    preferredModelId?: string | null,
    scope?: SecretScope,
  ): Promise<ResolvedDecisionExecution>
  resolveSttProvider(
    preferredProviderId?: string | null,
    opts?: { requireVerified?: boolean; scope?: SecretScope },
  ): Promise<ResolvedSttExecution>
  resolveVoiceProvider(
    mode: 'realtime' | 'tts',
    preferredProviderId?: string | null,
    opts?: { requireVerified?: boolean; scope?: SecretScope },
  ): Promise<ResolvedVoiceExecution>
  resolveKagiApiKey(): Promise<string | null>
  resolveSearxngUrl(): Promise<string>
}

export function createProviderManager(
  dbRuntime: AgentDbRuntime,
  managerOptions?: ProviderManagerOptions,
): ProviderManager {
  const models: MutableModels = createModels()
  const runtimeOverrides = new Map<string, Provider>()
  const registeredRuntimeModels = new Map<string, Map<string, Model<Api>>>()
  const oauthRefreshInFlight = new Map<string, Promise<{ blob: StoredOAuthBlob; refreshError?: string }>>()

  function syncRuntimeProviderRegistration(provider: Provider): void {
    const withModels = provider as Provider & { models?: Model<Api>[] }
    if (!Array.isArray(withModels.models)) {
      flueSetProvider(provider)
      models.setProvider(provider)
      return
    }
    let modelMap = registeredRuntimeModels.get(provider.id)
    if (!modelMap) {
      modelMap = new Map()
      registeredRuntimeModels.set(provider.id, modelMap)
    }
    for (const m of withModels.models) {
      modelMap.set(m.id, m)
    }
    const mergedProvider = {
      ...provider,
      models: [...modelMap.values()],
    } as Provider
    flueSetProvider(mergedProvider)
    models.setProvider(mergedProvider)
  }

  function registerRuntimeProvider(provider: Provider, rawScope: SecretScope = 'site'): void {
    const scope = parseProviderScope(rawScope)
    const scopedId = runtimeProviderIdForScope(scope, provider.id)
    const wrapped = wrapScopedRuntimeProvider(provider, scopedId)
    runtimeOverrides.set(scopeMemoryKey(scope, provider.id), wrapped)
    syncRuntimeProviderRegistration(wrapped)
  }

  async function loadAgentConfigMap(): Promise<Map<string, StoredAgentConfigRecord>> {
    return await dbRuntime.runSafe(
      async (db) => {
        const rows = await db.select().from(agentConfigs)
        const map = new Map<string, StoredAgentConfigRecord>()
        for (const row of rows) {
          const rec: StoredAgentConfigRecord = {
            agentId: row.agentId,
            providerId: row.providerId,
            modelId: row.modelId,
            effort: row.effort,
            speed: row.speed,
            decisionProviderId: row.decisionProviderId ?? null,
            decisionModelId: row.decisionModelId ?? null,
            enabledTools: row.enabledTools ?? {},
            updatedAt: row.updatedAt,
          }
          map.set(row.agentId, rec)
          dbRuntime.memory.agentConfigs.set(row.agentId, rec)
        }
        return map
      },
      () => new Map(dbRuntime.memory.agentConfigs),
    )
  }

  function mergeAgentConfig(
    role: (typeof AGENT_ROSTER)[number],
    dbRow?: StoredAgentConfigRecord,
  ): AgentEffectiveConfig {
    const defaultToolMap: Record<string, boolean> = {}
    for (const tool of role.defaultTools) defaultToolMap[tool] = true
    const enabledTools: Record<string, boolean> = { ...defaultToolMap }
    for (const [tool, enabled] of Object.entries(dbRow?.enabledTools ?? {})) {
      if (tool in defaultToolMap && typeof enabled === 'boolean') {
        enabledTools[tool] = enabled
      }
    }

    return {
      id: role.id,
      agentId: role.id,
      label: role.label,
      description: role.description,
      docId: role.docId,
      requiresVision: Boolean(role.requiresVision),
      providerId: dbRow?.providerId ?? role.defaultProvider,
      modelId: dbRow?.modelId ?? role.defaultModel,
      effort: dbRow?.effort ?? role.defaultEffort,
      speed: dbRow?.speed ?? role.defaultSpeed,
      decisionProviderId: dbRow?.decisionProviderId ?? null,
      decisionModelId: dbRow?.decisionModelId ?? null,
      enabledTools,
      defaultTools: [...role.defaultTools],
      hasDbOverride: Boolean(dbRow),
    }
  }

  async function listAgents(): Promise<AgentEffectiveConfig[]> {
    const dbMap = await loadAgentConfigMap()
    return AGENT_ROSTER.map((role) => mergeAgentConfig(role, dbMap.get(role.id)))
  }

  async function getAgentConfig(agentId: string): Promise<AgentEffectiveConfig | null> {
    const role = AGENT_ROSTER.find((r) => r.id === agentId)
    if (!role) return null
    const dbMap = await loadAgentConfigMap()
    return mergeAgentConfig(role, dbMap.get(agentId))
  }

  async function updateAgentConfig(agentId: string, patch: AgentConfigPatch): Promise<AgentEffectiveConfig | null> {
    const role = AGENT_ROSTER.find((r) => r.id === agentId)
    if (!role) return null

    const current = await getAgentConfig(agentId)
    if (!current) return null

    const rawProviderId = patch.providerId !== undefined ? patch.providerId.trim() : current.providerId.trim()
    const rawModelId =
      rawProviderId === ''
        ? ''
        : patch.modelId !== undefined
          ? patch.modelId.trim()
          : current.modelId.trim()
    if (rawProviderId && !rawModelId) {
      throw new Error('modelId is required when providerId is assigned')
    }

    const next: StoredAgentConfigRecord = {
      agentId,
      providerId: rawProviderId,
      modelId: rawModelId,
      effort: patch.effort ?? current.effort,
      speed: patch.speed ?? current.speed,
      decisionProviderId: patch.decisionProviderId !== undefined ? patch.decisionProviderId : current.decisionProviderId,
      decisionModelId: patch.decisionModelId !== undefined ? patch.decisionModelId : current.decisionModelId,
      enabledTools: patch.enabledTools ? { ...current.enabledTools, ...patch.enabledTools } : current.enabledTools,
      updatedAt: new Date(),
    }

    dbRuntime.memory.agentConfigs.set(agentId, next)

    await dbRuntime.runSafe(
      async (db) => {
        await db
          .insert(agentConfigs)
          .values({
            agentId: next.agentId,
            providerId: next.providerId,
            modelId: next.modelId,
            effort: next.effort,
            speed: next.speed,
            decisionProviderId: next.decisionProviderId,
            decisionModelId: next.decisionModelId,
            enabledTools: next.enabledTools,
            updatedAt: next.updatedAt,
          })
          .onConflictDoUpdate({
            target: agentConfigs.agentId,
            set: {
              providerId: next.providerId,
              modelId: next.modelId,
              effort: next.effort,
              speed: next.speed,
              decisionProviderId: next.decisionProviderId,
              decisionModelId: next.decisionModelId,
              enabledTools: next.enabledTools,
              updatedAt: next.updatedAt,
            },
          })
      },
      () => undefined,
    )

    return mergeAgentConfig(role, next)
  }

  function listMemoryProvidersForScope(scope: SecretScope): StoredProviderRecord[] {
    const prefix = `${scope}:`
    const out: StoredProviderRecord[] = []
    for (const [k, v] of dbRuntime.memory.providers.entries()) {
      if (k.startsWith(prefix)) {
        out.push(v)
      }
    }
    return out
  }

  async function listProviderRecords(
    lane?: ProviderLane,
    rawScope: SecretScope = 'site',
  ): Promise<StoredProviderRecord[]> {
    const scope = parseProviderScope(rawScope)
    const all = await dbRuntime.runSafe(
      async (db) => {
        let list: StoredProviderRecord[]
        if (scope === 'site') {
          const rows = await db.select().from(aiProviders)
          list = rows.map((r) => ({
            id: r.id,
            lane: r.lane,
            label: r.label,
            runtimeApi: r.runtimeApi,
            baseUrl: r.baseUrl,
            authMode: r.authMode,
            encryptedSecret: r.encryptedSecret ?? null,
            secretMask: r.secretMask ?? null,
            oauthAccountEmail: r.oauthAccountEmail ?? null,
            oauthExpiresAt: r.oauthExpiresAt ?? null,
            isCustom: r.isCustom,
            enabled: r.enabled,
            verified: Boolean(r.verified),
            lastTestedAt: r.lastTestedAt ?? null,
            lastTestLatencyMs: r.lastTestLatencyMs ?? null,
            lastTestMessage: r.lastTestMessage ?? null,
            lastTestError: r.lastTestError ?? null,
            configJson: r.configJson ?? {},
            updatedAt: r.updatedAt,
          }))
        } else {
          const householdId = scope.slice('household:'.length)
          if (!isUuid(householdId)) {
            return listMemoryProvidersForScope(scope)
          }
          const rows = await db
            .select()
            .from(householdAiProviders)
            .where(eq(householdAiProviders.householdId, householdId))
          list = rows
            .filter((r) => !isResearchProviderId(r.providerId))
            .map((r) => ({
              id: r.providerId,
              lane: r.lane,
              label: r.label,
              runtimeApi: r.runtimeApi,
              baseUrl: r.baseUrl,
              authMode: r.authMode,
              encryptedSecret: r.encryptedSecret ?? null,
              secretMask: r.secretMask ?? null,
              oauthAccountEmail: r.oauthAccountEmail ?? null,
              oauthExpiresAt: r.oauthExpiresAt ?? null,
              isCustom: r.isCustom,
              enabled: r.enabled,
              verified: Boolean(r.verified),
              lastTestedAt: r.lastTestedAt ?? null,
              lastTestLatencyMs: r.lastTestLatencyMs ?? null,
              lastTestMessage: r.lastTestMessage ?? null,
              lastTestError: r.lastTestError ?? null,
              configJson: r.configJson ?? {},
              updatedAt: r.updatedAt,
            }))
        }

        const prefix = `${scope}:`
        for (const existingKey of [...dbRuntime.memory.providers.keys()]) {
          if (existingKey.startsWith(prefix)) {
            dbRuntime.memory.providers.delete(existingKey)
          }
        }
        for (const item of list) {
          dbRuntime.memory.providers.set(scopeMemoryKey(scope, item.id), item)
        }
        return list
      },
      () => listMemoryProvidersForScope(scope),
    )

    const filtered = scope === 'site' ? all : all.filter((r) => !isResearchProviderId(r.id))
    return lane ? filtered.filter((r) => r.lane === lane) : filtered
  }

  async function getProviderRecord(
    providerId: string,
    rawScope: SecretScope = 'site',
  ): Promise<StoredProviderRecord | null> {
    const scope = parseProviderScope(rawScope)
    if (scope !== 'site' && isResearchProviderId(providerId)) return null
    const all = await listProviderRecords(undefined, scope)
    return all.find((p) => p.id === providerId) ?? null
  }

  async function saveProviderRecord(
    record: StoredProviderRecord,
    rawScope: SecretScope = 'site',
  ): Promise<void> {
    const scope = parseProviderScope(rawScope)
    if (scope !== 'site' && isResearchProviderId(record.id)) {
      throw new Error('Research providers cannot be stored in household scope')
    }
    const normalized: StoredProviderRecord = {
      ...record,
      verified: Boolean(record.verified),
      lastTestedAt: record.lastTestedAt ?? null,
      lastTestLatencyMs: record.lastTestLatencyMs ?? null,
      lastTestMessage: record.lastTestMessage ?? null,
      lastTestError: record.lastTestError ?? null,
    }
    dbRuntime.memory.providers.set(scopeMemoryKey(scope, normalized.id), normalized)
    await dbRuntime.runSafe(
      async (db) => {
        if (scope === 'site') {
          await db
            .insert(aiProviders)
            .values({
              id: normalized.id,
              lane: normalized.lane,
              label: normalized.label,
              runtimeApi: normalized.runtimeApi,
              baseUrl: normalized.baseUrl,
              authMode: normalized.authMode,
              encryptedSecret: normalized.encryptedSecret,
              secretMask: normalized.secretMask,
              oauthAccountEmail: normalized.oauthAccountEmail,
              oauthExpiresAt: normalized.oauthExpiresAt,
              isCustom: normalized.isCustom,
              enabled: normalized.enabled,
              verified: normalized.verified,
              lastTestedAt: normalized.lastTestedAt,
              lastTestLatencyMs: normalized.lastTestLatencyMs,
              lastTestMessage: normalized.lastTestMessage,
              lastTestError: normalized.lastTestError,
              configJson: normalized.configJson,
              updatedAt: normalized.updatedAt,
            })
            .onConflictDoUpdate({
              target: aiProviders.id,
              set: {
                lane: normalized.lane,
                label: normalized.label,
                runtimeApi: normalized.runtimeApi,
                baseUrl: normalized.baseUrl,
                authMode: normalized.authMode,
                encryptedSecret: normalized.encryptedSecret,
                secretMask: normalized.secretMask,
                oauthAccountEmail: normalized.oauthAccountEmail,
                oauthExpiresAt: normalized.oauthExpiresAt,
                isCustom: normalized.isCustom,
                enabled: normalized.enabled,
                verified: normalized.verified,
                lastTestedAt: normalized.lastTestedAt,
                lastTestLatencyMs: normalized.lastTestLatencyMs,
                lastTestMessage: normalized.lastTestMessage,
                lastTestError: normalized.lastTestError,
                configJson: normalized.configJson,
                updatedAt: normalized.updatedAt,
              },
            })
        } else {
          const householdId = scope.slice('household:'.length)
          if (!isUuid(householdId)) return
          await db
            .insert(householdAiProviders)
            .values({
              householdId,
              providerId: normalized.id,
              lane: normalized.lane,
              label: normalized.label,
              runtimeApi: normalized.runtimeApi,
              baseUrl: normalized.baseUrl,
              authMode: normalized.authMode,
              encryptedSecret: normalized.encryptedSecret,
              secretMask: normalized.secretMask,
              oauthAccountEmail: normalized.oauthAccountEmail,
              oauthExpiresAt: normalized.oauthExpiresAt,
              isCustom: normalized.isCustom,
              enabled: normalized.enabled,
              verified: normalized.verified,
              lastTestedAt: normalized.lastTestedAt,
              lastTestLatencyMs: normalized.lastTestLatencyMs,
              lastTestMessage: normalized.lastTestMessage,
              lastTestError: normalized.lastTestError,
              configJson: normalized.configJson,
              updatedAt: normalized.updatedAt,
            })
            .onConflictDoUpdate({
              target: [householdAiProviders.householdId, householdAiProviders.providerId],
              set: {
                lane: normalized.lane,
                label: normalized.label,
                runtimeApi: normalized.runtimeApi,
                baseUrl: normalized.baseUrl,
                authMode: normalized.authMode,
                encryptedSecret: normalized.encryptedSecret,
                secretMask: normalized.secretMask,
                oauthAccountEmail: normalized.oauthAccountEmail,
                oauthExpiresAt: normalized.oauthExpiresAt,
                isCustom: normalized.isCustom,
                enabled: normalized.enabled,
                verified: normalized.verified,
                lastTestedAt: normalized.lastTestedAt,
                lastTestLatencyMs: normalized.lastTestLatencyMs,
                lastTestMessage: normalized.lastTestMessage,
                lastTestError: normalized.lastTestError,
                configJson: normalized.configJson,
                updatedAt: normalized.updatedAt,
              },
            })
        }
      },
      () => undefined,
    )
  }

  function oauthTargetIds(providerId: string): string[] {
    return providerId === 'openai-codex' || providerId === 'openai' ? ['openai', 'openai-codex'] : [providerId]
  }

  async function resolveOAuthClient(
    providerId: string,
    _rawScope: SecretScope = 'site',
  ): Promise<GoogleAiUltraClient | null> {
    // The Google OAuth app client belongs strictly to Site Admin (never household configJson),
    // and clientId/clientSecret must come as a complete pair from the same source (site DB or env).
    const siteRecord = await getProviderRecord(providerId, 'site').catch(() => null)
    const siteCfg = readOAuthClientConfig(siteRecord?.configJson)
    const siteClientId = siteCfg.oauthClientId?.trim() || null
    const siteClientSecret = siteCfg.oauthClientSecretEncrypted
      ? safeDecrypt(siteCfg.oauthClientSecretEncrypted, getSecretsMasterKey(), 'site')?.trim() || null
      : null
    if (siteClientId && siteClientSecret) {
      return { clientId: siteClientId, clientSecret: siteClientSecret }
    }
    const envId = providerId === 'google-ai-ultra' ? process.env.GOOGLE_AI_ULTRA_CLIENT_ID?.trim() || null : null
    const envSecret =
      providerId === 'google-ai-ultra' ? process.env.GOOGLE_AI_ULTRA_CLIENT_SECRET?.trim() || null : null
    if (envId && envSecret) {
      return { clientId: envId, clientSecret: envSecret }
    }
    return null
  }

  async function resolveOAuthImpl(
    providerId: string,
    rawScope: SecretScope = 'site',
  ): Promise<{ impl: OAuthAuth | null; error?: string }> {
    const scope = parseProviderScope(rawScope)
    const flow = normalizeOAuthProviderId(providerId)
    if (!flow) return { impl: null, error: `Unsupported OAuth provider "${providerId}".` }
    const injected = managerOptions?.oauthFlows?.[flow]
    if (injected) return { impl: injected }
    if (flow === 'xai') return { impl: xaiProvider().auth.oauth ?? null }
    if (flow === 'openai-codex') return { impl: openaiCodexProvider().auth.oauth ?? null }
    const client = await resolveOAuthClient('google-ai-ultra', scope)
    if (!client) {
      return {
        impl: null,
        error:
          'Google AI Ultra sign-in needs your Google "Desktop app" OAuth Client ID and Client Secret. Save them on the Google AI Ultra provider (or set GOOGLE_AI_ULTRA_CLIENT_ID / GOOGLE_AI_ULTRA_CLIENT_SECRET), then sign in again.',
      }
    }
    return { impl: googleAiUltraProvider(client).auth.oauth ?? null }
  }

  async function discoverOAuthModels(
    providerId: string,
    accessToken: string,
    rawScope: SecretScope = 'site',
  ): Promise<string[]> {
    const scope = parseProviderScope(rawScope)
    const latest = await getProviderRecord(providerId, scope)
    const builtin = BUILTIN_CHAT_PROVIDERS.find((p) => p.id === (providerId === 'openai-codex' ? 'openai' : providerId))
    const baseUrl = latest?.baseUrl ?? builtin?.signIn?.baseUrl ?? builtin?.defaultBaseUrl ?? ''
    let liveIds: string[] = []
    if (providerId === 'google-ai-ultra' || providerId === 'google') {
      const live = await listGoogleModels({
        accessToken: providerId === 'google-ai-ultra' ? accessToken : null,
        apiKey: providerId === 'google' ? accessToken : null,
        baseUrl,
        timeoutMs: 8000,
        fetchImpl: managerOptions?.fetchImpl,
      })
      liveIds = live.ok ? live.models.map((m) => m.id) : []
      // The per-user-quota token may not be allowed to list models; fall back to pi-ai's shipped
      // Google AI Ultra plan catalog (not an app-hardcoded list).
      if (liveIds.length === 0 && providerId === 'google-ai-ultra') liveIds = listPiCatalogModelIds('google-ai-ultra')
    } else if (builtin?.signIn?.models === 'catalog') {
      liveIds = listPiCatalogModelIds(providerId === 'openai' ? 'openai-codex' : providerId)
    } else if (builtin?.signIn?.models === 'listing' && baseUrl) {
      const live = await listOpenAICompatModels({ baseUrl, apiKey: accessToken, lane: 'chat', timeoutMs: 5000 })
      liveIds = live.ok ? live.models.map((m) => m.id) : []
    }
    if (liveIds.length === 0) return []
    const current = await getProviderRecord(providerId, scope)
    if (!current) return liveIds
    const curDefault = current.configJson?.defaultModel?.trim()
    await saveProviderRecord(
      {
        ...current,
        configJson: {
          ...(current.configJson ?? {}),
          modelIds: liveIds,
          defaultModel: curDefault && liveIds.includes(curDefault) ? curDefault : liveIds[0],
        },
        updatedAt: new Date(),
      },
      scope,
    )
    return liveIds
  }

  async function saveOAuthCredential(params: {
    providerId: string
    credential: OAuthCredential
    accountEmail?: string | null
    resetVerification?: boolean
    scope?: SecretScope
  }): Promise<void> {
    const scope = parseProviderScope(params.scope)
    const masterKey = getSecretsMasterKey()
    const targetIds = oauthTargetIds(params.providerId)

    const resetVerification = params.resetVerification ?? true
    const extra = extractCredentialExtras(params.credential)
    const blob: StoredOAuthBlob = {
      access: params.credential.access,
      refresh: params.credential.refresh,
      expires: params.credential.expires,
      accountEmail: params.accountEmail ?? (typeof params.credential.email === 'string' ? params.credential.email : null),
      accountId: typeof params.credential.accountId === 'string' ? params.credential.accountId : null,
      ...(extra ? { extra } : {}),
    }
    const encryptedSecret = encryptSecret(JSON.stringify(blob), masterKey, scope)
    const secretMask = maskSecret(params.credential.access)
    const oauthExpiresAt = Number.isFinite(params.credential.expires) ? new Date(params.credential.expires) : null

    for (const id of targetIds) {
      const existing = await getProviderRecord(id, scope)
      const builtin = BUILTIN_CHAT_PROVIDERS.find((p) => p.id === (id === 'openai-codex' ? 'openai' : id))
      const runtimeApi =
        id === 'openai-codex' || id === 'openai'
          ? 'openai-codex-responses'
          : (builtin?.signIn?.runtimeApi ?? builtin?.runtimeApi ?? 'openai-completions')
      const baseUrl =
        id === 'openai-codex' || id === 'openai'
          ? 'https://chatgpt.com/backend-api'
          : (existing?.baseUrl ?? builtin?.signIn?.baseUrl ?? builtin?.defaultBaseUrl ?? 'https://api.x.ai/v1')

      const baseConfig = existing?.configJson ?? {}
      const recordToSave: StoredProviderRecord = {
        id,
        lane: 'chat',
        label: existing?.label ?? (id === 'openai-codex' ? 'OpenAI Codex (OAuth)' : builtin?.label ?? id),
        runtimeApi,
        baseUrl,
        authMode: 'oauth',
        encryptedSecret,
        secretMask,
        oauthAccountEmail: blob.accountEmail ?? blob.accountId ?? 'Connected OAuth Account',
        oauthExpiresAt,
        isCustom: existing?.isCustom ?? false,
        enabled: resetVerification ? true : (existing?.enabled ?? true),
        verified: resetVerification ? false : (existing?.verified ?? false),
        lastTestedAt: resetVerification ? null : (existing?.lastTestedAt ?? null),
        lastTestLatencyMs: resetVerification ? null : (existing?.lastTestLatencyMs ?? null),
        lastTestMessage: resetVerification ? null : (existing?.lastTestMessage ?? null),
        lastTestError: resetVerification ? null : (existing?.lastTestError ?? null),
        configJson: baseConfig,
        updatedAt: new Date(),
      }
      await saveProviderRecord(recordToSave, scope)

      if (
        resetVerification &&
        (builtin?.signIn?.models === 'listing' || builtin?.signIn?.models === 'catalog') &&
        blob.access
      ) {
        void discoverOAuthModels(id, blob.access, scope).catch(() => undefined)
      }
    }
  }

  async function clearOAuthCredential(providerId: string, rawScope: SecretScope = 'site'): Promise<void> {
    const scope = parseProviderScope(rawScope)
    const targetIds = oauthTargetIds(providerId)

    for (const id of targetIds) {
      const existing = await getProviderRecord(id, scope)
      if (!existing) continue
      const builtin = BUILTIN_CHAT_PROVIDERS.find((p) => p.id === id)
      const nextRecord: StoredProviderRecord = {
        ...existing,
        // OAuth-only providers (Google AI Ultra) stay in oauth mode so their saved client credentials keep working.
        authMode: isOAuthOnlyChatProvider(builtin) ? 'oauth' : 'api-key',
        runtimeApi: builtin?.runtimeApi ?? existing.runtimeApi,
        baseUrl: builtin?.defaultBaseUrl ?? existing.baseUrl,
        encryptedSecret: existing.authMode === 'oauth' ? null : existing.encryptedSecret,
        secretMask: existing.authMode === 'oauth' ? null : existing.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        updatedAt: new Date(),
      }
      await saveProviderRecord(nextRecord, scope)
      if (id === 'openai-codex') {
        dbRuntime.memory.providers.delete(scopeMemoryKey(scope, id))
      }
      await dbRuntime.runSafe(
        async (db) => {
          if (id === 'openai-codex') {
            if (scope === 'site') {
              await db.delete(aiProviders).where(eq(aiProviders.id, id))
            } else {
              const householdId = scope.slice('household:'.length)
              if (isUuid(householdId)) {
                await db
                  .delete(householdAiProviders)
                  .where(
                    and(
                      eq(householdAiProviders.householdId, householdId),
                      eq(householdAiProviders.providerId, id),
                    ),
                  )
              }
            }
          }
        },
        () => undefined,
      )
    }
  }

  async function maybeRefreshOAuthToken(
    providerId: string,
    blob: StoredOAuthBlob,
    scope: SecretScope,
  ): Promise<{ blob: StoredOAuthBlob; refreshError?: string }> {
    if (!blob.refresh || blob.expires > Date.now() + 60_000) return { blob }
    const flightKey = scopeMemoryKey(scope, normalizeOAuthProviderId(providerId) ?? providerId)
    const existingFlight = oauthRefreshInFlight.get(flightKey)
    if (existingFlight) {
      return await existingFlight
    }
    const task = (async (): Promise<{ blob: StoredOAuthBlob; refreshError?: string }> => {
      try {
        const { impl: oauthImpl, error: implError } = await resolveOAuthImpl(providerId, scope)
        if (!oauthImpl) {
          return { blob, refreshError: implError ?? 'OAuth refresh handler unavailable.' }
        }
        const refreshed = await oauthImpl.refresh(
          {
            // Extras first so the canonical fields below always win (e.g. Google AI Ultra dpopKey / dpopNonce).
            ...(blob.extra ?? {}),
            type: 'oauth',
            access: blob.access,
            refresh: blob.refresh,
            expires: blob.expires,
            ...(blob.accountId ? { accountId: blob.accountId } : {}),
          } as OAuthCredential,
          AbortSignal.timeout(15_000),
        )
        const merged: OAuthCredential = {
          ...(blob.extra ?? {}),
          ...refreshed,
          refresh: refreshed.refresh || blob.refresh,
        } as OAuthCredential
        await saveOAuthCredential({
          providerId,
          credential: merged,
          accountEmail: blob.accountEmail,
          resetVerification: false,
          scope,
        })
        const extra = extractCredentialExtras(merged)
        return {
          blob: {
            access: merged.access,
            refresh: merged.refresh,
            expires: merged.expires,
            accountEmail: blob.accountEmail,
            accountId: typeof merged.accountId === 'string' ? merged.accountId : blob.accountId,
            ...(extra ? { extra } : {}),
          },
        }
      } catch (err) {
        return {
          blob,
          refreshError: err instanceof Error ? err.message : String(err),
        }
      }
    })()
    oauthRefreshInFlight.set(flightKey, task)
    try {
      return await task
    } finally {
      oauthRefreshInFlight.delete(flightKey)
    }
  }

  async function refreshOAuthToken(
    providerId: string,
    rawScope: SecretScope = 'site',
  ): Promise<{ ok: boolean; refreshed: boolean; expiresAt: number | null; error?: string }> {
    const scope = parseProviderScope(rawScope)
    const dbRecord = await getProviderRecord(providerId, scope)
    if (!dbRecord || dbRecord.authMode !== 'oauth' || !dbRecord.encryptedSecret) {
      return { ok: false, refreshed: false, expiresAt: null, error: 'OAuth session is not connected.' }
    }
    const decrypted = safeDecrypt(dbRecord.encryptedSecret, getSecretsMasterKey(), scope)
    const blob = decrypted ? parseOAuthBlob(decrypted) : null
    if (!blob) {
      return { ok: false, refreshed: false, expiresAt: null, error: 'Stored OAuth credential could not be decoded.' }
    }
    const { blob: fresh, refreshError } = await maybeRefreshOAuthToken(providerId, blob, scope)
    const validNow = Boolean(fresh.access?.trim()) && fresh.expires > Date.now()
    const didRefresh = fresh.expires !== blob.expires || fresh.access !== blob.access
    if (!validNow) {
      return {
        ok: false,
        refreshed: false,
        expiresAt: Number.isFinite(fresh.expires) ? fresh.expires : null,
        error: refreshError ?? 'OAuth token refresh failed. Please sign in again.',
      }
    }
    return { ok: true, refreshed: didRefresh, expiresAt: fresh.expires }
  }

  async function resolveChatExecution(
    providerId: string,
    modelId: string,
    rawScope: SecretScope = 'site',
  ): Promise<ResolvedChatExecution> {
    const scope = parseProviderScope(rawScope)
    if (!providerId.trim()) {
      const piModel: Model<Api> = {
        id: '',
        name: '',
        api: 'openai-completions',
        provider: runtimeProviderIdForScope(scope, 'unassigned'),
        baseUrl: '',
        reasoning: false,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 8192,
      }
      return {
        ok: false,
        providerId: '',
        providerLabel: 'Unassigned',
        modelId: '',
        runtimeApi: 'openai-completions',
        baseUrl: '',
        apiKey: null,
        authSource: 'unconfigured',
        piModel,
        supportedEfforts: [],
        contextWindow: 128_000,
        visionCapable: false,
        verified: false,
        error: 'No AI provider is assigned to this agent.',
      }
    }
    const allowEnv = scope === 'site'
    const runtimeProviderId = runtimeProviderIdForScope(scope, providerId)

    const dbRecord = await getProviderRecord(providerId, scope)
    const aliasRecord = providerId === 'openai-codex' ? await getProviderRecord('openai', scope) : null
    const builtin: ChatProviderDefinition | undefined = BUILTIN_CHAT_PROVIDERS.find(
      (p) => p.id === (providerId === 'openai-codex' ? 'openai' : providerId),
    )

    if (dbRecord?.enabled === false || aliasRecord?.enabled === false) {
      const disabledLabel = dbRecord?.label ?? aliasRecord?.label ?? builtin?.label ?? providerId
      const disabledRuntimeApi =
        ((dbRecord?.runtimeApi as ChatProviderApi | undefined) ??
          (providerId === 'openai-codex' ? 'openai-codex-responses' : builtin?.runtimeApi) ??
          'openai-completions')
      const fallbackModelInfo = builtin?.fallbackModels.find((m) => m.id === modelId)
      const disabledCatalogModel = findPiCatalogModel(providerId, modelId)
      const visionCapable =
        fallbackModelInfo?.vision ??
        (disabledCatalogModel ? disabledCatalogModel.input.includes('image') : undefined) ??
        dbRecord?.configJson?.visionCapable ??
        builtin?.visionCapable ??
        false
      const piModel: Model<Api> = {
        id: modelId,
        name: fallbackModelInfo?.label ?? disabledCatalogModel?.name ?? modelId,
        api: disabledRuntimeApi,
        provider: runtimeProviderId,
        baseUrl: dbRecord?.baseUrl ?? builtin?.defaultBaseUrl ?? 'https://api.x.ai/v1',
        reasoning: false,
        input: visionCapable ? ['text', 'image'] : ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: fallbackModelInfo?.contextWindow ?? disabledCatalogModel?.contextWindow ?? 128_000,
        maxTokens: disabledCatalogModel?.maxTokens ?? 8192,
      }
      return {
        ok: false,
        providerId,
        providerLabel: disabledLabel,
        modelId,
        runtimeApi: disabledRuntimeApi,
        baseUrl: dbRecord?.baseUrl ?? '',
        apiKey: null,
        authSource: 'unconfigured',
        piModel,
        supportedEfforts: fallbackModelInfo?.supportedEfforts ?? [],
        contextWindow: fallbackModelInfo?.contextWindow ?? 128_000,
        visionCapable,
        serviceTiers: builtin?.serviceTiers,
        verified: false,
        error: `Provider "${disabledLabel}" (${providerId}) is disabled under Admin › AI Providers.`,
      }
    }

    // 1. Registered in-process test/override provider (scoped strictly to this tenant/site)
    const runtimeProvider = runtimeOverrides.get(scopeMemoryKey(scope, providerId))
    if (runtimeProvider) {
      const candidate =
        runtimeProvider.getModels().find((m) => m.id === modelId) ??
        runtimeProvider.getModels()[0]
      if (candidate) {
        return {
          ok: true,
          providerId,
          providerLabel: runtimeProvider.name,
          modelId: candidate.id,
          runtimeApi: (candidate.api as ChatProviderApi) || 'openai-completions',
          baseUrl: candidate.baseUrl,
          apiKey: 'runtime-override',
          authSource: 'runtime-override',
          piModel: candidate,
          supportedEfforts: candidate.reasoning ? ['off', 'low', 'medium', 'high'] : [],
          contextWindow: candidate.contextWindow || 128_000,
          visionCapable: candidate.input.includes('image'),
          verified: Boolean(dbRecord?.verified ?? aliasRecord?.verified ?? true),
        }
      }
    }

    const envBaseUrl = allowEnv ? getEnvBaseUrlForChatProvider(providerId) : null
    const isCustomKeyless =
      Boolean(dbRecord?.isCustom && dbRecord.authMode === 'none') ||
      Boolean(allowEnv && (providerId === 'radiance' || providerId === 'radiance-local') && envBaseUrl && !dbRecord?.encryptedSecret)

    let runtimeApi: ChatProviderApi =
      ((dbRecord?.runtimeApi as ChatProviderApi | undefined) ??
        (providerId === 'openai-codex' ? 'openai-codex-responses' : builtin?.runtimeApi) ??
        'openai-completions')
    let baseUrl =
      dbRecord?.baseUrl ??
      envBaseUrl ??
      (providerId === 'openai-codex' ? 'https://chatgpt.com/backend-api' : builtin?.defaultBaseUrl) ??
      ''

    if (!modelId.trim()) {
      const piModel: Model<Api> = {
        id: '',
        name: '',
        api: (dbRecord?.runtimeApi as ChatProviderApi | undefined) ?? builtin?.runtimeApi ?? 'openai-completions',
        provider: runtimeProviderId,
        baseUrl: dbRecord?.baseUrl ?? builtin?.defaultBaseUrl ?? '',
        reasoning: false,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 8192,
      }
      return {
        ok: false,
        providerId,
        providerLabel: dbRecord?.label ?? builtin?.label ?? providerId,
        modelId: '',
        runtimeApi: piModel.api as ChatProviderApi,
        baseUrl: piModel.baseUrl,
        apiKey: null,
        authSource: 'unconfigured',
        piModel,
        supportedEfforts: [],
        contextWindow: 128_000,
        visionCapable: false,
        verified: false,
        error: `No model is configured for provider "${dbRecord?.label ?? builtin?.label ?? providerId}" (${providerId}).`,
      }
    }

    const label = dbRecord?.label ?? builtin?.label ?? providerId
    const masterKey = getSecretsMasterKey()

    let resolvedKey: string | null = null
    let authSource: ResolvedChatExecution['authSource'] = 'unconfigured'
    let oauthError: string | null = null

    if (dbRecord?.authMode === 'oauth') {
      const decrypted = dbRecord.encryptedSecret
        ? safeDecrypt(dbRecord.encryptedSecret, masterKey, scope)
        : null
      const blob = decrypted ? parseOAuthBlob(decrypted) : null
      if (!blob) {
        oauthError = `OAuth session for "${label}" (${providerId}) is missing or invalid. Sign in again under AI Providers.`
      } else {
        const { blob: fresh, refreshError } = await maybeRefreshOAuthToken(providerId, blob, scope)
        const refreshed =
          fresh.expires > Date.now() && (fresh.expires !== blob.expires || fresh.access !== blob.access)
        const dbExpired =
          !refreshed && Boolean(dbRecord.oauthExpiresAt && dbRecord.oauthExpiresAt.getTime() <= Date.now())
        if (!fresh.access?.trim() || fresh.expires <= Date.now() || dbExpired) {
          oauthError = refreshError
            ? `OAuth token refresh failed for "${label}" (${providerId}): ${refreshError}. Sign in again under AI Providers.`
            : `OAuth session for "${label}" (${providerId}) has expired. Sign in again under AI Providers.`
        } else {
          resolvedKey = fresh.access
          authSource = 'db-oauth'
          if (providerId === 'openai' || providerId === 'openai-codex') {
            runtimeApi = 'openai-codex-responses'
            baseUrl = 'https://chatgpt.com/backend-api'
          } else if (providerId === 'google-ai-ultra') {
            runtimeApi = 'google-interactions'
            baseUrl = normalizeGoogleBaseUrl(dbRecord.baseUrl || builtin?.defaultBaseUrl)
          }
        }
      }
    } else if (dbRecord?.encryptedSecret) {
      const decrypted = safeDecrypt(dbRecord.encryptedSecret, masterKey, scope)
      if (decrypted) {
        resolvedKey = decrypted
        authSource = 'db-api-key'
      }
    }

    const cleanCustomHeaders = dbRecord?.configJson?.customHeaders
      ? sanitizeCustomHeaders(dbRecord.configJson.customHeaders)
      : undefined
    const hasCustomHeaders =
      dbRecord?.authMode === 'custom-header' && hasValidCustomHeaders(cleanCustomHeaders)

    if (!resolvedKey && dbRecord?.authMode !== 'oauth') {
      const envKey = allowEnv ? getEnvApiKeyForChatProvider(providerId) : null
      if (envKey) {
        resolvedKey = envKey
        authSource = 'env'
      } else if (isCustomKeyless || dbRecord?.authMode === 'none' || hasCustomHeaders) {
        resolvedKey = 'local-no-key'
        authSource = 'keyless'
      }
    }

    const fallbackModelInfo = builtin?.fallbackModels.find((m) => m.id === modelId)
    // Enrich live-discovered model IDs with pi-ai's wire-protocol metadata (context window, maxTokens,
    // image modality, thinkingLevelMap, and provider-specific compat flags like DeepSeek's
    // `thinkingFormat: "deepseek"` + `requiresReasoningContentOnAssistantMessages: true`).
    const catalogModel = findPiCatalogModel(providerId, modelId, runtimeApi)

    const reasoningPattern = builtin?.reasoningModelPattern ? new RegExp(builtin.reasoningModelPattern, 'i') : null
    const isReasoning =
      fallbackModelInfo?.reasoning ??
      catalogModel?.reasoning ??
      dbRecord?.configJson?.reasoning ??
      Boolean(reasoningPattern?.test(modelId))
    const visionCapable =
      fallbackModelInfo?.vision ??
      (catalogModel ? catalogModel.input.includes('image') : undefined) ??
      dbRecord?.configJson?.visionCapable ??
      builtin?.visionCapable ??
      false
    const isDeepSeek = providerId === 'deepseek' || /(?:^|\/)deepseek[-_]/i.test(modelId)
    const contextWindow =
      fallbackModelInfo?.contextWindow ??
      catalogModel?.contextWindow ??
      (providerId.startsWith('google') ? 1_048_576 : isDeepSeek ? 1_000_000 : 128_000)
    const supportedEfforts: readonly AgentEffort[] =
      fallbackModelInfo?.supportedEfforts ??
      (isReasoning ? supportedEffortsFromPiModel(catalogModel, true) : [])
    const serviceTiers = supportedServiceTiersForProvider(providerId, runtimeApi)

    if (baseUrl.trim() && (runtimeApi === 'google-interactions' || runtimeApi === 'google-generative-ai')) {
      baseUrl = normalizeGoogleBaseUrl(baseUrl)
    }

    const piModel: Model<Api> = catalogModel
      ? {
          ...catalogModel,
          id: modelId,
          api: runtimeApi,
          provider: runtimeProviderId,
          baseUrl:
            runtimeApi === 'google-interactions' || runtimeApi === 'google-generative-ai'
              ? normalizeGoogleBaseUrl(baseUrl || catalogModel.baseUrl)
              : baseUrl || catalogModel.baseUrl,
          reasoning: isReasoning,
          input: visionCapable ? ['text', 'image'] : ['text'],
          contextWindow,
        }
      : {
          id: modelId,
          name: fallbackModelInfo?.label ?? modelId,
          api: runtimeApi,
          provider: runtimeProviderId,
          baseUrl:
            runtimeApi === 'google-interactions' || runtimeApi === 'google-generative-ai'
              ? normalizeGoogleBaseUrl(baseUrl)
              : baseUrl || 'https://api.x.ai/v1',
          reasoning: isReasoning,
          input: visionCapable ? ['text', 'image'] : ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow,
          maxTokens: providerId.startsWith('google') ? 65_536 : isDeepSeek ? 384_000 : 8192,
          ...(isDeepSeek && runtimeApi === 'openai-completions'
            ? {
                compat: {
                  supportsStore: false,
                  maxTokensField: 'max_tokens' as const,
                  requiresReasoningContentOnAssistantMessages: true,
                  thinkingFormat: 'deepseek' as const,
                  supportsStrictMode: true,
                  supportsMidConvoSystemMessages: true,
                },
              }
            : {}),
        }

    const effectiveServiceTiers = serviceTiers.length > 0 ? serviceTiers : undefined
    if (!isValidProviderUrl(baseUrl, false)) {
      return {
        ok: false,
        providerId,
        providerLabel: label,
        modelId,
        runtimeApi,
        baseUrl: baseUrl || '',
        apiKey: null,
        authSource: 'unconfigured',
        piModel,
        supportedEfforts,
        contextWindow,
        visionCapable,
        serviceTiers: effectiveServiceTiers,
        verified: false,
        error: `Provider "${providerId}" has an invalid or missing baseUrl configured. Add a valid HTTP(S) URL under Admin › AI Providers.`,
      }
    }

    if (oauthError) {
      return {
        ok: false,
        providerId,
        providerLabel: label,
        modelId,
        runtimeApi,
        baseUrl,
        apiKey: null,
        authSource: 'unconfigured',
        piModel,
        supportedEfforts,
        contextWindow,
        visionCapable,
        serviceTiers: effectiveServiceTiers,
        verified: false,
        error: oauthError,
      }
    }

    if (!resolvedKey) {
      return {
        ok: false,
        providerId,
        providerLabel: label,
        modelId,
        runtimeApi,
        baseUrl,
        apiKey: null,
        authSource: 'unconfigured',
        piModel,
        supportedEfforts,
        contextWindow,
        visionCapable,
        serviceTiers: effectiveServiceTiers,
        verified: false,
        error: `Provider "${label}" (${providerId}) is not configured yet. Add an API key or sign in with OAuth under Admin › AI Providers, or switch this session to a configured provider (such as a local Radiance endpoint).`,
      }
    }

    const customHeaders: ProviderHeaders | undefined =
      cleanCustomHeaders && Object.keys(cleanCustomHeaders).length > 0 ? cleanCustomHeaders : undefined
    const effectiveKey = resolvedKey
    // Google Interactions (AI Ultra plan) authenticates with the OAuth access token as a plain Bearer
    // header (no DPoP on model calls); every other API receives it as the provider apiKey.
    const authHeaders: ProviderHeaders | undefined =
      runtimeApi === 'google-interactions'
        ? { ...(customHeaders ?? {}), Authorization: `Bearer ${effectiveKey}` }
        : customHeaders
    const providerInstance = createProvider({
      id: runtimeProviderId,
      name: label,
      baseUrl,
      headers: customHeaders,
      auth: {
        apiKey: {
          name: `${label} Credentials`,
          async resolve() {
            return {
              auth: {
                apiKey: effectiveKey,
                baseUrl,
                ...(authHeaders ? { headers: authHeaders } : {}),
              },
              source: authSource,
            }
          },
        },
      },
      models: [piModel],
      api: selectLazyApi(runtimeApi),
    })

    // Wire both @flue/runtime and pi-ai Models collection under scoped runtimeProviderId safely
    syncRuntimeProviderRegistration(providerInstance)

    return {
      ok: true,
      providerId,
      providerLabel: label,
      modelId,
      runtimeApi,
      baseUrl,
      apiKey: effectiveKey,
      authSource,
      piModel,
      supportedEfforts,
      contextWindow,
      visionCapable,
      serviceTiers: effectiveServiceTiers,
      verified: Boolean(dbRecord?.verified),
    }
  }

  async function hasReadyChatProvider(rawScope: SecretScope = 'site'): Promise<boolean> {
    const scope = parseProviderScope(rawScope)
    const allowEnv = scope === 'site'
    const allChatRows = await listProviderRecords('chat', scope)
    const byId = new Map(allChatRows.map((r) => [r.id, r]))
    const masterKey = getSecretsMasterKey()

    const scopePrefix = `${scope}:`
    for (const [key] of runtimeOverrides) {
      if (!key.startsWith(scopePrefix)) continue
      const id = key.slice(scopePrefix.length)
      if (isResearchProviderId(id)) continue
      const rec = byId.get(id)
      const alias = id === 'openai-codex' ? byId.get('openai') : undefined
      if (rec?.enabled === false || alias?.enabled === false) continue
      return true
    }

    for (const row of allChatRows) {
      if (isResearchProviderId(row.id) || !row.enabled) continue
      const builtin = BUILTIN_CHAT_PROVIDERS.find(
        (b) => b.id === (row.id === 'openai-codex' ? 'openai' : row.id),
      )
      const baseUrl =
        row.baseUrl ??
        (allowEnv ? getEnvBaseUrlForChatProvider(row.id) : null) ??
        builtin?.defaultBaseUrl ??
        ''
      if (!isValidProviderUrl(baseUrl, false)) continue

      const secret = safeDecrypt(row.encryptedSecret, masterKey, scope)
      const envKey = allowEnv ? getEnvApiKeyForChatProvider(row.id) : null

      if (row.authMode === 'oauth') {
        const blob = secret ? parseOAuthBlob(secret) : null
        const oauthExpiredAt = row.oauthExpiresAt ? row.oauthExpiresAt.getTime() <= Date.now() : false
        const blobExpired = blob ? blob.expires <= Date.now() : false
        const oauthExpired = oauthExpiredAt || blobExpired
        const hasRefresh = Boolean(blob?.refresh?.trim())
        const oauthUsable = Boolean(secret && blob) && (!oauthExpired || hasRefresh)
        if (oauthUsable) {
          return true
        }
        continue
      }

      if (row.authMode === 'none' || builtin?.apiKey === 'optional') {
        return true
      }

      if (row.authMode === 'custom-header') {
        const hasCustomHeaders = hasValidCustomHeaders(row.configJson?.customHeaders)
        if (secret || envKey || hasCustomHeaders) return true
        continue
      }

      if (secret || envKey) {
        return true
      }
    }

    if (allowEnv) {
      for (const builtin of BUILTIN_CHAT_PROVIDERS) {
        if (byId.has(builtin.id)) continue
        if (getEnvApiKeyForChatProvider(builtin.id)) return true
      }

      if (!byId.has('radiance-local') && isValidProviderUrl(process.env.RADIANCE_BASE_URL, false)) {
        return true
      }
    }

    return false
  }

  async function resolveDecisionProvider(
    preferredProviderId?: string | null,
    preferredModelId?: string | null,
    rawScope: SecretScope = 'site',
  ): Promise<ResolvedDecisionExecution> {
    const scope = parseProviderScope(rawScope)
    const allowEnv = scope === 'site'
    const allDbRows = await listProviderRecords('decision', scope)
    const disabledIds = new Set(allDbRows.filter((r) => !r.enabled).map((r) => r.id))

    if (preferredProviderId && disabledIds.has(preferredProviderId)) {
      return {
        ok: false,
        providerId: preferredProviderId,
        api: preferredProviderId === 'openai-decisions' ? 'openai-decisions' : 'systemone',
        baseUrl: '',
        apiKey: null,
        model: preferredModelId ?? 'jev-1.14.0',
        verified: false,
        error: `Decision provider "${preferredProviderId}" is disabled under Admin › AI Providers.`,
      }
    }

    const dbRows = allDbRows.filter((r) => r.enabled)
    const masterKey = getSecretsMasterKey()

    const candidates = preferredProviderId
      ? dbRows.filter((r) => r.id === preferredProviderId)
      : dbRows

    for (const row of candidates) {
      const secret = safeDecrypt(row.encryptedSecret, masterKey, scope)
      const envSecret = allowEnv
        ? row.id === 'typesafe-jev'
          ? process.env.TYPESAFE_API_KEY?.trim() || process.env.SYSTEMONE_API_KEY?.trim() || null
          : row.id === 'openai-decisions'
            ? process.env.OPENAI_API_KEY?.trim() || null
            : null
        : null
      const effectiveSecret = secret || envSecret
      const cleanCustomHeaders = row.configJson?.customHeaders
        ? sanitizeCustomHeaders(row.configJson.customHeaders)
        : undefined
      const hasCustomHeaders =
        row.authMode === 'custom-header' && hasValidCustomHeaders(cleanCustomHeaders)
      const builtin = BUILTIN_DECISION_PROVIDERS.find((b) => b.id === row.id)
      const needsKey =
        (builtin?.apiKey ?? 'optional') === 'required' &&
        row.authMode !== 'none' &&
        !hasCustomHeaders
      if (needsKey && !effectiveSecret) continue
      const api: DecisionProviderApi = row.runtimeApi === 'openai-decisions' ? 'openai-decisions' : 'systemone'
      const model =
        preferredModelId ||
        row.configJson?.defaultModel ||
        row.configJson?.modelIds?.[0] ||
        builtin?.fallbackModelIds[0] ||
        (api === 'systemone' ? 'jev-1.14.0' : 'gpt-5-decisions')
      const baseUrl =
        row.baseUrl ||
        (allowEnv && row.id === 'typesafe-jev' ? process.env.TYPESAFE_BASE_URL?.trim() : undefined) ||
        builtin?.defaultBaseUrl ||
        'https://api.typesafe.ai/v1'
      return {
        ok: true,
        providerId: row.id,
        api,
        baseUrl,
        apiKey: effectiveSecret,
        ...(cleanCustomHeaders && Object.keys(cleanCustomHeaders).length > 0
          ? { customHeaders: cleanCustomHeaders }
          : {}),
        model,
        verified: Boolean(row.verified),
      }
    }

    // Env fallbacks (site scope only, never bypass disabled DB rows or explicit mismatch)
    if (allowEnv) {
      if (
        (!preferredProviderId || preferredProviderId === 'typesafe-jev') &&
        !disabledIds.has('typesafe-jev') &&
        (process.env.TYPESAFE_BASE_URL?.trim() || process.env.TYPESAFE_API_KEY?.trim())
      ) {
        return {
          ok: true,
          providerId: 'typesafe-jev',
          api: 'systemone',
          baseUrl: process.env.TYPESAFE_BASE_URL?.trim() || 'https://api.typesafe.ai/v1',
          apiKey: process.env.TYPESAFE_API_KEY?.trim() || null,
          model: preferredModelId || 'jev-1.14.0',
          verified: false,
        }
      }

      if (
        preferredProviderId === 'openai-decisions' &&
        !disabledIds.has('openai-decisions') &&
        process.env.OPENAI_API_KEY?.trim()
      ) {
        return {
          ok: true,
          providerId: 'openai-decisions',
          api: 'openai-decisions',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: process.env.OPENAI_API_KEY.trim(),
          model: preferredModelId || 'gpt-5-decisions',
          verified: false,
        }
      }
    }

    return {
      ok: false,
      providerId: preferredProviderId ?? 'typesafe-jev',
      api: preferredProviderId === 'openai-decisions' ? 'openai-decisions' : 'systemone',
      baseUrl: '',
      apiKey: null,
      model: preferredModelId ?? 'jev-1.14.0',
      verified: false,
      error: preferredProviderId
        ? `Decision provider "${preferredProviderId}" is not configured.`
        : 'No Decision / System-1 provider configured under Admin › AI Providers.',
    }
  }

  function getEnvKeyForSttId(id: string): string | null {
    switch (id) {
      case 'openai-whisper':
        return process.env.OPENAI_API_KEY?.trim() || null
      case 'groq-whisper':
        return process.env.GROQ_API_KEY?.trim() || null
      case 'elevenlabs-scribe':
        return process.env.ELEVENLABS_API_KEY?.trim() || null
      case 'deepgram':
        return process.env.DEEPGRAM_API_KEY?.trim() || null
      case 'local-whisper':
        return process.env.RADIANCE_API_KEY?.trim() || null
      default:
        return null
    }
  }

  async function resolveSttProvider(
    preferredProviderId?: string | null,
    opts?: { requireVerified?: boolean; scope?: SecretScope },
  ): Promise<ResolvedSttExecution> {
    const scope = parseProviderScope(opts?.scope)
    const allowEnv = scope === 'site'
    const allDbRows = await listProviderRecords('stt', scope)
    const disabledIds = new Set(allDbRows.filter((r) => !r.enabled).map((r) => r.id))

    if (preferredProviderId && disabledIds.has(preferredProviderId)) {
      return {
        ok: false,
        providerId: preferredProviderId,
        api: 'browser-web-speech',
        baseUrl: '',
        apiKey: null,
        model: 'browser-default',
        vocabularyPrompt: DEFAULT_FOOD_VOCABULARY,
        verified: false,
        error: `STT provider "${preferredProviderId}" is disabled under Admin › AI Providers.`,
      }
    }

    const dbRows = allDbRows.filter((r) => r.enabled)
    const masterKey = getSecretsMasterKey()

    const candidates = preferredProviderId
      ? dbRows.filter((r) => r.id === preferredProviderId)
      : dbRows

    for (const row of candidates) {
      if (row.runtimeApi === 'browser-web-speech') continue
      if (opts?.requireVerified && !row.verified) continue
      const builtin = BUILTIN_STT_PROVIDERS.find((b) => b.id === row.id)
      const secret =
        safeDecrypt(row.encryptedSecret, masterKey, scope) ||
        (allowEnv ? getEnvKeyForSttId(row.id) : null)
      const cleanCustomHeaders = row.configJson?.customHeaders
        ? sanitizeCustomHeaders(row.configJson.customHeaders)
        : undefined
      const hasCustomHeaders =
        row.authMode === 'custom-header' && hasValidCustomHeaders(cleanCustomHeaders)
      const keyRequired =
        (builtin?.apiKey ?? 'required') === 'required' &&
        row.authMode !== 'none' &&
        !hasCustomHeaders
      if (keyRequired && !secret) continue
      const baseUrl =
        row.baseUrl ||
        (allowEnv && row.id === 'local-whisper' ? process.env.LOCAL_STT_BASE_URL?.trim() : undefined) ||
        builtin?.defaultBaseUrl ||
        ''
      if (!isValidProviderUrl(baseUrl, false)) continue
      return {
        ok: true,
        providerId: row.id,
        api: row.runtimeApi as SttProviderApi,
        baseUrl,
        apiKey: secret,
        ...(cleanCustomHeaders && Object.keys(cleanCustomHeaders).length > 0
          ? { customHeaders: cleanCustomHeaders }
          : {}),
        model: row.configJson?.defaultModel || row.configJson?.modelIds?.[0] || builtin?.fallbackModelIds[0] || 'whisper-1',
        vocabularyPrompt: row.configJson?.vocabularyPrompt || DEFAULT_FOOD_VOCABULARY,
        verified: Boolean(row.verified),
      }
    }

    if (allowEnv && !opts?.requireVerified) {
      // Env fallbacks (site scope only, never bypass disabled DB rows)
      if (
        !disabledIds.has('openai-whisper') &&
        process.env.OPENAI_API_KEY?.trim() &&
        (!preferredProviderId || preferredProviderId === 'openai-whisper')
      ) {
        return {
          ok: true,
          providerId: 'openai-whisper',
          api: 'openai-whisper',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: process.env.OPENAI_API_KEY.trim(),
          model: 'gpt-4o-mini-transcribe',
          vocabularyPrompt: DEFAULT_FOOD_VOCABULARY,
          verified: false,
        }
      }
      if (
        !disabledIds.has('groq-whisper') &&
        process.env.GROQ_API_KEY?.trim() &&
        (!preferredProviderId || preferredProviderId === 'groq-whisper')
      ) {
        return {
          ok: true,
          providerId: 'groq-whisper',
          api: 'groq-whisper',
          baseUrl: 'https://api.groq.com/openai/v1',
          apiKey: process.env.GROQ_API_KEY.trim(),
          model: 'whisper-large-v3-turbo',
          vocabularyPrompt: DEFAULT_FOOD_VOCABULARY,
          verified: false,
        }
      }
      if (
        !disabledIds.has('elevenlabs-scribe') &&
        process.env.ELEVENLABS_API_KEY?.trim() &&
        (!preferredProviderId || preferredProviderId === 'elevenlabs-scribe')
      ) {
        return {
          ok: true,
          providerId: 'elevenlabs-scribe',
          api: 'elevenlabs-scribe',
          baseUrl: 'https://api.elevenlabs.io/v1',
          apiKey: process.env.ELEVENLABS_API_KEY.trim(),
          model: 'scribe_v2',
          vocabularyPrompt: DEFAULT_FOOD_VOCABULARY,
          verified: false,
        }
      }
      if (
        !disabledIds.has('deepgram') &&
        process.env.DEEPGRAM_API_KEY?.trim() &&
        (!preferredProviderId || preferredProviderId === 'deepgram')
      ) {
        return {
          ok: true,
          providerId: 'deepgram',
          api: 'deepgram',
          baseUrl: 'https://api.deepgram.com/v1',
          apiKey: process.env.DEEPGRAM_API_KEY.trim(),
          model: 'nova-3',
          vocabularyPrompt: DEFAULT_FOOD_VOCABULARY,
          verified: false,
        }
      }
      if (
        !disabledIds.has('local-whisper') &&
        process.env.LOCAL_STT_BASE_URL?.trim() &&
        (!preferredProviderId || preferredProviderId === 'local-whisper')
      ) {
        return {
          ok: true,
          providerId: 'local-whisper',
          api: 'openai-whisper',
          baseUrl: process.env.LOCAL_STT_BASE_URL.trim(),
          apiKey: process.env.RADIANCE_API_KEY?.trim() || null,
          model: 'whisper-1',
          vocabularyPrompt: DEFAULT_FOOD_VOCABULARY,
          verified: false,
        }
      }
    }

    return {
      ok: false,
      providerId: preferredProviderId ?? 'browser-speech',
      api: 'browser-web-speech',
      baseUrl: '',
      apiKey: null,
      model: 'browser-default',
      vocabularyPrompt: DEFAULT_FOOD_VOCABULARY,
      verified: false,
      error: preferredProviderId
        ? `STT provider "${preferredProviderId}" is not enabled, configured, and verified.`
        : opts?.requireVerified
          ? 'No verified server Speech-to-Text provider is enabled and tested.'
          : 'No server Speech-to-Text provider is configured. Using Browser Web Speech fallback.',
    }
  }

  function getEnvKeyForVoiceId(id: string): string | null {
    switch (id) {
      case 'xai-realtime':
        return process.env.XAI_API_KEY?.trim() || null
      case 'openai-realtime':
      case 'openai-tts':
        return process.env.OPENAI_API_KEY?.trim() || null
      case 'elevenlabs-tts':
        return process.env.ELEVENLABS_API_KEY?.trim() || null
      case 'local-tts':
        return process.env.RADIANCE_API_KEY?.trim() || null
      default:
        return null
    }
  }

  async function resolveVoiceProvider(
    mode: 'realtime' | 'tts',
    preferredProviderId?: string | null,
    opts?: { requireVerified?: boolean; scope?: SecretScope },
  ): Promise<ResolvedVoiceExecution> {
    const scope = parseProviderScope(opts?.scope)
    const allowEnv = scope === 'site'
    const allDbRows = await listProviderRecords('voice', scope)
    const disabledIds = new Set(allDbRows.filter((r) => !r.enabled).map((r) => r.id))

    if (preferredProviderId && disabledIds.has(preferredProviderId)) {
      return {
        ok: false,
        providerId: preferredProviderId,
        label: preferredProviderId,
        api: mode === 'realtime' ? 'xai-realtime' : 'openai-tts',
        mode,
        baseUrl: '',
        apiKey: null,
        model: '',
        voice: '',
        verified: false,
        error: `Voice provider "${preferredProviderId}" is disabled under Admin › AI Providers.`,
      }
    }

    const dbRows = allDbRows.filter((r) => r.enabled)
    const masterKey = getSecretsMasterKey()

    const matchingMode = dbRows.filter((row) => {
      const isRealtime = row.runtimeApi === 'xai-realtime' || row.runtimeApi === 'openai-realtime'
      return mode === 'realtime' ? isRealtime : !isRealtime
    })
    const candidates = preferredProviderId
      ? matchingMode.filter((r) => r.id === preferredProviderId)
      : matchingMode

    for (const row of candidates) {
      if (opts?.requireVerified && !row.verified) continue
      const builtin = BUILTIN_VOICE_PROVIDERS.find((b) => b.id === row.id)
      const secret =
        safeDecrypt(row.encryptedSecret, masterKey, scope) ||
        (allowEnv ? getEnvKeyForVoiceId(row.id) : null)
      const cleanCustomHeaders = row.configJson?.customHeaders
        ? sanitizeCustomHeaders(row.configJson.customHeaders)
        : undefined
      const hasCustomHeaders =
        row.authMode === 'custom-header' && hasValidCustomHeaders(cleanCustomHeaders)
      const keyRequired =
        (builtin?.apiKey ?? 'required') === 'required' &&
        row.authMode !== 'none' &&
        !hasCustomHeaders
      if (keyRequired && !secret) continue
      const baseUrl =
        row.baseUrl ||
        (allowEnv && row.id === 'local-tts' ? process.env.LOCAL_TTS_BASE_URL?.trim() : undefined) ||
        builtin?.defaultBaseUrl ||
        ''
      if (!isValidProviderUrl(baseUrl, mode === 'realtime')) continue
      return {
        ok: true,
        providerId: row.id,
        label: row.label || builtin?.label || row.id,
        api: row.runtimeApi as VoiceProviderApi,
        mode,
        baseUrl,
        apiKey: secret,
        ...(cleanCustomHeaders && Object.keys(cleanCustomHeaders).length > 0
          ? { customHeaders: cleanCustomHeaders }
          : {}),
        model: row.configJson?.defaultModel || row.configJson?.modelIds?.[0] || builtin?.fallbackModelIds[0] || '',
        voice: row.configJson?.defaultVoice || builtin?.fallbackVoices[0] || 'ara',
        verified: Boolean(row.verified),
      }
    }

    if (mode === 'realtime') {
      if (allowEnv && !opts?.requireVerified) {
        const xaiKey = process.env.XAI_API_KEY?.trim() || null
        if (
          !disabledIds.has('xai-realtime') &&
          xaiKey &&
          (!preferredProviderId || preferredProviderId === 'xai-realtime')
        ) {
          return {
            ok: true,
            providerId: 'xai-realtime',
            label: 'xAI Grok Voice (Realtime)',
            api: 'xai-realtime',
            mode: 'realtime',
            baseUrl: 'wss://api.x.ai/v1/realtime',
            apiKey: xaiKey,
            model: 'grok-voice-realtime',
            voice: 'ara',
            verified: false,
          }
        }
        const openAiKey = process.env.OPENAI_API_KEY?.trim() || null
        if (
          !disabledIds.has('openai-realtime') &&
          openAiKey &&
          (!preferredProviderId || preferredProviderId === 'openai-realtime')
        ) {
          return {
            ok: true,
            providerId: 'openai-realtime',
            label: 'OpenAI Realtime Voice',
            api: 'openai-realtime',
            mode: 'realtime',
            baseUrl: 'wss://api.openai.com/v1/realtime',
            apiKey: openAiKey,
            model: 'gpt-realtime',
            voice: 'coral',
            verified: false,
          }
        }
      }
      return {
        ok: false,
        providerId: preferredProviderId ?? 'xai-realtime',
        label: preferredProviderId ?? 'xAI Grok Voice (Realtime)',
        api: 'xai-realtime',
        mode: 'realtime',
        baseUrl: 'wss://api.x.ai/v1/realtime',
        apiKey: null,
        model: 'grok-voice-realtime',
        voice: 'ara',
        verified: false,
        error: preferredProviderId
          ? `Realtime Voice provider "${preferredProviderId}" is not enabled, configured, and verified.`
          : opts?.requireVerified
            ? 'No verified Realtime Voice provider is enabled and tested under Admin › AI Providers.'
            : 'No Realtime Voice API key configured (configure xAI or OpenAI under Admin › AI Providers).',
      }
    }

    // TTS env fallbacks (site scope only, never bypass disabled DB rows)
    if (allowEnv && !opts?.requireVerified) {
      if (
        !disabledIds.has('elevenlabs-tts') &&
        process.env.ELEVENLABS_API_KEY?.trim() &&
        (!preferredProviderId || preferredProviderId === 'elevenlabs-tts')
      ) {
        return {
          ok: true,
          providerId: 'elevenlabs-tts',
          label: 'ElevenLabs TTS (Modular Voice Mode)',
          api: 'elevenlabs-tts',
          mode: 'tts',
          baseUrl: 'https://api.elevenlabs.io/v1',
          apiKey: process.env.ELEVENLABS_API_KEY.trim(),
          model: 'eleven_flash_v2_5',
          voice: 'Rachel',
          verified: false,
        }
      }
      if (
        !disabledIds.has('openai-tts') &&
        process.env.OPENAI_API_KEY?.trim() &&
        (!preferredProviderId || preferredProviderId === 'openai-tts')
      ) {
        return {
          ok: true,
          providerId: 'openai-tts',
          label: 'OpenAI TTS (Modular Voice Mode)',
          api: 'openai-tts',
          mode: 'tts',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: process.env.OPENAI_API_KEY.trim(),
          model: 'gpt-4o-mini-tts',
          voice: 'coral',
          verified: false,
        }
      }
      if (
        !disabledIds.has('local-tts') &&
        process.env.LOCAL_TTS_BASE_URL?.trim() &&
        (!preferredProviderId || preferredProviderId === 'local-tts')
      ) {
        return {
          ok: true,
          providerId: 'local-tts',
          label: 'Local OpenAI-Compat TTS (Kokoro / Piper / Radiance)',
          api: 'openai-tts',
          mode: 'tts',
          baseUrl: process.env.LOCAL_TTS_BASE_URL.trim(),
          apiKey: process.env.RADIANCE_API_KEY?.trim() || null,
          model: 'kokoro',
          voice: 'af_heart',
          verified: false,
        }
      }
    }

    return {
      ok: false,
      providerId: preferredProviderId ?? 'openai-tts',
      label: preferredProviderId ?? 'OpenAI TTS (Modular Voice Mode)',
      api: 'openai-tts',
      mode: 'tts',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: null,
      model: 'gpt-4o-mini-tts',
      voice: 'coral',
      verified: false,
      error: preferredProviderId
        ? `TTS voice provider "${preferredProviderId}" is not enabled, configured, and verified.`
        : opts?.requireVerified
          ? 'No verified TTS voice provider is enabled and tested under Admin › AI Providers.'
          : 'No TTS voice provider configured under Admin › AI Providers.',
    }
  }

  async function resolveKagiApiKey(): Promise<string | null> {
    const dbKagi = await getProviderRecord('kagi', 'site')
    if (dbKagi?.enabled === false) return null
    if (dbKagi?.encryptedSecret) {
      const dec = safeDecrypt(dbKagi.encryptedSecret, getSecretsMasterKey(), 'site')
      if (dec) return dec
    }
    return process.env.KAGI_API_KEY?.trim() || null
  }

  async function resolveSearxngUrl(): Promise<string> {
    const dbSearx = await getProviderRecord('searxng', 'site')
    if (dbSearx && dbSearx.enabled !== false && dbSearx.baseUrl?.trim()) {
      return dbSearx.baseUrl.trim()
    }
    return process.env.SEARXNG_URL?.trim() || 'http://localhost:8085'
  }

  return {
    models,
    registerRuntimeProvider,
    listAgents,
    getAgentConfig,
    updateAgentConfig,
    getProviderRecord,
    listProviderRecords,
    saveProviderRecord,
    saveOAuthCredential,
    clearOAuthCredential,
    refreshOAuthToken,
    resolveOAuthClient,
    resolveOAuthImpl,
    discoverOAuthModels,
    resolveChatExecution,
    hasReadyChatProvider,
    resolveDecisionProvider,
    resolveSttProvider,
    resolveVoiceProvider,
    resolveKagiApiKey,
    resolveSearxngUrl,
  }
}
