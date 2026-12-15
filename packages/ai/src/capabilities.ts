import type { ProviderLane } from './providers'

export const RESEARCH_PROVIDER_IDS = new Set(['kagi', 'searxng'])

export function isResearchProviderId(id: string): boolean {
  return RESEARCH_PROVIDER_IDS.has(id)
}

export interface ProviderCapabilityInput {
  id: string
  lane: ProviderLane
  runtimeApi: string
  enabled: boolean
  configured: boolean
  verified: boolean
  mode?: 'realtime' | 'tts'
}

export interface AiCapabilitiesDTO {
  chatReady: boolean
  sttReady: boolean
  ttsReady: boolean
  realtimeVoiceReady: boolean
  modularVoiceReady: boolean
  voiceReady: boolean
  selectableChatProviderIds: string[]
  selectableDecisionProviderIds: string[]
  selectableSttProviderIds: string[]
  selectableVoiceProviderIds: string[]
}

export type AiCapabilities = AiCapabilitiesDTO

export function createDefaultAiCapabilities(): AiCapabilitiesDTO {
  return {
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
  }
}

export function inferVoiceProviderMode(
  provider: Pick<ProviderCapabilityInput, 'mode' | 'runtimeApi'>,
): 'realtime' | 'tts' {
  if (provider.mode === 'realtime' || provider.mode === 'tts') {
    return provider.mode
  }
  return provider.runtimeApi === 'xai-realtime' || provider.runtimeApi === 'openai-realtime'
    ? 'realtime'
    : 'tts'
}

export function computeAiCapabilities(
  providers: readonly ProviderCapabilityInput[],
): AiCapabilitiesDTO {
  const selectableChat = providers.filter(
    (p) => p.lane === 'chat' && !isResearchProviderId(p.id) && p.enabled && p.configured,
  )
  const selectableDecision = providers.filter(
    (p) => p.lane === 'decision' && p.enabled && p.configured,
  )
  const selectableStt = providers.filter(
    (p) =>
      p.lane === 'stt' &&
      p.runtimeApi !== 'browser-web-speech' &&
      p.enabled &&
      p.configured &&
      p.verified,
  )
  const selectableVoice = providers.filter(
    (p) => p.lane === 'voice' && p.enabled && p.configured && p.verified,
  )

  const chatReady = selectableChat.length > 0
  const sttReady = selectableStt.length > 0
  const ttsReady = selectableVoice.some((p) => inferVoiceProviderMode(p) === 'tts')
  const realtimeVoiceReady = selectableVoice.some((p) => inferVoiceProviderMode(p) === 'realtime')
  const modularVoiceReady = sttReady && ttsReady && chatReady
  const voiceReady = realtimeVoiceReady || modularVoiceReady

  return {
    chatReady,
    sttReady,
    ttsReady,
    realtimeVoiceReady,
    modularVoiceReady,
    voiceReady,
    selectableChatProviderIds: selectableChat.map((p) => p.id),
    selectableDecisionProviderIds: selectableDecision.map((p) => p.id),
    selectableSttProviderIds: selectableStt.map((p) => p.id),
    selectableVoiceProviderIds: selectableVoice.map((p) => p.id),
  }
}
