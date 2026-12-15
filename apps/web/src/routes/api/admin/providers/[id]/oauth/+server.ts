import type { RequestHandler } from './$types'
import {
  handleGetAdminProviderOAuth,
  handlePostAdminProviderOAuth,
} from '$lib/server/provider-handlers'

export const GET: RequestHandler = async ({ locals, params }) => {
  return await handleGetAdminProviderOAuth(locals, params.id)
}

export const POST: RequestHandler = async ({ locals, params, request }) => {
  return await handlePostAdminProviderOAuth(locals, params.id, request)
}
