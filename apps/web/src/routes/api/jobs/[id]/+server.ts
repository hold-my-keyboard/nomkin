import type { RequestHandler } from './$types'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'
import { cancelJob, dismissJob, requireJobRow, retryJob, serializeJob } from '$lib/server/jobs'

const JobActionSchema = z.object({
  action: z.enum(['retry', 'cancel']),
})

/** GET /api/jobs/:id — job detail with full step timeline. */
export const GET: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const row = await requireJobRow(params.id, householdId)
    return apiOk({ job: serializeJob(row) })
  } catch (err) {
    return handleApiError(err, 'GET /api/jobs/[id]')
  }
}

/** POST /api/jobs/:id { action: 'retry' | 'cancel' } */
export const POST: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const { action } = await parseJsonBody(request, JobActionSchema)
    const row = action === 'retry' ? await retryJob(params.id, householdId) : await cancelJob(params.id, householdId)
    return apiOk({ job: serializeJob(row) })
  } catch (err) {
    return handleApiError(err, 'POST /api/jobs/[id]')
  }
}

/** DELETE /api/jobs/:id — dismiss a finished job from the queue drawer (kept for admin traces). */
export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const row = await dismissJob(params.id, householdId)
    return apiOk({ dismissedId: row.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/jobs/[id]')
  }
}
