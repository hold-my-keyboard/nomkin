import type { RequestHandler } from './$types'
import { householdMembers, users } from '@meal-plan/db'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { requireUser } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid } from '$lib/server/http'

export const POST: RequestHandler = async ({ locals, params }) => {
  try {
    const user = requireUser(locals)
    const memberId = params.memberId?.trim()
    if (!isUuid(memberId)) {
      throw new ApiError(400, 'Invalid pending link member ID', { code: 'INVALID_MEMBER_ID' })
    }

    const db = getDb()
    const result = await db.transaction(async (tx) => {
      const [userRow] = await tx
        .select({ email: users.email, emailVerified: users.emailVerified })
        .from(users)
        .where(eq(users.id, user.id))
        .limit(1)
        .for('update')

      if (!userRow || !userRow.emailVerified) {
        throw new ApiError(403, 'Verify your email address before accepting a household link.', {
          code: 'EMAIL_NOT_VERIFIED',
        })
      }

      const normalizedEmail = userRow.email.trim().toLowerCase()
      const [target] = await tx
        .select()
        .from(householdMembers)
        .where(
          and(
            eq(householdMembers.id, memberId),
            isNull(householdMembers.userId),
            isNull(householdMembers.archivedAt),
            eq(householdMembers.isManagedProfile, false),
            sql`lower(${householdMembers.pendingEmail}) = ${normalizedEmail}`,
          ),
        )
        .limit(1)

      if (!target) {
        throw new ApiError(404, 'Pending household link not found', { code: 'PENDING_LINK_NOT_FOUND' })
      }

      const alreadyInHousehold = await tx
        .select({ id: householdMembers.id })
        .from(householdMembers)
        .where(
          and(
            eq(householdMembers.householdId, target.householdId),
            eq(householdMembers.userId, user.id),
          ),
        )
        .limit(1)

      if (alreadyInHousehold.length > 0) {
        throw new ApiError(409, 'You already belong to this household', {
          code: 'ALREADY_IN_HOUSEHOLD',
        })
      }

      const [updated] = await tx
        .update(householdMembers)
        .set({
          userId: user.id,
          pendingEmail: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(householdMembers.id, memberId),
            isNull(householdMembers.userId),
            isNull(householdMembers.archivedAt),
            eq(householdMembers.isManagedProfile, false),
            sql`lower(${householdMembers.pendingEmail}) = ${normalizedEmail}`,
          ),
        )
        .returning()

      if (!updated) {
        throw new ApiError(404, 'Pending household link not found', { code: 'PENDING_LINK_NOT_FOUND' })
      }

      return { householdId: updated.householdId, member: updated }
    })

    return apiOk(result)
  } catch (err) {
    return handleApiError(err, 'POST /api/household/pending-links/[memberId]/accept')
  }
}
