import {
  householdMembers,
  households,
  userIdentities,
  users,
} from '@meal-plan/db'
import { and, asc, count, eq, isNull, sql } from 'drizzle-orm'
import { bindPendingHouseholdMembers } from '../auth'
import { ensureDefaultHouseholdCookbook } from '../cookbooks'
import { getDb } from '../db'
import { computeMemberTargets } from '../family'
import { ApiError } from '../http'
import type { OidcProviderConfig, VerifiedExternalIdentity } from './types'

export type ExternalUserRecord = typeof users.$inferSelect

export interface ExternalIdentityLinkRecord {
  id: string
  userId: string
  providerId: string
  issuer: string
  subject: string
  email: string | null
  createdAt: Date
  lastLoginAt: Date
}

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
  findUserById(userId: string, opts?: { forUpdate?: boolean }): Promise<ExternalUserRecord | null>
  listIdentitiesForUser(userId: string): Promise<ExternalIdentityLinkRecord[]>
  insertIdentityLink(values: {
    userId: string
    providerId: string
    issuer: string
    subject: string
    email: string | null
    profileJson: Record<string, unknown>
    now: Date
  }): Promise<string>
  deleteIdentityLink(userId: string, identityId: string): Promise<boolean>
  updateUser(
    userId: string,
    patch: Partial<Pick<ExternalUserRecord, 'isAdmin' | 'avatarUrl' | 'updatedAt'>>,
  ): Promise<ExternalUserRecord | null>
  countUsers(): Promise<number>
  countEligiblePendingHouseholds(normalizedEmail: string): Promise<number>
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

export interface LinkExternalIdentityResult {
  user: ExternalUserRecord
  identityId: string
  alreadyLinked: boolean
}

export interface UnlinkExternalIdentityResult {
  unlinkedId: string
  remainingCount: number
}

export function canUnlinkIdentity(params: {
  hasPassword: boolean
  identities: Array<{ id: string; providerId: string }>
  targetIdentityId: string
  enabledProviderIds?: ReadonlySet<string>
}): boolean {
  if (params.hasPassword) return true
  const remaining = params.identities.filter((row) => row.id !== params.targetIdentityId)
  if (params.enabledProviderIds) {
    return remaining.some((row) => params.enabledProviderIds!.has(row.providerId))
  }
  return remaining.length > 0
}

function isUniqueConstraintViolation(err: unknown): boolean {
  let cur: unknown = err
  for (let depth = 0; depth < 4 && cur && typeof cur === 'object'; depth++) {
    const rec = cur as { code?: unknown; cause?: unknown }
    if (rec.code === '23505') return true
    cur = rec.cause
  }
  return false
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
    async findUserById(userId, opts) {
      const baseQuery = tx.select().from(users).where(eq(users.id, userId)).limit(1)
      const [row] = opts?.forUpdate ? await baseQuery.for('update') : await baseQuery
      return row ?? null
    },
    async listIdentitiesForUser(userId) {
      return tx
        .select({
          id: userIdentities.id,
          userId: userIdentities.userId,
          providerId: userIdentities.providerId,
          issuer: userIdentities.issuer,
          subject: userIdentities.subject,
          email: userIdentities.email,
          createdAt: userIdentities.createdAt,
          lastLoginAt: userIdentities.lastLoginAt,
        })
        .from(userIdentities)
        .where(eq(userIdentities.userId, userId))
        .orderBy(asc(userIdentities.createdAt))
    },
    async insertIdentityLink(values) {
      const [created] = await tx
        .insert(userIdentities)
        .values({
          userId: values.userId,
          providerId: values.providerId,
          issuer: values.issuer,
          subject: values.subject,
          email: values.email,
          profileJson: values.profileJson,
          createdAt: values.now,
          lastLoginAt: values.now,
        })
        .returning({ id: userIdentities.id })
      if (!created) {
        throw new ApiError(500, 'Failed to store SSO identity link')
      }
      return created.id
    },
    async deleteIdentityLink(userId, identityId) {
      const deleted = await tx
        .delete(userIdentities)
        .where(and(eq(userIdentities.id, identityId), eq(userIdentities.userId, userId)))
        .returning({ id: userIdentities.id })
      return deleted.length > 0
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
    async countEligiblePendingHouseholds(normalizedEmail) {
      const rows = await tx
        .selectDistinct({ householdId: householdMembers.householdId })
        .from(householdMembers)
        .where(
          and(
            isNull(householdMembers.userId),
            isNull(householdMembers.archivedAt),
            eq(householdMembers.isManagedProfile, false),
            sql`lower(${householdMembers.pendingEmail}) = ${normalizedEmail}`,
          ),
        )
        .limit(2)
      return rows.length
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
  const pendingHouseholdCount = identity.emailVerified
    ? await store.countEligiblePendingHouseholds(normalizedEmail)
    : 0
  const hasPendingSlot = pendingHouseholdCount > 0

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

  // Only skip creating a personal household when exactly one pending household matches and will
  // auto-bind below. When 0 or 2+ households match, create a personal household so the user is
  // never left without a household if they decline pending link requests.
  const createdHouseholdId =
    pendingHouseholdCount !== 1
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
    // Auto-bind at most one eligible household slot when the verified user has no household yet
    // and exactly one pending household matches; otherwise the user must accept the request in the app.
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

  // Auto-bind at most one eligible household slot when the verified user has no household yet
  // and exactly one pending household matches; otherwise the user must accept the request in the app.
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

async function linkWithStore(params: {
  store: ExternalIdentityStore
  userId: string
  identity: VerifiedExternalIdentity
  config: OidcProviderConfig
}): Promise<LinkExternalIdentityResult> {
  const { store, userId, identity, config } = params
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

  const user = await store.findUserById(userId, { forUpdate: true })
  if (!user) {
    throw new ApiError(404, 'User account not found', { code: 'SSO_USER_NOT_FOUND' })
  }

  const existing = await store.findLinkedIdentity(identity.issuer, identity.subject)
  if (existing) {
    if (existing.user.id !== userId) {
      throw new ApiError(409, 'This SSO account is already linked to another Nomkin user.', {
        code: 'SSO_IDENTITY_ALREADY_LINKED',
      })
    }
    await store.updateLinkedIdentity(existing.identityId, {
      providerId: config.id,
      email: normalizedEmail,
      profileJson,
      lastLoginAt: now,
    })
    const syncedUser = await syncUserFields(user)
    return {
      user: syncedUser,
      identityId: existing.identityId,
      alreadyLinked: true,
    }
  }

  const userLinks = await store.listIdentitiesForUser(userId)
  const normalizedIssuer = identity.issuer.replace(/\/+$/, '')
  if (
    userLinks.some(
      (row) => row.providerId === config.id || row.issuer.replace(/\/+$/, '') === normalizedIssuer,
    )
  ) {
    throw new ApiError(
      409,
      'This SSO provider is already linked to your account. Disconnect it first to connect a different login.',
      { code: 'SSO_PROVIDER_ALREADY_LINKED' },
    )
  }

  let identityId: string
  try {
    identityId = await store.insertIdentityLink({
      userId,
      providerId: config.id,
      issuer: identity.issuer,
      subject: identity.subject,
      email: normalizedEmail,
      profileJson,
      now,
    })
  } catch (err) {
    if (isUniqueConstraintViolation(err)) {
      throw new ApiError(409, 'This SSO account is already linked to another Nomkin user.', {
        code: 'SSO_IDENTITY_ALREADY_LINKED',
      })
    }
    throw err
  }

  const syncedUser = await syncUserFields(user)
  return {
    user: syncedUser,
    identityId,
    alreadyLinked: false,
  }
}

export async function linkExternalIdentity(params: {
  userId: string
  identity: VerifiedExternalIdentity
  config: OidcProviderConfig
  db?: ReturnType<typeof getDb>
  store?: ExternalIdentityStore
}): Promise<LinkExternalIdentityResult> {
  if (params.store) {
    return linkWithStore({
      store: params.store,
      userId: params.userId,
      identity: params.identity,
      config: params.config,
    })
  }

  const db = params.db ?? getDb()
  return db.transaction(async (tx) =>
    linkWithStore({
      store: createDrizzleStore(tx, db),
      userId: params.userId,
      identity: params.identity,
      config: params.config,
    }),
  )
}

async function unlinkWithStore(params: {
  store: ExternalIdentityStore
  userId: string
  identityId: string
  enabledProviderIds?: ReadonlySet<string>
}): Promise<UnlinkExternalIdentityResult> {
  const { store, userId, identityId, enabledProviderIds } = params
  const user = await store.findUserById(userId, { forUpdate: true })
  if (!user) {
    throw new ApiError(404, 'User account not found', { code: 'SSO_USER_NOT_FOUND' })
  }

  const identities = await store.listIdentitiesForUser(userId)
  const target = identities.find((row) => row.id === identityId)
  if (!target) {
    throw new ApiError(404, 'Linked SSO account not found', { code: 'SSO_IDENTITY_NOT_FOUND' })
  }

  const allowed = canUnlinkIdentity({
    hasPassword: Boolean(user.passwordHash),
    identities,
    targetIdentityId: identityId,
    enabledProviderIds,
  })
  if (!allowed) {
    throw new ApiError(
      400,
      'Cannot disconnect your only sign-in method because this account does not have a password.',
      { code: 'SSO_UNLINK_LAST_AUTH_METHOD' },
    )
  }

  const deleted = await store.deleteIdentityLink(userId, identityId)
  if (!deleted) {
    throw new ApiError(404, 'Linked SSO account not found', { code: 'SSO_IDENTITY_NOT_FOUND' })
  }

  return {
    unlinkedId: identityId,
    remainingCount: identities.length - 1,
  }
}

export async function unlinkExternalIdentity(params: {
  userId: string
  identityId: string
  enabledProviderIds?: ReadonlySet<string>
  db?: ReturnType<typeof getDb>
  store?: ExternalIdentityStore
}): Promise<UnlinkExternalIdentityResult> {
  if (params.store) {
    return unlinkWithStore({
      store: params.store,
      userId: params.userId,
      identityId: params.identityId,
      enabledProviderIds: params.enabledProviderIds,
    })
  }

  const db = params.db ?? getDb()
  return db.transaction(async (tx) =>
    unlinkWithStore({
      store: createDrizzleStore(tx, db),
      userId: params.userId,
      identityId: params.identityId,
      enabledProviderIds: params.enabledProviderIds,
    }),
  )
}
