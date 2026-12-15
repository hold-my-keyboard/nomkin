import type { RequestHandler } from './$types'
import { localStores, shoppingListItems, shoppingLists } from '@meal-plan/db'
import { classifyGroceryAisle, normalizeCanonicalIngredientKey } from '@meal-plan/domain'
import { asc, desc, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const SeedItemSchema = z.object({
  productId: z.string().uuid().nullable().optional(),
  assignedStoreId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(200),
  quantity: z.number().positive().max(1000).default(1),
  unit: z.string().trim().max(40).default('each'),
  aisle: z.string().trim().max(100).nullable().optional(),
  estimatedPriceCents: z.number().int().min(0).nullable().optional(),
  storeItemUrl: z.string().url().nullable().optional(),
  storeSku: z.string().trim().max(120).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
})

const CreateShoppingListSchema = z.object({
  title: z.string().trim().min(1, 'Shopping list title is required').max(160),
  status: z.enum(['draft', 'active', 'completed']).default('active'),
  weekStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  items: z.array(SeedItemSchema).optional(),
})

export const GET: RequestHandler = async ({ locals }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const db = getDb()

    const [lists, stores] = await Promise.all([
      db
        .select()
        .from(shoppingLists)
        .where(eq(shoppingLists.householdId, householdId))
        .orderBy(desc(shoppingLists.createdAt)),
      db.select().from(localStores).where(eq(localStores.householdId, householdId)),
    ])

    const storeMap = new Map(stores.map((s) => [s.id, s]))
    const listIds = lists.map((l) => l.id)
    const allItems =
      listIds.length > 0
        ? await db
            .select()
            .from(shoppingListItems)
            .where(inArray(shoppingListItems.listId, listIds))
            .orderBy(asc(shoppingListItems.aisle), asc(shoppingListItems.name))
        : []

    const byList = new Map<
      string,
      Array<
        typeof shoppingListItems.$inferSelect & {
          assignedStore: typeof localStores.$inferSelect | null
          assignedStoreName: string | null
          chainSlug: string | null
          assignedChainSlug: string | null
        }
      >
    >()
    for (const item of allItems) {
      const assignedStore = item.assignedStoreId ? (storeMap.get(item.assignedStoreId) ?? null) : null
      const arr = byList.get(item.listId) ?? []
      arr.push({
        ...item,
        assignedStore,
        assignedStoreName: assignedStore?.name ?? null,
        chainSlug: assignedStore?.chainSlug ?? null,
        assignedChainSlug: assignedStore?.chainSlug ?? null,
      })
      byList.set(item.listId, arr)
    }

    const enriched = lists.map((list) => {
      const items = byList.get(list.id) ?? []
      const estimatedTotalCents = items.reduce(
        (sum, i) => sum + Math.round((i.estimatedPriceCents ?? 0) * i.quantity),
        0,
      )
      return {
        ...list,
        items,
        itemCount: items.length,
        checkedCount: items.filter((i) => i.checked).length,
        estimatedTotalCents,
      }
    })

    return apiOk({ lists: enriched })
  } catch (err) {
    return handleApiError(err, 'GET /api/shopping-lists')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateShoppingListSchema)
    const db = getDb()

    const [created] = await db
      .insert(shoppingLists)
      .values({
        householdId,
        title: body.title,
        status: body.status,
        weekStartDate: body.weekStartDate ?? null,
      })
      .returning()

    let insertedItems: Array<typeof shoppingListItems.$inferSelect> = []
    if (created && body.items?.length) {
      insertedItems = await db
        .insert(shoppingListItems)
        .values(
          body.items.map((item) => ({
            listId: created.id,
            productId: item.productId ?? null,
            assignedStoreId: item.assignedStoreId ?? null,
            canonicalKey:
              normalizeCanonicalIngredientKey(item.name) || item.name.trim().toLowerCase(),
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            aisle: item.aisle?.trim() || classifyGroceryAisle(item.name),
            estimatedPriceCents: item.estimatedPriceCents ?? null,
            storeItemUrl: item.storeItemUrl ?? null,
            storeSku: item.storeSku ?? null,
            checked: false,
            notes: item.notes ?? null,
          })),
        )
        .returning()
    }

    return apiOk(
      {
        list: {
          ...created!,
          items: insertedItems,
        },
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/shopping-lists')
  }
}
