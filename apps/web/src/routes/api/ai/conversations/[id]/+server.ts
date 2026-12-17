import type { RequestHandler } from './$types'
import { agentConversations, agentMessages } from '@meal-plan/db'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold, requireSiteAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'
import { sanitizeSessionOverrides } from '$lib/server/session-overrides'

const UpdateConversationSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  sessionOverrides: z.record(z.string(), z.unknown()).optional(),
  memorySummary: z.string().max(10_000).nullable().optional(),
})

/**
 * GET /api/ai/conversations/:id — strictly private per-user thread + messages for `user_chat`.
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
      ;[conversation] = await db
        .select()
        .from(agentConversations)
        .where(and(eq(agentConversations.id, params.id), eq(agentConversations.householdId, householdId)))
        .limit(1)
      if (!conversation) throw new ApiError(404, 'Conversation not found')
      if (conversation.kind === 'user_chat' && conversation.userId !== user.id) {
        throw new ApiError(404, 'Conversation not found')
      }
      if (conversation.kind === 'background_job' && !user.isAdmin) {
        throw new ApiError(404, 'Conversation not found')
      }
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

    const [existing] = await db
      .select({
        id: agentConversations.id,
        kind: agentConversations.kind,
        userId: agentConversations.userId,
      })
      .from(agentConversations)
      .where(and(eq(agentConversations.id, params.id), eq(agentConversations.householdId, householdId)))
      .limit(1)

    if (!existing) throw new ApiError(404, 'Conversation not found')
    if (existing.kind === 'user_chat' && existing.userId !== user.id) {
      throw new ApiError(404, 'Conversation not found')
    }
    if (existing.kind === 'background_job' && !user.isAdmin) {
      throw new ApiError(404, 'Conversation not found')
    }

    const updateConds = [eq(agentConversations.id, params.id), eq(agentConversations.householdId, householdId)]
    if (existing.kind === 'user_chat') {
      updateConds.push(eq(agentConversations.userId, user.id))
    }

    const safeOverrides =
      body.sessionOverrides !== undefined
        ? (sanitizeSessionOverrides(body.sessionOverrides, { isSiteAdmin: user.isAdmin }) ?? {})
        : undefined

    const [updated] = await db
      .update(agentConversations)
      .set({
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.memorySummary !== undefined ? { memorySummary: body.memorySummary } : {}),
        ...(safeOverrides !== undefined ? { sessionOverrides: safeOverrides } : {}),
        updatedAt: new Date(),
      })
      .where(and(...updateConds))
      .returning()

    if (!updated) throw new ApiError(404, 'Conversation not found')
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

    const [existing] = await db
      .select({
        id: agentConversations.id,
        kind: agentConversations.kind,
        userId: agentConversations.userId,
      })
      .from(agentConversations)
      .where(and(eq(agentConversations.id, params.id), eq(agentConversations.householdId, householdId)))
      .limit(1)

    if (!existing) throw new ApiError(404, 'Conversation not found')
    if (existing.kind === 'user_chat' && existing.userId !== user.id) {
      throw new ApiError(404, 'Conversation not found')
    }
    if (existing.kind === 'background_job' && !user.isAdmin) {
      throw new ApiError(404, 'Conversation not found')
    }

    const deleteConds = [eq(agentConversations.id, params.id), eq(agentConversations.householdId, householdId)]
    if (existing.kind === 'user_chat') {
      deleteConds.push(eq(agentConversations.userId, user.id))
    }

    const deleted = await db
      .delete(agentConversations)
      .where(and(...deleteConds))
      .returning({ id: agentConversations.id })

    if (deleted.length === 0) throw new ApiError(404, 'Conversation not found')
    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/ai/conversations/[id]')
  }
}
