import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema'

export * from './schema'
export * from './meilisearch'
export * from './seed-taxonomy'
export * from './seed-exercises'

export function createDb(databaseUrl?: string) {
  const url = databaseUrl ?? process.env.DATABASE_URL ?? 'postgres://mealplan:mealplan_dev@localhost:5435/mealplan'
  const sql = postgres(url, {
    max: 10,
    idle_timeout: 20,
    connect_timeout: 10,
    max_lifetime: 1800,
  })
  const db = drizzle(sql, { schema })
  return { db, sql }
}

export type MealPlanDb = ReturnType<typeof createDb>['db']
