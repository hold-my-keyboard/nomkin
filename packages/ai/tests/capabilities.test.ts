import { describe, expect, test } from 'bun:test'
import {
  computeAiCapabilities,
  createDefaultAiCapabilities,
  inferVoiceProviderMode,
  isResearchProviderId,
  type ProviderCapabilityInput,
} from '../src/index'

function makeProvider(overrides: Partial<ProviderCapabilityInput> & { id: string; lane: ProviderCapabilityInput['lane']; runtimeApi: string }): ProviderCapabilityInput {
  return {
    enabled: true,
    configured: true,
    verified: true,
    ...overrides,
  }
}

describe('computeAiCapabilities', () => {
  test('createDefaultAiCapabilities returns fail-closed defaults', () => {
    expect(createDefaultAiCapabilities()).toEqual({
      chatReady: false,
      sttReady: false,
      ttsReady: false,
      realtimeVoiceReady: false,
      modularVoiceReady: false,
      voiceReady: false,
      selectableChatProviderIds: [],
      selectableDecisionProviderIds: [],
      selectableSttProviderIds: [],
      selectableVoiceProviderIds: [],
    })
  })

  test('empty, disabled, or unconfigured providers yield all false and empty selectable lists', () => {
    expect(computeAiCapabilities([])).toEqual(createDefaultAiCapabilities())

    const caps = computeAiCapabilities([
      makeProvider({ id: 'xai', lane: 'chat', runtimeApi: 'openai-completions', enabled: false }),
      makeProvider({ id: 'openai', lane: 'chat', runtimeApi: 'openai-responses', configured: false }),
      makeProvider({ id: 'typesafe-jev', lane: 'decision', runtimeApi: 'systemone', enabled: false }),
      makeProvider({ id: 'openai-whisper', lane: 'stt', runtimeApi: 'openai-whisper', verified: false }),
      makeProvider({ id: 'xai-realtime', lane: 'voice', runtimeApi: 'xai-realtime', mode: 'realtime', verified: false }),
    ])

    expect(caps.chatReady).toBe(false)
    expect(caps.sttReady).toBe(false)
    expect(caps.ttsReady).toBe(false)
    expect(caps.realtimeVoiceReady).toBe(false)
    expect(caps.modularVoiceReady).toBe(false)
    expect(caps.voiceReady).toBe(false)
    expect(caps.selectableChatProviderIds).toEqual([])
    expect(caps.selectableDecisionProviderIds).toEqual([])
    expect(caps.selectableSttProviderIds).toEqual([])
    expect(caps.selectableVoiceProviderIds).toEqual([])
  })

  test('excludes browser-web-speech from sttReady and selectableSttProviderIds even if enabled/configured/verified', () => {
    const caps = computeAiCapabilities([
      makeProvider({
        id: 'browser-speech',
        lane: 'stt',
        runtimeApi: 'browser-web-speech',
        enabled: true,
        configured: true,
        verified: true,
      }),
    ])
    expect(caps.sttReady).toBe(false)
    expect(caps.selectableSttProviderIds).toEqual([])
  })

  test('excludes kagi and searxng research providers from chatReady and selectableChatProviderIds', () => {
    expect(isResearchProviderId('kagi')).toBe(true)
    expect(isResearchProviderId('searxng')).toBe(true)
    expect(isResearchProviderId('xai')).toBe(false)

    const caps = computeAiCapabilities([
      makeProvider({ id: 'kagi', lane: 'chat', runtimeApi: 'openai-completions', verified: true }),
      makeProvider({ id: 'searxng', lane: 'chat', runtimeApi: 'openai-completions', verified: true }),
    ])
    expect(caps.chatReady).toBe(false)
    expect(caps.selectableChatProviderIds).toEqual([])
  })

  test('realtimeVoiceReady requires enabled, configured, and verified realtime voice provider', () => {
    const unverified = computeAiCapabilities([
      makeProvider({ id: 'xai-realtime', lane: 'voice', runtimeApi: 'xai-realtime', mode: 'realtime', verified: false }),
    ])
    expect(unverified.realtimeVoiceReady).toBe(false)
    expect(unverified.voiceReady).toBe(false)
    expect(unverified.selectableVoiceProviderIds).toEqual([])

    const disabled = computeAiCapabilities([
      makeProvider({ id: 'xai-realtime', lane: 'voice', runtimeApi: 'xai-realtime', mode: 'realtime', enabled: false, verified: true }),
    ])
    expect(disabled.realtimeVoiceReady).toBe(false)
    expect(disabled.voiceReady).toBe(false)

    const ready = computeAiCapabilities([
      makeProvider({ id: 'xai-realtime', lane: 'voice', runtimeApi: 'xai-realtime', mode: 'realtime', verified: true }),
    ])
    expect(ready.realtimeVoiceReady).toBe(true)
    expect(ready.modularVoiceReady).toBe(false)
    expect(ready.voiceReady).toBe(true)
    expect(ready.selectableVoiceProviderIds).toEqual(['xai-realtime'])
  })

  test('modularVoiceReady requires verified STT + verified TTS + enabled/configured Chat', () => {
    const stt = makeProvider({ id: 'openai-whisper', lane: 'stt', runtimeApi: 'openai-whisper', verified: true })
    const tts = makeProvider({ id: 'openai-tts', lane: 'voice', runtimeApi: 'openai-tts', mode: 'tts', verified: true })
    const chat = makeProvider({ id: 'deepseek', lane: 'chat', runtimeApi: 'openai-completions', verified: false })

    expect(computeAiCapabilities([stt, tts]).modularVoiceReady).toBe(false)
    expect(computeAiCapabilities([stt, chat]).modularVoiceReady).toBe(false)
    expect(computeAiCapabilities([tts, chat]).modularVoiceReady).toBe(false)
    expect(computeAiCapabilities([{ ...stt, verified: false }, tts, chat]).modularVoiceReady).toBe(false)
    expect(computeAiCapabilities([stt, { ...tts, verified: false }, chat]).modularVoiceReady).toBe(false)

    const full = computeAiCapabilities([stt, tts, chat])
    expect(full.sttReady).toBe(true)
    expect(full.ttsReady).toBe(true)
    expect(full.chatReady).toBe(true)
    expect(full.realtimeVoiceReady).toBe(false)
    expect(full.modularVoiceReady).toBe(true)
    expect(full.voiceReady).toBe(true)
    expect(full.selectableChatProviderIds).toEqual(['deepseek'])
    expect(full.selectableSttProviderIds).toEqual(['openai-whisper'])
    expect(full.selectableVoiceProviderIds).toEqual(['openai-tts'])
  })

  test('inferVoiceProviderMode honors explicit mode and falls back to runtimeApi', () => {
    expect(inferVoiceProviderMode({ mode: 'tts', runtimeApi: 'xai-realtime' })).toBe('tts')
    expect(inferVoiceProviderMode({ runtimeApi: 'xai-realtime' })).toBe('realtime')
    expect(inferVoiceProviderMode({ runtimeApi: 'openai-realtime' })).toBe('realtime')
    expect(inferVoiceProviderMode({ runtimeApi: 'elevenlabs-tts' })).toBe('tts')
    expect(inferVoiceProviderMode({ runtimeApi: 'openai-tts' })).toBe('tts')
  })
})
