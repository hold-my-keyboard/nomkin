import type { RequestHandler } from './$types'
import { requireHousehold } from '$lib/server/auth'
import { buildDeterministicBriefing } from '$lib/server/coach'
import {
  getTodayDateString,
  isPediatricMember,
  resolveHouseholdTimeZone,
} from '$lib/server/companion'
import { getDb } from '$lib/server/db'
import { resolveMemberForHousehold } from '$lib/server/food-logs'
import { apiOk, handleApiError } from '$lib/server/http'

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const member = await resolveMemberForHousehold(householdId, user.id, url.searchParams.get('memberId') ?? undefined)
    const db = getDb()
    const tz = await resolveHouseholdTimeZone(db, householdId)
    const today = getTodayDateString(tz)
    const isChild = isPediatricMember(member)

    const briefing = await buildDeterministicBriefing({
      db,
      householdId,
      memberId: member.id,
      memberName: member.displayName,
      todayDate: today,
      calorieTarget: member.dailyCalorieTarget ?? (isChild ? 1600 : 2000),
      proteinTargetG: member.dailyProteinTargetG ?? (isChild ? 45 : 140),
      fiberTargetG: member.dailyFiberTargetG ?? (isChild ? 15 : 32),
      isChild,
    })

    return apiOk({ memberId: member.id, isChild, briefing })
  } catch (err) {
    return handleApiError(err, 'GET /api/coach/briefing')
  }
}
