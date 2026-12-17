import type { RequestHandler } from './$types'
import { checklistItems, checklists } from '@meal-plan/db'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const AddItemSchema = z.object({
  title: z.string().trim().min(1).max(200),
  notes: z.string().max(400).nullable().optional(),
  dueTime: z.string().max(40).nullable().optional(),
  xpValue: z.number().int().min(1).max(100).default(10),
})

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid checklist id')
    const body = await parseJsonBody(request, AddItemSchema)
    const db = getDb()

    const [list] = await db
      .select()
      .from(checklists)
      .where(and(eq(checklists.id, params.id), eq(checklists.householdId, householdId)))
      .limit(1)
    if (!list) throw new ApiError(404, 'Checklist not found')

    const [countRow] = await db
      .select({ maxSort: sql<number>`coalesce(max(${checklistItems.sortOrder}), -1)::int` })
      .from(checklistItems)
      .where(eq(checklistItems.checklistId, list.id))

    const [item] = await db
      .insert(checklistItems)
      .values({
        checklistId: list.id,
        title: body.title,
        notes: body.notes ?? null,
        dueTime: body.dueTime ?? null,
        sortOrder: Number(countRow?.maxSort ?? -1) + 1,
        xpValue: body.xpValue,
      })
      .returning()

    await db.update(checklists).set({ updatedAt: new Date() }).where(eq(checklists.id, list.id))
    return apiOk({ item }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/checklists/[id]/items')
  }
}
