export interface RecordedProviderRequest {
  method: string
  path: string
  headers: Record<string, string>
  promptField?: string | null
  bodyText?: string
}

export interface MockProviderServer {
  port: number
  baseUrl: string
  v1BaseUrl: string
  failV1BaseUrl: string
  error500V1BaseUrl: string
  realtimeWsUrl: string
  failRealtimeWsUrl: string
  anthropicBaseUrl: string
  elevenlabsBaseUrl: string
  deepgramBaseUrl: string
  requests: RecordedProviderRequest[]
  setExpectedBearer: (token: string | null) => void
  setMode: (mode: 'pass' | 'fail-401' | 'fail-500') => void
  clearRequests: () => void
  close: () => void
}

export function startMockProviderServer(): MockProviderServer {
  let expectedBearer: string | null = null
  let mode: 'pass' | 'fail-401' | 'fail-500' = 'pass'
  const requests: RecordedProviderRequest[] = []

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req, srv) {
      const url = new URL(req.url)
      const headers: Record<string, string> = {}
      req.headers.forEach((v, k) => {
        headers[k.toLowerCase()] = v
      })

      if (headers['upgrade']?.toLowerCase() === 'websocket') {
        requests.push({
          method: req.method,
          path: url.pathname,
          headers,
        })
        if (url.pathname.startsWith('/fail/') || mode === 'fail-401') {
          return new Response('Unauthorized', { status: 401 })
        }
        if (url.pathname.startsWith('/error500/') || mode === 'fail-500') {
          return new Response('Mock upstream internal error', { status: 500 })
        }
        if (expectedBearer !== null) {
          const auth = headers['authorization'] ?? ''
          if (auth !== `Bearer ${expectedBearer}`) {
            return new Response('Unauthorized', { status: 401 })
          }
        }
        if (srv.upgrade(req)) {
          return undefined
        }
        return new Response('WebSocket upgrade failed', { status: 400 })
      }

      let promptField: string | null | undefined
      let bodyText: string | undefined

      const contentType = headers['content-type'] ?? ''
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        if (contentType.includes('multipart/form-data')) {
          try {
            const fd = await req.formData()
            const p = fd.get('prompt') ?? fd.get('vocabularyPrompt')
            promptField = typeof p === 'string' ? p : null
          } catch {
            promptField = null
          }
        } else {
          try {
            bodyText = await req.text()
          } catch {
            bodyText = undefined
          }
        }
      }

      requests.push({
        method: req.method,
        path: url.pathname,
        headers,
        promptField,
        bodyText,
      })

      if (url.pathname.startsWith('/fail/')) {
        return Response.json(
          { error: { message: 'Unauthorized mock provider key' } },
          { status: 401 },
        )
      }

      if (url.pathname.startsWith('/error500/')) {
        return Response.json(
          { error: { message: 'Mock upstream internal error' } },
          { status: 500 },
        )
      }

      if (mode === 'fail-401') {
        return Response.json(
          { error: { message: 'Mock server set to fail-401' } },
          { status: 401 },
        )
      }

      if (mode === 'fail-500') {
        return Response.json(
          { error: { message: 'Mock server set to fail-500' } },
          { status: 500 },
        )
      }

      if (expectedBearer !== null) {
        const auth = headers['authorization'] ?? ''
        if (auth !== `Bearer ${expectedBearer}`) {
          return Response.json(
            { error: { message: 'Invalid Bearer token' } },
            { status: 401 },
          )
        }
      }

      if (url.pathname === '/v1/models') {
        return Response.json({
          object: 'list',
          data: [
            { id: 'e2e-chat-model', owned_by: 'e2e-mock' },
            { id: 'whisper-1', owned_by: 'e2e-mock' },
            { id: 'kokoro', owned_by: 'e2e-mock' },
            { id: 'grok-voice-realtime', owned_by: 'e2e-mock' },
            { id: 'gpt-4o-mini-tts', owned_by: 'e2e-mock' },
          ],
        })
      }

      if (url.pathname === '/v1/audio/transcriptions') {
        return Response.json({ text: 'two eggs and toast' })
      }

      if (url.pathname === '/v1/audio/speech') {
        // Minimal valid MP3-like frame bytes
        const bytes = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00])
        return new Response(bytes, {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg' },
        })
      }

      if (url.pathname === '/v1/realtime/client_secrets' || url.pathname === '/v1/realtime/sessions') {
        return Response.json({
          value: 'ek_e2e_mock_realtime_secret',
          client_secret: { value: 'ek_e2e_mock_realtime_secret', expires_at: Math.floor(Date.now() / 1000) + 60 },
        })
      }

      if (url.pathname === '/v1/chat/completions') {
        return Response.json({
          id: 'chatcmpl-e2e',
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'Mock E2E response ready.' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        })
      }

      if (url.pathname === '/anthropic/v1/models') {
        return Response.json({
          data: [{ id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6' }],
        })
      }

      if (url.pathname === '/elevenlabs/v1/models') {
        return Response.json([{ model_id: 'scribe_v2', name: 'Scribe v2' }])
      }

      if (url.pathname === '/deepgram/projects') {
        return Response.json({ projects: [{ project_id: 'e2e', name: 'E2E' }] })
      }

      return Response.json({ ok: true })
    },
    websocket: {
      open() {},
      message() {},
      close() {},
    },
  })

  const port = server.port ?? 0
  const baseUrl = `http://127.0.0.1:${port}`

  return {
    port,
    baseUrl,
    v1BaseUrl: `${baseUrl}/v1`,
    failV1BaseUrl: `${baseUrl}/fail/v1`,
    error500V1BaseUrl: `${baseUrl}/error500/v1`,
    realtimeWsUrl: `ws://127.0.0.1:${port}/v1/realtime`,
    failRealtimeWsUrl: `ws://127.0.0.1:${port}/fail/v1/realtime`,
    anthropicBaseUrl: `${baseUrl}/anthropic`,
    elevenlabsBaseUrl: `${baseUrl}/elevenlabs/v1`,
    deepgramBaseUrl: `${baseUrl}/deepgram`,
    requests,
    setExpectedBearer(token: string | null) {
      expectedBearer = token
    },
    setMode(nextMode: 'pass' | 'fail-401' | 'fail-500') {
      mode = nextMode
    },
    clearRequests() {
      requests.length = 0
    },
    close() {
      void server.stop(true)
    },
  }
}
