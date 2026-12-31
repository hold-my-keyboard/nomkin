import { AGENT_ROSTER } from '@meal-plan/ai'
import {
  agentConfigs,
  MEILI_INDEXES,
  nutritionKnowledgeDocs,
} from '@meal-plan/db'
import { eq } from 'drizzle-orm'
import { SEED_NUTRITION_KB } from '@meal-plan/nutrition'
import { ensureMeiliReady, getDb, getMeili } from './db'

let seedPromise: Promise<{ ok: boolean; seeded: boolean }> | null = null

export async function ensureSeeded(force = false): Promise<{ ok: boolean; seeded: boolean }> {
  if (!force && seedPromise) return seedPromise
  seedPromise = runSeed().catch((err) => {
    seedPromise = null
    console.warn('[seed] Skipped DB bootstrap:', err instanceof Error ? err.message : String(err))
    return { ok: false, seeded: false }
  })
  return seedPromise
}

async function runSeed(): Promise<{ ok: boolean; seeded: boolean }> {
  const db = getDb()

  // 1. Clinical nutrition reference docs for RAG (no demo products, recipes, or stores)
  await db
    .insert(nutritionKnowledgeDocs)
    .values(
      SEED_NUTRITION_KB.map((doc) => ({
        id: doc.id,
        title: doc.title,
        topic: doc.topic,
        citation: doc.citation,
        summary: doc.summary,
        bodyMarkdown: doc.bodyMarkdown,
        tags: doc.tags,
      })),
    )
    .onConflictDoNothing()

  // 2. Ensure default harness rows exist for all configured agents
  await db
    .insert(agentConfigs)
    .values(
      AGENT_ROSTER.map((agent) => ({
        agentId: agent.id,
        providerId: agent.defaultProvider,
        modelId: agent.defaultModel,
        effort: agent.defaultEffort,
        speed: agent.defaultSpeed,
        decisionProviderId: null,
        decisionModelId: null,
        enabledTools: Object.fromEntries(agent.defaultTools.map((t) => [t, true])),
      })),
    )
    .onConflictDoNothing()

  // 2b. Sync defaultTools with existing agent_configs (add new defaults, prune removed tools, preserve admin disables)
  const existingConfigs = await db.select().from(agentConfigs)
  for (const agent of AGENT_ROSTER) {
    const existing = existingConfigs.find((c) => c.agentId === agent.id)
    if (!existing) continue
    const currentTools = (existing.enabledTools ?? {}) as Record<string, boolean>
    const defaultSet = new Set(agent.defaultTools)
    let changed = Object.keys(currentTools).some((toolName) => !defaultSet.has(toolName))
    const merged: Record<string, boolean> = {}
    for (const toolName of agent.defaultTools) {
      if (toolName in currentTools) {
        merged[toolName] = Boolean(currentTools[toolName])
      } else {
        merged[toolName] = true
        changed = true
      }
    }
    if (changed) {
      await db
        .update(agentConfigs)
        .set({ enabledTools: merged, updatedAt: new Date() })
        .where(eq(agentConfigs.agentId, agent.id))
    }
  }

  // 3. Best-effort async sync of clinical reference KB to Meilisearch
  void (async () => {
    const ready = await ensureMeiliReady()
    if (ready) {
      await getMeili()
        .index(MEILI_INDEXES.nutritionKb)
        .addDocuments(
          SEED_NUTRITION_KB.map((d) => ({
            id: d.id,
            title: d.title,
            topic: d.topic,
            summary: d.summary,
            bodyMarkdown: d.bodyMarkdown,
            tags: d.tags,
          })),
          { primaryKey: 'id' },
        )
        .catch(() => {})
    }
  })()

  return { ok: true, seeded: true }
}
