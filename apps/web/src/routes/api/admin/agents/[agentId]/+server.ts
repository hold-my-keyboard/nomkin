import type { RequestHandler } from './$types'
import {
  AGENT_EFFORTS,
  AGENT_ROSTER,
  AGENT_SPEEDS,
  BUILTIN_CHAT_PROVIDERS,
  clampEffort,
  type AgentEffort,
  type AgentSpeed,
} from '@meal-plan/ai'
import { enrichModelInfo } from '@meal-plan/ai/metadata'
import { agentConfigs, aiProviders } from '@meal-plan/db'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { callAgentsJson } from '$lib/server/agents-proxy'
import { requireSiteAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const UpdateAgentConfigSchema = z.object({
  providerId: z.string().trim().max(64).optional(),
  modelId: z.string().trim().max(160).optional(),
  effort: z.enum(AGENT_EFFORTS).optional(),
  speed: z.enum(AGENT_SPEEDS).optional(),
  decisionProviderId: z.string().trim().min(1).max(64).nullable().optional(),
  decisionModelId: z.string().trim().min(1).max(160).nullable().optional(),
  enabledTools: z.record(z.string(), z.boolean()).optional(),
})

export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    requireSiteAdmin(locals)
    const agentId = params.agentId.trim()
    const def = AGENT_ROSTER.find((a) => a.id === agentId)
    if (!def) {
      throw new ApiError(404, `Unknown agent: ${agentId}`)
    }

    let saved: typeof agentConfigs.$inferSelect | undefined
    try {
      const [row] = await getDb()
        .select()
        .from(agentConfigs)
        .where(eq(agentConfigs.agentId, agentId))
        .limit(1)
      saved = row
    } catch {
      saved = undefined
    }

    const defaultEnabledTools = Object.fromEntries(def.defaultTools.map((t) => [t, true]))
    return apiOk({
      agent: {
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
        enabledTools:
          saved?.enabledTools && Object.keys(saved.enabledTools).length > 0
            ? { ...defaultEnabledTools, ...saved.enabledTools }
            : defaultEnabledTools,
        updatedAt: saved?.updatedAt ? saved.updatedAt.toISOString() : null,
      },
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/admin/agents/[agentId]')
  }
}

export const PUT: RequestHandler = async ({ locals, params, request }) => {
  try {
    requireSiteAdmin(locals)
    const agentId = params.agentId.trim()
    const def = AGENT_ROSTER.find((a) => a.id === agentId)
    if (!def) {
      throw new ApiError(404, `Unknown agent: ${agentId}`)
    }

    const body = await parseJsonBody(request, UpdateAgentConfigSchema)
    const db = getDb()

    const [existing] = await db
      .select()
      .from(agentConfigs)
      .where(eq(agentConfigs.agentId, agentId))
      .limit(1)

    const defaultToolsMap = Object.fromEntries(def.defaultTools.map((t) => [t, true]))
    const nextProviderId = (body.providerId ?? existing?.providerId ?? def.defaultProvider).trim()
    let nextModelId = nextProviderId
      ? (body.modelId ?? existing?.modelId ?? def.defaultModel).trim()
      : ''
    const rawEffort: AgentEffort = body.effort ?? (existing?.effort as AgentEffort | undefined) ?? def.defaultEffort
    const rawSpeed: AgentSpeed = body.speed ?? (existing?.speed as AgentSpeed | undefined) ?? def.defaultSpeed

    // Clamp thinking level & speed tier strictly to what the selected provider+model actually supports.
    let nextEffort: AgentEffort = rawEffort
    let nextSpeed: AgentSpeed = rawSpeed
    if (nextProviderId) {
      let providerRow: typeof aiProviders.$inferSelect | undefined
      try {
        const [row] = await db
          .select()
          .from(aiProviders)
          .where(eq(aiProviders.id, nextProviderId))
          .limit(1)
        providerRow = row
      } catch {
        providerRow = undefined
      }
      const builtin = BUILTIN_CHAT_PROVIDERS.find((p) => p.id === nextProviderId)
      if (!nextModelId) {
        nextModelId = (
          providerRow?.configJson?.defaultModel ||
          providerRow?.configJson?.modelIds?.[0] ||
          builtin?.fallbackModels[0]?.id ||
          ''
        ).trim()
      }
      if (!nextModelId) {
        throw new ApiError(400, 'modelId is required when providerId is assigned')
      }
      const runtimeApi = providerRow?.runtimeApi ?? builtin?.runtimeApi
      const meta = enrichModelInfo({
        providerId: nextProviderId,
        runtimeApi,
        modelId: nextModelId,
        fallbackVision: providerRow?.configJson?.visionCapable ?? builtin?.visionCapable,
        fallbackReasoning: providerRow?.configJson?.reasoning,
        reasoningModelPattern: builtin?.reasoningModelPattern,
      })
      const supportedEfforts = meta.supportedEfforts ?? ['off']
      nextEffort = clampEffort(supportedEfforts, rawEffort) ?? supportedEfforts[0] ?? 'off'
      nextSpeed =
        meta.serviceTiers && meta.serviceTiers.includes(rawSpeed) ? rawSpeed : 'standard'
    }

    const nextValues = {
      agentId,
      providerId: nextProviderId,
      modelId: nextModelId,
      effort: nextEffort,
      speed: nextSpeed,
      decisionProviderId:
        body.decisionProviderId !== undefined
          ? body.decisionProviderId
          : (existing?.decisionProviderId ?? null),
      decisionModelId:
        body.decisionModelId !== undefined
          ? body.decisionModelId
          : (existing?.decisionModelId ?? null),
      enabledTools:
        body.enabledTools !== undefined
          ? body.enabledTools
          : existing?.enabledTools && Object.keys(existing.enabledTools).length > 0
            ? existing.enabledTools
            : defaultToolsMap,
      updatedAt: new Date(),
    }

    const [saved] = await db
      .insert(agentConfigs)
      .values(nextValues)
      .onConflictDoUpdate({
        target: agentConfigs.agentId,
        set: {
          providerId: nextValues.providerId,
          modelId: nextValues.modelId,
          effort: nextValues.effort,
          speed: nextValues.speed,
          decisionProviderId: nextValues.decisionProviderId,
          decisionModelId: nextValues.decisionModelId,
          enabledTools: nextValues.enabledTools,
          updatedAt: nextValues.updatedAt,
        },
      })
      .returning()

    // Best-effort notify running agents service
    void callAgentsJson(`/api/agents/${encodeURIComponent(agentId)}`, {
      method: 'PUT',
      body: {
        providerId: nextValues.providerId,
        modelId: nextValues.modelId,
        effort: nextValues.effort,
        speed: nextValues.speed,
        decisionProviderId: nextValues.decisionProviderId,
        decisionModelId: nextValues.decisionModelId,
        enabledTools: nextValues.enabledTools,
      },
      timeoutMs: 3000,
    })

    return apiOk({
      agent: {
        agentId: def.id,
        id: def.id,
        label: def.label,
        description: def.description,
        docId: def.docId,
        requiresVision: Boolean(def.requiresVision),
        defaultTools: def.defaultTools,
        providerId: saved!.providerId,
        modelId: saved!.modelId,
        effort: saved!.effort,
        speed: saved!.speed,
        decisionProviderId: saved!.decisionProviderId,
        decisionModelId: saved!.decisionModelId,
        enabledTools: saved!.enabledTools,
        updatedAt: saved!.updatedAt.toISOString(),
      },
    })
  } catch (err) {
    return handleApiError(err, 'PUT /api/admin/agents/[agentId]')
  }
}
