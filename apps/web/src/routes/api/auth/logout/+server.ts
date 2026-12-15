import type { RequestHandler } from './$types'
import {
  clearSessionCookie,
  invalidateSession,
  SESSION_COOKIE_NAME,
} from '$lib/server/auth'
import { apiOk } from '$lib/server/http'

export const POST: RequestHandler = async ({ request, cookies }) => {
  const cookieValue = cookies.get(SESSION_COOKIE_NAME)
  await invalidateSession(cookieValue)
  clearSessionCookie(cookies, request)
  return apiOk({ loggedOut: true })
}
