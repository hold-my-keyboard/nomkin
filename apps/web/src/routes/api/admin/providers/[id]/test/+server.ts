import type { RequestHandler } from './$types'
import { handleTestAdminProvider } from '$lib/server/provider-handlers'

export const POST: RequestHandler = async ({ locals, params, request }) => {
  return await handleTestAdminProvider(locals, params.id, request)
}
