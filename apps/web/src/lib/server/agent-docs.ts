import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { AGENT_ROSTER, createAgentDocsRegistry, parseMarkdownDoc } from '@meal-plan/ai'
import { agentDocOverrides } from '@meal-plan/db'
import { getDb } from './db'

function findAgentsDocsDir(): string | null {
  const candidates = [
    process.env.AGENTS_DOCS_DIR,
    path.resolve(process.cwd(), '../agents/docs'),
    path.resolve(process.cwd(), 'apps/agents/docs'),
    path.resolve(process.cwd(), '../../apps/agents/docs'),
  ].filter((p): p is string => Boolean(p))

  for (const dir of candidates) {
    if (existsSync(dir)) return dir
  }
  return null
}

function walkMarkdownFiles(rootDir: string, prefix = ''): Record<string, string> {
  const result: Record<string, string> = {}
  if (!existsSync(rootDir)) return result

  for (const entry of readdirSync(rootDir)) {
    const full = path.join(rootDir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      Object.assign(result, walkMarkdownFiles(full, prefix ? `${prefix}/${entry}` : entry))
    } else if (entry.endsWith('.md')) {
      const id = (prefix ? `${prefix}/${entry}` : entry).replace(/\.md$/i, '')
      result[id] = readFileSync(full, 'utf8')
    }
  }
  return result
}

function buildFallbackSourceDocs(): Record<string, string> {
  const fallback: Record<string, string> = {}
  for (const agent of AGENT_ROSTER) {
    fallback[agent.docId] = [
      `# ${agent.label}`,
      '',
      '## Instructions',
      '',
      agent.description,
      '',
      '## Rules',
      '',
      '- Always prioritize verified OpenNutrition / USDA / Open Food Facts nutrition data.',
      '- Never prescribe calorie deficits to children or pediatric profiles.',
      '- Explain clear high-ROI swaps when silent calorie leaks appear.',
      '',
    ].join('\n')
  }
  return fallback
}

export function loadLocalSourceDocs(): Record<string, string> {
  const docsDir = findAgentsDocsDir()
  const fromDisk = docsDir ? walkMarkdownFiles(docsDir) : {}
  if (Object.keys(fromDisk).length > 0) {
    return fromDisk
  }
  return buildFallbackSourceDocs()
}

export async function loadDbDocOverrides(): Promise<Record<string, string>> {
  try {
    const rows = await getDb().select().from(agentDocOverrides)
    const map: Record<string, string> = {}
    for (const r of rows) {
      map[r.docId] = r.markdownContent
    }
    return map
  } catch {
    return {}
  }
}

export async function listLocalDocsMerged() {
  const sourceDocs = loadLocalSourceDocs()
  const overrides = await loadDbDocOverrides()
  const allIds = new Set([...Object.keys(sourceDocs), ...Object.keys(overrides)])

  const filledSource: Record<string, string> = { ...sourceDocs }
  for (const id of allIds) {
    if (!filledSource[id]) {
      filledSource[id] = overrides[id] ?? `# ${id}\n`
    }
  }

  const registry = createAgentDocsRegistry(filledSource, overrides)
  return registry.ids().map((id) => {
    const doc = registry.get(id)
    return {
      id,
      title: doc.title,
      hasOverride: Object.prototype.hasOwnProperty.call(overrides, id),
      sectionsCount: doc.sections.length,
    }
  })
}

export async function getLocalDocMerged(docId: string) {
  const cleanId = docId.replace(/^\/+|\/+$/g, '').replace(/\.md$/i, '')
  const sourceDocs = loadLocalSourceDocs()
  const overrides = await loadDbDocOverrides()
  const sourceRaw = sourceDocs[cleanId]
  const overrideRaw = overrides[cleanId]

  if (sourceRaw === undefined && overrideRaw === undefined) {
    return null
  }

  const sourceMarkdown = sourceRaw ?? overrideRaw ?? ''
  const effectiveMarkdown = overrideRaw ?? sourceMarkdown
  const parsed = parseMarkdownDoc(cleanId, effectiveMarkdown)

  return {
    id: cleanId,
    title: parsed.title,
    sourceMarkdown,
    effectiveMarkdown,
    hasOverride: overrideRaw !== undefined,
    sections: parsed.sections.map((s) => ({
      ...s,
      heading: s.name,
      content: s.text,
    })),
  }
}
