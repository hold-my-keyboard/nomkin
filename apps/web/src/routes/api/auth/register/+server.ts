import type { RequestHandler } from './$types'
import { householdMembers, households, users } from '@meal-plan/db'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  bindPendingHouseholdMembers,
  createUserSession,
  getUserHouseholdContext,
  hashPassword,
  sanitizeUser,
} from '$lib/server/auth'
import { ensureDefaultHouseholdCookbook } from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { computeMemberTargets } from '$lib/server/family'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { ensureSeeded } from '$lib/server/seed'

const RegisterSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  name: z.string().trim().min(1, 'Name is required').max(120),
  householdName: z.string().trim().min(1).max(120).optional(),
})

export const POST: RequestHandler = async ({ request, cookies }) => {
  try {
    const body = await parseJsonBody(request, RegisterSchema)
    const normalizedEmail = body.email.toLowerCase()
    const db = getDb()

    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${normalizedEmail}`)
      .limit(1)

    if (existing.length > 0) {
      throw new ApiError(409, 'An account with this email already exists', {
        code: 'EMAIL_EXISTS',
      })
    }

    const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(users)
    const isFirstUser = (countRow?.count ?? 0) === 0
    const passwordHash = await hashPassword(body.password)

    const [createdUser] = await db
      .insert(users)
      .values({
        email: normalizedEmail,
        emailVerified: true,
        name: body.name,
        passwordHash,
        isAdmin: isFirstUser,
      })
      .returning()

    if (!createdUser) {
      throw new ApiError(500, 'Failed to create user account')
    }

    // CRITICAL: Auto-join any pre-provisioned household member matching lower(pendingEmail)
    const boundMembers = await bindPendingHouseholdMembers({
      id: createdUser.id,
      email: createdUser.email,
    })

    if (boundMembers.length === 0) {
      const [createdHousehold] = await db
        .insert(households)
        .values({
          name: body.householdName || `${body.name}'s Household`,
        })
        .returning()

      if (createdHousehold) {
        const defaults = computeMemberTargets({
          role: 'owner',
          goalKind: 'maintain',
        })
        await db.insert(householdMembers).values({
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
        await ensureDefaultHouseholdCookbook(db, createdHousehold.id, createdUser.id)
      }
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
        autoJoinedHousehold: boundMembers.length > 0,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/auth/register')
  }
}
