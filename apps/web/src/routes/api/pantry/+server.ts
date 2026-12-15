import type { RequestHandler } from './$types'
import { pantryItems } from '@meal-plan/db'
import { and, asc, eq, lte, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const CreatePantryItemSchema = z.object({
  productId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1, 'Item name is required').max(200),
  location: z.enum(['fridge', 'freezer', 'pantry', 'counter']).default('pantry'),
  stockRole: z.enum(['anchor', 'flavor_multiplier', 'smart_snack', 'staple']).default('staple'),
  quantityText: z.string().trim().min(1).max(80).default('1'),
  percentRemaining: z.number().int().min(0).max(100).default(100),
  expiresAt: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).nullable().optional(),
  autoRestock: z.boolean().default(false),
  preferredStoreId: z.string().uuid().nullable().optional(),
})

function parseDateOrNull(val: string | null | undefined): Date | null {
  if (!val) return null
  const dt = new Date(val)
  return Number.isNaN(dt.getTime()) ? null : dt
}

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const db = getDb()

    const location = url.searchParams.get('location')?.trim()
    const stockRole = url.searchParams.get('stockRole')?.trim()
    const expiringDaysRaw = url.searchParams.get('expiringDays')

    const conditions: SQL[] = [eq(pantryItems.householdId, householdId)]
    if (location && ['fridge', 'freezer', 'pantry', 'counter'].includes(location)) {
      conditions.push(eq(pantryItems.location, location as typeof pantryItems.$inferSelect.location))
    }
    if (stockRole && ['anchor', 'flavor_multiplier', 'smart_snack', 'staple'].includes(stockRole)) {
      conditions.push(eq(pantryItems.stockRole, stockRole as typeof pantryItems.$inferSelect.stockRole))
    }
    if (expiringDaysRaw) {
      const days = Number(expiringDaysRaw)
      if (Number.isFinite(days) && days > 0) {
        const cutoff = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
        conditions.push(lte(pantryItems.expiresAt, cutoff))
      }
    }

    const items = await db
      .select()
      .from(pantryItems)
      .where(and(...conditions))
      .orderBy(asc(pantryItems.expiresAt), asc(pantryItems.name))

    const soonCutoff = Date.now() + 5 * 24 * 60 * 60 * 1000
    const expiringSoon = items.filter(
      (i) => i.expiresAt && i.expiresAt.getTime() <= soonCutoff,
    )
    const lowStock = items.filter((i) => i.percentRemaining <= 25)

    return apiOk({
      items,
      expiringSoonCount: expiringSoon.length,
      lowStockCount: lowStock.length,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/pantry')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreatePantryItemSchema)

    const [created] = await getDb()
      .insert(pantryItems)
      .values({
        householdId,
        productId: body.productId ?? null,
        name: body.name,
        location: body.location,
        stockRole: body.stockRole,
        quantityText: body.quantityText,
        percentRemaining: body.percentRemaining,
        expiresAt: parseDateOrNull(body.expiresAt),
        autoRestock: body.autoRestock,
        preferredStoreId: body.preferredStoreId ?? null,
        updatedAt: new Date(),
      })
      .returning()

    return apiOk({ item: created }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/pantry')
  }
}
