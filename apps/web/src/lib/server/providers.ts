import {
  BUILTIN_CHAT_PROVIDERS,
  BUILTIN_DECISION_PROVIDERS,
  BUILTIN_STT_PROVIDERS,
  BUILTIN_VOICE_PROVIDERS,
  chatProviderAuthModes,
  hasValidCustomHeaders,
  inferVoiceProviderMode,
  isOAuthOnlyChatProvider,
  isResearchProviderId,
  isValidProviderUrl,
  listGoogleModels,
  listOpenAICompatModels,
  probeGoogleConnection,
  readOAuthClientConfig,
  runDecisionQuery,
  stripOAuthClientSecret,
  sanitizeCustomHeaders,
  synthesizeSpeech,
  transcribeAudio,
  type AuthMode,
  type ChatProviderDefinition,
  type DecisionProviderDefinition,
  type ProviderLane,
  type ProviderModelInfo,
  type ProviderSignInSpec,
  type SttProviderApi,
  type SttProviderDefinition,
  type VoiceProviderDefinition,
} from '@meal-plan/ai'
import {
  decryptSecret,
  encryptSecret,
  maskSecret,
  normalizeSecretScope,
  type SecretScope,
} from '@meal-plan/ai/secrets'
import {
  enrichModelInfo,
  listPiCatalogModelIds,
  supportedServiceTiersForProvider,
} from '@meal-plan/ai/metadata'
import { kagiSearch, searxngSearch } from '@meal-plan/crawler'
import { aiProviders, householdAiProviders } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { getDb } from './db'
import { getSecretsMasterKey } from './env'

export { isValidProviderUrl, type SecretScope }

export function householdScope(householdId: string): SecretScope {
  const trimmed = householdId.trim()
  if (!trimmed) {
    throw new Error('householdId is required for household scope')
  }
  return normalizeSecretScope(`household:${trimmed}`)
}

export type BuiltinProviderDef =
  | ChatProviderDefinition
  | DecisionProviderDefinition
  | SttProviderDefinition
  | VoiceProviderDefinition

export type DbProviderRow = typeof aiProviders.$inferSelect
export type DbProviderInsert = typeof aiProviders.$inferInsert

export interface ProviderDbAdapter {
  listRows(): Promise<DbProviderRow[]>
  getRow(id: string): Promise<DbProviderRow | undefined>
  upsertRow(values: DbProviderInsert): Promise<DbProviderRow>
  deleteRow(id: string): Promise<boolean>
}

export function createDrizzleProviderDbAdapter(): ProviderDbAdapter {
  return {
    async listRows() {
      return await getDb().select().from(aiProviders)
    },
    async getRow(id: string) {
      const [found] = await getDb().select().from(aiProviders).where(eq(aiProviders.id, id)).limit(1)
      return found
    },
    async upsertRow(values: DbProviderInsert) {
      const [saved] = await getDb()
        .insert(aiProviders)
        .values(values)
        .onConflictDoUpdate({
          target: aiProviders.id,
          set: {
            lane: values.lane,
            label: values.label,
            runtimeApi: values.runtimeApi,
            baseUrl: values.baseUrl,
            authMode: values.authMode,
            encryptedSecret: values.encryptedSecret,
            secretMask: values.secretMask,
            oauthAccountEmail: values.oauthAccountEmail,
            oauthExpiresAt: values.oauthExpiresAt,
            isCustom: values.isCustom,
            enabled: values.enabled,
            verified: values.verified,
            lastTestedAt: values.lastTestedAt,
            lastTestLatencyMs: values.lastTestLatencyMs,
            lastTestMessage: values.lastTestMessage,
            lastTestError: values.lastTestError,
            configJson: values.configJson,
            updatedAt: values.updatedAt,
          },
        })
        .returning()
      return saved!
    },
    async deleteRow(id: string) {
      const deleted = await getDb()
        .delete(aiProviders)
        .where(eq(aiProviders.id, id))
        .returning({ id: aiProviders.id })
      return deleted.length > 0
    },
  }
}

export const createDrizzleSiteProviderDbAdapter = createDrizzleProviderDbAdapter

function mapHouseholdRowToProviderRow(
  row: typeof householdAiProviders.$inferSelect,
): DbProviderRow {
  return {
    id: row.providerId,
    lane: row.lane,
    label: row.label,
    runtimeApi: row.runtimeApi,
    baseUrl: row.baseUrl,
    authMode: row.authMode,
    encryptedSecret: row.encryptedSecret,
    secretMask: row.secretMask,
    oauthAccountEmail: row.oauthAccountEmail,
    oauthExpiresAt: row.oauthExpiresAt,
    isCustom: row.isCustom,
    enabled: row.enabled,
    verified: row.verified,
    lastTestedAt: row.lastTestedAt,
    lastTestLatencyMs: row.lastTestLatencyMs,
    lastTestMessage: row.lastTestMessage,
    lastTestError: row.lastTestError,
    configJson: row.configJson,
    updatedAt: row.updatedAt,
  }
}

export function createDrizzleHouseholdProviderDbAdapter(householdId: string): ProviderDbAdapter {
  const cleanHouseholdId = householdId.trim()
  if (!cleanHouseholdId) {
    throw new Error('householdId is required for household provider DB adapter')
  }
  return {
    async listRows() {
      const rows = await getDb()
        .select()
        .from(householdAiProviders)
        .where(eq(householdAiProviders.householdId, cleanHouseholdId))
      return rows.map(mapHouseholdRowToProviderRow)
    },
    async getRow(id: string) {
      const [found] = await getDb()
        .select()
        .from(householdAiProviders)
        .where(
          and(
            eq(householdAiProviders.householdId, cleanHouseholdId),
            eq(householdAiProviders.providerId, id),
          ),
        )
        .limit(1)
      return found ? mapHouseholdRowToProviderRow(found) : undefined
    },
    async upsertRow(values: DbProviderInsert) {
      const [saved] = await getDb()
        .insert(householdAiProviders)
        .values({
          householdId: cleanHouseholdId,
          providerId: values.id,
          lane: values.lane,
          label: values.label,
          runtimeApi: values.runtimeApi,
          baseUrl: values.baseUrl,
          authMode: values.authMode,
          encryptedSecret: values.encryptedSecret,
          secretMask: values.secretMask,
          oauthAccountEmail: values.oauthAccountEmail,
          oauthExpiresAt: values.oauthExpiresAt,
          isCustom: values.isCustom,
          enabled: values.enabled,
          verified: values.verified,
          lastTestedAt: values.lastTestedAt,
          lastTestLatencyMs: values.lastTestLatencyMs,
          lastTestMessage: values.lastTestMessage,
          lastTestError: values.lastTestError,
          configJson: values.configJson,
          updatedAt: values.updatedAt,
        })
        .onConflictDoUpdate({
          target: [householdAiProviders.householdId, householdAiProviders.providerId],
          set: {
            lane: values.lane,
            label: values.label,
            runtimeApi: values.runtimeApi,
            baseUrl: values.baseUrl,
            authMode: values.authMode,
            encryptedSecret: values.encryptedSecret,
            secretMask: values.secretMask,
            oauthAccountEmail: values.oauthAccountEmail,
            oauthExpiresAt: values.oauthExpiresAt,
            isCustom: values.isCustom,
            enabled: values.enabled,
            verified: values.verified,
            lastTestedAt: values.lastTestedAt,
            lastTestLatencyMs: values.lastTestLatencyMs,
            lastTestMessage: values.lastTestMessage,
            lastTestError: values.lastTestError,
            configJson: values.configJson,
            updatedAt: values.updatedAt,
          },
        })
        .returning()
      return mapHouseholdRowToProviderRow(saved!)
    },
    async deleteRow(id: string) {
      const deleted = await getDb()
        .delete(householdAiProviders)
        .where(
          and(
            eq(householdAiProviders.householdId, cleanHouseholdId),
            eq(householdAiProviders.providerId, id),
          ),
        )
        .returning({ providerId: householdAiProviders.providerId })
      return deleted.length > 0
    },
  }
}

export function createDrizzleProviderDbAdapterForScope(scope: SecretScope): ProviderDbAdapter {
  const normalized = normalizeSecretScope(scope)
  if (normalized === 'site') {
    return createDrizzleSiteProviderDbAdapter()
  }
  return createDrizzleHouseholdProviderDbAdapter(normalized.slice('household:'.length))
}

export interface SanitizedProvider {
  scope?: 'site' | 'household'
  id: string
  lane: ProviderLane
  label: string
  description: string
  runtimeApi: string
  baseUrl: string
  defaultBaseUrl: string
  authMode: AuthMode
  apiKeyRequirement: 'required' | 'optional'
  isCustom: boolean
  enabled: boolean
  hasSecret: boolean
  secretMask: string | null
  hasEnvKey: boolean
  configured: boolean
  verified: boolean
  lastTestedAt: string | null
  lastTestLatencyMs: number | null
  lastTestMessage: string | null
  lastTestError: string | null
  oauthAccountEmail: string | null
  oauthExpiresAt: string | null
  supportsOAuth: boolean
  signIn: ProviderSignInSpec | null
  /** Auth modes offered for this provider (OAuth-only providers such as Google AI Ultra: ['oauth']). */
  authModes?: AuthMode[]
  /**
   * App OAuth client for PKCE flows (Google AI Ultra). The secret itself is never returned —
   * only whether one is stored, its mask, and whether env vars provide a fallback client.
   */
  oauthClient?: {
    clientId: string | null
    hasClientSecret: boolean
    clientSecretMask: string | null
    envConfigured: boolean
    ready: boolean
  }
  models: ProviderModelInfo[]
  modelIds: string[]
  fallbackVoices?: string[]
  mode?: 'realtime' | 'tts'
  modalities?: ('text' | 'image')[]
  primitives?: ('choice' | 'score' | 'noul' | 'box')[]
  supportsVocabularyPrompt?: boolean
  serviceTiers?: ('standard' | 'flex' | 'priority')[]
  visionCapable?: boolean
  configJson: NonNullable<DbProviderRow['configJson']>
  updatedAt: string | null
}

const ENV_KEY_BY_PROVIDER: Record<string, string[]> = {
  xai: ['XAI_API_KEY'],
  'xai-realtime': ['XAI_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  'openai-decisions': ['OPENAI_API_KEY'],
  'openai-whisper': ['OPENAI_API_KEY'],
  'openai-realtime': ['OPENAI_API_KEY'],
  'openai-tts': ['OPENAI_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  google: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  meta: ['META_API_KEY', 'LLAMA_API_KEY'],
  'groq-whisper': ['GROQ_API_KEY'],
  'elevenlabs-scribe': ['ELEVENLABS_API_KEY'],
  'elevenlabs-tts': ['ELEVENLABS_API_KEY'],
  deepgram: ['DEEPGRAM_API_KEY'],
  'typesafe-jev': ['TYPESAFE_API_KEY', 'SYSTEMONE_API_KEY'],
  radiance: ['RADIANCE_API_KEY'],
  'radiance-local': ['RADIANCE_API_KEY'],
  kagi: ['KAGI_API_KEY'],
}

export function getAllBuiltinProviders(): BuiltinProviderDef[] {
  return [
    ...BUILTIN_CHAT_PROVIDERS,
    ...BUILTIN_DECISION_PROVIDERS,
    ...BUILTIN_STT_PROVIDERS,
    ...BUILTIN_VOICE_PROVIDERS,
  ]
}

export function findBuiltinProvider(id: string): BuiltinProviderDef | undefined {
  return getAllBuiltinProviders().find((p) => p.id === id)
}

export function getEnvApiKeyForProvider(providerId: string): string | null {
  const vars = ENV_KEY_BY_PROVIDER[providerId] ?? []
  for (const name of vars) {
    const val = process.env[name]?.trim()
    if (val) return val
  }
  return null
}

export function getEnvBaseUrlForProvider(providerId: string): string | null {
  if (providerId === 'local-whisper') return process.env.LOCAL_STT_BASE_URL?.trim() || null
  if (providerId === 'local-tts') return process.env.LOCAL_TTS_BASE_URL?.trim() || null
  if (providerId === 'typesafe-jev') return process.env.TYPESAFE_BASE_URL?.trim() || null
  if (providerId === 'radiance-local' || providerId === 'radiance') {
    return process.env.RADIANCE_BASE_URL?.trim() || null
  }
  if (providerId === 'searxng') return process.env.SEARXNG_URL?.trim() || null
  if (providerId === 'kagi' && getEnvApiKeyForProvider('kagi')) return 'https://kagi.com/api/v1'
  return null
}

export function hasEnvConfigForProvider(providerId: string): boolean {
  return Boolean(getEnvApiKeyForProvider(providerId) || getEnvBaseUrlForProvider(providerId))
}

function modelsFromBuiltin(def: BuiltinProviderDef): ProviderModelInfo[] {
  if (def.lane === 'chat') {
    return [...def.fallbackModels]
  }
  return def.fallbackModelIds.map((id) => ({ id, label: id }))
}

function mergeModelLists(params: {
  providerId: string
  lane: ProviderLane
  runtimeApi: string
  base: ProviderModelInfo[]
  savedModelIds?: string[]
  visionCapable?: boolean
  reasoning?: boolean
  reasoningModelPattern?: string
}): ProviderModelInfo[] {
  const cleanedSaved = (params.savedModelIds ?? []).map((id) => id.trim()).filter(Boolean)
  if (cleanedSaved.length > 0) {
    const baseById = new Map<string, ProviderModelInfo>()
    for (const m of params.base) baseById.set(m.id, m)
    const seen = new Map<string, ProviderModelInfo>()
    for (const id of cleanedSaved) {
      if (seen.has(id)) continue
      const match = baseById.get(id)
      if (match) {
        seen.set(id, match)
      } else if (params.lane === 'chat') {
        seen.set(
          id,
          enrichModelInfo({
            providerId: params.providerId,
            runtimeApi: params.runtimeApi,
            modelId: id,
            fallbackVision: params.visionCapable,
            fallbackReasoning: params.reasoning,
            reasoningModelPattern: params.reasoningModelPattern,
          }),
        )
      } else {
        seen.set(id, {
          id,
          label: id,
          vision: params.visionCapable,
          reasoning: params.reasoning,
        })
      }
    }
    return [...seen.values()]
  }
  return [...params.base]
}

export function sanitizeProviderRecord(
  builtin: BuiltinProviderDef | undefined,
  row: DbProviderRow | undefined,
  opts?: { scope?: SecretScope; allowEnvFallback?: boolean; siteRow?: DbProviderRow },
): SanitizedProvider {
  const scope = normalizeSecretScope(opts?.scope ?? 'site')
  const allowEnvFallback = opts?.allowEnvFallback ?? scope === 'site'
  const id = row?.id ?? builtin!.id
  const lane = row?.lane ?? builtin!.lane
  const runtimeApi = row?.runtimeApi ?? builtin?.runtimeApi ?? 'openai-completions'
  const config = row?.configJson ?? {}
  const hasSecret = Boolean(row?.encryptedSecret)
  const envKey = allowEnvFallback ? getEnvApiKeyForProvider(id) : null
  const hasEnvKey = Boolean(envKey)
  const hasEnvConfig = allowEnvFallback ? hasEnvConfigForProvider(id) : false
  const envBaseUrl = allowEnvFallback ? getEnvBaseUrlForProvider(id) : null
  const baseUrl = (row?.baseUrl ?? envBaseUrl ?? builtin?.defaultBaseUrl ?? '').trim()

  const apiKeyReq: 'required' | 'optional' = builtin
    ? builtin.apiKey
    : row?.authMode === 'none'
      ? 'optional'
      : 'required'
  const chatBuiltin = builtin?.lane === 'chat' ? builtin : undefined
  const authMode: AuthMode =
    row?.authMode ?? (isOAuthOnlyChatProvider(chatBuiltin) ? 'oauth' : apiKeyReq === 'optional' ? 'none' : 'api-key')

  const allowWs = lane === 'voice' || runtimeApi.includes('realtime')
  const hasValidUrl = isValidProviderUrl(baseUrl, allowWs)
  const oauthExpired =
    authMode === 'oauth' && row?.oauthExpiresAt ? row.oauthExpiresAt.getTime() <= Date.now() : false
  let oauthHasRefresh = false
  if (authMode === 'oauth' && hasSecret) {
    const dec = decryptProviderSecret(row?.encryptedSecret, scope)
    const extracted = extractUsableToken(dec, 'oauth')
    oauthHasRefresh = extracted.isOAuthBlob && extracted.hasRefresh
  }
  const oauthUsable = !oauthExpired || oauthHasRefresh
  const oauthActive = Boolean(row?.oauthAccountEmail) && oauthUsable
  const hasCustomHeaders = hasValidCustomHeaders(config.customHeaders)

  let configured = false
  if (runtimeApi === 'browser-web-speech') {
    configured = false
  } else if (authMode === 'none' || apiKeyReq === 'optional') {
    configured = hasValidUrl && (Boolean(row) || hasEnvConfig)
  } else if (authMode === 'oauth') {
    configured = hasValidUrl && (oauthActive || (oauthUsable && hasSecret))
  } else if (authMode === 'custom-header') {
    configured = hasValidUrl && (hasSecret || hasEnvKey || hasCustomHeaders)
  } else {
    configured = hasValidUrl && (hasSecret || hasEnvKey)
  }

  const baseModels = builtin ? modelsFromBuiltin(builtin) : []
  const models = mergeModelLists({
    providerId: id,
    lane,
    runtimeApi,
    base: baseModels,
    savedModelIds: config.modelIds,
    visionCapable:
      config.visionCapable ?? (builtin?.lane === 'chat' ? builtin.visionCapable : undefined),
    reasoning: config.reasoning,
    reasoningModelPattern: builtin?.lane === 'chat' ? builtin.reasoningModelPattern : undefined,
  })
  const computedServiceTiers =
    lane === 'chat' ? supportedServiceTiersForProvider(id, runtimeApi) : []

  const voiceMode =
    builtin?.lane === 'voice'
      ? builtin.mode
      : lane === 'voice'
        ? inferVoiceProviderMode({ runtimeApi })
        : undefined

  return {
    scope: scope === 'site' ? 'site' : 'household',
    id,
    lane,
    label: row?.label ?? builtin?.label ?? id,
    description: builtin?.description ?? `Custom ${lane} endpoint (${baseUrl})`,
    runtimeApi,
    baseUrl,
    defaultBaseUrl: builtin?.defaultBaseUrl ?? row?.baseUrl ?? '',
    authMode,
    apiKeyRequirement: apiKeyReq,
    isCustom: row ? Boolean(row.isCustom) : Boolean(builtin && 'custom' in builtin && builtin.custom),
    enabled: row ? Boolean(row.enabled) : hasEnvConfig,
    hasSecret,
    secretMask: row?.secretMask ?? (hasEnvKey ? 'env••••key' : null),
    hasEnvKey,
    configured,
    verified: Boolean(row?.verified),
    lastTestedAt: row?.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    lastTestLatencyMs: row?.lastTestLatencyMs ?? null,
    lastTestMessage: row?.lastTestMessage ?? null,
    lastTestError: row?.lastTestError ?? null,
    oauthAccountEmail: row?.oauthAccountEmail ?? null,
    oauthExpiresAt: row?.oauthExpiresAt ? row.oauthExpiresAt.toISOString() : null,
    supportsOAuth: Boolean(builtin?.lane === 'chat' && builtin.signIn),
    signIn: builtin?.lane === 'chat' ? (builtin.signIn ?? null) : null,
    authModes: chatBuiltin ? chatProviderAuthModes(chatBuiltin) : undefined,
    oauthClient: chatBuiltin?.signIn?.requiresClientCredentials
      ? describeOAuthClient(id, config, { scope, siteConfig: opts?.siteRow?.configJson })
      : undefined,
    models,
    modelIds: models.map((m) => m.id),
    fallbackVoices: builtin?.lane === 'voice' ? [...builtin.fallbackVoices] : undefined,
    mode: voiceMode,
    modalities: builtin?.lane === 'decision' ? [...builtin.modalities] : undefined,
    primitives: builtin?.lane === 'decision' ? [...builtin.primitives] : undefined,
    supportsVocabularyPrompt:
      builtin?.lane === 'stt' ? builtin.supportsVocabularyPrompt : undefined,
    serviceTiers: computedServiceTiers.length > 0 ? computedServiceTiers : undefined,
    visionCapable:
      config.visionCapable ?? (builtin?.lane === 'chat' ? builtin.visionCapable : undefined),
    configJson: sanitizeProviderConfigJson(config, scope),
    updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
  }
}

function sanitizeProviderConfigJson(
  config: NonNullable<DbProviderRow['configJson']>,
  scope: SecretScope,
): NonNullable<DbProviderRow['configJson']> {
  const stripped = stripOAuthClientSecret(config)
  if (scope === 'site') return stripped
  const { oauthClientId: _id, oauthClientSecretMask: _mask, ...rest } = stripped
  return rest
}

/** Env fallback for the app's own Google AI Ultra Desktop-app OAuth client. */
export function getEnvOAuthClient(providerId: string): { clientId: string; clientSecret: string } | null {
  if (providerId !== 'google-ai-ultra') return null
  const clientId = process.env.GOOGLE_AI_ULTRA_CLIENT_ID?.trim()
  const clientSecret = process.env.GOOGLE_AI_ULTRA_CLIENT_SECRET?.trim()
  return clientId && clientSecret ? { clientId, clientSecret } : null
}

function describeOAuthClient(
  providerId: string,
  config: unknown,
  opts?: { scope?: SecretScope; siteConfig?: unknown },
): NonNullable<SanitizedProvider['oauthClient']> {
  const envConfigured = Boolean(getEnvOAuthClient(providerId))
  if (opts?.scope && opts.scope !== 'site') {
    const siteCfg = readOAuthClientConfig(opts.siteConfig)
    const siteReady = Boolean(siteCfg.oauthClientId && siteCfg.oauthClientSecretEncrypted)
    return {
      clientId: null,
      hasClientSecret: false,
      clientSecretMask: null,
      envConfigured,
      ready: siteReady || envConfigured,
    }
  }
  const cfg = readOAuthClientConfig(config)
  const hasClientSecret = Boolean(cfg.oauthClientSecretEncrypted)
  return {
    clientId: cfg.oauthClientId ?? null,
    hasClientSecret,
    clientSecretMask: hasClientSecret ? (cfg.oauthClientSecretMask ?? '••••••••') : null,
    envConfigured,
    ready: Boolean(cfg.oauthClientId && hasClientSecret) || envConfigured,
  }
}

export async function listSanitizedProviders(deps?: {
  db?: ProviderDbAdapter
  siteDb?: ProviderDbAdapter
  scope?: SecretScope
  allowEnvFallback?: boolean
}): Promise<SanitizedProvider[]> {
  const scope = normalizeSecretScope(deps?.scope ?? 'site')
  const allowEnvFallback = deps?.allowEnvFallback ?? scope === 'site'
  const dbAdapter = deps?.db ?? createDrizzleProviderDbAdapterForScope(scope)
  let dbRows: DbProviderRow[] = []
  try {
    dbRows = await dbAdapter.listRows()
  } catch {
    // Graceful offline fallback: built-in definitions still load cleanly
    dbRows = []
  }

  const siteById = new Map<string, DbProviderRow>()
  if (scope !== 'site') {
    const siteDbAdapter = deps?.siteDb ?? (deps?.db ? undefined : createDrizzleProviderDbAdapterForScope('site'))
    if (siteDbAdapter) {
      try {
        const siteRows = await siteDbAdapter.listRows()
        for (const r of siteRows) siteById.set(r.id, r)
      } catch {
        // Graceful offline fallback
      }
    }
  }

  const filteredRows =
    scope === 'site' ? dbRows : dbRows.filter((r) => !isResearchProviderId(r.id))

  const byId = new Map<string, DbProviderRow>()
  for (const r of filteredRows) byId.set(r.id, r)

  const builtins = getAllBuiltinProviders().filter(
    (b) => scope === 'site' || !isResearchProviderId(b.id),
  )
  const builtinIds = new Set(builtins.map((b) => b.id))

  const merged: SanitizedProvider[] = builtins.map((def) =>
    sanitizeProviderRecord(def, byId.get(def.id), {
      scope,
      allowEnvFallback,
      siteRow: siteById.get(def.id),
    }),
  )

  for (const row of filteredRows) {
    if (!builtinIds.has(row.id)) {
      merged.push(
        sanitizeProviderRecord(undefined, row, {
          scope,
          allowEnvFallback,
          siteRow: siteById.get(row.id),
        }),
      )
    }
  }

  // If RADIANCE_BASE_URL is configured in env and not yet saved in DB, expose a virtual Radiance endpoint (site scope only)
  const radianceUrl = allowEnvFallback && scope === 'site' ? process.env.RADIANCE_BASE_URL?.trim() : undefined
  if (radianceUrl && !merged.some((p) => p.id === 'radiance-local')) {
    const envKey = process.env.RADIANCE_API_KEY?.trim()
    merged.push({
      scope: 'site',
      id: 'radiance-local',
      lane: 'chat',
      label: 'Local Radiance Stack',
      description: `Environment-configured OpenAI-compatible endpoint (${radianceUrl})`,
      runtimeApi: 'openai-completions',
      baseUrl: radianceUrl,
      defaultBaseUrl: radianceUrl,
      authMode: envKey ? 'api-key' : 'none',
      apiKeyRequirement: 'optional',
      isCustom: true,
      enabled: true,
      hasSecret: false,
      secretMask: envKey ? 'env••••key' : null,
      hasEnvKey: Boolean(envKey),
      configured: isValidProviderUrl(radianceUrl, false),
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      supportsOAuth: false,
      signIn: null,
      models: [],
      modelIds: [],
      visionCapable: true,
      configJson: { visionCapable: true, reasoning: true },
      updatedAt: null,
    })
  }

  // If SEARXNG_URL or KAGI_API_KEY are configured in env and not yet saved in DB, expose virtual research entries (site scope only)
  const searxngUrl = allowEnvFallback && scope === 'site' ? process.env.SEARXNG_URL?.trim() : undefined
  if (searxngUrl && !merged.some((p) => p.id === 'searxng')) {
    merged.push({
      scope: 'site',
      id: 'searxng',
      lane: 'chat',
      label: 'SearXNG Self-Hosted Metasearch',
      description: `Environment-configured SearXNG endpoint (${searxngUrl})`,
      runtimeApi: 'openai-completions',
      baseUrl: searxngUrl,
      defaultBaseUrl: searxngUrl,
      authMode: 'none',
      apiKeyRequirement: 'optional',
      isCustom: false,
      enabled: true,
      hasSecret: false,
      secretMask: null,
      hasEnvKey: false,
      configured: isValidProviderUrl(searxngUrl, false),
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      supportsOAuth: false,
      signIn: null,
      models: [],
      modelIds: [],
      configJson: {},
      updatedAt: null,
    })
  }

  const kagiEnvKey = allowEnvFallback && scope === 'site' ? getEnvApiKeyForProvider('kagi') : null
  if (kagiEnvKey && !merged.some((p) => p.id === 'kagi')) {
    merged.push({
      scope: 'site',
      id: 'kagi',
      lane: 'chat',
      label: 'Kagi Search & FastGPT',
      description: 'Environment-configured Kagi Search API token',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://kagi.com/api/v1',
      defaultBaseUrl: 'https://kagi.com/api/v1',
      authMode: 'api-key',
      apiKeyRequirement: 'required',
      isCustom: false,
      enabled: true,
      hasSecret: false,
      secretMask: 'env••••key',
      hasEnvKey: true,
      configured: true,
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      supportsOAuth: false,
      signIn: null,
      models: [],
      modelIds: [],
      configJson: {},
      updatedAt: null,
    })
  }

  return merged
}

export function encryptProviderSecret(
  plaintext: string,
  scope: SecretScope = 'site',
): {
  encryptedSecret: string
  secretMask: string
} {
  const trimmed = plaintext.trim()
  return {
    encryptedSecret: encryptSecret(trimmed, getSecretsMasterKey(), scope),
    secretMask: maskSecret(trimmed),
  }
}

export function decryptProviderSecret(
  encryptedSecret: string | null | undefined,
  scope: SecretScope = 'site',
): string | null {
  if (!encryptedSecret) return null
  try {
    return decryptSecret(encryptedSecret, getSecretsMasterKey(), scope)
  } catch {
    return null
  }
}

/**
 * Extracts a usable Bearer / API key token from a decrypted `ai_providers.encryptedSecret`.
 * OAuth sign-ins (`xai`, `openai-codex`) store an encrypted JSON credential blob
 * `{ access, refresh, expires, accountEmail?, accountId? }`, so we must unwrap `.access`
 * rather than sending raw JSON in an Authorization header (which causes HTTP 400 Bad Request).
 */
export function extractUsableToken(
  decryptedSecret: string | null | undefined,
  authMode?: string | null,
): { token: string | null; isOAuthBlob: boolean; expired: boolean; hasRefresh: boolean; accountId: string | null } {
  if (!decryptedSecret) return { token: null, isOAuthBlob: false, expired: false, hasRefresh: false, accountId: null }
  const trimmed = decryptedSecret.trim()
  if (!trimmed) return { token: null, isOAuthBlob: false, expired: false, hasRefresh: false, accountId: null }

  if (authMode === 'oauth' || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { access?: unknown; refresh?: unknown; expires?: unknown; accountId?: unknown }
      if (typeof parsed.access === 'string' && parsed.access.trim().length > 0) {
        const expired = typeof parsed.expires === 'number' && Number.isFinite(parsed.expires) && parsed.expires <= Date.now()
        const hasRefresh = typeof parsed.refresh === 'string' && parsed.refresh.trim().length > 0
        const accountId = typeof parsed.accountId === 'string' && parsed.accountId.trim() ? parsed.accountId.trim() : null
        return { token: parsed.access.trim(), isOAuthBlob: true, expired, hasRefresh, accountId }
      }
    } catch {
      // Fall through to treat as plain API key string
    }
  }
  return { token: trimmed, isOAuthBlob: false, expired: false, hasRefresh: false, accountId: null }
}

export async function resolveProviderCredentials(
  providerId: string,
  overrides?: { apiKey?: string | null; baseUrl?: string | null; runtimeApi?: string | null },
  deps?: { db?: ProviderDbAdapter; scope?: SecretScope; allowEnvFallback?: boolean },
): Promise<{
  id: string
  lane: ProviderLane
  runtimeApi: string
  baseUrl: string
  apiKey: string | null
  authMode: AuthMode
  apiKeyRequirement: 'required' | 'optional'
  expired: boolean
  hasRefresh: boolean
  oauthAccountId: string | null
  customHeaders?: Record<string, string>
  defaultModel?: string
  defaultVoice?: string
  builtin: BuiltinProviderDef | undefined
  row: DbProviderRow | undefined
} | null> {
  const scope = normalizeSecretScope(deps?.scope ?? 'site')
  const allowEnvFallback = deps?.allowEnvFallback ?? scope === 'site'
  if (scope !== 'site' && isResearchProviderId(providerId)) {
    return null
  }

  const dbAdapter = deps?.db ?? createDrizzleProviderDbAdapterForScope(scope)
  const builtin = findBuiltinProvider(providerId)
  let row: DbProviderRow | undefined
  try {
    row = await dbAdapter.getRow(providerId)
  } catch {
    row = undefined
  }

  const envBaseUrl = allowEnvFallback ? getEnvBaseUrlForProvider(providerId) : null
  if (!builtin && !row && !overrides?.baseUrl && !envBaseUrl) return null

  const storedRaw = decryptProviderSecret(row?.encryptedSecret, scope)
  const extracted = extractUsableToken(storedRaw, row?.authMode)
  const envKey = allowEnvFallback ? getEnvApiKeyForProvider(providerId) : null
  const overrideKey = overrides?.apiKey?.trim() || null
  const effectiveKey = overrideKey || extracted.token || envKey || null

  const isVirtualRadiance = allowEnvFallback && !builtin && !row && providerId === 'radiance-local'
  const isVirtualSearxng = allowEnvFallback && !builtin && !row && providerId === 'searxng'

  const apiKeyRequirement: 'required' | 'optional' = builtin
    ? builtin.apiKey
    : isVirtualRadiance || isVirtualSearxng || row?.authMode === 'none'
      ? 'optional'
      : 'required'

  const authMode: AuthMode = overrideKey
    ? 'api-key'
    : isVirtualSearxng
      ? 'none'
      : isVirtualRadiance
        ? envKey
          ? 'api-key'
          : 'none'
        : (row?.authMode ??
          (extracted.isOAuthBlob || isOAuthOnlyChatProvider(builtin?.lane === 'chat' ? builtin : undefined)
            ? 'oauth'
            : apiKeyRequirement === 'optional'
              ? 'none'
              : 'api-key'))

  const baseUrl =
    overrides?.baseUrl !== undefined && overrides.baseUrl !== null
      ? overrides.baseUrl.trim()
      : (row?.baseUrl ?? envBaseUrl ?? builtin?.defaultBaseUrl ?? '').trim()

  const runtimeApi = (
    overrides?.runtimeApi?.trim() ||
    row?.runtimeApi ||
    builtin?.runtimeApi ||
    'openai-completions'
  ).trim()

  const lane: ProviderLane = row?.lane ?? builtin?.lane ?? 'chat'
  const expired = !overrideKey && authMode === 'oauth' && extracted.expired
  const hasRefresh = !overrideKey && authMode === 'oauth' && extracted.hasRefresh

  return {
    id: providerId,
    lane,
    runtimeApi,
    baseUrl,
    apiKey: effectiveKey,
    authMode,
    apiKeyRequirement,
    expired,
    hasRefresh,
    oauthAccountId: extracted.accountId,
    customHeaders: row?.configJson?.customHeaders,
    defaultModel: row?.configJson?.defaultModel,
    defaultVoice: row?.configJson?.defaultVoice,
    builtin,
    row,
  }
}

async function readHttpErrorDetail(res: Response): Promise<string> {
  const raw = (await res.text().catch(() => '')).trim()
  if (!raw) return `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`
  try {
    const parsed = JSON.parse(raw) as {
      detail?: string | { message?: string; status?: string }
      error?: string | { message?: string }
      message?: string
      err_msg?: string
    }
    const msg =
      (typeof parsed.detail === 'string' ? parsed.detail : parsed.detail?.message) ??
      (typeof parsed.error === 'string' ? parsed.error : parsed.error?.message) ??
      parsed.message ??
      parsed.err_msg
    if (msg && msg.trim()) return `HTTP ${res.status}: ${msg.trim().slice(0, 240)}`
  } catch {
    // Plain text error body
  }
  return `HTTP ${res.status}: ${raw.slice(0, 240)}`
}

export async function fetchLiveProviderModels(params: {
  providerId?: string
  runtimeApi: string
  lane?: ProviderLane
  baseUrl: string
  apiKey: string | null
  customHeaders?: Record<string, string>
  fallbackModels: ProviderModelInfo[]
}): Promise<{
  ok: boolean
  source: 'live' | 'catalog'
  models: ProviderModelInfo[]
  latencyMs: number
  error?: string
}> {
  const started = Date.now()
  const base = params.baseUrl.replace(/\/+$/, '')
  const cleanCustomHeaders = sanitizeCustomHeaders(params.customHeaders)
  const providerId = params.providerId ?? ''
  const builtinChat = BUILTIN_CHAT_PROVIDERS.find((p) => p.id === providerId)
  const enrichChat = (list: ProviderModelInfo[]): ProviderModelInfo[] =>
    params.lane === 'chat'
      ? list.map((m) =>
          enrichModelInfo({
            providerId,
            runtimeApi: params.runtimeApi,
            modelId: m.id,
            label: m.label,
            detail: m.detail,
            fallbackVision: m.vision ?? builtinChat?.visionCapable,
            fallbackReasoning: m.reasoning,
            reasoningModelPattern: builtinChat?.reasoningModelPattern,
            contextWindow: m.contextWindow,
            maxTokens: m.maxTokens,
          }),
        )
      : list

  if (params.runtimeApi === 'browser-web-speech') {
    return {
      ok: true,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs: 0,
    }
  }

  // OpenAI Codex / ChatGPT Plus OAuth uses chatgpt.com/backend-api which does not expose /v1/models
  if (params.runtimeApi === 'openai-codex-responses') {
    if (!params.apiKey) {
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs: 0,
        error: 'Not signed in with OpenAI OAuth yet',
      }
    }
    const codexIds = listPiCatalogModelIds('openai-codex')
    const codexModels =
      codexIds.length > 0
        ? codexIds.map((id) =>
            enrichModelInfo({
              providerId: 'openai-codex',
              runtimeApi: 'openai-codex-responses',
              modelId: id,
              fallbackVision: true,
            }),
          )
        : params.fallbackModels
    return {
      ok: true,
      source: 'catalog',
      models: codexModels,
      latencyMs: Date.now() - started,
    }
  }

  // OpenAI-compatible /models listing
  if (
    params.runtimeApi === 'openai-completions' ||
    params.runtimeApi === 'openai-responses' ||
    params.runtimeApi === 'openai-whisper' ||
    params.runtimeApi === 'groq-whisper' ||
    params.runtimeApi === 'openai-tts'
  ) {
    if (!base) {
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs: 0,
        error: 'Base URL is empty',
      }
    }
    const result = await listOpenAICompatModels({
      baseUrl: base,
      apiKey: params.apiKey,
      customHeaders: cleanCustomHeaders,
      lane: params.lane,
      timeoutMs: 8000,
    })
    if (result.ok && result.models.length > 0) {
      return {
        ok: true,
        source: 'live',
        models: enrichChat(result.models),
        latencyMs: result.latencyMs,
      }
    }
    return {
      ok: result.ok,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs: result.latencyMs,
      error: result.error,
    }
  }

  // Realtime WSS endpoints -> test HTTPS counterpart /v1/models
  if (params.runtimeApi === 'xai-realtime' || params.runtimeApi === 'openai-realtime') {
    const httpBase = base
      .replace(/^wss:\/\//i, 'https://')
      .replace(/^ws:\/\//i, 'http://')
      .replace(/\/realtime$/i, '')
    const result = await listOpenAICompatModels({
      baseUrl: httpBase,
      apiKey: params.apiKey,
      customHeaders: cleanCustomHeaders,
      timeoutMs: 8000,
    })
    return {
      ok: result.ok,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs: result.latencyMs,
      error: result.error,
    }
  }

  // Anthropic Messages API /v1/models
  if (params.runtimeApi === 'anthropic-messages') {
    try {
      const headers: Record<string, string> = {
        ...cleanCustomHeaders,
        'anthropic-version': '2023-06-01',
        Accept: 'application/json',
      }
      if (params.apiKey) headers['x-api-key'] = params.apiKey
      const anthropicRoot = base.replace(/\/v1$/i, '')
      const res = await fetch(`${anthropicRoot}/v1/models`, {
        headers,
        signal: AbortSignal.timeout(8000),
      })
      const latencyMs = Date.now() - started
      if (!res.ok) {
        return {
          ok: false,
          source: 'catalog',
          models: params.fallbackModels,
          latencyMs,
          error: await readHttpErrorDetail(res),
        }
      }
      const json = (await res.json()) as { data?: Array<{ id: string; display_name?: string }> }
      const live = (json.data ?? []).map((m) => ({
        id: m.id,
        label: m.display_name || m.id,
      }))
      return {
        ok: true,
        source: live.length ? 'live' : 'catalog',
        models: live.length ? enrichChat(live) : params.fallbackModels,
        latencyMs,
      }
    } catch (err) {
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  // Google AI: Gemini API key (`google-generative-ai`) or Google AI Ultra OAuth Bearer (`google-interactions`)
  if (params.runtimeApi === 'google-generative-ai' || params.runtimeApi === 'google-interactions') {
    const isOAuth = params.runtimeApi === 'google-interactions'
    if (!params.apiKey) {
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs: 0,
        error: isOAuth ? 'Not signed in with Google AI Ultra yet' : 'A Gemini API key is required to list models',
      }
    }
    const result = await listGoogleModels({
      apiKey: isOAuth ? null : params.apiKey,
      accessToken: isOAuth ? params.apiKey : null,
      baseUrl: base,
      customHeaders: cleanCustomHeaders,
      timeoutMs: 8000,
    })
    if (result.ok && result.models.length > 0) {
      return { ok: true, source: 'live', models: enrichChat(result.models), latencyMs: result.latencyMs }
    }
    return {
      ok: result.ok && params.fallbackModels.length > 0,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs: result.latencyMs,
      error: result.error ?? (result.ok ? 'Google returned no chat-capable models' : undefined),
    }
  }

  // ElevenLabs /models
  if (params.runtimeApi === 'elevenlabs-scribe' || params.runtimeApi === 'elevenlabs-tts') {
    try {
      const headers: Record<string, string> = { ...cleanCustomHeaders }
      if (params.apiKey) headers['xi-api-key'] = params.apiKey
      const res = await fetch(`${base}/models`, {
        headers,
        signal: AbortSignal.timeout(8000),
      })
      const latencyMs = Date.now() - started
      if (!res.ok) {
        return {
          ok: false,
          source: 'catalog',
          models: params.fallbackModels,
          latencyMs,
          error: await readHttpErrorDetail(res),
        }
      }
      // ElevenLabs /v1/models only lists TTS models, so keep Scribe STT catalog models intact
      if (params.runtimeApi === 'elevenlabs-scribe') {
        return {
          ok: true,
          source: 'catalog',
          models: params.fallbackModels,
          latencyMs,
        }
      }
      const json = (await res.json()) as Array<{ model_id: string; name?: string }>
      const live = Array.isArray(json)
        ? json.map((m) => ({ id: m.model_id, label: m.name || m.model_id }))
        : []
      return {
        ok: true,
        source: live.length ? 'live' : 'catalog',
        models: live.length ? enrichChat(live) : params.fallbackModels,
        latencyMs,
      }
    } catch (err) {
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  // Deepgram /projects health check
  if (params.runtimeApi === 'deepgram') {
    try {
      const headers: Record<string, string> = { ...cleanCustomHeaders }
      if (params.apiKey) headers.Authorization = `Token ${params.apiKey}`
      const res = await fetch(`${base}/projects`, {
        headers,
        signal: AbortSignal.timeout(8000),
      })
      const latencyMs = Date.now() - started
      return {
        ok: res.ok,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs,
        error: res.ok ? undefined : await readHttpErrorDetail(res),
      }
    } catch (err) {
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  // Decision providers (systemone / openai-decisions) -> try /models check
  const result = await listOpenAICompatModels({
    baseUrl: base,
    apiKey: params.apiKey,
    customHeaders: cleanCustomHeaders,
    timeoutMs: 8000,
  })
  return {
    ok: result.ok,
    source: result.ok && result.models.length > 0 ? 'live' : 'catalog',
    models: result.ok && result.models.length > 0 ? result.models : params.fallbackModels,
    latencyMs: result.latencyMs,
    error: result.error,
  }
}

function createSilentWavBytes(): Uint8Array {
  const sampleRate = 8000
  const numSamples = 800 // 0.1s mono 16-bit PCM
  const dataLength = numSamples * 2
  const buf = new ArrayBuffer(44 + dataLength)
  const view = new DataView(buf)
  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i))
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataLength, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, 'data')
  view.setUint32(40, dataLength, true)
  return new Uint8Array(buf)
}

export interface VerifyProviderParams {
  id: string
  lane: ProviderLane
  runtimeApi: string
  baseUrl: string
  apiKey: string | null
  authMode: AuthMode
  apiKeyRequirement: 'required' | 'optional'
  expired?: boolean
  oauthAccountId?: string | null
  customHeaders?: Record<string, string>
  defaultModel?: string
  defaultVoice?: string
  fallbackModels: ProviderModelInfo[]
  fallbackVoices?: string[]
}

export interface VerifyProviderResult {
  ok: boolean
  source: 'live' | 'catalog'
  models: ProviderModelInfo[]
  latencyMs: number
  message: string
  error?: string
}

export async function verifyProviderConnection(
  params: VerifyProviderParams,
): Promise<VerifyProviderResult> {
  const started = Date.now()
  const base = params.baseUrl.replace(/\/+$/, '')

  if (params.runtimeApi === 'browser-web-speech') {
    const error = 'Browser Web Speech is a client-side fallback and cannot be verified as a server STT provider.'
    return {
      ok: false,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs: 0,
      message: `Connection failed: ${error}`,
      error,
    }
  }

  if (params.authMode === 'oauth' && params.expired) {
    const error = 'OAuth access token has expired. Please sign in again.'
    return {
      ok: false,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs: 0,
      message: `Connection failed: ${error}`,
      error,
    }
  }

  const allowWs = params.lane === 'voice' || params.runtimeApi.includes('realtime')
  if (!isValidProviderUrl(base, allowWs)) {
    const error = 'Base URL is empty or invalid.'
    return {
      ok: false,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs: 0,
      message: `Connection failed: ${error}`,
      error,
    }
  }

  const cleanCustomHeaders = sanitizeCustomHeaders(params.customHeaders)
  const hasCustomHeaders = hasValidCustomHeaders(params.customHeaders)
  if (params.authMode === 'oauth' && !params.apiKey) {
    const error = 'Not signed in with OAuth yet'
    return {
      ok: false,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs: 0,
      message: `Connection failed: ${error}`,
      error,
    }
  }
  if (
    params.apiKeyRequirement === 'required' &&
    params.authMode !== 'none' &&
    !params.apiKey &&
    !(params.authMode === 'custom-header' && hasCustomHeaders)
  ) {
    const error = 'API key or credential is required before testing this provider.'
    return {
      ok: false,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs: 0,
      message: `Connection failed: ${error}`,
      error,
    }
  }

  // Web research providers (Kagi / SearXNG)
  if (params.id === 'kagi') {
    const res = await kagiSearch('test', { apiKey: params.apiKey ?? '', baseUrl: base }, 1)
    const latencyMs = Date.now() - started
    return {
      ok: res.ok,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs,
      message: res.ok
        ? `Kagi Search verified in ${latencyMs}ms`
        : `Connection failed: ${res.error ?? 'Kagi probe failed'}`,
      error: res.ok ? undefined : (res.error ?? 'Kagi probe failed'),
    }
  }

  if (params.id === 'searxng') {
    const res = await searxngSearch('test', base, 1)
    const latencyMs = Date.now() - started
    return {
      ok: res.ok,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs,
      message: res.ok
        ? `SearXNG verified in ${latencyMs}ms`
        : `Connection failed: ${res.error ?? 'SearXNG probe failed'}`,
      error: res.ok ? undefined : (res.error ?? 'SearXNG probe failed'),
    }
  }

  // Google AI (Gemini API key) & Google AI Ultra (OAuth Bearer) -> real authenticated probe
  if (params.runtimeApi === 'google-generative-ai' || params.runtimeApi === 'google-interactions') {
    const isOAuth = params.runtimeApi === 'google-interactions'
    const probe = await probeGoogleConnection({
      mode: isOAuth ? 'oauth' : 'api-key',
      apiKey: isOAuth ? null : params.apiKey,
      accessToken: isOAuth ? params.apiKey : null,
      baseUrl: base,
      model: params.defaultModel || params.fallbackModels[0]?.id || null,
      customHeaders: cleanCustomHeaders,
      timeoutMs: 10_000,
    })
    return {
      ok: probe.ok,
      source: probe.source,
      models: probe.models.length > 0 ? probe.models : params.fallbackModels,
      latencyMs: probe.latencyMs,
      message: probe.message,
      ...(probe.error ? { error: probe.error } : {}),
    }
  }

  // OpenAI Codex OAuth responses probe (real authenticated network call)
  if (params.runtimeApi === 'openai-codex-responses') {
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${params.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'OpenAI-Beta': 'responses=experimental',
        originator: 'pi',
        ...cleanCustomHeaders,
      }
      if (params.oauthAccountId) {
        headers['chatgpt-account-id'] = params.oauthAccountId
      }
      const probeModel = params.defaultModel || params.fallbackModels[0]?.id || 'gpt-5.2'
      const res = await fetch(`${base}/codex/responses`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: probeModel,
          instructions: 'Reply with OK.',
          input: [{ role: 'user', content: [{ type: 'input_text', text: 'ping' }] }],
          store: false,
          stream: true,
        }),
        signal: AbortSignal.timeout(8000),
      })
      const latencyMs = Date.now() - started
      if (!res.ok) {
        let detail = ''
        try {
          const text = await res.text()
          const parsed = JSON.parse(text) as { detail?: string; error?: { message?: string } }
          detail = parsed.detail || parsed.error?.message || ''
        } catch {
          // Ignore non-JSON error bodies
        }
        const error = detail
          ? `HTTP ${res.status} ${res.statusText}: ${detail}`
          : `HTTP ${res.status} ${res.statusText}`
        return {
          ok: false,
          source: 'catalog',
          models: params.fallbackModels,
          latencyMs,
          message: `Connection failed: ${error}`,
          error,
        }
      }
      res.body?.cancel().catch(() => {})
      return {
        ok: true,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs,
        message: `Connected in ${latencyMs}ms (Codex OAuth verified)`,
      }
    } catch (err) {
      const latencyMs = Date.now() - started
      const error = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs,
        message: `Connection failed: ${error}`,
        error,
      }
    }
  }

  // Realtime Voice providers -> probe real ephemeral secret / session minting
  if (params.runtimeApi === 'xai-realtime' || params.runtimeApi === 'openai-realtime') {
    const httpBase = base
      .replace(/^wss:\/\//i, 'https://')
      .replace(/^ws:\/\//i, 'http://')
      .replace(/\/realtime$/i, '')

    try {
      const isXai = params.runtimeApi === 'xai-realtime'
      const endpoint = isXai
        ? `${httpBase}/realtime/client_secrets`
        : `${httpBase}/realtime/sessions`
      const payload = isXai
        ? { expires_after: { seconds: 60 } }
        : {
            model: params.defaultModel || params.fallbackModels[0]?.id || 'gpt-realtime',
            voice: params.defaultVoice || params.fallbackVoices?.[0] || 'coral',
          }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          ...cleanCustomHeaders,
          ...(params.apiKey ? { Authorization: `Bearer ${params.apiKey}` } : {}),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      })
      const latencyMs = Date.now() - started
      if (!res.ok) {
        const error = `HTTP ${res.status} ${res.statusText}`
        return {
          ok: false,
          source: 'catalog',
          models: params.fallbackModels,
          latencyMs,
          message: `Connection failed: ${error}`,
          error,
        }
      }
      const json = (await res.json().catch(() => ({}))) as {
        value?: unknown
        client_secret?: { value?: unknown }
      }
      const token =
        typeof json.client_secret?.value === 'string'
          ? json.client_secret.value
          : typeof json.value === 'string'
            ? json.value
            : ''
      if (!token.trim()) {
        const error = 'Realtime session endpoint did not return a client secret token.'
        return {
          ok: false,
          source: 'catalog',
          models: params.fallbackModels,
          latencyMs,
          message: `Connection failed: ${error}`,
          error,
        }
      }
      return {
        ok: true,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs,
        message: `Realtime voice verified in ${latencyMs}ms (ephemeral session minted)`,
      }
    } catch (err) {
      const latencyMs = Date.now() - started
      const error = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs,
        message: `Connection failed: ${error}`,
        error,
      }
    }
  }

  // TTS Voice providers -> probe speech synthesis
  if (
    params.lane === 'voice' ||
    params.runtimeApi === 'openai-tts' ||
    params.runtimeApi === 'elevenlabs-tts' ||
    params.runtimeApi === 'local-tts'
  ) {
    const api = params.runtimeApi === 'elevenlabs-tts' ? 'elevenlabs-tts' : 'openai-tts'
    const model =
      params.defaultModel ||
      params.fallbackModels[0]?.id ||
      (api === 'elevenlabs-tts' ? 'eleven_flash_v2_5' : 'gpt-4o-mini-tts')
    const voice =
      params.defaultVoice ||
      params.fallbackVoices?.[0] ||
      (api === 'elevenlabs-tts' ? 'Rachel' : 'coral')

    const synth = await synthesizeSpeech({
      api,
      baseUrl: base,
      apiKey: params.apiKey,
      customHeaders: cleanCustomHeaders,
      model,
      voice,
      text: 'ok',
    })
    const latencyMs = Date.now() - started
    if (!synth.ok || !synth.audio || synth.audio.byteLength === 0) {
      const error = synth.error ?? 'TTS endpoint returned empty audio'
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs,
        message: `Connection failed: ${error}`,
        error,
      }
    }
    return {
      ok: true,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs,
      message: `TTS verified in ${latencyMs}ms (${synth.audio.byteLength} bytes synthesized)`,
    }
  }

  // STT providers -> probe /models (or /projects for Deepgram), falling back to minimal silent WAV transcription on 404/405
  if (params.lane === 'stt') {
    const probe = await fetchLiveProviderModels({
      runtimeApi: params.runtimeApi,
      lane: params.lane,
      baseUrl: base,
      apiKey: params.apiKey,
      customHeaders: cleanCustomHeaders,
      fallbackModels: params.fallbackModels,
    })

    if (probe.ok) {
      return {
        ok: true,
        source: probe.source,
        models: probe.models,
        latencyMs: probe.latencyMs,
        message: `Connected in ${probe.latencyMs}ms (${probe.models.length} models available)`,
      }
    }

    const shouldFallbackToTranscription =
      Boolean(probe.error) &&
      (probe.error!.includes('HTTP 404') ||
        probe.error!.includes('HTTP 405') ||
        ((params.runtimeApi === 'elevenlabs-scribe' || params.runtimeApi === 'deepgram') &&
          (probe.error!.includes('HTTP 403') || /permission|scope|insufficient/i.test(probe.error!))))

    if (shouldFallbackToTranscription) {
      const model = params.defaultModel || params.fallbackModels[0]?.id || 'whisper-1'
      const sttRes = await transcribeAudio({
        api: params.runtimeApi as SttProviderApi,
        baseUrl: base,
        apiKey: params.apiKey,
        customHeaders: cleanCustomHeaders,
        model,
        audio: createSilentWavBytes(),
        mimeType: 'audio/wav',
        filename: 'probe.wav',
      })
      const latencyMs = Date.now() - started
      if (sttRes.ok) {
        return {
          ok: true,
          source: 'catalog',
          models: params.fallbackModels,
          latencyMs,
          message: `STT transcription probe verified in ${latencyMs}ms`,
        }
      }
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs,
        message: `Connection failed: ${sttRes.error ?? 'STT probe failed'}`,
        error: sttRes.error ?? 'STT probe failed',
      }
    }

    return {
      ok: false,
      source: probe.source,
      models: probe.models,
      latencyMs: probe.latencyMs,
      message: `Connection failed: ${probe.error ?? 'Check base URL or credentials'}`,
      error: probe.error,
    }
  }

  // Decision providers (systemone / openai-decisions) -> probe runDecisionQuery with a real calibrated noul check
  if (
    params.lane === 'decision' ||
    params.runtimeApi === 'systemone' ||
    params.runtimeApi === 'openai-decisions'
  ) {
    const api = params.runtimeApi === 'openai-decisions' ? 'openai-decisions' : 'systemone'
    const rawModel =
      params.defaultModel ||
      params.fallbackModels[0]?.id ||
      (api === 'openai-decisions' ? 'gpt-6-luna' : 'jev-1.14.0')
    const model =
      api === 'systemone' && (rawModel === 'jev-1' || rawModel === 'jev-1-vision')
        ? 'jev-1.14.0'
        : rawModel
    const decisionRes = await runDecisionQuery({
      api,
      baseUrl: base,
      apiKey: params.apiKey,
      customHeaders: cleanCustomHeaders,
      model,
      state: { text: 'A woman stands in heavy rain holding an open umbrella above her head.' },
      questions: [
        {
          id: 'umbrella',
          kind: 'noul',
          prompt: 'Is the woman holding an open umbrella?',
          criteria: {
            true: 'An umbrella is open and held up',
            false: 'No umbrella, or it is folded or down',
          },
        },
      ],
      timeoutMs: 12000,
    })
    if (!decisionRes.ok) {
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs: decisionRes.latencyMs,
        message: `Connection failed: ${decisionRes.error ?? 'Decision probe failed'}`,
        error: decisionRes.error ?? 'Decision probe failed',
      }
    }
    const umbrella = decisionRes.answers.umbrella as { type?: string; noul?: number } | undefined
    const confidenceNote =
      umbrella && typeof umbrella.noul === 'number'
        ? ` (${Math.round(umbrella.noul * 100)}% calibrated yes on ${decisionRes.model})`
        : ` (${decisionRes.model})`
    return {
      ok: true,
      source: 'catalog',
      models: params.fallbackModels,
      latencyMs: decisionRes.latencyMs,
      message: `Decision API verified in ${decisionRes.latencyMs}ms${confidenceNote}`,
    }
  }

  // Standard chat providers -> /models check with minimal completion fallback on 404/405
  const liveModels = await fetchLiveProviderModels({
    providerId: params.id,
    runtimeApi: params.runtimeApi,
    lane: params.lane,
    baseUrl: base,
    apiKey: params.apiKey,
    customHeaders: cleanCustomHeaders,
    fallbackModels: params.fallbackModels,
  })
  if (liveModels.ok) {
    return {
      ok: true,
      source: liveModels.source,
      models: liveModels.models,
      latencyMs: liveModels.latencyMs,
      message: `Connected in ${liveModels.latencyMs}ms (${liveModels.models.length} models available)`,
    }
  }

  if (
    (params.runtimeApi === 'openai-completions' || params.runtimeApi === 'openai-responses') &&
    liveModels.error &&
    (liveModels.error.includes('HTTP 404') || liveModels.error.includes('HTTP 405'))
  ) {
    try {
      const probeModel = params.defaultModel || params.fallbackModels[0]?.id || 'gpt-4o-mini'
      const isResponses = params.runtimeApi === 'openai-responses'
      const endpoint = isResponses ? `${base}/responses` : `${base}/chat/completions`
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...cleanCustomHeaders,
      }
      if (params.apiKey) headers.Authorization = `Bearer ${params.apiKey}`
      const body = isResponses
        ? { model: probeModel, input: 'ping', max_output_tokens: 1 }
        : { model: probeModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      })
      const latencyMs = Date.now() - started
      if (res.ok) {
        return {
          ok: true,
          source: 'catalog',
          models: params.fallbackModels,
          latencyMs,
          message: `Connected in ${latencyMs}ms (completion probe verified)`,
        }
      }
      const error = `HTTP ${res.status} ${res.statusText}`
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs,
        message: `Connection failed: ${error}`,
        error,
      }
    } catch (err) {
      const latencyMs = Date.now() - started
      const error = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        source: 'catalog',
        models: params.fallbackModels,
        latencyMs,
        message: `Connection failed: ${error}`,
        error,
      }
    }
  }

  return {
    ok: false,
    source: liveModels.source,
    models: liveModels.models,
    latencyMs: liveModels.latencyMs,
    message: `Connection failed: ${liveModels.error ?? 'Check base URL or credentials'}`,
    error: liveModels.error,
  }
}
