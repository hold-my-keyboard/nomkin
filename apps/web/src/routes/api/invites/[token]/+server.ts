import type { RequestHandler } from './$types'
import { householdInvites, householdMembers, households } from '@meal-plan/db'
import { eq } from 'drizzle-orm'
import { verifySignedInviteToken } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError } from '$lib/server/http'
import { checkRateLimit, extractClientIp } from '$lib/server/rate-limit'

export const GET: RequestHandler = async ({ params, request }) => {
  try {
    const rate = checkRateLimit({
      key: `invite-get:${extractClientIp(request)}`,
      maxAttempts: 30,
      windowMs: 5 * 60_000,
    })
    if (!rate.allowed) {
      throw new ApiError(429, `Too many invite lookups. Try again in ${rate.retryAfterSec}s`, {
        code: 'RATE_LIMITED',
      })
    }

    const token = params.token?.trim()
    if (!token || !verifySignedInviteToken(token)) {
      throw new ApiError(400, 'Invalid or malformed invite link', { code: 'INVALID_INVITE' })
    }

    const db = getDb()
    const rows = await db
      .select({
        invite: householdInvites,
        householdName: households.name,
        memberDisplayName: householdMembers.displayName,
      })
      .from(householdInvites)
      .innerJoin(households, eq(householdInvites.householdId, households.id))
      .leftJoin(householdMembers, eq(householdInvites.memberId, householdMembers.id))
      .where(eq(householdInvites.token, token))
      .limit(1)

    const hit = rows[0]
    if (!hit) {
      throw new ApiError(404, 'Invite not found', { code: 'INVITE_NOT_FOUND' })
    }

    const expired = hit.invite.expiresAt.getTime() < Date.now()
    const accepted = Boolean(hit.invite.acceptedAt)

    return apiOk({
      invite: {
        id: hit.invite.id,
        householdId: hit.invite.householdId,
        householdName: hit.householdName,
        email: expired || accepted ? null : hit.invite.email,
        memberDisplayName: expired || accepted ? null : (hit.memberDisplayName ?? null),
        expiresAt: hit.invite.expiresAt,
        expired,
        accepted,
      },
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/invites/[token]')
  }
}
