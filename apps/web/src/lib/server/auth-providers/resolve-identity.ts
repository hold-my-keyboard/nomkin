import {
  householdInvites,
  householdMembers,
  households,
  userIdentities,
  users,
} from '@meal-plan/db'
import { and, count, eq, isNull, sql } from 'drizzle-orm'
import { bindPendingHouseholdMembers, verifySignedInviteToken } from '../auth'
import { getDb } from '../db'
import { computeMemberTargets } from '../family'
import { ApiError } from '../http'
import type { OidcProviderConfig, VerifiedExternalIdentity } from './types'

export interface ResolveExternalIdentityResult {
  user: typeof users.$inferSelect
  isNewUser: boolean
  linkedExistingAccount: boolean
  joinedViaInvite: boolean
  autoJoinedHousehold: boolean
}

function shouldPromoteAdmin(
  config: OidcProviderConfig,
  identity: VerifiedExternalIdentity,
): boolean {
  if (!config.adminGroups.length || !identity.groups.length) return false
  const allowed = new Set(config.adminGroups.map((g) => g.trim().toLowerCase()).filter(Boolean))
  return identity.groups.some((g) => allowed.has(g.trim().toLowerCase()))
}

function compactIdentityProfile(identity: VerifiedExternalIdentity): Record<string, unknown> {
  return {
    name: identity.name,
    emailVerified: identity.emailVerified,
    groups: identity.groups,
    avatarUrl: identity.avatarUrl,
  }
}

async function validateInviteInTx(
  tx: Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0],
  inviteToken: string | null | undefined,
  normalizedEmail: string | null,
): Promise<typeof householdInvites.$inferSelect | null> {
  const token = inviteToken?.trim()
  if (!token) return null
  if (!verifySignedInviteToken(token)) {
    throw new ApiError(400, 'Invalid or tampered invite token', { code: 'INVALID_INVITE' })
  }
  const [inv] = await tx
    .select()
    .from(householdInvites)
    .where(and(eq(householdInvites.token, token), isNull(householdInvites.acceptedAt)))
    .limit(1)
  if (!inv || inv.expiresAt.getTime() < Date.now()) {
    throw new ApiError(410, 'Invite token is invalid or expired', { code: 'INVITE_EXPIRED' })
  }
  if (inv.email) {
    if (!normalizedEmail || inv.email.trim().toLowerCase() !== normalizedEmail) {
      throw new ApiError(403, 'Invite email does not match your SSO email', {
        code: 'INVITE_EMAIL_MISMATCH',
      })
    }
  }
  return inv
}

async function claimInviteForUserInTx(
  tx: Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0],
  invite: typeof householdInvites.$inferSelect,
  user: typeof users.$inferSelect,
  normalizedEmail: string | null,
): Promise<boolean> {
  const [claimed] = await tx
    .update(householdInvites)
    .set({ acceptedAt: new Date() })
    .where(and(eq(householdInvites.id, invite.id), isNull(householdInvites.acceptedAt)))
    .returning()
  if (!claimed) {
    throw new ApiError(409, 'This invite has already been accepted', { code: 'INVITE_USED' })
  }

  let boundMember = false
  if (invite.memberId) {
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
      .returning({ id: householdMembers.id })
    boundMember = Boolean(updated)
  }

  if (!boundMember && invite.email && normalizedEmail) {
    const [pending] = await tx
      .select({ id: householdMembers.id })
      .from(householdMembers)
      .where(
        and(
          eq(householdMembers.householdId, invite.householdId),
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
        .set({ userId: user.id, pendingEmail: null, updatedAt: new Date() })
        .where(and(eq(householdMembers.id, pending.id), isNull(householdMembers.userId)))
        .returning({ id: householdMembers.id })
      boundMember = Boolean(updated)
    }
  }

  if (!boundMember) {
    const [existingInHousehold] = await tx
      .select({ id: householdMembers.id })
      .from(householdMembers)
      .where(
        and(
          eq(householdMembers.householdId, invite.householdId),
          eq(householdMembers.userId, user.id),
        ),
      )
      .limit(1)
    if (!existingInHousehold) {
      const defaults = computeMemberTargets({ role: 'adult', goalKind: 'maintain' })
      await tx.insert(householdMembers).values({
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
    }
  }

  return true
}

export async function resolveExternalIdentity(params: {
  identity: VerifiedExternalIdentity
  config: OidcProviderConfig
  inviteToken?: string | null
  db?: ReturnType<typeof getDb>
}): Promise<ResolveExternalIdentityResult> {
  const { identity, config } = params
  const db = params.db ?? getDb()
  const now = new Date()
  const normalizedEmail = identity.email?.trim().toLowerCase() || null
  const promoteAdmin = shouldPromoteAdmin(config, identity)
  const profileJson = compactIdentityProfile(identity)

  const txResult = await db.transaction(async (tx) => {
    // 1. Existing identity link (issuer + subject)
    const [linked] = await tx
      .select({
        identityId: userIdentities.id,
        user: users,
      })
      .from(userIdentities)
      .innerJoin(users, eq(userIdentities.userId, users.id))
      .where(
        and(
          eq(userIdentities.issuer, identity.issuer),
          eq(userIdentities.subject, identity.subject),
        ),
      )
      .limit(1)

    if (linked) {
      await tx
        .update(userIdentities)
        .set({
          providerId: config.id,
          email: normalizedEmail,
          profileJson,
          lastLoginAt: now,
        })
        .where(eq(userIdentities.id, linked.identityId))

      let userRow = linked.user
      const userUpdates: Partial<typeof users.$inferInsert> = {}
      if (promoteAdmin && !userRow.isAdmin) userUpdates.isAdmin = true
      if (!userRow.avatarUrl && identity.avatarUrl) userUpdates.avatarUrl = identity.avatarUrl
      if (Object.keys(userUpdates).length > 0) {
        userUpdates.updatedAt = now
        const [updated] = await tx
          .update(users)
          .set(userUpdates)
          .where(eq(users.id, userRow.id))
          .returning()
        if (updated) userRow = updated
      }

      const validInvite = await validateInviteInTx(tx, params.inviteToken, normalizedEmail)
      const joinedViaInvite = validInvite
        ? await claimInviteForUserInTx(tx, validInvite, userRow, normalizedEmail)
        : false

      return {
        user: userRow,
        isNewUser: false,
        linkedExistingAccount: false,
        joinedViaInvite,
      }
    }

    // Linking or creating a user requires an email address from the IdP
    if (!normalizedEmail) {
      throw new ApiError(400, 'SSO provider did not supply an email address', {
        code: 'SSO_EMAIL_MISSING',
      })
    }

    // 2. Existing Nomkin account with matching email
    const [existingUser] = await tx
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${normalizedEmail}`)
      .limit(1)

    if (existingUser) {
      if (!config.autoLinkVerifiedEmail || !identity.emailVerified) {
        throw new ApiError(
          403,
          'An account with this email already exists. Verify your email with your SSO provider or sign in with password.',
          { code: 'SSO_EMAIL_LINK_BLOCKED' },
        )
      }

      await tx.insert(userIdentities).values({
        userId: existingUser.id,
        providerId: config.id,
        issuer: identity.issuer,
        subject: identity.subject,
        email: normalizedEmail,
        profileJson,
        createdAt: now,
        lastLoginAt: now,
      })

      let userRow = existingUser
      const userUpdates: Partial<typeof users.$inferInsert> = {}
      if (!userRow.emailVerified) userUpdates.emailVerified = true
      if (promoteAdmin && !userRow.isAdmin) userUpdates.isAdmin = true
      if (!userRow.avatarUrl && identity.avatarUrl) userUpdates.avatarUrl = identity.avatarUrl
      if (Object.keys(userUpdates).length > 0) {
        userUpdates.updatedAt = now
        const [updated] = await tx
          .update(users)
          .set(userUpdates)
          .where(eq(users.id, userRow.id))
          .returning()
        if (updated) userRow = updated
      }

      const validInvite = await validateInviteInTx(tx, params.inviteToken, normalizedEmail)
      const joinedViaInvite = validInvite
        ? await claimInviteForUserInTx(tx, validInvite, userRow, normalizedEmail)
        : false

      return {
        user: userRow,
        isNewUser: false,
        linkedExistingAccount: true,
        joinedViaInvite,
      }
    }

    // 3. Brand-new user via SSO
    const [countRow] = await tx.select({ total: count() }).from(users)
    const isFirstUser = Number(countRow?.total ?? 0) === 0
    const validInvite = await validateInviteInTx(tx, params.inviteToken, normalizedEmail)

    let hasPendingSlot = false
    if (identity.emailVerified) {
      const [pendingSlot] = await tx
        .select({ id: householdMembers.id })
        .from(householdMembers)
        .where(
          and(
            isNull(householdMembers.userId),
            isNull(householdMembers.archivedAt),
            eq(householdMembers.isManagedProfile, false),
            sql`lower(${householdMembers.pendingEmail}) = ${normalizedEmail}`,
          ),
        )
        .limit(1)
      hasPendingSlot = Boolean(pendingSlot)
    }

    if (!isFirstUser && !validInvite && !hasPendingSlot && !config.autoRegister) {
      throw new ApiError(
        403,
        'SSO account creation is restricted. Ask a household admin for an invite link.',
        { code: 'SSO_REGISTRATION_DISABLED' },
      )
    }

    const displayName = (identity.name || normalizedEmail.split('@')[0] || 'Family Member').slice(
      0,
      100,
    )

    const [createdUser] = await tx
      .insert(users)
      .values({
        email: normalizedEmail,
        emailVerified: identity.emailVerified || isFirstUser || Boolean(validInvite?.email),
        name: displayName,
        passwordHash: null,
        avatarUrl: identity.avatarUrl,
        isAdmin: isFirstUser || promoteAdmin,
      })
      .returning()

    if (!createdUser) {
      throw new ApiError(500, 'Failed to create user account from SSO identity')
    }

    await tx.insert(userIdentities).values({
      userId: createdUser.id,
      providerId: config.id,
      issuer: identity.issuer,
      subject: identity.subject,
      email: normalizedEmail,
      profileJson,
      createdAt: now,
      lastLoginAt: now,
    })

    let joinedViaInvite = false
    if (validInvite) {
      joinedViaInvite = await claimInviteForUserInTx(tx, validInvite, createdUser, normalizedEmail)
    } else if (!hasPendingSlot) {
      const [createdHousehold] = await tx
        .insert(households)
        .values({ name: `${displayName}'s Household` })
        .returning()
      if (createdHousehold) {
        const defaults = computeMemberTargets({ role: 'owner', goalKind: 'maintain' })
        await tx.insert(householdMembers).values({
          householdId: createdHousehold.id,
          userId: createdUser.id,
          pendingEmail: null,
          displayName,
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

    return {
      user: createdUser,
      isNewUser: true,
      linkedExistingAccount: false,
      joinedViaInvite,
    }
  })

  // Bind any pre-provisioned pendingEmail household slots when email is verified
  const bound =
    txResult.user.emailVerified && !txResult.joinedViaInvite
      ? await bindPendingHouseholdMembers({ id: txResult.user.id, email: txResult.user.email })
      : []

  return {
    ...txResult,
    autoJoinedHousehold: bound.length > 0,
  }
}
