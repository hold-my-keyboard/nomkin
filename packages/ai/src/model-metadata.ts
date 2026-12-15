import {
  getSupportedThinkingLevels,
  type Api,
  type Model,
} from '@earendil-works/pi-ai'
import { xaiProvider } from '@earendil-works/pi-ai/providers/xai'
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai'
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { googleProvider } from '@earendil-works/pi-ai/providers/google'
import { googleAiUltraProvider } from '@earendil-works/pi-ai/providers/google-ai-ultra'
import type { ProviderModelInfo } from './providers'
import { AGENT_EFFORTS, UNKNOWN_MODEL_LEVELS, type AgentEffort, type AgentSpeed } from './tuning'

/**
 * Wire-protocol metadata catalog shipped by `@earendil-works/pi-ai` (context window, max tokens,
 * `thinkingLevelMap`, image modality, and OpenAI-compat flags such as DeepSeek's
 * `thinkingFormat: "deepseek"` and `requiresReasoningContentOnAssistantMessages`).
 *
 * IMPORTANT: Used strictly to enrich live-discovered model IDs with factual wire capabilities —
 * never to hardcode or pre-populate model lists for providers that support live discovery.
 */
const piCatalogCache = new Map<string, Model<Api>[]>()

export function piCatalogModels(providerId: string): Model<Api>[] {
  const normalized = providerId.trim().toLowerCase()
  const cached = piCatalogCache.get(normalized)
  if (cached) return cached
  let list: Model<Api>[] = []
  try {
    if (normalized === 'xai') {
      list = xaiProvider().getModels() as Model<Api>[]
    } else if (normalized === 'openai') {
      list = openaiProvider().getModels() as Model<Api>[]
    } else if (normalized === 'openai-codex') {
      list = openaiCodexProvider().getModels() as Model<Api>[]
    } else if (normalized === 'deepseek') {
      list = deepseekProvider().getModels() as Model<Api>[]
    } else if (normalized === 'anthropic') {
      list = anthropicProvider().getModels() as Model<Api>[]
    } else if (normalized === 'google') {
      list = googleProvider().getModels() as Model<Api>[]
    } else if (normalized === 'google-ai-ultra') {
      // Metadata lookup only: lazy OAuth is never invoked with these placeholder client creds.
      list = googleAiUltraProvider({ clientId: 'catalog', clientSecret: 'catalog' }).getModels() as Model<Api>[]
    }
  } catch {
    list = []
  }
  piCatalogCache.set(normalized, list)
  return list
}

const CATALOG_PROVIDERS_FOR_CROSS_LOOKUP = [
  'xai',
  'openai',
  'openai-codex',
  'deepseek',
  'anthropic',
  'google',
  'google-ai-ultra',
] as const

/**
 * Finds the matching `pi-ai` wire-protocol metadata for a live-discovered model ID.
 * Preserves the caller's exact `modelId` when matched via snapshot alias or vendor prefix
 * (e.g. `deepseek-v4.1-flash-1214` or `deepseek/deepseek-v4.1-flash-1214` on routers).
 */
export function findPiCatalogModel(
  providerId: string,
  modelId: string,
  runtimeApi?: string,
): Model<Api> | undefined {
  const trimmedId = modelId.trim()
  if (!trimmedId) return undefined

  const lookupProvider =
    runtimeApi === 'openai-codex-responses' ? 'openai-codex' : providerId.trim().toLowerCase()
  const list = piCatalogModels(lookupProvider)

  // 1. Exact ID match in the primary provider catalog
  const exact = list.find((m) => m.id === trimmedId)
  if (exact) return exact

  // Also check OpenAI Codex <-> OpenAI cross-match when runtimeApi isn't explicit yet
  if (lookupProvider === 'openai') {
    const codexExact = piCatalogModels('openai-codex').find((m) => m.id === trimmedId)
    if (codexExact) return codexExact
  } else if (lookupProvider === 'openai-codex') {
    const openaiExact = piCatalogModels('openai').find((m) => m.id === trimmedId)
    if (openaiExact) return openaiExact
  }

  // 2. Strip optional vendor/router prefix (e.g. `deepseek/deepseek-v4.1-flash-1214`)
  const bareId = trimmedId.includes('/') ? trimmedId.slice(trimmedId.lastIndexOf('/') + 1) : trimmedId

  if (lookupProvider === 'deepseek' || /^deepseek[-_]/i.test(bareId)) {
    const deepseekModels = lookupProvider === 'deepseek' ? list : piCatalogModels('deepseek')
    const byBare = deepseekModels.find((m) => m.id === bareId)
    if (byBare) return { ...byBare, id: trimmedId, name: trimmedId }
    if (/^deepseek-v4(?:\.\d+)?-flash/i.test(bareId)) {
      const flashBase = deepseekModels.find((m) => m.id === 'deepseek-flash')
      if (flashBase) return { ...flashBase, id: trimmedId, name: trimmedId }
    }
    if (/^deepseek-v4(?:\.\d+)?-pro/i.test(bareId)) {
      const proBase = deepseekModels.find((m) => m.id === 'deepseek-v4-pro')
      if (proBase) return { ...proBase, id: trimmedId, name: trimmedId }
    }
  }

  // 3. For OpenAI-compatible routers/custom endpoints (e.g. OpenRouter, LiteLLM, Radiance),
  // match exact bare ID across known pi-ai provider catalogs if unique.
  if (list.length === 0) {
    for (const candidateProvider of CATALOG_PROVIDERS_FOR_CROSS_LOOKUP) {
      const match = piCatalogModels(candidateProvider).find((m) => m.id === bareId)
      if (match) return { ...match, id: trimmedId, name: trimmedId }
    }
  }

  return undefined
}

export function listPiCatalogModelIds(providerId: string): string[] {
  return piCatalogModels(providerId).map((m) => m.id)
}

/**
 * Returns the exact thinking levels supported by a `pi-ai` model (deduplicating alias entries
 * such as `minimal: "low"` when `"low"` is already offered with the same wire value).
 */
export function supportedEffortsFromPiModel(
  model: Model<Api> | undefined,
  fallbackReasoning?: boolean,
): AgentEffort[] {
  if (model) {
    const rawLevels = getSupportedThinkingLevels(model) as AgentEffort[]
    if (!model.reasoning) return ['off']
    const levelMap = (model as { thinkingLevelMap?: Record<string, string | null | undefined> }).thinkingLevelMap
    if (!levelMap) {
      return rawLevels.filter((l): l is AgentEffort => (AGENT_EFFORTS as readonly string[]).includes(l))
    }
    // Filter out pure alias levels that send the exact same wire value as a canonical level
    // (e.g. OpenAI Codex `minimal: "low"` when `low` already sends `"low"`).
    const deduped: AgentEffort[] = []
    for (const lvl of rawLevels) {
      if (!(AGENT_EFFORTS as readonly string[]).includes(lvl)) continue
      const mapped = levelMap[lvl]
      if (
        typeof mapped === 'string' &&
        mapped !== lvl &&
        (AGENT_EFFORTS as readonly string[]).includes(mapped) &&
        rawLevels.includes(mapped as AgentEffort)
      ) {
        const canonicalWire = levelMap[mapped] ?? mapped
        if (canonicalWire === mapped) continue
      }
      deduped.push(lvl)
    }
    return deduped.length > 0 ? deduped : ['off']
  }

  if (fallbackReasoning === false) return ['off']
  if (fallbackReasoning === true) return ['off', ...UNKNOWN_MODEL_LEVELS]
  return ['off']
}

/**
 * Returns the service tiers actually wired for this provider/runtime API.
 * Only OpenAI Responses / Codex Responses wire `service_tier` (`standard`, `flex`, `priority`).
 */
export function supportedServiceTiersForProvider(
  providerId: string,
  runtimeApi?: string,
): AgentSpeed[] {
  if (runtimeApi === 'openai-responses' || runtimeApi === 'openai-codex-responses') {
    return ['standard', 'flex', 'priority']
  }
  const normalized = providerId.trim().toLowerCase()
  if (!runtimeApi && (normalized === 'openai' || normalized === 'openai-codex')) {
    return ['standard', 'flex', 'priority']
  }
  return []
}

/**
 * Enriches any live-discovered model ID with factual per-model metadata (`contextWindow`,
 * `maxTokens`, `vision`, `reasoning`, `supportedEfforts`, `serviceTiers`) from `pi-ai`'s
 * wire-protocol catalog, falling back gracefully for brand-new/custom models.
 */
export function enrichModelInfo(params: {
  providerId: string
  runtimeApi?: string
  modelId: string
  label?: string
  detail?: string
  fallbackVision?: boolean
  fallbackReasoning?: boolean
  reasoningModelPattern?: string
  contextWindow?: number
  maxTokens?: number
}): ProviderModelInfo {
  const catalog = findPiCatalogModel(params.providerId, params.modelId, params.runtimeApi)
  const reasoningRe = params.reasoningModelPattern ? new RegExp(params.reasoningModelPattern, 'i') : null
  const isDeepSeek =
    params.providerId.trim().toLowerCase() === 'deepseek' || /(?:^|\/)deepseek[-_]/i.test(params.modelId)

  const reasoning =
    catalog !== undefined
      ? Boolean(catalog.reasoning)
      : params.fallbackReasoning !== undefined
        ? params.fallbackReasoning
        : reasoningRe
          ? reasoningRe.test(params.modelId)
          : undefined

  const vision =
    catalog !== undefined
      ? catalog.input.includes('image')
      : params.fallbackVision

  const supportedEfforts = catalog
    ? supportedEffortsFromPiModel(catalog)
    : supportedEffortsFromPiModel(undefined, reasoning)

  const serviceTiers = supportedServiceTiersForProvider(params.providerId, params.runtimeApi)
  const contextWindow =
    catalog?.contextWindow ??
    params.contextWindow ??
    (params.providerId.startsWith('google') ? 1_048_576 : isDeepSeek ? 1_000_000 : undefined)
  const maxTokens =
    catalog?.maxTokens ??
    params.maxTokens ??
    (isDeepSeek ? 384_000 : undefined)

  return {
    id: params.modelId,
    label: params.label && params.label !== params.modelId ? params.label : params.modelId,
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxTokens ? { maxTokens } : {}),
    ...(vision !== undefined ? { vision } : {}),
    ...(reasoning !== undefined ? { reasoning } : {}),
    supportedEfforts,
    ...(serviceTiers.length > 0 ? { serviceTiers } : {}),
    ...(params.detail ? { detail: params.detail } : {}),
  }
}
