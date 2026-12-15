import type { RequestHandler } from './$types'
import { handleGetAiCapabilities } from '$lib/server/provider-handlers'

export const GET: RequestHandler = async ({ locals }) => {
  return await handleGetAiCapabilities(locals)
}
