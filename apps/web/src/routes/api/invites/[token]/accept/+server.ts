import type { RequestHandler } from './$types'
import { householdInvites, householdMembers, households } from '@meal-plan/db'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { requireUser, verifySignedInviteToken } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { computeMemberTargets } from '$lib/server/family'
import { ApiError, apiOk, handleApiError } from '$lib/server/http'
import { checkRateLimit, extractClientIp } from '$lib/server/rate-limit'

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const rate = checkRateLimit({
      key: `invite-accept:${extractClientIp(request)}`,
      maxAttempts: 20,
      windowMs: 15 * 60_000,
    })
    if (!rate.allowed) {
      throw new ApiError(429, `Too many invite attempts. Try again in ${rate.retryAfterSec}s`, {
        code: 'RATE_LIMITED',
      })
    }

    const user = requireUser(locals)
    const token = params.token?.trim()

    if (!token || !verifySignedInviteToken(token)) {
      throw new ApiError(400, 'Invalid or tampered invite token', { code: 'INVALID_INVITE' })
    }

    const db = getDb()
    const result = await db.transaction(async (tx) => {
      const [invite] = await tx
        .select()
        .from(householdInvites)
        .where(eq(householdInvites.token, token))
        .limit(1)

      if (!invite) {
        throw new ApiError(404, 'Invite not found', { code: 'INVITE_NOT_FOUND' })
      }
      if (invite.acceptedAt) {
        throw new ApiError(409, 'This invite has already been accepted', { code: 'INVITE_USED' })
      }
      if (invite.expiresAt.getTime() < Date.now()) {
        throw new ApiError(410, 'This invite has expired', { code: 'INVITE_EXPIRED' })
      }
      if (invite.email && invite.email.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
        throw new ApiError(403, 'This invite was issued for a different email address', {
          code: 'INVITE_EMAIL_MISMATCH',
        })
      }

      const [claimed] = await tx
        .update(householdInvites)
        .set({ acceptedAt: new Date() })
        .where(and(eq(householdInvites.id, invite.id), isNull(householdInvites.acceptedAt)))
        .returning()

      if (!claimed) {
        throw new ApiError(409, 'This invite has already been accepted', { code: 'INVITE_USED' })
      }

      const [household] = await tx
        .select()
        .from(households)
        .where(eq(households.id, invite.householdId))
        .limit(1)

      if (!household) {
        throw new ApiError(404, 'Target household no longer exists')
      }

      let [member] = await tx
        .select()
        .from(householdMembers)
        .where(
          and(
            eq(householdMembers.householdId, invite.householdId),
            eq(householdMembers.userId, user.id),
          ),
        )
        .limit(1)

      if (!member && invite.memberId) {
        const [updated] = await tx
          .update(householdMembers)
          .set({ userId: user.id, pendingEmail: null, updatedAt: new Date() })
          .where(
            and(
              eq(householdMembers.id, invite.memberId),
              eq(householdMembers.householdId, invite.householdId),
              isNull(householdMembers.userId),
            ),
          )
          .returning()
        member = updated
      }

      if (!member) {
        const [pending] = await tx
          .select()
          .from(householdMembers)
          .where(
            and(
              eq(householdMembers.householdId, invite.householdId),
              isNull(householdMembers.userId),
              sql`lower(${householdMembers.pendingEmail}) = ${user.email.toLowerCase()}`,
            ),
          )
          .limit(1)

        if (pending) {
          const [updated] = await tx
            .update(householdMembers)
            .set({ userId: user.id, pendingEmail: null, updatedAt: new Date() })
            .where(and(eq(householdMembers.id, pending.id), isNull(householdMembers.userId)))
            .returning()
          member = updated
        }
      }

      if (!member) {
        const defaults = computeMemberTargets({ role: 'adult', goalKind: 'maintain' })
        const [created] = await tx
          .insert(householdMembers)
          .values({
            householdId: invite.householdId,
            userId: user.id,
            pendingEmail: null,
            displayName: user.name,
            role: 'adult',
            isManagedProfile: false,
            goalKind: defaults.effectiveGoalKind,
            dailyCalorieTarget: defaults.dailyCalorieTarget,
            dailyProteinTargetG: defaults.dailyProteinTargetG,
            dailyCarbsTargetG: defaults.dailyCarbsTargetG,
            dailyFatTargetG: defaults.dailyFatTargetG,
            dailyFiberTargetG: defaults.dailyFiberTargetG,
          })
          .returning()
        member = created
      }

      return { householdId: invite.householdId, household, member }
    })

    return apiOk(result)
  } catch (err) {
    return handleApiError(err, 'POST /api/invites/[token]/accept')
  }
}
