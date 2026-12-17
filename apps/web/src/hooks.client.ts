import type { HandleClientError } from '@sveltejs/kit/hooks'

const CHUNK_RELOAD_KEY = 'nomkin:chunk-reload-ts:v1'

function isStaleChunkError(msg: string): boolean {
  return (
    /failed to fetch dynamically imported module/i.test(msg) ||
    /importing a module script failed/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg) ||
    /loading chunk \d+ failed/i.test(msg)
  )
}

function makeErrorId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().slice(0, 8)
    }
  } catch {
    // fallback below
  }
  return Math.random().toString(36).slice(2, 10)
}

export const handleError: HandleClientError = ({ kind, error, event }) => {
  if (kind === 'framework' && error.status === 404) {
    return { message: 'Page not found' }
  }

  const errorId = makeErrorId()
  const rawDetail =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && error !== null && 'message' in error && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : typeof error === 'string'
          ? error
          : ''

  console.error(
    `[nomkin:client-error] id=${errorId} kind=${kind} path=${event.url.pathname}`,
    error,
  )

  // If a deploy replaced immutable JS chunks under an open browser tab, reload once safely.
  if (typeof window !== 'undefined' && rawDetail && isStaleChunkError(rawDetail)) {
    try {
      const lastTs = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0')
      const now = Date.now()
      if (!Number.isFinite(lastTs) || now - lastTs > 30_000) {
        window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now))
        window.location.reload()
      }
    } catch {
      // ignore storage errors
    }
    return {
      message: 'A new version of Nomkin was just deployed. Reload to load the latest update.',
      errorId,
      detail: rawDetail.slice(0, 260),
    }
  }

  if (kind === 'app' || kind === 'framework') {
    return {
      errorId,
      ...(rawDetail ? { detail: rawDetail.slice(0, 260) } : {}),
    }
  }

  return {
    message: 'Something hit a snag while rendering this view.',
    errorId,
    ...(rawDetail ? { detail: rawDetail.slice(0, 260) } : {}),
  }
}
