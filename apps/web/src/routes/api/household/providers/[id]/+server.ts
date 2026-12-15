import type { RequestHandler } from './$types'
import {
  handleDeleteHouseholdProvider,
  handleGetHouseholdProvider,
  handlePutHouseholdProvider,
} from '$lib/server/provider-handlers'

export const GET: RequestHandler = async ({ locals, params }) => {
  return await handleGetHouseholdProvider(locals, params.id)
}

export const PUT: RequestHandler = async ({ locals, params, request }) => {
  return await handlePutHouseholdProvider(locals, params.id, request)
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  return await handleDeleteHouseholdProvider(locals, params.id)
}
