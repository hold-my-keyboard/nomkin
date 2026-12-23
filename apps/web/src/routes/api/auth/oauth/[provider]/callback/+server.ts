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

function redirectWithError(message: string, inviteToken?: string | null): Response {
  const basePath = inviteToken ? `/invite/${encodeURIComponent(inviteToken)}` : '/login'
  const sep = basePath.includes('?') ? '&' : '?'
  return redirectTo(`${basePath}${sep}ssoError=${encodeURIComponent(message)}`)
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
    return redirectWithError(
      `Too many SSO login attempts. Try again in ${rate.retryAfterSec}s.`,
      statePayload?.inviteToken,
    )
  }

  const providerError = url.searchParams.get('error')
  if (providerError) {
    const desc = url.searchParams.get('error_description')?.trim()
    return redirectWithError(
      desc || 'SSO sign-in was cancelled or denied by the provider.',
      statePayload?.inviteToken,
    )
  }

  if (!statePayload) {
    return redirectWithError('Your SSO sign-in session expired. Please try again.')
  }

  const providerId = params.provider.trim().toLowerCase()
  const returnedState = url.searchParams.get('state') ?? ''
  if (
    statePayload.providerId !== providerId ||
    !returnedState ||
    !constantTimeEquals(returnedState, statePayload.state)
  ) {
    return redirectWithError('Invalid SSO state verification. Please try again.', statePayload.inviteToken)
  }

  const code = url.searchParams.get('code')?.trim()
  if (!code) {
    return redirectWithError('SSO provider did not return an authorization code.', statePayload.inviteToken)
  }

  const driver = getAuthProviderDriver(providerId)
  if (!driver) {
    return redirectWithError('SSO provider is no longer enabled.', statePayload.inviteToken)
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
      inviteToken: statePayload.inviteToken,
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
      return redirectWithError(err.message, statePayload.inviteToken)
    }
    console.error('[nomkin:auth] OAuth callback failed:', err)
    return redirectWithError(
      'Unable to complete SSO sign-in. You can try again or sign in with email and password.',
      statePayload.inviteToken,
    )
  }
}
