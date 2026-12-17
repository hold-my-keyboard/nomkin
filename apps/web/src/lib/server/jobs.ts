/**
 * Unified Persistent AI Job Queue — web (SvelteKit) server helpers.
 *
 * Postgres `ai_jobs` is the shared source of truth: the agents service writes live progress
 * (e.g. every `solidify()` run), and the web app lists / streams / retries / cancels jobs here.
 * Other web routes can also track their own async AI work with `createJob` + `appendJobStep` +
 * `completeJob` / `failJob`.
 */
import {
  aiJobs,
  type AiJobEntityType,
  type AiJobStatus,
  type AiJobStep,
  type AiJobType,
} from '@meal-plan/db'
import { and, desc, eq, gt, inArray, lt, notInArray, sql, type SQL } from 'drizzle-orm'
import { callAgentsJson } from './agents-proxy'
import { getDb } from './db'
import { ApiError, isUuid } from './http'
import { householdScope } from './providers'

export type { AiJobEntityType, AiJobStatus, AiJobStep, AiJobType }

export const AI_JOB_TYPES = [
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
] as const satisfies readonly AiJobType[]

export const AI_JOB_STATUSES = ['queued', 'running', 'completed', 'failed', 'canceled'] as const satisfies readonly AiJobStatus[]

export const ACTIVE_JOB_STATUSES: AiJobStatus[] = ['queued', 'running']

/** Jobs that stop reporting progress for this long are marked interrupted (e.g. agents service restarted). */
export const STALE_JOB_MS = 3 * 60 * 1000

export type AiJobRow = typeof aiJobs.$inferSelect

export interface AiJobDTO {
  id: string
  householdId: string | null
  memberId: string | null
  jobType: AiJobType
  status: AiJobStatus
  title: string
  summary: string | null
  progressPct: number
  currentStep: string | null
  steps: AiJobStep[]
  payload: Record<string, unknown>
  result: Record<string, unknown> | null
  errorText: string | null
  conversationId: string | null
  entityType: AiJobEntityType | null
  entityId: string | null
  attempts: number
  href: string | null
  createdAt: string
  startedAt: string | null
  completedAt: string | null
  updatedAt: string
}

export interface AiJobCounts {
  active: number
  queued: number
  running: number
  failed: number
  completed: number
}

export function isTerminalStatus(status: AiJobStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'canceled'
}

/** Deep link to the place in the app where a job's result lives. */
export function jobHref(job: Pick<AiJobRow, 'jobType' | 'entityType' | 'entityId' | 'resultJson' | 'payloadJson'>): string | null {
  const result = (job.resultJson ?? {}) as Record<string, unknown>
  const payload = (job.payloadJson ?? {}) as Record<string, unknown>
  switch (job.entityType ?? null) {
    case 'food_log': {
      const date = typeof result.logDate === 'string' ? result.logDate : typeof payload.logDate === 'string' ? payload.logDate : null
      return date ? `/log?date=${encodeURIComponent(date)}` : '/log'
    }
    case 'product':
      return job.entityId ? `/catalog?product=${encodeURIComponent(job.entityId)}` : '/catalog'
    case 'store':
      return '/stores'
    case 'meal_plan':
      return '/meals'
    case 'recipe':
      return job.entityId ? `/meals/recipes/${encodeURIComponent(job.entityId)}` : '/meals'
    case 'cookbook':
      if (job.jobType === 'hunt_recipes' && !job.entityId) return '/meals?tab=hunt'
      return job.entityId ? `/meals?cookbook=${encodeURIComponent(job.entityId)}` : '/meals'
    case 'dish_family':
      return job.entityId ? `/meals?family=${encodeURIComponent(job.entityId)}` : '/meals'
  }
  switch (job.jobType) {
    case 'solidify_log':
    case 'analyze_meal_photo':
      return '/log'
    case 'research_product':
      return '/catalog'
    case 'scout_stores':
    case 'scout_deals':
      return '/stores'
    case 'generate_meal_plan':
    case 'import_recipe':
    case 'match_recipe_stores':
    case 'promote_recipe':
      return '/meals'
    case 'hunt_recipes':
      return '/meals?tab=hunt'
    default:
      return null
  }
}

export function serializeJob(row: AiJobRow): AiJobDTO {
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
    steps: Array.isArray(row.stepsJson) ? row.stepsJson : [],
    payload: row.payloadJson ?? {},
    result: row.resultJson ?? null,
    errorText: row.errorText ?? null,
    conversationId: row.conversationId ?? null,
    entityType: (row.entityType as AiJobEntityType | null) ?? null,
    entityId: row.entityId ?? null,
    attempts: row.attempts,
    href: jobHref(row),
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  }
}

export function countJobs(jobs: Array<Pick<AiJobDTO, 'status'>>): AiJobCounts {
  const counts: AiJobCounts = { active: 0, queued: 0, running: 0, failed: 0, completed: 0 }
  for (const j of jobs) {
    if (j.status === 'queued') counts.queued++
    if (j.status === 'running') counts.running++
    if (j.status === 'failed') counts.failed++
    if (j.status === 'completed') counts.completed++
  }
  counts.active = counts.queued + counts.running
  return counts
}

/** Pure: append a step, closing any previously-running step (mirrors apps/agents/src/jobs.ts). */
export function applyJobStep(
  steps: AiJobStep[],
  step: { label: string; detail?: string; status?: AiJobStep['status']; meta?: Record<string, unknown> },
  now = Date.now(),
): AiJobStep[] {
  const closed = steps.map((s) => (s.status === 'running' ? { ...s, status: 'done' as const } : s))
  const out: AiJobStep[] = [
    ...closed,
    {
      at: now,
      label: step.label.slice(0, 200),
      status: step.status ?? 'running',
      ...(step.detail ? { detail: step.detail.slice(0, 600) } : {}),
      ...(step.meta ? { meta: step.meta } : {}),
    },
  ]
  return out.length > 60 ? out.slice(out.length - 60) : out
}

function closeSteps(steps: AiJobStep[], status: 'done' | 'error'): AiJobStep[] {
  return steps.map((s) => (s.status === 'running' ? { ...s, status } : s))
}

const notDismissed: SQL = sql`not (${aiJobs.payloadJson} ? 'dismissedAt')`

/** Mark long-silent active jobs as interrupted so the queue never shows zombie spinners. */
export async function reapStaleJobs(householdId: string | null): Promise<void> {
  const cutoff = new Date(Date.now() - STALE_JOB_MS)
  const conds: SQL[] = [inArray(aiJobs.status, ACTIVE_JOB_STATUSES), lt(aiJobs.updatedAt, cutoff)]
  if (householdId) conds.push(eq(aiJobs.householdId, householdId))
  await getDb()
    .update(aiJobs)
    .set({
      status: 'failed',
      errorText: 'Interrupted — the AI service stopped reporting progress. Retry to run it again.',
      currentStep: 'Interrupted',
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(...conds))
}

export async function listHouseholdJobs(
  householdId: string,
  opts?: { limit?: number; statuses?: AiJobStatus[]; jobType?: AiJobType; includeDismissed?: boolean },
): Promise<{ jobs: AiJobDTO[]; counts: AiJobCounts }> {
  await reapStaleJobs(householdId).catch(() => undefined)
  const limit = Math.max(1, Math.min(100, opts?.limit ?? 30))
  const conds: SQL[] = [eq(aiJobs.householdId, householdId)]
  if (opts?.statuses?.length) conds.push(inArray(aiJobs.status, opts.statuses))
  if (opts?.jobType) conds.push(eq(aiJobs.jobType, opts.jobType))
  if (!opts?.includeDismissed) conds.push(notDismissed)

  const db = getDb()
  const [rows, activeRows] = await Promise.all([
    db.select().from(aiJobs).where(and(...conds)).orderBy(desc(aiJobs.createdAt)).limit(limit),
    // Active jobs are always included even if older than the recent window
    db
      .select()
      .from(aiJobs)
      .where(and(eq(aiJobs.householdId, householdId), inArray(aiJobs.status, ACTIVE_JOB_STATUSES)))
      .orderBy(desc(aiJobs.createdAt))
      .limit(50),
  ])
  const byId = new Map<string, AiJobRow>()
  for (const r of [...activeRows, ...rows]) byId.set(r.id, r)
  const jobs = [...byId.values()]
    .filter((r) => !opts?.statuses?.length || opts.statuses.includes(r.status))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map(serializeJob)
  return { jobs, counts: countJobs(jobs) }
}

/** Site-admin view across all households (Background Jobs & Traces tab). */
export async function listAllJobs(opts?: { limit?: number; statuses?: AiJobStatus[]; jobType?: AiJobType }): Promise<AiJobDTO[]> {
  await reapStaleJobs(null).catch(() => undefined)
  const conds: SQL[] = []
  if (opts?.statuses?.length) conds.push(inArray(aiJobs.status, opts.statuses))
  if (opts?.jobType) conds.push(eq(aiJobs.jobType, opts.jobType))
  const rows = await getDb()
    .select()
    .from(aiJobs)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(aiJobs.createdAt))
    .limit(Math.max(1, Math.min(200, opts?.limit ?? 100)))
  return rows.map(serializeJob)
}

export async function listJobsUpdatedSince(householdId: string, since: Date): Promise<AiJobDTO[]> {
  const rows = await getDb()
    .select()
    .from(aiJobs)
    .where(and(eq(aiJobs.householdId, householdId), gt(aiJobs.updatedAt, since)))
    .orderBy(aiJobs.updatedAt)
    .limit(50)
  return rows.map(serializeJob)
}

export async function getJobRow(id: string, householdId: string | null): Promise<AiJobRow | null> {
  if (!isUuid(id)) return null
  const conds: SQL[] = [eq(aiJobs.id, id)]
  if (householdId) conds.push(eq(aiJobs.householdId, householdId))
  const [row] = await getDb().select().from(aiJobs).where(and(...conds)).limit(1)
  return row ?? null
}

export async function requireJobRow(id: string, householdId: string | null): Promise<AiJobRow> {
  if (!isUuid(id)) throw new ApiError(400, 'Invalid job ID')
  const row = await getJobRow(id, householdId)
  if (!row) throw new ApiError(404, 'Job not found')
  return row
}

/* ---------------------------------------------------------------------------
 * Write helpers (usable by any web route that runs async AI work)
 * ------------------------------------------------------------------------- */

export interface CreateJobInput {
  householdId: string
  memberId?: string | null
  jobType: AiJobType
  title: string
  status?: 'queued' | 'running'
  summary?: string | null
  payload?: Record<string, unknown>
  entityType?: AiJobEntityType | null
  entityId?: string | null
  conversationId?: string | null
}

export async function createJob(input: CreateJobInput): Promise<AiJobRow> {
  const now = new Date()
  const running = input.status === 'running'
  const [row] = await getDb()
    .insert(aiJobs)
    .values({
      householdId: input.householdId,
      memberId: isUuid(input.memberId) ? input.memberId : null,
      jobType: input.jobType,
      status: running ? 'running' : 'queued',
      title: input.title.slice(0, 200),
      summary: input.summary ?? null,
      currentStep: running ? 'Starting' : 'Queued',
      stepsJson: running ? applyJobStep([], { label: 'Starting' }) : [],
      payloadJson: input.payload ?? {},
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      conversationId: isUuid(input.conversationId) ? input.conversationId : null,
      attempts: running ? 1 : 0,
      startedAt: running ? now : null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  if (!row) throw new ApiError(500, 'Failed to create job')
  return row
}

async function patchJob(
  id: string,
  mutate: (row: AiJobRow) => Partial<typeof aiJobs.$inferInsert> | null,
  options?: { allowFromTerminal?: boolean },
): Promise<AiJobRow | null> {
  return await getDb().transaction(async (tx) => {
    const [row] = await tx.select().from(aiJobs).where(eq(aiJobs.id, id)).for('update').limit(1)
    if (!row) return null
    const patch = mutate(row)
    if (!patch) return row
    const conds: SQL[] = [eq(aiJobs.id, id)]
    if (!options?.allowFromTerminal) {
      conds.push(notInArray(aiJobs.status, ['canceled', 'completed', 'failed']))
    }
    const [updated] = await tx
      .update(aiJobs)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(...conds))
      .returning()
    return updated ?? row
  })
}

export async function appendJobStep(
  id: string,
  step: { label: string; detail?: string; progressPct?: number; meta?: Record<string, unknown> },
): Promise<AiJobRow | null> {
  return await patchJob(id, (row) => {
    if (isTerminalStatus(row.status)) return null
    return {
      status: 'running',
      startedAt: row.startedAt ?? new Date(),
      attempts: row.status === 'queued' ? row.attempts + 1 : row.attempts,
      currentStep: step.label.slice(0, 200),
      progressPct:
        step.progressPct !== undefined ? Math.max(row.progressPct, Math.min(100, Math.round(step.progressPct))) : row.progressPct,
      stepsJson: applyJobStep(row.stepsJson ?? [], step),
    }
  })
}

export async function completeJob(
  id: string,
  input?: {
    summary?: string | null
    result?: Record<string, unknown> | null
    finalStep?: string
    entityType?: AiJobEntityType | null
    entityId?: string | null
  },
): Promise<AiJobRow | null> {
  return await patchJob(id, (row) => {
    if (row.status === 'canceled') return null
    let steps = closeSteps(row.stepsJson ?? [], 'done')
    if (input?.finalStep) steps = applyJobStep(steps, { label: input.finalStep, status: 'done' })
    return {
      status: 'completed',
      progressPct: 100,
      currentStep: input?.finalStep ?? 'Completed',
      stepsJson: steps,
      summary: input?.summary ?? row.summary,
      resultJson: input?.result ?? row.resultJson,
      entityType: input?.entityType ?? row.entityType,
      entityId: input?.entityId ?? row.entityId,
      errorText: null,
      completedAt: new Date(),
    }
  })
}

export async function failJob(id: string, error: string): Promise<AiJobRow | null> {
  return await patchJob(id, (row) => {
    if (row.status === 'canceled') return null
    return {
      status: 'failed',
      currentStep: 'Failed',
      stepsJson: applyJobStep(closeSteps(row.stepsJson ?? [], 'error'), { label: 'Failed', detail: error, status: 'error' }),
      errorText: error.slice(0, 2000),
      completedAt: new Date(),
    }
  })
}

export async function cancelJob(id: string, householdId: string): Promise<AiJobRow> {
  const row = await requireJobRow(id, householdId)
  if (isTerminalStatus(row.status)) return row
  const updated = await patchJob(row.id, (r) => ({
    status: 'canceled',
    currentStep: 'Canceled',
    stepsJson: applyJobStep(closeSteps(r.stepsJson ?? [], 'error'), { label: 'Canceled by user', status: 'error' }),
    completedAt: new Date(),
  }))
  return updated ?? row
}

/** Hide a finished job from the queue drawer (row is kept for Site Admin traces — never hard-deleted). */
export async function dismissJob(id: string, householdId: string): Promise<AiJobRow> {
  const row = await requireJobRow(id, householdId)
  if (!isTerminalStatus(row.status)) throw new ApiError(409, 'Cancel the job before dismissing it')
  const updated = await patchJob(row.id, (r) => ({
    payloadJson: { ...(r.payloadJson ?? {}), dismissedAt: new Date().toISOString() },
  }))
  return updated ?? row
}

async function triggerSolidify(householdId: string, logId: string): Promise<{ ok: boolean; error?: string }> {
  const res = await callAgentsJson(`/api/solidify/${encodeURIComponent(logId)}`, {
    method: 'POST',
    body: { background: true, scope: householdScope(householdId) },
    timeoutMs: 10_000,
  })
  return res.ok ? { ok: true } : { ok: false, error: res.error }
}

/** Enqueue a new job. `solidify_log` jobs are dispatched to the agents Research & Solidify worker. */
export async function enqueueJob(input: CreateJobInput): Promise<AiJobRow> {
  if (input.jobType === 'solidify_log') {
    const logId = input.entityId ?? (typeof input.payload?.logId === 'string' ? input.payload.logId : null)
    if (!logId || !isUuid(logId)) throw new ApiError(400, 'solidify_log jobs require entityId (food log ID)')
    const [existing] = await getDb()
      .select()
      .from(aiJobs)
      .where(
        and(
          eq(aiJobs.householdId, input.householdId),
          eq(aiJobs.entityType, 'food_log'),
          eq(aiJobs.entityId, logId),
          inArray(aiJobs.status, ACTIVE_JOB_STATUSES),
        ),
      )
      .limit(1)
    const job = existing ?? (await createJob({ ...input, entityType: 'food_log', entityId: logId }))
    const dispatched = await triggerSolidify(input.householdId, logId)
    if (!dispatched.ok) {
      return (await failJob(job.id, dispatched.error ?? 'AI Agents service is unavailable')) ?? job
    }
    return job
  }

  // Other job types: the caller owns execution and reports progress via appendJobStep/completeJob/failJob.
  return await createJob(input)
}

export async function retryJob(id: string, householdId: string): Promise<AiJobRow> {
  const row = await requireJobRow(id, householdId)
  if (!isTerminalStatus(row.status)) throw new ApiError(409, 'Job is still running')

  if (row.jobType === 'solidify_log') {
    const logId = row.entityId ?? (typeof row.payloadJson?.logId === 'string' ? row.payloadJson.logId : null)
    if (!logId) throw new ApiError(400, 'This job has no linked food log to re-research')
    const reset = await patchJob(
      row.id,
      (r) => ({
        status: 'queued',
        progressPct: 0,
        currentStep: 'Queued for retry',
        stepsJson: applyJobStep(r.stepsJson ?? [], { label: `Retry #${r.attempts + 1} queued`, status: 'done' }),
        errorText: null,
        resultJson: null,
        completedAt: null,
        payloadJson: Object.fromEntries(Object.entries(r.payloadJson ?? {}).filter(([k]) => k !== 'dismissedAt')),
      }),
      { allowFromTerminal: true },
    )
    const dispatched = await triggerSolidify(householdId, logId)
    if (!dispatched.ok) {
      return (await failJob(row.id, dispatched.error ?? 'AI Agents service is unavailable')) ?? reset ?? row
    }
    return reset ?? row
  }

  // Generic: ask the agents job router (if it has a retry handler for this job type).
  const res = await callAgentsJson<{ ok: boolean; error?: string }>(
    `/api/jobs/${encodeURIComponent(row.id)}/retry?householdId=${encodeURIComponent(householdId)}`,
    { method: 'POST', timeoutMs: 10_000 },
  )
  if (!res.ok) {
    throw new ApiError(res.status === 404 ? 409 : res.status, res.error ?? 'Retry is not supported for this job type yet')
  }
  return (await getJobRow(row.id, householdId)) ?? row
}
