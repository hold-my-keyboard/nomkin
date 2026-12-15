import type { RequestHandler } from './$types'
import { handlePostVoiceSession } from '$lib/server/provider-handlers'

export const POST: RequestHandler = async ({ locals, request }) => {
  return await handlePostVoiceSession(locals, request)
}
