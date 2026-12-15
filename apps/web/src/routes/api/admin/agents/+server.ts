import type { RequestHandler } from './$types'
import { AGENT_ROSTER } from '@meal-plan/ai'
import { agentConfigs } from '@meal-plan/db'
import { requireSiteAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { apiOk, handleApiError } from '$lib/server/http'
import { ensureSeeded } from '$lib/server/seed'

export const GET: RequestHandler = async ({ locals }) => {
  try {
    requireSiteAdmin(locals)
    await ensureSeeded()

    let rows: Array<typeof agentConfigs.$inferSelect> = []
    try {
      rows = await getDb().select().from(agentConfigs)
    } catch {
      rows = []
    }

    const byId = new Map(rows.map((r) => [r.agentId, r]))

    const agents = AGENT_ROSTER.map((def) => {
      const saved = byId.get(def.id)
      const defaultEnabledTools = Object.fromEntries(def.defaultTools.map((t) => [t, true]))
      const enabledTools =
        saved?.enabledTools && Object.keys(saved.enabledTools).length > 0
          ? { ...defaultEnabledTools, ...saved.enabledTools }
          : defaultEnabledTools

      return {
        agentId: def.id,
        id: def.id,
        label: def.label,
        description: def.description,
        docId: def.docId,
        requiresVision: Boolean(def.requiresVision),
        defaultTools: def.defaultTools,
        providerId: saved?.providerId ?? def.defaultProvider,
        modelId: saved?.modelId ?? def.defaultModel,
        effort: saved?.effort ?? def.defaultEffort,
        speed: saved?.speed ?? def.defaultSpeed,
        decisionProviderId: saved?.decisionProviderId ?? null,
        decisionModelId: saved?.decisionModelId ?? null,
        enabledTools,
        updatedAt: saved?.updatedAt ? saved.updatedAt.toISOString() : null,
      }
    })

    return apiOk({ agents })
  } catch (err) {
    return handleApiError(err, 'GET /api/admin/agents')
  }
}
