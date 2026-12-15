import type { RequestHandler } from './$types'
import {
  handleGetHouseholdProviderOAuth,
  handlePostHouseholdProviderOAuth,
} from '$lib/server/provider-handlers'

export const GET: RequestHandler = async ({ locals, params }) => {
  return await handleGetHouseholdProviderOAuth(locals, params.id)
}

export const POST: RequestHandler = async ({ locals, params, request }) => {
  return await handlePostHouseholdProviderOAuth(locals, params.id, request)
}
