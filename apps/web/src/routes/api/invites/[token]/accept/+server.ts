import type { RequestHandler } from './$types'
import { householdInvites, householdMembers, households } from '@meal-plan/db'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { requireUser, verifySignedInviteToken } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { computeMemberTargets } from '$lib/server/family'
import { ApiError, apiOk, handleApiError } from '$lib/server/http'

export const POST: RequestHandler = async ({ locals, params }) => {
  try {
    const user = requireUser(locals)
    const token = params.token?.trim()

    if (!token || !verifySignedInviteToken(token)) {
      throw new ApiError(400, 'Invalid or tampered invite token', { code: 'INVALID_INVITE' })
    }

    const db = getDb()
    const [invite] = await db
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

    const [household] = await db
      .select()
      .from(households)
      .where(eq(households.id, invite.householdId))
      .limit(1)

    if (!household) {
      throw new ApiError(404, 'Target household no longer exists')
    }

    // 1. Already a member of this household?
    let [member] = await db
      .select()
      .from(householdMembers)
      .where(
        and(
          eq(householdMembers.householdId, invite.householdId),
          eq(householdMembers.userId, user.id),
        ),
      )
      .limit(1)

    // 2. Bind specifically linked pre-added member profile
    if (!member && invite.memberId) {
      const [updated] = await db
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

    // 3. Bind any pendingEmail match in this household
    if (!member) {
      const [pending] = await db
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
        const [updated] = await db
          .update(householdMembers)
          .set({ userId: user.id, pendingEmail: null, updatedAt: new Date() })
          .where(eq(householdMembers.id, pending.id))
          .returning()
        member = updated
      }
    }

    // 4. Otherwise create a fresh adult member profile in the invited household
    if (!member) {
      const defaults = computeMemberTargets({ role: 'adult', goalKind: 'maintain' })
      const [created] = await db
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

    await db
      .update(householdInvites)
      .set({ acceptedAt: new Date() })
      .where(eq(householdInvites.id, invite.id))

    return apiOk({
      householdId: invite.householdId,
      household,
      member,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/invites/[token]/accept')
  }
}
