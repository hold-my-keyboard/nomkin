import type { RequestHandler } from './$types'
import { isBackgroundAgent } from '@meal-plan/ai'
import { z } from 'zod'
import { callAgentsJson } from '$lib/server/agents-proxy'
import { requireHousehold } from '$lib/server/auth'
import { publishConversationEvent } from '$lib/server/conversation-events'
import { prepareConversationTurn, rollbackPersistedUserMessage } from '$lib/server/conversations'
import { getDb } from '$lib/server/db'
import { ApiError, apiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'
import { sanitizeSessionOverrides } from '$lib/server/session-overrides'

const ChatRequestSchema = z.object({
  agentId: z.string().trim().min(1).max(64).default('kitchen-chat'),
  conversationId: z.string().uuid().nullable().optional(),
  visibility: z.enum(['private', 'household']).default('private'),
  memberId: z.string().uuid().nullable().optional(),
  timeZone: z.string().trim().max(100).optional(),
  timezone: z.string().trim().max(100).optional(),
  message: z.string().trim().min(1, 'Message cannot be empty').max(24_000),
  attachments: z.array(z.unknown()).optional(),
  sessionOverrides: z.record(z.string(), z.unknown()).optional(),
})

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, ChatRequestSchema)
    const normalizedAgentId = body.agentId.trim().toLowerCase()
    if (normalizedAgentId === 'product-researcher') {
      throw new ApiError(
        403,
        'Product Researcher runs on the site-global engine via /api/products/research',
        { code: 'FORBIDDEN' },
      )
    }
    if (isBackgroundAgent(normalizedAgentId)) {
      throw new ApiError(
        400,
        `"${body.agentId}" is an internal background worker. Its runs are tracked in the AI Job Queue, not Kitchen AI chat.`,
        { code: 'BACKGROUND_AGENT' },
      )
    }
    const safeOverrides = sanitizeSessionOverrides(body.sessionOverrides, { isSiteAdmin: user.isAdmin })
    const {
      conversationId,
      visibility: conversationVisibility,
      sender,
      userMessageAlreadyPersisted,
      userMessageId,
    } = await prepareConversationTurn(
      getDb(),
      {
        user,
        householdId,
        agentId: body.agentId,
        conversationId: body.conversationId,
        visibility: body.visibility,
        message: body.message,
        memberId: body.memberId,
        attachments: body.attachments,
        safeOverrides,
      },
    )

    const clientTimeZone =
      body.timeZone ?? body.timezone ?? request.headers.get('x-timezone')?.trim() ?? undefined

    let agentRes: Awaited<ReturnType<typeof callAgentsJson<Record<string, unknown>>>>
    let shouldRollback = false
    try {
      agentRes = await callAgentsJson<Record<string, unknown>>(
        `/api/agents/${encodeURIComponent(body.agentId)}/turn`,
        {
          method: 'POST',
          body: {
            conversationId: conversationId ?? undefined,
            householdId,
            userId: user.id,
            scope: householdScope(householdId),
            memberId: sender.contextMemberId ?? undefined,
            conversationKind: 'user_chat',
            visibility: conversationVisibility,
            senderUserId: user.id,
            senderMemberId: sender.senderMemberId,
            senderDisplayName: sender.senderDisplayName,
            userMessageAlreadyPersisted,
            userMessageId: userMessageId ?? undefined,
            timeZone: clientTimeZone,
            message: body.message,
            attachments: body.attachments,
            sessionOverrides: safeOverrides,
          },
          timeoutMs: 120_000,
        },
      )
      if (
        (!agentRes.ok && !agentRes.timedOut && agentRes.data?.persisted !== true) ||
        agentRes.data?.persisted === false ||
        (agentRes.data?.ok === false && agentRes.data?.persisted !== true)
      ) {
        shouldRollback = true
      }
    } catch (err) {
      shouldRollback = true
      throw err
    } finally {
      if (shouldRollback && userMessageAlreadyPersisted && conversationId && userMessageId) {
        await rollbackPersistedUserMessage(getDb(), conversationId, userMessageId)
      }
      if (conversationVisibility === 'household' && conversationId) {
        publishConversationEvent({
          type: 'turn_done',
          conversationId,
          at: new Date().toISOString(),
        })
      }
    }

    if (!agentRes.ok) {
      return apiError(
        agentRes.error ??
          'AI Agents service is unavailable. Start `bun run dev:agents` or verify your provider credentials in Admin › AI Providers.',
        agentRes.status,
        {
          conversationId,
          agentsOffline: Boolean(agentRes.offline),
        },
      )
    }

    return apiOk({
      conversationId,
      ...(agentRes.data ?? {}),
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/ai/chat')
  }
}
