/**
 * Unified Persistent AI Job Queue (agents service side).
 *
 * Every async AI operation (log solidification, product research, meal photo analysis,
 * store/deal scouting, meal plan generation, recipe import) is tracked as an `ai_jobs`
 * row with live step logs, progress, result links and retry/cancel support.
 *
 * Postgres is the source of truth (the web app reads + streams `ai_jobs` directly).
 * When Postgres is unreachable (unit tests / fresh boots) an in-memory mirror is used.
 *
 * Mount the HTTP sub-router in `app.ts`:
 *   app.route('/api/jobs', createJobsRouter({ jobs: solidifier.jobs, solidifier }))
 */
import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, notInArray, type SQL } from 'drizzle-orm'
import { Hono } from 'hono'
import type { SecretScope } from '@meal-plan/ai/secrets'
import {
  aiJobs,
  type AiJobEntityType,
  type AiJobStatus,
  type AiJobStep,
  type AiJobType,
} from '@meal-plan/db'
import { isUuid, type AgentDbRuntime } from './db'
import { parseProviderScope } from './providers'

export type { AiJobEntityType, AiJobStatus, AiJobStep, AiJobType }

export const AI_JOB_TYPES: readonly AiJobType[] = [
  'solidify_log',
  'research_product',
  'analyze_meal_photo',
  'scout_stores',
  'scout_deals',
  'generate_meal_plan',
  'import_recipe',
  'hunt_recipes',
  'match_recipe_stores',
  'promote_recipe',
] as const

export const AI_JOB_STATUSES: readonly AiJobStatus[] = ['queued', 'running', 'completed', 'failed', 'canceled'] as const

export const ACTIVE_JOB_STATUSES: readonly AiJobStatus[] = ['queued', 'running'] as const

export function isTerminalJobStatus(status: AiJobStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'canceled'
}

export interface AiJobRecord {
  id: string
  householdId: string | null
  memberId: string | null
  jobType: AiJobType
  status: AiJobStatus
  title: string
  summary: string | null
  progressPct: number
  currentStep: string | null
  stepsJson: AiJobStep[]
  payloadJson: Record<string, unknown>
  resultJson: Record<string, unknown> | null
  errorText: string | null
  conversationId: string | null
  entityType: AiJobEntityType | null
  entityId: string | null
  attempts: number
  createdAt: Date
  startedAt: Date | null
  completedAt: Date | null
  updatedAt: Date
}

export interface CreateAiJobInput {
  householdId?: string | null
  memberId?: string | null
  jobType: AiJobType
  title: string
  status?: Extract<AiJobStatus, 'queued' | 'running'>
  summary?: string | null
  payload?: Record<string, unknown>
  conversationId?: string | null
  entityType?: AiJobEntityType | null
  entityId?: string | null
  /** When set, an existing queued/running job for the same entity + type is reused instead of duplicated. */
  dedupeByEntity?: boolean
}

export interface AppendJobStepInput {
  label: string
  detail?: string
  status?: AiJobStep['status']
  progressPct?: number
  conversationId?: string | null
  meta?: Record<string, unknown>
}

export interface CompleteAiJobInput {
  summary?: string | null
  result?: Record<string, unknown> | null
  entityType?: AiJobEntityType | null
  entityId?: string | null
  conversationId?: string | null
  finalStep?: string
}

export interface ListAiJobsQuery {
  householdId?: string | null
  statuses?: AiJobStatus[]
  jobType?: AiJobType
  entityType?: AiJobEntityType
  entityId?: string
  limit?: number
}

export type AiJobEvent = { type: 'job'; job: AiJobRecord }

export type AiJobRetryHandler = (job: AiJobRecord) => Promise<void> | void

export interface AiJobManager {
  createAiJob(input: CreateAiJobInput): Promise<AiJobRecord>
  startAiJob(id: string, label?: string): Promise<AiJobRecord | null>
  appendJobStep(id: string, step: AppendJobStepInput): Promise<AiJobRecord | null>
  completeAiJob(id: string, input?: CompleteAiJobInput): Promise<AiJobRecord | null>
  failAiJob(id: string, error: string, detail?: string): Promise<AiJobRecord | null>
  cancelAiJob(id: string, householdId?: string | null): Promise<AiJobRecord | null>
  retryAiJob(id: string, householdId?: string | null): Promise<{ ok: boolean; job: AiJobRecord | null; error?: string }>
  getAiJob(id: string, householdId?: string | null): Promise<AiJobRecord | null>
  listAiJobs(query?: ListAiJobsQuery): Promise<AiJobRecord[]>
  findActiveJobForEntity(entityType: AiJobEntityType, entityId: string, jobType?: AiJobType): Promise<AiJobRecord | null>
  /** True if the job was canceled (checked by long-running workers between stages). */
  isCanceled(id: string): Promise<boolean>
  registerRetryHandler(jobType: AiJobType, handler: AiJobRetryHandler): void
  subscribe(listener: (event: AiJobEvent) => void): () => void
}

const MAX_STEPS = 60
const MAX_TEXT = 2000

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, Math.round(n)))
}

function trimText(text: string | null | undefined, max = MAX_TEXT): string | null {
  if (text === null || text === undefined) return null
  const t = String(text)
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** Pure helper: append a step, closing any previously-running step. Exported for unit tests. */
export function applyJobStep(steps: AiJobStep[], step: AppendJobStepInput, now = Date.now()): AiJobStep[] {
  const closed = steps.map((s) => (s.status === 'running' ? { ...s, status: 'done' as const } : s))
  const next: AiJobStep = {
    at: now,
    label: trimText(step.label, 200) ?? 'Step',
    status: step.status ?? 'running',
    ...(step.detail ? { detail: trimText(step.detail, 600) ?? undefined } : {}),
    ...(step.meta ? { meta: step.meta } : {}),
  }
  const out = [...closed, next]
  return out.length > MAX_STEPS ? out.slice(out.length - MAX_STEPS) : out
}

/** Pure helper: mark all running steps finished with the given status. */
export function closeJobSteps(steps: AiJobStep[], status: 'done' | 'error'): AiJobStep[] {
  return steps.map((s) => (s.status === 'running' ? { ...s, status } : s))
}

function rowToRecord(row: typeof aiJobs.$inferSelect): AiJobRecord {
  return {
    id: row.id,
    householdId: row.householdId ?? null,
    memberId: row.memberId ?? null,
    jobType: row.jobType,
    status: row.status,
    title: row.title,
    summary: row.summary ?? null,
    progressPct: row.progressPct,
    currentStep: row.currentStep ?? null,
    stepsJson: Array.isArray(row.stepsJson) ? row.stepsJson : [],
    payloadJson: row.payloadJson ?? {},
    resultJson: row.resultJson ?? null,
    errorText: row.errorText ?? null,
    conversationId: row.conversationId ?? null,
    entityType: (row.entityType as AiJobEntityType | null) ?? null,
    entityId: row.entityId ?? null,
    attempts: row.attempts,
    createdAt: row.createdAt,
    startedAt: row.startedAt ?? null,
    completedAt: row.completedAt ?? null,
    updatedAt: row.updatedAt,
  }
}

export function createAiJobManager(params: { dbRuntime: AgentDbRuntime }): AiJobManager {
  const { dbRuntime } = params
  const memory = new Map<string, AiJobRecord>()
  const listeners = new Set<(event: AiJobEvent) => void>()
  const retryHandlers = new Map<AiJobType, AiJobRetryHandler>()

  function emit(job: AiJobRecord | null): AiJobRecord | null {
    if (!job) return job
    memory.set(job.id, job)
    // Keep the memory mirror bounded
    if (memory.size > 500) {
      const oldest = [...memory.values()].sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
      for (const j of oldest.slice(0, memory.size - 500)) memory.delete(j.id)
    }
    for (const listener of listeners) {
      try {
        listener({ type: 'job', job })
      } catch {
        // listener errors never break the worker
      }
    }
    return job
  }

  async function getAiJob(id: string, householdId?: string | null): Promise<AiJobRecord | null> {
    const fromDb = await dbRuntime.runSafe<AiJobRecord | null | undefined>(
      async (db) => {
        if (!isUuid(id)) return undefined
        const [row] = await db.select().from(aiJobs).where(eq(aiJobs.id, id)).limit(1)
        return row ? rowToRecord(row) : null
      },
      () => undefined,
    )
    const job = fromDb === undefined ? (memory.get(id) ?? null) : (fromDb ?? memory.get(id) ?? null)
    if (!job) return null
    if (householdId !== undefined && householdId !== null && job.householdId !== householdId) return null
    return job
  }

  /** Read-modify-write a job atomically and persist the patch without clobbering terminal states. */
  async function patchJob(
    id: string,
    mutate: (job: AiJobRecord) => Partial<AiJobRecord> | null,
    options?: { allowFromTerminal?: boolean },
  ): Promise<AiJobRecord | null> {
    const dbAttempt = await dbRuntime.runSafe<AiJobRecord | null | undefined>(
      async (db) => {
        if (!isUuid(id)) return undefined
        return await db.transaction(async (tx) => {
          const [row] = await tx.select().from(aiJobs).where(eq(aiJobs.id, id)).for('update').limit(1)
          if (!row) return null
          const current = rowToRecord(row)
          const patch = mutate(current)
          if (!patch) return current
          const now = new Date()
          const next: AiJobRecord = { ...current, ...patch, updatedAt: now }
          const conds: SQL[] = [eq(aiJobs.id, id)]
          if (!options?.allowFromTerminal) {
            conds.push(notInArray(aiJobs.status, ['canceled', 'completed', 'failed']))
          }
          const [updated] = await tx
            .update(aiJobs)
            .set({
              status: next.status,
              summary: next.summary,
              progressPct: next.progressPct,
              currentStep: next.currentStep,
              stepsJson: next.stepsJson,
              resultJson: next.resultJson,
              errorText: next.errorText,
              conversationId: isUuid(next.conversationId) ? next.conversationId : null,
              entityType: next.entityType,
              entityId: next.entityId,
              attempts: next.attempts,
              startedAt: next.startedAt,
              completedAt: next.completedAt,
              updatedAt: now,
            })
            .where(and(...conds))
            .returning()
          return updated ? rowToRecord(updated) : current
        })
      },
      () => undefined,
    )

    if (dbAttempt !== undefined) {
      return emit(dbAttempt)
    }

    const current = memory.get(id) ?? null
    if (!current) return null
    const patch = mutate(current)
    if (!patch) return current
    const next: AiJobRecord = { ...current, ...patch, updatedAt: new Date() }
    return emit(next)
  }

  async function findActiveJobForEntity(
    entityType: AiJobEntityType,
    entityId: string,
    jobType?: AiJobType,
  ): Promise<AiJobRecord | null> {
    const fromDb = await dbRuntime.runSafe<AiJobRecord | null | undefined>(
      async (db) => {
        const conds: SQL[] = [
          eq(aiJobs.entityType, entityType),
          eq(aiJobs.entityId, entityId),
          inArray(aiJobs.status, [...ACTIVE_JOB_STATUSES]),
        ]
        if (jobType) conds.push(eq(aiJobs.jobType, jobType))
        const [row] = await db
          .select()
          .from(aiJobs)
          .where(and(...conds))
          .orderBy(desc(aiJobs.createdAt))
          .limit(1)
        return row ? rowToRecord(row) : null
      },
      () => undefined,
    )
    if (fromDb !== undefined) return fromDb
    return (
      [...memory.values()]
        .filter(
          (j) =>
            j.entityType === entityType &&
            j.entityId === entityId &&
            (!jobType || j.jobType === jobType) &&
            ACTIVE_JOB_STATUSES.includes(j.status),
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null
    )
  }

  async function createAiJob(input: CreateAiJobInput): Promise<AiJobRecord> {
    if (input.dedupeByEntity && input.entityType && input.entityId) {
      const existing = await findActiveJobForEntity(input.entityType, input.entityId, input.jobType)
      if (existing) return existing
    }

    const now = new Date()
    const status = input.status ?? 'queued'
    const record: AiJobRecord = {
      id: randomUUID(),
      householdId: isUuid(input.householdId) ? input.householdId : null,
      memberId: isUuid(input.memberId) ? input.memberId : null,
      jobType: input.jobType,
      status,
      title: trimText(input.title, 200) ?? 'AI Job',
      summary: trimText(input.summary ?? null),
      progressPct: 0,
      currentStep: status === 'running' ? 'Starting' : 'Queued',
      stepsJson: [],
      payloadJson: input.payload ?? {},
      resultJson: null,
      errorText: null,
      conversationId: isUuid(input.conversationId) ? input.conversationId : null,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      attempts: status === 'running' ? 1 : 0,
      createdAt: now,
      startedAt: status === 'running' ? now : null,
      completedAt: null,
      updatedAt: now,
    }

    await dbRuntime.runSafe(
      async (db) => {
        await db.insert(aiJobs).values({
          id: record.id,
          householdId: record.householdId,
          memberId: record.memberId,
          jobType: record.jobType,
          status: record.status,
          title: record.title,
          summary: record.summary,
          progressPct: record.progressPct,
          currentStep: record.currentStep,
          stepsJson: record.stepsJson,
          payloadJson: record.payloadJson,
          resultJson: null,
          errorText: null,
          conversationId: record.conversationId,
          entityType: record.entityType,
          entityId: record.entityId,
          attempts: record.attempts,
          createdAt: now,
          startedAt: record.startedAt,
          updatedAt: now,
        })
      },
      () => undefined,
    )
    emit(record)
    return record
  }

  async function startAiJob(id: string, label = 'Starting'): Promise<AiJobRecord | null> {
    return await patchJob(id, (job) => {
      if (job.status === 'canceled') return null
      const now = new Date()
      return {
        status: 'running',
        startedAt: job.status === 'running' && job.startedAt ? job.startedAt : now,
        completedAt: null,
        errorText: null,
        attempts: job.status === 'running' ? Math.max(1, job.attempts) : job.attempts + 1,
        currentStep: label,
        progressPct: Math.max(job.progressPct, 3),
        stepsJson: applyJobStep(job.stepsJson, { label }),
      }
    })
  }

  async function appendJobStep(id: string, step: AppendJobStepInput): Promise<AiJobRecord | null> {
    return await patchJob(id, (job) => {
      if (isTerminalJobStatus(job.status)) return null
      return {
        status: 'running',
        startedAt: job.startedAt ?? new Date(),
        currentStep: trimText(step.label, 200),
        progressPct: step.progressPct !== undefined ? clampPct(Math.max(job.progressPct, step.progressPct)) : job.progressPct,
        stepsJson: applyJobStep(job.stepsJson, step),
        ...(step.conversationId && isUuid(step.conversationId) ? { conversationId: step.conversationId } : {}),
      }
    })
  }

  async function completeAiJob(id: string, input?: CompleteAiJobInput): Promise<AiJobRecord | null> {
    return await patchJob(id, (job) => {
      if (job.status === 'canceled') return null
      let steps = closeJobSteps(job.stepsJson, 'done')
      if (input?.finalStep) steps = applyJobStep(steps, { label: input.finalStep, status: 'done' })
      return {
        status: 'completed',
        progressPct: 100,
        currentStep: input?.finalStep ?? 'Completed',
        stepsJson: steps,
        summary: trimText(input?.summary ?? job.summary),
        resultJson: input?.result ?? job.resultJson,
        errorText: null,
        entityType: input?.entityType ?? job.entityType,
        entityId: input?.entityId ?? job.entityId,
        conversationId: input?.conversationId && isUuid(input.conversationId) ? input.conversationId : job.conversationId,
        completedAt: new Date(),
      }
    })
  }

  async function failAiJob(id: string, error: string, detail?: string): Promise<AiJobRecord | null> {
    return await patchJob(id, (job) => {
      if (job.status === 'canceled') return null
      const steps = applyJobStep(closeJobSteps(job.stepsJson, 'error'), {
        label: 'Failed',
        detail: detail ?? error,
        status: 'error',
      })
      return {
        status: 'failed',
        currentStep: 'Failed',
        stepsJson: steps,
        errorText: trimText(error),
        completedAt: new Date(),
      }
    })
  }

  async function cancelAiJob(id: string, householdId?: string | null): Promise<AiJobRecord | null> {
    const job = await getAiJob(id, householdId)
    if (!job) return null
    if (isTerminalJobStatus(job.status)) return job
    return await patchJob(id, (j) => ({
      status: 'canceled',
      currentStep: 'Canceled',
      stepsJson: applyJobStep(closeJobSteps(j.stepsJson, 'error'), { label: 'Canceled by user', status: 'error' }),
      completedAt: new Date(),
    }))
  }

  async function retryAiJob(
    id: string,
    householdId?: string | null,
  ): Promise<{ ok: boolean; job: AiJobRecord | null; error?: string }> {
    const job = await getAiJob(id, householdId)
    if (!job) return { ok: false, job: null, error: 'Job not found' }
    if (!isTerminalJobStatus(job.status)) return { ok: false, job, error: 'Job is still active' }
    const handler = retryHandlers.get(job.jobType)
    if (!handler) return { ok: false, job, error: `No retry handler registered for "${job.jobType}" jobs` }

    const reset = await patchJob(
      id,
      (j) => ({
        status: 'queued',
        progressPct: 0,
        currentStep: 'Queued for retry',
        stepsJson: applyJobStep(j.stepsJson, { label: `Retry #${j.attempts + 1} queued`, status: 'done' }),
        errorText: null,
        resultJson: null,
        completedAt: null,
      }),
      { allowFromTerminal: true },
    )
    try {
      await handler(reset ?? job)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const failed = await failAiJob(id, msg)
      return { ok: false, job: failed, error: msg }
    }
    return { ok: true, job: await getAiJob(id) }
  }

  async function listAiJobs(query?: ListAiJobsQuery): Promise<AiJobRecord[]> {
    const limit = Math.max(1, Math.min(200, query?.limit ?? 50))
    const fromDb = await dbRuntime.runSafe<AiJobRecord[] | undefined>(
      async (db) => {
        const conds: SQL[] = []
        if (query?.householdId) {
          if (!isUuid(query.householdId)) return []
          conds.push(eq(aiJobs.householdId, query.householdId))
        }
        if (query?.statuses?.length) conds.push(inArray(aiJobs.status, query.statuses))
        if (query?.jobType) conds.push(eq(aiJobs.jobType, query.jobType))
        if (query?.entityType) conds.push(eq(aiJobs.entityType, query.entityType))
        if (query?.entityId) conds.push(eq(aiJobs.entityId, query.entityId))
        const rows = await db
          .select()
          .from(aiJobs)
          .where(conds.length ? and(...conds) : undefined)
          .orderBy(desc(aiJobs.createdAt))
          .limit(limit)
        return rows.map(rowToRecord)
      },
      () => undefined,
    )
    if (fromDb !== undefined) return fromDb
    return [...memory.values()]
      .filter(
        (j) =>
          (!query?.householdId || j.householdId === query.householdId) &&
          (!query?.statuses?.length || query.statuses.includes(j.status)) &&
          (!query?.jobType || j.jobType === query.jobType) &&
          (!query?.entityType || j.entityType === query.entityType) &&
          (!query?.entityId || j.entityId === query.entityId),
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
  }

  async function isCanceled(id: string): Promise<boolean> {
    const job = await getAiJob(id)
    return job?.status === 'canceled'
  }

  return {
    createAiJob,
    startAiJob,
    appendJobStep,
    completeAiJob,
    failAiJob,
    cancelAiJob,
    retryAiJob,
    getAiJob,
    listAiJobs,
    findActiveJobForEntity,
    isCanceled,
    registerRetryHandler(jobType, handler) {
      retryHandlers.set(jobType, handler)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/* ============================================================================
 * HTTP SUB-ROUTER — mount at `/api/jobs`
 * ============================================================================ */

export interface JobsRouterOptions {
  jobs: AiJobManager
  /** Optional: lets `POST /api/jobs` enqueue `solidify_log` jobs directly. */
  solidifier?: { enqueue(logId: string, scope?: SecretScope, options?: { forceReset?: boolean }): void }
  /** Optional: lets `POST /api/jobs` trigger background `match_recipe_stores` jobs directly. */
  storeMatcher?: {
    matchRecipe(req: {
      recipeId: string
      householdId: string
      memberId?: string | null
      force?: boolean
      allowResearch?: boolean
      backgroundStep2?: boolean
    }): Promise<unknown>
  }
}

function serializeJob(job: AiJobRecord) {
  return {
    ...job,
    createdAt: job.createdAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    completedAt: job.completedAt?.toISOString() ?? null,
    updatedAt: job.updatedAt.toISOString(),
  }
}

function parseStatuses(raw: string | undefined): AiJobStatus[] | undefined {
  if (!raw) return undefined
  if (raw === 'active') return [...ACTIVE_JOB_STATUSES]
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is AiJobStatus => (AI_JOB_STATUSES as readonly string[]).includes(s))
  return list.length ? list : undefined
}

export function createJobsRouter(options: JobsRouterOptions): Hono {
  const { jobs, solidifier, storeMatcher } = options
  const router = new Hono()

  router.get('/', async (c) => {
    const householdId = c.req.query('householdId') || undefined
    const jobType = c.req.query('jobType') as AiJobType | undefined
    const list = await jobs.listAiJobs({
      householdId,
      statuses: parseStatuses(c.req.query('status')),
      jobType: jobType && AI_JOB_TYPES.includes(jobType) ? jobType : undefined,
      limit: Number(c.req.query('limit') ?? 50) || 50,
    })
    return c.json({
      ok: true,
      jobs: list.map(serializeJob),
      counts: {
        active: list.filter((j) => !isTerminalJobStatus(j.status)).length,
        failed: list.filter((j) => j.status === 'failed').length,
      },
    })
  })

  router.post('/', async (c) => {
    const body = (await c.req.json().catch(() => null)) as Partial<CreateAiJobInput> & {
      scope?: string
    } | null
    if (!body || !body.jobType || !AI_JOB_TYPES.includes(body.jobType) || !body.title) {
      return c.json({ ok: false, error: 'jobType and title are required' }, 400)
    }
    if (body.jobType === 'solidify_log') {
      const logId = (body.entityId ?? (body.payload?.logId as string | undefined)) || undefined
      if (!logId) return c.json({ ok: false, error: 'solidify_log jobs need entityId (food log ID)' }, 400)
      if (!solidifier) return c.json({ ok: false, error: 'Solidifier not available' }, 503)
      const job = await jobs.createAiJob({
        ...body,
        jobType: 'solidify_log',
        title: body.title,
        entityType: 'food_log',
        entityId: logId,
        dedupeByEntity: true,
      })
      let parsedScope: SecretScope | undefined
      if (body.scope !== undefined && body.scope !== null) {
        try {
          parsedScope = parseProviderScope(body.scope)
        } catch (err) {
          return c.json({ ok: false, error: err instanceof Error ? err.message : 'Invalid provider scope' }, 400)
        }
      }
      solidifier.enqueue(logId, parsedScope, {
        forceReset: Boolean(body.payload?.forceReset),
      })
      return c.json({ ok: true, job: serializeJob(job) }, 202)
    }
    if (body.jobType === 'match_recipe_stores' && storeMatcher) {
      const recipeId = (body.entityId ?? (body.payload?.recipeId as string | undefined)) || undefined
      const householdId = (body.householdId ?? (body.payload?.householdId as string | undefined)) || undefined
      if (!recipeId || !householdId) {
        return c.json({ ok: false, error: 'match_recipe_stores jobs need entityId (recipeId) and householdId' }, 400)
      }
      const job = await jobs.createAiJob({
        ...body,
        householdId,
        jobType: 'match_recipe_stores',
        title: body.title,
        entityType: 'recipe',
        entityId: recipeId,
        dedupeByEntity: true,
      })
      void storeMatcher.matchRecipe({
        recipeId,
        householdId,
        memberId: body.memberId ?? null,
        force: Boolean(body.payload?.force),
        allowResearch: body.payload?.allowResearch !== false,
        backgroundStep2: true,
      })
      return c.json({ ok: true, job: serializeJob(job) }, 202)
    }
    const job = await jobs.createAiJob({ ...body, jobType: body.jobType, title: body.title })
    return c.json({ ok: true, job: serializeJob(job) }, 201)
  })

  router.get('/:id', async (c) => {
    const job = await jobs.getAiJob(c.req.param('id'), c.req.query('householdId') || undefined)
    if (!job) return c.json({ ok: false, error: 'Job not found' }, 404)
    return c.json({ ok: true, job: serializeJob(job) })
  })

  router.post('/:id/retry', async (c) => {
    const res = await jobs.retryAiJob(c.req.param('id'), c.req.query('householdId') || undefined)
    if (!res.job) return c.json({ ok: false, error: res.error ?? 'Job not found' }, 404)
    return c.json({ ok: res.ok, job: serializeJob(res.job), error: res.error }, res.ok ? 200 : 409)
  })

  router.post('/:id/cancel', async (c) => {
    const job = await jobs.cancelAiJob(c.req.param('id'), c.req.query('householdId') || undefined)
    if (!job) return c.json({ ok: false, error: 'Job not found' }, 404)
    return c.json({ ok: true, job: serializeJob(job) })
  })

  router.get('/stream/events', (c) => {
    const householdId = c.req.query('householdId') || undefined
    const encoder = new TextEncoder()
    let unsubscribe: (() => void) | null = null
    let heartbeat: ReturnType<typeof setInterval> | null = null
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enqueue = (chunk: string) => {
          try {
            controller.enqueue(encoder.encode(chunk))
          } catch {
            unsubscribe?.()
            if (heartbeat) clearInterval(heartbeat)
          }
        }
        enqueue(': connected\n\n')
        unsubscribe = jobs.subscribe((ev) => {
          if (householdId && ev.job.householdId !== householdId) return
          enqueue(`event: job\ndata: ${JSON.stringify(serializeJob(ev.job))}\n\n`)
        })
        heartbeat = setInterval(() => enqueue(': keepalive\n\n'), 2500)
      },
      cancel() {
        unsubscribe?.()
        if (heartbeat) clearInterval(heartbeat)
      },
    })
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    })
  })

  return router
}
