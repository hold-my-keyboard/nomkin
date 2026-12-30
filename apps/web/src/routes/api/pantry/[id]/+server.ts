import type { RequestHandler } from './$types'
import { localStores, pantryItems } from '@meal-plan/db'
import { normalizeCanonicalIngredientKey } from '@meal-plan/domain'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { assertActiveProduct } from '$lib/server/auth-guards'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'
import {
  assertPantryEnabled,
  assertValidPantryLocation,
  parsePantryExpiresAt,
} from '$lib/server/pantry'

const UpdatePantryItemSchema = z.object({
  productId: z.string().uuid().nullable().optional(),
  canonicalKey: z.string().trim().max(120).nullable().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  location: z.string().trim().min(1).max(48).optional(),
  stockRole: z.enum(['anchor', 'flavor_multiplier', 'smart_snack', 'staple']).optional(),
  quantityText: z.string().trim().min(1).max(80).optional(),
  percentRemaining: z.number().int().min(0).max(100).optional(),
  expiresAt: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).nullable().optional(),
  autoRestock: z.boolean().optional(),
  preferredStoreId: z.string().uuid().nullable().optional(),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid pantry item ID')
    const db = getDb()
    const locations = await assertPantryEnabled(db, householdId)

    const body = await parseJsonBody(request, UpdatePantryItemSchema)

    if (body.productId) {
      await assertActiveProduct(db, body.productId, householdId)
    }
    if (body.preferredStoreId) {
      const [store] = await db
        .select({ id: localStores.id })
        .from(localStores)
        .where(and(eq(localStores.id, body.preferredStoreId), eq(localStores.householdId, householdId)))
        .limit(1)
      if (!store) {
        throw new ApiError(404, 'Preferred store not found in your household', { code: 'INVALID_STORE' })
      }
    }

    const updates: Partial<typeof pantryItems.$inferInsert> = {
      updatedAt: new Date(),
    }
    if (body.productId !== undefined) updates.productId = body.productId
    if (body.name !== undefined) {
      updates.name = body.name
      if (body.canonicalKey === undefined) {
        updates.canonicalKey = normalizeCanonicalIngredientKey(body.name) || body.name.trim().toLowerCase()
      }
    }
    if (body.canonicalKey !== undefined) {
      updates.canonicalKey = body.canonicalKey?.trim().toLowerCase() || null
    }
    if (body.location !== undefined) {
      updates.location = assertValidPantryLocation(body.location, locations)
    }
    if (body.stockRole !== undefined) updates.stockRole = body.stockRole
    if (body.quantityText !== undefined) updates.quantityText = body.quantityText
    if (body.percentRemaining !== undefined) updates.percentRemaining = body.percentRemaining
    if (body.expiresAt !== undefined) {
      updates.expiresAt = parsePantryExpiresAt(body.expiresAt)
    }
    if (body.autoRestock !== undefined) updates.autoRestock = body.autoRestock
    if (body.preferredStoreId !== undefined) updates.preferredStoreId = body.preferredStoreId

    const [updated] = await db
      .update(pantryItems)
      .set(updates)
      .where(and(eq(pantryItems.id, params.id), eq(pantryItems.householdId, householdId)))
      .returning()

    if (!updated) throw new ApiError(404, 'Pantry item not found')
    return apiOk({ item: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/pantry/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid pantry item ID')
    const db = getDb()
    await assertPantryEnabled(db, householdId)

    const deleted = await db
      .delete(pantryItems)
      .where(and(eq(pantryItems.id, params.id), eq(pantryItems.householdId, householdId)))
      .returning({ id: pantryItems.id })

    if (deleted.length === 0) throw new ApiError(404, 'Pantry item not found')
    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/pantry/[id]')
  }
}
