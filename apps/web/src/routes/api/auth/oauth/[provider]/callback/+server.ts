import { timingSafeEqual } from 'node:crypto'
import type { RequestHandler } from './$types'
import { createUserSession } from '$lib/server/auth'
import {
  clearOAuthStateCookie,
  getAuthProviderDriver,
  linkExternalIdentity,
  readAndVerifyOAuthStateCookie,
  resolveExternalIdentity,
  sanitizeLinkReturnPath,
  sanitizePostAuthRedirect,
  type OAuthStatePayload,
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

function errorBasePath(statePayload: OAuthStatePayload | null): string {
  if (statePayload?.mode === 'link') {
    const safe = sanitizeLinkReturnPath(statePayload.next)
    return safe.split('?')[0]?.split('#')[0] || '/settings/profile'
  }
  const safe = sanitizePostAuthRedirect(statePayload?.next)
  if (safe.startsWith('/invite/')) {
    return safe.split('?')[0]?.split('#')[0] || '/login'
  }
  return '/login'
}

function redirectWithErrorCode(code: SsoErrorCode, statePayload?: OAuthStatePayload | null): Response {
  const basePath = errorBasePath(statePayload ?? null)
  return redirectTo(`${basePath}?ssoError=${encodeURIComponent(code)}`)
}

function buildLinkSuccessRedirect(nextPath: string, providerId: string): string {
  const safe = sanitizeLinkReturnPath(nextPath)
  const parsed = new URL(safe, 'http://nomkin.invalid')
  parsed.searchParams.delete('ssoError')
  parsed.searchParams.set('ssoLinked', providerId)
  return `${parsed.pathname}${parsed.search}${parsed.hash}`
}

export const GET: RequestHandler = async ({ params, request, url, cookies, locals }) => {
  const rate = checkRateLimit({
    key: `oauth-callback:${extractClientIp(request)}`,
    maxAttempts: 30,
    windowMs: 5 * 60_000,
  })
  const statePayload = readAndVerifyOAuthStateCookie(cookies)
  clearOAuthStateCookie(cookies, request)

  if (!rate.allowed) {
    return redirectWithErrorCode('rate_limited', statePayload)
  }

  if (url.searchParams.get('error')) {
    return redirectWithErrorCode('provider_denied', statePayload)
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
    return redirectWithErrorCode('invalid_state', statePayload)
  }

  const code = url.searchParams.get('code')?.trim()
  if (!code) {
    return redirectWithErrorCode('missing_code', statePayload)
  }

  const driver = getAuthProviderDriver(providerId)
  if (!driver) {
    return redirectWithErrorCode('provider_disabled', statePayload)
  }

  if (statePayload.mode === 'link') {
    if (!locals.user) {
      const nextPath = sanitizeLinkReturnPath(statePayload.next)
      return redirectTo(
        `/login?next=${encodeURIComponent(nextPath)}&ssoError=${encodeURIComponent('link_auth_required')}`,
      )
    }
    if (!statePayload.linkUserId || !constantTimeEquals(locals.user.id, statePayload.linkUserId)) {
      return redirectWithErrorCode('link_session_mismatch', statePayload)
    }

    try {
      const identity = await driver.exchangeCodeAndVerify({
        code,
        codeVerifier: statePayload.codeVerifier,
        expectedNonce: statePayload.nonce,
        redirectUri: statePayload.redirectUri,
      })

      await linkExternalIdentity({
        userId: locals.user.id,
        identity,
        config: driver.config,
      })

      return redirectTo(buildLinkSuccessRedirect(statePayload.next, driver.config.id))
    } catch (err) {
      if (err instanceof ApiError) {
        return redirectWithErrorCode(mapApiErrorCodeToSsoError(err.code), statePayload)
      }
      console.error('[nomkin:auth] OAuth link callback failed:', err)
      return redirectWithErrorCode('auth_failed', statePayload)
    }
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
      return redirectWithErrorCode(mapApiErrorCodeToSsoError(err.code), statePayload)
    }
    console.error('[nomkin:auth] OAuth callback failed:', err)
    return redirectWithErrorCode('auth_failed', statePayload)
  }
}
