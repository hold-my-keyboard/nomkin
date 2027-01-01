import type { RequestHandler } from './$types'
import { familyMessages, householdMembers } from '@meal-plan/db'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdateFamilyMessageSchema = z.object({
  read: z.boolean(),
})

function enrichFamilyMessage(
  row: typeof familyMessages.$inferSelect,
  ctx: {
    userId: string
    myMemberId: string | null
    memberNameById: Map<string, string>
  },
) {
  const fromMemberName = row.fromMemberId
    ? (ctx.memberNameById.get(row.fromMemberId) ?? (row.senderKind === 'pip' ? 'Pip' : null))
    : row.senderKind === 'pip'
      ? 'Pip'
      : null
  const toMemberName = row.toMemberId ? (ctx.memberNameById.get(row.toMemberId) ?? null) : null
  const isMine =
    row.fromUserId === ctx.userId ||
    (ctx.myMemberId !== null && row.fromMemberId === ctx.myMemberId && row.fromUserId === null)
  const isUnread = !isMine && !row.readAt

  return {
    ...row,
    fromMemberName,
    toMemberName,
    isMine,
    isUnread,
  }
}

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid family message ID')
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, UpdateFamilyMessageSchema)
    const db = getDb()

    const [existing] = await db
      .select()
      .from(familyMessages)
      .where(and(eq(familyMessages.id, params.id), eq(familyMessages.householdId, householdId)))
      .limit(1)

    if (!existing) throw new ApiError(404, 'Family message not found')

    const members = await db
      .select({
        id: householdMembers.id,
        userId: householdMembers.userId,
        displayName: householdMembers.displayName,
      })
      .from(householdMembers)
      .where(eq(householdMembers.householdId, householdId))
      .orderBy(asc(householdMembers.createdAt))

    const myMember = members.find((m) => m.userId === user.id) ?? null
    const myMemberId = myMember?.id ?? null
    const memberNameById = new Map(members.map((m) => [m.id, m.displayName]))

    const isBroadcast = existing.toMemberId === null
    const isRecipient = myMemberId !== null && existing.toMemberId === myMemberId
    const isSender =
      existing.fromUserId === user.id ||
      (myMemberId !== null && existing.fromMemberId === myMemberId && existing.fromUserId === null)

    if (!isBroadcast && !isRecipient) {
      if (isSender) {
        throw new ApiError(403, 'Only the recipient can update read status on a direct message', {
          code: 'FORBIDDEN',
        })
      }
      throw new ApiError(404, 'Family message not found')
    }

    const [updated] = await db
      .update(familyMessages)
      .set({
        readAt: body.read ? new Date() : null,
      })
      .where(and(eq(familyMessages.id, params.id), eq(familyMessages.householdId, householdId)))
      .returning()

    if (!updated) throw new ApiError(404, 'Family message not found')

    const message = enrichFamilyMessage(updated, {
      userId: user.id,
      myMemberId,
      memberNameById,
    })

    return apiOk({ message })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/family-messages/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid family message ID')
    const { user, householdId } = await requireHousehold(locals)
    const db = getDb()

    const [existing] = await db
      .select()
      .from(familyMessages)
      .where(and(eq(familyMessages.id, params.id), eq(familyMessages.householdId, householdId)))
      .limit(1)

    if (!existing) throw new ApiError(404, 'Family message not found')

    const [myMember] = await db
      .select({
        id: householdMembers.id,
        role: householdMembers.role,
      })
      .from(householdMembers)
      .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.userId, user.id)))
      .orderBy(asc(householdMembers.createdAt))
      .limit(1)

    const myMemberId = myMember?.id ?? null
    const isSender =
      existing.fromUserId === user.id ||
      (myMemberId !== null && existing.fromMemberId === myMemberId && existing.fromUserId === null)
    const isRecipient = myMemberId !== null && existing.toMemberId === myMemberId
    const isOwner = myMember?.role === 'owner' || locals.householdRole === 'owner'

    if (!isSender && !isRecipient && !isOwner) {
      if (existing.toMemberId !== null) {
        throw new ApiError(404, 'Family message not found')
      }
      throw new ApiError(403, 'Only the sender, recipient, or household owner can delete this message', {
        code: 'FORBIDDEN',
      })
    }

    const deleted = await db
      .delete(familyMessages)
      .where(and(eq(familyMessages.id, params.id), eq(familyMessages.householdId, householdId)))
      .returning({ id: familyMessages.id })

    if (deleted.length === 0) throw new ApiError(404, 'Family message not found')
    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/family-messages/[id]')
  }
}
