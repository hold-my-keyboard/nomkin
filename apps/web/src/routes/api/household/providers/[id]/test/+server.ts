import type { RequestHandler } from './$types'
import { handleTestHouseholdProvider } from '$lib/server/provider-handlers'

export const POST: RequestHandler = async ({ locals, params, request }) => {
  return await handleTestHouseholdProvider(locals, params.id, request)
}
