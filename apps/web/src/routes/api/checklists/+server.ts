import type { RequestHandler } from './$types'
import { checklistItems, checklists } from '@meal-plan/db'
import { computeChecklistProgress } from '@meal-plan/domain'
import { and, asc, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { resolveMemberForHousehold } from '$lib/server/food-logs'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const CreateChecklistSchema = z.object({
  memberId: z.string().uuid().optional().nullable(),
  title: z.string().trim().min(1).max(160),
  kind: z.enum(['daily', 'prep', 'packing', 'chore', 'custom']).default('daily'),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  items: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(200),
        notes: z.string().max(400).nullable().optional(),
        dueTime: z.string().max(40).nullable().optional(),
        xpValue: z.number().int().min(1).max(100).optional(),
      }),
    )
    .max(60)
    .optional()
    .default([]),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const member = await resolveMemberForHousehold(householdId, user.id, url.searchParams.get('memberId') ?? undefined)
    const db = getDb()

    const lists = await db
      .select()
      .from(checklists)
      .where(
        and(
          eq(checklists.householdId, householdId),
          isNull(checklists.archivedAt),
          or(isNull(checklists.memberId), eq(checklists.memberId, member.id)),
        ),
      )
      .orderBy(desc(checklists.updatedAt))

    const ids = lists.map((l) => l.id)
    const items =
      ids.length > 0
        ? await db
            .select()
            .from(checklistItems)
            .where(inArray(checklistItems.checklistId, ids))
            .orderBy(asc(checklistItems.sortOrder), asc(checklistItems.createdAt))
        : []

    const byList = new Map<string, Array<typeof checklistItems.$inferSelect>>()
    for (const it of items) {
      const arr = byList.get(it.checklistId) ?? []
      arr.push(it)
      byList.set(it.checklistId, arr)
    }

    const hydrated = lists.map((l) => {
      const listItems = byList.get(l.id) ?? []
      return {
        ...l,
        items: listItems,
        progress: computeChecklistProgress(listItems),
      }
    })

    return apiOk({ memberId: member.id, checklists: hydrated })
  } catch (err) {
    return handleApiError(err, 'GET /api/checklists')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateChecklistSchema)
    const member = body.memberId === null ? null : await resolveMemberForHousehold(householdId, user.id, body.memberId)
    const db = getDb()

    const result = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(checklists)
        .values({
          householdId,
          memberId: member ? member.id : null,
          title: body.title,
          kind: body.kind,
          targetDate: body.targetDate ?? null,
        })
        .returning()

      const insertedItems =
        body.items.length > 0 && created
          ? await tx
              .insert(checklistItems)
              .values(
                body.items.map((it, idx) => ({
                  checklistId: created.id,
                  title: it.title,
                  notes: it.notes ?? null,
                  dueTime: it.dueTime ?? null,
                  sortOrder: idx,
                  xpValue: it.xpValue ?? 10,
                })),
              )
              .returning()
          : []

      return {
        ...created!,
        items: insertedItems,
        progress: computeChecklistProgress(insertedItems),
      }
    })

    return apiOk({ checklist: result }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/checklists')
  }
}
