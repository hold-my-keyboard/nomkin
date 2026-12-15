import type { RequestHandler } from './$types'
import {
  handleDeleteAdminProvider,
  handleGetAdminProvider,
  handlePutAdminProvider,
} from '$lib/server/provider-handlers'

export const GET: RequestHandler = async ({ locals, params }) => {
  return await handleGetAdminProvider(locals, params.id)
}

export const PUT: RequestHandler = async ({ locals, params, request }) => {
  return await handlePutAdminProvider(locals, params.id, request)
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  return await handleDeleteAdminProvider(locals, params.id)
}
