import type { RequestHandler } from './$types'
import { isBackgroundAgent } from '@meal-plan/ai'
import { agentConversations, householdMembers } from '@meal-plan/db'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { getAgentsAuthHeaders, getAgentsUrl } from '$lib/server/env'
import { ApiError, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'
import { sanitizeSessionOverrides } from '$lib/server/session-overrides'

const ChatStreamSchema = z.object({
  agentId: z.string().trim().min(1).max(64).default('kitchen-chat'),
  conversationId: z.string().uuid().nullable().optional(),
  memberId: z.string().uuid().nullable().optional(),
  timeZone: z.string().trim().max(100).optional(),
  timezone: z.string().trim().max(100).optional(),
  message: z.string().trim().min(1, 'Message cannot be empty').max(24_000),
  attachments: z.array(z.unknown()).max(6).optional(),
  sessionOverrides: z.record(z.string(), z.unknown()).optional(),
})

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, ChatStreamSchema)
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
        `"${body.agentId}" is an internal background worker and cannot be chatted with directly.`,
        { code: 'BACKGROUND_AGENT' },
      )
    }

    const safeOverrides = sanitizeSessionOverrides(body.sessionOverrides, { isSiteAdmin: user.isAdmin })

    const db = getDb()
    let conversationId = body.conversationId ?? null

    if (conversationId) {
      if (!isUuid(conversationId)) throw new ApiError(400, 'Invalid conversationId')
      const [existing] = await db
        .select({
          id: agentConversations.id,
          kind: agentConversations.kind,
          userId: agentConversations.userId,
        })
        .from(agentConversations)
        .where(
          and(
            eq(agentConversations.id, conversationId),
            eq(agentConversations.householdId, householdId),
          ),
        )
        .limit(1)
      if (!existing) throw new ApiError(404, 'Conversation not found')
      if (existing.kind !== 'user_chat') {
        throw new ApiError(400, 'Background job traces are read-only.', {
          code: 'BACKGROUND_CONVERSATION',
        })
      }
      if (existing.userId !== user.id) {
        throw new ApiError(404, 'Conversation not found')
      }
      await db
        .update(agentConversations)
        .set({
          updatedAt: new Date(),
          ...(safeOverrides ? { sessionOverrides: safeOverrides } : {}),
        })
        .where(
          and(
            eq(agentConversations.id, conversationId),
            eq(agentConversations.householdId, householdId),
            eq(agentConversations.userId, user.id),
          ),
        )
    } else {
      const title =
        body.message.length > 64 ? `${body.message.slice(0, 61).trim()}...` : body.message
      const [created] = await db
        .insert(agentConversations)
        .values({
          householdId,
          userId: user.id,
          agentId: body.agentId,
          kind: 'user_chat',
          title,
          sessionOverrides: safeOverrides ?? {},
        })
        .returning({ id: agentConversations.id })
      conversationId = created?.id ?? null
    }

    let resolvedMemberId: string | null = null
    if (body.memberId) {
      const [requestedMember] = await db
        .select({ id: householdMembers.id })
        .from(householdMembers)
        .where(and(eq(householdMembers.id, body.memberId), eq(householdMembers.householdId, householdId)))
        .limit(1)
      if (!requestedMember) throw new ApiError(404, 'Household member not found')
      resolvedMemberId = requestedMember.id
    } else {
      const [ownMember] = await db
        .select({ id: householdMembers.id })
        .from(householdMembers)
        .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.userId, user.id)))
        .orderBy(asc(householdMembers.createdAt))
        .limit(1)
      resolvedMemberId = ownMember?.id ?? null
    }

    const clientTimeZone =
      body.timeZone ?? body.timezone ?? request.headers.get('x-timezone')?.trim() ?? undefined

    const upstreamUrl = `${getAgentsUrl()}/api/agents/${encodeURIComponent(body.agentId)}/turn/stream`
    const upstreamRes = await fetch(upstreamUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...getAgentsAuthHeaders(),
        ...(clientTimeZone ? { 'X-Timezone': clientTimeZone } : {}),
      },
      body: JSON.stringify({
        conversationId: conversationId ?? undefined,
        householdId,
        userId: user.id,
        scope: householdScope(householdId),
        memberId: resolvedMemberId ?? undefined,
        timeZone: clientTimeZone,
        message: body.message,
        attachments: body.attachments,
        sessionOverrides: safeOverrides,
      }),
      signal: request.signal,
    })

    if (!upstreamRes.ok || !upstreamRes.body) {
      const errText = await upstreamRes.text().catch(() => '')
      throw new ApiError(
        upstreamRes.status || 503,
        errText || 'AI Agents streaming service is unavailable.',
      )
    }

    // Forward upstream SSE stream with an initial `conversation` event so the client binds conversationId immediately
    const encoder = new TextEncoder()
    const reader = upstreamRes.body.getReader()
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          if (conversationId) {
            controller.enqueue(
              encoder.encode(`event: conversation\ndata: ${JSON.stringify({ conversationId })}\n\n`),
            )
          }
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) controller.enqueue(value)
          }
        } catch (err) {
          try {
            controller.enqueue(
              encoder.encode(
                `event: error\ndata: ${JSON.stringify({ message: err instanceof Error ? err.message : 'Stream interrupted' })}\n\n`,
              ),
            )
          } catch {
            // ignore
          }
        } finally {
          try {
            reader.releaseLock()
          } catch {
            // ignore
          }
          try {
            controller.close()
          } catch {
            // ignore
          }
        }
      },
      cancel() {
        void reader.cancel().catch(() => undefined)
      },
    })

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/ai/chat/stream')
  }
}
