/**
 * Typed client for the Unified AI Job Queue (`/api/jobs*`).
 * Kept separate from `$lib/client/api.ts` on purpose.
 */

export type AiJobType =
  | 'solidify_log'
  | 'research_product'
  | 'analyze_meal_photo'
  | 'scout_stores'
  | 'scout_deals'
  | 'generate_meal_plan'
  | 'import_recipe'
  | 'hunt_recipes'
  | 'match_recipe_stores'
  | 'promote_recipe'

export type AiJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'canceled'

export type AiJobEntityType =
  | 'food_log'
  | 'product'
  | 'store'
  | 'meal_plan'
  | 'recipe'
  | 'cookbook'
  | 'dish_family'

export interface AiJobStepDTO {
  at: number
  label: string
  detail?: string
  status: 'running' | 'done' | 'error'
  meta?: Record<string, unknown>
}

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
  steps: AiJobStepDTO[]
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

export interface AiJobCountsDTO {
  active: number
  queued: number
  running: number
  failed: number
  completed: number
}

export interface EnqueueJobInput {
  jobType: AiJobType
  title: string
  memberId?: string | null
  summary?: string | null
  payload?: Record<string, unknown>
  entityType?: AiJobEntityType | null
  entityId?: string | null
  conversationId?: string | null
}

export const JOB_TYPE_LABELS: Record<AiJobType, string> = {
  solidify_log: 'Food log research',
  research_product: 'Product research',
  analyze_meal_photo: 'Meal photo analysis',
  scout_stores: 'Store discovery',
  scout_deals: 'Deal scouting',
  generate_meal_plan: 'Meal plan',
  import_recipe: 'Recipe import',
  hunt_recipes: 'Recipe discovery',
  match_recipe_stores: 'Local store matching',
  promote_recipe: 'Promote to Global',
}

export function jobTargetLink(
  job: Pick<AiJobDTO, 'jobType' | 'entityType' | 'entityId' | 'href'>,
): { href: string; label: string } | null {
  if (job.entityType === 'recipe' && job.entityId) {
    return { href: `/meals/recipes/${encodeURIComponent(job.entityId)}`, label: 'View recipe' }
  }
  if (job.entityType === 'cookbook' && job.entityId) {
    return { href: `/meals?cookbook=${encodeURIComponent(job.entityId)}`, label: 'View cookbook' }
  }
  if (job.entityType === 'dish_family' && job.entityId) {
    return { href: `/meals?family=${encodeURIComponent(job.entityId)}`, label: 'View category' }
  }
  if (job.href) {
    const label =
      job.entityType === 'food_log'
        ? 'View food log'
        : job.entityType === 'product'
          ? 'View product'
          : job.entityType === 'store'
            ? 'View stores'
            : 'Open'
    return { href: job.href, label }
  }
  return null
}

export function isActiveJob(job: Pick<AiJobDTO, 'status'>): boolean {
  return job.status === 'queued' || job.status === 'running'
}

export function countJobs(jobs: Array<Pick<AiJobDTO, 'status'>>): AiJobCountsDTO {
  const c: AiJobCountsDTO = { active: 0, queued: 0, running: 0, failed: 0, completed: 0 }
  for (const j of jobs) {
    if (j.status === 'queued') c.queued++
    else if (j.status === 'running') c.running++
    else if (j.status === 'failed') c.failed++
    else if (j.status === 'completed') c.completed++
  }
  c.active = c.queued + c.running
  return c
}

/** Merge a live job update into a list (newest first), replacing any stale copy. */
export function mergeJob(list: AiJobDTO[], job: AiJobDTO): AiJobDTO[] {
  const idx = list.findIndex((j) => j.id === job.id)
  if (idx === -1) return [job, ...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const existing = list[idx]!
  if (existing.updatedAt > job.updatedAt) return list
  const next = list.slice()
  next[idx] = job
  return next
}

export class JobsApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'JobsApiError'
    this.status = status
  }
}

async function jobsRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const res = await fetch(path, { credentials: 'include', ...init, headers })
  const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok || payload.ok === false) {
    throw new JobsApiError(typeof payload.error === 'string' ? payload.error : `Request failed (${res.status})`, res.status)
  }
  return payload as T
}

export const jobsApi = {
  async list(params?: { status?: 'active' | AiJobStatus; limit?: number; jobType?: AiJobType; all?: boolean }) {
    const qs = new URLSearchParams()
    if (params?.status) qs.set('status', params.status)
    if (params?.limit) qs.set('limit', String(params.limit))
    if (params?.jobType) qs.set('jobType', params.jobType)
    if (params?.all) qs.set('all', '1')
    const q = qs.toString()
    return await jobsRequest<{ ok: true; jobs: AiJobDTO[]; counts: AiJobCountsDTO }>(`/api/jobs${q ? `?${q}` : ''}`)
  },

  async get(id: string) {
    const res = await jobsRequest<{ ok: true; job: AiJobDTO }>(`/api/jobs/${encodeURIComponent(id)}`)
    return res.job
  },

  async enqueue(input: EnqueueJobInput) {
    const res = await jobsRequest<{ ok: true; job: AiJobDTO }>('/api/jobs', {
      method: 'POST',
      body: JSON.stringify(input),
    })
    return res.job
  },

  async retry(id: string) {
    const res = await jobsRequest<{ ok: true; job: AiJobDTO }>(`/api/jobs/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: JSON.stringify({ action: 'retry' }),
    })
    return res.job
  },

  async cancel(id: string) {
    const res = await jobsRequest<{ ok: true; job: AiJobDTO }>(`/api/jobs/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: JSON.stringify({ action: 'cancel' }),
    })
    return res.job
  },

  async dismiss(id: string) {
    await jobsRequest<{ ok: true; dismissedId: string }>(`/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  /**
   * Live SSE subscription. Falls back to 5s polling if EventSource is unavailable or keeps failing.
   * Returns an unsubscribe function.
   */
  subscribe(handlers: {
    onSnapshot?: (data: { jobs: AiJobDTO[]; counts: AiJobCountsDTO }) => void
    onJob?: (job: AiJobDTO) => void
    onStatus?: (status: 'live' | 'reconnecting' | 'polling') => void
  }): () => void {
    let stopped = false
    let source: EventSource | null = null
    let pollTimer: ReturnType<typeof setInterval> | null = null
    let failures = 0

    const startPolling = () => {
      if (pollTimer || stopped) return
      handlers.onStatus?.('polling')
      const tick = () => {
        void jobsApi
          .list({ limit: 30 })
          .then((res) => handlers.onSnapshot?.({ jobs: res.jobs, counts: res.counts }))
          .catch(() => {})
      }
      tick()
      pollTimer = setInterval(tick, 5000)
    }

    const connect = () => {
      if (stopped) return
      if (typeof EventSource === 'undefined') {
        startPolling()
        return
      }
      source = new EventSource('/api/jobs/stream', { withCredentials: true })
      source.addEventListener('open', () => {
        failures = 0
        handlers.onStatus?.('live')
      })
      source.addEventListener('snapshot', (ev) => {
        try {
          handlers.onSnapshot?.(JSON.parse((ev as MessageEvent<string>).data))
        } catch {
          // ignore malformed frame
        }
      })
      source.addEventListener('job', (ev) => {
        try {
          handlers.onJob?.(JSON.parse((ev as MessageEvent<string>).data) as AiJobDTO)
        } catch {
          // ignore malformed frame
        }
      })
      source.addEventListener('error', () => {
        failures++
        if (failures >= 5) {
          source?.close()
          source = null
          startPolling()
        } else {
          handlers.onStatus?.('reconnecting')
        }
      })
    }

    connect()

    return () => {
      stopped = true
      source?.close()
      source = null
      if (pollTimer) clearInterval(pollTimer)
      pollTimer = null
    }
  },
}
