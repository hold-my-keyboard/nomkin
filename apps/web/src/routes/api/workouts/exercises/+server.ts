import type { RequestHandler } from './$types'
import { exerciseCatalog } from '@meal-plan/db'
import { and, asc, eq, ilike } from 'drizzle-orm'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { apiOk, handleApiError } from '$lib/server/http'

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    await requireHousehold(locals)
    const q = (url.searchParams.get('q') ?? '').trim()
    const category = (url.searchParams.get('category') ?? '').trim()
    const kidOnly = url.searchParams.get('kidFriendly') === 'true'
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') ?? 50) || 50))
    const db = getDb()

    const conds = []
    if (q) conds.push(ilike(exerciseCatalog.name, `%${q}%`))
    if (category) conds.push(eq(exerciseCatalog.category, category))
    if (kidOnly) conds.push(eq(exerciseCatalog.kidFriendly, true))

    const rows = await db
      .select()
      .from(exerciseCatalog)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(exerciseCatalog.category), asc(exerciseCatalog.name))
      .limit(limit)

    return apiOk({ exercises: rows })
  } catch (err) {
    return handleApiError(err, 'GET /api/workouts/exercises')
  }
}
