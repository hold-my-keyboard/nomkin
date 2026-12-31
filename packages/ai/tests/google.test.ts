import { describe, expect, test } from 'bun:test'
import {
  BUILTIN_CHAT_PROVIDERS,
  OAUTH_SUPPORTED_PROVIDERS,
  chatProviderAuthModes,
  compareGoogleModelIdsDesc,
  formatUpstreamError,
  googleAuthHeaders,
  isOAuthOnlyChatProvider,
  isOAuthSupportedProvider,
  listGoogleModels,
  normalizeOAuthProviderId,
  probeGoogleConnection,
  readOAuthClientConfig,
  stripOAuthClientSecret,
} from '../src'

type Captured = { url: string; headers: Record<string, string>; method: string; body?: string }

function headersToRecord(init?: RequestInit): Record<string, string> {
  const out: Record<string, string> = {}
  new Headers(init?.headers).forEach((v, k) => {
    out[k.toLowerCase()] = v
  })
  return out
}

const GOOGLE_MODELS_PAGE_1 = {
  models: [
    {
      name: 'models/gemini-2.5-flash',
      displayName: 'Gemini 2.5 Flash',
      inputTokenLimit: 1048576,
      supportedGenerationMethods: ['generateContent', 'countTokens'],
      thinking: true,
    },
    {
      name: 'models/text-embedding-004',
      displayName: 'Text Embedding 004',
      supportedGenerationMethods: ['embedContent'],
    },
    {
      name: 'models/gemini-embedding-001',
      displayName: 'Gemini Embedding',
      supportedGenerationMethods: ['embedContent', 'generateContent'],
    },
    {
      name: 'models/imagen-4.0-generate-001',
      displayName: 'Imagen 4',
      supportedGenerationMethods: ['predict'],
    },
    {
      name: 'models/gemini-2.5-pro',
      displayName: 'Gemini 2.5 Pro',
      inputTokenLimit: 1048576,
      supportedGenerationMethods: ['generateContent'],
      thinking: true,
    },
  ],
  nextPageToken: 'page-2',
}

const GOOGLE_MODELS_PAGE_2 = {
  models: [
    {
      name: 'models/gemini-3-pro-preview',
      displayName: 'Gemini 3 Pro Preview',
      inputTokenLimit: 1048576,
      supportedGenerationMethods: ['generateContent'],
      thinking: true,
    },
    {
      name: 'models/gemini-2.5-flash-preview-tts',
      displayName: 'Gemini 2.5 Flash TTS',
      supportedGenerationMethods: ['generateContent'],
    },
    {
      name: 'models/gemini-2.0-flash',
      displayName: 'Gemini 2.0 Flash',
      supportedGenerationMethods: ['generateContent'],
    },
    {
      name: 'models/gemini-2.5-flash-lite',
      displayName: 'Gemini 2.5 Flash-Lite',
      supportedGenerationMethods: ['generateContent'],
    },
  ],
}

describe('Google AI (Gemini API key) & Google AI Ultra provider definitions', () => {
  test('google is an api-key Gemini provider with NO hardcoded fallback models', () => {
    const google = BUILTIN_CHAT_PROVIDERS.find((p) => p.id === 'google')!
    expect(google).toBeDefined()
    expect(google.runtimeApi).toBe('google-generative-ai')
    expect(google.defaultBaseUrl).toBe('https://generativelanguage.googleapis.com/v1beta')
    expect(google.fallbackModels).toEqual([])
    expect(google.visionCapable).toBe(true)
    expect(google.supportsTools).toBe(true)
    expect(google.supportsReasoning).toBe(true)
    expect(chatProviderAuthModes(google)).toEqual(['api-key'])
    expect(google.signIn).toBeUndefined()
  })

  test('google-ai-ultra is an OAuth-only google-interactions provider requiring the app client credentials', () => {
    const ultra = BUILTIN_CHAT_PROVIDERS.find((p) => p.id === 'google-ai-ultra')!
    expect(ultra).toBeDefined()
    expect(ultra.runtimeApi).toBe('google-interactions')
    expect(ultra.fallbackModels).toEqual([])
    expect(ultra.oauthProviderId).toBe('google-ai-ultra')
    expect(chatProviderAuthModes(ultra)).toEqual(['oauth'])
    expect(isOAuthOnlyChatProvider(ultra)).toBe(true)
    expect(isOAuthOnlyChatProvider(BUILTIN_CHAT_PROVIDERS.find((p) => p.id === 'xai'))).toBe(false)
    expect(ultra.signIn?.flow).toBe('google-ai-ultra')
    expect(ultra.signIn?.requiresClientCredentials).toBe(true)
    expect(ultra.signIn?.manualCallback).toBe(true)
  })

  test('OAuth helpers recognize google-ai-ultra alongside xai and openai-codex', () => {
    expect(OAUTH_SUPPORTED_PROVIDERS).toContain('google-ai-ultra')
    expect(normalizeOAuthProviderId('Google-AI-Ultra')).toBe('google-ai-ultra')
    expect(normalizeOAuthProviderId('openai')).toBe('openai-codex')
    expect(normalizeOAuthProviderId('google')).toBeNull()
    expect(isOAuthSupportedProvider('google-ai-ultra')).toBe(true)
    expect(isOAuthSupportedProvider('deepseek')).toBe(false)
  })

  test('OAuth client config helpers read fields and never leak the encrypted secret', () => {
    const cfg = {
      defaultModel: 'gemini-4-carbon',
      oauthClientId: ' 123.apps.googleusercontent.com ',
      oauthClientSecretEncrypted: 'v2:cipher',
      oauthClientSecretMask: 'GOCS••••abcd',
    }
    expect(readOAuthClientConfig(cfg)).toEqual({
      oauthClientId: '123.apps.googleusercontent.com',
      oauthClientSecretEncrypted: 'v2:cipher',
      oauthClientSecretMask: 'GOCS••••abcd',
    })
    expect(readOAuthClientConfig(null)).toEqual({})
    const stripped = stripOAuthClientSecret(cfg) as Record<string, unknown>
    expect(stripped.oauthClientSecretEncrypted).toBeUndefined()
    expect(stripped.oauthClientId).toBe(' 123.apps.googleusercontent.com ')
    expect(stripped.oauthClientSecretMask).toBe('GOCS••••abcd')
  })
})

describe('listGoogleModels / probeGoogleConnection', () => {
  test('sorts Gemini ids newest-first with decimal-aware versions and tier ranking', () => {
    const ids = [
      'gemini-2.0-flash',
      'gemini-2.5-flash',
      'gemma-3-27b-it',
      'gemini-2.5-flash-lite',
      'gemini-3-pro-preview',
      'gemini-2.5-pro',
      'gemini-3.5-flash',
    ]
    expect([...ids].sort(compareGoogleModelIdsDesc)).toEqual([
      'gemini-3.5-flash',
      'gemini-3-pro-preview',
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.0-flash',
      'gemma-3-27b-it',
    ])
  })

  test('API key listing uses x-goog-api-key, paginates, strips models/ prefix and filters non-chat models', async () => {
    const calls: Captured[] = []
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, headers: headersToRecord(init), method: init?.method ?? 'GET' })
      const page = new URL(url).searchParams.get('pageToken') === 'page-2' ? GOOGLE_MODELS_PAGE_2 : GOOGLE_MODELS_PAGE_1
      return new Response(JSON.stringify(page), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch

    const res = await listGoogleModels({ apiKey: 'AIza-test-key', fetchImpl })
    expect(res.ok).toBe(true)
    expect(calls).toHaveLength(2)
    expect(calls[0]!.url.startsWith('https://generativelanguage.googleapis.com/v1beta/models')).toBe(true)
    expect(calls[0]!.headers['x-goog-api-key']).toBe('AIza-test-key')
    expect(calls[0]!.headers.authorization).toBeUndefined()
    expect(calls[0]!.url).not.toContain('AIza-test-key')
    expect(res.models.map((m) => m.id)).toEqual([
      'gemini-3-pro-preview',
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.0-flash',
    ])
    const pro = res.models.find((m) => m.id === 'gemini-2.5-pro')!
    expect(pro.label).toBe('Gemini 2.5 Pro')
    expect(pro.contextWindow).toBe(1048576)
    expect(pro.vision).toBe(true)
    expect(pro.reasoning).toBe(true)
  })

  test('OAuth access token listing sends Bearer auth and surfaces upstream JSON errors verbatim', async () => {
    const calls: Captured[] = []
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), headers: headersToRecord(init), method: init?.method ?? 'GET' })
      return new Response(
        JSON.stringify({
          error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' },
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const bearer = await listGoogleModels({ accessToken: 'ya29.ultra-token', fetchImpl })
    expect(calls[0]!.headers.authorization).toBe('Bearer ya29.ultra-token')
    expect(calls[0]!.headers['x-goog-api-key']).toBeUndefined()
    expect(bearer.ok).toBe(false)
    expect(bearer.error).toBe('HTTP 400: API key not valid. Please pass a valid API key. (INVALID_ARGUMENT)')

    const none = await listGoogleModels({ fetchImpl })
    expect(none.ok).toBe(false)
    expect(none.error).toContain('required')
    expect(googleAuthHeaders({ apiKey: 'k', accessToken: 't' })).toEqual({ Authorization: 'Bearer t' })
  })

  test('formatUpstreamError unwraps Google array envelopes, OAuth errors, and plain text', () => {
    expect(formatUpstreamError(403, JSON.stringify([{ error: { message: 'Permission denied', status: 'PERMISSION_DENIED' } }]))).toBe(
      'HTTP 403: Permission denied (PERMISSION_DENIED)',
    )
    expect(formatUpstreamError(400, JSON.stringify({ error: 'invalid_grant', error_description: 'Token revoked' }))).toBe(
      'HTTP 400: invalid_grant: Token revoked',
    )
    expect(formatUpstreamError(502, 'Bad gateway')).toBe('HTTP 502: Bad gateway')
    expect(formatUpstreamError(500, '')).toBe('HTTP 500')
  })

  test('probeGoogleConnection verifies api-key via live listing and reports real errors', async () => {
    const okFetch = (async () =>
      new Response(JSON.stringify(GOOGLE_MODELS_PAGE_2), { status: 200 })) as unknown as typeof fetch
    const ok = await probeGoogleConnection({ mode: 'api-key', apiKey: 'AIza-good', fetchImpl: okFetch })
    expect(ok.ok).toBe(true)
    expect(ok.source).toBe('live')
    expect(ok.message).toContain('Gemini API key verified')
    expect(ok.models[0]!.id).toBe('gemini-3-pro-preview')

    const badFetch = (async () =>
      new Response(JSON.stringify({ error: { message: 'API key expired. Please renew the API key.', status: 'INVALID_ARGUMENT' } }), {
        status: 400,
      })) as unknown as typeof fetch
    const bad = await probeGoogleConnection({ mode: 'api-key', apiKey: 'AIza-old', fetchImpl: badFetch })
    expect(bad.ok).toBe(false)
    expect(bad.error).toBe('HTTP 400: API key expired. Please renew the API key. (INVALID_ARGUMENT)')
  })

  test('probeGoogleConnection (Google AI Ultra OAuth) falls back to a 1-token interactions ping when listing is not permitted', async () => {
    const calls: Captured[] = []
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, headers: headersToRecord(init), method: init?.method ?? 'GET', body: init?.body as string | undefined })
      if (url.includes('/models')) {
        return new Response(
          JSON.stringify({ error: { message: 'Request had insufficient authentication scopes.', status: 'PERMISSION_DENIED' } }),
          { status: 403 },
        )
      }
      return new Response('event: interaction.completed\ndata: {}\n\n', {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }) as unknown as typeof fetch

    const res = await probeGoogleConnection({
      mode: 'oauth',
      accessToken: 'ya29.ultra',
      model: 'gemini-4-carbon',
      fetchImpl,
    })
    expect(res.ok).toBe(true)
    expect(res.message).toContain('gemini-4-carbon')
    const ping = calls.find((c) => c.url.endsWith('/interactions:createPerUserQuota'))!
    expect(ping.method).toBe('POST')
    expect(ping.headers.authorization).toBe('Bearer ya29.ultra')
    const body = JSON.parse(ping.body!) as { model: string; store: boolean; input: Array<{ type: string }> }
    expect(body.model).toBe('gemini-4-carbon')
    expect(body.store).toBe(false)
    expect(body.input[0]!.type).toBe('user_input')

    const noModel = await probeGoogleConnection({ mode: 'oauth', accessToken: 'ya29.ultra', fetchImpl })
    expect(noModel.ok).toBe(false)
    expect(noModel.error).toBe('HTTP 403: Request had insufficient authentication scopes. (PERMISSION_DENIED)')

    const rejectFetch = (async (input: string | URL | Request) =>
      String(input).includes('/models')
        ? new Response('{}', { status: 403 })
        : new Response(JSON.stringify({ error: { message: 'Ultra plan required', status: 'FAILED_PRECONDITION' } }), {
            status: 400,
          })) as unknown as typeof fetch
    const rejected = await probeGoogleConnection({
      mode: 'oauth',
      accessToken: 'ya29.free',
      model: 'gemini-4-carbon',
      fetchImpl: rejectFetch,
    })
    expect(rejected.ok).toBe(false)
    expect(rejected.error).toBe('HTTP 400: Ultra plan required (FAILED_PRECONDITION)')
  })

  test('probeGoogleConnection strips trailing /interactions from baseUrl and returns actionable hint on 404 Method not found', async () => {
    const urls: string[] = []
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      urls.push(url)
      if (url.includes('/models')) {
        return new Response(
          JSON.stringify({ error: { message: 'Request had insufficient authentication scopes.', status: 'PERMISSION_DENIED' } }),
          { status: 403 },
        )
      }
      return new Response(
        JSON.stringify({ error: { code: 404, message: 'Method not found.', status: 'NOT_FOUND' } }),
        { status: 404 },
      )
    }) as unknown as typeof fetch

    const res = await probeGoogleConnection({
      mode: 'oauth',
      accessToken: 'ya29.ultra',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/interactions/',
      model: 'gemini-4-carbon',
      fetchImpl,
    })
    expect(res.ok).toBe(false)
    expect(urls[0]).toStartWith('https://generativelanguage.googleapis.com/v1beta/models?')
    expect(urls[1]).toBe('https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota')
    expect(res.error).toContain('Method not found')
    expect(res.error).toContain('allowlisted')
    expect(res.error).toContain('Gemini API')

    const modelNotFoundFetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/models')) {
        return new Response(
          JSON.stringify({ error: { message: 'Request had insufficient authentication scopes.', status: 'PERMISSION_DENIED' } }),
          { status: 403 },
        )
      }
      return new Response(
        JSON.stringify({ error: { code: 404, message: 'Model not found.', status: 'NOT_FOUND' } }),
        { status: 404 },
      )
    }) as unknown as typeof fetch

    const modelNotFound = await probeGoogleConnection({
      mode: 'oauth',
      accessToken: 'ya29.ultra',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-does-not-exist',
      fetchImpl: modelNotFoundFetch,
    })
    expect(modelNotFound.ok).toBe(false)
    expect(modelNotFound.error).toContain('Model not found')
    expect(modelNotFound.error).not.toContain('allowlisted')
  })
})
