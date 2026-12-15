import type { RequestHandler } from './$types'
import { requireHouseholdAdmin } from '$lib/server/auth'
import { handleApiError, parseOptionalJsonBody } from '$lib/server/http'
import { handleHouseholdProviderModels, ListModelsSchema } from '$lib/server/provider-handlers'

export const GET: RequestHandler = async ({ locals, params }) => {
  return await handleHouseholdProviderModels(locals, params.id, {})
}

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    await requireHouseholdAdmin(locals)
    const body = await parseOptionalJsonBody(request, ListModelsSchema)
    return await handleHouseholdProviderModels(locals, params.id, body)
  } catch (err) {
    return handleApiError(err, 'POST /api/household/providers/[id]/models')
  }
}
