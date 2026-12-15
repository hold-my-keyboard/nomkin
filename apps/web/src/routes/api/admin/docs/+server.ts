import type { RequestHandler } from './$types'
import { listLocalDocsMerged } from '$lib/server/agent-docs'
import { callAgentsJson } from '$lib/server/agents-proxy'
import { requireSiteAdmin } from '$lib/server/auth'
import { apiOk, handleApiError } from '$lib/server/http'

export const GET: RequestHandler = async ({ locals }) => {
  try {
    requireSiteAdmin(locals)

    const remote = await callAgentsJson<{
      ok?: boolean
      docs?: Array<{ id: string; title: string; hasOverride: boolean; sectionsCount: number }>
    }>('/api/docs', { timeoutMs: 4000 })

    if (remote.ok && Array.isArray(remote.data?.docs)) {
      return apiOk({
        docs: remote.data.docs,
        source: 'agents',
      })
    }

    const localDocs = await listLocalDocsMerged()
    return apiOk({
      docs: localDocs,
      source: 'local',
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/admin/docs')
  }
}
