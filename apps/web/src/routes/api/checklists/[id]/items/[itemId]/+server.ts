import type { RequestHandler } from './$types'
import { checklistItems, checklists } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { awardMemberXp, getTodayDateString, resolveHouseholdTimeZone } from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import { resolveMemberForHousehold } from '$lib/server/food-logs'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const PatchItemSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  notes: z.string().max(400).nullable().optional(),
  checked: z.boolean().optional(),
  memberId: z.string().uuid().optional(),
})

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    if (!isUuid(params.id) || !isUuid(params.itemId)) throw new ApiError(400, 'Invalid checklist or item id')
    const body = await parseJsonBody(request, PatchItemSchema)
    const db = getDb()

    const [list] = await db
      .select()
      .from(checklists)
      .where(and(eq(checklists.id, params.id), eq(checklists.householdId, householdId)))
      .limit(1)
    if (!list) throw new ApiError(404, 'Checklist not found')

    const member = await resolveMemberForHousehold(householdId, user.id, body.memberId)

    const [updated] = await db
      .update(checklistItems)
      .set({
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
        ...(body.checked !== undefined
          ? {
              checked: body.checked,
              checkedAt: body.checked ? new Date() : null,
              checkedByMemberId: body.checked ? member.id : null,
            }
          : {}),
      })
      .where(and(eq(checklistItems.id, params.itemId), eq(checklistItems.checklistId, list.id)))
      .returning()

    if (!updated) throw new ApiError(404, 'Checklist item not found')
    await db.update(checklists).set({ updatedAt: new Date() }).where(eq(checklists.id, list.id))

    let xpAwarded = 0
    if (body.checked === true) {
      try {
        const tz = await resolveHouseholdTimeZone(db, householdId)
        const today = getTodayDateString(tz)
        const xpRes = await awardMemberXp({
          db,
          householdId,
          memberId: member.id,
          eventKey: `checklist-item:${updated.id}:${today}`,
          category: 'checklist',
          xpDelta: updated.xpValue,
          coinsDelta: 3,
          label: `Completed task: ${updated.title}`,
          activityDate: today,
        })
        if (xpRes.awarded) xpAwarded = updated.xpValue
      } catch {
        // non-fatal
      }
    }

    return apiOk({ item: updated, xpAwarded })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/checklists/[id]/items/[itemId]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id) || !isUuid(params.itemId)) throw new ApiError(400, 'Invalid checklist or item id')
    const db = getDb()

    const [list] = await db
      .select({ id: checklists.id })
      .from(checklists)
      .where(and(eq(checklists.id, params.id), eq(checklists.householdId, householdId)))
      .limit(1)
    if (!list) throw new ApiError(404, 'Checklist not found')

    const [deleted] = await db
      .delete(checklistItems)
      .where(and(eq(checklistItems.id, params.itemId), eq(checklistItems.checklistId, list.id)))
      .returning({ id: checklistItems.id })

    if (!deleted) throw new ApiError(404, 'Checklist item not found')
    return apiOk({ deletedId: deleted.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/checklists/[id]/items/[itemId]')
  }
}
