import type { RequestHandler } from './$types'
import { requireHousehold } from '$lib/server/auth'
import { subscribeConversationEvents } from '$lib/server/conversation-events'
import { assertConversationAccess } from '$lib/server/conversations'
import { getDb } from '$lib/server/db'
import { ApiError, handleApiError, isUuid } from '$lib/server/http'
import { createSseResponse } from '$lib/server/sse'

const MAX_STREAM_MS = 10 * 60 * 1000

export const GET: RequestHandler = async ({ locals, params, request }) => {
  try {
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid conversation ID')
    const { user, householdId } = await requireHousehold(locals)
    await assertConversationAccess(getDb(), {
      conversationId: params.id,
      user,
      householdId,
      mode: 'read',
    })

    return createSseResponse(
      (writer) =>
        new Promise<void>((resolve) => {
          if (writer.isClosed()) {
            resolve()
            return
          }

          const unsubscribe = subscribeConversationEvents(params.id, (event) => {
            if (writer.isClosed()) return
            writer.send(event.type, event)
            if (
              (event.type === 'visibility_changed' && event.visibility === 'private') ||
              event.type === 'deleted'
            ) {
              unsubscribe()
              writer.close()
              resolve()
            }
          })

          const onAbort = () => {
            unsubscribe()
            resolve()
          }

          writer.signal.addEventListener('abort', onAbort, { once: true })
        }),
      {
        signal: request.signal,
        keepaliveMs: 10_000,
        retryMs: 3_000,
        maxDurationMs: MAX_STREAM_MS,
      },
    )
  } catch (err) {
    return handleApiError(err, 'GET /api/ai/conversations/[id]/events')
  }
}
