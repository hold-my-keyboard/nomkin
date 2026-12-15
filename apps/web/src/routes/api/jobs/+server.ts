import type { RequestHandler } from './$types'
import { z } from 'zod'
import { requireHousehold, requireSiteAdmin } from '$lib/server/auth'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import {
  AI_JOB_STATUSES,
  AI_JOB_TYPES,
  ACTIVE_JOB_STATUSES,
  countJobs,
  enqueueJob,
  listAllJobs,
  listHouseholdJobs,
  serializeJob,
  type AiJobStatus,
  type AiJobType,
} from '$lib/server/jobs'

const EnqueueJobSchema = z.object({
  jobType: z.enum(AI_JOB_TYPES),
  title: z.string().trim().min(1).max(200),
  memberId: z.string().uuid().nullable().optional(),
  summary: z.string().max(2000).nullable().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  entityType: z
    .enum(['food_log', 'product', 'store', 'meal_plan', 'recipe', 'cookbook', 'dish_family'])
    .nullable()
    .optional(),
  entityId: z.string().trim().min(1).max(200).nullable().optional(),
  conversationId: z.string().uuid().nullable().optional(),
  status: z.enum(['queued', 'running']).optional(),
})

function parseStatuses(raw: string | null): AiJobStatus[] | undefined {
  if (!raw) return undefined
  if (raw === 'active') return ACTIVE_JOB_STATUSES
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is AiJobStatus => (AI_JOB_STATUSES as readonly string[]).includes(s))
  return list.length ? list : undefined
}

function parseJobType(raw: string | null): AiJobType | undefined {
  return raw && (AI_JOB_TYPES as readonly string[]).includes(raw) ? (raw as AiJobType) : undefined
}

/** GET /api/jobs — household active + recent jobs with counts. `?all=1` (site admins) lists every household. */
export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const limit = Number(url.searchParams.get('limit') ?? 30) || 30
    const statuses = parseStatuses(url.searchParams.get('status'))
    const jobType = parseJobType(url.searchParams.get('jobType'))

    if (url.searchParams.get('all') === '1') {
      requireSiteAdmin(locals)
      const jobs = await listAllJobs({ limit, statuses, jobType })
      return apiOk({ jobs, counts: countJobs(jobs) })
    }

    const { householdId } = await requireHousehold(locals)
    const { jobs, counts } = await listHouseholdJobs(householdId, { limit, statuses, jobType })
    return apiOk({ jobs, counts })
  } catch (err) {
    return handleApiError(err, 'GET /api/jobs')
  }
}

/** POST /api/jobs — enqueue a tracked AI job (solidify_log jobs are dispatched to the agents worker). */
export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, EnqueueJobSchema)
    const job = await enqueueJob({ ...body, householdId })
    return apiOk({ job: serializeJob(job) }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/jobs')
  }
}
