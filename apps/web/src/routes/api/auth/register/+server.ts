import type { RequestHandler } from './$types'
import { householdInvites, householdMembers, households, users } from '@meal-plan/db'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  createUserSession,
  getUserHouseholdContext,
  hashPassword,
  sanitizeUser,
  verifySignedInviteToken,
} from '$lib/server/auth'
import { ensureDefaultHouseholdCookbook } from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { computeMemberTargets } from '$lib/server/family'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { checkRateLimit, extractClientIp } from '$lib/server/rate-limit'
import { ensureSeeded } from '$lib/server/seed'

const RegisterSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  name: z.string().trim().min(1, 'Name is required').max(120),
  householdName: z.string().trim().min(1).max(120).optional(),
  inviteToken: z.string().trim().min(1).max(512).optional(),
})

export const POST: RequestHandler = async ({ request, cookies }) => {
  try {
    const rate = checkRateLimit({
      key: `auth-register:${extractClientIp(request)}`,
      maxAttempts: 10,
      windowMs: 15 * 60_000,
    })
    if (!rate.allowed) {
      throw new ApiError(429, `Too many registration attempts. Try again in ${rate.retryAfterSec}s`, {
        code: 'RATE_LIMITED',
      })
    }

    const body = await parseJsonBody(request, RegisterSchema)
    const normalizedEmail = body.email.toLowerCase()
    const db = getDb()
    const passwordHash = await hashPassword(body.password)

    let createdUser!: typeof users.$inferSelect
    let createdHouseholdId: string | null = null
    let joinedViaInvite = false

    try {
      await db.transaction(async (tx) => {
        const existing = await tx
          .select({ id: users.id })
          .from(users)
          .where(sql`lower(${users.email}) = ${normalizedEmail}`)
          .limit(1)

        if (existing.length > 0) {
          throw new ApiError(409, 'An account with this email already exists', {
            code: 'EMAIL_EXISTS',
          })
        }

        const [countRow] = await tx.select({ count: sql<number>`count(*)::int` }).from(users)
        const isFirstUser = (countRow?.count ?? 0) === 0
        const publicRegAllowed = process.env.ALLOW_PUBLIC_REGISTRATION?.trim().toLowerCase() !== 'false'

        let validInvite: typeof householdInvites.$inferSelect | null = null
        if (body.inviteToken) {
          if (!verifySignedInviteToken(body.inviteToken)) {
            throw new ApiError(400, 'Invalid or tampered invite token', { code: 'INVALID_INVITE' })
          }
          const [inv] = await tx
            .select()
            .from(householdInvites)
            .where(and(eq(householdInvites.token, body.inviteToken), isNull(householdInvites.acceptedAt)))
            .limit(1)
          if (!inv || inv.expiresAt.getTime() < Date.now()) {
            throw new ApiError(410, 'Invite token is invalid or expired', { code: 'INVITE_EXPIRED' })
          }
          if (inv.email && inv.email.trim().toLowerCase() !== normalizedEmail) {
            throw new ApiError(403, 'Invite email does not match registration email', { code: 'INVITE_EMAIL_MISMATCH' })
          }
          validInvite = inv
        }

        if (!isFirstUser && !publicRegAllowed && !validInvite) {
          throw new ApiError(403, 'Public registration is disabled. Use an invite link from a household admin.', {
            code: 'REGISTRATION_DISABLED',
          })
        }

        const [insertedUser] = await tx
          .insert(users)
          .values({
            email: normalizedEmail,
            // Only treat email as pre-verified for the bootstrap owner or an email-scoped invite token
            emailVerified: isFirstUser || Boolean(validInvite?.email),
            name: body.name,
            passwordHash,
            isAdmin: isFirstUser,
          })
          .returning()

        if (!insertedUser) {
          throw new ApiError(500, 'Failed to create user account')
        }
        createdUser = insertedUser

        if (validInvite) {
          const [claimed] = await tx
            .update(householdInvites)
            .set({ acceptedAt: new Date() })
            .where(and(eq(householdInvites.id, validInvite.id), isNull(householdInvites.acceptedAt)))
            .returning()
          if (!claimed) {
            throw new ApiError(409, 'This invite has already been accepted', { code: 'INVITE_USED' })
          }

          let boundMember = false
          if (validInvite.memberId) {
            const [updated] = await tx
              .update(householdMembers)
              .set({ userId: createdUser.id, pendingEmail: null, updatedAt: new Date() })
              .where(
                and(
                  eq(householdMembers.id, validInvite.memberId),
                  eq(householdMembers.householdId, validInvite.householdId),
                  isNull(householdMembers.userId),
                ),
              )
              .returning({ id: householdMembers.id })
            boundMember = Boolean(updated)
          }

          if (!boundMember && validInvite.email) {
            const [pending] = await tx
              .select({ id: householdMembers.id })
              .from(householdMembers)
              .where(
                and(
                  eq(householdMembers.householdId, validInvite.householdId),
                  isNull(householdMembers.userId),
                  isNull(householdMembers.archivedAt),
                  eq(householdMembers.isManagedProfile, false),
                  sql`lower(${householdMembers.pendingEmail}) = ${normalizedEmail}`,
                ),
              )
              .limit(1)
            if (pending) {
              const [updated] = await tx
                .update(householdMembers)
                .set({ userId: createdUser.id, pendingEmail: null, updatedAt: new Date() })
                .where(and(eq(householdMembers.id, pending.id), isNull(householdMembers.userId)))
                .returning({ id: householdMembers.id })
              boundMember = Boolean(updated)
            }
          }

          if (!boundMember) {
            const defaults = computeMemberTargets({ role: 'adult', goalKind: 'maintain' })
            await tx.insert(householdMembers).values({
              householdId: validInvite.householdId,
              userId: createdUser.id,
              pendingEmail: null,
              displayName: body.name,
              role: 'adult',
              isManagedProfile: false,
              goalKind: defaults.effectiveGoalKind,
              dailyCalorieTarget: defaults.dailyCalorieTarget,
              dailyProteinTargetG: defaults.dailyProteinTargetG,
              dailyCarbsTargetG: defaults.dailyCarbsTargetG,
              dailyFatTargetG: defaults.dailyFatTargetG,
              dailyFiberTargetG: defaults.dailyFiberTargetG,
            })
          }
          joinedViaInvite = true
        } else {
          const [createdHousehold] = await tx
            .insert(households)
            .values({
              name: body.householdName || `${body.name}'s Household`,
            })
            .returning()

          if (createdHousehold) {
            createdHouseholdId = createdHousehold.id
            const defaults = computeMemberTargets({
              role: 'owner',
              goalKind: 'maintain',
            })
            await tx.insert(householdMembers).values({
              householdId: createdHousehold.id,
              userId: createdUser.id,
              pendingEmail: null,
              displayName: body.name,
              role: 'owner',
              isManagedProfile: false,
              goalKind: defaults.effectiveGoalKind,
              dailyCalorieTarget: defaults.dailyCalorieTarget,
              dailyProteinTargetG: defaults.dailyProteinTargetG,
              dailyCarbsTargetG: defaults.dailyCarbsTargetG,
              dailyFatTargetG: defaults.dailyFatTargetG,
              dailyFiberTargetG: defaults.dailyFiberTargetG,
            })
          }
        }
      })

      if (createdHouseholdId) {
        await ensureDefaultHouseholdCookbook(db, createdHouseholdId, createdUser.id)
      }
    } catch (err) {
      if (err instanceof ApiError) throw err
      const pgCode = (err as { code?: string } | null)?.code
      if (pgCode === '23505') {
        throw new ApiError(409, 'An account with this email already exists', {
          code: 'EMAIL_EXISTS',
        })
      }
      throw err
    }

    await createUserSession({ userId: createdUser.id, request, cookies })
    void ensureSeeded()

    const context = await getUserHouseholdContext(createdUser.id)
    return apiOk(
      {
        user: sanitizeUser(createdUser),
        household: context.household,
        members: context.members,
        activeMemberId: context.activeMemberId,
        autoJoinedHousehold: joinedViaInvite,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/auth/register')
  }
}
