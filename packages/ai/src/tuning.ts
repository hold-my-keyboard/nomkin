import { z } from 'zod'

export const AGENT_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type AgentEffort = (typeof AGENT_EFFORTS)[number]

export const AGENT_SPEEDS = ['standard', 'flex', 'priority'] as const
export type AgentSpeed = (typeof AGENT_SPEEDS)[number]

export const AgentTuningSchema = z.object({
  effort: z.enum(AGENT_EFFORTS).optional(),
  speed: z.enum(AGENT_SPEEDS).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().optional(),
})

export type AgentTuning = z.infer<typeof AgentTuningSchema>

export const EFFORT_LABELS: Record<AgentEffort, string> = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
}

export const EFFORT_HINTS: Record<AgentEffort, string> = {
  off: 'No extended reasoning — fastest and cheapest',
  minimal: 'Quick sanity check before answering',
  low: 'Light reasoning for routine parses',
  medium: 'Balanced depth and speed',
  high: 'Deep reasoning for meal plans and research',
  xhigh: 'Very thorough multi-step analysis',
  max: 'Maximum reasoning budget',
}

export const SPEED_LABELS: Record<AgentSpeed, string> = {
  standard: 'Standard',
  flex: 'Flex',
  priority: 'Priority',
}

export const UNKNOWN_MODEL_LEVELS: readonly AgentEffort[] = ['low', 'medium', 'high']

/**
 * Clamps a requested thinking level to the closest supported level on the target model:
 * exact match if present, else nearest level above, else nearest below, else null if non-reasoning.
 */
export function clampEffort(levels: readonly AgentEffort[], wanted: AgentEffort): AgentEffort | null {
  if (!levels.length) return null
  if (levels.includes(wanted)) return wanted
  const idx = AGENT_EFFORTS.indexOf(wanted)
  for (let i = idx + 1; i < AGENT_EFFORTS.length; i++) {
    if (levels.includes(AGENT_EFFORTS[i]!)) return AGENT_EFFORTS[i]!
  }
  for (let i = idx - 1; i >= 0; i--) {
    if (levels.includes(AGENT_EFFORTS[i]!)) return AGENT_EFFORTS[i]!
  }
  return levels[0]!
}

export interface AgentSectionOverride {
  doc: string
  section: string
  text: string
  by: 'user' | 'agent'
  why?: string
  at: number
}

export interface AgentSessionOverrides {
  model?: { provider: string; model: string } & AgentTuning
  systemPrompt?: string
  tools?: Record<string, boolean>
  sections?: AgentSectionOverride[]
}

export type AgentTraceEntry = (
  | {
      kind: 'model'
      id: string
      at: number
      text: string
      reasoning?: string
      provider: string
      model: string
      effort?: AgentEffort | null
    }
  | {
      kind: 'tool'
      id: string
      at: number
      name: string
      input: string
      output: string | null
      error: boolean
      finishedAt: number | null
    }
  | {
      kind: 'decision'
      id: string
      at: number
      provider: string
      model: string
      questions: number
      summary: string
      finishedAt: number | null
    }
) & {
  agent?: string
}

export interface AgentTurn {
  id: string
  conversationId: string
  agentId: string
  phase: 'queued' | 'compacting' | 'thinking' | 'working' | 'complete' | 'cancelled' | 'error'
  running: boolean
  startedAt: number
  finishedAt: number | null
  response: string
  reasoning: string
  trace: AgentTraceEntry[]
  error: string | null
  provider: string
  model: string
  effort: AgentEffort | null
  contextTokens: number
  contextWindow: number
}

export function sectionOverrideKey(o: Pick<AgentSectionOverride, 'doc' | 'section'>): string {
  return `${o.doc}#${o.section.trim().toLowerCase()}`
}

export function applySectionOverride(
  overrides: AgentSessionOverrides,
  change: Omit<AgentSectionOverride, 'at'> & { at?: number },
  text: string | null,
): AgentSessionOverrides {
  const key = sectionOverrideKey(change)
  const rest = (overrides.sections ?? []).filter((item) => sectionOverrideKey(item) !== key)
  const sections = text === null ? rest : [...rest, { ...change, text, at: change.at ?? Date.now() }]
  const next: AgentSessionOverrides = { ...overrides, sections }
  if (!sections.length) delete next.sections
  return next
}
