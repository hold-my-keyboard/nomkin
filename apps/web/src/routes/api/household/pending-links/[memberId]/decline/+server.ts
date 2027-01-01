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
    const [userRow] = await db
      .select({ email: users.email, emailVerified: users.emailVerified })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1)

    if (!userRow || !userRow.emailVerified) {
      throw new ApiError(403, 'Verify your email address before declining a household link.', {
        code: 'EMAIL_NOT_VERIFIED',
      })
    }

    const normalizedEmail = userRow.email.trim().toLowerCase()
    const [updated] = await db
      .update(householdMembers)
      .set({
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
      .returning({ id: householdMembers.id })

    if (!updated) {
      throw new ApiError(404, 'Pending household link not found', { code: 'PENDING_LINK_NOT_FOUND' })
    }

    return apiOk({ declined: true, memberId: updated.id })
  } catch (err) {
    return handleApiError(err, 'POST /api/household/pending-links/[memberId]/decline')
  }
}
