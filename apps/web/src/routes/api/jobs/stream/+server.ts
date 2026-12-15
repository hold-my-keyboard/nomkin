import type { RequestHandler } from './$types'
import { requireHousehold } from '$lib/server/auth'
import { handleApiError } from '$lib/server/http'
import { isTerminalStatus, listHouseholdJobs, listJobsUpdatedSince } from '$lib/server/jobs'
import { SSE_RESPONSE_HEADERS } from '$lib/server/sse'

const ACTIVE_POLL_MS = 400
const IDLE_POLL_MS = 2500
const KEEPALIVE_MS = 10_000
const SNAPSHOT_RESYNC_MS = 30_000
/** Recycle long-lived streams so stale connections never pile up; EventSource auto-reconnects. */
const MAX_STREAM_MS = 10 * 60 * 1000

/**
 * GET /api/jobs/stream — Adaptive Server-Sent Events feed of the household's AI job queue.
 *  - Polls every 400ms while any job is active (queued/running), backing off to 2500ms when idle.
 *  - `event: snapshot` → `{ jobs, counts }` on connect (and every 30s to resync counts)
 *  - `event: job`      → a single updated job
 *  - `: keepalive`     comment every 10s
 */
export const GET: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const encoder = new TextEncoder()
    let closed = false
    let pollTimer: ReturnType<typeof setTimeout> | null = null
    let keepaliveTimer: ReturnType<typeof setInterval> | null = null
    let maxTimer: ReturnType<typeof setTimeout> | null = null

    const clearAllTimers = () => {
      if (pollTimer) {
        clearTimeout(pollTimer)
        pollTimer = null
      }
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer)
        keepaliveTimer = null
      }
      if (maxTimer) {
        clearTimeout(maxTimer)
        maxTimer = null
      }
    }

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const close = () => {
          if (closed) return
          closed = true
          clearAllTimers()
          try {
            controller.close()
          } catch {
            // already closed
          }
        }
        const enqueue = (chunk: string) => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(chunk))
          } catch {
            close()
          }
        }
        const send = (event: string, data: unknown) =>
          enqueue(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

        request.signal.addEventListener('abort', close, { once: true })
        enqueue('retry: 3000\n\n: connected\n\n')

        let cursor = new Date()
        const lastSent = new Map<string, string>()
        let hasActiveJobs = false
        let lastSnapshotAt = Date.now()

        const snapshot = async () => {
          const res = await listHouseholdJobs(householdId, { limit: 30 })
          hasActiveJobs = res.counts.active > 0
          lastSnapshotAt = Date.now()
          send('snapshot', res)
        }

        try {
          await snapshot()
        } catch (err) {
          send('error', { message: err instanceof Error ? err.message : 'Failed to load jobs' })
        }

        const scheduleNextPoll = () => {
          if (closed) return
          const delay = hasActiveJobs ? ACTIVE_POLL_MS : IDLE_POLL_MS
          pollTimer = setTimeout(runPollTick, delay)
        }

        const runPollTick = async () => {
          pollTimer = null
          if (closed) return
          try {
            // Small overlap window tolerates clock/precision skew; `lastSent` de-duplicates.
            const changed = await listJobsUpdatedSince(householdId, new Date(cursor.getTime() - 1000))
            let sawActiveChange = false
            let sawTerminalChange = false
            for (const job of changed) {
              if (lastSent.get(job.id) === job.updatedAt) continue
              lastSent.set(job.id, job.updatedAt)
              send('job', job)
              if (isTerminalStatus(job.status)) sawTerminalChange = true
              else sawActiveChange = true
              const ts = new Date(job.updatedAt)
              if (ts > cursor) cursor = ts
            }
            if (sawActiveChange) hasActiveJobs = true
            if (lastSent.size > 500) lastSent.clear()
            if (sawTerminalChange || Date.now() - lastSnapshotAt >= SNAPSHOT_RESYNC_MS) {
              await snapshot()
            }
          } catch {
            // transient DB hiccup — keep streaming
          } finally {
            scheduleNextPoll()
          }
        }

        keepaliveTimer = setInterval(() => enqueue(': keepalive\n\n'), KEEPALIVE_MS)
        maxTimer = setTimeout(close, MAX_STREAM_MS)
        scheduleNextPoll()
      },
      cancel() {
        closed = true
        clearAllTimers()
      },
    })

    return new Response(stream, {
      headers: { ...SSE_RESPONSE_HEADERS },
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/jobs/stream')
  }
}
