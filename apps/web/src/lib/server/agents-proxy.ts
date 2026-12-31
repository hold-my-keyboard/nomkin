import { getAgentsAuthHeaders, getAgentsUrl } from './env'

export interface AgentsProxyResult<T = Record<string, unknown>> {
  ok: boolean
  status: number
  data?: T
  error?: string
  offline?: boolean
  timedOut?: boolean
}

export async function callAgentsJson<T = Record<string, unknown>>(
  path: string,
  options?: {
    method?: string
    body?: unknown
    timeoutMs?: number
  },
): Promise<AgentsProxyResult<T>> {
  const url = `${getAgentsUrl()}${path.startsWith('/') ? path : `/${path}`}`
  const method = options?.method ?? 'GET'
  try {
    const res = await fetch(url, {
      method,
      headers: {
        ...getAgentsAuthHeaders(),
        ...(options?.body !== undefined
          ? { 'Content-Type': 'application/json', Accept: 'application/json' }
          : { Accept: 'application/json' }),
      },
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(options?.timeoutMs ?? 60_000),
    })

    const text = await res.text()
    let parsed: unknown = null
    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = { raw: text }
      }
    }

    if (!res.ok) {
      const errObj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
      return {
        ok: false,
        status: res.status,
        data: parsed as T,
        error:
          typeof errObj.error === 'string'
            ? errObj.error
            : `Agents service returned HTTP ${res.status}`,
      }
    }

    return { ok: true, status: res.status, data: parsed as T }
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError'
    return {
      ok: false,
      status: timedOut ? 504 : 503,
      offline: !timedOut,
      timedOut,
      error: `Agents service unreachable at ${getAgentsUrl()}: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

export function triggerSolidifyAsync(
  logId: string,
  payload?: { householdId?: string; memberId?: string; scope?: string; title?: string; forceReset?: boolean },
): void {
  const url = `${getAgentsUrl()}/api/solidify/${encodeURIComponent(logId)}`
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAgentsAuthHeaders() },
    body: JSON.stringify({ background: true, ...(payload ?? {}) }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    // Non-fatal: item stays queued in Postgres for the agents poller or manual retry
  })
}
