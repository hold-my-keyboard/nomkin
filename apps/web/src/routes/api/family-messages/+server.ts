import type { RequestHandler } from './$types'
import { familyMessages, householdMembers } from '@meal-plan/db'
import { and, asc, desc, eq, isNull, or, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const CreateFamilyMessageSchema = z.object({
  toMemberId: z
    .union([z.string().uuid(), z.literal(''), z.null()])
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  body: z.string().trim().min(1, 'Message cannot be empty').max(2000),
  category: z.enum(['note', 'meal_idea', 'grocery', 'nudge']).default('note'),
  linkedHref: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
})

function isSafeInternalHref(href: string): boolean {
  if (!href.startsWith('/')) return false
  if (href.startsWith('//')) return false
  if (href.includes('\\') || /[\r\n\0]/.test(href)) return false
  return true
}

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

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') ?? 60) || 60))
    const db = getDb()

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

    const visibilityConds: SQL[] = [
      isNull(familyMessages.toMemberId),
      eq(familyMessages.fromUserId, user.id),
    ]
    if (myMemberId) {
      visibilityConds.push(eq(familyMessages.toMemberId, myMemberId))
      const fromMyMemberCond = and(
        eq(familyMessages.fromMemberId, myMemberId),
        or(isNull(familyMessages.fromUserId), eq(familyMessages.fromUserId, user.id)),
      )
      if (fromMyMemberCond) visibilityConds.push(fromMyMemberCond)
    }

    const rows = await db
      .select()
      .from(familyMessages)
      .where(and(eq(familyMessages.householdId, householdId), or(...visibilityConds)))
      .orderBy(desc(familyMessages.createdAt))
      .limit(limit)

    const messages = rows.map((row) =>
      enrichFamilyMessage(row, { userId: user.id, myMemberId, memberNameById }),
    )
    const unreadCount = messages.filter((m) => m.isUnread).length

    return apiOk({
      messages,
      unreadCount,
      myMemberId,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/family-messages')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateFamilyMessageSchema)

    if (body.linkedHref !== null && !isSafeInternalHref(body.linkedHref)) {
      throw new ApiError(400, 'linkedHref must be a safe internal path starting with "/"', {
        code: 'INVALID_LINKED_HREF',
      })
    }

    const db = getDb()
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

    const toMemberId = body.toMemberId ?? null
    if (toMemberId && !memberNameById.has(toMemberId)) {
      throw new ApiError(404, 'Recipient family member not found in this household', {
        code: 'RECIPIENT_NOT_FOUND',
      })
    }

    const [created] = await db
      .insert(familyMessages)
      .values({
        householdId,
        fromMemberId: myMemberId,
        toMemberId,
        fromUserId: user.id,
        senderKind: 'member',
        category: body.category,
        body: body.body,
        linkedHref: body.linkedHref,
      })
      .returning()

    if (!created) {
      throw new ApiError(500, 'Failed to create family message')
    }

    const message = enrichFamilyMessage(created, {
      userId: user.id,
      myMemberId,
      memberNameById,
    })

    return apiOk({ message }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/family-messages')
  }
}
