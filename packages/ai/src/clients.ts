import type { DecisionProviderApi, ProviderModelInfo, SttProviderApi, VoiceProviderApi } from './providers'

export function isValidProviderUrl(url: string | null | undefined, allowWs = false): boolean {
  const trimmed = url?.trim() ?? ''
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    if (!parsed.hostname) return false
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return true
    if (allowWs && (parsed.protocol === 'ws:' || parsed.protocol === 'wss:')) return true
    return false
  } catch {
    return false
  }
}

export function sanitizeCustomHeaders(
  customHeaders?: Record<string, string> | null,
  options?: { omitContentType?: boolean },
): Record<string, string> {
  if (!customHeaders) return {}
  const sanitized: Record<string, string> = {}
  for (const [rawKey, rawValue] of Object.entries(customHeaders)) {
    const key = rawKey.trim()
    const value = typeof rawValue === 'string' ? rawValue.trim() : ''
    if (!key || !value) continue
    if (options?.omitContentType && key.toLowerCase() === 'content-type') continue
    sanitized[key] = value
  }
  return sanitized
}

export function hasValidCustomHeaders(customHeaders?: Record<string, string> | null): boolean {
  if (!customHeaders) return false
  return Object.entries(customHeaders).some(
    ([k, v]) => k.trim().length > 0 && typeof v === 'string' && v.trim().length > 0,
  )
}

export interface ModelListResult {
  ok: boolean
  models: ProviderModelInfo[]
  latencyMs: number
  error?: string
}

const NON_CHAT_MODEL_RE =
  /(?:^|[-_/])(imagine-image|imagine-video|dall-e|gpt-image|sora|tts|whisper|transcribe|embedding|moderation|omni-moderation|realtime|audio-preview|babbage|davinci)(?:$|[-_/.0-9])/i

function extractDecimalVersion(id: string): number | null {
  const m = id.match(/(?:^|[-_/])(\d+\.\d+)(?=$|[-_/])/)
  return m ? Number.parseFloat(m[1]!) : null
}

function compareModelIdsDesc(a: string, b: string): number {
  const va = extractDecimalVersion(a)
  const vb = extractDecimalVersion(b)
  if (va !== null && vb !== null && va !== vb) {
    return vb - va
  }
  return b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' })
}

/**
 * Discovers live models from any OpenAI-compatible `/v1/models` endpoint (xAI, OpenAI,
 * DeepSeek, Meta, Local Radiance stack, Ollama, vLLM).
 */
export async function listOpenAICompatModels(params: {
  baseUrl: string
  apiKey?: string | null
  customHeaders?: Record<string, string>
  lane?: 'chat' | 'decision' | 'stt' | 'voice'
  timeoutMs?: number
}): Promise<ModelListResult> {
  const started = Date.now()
  const base = params.baseUrl.replace(/\/+$/, '')
  const url = `${base}/models`
  const headers: Record<string, string> = {
    ...sanitizeCustomHeaders(params.customHeaders),
    Accept: 'application/json',
  }
  if (params.apiKey) headers.Authorization = `Bearer ${params.apiKey}`

  try {
    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(params.timeoutMs ?? 8000),
    })
    const latencyMs = Date.now() - started
    if (!res.ok) {
      return { ok: false, models: [], latencyMs, error: `HTTP ${res.status} ${res.statusText}` }
    }
    const body = (await res.json()) as { data?: Array<{ id: string; owned_by?: string }> }
    const rawModels: ProviderModelInfo[] = (body.data ?? [])
      .filter((m) => typeof m?.id === 'string')
      .map((m) => ({
        id: m.id,
        label: m.id,
        detail: m.owned_by ? `owned by ${m.owned_by}` : undefined,
      }))
      .sort((a, b) => compareModelIdsDesc(a.id, b.id))

    const filtered =
      params.lane === 'chat'
        ? rawModels.filter((m) => !NON_CHAT_MODEL_RE.test(m.id))
        : rawModels
    const models = filtered.length > 0 ? filtered : rawModels
    return { ok: true, models, latencyMs }
  } catch (error) {
    return {
      ok: false,
      models: [],
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/* ============================================================================
 * Google AI (Gemini API key) & Google AI Ultra plan (OAuth Bearer) discovery + probes
 * ============================================================================ */

export const GOOGLE_GENERATIVE_LANGUAGE_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

interface GoogleModelWire {
  name?: string
  baseModelId?: string
  displayName?: string
  description?: string
  inputTokenLimit?: number
  outputTokenLimit?: number
  supportedGenerationMethods?: string[]
  thinking?: boolean
}

/** Gemini API models that are not chat/vision text generators (embeddings, media generation, live audio...). */
const NON_CHAT_GOOGLE_MODEL_RE =
  /(?:^|[-_/])(embedding|embed|aqa|imagen|veo|lyria|tts|native-audio|audio-dialog|live|image-generation|image-preview|computer-use|robotics|learnlm)(?:$|[-_/.0-9])/i

const GOOGLE_TIER_RANK: Array<[RegExp, number]> = [
  [/(?:^|-)ultra(?:$|-)/i, 0],
  [/(?:^|-)pro(?:$|-)/i, 1],
  [/(?:^|-)flash-lite(?:$|-)/i, 3],
  [/(?:^|-)flash(?:$|-)/i, 2],
  [/(?:^|-)nano(?:$|-)/i, 4],
]

function googleFamilyRank(id: string): number {
  if (/^gemini-/i.test(id)) return 0
  if (/^gemma-/i.test(id)) return 1
  return 2
}

function googleVersion(id: string): number | null {
  const m = id.match(/^(?:gemini|gemma)-(\d+(?:\.\d+)?)/i)
  return m ? Number.parseFloat(m[1]!) : extractDecimalVersion(id)
}

function googleTierRank(id: string): number {
  for (const [re, rank] of GOOGLE_TIER_RANK) if (re.test(id)) return rank
  return 5
}

function googleStabilityRank(id: string): number {
  if (/(?:^|-)(exp|experimental)(?:$|-)/i.test(id)) return 2
  if (/(?:^|-)preview(?:$|-)/i.test(id)) return 1
  return 0
}

/**
 * Newest-first ordering for Gemini model ids with decimal-aware versions, e.g.
 * `gemini-3-pro-preview` > `gemini-2.5-pro` > `gemini-2.5-flash` > `gemini-2.5-flash-lite` > `gemini-2.0-flash`.
 */
export function compareGoogleModelIdsDesc(a: string, b: string): number {
  const fa = googleFamilyRank(a)
  const fb = googleFamilyRank(b)
  if (fa !== fb) return fa - fb
  const va = googleVersion(a)
  const vb = googleVersion(b)
  if (va !== null && vb !== null && va !== vb) return vb - va
  if (va !== null && vb === null) return -1
  if (va === null && vb !== null) return 1
  const ta = googleTierRank(a)
  const tb = googleTierRank(b)
  if (ta !== tb) return ta - tb
  const sa = googleStabilityRank(a)
  const sb = googleStabilityRank(b)
  if (sa !== sb) return sa - sb
  return b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' })
}

/** Builds auth headers for Google Generative Language: `x-goog-api-key` for API keys, Bearer for OAuth. */
export function googleAuthHeaders(params: { apiKey?: string | null; accessToken?: string | null }): Record<string, string> {
  const headers: Record<string, string> = {}
  const accessToken = params.accessToken?.trim()
  const apiKey = params.apiKey?.trim()
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  else if (apiKey) headers['x-goog-api-key'] = apiKey
  return headers
}

export function normalizeGoogleBaseUrl(baseUrl?: string | null): string {
  return (baseUrl?.trim() || GOOGLE_GENERATIVE_LANGUAGE_BASE_URL)
    .replace(/\/+$/, '')
    .replace(/\/interactions$/i, '')
}

/**
 * Discovers live Gemini chat/vision models via `GET {baseUrl}/models` using either a Gemini API key
 * (`x-goog-api-key`) or a Google OAuth access token (Bearer, e.g. Google AI Ultra plan). Only
 * `generateContent`-capable text models are kept, the `models/` prefix is stripped, and results are
 * sorted newest-first. Upstream JSON errors are surfaced verbatim via `formatUpstreamError`.
 */
export async function listGoogleModels(params: {
  apiKey?: string | null
  accessToken?: string | null
  baseUrl?: string | null
  customHeaders?: Record<string, string>
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<ModelListResult> {
  const started = Date.now()
  const base = normalizeGoogleBaseUrl(params.baseUrl)
  const auth = googleAuthHeaders(params)
  if (!auth.Authorization && !auth['x-goog-api-key']) {
    return { ok: false, models: [], latencyMs: 0, error: 'A Gemini API key or Google OAuth access token is required' }
  }
  const headers: Record<string, string> = {
    ...sanitizeCustomHeaders(params.customHeaders),
    ...auth,
    Accept: 'application/json',
  }
  const doFetch = params.fetchImpl ?? fetch
  const wire: GoogleModelWire[] = []

  try {
    let pageToken: string | undefined
    for (let page = 0; page < 10; page++) {
      const url = new URL(`${base}/models`)
      url.searchParams.set('pageSize', '1000')
      if (pageToken) url.searchParams.set('pageToken', pageToken)
      const res = await doFetch(url, {
        headers,
        signal: AbortSignal.timeout(params.timeoutMs ?? 8000),
      })
      if (!res.ok) {
        return {
          ok: false,
          models: [],
          latencyMs: Date.now() - started,
          error: formatUpstreamError(res.status, await res.text().catch(() => '')),
        }
      }
      const body = (await res.json()) as { models?: GoogleModelWire[]; nextPageToken?: string }
      wire.push(...(body.models ?? []))
      pageToken = body.nextPageToken?.trim() || undefined
      if (!pageToken) break
    }
  } catch (error) {
    return {
      ok: false,
      models: [],
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    }
  }

  const seen = new Set<string>()
  const models: ProviderModelInfo[] = []
  for (const m of wire) {
    const id = (m.name ?? '').replace(/^models\//, '').trim()
    if (!id || seen.has(id)) continue
    const methods = m.supportedGenerationMethods ?? []
    if (methods.length > 0 && !methods.includes('generateContent')) continue
    if (NON_CHAT_GOOGLE_MODEL_RE.test(id)) continue
    seen.add(id)
    const isGemini = /^gemini-/i.test(id)
    const reasoning = typeof m.thinking === 'boolean' ? m.thinking : /gemini-(2\.5|[3-9])|thinking/i.test(id)
    models.push({
      id,
      label: m.displayName?.trim() || id,
      contextWindow: typeof m.inputTokenLimit === 'number' && m.inputTokenLimit > 0 ? m.inputTokenLimit : undefined,
      vision: isGemini || /gemma-3/i.test(id),
      reasoning,
      supportedEfforts: reasoning ? ['off', 'low', 'medium', 'high'] : undefined,
      detail: m.description?.trim() ? m.description.trim().slice(0, 160) : undefined,
    })
  }
  models.sort((a, b) => compareGoogleModelIdsDesc(a.id, b.id))
  return { ok: true, models, latencyMs: Date.now() - started }
}

export interface GoogleProbeResult {
  ok: boolean
  latencyMs: number
  models: ProviderModelInfo[]
  source: 'live' | 'catalog'
  message: string
  error?: string
}

/**
 * Real live connection probe for Google AI:
 * - `google` (Gemini API key): authenticated `GET /models` listing.
 * - `google-ai-ultra` (OAuth Bearer access token): `GET /models`; when the per-user-quota token
 *   cannot list models, falls back to a 1-token `POST /interactions:createPerUserQuota` ping.
 */
export async function probeGoogleConnection(params: {
  mode: 'api-key' | 'oauth'
  apiKey?: string | null
  accessToken?: string | null
  baseUrl?: string | null
  model?: string | null
  customHeaders?: Record<string, string>
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<GoogleProbeResult> {
  const started = Date.now()
  const base = normalizeGoogleBaseUrl(params.baseUrl)
  const listing = await listGoogleModels({
    apiKey: params.mode === 'api-key' ? params.apiKey : null,
    accessToken: params.mode === 'oauth' ? params.accessToken : null,
    baseUrl: base,
    customHeaders: params.customHeaders,
    timeoutMs: params.timeoutMs,
    fetchImpl: params.fetchImpl,
  })
  const label = params.mode === 'oauth' ? 'Google AI Ultra OAuth' : 'Gemini API key'
  if (listing.ok && listing.models.length > 0) {
    return {
      ok: true,
      latencyMs: listing.latencyMs,
      models: listing.models,
      source: 'live',
      message: `Connected in ${listing.latencyMs}ms (${label} verified, ${listing.models.length} models available)`,
    }
  }
  if (params.mode === 'api-key') {
    const error = listing.error ?? 'Gemini API returned no chat-capable models for this key'
    return { ok: false, latencyMs: listing.latencyMs, models: [], source: 'catalog', message: `Connection failed: ${error}`, error }
  }

  const model = params.model?.trim()
  if (!model) {
    const error = listing.error ?? 'Could not list Google AI Ultra models; pick a model and test again'
    return { ok: false, latencyMs: listing.latencyMs, models: [], source: 'catalog', message: `Connection failed: ${error}`, error }
  }

  try {
    const doFetch = params.fetchImpl ?? fetch
    const res = await doFetch(`${base}/interactions:createPerUserQuota`, {
      method: 'POST',
      headers: {
        ...sanitizeCustomHeaders(params.customHeaders),
        ...googleAuthHeaders({ accessToken: params.accessToken }),
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        model,
        store: false,
        stream: true,
        generation_config: { max_output_tokens: 1 },
        input: [{ type: 'user_input', content: [{ type: 'text', text: 'ping' }] }],
      }),
      signal: AbortSignal.timeout(params.timeoutMs ?? 10_000),
    })
    const latencyMs = Date.now() - started
    if (!res.ok) {
      const rawBody = await res.text().catch(() => '')
      let error = formatUpstreamError(res.status, rawBody)
      if (res.status === 404 && /method not found|not_found/i.test(`${error} ${rawBody}`)) {
        error = `${error} — Google AI Ultra OAuth requires a Google partner-allowlisted OAuth client for :createPerUserQuota. For self-hosted setups, use the Google AI (Gemini API) provider with an API key instead.`
      }
      return { ok: false, latencyMs, models: [], source: 'catalog', message: `Connection failed: ${error}`, error }
    }
    await res.body?.cancel().catch(() => undefined)
    return {
      ok: true,
      latencyMs,
      models: [],
      source: 'catalog',
      message: `Connected in ${latencyMs}ms (${label} verified via ${model} interaction probe)`,
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    return { ok: false, latencyMs: Date.now() - started, models: [], source: 'catalog', message: `Connection failed: ${error}`, error }
  }
}

export type DecisionQuestion =
  | { id: string; kind: 'choice'; prompt: string; options: string[]; criteria?: Record<string, string> }
  | { id: string; kind: 'score'; prompt: string; min?: number; max?: number; criteria?: string[] }
  | { id: string; kind: 'noul'; prompt: string; criteria?: { true: string; false: string } }
  | { id: string; kind: 'box'; prompt: string }

export interface DecisionQueryRequest {
  api: DecisionProviderApi
  baseUrl: string
  apiKey?: string | null
  customHeaders?: Record<string, string>
  model: string
  state: { text?: string; imageUrl?: string; imageBase64?: string; imageMime?: 'image/png' | 'image/jpeg' } | string
  questions: DecisionQuestion[]
  timeoutMs?: number
}

export interface DecisionQueryResponse {
  ok: boolean
  model: string
  answers: Record<string, unknown>
  latencyMs: number
  error?: string
}

type SystemOneWireQuestion =
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'score'; instructions: string; criteria: string[] }
  | { type: 'noul'; instructions: string; criteria?: { true: string; false: string } }
  | { type: 'box'; instructions: string }

function toSystemOneQuestions(questions: readonly DecisionQuestion[]): Record<string, SystemOneWireQuestion> {
  const dict: Record<string, SystemOneWireQuestion> = {}
  for (const q of questions) {
    if (q.kind === 'choice') {
      dict[q.id] = {
        type: 'choice',
        instructions: q.prompt,
        criteria: q.criteria ?? Object.fromEntries(q.options.map((opt) => [opt, opt])),
      }
    } else if (q.kind === 'score') {
      const min = q.min ?? 1
      const max = q.max ?? 5
      const criteria =
        q.criteria ??
        Array.from({ length: Math.max(2, max - min + 1) }, (_, idx) => `Level ${min + idx}`)
      dict[q.id] = {
        type: 'score',
        instructions: q.prompt,
        criteria,
      }
    } else if (q.kind === 'noul') {
      dict[q.id] = {
        type: 'noul',
        instructions: q.prompt,
        criteria: q.criteria ?? { true: 'The statement is true', false: 'The statement is false' },
      }
    } else {
      dict[q.id] = {
        type: 'box',
        instructions: q.prompt,
      }
    }
  }
  return dict
}

/**
 * Calls a System-1 Decision AI provider (TypeSafe Jev `/systemone` or OpenAI Decisions `/decisions`)
 * answering multiple structured `choice`, `score`, `noul`, and `box` questions in parallel.
 */
export async function runDecisionQuery(req: DecisionQueryRequest): Promise<DecisionQueryResponse> {
  const started = Date.now()
  const base = req.baseUrl.replace(/\/+$/, '')
  const endpoint = req.api === 'systemone' ? `${base}/systemone` : `${base}/decisions`
  const headers: Record<string, string> = {
    ...sanitizeCustomHeaders(req.customHeaders),
    'Content-Type': 'application/json',
  }
  if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`

  // Normalize legacy placeholder Jev model names to pinned Jev 1.14.0
  const normalizedModel =
    req.api === 'systemone' && (req.model === 'jev-1' || req.model === 'jev-1-vision' || !req.model.trim())
      ? 'jev-1.14.0'
      : req.model

  let payload: Record<string, unknown>
  if (req.api === 'systemone') {
    const questionsDict = toSystemOneQuestions(req.questions)
    const hasBox = req.questions.some((q) => q.kind === 'box')
    const stateObj = typeof req.state === 'string' ? { text: req.state } : req.state
    const hasImage = Boolean(stateObj.imageBase64)

    if (hasBox || hasImage) {
      headers['TypeSafe-Danger-Zone-Images'] = 'true'
    }

    if (hasImage && stateObj.imageBase64) {
      const cleanedB64 = stateObj.imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '')
      const format = stateObj.imageMime === 'image/png' ? 'png' : 'jpg'
      const imgRef = '<image:plate>'
      payload = {
        model: normalizedModel === 'jev-latest' ? 'jev-1.14.0' : normalizedModel,
        state: stateObj.text ? `${stateObj.text}\n${imgRef}` : imgRef,
        assets: {
          [imgRef]: { type: 'image', format, data_base64: cleanedB64 },
        },
        questions: questionsDict,
      }
    } else {
      payload = {
        model: normalizedModel,
        state: typeof req.state === 'string' ? req.state : (stateObj.text ?? stateObj),
        questions: questionsDict,
      }
    }
  } else {
    payload = {
      model: normalizedModel,
      state: req.state,
      questions: req.questions,
    }
  }

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(req.timeoutMs ?? 15000),
    })
    const latencyMs = Date.now() - started
    if (!res.ok) {
      return { ok: false, model: normalizedModel, answers: {}, latencyMs, error: `HTTP ${res.status}: ${await res.text()}` }
    }
    const json = (await res.json()) as { model?: string; answers?: Record<string, unknown> }
    return {
      ok: true,
      model: json.model ?? normalizedModel,
      answers: json.answers ?? {},
      latencyMs,
    }
  } catch (error) {
    return {
      ok: false,
      model: normalizedModel,
      answers: {},
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export interface TranscribeAudioRequest {
  api: SttProviderApi
  baseUrl: string
  apiKey?: string | null
  customHeaders?: Record<string, string>
  model: string
  audio: Uint8Array
  mimeType: string
  filename?: string
  language?: string
  vocabularyPrompt?: string
}

export interface TranscribeAudioResponse {
  ok: boolean
  text: string
  latencyMs: number
  error?: string
}

/**
 * Turns an upstream error body into a concise `HTTP <status>: <message>` string, unwrapping the
 * common JSON envelopes (OpenAI/xAI `{error:{message}}`, Google `[{error:{message,status}}]`,
 * FastAPI `{detail}`, OAuth `{error, error_description}`) and falling back to the raw text.
 */
export function formatUpstreamError(status: number, rawBody: string): string {
  const trimmed = rawBody.trim()
  if (!trimmed) return `HTTP ${status}`
  try {
    let parsed = JSON.parse(trimmed) as unknown
    if (Array.isArray(parsed)) parsed = parsed[0]
    const obj = (parsed ?? {}) as {
      detail?: string | { message?: string; status?: string }
      error?: string | { message?: string; status?: string }
      error_description?: string
      message?: string
      err_msg?: string
    }
    const errorObj = typeof obj.error === 'object' && obj.error !== null ? obj.error : null
    const msg =
      (typeof obj.detail === 'string' ? obj.detail : obj.detail?.message) ??
      (typeof obj.error === 'string'
        ? obj.error_description
          ? `${obj.error}: ${obj.error_description}`
          : obj.error
        : errorObj?.message
          ? errorObj.status
            ? `${errorObj.message} (${errorObj.status})`
            : errorObj.message
          : undefined) ??
      obj.message ??
      obj.err_msg
    if (msg && msg.trim()) return `HTTP ${status}: ${msg.trim().slice(0, 240)}`
  } catch {
    // Plain text error body
  }
  return `HTTP ${status}: ${trimmed.slice(0, 240)}`
}

const ELEVENLABS_VOICE_IDS: Record<string, string> = {
  rachel: '21m00Tcm4TlvDq8ikWAM',
  drew: '29vD33N1CtxCmqQRPOHJ',
  clyde: '2EiwWnXFnvU5JabPnv8n',
  domi: 'AZnzlk1XvdvUeBnXmlld',
  dave: 'CYw3kZ02Hs0563khs1Fj',
  sarah: 'EXAVITQu4vr4xnSDxMaL',
  bella: 'EXAVITQu4vr4xnSDxMaL',
  george: 'JBFqnCBsd6RMkjVDRZzb',
  adam: 'pNInz6obpgDQGcFmaJgB',
  josh: 'TxGEqnHWrfWFTfGW9XjX',
  sam: 'yoZ06aMxZJJ28mfd3POQ',
}

function resolveElevenLabsVoiceId(voice: string): string {
  const trimmed = voice.trim()
  if (!trimmed) return ELEVENLABS_VOICE_IDS.rachel!
  return ELEVENLABS_VOICE_IDS[trimmed.toLowerCase()] ?? trimmed
}

/**
 * Transcribes spoken audio via configured STT provider (OpenAI Whisper/gpt-4o-transcribe,
 * Groq Whisper, ElevenLabs Scribe, Deepgram, or local OpenAI-compat faster-whisper/Radiance).
 */
export async function transcribeAudio(req: TranscribeAudioRequest): Promise<TranscribeAudioResponse> {
  const started = Date.now()
  const base = req.baseUrl.replace(/\/+$/, '')

  try {
    if (req.api === 'browser-web-speech') {
      return { ok: false, text: '', latencyMs: 0, error: 'browser-web-speech runs client-side in the browser.' }
    }

    const audioBytes = new Uint8Array(req.audio)

    if (req.api === 'deepgram') {
      const url = new URL(`${base}/listen`)
      url.searchParams.set('model', req.model)
      url.searchParams.set('smart_format', 'true')
      if (req.language) url.searchParams.set('language', req.language)
      const headers: Record<string, string> = {
        ...sanitizeCustomHeaders(req.customHeaders, { omitContentType: true }),
        'Content-Type': req.mimeType,
      }
      if (req.apiKey) headers.Authorization = `Token ${req.apiKey}`
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: audioBytes,
      })
      const latencyMs = Date.now() - started
      if (!res.ok) return { ok: false, text: '', latencyMs, error: formatUpstreamError(res.status, await res.text()) }
      const json = (await res.json()) as { results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> } }
      return {
        ok: true,
        text: json.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() ?? '',
        latencyMs,
      }
    }

    const form = new FormData()
    const blob = new Blob([audioBytes], { type: req.mimeType })
    form.append('file', blob, req.filename ?? 'recording.webm')
    form.append(req.api === 'elevenlabs-scribe' ? 'model_id' : 'model', req.model)
    if (req.language) {
      form.append(req.api === 'elevenlabs-scribe' ? 'language_code' : 'language', req.language)
    }
    if (req.vocabularyPrompt && req.api !== 'elevenlabs-scribe') {
      form.append('prompt', req.vocabularyPrompt)
    }

    const endpoint = req.api === 'elevenlabs-scribe' ? `${base}/speech-to-text` : `${base}/audio/transcriptions`
    const headers: Record<string, string> = sanitizeCustomHeaders(req.customHeaders, {
      omitContentType: true,
    })
    if (req.apiKey) {
      headers[req.api === 'elevenlabs-scribe' ? 'xi-api-key' : 'Authorization'] =
        req.api === 'elevenlabs-scribe' ? req.apiKey : `Bearer ${req.apiKey}`
    }

    const res = await fetch(endpoint, { method: 'POST', headers, body: form })
    const latencyMs = Date.now() - started
    if (!res.ok) {
      return { ok: false, text: '', latencyMs, error: formatUpstreamError(res.status, await res.text()) }
    }
    const json = (await res.json()) as { text?: string }
    return { ok: true, text: (json.text ?? '').trim(), latencyMs }
  } catch (error) {
    return {
      ok: false,
      text: '',
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export interface SynthesizeSpeechRequest {
  api: Exclude<VoiceProviderApi, 'xai-realtime' | 'openai-realtime'>
  baseUrl: string
  apiKey?: string | null
  customHeaders?: Record<string, string>
  model: string
  voice: string
  text: string
}

export async function synthesizeSpeech(req: SynthesizeSpeechRequest): Promise<{
  ok: boolean
  audio?: Uint8Array
  mimeType?: string
  error?: string
}> {
  const base = req.baseUrl.replace(/\/+$/, '')
  try {
    if (req.api === 'elevenlabs-tts') {
      const headers: Record<string, string> = {
        ...sanitizeCustomHeaders(req.customHeaders),
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      }
      if (req.apiKey) headers['xi-api-key'] = req.apiKey
      const voiceId = resolveElevenLabsVoiceId(req.voice)
      const res = await fetch(`${base}/text-to-speech/${encodeURIComponent(voiceId)}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: req.text, model_id: req.model }),
      })
      if (!res.ok) return { ok: false, error: formatUpstreamError(res.status, await res.text()) }
      return { ok: true, audio: new Uint8Array(await res.arrayBuffer()), mimeType: 'audio/mpeg' }
    }

    const headers: Record<string, string> = {
      ...sanitizeCustomHeaders(req.customHeaders),
      'Content-Type': 'application/json',
    }
    if (req.apiKey) headers.Authorization = `Bearer ${req.apiKey}`
    const res = await fetch(`${base}/audio/speech`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: req.model, voice: req.voice, input: req.text }),
    })
    if (!res.ok) return { ok: false, error: formatUpstreamError(res.status, await res.text()) }
    return { ok: true, audio: new Uint8Array(await res.arrayBuffer()), mimeType: 'audio/mpeg' }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
