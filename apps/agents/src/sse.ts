/**
 * Shared SSE Response Helper for `apps/agents` (Hono / Bun).
 *
 * Guarantees:
 * - `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`
 * - Immediate `: connected\n\n` flush so Traefik / reverse proxies open the stream cleanly
 * - Periodic `: keepalive\n\n` heartbeats (default 10s) well below Bun/Traefik idle timeouts
 * - Bidirectional abort plumbing: client disconnect immediately triggers `controller.signal`
 *   so background LLM/crawler work terminates cleanly without orphaned runaway jobs.
 */

export interface SseWriter {
  /** Send a named SSE event with JSON-serialized data. Returns false if stream is already closed. */
  send(event: string, data: unknown): boolean
  /** Send a raw SSE comment (e.g. `: keepalive`). */
  comment(text: string): boolean
  /** Close the stream cleanly. */
  close(): void
  /** True once closed or client aborted. */
  isClosed(): boolean
  /** Aborted when the client disconnects or stream closes. */
  readonly signal: AbortSignal
}

export interface CreateSseResponseOptions {
  /** Upstream request AbortSignal (e.g. `c.req.raw.signal`). */
  signal?: AbortSignal
  /** Keepalive comment interval in ms (default 10_000). */
  keepaliveMs?: number
  /** Optional SSE `retry:` directive in ms. */
  retryMs?: number
  /** Extra response headers. */
  headers?: Record<string, string>
}

export function createSseResponse(
  handler: (writer: SseWriter) => Promise<void> | void,
  options: CreateSseResponseOptions = {},
): Response {
  const encoder = new TextEncoder()
  const keepaliveMs = Math.max(1000, options.keepaliveMs ?? 10_000)
  const abortController = new AbortController()
  let closed = false
  let heartbeat: ReturnType<typeof setInterval> | null = null

  const onExternalAbort = () => {
    closed = true
    if (heartbeat) {
      clearInterval(heartbeat)
      heartbeat = null
    }
    if (!abortController.signal.aborted) {
      abortController.abort(options.signal?.reason ?? new Error('Client disconnected'))
    }
  }

  if (options.signal) {
    if (options.signal.aborted) {
      onExternalAbort()
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const cleanup = () => {
        if (closed) return
        closed = true
        if (heartbeat) {
          clearInterval(heartbeat)
          heartbeat = null
        }
        options.signal?.removeEventListener('abort', onExternalAbort)
        if (!abortController.signal.aborted) {
          abortController.abort()
        }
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

      const writer: SseWriter = {
        send(event: string, data: unknown): boolean {
          const payload = typeof data === 'string' ? data : JSON.stringify(data)
          const safeEvent = event.replace(/[\r\n]/g, '')
          return enqueueRaw(`event: ${safeEvent}\ndata: ${payload}\n\n`)
        },
        comment(text: string): boolean {
          const safe = text.replace(/[\r\n]/g, ' ')
          return enqueueRaw(`: ${safe}\n\n`)
        },
        close: cleanup,
        isClosed: () => closed || abortController.signal.aborted,
        signal: abortController.signal,
      }

      // Immediately flush `: connected` (and optional retry) so proxies disable buffering right away
      if (typeof options.retryMs === 'number' && options.retryMs > 0) {
        enqueueRaw(`retry: ${Math.round(options.retryMs)}\n\n`)
      }
      enqueueRaw(': connected\n\n')

      heartbeat = setInterval(() => {
        if (!enqueueRaw(': keepalive\n\n')) {
          cleanup()
        }
      }, keepaliveMs)

      Promise.resolve(handler(writer))
        .catch((err) => {
          if (!writer.isClosed()) {
            writer.send('error', {
              message: err instanceof Error ? err.message : 'Stream error',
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
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...(options.headers ?? {}),
    },
  })
}
