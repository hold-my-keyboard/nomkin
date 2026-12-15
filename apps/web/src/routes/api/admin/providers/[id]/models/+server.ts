import type { RequestHandler } from './$types'
import { requireSiteAdmin } from '$lib/server/auth'
import { handleAdminProviderModels, ListModelsSchema } from '$lib/server/provider-handlers'
import { handleApiError, parseOptionalJsonBody } from '$lib/server/http'

export const GET: RequestHandler = async ({ locals, params }) => {
  return await handleAdminProviderModels(locals, params.id, {})
}

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    requireSiteAdmin(locals)
    const body = await parseOptionalJsonBody(request, ListModelsSchema)
    return await handleAdminProviderModels(locals, params.id, body)
  } catch (err) {
    return handleApiError(err, 'POST /api/admin/providers/[id]/models')
  }
}
