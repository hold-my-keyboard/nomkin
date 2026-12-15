import type { RequestHandler } from './$types'
import { handleListAdminProviders } from '$lib/server/provider-handlers'

export const GET: RequestHandler = async ({ locals }) => {
  return await handleListAdminProviders(locals)
}
