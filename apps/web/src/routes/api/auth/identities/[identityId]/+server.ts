import type { RequestHandler } from './$types'
import { requireUser } from '$lib/server/auth'
import {
  assertSameOriginMutation,
  loadAuthProviderConfigs,
  unlinkExternalIdentity,
} from '$lib/server/auth-providers'
import { ApiError, apiOk, handleApiError, isUuid } from '$lib/server/http'
import { checkRateLimit, extractClientIp } from '$lib/server/rate-limit'

export const DELETE: RequestHandler = async ({ params, request, locals }) => {
  try {
    const user = requireUser(locals)
    assertSameOriginMutation(request, { actionLabel: 'SSO unlink' })

    const rate = checkRateLimit({
      key: `oauth-unlink:${user.id}:${extractClientIp(request)}`,
      maxAttempts: 20,
      windowMs: 5 * 60_000,
    })
    if (!rate.allowed) {
      throw new ApiError(429, `Too many SSO unlink attempts. Try again in ${rate.retryAfterSec}s`, {
        code: 'RATE_LIMITED',
      })
    }

    const identityId = params.identityId?.trim()
    if (!isUuid(identityId)) {
      throw new ApiError(400, 'Invalid linked SSO identity ID', { code: 'INVALID_IDENTITY_ID' })
    }

    const enabledProviderIds = new Set(loadAuthProviderConfigs().map((cfg) => cfg.id))
    const result = await unlinkExternalIdentity({
      userId: user.id,
      identityId,
      enabledProviderIds,
    })

    return apiOk(
      {
        unlinkedId: result.unlinkedId,
        remainingCount: result.remainingCount,
      },
      200,
      { 'Cache-Control': 'no-store' },
    )
  } catch (err) {
    return handleApiError(err, 'DELETE /api/auth/identities/[identityId]', {
      'Cache-Control': 'no-store',
    })
  }
}
