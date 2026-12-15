import { MEILI_KEY, MEILI_URL, WEB_URL } from './config'
import {
  and,
  eq,
  getTestDb,
  householdMembers,
  households,
  inArray,
  like,
  not,
  products,
  recipes,
  sql,
  users,
} from './db'

export interface E2EAccount {
  userId: string
  email: string
  password: string
  name: string
  householdId: string
  memberId: string
  isAdmin: boolean
  cookieValue: string
  cookieHeader: string
  autoJoinedHousehold?: boolean
}

const trackedUserIds = new Set<string>()
const trackedHouseholdIds = new Set<string>()

function extractSessionCookie(res: Response): { value: string; header: string } {
  const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie
  const cookies = typeof getSetCookie === 'function'
    ? getSetCookie.call(res.headers)
    : [res.headers.get('set-cookie') ?? '']

  for (const raw of cookies) {
    const match = raw.match(/mp_session=([^;]+)/)
    if (match?.[1]) {
      return {
        value: match[1],
        header: `mp_session=${match[1]}`,
      }
    }
  }
  throw new Error('Registration/login response did not set mp_session cookie')
}

export async function apiFetch(
  path: string,
  options?: {
    cookieHeader?: string
    method?: string
    body?: unknown
    headers?: Record<string, string>
  },
): Promise<{ status: number; ok: boolean; json: Record<string, unknown>; text: string; res: Response }> {
  const method = (options?.method ?? 'GET').toUpperCase()
  const headers: Record<string, string> = { ...(options?.headers ?? {}) }
  if (options?.cookieHeader) headers.cookie = options.cookieHeader

  // SvelteKit production builds enforce CSRF origin checks on mutating methods
  // (including bodyless POST/DELETE where content-type is absent).
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    const hasOrigin = Object.keys(headers).some((k) => k.toLowerCase() === 'origin')
    if (!hasOrigin) {
      headers.origin = new URL(WEB_URL).origin
    }
  }

  let body: BodyInit | undefined
  if (options?.body !== undefined) {
    if (options.body instanceof FormData || typeof options.body === 'string') {
      body = options.body
    } else {
      headers['content-type'] = headers['content-type'] ?? 'application/json'
      body = JSON.stringify(options.body)
    }
  }

  const res = await fetch(`${WEB_URL}${path}`, {
    method,
    headers,
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  })

  const text = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    json = {}
  }

  return { status: res.status, ok: res.ok, json, text, res }
}

export async function registerE2EUser(params?: {
  prefix?: string
  isAdmin?: boolean
  name?: string
  householdName?: string
  email?: string
  password?: string
}): Promise<E2EAccount> {
  const runId = crypto.randomUUID().slice(0, 8)
  const prefix = params?.prefix ?? (params?.isAdmin ? 'e2e-admin' : 'e2e-user')
  const email = params?.email ?? `${prefix}-${runId}@e2e.mealplan.local`
  const password = params?.password ?? 'E2eTestPass!123'
  const name = params?.name ?? (params?.isAdmin ? `E2E Admin ${runId}` : `E2E User ${runId}`)
  const householdName = params?.householdName ?? `E2E Household ${runId}`

  const res = await fetch(`${WEB_URL}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, name, householdName }),
    signal: AbortSignal.timeout(10_000),
  })

  if (!res.ok) {
    const errText = await res.text()
    throw new Error(`POST /api/auth/register failed (${res.status}): ${errText}`)
  }

  const cookie = extractSessionCookie(res)
  const data = (await res.json()) as {
    user: { id: string; email: string; name: string; isAdmin: boolean }
    household: { id: string } | null
    members: Array<{ id: string }>
    activeMemberId: string | null
    autoJoinedHousehold?: boolean
  }

  const userId = data.user.id
  const householdId = data.household?.id ?? ''
  const memberId = data.activeMemberId ?? data.members[0]?.id ?? ''

  trackedUserIds.add(userId)
  if (householdId) trackedHouseholdIds.add(householdId)

  let finalIsAdmin = data.user.isAdmin
  if (params?.isAdmin && !finalIsAdmin) {
    const { db } = getTestDb()
    await db.update(users).set({ isAdmin: true }).where(eq(users.id, userId))

    const me = await apiFetch('/api/auth/me', { cookieHeader: cookie.header })
    finalIsAdmin = Boolean((me.json.user as { isAdmin?: boolean } | undefined)?.isAdmin)
    if (!finalIsAdmin) {
      throw new Error(`Failed to promote E2E admin user ${email}`)
    }
  }

  return {
    userId,
    email,
    password,
    name,
    householdId,
    memberId,
    isAdmin: finalIsAdmin,
    cookieValue: cookie.value,
    cookieHeader: cookie.header,
    autoJoinedHousehold: data.autoJoinedHousehold,
  }
}

export async function createE2EAdmin(label?: string): Promise<E2EAccount> {
  return registerE2EUser({
    prefix: 'e2e-admin',
    isAdmin: true,
    name: label ?? 'E2E Admin',
  })
}

export async function createE2EUser(label?: string): Promise<E2EAccount> {
  return registerE2EUser({
    prefix: 'e2e-user',
    isAdmin: false,
    name: label ?? 'E2E Member',
  })
}

export async function seedChildMember(
  adminCookieHeader: string,
  displayName = 'E2E Kid',
  birthYear = new Date().getFullYear() - 8,
): Promise<{ id: string; displayName: string }> {
  const res = await apiFetch('/api/household/members', {
    cookieHeader: adminCookieHeader,
    method: 'POST',
    body: {
      displayName,
      role: 'child',
      isManagedProfile: true,
      birthYear,
      goalKind: 'child_growth',
    },
  })
  if (!res.ok) {
    throw new Error(`Failed to seed child member (${res.status}): ${res.text}`)
  }
  const member = res.json.member as { id: string; displayName: string }
  return member
}

export async function createBoundChildAccount(
  targetHouseholdId: string,
  displayName = 'E2E Child Account',
): Promise<E2EAccount> {
  const runId = crypto.randomUUID().slice(0, 8)
  const email = `e2e-kid-${runId}@e2e.mealplan.local`
  const acc = await registerE2EUser({
    email,
    name: displayName,
    isAdmin: false,
  })
  const { db, sql: pg } = getTestDb()
  const oldHouseholdId = acc.householdId

  await pg.begin(async (tx) => {
    if (oldHouseholdId) {
      await tx`DELETE FROM households WHERE id = ${oldHouseholdId}::uuid AND name LIKE 'E2E %' AND name <> 'Mann'`
    }
    const inserted = await tx`
      INSERT INTO household_members (
        household_id, user_id, display_name, role, is_managed_profile, goal_kind
      ) VALUES (
        ${targetHouseholdId}::uuid, ${acc.userId}::uuid, ${displayName}, 'child', true, 'child_growth'
      )
      RETURNING id
    `
    acc.memberId = String(inserted[0]?.id ?? '')
  })
  trackedHouseholdIds.delete(oldHouseholdId)
  acc.householdId = targetHouseholdId
  void db
  return acc
}

async function purgeMeilisearchIds(indexName: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  try {
    await fetch(`${MEILI_URL}/indexes/${indexName}/documents/delete-batch`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${MEILI_KEY}`,
      },
      body: JSON.stringify(ids),
      signal: AbortSignal.timeout(2000),
    })
  } catch {
    // Meilisearch cleanup is best-effort
  }
}

/**
 * Deletes tracked + orphaned `e2e-*` users and households in FK-safe order
 * (`households` BEFORE `users` because `household_members.user_id` is ON DELETE SET NULL).
 * Never touches `ryantoddmann@gmail.com` or `Mann`.
 */
export async function cleanupE2EAccounts(accounts?: Array<E2EAccount | undefined>): Promise<void> {
  const { db, sql: pg } = getTestDb()

  const userIdsToDelete = new Set<string>(trackedUserIds)
  const householdIdsToDelete = new Set<string>(trackedHouseholdIds)

  for (const acc of accounts ?? []) {
    if (!acc) continue
    if (acc.userId) userIdsToDelete.add(acc.userId)
    if (acc.householdId) householdIdsToDelete.add(acc.householdId)
  }

  // Sweep any orphaned E2E users (`e2e-%@e2e.mealplan.local`) & their E2E households
  const orphanUsers = await db
    .select({ id: users.id })
    .from(users)
    .where(like(users.email, 'e2e-%@e2e.mealplan.local'))

  for (const u of orphanUsers) userIdsToDelete.add(u.id)

  if (userIdsToDelete.size > 0) {
    const uIds = [...userIdsToDelete]
    const linkedMembers = await db
      .select({ householdId: householdMembers.householdId })
      .from(householdMembers)
      .innerJoin(households, eq(householdMembers.householdId, households.id))
      .where(
        and(
          inArray(householdMembers.userId, uIds),
          like(households.name, 'E2E %'),
          not(eq(households.name, 'Mann')),
        ),
      )
    for (const m of linkedMembers) {
      if (m.householdId) householdIdsToDelete.add(m.householdId)
    }
  }

  const orphanHouseholds = await db
    .select({ id: households.id })
    .from(households)
    .where(and(like(households.name, 'E2E %'), not(eq(households.name, 'Mann'))))
  for (const h of orphanHouseholds) householdIdsToDelete.add(h.id)

  const candidateHIds = [...householdIdsToDelete]
  let hIds: string[] = []
  if (candidateHIds.length > 0) {
    const safeHouseholds = await db
      .select({ id: households.id })
      .from(households)
      .where(
        and(
          inArray(households.id, candidateHIds),
          like(households.name, 'E2E %'),
          not(eq(households.name, 'Mann')),
        ),
      )
    hIds = safeHouseholds.map((h) => h.id)
  }

  if (hIds.length > 0) {
    const prodRows = await db
      .select({ id: products.id })
      .from(products)
      .where(inArray(products.householdId, hIds))
    const recipeRows = await db
      .select({ id: recipes.id })
      .from(recipes)
      .where(inArray(recipes.householdId, hIds))

    await purgeMeilisearchIds('products', prodRows.map((r) => r.id))
    await purgeMeilisearchIds('recipes', recipeRows.map((r) => r.id))
  }

  await pg.begin(async (tx) => {
    if (hIds.length > 0) {
      await tx`DELETE FROM households WHERE id = ANY(${hIds}::uuid[]) AND name LIKE 'E2E %' AND name <> 'Mann'`
    }
    const uIds = [...userIdsToDelete]
    if (uIds.length > 0) {
      await tx`DELETE FROM users WHERE id = ANY(${uIds}::uuid[]) AND email LIKE 'e2e-%@e2e.mealplan.local'`
    }
    // Safety net for any leftover e2e emails
    await tx`DELETE FROM users WHERE email LIKE 'e2e-%@e2e.mealplan.local'`
  })

  for (const id of userIdsToDelete) trackedUserIds.delete(id)
  for (const id of householdIdsToDelete) trackedHouseholdIds.delete(id)
}

export async function sweepOrphanedE2ERows(): Promise<void> {
  await cleanupE2EAccounts()
}

export async function getBaselineCounts(): Promise<{
  users: number
  households: number
  householdMembers: number
  aiProviders: number
  agentConfigs: number
}> {
  const { sql: pg } = getTestDb()
  const [u] = await pg`SELECT count(*)::int AS c FROM users`
  const [h] = await pg`SELECT count(*)::int AS c FROM households`
  const [hm] = await pg`SELECT count(*)::int AS c FROM household_members`
  const [ap] = await pg`SELECT count(*)::int AS c FROM ai_providers`
  const [ac] = await pg`SELECT count(*)::int AS c FROM agent_configs`
  return {
    users: u?.c ?? 0,
    households: h?.c ?? 0,
    householdMembers: hm?.c ?? 0,
    aiProviders: ap?.c ?? 0,
    agentConfigs: ac?.c ?? 0,
  }
}

export { sql }
