import { randomBytes } from 'node:crypto'
import type { RequestHandler } from './$types'
import { z } from 'zod'
import { requireUser } from '$lib/server/auth'
import {
  assertSameOriginMutation,
  generatePkcePair,
  getAuthProviderDriver,
  resolveOAuthOrigin,
  sanitizeLinkReturnPath,
  setOAuthStateCookie,
} from '$lib/server/auth-providers'
import { ApiError, apiOk, handleApiError, parseOptionalJsonBody } from '$lib/server/http'
import { checkRateLimit, extractClientIp } from '$lib/server/rate-limit'

const LinkStartSchema = z.object({
  next: z.string().max(500).optional(),
})

export const POST: RequestHandler = async ({ params, request, cookies, locals }) => {
  try {
    const user = requireUser(locals)

    const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase()
    if (fetchSite === 'cross-site' || fetchSite === 'same-site') {
      throw new ApiError(403, 'Cross-site SSO link requests are not allowed', {
        code: 'SSO_ORIGIN_MISMATCH',
      })
    }

    const rate = checkRateLimit({
      key: `oauth-link:${user.id}:${extractClientIp(request)}`,
      maxAttempts: 20,
      windowMs: 5 * 60_000,
    })
    if (!rate.allowed) {
      throw new ApiError(429, `Too many SSO link attempts. Try again in ${rate.retryAfterSec}s`, {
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
      throw new ApiError(
        400,
        'Open Nomkin at its configured URL before linking an SSO account.',
        { code: 'SSO_ORIGIN_MISMATCH' },
      )
    }

    assertSameOriginMutation(request, { expectedOrigin: origin, actionLabel: 'SSO link' })

    const body = await parseOptionalJsonBody(request, LinkStartSchema)
    const next = sanitizeLinkReturnPath(body.next)
    const redirectUri = `${origin}/api/auth/oauth/${encodeURIComponent(driver.config.id)}/callback`
    const state = randomBytes(24).toString('base64url')
    const nonce = randomBytes(24).toString('base64url')
    const { codeVerifier, codeChallenge } = generatePkcePair()

    setOAuthStateCookie(
      cookies,
      {
        mode: 'link',
        linkUserId: user.id,
        providerId: driver.config.id,
        state,
        nonce,
        codeVerifier,
        redirectUri,
        next,
      },
      request,
    )

    const authorizationUrl = await driver.buildAuthorizationUrl({
      redirectUri,
      state,
      nonce,
      codeChallenge,
    })

    return apiOk({ authorizationUrl }, 200, { 'Cache-Control': 'no-store' })
  } catch (err) {
    return handleApiError(err, 'POST /api/auth/oauth/[provider]/link', {
      'Cache-Control': 'no-store',
    })
  }
}
