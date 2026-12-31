import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import {
  handleDeleteAdminProvider,
  handleDeleteHouseholdProvider,
  handleGetAdminProvider,
  handleGetAiCapabilities,
  handleGetHouseholdProvider,
  handleGetHouseholdProviderOAuth,
  handleHouseholdProviderModels,
  handleListAdminProviders,
  handleListHouseholdProviders,
  handlePostHouseholdProviderOAuth,
  handlePostSpeak,
  handlePostTranscribe,
  handlePostVoiceSession,
  handlePutAdminProvider,
  handlePutHouseholdProvider,
  handleTestAdminProvider,
  handleTestHouseholdProvider,
  type ProviderRouteDeps,
} from '../src/lib/server/provider-handlers'
import {
  encryptProviderSecret,
  findBuiltinProvider,
  householdScope,
  sanitizeProviderRecord,
  type DbProviderInsert,
  type DbProviderRow,
  type ProviderDbAdapter,
} from '../src/lib/server/providers'
import { POST as postProductResearch } from '../src/routes/api/products/research/+server'
import { POST as postAiChat } from '../src/routes/api/ai/chat/+server'
import { POST as postLogsPhoto } from '../src/routes/api/logs/photo/+server'
import { POST as postMealPlanGenerate } from '../src/routes/api/meal-plan/generate/+server'
import { POST as postStoresDiscover } from '../src/routes/api/stores/discover/+server'
import { PATCH as patchHousehold } from '../src/routes/api/household/+server'
import {
  GET as getHouseholdMembers,
  POST as postHouseholdMember,
} from '../src/routes/api/household/members/+server'
import {
  DELETE as deleteHouseholdMember,
  PATCH as patchHouseholdMember,
} from '../src/routes/api/household/members/[id]/+server'
import {
  GET as getHouseholdInvites,
  POST as postHouseholdInvite,
} from '../src/routes/api/household/invites/+server'
import { POST as postAdminProviderModels } from '../src/routes/api/admin/providers/[id]/models/+server'
import { POST as postHouseholdProviderModels } from '../src/routes/api/household/providers/[id]/models/+server'
import * as dbModule from '../src/lib/server/db'
import * as storesModule from '../src/lib/server/stores'

function createFakeProviderDb(initial: DbProviderRow[] = []): {
  adapter: ProviderDbAdapter
  rows: Map<string, DbProviderRow>
} {
  const rows = new Map<string, DbProviderRow>()
  for (const r of initial) rows.set(r.id, r)

  const adapter: ProviderDbAdapter = {
    async listRows() {
      return [...rows.values()]
    },
    async getRow(id: string) {
      return rows.get(id)
    },
    async upsertRow(values: DbProviderInsert) {
      const saved: DbProviderRow = {
        id: values.id,
        lane: values.lane,
        label: values.label,
        runtimeApi: values.runtimeApi,
        baseUrl: values.baseUrl,
        authMode: values.authMode ?? 'api-key',
        encryptedSecret: values.encryptedSecret ?? null,
        secretMask: values.secretMask ?? null,
        oauthAccountEmail: values.oauthAccountEmail ?? null,
        oauthExpiresAt: values.oauthExpiresAt ?? null,
        isCustom: values.isCustom ?? false,
        enabled: values.enabled ?? true,
        verified: values.verified ?? false,
        lastTestedAt: values.lastTestedAt ?? null,
        lastTestLatencyMs: values.lastTestLatencyMs ?? null,
        lastTestMessage: values.lastTestMessage ?? null,
        lastTestError: values.lastTestError ?? null,
        configJson: values.configJson ?? {},
        updatedAt: values.updatedAt ?? new Date(),
      }
      rows.set(saved.id, saved)
      return saved
    },
    async deleteRow(id: string) {
      return rows.delete(id)
    },
  }

  return { adapter, rows }
}

const unauthLocals: App.Locals = { user: null, householdId: null, sessionToken: null }
const memberLocals: App.Locals = {
  user: {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'member@family.test',
    name: 'Member',
    isAdmin: false,
    themePreference: null,
  },
  householdId: '22222222-2222-4222-8222-222222222222',
  sessionToken: 'tok-member',
}
const adminLocals: App.Locals = {
  ...memberLocals,
  user: { ...memberLocals.user!, isAdmin: true },
}

const PROVIDER_ENV_KEYS = [
  'XAI_API_KEY',
  'OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'META_API_KEY',
  'LLAMA_API_KEY',
  'GROQ_API_KEY',
  'ELEVENLABS_API_KEY',
  'DEEPGRAM_API_KEY',
  'TYPESAFE_API_KEY',
  'TYPESAFE_BASE_URL',
  'SYSTEMONE_API_KEY',
  'RADIANCE_API_KEY',
  'RADIANCE_BASE_URL',
  'LOCAL_STT_BASE_URL',
  'LOCAL_TTS_BASE_URL',
  'KAGI_API_KEY',
  'SEARXNG_URL',
] as const

let savedEnvSnapshot: Record<string, string | undefined> = {}
let fetchSpy: ReturnType<typeof spyOn> | null = null

beforeEach(() => {
  savedEnvSnapshot = {}
  for (const key of PROVIDER_ENV_KEYS) {
    savedEnvSnapshot[key] = process.env[key]
    delete process.env[key]
  }
})

afterEach(() => {
  fetchSpy?.mockRestore()
  fetchSpy = null
  for (const [key, val] of Object.entries(savedEnvSnapshot)) {
    if (val === undefined) delete process.env[key]
    else process.env[key] = val
  }
})

describe('sanitizeProviderRecord configuration & defaults', () => {
  test('custom endpoint with authMode api-key and no secret evaluates configured: false', () => {
    const sanitized = sanitizeProviderRecord(undefined, {
      id: 'custom-openai',
      lane: 'chat',
      label: 'Custom OpenAI',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://llm.example.com/v1',
      authMode: 'api-key',
      encryptedSecret: null,
      secretMask: null,
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: true,
      enabled: true,
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })
    expect(sanitized.apiKeyRequirement).toBe('required')
    expect(sanitized.configured).toBe(false)
  })

  test('custom endpoint with authMode none requires valid non-empty baseUrl', () => {
    const emptyUrl = sanitizeProviderRecord(undefined, {
      id: 'custom-local',
      lane: 'chat',
      label: 'Local',
      runtimeApi: 'openai-completions',
      baseUrl: '',
      authMode: 'none',
      encryptedSecret: null,
      secretMask: null,
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: true,
      enabled: true,
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })
    expect(emptyUrl.configured).toBe(false)

    const validUrl = sanitizeProviderRecord(undefined, {
      id: 'custom-local',
      lane: 'chat',
      label: 'Local',
      runtimeApi: 'openai-completions',
      baseUrl: 'http://localhost:11434/v1',
      authMode: 'none',
      encryptedSecret: null,
      secretMask: null,
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: true,
      enabled: true,
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })
    expect(validUrl.configured).toBe(true)
  })

  test('optional-key built-ins require DB row or env config + valid URL, and browser-speech is never backend configured', () => {
    const localWhisperDef = findBuiltinProvider('local-whisper')!
    const unsavedLocal = sanitizeProviderRecord(localWhisperDef, undefined)
    expect(unsavedLocal.configured).toBe(false)
    expect(unsavedLocal.enabled).toBe(false)

    const browserDef = findBuiltinProvider('browser-speech')!
    const savedBrowser = sanitizeProviderRecord(browserDef, {
      id: 'browser-speech',
      lane: 'stt',
      label: 'Browser Web Speech',
      runtimeApi: 'browser-web-speech',
      baseUrl: '',
      authMode: 'none',
      encryptedSecret: null,
      secretMask: null,
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: true,
      lastTestedAt: new Date(),
      lastTestLatencyMs: 0,
      lastTestMessage: 'ok',
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })
    expect(savedBrowser.configured).toBe(false)
  })
})

describe('Admin provider CRUD, verification reset & lane probes', () => {
  test('PUT /api/admin/providers/[id] enforces auth, preserves secrets/verified on partial toggle, and resets verified on cred/URL/auth edits', async () => {
    const enc = encryptProviderSecret('sk-xai-initial-secret')
    const { adapter, rows } = createFakeProviderDb([
      {
        id: 'xai',
        lane: 'chat',
        label: 'xAI / Grok',
        runtimeApi: 'openai-completions',
        baseUrl: 'https://api.x.ai/v1',
        authMode: 'api-key',
        encryptedSecret: enc.encryptedSecret,
        secretMask: enc.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: true,
        lastTestedAt: new Date('2026-12-10T00:00:00Z'),
        lastTestLatencyMs: 42,
        lastTestMessage: 'Connected in 42ms',
        lastTestError: null,
        configJson: { defaultModel: 'grok-4' },
        updatedAt: new Date(),
      },
    ])
    const deps: ProviderRouteDeps = { db: adapter }

    // Unauth & non-admin checks
    const unauthRes = await handlePutAdminProvider(
      unauthLocals,
      'xai',
      new Request('http://localhost/api/admin/providers/xai', {
        method: 'PUT',
        body: JSON.stringify({ enabled: false }),
      }),
      deps,
    )
    expect(unauthRes.status).toBe(401)

    const memberRes = await handlePutAdminProvider(
      memberLocals,
      'xai',
      new Request('http://localhost/api/admin/providers/xai', {
        method: 'PUT',
        body: JSON.stringify({ enabled: false }),
      }),
      deps,
    )
    expect(memberRes.status).toBe(403)

    // Partial { enabled: false } preserves secret, configJson, and verified
    const disableRes = await handlePutAdminProvider(
      adminLocals,
      'xai',
      new Request('http://localhost/api/admin/providers/xai', {
        method: 'PUT',
        body: JSON.stringify({ enabled: false }),
      }),
      deps,
    )
    expect(disableRes.status).toBe(200)
    const disableBody = (await disableRes.json()) as {
      ok: boolean
      provider: { enabled: boolean; hasSecret: boolean; verified: boolean; configJson: { defaultModel?: string } }
      capabilities: { chatReady: boolean; selectableChatProviderIds: string[] }
    }
    expect(disableBody.provider.enabled).toBe(false)
    expect(disableBody.provider.hasSecret).toBe(true)
    expect(disableBody.provider.verified).toBe(true)
    expect(disableBody.provider.configJson.defaultModel).toBe('grok-4')
    expect(disableBody.capabilities.chatReady).toBe(false)
    expect(disableBody.capabilities.selectableChatProviderIds).toEqual([])
    expect(rows.get('xai')?.encryptedSecret).toBe(enc.encryptedSecret)

    // Re-enable still preserves verified
    const enableRes = await handlePutAdminProvider(
      adminLocals,
      'xai',
      new Request('http://localhost/api/admin/providers/xai', {
        method: 'PUT',
        body: JSON.stringify({ enabled: true }),
      }),
      deps,
    )
    const enableBody = (await enableRes.json()) as {
      provider: { enabled: boolean; verified: boolean }
      capabilities: { chatReady: boolean; selectableChatProviderIds: string[] }
    }
    expect(enableBody.provider.enabled).toBe(true)
    expect(enableBody.provider.verified).toBe(true)
    expect(enableBody.capabilities.chatReady).toBe(true)
    expect(enableBody.capabilities.selectableChatProviderIds).toEqual(['xai'])

    // Editing baseUrl resets verified = false and lastTest* = null
    const urlChangeRes = await handlePutAdminProvider(
      adminLocals,
      'xai',
      new Request('http://localhost/api/admin/providers/xai', {
        method: 'PUT',
        body: JSON.stringify({ baseUrl: 'https://proxy.x.ai/v1' }),
      }),
      deps,
    )
    const urlChangeBody = (await urlChangeRes.json()) as {
      provider: {
        verified: boolean
        lastTestedAt: string | null
        lastTestLatencyMs: number | null
        lastTestMessage: string | null
        lastTestError: string | null
      }
    }
    expect(urlChangeBody.provider.verified).toBe(false)
    expect(urlChangeBody.provider.lastTestedAt).toBeNull()
    expect(urlChangeBody.provider.lastTestLatencyMs).toBeNull()
    expect(urlChangeBody.provider.lastTestMessage).toBeNull()
    expect(urlChangeBody.provider.lastTestError).toBeNull()
  })

  test('GET /api/admin/providers excludes kagi and searxng from byLane.chat and returns capabilities', async () => {
    const encXai = encryptProviderSecret('sk-xai-key')
    const encKagi = encryptProviderSecret('kagi-key')
    const { adapter } = createFakeProviderDb([
      {
        id: 'xai',
        lane: 'chat',
        label: 'xAI / Grok',
        runtimeApi: 'openai-completions',
        baseUrl: 'https://api.x.ai/v1',
        authMode: 'api-key',
        encryptedSecret: encXai.encryptedSecret,
        secretMask: encXai.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
      {
        id: 'kagi',
        lane: 'chat',
        label: 'Kagi Search',
        runtimeApi: 'openai-completions',
        baseUrl: 'https://kagi.com/api/v0',
        authMode: 'api-key',
        encryptedSecret: encKagi.encryptedSecret,
        secretMask: encKagi.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: true,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
    ])

    const forbidden = await handleListAdminProviders(memberLocals, { db: adapter })
    expect(forbidden.status).toBe(403)

    const res = await handleListAdminProviders(adminLocals, { db: adapter })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      providers: Array<{ id: string }>
      byLane: { chat: Array<{ id: string }> }
      capabilities: { selectableChatProviderIds: string[] }
    }
    expect(body.providers.some((p) => p.id === 'kagi')).toBe(true)
    expect(body.byLane.chat.some((p) => p.id === 'kagi')).toBe(false)
    expect(body.capabilities.selectableChatProviderIds).toEqual(['xai'])
  })

  test('POST /api/admin/providers/[id]/test runs lane-specific probes and persists verified status', async () => {
    const encXai = encryptProviderSecret('sk-xai-realtime-test')
    const encStt = encryptProviderSecret('sk-openai-stt-test')
    const encTts = encryptProviderSecret('sk-openai-tts-test')
    const { adapter, rows } = createFakeProviderDb([
      {
        id: 'xai-realtime',
        lane: 'voice',
        label: 'xAI Grok Voice (Realtime)',
        runtimeApi: 'xai-realtime',
        baseUrl: 'wss://api.x.ai/v1/realtime',
        authMode: 'api-key',
        encryptedSecret: encXai.encryptedSecret,
        secretMask: encXai.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
      {
        id: 'openai-whisper',
        lane: 'stt',
        label: 'OpenAI Whisper',
        runtimeApi: 'openai-whisper',
        baseUrl: 'https://api.openai.com/v1',
        authMode: 'api-key',
        encryptedSecret: encStt.encryptedSecret,
        secretMask: encStt.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
      {
        id: 'openai-tts',
        lane: 'voice',
        label: 'OpenAI TTS',
        runtimeApi: 'openai-tts',
        baseUrl: 'https://api.openai.com/v1',
        authMode: 'api-key',
        encryptedSecret: encTts.encryptedSecret,
        secretMask: encTts.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
    ])
    const deps: ProviderRouteDeps = { db: adapter }

    const calledUrls: string[] = []
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      calledUrls.push(url)
      if (url.endsWith('/realtime/client_secrets')) {
        return new Response(JSON.stringify({ value: 'eph_secret_123' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.endsWith('/audio/speech')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg' },
        })
      }
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ error: 'not supported' }), { status: 404 })
      }
      if (url.endsWith('/audio/transcriptions')) {
        return new Response(JSON.stringify({ text: '' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('unexpected', { status: 500 })
    }) as unknown as typeof fetch)

    // 1. Realtime voice probe mints ephemeral secret and persists verified = true
    const rtRes = await handleTestAdminProvider(
      adminLocals,
      'xai-realtime',
      new Request('http://localhost/api/admin/providers/xai-realtime/test', { method: 'POST', body: '{}' }),
      deps,
    )
    expect(rtRes.status).toBe(200)
    const rtBody = (await rtRes.json()) as {
      reachable: boolean
      verified: boolean
      persisted: boolean
      capabilities: { realtimeVoiceReady: boolean; voiceReady: boolean }
    }
    expect(rtBody.reachable).toBe(true)
    expect(rtBody.verified).toBe(true)
    expect(rtBody.persisted).toBe(true)
    expect(rtBody.capabilities.realtimeVoiceReady).toBe(true)
    expect(rtBody.capabilities.voiceReady).toBe(true)
    expect(calledUrls).toContain('https://api.x.ai/v1/realtime/client_secrets')
    expect(rows.get('xai-realtime')?.verified).toBe(true)

    // 2. TTS probe hits /audio/speech and persists verified = true
    const ttsRes = await handleTestAdminProvider(
      adminLocals,
      'openai-tts',
      new Request('http://localhost/api/admin/providers/openai-tts/test', { method: 'POST', body: '{}' }),
      deps,
    )
    const ttsBody = (await ttsRes.json()) as { reachable: boolean; verified: boolean; capabilities: { ttsReady: boolean } }
    expect(ttsBody.reachable).toBe(true)
    expect(ttsBody.verified).toBe(true)
    expect(ttsBody.capabilities.ttsReady).toBe(true)
    expect(calledUrls).toContain('https://api.openai.com/v1/audio/speech')

    // 3. STT probe falls back to silent WAV /audio/transcriptions on 404 from /models
    const sttRes = await handleTestAdminProvider(
      adminLocals,
      'openai-whisper',
      new Request('http://localhost/api/admin/providers/openai-whisper/test', { method: 'POST', body: '{}' }),
      deps,
    )
    const sttBody = (await sttRes.json()) as { reachable: boolean; verified: boolean; capabilities: { sttReady: boolean } }
    expect(sttBody.reachable).toBe(true)
    expect(sttBody.verified).toBe(true)
    expect(sttBody.capabilities.sttReady).toBe(true)
    expect(calledUrls).toContain('https://api.openai.com/v1/audio/transcriptions')

    // 4. browser-web-speech rejects and stays verified = false
    const browserRes = await handleTestAdminProvider(
      adminLocals,
      'browser-speech',
      new Request('http://localhost/api/admin/providers/browser-speech/test', { method: 'POST', body: '{}' }),
      deps,
    )
    const browserBody = (await browserRes.json()) as { reachable: boolean; verified: boolean }
    expect(browserBody.reachable).toBe(false)
    expect(browserBody.verified).toBe(false)

    // 5. Unsaved override test returns persisted: false without overwriting DB verified
    const overrideRes = await handleTestAdminProvider(
      adminLocals,
      'openai-tts',
      new Request('http://localhost/api/admin/providers/openai-tts/test', {
        method: 'POST',
        body: JSON.stringify({ baseUrl: 'https://custom-tts.example.com/v1' }),
      }),
      deps,
    )
    const overrideBody = (await overrideRes.json()) as { persisted: boolean; reachable: boolean }
    expect(overrideBody.persisted).toBe(false)
    expect(overrideBody.reachable).toBe(true)

    // 6. Delete provider returns updated capabilities
    const delRes = await handleDeleteAdminProvider(adminLocals, 'xai-realtime', deps)
    const delBody = (await delRes.json()) as {
      deletedId: string
      resetToBuiltin: boolean
      capabilities: { realtimeVoiceReady: boolean }
    }
    expect(delBody.deletedId).toBe('xai-realtime')
    expect(delBody.resetToBuiltin).toBe(true)
    expect(delBody.capabilities.realtimeVoiceReady).toBe(false)
  })
})

describe('Capabilities API, Voice Session gating & Transcribe prompt alignment', () => {
  test('GET /api/ai/capabilities enforces auth and reflects verified backend readiness', async () => {
    const { adapter } = createFakeProviderDb()
    const unauth = await handleGetAiCapabilities(unauthLocals, { db: adapter })
    expect(unauth.status).toBe(401)

    const okRes = await handleGetAiCapabilities(memberLocals, { db: adapter })
    expect(okRes.status).toBe(200)
    const body = (await okRes.json()) as { ok: boolean; capabilities: { voiceReady: boolean } }
    expect(body.ok).toBe(true)
    expect(body.capabilities.voiceReady).toBe(false)
  })

  test('POST /api/ai/voice/session returns 503 when !voiceReady and 200 with canonical+alias fields when ready', async () => {
    const { adapter } = createFakeProviderDb()
    const blockedRes = await handlePostVoiceSession(
      memberLocals,
      new Request('http://localhost/api/ai/voice/session', {
        method: 'POST',
        body: JSON.stringify({ agentId: 'kitchen-chat', mode: 'realtime' }),
      }),
      { db: adapter },
    )
    expect(blockedRes.status).toBe(503)
    const blockedBody = (await blockedRes.json()) as { ok: boolean; error: string }
    expect(blockedBody.ok).toBe(false)

    // Add verified realtime provider (encrypted for memberLocals' household scope)
    const enc = encryptProviderSecret('xai-rt-key', householdScope(memberLocals.householdId!))
    await adapter.upsertRow({
      id: 'xai-realtime',
      lane: 'voice',
      label: 'xAI Grok Voice (Realtime)',
      runtimeApi: 'xai-realtime',
      baseUrl: 'wss://api.x.ai/v1/realtime',
      authMode: 'api-key',
      encryptedSecret: enc.encryptedSecret,
      secretMask: enc.secretMask,
      isCustom: false,
      enabled: true,
      verified: true,
      configJson: {},
      updatedAt: new Date(),
    })

    // Mode 'modular' still rejected with 503 because STT+TTS+Chat aren't verified
    const modularRejected = await handlePostVoiceSession(
      memberLocals,
      new Request('http://localhost/api/ai/voice/session', {
        method: 'POST',
        body: JSON.stringify({ agentId: 'kitchen-chat', mode: 'modular' }),
      }),
      { db: adapter },
    )
    expect(modularRejected.status).toBe(503)

    // Mode 'realtime' succeeds and normalizes canonical + alias fields
    const okRes = await handlePostVoiceSession(
      memberLocals,
      new Request('http://localhost/api/ai/voice/session', {
        method: 'POST',
        body: JSON.stringify({ agentId: 'kitchen-chat', mode: 'realtime' }),
      }),
      {
        db: adapter,
        callAgentsJson: (async () => ({
          ok: true,
          status: 200,
          offline: false,
          data: {
            ok: true,
            mode: 'realtime',
            websocketUrl: 'wss://api.x.ai/v1/realtime',
            clientSecret: 'sec_live_123',
            model: 'grok-voice-realtime',
          },
        })) as never,
      },
    )
    expect(okRes.status).toBe(200)
    const okBody = (await okRes.json()) as {
      ok: boolean
      websocketUrl: string
      realtimeUrl: string
      clientSecret: string
      ephemeralToken: string
    }
    expect(okBody.ok).toBe(true)
    expect(okBody.websocketUrl).toBe('wss://api.x.ai/v1/realtime')
    expect(okBody.realtimeUrl).toBe('wss://api.x.ai/v1/realtime')
    expect(okBody.clientSecret).toBe('sec_live_123')
    expect(okBody.ephemeralToken).toBe('sec_live_123')
  })

  test('POST /api/ai/transcribe forwards prompt (and vocabularyPrompt) as prompt to apps/agents and POST /api/ai/speak gates on verified TTS', async () => {
    const encStt = encryptProviderSecret('sk-stt-key', householdScope(memberLocals.householdId!))
    const { adapter } = createFakeProviderDb([
      {
        id: 'openai-whisper',
        lane: 'stt',
        label: 'OpenAI Whisper',
        runtimeApi: 'openai-whisper',
        baseUrl: 'https://api.openai.com/v1',
        authMode: 'api-key',
        encryptedSecret: encStt.encryptedSecret,
        secretMask: encStt.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 25,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
    ])

    const captured: { prompt: string | null } = { prompt: null }
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const form = init?.body as FormData
      captured.prompt = form.get('prompt') as string | null
      return new Response(JSON.stringify({ ok: true, text: 'Fairlife shake' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const upload = new FormData()
    upload.append('audio', new File([new Uint8Array([1, 2, 3])], 'clip.webm', { type: 'audio/webm' }))
    upload.append('vocabularyPrompt', 'Fairlife, Chobani')

    const sttRes = await handlePostTranscribe(
      memberLocals,
      new Request('http://localhost/api/ai/transcribe', { method: 'POST', body: upload }),
      { db: adapter, fetchImpl: mockFetch, agentsUrl: 'http://agents.test' },
    )
    expect(sttRes.status).toBe(200)
    expect(captured.prompt).toBe('Fairlife, Chobani')

    // Speak fails with 503 when no verified TTS provider exists
    const speakRes = await handlePostSpeak(
      memberLocals,
      new Request('http://localhost/api/ai/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Hello' }),
      }),
      { db: adapter },
    )
    expect(speakRes.status).toBe(503)
  })

  test('POST /api/admin/providers/[id]/test probes openai-codex-responses, decision, kagi, searxng, and upserts env-configured unsaved built-ins', async () => {
    const encOAuth = encryptProviderSecret(
      JSON.stringify({
        access: 'codex-access-123',
        refresh: 'codex-ref',
        expires: Date.now() + 3600_000,
        accountId: 'acct-1',
      }),
    )
    const { adapter, rows } = createFakeProviderDb([
      {
        id: 'openai',
        lane: 'chat',
        label: 'OpenAI',
        runtimeApi: 'openai-codex-responses',
        baseUrl: 'https://chatgpt.com/backend-api',
        authMode: 'oauth',
        encryptedSecret: encOAuth.encryptedSecret,
        secretMask: encOAuth.secretMask,
        oauthAccountEmail: 'user@openai.test',
        oauthExpiresAt: new Date(Date.now() + 3600_000),
        isCustom: false,
        enabled: true,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 20,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
      {
        id: 'typesafe-jev',
        lane: 'decision',
        label: 'TypeSafe Jev',
        runtimeApi: 'systemone',
        baseUrl: 'https://api.typesafe.ai/v1',
        authMode: 'none',
        encryptedSecret: null,
        secretMask: null,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
      {
        id: 'searxng',
        lane: 'chat',
        label: 'SearXNG',
        runtimeApi: 'openai-completions',
        baseUrl: 'http://searxng.home.lab:8080',
        authMode: 'none',
        encryptedSecret: null,
        secretMask: null,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: true,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
    ])
    const deps: ProviderRouteDeps = { db: adapter }

    const prevDeepseek = process.env.DEEPSEEK_API_KEY
    process.env.DEEPSEEK_API_KEY = 'sk-env-deepseek-probe'

    try {
      const seenUrls: string[] = []
      let codexRequestInit: RequestInit | undefined
      fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
        input: string | URL | Request,
        init?: RequestInit,
      ) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        seenUrls.push(url)
        if (url.endsWith('/codex/responses')) {
          codexRequestInit = init
          return new Response('Unauthorized', { status: 401, statusText: 'Unauthorized' })
        }
        if (url.endsWith('/systemone')) {
          return new Response(JSON.stringify({ model: 'jev-1', answers: { health: 'ok' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (url.includes('/search?q=test')) {
          return new Response(JSON.stringify({ results: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (url === 'https://api.deepseek.com/v1/models') {
          return new Response(JSON.stringify({ data: [{ id: 'deepseek-chat' }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response('unexpected', { status: 500 })
      }) as unknown as typeof fetch)

      // 1. Codex OAuth 401 failure flips verified from true -> false
      const codexRes = await handleTestAdminProvider(
        adminLocals,
        'openai',
        new Request('http://localhost/api/admin/providers/openai/test', { method: 'POST', body: '{}' }),
        deps,
      )
      const codexBody = (await codexRes.json()) as { reachable: boolean; verified: boolean; error?: string }
      expect(codexBody.reachable).toBe(false)
      expect(codexBody.verified).toBe(false)
      expect(seenUrls).toContain('https://chatgpt.com/backend-api/codex/responses')
      expect(rows.get('openai')?.verified).toBe(false)
      const codexHeaders = codexRequestInit?.headers as Record<string, string> | undefined
      expect(codexHeaders?.Accept).toBe('text/event-stream')
      expect(codexHeaders?.['OpenAI-Beta']).toBe('responses=experimental')
      expect(codexHeaders?.['chatgpt-account-id']).toBe('acct-1')
      const codexPayload = JSON.parse(String(codexRequestInit?.body ?? '{}')) as {
        stream?: boolean
        store?: boolean
        instructions?: string
      }
      expect(codexPayload.stream).toBe(true)
      expect(codexPayload.store).toBe(false)
      expect(codexPayload.instructions).toBeTruthy()

      // 2. Decision API probes /systemone
      const decRes = await handleTestAdminProvider(
        adminLocals,
        'typesafe-jev',
        new Request('http://localhost/api/admin/providers/typesafe-jev/test', { method: 'POST', body: '{}' }),
        deps,
      )
      const decBody = (await decRes.json()) as { reachable: boolean; verified: boolean }
      expect(decBody.reachable).toBe(true)
      expect(decBody.verified).toBe(true)
      expect(seenUrls).toContain('https://api.typesafe.ai/v1/systemone')

      // 3. SearXNG probes /search?q=test&format=json
      const searxRes = await handleTestAdminProvider(
        adminLocals,
        'searxng',
        new Request('http://localhost/api/admin/providers/searxng/test', { method: 'POST', body: '{}' }),
        deps,
      )
      const searxBody = (await searxRes.json()) as { reachable: boolean; verified: boolean }
      expect(searxBody.reachable).toBe(true)
      expect(searxBody.verified).toBe(true)

      // 4. Unsaved env-configured built-in upserts with enabled: true and verified: true
      expect(rows.has('deepseek')).toBe(false)
      const dsRes = await handleTestAdminProvider(
        adminLocals,
        'deepseek',
        new Request('http://localhost/api/admin/providers/deepseek/test', { method: 'POST', body: '{}' }),
        deps,
      )
      const dsBody = (await dsRes.json()) as {
        reachable: boolean
        verified: boolean
        persisted: boolean
        provider: { enabled: boolean; verified: boolean }
      }
      expect(dsBody.reachable).toBe(true)
      expect(dsBody.verified).toBe(true)
      expect(dsBody.persisted).toBe(true)
      expect(dsBody.provider.enabled).toBe(true)
      expect(rows.get('deepseek')?.verified).toBe(true)
      expect(rows.get('deepseek')?.enabled).toBe(true)
    } finally {
      if (prevDeepseek === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = prevDeepseek
    }
  })

  test('openai-codex-responses probe extracts structured JSON detail without [object Object] and caps oversized error bodies', async () => {
    const encOAuth = encryptProviderSecret(
      JSON.stringify({
        access: 'codex-access-123',
        refresh: 'codex-ref',
        expires: Date.now() + 3600_000,
        accountId: 'acct-1',
      }),
    )
    const { adapter } = createFakeProviderDb([
      {
        id: 'openai',
        lane: 'chat',
        label: 'OpenAI',
        runtimeApi: 'openai-codex-responses',
        baseUrl: 'https://chatgpt.com/backend-api',
        authMode: 'oauth',
        encryptedSecret: encOAuth.encryptedSecret,
        secretMask: encOAuth.secretMask,
        oauthAccountEmail: 'user@openai.test',
        oauthExpiresAt: new Date(Date.now() + 3600_000),
        isCustom: false,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
    ])
    const deps: ProviderRouteDeps = { db: adapter }

    let callCount = 0
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () => {
      callCount += 1
      if (callCount === 1) {
        return new Response(
          JSON.stringify({ detail: { code: 'bad', message: 'Invalid payload' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('x'.repeat(500), { status: 502 })
    }) as unknown as typeof fetch)

    const structuredRes = await handleTestAdminProvider(
      adminLocals,
      'openai',
      new Request('http://localhost/api/admin/providers/openai/test', { method: 'POST', body: '{}' }),
      deps,
    )
    const structuredBody = (await structuredRes.json()) as { reachable: boolean; error?: string }
    expect(structuredBody.reachable).toBe(false)
    expect(structuredBody.error).toBe('HTTP 400: Invalid payload')
    expect(structuredBody.error).not.toContain('[object Object]')

    const oversizedRes = await handleTestAdminProvider(
      adminLocals,
      'openai',
      new Request('http://localhost/api/admin/providers/openai/test', { method: 'POST', body: '{}' }),
      deps,
    )
    const oversizedBody = (await oversizedRes.json()) as { reachable: boolean; error?: string }
    expect(oversizedBody.reachable).toBe(false)
    expect(oversizedBody.error).toBeDefined()
    expect(oversizedBody.error).not.toContain('[object Object]')
    expect(oversizedBody.error!.startsWith('HTTP 502: ')).toBe(true)
    expect(oversizedBody.error!.length).toBeLessThanOrEqual('HTTP 502: '.length + 240)
  })

  test('expired OAuth row without refresh evaluates configured: false (with refresh stays configured: true) and blank customHeaders evaluates configured: false', () => {
    const encOAuthNoRefresh = encryptProviderSecret(
      JSON.stringify({
        access: 'expired-access-tok',
        expires: Date.now() - 60_000,
      }),
    )
    const expiredOAuthNoRefresh = sanitizeProviderRecord(findBuiltinProvider('xai'), {
      id: 'xai',
      lane: 'chat',
      label: 'xAI / Grok',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://api.x.ai/v1',
      authMode: 'oauth',
      encryptedSecret: encOAuthNoRefresh.encryptedSecret,
      secretMask: encOAuthNoRefresh.secretMask,
      oauthAccountEmail: 'user@x.test',
      oauthExpiresAt: new Date(Date.now() - 60_000),
      isCustom: false,
      enabled: true,
      verified: true,
      lastTestedAt: new Date(),
      lastTestLatencyMs: 25,
      lastTestMessage: 'ok',
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })
    expect(expiredOAuthNoRefresh.configured).toBe(false)

    const encOAuthWithRefresh = encryptProviderSecret(
      JSON.stringify({
        access: 'expired-access-tok',
        refresh: 'ref-tok',
        expires: Date.now() - 60_000,
      }),
    )
    const expiredOAuthWithRefresh = sanitizeProviderRecord(findBuiltinProvider('xai'), {
      id: 'xai',
      lane: 'chat',
      label: 'xAI / Grok',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://api.x.ai/v1',
      authMode: 'oauth',
      encryptedSecret: encOAuthWithRefresh.encryptedSecret,
      secretMask: encOAuthWithRefresh.secretMask,
      oauthAccountEmail: 'user@x.test',
      oauthExpiresAt: new Date(Date.now() - 60_000),
      isCustom: false,
      enabled: true,
      verified: true,
      lastTestedAt: new Date(),
      lastTestLatencyMs: 25,
      lastTestMessage: 'ok',
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })
    expect(expiredOAuthWithRefresh.configured).toBe(true)

    const blankHeaderCustom = sanitizeProviderRecord(undefined, {
      id: 'custom-blank-header',
      lane: 'chat',
      label: 'Blank Header Custom',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://custom.example.com/v1',
      authMode: 'custom-header',
      encryptedSecret: null,
      secretMask: null,
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: true,
      enabled: true,
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: { customHeaders: { 'X-Api-Key': '   ', '   ': 'val' } },
      updatedAt: new Date(),
    })
    expect(blankHeaderCustom.configured).toBe(false)
  })

  test('PUT resets verified on customHeaders and lane edits, GET is case-insensitive, and empty baseUrl override fails fast on POST test', async () => {
    const { adapter, rows } = createFakeProviderDb([
      {
        id: 'custom-hdr',
        lane: 'chat',
        label: 'Custom Header Chat',
        runtimeApi: 'openai-completions',
        baseUrl: 'https://hdr.example.com/v1',
        authMode: 'custom-header',
        encryptedSecret: null,
        secretMask: null,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: true,
        enabled: true,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 18,
        lastTestMessage: 'Connected',
        lastTestError: null,
        configJson: { customHeaders: { 'X-Api-Key': 'hdr-secret-1', 'X-Org': 'fam' } },
        updatedAt: new Date(),
      },
    ])
    const deps: ProviderRouteDeps = { db: adapter }

    // 1. GET /api/admin/providers/[id] enforces site admin and is case-insensitive
    const forbiddenGet = await handleGetAdminProvider(memberLocals, 'CUSTOM-HDR', deps)
    expect(forbiddenGet.status).toBe(403)
    const getUpper = await handleGetAdminProvider(adminLocals, 'CUSTOM-HDR', deps)
    expect(getUpper.status).toBe(200)
    const getUpperBody = (await getUpper.json()) as { provider: { id: string; verified: boolean } }
    expect(getUpperBody.provider.id).toBe('custom-hdr')
    expect(getUpperBody.provider.verified).toBe(true)

    // 2. Saving identical customHeaders in a different key order preserves verified
    const sameHdrRes = await handlePutAdminProvider(
      adminLocals,
      'custom-hdr',
      new Request('http://localhost/api/admin/providers/custom-hdr', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customHeaders: { 'X-Org': 'fam', 'X-Api-Key': 'hdr-secret-1' },
        }),
      }),
      deps,
    )
    expect(((await sameHdrRes.json()) as { provider: { verified: boolean } }).provider.verified).toBe(true)

    // 3. Modifying customHeaders resets verified + lastTest*
    const changedHdrRes = await handlePutAdminProvider(
      adminLocals,
      'custom-hdr',
      new Request('http://localhost/api/admin/providers/custom-hdr', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customHeaders: { 'X-Api-Key': 'hdr-secret-2' },
        }),
      }),
      deps,
    )
    const changedHdrBody = (await changedHdrRes.json()) as {
      provider: { verified: boolean; lastTestedAt: string | null }
    }
    expect(changedHdrBody.provider.verified).toBe(false)
    expect(changedHdrBody.provider.lastTestedAt).toBeNull()

    // 4. Re-verify via test probe and confirm customHeaders are forwarded
    const seenHeaders: Array<Record<string, string>> = []
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (_url: unknown, init?: RequestInit) => {
      seenHeaders.push((init?.headers as Record<string, string>) ?? {})
      return new Response(JSON.stringify({ data: [{ id: 'custom-model-1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch)

    const testHdrRes = await handleTestAdminProvider(
      adminLocals,
      'custom-hdr',
      new Request('http://localhost/api/admin/providers/custom-hdr/test', { method: 'POST', body: '{}' }),
      deps,
    )
    const testHdrBody = (await testHdrRes.json()) as { reachable: boolean; verified: boolean }
    expect(testHdrBody.reachable).toBe(true)
    expect(testHdrBody.verified).toBe(true)
    expect(seenHeaders[0]?.['X-Api-Key']).toBe('hdr-secret-2')

    // 5. Empty baseUrl override fails fast without calling fetch or mutating DB verified
    const countBefore = seenHeaders.length
    const emptyBaseRes = await handleTestAdminProvider(
      adminLocals,
      'custom-hdr',
      new Request('http://localhost/api/admin/providers/custom-hdr/test', {
        method: 'POST',
        body: JSON.stringify({ baseUrl: '' }),
      }),
      deps,
    )
    const emptyBaseBody = (await emptyBaseRes.json()) as {
      reachable: boolean
      persisted: boolean
      error?: string
    }
    expect(emptyBaseBody.reachable).toBe(false)
    expect(emptyBaseBody.persisted).toBe(false)
    expect(emptyBaseBody.error).toContain('Base URL')
    expect(seenHeaders.length).toBe(countBefore)
    expect(rows.get('custom-hdr')?.verified).toBe(true)

    // 6. Changing lane resets verified + lastTest*
    const laneRes = await handlePutAdminProvider(
      adminLocals,
      'custom-hdr',
      new Request('http://localhost/api/admin/providers/custom-hdr', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lane: 'stt', runtimeApi: 'openai-whisper' }),
      }),
      deps,
    )
    const laneBody = (await laneRes.json()) as {
      provider: { lane: string; verified: boolean; lastTestedAt: string | null }
    }
    expect(laneBody.provider.lane).toBe('stt')
    expect(laneBody.provider.verified).toBe(false)
    expect(laneBody.provider.lastTestedAt).toBeNull()
  })

  test('verifyProviderConnection forwards sanitized customHeaders on STT (without clobbering FormData Content-Type), TTS, and Decision probes', async () => {
    const { adapter } = createFakeProviderDb([
      {
        id: 'custom-stt-hdr',
        lane: 'stt',
        label: 'Custom STT',
        runtimeApi: 'openai-whisper',
        baseUrl: 'https://stt-hdr.example.com/v1',
        authMode: 'custom-header',
        encryptedSecret: null,
        secretMask: null,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: true,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: { customHeaders: { 'X-STT-Key': 'stt-tok', 'Content-Type': 'application/json', '   ': 'skip' } },
        updatedAt: new Date(),
      },
      {
        id: 'custom-tts-hdr',
        lane: 'voice',
        label: 'Custom TTS',
        runtimeApi: 'openai-tts',
        baseUrl: 'https://tts-hdr.example.com/v1',
        authMode: 'custom-header',
        encryptedSecret: null,
        secretMask: null,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: true,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: { customHeaders: { 'X-TTS-Key': 'tts-tok' } },
        updatedAt: new Date(),
      },
      {
        id: 'custom-dec-hdr',
        lane: 'decision',
        label: 'Custom Decision',
        runtimeApi: 'systemone',
        baseUrl: 'https://dec-hdr.example.com/v1',
        authMode: 'custom-header',
        encryptedSecret: null,
        secretMask: null,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: true,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: { customHeaders: { 'X-Dec-Key': 'dec-tok' } },
        updatedAt: new Date(),
      },
    ])
    const deps: ProviderRouteDeps = { db: adapter }

    const requests: Array<{ url: string; headers: Record<string, string> }> = []
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const hdrs = (init?.headers as Record<string, string>) ?? {}
      requests.push({ url, headers: hdrs })
      if (url.endsWith('/models')) {
        return new Response('not found', { status: 404 })
      }
      if (url.endsWith('/audio/transcriptions')) {
        return new Response(JSON.stringify({ text: '' }), { status: 200 })
      }
      if (url.endsWith('/audio/speech')) {
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
      }
      if (url.endsWith('/systemone')) {
        return new Response(JSON.stringify({ model: 'jev-1', answers: { health: 'ok' } }), { status: 200 })
      }
      return new Response('unexpected', { status: 500 })
    }) as unknown as typeof fetch)

    const sttTest = await handleTestAdminProvider(
      adminLocals,
      'custom-stt-hdr',
      new Request('http://localhost/api/admin/providers/custom-stt-hdr/test', { method: 'POST', body: '{}' }),
      deps,
    )
    expect(((await sttTest.json()) as { verified: boolean }).verified).toBe(true)

    const ttsTest = await handleTestAdminProvider(
      adminLocals,
      'custom-tts-hdr',
      new Request('http://localhost/api/admin/providers/custom-tts-hdr/test', { method: 'POST', body: '{}' }),
      deps,
    )
    expect(((await ttsTest.json()) as { verified: boolean }).verified).toBe(true)

    const decTest = await handleTestAdminProvider(
      adminLocals,
      'custom-dec-hdr',
      new Request('http://localhost/api/admin/providers/custom-dec-hdr/test', { method: 'POST', body: '{}' }),
      deps,
    )
    expect(((await decTest.json()) as { verified: boolean }).verified).toBe(true)

    const sttModelsReq = requests.find((r) => r.url === 'https://stt-hdr.example.com/v1/models')
    expect(sttModelsReq?.headers['X-STT-Key']).toBe('stt-tok')
    const sttUploadReq = requests.find((r) => r.url === 'https://stt-hdr.example.com/v1/audio/transcriptions')
    expect(sttUploadReq?.headers['X-STT-Key']).toBe('stt-tok')
    expect(sttUploadReq?.headers['Content-Type']).toBeUndefined()
    expect(sttUploadReq?.headers['   ']).toBeUndefined()

    const ttsReq = requests.find((r) => r.url === 'https://tts-hdr.example.com/v1/audio/speech')
    expect(ttsReq?.headers['X-TTS-Key']).toBe('tts-tok')

    const decReq = requests.find((r) => r.url === 'https://dec-hdr.example.com/v1/systemone')
    expect(decReq?.headers['X-Dec-Key']).toBe('dec-tok')
  })

  test('radiance-local test probe succeeds when RADIANCE_BASE_URL is set without RADIANCE_API_KEY', async () => {
    process.env.RADIANCE_BASE_URL = 'http://radiance.local:11434/v1'
    const { adapter, rows } = createFakeProviderDb()
    const deps: ProviderRouteDeps = { db: adapter }

    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === 'http://radiance.local:11434/v1/models') {
        return new Response(JSON.stringify({ data: [{ id: 'qwen3-32b' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('unexpected', { status: 500 })
    }) as unknown as typeof fetch)

    const res = await handleTestAdminProvider(
      adminLocals,
      'radiance-local',
      new Request('http://localhost/api/admin/providers/radiance-local/test', { method: 'POST', body: '{}' }),
      deps,
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      reachable: boolean
      verified: boolean
      persisted: boolean
      provider: { authMode: string; configured: boolean; verified: boolean }
    }
    expect(body.reachable).toBe(true)
    expect(body.verified).toBe(true)
    expect(body.persisted).toBe(true)
    expect(body.provider.authMode).toBe('none')
    expect(body.provider.configured).toBe(true)
    expect(rows.get('radiance-local')?.verified).toBe(true)
  })

  test('handlePostTranscribe and handlePostSpeak forward verified providerId in mixed setups, handle { ok: false } proxy fallback, and reject 0-byte audio', async () => {
    const enc = encryptProviderSecret('sk-test', householdScope(memberLocals.householdId!))
    const { adapter } = createFakeProviderDb([
      {
        id: 'openai-whisper',
        lane: 'stt',
        label: 'OpenAI Whisper',
        runtimeApi: 'openai-whisper',
        baseUrl: 'https://api.openai.com/v1',
        authMode: 'api-key',
        encryptedSecret: enc.encryptedSecret,
        secretMask: enc.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
      {
        id: 'groq-whisper',
        lane: 'stt',
        label: 'Groq Whisper',
        runtimeApi: 'groq-whisper',
        baseUrl: 'https://api.groq.com/openai/v1',
        authMode: 'api-key',
        encryptedSecret: enc.encryptedSecret,
        secretMask: enc.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 10,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
      {
        id: 'openai-tts',
        lane: 'voice',
        label: 'OpenAI TTS',
        runtimeApi: 'openai-tts',
        baseUrl: 'https://api.openai.com/v1',
        authMode: 'api-key',
        encryptedSecret: enc.encryptedSecret,
        secretMask: enc.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
      {
        id: 'elevenlabs-tts',
        lane: 'voice',
        label: 'ElevenLabs TTS',
        runtimeApi: 'elevenlabs-tts',
        baseUrl: 'https://api.elevenlabs.io/v1',
        authMode: 'api-key',
        encryptedSecret: enc.encryptedSecret,
        secretMask: enc.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 10,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
    ])

    // 1. Transcribe forwards verified providerId ('groq-whisper') and falls back to direct verified provider if agents returns { ok: false }
    const sttCapture: { providerId: string | null; fallbackHitGroq: boolean } = {
      providerId: null,
      fallbackHitGroq: false,
    }
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === 'http://agents.test/api/ai/transcribe') {
        const form = init?.body as FormData
        sttCapture.providerId = form.get('providerId') as string | null
        return new Response(JSON.stringify({ ok: false, fallbackBrowser: true, error: 'agent mismatch' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === 'https://api.groq.com/openai/v1/audio/transcriptions') {
        sttCapture.fallbackHitGroq = true
        return new Response(JSON.stringify({ text: 'groq fallback transcript' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('unexpected', { status: 500 })
    }) as unknown as typeof fetch)

    const sttForm = new FormData()
    sttForm.append('audio', new File([new Uint8Array([1, 2, 3])], 'clip.webm', { type: 'audio/webm' }))
    const sttRes = await handlePostTranscribe(
      memberLocals,
      new Request('http://localhost/api/ai/transcribe', { method: 'POST', body: sttForm }),
      { db: adapter, agentsUrl: 'http://agents.test' },
    )
    expect(sttRes.status).toBe(200)
    const sttBody = (await sttRes.json()) as { ok: boolean; text: string; provider: string }
    expect(sttCapture.providerId).toBe('groq-whisper')
    expect(sttCapture.fallbackHitGroq).toBe(true)
    expect(sttBody.ok).toBe(true)
    expect(sttBody.provider).toBe('groq-whisper')
    expect(sttBody.text).toBe('groq fallback transcript')

    // 2. Speak forwards verified providerId ('elevenlabs-tts') to agents, and direct fallback rejects 0-byte audio
    fetchSpy.mockRestore()
    const ttsCapture: { providerId?: string } = {}
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === 'http://agents.test/api/ai/speak') {
        const payload = JSON.parse(String(init?.body ?? '{}')) as { providerId?: string }
        ttsCapture.providerId = payload.providerId
        return new Response('offline', { status: 503 })
      }
      if (url.startsWith('https://api.elevenlabs.io/v1/text-to-speech/')) {
        return new Response(new Uint8Array(0), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg' },
        })
      }
      return new Response('unexpected', { status: 500 })
    }) as unknown as typeof fetch)

    const speakRes = await handlePostSpeak(
      memberLocals,
      new Request('http://localhost/api/ai/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Hello' }),
      }),
      { db: adapter, agentsUrl: 'http://agents.test' },
    )
    expect(ttsCapture.providerId).toBe('elevenlabs-tts')
    expect(speakRes.status).toBe(502)
  })

  test('handlePostVoiceSession rejects upstream realtime response with clientSecret: null', async () => {
    const enc = encryptProviderSecret('xai-rt-key', householdScope(memberLocals.householdId!))
    const { adapter } = createFakeProviderDb([
      {
        id: 'xai-realtime',
        lane: 'voice',
        label: 'xAI Grok Voice (Realtime)',
        runtimeApi: 'xai-realtime',
        baseUrl: 'wss://api.x.ai/v1/realtime',
        authMode: 'api-key',
        encryptedSecret: enc.encryptedSecret,
        secretMask: enc.secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 10,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
    ])

    const res = await handlePostVoiceSession(
      memberLocals,
      new Request('http://localhost/api/ai/voice/session', {
        method: 'POST',
        body: JSON.stringify({ agentId: 'kitchen-chat', mode: 'realtime' }),
      }),
      {
        db: adapter,
        callAgentsJson: (async () => ({
          ok: true,
          status: 200,
          offline: false,
          data: {
            ok: true,
            mode: 'realtime',
            websocketUrl: 'wss://api.x.ai/v1/realtime',
            clientSecret: null,
          },
        })) as never,
      },
    )
    expect(res.status).toBe(503)
    const body = (await res.json()) as { ok: boolean; error: string }
    expect(body.ok).toBe(false)
    expect(body.error).toContain('secret')
  })
})

describe('Two-Tier Multi-Tenant AI Provider Isolation (Family A vs Family B vs Site Admin)', () => {
  const famAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const famBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

  const famAAdultLocals: App.Locals = {
    user: {
      id: 'aaaa1111-1111-4111-8111-111111111111',
      email: 'parent-a@family-a.test',
      name: 'Parent A',
      isAdmin: false,
      themePreference: null,
    },
    householdId: famAId,
    householdRole: 'owner',
    isManagedProfile: false,
    sessionToken: 'tok-fam-a',
  }

  const famAChildLocals: App.Locals = {
    user: {
      id: 'aaaa2222-2222-4222-8222-222222222222',
      email: 'kid-a@family-a.test',
      name: 'Kid A',
      isAdmin: false,
      themePreference: null,
    },
    householdId: famAId,
    householdRole: 'child',
    isManagedProfile: true,
    sessionToken: 'tok-kid-a',
  }

  const famBAdultLocals: App.Locals = {
    user: {
      id: 'bbbb1111-1111-4111-8111-111111111111',
      email: 'parent-b@family-b.test',
      name: 'Parent B',
      isAdmin: false,
      themePreference: null,
    },
    householdId: famBId,
    householdRole: 'adult',
    isManagedProfile: false,
    sessionToken: 'tok-fam-b',
  }

  test('household provider endpoints enforce requireHouseholdAdmin on mutations, allow GET for members, reject kagi/searxng, and ignore client householdId', async () => {
    const { adapter: famADb, rows: famARows } = createFakeProviderDb()
    const depsA: ProviderRouteDeps = { db: famADb }

    // Child / managed profile gets 403 on PUT/DELETE/test/models/oauth, but 200 on GET
    const childGet = await handleListHouseholdProviders(famAChildLocals, depsA)
    expect(childGet.status).toBe(200)

    const childPut = await handlePutHouseholdProvider(
      famAChildLocals,
      'xai',
      new Request('http://localhost/api/household/providers/xai', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: 'xai-kid-attempt' }),
      }),
      depsA,
    )
    expect(childPut.status).toBe(403)

    const childDel = await handleDeleteHouseholdProvider(famAChildLocals, 'xai', depsA)
    expect(childDel.status).toBe(403)

    const childTest = await handleTestHouseholdProvider(
      famAChildLocals,
      'xai',
      new Request('http://localhost/api/household/providers/xai/test', { method: 'POST' }),
      depsA,
    )
    expect(childTest.status).toBe(403)

    const childModels = await handleHouseholdProviderModels(famAChildLocals, 'xai', {}, depsA)
    expect(childModels.status).toBe(403)

    const childOAuthGet = await handleGetHouseholdProviderOAuth(famAChildLocals, 'xai', depsA)
    expect(childOAuthGet.status).toBe(403)

    // Adult/Owner can configure family providers, even if body includes another householdId (ignored)
    const ownerPut = await handlePutHouseholdProvider(
      famAAdultLocals,
      'xai',
      new Request(`http://localhost/api/household/providers/xai?householdId=${famBId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          householdId: famBId,
          apiKey: 'xai-family-a-only-key',
          enabled: true,
        }),
      }),
      depsA,
    )
    expect(ownerPut.status).toBe(200)
    const ownerBody = (await ownerPut.json()) as {
      provider: { id: string; scope: string; configured: boolean; enabled: boolean }
      capabilities: { chatReady: boolean; selectableChatProviderIds: string[] }
    }
    expect(ownerBody.provider.scope).toBe('household')
    expect(ownerBody.provider.configured).toBe(true)
    expect(ownerBody.capabilities.chatReady).toBe(true)
    expect(ownerBody.capabilities.selectableChatProviderIds).toEqual(['xai'])
    expect(famARows.get('xai')?.encryptedSecret?.startsWith('v2:')).toBe(true)

    // Research providers kagi / searxng are excluded from household list and rejected on PUT/GET
    const listRes = await handleListHouseholdProviders(famAAdultLocals, depsA)
    const listBody = (await listRes.json()) as { scope: string; providers: Array<{ id: string }> }
    expect(listBody.scope).toBe('household')
    expect(listBody.providers.some((p) => p.id === 'kagi' || p.id === 'searxng')).toBe(false)

    const kagiPut = await handlePutHouseholdProvider(
      famAAdultLocals,
      'kagi',
      new Request('http://localhost/api/household/providers/kagi', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: 'kagi-key' }),
      }),
      depsA,
    )
    expect(kagiPut.status).toBe(400)

    const searxGet = await handleGetHouseholdProvider(famAAdultLocals, 'searxng', depsA)
    expect(searxGet.status).toBe(400)

    // OAuth POST forwards household:<famAId> scope to agents
    let capturedScope = ''
    const oauthRes = await handlePostHouseholdProviderOAuth(
      famAAdultLocals,
      'xai',
      new Request('http://localhost/api/household/providers/xai/oauth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start' }),
      }),
      {
        ...depsA,
        callAgentsJson: (async (_path: string, opts?: { body?: { scope?: string } }) => {
          capturedScope = String(opts?.body?.scope ?? '')
          return { ok: true, status: 200, data: { ok: true, signedIn: false } }
        }) as never,
      },
    )
    expect(oauthRes.status).toBe(200)
    expect(capturedScope).toBe(`household:${famAId}`)
  })

  test('Family A credentials and process.env keys NEVER bleed into Family B capabilities or voice endpoints', async () => {
    // Set host env vars to prove household scope ignores process.env.* completely
    process.env.XAI_API_KEY = 'env-site-xai-secret'
    process.env.OPENAI_API_KEY = 'env-site-openai-secret'
    process.env.GROQ_API_KEY = 'env-site-groq-secret'
    process.env.ELEVENLABS_API_KEY = 'env-site-el-secret'
    process.env.RADIANCE_BASE_URL = 'http://127.0.0.1:11434/v1'

    const encA = (raw: string) => encryptProviderSecret(raw, householdScope(famAId))
    const { adapter: famADb } = createFakeProviderDb([
      {
        id: 'xai',
        lane: 'chat',
        label: 'xAI / Grok',
        runtimeApi: 'openai-completions',
        baseUrl: 'https://api.x.ai/v1',
        authMode: 'api-key',
        encryptedSecret: encA('xai-fam-a').encryptedSecret,
        secretMask: encA('xai-fam-a').secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 10,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
      {
        id: 'xai-realtime',
        lane: 'voice',
        label: 'xAI Grok Voice (Realtime)',
        runtimeApi: 'xai-realtime',
        baseUrl: 'wss://api.x.ai/v1/realtime',
        authMode: 'api-key',
        encryptedSecret: encA('xai-rt-fam-a').encryptedSecret,
        secretMask: encA('xai-rt-fam-a').secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 10,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
      {
        id: 'openai-whisper',
        lane: 'stt',
        label: 'OpenAI Whisper',
        runtimeApi: 'openai-whisper',
        baseUrl: 'https://api.openai.com/v1',
        authMode: 'api-key',
        encryptedSecret: encA('stt-fam-a').encryptedSecret,
        secretMask: encA('stt-fam-a').secretMask,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 10,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      },
    ])
    const { adapter: famBDb } = createFakeProviderDb([])

    // Family A is fully ready
    const capsARes = await handleGetAiCapabilities(famAAdultLocals, { db: famADb })
    const capsA = ((await capsARes.json()) as { capabilities: { chatReady: boolean; voiceReady: boolean; sttReady: boolean } }).capabilities
    expect(capsA.chatReady).toBe(true)
    expect(capsA.sttReady).toBe(true)
    expect(capsA.voiceReady).toBe(true)

    // Family B has empty household_ai_providers -> completely unconfigured despite Family A & process.env.*!
    const listBRes = await handleListHouseholdProviders(famBAdultLocals, { db: famBDb })
    const listB = (await listBRes.json()) as {
      providers: Array<{ id: string; configured: boolean; enabled: boolean; hasEnvKey: boolean; hasSecret: boolean }>
      capabilities: { chatReady: boolean; sttReady: boolean; ttsReady: boolean; voiceReady: boolean }
    }
    expect(listB.providers.some((p) => p.id === 'radiance-local')).toBe(false)
    expect(listB.providers.every((p) => !p.configured && !p.enabled && !p.hasEnvKey && !p.hasSecret)).toBe(true)
    expect(listB.capabilities.chatReady).toBe(false)
    expect(listB.capabilities.sttReady).toBe(false)
    expect(listB.capabilities.ttsReady).toBe(false)
    expect(listB.capabilities.voiceReady).toBe(false)

    const capsBRes = await handleGetAiCapabilities(famBAdultLocals, { db: famBDb })
    const capsB = ((await capsBRes.json()) as { capabilities: { chatReady: boolean; voiceReady: boolean; sttReady: boolean } }).capabilities
    expect(capsB.chatReady).toBe(false)
    expect(capsB.sttReady).toBe(false)
    expect(capsB.voiceReady).toBe(false)

    // Voice session, transcribe, and speak all fail closed for Family B
    const voiceB = await handlePostVoiceSession(
      famBAdultLocals,
      new Request('http://localhost/api/ai/voice/session', {
        method: 'POST',
        body: JSON.stringify({ agentId: 'kitchen-chat', mode: 'realtime' }),
      }),
      { db: famBDb },
    )
    expect(voiceB.status).toBe(503)

    const sttForm = new FormData()
    sttForm.append('audio', new File([new Uint8Array([1, 2, 3])], 'clip.webm', { type: 'audio/webm' }))
    const sttB = await handlePostTranscribe(
      famBAdultLocals,
      new Request('http://localhost/api/ai/transcribe', { method: 'POST', body: sttForm }),
      { db: famBDb },
    )
    const sttBBody = (await sttB.json()) as { ok: boolean; fallbackBrowser: boolean }
    expect(sttBBody.ok).toBe(false)
    expect(sttBBody.fallbackBrowser).toBe(true)

    const speakB = await handlePostSpeak(
      famBAdultLocals,
      new Request('http://localhost/api/ai/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Hello' }),
      }),
      { db: famBDb },
    )
    expect(speakB.status).toBe(503)
  })

  test('Web API routes enforce family vs site scope routing and block product-researcher in household chat', async () => {
    const capturedCalls: Array<{ url: string; body: Record<string, unknown> }> = []
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      capturedCalls.push({ url, body })
      return new Response(JSON.stringify({ ok: true, response: 'ok', items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch)

    // 1. /api/ai/chat blocks product-researcher (case-insensitive) with 403
    const chatBlocked = await postAiChat({
      locals: famAAdultLocals,
      request: new Request('http://localhost:5173/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'product-researcher', message: 'Find fairlife' }),
      }),
    } as never)
    expect(chatBlocked.status).toBe(403)

    const chatBlockedUpper = await postAiChat({
      locals: famAAdultLocals,
      request: new Request('http://localhost:5173/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'PRODUCT-RESEARCHER', message: 'Find fairlife' }),
      }),
    } as never)
    expect(chatBlockedUpper.status).toBe(403)

    // 2. /api/products/research passes scope: 'site' and ignores client-supplied body.householdId
    const researchRes = await postProductResearch({
      locals: famAAdultLocals,
      request: new Request('http://localhost:5173/api/products/research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'Fairlife 2% milk', householdId: famBId }),
      }),
    } as never)
    expect(researchRes.status).toBe(200)
    const researchCall = capturedCalls.find((c) => c.url.includes('/api/agents/product-researcher/turn'))
    expect(researchCall).toBeDefined()
    expect(researchCall?.body.scope).toBe('site')
    expect(researchCall?.body.householdId).toBe(famAId)

    // 3. /api/logs/photo passes scope: 'household:<famAId>'
    const photoRes = await postLogsPhoto({
      locals: famAAdultLocals,
      request: new Request('http://localhost:5173/api/logs/photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk',
          mimeType: 'image/png',
        }),
      }),
    } as never)
    expect(photoRes.status).toBe(200)
    const photoCall = capturedCalls.find((c) => c.url.includes('/api/vision/analyze-meal'))
    expect(photoCall?.body.scope).toBe(`household:${famAId}`)
    expect(photoCall?.body.householdId).toBe(famAId)

    // 4. /api/meal-plan/generate passes scope: 'household:<famAId>'
    const mealPlanRes = await postMealPlanGenerate({
      locals: famAAdultLocals,
      request: new Request('http://localhost:5173/api/meal-plan/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days: 3 }),
      }),
    } as never)
    expect(mealPlanRes.status).toBe(200)
    const mealPlanCall = capturedCalls.find((c) => c.url.includes('/api/agents/meal-planner/turn'))
    expect(mealPlanCall?.body.scope).toBe(`household:${famAId}`)
    expect(mealPlanCall?.body.householdId).toBe(famAId)
  })

  test('POST /api/stores/discover routes family-owned store-scout with householdScope(householdId)', async () => {
    const capturedCalls: Array<{ url: string; body: Record<string, unknown> }> = []
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      capturedCalls.push({ url, body })
      return new Response(JSON.stringify({ ok: true, response: 'Found Aldi and Costco' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch)

    const fakeDb = {
      select() {
        return {
          from() {
            return {
              where() {
                const rows = [
                  {
                    id: famAId,
                    name: 'Family A',
                    zipCode: '46615',
                    latitude: 41.67,
                    longitude: -86.25,
                    maxTravelMiles: 15,
                  },
                ]
                return Object.assign(Promise.resolve([]), {
                  limit: async () => rows,
                })
              },
            }
          },
        }
      },
    }
    const dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fakeDb as never)
    const overpassSpy = spyOn(storesModule, 'discoverStoresViaOverpass').mockResolvedValue([])

    try {
      const res = await postStoresDiscover({
        locals: famAAdultLocals,
        request: new Request('http://localhost:5173/api/stores/discover', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ useAgent: true, saveDiscovered: false }),
        }),
      } as never)
      expect(res.status).toBe(200)
      const scoutCall = capturedCalls.find((c) => c.url.includes('/api/agents/store-scout/turn'))
      expect(scoutCall).toBeDefined()
      expect(scoutCall?.body.scope).toBe(`household:${famAId}`)
      expect(scoutCall?.body.householdId).toBe(famAId)
    } finally {
      dbSpy.mockRestore()
      overpassSpy.mockRestore()
    }
  })

  test('household member/invite/settings mutations reject child and managed profiles with 403 while allowing GET', async () => {
    const unmanagedChildLocals: App.Locals = {
      ...famAChildLocals,
      householdRole: 'child',
      isManagedProfile: false,
    }
    const managedAdultLocals: App.Locals = {
      ...famAChildLocals,
      householdRole: 'adult',
      isManagedProfile: true,
    }
    const targetMemberId = 'aaaa3333-3333-4333-8333-333333333333'

    for (const restrictedLocals of [famAChildLocals, unmanagedChildLocals, managedAdultLocals]) {
      const patchSelf = await patchHouseholdMember({
        locals: restrictedLocals,
        params: { id: targetMemberId },
        request: new Request(`http://localhost:5173/api/household/members/${targetMemberId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role: 'owner', isManagedProfile: false }),
        }),
      } as never)
      expect(patchSelf.status).toBe(403)

      const delMember = await deleteHouseholdMember({
        locals: restrictedLocals,
        params: { id: targetMemberId },
      } as never)
      expect(delMember.status).toBe(403)

      const createMember = await postHouseholdMember({
        locals: restrictedLocals,
        request: new Request('http://localhost:5173/api/household/members', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ displayName: 'Escalated', role: 'owner' }),
        }),
      } as never)
      expect(createMember.status).toBe(403)

      const createInvite = await postHouseholdInvite({
        locals: restrictedLocals,
        request: new Request('http://localhost:5173/api/household/invites', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'friend@test.local' }),
        }),
      } as never)
      expect(createInvite.status).toBe(403)

      const patchHouse = await patchHousehold({
        locals: restrictedLocals,
        request: new Request('http://localhost:5173/api/household', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Hijacked' }),
        }),
      } as never)
      expect(patchHouse.status).toBe(403)
    }

    // GET /api/household/members remains accessible to household members (200),
    // while GET /api/household/invites requires household admin privileges (403 for child/managed profiles)
    const fakeReadDb = {
      select() {
        return {
          from() {
            return {
              where() {
                return {
                  orderBy: async () => [],
                }
              },
            }
          },
        }
      },
    }
    const dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fakeReadDb as never)
    try {
      const getMembersRes = await getHouseholdMembers({ locals: unmanagedChildLocals } as never)
      expect(getMembersRes.status).toBe(200)
      const getInvitesRes = await getHouseholdInvites({
        locals: unmanagedChildLocals,
        request: new Request('http://localhost:5173/api/household/invites'),
      } as never)
      expect(getInvitesRes.status).toBe(403)
    } finally {
      dbSpy.mockRestore()
    }
  })

  test('POST /api/{admin,household}/providers/[id]/models enforce auth before JSON body validation', async () => {
    const badJsonReq = () =>
      new Request('http://localhost:5173/api/admin/providers/xai/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      })

    const unauthAdmin = await postAdminProviderModels({
      locals: unauthLocals,
      params: { id: 'xai' },
      request: badJsonReq(),
    } as never)
    expect(unauthAdmin.status).toBe(401)

    const nonAdmin = await postAdminProviderModels({
      locals: famAAdultLocals,
      params: { id: 'xai' },
      request: badJsonReq(),
    } as never)
    expect(nonAdmin.status).toBe(403)

    const unauthHousehold = await postHouseholdProviderModels({
      locals: unauthLocals,
      params: { id: 'xai' },
      request: badJsonReq(),
    } as never)
    expect(unauthHousehold.status).toBe(401)

    const childHousehold = await postHouseholdProviderModels({
      locals: famAChildLocals,
      params: { id: 'xai' },
      request: badJsonReq(),
    } as never)
    expect(childHousehold.status).toBe(403)
  })

  test('typesafe-jev defaults to authMode api-key (configured false until key), supports systemone Bearer probe + explicit authMode none, and resets cleanly', async () => {
    const { adapter, rows } = createFakeProviderDb()
    const deps: ProviderRouteDeps = { db: adapter }

    // 1. Default unsaved state opens with authMode: 'api-key', configured: false, and pinned fallback models
    const listBefore = await handleListHouseholdProviders(famAAdultLocals, deps)
    expect(listBefore.status).toBe(200)
    const beforeBody = (await listBefore.json()) as {
      providers: Array<{
        id: string
        authMode: string
        apiKeyRequirement: string
        configured: boolean
        modelIds: string[]
      }>
      capabilities: { selectableDecisionProviderIds: string[] }
    }
    const jevDefault = beforeBody.providers.find((p) => p.id === 'typesafe-jev')
    expect(jevDefault).toBeDefined()
    expect(jevDefault?.authMode).toBe('api-key')
    expect(jevDefault?.apiKeyRequirement).toBe('required')
    expect(jevDefault?.configured).toBe(false)
    expect(jevDefault?.modelIds).toEqual(['jev-1.14.0', 'jev-latest'])
    expect(beforeBody.capabilities.selectableDecisionProviderIds).toEqual([])

    // 2. Testing without an API key while authMode === 'api-key' fails fast with key required
    const noKeyTestRes = await handleTestHouseholdProvider(
      famAAdultLocals,
      'typesafe-jev',
      new Request('http://localhost/api/household/providers/typesafe-jev/test', { method: 'POST', body: '{}' }),
      deps,
    )
    const noKeyTestBody = (await noKeyTestRes.json()) as { reachable: boolean; verified: boolean; error?: string }
    expect(noKeyTestBody.reachable).toBe(false)
    expect(noKeyTestBody.verified).toBe(false)
    expect(noKeyTestBody.error).toContain('API key')

    // 3. Saving an API key makes typesafe-jev configured and selectable, and systemone test/models send Bearer <key>
    const saveKeyRes = await handlePutHouseholdProvider(
      famAAdultLocals,
      'typesafe-jev',
      new Request('http://localhost/api/household/providers/typesafe-jev', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: 'ts-secret-key-99', enabled: true }),
      }),
      deps,
    )
    expect(saveKeyRes.status).toBe(200)
    const saveKeyBody = (await saveKeyRes.json()) as {
      provider: { authMode: string; configured: boolean; hasSecret: boolean }
      capabilities: { selectableDecisionProviderIds: string[] }
    }
    expect(saveKeyBody.provider.authMode).toBe('api-key')
    expect(saveKeyBody.provider.hasSecret).toBe(true)
    expect(saveKeyBody.provider.configured).toBe(true)
    expect(saveKeyBody.capabilities.selectableDecisionProviderIds).toEqual(['typesafe-jev'])

    const recordedCalls: Array<{
      url: string
      headers: Record<string, string>
      body?: Record<string, unknown>
    }> = []
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const headers = (init?.headers as Record<string, string>) ?? {}
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
      recordedCalls.push({ url, headers, body })
      if (url.endsWith('/systemone')) {
        return new Response(
          JSON.stringify({ model: 'jev-1.14.0', answers: { umbrella: { type: 'noul', noul: 0.99 } } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.endsWith('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'jev-1.14.0' }, { id: 'jev-latest' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('unexpected', { status: 500 })
    }) as unknown as typeof fetch)

    const testKeyRes = await handleTestHouseholdProvider(
      famAAdultLocals,
      'typesafe-jev',
      new Request('http://localhost/api/household/providers/typesafe-jev/test', { method: 'POST', body: '{}' }),
      deps,
    )
    const testKeyBody = (await testKeyRes.json()) as { reachable: boolean; verified: boolean; message: string }
    expect(testKeyBody.reachable).toBe(true)
    expect(testKeyBody.verified).toBe(true)
    expect(testKeyBody.message).toContain('99% calibrated yes on jev-1.14.0')

    const sysOneCall = recordedCalls.find((c) => c.url === 'https://api.typesafe.ai/v1/systemone')
    expect(sysOneCall?.headers.Authorization).toBe('Bearer ts-secret-key-99')
    expect(sysOneCall?.body?.model).toBe('jev-1.14.0')
    expect(Array.isArray(sysOneCall?.body?.questions)).toBe(false)
    expect((sysOneCall?.body?.questions as Record<string, { type: string }>)?.umbrella?.type).toBe('noul')

    const modelsRes = await handleHouseholdProviderModels(famAAdultLocals, 'typesafe-jev', {}, deps)
    expect(modelsRes.status).toBe(200)
    const modelsCall = recordedCalls.find((c) => c.url === 'https://api.typesafe.ai/v1/models')
    expect(modelsCall?.headers.Authorization).toBe('Bearer ts-secret-key-99')

    // 4. Switching to explicit authMode: 'none' (self-hosted keyless LAN) remains supported
    const keylessSaveRes = await handlePutHouseholdProvider(
      famAAdultLocals,
      'typesafe-jev',
      new Request('http://localhost/api/household/providers/typesafe-jev', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseUrl: 'http://lan-jev.home.lab:8080/v1',
          authMode: 'none',
          clearSecret: true,
          enabled: true,
        }),
      }),
      deps,
    )
    expect(keylessSaveRes.status).toBe(200)
    const keylessBody = (await keylessSaveRes.json()) as {
      provider: { authMode: string; configured: boolean; verified: boolean; baseUrl: string }
    }
    expect(keylessBody.provider.authMode).toBe('none')
    expect(keylessBody.provider.configured).toBe(true)
    expect(keylessBody.provider.verified).toBe(false)
    expect(keylessBody.provider.baseUrl).toBe('http://lan-jev.home.lab:8080/v1')

    const keylessTestRes = await handleTestHouseholdProvider(
      famAAdultLocals,
      'typesafe-jev',
      new Request('http://localhost/api/household/providers/typesafe-jev/test', { method: 'POST', body: '{}' }),
      deps,
    )
    const keylessTestBody = (await keylessTestRes.json()) as { reachable: boolean; verified: boolean }
    expect(keylessTestBody.reachable).toBe(true)
    expect(keylessTestBody.verified).toBe(true)
    const lanCall = recordedCalls.find((c) => c.url === 'http://lan-jev.home.lab:8080/v1/systemone')
    expect(lanCall?.headers.Authorization).toBeUndefined()

    // 5. Resetting (DELETE) reverts typesafe-jev to authMode: 'api-key' and configured: false
    const resetRes = await handleDeleteHouseholdProvider(famAAdultLocals, 'typesafe-jev', deps)
    expect(resetRes.status).toBe(200)
    expect(rows.has('typesafe-jev')).toBe(false)
    const getAfterReset = await handleGetHouseholdProvider(famAAdultLocals, 'typesafe-jev', deps)
    const resetProvider = ((await getAfterReset.json()) as {
      provider: { authMode: string; configured: boolean; baseUrl: string }
    }).provider
    expect(resetProvider.authMode).toBe('api-key')
    expect(resetProvider.configured).toBe(false)
    expect(resetProvider.baseUrl).toBe('https://api.typesafe.ai/v1')
  })

  test('searxng and kagi env URL virtualization exposes SEARXNG_URL / KAGI_API_KEY in site admin only and persists isCustom: false on test', async () => {
    process.env.SEARXNG_URL = 'http://localhost:8085'
    process.env.KAGI_API_KEY = 'kagi-env-secret-tok'

    const { adapter: siteDb, rows: siteRows } = createFakeProviderDb()
    const { adapter: famDb } = createFakeProviderDb()

    // 1. Site admin list exposes virtual searxng & kagi with env URLs and isCustom: false
    const siteListRes = await handleListAdminProviders(adminLocals, { db: siteDb })
    expect(siteListRes.status).toBe(200)
    const siteBody = (await siteListRes.json()) as {
      providers: Array<{
        id: string
        baseUrl: string
        authMode: string
        isCustom: boolean
        enabled: boolean
        configured: boolean
        hasEnvKey: boolean
      }>
      byLane: { chat: Array<{ id: string }> }
    }
    const searx = siteBody.providers.find((p) => p.id === 'searxng')
    expect(searx).toBeDefined()
    expect(searx?.baseUrl).toBe('http://localhost:8085')
    expect(searx?.authMode).toBe('none')
    expect(searx?.isCustom).toBe(false)
    expect(searx?.enabled).toBe(true)
    expect(searx?.configured).toBe(true)

    const kagi = siteBody.providers.find((p) => p.id === 'kagi')
    expect(kagi).toBeDefined()
    expect(kagi?.baseUrl).toBe('https://kagi.com/api/v1')
    expect(kagi?.authMode).toBe('api-key')
    expect(kagi?.isCustom).toBe(false)
    expect(kagi?.enabled).toBe(true)
    expect(kagi?.hasEnvKey).toBe(true)
    expect(kagi?.configured).toBe(true)
    expect(siteBody.byLane.chat.some((p) => p.id === 'searxng' || p.id === 'kagi')).toBe(false)

    // 2. Household list NEVER exposes searxng or kagi even when env vars are set
    const famListRes = await handleListHouseholdProviders(famAAdultLocals, { db: famDb })
    const famBody = (await famListRes.json()) as { providers: Array<{ id: string }> }
    expect(famBody.providers.some((p) => p.id === 'searxng' || p.id === 'kagi')).toBe(false)

    // 3. Testing virtual searxng and kagi persists rows with isCustom: false and verified: true
    const seenUrls: string[] = []
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      seenUrls.push(url)
      if (url.startsWith('http://localhost:8085/search')) {
        return new Response(JSON.stringify({ results: [{ title: 'ok', url: 'https://example.com' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.startsWith('https://kagi.com/api/v1/search')) {
        return new Response(JSON.stringify({ data: { search: [{ title: 'ok', url: 'https://example.com' }] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('unexpected', { status: 500 })
    }) as unknown as typeof fetch)

    const searxTestRes = await handleTestAdminProvider(
      adminLocals,
      'searxng',
      new Request('http://localhost/api/admin/providers/searxng/test', { method: 'POST', body: '{}' }),
      { db: siteDb },
    )
    const searxTestBody = (await searxTestRes.json()) as {
      reachable: boolean
      verified: boolean
      persisted: boolean
      provider: { isCustom: boolean; baseUrl: string; authMode: string }
    }
    expect(searxTestBody.reachable).toBe(true)
    expect(searxTestBody.verified).toBe(true)
    expect(searxTestBody.persisted).toBe(true)
    expect(searxTestBody.provider.isCustom).toBe(false)
    expect(searxTestBody.provider.baseUrl).toBe('http://localhost:8085')
    expect(searxTestBody.provider.authMode).toBe('none')
    expect(siteRows.get('searxng')?.isCustom).toBe(false)

    const kagiTestRes = await handleTestAdminProvider(
      adminLocals,
      'kagi',
      new Request('http://localhost/api/admin/providers/kagi/test', { method: 'POST', body: '{}' }),
      { db: siteDb },
    )
    const kagiTestBody = (await kagiTestRes.json()) as {
      reachable: boolean
      verified: boolean
      persisted: boolean
      provider: { isCustom: boolean; baseUrl: string }
    }
    expect(kagiTestBody.reachable).toBe(true)
    expect(kagiTestBody.verified).toBe(true)
    expect(kagiTestBody.persisted).toBe(true)
    expect(kagiTestBody.provider.isCustom).toBe(false)
    expect(kagiTestBody.provider.baseUrl).toBe('https://kagi.com/api/v1')
    expect(siteRows.get('kagi')?.isCustom).toBe(false)
    expect(seenUrls.some((u) => u.startsWith('http://localhost:8085/search'))).toBe(true)
    expect(seenUrls.some((u) => u.startsWith('https://kagi.com/api/v1/search'))).toBe(true)
  })
})

describe('Google AI (Gemini API) + Google AI Ultra OAuth providers & 403-proof voice transcription', () => {
  const famId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const famScope = householdScope(famId)
  const famOwnerLocals: App.Locals = {
    user: {
      id: 'cccc1111-1111-4111-8111-111111111111',
      email: 'owner@family-c.test',
      name: 'Owner C',
      isAdmin: false,
      themePreference: null,
    },
    householdId: famId,
    householdRole: 'owner',
    isManagedProfile: false,
    sessionToken: 'tok-fam-c',
  }

  function baseRow(overrides: Partial<DbProviderRow>): DbProviderRow {
    return {
      id: 'x',
      lane: 'chat',
      label: 'x',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://example.test/v1',
      authMode: 'api-key',
      encryptedSecret: null,
      secretMask: null,
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
      ...overrides,
    }
  }

  function jsonPut(url: string, body: unknown): Request {
    return new Request(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  }

  test('built-in google (api-key, no hardcoded models) and google-ai-ultra (oauth-only, client credentials) sanitize cleanly', () => {
    const google = sanitizeProviderRecord(findBuiltinProvider('google'), undefined, { scope: famScope })
    expect(google.authMode).toBe('api-key')
    expect(google.authModes).toEqual(['api-key'])
    expect(google.models).toEqual([])
    expect(google.supportsOAuth).toBe(false)
    expect(google.oauthClient).toBeUndefined()

    const ultra = sanitizeProviderRecord(findBuiltinProvider('google-ai-ultra'), undefined, { scope: famScope })
    expect(ultra.authMode).toBe('oauth')
    expect(ultra.authModes).toEqual(['oauth'])
    expect(ultra.runtimeApi).toBe('google-interactions')
    expect(ultra.supportsOAuth).toBe(true)
    expect(ultra.signIn?.flow).toBe('google-ai-ultra')
    expect(ultra.configured).toBe(false)
    expect(ultra.oauthClient).toEqual({
      clientId: null,
      hasClientSecret: false,
      clientSecretMask: null,
      envConfigured: false,
      ready: false,
    })
  })

  test('PUT google-ai-ultra in Site Admin saves Client ID + encrypted Client Secret, forces oauth mode, never echoes the secret, and supports clearing', async () => {
    const { adapter, rows } = createFakeProviderDb()
    const deps: ProviderRouteDeps = { db: adapter }

    const res = await handlePutAdminProvider(
      adminLocals,
      'google-ai-ultra',
      jsonPut('http://localhost/api/admin/providers/google-ai-ultra', {
        authMode: 'api-key',
        oauthClientId: 'site-c.apps.googleusercontent.com',
        oauthClientSecret: 'GOCSPX-site-c-secret',
        configJson: { oauthClientSecretEncrypted: 'v2:smuggled', defaultModel: 'gemini-4-carbon' },
      }),
      deps,
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      provider: {
        authMode: string
        configJson: Record<string, unknown>
        oauthClient: { clientId: string; hasClientSecret: boolean; clientSecretMask: string; ready: boolean }
      }
    }
    expect(body.provider.authMode).toBe('oauth')
    expect(body.provider.oauthClient.clientId).toBe('site-c.apps.googleusercontent.com')
    expect(body.provider.oauthClient.hasClientSecret).toBe(true)
    expect(body.provider.oauthClient.ready).toBe(true)
    expect(body.provider.oauthClient.clientSecretMask).not.toContain('site-c-secret')
    expect(body.provider.configJson.oauthClientSecretEncrypted).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('GOCSPX-site-c-secret')

    const row = rows.get('google-ai-ultra')!
    const cfg = row.configJson as Record<string, string>
    expect(row.authMode).toBe('oauth')
    expect(cfg.oauthClientId).toBe('site-c.apps.googleusercontent.com')
    expect(cfg.oauthClientSecretEncrypted).not.toBe('v2:smuggled')
    expect(cfg.oauthClientSecretEncrypted).not.toContain('GOCSPX')
    const { decryptSecret } = await import('@meal-plan/ai/secrets')
    const { getSecretsMasterKey } = await import('../src/lib/server/env')
    expect(decryptSecret(cfg.oauthClientSecretEncrypted!, getSecretsMasterKey(), 'site')).toBe('GOCSPX-site-c-secret')

    // Partial update (Client ID only) keeps the encrypted secret
    await handlePutAdminProvider(
      adminLocals,
      'google-ai-ultra',
      jsonPut('http://localhost/api/admin/providers/google-ai-ultra', { oauthClientId: 'site-c-2.apps.googleusercontent.com' }),
      deps,
    )
    const cfg2 = rows.get('google-ai-ultra')!.configJson as Record<string, string>
    expect(cfg2.oauthClientId).toBe('site-c-2.apps.googleusercontent.com')
    expect(cfg2.oauthClientSecretEncrypted).toBe(cfg.oauthClientSecretEncrypted)

    // Clear the client
    await handlePutAdminProvider(
      adminLocals,
      'google-ai-ultra',
      jsonPut('http://localhost/api/admin/providers/google-ai-ultra', { clearOAuthClient: true }),
      deps,
    )
    const cfg3 = rows.get('google-ai-ultra')!.configJson as Record<string, string>
    expect(cfg3.oauthClientId).toBeUndefined()
    expect(cfg3.oauthClientSecretEncrypted).toBeUndefined()
  })

  test('household PUT blocks OAuth client credential writes (403) and household GET inherits ready from site row without leaking credentials', async () => {
    const siteDb = createFakeProviderDb()
    const hhDb = createFakeProviderDb()
    const hhDeps: ProviderRouteDeps = { db: hhDb.adapter, siteDb: siteDb.adapter }

    // Household PUT cannot write oauthClientId, oauthClientSecret, clearOAuthClient, or configJson.oauthClientId
    for (const payload of [
      { oauthClientId: 'hh-client.apps.googleusercontent.com' },
      { oauthClientSecret: 'GOCSPX-hh-secret' },
      { clearOAuthClient: true },
      { configJson: { oauthClientId: 'hh-smuggled.apps.googleusercontent.com' } },
    ]) {
      const blocked = await handlePutHouseholdProvider(
        famOwnerLocals,
        'google-ai-ultra',
        jsonPut('http://localhost/api/household/providers/google-ai-ultra', payload),
        hhDeps,
      )
      expect(blocked.status).toBe(403)
    }

    // Before site config: household sees ready = false
    const beforeList = await handleListHouseholdProviders(famOwnerLocals, hhDeps)
    expect(beforeList.status).toBe(200)
    const beforeBody = (await beforeList.json()) as {
      providers: Array<{ id: string; oauthClient?: { clientId: string | null; hasClientSecret: boolean; clientSecretMask: string | null; ready: boolean } }>
    }
    const beforeUltra = beforeBody.providers.find((p) => p.id === 'google-ai-ultra')
    expect(beforeUltra?.oauthClient?.ready).toBe(false)

    // Configure OAuth client at Site Admin scope
    const siteRes = await handlePutAdminProvider(
      adminLocals,
      'google-ai-ultra',
      jsonPut('http://localhost/api/admin/providers/google-ai-ultra', {
        oauthClientId: 'global-app.apps.googleusercontent.com',
        oauthClientSecret: 'GOCSPX-global-secret',
      }),
      { db: siteDb.adapter },
    )
    expect(siteRes.status).toBe(200)

    // After site config: household list and single GET both see ready = true, with no credential leakage
    const afterList = await handleListHouseholdProviders(famOwnerLocals, hhDeps)
    const afterListBody = (await afterList.json()) as {
      providers: Array<{ id: string; oauthClient?: { clientId: string | null; hasClientSecret: boolean; clientSecretMask: string | null; envConfigured: boolean; ready: boolean } }>
    }
    const afterUltra = afterListBody.providers.find((p) => p.id === 'google-ai-ultra')
    expect(afterUltra?.oauthClient).toEqual({
      clientId: null,
      hasClientSecret: false,
      clientSecretMask: null,
      envConfigured: false,
      ready: true,
    })
    expect(JSON.stringify(afterListBody)).not.toContain('global-app.apps.googleusercontent.com')
    expect(JSON.stringify(afterListBody)).not.toContain('GOCSPX')

    const singleGet = await handleGetHouseholdProvider(famOwnerLocals, 'google-ai-ultra', hhDeps)
    expect(singleGet.status).toBe(200)
    const singleBody = (await singleGet.json()) as {
      provider: { oauthClient?: { clientId: string | null; hasClientSecret: boolean; clientSecretMask: string | null; ready: boolean } }
    }
    expect(singleBody.provider.oauthClient?.ready).toBe(true)
    expect(singleBody.provider.oauthClient?.clientId).toBeNull()
  })

  test('household OAuth proxy forwards start + pasted callback input (and rejects empty input) with household scope', async () => {
    const { adapter } = createFakeProviderDb()
    const calls: Array<{ path: string; method?: string; body?: Record<string, unknown> }> = []
    const deps: ProviderRouteDeps = {
      db: adapter,
      callAgentsJson: (async (path: string, opts?: { method?: string; body?: Record<string, unknown> }) => {
        calls.push({ path, method: opts?.method, body: opts?.body })
        if (path.endsWith('/input')) {
          return { ok: true, status: 200, data: { ok: true, signedIn: true, account: 'owner@gmail.test', login: { phase: 'done' } } }
        }
        return {
          ok: true,
          status: 200,
          data: { ok: true, signedIn: false, login: { phase: 'waiting', verificationUri: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' } },
        }
      }) as never,
    }
    const post = (body: unknown) =>
      handlePostHouseholdProviderOAuth(
        famOwnerLocals,
        'google-ai-ultra',
        new Request('http://localhost/api/household/providers/google-ai-ultra/oauth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        deps,
      )

    const start = await post({ action: 'start' })
    expect(start.status).toBe(200)
    expect(calls[0]).toEqual({ path: '/api/oauth/google-ai-ultra/start', method: 'POST', body: { scope: famScope } })

    const empty = await post({ action: 'input', input: '  ' })
    expect(empty.status).toBe(400)
    expect(calls).toHaveLength(1)

    const pasted = 'http://127.0.0.1:53682/oauth2callback?state=S&code=4%2F0A'
    const input = await post({ action: 'input', input: pasted })
    expect(input.status).toBe(200)
    const inputBody = (await input.json()) as { signedIn: boolean; account: string; action: string }
    expect(inputBody.signedIn).toBe(true)
    expect(inputBody.account).toBe('owner@gmail.test')
    expect(inputBody.action).toBe('input')
    expect(calls[1]).toEqual({
      path: '/api/oauth/google-ai-ultra/input',
      method: 'POST',
      body: { scope: famScope, input: pasted },
    })
  })

  test('Test Connection: google probes GET /v1beta/models with x-goog-api-key (live models persisted) and google-ai-ultra uses the OAuth Bearer token', async () => {
    const encKey = encryptProviderSecret('AIza-family-key', famScope)
    const encBlob = encryptProviderSecret(
      JSON.stringify({ access: 'ya29.family-ultra', refresh: 'r', expires: Date.now() + 3600_000, extra: { dpopKey: { kty: 'EC' } } }),
      famScope,
    )
    const { adapter, rows } = createFakeProviderDb([
      baseRow({
        id: 'google',
        label: 'Google AI (Gemini API)',
        runtimeApi: 'google-generative-ai',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        encryptedSecret: encKey.encryptedSecret,
        secretMask: encKey.secretMask,
      }),
      baseRow({
        id: 'google-ai-ultra',
        label: 'Google AI Ultra Plan',
        runtimeApi: 'google-interactions',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        authMode: 'oauth',
        encryptedSecret: encBlob.encryptedSecret,
        secretMask: 'ya29••••',
        oauthAccountEmail: 'owner@gmail.test',
        oauthExpiresAt: new Date(Date.now() + 3600_000),
      }),
    ])
    const seen: Array<{ url: string; apiKey: string | null; auth: string | null }> = []
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      seen.push({ url: String(input), apiKey: headers.get('x-goog-api-key'), auth: headers.get('authorization') })
      return new Response(
        JSON.stringify({
          models: [
            { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-3-pro-preview', displayName: 'Gemini 3 Pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch)

    const googleRes = await handleTestHouseholdProvider(
      famOwnerLocals,
      'google',
      new Request('http://localhost/api/household/providers/google/test', { method: 'POST' }),
      { db: adapter },
    )
    expect(googleRes.status).toBe(200)
    const googleBody = (await googleRes.json()) as { reachable: boolean; verified: boolean; source: string; models: string[]; message: string }
    expect(googleBody.reachable).toBe(true)
    expect(googleBody.verified).toBe(true)
    expect(googleBody.source).toBe('live')
    expect(googleBody.models).toEqual(['gemini-3-pro-preview', 'gemini-2.5-flash'])
    expect(googleBody.message).toContain('Gemini API key verified')
    expect(seen[0]!.url.startsWith('https://generativelanguage.googleapis.com/v1beta/models')).toBe(true)
    expect(seen[0]!.apiKey).toBe('AIza-family-key')
    expect(seen[0]!.url).not.toContain('AIza-family-key')
    expect(rows.get('google')!.configJson.modelIds).toEqual(['gemini-3-pro-preview', 'gemini-2.5-flash'])
    expect(rows.get('google')!.configJson.defaultModel).toBe('gemini-3-pro-preview')

    const ultraRes = await handleTestHouseholdProvider(
      famOwnerLocals,
      'google-ai-ultra',
      new Request('http://localhost/api/household/providers/google-ai-ultra/test', { method: 'POST' }),
      { db: adapter },
    )
    const ultraBody = (await ultraRes.json()) as { reachable: boolean; verified: boolean; message: string }
    expect(ultraBody.reachable).toBe(true)
    expect(ultraBody.verified).toBe(true)
    expect(ultraBody.message).toContain('Google AI Ultra OAuth verified')
    expect(seen[1]!.auth).toBe('Bearer ya29.family-ultra')
    expect(seen[1]!.apiKey).toBeNull()

    // Upstream JSON errors surface verbatim (no generic "Request failed")
    fetchSpy.mockImplementation((async () =>
      new Response(JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }), {
        status: 400,
      })) as unknown as typeof fetch)
    const badRes = await handleTestHouseholdProvider(
      famOwnerLocals,
      'google',
      new Request('http://localhost/api/household/providers/google/test', { method: 'POST' }),
      { db: adapter },
    )
    const badBody = (await badRes.json()) as { reachable: boolean; error: string }
    expect(badBody.reachable).toBe(false)
    expect(badBody.error).toBe('HTTP 400: API key not valid. Please pass a valid API key. (INVALID_ARGUMENT)')
    expect(rows.get('google')!.verified).toBe(false)
  })

  function verifiedVoiceDb() {
    const encStt = encryptProviderSecret('sk-family-stt', famScope)
    const encTts = encryptProviderSecret('xi-family-tts', famScope)
    const encChat = encryptProviderSecret('xai-family-chat', famScope)
    return createFakeProviderDb([
      baseRow({
        id: 'elevenlabs-scribe',
        lane: 'stt',
        label: 'ElevenLabs Scribe',
        runtimeApi: 'elevenlabs-scribe',
        baseUrl: 'https://api.elevenlabs.io/v1',
        encryptedSecret: encStt.encryptedSecret,
        secretMask: encStt.secretMask,
        verified: true,
      }),
      baseRow({
        id: 'elevenlabs-tts',
        lane: 'voice',
        label: 'ElevenLabs TTS (Modular Voice Mode)',
        runtimeApi: 'elevenlabs-tts',
        baseUrl: 'https://api.elevenlabs.io/v1',
        encryptedSecret: encTts.encryptedSecret,
        secretMask: encTts.secretMask,
        verified: true,
      }),
      baseRow({
        id: 'xai',
        lane: 'chat',
        label: 'xAI / Grok',
        runtimeApi: 'openai-completions',
        baseUrl: 'https://api.x.ai/v1',
        encryptedSecret: encChat.encryptedSecret,
        secretMask: encChat.secretMask,
        verified: true,
      }),
    ])
  }

  test('POST /api/ai/transcribe accepts JSON base64 (incl. data: URLs) and multipart, forwards decoded audio with household scope, and rejects bad payloads', async () => {
    const { adapter } = verifiedVoiceDb()
    const forwarded: Array<{ url: string; bytes: number[]; type: string; name: string; scope: string; providerId: string; prompt: string | null }> = []
    const agentsFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const form = init?.body as FormData
      const audio = form.get('audio') as File
      forwarded.push({
        url: String(url),
        bytes: [...new Uint8Array(await audio.arrayBuffer())],
        type: audio.type,
        name: audio.name,
        scope: String(form.get('scope')),
        providerId: String(form.get('providerId')),
        prompt: form.get('prompt') as string | null,
      })
      return new Response(JSON.stringify({ ok: true, text: 'add two eggs to breakfast', provider: 'elevenlabs-scribe' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const deps: ProviderRouteDeps = { db: adapter, fetchImpl: agentsFetch, agentsUrl: 'http://agents.test' }

    const audio = new Uint8Array([26, 69, 223, 163, 1, 2, 3, 4])
    const jsonRes = await handlePostTranscribe(
      famOwnerLocals,
      new Request('http://homelab.lan/api/ai/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://10.0.0.5:3000' },
        body: JSON.stringify({
          audioBase64: Buffer.from(audio).toString('base64'),
          mimeType: 'audio/webm;codecs=opus',
          filename: 'voice-turn.webm',
          prompt: 'Fairlife, Chobani',
          language: 'en',
        }),
      }),
      deps,
    )
    expect(jsonRes.status).toBe(200)
    const jsonBody = (await jsonRes.json()) as { ok: boolean; text: string }
    expect(jsonBody.ok).toBe(true)
    expect(jsonBody.text).toBe('add two eggs to breakfast')
    expect(forwarded[0]!.url).toBe('http://agents.test/api/ai/transcribe')
    expect(forwarded[0]!.bytes).toEqual([...audio])
    expect(forwarded[0]!.type.startsWith('audio/webm')).toBe(true)
    expect(forwarded[0]!.name).toBe('voice-turn.webm')
    expect(forwarded[0]!.scope).toBe(famScope)
    expect(forwarded[0]!.providerId).toBe('elevenlabs-scribe')
    expect(forwarded[0]!.prompt).toBe('Fairlife, Chobani')

    // data: URL base64 with mime inferred
    const dataUrlRes = await handlePostTranscribe(
      famOwnerLocals,
      new Request('http://homelab.lan/api/ai/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64: `data:audio/mp4;base64,${Buffer.from(audio).toString('base64')}` }),
      }),
      deps,
    )
    expect(dataUrlRes.status).toBe(200)
    expect(forwarded[1]!.type).toBe('audio/mp4')
    expect(forwarded[1]!.name).toBe('recording.m4a')

    // Multipart still supported
    const form = new FormData()
    form.append('audio', new File([audio], 'clip.webm', { type: 'audio/webm' }))
    const multipartRes = await handlePostTranscribe(
      famOwnerLocals,
      new Request('http://homelab.lan/api/ai/transcribe', { method: 'POST', body: form }),
      deps,
    )
    expect(multipartRes.status).toBe(200)
    expect(forwarded[2]!.bytes).toEqual([...audio])

    // Bad payloads
    const badB64 = await handlePostTranscribe(
      famOwnerLocals,
      new Request('http://homelab.lan/api/ai/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64: '!!!not-base64!!!' }),
      }),
      deps,
    )
    expect(badB64.status).toBe(400)
    const emptyAudio = await handlePostTranscribe(
      famOwnerLocals,
      new Request('http://homelab.lan/api/ai/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64: '' }),
      }),
      deps,
    )
    expect(emptyAudio.status).toBe(400)
    const unsupported = await handlePostTranscribe(
      famOwnerLocals,
      new Request('http://homelab.lan/api/ai/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: 'hello',
      }),
      deps,
    )
    expect(unsupported.status).toBe(415)
    const unauth = await handlePostTranscribe(
      unauthLocals,
      new Request('http://homelab.lan/api/ai/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64: Buffer.from(audio).toString('base64') }),
      }),
      deps,
    )
    expect(unauth.status).toBe(401)
    expect(forwarded).toHaveLength(3)
  })

  test('voice turn loop: session (agent forced to kitchen-chat) -> JSON transcribe -> speak returns ElevenLabs MP3, all household-scoped', async () => {
    const { adapter } = verifiedVoiceDb()
    const sessionCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const sessionRes = await handlePostVoiceSession(
      famOwnerLocals,
      new Request('http://homelab.lan/api/ai/voice/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'product-researcher', mode: 'modular' }),
      }),
      {
        db: adapter,
        callAgentsJson: (async (path: string, opts?: { body?: Record<string, unknown> }) => {
          sessionCalls.push({ path, body: opts?.body ?? {} })
          return {
            ok: true,
            status: 200,
            data: { ok: true, mode: 'modular', providerId: 'elevenlabs-tts', providerLabel: 'ElevenLabs TTS (Modular Voice Mode)' },
          }
        }) as never,
      },
    )
    expect(sessionRes.status).toBe(200)
    const session = (await sessionRes.json()) as { mode: string; endpoints: { turn: string; transcribe: string } }
    expect(session.mode).toBe('modular')
    expect(sessionCalls[0]!.body.agentId).toBe('kitchen-chat')
    expect(sessionCalls[0]!.body.scope).toBe(famScope)
    expect(session.endpoints.turn).toBe('/api/agents/kitchen-chat/turn')
    expect(session.endpoints.transcribe).toBe('/api/ai/transcribe')

    const agentCalls: string[] = []
    const agentsFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url)
      agentCalls.push(u)
      if (u.endsWith('/api/ai/transcribe')) {
        return new Response(JSON.stringify({ ok: true, text: 'what can I cook tonight?' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      const forwarded = JSON.parse(String(init?.body)) as { scope: string; providerId: string; text: string }
      expect(forwarded.scope).toBe(famScope)
      expect(forwarded.providerId).toBe('elevenlabs-tts')
      return new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x44]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } })
    }) as unknown as typeof fetch
    const deps: ProviderRouteDeps = { db: adapter, fetchImpl: agentsFetch, agentsUrl: 'http://agents.test' }

    const stt = await handlePostTranscribe(
      famOwnerLocals,
      new Request('http://homelab.lan/api/ai/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64: Buffer.from([1, 2, 3]).toString('base64'), mimeType: 'audio/webm' }),
      }),
      deps,
    )
    const sttBody = (await stt.json()) as { text: string }
    expect(sttBody.text).toBe('what can I cook tonight?')

    const speak = await handlePostSpeak(
      famOwnerLocals,
      new Request('http://homelab.lan/api/ai/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Try sheet-pan chicken fajitas.' }),
      }),
      deps,
    )
    expect(speak.status).toBe(200)
    expect(speak.headers.get('content-type')).toBe('audio/mpeg')
    expect([...new Uint8Array(await speak.arrayBuffer())]).toEqual([0xff, 0xfb, 0x90, 0x44])
    expect(agentCalls).toEqual(['http://agents.test/api/ai/transcribe', 'http://agents.test/api/ai/speak'])

    // /api/ai/chat still refuses product-researcher for family turns (the client never sends it)
    const chatRes = await postAiChat({
      locals: famOwnerLocals,
      request: new Request('http://homelab.lan/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'product-researcher', message: 'hi' }),
      }),
    } as never)
    expect(chatRes.status).toBe(403)
  })

  test('client api.transcribeAudio uploads JSON base64 and request() surfaces plain-text 403 bodies instead of "Request failed (403)"', async () => {
    const { api, ApiError } = await import('../src/lib/client/api')
    const sent: Array<{ url: string; contentType: string | null; body: unknown }> = []
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
      sent.push({
        url: String(input),
        contentType: new Headers(init?.headers).get('content-type'),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
      })
      if (sent.length === 1) {
        return new Response(JSON.stringify({ ok: true, text: 'two eggs' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('Cross-site POST form submissions are forbidden', {
        status: 403,
        headers: { 'Content-Type': 'text/plain' },
      })
    }) as unknown as typeof fetch)

    const blob = new Blob([new Uint8Array([9, 8, 7])], { type: 'audio/webm;codecs=opus' })
    const res = await api.transcribeAudio(blob, 'speech.webm', { providerId: 'elevenlabs-scribe', language: 'en' })
    expect(res.text).toBe('two eggs')
    expect(sent[0]!.url).toBe('/api/ai/transcribe')
    expect(sent[0]!.contentType).toBe('application/json')
    expect(sent[0]!.body).toEqual({
      audioBase64: Buffer.from([9, 8, 7]).toString('base64'),
      mimeType: 'audio/webm',
      filename: 'speech.webm',
      providerId: 'elevenlabs-scribe',
      language: 'en',
    })

    let caught: unknown = null
    try {
      await api.transcribeAudio(blob)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(ApiError)
    expect((caught as InstanceType<typeof ApiError>).status).toBe(403)
    expect((caught as Error).message).toContain('Cross-site POST form submissions are forbidden')
    expect((caught as Error).message).not.toBe('Request failed (403)')
  })

  test('SvelteKit CSRF trusts all origins so LAN/reverse-proxy multipart voice uploads never 403', async () => {
    const config = await Bun.file(new URL('../vite.config.ts', import.meta.url)).text()
    expect(config).toMatch(/csrf:\s*\{\s*trustedOrigins:\s*\[\s*'\*'\s*\]/)
  })
})
