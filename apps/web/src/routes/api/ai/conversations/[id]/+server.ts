import type { RequestHandler } from './$types'
import { agentConversations, agentMessages } from '@meal-plan/db'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold, requireSiteAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

const UpdateConversationSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  sessionOverrides: z.record(z.string(), z.unknown()).optional(),
  memorySummary: z.string().max(10_000).nullable().optional(),
})

/**
 * GET /api/ai/conversations/:id — household-scoped thread + messages.
 * Site admins may pass `?admin=1` to inspect any background worker trace (Site Admin › Background Jobs & Traces).
 */
export const GET: RequestHandler = async ({ locals, params, url }) => {
  try {
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid conversation ID')
    const db = getDb()
    const adminView = url.searchParams.get('admin') === '1'

    let conversationScope
    if (adminView) {
      requireSiteAdmin(locals)
      conversationScope = eq(agentConversations.id, params.id)
    } else {
      const { householdId } = await requireHousehold(locals)
      conversationScope = and(eq(agentConversations.id, params.id), eq(agentConversations.householdId, householdId))
    }

    const [conversation] = await db.select().from(agentConversations).where(conversationScope).limit(1)

    if (!conversation) throw new ApiError(404, 'Conversation not found')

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
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid conversation ID')
    const body = await parseJsonBody(request, UpdateConversationSchema)

    const [updated] = await getDb()
      .update(agentConversations)
      .set({
        ...body,
        updatedAt: new Date(),
      })
      .where(
        and(eq(agentConversations.id, params.id), eq(agentConversations.householdId, householdId)),
      )
      .returning()

    if (!updated) throw new ApiError(404, 'Conversation not found')
    return apiOk({ conversation: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/ai/conversations/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid conversation ID')

    const deleted = await getDb()
      .delete(agentConversations)
      .where(
        and(eq(agentConversations.id, params.id), eq(agentConversations.householdId, householdId)),
      )
      .returning({ id: agentConversations.id })

    if (deleted.length === 0) throw new ApiError(404, 'Conversation not found')
    return apiOk({ deletedId: params.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/ai/conversations/[id]')
  }
}
