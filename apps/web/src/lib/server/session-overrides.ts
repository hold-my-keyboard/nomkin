import { AGENT_EFFORTS, AGENT_SPEEDS } from '@meal-plan/ai'

export interface SanitizeSessionOverridesOptions {
  isSiteAdmin?: boolean
}

const EFFORT_SET = new Set<string>(AGENT_EFFORTS)
const SPEED_SET = new Set<string>(AGENT_SPEEDS)

function cleanString(v: unknown, maxLen = 160): string | undefined {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return t.length > 0 ? t.slice(0, maxLen) : undefined
}

/**
 * Sanitizes client-supplied `sessionOverrides` before storing or forwarding to `apps/agents`.
 * Non-site-admin users can adjust model, effort, speed, and token budget,
 * but CANNOT inject arbitrary `systemPrompt`, overwrite prompt `sections`, or force-enable restricted `tools`.
 */
export function sanitizeSessionOverrides(
  raw: unknown,
  options: SanitizeSessionOverridesOptions = {},
): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const src = raw as Record<string, unknown>
  const out: Record<string, unknown> = {}

  const providerId = cleanString(src.providerId, 80)
  const provider = cleanString(src.provider, 80)
  const modelId = cleanString(src.modelId, 160)
  const effort = cleanString(src.effort, 32)
  const speed = cleanString(src.speed, 32)
  const serviceTier = cleanString(src.serviceTier, 32)

  if (providerId) out.providerId = providerId
  if (provider) out.provider = provider
  if (modelId) out.modelId = modelId
  if (effort && EFFORT_SET.has(effort)) out.effort = effort
  if (speed && SPEED_SET.has(speed)) out.speed = speed
  if (serviceTier) out.serviceTier = serviceTier

  if (typeof src.temperature === 'number' && Number.isFinite(src.temperature)) {
    out.temperature = Math.min(2, Math.max(0, src.temperature))
  }
  if (typeof src.maxTokens === 'number' && Number.isFinite(src.maxTokens)) {
    out.maxTokens = Math.min(16_384, Math.max(64, Math.round(src.maxTokens)))
  }

  if (typeof src.model === 'string') {
    const modelStr = cleanString(src.model, 160)
    if (modelStr) out.model = modelStr
  } else if (src.model && typeof src.model === 'object' && !Array.isArray(src.model)) {
    const m = src.model as Record<string, unknown>
    const cleanModel: Record<string, unknown> = {}
    const mProvider = cleanString(m.provider, 80)
    const mModel = cleanString(m.model, 160)
    const mEffort = cleanString(m.effort, 32)
    const mSpeed = cleanString(m.speed, 32)
    const mTier = cleanString(m.serviceTier, 32)
    if (mProvider) cleanModel.provider = mProvider
    if (mModel) cleanModel.model = mModel
    if (mEffort && EFFORT_SET.has(mEffort)) cleanModel.effort = mEffort
    if (mSpeed && SPEED_SET.has(mSpeed)) cleanModel.speed = mSpeed
    if (mTier) cleanModel.serviceTier = mTier
    if (typeof m.temperature === 'number' && Number.isFinite(m.temperature)) {
      cleanModel.temperature = Math.min(2, Math.max(0, m.temperature))
    }
    if (typeof m.maxTokens === 'number' && Number.isFinite(m.maxTokens)) {
      cleanModel.maxTokens = Math.min(16_384, Math.max(64, Math.round(m.maxTokens)))
    }
    if (Object.keys(cleanModel).length > 0) out.model = cleanModel
  }

  if (options.isSiteAdmin) {
    if (typeof src.systemPrompt === 'string' && src.systemPrompt.trim()) {
      out.systemPrompt = src.systemPrompt.slice(0, 8_000)
    }
    if (src.sections && typeof src.sections === 'object' && !Array.isArray(src.sections)) {
      out.sections = src.sections
    }
    if (src.tools && typeof src.tools === 'object' && !Array.isArray(src.tools)) {
      out.tools = src.tools
    }
  } else if (src.tools && typeof src.tools === 'object' && !Array.isArray(src.tools)) {
    // Non-admins may only opt OUT of tools (set false), never force-enable restricted tools
    const safeTools: Record<string, boolean> = {}
    for (const [k, v] of Object.entries(src.tools as Record<string, unknown>)) {
      if (v === false) safeTools[k] = false
    }
    if (Object.keys(safeTools).length > 0) out.tools = safeTools
  }

  return Object.keys(out).length > 0 ? out : undefined
}
