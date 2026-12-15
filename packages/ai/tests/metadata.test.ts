import { describe, expect, test } from 'bun:test'
import { BUILTIN_CHAT_PROVIDERS } from '../src/providers'
import {
  enrichModelInfo,
  findPiCatalogModel,
  supportedEffortsFromPiModel,
  supportedServiceTiersForProvider,
} from '../src/model-metadata'

describe('@meal-plan/ai/metadata (dynamic factual model capabilities)', () => {
  test('zero built-in chat providers ship hardcoded fallback model lists', () => {
    for (const provider of BUILTIN_CHAT_PROVIDERS) {
      expect(provider.fallbackModels).toEqual([])
    }
  })

  test('DeepSeek models surface exact thinking levels, vision modality, 1M context, and no fake speed tiers', () => {
    const flash = enrichModelInfo({
      providerId: 'deepseek',
      runtimeApi: 'openai-completions',
      modelId: 'deepseek-flash',
    })
    expect(flash.contextWindow).toBe(1_000_000)
    expect(flash.maxTokens).toBe(384_000)
    expect(flash.vision).toBe(true)
    expect(flash.reasoning).toBe(true)
    expect(flash.supportedEfforts).toEqual(['off', 'low', 'high', 'max'])
    expect(flash.serviceTiers).toBeUndefined()

    const pro = enrichModelInfo({
      providerId: 'deepseek',
      runtimeApi: 'openai-completions',
      modelId: 'deepseek-v4-pro',
    })
    expect(pro.contextWindow).toBe(1_000_000)
    expect(pro.maxTokens).toBe(384_000)
    expect(pro.vision).toBe(false)
    expect(pro.reasoning).toBe(true)
    expect(pro.supportedEfforts).toEqual(['off', 'high', 'max'])
    expect(pro.serviceTiers).toBeUndefined()

    const snap = enrichModelInfo({
      providerId: 'openrouter',
      runtimeApi: 'openai-completions',
      modelId: 'deepseek/deepseek-v4.1-flash-1214',
    })
    expect(snap.id).toBe('deepseek/deepseek-v4.1-flash-1214')
    expect(snap.vision).toBe(true)
    expect(snap.supportedEfforts).toEqual(['off', 'low', 'high', 'max'])
  })

  test('xAI Grok models distinguish always-on thinking (grok-4.7) vs toggleable (grok-4.3)', () => {
    const g47 = enrichModelInfo({
      providerId: 'xai',
      runtimeApi: 'openai-completions',
      modelId: 'grok-4.7',
    })
    expect(g47.vision).toBe(true)
    expect(g47.contextWindow).toBe(500_000)
    expect(g47.supportedEfforts).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(g47.serviceTiers).toBeUndefined()

    const g43 = enrichModelInfo({
      providerId: 'xai',
      runtimeApi: 'openai-completions',
      modelId: 'grok-4.3',
    })
    expect(g43.supportedEfforts).toEqual(['off', 'low', 'medium', 'high', 'xhigh'])
  })

  test('OpenAI exposes serviceTiers and distinguishes non-reasoning (gpt-4o) vs reasoning (gpt-5, gpt-6-luna)', () => {
    const gpt4o = enrichModelInfo({
      providerId: 'openai',
      runtimeApi: 'openai-responses',
      modelId: 'gpt-4o',
    })
    expect(gpt4o.reasoning).toBe(false)
    expect(gpt4o.supportedEfforts).toEqual(['off'])
    expect(gpt4o.serviceTiers).toEqual(['standard', 'flex', 'priority'])

    const gpt5 = enrichModelInfo({
      providerId: 'openai',
      runtimeApi: 'openai-responses',
      modelId: 'gpt-5',
    })
    expect(gpt5.supportedEfforts).toEqual(['minimal', 'low', 'medium', 'high'])
    expect(gpt5.serviceTiers).toEqual(['standard', 'flex', 'priority'])

    // Alias deduplication: gpt-6-luna maps minimal -> low, so redundant minimal is omitted
    const luna = enrichModelInfo({
      providerId: 'openai',
      runtimeApi: 'openai-codex-responses',
      modelId: 'gpt-6-luna',
    })
    expect(luna.supportedEfforts).toEqual(['off', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(luna.serviceTiers).toEqual(['standard', 'flex', 'priority'])
  })

  test('Google AI & Google AI Ultra models surface exact per-model thinking tiers', () => {
    const carbon = enrichModelInfo({
      providerId: 'google-ai-ultra',
      runtimeApi: 'google-interactions',
      modelId: 'gemini-4-carbon',
    })
    expect(carbon.vision).toBe(true)
    expect(carbon.supportedEfforts).toEqual(['low', 'medium', 'high'])
    expect(carbon.serviceTiers).toBeUndefined()

    const neon = enrichModelInfo({
      providerId: 'google-ai-ultra',
      runtimeApi: 'google-interactions',
      modelId: 'gemini-4-neon',
    })
    expect(neon.supportedEfforts).toEqual(['low', 'medium', 'high', 'xhigh'])

    const lite = enrichModelInfo({
      providerId: 'google-ai-ultra',
      runtimeApi: 'google-interactions',
      modelId: 'gemini-3.5-flash-lite',
    })
    expect(lite.supportedEfforts).toEqual(['minimal', 'low', 'medium', 'high'])
  })

  test('supportedServiceTiersForProvider only enables tiers for OpenAI Responses APIs', () => {
    expect(supportedServiceTiersForProvider('openai', 'openai-responses')).toEqual([
      'standard',
      'flex',
      'priority',
    ])
    expect(supportedServiceTiersForProvider('openai', 'openai-codex-responses')).toEqual([
      'standard',
      'flex',
      'priority',
    ])
    expect(supportedServiceTiersForProvider('deepseek', 'openai-completions')).toEqual([])
    expect(supportedServiceTiersForProvider('xai', 'openai-completions')).toEqual([])
    expect(supportedServiceTiersForProvider('google', 'google-generative-ai')).toEqual([])
    expect(supportedServiceTiersForProvider('anthropic', 'anthropic-messages')).toEqual([])
    expect(findPiCatalogModel('deepseek', 'deepseek-flash')).toBeDefined()
    expect(supportedEffortsFromPiModel(undefined, false)).toEqual(['off'])
    expect(supportedEffortsFromPiModel(undefined, true)).toEqual(['off', 'low', 'medium', 'high'])
  })
})
