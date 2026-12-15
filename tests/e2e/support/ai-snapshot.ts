import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { closeSharedBrowser } from './browser'
import { closeTestDb, getTestDb } from './db'

export const GLOBAL_AI_SNAPSHOT_PATH = '/tmp/mealplan-e2e-global-ai-snapshot.json'

interface GlobalAiSnapshot {
  capturedAt: string
  aiProviders: Array<Record<string, unknown>>
  agentConfigs: Array<Record<string, unknown>>
  agentDocOverrides: Array<Record<string, unknown>>
}

let processHasCapturedSnapshot = false
let signalHooksRegistered = false

function prepareRowsForInsert(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return rows.map((row) => {
    const prepared: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(row)) {
      if (val !== null && typeof val === 'object' && !(val instanceof Date)) {
        prepared[key] = JSON.stringify(val)
      } else {
        prepared[key] = val
      }
    }
    return prepared
  })
}

export async function resetE2EHouseholdAiProviders(householdId?: string): Promise<void> {
  const { sql } = getTestDb()
  if (householdId) {
    await sql`
      DELETE FROM household_ai_providers h
      USING households hh
      WHERE h.household_id = hh.id
        AND hh.id = ${householdId}::uuid
        AND hh.name LIKE 'E2E %'
        AND hh.name <> 'Mann'
    `
    return
  }
  await sql`
    DELETE FROM household_ai_providers h
    USING households hh
    WHERE h.household_id = hh.id
      AND hh.name LIKE 'E2E %'
      AND hh.name <> 'Mann'
  `
}

async function applySnapshotToDb(snapshot: GlobalAiSnapshot): Promise<void> {
  const { sql } = getTestDb()
  await sql.begin(async (tx) => {
    await tx`DELETE FROM ai_providers`
    await tx`DELETE FROM agent_configs`
    await tx`DELETE FROM agent_doc_overrides`
    await tx`
      DELETE FROM household_ai_providers h
      USING households hh
      WHERE h.household_id = hh.id
        AND hh.name LIKE 'E2E %'
        AND hh.name <> 'Mann'
    `

    if (snapshot.aiProviders.length > 0) {
      const rows = prepareRowsForInsert(snapshot.aiProviders)
      await tx`INSERT INTO ai_providers ${tx(rows as never)}`
    }
    if (snapshot.agentConfigs.length > 0) {
      const rows = prepareRowsForInsert(snapshot.agentConfigs)
      await tx`INSERT INTO agent_configs ${tx(rows as never)}`
    }
    if (snapshot.agentDocOverrides.length > 0) {
      const rows = prepareRowsForInsert(snapshot.agentDocOverrides)
      await tx`INSERT INTO agent_doc_overrides ${tx(rows as never)}`
    }
  })
}

function parseSnapshotOrNull(raw: string): GlobalAiSnapshot | null {
  try {
    const parsed = JSON.parse(raw) as Partial<GlobalAiSnapshot> | null
    if (
      !parsed ||
      !Array.isArray(parsed.aiProviders) ||
      !Array.isArray(parsed.agentConfigs) ||
      !Array.isArray(parsed.agentDocOverrides)
    ) {
      return null
    }
    return parsed as GlobalAiSnapshot
  } catch {
    return null
  }
}

function safeUnlinkSnapshot(): void {
  try {
    if (existsSync(GLOBAL_AI_SNAPSHOT_PATH)) {
      unlinkSync(GLOBAL_AI_SNAPSHOT_PATH)
    }
  } catch {
    // ignore if already removed
  }
}

function registerSignalCleanup(): void {
  if (signalHooksRegistered) return
  signalHooksRegistered = true

  const handleSignal = (signal: 'SIGINT' | 'SIGTERM') => {
    void (async () => {
      try {
        let clearedHouseholdProviders = false
        if (existsSync(GLOBAL_AI_SNAPSHOT_PATH)) {
          const raw = readFileSync(GLOBAL_AI_SNAPSHOT_PATH, 'utf8')
          const parsed = parseSnapshotOrNull(raw)
          if (parsed) {
            await applySnapshotToDb(parsed)
            clearedHouseholdProviders = true
          }
          // Intentionally keep safeUnlinkSnapshot() AFTER applySnapshotToDb(parsed) so any
          // transient DB failure preserves GLOBAL_AI_SNAPSHOT_PATH on disk for next-run
          // crash recovery in ensureGlobalAiSnapshot() rather than discarding global state.
          safeUnlinkSnapshot()
        }
        if (!clearedHouseholdProviders) {
          await resetE2EHouseholdAiProviders().catch(() => {})
        }
      } catch {
        // Best-effort snapshot cleanup on signal
        await resetE2EHouseholdAiProviders().catch(() => {})
      } finally {
        await closeSharedBrowser().catch(() => {})
        await closeTestDb().catch(() => {})
        process.exit(signal === 'SIGINT' ? 130 : 143)
      }
    })()
  }

  process.once('SIGINT', () => handleSignal('SIGINT'))
  process.once('SIGTERM', () => handleSignal('SIGTERM'))
}

/**
 * Captures global AI tables (`ai_providers`, `agent_configs`, `agent_doc_overrides`)
 * into a disk-backed JSON snapshot. If a stale snapshot exists on disk from a
 * crashed prior run, restores it BEFORE capturing.
 */
export async function ensureGlobalAiSnapshot(): Promise<void> {
  registerSignalCleanup()

  if (!processHasCapturedSnapshot && existsSync(GLOBAL_AI_SNAPSHOT_PATH)) {
    // Crash recovery from a prior interrupted run
    try {
      const staleRaw = readFileSync(GLOBAL_AI_SNAPSHOT_PATH, 'utf8')
      const staleSnapshot = parseSnapshotOrNull(staleRaw)
      if (staleSnapshot) {
        await applySnapshotToDb(staleSnapshot)
      } else {
        console.warn('[e2e] Corrupt or empty stale AI snapshot found; removing and recapturing.')
        safeUnlinkSnapshot()
      }
    } catch (err) {
      console.warn('[e2e] Failed reading stale AI snapshot; removing and recapturing:', err)
      safeUnlinkSnapshot()
    }
  }

  if (processHasCapturedSnapshot && existsSync(GLOBAL_AI_SNAPSHOT_PATH)) {
    return
  }

  const { sql } = getTestDb()
  const aiProvidersRows = await sql`SELECT * FROM ai_providers ORDER BY id`
  const agentConfigsRows = await sql`SELECT * FROM agent_configs ORDER BY agent_id`
  const agentDocOverridesRows = await sql`SELECT * FROM agent_doc_overrides ORDER BY doc_id`

  const snapshot: GlobalAiSnapshot = {
    capturedAt: new Date().toISOString(),
    aiProviders: JSON.parse(JSON.stringify(aiProvidersRows)) as Array<Record<string, unknown>>,
    agentConfigs: JSON.parse(JSON.stringify(agentConfigsRows)) as Array<Record<string, unknown>>,
    agentDocOverrides: JSON.parse(JSON.stringify(agentDocOverridesRows)) as Array<Record<string, unknown>>,
  }

  const tmpPath = `${GLOBAL_AI_SNAPSHOT_PATH}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), 'utf8')
  renameSync(tmpPath, GLOBAL_AI_SNAPSHOT_PATH)
  processHasCapturedSnapshot = true
}

/**
 * Restores global AI tables from the disk snapshot and clears E2E household AI providers.
 * Pass `{ removeFile: true }` in `afterAll` of a test file so no temp file lingers.
 */
export async function restoreGlobalAiSnapshot(options?: { removeFile?: boolean }): Promise<void> {
  if (!existsSync(GLOBAL_AI_SNAPSHOT_PATH)) {
    await resetE2EHouseholdAiProviders()
    return
  }
  const raw = readFileSync(GLOBAL_AI_SNAPSHOT_PATH, 'utf8')
  const snapshot = parseSnapshotOrNull(raw)
  if (!snapshot) {
    console.warn('[e2e] Corrupt AI snapshot encountered during restore; unlinking.')
    safeUnlinkSnapshot()
    processHasCapturedSnapshot = false
    await resetE2EHouseholdAiProviders()
    return
  }
  await applySnapshotToDb(snapshot)

  if (options?.removeFile) {
    safeUnlinkSnapshot()
    processHasCapturedSnapshot = false
  }
}

export async function withGlobalAiSnapshot<T>(fn: () => Promise<T>): Promise<T> {
  await ensureGlobalAiSnapshot()
  try {
    return await fn()
  } finally {
    await restoreGlobalAiSnapshot()
  }
}
