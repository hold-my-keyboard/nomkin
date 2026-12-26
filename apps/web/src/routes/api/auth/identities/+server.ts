import type { RequestHandler } from './$types'
import { userIdentities, users } from '@meal-plan/db'
import { asc, eq } from 'drizzle-orm'
import { requireUser } from '$lib/server/auth'
import {
  canUnlinkIdentity,
  listPublicAuthProviders,
  loadAuthProviderConfigs,
} from '$lib/server/auth-providers'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError } from '$lib/server/http'

export const GET: RequestHandler = async ({ locals }) => {
  try {
    const sessionUser = requireUser(locals)
    const db = getDb()

    const [userRow] = await db
      .select({ id: users.id, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, sessionUser.id))
      .limit(1)

    if (!userRow) {
      throw new ApiError(404, 'User account not found', { code: 'SSO_USER_NOT_FOUND' })
    }

    const rows = await db
      .select({
        id: userIdentities.id,
        providerId: userIdentities.providerId,
        email: userIdentities.email,
        createdAt: userIdentities.createdAt,
        lastLoginAt: userIdentities.lastLoginAt,
      })
      .from(userIdentities)
      .where(eq(userIdentities.userId, sessionUser.id))
      .orderBy(asc(userIdentities.createdAt))

    const configs = loadAuthProviderConfigs()
    const byId = new Map(configs.map((cfg) => [cfg.id, cfg]))
    const enabledProviderIds = new Set(byId.keys())
    const hasPassword = Boolean(userRow.passwordHash)

    const identities = rows.map((row) => {
      const cfg = byId.get(row.providerId)
      return {
        id: row.id,
        providerId: row.providerId,
        providerName: cfg?.name ?? row.providerId,
        providerEnabled: Boolean(cfg),
        email: row.email,
        createdAt: row.createdAt.toISOString(),
        lastLoginAt: row.lastLoginAt.toISOString(),
        canUnlink: canUnlinkIdentity({
          hasPassword,
          identities: rows,
          targetIdentityId: row.id,
          enabledProviderIds,
        }),
      }
    })

    return apiOk(
      {
        hasPassword,
        providers: listPublicAuthProviders(),
        identities,
      },
      200,
      { 'Cache-Control': 'no-store' },
    )
  } catch (err) {
    return handleApiError(err, 'GET /api/auth/identities', { 'Cache-Control': 'no-store' })
  }
}
