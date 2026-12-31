import type { RequestHandler } from './$types'
import { isBackgroundAgent } from '@meal-plan/ai'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { publishConversationEvent } from '$lib/server/conversation-events'
import { prepareConversationTurn, rollbackPersistedUserMessage } from '$lib/server/conversations'
import { getDb } from '$lib/server/db'
import { getAgentsAuthHeaders, getAgentsUrl } from '$lib/server/env'
import { ApiError, handleApiError, parseJsonBody } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'
import { sanitizeSessionOverrides } from '$lib/server/session-overrides'

const ChatStreamSchema = z.object({
  agentId: z.string().trim().min(1).max(64).default('kitchen-chat'),
  conversationId: z.string().uuid().nullable().optional(),
  visibility: z.enum(['private', 'household']).default('private'),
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

    let turnDoneEmitted = false
    const emitTurnDone = () => {
      if (turnDoneEmitted || conversationVisibility !== 'household' || !conversationId) return
      turnDoneEmitted = true
      publishConversationEvent({
        type: 'turn_done',
        conversationId,
        at: new Date().toISOString(),
      })
    }

    const upstreamUrl = `${getAgentsUrl()}/api/agents/${encodeURIComponent(body.agentId)}/turn/stream`
    let upstreamRes: Response
    try {
      upstreamRes = await fetch(upstreamUrl, {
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
        }),
        ...(conversationVisibility === 'household' ? {} : { signal: request.signal }),
      })
    } catch (err) {
      if (userMessageAlreadyPersisted && conversationId && userMessageId) {
        await rollbackPersistedUserMessage(getDb(), conversationId, userMessageId)
      }
      emitTurnDone()
      throw err
    }

    if (!upstreamRes.ok || !upstreamRes.body) {
      if (userMessageAlreadyPersisted && conversationId && userMessageId) {
        await rollbackPersistedUserMessage(getDb(), conversationId, userMessageId)
      }
      emitTurnDone()
      const errText = await upstreamRes.text().catch(() => '')
      throw new ApiError(
        upstreamRes.status || 503,
        errText || 'AI Agents streaming service is unavailable.',
      )
    }

    // Forward upstream SSE stream with an initial `conversation` event so the client binds conversationId immediately
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()
    const reader = upstreamRes.body.getReader()
    let clientDisconnected = false
    let upstreamDoneReceived = false
    let upstreamErrorReceived = false
    let upstreamPersisted = true
    let currentSseEvent = ''
    let sseCarry = ''
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          if (conversationId && !clientDisconnected) {
            try {
              controller.enqueue(
                encoder.encode(`event: conversation\ndata: ${JSON.stringify({ conversationId })}\n\n`),
              )
            } catch {
              clientDisconnected = true
            }
          }
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) {
              const chunkText = sseCarry + decoder.decode(value, { stream: true })
              const lines = chunkText.split(/\r?\n/)
              sseCarry = lines.pop() ?? ''
              for (const line of lines) {
                if (line.startsWith('event:')) {
                  currentSseEvent = line.slice('event:'.length).trim()
                  if (currentSseEvent === 'done') upstreamDoneReceived = true
                  if (currentSseEvent === 'error') upstreamErrorReceived = true
                } else if (line.startsWith('data:') && currentSseEvent === 'done') {
                  try {
                    const parsed = JSON.parse(line.slice('data:'.length).trim()) as { persisted?: boolean }
                    if (parsed && parsed.persisted === false) upstreamPersisted = false
                  } catch {
                    // ignore malformed JSON
                  }
                } else if (line.trim() === '') {
                  currentSseEvent = ''
                }
              }
              if (!clientDisconnected) {
                try {
                  controller.enqueue(value)
                } catch {
                  clientDisconnected = true
                }
              }
            }
          }
        } catch (err) {
          upstreamErrorReceived = true
          if (!clientDisconnected) {
            try {
              controller.enqueue(
                encoder.encode(
                  `event: error\ndata: ${JSON.stringify({ message: err instanceof Error ? err.message : 'Stream interrupted' })}\n\n`,
                ),
              )
            } catch {
              // ignore
            }
          }
        } finally {
          if (
            (!upstreamDoneReceived || upstreamErrorReceived || !upstreamPersisted) &&
            userMessageAlreadyPersisted &&
            conversationId &&
            userMessageId
          ) {
            await rollbackPersistedUserMessage(getDb(), conversationId, userMessageId)
          }
          emitTurnDone()
          try {
            reader.releaseLock()
          } catch {
            // ignore
          }
          if (!clientDisconnected) {
            try {
              controller.close()
            } catch {
              // ignore
            }
          }
        }
      },
      cancel() {
        clientDisconnected = true
        if (conversationVisibility !== 'household') {
          void reader.cancel().catch(() => undefined)
        }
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
