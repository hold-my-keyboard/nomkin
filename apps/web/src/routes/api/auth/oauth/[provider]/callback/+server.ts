import { timingSafeEqual } from 'node:crypto'
import type { RequestHandler } from './$types'
import { createUserSession } from '$lib/server/auth'
import {
  clearOAuthStateCookie,
  getAuthProviderDriver,
  readAndVerifyOAuthStateCookie,
  resolveExternalIdentity,
  sanitizePostAuthRedirect,
} from '$lib/server/auth-providers'
import { ApiError } from '$lib/server/http'
import { checkRateLimit, extractClientIp } from '$lib/server/rate-limit'
import { ensureSeeded } from '$lib/server/seed'
import { mapApiErrorCodeToSsoError, type SsoErrorCode } from '$lib/shared/sso-errors'

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

function redirectTo(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      'Cache-Control': 'no-store',
    },
  })
}

function errorBasePathForNext(nextPath: string | null | undefined): string {
  const safe = sanitizePostAuthRedirect(nextPath)
  if (safe.startsWith('/invite/')) {
    return safe.split('?')[0] ?? '/login'
  }
  return '/login'
}

function redirectWithErrorCode(code: SsoErrorCode, nextPath?: string | null): Response {
  const basePath = errorBasePathForNext(nextPath)
  return redirectTo(`${basePath}?ssoError=${encodeURIComponent(code)}`)
}

export const GET: RequestHandler = async ({ params, request, url, cookies }) => {
  const rate = checkRateLimit({
    key: `oauth-callback:${extractClientIp(request)}`,
    maxAttempts: 30,
    windowMs: 5 * 60_000,
  })
  const statePayload = readAndVerifyOAuthStateCookie(cookies)
  clearOAuthStateCookie(cookies, request)

  if (!rate.allowed) {
    return redirectWithErrorCode('rate_limited', statePayload?.next)
  }

  if (url.searchParams.get('error')) {
    return redirectWithErrorCode('provider_denied', statePayload?.next)
  }

  if (!statePayload) {
    return redirectWithErrorCode('state_expired')
  }

  const providerId = params.provider.trim().toLowerCase()
  const returnedState = url.searchParams.get('state') ?? ''
  if (
    statePayload.providerId !== providerId ||
    !returnedState ||
    !constantTimeEquals(returnedState, statePayload.state)
  ) {
    return redirectWithErrorCode('invalid_state', statePayload.next)
  }

  const code = url.searchParams.get('code')?.trim()
  if (!code) {
    return redirectWithErrorCode('missing_code', statePayload.next)
  }

  const driver = getAuthProviderDriver(providerId)
  if (!driver) {
    return redirectWithErrorCode('provider_disabled', statePayload.next)
  }

  try {
    const identity = await driver.exchangeCodeAndVerify({
      code,
      codeVerifier: statePayload.codeVerifier,
      expectedNonce: statePayload.nonce,
      redirectUri: statePayload.redirectUri,
    })

    const resolved = await resolveExternalIdentity({
      identity,
      config: driver.config,
    })

    await createUserSession({
      userId: resolved.user.id,
      request,
      cookies,
    })
    void ensureSeeded()

    return redirectTo(sanitizePostAuthRedirect(statePayload.next))
  } catch (err) {
    if (err instanceof ApiError) {
      return redirectWithErrorCode(mapApiErrorCodeToSsoError(err.code), statePayload.next)
    }
    console.error('[nomkin:auth] OAuth callback failed:', err)
    return redirectWithErrorCode('auth_failed', statePayload.next)
  }
}
