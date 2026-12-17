import { getAgentsAuthHeaders, getAgentsUrl } from './env'

/**
 * Shared SSE Response & Upstream Proxy Helpers for SvelteKit (`apps/web`).
 *
 * Guarantees (Section 4.1):
 * - `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`
 * - Immediate `: connected\n\n` flush + 10s keepalive heartbeats
 * - Plumbs `request.signal` -> upstream `fetch` -> worker `AbortController`
 * - Normalizes `\r\n` SSE framing cleanly
 */

export interface WebSseWriter {
  send(event: string, data: unknown): boolean
  comment(text: string): boolean
  raw(chunk: string): boolean
  close(): void
  isClosed(): boolean
  readonly signal: AbortSignal
}

export interface CreateWebSseOptions {
  signal?: AbortSignal
  keepaliveMs?: number
  retryMs?: number
  maxDurationMs?: number
  headers?: Record<string, string>
}

export const SSE_RESPONSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
} as const

export function createSseResponse(
  handler: (writer: WebSseWriter) => Promise<void> | void,
  options: CreateWebSseOptions = {},
): Response {
  const encoder = new TextEncoder()
  const keepaliveMs = Math.max(1000, options.keepaliveMs ?? 10_000)
  const abortController = new AbortController()
  let closed = false
  let heartbeat: ReturnType<typeof setInterval> | null = null
  let maxTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimers = () => {
    if (heartbeat) {
      clearInterval(heartbeat)
      heartbeat = null
    }
    if (maxTimer) {
      clearTimeout(maxTimer)
      maxTimer = null
    }
  }

  const onExternalAbort = () => {
    closed = true
    clearTimers()
    if (!abortController.signal.aborted) {
      abortController.abort(options.signal?.reason ?? new Error('Client disconnected'))
    }
  }

  if (options.signal) {
    if (options.signal.aborted) onExternalAbort()
    else options.signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const cleanup = () => {
        if (closed) return
        closed = true
        clearTimers()
        options.signal?.removeEventListener('abort', onExternalAbort)
        if (!abortController.signal.aborted) abortController.abort()
        try {
          controller.close()
        } catch {
          // already closed
        }
      }

      const enqueueRaw = (chunk: string): boolean => {
        if (closed || abortController.signal.aborted) return false
        try {
          controller.enqueue(encoder.encode(chunk))
          return true
        } catch {
          cleanup()
          return false
        }
      }

      const writer: WebSseWriter = {
        send(event: string, data: unknown): boolean {
          const payload = typeof data === 'string' ? data : JSON.stringify(data)
          const safeEvent = event.replace(/[\r\n]/g, '')
          return enqueueRaw(`event: ${safeEvent}\ndata: ${payload}\n\n`)
        },
        comment(text: string): boolean {
          return enqueueRaw(`: ${text.replace(/[\r\n]/g, ' ')}\n\n`)
        },
        raw: enqueueRaw,
        close: cleanup,
        isClosed: () => closed || abortController.signal.aborted,
        signal: abortController.signal,
      }

      if (typeof options.retryMs === 'number' && options.retryMs > 0) {
        enqueueRaw(`retry: ${Math.round(options.retryMs)}\n\n`)
      }
      enqueueRaw(': connected\n\n')

      heartbeat = setInterval(() => {
        if (!enqueueRaw(': keepalive\n\n')) cleanup()
      }, keepaliveMs)

      if (typeof options.maxDurationMs === 'number' && options.maxDurationMs > 0) {
        maxTimer = setTimeout(cleanup, options.maxDurationMs)
      }

      Promise.resolve(handler(writer))
        .catch((err) => {
          if (!writer.isClosed()) {
            writer.send('error', {
              message: err instanceof Error ? err.message : 'Stream failed',
            })
          }
        })
        .finally(() => {
          if (!writer.isClosed()) {
            writer.close()
          }
        })
    },
    cancel() {
      onExternalAbort()
    },
  })

  return new Response(stream, {
    headers: {
      ...SSE_RESPONSE_HEADERS,
      ...(options.headers ?? {}),
    },
  })
}

export interface ProxyUpstreamSseParams {
  url: string
  method?: 'GET' | 'POST'
  body?: unknown
  headers?: Record<string, string>
  requestSignal?: AbortSignal
  timeoutMs?: number
  keepaliveMs?: number
}

/**
 * Proxies an upstream SSE stream (e.g. from `apps/agents`) to the browser with:
 * - Immediate `: connected` flush & periodic keepalives
 * - Full `request.signal` abort forwarding to upstream `fetch`
 * - `\r\n` normalization & graceful error event on upstream disconnect/HTTP failure
 */
export function proxyUpstreamSse(params: ProxyUpstreamSseParams): Response {
  const timeoutMs = Math.max(5_000, params.timeoutMs ?? 175_000)

  return createSseResponse(
    async (writer) => {
      const upstreamAbort = new AbortController()
      const onClose = () => upstreamAbort.abort()
      writer.signal.addEventListener('abort', onClose, { once: true })

      const timeout = setTimeout(() => upstreamAbort.abort(new Error('Upstream SSE timeout')), timeoutMs)
      try {
        const agentsBase = getAgentsUrl().replace(/\/+$/, '')
        const isAgentsTarget = params.url.startsWith(`${agentsBase}/`) || params.url === agentsBase
        const res = await fetch(params.url, {
          method: params.method ?? (params.body !== undefined ? 'POST' : 'GET'),
          headers: {
            Accept: 'text/event-stream',
            ...(params.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...(isAgentsTarget ? getAgentsAuthHeaders() : {}),
            ...(params.headers ?? {}),
          },
          body: params.body !== undefined ? JSON.stringify(params.body) : undefined,
          signal: upstreamAbort.signal,
        })

        if (!res.ok) {
          const text = await res.text().catch(() => '')
          let message = `Upstream returned HTTP ${res.status}`
          try {
            const parsed = JSON.parse(text) as { error?: string; message?: string }
            if (parsed.error) message = parsed.error
            else if (parsed.message) message = parsed.message
          } catch {
            if (text.trim()) message = text.trim().slice(0, 300)
          }
          writer.send('error', { status: res.status, message })
          writer.close()
          return
        }

        if (!res.body) {
          writer.send('error', { status: 502, message: 'Upstream returned an empty stream' })
          writer.close()
          return
        }

        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        try {
          while (!writer.isClosed()) {
            const { done, value } = await reader.read()
            if (done) break
            if (!value || value.byteLength === 0) continue
            const chunk = decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
            if (chunk && !writer.raw(chunk)) break
          }
          const tail = decoder.decode().replace(/\r\n/g, '\n')
          if (tail && !writer.isClosed()) writer.raw(tail)
        } finally {
          await reader.cancel().catch(() => {})
          reader.releaseLock()
        }
      } catch (err) {
        if (!writer.isClosed()) {
          writer.send('error', {
            message: err instanceof Error ? err.message : 'Upstream stream interrupted',
          })
        }
      } finally {
        clearTimeout(timeout)
        writer.signal.removeEventListener('abort', onClose)
        writer.close()
      }
    },
    {
      signal: params.requestSignal,
      keepaliveMs: params.keepaliveMs ?? 10_000,
    },
  )
}
