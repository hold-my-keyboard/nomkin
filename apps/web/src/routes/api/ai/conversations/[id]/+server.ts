import type { RequestHandler } from './$types'
import { agentConversations, agentMessages } from '@meal-plan/db'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold, requireSiteAdmin } from '$lib/server/auth'
import { publishConversationEvent } from '$lib/server/conversation-events'
import { assertConversationAccess } from '$lib/server/conversations'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'
import { sanitizeSessionOverrides } from '$lib/server/session-overrides'

const UpdateConversationSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  visibility: z.enum(['private', 'household']).optional(),
  sessionOverrides: z.record(z.string(), z.unknown()).optional(),
  memorySummary: z.string().max(10_000).nullable().optional(),
})

/**
 * GET /api/ai/conversations/:id — private threads for creator only, shared household threads for any member.
 * Site admins may pass `?admin=1` to inspect any background worker trace (Site Admin › Background Jobs & Traces).
 */
export const GET: RequestHandler = async ({ locals, params, url }) => {
  try {
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid conversation ID')
    const db = getDb()
    const adminView = url.searchParams.get('admin') === '1'

    let conversation: typeof agentConversations.$inferSelect | undefined
    if (adminView) {
      const adminUser = requireSiteAdmin(locals)
      ;[conversation] = await db
        .select()
        .from(agentConversations)
        .where(eq(agentConversations.id, params.id))
        .limit(1)
      if (!conversation) throw new ApiError(404, 'Conversation not found')
      if (conversation.kind === 'user_chat' && conversation.userId !== adminUser.id) {
        throw new ApiError(404, 'Conversation not found')
      }
    } else {
      const { user, householdId } = await requireHousehold(locals)
      conversation = await assertConversationAccess(db, {
        conversationId: params.id,
        user,
        householdId,
        mode: 'read',
      })
    }

    const messages = await db
      .select()
      .from(agentMessages)
      .where(eq(agentMessages.conversationId, conversation.id))
      .orderBy(asc(agentMessages.createdAt))

    return apiOk({ conversation, messages })
  } catch (err) {
    return handleApiError(err, 'GET /api/ai/conversations/[id]')
  }
}

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid conversation ID')
    const body = await parseJsonBody(request, UpdateConversationSchema)
    const db = getDb()

    const existing = await assertConversationAccess(db, {
      conversationId: params.id,
      user,
      householdId,
      mode: body.visibility !== undefined ? 'admin' : 'post',
    })
    if (existing.kind === 'background_job') {
      throw new ApiError(400, 'Background job traces are read-only.', {
        code: 'BACKGROUND_CONVERSATION',
      })
    }

    const safeOverrides =
      body.sessionOverrides !== undefined
        ? (sanitizeSessionOverrides(body.sessionOverrides, { isSiteAdmin: user.isAdmin }) ?? {})
        : undefined

    const canManageNonOwnHousehold = existing.userId !== user.id
    const [updated] = await db
      .update(agentConversations)
      .set({
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.visibility !== undefined ? { visibility: body.visibility } : {}),
        ...(body.visibility === 'private' && existing.userId === null ? { userId: user.id } : {}),
        ...(body.memorySummary !== undefined ? { memorySummary: body.memorySummary } : {}),
        ...(safeOverrides !== undefined ? { sessionOverrides: safeOverrides } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(agentConversations.id, params.id),
          eq(agentConversations.householdId, householdId),
          ...(canManageNonOwnHousehold ? [eq(agentConversations.visibility, 'household')] : []),
        ),
      )
      .returning()

    if (!updated) throw new ApiError(404, 'Conversation not found')

    if (body.visibility !== undefined && body.visibility !== existing.visibility) {
      publishConversationEvent({
        type: 'visibility_changed',
        conversationId: updated.id,
        visibility: updated.visibility,
        userId: updated.userId,
        at: new Date().toISOString(),
      })
    }

    return apiOk({ conversation: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/ai/conversations/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid conversation ID')
    const db = getDb()

    const existing = await assertConversationAccess(db, {
      conversationId: params.id,
      user,
      householdId,
      mode: 'admin',
    })

    const nonOwnHouseholdDelete = existing.kind === 'user_chat' && existing.userId !== user.id
    const deleted = await db
      .delete(agentConversations)
      .where(
        and(
          eq(agentConversations.id, params.id),
          eq(agentConversations.householdId, householdId),
          ...(nonOwnHouseholdDelete ? [eq(agentConversations.visibility, 'household')] : []),
        ),
      )
      .returning({ id: agentConversations.id })

    if (deleted.length === 0) throw new ApiError(404, 'Conversation not found')

    if (existing.visibility === 'household') {
      publishConversationEvent({
        type: 'deleted',
        conversationId: params.id,
        householdId,
        at: new Date().toISOString(),
      })
    }

    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/ai/conversations/[id]')
  }
}
