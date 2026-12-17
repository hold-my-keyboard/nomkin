import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import {
  AGENT_ROSTER,
  createAgentDocsRegistry,
  type AgentDocSection,
  type AgentDocsRegistry,
  type AgentSectionOverride,
  type DocSectionOverlay,
  type TemplateValue,
} from '@meal-plan/ai'
import { agentDocOverrides } from '@meal-plan/db'
import type { AgentDbRuntime } from './db'

export interface AgentDocSummary {
  id: string
  title: string
  hasOverride: boolean
  sectionsCount: number
}

export interface AgentDocDetail {
  id: string
  title: string
  sourceMarkdown: string
  effectiveMarkdown: string
  hasOverride: boolean
  sections: AgentDocSection[]
}

export interface AgentDocsManager {
  readonly sourceCount: number
  listDocs(): Promise<AgentDocSummary[]>
  getDoc(docId: string): Promise<AgentDocDetail | null>
  saveOverride(docId: string, markdownContent: string, updatedByUserId?: string | null): Promise<AgentDocDetail | null>
  deleteOverride(docId: string): Promise<AgentDocDetail | null>
  getEffectiveRegistry(sessionSections?: readonly AgentSectionOverride[]): Promise<AgentDocsRegistry>
  renderAgentSystemPrompt(params: {
    agentId: string
    registry: AgentDocsRegistry
    templateValues: Record<string, TemplateValue>
    enabledToolNames: readonly string[]
    extraSystemPrompt?: string
    /** When false (native tool schemas supplied), emits a compact summary instead of repeating full tool docs. */
    includeToolDocs?: boolean
  }): string
  getToolDescription(registry: AgentDocsRegistry, toolName: string, templateValues: Record<string, TemplateValue>): string
}

const DEFAULT_DOCS_DIR = path.resolve(import.meta.dir, '../docs')

export function loadMarkdownDocsFromDir(rootDir = DEFAULT_DOCS_DIR): Record<string, string> {
  const result: Record<string, string> = {}

  const walk = (dir: string) => {
    const entries = readdirSync(dir).sort()
    for (const entry of entries) {
      const fullPath = path.join(dir, entry)
      const st = statSync(fullPath)
      if (st.isDirectory()) {
        walk(fullPath)
      } else if (st.isFile() && entry.endsWith('.md')) {
        const rel = path.relative(rootDir, fullPath).split(path.sep).join('/')
        const id = rel.replace(/\.md$/, '')
        result[id] = readFileSync(fullPath, 'utf8')
      }
    }
  }

  walk(rootDir)
  return result
}

export function createAgentDocsManager(
  dbRuntime: AgentDbRuntime,
  options?: { docsDir?: string; sourceDocsOverride?: Record<string, string> },
): AgentDocsManager {
  const sourceDocs = options?.sourceDocsOverride ?? loadMarkdownDocsFromDir(options?.docsDir ?? DEFAULT_DOCS_DIR)
  const knownIds = new Set(Object.keys(sourceDocs))

  async function loadAdminOverrides(): Promise<Record<string, string>> {
    return await dbRuntime.runSafe(
      async (db) => {
        const rows = await db.select().from(agentDocOverrides)
        const map: Record<string, string> = {}
        for (const row of rows) {
          if (knownIds.has(row.docId)) {
            map[row.docId] = row.markdownContent
            dbRuntime.memory.docOverrides.set(row.docId, row.markdownContent)
          }
        }
        return map
      },
      () => {
        const map: Record<string, string> = {}
        for (const [docId, content] of dbRuntime.memory.docOverrides) {
          if (knownIds.has(docId)) map[docId] = content
        }
        return map
      },
    )
  }

  async function getEffectiveRegistry(sessionSections?: readonly AgentSectionOverride[]): Promise<AgentDocsRegistry> {
    const adminOverrides = await loadAdminOverrides()
    const baseRegistry = createAgentDocsRegistry(sourceDocs, adminOverrides)
    if (!sessionSections?.length) return baseRegistry
    const overlays: DocSectionOverlay[] = sessionSections.map((s) => ({
      doc: s.doc,
      section: s.section,
      text: s.text,
    }))
    return baseRegistry.withOverlays(overlays)
  }

  async function listDocs(): Promise<AgentDocSummary[]> {
    const adminOverrides = await loadAdminOverrides()
    const registry = createAgentDocsRegistry(sourceDocs, adminOverrides)
    return registry.ids().map((id) => {
      const effective = registry.get(id)
      return {
        id,
        title: effective.title,
        hasOverride: Object.prototype.hasOwnProperty.call(adminOverrides, id),
        sectionsCount: effective.sections.length,
      }
    })
  }

  async function getDoc(docId: string): Promise<AgentDocDetail | null> {
    const cleanId = docId.replace(/^\/+|\/+$/g, '')
    if (!knownIds.has(cleanId)) return null
    const adminOverrides = await loadAdminOverrides()
    const registry = createAgentDocsRegistry(sourceDocs, adminOverrides)
    const source = registry.getSource(cleanId)
    const effective = registry.get(cleanId)
    return {
      id: cleanId,
      title: effective.title,
      sourceMarkdown: source.raw,
      effectiveMarkdown: effective.raw,
      hasOverride: Object.prototype.hasOwnProperty.call(adminOverrides, cleanId),
      sections: effective.sections,
    }
  }

  async function saveOverride(
    docId: string,
    markdownContent: string,
    updatedByUserId?: string | null,
  ): Promise<AgentDocDetail | null> {
    const cleanId = docId.replace(/^\/+|\/+$/g, '')
    if (!knownIds.has(cleanId)) return null
    dbRuntime.memory.docOverrides.set(cleanId, markdownContent)

    await dbRuntime.runSafe(
      async (db) => {
        await db
          .insert(agentDocOverrides)
          .values({
            docId: cleanId,
            markdownContent,
            updatedByUserId: updatedByUserId ?? null,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: agentDocOverrides.docId,
            set: {
              markdownContent,
              updatedByUserId: updatedByUserId ?? null,
              updatedAt: new Date(),
            },
          })
      },
      () => undefined,
    )

    return await getDoc(cleanId)
  }

  async function deleteOverride(docId: string): Promise<AgentDocDetail | null> {
    const cleanId = docId.replace(/^\/+|\/+$/g, '')
    if (!knownIds.has(cleanId)) return null
    dbRuntime.memory.docOverrides.delete(cleanId)

    await dbRuntime.runSafe(
      async (db) => {
        await db.delete(agentDocOverrides).where(eq(agentDocOverrides.docId, cleanId))
      },
      () => undefined,
    )

    return await getDoc(cleanId)
  }

  function getToolDescription(
    registry: AgentDocsRegistry,
    toolName: string,
    templateValues: Record<string, TemplateValue>,
  ): string {
    const toolDocIds = registry.ids().filter((id) => id.startsWith('tools/'))
    for (const id of toolDocIds) {
      const rendered = registry.render(id, `Tool: ${toolName}`, templateValues).trim()
      if (rendered) return rendered
    }
    return `Execute the ${toolName} tool.`
  }

  function renderAgentSystemPrompt(params: {
    agentId: string
    registry: AgentDocsRegistry
    templateValues: Record<string, TemplateValue>
    enabledToolNames: readonly string[]
    extraSystemPrompt?: string
    includeToolDocs?: boolean
  }): string {
    const role = AGENT_ROSTER.find((r) => r.id === params.agentId)
    const profileDocId = role?.docId ?? `profiles/${params.agentId}`
    const parts: string[] = []

    if (params.registry.ids().includes(profileDocId)) {
      const doc = params.registry.get(profileDocId)
      parts.push(`# ${doc.title}`)
      for (const section of doc.sections) {
        const rendered = params.registry.render(profileDocId, section.name, params.templateValues).trim()
        if (rendered) {
          parts.push(`## ${section.name}\n${rendered}`)
        }
      }
    }

    // Include calibration guide when vision-calibrator is active
    if (params.agentId === 'vision-calibrator' && params.registry.ids().includes('tools/vision')) {
      const guide = params.registry.render('tools/vision', 'Calibration Reference Guide', params.templateValues).trim()
      if (guide) {
        parts.push(`## Calibration Reference Guide\n${guide}`)
      }
    }

    if (params.enabledToolNames.length > 0) {
      if (params.includeToolDocs === false) {
        parts.push(`## Active Tools\nAvailable native tools: ${params.enabledToolNames.join(', ')}.`)
      } else {
        const toolLines: string[] = ['## Active Tools Guidance']
        for (const toolName of params.enabledToolNames) {
          const desc = getToolDescription(params.registry, toolName, params.templateValues)
          toolLines.push(`- **${toolName}**: ${desc}`)
        }
        parts.push(toolLines.join('\n'))
      }
    }

    if (params.extraSystemPrompt?.trim()) {
      parts.push(`## Session Instructions\n${params.extraSystemPrompt.trim()}`)
    }

    return parts.join('\n\n')
  }

  return {
    sourceCount: Object.keys(sourceDocs).length,
    listDocs,
    getDoc,
    saveOverride,
    deleteOverride,
    getEffectiveRegistry,
    renderAgentSystemPrompt,
    getToolDescription,
  }
}
