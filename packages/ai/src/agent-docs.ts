/**
 * Markdown-driven Agent Docs & 3-Layer Overlay Engine:
 *   Layer 1: Source-code Markdown defaults (apps/agents/docs/*.md)
 *   Layer 2: Admin DB overrides (edited live via Monaco Editor + Diff view)
 *   Layer 3: Per-session overrides (tweaked live in any chat panel, promotable to global)
 */

export interface AgentDocSection {
  name: string
  key: string
  text: string
}

export interface AgentMarkdownDoc {
  id: string
  title: string
  raw: string
  sections: AgentDocSection[]
}

export interface DocSectionOverlay {
  doc: string
  section: string
  text: string
}

export function normalizeSectionKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function parseMarkdownDoc(id: string, raw: string): AgentMarkdownDoc {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  let title = id
  const sections: AgentDocSection[] = []
  let currentName: string | null = null
  let buffer: string[] = []

  const flush = () => {
    if (currentName !== null) {
      sections.push({
        name: currentName,
        key: normalizeSectionKey(currentName),
        text: buffer.join('\n').trim(),
      })
    }
    buffer = []
  }

  for (const line of lines) {
    const h1 = line.match(/^#\s+(.+)$/)
    if (h1 && currentName === null && title === id) {
      title = h1[1]!.trim()
      continue
    }
    const h2 = line.match(/^##\s+(.+)$/)
    if (h2) {
      flush()
      currentName = h2[1]!.trim()
      continue
    }
    if (currentName !== null) {
      buffer.push(line)
    }
  }
  flush()

  return { id, title, raw, sections }
}

export function serializeMarkdownDoc(doc: Pick<AgentMarkdownDoc, 'title' | 'sections'>): string {
  const parts = [`# ${doc.title}`]
  for (const section of doc.sections) {
    parts.push('', `## ${section.name}`, '', section.text.trim())
  }
  return `${parts.join('\n')}\n`
}

export function findDocSection(doc: AgentMarkdownDoc, sectionName: string): AgentDocSection | undefined {
  const key = normalizeSectionKey(sectionName)
  return doc.sections.find((s) => s.key === key)
}

export type TemplateValue = string | number | boolean | null | undefined

export function renderPromptTemplate(template: string, values: Record<string, TemplateValue>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const val = values[key]
    if (val === undefined || val === null) return ''
    return String(val)
  })
}

export interface AgentDocsRegistry {
  ids(): string[]
  get(id: string): AgentMarkdownDoc
  getSource(id: string): AgentMarkdownDoc
  sectionText(id: string, section: string): string
  render(id: string, section: string, values?: Record<string, TemplateValue>): string
  withOverlays(overlays: readonly DocSectionOverlay[]): AgentDocsRegistry
}

export function createAgentDocsRegistry(
  sourceDocs: Record<string, string>,
  adminRawOverrides: Record<string, string> = {},
): AgentDocsRegistry {
  const parsedSources = new Map<string, AgentMarkdownDoc>()
  const parsedEffective = new Map<string, AgentMarkdownDoc>()

  for (const [id, raw] of Object.entries(sourceDocs)) {
    const src = parseMarkdownDoc(id, raw)
    parsedSources.set(id, src)
    const adminRaw = adminRawOverrides[id]
    parsedEffective.set(id, adminRaw !== undefined ? parseMarkdownDoc(id, adminRaw) : src)
  }

  const wrap = (map: Map<string, AgentMarkdownDoc>): AgentDocsRegistry => {
    const get = (id: string) => {
      const doc = map.get(id)
      if (!doc) throw new Error(`Unknown agent doc: ${id}`)
      return doc
    }
    const getSource = (id: string) => {
      const doc = parsedSources.get(id)
      if (!doc) throw new Error(`Unknown source agent doc: ${id}`)
      return doc
    }
    const sectionText = (id: string, section: string) => findDocSection(get(id), section)?.text ?? ''
    const render = (id: string, section: string, values: Record<string, TemplateValue> = {}) =>
      renderPromptTemplate(sectionText(id, section), values)

    const withOverlays = (overlays: readonly DocSectionOverlay[]): AgentDocsRegistry => {
      if (!overlays.length) return wrap(map)
      const nextMap = new Map(map)
      const grouped = new Map<string, Map<string, { name: string; text: string }>>()
      for (const change of overlays) {
        const secMap = grouped.get(change.doc) ?? new Map()
        secMap.set(normalizeSectionKey(change.section), { name: change.section, text: change.text })
        grouped.set(change.doc, secMap)
      }
      for (const [docId, changes] of grouped) {
        const base = nextMap.get(docId)
        if (!base) continue
        const sections = base.sections.map((s) => {
          const hit = changes.get(s.key)
          return hit ? { ...s, text: hit.text } : s
        })
        for (const [key, change] of changes) {
          if (!sections.some((s) => s.key === key)) {
            sections.push({ name: change.name, key, text: change.text })
          }
        }
        nextMap.set(docId, {
          ...base,
          sections,
          raw: serializeMarkdownDoc({ title: base.title, sections }),
        })
      }
      return wrap(nextMap)
    }

    return {
      ids: () => [...map.keys()].sort(),
      get,
      getSource,
      sectionText,
      render,
      withOverlays,
    }
  }

  return wrap(parsedEffective)
}
