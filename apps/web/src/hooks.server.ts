import type { Handle } from '@sveltejs/kit/hooks'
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
