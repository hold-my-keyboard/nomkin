import { execFileSync } from 'node:child_process'
import { getTestDb, sql } from './db'

export const WEB_URL = process.env.E2E_WEB_URL ?? 'http://localhost:5173'
export const AGENTS_URL = process.env.E2E_AGENTS_URL ?? 'http://localhost:4100'
export const BROWSER_URL = process.env.E2E_BROWSER_URL ?? 'http://localhost:4200'
export const MEILI_URL = process.env.MEILISEARCH_URL ?? 'http://localhost:7700'
export const MEILI_KEY = process.env.MEILISEARCH_MASTER_KEY ?? 'mealplan_meili_dev_key'

export const DESKTOP_VIEWPORT = { width: 1440, height: 900 } as const
export const MOBILE_VIEWPORT = { width: 390, height: 844 } as const

export const ACTION_TIMEOUT_MS = 4000
export const ASSERT_TIMEOUT_MS = 3500
export const NAV_TIMEOUT_MS = 10000

/**
 * Formats the OS local calendar date as YYYY-MM-DD, matching apps/web's
 * `todayIso()` (state.svelte.ts) and `toLocalDateString()` (m/_lib/api.ts).
 * Uses OS `date` when `now` is omitted because `bun test` forces JSC's Date
 * timezone to UTC when TZ is unset, whereas Chromium uses the OS local timezone.
 */
export function localTodayIso(now?: Date): string {
  if (!now) {
    try {
      const osDate = execFileSync('date', ['+%Y-%m-%d'], { encoding: 'utf8' }).trim()
      if (/^\d{4}-\d{2}-\d{2}$/.test(osDate)) return osDate
    } catch {
      // fall back to JS Date below
    }
  }
  const d = now ?? new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

let servicesChecked = false

export async function ensureServicesReady(): Promise<void> {
  if (servicesChecked) return

  const webRes = await fetch(`${WEB_URL}/api/health`, {
    signal: AbortSignal.timeout(4000),
  }).catch((err) => {
    throw new Error(`apps/web (${WEB_URL}) is unreachable: ${err instanceof Error ? err.message : String(err)}`)
  })
  if (!webRes.ok) {
    throw new Error(`apps/web health check returned HTTP ${webRes.status}`)
  }

  const agentsRes = await fetch(`${AGENTS_URL}/health`, {
    signal: AbortSignal.timeout(4000),
  }).catch((err) => {
    throw new Error(`apps/agents (${AGENTS_URL}) is unreachable: ${err instanceof Error ? err.message : String(err)}`)
  })
  if (!agentsRes.ok) {
    throw new Error(`apps/agents health check returned HTTP ${agentsRes.status}`)
  }

  const { db } = getTestDb()
  await db.execute(sql`SELECT 1`).catch((err) => {
    throw new Error(`Postgres (:5435) is unreachable: ${err instanceof Error ? err.message : String(err)}`)
  })

  servicesChecked = true
}
