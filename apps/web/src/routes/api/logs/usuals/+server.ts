import type { RequestHandler } from './$types'
import { requireHousehold } from '$lib/server/auth'
import { getMemberUsuals } from '$lib/server/coach'
import { getDb } from '$lib/server/db'
import { resolveMemberForHousehold } from '$lib/server/food-logs'
import { apiOk, handleApiError } from '$lib/server/http'

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const member = await resolveMemberForHousehold(householdId, user.id, url.searchParams.get('memberId') ?? undefined)
    const limit = Math.max(1, Math.min(16, Number(url.searchParams.get('limit') ?? 8) || 8))
    const db = getDb()
    const usuals = await getMemberUsuals(db, householdId, member.id, limit)
    return apiOk({ memberId: member.id, usuals })
  } catch (err) {
    return handleApiError(err, 'GET /api/logs/usuals')
  }
}
