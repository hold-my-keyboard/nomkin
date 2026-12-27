import type { RequestHandler } from './$types'
import { listPublicAuthProviders } from '$lib/server/auth-providers'
import { apiOk } from '$lib/server/http'

export const GET: RequestHandler = async () => {
  return apiOk(
    { providers: listPublicAuthProviders() },
    200,
    { 'Cache-Control': 'no-store' },
  )
}
