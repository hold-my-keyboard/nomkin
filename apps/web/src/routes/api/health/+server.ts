import type { RequestHandler } from './$types'
import { sql } from 'drizzle-orm'
import { getDb } from '$lib/server/db'
import { apiOk } from '$lib/server/http'

export const GET: RequestHandler = async () => {
  let dbOk = false
  try {
    await getDb().execute(sql`select 1`)
    dbOk = true
  } catch {
    dbOk = false
  }

  return apiOk({
    service: 'meal-plan-web',
    db: dbOk ? 'ok' : 'unavailable',
    timestamp: new Date().toISOString(),
  })
}
