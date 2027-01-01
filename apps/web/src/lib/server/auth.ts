import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Cookies } from '@sveltejs/kit'
import { householdMembers, households, sessions, users } from '@meal-plan/db'
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm'
import { getDb } from './db'
import { getAuthSecret } from './env'
import { ApiError } from './http'

export const SESSION_COOKIE_NAME = 'mp_session'
export const SESSION_TTL_DAYS = 30
export const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000

export type PublicUser = {
  id: string
  email: string
  name: string
  isAdmin: boolean
  avatarUrl: string | null
  themePreference: { mode: 'system' | 'light' | 'dark'; lightTheme: string; darkTheme: string } | null
  createdAt?: Date
}

export function sanitizeUser(user: typeof users.$inferSelect): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    isAdmin: Boolean(user.isAdmin),
    avatarUrl: user.avatarUrl ?? null,
    themePreference: user.themePreference ?? {
      mode: 'system',
      lightTheme: 'nomkin-meadow',
      darkTheme: 'nomkin-arcade',
    },
    createdAt: user.createdAt,
  }
}

export async function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: 'argon2id' })
}

export async function verifyPassword(password: string, hash: string | null | undefined): Promise<boolean> {
  if (!hash) return false
  try {
    return await Bun.password.verify(password, hash)
  } catch {
    return false
  }
}

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex')
}

function hmacSign(payload: string, secret = getAuthSecret()): string {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

export function signSessionToken(rawToken: string, secret = getAuthSecret()): string {
  const sig = hmacSign(`session:${rawToken}`, secret)
  return `${rawToken}.${sig}`
}

export function verifySignedSessionCookie(cookieValue: string | undefined, secret = getAuthSecret()): string | null {
  if (!cookieValue) return null
  const dot = cookieValue.lastIndexOf('.')
  if (dot <= 0) return null
  const rawToken = cookieValue.slice(0, dot)
  const providedSig = cookieValue.slice(dot + 1)
  if (!rawToken || !providedSig) return null

  const expectedSig = hmacSign(`session:${rawToken}`, secret)
  const a = Buffer.from(providedSig)
  const b = Buffer.from(expectedSig)
  if (a.length !== b.length) return null
  if (!timingSafeEqual(a, b)) return null
  return rawToken
}

export function generateSessionToken(): { rawToken: string; signedCookie: string; tokenHash: string } {
  const rawToken = randomBytes(32).toString('base64url')
  return {
    rawToken,
    signedCookie: signSessionToken(rawToken),
    tokenHash: hashSessionToken(rawToken),
  }
}

export function createSignedInviteToken(secret = getAuthSecret()): string {
  const nonce = randomBytes(24).toString('base64url')
  const sig = hmacSign(`invite:${nonce}`, secret).slice(0, 22)
  return `${nonce}.${sig}`
}

export function verifySignedInviteToken(token: string, secret = getAuthSecret()): boolean {
  const dot = token.lastIndexOf('.')
  if (dot <= 0) return false
  const nonce = token.slice(0, dot)
  const providedSig = token.slice(dot + 1)
  if (!nonce || !providedSig) return false
  const expectedSig = hmacSign(`invite:${nonce}`, secret).slice(0, 22)
  const a = Buffer.from(providedSig)
  const b = Buffer.from(expectedSig)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function isSecureRequest(request: Request): boolean {
  const forwarded = request.headers.get('x-forwarded-proto')
  if (forwarded) return forwarded.split(',')[0]?.trim().toLowerCase() === 'https'
  try {
    return new URL(request.url).protocol === 'https:'
  } catch {
    return false
  }
}

export function setSessionCookie(cookies: Cookies, signedCookie: string, request: Request): void {
  cookies.set(SESSION_COOKIE_NAME, signedCookie, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(request),
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  })
}

export function clearSessionCookie(cookies: Cookies, request: Request): void {
  cookies.delete(SESSION_COOKIE_NAME, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(request),
  })
}

export async function createUserSession(params: {
  userId: string
  request: Request
  cookies: Cookies
}): Promise<{ sessionId: string; rawToken: string; expiresAt: Date }> {
  const db = getDb()
  const { rawToken, signedCookie, tokenHash } = generateSessionToken()
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS)
  const userAgent = params.request.headers.get('user-agent')?.slice(0, 500) ?? null
  const ipAddress =
    params.request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    params.request.headers.get('x-real-ip') ??
    null

  const [created] = await db
    .insert(sessions)
    .values({
      userId: params.userId,
      tokenHash,
      expiresAt,
      userAgent,
      ipAddress,
    })
    .returning({ id: sessions.id })

  setSessionCookie(params.cookies, signedCookie, params.request)
  return { sessionId: created!.id, rawToken, expiresAt }
}

export async function invalidateSession(cookieValue: string | undefined): Promise<void> {
  const rawToken = verifySignedSessionCookie(cookieValue)
  if (!rawToken) return
  const tokenHash = hashSessionToken(rawToken)
  try {
    const db = getDb()
    await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash))
  } catch {
    // Non-fatal on logout if DB is offline
  }
}

export async function resolveSessionFromCookie(cookieValue: string | undefined): Promise<{
  user: App.Locals['user']
  householdId: string | null
  householdRole: 'owner' | 'adult' | 'child' | null
  isManagedProfile: boolean
  sessionToken: string | null
}> {
  const rawToken = verifySignedSessionCookie(cookieValue)
  if (!rawToken) {
    return { user: null, householdId: null, householdRole: null, isManagedProfile: false, sessionToken: null }
  }

  const tokenHash = hashSessionToken(rawToken)
  const db = getDb()
  const now = new Date()

  const rows = await db
    .select({
      sessionId: sessions.id,
      user: users,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .limit(1)

  const hit = rows[0]
  if (!hit) {
    return { user: null, householdId: null, householdRole: null, isManagedProfile: false, sessionToken: null }
  }

  const [membership] = await db
    .select({
      householdId: householdMembers.householdId,
      role: householdMembers.role,
      isManagedProfile: householdMembers.isManagedProfile,
    })
    .from(householdMembers)
    .where(eq(householdMembers.userId, hit.user.id))
    .orderBy(asc(householdMembers.createdAt))
    .limit(1)

  return {
    user: {
      id: hit.user.id,
      email: hit.user.email,
      name: hit.user.name,
      isAdmin: Boolean(hit.user.isAdmin),
      themePreference: hit.user.themePreference ?? {
        mode: 'system',
        lightTheme: 'nomkin-meadow',
        darkTheme: 'nomkin-arcade',
      },
    },
    householdId: membership?.householdId ?? null,
    householdRole: membership?.role ?? null,
    isManagedProfile: Boolean(membership?.isManagedProfile),
    sessionToken: rawToken,
  }
}

export type PendingHouseholdLink = {
  memberId: string
  householdId: string
  householdName: string
  displayName: string
  role: 'owner' | 'adult' | 'child'
  createdAt: Date
  opensHouseholdId: string
  opensHouseholdName: string
  inaccessibleHouseholdId: string | null
  inaccessibleHouseholdName: string | null
}

/**
 * Lists unaccepted pending-email household member slots matching a verified user's email,
 * excluding households the user already belongs to.
 */
export async function listPendingHouseholdLinksForUser(
  userId: string,
): Promise<PendingHouseholdLink[]> {
  const db = getDb()
  const [userRow] = await db
    .select({ email: users.email, emailVerified: users.emailVerified })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)

  if (!userRow || !userRow.emailVerified) return []
  const normalizedEmail = userRow.email.trim().toLowerCase()
  if (!normalizedEmail) return []

  const existingRows = await db
    .select({
      householdId: householdMembers.householdId,
      householdName: households.name,
      createdAt: householdMembers.createdAt,
    })
    .from(householdMembers)
    .innerJoin(households, eq(householdMembers.householdId, households.id))
    .where(eq(householdMembers.userId, userId))
    .orderBy(asc(householdMembers.createdAt))
  const existingHouseholdIds = new Set(existingRows.map((r) => r.householdId))
  const oldestExisting = existingRows[0] ?? null

  const rows = await db
    .select({
      memberId: householdMembers.id,
      householdId: householdMembers.householdId,
      householdName: households.name,
      displayName: householdMembers.displayName,
      role: householdMembers.role,
      createdAt: householdMembers.createdAt,
    })
    .from(householdMembers)
    .innerJoin(households, eq(householdMembers.householdId, households.id))
    .where(
      and(
        isNull(householdMembers.userId),
        isNull(householdMembers.archivedAt),
        eq(householdMembers.isManagedProfile, false),
        sql`lower(${householdMembers.pendingEmail}) = ${normalizedEmail}`,
      ),
    )
    .orderBy(asc(householdMembers.createdAt))

  return rows
    .filter((r) => !existingHouseholdIds.has(r.householdId))
    .map((r) => {
      if (!oldestExisting) {
        return {
          ...r,
          opensHouseholdId: r.householdId,
          opensHouseholdName: r.householdName,
          inaccessibleHouseholdId: null,
          inaccessibleHouseholdName: null,
        }
      }
      const pendingIsOlder = new Date(r.createdAt).getTime() < new Date(oldestExisting.createdAt).getTime()
      return {
        ...r,
        opensHouseholdId: pendingIsOlder ? r.householdId : oldestExisting.householdId,
        opensHouseholdName: pendingIsOlder ? r.householdName : oldestExisting.householdName,
        inaccessibleHouseholdId: pendingIsOlder ? oldestExisting.householdId : r.householdId,
        inaccessibleHouseholdName: pendingIsOlder ? oldestExisting.householdName : r.householdName,
      }
    })
}

/**
 * Auto-binds a pre-provisioned household_members row on register/login ONLY when the user has
 * no household yet and exactly one distinct household has a matching pendingEmail. Users who
 * already belong to a household (or match multiple pending households) must consent explicitly.
 */
export async function bindPendingHouseholdMembers(user: {
  id: string
  email: string
}): Promise<Array<typeof householdMembers.$inferSelect>> {
  const normalizedEmail = user.email.trim().toLowerCase()
  if (!normalizedEmail) return []

  const db = getDb()
  const existingRows = await db
    .select({ householdId: householdMembers.householdId })
    .from(householdMembers)
    .where(eq(householdMembers.userId, user.id))
  if (existingRows.length > 0) return []

  const pendingMatches = await db
    .select()
    .from(householdMembers)
    .where(
      and(
        isNull(householdMembers.userId),
        isNull(householdMembers.archivedAt),
        eq(householdMembers.isManagedProfile, false),
        sql`lower(${householdMembers.pendingEmail}) = ${normalizedEmail}`,
      ),
    )
    .orderBy(asc(householdMembers.createdAt))

  if (pendingMatches.length === 0) return []

  const distinctHouseholdIds = new Set(pendingMatches.map((m) => m.householdId))
  if (distinctHouseholdIds.size !== 1) return []

  const target = pendingMatches[0]!
  const [updated] = await db
    .update(householdMembers)
    .set({
      userId: user.id,
      pendingEmail: null,
      updatedAt: new Date(),
    })
    .where(and(eq(householdMembers.id, target.id), isNull(householdMembers.userId)))
    .returning()

  return updated ? [updated] : []
}

export async function getUserHouseholdContext(userId: string): Promise<{
  household: typeof households.$inferSelect | null
  members: Array<typeof householdMembers.$inferSelect>
  activeMemberId: string | null
}> {
  const db = getDb()
  const [membership] = await db
    .select()
    .from(householdMembers)
    .where(eq(householdMembers.userId, userId))
    .orderBy(asc(householdMembers.createdAt))
    .limit(1)

  if (!membership) {
    return { household: null, members: [], activeMemberId: null }
  }

  const [household] = await db
    .select()
    .from(households)
    .where(eq(households.id, membership.householdId))
    .limit(1)

  if (!household) {
    return { household: null, members: [], activeMemberId: null }
  }

  const members = await db
    .select()
    .from(householdMembers)
    .where(eq(householdMembers.householdId, household.id))
    .orderBy(asc(householdMembers.createdAt))

  const ownMember = members.find((m) => m.userId === userId) ?? members[0] ?? null

  return {
    household,
    members,
    activeMemberId: ownMember?.id ?? null,
  }
}

export function requireUser(locals: App.Locals): NonNullable<App.Locals['user']> {
  if (!locals.user) {
    throw new ApiError(401, 'Authentication required', { code: 'UNAUTHORIZED' })
  }
  return locals.user
}

export function requireSiteAdmin(locals: App.Locals): NonNullable<App.Locals['user']> {
  const user = requireUser(locals)
  if (!user.isAdmin) {
    throw new ApiError(403, 'Site admin privileges required', { code: 'FORBIDDEN' })
  }
  return user
}

export const requireAdmin = requireSiteAdmin

export async function requireHousehold(locals: App.Locals): Promise<{
  user: NonNullable<App.Locals['user']>
  householdId: string
}> {
  const user = requireUser(locals)
  if (locals.householdId) {
    return { user, householdId: locals.householdId }
  }

  const db = getDb()
  const [membership] = await db
    .select({
      householdId: householdMembers.householdId,
      role: householdMembers.role,
      isManagedProfile: householdMembers.isManagedProfile,
    })
    .from(householdMembers)
    .where(eq(householdMembers.userId, user.id))
    .orderBy(asc(householdMembers.createdAt))
    .limit(1)

  if (!membership?.householdId) {
    throw new ApiError(400, 'No household associated with this account yet', { code: 'NO_HOUSEHOLD' })
  }

  locals.householdId = membership.householdId
  locals.householdRole = membership.role
  locals.isManagedProfile = Boolean(membership.isManagedProfile)
  return { user, householdId: membership.householdId }
}

export async function requireHouseholdAdmin(
  locals: App.Locals,
  deps?: {
    getMemberRole?: (
      householdId: string,
      userId: string,
    ) => Promise<{ role: 'owner' | 'adult' | 'child'; isManagedProfile: boolean } | null>
  },
): Promise<{
  user: NonNullable<App.Locals['user']>
  householdId: string
  role: 'owner' | 'adult'
}> {
  const { user, householdId } = await requireHousehold(locals)
  let role = locals.householdRole ?? null
  let isManagedProfile = Boolean(locals.isManagedProfile)

  if (!role) {
    const member = deps?.getMemberRole
      ? await deps.getMemberRole(householdId, user.id)
      : (
          await getDb()
            .select({
              role: householdMembers.role,
              isManagedProfile: householdMembers.isManagedProfile,
            })
            .from(householdMembers)
            .where(
              and(
                eq(householdMembers.householdId, householdId),
                eq(householdMembers.userId, user.id),
              ),
            )
            .limit(1)
        )[0] ?? null

    if (member) {
      role = member.role
      isManagedProfile = Boolean(member.isManagedProfile)
      locals.householdRole = role
      locals.isManagedProfile = isManagedProfile
    }
  }

  if (isManagedProfile || (role !== 'owner' && role !== 'adult')) {
    throw new ApiError(403, 'Household adult or owner privileges required', { code: 'FORBIDDEN' })
  }

  return { user, householdId, role }
}
