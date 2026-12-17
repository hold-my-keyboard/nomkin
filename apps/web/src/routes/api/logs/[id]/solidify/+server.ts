import type { RequestHandler } from './$types'
import { aiJobs, foodLogItems, foodLogs } from '@meal-plan/db'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { callAgentsJson } from '$lib/server/agents-proxy'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { hydrateSingleFoodLog } from '$lib/server/food-logs'
import { ApiError, apiOk, handleApiError, isUuid, parseOptionalJsonBody } from '$lib/server/http'
import { householdScope } from '$lib/server/providers'
import { sanitizeSessionOverrides } from '$lib/server/session-overrides'

const SolidifyActionSchema = z.object({
  action: z.enum(['solidify', 'confirm']).optional(),
  confirm: z.boolean().optional(),
  forceReset: z.boolean().optional(),
  sessionOverrides: z.record(z.string(), z.unknown()).optional(),
})

export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    if (!isUuid(params.id)) throw new ApiError(400, 'Invalid food log ID')
    const body = await parseOptionalJsonBody(request, SolidifyActionSchema)
    const safeOverrides = sanitizeSessionOverrides(body.sessionOverrides, { isSiteAdmin: user.isAdmin })
    const db = getDb()

    const [existing] = await db
      .select()
      .from(foodLogs)
      .where(and(eq(foodLogs.id, params.id), eq(foodLogs.householdId, householdId)))
      .limit(1)

    if (!existing) throw new ApiError(404, 'Food log entry not found')

    // Fast 1-click Confirm action: marks parent + all its components verified and clears ambiguity
    if (body.confirm === true || body.action === 'confirm') {
      const confirmed = await db.transaction(async (tx) => {
        const now = new Date()
        await tx
          .update(foodLogItems)
          .set({
            enrichmentStatus: 'verified',
            isAmbiguous: false,
            ambiguityReason: null,
            clarifyingQuestion: null,
            updatedAt: now,
          })
          .where(eq(foodLogItems.foodLogId, params.id))

        const [row] = await tx
          .update(foodLogs)
          .set({
            enrichmentStatus: 'verified',
            hasAmbiguousItems: false,
            updatedAt: now,
          })
          .where(eq(foodLogs.id, params.id))
          .returning()
        return row!
      })

      const hydrated = await hydrateSingleFoodLog(db, confirmed)
      return apiOk({ log: hydrated, confirmed: true })
    }

    // Async background solidification: return 202 + jobId in <100ms!
    const [queued] = await db
      .update(foodLogs)
      .set({
        enrichmentStatus: 'queued',
        updatedAt: new Date(),
      })
      .where(eq(foodLogs.id, params.id))
      .returning()

    // Reuse active deduplicated ai_jobs row or insert a fresh queued job so caller immediately gets jobId
    let jobId: string | null = null
    try {
      const [activeJob] = await db
        .select({ id: aiJobs.id })
        .from(aiJobs)
        .where(
          and(
            eq(aiJobs.entityType, 'food_log'),
            eq(aiJobs.entityId, params.id),
            eq(aiJobs.jobType, 'solidify_log'),
            inArray(aiJobs.status, ['queued', 'running']),
          ),
        )
        .orderBy(desc(aiJobs.createdAt))
        .limit(1)

      if (activeJob) {
        jobId = activeJob.id
      } else {
        const [createdJob] = await db
          .insert(aiJobs)
          .values({
            householdId,
            memberId: existing.memberId,
            jobType: 'solidify_log',
            status: 'queued',
            title: `Researching "${(existing.rawInputText || existing.title).trim().slice(0, 80)}"`,
            progressPct: 0,
            currentStep: 'Queued',
            stepsJson: [],
            payloadJson: {
              logId: params.id,
              rawInputText: existing.rawInputText,
              mealSlot: existing.mealSlot,
              logDate: existing.logDate,
              forceReset: Boolean(body.forceReset),
            },
            entityType: 'food_log',
            entityId: params.id,
          })
          .returning({ id: aiJobs.id })
        jobId = createdJob?.id ?? null
      }
    } catch {
      jobId = null
    }

    const agentRes = await callAgentsJson<Record<string, unknown>>(
      `/api/solidify/${encodeURIComponent(params.id)}`,
      {
        method: 'POST',
        body: {
          background: true,
          householdId,
          scope: householdScope(householdId),
          memberId: existing.memberId,
          forceReset: Boolean(body.forceReset),
          sessionOverrides: safeOverrides,
        },
        timeoutMs: 5_000,
      },
    )

    const returnedJobId =
      typeof agentRes.data?.jobId === 'string' ? agentRes.data.jobId : jobId
    const hydrated = await hydrateSingleFoodLog(db, queued ?? existing)

    return apiOk(
      {
        log: hydrated,
        jobId: returnedJobId,
        status: 'queued',
        triggered: agentRes.ok,
        agentsOffline: Boolean(agentRes.offline),
        agentResult: agentRes.data ?? null,
        note: agentRes.ok
          ? 'Queued — Miso is on it.'
          : (agentRes.error ?? 'Queued — waiting for worker.'),
      },
      202,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/logs/[id]/solidify')
  }
}
