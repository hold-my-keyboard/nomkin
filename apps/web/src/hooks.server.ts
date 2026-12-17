import { randomUUID } from 'node:crypto'
import type { Handle, HandleServerError } from '@sveltejs/kit/hooks'
import { resolveSessionFromCookie, SESSION_COOKIE_NAME } from '$lib/server/auth'

export const handle: Handle = async ({ event, resolve }) => {
  const cookieValue = event.cookies.get(SESSION_COOKIE_NAME)

  event.locals.user = null
  event.locals.householdId = null
  event.locals.householdRole = null
  event.locals.isManagedProfile = false
  event.locals.sessionToken = null

  if (cookieValue) {
    try {
      const resolved = await resolveSessionFromCookie(cookieValue)
      event.locals.user = resolved.user
      event.locals.householdId = resolved.householdId
      event.locals.householdRole = resolved.householdRole
      event.locals.isManagedProfile = resolved.isManagedProfile
      event.locals.sessionToken = resolved.sessionToken
    } catch {
      // Fail open to unauthenticated state if Postgres is not yet reachable
      event.locals.user = null
      event.locals.householdId = null
      event.locals.householdRole = null
      event.locals.isManagedProfile = false
      event.locals.sessionToken = null
    }
  }

  return resolve(event)
}

export const handleError: HandleServerError = ({ kind, error, event }) => {
  if (kind === 'framework' && error.status === 404) {
    return { message: 'Page not found' }
  }

  const errorId = randomUUID().slice(0, 8)
  const rawDetail =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && error !== null && 'message' in error && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : typeof error === 'string'
          ? error
          : ''

  console.error(
    `[nomkin:server-error] id=${errorId} kind=${kind} ${event.request.method} ${event.url.pathname}`,
    error,
  )

  if (kind === 'app' || kind === 'framework' || kind === 'validation') {
    return {
      errorId,
      ...(rawDetail ? { detail: rawDetail.slice(0, 260) } : {}),
    }
  }

  return {
    message: 'Something went wrong while loading this page.',
    errorId,
    ...(rawDetail ? { detail: rawDetail.slice(0, 260) } : {}),
  }
}
