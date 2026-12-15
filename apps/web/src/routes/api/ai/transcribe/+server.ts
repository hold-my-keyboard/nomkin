import type { RequestHandler } from './$types'
import { handlePostTranscribe } from '$lib/server/provider-handlers'

export const POST: RequestHandler = async ({ locals, request }) => {
  return await handlePostTranscribe(locals, request)
}
