import type { RequestHandler } from './$types'
import { isBackgroundAgent } from '@meal-plan/ai'
import { agentConversations, type AgentConversationKind } from '@meal-plan/db'
import { and, desc, eq, or, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold, requireSiteAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseOptionalJsonBody } from '$lib/server/http'
import { sanitizeSessionOverrides } from '$lib/server/session-overrides'

const CreateConversationSchema = z.object({
  agentId: z.string().trim().min(1).max(64).default('kitchen-chat'),
  title: z.string().trim().min(1).max(200).default('New Conversation'),
  visibility: z.enum(['private', 'household']).default('private'),
  sessionOverrides: z.record(z.string(), z.unknown()).default({}),
})

/**
 * GET /api/ai/conversations
 * - Default: the signed-in user's own `user_chat` threads and shared `household` threads in the household.
 * - `?kind=background_job`: internal worker traces — site admins only. Add `&all=1` to span every household.
 */
export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const agentId = url.searchParams.get('agentId')?.trim()
    const kindParam = url.searchParams.get('kind')?.trim()
    const kind: AgentConversationKind = kindParam === 'background_job' ? 'background_job' : 'user_chat'
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 100) || 100))

    const conds: SQL[] = [eq(agentConversations.kind, kind)]
    if (kind === 'background_job') {
      requireSiteAdmin(locals)
      if (url.searchParams.get('all') !== '1') {
        const { householdId } = await requireHousehold(locals)
        conds.push(eq(agentConversations.householdId, householdId))
      }
    } else {
      const { user, householdId } = await requireHousehold(locals)
      conds.push(eq(agentConversations.householdId, householdId))
      conds.push(
        or(eq(agentConversations.userId, user.id), eq(agentConversations.visibility, 'household'))!,
      )
    }
    if (agentId) conds.push(eq(agentConversations.agentId, agentId))

    const conversations = await getDb()
      .select()
      .from(agentConversations)
      .where(and(...conds))
      .orderBy(desc(agentConversations.updatedAt))
      .limit(limit)

    return apiOk({ conversations })
  } catch (err) {
    return handleApiError(err, 'GET /api/ai/conversations')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseOptionalJsonBody(request, CreateConversationSchema)
    if (isBackgroundAgent(body.agentId)) {
      throw new ApiError(400, `"${body.agentId}" is an internal background worker and cannot be used in Kitchen AI chat.`, {
        code: 'BACKGROUND_AGENT',
      })
    }

    const safeOverrides = sanitizeSessionOverrides(body.sessionOverrides, { isSiteAdmin: user.isAdmin })

    const [created] = await getDb()
      .insert(agentConversations)
      .values({
        householdId,
        userId: user.id,
        agentId: body.agentId,
        kind: 'user_chat',
        visibility: body.visibility,
        title: body.title,
        sessionOverrides: safeOverrides ?? {},
      })
      .returning()

    return apiOk({ conversation: created }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/ai/conversations')
  }
}
