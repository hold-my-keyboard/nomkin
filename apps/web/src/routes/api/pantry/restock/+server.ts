import type { RequestHandler } from './$types'
import { localStores, pantryItems, products, shoppingListItems, shoppingLists } from '@meal-plan/db'
import {
  inferPantryLocationFromAisle,
  normalizeCanonicalIngredientKey,
  resolveInferredPantryLocation,
} from '@meal-plan/domain'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { assertPantryEnabled, shouldClearRestockExpiry } from '$lib/server/pantry'

const RestockFromGroceryListSchema = z.object({
  listId: z.string().uuid('Valid shopping list ID is required'),
  clearChecked: z.boolean().default(false),
})

function formatRestockQtyText(quantity: number, unit: string | null | undefined): string {
  const q = Math.round(Math.max(0.25, quantity) * 100) / 100
  const cleanUnit = unit?.trim()
  if (!cleanUnit || cleanUnit.toLowerCase() === 'each' || cleanUnit.toLowerCase() === 'item') {
    return String(q)
  }
  return `${q} ${cleanUnit}`
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const db = getDb()
    const locations = await assertPantryEnabled(db, householdId)

    const body = await parseJsonBody(request, RestockFromGroceryListSchema)

    const [list] = await db
      .select({ id: shoppingLists.id, title: shoppingLists.title })
      .from(shoppingLists)
      .where(and(eq(shoppingLists.id, body.listId), eq(shoppingLists.householdId, householdId)))
      .limit(1)

    if (!list) {
      throw new ApiError(404, 'Shopping list not found')
    }

    const [checkedItems, existingPantry] = await Promise.all([
      db
        .select()
        .from(shoppingListItems)
        .where(and(eq(shoppingListItems.listId, list.id), eq(shoppingListItems.checked, true))),
      db.select().from(pantryItems).where(eq(pantryItems.householdId, householdId)),
    ])

    if (checkedItems.length === 0) {
      return apiOk({
        restockedCount: 0,
        createdCount: 0,
        updatedCount: 0,
        clearedCount: 0,
      })
    }

    const candidateProductIds = [
      ...new Set(checkedItems.map((i) => i.productId).filter((id): id is string => Boolean(id))),
    ]
    const candidateStoreIds = [
      ...new Set(checkedItems.map((i) => i.assignedStoreId).filter((id): id is string => Boolean(id))),
    ]

    const [validProductRows, validStoreRows] = await Promise.all([
      candidateProductIds.length > 0
        ? db
            .select({ id: products.id })
            .from(products)
            .where(
              and(
                inArray(products.id, candidateProductIds),
                eq(products.status, 'active'),
                or(isNull(products.householdId), eq(products.householdId, householdId)),
              ),
            )
        : Promise.resolve([]),
      candidateStoreIds.length > 0
        ? db
            .select({ id: localStores.id })
            .from(localStores)
            .where(
              and(
                inArray(localStores.id, candidateStoreIds),
                eq(localStores.householdId, householdId),
              ),
            )
        : Promise.resolve([]),
    ])

    const validProductIds = new Set(validProductRows.map((p) => p.id))
    const validStoreIds = new Set(validStoreRows.map((s) => s.id))

    const byProductId = new Map<string, typeof pantryItems.$inferSelect>()
    const byCanonicalKey = new Map<string, typeof pantryItems.$inferSelect>()
    for (const p of existingPantry) {
      if (p.productId && !byProductId.has(p.productId)) byProductId.set(p.productId, p)
      const k =
        p.canonicalKey?.trim().toLowerCase() ||
        normalizeCanonicalIngredientKey(p.name) ||
        p.name.trim().toLowerCase()
      if (k && !byCanonicalKey.has(k)) byCanonicalKey.set(k, p)
    }

    let createdCount = 0
    let updatedCount = 0
    const now = new Date()

    for (const item of checkedItems) {
      const validProductId =
        item.productId && validProductIds.has(item.productId) ? item.productId : null
      const validStoreId =
        item.assignedStoreId && validStoreIds.has(item.assignedStoreId) ? item.assignedStoreId : null

      const canonicalKey =
        item.canonicalKey?.trim().toLowerCase() ||
        normalizeCanonicalIngredientKey(item.name) ||
        item.name.trim().toLowerCase()

      const existing =
        (validProductId ? byProductId.get(validProductId) : undefined) ??
        (canonicalKey ? byCanonicalKey.get(canonicalKey) : undefined)

      if (existing) {
        const [updated] = await db
          .update(pantryItems)
          .set({
            percentRemaining: 100,
            quantityText: formatRestockQtyText(item.quantity, item.unit),
            productId: validProductId ?? existing.productId ?? null,
            preferredStoreId: existing.preferredStoreId ?? validStoreId ?? null,
            ...(shouldClearRestockExpiry(existing, now) ? { expiresAt: null } : {}),
            updatedAt: now,
          })
          .where(and(eq(pantryItems.id, existing.id), eq(pantryItems.householdId, householdId)))
          .returning()
        if (updated) {
          if (existing.productId && updated.productId !== existing.productId) {
            byProductId.delete(existing.productId)
          }
          if (updated.productId) byProductId.set(updated.productId, updated)
          if (canonicalKey) byCanonicalKey.set(canonicalKey, updated)
        }
        updatedCount++
      } else {
        const [created] = await db
          .insert(pantryItems)
          .values({
            householdId,
            productId: validProductId,
            canonicalKey,
            name: item.name,
            location: resolveInferredPantryLocation(
              inferPantryLocationFromAisle(item.aisle, item.name),
              locations,
            ),
            stockRole: 'staple',
            quantityText: formatRestockQtyText(item.quantity, item.unit),
            percentRemaining: 100,
            expiresAt: null,
            autoRestock: false,
            preferredStoreId: validStoreId,
            updatedAt: now,
          })
          .returning()
        if (created) {
          if (created.productId) byProductId.set(created.productId, created)
          if (canonicalKey) byCanonicalKey.set(canonicalKey, created)
        }
        createdCount++
      }
    }

    let clearedCount = 0
    if (body.clearChecked) {
      const checkedIds = checkedItems.map((i) => i.id)
      const deleted = await db
        .delete(shoppingListItems)
        .where(and(eq(shoppingListItems.listId, list.id), inArray(shoppingListItems.id, checkedIds)))
        .returning({ id: shoppingListItems.id })
      clearedCount = deleted.length
    }

    return apiOk({
      restockedCount: createdCount + updatedCount,
      createdCount,
      updatedCount,
      clearedCount,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/pantry/restock')
  }
}
