import type { RequestHandler } from './$types'
import { localStores } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { normalizeSafeHttpUrl } from '$lib/client/store-links'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdateStoreSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  chainSlug: z.string().trim().min(1).max(64).optional(),
  storeRole: z
    .enum(['primary', 'bulk', 'deals', 'farmers_market', 'specialty', 'delivery'])
    .optional(),
  approved: z.boolean().optional(),
  address: z.string().trim().max(300).nullable().optional(),
  zipCode: z.string().trim().max(20).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  distanceMiles: z.number().min(0).max(500).nullable().optional(),
  websiteUrl: z.string().trim().max(500).nullable().optional(),
  supportsPickup: z.boolean().optional(),
  supportsDelivery: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid store ID')
    const body = await parseJsonBody(request, UpdateStoreSchema)

    const updates: Partial<typeof localStores.$inferInsert> = {
      updatedAt: new Date(),
    }
    if (body.name !== undefined) updates.name = body.name
    if (body.chainSlug !== undefined) updates.chainSlug = body.chainSlug.toLowerCase()
    if (body.storeRole !== undefined) updates.storeRole = body.storeRole
    if (body.approved !== undefined) updates.approved = body.approved
    if (body.address !== undefined) updates.address = body.address
    if (body.zipCode !== undefined) updates.zipCode = body.zipCode
    if (body.latitude !== undefined) updates.latitude = body.latitude
    if (body.longitude !== undefined) updates.longitude = body.longitude
    if (body.distanceMiles !== undefined) updates.distanceMiles = body.distanceMiles
    if (body.websiteUrl !== undefined) {
      if (body.websiteUrl && body.websiteUrl.trim()) {
        const safeUrl = normalizeSafeHttpUrl(body.websiteUrl)
        if (!safeUrl) {
          throw new ApiError(400, 'Website URL must be a valid http(s) link')
        }
        updates.websiteUrl = safeUrl
      } else {
        updates.websiteUrl = null
      }
    }
    if (body.supportsPickup !== undefined) updates.supportsPickup = body.supportsPickup
    if (body.supportsDelivery !== undefined) updates.supportsDelivery = body.supportsDelivery
    if (body.metadata !== undefined) updates.metadata = body.metadata

    const [updated] = await getDb()
      .update(localStores)
      .set(updates)
      .where(and(eq(localStores.id, params.id), eq(localStores.householdId, householdId)))
      .returning()

    if (!updated) throw new ApiError(404, 'Store not found')
    return apiOk({ store: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/stores/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid store ID')

    const deleted = await getDb()
      .delete(localStores)
      .where(and(eq(localStores.id, params.id), eq(localStores.householdId, householdId)))
      .returning({ id: localStores.id })

    if (deleted.length === 0) throw new ApiError(404, 'Store not found')
    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/stores/[id]')
  }
}
