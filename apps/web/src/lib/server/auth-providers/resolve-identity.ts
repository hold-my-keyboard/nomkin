import {
  householdMembers,
  households,
  userIdentities,
  users,
} from '@meal-plan/db'
import { and, count, eq, isNull, sql } from 'drizzle-orm'
import { bindPendingHouseholdMembers } from '../auth'
import { ensureDefaultHouseholdCookbook } from '../cookbooks'
import { getDb } from '../db'
import { computeMemberTargets } from '../family'
import { ApiError } from '../http'
import type { OidcProviderConfig, VerifiedExternalIdentity } from './types'

export type ExternalUserRecord = typeof users.$inferSelect

export interface ExternalIdentityStore {
  findLinkedIdentity(issuer: string, subject: string): Promise<{
    identityId: string
    user: ExternalUserRecord
  } | null>
  updateLinkedIdentity(
    identityId: string,
    patch: {
      providerId: string
      email: string | null
      profileJson: Record<string, unknown>
      lastLoginAt: Date
    },
  ): Promise<void>
  findUserByEmail(normalizedEmail: string): Promise<ExternalUserRecord | null>
  insertIdentityLink(values: {
    userId: string
    providerId: string
    issuer: string
    subject: string
    email: string | null
    profileJson: Record<string, unknown>
    now: Date
  }): Promise<void>
  updateUser(
    userId: string,
    patch: Partial<Pick<ExternalUserRecord, 'isAdmin' | 'avatarUrl' | 'updatedAt'>>,
  ): Promise<ExternalUserRecord | null>
  countUsers(): Promise<number>
  hasEligiblePendingSlot(normalizedEmail: string): Promise<boolean>
  createUser(values: {
    email: string
    emailVerified: boolean
    name: string
    avatarUrl: string | null
    isAdmin: boolean
  }): Promise<ExternalUserRecord>
  createPersonalHouseholdForUser(user: ExternalUserRecord): Promise<string | null>
  ensureDefaultCookbook(householdId: string, userId: string): Promise<void>
  bindPendingMembers(user: { id: string; email: string }): Promise<number>
}

export interface ResolveExternalIdentityResult {
  user: ExternalUserRecord
  isNewUser: boolean
  linkedExistingAccount: boolean
  autoJoinedHousehold: boolean
}

function matchesAdminGroups(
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

type DbTx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0]

function createDrizzleStore(
  tx: DbTx,
  rootDb: ReturnType<typeof getDb>,
): ExternalIdentityStore {
  return {
    async findLinkedIdentity(issuer, subject) {
      const [linked] = await tx
        .select({
          identityId: userIdentities.id,
          user: users,
        })
        .from(userIdentities)
        .innerJoin(users, eq(userIdentities.userId, users.id))
        .where(and(eq(userIdentities.issuer, issuer), eq(userIdentities.subject, subject)))
        .limit(1)
      return linked ?? null
    },
    async updateLinkedIdentity(identityId, patch) {
      await tx.update(userIdentities).set(patch).where(eq(userIdentities.id, identityId))
    },
    async findUserByEmail(normalizedEmail) {
      const [row] = await tx
        .select()
        .from(users)
        .where(sql`lower(${users.email}) = ${normalizedEmail}`)
        .limit(1)
      return row ?? null
    },
    async insertIdentityLink(values) {
      await tx.insert(userIdentities).values({
        userId: values.userId,
        providerId: values.providerId,
        issuer: values.issuer,
        subject: values.subject,
        email: values.email,
        profileJson: values.profileJson,
        createdAt: values.now,
        lastLoginAt: values.now,
      })
    },
    async updateUser(userId, patch) {
      const [updated] = await tx
        .update(users)
        .set(patch)
        .where(eq(users.id, userId))
        .returning()
      return updated ?? null
    },
    async countUsers() {
      const [row] = await tx.select({ total: count() }).from(users)
      return Number(row?.total ?? 0)
    },
    async hasEligiblePendingSlot(normalizedEmail) {
      const [pending] = await tx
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
      return Boolean(pending)
    },
    async createUser(values) {
      const [created] = await tx
        .insert(users)
        .values({
          email: values.email,
          emailVerified: values.emailVerified,
          name: values.name,
          passwordHash: null,
          avatarUrl: values.avatarUrl,
          isAdmin: values.isAdmin,
        })
        .returning()
      if (!created) {
        throw new ApiError(500, 'Failed to create user account from SSO identity')
      }
      return created
    },
    async createPersonalHouseholdForUser(user) {
      const [createdHousehold] = await tx
        .insert(households)
        .values({ name: `${user.name}'s Household` })
        .returning()
      if (!createdHousehold) return null
      const defaults = computeMemberTargets({ role: 'owner', goalKind: 'maintain' })
      await tx.insert(householdMembers).values({
        householdId: createdHousehold.id,
        userId: user.id,
        pendingEmail: null,
        displayName: user.name,
        role: 'owner',
        isManagedProfile: false,
        goalKind: defaults.effectiveGoalKind,
        dailyCalorieTarget: defaults.dailyCalorieTarget,
        dailyProteinTargetG: defaults.dailyProteinTargetG,
        dailyCarbsTargetG: defaults.dailyCarbsTargetG,
        dailyFatTargetG: defaults.dailyFatTargetG,
        dailyFiberTargetG: defaults.dailyFiberTargetG,
      })
      return createdHousehold.id
    },
    async ensureDefaultCookbook(householdId, userId) {
      await ensureDefaultHouseholdCookbook(rootDb, householdId, userId)
    },
    async bindPendingMembers(user) {
      const bound = await bindPendingHouseholdMembers(user)
      return bound.length
    },
  }
}

async function resolveWithStore(params: {
  store: ExternalIdentityStore
  identity: VerifiedExternalIdentity
  config: OidcProviderConfig
}): Promise<{
  user: ExternalUserRecord
  isNewUser: boolean
  linkedExistingAccount: boolean
  createdHouseholdId: string | null
}> {
  const { store, identity, config } = params
  const now = new Date()
  const normalizedEmail = identity.email?.trim().toLowerCase() || null
  const syncAdminGroups = config.adminGroups.length > 0
  const inAdminGroup = matchesAdminGroups(config, identity)
  const profileJson = compactIdentityProfile(identity)

  const syncUserFields = async (userRow: ExternalUserRecord): Promise<ExternalUserRecord> => {
    const patch: Partial<Pick<ExternalUserRecord, 'isAdmin' | 'avatarUrl' | 'updatedAt'>> = {}
    if (syncAdminGroups && Boolean(userRow.isAdmin) !== inAdminGroup) {
      patch.isAdmin = inAdminGroup
    }
    if (!userRow.avatarUrl && identity.avatarUrl) {
      patch.avatarUrl = identity.avatarUrl
    }
    if (Object.keys(patch).length === 0) return userRow
    patch.updatedAt = now
    return (await store.updateUser(userRow.id, patch)) ?? userRow
  }

  // 1. Existing identity link (issuer + subject)
  const linked = await store.findLinkedIdentity(identity.issuer, identity.subject)
  if (linked) {
    await store.updateLinkedIdentity(linked.identityId, {
      providerId: config.id,
      email: normalizedEmail,
      profileJson,
      lastLoginAt: now,
    })
    const userRow = await syncUserFields(linked.user)
    return {
      user: userRow,
      isNewUser: false,
      linkedExistingAccount: false,
      createdHouseholdId: null,
    }
  }

  // Linking or creating a user requires an email address from the IdP
  if (!normalizedEmail) {
    throw new ApiError(400, 'SSO provider did not supply an email address', {
      code: 'SSO_EMAIL_MISSING',
    })
  }

  // 2. Existing Nomkin account with matching email
  const existingUser = await store.findUserByEmail(normalizedEmail)
  if (existingUser) {
    if (!config.autoLinkVerifiedEmail) {
      throw new ApiError(
        403,
        'An account with this email already exists. Sign in with your password.',
        { code: 'SSO_EMAIL_LINK_DISABLED' },
      )
    }
    if (existingUser.passwordHash) {
      throw new ApiError(
        403,
        'An account with this email already uses password sign-in and cannot be linked automatically. Sign in with your password.',
        { code: 'SSO_EMAIL_LINK_PASSWORD_ACCOUNT' },
      )
    }
    if (!identity.emailVerified || !existingUser.emailVerified) {
      throw new ApiError(
        403,
        'An account with this email already exists, but automatic SSO linking requires a verified email on both accounts.',
        { code: 'SSO_EMAIL_LINK_UNVERIFIED' },
      )
    }

    await store.insertIdentityLink({
      userId: existingUser.id,
      providerId: config.id,
      issuer: identity.issuer,
      subject: identity.subject,
      email: normalizedEmail,
      profileJson,
      now,
    })
    const userRow = await syncUserFields(existingUser)
    return {
      user: userRow,
      isNewUser: false,
      linkedExistingAccount: true,
      createdHouseholdId: null,
    }
  }

  // 3. Brand-new user via SSO (invites are accepted explicitly on /invite/[token] after login)
  const isFirstUser = (await store.countUsers()) === 0
  const hasPendingSlot = identity.emailVerified
    ? await store.hasEligiblePendingSlot(normalizedEmail)
    : false

  if (!isFirstUser && !hasPendingSlot && !config.autoRegister) {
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
  const createdUser = await store.createUser({
    email: normalizedEmail,
    emailVerified: identity.emailVerified || isFirstUser,
    name: displayName,
    avatarUrl: identity.avatarUrl,
    isAdmin: isFirstUser || inAdminGroup,
  })

  await store.insertIdentityLink({
    userId: createdUser.id,
    providerId: config.id,
    issuer: identity.issuer,
    subject: identity.subject,
    email: normalizedEmail,
    profileJson,
    now,
  })

  const createdHouseholdId = !hasPendingSlot
    ? await store.createPersonalHouseholdForUser(createdUser)
    : null

  return {
    user: createdUser,
    isNewUser: true,
    linkedExistingAccount: false,
    createdHouseholdId,
  }
}

export async function resolveExternalIdentity(params: {
  identity: VerifiedExternalIdentity
  config: OidcProviderConfig
  db?: ReturnType<typeof getDb>
  store?: ExternalIdentityStore
}): Promise<ResolveExternalIdentityResult> {
  if (params.store) {
    const res = await resolveWithStore({
      store: params.store,
      identity: params.identity,
      config: params.config,
    })
    if (res.createdHouseholdId) {
      await params.store.ensureDefaultCookbook(res.createdHouseholdId, res.user.id)
    }
    // Bind each eligible household slot with this pendingEmail when the user email is verified.
    const boundCount = res.user.emailVerified
      ? await params.store.bindPendingMembers({ id: res.user.id, email: res.user.email })
      : 0
    return {
      user: res.user,
      isNewUser: res.isNewUser,
      linkedExistingAccount: res.linkedExistingAccount,
      autoJoinedHousehold: boundCount > 0,
    }
  }

  const db = params.db ?? getDb()
  const res = await db.transaction(async (tx) =>
    resolveWithStore({
      store: createDrizzleStore(tx, db),
      identity: params.identity,
      config: params.config,
    }),
  )

  if (res.createdHouseholdId) {
    await ensureDefaultHouseholdCookbook(db, res.createdHouseholdId, res.user.id)
  }

  // Bind each eligible household slot with this pendingEmail when the user email is verified.
  const bound = res.user.emailVerified
    ? await bindPendingHouseholdMembers({ id: res.user.id, email: res.user.email })
    : []

  return {
    user: res.user,
    isNewUser: res.isNewUser,
    linkedExistingAccount: res.linkedExistingAccount,
    autoJoinedHousehold: bound.length > 0,
  }
}
