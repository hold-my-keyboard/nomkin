import type { RequestHandler } from './$types'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth-guards'
import { getAgentsUrl } from '$lib/server/env'
import { handleApiError, parseJsonBody } from '$lib/server/http'
import { proxyUpstreamSse } from '$lib/server/sse'

const HuntStreamRequestSchema = z.object({
  query: z.string().trim().min(2, 'Search query must be at least 2 characters').max(300),
  targetCount: z.number().int().min(1).max(12).default(6),
  usePantry: z.boolean().default(false),
  maxMinutes: z.number().int().min(5).max(300).nullable().optional(),
  maxCalories: z.number().int().min(50).max(3000).nullable().optional(),
  minProteinG: z.number().min(0).max(200).nullable().optional(),
  dietaryTags: z.array(z.string().trim().min(1).max(60)).max(8).optional(),
  equipment: z.array(z.string().trim().min(1).max(60)).max(8).optional(),
  excludeAllergens: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  memberId: z.string().uuid().nullable().optional(),
})

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, HuntStreamRequestSchema)

    const upstreamUrl = `${getAgentsUrl()}/api/recipes/hunt/stream`
    return proxyUpstreamSse({
      url: upstreamUrl,
      method: 'POST',
      body: {
        ...body,
        householdId,
      },
      requestSignal: request.signal,
      timeoutMs: 65_000,
      keepaliveMs: 10_000,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/recipes/hunt/stream')
  }
}
