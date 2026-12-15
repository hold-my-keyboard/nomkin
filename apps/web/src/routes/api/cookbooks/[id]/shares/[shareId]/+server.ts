import type { RequestHandler } from './$types'
import { cookbookShares } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { assertCookbookMutable } from '$lib/server/cookbooks'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdateShareSchema = z.object({
  label: z.string().trim().max(120).nullable().optional(),
  permission: z.enum(['read', 'fork', 'collaborate']).optional(),
  allowFork: z.boolean().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
  revoked: z.boolean().optional(),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    if (!isUuid(params.shareId)) throw new ApiError(400, 'Invalid share ID', { code: 'INVALID_ID' })
    const body = await parseJsonBody(request, UpdateShareSchema)
    const db = getDb()

    const { householdId } = await assertCookbookMutable(db, params.id, locals, { wikiOnly: false })

    const updates: Partial<typeof cookbookShares.$inferInsert> = {}
    if (body.label !== undefined) updates.label = body.label
    if (body.permission !== undefined) updates.permission = body.permission
    if (body.allowFork !== undefined) updates.allowFork = body.allowFork
    if (body.expiresAt !== undefined) {
      if (body.expiresAt === null) {
        updates.expiresAt = null
      } else {
        const dt = new Date(body.expiresAt)
        if (Number.isNaN(dt.getTime())) throw new ApiError(400, 'Invalid expiresAt timestamp')
        updates.expiresAt = dt
      }
    }
    if (body.revoked !== undefined) {
      updates.revokedAt = body.revoked ? new Date() : null
    }

    const [updated] = await db
      .update(cookbookShares)
      .set(updates)
      .where(
        and(
          eq(cookbookShares.id, params.shareId),
          eq(cookbookShares.sourceHouseholdId, householdId),
        ),
      )
      .returning()

    if (!updated) throw new ApiError(404, 'Share link not found', { code: 'NOT_FOUND' })
    return apiOk({ share: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/cookbooks/[id]/shares/[shareId]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    if (!isUuid(params.shareId)) throw new ApiError(400, 'Invalid share ID', { code: 'INVALID_ID' })
    const db = getDb()

    const { householdId } = await assertCookbookMutable(db, params.id, locals, { wikiOnly: false })

    const [revoked] = await db
      .update(cookbookShares)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(cookbookShares.id, params.shareId),
          eq(cookbookShares.sourceHouseholdId, householdId),
        ),
      )
      .returning()

    if (!revoked) throw new ApiError(404, 'Share link not found', { code: 'NOT_FOUND' })
    return apiOk({ revokedShareId: revoked.id, share: revoked })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/cookbooks/[id]/shares/[shareId]')
  }
}
