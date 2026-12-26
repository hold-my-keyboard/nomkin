import {
  computeAiCapabilities,
  createDefaultAiCapabilities,
  isOAuthOnlyChatProvider,
  isResearchProviderId,
  isValidProviderUrl,
  normalizeGoogleBaseUrl,
  readOAuthClientConfig,
  synthesizeSpeech,
  transcribeAudio,
  type OAuthClientConfigFields,
  type SttProviderApi,
} from '@meal-plan/ai'
import type { SecretScope } from '@meal-plan/ai/secrets'
import { aiProviders } from '@meal-plan/db'
import { z } from 'zod'
import { callAgentsJson } from './agents-proxy'
import { requireHousehold, requireHouseholdAdmin, requireSiteAdmin, requireUser } from './auth'
import { getAgentsAuthHeaders, getAgentsUrl } from './env'
import {
  ApiError,
  apiError,
  apiOk,
  handleApiError,
  parseJsonBody,
  parseOptionalJsonBody,
} from './http'
import {
  createDrizzleProviderDbAdapterForScope,
  encryptProviderSecret,
  fetchLiveProviderModels,
  findBuiltinProvider,
  getEnvBaseUrlForProvider,
  hasEnvConfigForProvider,
  householdScope,
  listSanitizedProviders,
  resolveProviderCredentials,
  sanitizeProviderRecord,
  verifyProviderConnection,
  type ProviderDbAdapter,
  type SanitizedProvider,
} from './providers'

export interface ProviderRouteDeps {
  db?: ProviderDbAdapter
  siteDb?: ProviderDbAdapter
  scope?: SecretScope
  callAgentsJson?: typeof callAgentsJson
  fetchImpl?: typeof fetch
  agentsUrl?: string
  getMemberRole?: (
    householdId: string,
    userId: string,
  ) => Promise<{ role: 'owner' | 'adult' | 'child'; isManagedProfile: boolean } | null>
}

const ProviderConfigJsonSchema = z
  .object({
    modelIds: z.array(z.string().min(1)).optional(),
    defaultModel: z.string().min(1).optional(),
    defaultVoice: z.string().min(1).optional(),
    visionCapable: z.boolean().optional(),
    reasoning: z.boolean().optional(),
    maxParallel: z.number().int().min(1).max(64).optional(),
    vocabularyPrompt: z.string().max(4000).optional(),
    customHeaders: z.record(z.string(), z.string()).optional(),
    customCaPem: z.string().max(32000).optional(),
    oauthClientId: z.string().trim().max(512).optional(),
  })
  .partial()

const UpsertProviderSchema = z.object({
  lane: z.enum(['chat', 'decision', 'stt', 'voice']).optional(),
  label: z.string().trim().min(1).max(120).optional(),
  runtimeApi: z.string().trim().min(1).max(80).optional(),
  baseUrl: z.string().trim().max(500).optional(),
  authMode: z.enum(['api-key', 'oauth', 'none', 'custom-header']).optional(),
  apiKey: z.string().max(4096).nullable().optional(),
  clearSecret: z.boolean().optional(),
  isCustom: z.boolean().optional(),
  enabled: z.boolean().optional(),
  configJson: ProviderConfigJsonSchema.optional(),
  modelIds: z.array(z.string().min(1)).optional(),
  defaultModel: z.string().min(1).optional(),
  defaultVoice: z.string().min(1).optional(),
  visionCapable: z.boolean().optional(),
  reasoning: z.boolean().optional(),
  maxParallel: z.number().int().min(1).max(64).optional(),
  vocabularyPrompt: z.string().max(4000).optional(),
  customHeaders: z.record(z.string(), z.string()).optional(),
  customCaPem: z.string().max(32000).optional(),
  /** Google AI Ultra: the app's own Google Desktop-app OAuth client (secret is stored encrypted). */
  oauthClientId: z.string().trim().max(512).nullable().optional(),
  oauthClientSecret: z.string().trim().max(1024).nullable().optional(),
  clearOAuthClient: z.boolean().optional(),
})

const TestProviderSchema = z.object({
  apiKey: z.string().max(4096).nullable().optional(),
  baseUrl: z.string().trim().max(500).optional(),
  runtimeApi: z.string().trim().max(80).optional(),
})

export const ListModelsSchema = z.object({
  apiKey: z.string().max(4096).nullable().optional(),
  baseUrl: z.string().trim().max(500).optional(),
  runtimeApi: z.string().trim().max(80).optional(),
  saveToConfig: z.boolean().optional(),
})

const OAuthActionSchema = z
  .object({
    action: z.enum(['start', 'status', 'cancel', 'signout', 'input']),
    /** For action "input": the pasted localhost callback URL (or bare authorization code). */
    input: z.string().trim().max(8192).optional(),
  })
  .refine((v) => v.action !== 'input' || Boolean(v.input && v.input.length > 0), {
    message: 'Paste the callback URL (or authorization code) from your browser address bar',
    path: ['input'],
  })

/** Agents that may never drive a family voice/chat turn (site-global or background-only workers). */
const NON_INTERACTIVE_AGENT_IDS = new Set(['product-researcher', 'log-solidifier', 'vision-calibrator'])

export function sanitizeInteractiveAgentId(raw: string | null | undefined): string {
  const id = (raw ?? '').trim().toLowerCase()
  if (!id || NON_INTERACTIVE_AGENT_IDS.has(id) || !/^[a-z0-9-]{1,64}$/.test(id)) return 'kitchen-chat'
  return id
}

const TranscribeJsonSchema = z.object({
  audioBase64: z.string().min(1, 'audioBase64 is required').max(40_000_000),
  mimeType: z.string().trim().max(120).optional(),
  filename: z.string().trim().max(200).optional(),
  prompt: z.string().max(4000).optional(),
  vocabularyPrompt: z.string().max(4000).optional(),
  providerId: z.string().trim().max(64).optional(),
  language: z.string().trim().max(16).optional(),
})

interface TranscribeUpload {
  audioBytes: Uint8Array
  mimeType: string
  filename: string
  providerId: string
  language?: string
  prompt?: string
}

const MAX_AUDIO_UPLOAD_BYTES = 25 * 1024 * 1024

function decodeBase64Audio(raw: string): { bytes: Uint8Array; mimeFromDataUrl?: string } {
  const match = raw.match(/^data:([^;,]+)(?:;[^,]*)?;base64,/i)
  const b64 = (match ? raw.slice(match[0].length) : raw).replace(/\s+/g, '')
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(b64)) {
    throw new ApiError(400, 'audioBase64 must be valid base64 audio data')
  }
  const bytes = new Uint8Array(Buffer.from(b64.replace(/-/g, '+').replace(/_/g, '/'), 'base64'))
  if (bytes.byteLength > MAX_AUDIO_UPLOAD_BYTES) {
    throw new ApiError(413, 'Audio upload exceeds 25 MB limit')
  }
  return { bytes, mimeFromDataUrl: match?.[1] }
}

function guessAudioFilename(mimeType: string): string {
  const m = mimeType.toLowerCase()
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'recording.m4a'
  if (m.includes('ogg')) return 'recording.ogg'
  if (m.includes('wav')) return 'recording.wav'
  if (m.includes('mpeg') || m.includes('mp3')) return 'recording.mp3'
  return 'recording.webm'
}

/**
 * Reads a voice upload for `/api/ai/transcribe` from any of: `application/json`
 * (`{ audioBase64, mimeType, filename, prompt, providerId, language }` — proxy/WAF/CSRF-proof),
 * `multipart/form-data` (`audio`/`file` field), or a raw `audio/*` body with query params.
 */
export async function readTranscribeUpload(request: Request): Promise<TranscribeUpload> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase()
  const url = new URL(request.url)
  const str = (v: unknown) => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined)

  if (contentType.includes('application/json')) {
    const body = await parseJsonBody(request, TranscribeJsonSchema)
    const { bytes, mimeFromDataUrl } = decodeBase64Audio(body.audioBase64)
    const mimeType = str(body.mimeType) ?? mimeFromDataUrl ?? 'audio/webm'
    return {
      audioBytes: bytes,
      mimeType,
      filename: str(body.filename) ?? guessAudioFilename(mimeType),
      providerId: str(body.providerId) ?? '',
      language: str(body.language),
      prompt: str(body.prompt) ?? str(body.vocabularyPrompt),
    }
  }

  if (contentType.includes('multipart/form-data') || contentType.includes('application/x-www-form-urlencoded')) {
    let form: FormData
    try {
      form = await request.formData()
    } catch {
      throw new ApiError(400, 'Could not read the multipart voice upload')
    }
    const audioEntry = form.get('audio') ?? form.get('file')
    if (audioEntry instanceof File) {
      if (audioEntry.size > MAX_AUDIO_UPLOAD_BYTES) {
        throw new ApiError(413, 'Audio upload exceeds 25 MB limit')
      }
      const mimeType = audioEntry.type || 'audio/webm'
      return {
        audioBytes: new Uint8Array(await audioEntry.arrayBuffer()),
        mimeType,
        filename: audioEntry.name || guessAudioFilename(mimeType),
        providerId: str(form.get('providerId')) ?? '',
        language: str(form.get('language')),
        prompt: str(form.get('prompt')) ?? str(form.get('vocabularyPrompt')),
      }
    }
    const b64 = str(form.get('audioBase64'))
    if (b64) {
      const { bytes, mimeFromDataUrl } = decodeBase64Audio(b64)
      const mimeType = str(form.get('mimeType')) ?? mimeFromDataUrl ?? 'audio/webm'
      return {
        audioBytes: bytes,
        mimeType,
        filename: str(form.get('filename')) ?? guessAudioFilename(mimeType),
        providerId: str(form.get('providerId')) ?? '',
        language: str(form.get('language')),
        prompt: str(form.get('prompt')) ?? str(form.get('vocabularyPrompt')),
      }
    }
    throw new ApiError(400, 'Missing "audio" file field in multipart upload')
  }

  if (contentType.startsWith('audio/') || contentType.includes('application/octet-stream')) {
    const contentLen = Number(request.headers.get('content-length') ?? '0')
    if (Number.isFinite(contentLen) && contentLen > MAX_AUDIO_UPLOAD_BYTES) {
      throw new ApiError(413, 'Audio upload exceeds 25 MB limit')
    }
    const audioBytes = new Uint8Array(await request.arrayBuffer())
    if (audioBytes.byteLength > MAX_AUDIO_UPLOAD_BYTES) {
      throw new ApiError(413, 'Audio upload exceeds 25 MB limit')
    }
    const mimeType = contentType.startsWith('audio/') ? contentType.split(';')[0]!.trim() : 'audio/webm'
    return {
      audioBytes,
      mimeType,
      filename: str(url.searchParams.get('filename')) ?? guessAudioFilename(mimeType),
      providerId: str(url.searchParams.get('providerId')) ?? '',
      language: str(url.searchParams.get('language')),
      prompt: str(url.searchParams.get('prompt')),
    }
  }

  throw new ApiError(
    415,
    'Send voice audio as JSON { audioBase64, mimeType } or multipart/form-data with an "audio" file',
  )
}

const VoiceSessionSchema = z.object({
  agentId: z.string().trim().max(64).default('kitchen-chat'),
  mode: z.enum(['realtime', 'modular']).optional(),
  providerId: z.string().trim().max(64).optional(),
  voice: z.string().trim().max(80).optional(),
  timeZone: z.string().trim().max(100).optional(),
  timezone: z.string().trim().max(100).optional(),
})

const SpeakSchema = z.object({
  text: z.string().trim().min(1, 'Text to speak is required').max(4096),
  providerId: z.string().trim().max(64).optional(),
  voice: z.string().trim().max(80).optional(),
  model: z.string().trim().max(120).optional(),
})

function assertScopeAllowsProviderId(scope: SecretScope, id: string): void {
  if (scope !== 'site' && isResearchProviderId(id)) {
    throw new ApiError(400, 'Web research providers (Kagi/SearXNG) are site-admin only')
  }
}

function canonicalizeCustomHeaders(headers?: Record<string, string> | null): string {
  if (!headers) return '{}'
  const entries = Object.entries(headers)
    .map(([k, v]) => [k.trim(), typeof v === 'string' ? v.trim() : ''] as const)
    .filter(([k, v]) => k.length > 0 && v.length > 0)
    .sort(([a], [b]) => a.localeCompare(b))
  return JSON.stringify(Object.fromEntries(entries))
}

async function loadSiteProviderRow(
  scope: SecretScope,
  providerId: string,
  deps?: ProviderRouteDeps,
) {
  if (scope === 'site') return undefined
  const siteDbAdapter = deps?.siteDb ?? (deps?.db ? undefined : createDrizzleProviderDbAdapterForScope('site'))
  if (!siteDbAdapter) return undefined
  try {
    return await siteDbAdapter.getRow(providerId)
  } catch {
    return undefined
  }
}

function buildSanitizedForResolved(
  resolved: NonNullable<Awaited<ReturnType<typeof resolveProviderCredentials>>>,
  scope: SecretScope,
  siteRow?: Awaited<ReturnType<typeof loadSiteProviderRow>>,
): SanitizedProvider {
  const allowEnvFallback = scope === 'site'
  if (resolved.builtin || resolved.row) {
    return sanitizeProviderRecord(resolved.builtin, resolved.row, { scope, allowEnvFallback, siteRow })
  }
  return {
    scope: scope === 'site' ? 'site' : 'household',
    id: resolved.id,
    lane: resolved.lane,
    label:
      resolved.id === 'radiance-local'
        ? 'Local Radiance Stack'
        : resolved.id === 'searxng'
          ? 'SearXNG Self-Hosted Metasearch'
          : resolved.id === 'kagi'
            ? 'Kagi Search & FastGPT'
            : resolved.id,
    description: `Environment-configured endpoint (${resolved.baseUrl})`,
    runtimeApi: resolved.runtimeApi,
    baseUrl: resolved.baseUrl,
    defaultBaseUrl: resolved.baseUrl,
    authMode: resolved.authMode,
    apiKeyRequirement: resolved.apiKeyRequirement,
    isCustom: !isResearchProviderId(resolved.id),
    enabled: allowEnvFallback ? hasEnvConfigForProvider(resolved.id) : false,
    hasSecret: false,
    secretMask: resolved.apiKey ? 'env••••key' : null,
    hasEnvKey: Boolean(resolved.apiKey),
    configured: isValidProviderUrl(resolved.baseUrl, false),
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
    visionCapable: resolved.id === 'radiance-local' ? true : undefined,
    configJson: resolved.id === 'radiance-local' ? { visionCapable: true, reasoning: true } : {},
    updatedAt: null,
  }
}

async function handleListScopedProviders(
  scope: SecretScope,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  const allowEnvFallback = scope === 'site'
  const allProviders = await listSanitizedProviders({
    db: deps?.db,
    siteDb: deps?.siteDb,
    scope,
    allowEnvFallback,
  })
  const providers =
    scope === 'site' ? allProviders : allProviders.filter((p) => !isResearchProviderId(p.id))
  const capabilities = computeAiCapabilities(providers)

  return apiOk({
    scope: scope === 'site' ? 'site' : 'household',
    providers,
    byLane: {
      chat: providers.filter((p) => p.lane === 'chat' && !isResearchProviderId(p.id)),
      decision: providers.filter((p) => p.lane === 'decision'),
      stt: providers.filter((p) => p.lane === 'stt'),
      voice: providers.filter((p) => p.lane === 'voice'),
    },
    customEndpoints: providers.filter((p) => p.isCustom),
    capabilities,
  })
}

async function handleGetScopedProvider(
  scope: SecretScope,
  idParam: string,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  const id = idParam.trim().toLowerCase()
  assertScopeAllowsProviderId(scope, id)
  const allowEnvFallback = scope === 'site'
  const builtin = findBuiltinProvider(id)
  const dbAdapter = deps?.db ?? createDrizzleProviderDbAdapterForScope(scope)
  const row = await dbAdapter.getRow(id)

  if (!builtin && !row) {
    throw new ApiError(404, `Unknown AI provider: ${id}`)
  }

  const siteRow = await loadSiteProviderRow(scope, id, deps)

  return apiOk({
    provider: sanitizeProviderRecord(builtin, row, { scope, allowEnvFallback, siteRow }),
  })
}

async function handlePutScopedProvider(
  scope: SecretScope,
  idParam: string,
  request: Request,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  const id = idParam.trim().toLowerCase()
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
    throw new ApiError(400, 'Provider ID must contain lowercase letters, numbers, and hyphens only')
  }
  assertScopeAllowsProviderId(scope, id)

  const allowEnvFallback = scope === 'site'
  const body = await parseJsonBody(request, UpsertProviderSchema)
  const builtin = findBuiltinProvider(id)
  const dbAdapter = deps?.db ?? createDrizzleProviderDbAdapterForScope(scope)
  const existing = await dbAdapter.getRow(id)

  const lane = body.lane ?? existing?.lane ?? builtin?.lane
  if (!lane) {
    throw new ApiError(400, 'lane (chat | decision | stt | voice) is required for custom endpoints')
  }

  const label =
    body.label ??
    existing?.label ??
    builtin?.label ??
    (id === 'radiance-local' ? 'Local Radiance Stack' : id)
  const runtimeApi =
    body.runtimeApi ??
    existing?.runtimeApi ??
    builtin?.runtimeApi ??
    (lane === 'chat'
      ? 'openai-completions'
      : lane === 'decision'
        ? 'systemone'
        : lane === 'stt'
          ? 'openai-whisper'
          : 'openai-tts')

  const rawBaseUrl = (
    body.baseUrl ??
    existing?.baseUrl ??
    (allowEnvFallback ? getEnvBaseUrlForProvider(id) : null) ??
    builtin?.defaultBaseUrl ??
    ''
  ).trim()
  const baseUrl =
    rawBaseUrl &&
    (runtimeApi === 'google-interactions' ||
      runtimeApi === 'google-generative-ai' ||
      id === 'google-ai-ultra' ||
      id === 'google')
      ? normalizeGoogleBaseUrl(rawBaseUrl)
      : rawBaseUrl
  if (!builtin && !baseUrl) {
    throw new ApiError(400, 'baseUrl is required for custom endpoints')
  }

  const isCustom = body.isCustom ?? existing?.isCustom ?? !builtin
  const oauthOnly = isOAuthOnlyChatProvider(builtin?.lane === 'chat' ? builtin : undefined)
  const authMode = oauthOnly
    ? 'oauth'
    : (body.authMode ?? existing?.authMode ?? (builtin?.apiKey === 'optional' ? 'none' : 'api-key'))
  const enabled = body.enabled ?? existing?.enabled ?? true

  let encryptedSecret = existing?.encryptedSecret ?? null
  let secretMask = existing?.secretMask ?? null

  if (body.clearSecret) {
    encryptedSecret = null
    secretMask = null
  } else if (typeof body.apiKey === 'string' && body.apiKey.trim().length > 0) {
    const enc = encryptProviderSecret(body.apiKey, scope)
    encryptedSecret = enc.encryptedSecret
    secretMask = enc.secretMask
  }

  const clearOAuthMetadata = Boolean(body.clearSecret) || authMode !== 'oauth'
  const oauthAccountEmail = clearOAuthMetadata ? null : (existing?.oauthAccountEmail ?? null)
  const oauthExpiresAt = clearOAuthMetadata ? null : (existing?.oauthExpiresAt ?? null)

  const mergedConfig: NonNullable<typeof aiProviders.$inferInsert.configJson> = {
    ...(existing?.configJson ?? {}),
    ...(body.configJson ?? {}),
  }
  if (body.modelIds !== undefined) mergedConfig.modelIds = body.modelIds
  if (body.defaultModel !== undefined) mergedConfig.defaultModel = body.defaultModel
  if (body.defaultVoice !== undefined) mergedConfig.defaultVoice = body.defaultVoice
  if (body.visionCapable !== undefined) mergedConfig.visionCapable = body.visionCapable
  if (body.reasoning !== undefined) mergedConfig.reasoning = body.reasoning
  if (body.maxParallel !== undefined) mergedConfig.maxParallel = body.maxParallel
  if (body.vocabularyPrompt !== undefined) mergedConfig.vocabularyPrompt = body.vocabularyPrompt
  if (body.customHeaders !== undefined) mergedConfig.customHeaders = body.customHeaders
  if (body.customCaPem !== undefined) mergedConfig.customCaPem = body.customCaPem

  // App OAuth client (Google AI Ultra Desktop-app client): Site Admin only.
  const oauthCfg = mergedConfig as typeof mergedConfig & OAuthClientConfigFields
  if (scope !== 'site') {
    if (
      body.oauthClientId !== undefined ||
      body.oauthClientSecret !== undefined ||
      body.clearOAuthClient ||
      body.configJson?.oauthClientId !== undefined
    ) {
      throw new ApiError(403, 'OAuth app client credentials can only be configured in Site Admin › AI Providers.')
    }
    delete oauthCfg.oauthClientId
    delete oauthCfg.oauthClientSecretEncrypted
    delete oauthCfg.oauthClientSecretMask
  } else {
    // Never let a raw configJson payload smuggle in ciphertext/mask fields.
    const previousClient = readOAuthClientConfig(existing?.configJson)
    oauthCfg.oauthClientSecretEncrypted = previousClient.oauthClientSecretEncrypted
    oauthCfg.oauthClientSecretMask = previousClient.oauthClientSecretMask
    if (body.clearOAuthClient) {
      delete oauthCfg.oauthClientId
      delete oauthCfg.oauthClientSecretEncrypted
      delete oauthCfg.oauthClientSecretMask
    }
    if (body.oauthClientId !== undefined) {
      const nextId = body.oauthClientId?.trim()
      if (nextId) oauthCfg.oauthClientId = nextId
      else delete oauthCfg.oauthClientId
    }
    if (body.oauthClientSecret !== undefined) {
      const nextSecret = body.oauthClientSecret?.trim()
      if (nextSecret) {
        const enc = encryptProviderSecret(nextSecret, scope)
        oauthCfg.oauthClientSecretEncrypted = enc.encryptedSecret
        oauthCfg.oauthClientSecretMask = enc.secretMask
      } else {
        delete oauthCfg.oauthClientSecretEncrypted
        delete oauthCfg.oauthClientSecretMask
      }
    }
    if (!oauthCfg.oauthClientSecretEncrypted) {
      delete oauthCfg.oauthClientSecretEncrypted
      delete oauthCfg.oauthClientSecretMask
    }
  }

  const customHeadersChanged =
    Boolean(existing) &&
    (body.customHeaders !== undefined || body.configJson?.customHeaders !== undefined) &&
    canonicalizeCustomHeaders(mergedConfig.customHeaders) !==
      canonicalizeCustomHeaders(existing?.configJson?.customHeaders)

  const credentialsOrEndpointChanged =
    !existing ||
    Boolean(body.clearSecret) ||
    (typeof body.apiKey === 'string' && body.apiKey.trim().length > 0) ||
    (body.baseUrl !== undefined && baseUrl !== existing.baseUrl.trim()) ||
    (body.runtimeApi !== undefined && runtimeApi.trim() !== existing.runtimeApi.trim()) ||
    (body.authMode !== undefined && authMode !== existing.authMode) ||
    (body.lane !== undefined && lane !== existing.lane) ||
    customHeadersChanged

  const verified = credentialsOrEndpointChanged ? false : Boolean(existing.verified)
  const lastTestedAt = credentialsOrEndpointChanged ? null : (existing.lastTestedAt ?? null)
  const lastTestLatencyMs = credentialsOrEndpointChanged ? null : (existing.lastTestLatencyMs ?? null)
  const lastTestMessage = credentialsOrEndpointChanged ? null : (existing.lastTestMessage ?? null)
  const lastTestError = credentialsOrEndpointChanged ? null : (existing.lastTestError ?? null)

  const saved = await dbAdapter.upsertRow({
    id,
    lane,
    label,
    runtimeApi,
    baseUrl,
    authMode,
    encryptedSecret,
    secretMask,
    oauthAccountEmail,
    oauthExpiresAt,
    isCustom,
    enabled,
    verified,
    lastTestedAt,
    lastTestLatencyMs,
    lastTestMessage,
    lastTestError,
    configJson: mergedConfig,
    updatedAt: new Date(),
  })

  const siteRow = await loadSiteProviderRow(scope, id, deps)
  const capabilities = computeAiCapabilities(
    await listSanitizedProviders({ db: dbAdapter, siteDb: deps?.siteDb, scope, allowEnvFallback }),
  )

  return apiOk({
    provider: sanitizeProviderRecord(builtin, saved, { scope, allowEnvFallback, siteRow }),
    capabilities,
  })
}

async function handleDeleteScopedProvider(
  scope: SecretScope,
  idParam: string,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  const id = idParam.trim().toLowerCase()
  assertScopeAllowsProviderId(scope, id)
  const allowEnvFallback = scope === 'site'
  const builtin = findBuiltinProvider(id)
  const dbAdapter = deps?.db ?? createDrizzleProviderDbAdapterForScope(scope)

  const deleted = await dbAdapter.deleteRow(id)
  if (!builtin && !deleted) {
    throw new ApiError(404, `Custom endpoint not found: ${id}`)
  }

  const capabilities = computeAiCapabilities(
    await listSanitizedProviders({ db: dbAdapter, siteDb: deps?.siteDb, scope, allowEnvFallback }),
  )

  return apiOk({
    deletedId: id,
    resetToBuiltin: Boolean(builtin),
    capabilities,
  })
}

async function handleTestScopedProvider(
  scope: SecretScope,
  idParam: string,
  request: Request,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  const id = idParam.trim().toLowerCase()
  assertScopeAllowsProviderId(scope, id)
  const allowEnvFallback = scope === 'site'
  const body = await parseOptionalJsonBody(request, TestProviderSchema)
  const dbAdapter = deps?.db ?? createDrizzleProviderDbAdapterForScope(scope)

  let resolved = await resolveProviderCredentials(
    id,
    {
      apiKey: body.apiKey,
      baseUrl: body.baseUrl,
      runtimeApi: body.runtimeApi,
    },
    { db: dbAdapter, scope, allowEnvFallback },
  )

  if (!resolved) {
    throw new ApiError(404, `Unknown AI provider: ${id}`)
  }

  // If testing a connected OAuth provider whose short-lived access token expired,
  // ask apps/agents to refresh it via its refresh token before running the probe!
  if (!body.apiKey?.trim() && resolved.authMode === 'oauth' && resolved.expired && resolved.hasRefresh) {
    const refreshRes = await callAgentsJson<{ ok?: boolean }>(
      `/api/oauth/${encodeURIComponent(id)}/refresh`,
      {
        method: 'POST',
        body: { scope },
        timeoutMs: 18_000,
      },
    ).catch(() => ({ ok: false }))
    if (refreshRes.ok) {
      const refreshed = await resolveProviderCredentials(
        id,
        {
          apiKey: body.apiKey,
          baseUrl: body.baseUrl,
          runtimeApi: body.runtimeApi,
        },
        { db: dbAdapter, scope, allowEnvFallback },
      )
      if (refreshed) resolved = refreshed
    }
  }

  const siteRow = await loadSiteProviderRow(scope, id, deps)
  const sanitized = buildSanitizedForResolved(resolved, scope, siteRow)
  const result = await verifyProviderConnection({
    id,
    lane: resolved.lane,
    runtimeApi: resolved.runtimeApi,
    baseUrl: resolved.baseUrl,
    apiKey: resolved.apiKey,
    authMode: resolved.authMode,
    apiKeyRequirement: resolved.apiKeyRequirement,
    expired: resolved.expired,
    oauthAccountId: resolved.oauthAccountId,
    customHeaders: resolved.customHeaders,
    defaultModel: resolved.defaultModel,
    defaultVoice: resolved.defaultVoice,
    fallbackModels: sanitized.models,
    fallbackVoices: sanitized.fallbackVoices,
  })

  const savedBaseUrl = (
    resolved.row?.baseUrl ??
    (allowEnvFallback ? getEnvBaseUrlForProvider(id) : null) ??
    resolved.builtin?.defaultBaseUrl ??
    ''
  ).trim()
  const savedRuntimeApi = (resolved.row?.runtimeApi ?? resolved.builtin?.runtimeApi ?? '').trim()

  const hasUnsavedOverride =
    Boolean(body.apiKey?.trim()) ||
    (body.baseUrl !== undefined && body.baseUrl.trim() !== savedBaseUrl) ||
    (body.runtimeApi !== undefined && body.runtimeApi.trim() !== savedRuntimeApi)

  let persisted = false
  let updatedProvider = sanitized

  if (!hasUnsavedOverride) {
    const now = new Date()
    const nextVerified = resolved.runtimeApi === 'browser-web-speech' ? false : result.ok
    const nextError = result.ok ? null : (result.error ?? result.message)
    const existing = resolved.row

    const baseConfig = existing?.configJson ?? sanitized.configJson ?? {}
    let nextConfig = baseConfig
    if (result.ok && result.source === 'live' && result.models.length > 0) {
      const liveIds = result.models.map((m) => m.id)
      const currentDefault = baseConfig.defaultModel?.trim()
      const nextDefault = currentDefault && liveIds.includes(currentDefault) ? currentDefault : liveIds[0]
      nextConfig = {
        ...baseConfig,
        modelIds: liveIds,
        defaultModel: nextDefault,
      }
    }

    const savedRow = await dbAdapter.upsertRow({
      id,
      lane: existing?.lane ?? resolved.lane,
      label: existing?.label ?? sanitized.label,
      runtimeApi: existing?.runtimeApi ?? resolved.runtimeApi,
      baseUrl: existing?.baseUrl ?? resolved.baseUrl,
      authMode: existing?.authMode ?? resolved.authMode,
      encryptedSecret: existing?.encryptedSecret ?? null,
      secretMask: existing?.secretMask ?? null,
      oauthAccountEmail: existing?.oauthAccountEmail ?? null,
      oauthExpiresAt: existing?.oauthExpiresAt ?? null,
      isCustom: existing?.isCustom ?? sanitized.isCustom,
      enabled: existing
        ? Boolean(existing.enabled)
        : allowEnvFallback
          ? hasEnvConfigForProvider(id)
          : false,
      verified: nextVerified,
      lastTestedAt: now,
      lastTestLatencyMs: result.latencyMs,
      lastTestMessage: result.message,
      lastTestError: nextError,
      configJson: nextConfig,
      updatedAt: now,
    })

    persisted = true
    updatedProvider = sanitizeProviderRecord(resolved.builtin, savedRow, { scope, allowEnvFallback, siteRow })
  }

  const capabilities = computeAiCapabilities(
    await listSanitizedProviders({ db: dbAdapter, siteDb: deps?.siteDb, scope, allowEnvFallback }),
  )

  return apiOk({
    providerId: id,
    reachable: result.ok,
    verified: updatedProvider.verified,
    persisted,
    provider: updatedProvider,
    capabilities,
    source: result.source,
    latencyMs: result.latencyMs,
    modelsCount: result.models.length,
    models: result.models.map((m) => m.id),
    modelDetails: result.models,
    message: result.message,
    error: result.error,
  })
}

async function handleScopedProviderModels(
  scope: SecretScope,
  idParam: string,
  body: z.infer<typeof ListModelsSchema>,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  const providerId = idParam.trim().toLowerCase()
  assertScopeAllowsProviderId(scope, providerId)
  const allowEnvFallback = scope === 'site'
  const dbAdapter = deps?.db ?? createDrizzleProviderDbAdapterForScope(scope)

  const resolved = await resolveProviderCredentials(
    providerId,
    {
      apiKey: body.apiKey,
      baseUrl: body.baseUrl,
      runtimeApi: body.runtimeApi,
    },
    { db: dbAdapter, scope, allowEnvFallback },
  )

  if (!resolved) {
    throw new ApiError(404, `Unknown AI provider: ${providerId}`)
  }

  const sanitized = sanitizeProviderRecord(resolved.builtin, resolved.row, {
    scope,
    allowEnvFallback,
  })
  const result = await fetchLiveProviderModels({
    providerId,
    runtimeApi: resolved.runtimeApi,
    lane: resolved.lane,
    baseUrl: resolved.baseUrl,
    apiKey: resolved.apiKey,
    customHeaders: resolved.customHeaders,
    fallbackModels: sanitized.models,
  })

  if (body.saveToConfig && result.source === 'live' && result.models.length > 0 && resolved.row) {
    try {
      const liveIds = result.models.map((m) => m.id)
      const currentDefault = resolved.row.configJson?.defaultModel?.trim()
      const nextConfig = {
        ...(resolved.row.configJson ?? {}),
        modelIds: liveIds,
        defaultModel: currentDefault && liveIds.includes(currentDefault) ? currentDefault : liveIds[0],
      }
      await dbAdapter.upsertRow({
        ...resolved.row,
        configJson: nextConfig,
        updatedAt: new Date(),
      })
    } catch {
      // Non-fatal
    }
  }

  return apiOk({
    providerId,
    live: result.source === 'live',
    source: result.source,
    latencyMs: result.latencyMs,
    models: result.models.map((m) => m.id),
    modelDetails: result.models,
    error: result.error,
  })
}

async function handleGetScopedProviderOAuth(
  scope: SecretScope,
  idParam: string,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  const rawId = idParam.trim().toLowerCase()
  assertScopeAllowsProviderId(scope, rawId)
  const id = encodeURIComponent(rawId)
  const callAgents = deps?.callAgentsJson ?? callAgentsJson
  const res = await callAgents(`/api/oauth/${id}/status?scope=${encodeURIComponent(scope)}`, {
    method: 'GET',
    timeoutMs: 10_000,
  })

  if (!res.ok) {
    if (res.offline) {
      return apiOk({
        providerId: rawId,
        scope: scope === 'site' ? 'site' : 'household',
        signedIn: false,
        account: null,
        expiresAt: null,
        login: null,
        agentsOffline: true,
        note: res.error,
      })
    }
    return apiError(res.error ?? 'OAuth status check failed', res.status)
  }

  return apiOk({
    providerId: rawId,
    scope: scope === 'site' ? 'site' : 'household',
    ...(res.data ?? {}),
  })
}

async function handlePostScopedProviderOAuth(
  scope: SecretScope,
  idParam: string,
  request: Request,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  const rawId = idParam.trim().toLowerCase()
  assertScopeAllowsProviderId(scope, rawId)
  const body = await parseJsonBody(request, OAuthActionSchema)
  const id = encodeURIComponent(rawId)
  const callAgents = deps?.callAgentsJson ?? callAgentsJson
  const isStatus = body.action === 'status'

  const res = await callAgents(
    isStatus
      ? `/api/oauth/${id}/status?scope=${encodeURIComponent(scope)}`
      : `/api/oauth/${id}/${body.action}`,
    {
      method: isStatus ? 'GET' : 'POST',
      body: isStatus ? undefined : body.action === 'input' ? { scope, input: body.input } : { scope },
      timeoutMs: body.action === 'input' ? 30_000 : 15_000,
    },
  )

  if (!res.ok) {
    if (res.offline && isStatus) {
      return apiOk({
        providerId: rawId,
        scope: scope === 'site' ? 'site' : 'household',
        signedIn: false,
        account: null,
        expiresAt: null,
        login: null,
        agentsOffline: true,
        note: res.error,
      })
    }
    return apiError(res.error ?? `OAuth ${body.action} failed`, res.status, {
      agentsOffline: Boolean(res.offline),
    })
  }

  return apiOk({
    providerId: rawId,
    scope: scope === 'site' ? 'site' : 'household',
    action: body.action,
    ...(res.data ?? {}),
  })
}

/* ============================================================================
 * Site Admin Handlers (/api/admin/providers/**) — requireSiteAdmin(locals)
 * ============================================================================ */

export async function handleListAdminProviders(
  locals: App.Locals,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    requireSiteAdmin(locals)
    return await handleListScopedProviders(deps?.scope ?? 'site', deps)
  } catch (err) {
    return handleApiError(err, 'GET /api/admin/providers')
  }
}

export async function handleGetAdminProvider(
  locals: App.Locals,
  idParam: string,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    requireSiteAdmin(locals)
    return await handleGetScopedProvider(deps?.scope ?? 'site', idParam, deps)
  } catch (err) {
    return handleApiError(err, 'GET /api/admin/providers/[id]')
  }
}

export async function handlePutAdminProvider(
  locals: App.Locals,
  idParam: string,
  request: Request,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    requireSiteAdmin(locals)
    return await handlePutScopedProvider(deps?.scope ?? 'site', idParam, request, deps)
  } catch (err) {
    return handleApiError(err, 'PUT /api/admin/providers/[id]')
  }
}

export async function handleDeleteAdminProvider(
  locals: App.Locals,
  idParam: string,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    requireSiteAdmin(locals)
    return await handleDeleteScopedProvider(deps?.scope ?? 'site', idParam, deps)
  } catch (err) {
    return handleApiError(err, 'DELETE /api/admin/providers/[id]')
  }
}

export async function handleTestAdminProvider(
  locals: App.Locals,
  idParam: string,
  request: Request,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    requireSiteAdmin(locals)
    return await handleTestScopedProvider(deps?.scope ?? 'site', idParam, request, deps)
  } catch (err) {
    return handleApiError(err, 'POST /api/admin/providers/[id]/test')
  }
}

export async function handleAdminProviderModels(
  locals: App.Locals,
  idParam: string,
  body: z.infer<typeof ListModelsSchema>,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    requireSiteAdmin(locals)
    return await handleScopedProviderModels(deps?.scope ?? 'site', idParam, body, deps)
  } catch (err) {
    return handleApiError(err, 'POST /api/admin/providers/[id]/models')
  }
}

export async function handleGetAdminProviderOAuth(
  locals: App.Locals,
  idParam: string,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    requireSiteAdmin(locals)
    return await handleGetScopedProviderOAuth(deps?.scope ?? 'site', idParam, deps)
  } catch (err) {
    return handleApiError(err, 'GET /api/admin/providers/[id]/oauth')
  }
}

export async function handlePostAdminProviderOAuth(
  locals: App.Locals,
  idParam: string,
  request: Request,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    requireSiteAdmin(locals)
    return await handlePostScopedProviderOAuth(deps?.scope ?? 'site', idParam, request, deps)
  } catch (err) {
    return handleApiError(err, 'POST /api/admin/providers/[id]/oauth')
  }
}

/* ============================================================================
 * Household / Family Handlers (/api/household/providers/**)
 * ============================================================================ */

export async function handleListHouseholdProviders(
  locals: App.Locals,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    const { householdId } = await requireHousehold(locals)
    return await handleListScopedProviders(householdScope(householdId), deps)
  } catch (err) {
    return handleApiError(err, 'GET /api/household/providers')
  }
}

export async function handleGetHouseholdProvider(
  locals: App.Locals,
  idParam: string,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    const { householdId } = await requireHousehold(locals)
    return await handleGetScopedProvider(householdScope(householdId), idParam, deps)
  } catch (err) {
    return handleApiError(err, 'GET /api/household/providers/[id]')
  }
}

export async function handlePutHouseholdProvider(
  locals: App.Locals,
  idParam: string,
  request: Request,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    const { householdId } = await requireHouseholdAdmin(locals, deps)
    return await handlePutScopedProvider(householdScope(householdId), idParam, request, deps)
  } catch (err) {
    return handleApiError(err, 'PUT /api/household/providers/[id]')
  }
}

export async function handleDeleteHouseholdProvider(
  locals: App.Locals,
  idParam: string,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    const { householdId } = await requireHouseholdAdmin(locals, deps)
    return await handleDeleteScopedProvider(householdScope(householdId), idParam, deps)
  } catch (err) {
    return handleApiError(err, 'DELETE /api/household/providers/[id]')
  }
}

export async function handleTestHouseholdProvider(
  locals: App.Locals,
  idParam: string,
  request: Request,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    const { householdId } = await requireHouseholdAdmin(locals, deps)
    return await handleTestScopedProvider(householdScope(householdId), idParam, request, deps)
  } catch (err) {
    return handleApiError(err, 'POST /api/household/providers/[id]/test')
  }
}

export async function handleHouseholdProviderModels(
  locals: App.Locals,
  idParam: string,
  body: z.infer<typeof ListModelsSchema>,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    const { householdId } = await requireHouseholdAdmin(locals, deps)
    return await handleScopedProviderModels(householdScope(householdId), idParam, body, deps)
  } catch (err) {
    return handleApiError(err, 'POST /api/household/providers/[id]/models')
  }
}

export async function handleGetHouseholdProviderOAuth(
  locals: App.Locals,
  idParam: string,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    const { householdId } = await requireHouseholdAdmin(locals, deps)
    return await handleGetScopedProviderOAuth(householdScope(householdId), idParam, deps)
  } catch (err) {
    return handleApiError(err, 'GET /api/household/providers/[id]/oauth')
  }
}

export async function handlePostHouseholdProviderOAuth(
  locals: App.Locals,
  idParam: string,
  request: Request,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    const { householdId } = await requireHouseholdAdmin(locals, deps)
    return await handlePostScopedProviderOAuth(householdScope(householdId), idParam, request, deps)
  } catch (err) {
    return handleApiError(err, 'POST /api/household/providers/[id]/oauth')
  }
}

/* ============================================================================
 * Family Capabilities & Voice / STT / TTS Endpoints (Strictly Household-Scoped)
 * ============================================================================ */

export async function handleGetAiCapabilities(
  locals: App.Locals,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    requireUser(locals)
    let householdId = locals.householdId
    if (!householdId && !deps?.db && !deps?.scope) {
      try {
        const resolved = await requireHousehold(locals)
        householdId = resolved.householdId
      } catch {
        householdId = null
      }
    }

    const scope = deps?.scope
      ? deps.scope
      : householdId
        ? householdScope(householdId)
        : null

    if (!scope) {
      return apiOk({ capabilities: createDefaultAiCapabilities() })
    }

    const providers = await listSanitizedProviders({
      db: deps?.db,
      scope,
      allowEnvFallback: false,
    })
    return apiOk({
      capabilities: computeAiCapabilities(providers),
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/ai/capabilities')
  }
}

export async function handlePostVoiceSession(
  locals: App.Locals,
  request: Request,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    const { householdId } = await requireHousehold(locals)
    const scope = householdScope(householdId)
    const parsedBody = await parseOptionalJsonBody(request, VoiceSessionSchema)
    const body = { ...parsedBody, agentId: sanitizeInteractiveAgentId(parsedBody.agentId) }
    const providers = await listSanitizedProviders({
      db: deps?.db,
      scope,
      allowEnvFallback: false,
    })
    const capabilities = computeAiCapabilities(providers)

    if (!capabilities.voiceReady) {
      return apiError(
        'Voice mode is not configured and verified for your family. Enable and test a Realtime voice provider or STT + TTS + Chat pipeline under Settings › Family AI Providers.',
        503,
        { code: 'VOICE_NOT_READY', capabilities },
      )
    }

    if (body.mode === 'modular' && !capabilities.modularVoiceReady) {
      return apiError(
        'Modular voice pipeline requires enabled, configured, and verified STT, TTS, and Chat providers.',
        503,
        { code: 'MODULAR_VOICE_NOT_READY', capabilities },
      )
    }

    const clientTimeZone =
      body.timeZone ?? body.timezone ?? request.headers.get('x-timezone')?.trim() ?? undefined
    const callAgents = deps?.callAgentsJson ?? callAgentsJson
    const remote = await callAgents<Record<string, unknown>>('/api/ai/voice/session', {
      method: 'POST',
      body: {
        ...body,
        ...(clientTimeZone ? { timeZone: clientTimeZone } : {}),
        householdId,
        scope,
      },
      timeoutMs: 15_000,
    })

    if (remote.ok && remote.data) {
      if (remote.data.ok === false) {
        return apiError(
          String(remote.data.error ?? 'Voice session unavailable'),
          503,
          { ...remote.data, capabilities },
        )
      }

      const wsUrl =
        typeof remote.data.websocketUrl === 'string'
          ? remote.data.websocketUrl
          : typeof remote.data.realtimeUrl === 'string'
            ? remote.data.realtimeUrl
            : typeof remote.data.wsUrl === 'string'
              ? remote.data.wsUrl
              : undefined

      const secret =
        typeof remote.data.clientSecret === 'string' && remote.data.clientSecret.trim().length > 0
          ? remote.data.clientSecret.trim()
          : typeof remote.data.ephemeralToken === 'string' && remote.data.ephemeralToken.trim().length > 0
            ? remote.data.ephemeralToken.trim()
            : undefined

      if (remote.data.mode === 'realtime' && !secret) {
        return apiError(
          'Realtime voice session did not return a valid client secret token.',
          503,
          { code: 'REALTIME_SECRET_MISSING', capabilities },
        )
      }

      return apiOk({
        ...remote.data,
        ...(wsUrl ? { websocketUrl: wsUrl, realtimeUrl: wsUrl, wsUrl } : {}),
        ...(secret ? { clientSecret: secret, ephemeralToken: secret } : {}),
        sttAvailable:
          typeof remote.data.sttAvailable === 'boolean'
            ? remote.data.sttAvailable
            : capabilities.sttReady,
        ttsAvailable:
          typeof remote.data.ttsAvailable === 'boolean'
            ? remote.data.ttsAvailable
            : capabilities.ttsReady,
        endpoints: remote.data.endpoints ?? {
          transcribe: '/api/ai/transcribe',
          chat: '/api/ai/chat',
          turn: `/api/agents/${body.agentId}/turn`,
          speak: '/api/ai/speak',
        },
        via: 'agents',
      })
    }

    if (!remote.offline) {
      return apiError(
        remote.error ?? 'Voice session unavailable',
        remote.status >= 400 ? remote.status : 503,
        { ...(remote.data ?? {}), capabilities },
      )
    }

    // Agents service is offline: only allow verified modular fallback if modularVoiceReady is true
    if (!capabilities.modularVoiceReady) {
      return apiError(
        'Agents service is offline and no verified modular voice pipeline is available.',
        503,
        {
          agentsOffline: true,
          code: 'VOICE_NOT_READY',
          capabilities,
        },
      )
    }

    const voiceProviders = providers.filter(
      (p) => p.lane === 'voice' && p.enabled && p.configured && p.verified && p.mode === 'tts',
    )
    const sttProviders = providers.filter(
      (p) =>
        p.lane === 'stt' &&
        p.enabled &&
        p.configured &&
        p.verified &&
        p.runtimeApi !== 'browser-web-speech',
    )

    return apiOk({
      mode: 'modular',
      configured: true,
      agentId: body.agentId,
      fallbackModular: body.mode !== 'modular',
      fallbackBrowser: false,
      agentsOffline: true,
      sttAvailable: true,
      ttsAvailable: true,
      sttEndpoint: '/api/ai/transcribe',
      ttsEndpoint: '/api/ai/speak',
      message: 'Agents service offline; verified modular voice pipeline active.',
      endpoints: {
        transcribe: '/api/ai/transcribe',
        chat: '/api/ai/chat',
        speak: '/api/ai/speak',
      },
      availableVoiceProviders: voiceProviders.map((p) => ({
        id: p.id,
        label: p.label,
        mode: p.mode,
        configured: p.configured,
        verified: p.verified,
        voices: p.fallbackVoices ?? [],
      })),
      availableSttProviders: sttProviders.map((p) => ({
        id: p.id,
        label: p.label,
        configured: p.configured,
        verified: p.verified,
      })),
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/ai/voice/session')
  }
}

export async function handlePostTranscribe(
  locals: App.Locals,
  request: Request,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    const { householdId } = await requireHousehold(locals)
    const scope = householdScope(householdId)

    const upload = await readTranscribeUpload(request)
    const audioBytes = upload.audioBytes
    if (audioBytes.byteLength === 0) {
      throw new ApiError(400, 'Audio recording is empty')
    }
    const requestedProviderId = upload.providerId
    const language = upload.language
    const prompt = upload.prompt
    const audioMime = upload.mimeType || 'audio/webm'
    const audioFilename = upload.filename || 'recording.webm'

    const allProviders = await listSanitizedProviders({
      db: deps?.db,
      scope,
      allowEnvFallback: false,
    })
    const capabilities = computeAiCapabilities(allProviders)
    if (!capabilities.sttReady) {
      return apiOk({
        ok: false,
        fallbackBrowser: true,
        text: '',
        error: 'No verified server STT provider configured; fall back to browser Web Speech dictation.',
      })
    }

    if (requestedProviderId && !capabilities.selectableSttProviderIds.includes(requestedProviderId)) {
      return apiOk({
        ok: false,
        fallbackBrowser: true,
        text: '',
        error: `STT provider "${requestedProviderId}" is not enabled, configured, and verified.`,
      })
    }

    const fetchFn = deps?.fetchImpl ?? fetch
    const agentsBase = (deps?.agentsUrl ?? getAgentsUrl()).replace(/\/+$/, '')

    const effectiveProviderId = requestedProviderId || capabilities.selectableSttProviderIds[0] || ''

    // 1. Primary: proxy directly to apps/agents STT service with household scope
    try {
      const forwardForm = new FormData()
      forwardForm.append('audio', new Blob([new Uint8Array(audioBytes)], { type: audioMime }), audioFilename)
      forwardForm.append('scope', scope)
      forwardForm.append('householdId', householdId)
      if (effectiveProviderId) forwardForm.append('providerId', effectiveProviderId)
      if (language) forwardForm.append('language', language)
      if (prompt) forwardForm.append('prompt', prompt)

      const res = await fetchFn(`${agentsBase}/api/ai/transcribe`, {
        method: 'POST',
        headers: { ...getAgentsAuthHeaders() },
        body: forwardForm,
        signal: AbortSignal.timeout(30_000),
      })

      if (res.ok) {
        const json = (await res.json()) as Record<string, unknown>
        if (json.ok !== false) {
          return new Response(JSON.stringify(json), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
      }
    } catch {
      // Fall through to direct server STT provider attempt
    }

    // 2. Direct fallback using enabled, configured, and verified household STT provider
    const sttCandidates = allProviders.filter(
      (p) =>
        p.lane === 'stt' &&
        p.enabled &&
        p.runtimeApi !== 'browser-web-speech' &&
        p.configured &&
        p.verified,
    )

    const chosen =
      (requestedProviderId
        ? sttCandidates.find((p) => p.id === requestedProviderId)
        : undefined) ?? sttCandidates[0]

    if (!chosen) {
      return apiOk({
        ok: false,
        fallbackBrowser: true,
        text: '',
        error: 'No verified server STT provider configured; fall back to browser Web Speech dictation.',
      })
    }

    const creds = await resolveProviderCredentials(chosen.id, undefined, {
      db: deps?.db,
      scope,
      allowEnvFallback: false,
    })
    if (!creds) {
      return apiOk({
        ok: false,
        fallbackBrowser: true,
        text: '',
        error: 'STT provider credentials unavailable; fall back to browser Web Speech.',
      })
    }

    const model =
      chosen.configJson.defaultModel ||
      chosen.models[0]?.id ||
      'whisper-1'

    const result = await transcribeAudio({
      api: creds.runtimeApi as SttProviderApi,
      baseUrl: creds.baseUrl,
      apiKey: creds.apiKey,
      customHeaders: creds.customHeaders,
      model,
      audio: audioBytes,
      mimeType: audioMime,
      filename: audioFilename,
      language,
      vocabularyPrompt: prompt || chosen.configJson.vocabularyPrompt,
    })

    if (!result.ok) {
      return apiOk({
        ok: false,
        fallbackBrowser: true,
        provider: chosen.id,
        latencyMs: result.latencyMs,
        error: result.error ?? 'Transcription failed',
      })
    }

    return apiOk({
      text: result.text,
      provider: chosen.id,
      model,
      latencyMs: result.latencyMs,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/ai/transcribe')
  }
}

export async function handlePostSpeak(
  locals: App.Locals,
  request: Request,
  deps?: ProviderRouteDeps,
): Promise<Response> {
  try {
    const { householdId } = await requireHousehold(locals)
    const scope = householdScope(householdId)
    const body = await parseJsonBody(request, SpeakSchema)

    const allProviders = await listSanitizedProviders({
      db: deps?.db,
      scope,
      allowEnvFallback: false,
    })
    const capabilities = computeAiCapabilities(allProviders)
    const ttsCandidates = allProviders.filter(
      (p) =>
        p.lane === 'voice' &&
        p.enabled &&
        p.mode === 'tts' &&
        p.configured &&
        p.verified,
    )

    if (!capabilities.ttsReady || (body.providerId && !ttsCandidates.some((p) => p.id === body.providerId))) {
      return apiError(
        'No verified server TTS provider configured. Enable and test ElevenLabs, OpenAI TTS, or Local TTS in Settings › Family AI Providers.',
        503,
        { fallbackBrowser: true },
      )
    }

    const fetchFn = deps?.fetchImpl ?? fetch
    const agentsBase = (deps?.agentsUrl ?? getAgentsUrl()).replace(/\/+$/, '')

    const forwardBody = {
      ...body,
      scope,
      householdId,
      ...(body.providerId ? {} : ttsCandidates[0]?.id ? { providerId: ttsCandidates[0].id } : {}),
    }

    // 1. Primary: stream directly from apps/agents TTS endpoint
    try {
      const res = await fetchFn(`${agentsBase}/api/ai/speak`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAgentsAuthHeaders() },
        body: JSON.stringify(forwardBody),
        signal: AbortSignal.timeout(30_000),
      })

      if (res.ok && res.body) {
        const mime = res.headers.get('content-type') || 'audio/mpeg'
        if (mime.startsWith('audio/')) {
          return new Response(res.body, {
            status: 200,
            headers: {
              'Content-Type': mime,
              'Cache-Control': 'no-store',
            },
          })
        }
      }
    } catch {
      // Fall through to direct TTS provider synthesis
    }

    // 2. Direct fallback using enabled, configured, and verified household TTS provider
    const chosen =
      (body.providerId ? ttsCandidates.find((p) => p.id === body.providerId) : undefined) ??
      ttsCandidates[0]

    if (!chosen) {
      return apiError(
        'No verified server TTS provider configured. Enable and test ElevenLabs, OpenAI TTS, or Local TTS in Settings › Family AI Providers.',
        503,
        { fallbackBrowser: true },
      )
    }

    const creds = await resolveProviderCredentials(chosen.id, undefined, {
      db: deps?.db,
      scope,
      allowEnvFallback: false,
    })
    if (!creds) {
      return apiError('TTS provider credentials not found', 503, { fallbackBrowser: true })
    }

    const api = creds.runtimeApi === 'elevenlabs-tts' ? 'elevenlabs-tts' : 'openai-tts'
    const model =
      body.model ||
      chosen.configJson.defaultModel ||
      chosen.models[0]?.id ||
      (api === 'elevenlabs-tts' ? 'eleven_flash_v2_5' : 'gpt-4o-mini-tts')
    const voice =
      body.voice ||
      chosen.configJson.defaultVoice ||
      chosen.fallbackVoices?.[0] ||
      'coral'

    const synth = await synthesizeSpeech({
      api,
      baseUrl: creds.baseUrl,
      apiKey: creds.apiKey,
      customHeaders: creds.customHeaders,
      model,
      voice,
      text: body.text,
    })

    if (!synth.ok || !synth.audio || synth.audio.byteLength === 0) {
      return apiError(synth.error ?? 'Speech synthesis failed', 502, { fallbackBrowser: true })
    }

    return new Response(Buffer.from(synth.audio), {
      status: 200,
      headers: {
        'Content-Type': synth.mimeType ?? 'audio/mpeg',
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/ai/speak')
  }
}
