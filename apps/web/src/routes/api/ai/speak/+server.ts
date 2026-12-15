import type { RequestHandler } from './$types'
import { handlePostSpeak } from '$lib/server/provider-handlers'

export const POST: RequestHandler = async ({ locals, request }) => {
  return await handlePostSpeak(locals, request)
}
