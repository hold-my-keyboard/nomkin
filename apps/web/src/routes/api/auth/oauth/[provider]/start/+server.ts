import { randomBytes } from 'node:crypto'
import type { RequestHandler } from './$types'
import {
  generatePkcePair,
  getAuthProviderDriver,
  resolveOAuthOrigin,
  sanitizePostAuthRedirect,
  setOAuthStateCookie,
} from '$lib/server/auth-providers'
import { ApiError, handleApiError } from '$lib/server/http'
import { checkRateLimit, extractClientIp } from '$lib/server/rate-limit'

export const GET: RequestHandler = async ({ params, request, url, cookies }) => {
  try {
    const rate = checkRateLimit({
      key: `oauth-start:${extractClientIp(request)}`,
      maxAttempts: 30,
      windowMs: 5 * 60_000,
    })
    if (!rate.allowed) {
      throw new ApiError(429, `Too many SSO attempts. Try again in ${rate.retryAfterSec}s`, {
        code: 'RATE_LIMITED',
      })
    }

    const driver = getAuthProviderDriver(params.provider)
    if (!driver) {
      throw new ApiError(404, 'SSO provider not found or not enabled', {
        code: 'SSO_PROVIDER_NOT_FOUND',
      })
    }

    const { origin, needsRedirectTo } = resolveOAuthOrigin(request)
    if (needsRedirectTo) {
      // Redirect to an allowlisted origin before setting the host-only state cookie.
      return new Response(null, {
        status: 302,
        headers: {
          Location: `${needsRedirectTo}${url.pathname}${url.search}`,
          'Cache-Control': 'no-store',
        },
      })
    }

    const redirectUri = `${origin}/api/auth/oauth/${encodeURIComponent(driver.config.id)}/callback`
    const next = sanitizePostAuthRedirect(url.searchParams.get('next'))
    const state = randomBytes(24).toString('base64url')
    const nonce = randomBytes(24).toString('base64url')
    const { codeVerifier, codeChallenge } = generatePkcePair()

    setOAuthStateCookie(
      cookies,
      {
        mode: 'login',
        linkUserId: null,
        providerId: driver.config.id,
        state,
        nonce,
        codeVerifier,
        redirectUri,
        next,
      },
      request,
    )

    const authUrl = await driver.buildAuthorizationUrl({
      redirectUri,
      state,
      nonce,
      codeChallenge,
    })

    return new Response(null, {
      status: 302,
      headers: {
        Location: authUrl,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/auth/oauth/[provider]/start')
  }
}
