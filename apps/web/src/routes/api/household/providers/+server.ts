import type { RequestHandler } from './$types'
import { handleListHouseholdProviders } from '$lib/server/provider-handlers'

export const GET: RequestHandler = async ({ locals }) => {
  return await handleListHouseholdProviders(locals)
}
