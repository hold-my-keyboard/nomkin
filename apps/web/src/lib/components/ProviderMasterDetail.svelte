<script lang="ts">
  import { sanitizeHref } from '$lib/client/markdown'
import { onDestroy, onMount } from 'svelte'
  import {
    BUILTIN_CHAT_PROVIDERS,
    BUILTIN_DECISION_PROVIDERS,
    BUILTIN_STT_PROVIDERS,
    EFFORT_LABELS,
    isResearchProviderId,
    type AuthMode,
    type ProviderLane,
    type ProviderModelInfo,
    type ProviderSignInSpec,
    type SignInStatus,
  } from '@meal-plan/ai'
  import {
    Badge,
    Button,
    Card,
    Dialog,
    Select,
    Switch,
    Tabs,
    VoiceInput,
    type SelectOption,
    type TabItem,
  } from '@meal-plan/ui'
  import {
    AlertTriangle,
    AudioWaveform,
    CheckCircle2,
    Copy,
    Cpu,
    ExternalLink,
    Eye,
    EyeOff,
    Globe,
    KeyRound,
    Loader2,
    Play,
    Plus,
    RefreshCw,
    RotateCcw,
    Save,
    Server,
    ShieldCheck,
    Trash2,
    Volume2,
    XCircle,
  } from '@lucide/svelte'
  import {
    api,
    type AiCapabilitiesDTO,
    type OAuthAction,
    type ProviderRecordDTO,
  } from '$lib/client/api'
  import { appState } from '$lib/client/state.svelte'

  type WorkbenchTab = ProviderLane | 'research'

  type ProviderRecordWithMeta = ProviderRecordDTO & {
    primitives?: string[]
    modalities?: string[]
    supportsVocabularyPrompt?: boolean
    signIn?: ProviderSignInSpec | null
    updatedAt?: string | null
  }

  interface ProviderDraft {
    label: string
    baseUrl: string
    apiKey: string
    authMode: AuthMode
    runtimeApi: string
    enabled: boolean
    defaultModel: string
    defaultVoice: string
    vocabularyPrompt: string
    modelIds: string[]
    visionCapable: boolean
    reasoning: boolean
    customHeadersText: string
    customCaPem: string
    /** Google AI Ultra: app Desktop-app OAuth client (secret only sent when replaced). */
    oauthClientId: string
    oauthClientSecret: string
  }

  interface Props {
    scope: 'household' | 'site'
    readOnly?: boolean
  }

  let { scope, readOnly = false }: Props = $props()

  const DEFAULT_FOOD_VOCAB =
    'Fairlife, Chobani Zero Sugar, Kirkland Signature, Quest, Siete, Core Power, Fage, Oikos Pro, Martin’s Super Markets, Meijer, Aldi, macros, air fryer'

  const RUNTIME_API_OPTIONS: SelectOption[] = [
    { value: 'openai-completions', label: 'OpenAI Chat Completions', description: '/v1/chat/completions' },
    { value: 'openai-responses', label: 'OpenAI Responses', description: '/v1/responses' },
    { value: 'openai-codex-responses', label: 'OpenAI Codex Responses', description: 'ChatGPT/Codex backend' },
    { value: 'anthropic-messages', label: 'Anthropic Messages', description: '/v1/messages' },
    { value: 'google-generative-ai', label: 'Google Gemini API', description: 'generativelanguage' },
    { value: 'google-interactions', label: 'Google AI Ultra Interactions', description: 'OAuth Bearer · per-user quota' },
    { value: 'systemone', label: 'System-1 Decision API', description: 'Choice / score / box' },
    { value: 'openai-decisions', label: 'OpenAI Decisions API', description: 'Structured parallel decisions' },
    { value: 'openai-whisper', label: 'OpenAI Whisper STT', description: '/v1/audio/transcriptions' },
    { value: 'groq-whisper', label: 'Groq Whisper STT', description: 'OpenAI-compat Whisper' },
    { value: 'elevenlabs-scribe', label: 'ElevenLabs Scribe', description: 'Speech-to-Text' },
    { value: 'deepgram', label: 'Deepgram Nova', description: 'Streaming / batch STT' },
    { value: 'xai-realtime', label: 'xAI Realtime Voice', description: 'Native speech-to-speech' },
    { value: 'openai-realtime', label: 'OpenAI Realtime Voice', description: 'Native speech-to-speech' },
    { value: 'openai-tts', label: 'OpenAI TTS', description: '/v1/audio/speech' },
    { value: 'elevenlabs-tts', label: 'ElevenLabs TTS', description: 'Neural speech synthesis' },
    { value: 'browser-web-speech', label: 'Browser Web Speech', description: 'Local browser fallback' },
  ]

  const CUSTOM_CHAT_RUNTIME_OPTIONS: SelectOption[] = [
    { value: 'openai-completions', label: 'OpenAI Chat Completions', description: '/v1/chat/completions' },
    { value: 'openai-responses', label: 'OpenAI Responses', description: '/v1/responses' },
    { value: 'anthropic-messages', label: 'Anthropic Messages', description: '/v1/messages' },
    { value: 'google-generative-ai', label: 'Google Gemini API', description: 'generativelanguage' },
  ]

  const LANE_RUNTIME_APIS: Record<ProviderLane, string[]> = {
    chat: ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'],
    decision: ['systemone', 'openai-decisions'],
    stt: ['openai-whisper', 'groq-whisper', 'elevenlabs-scribe', 'deepgram', 'browser-web-speech'],
    voice: ['openai-tts', 'elevenlabs-tts', 'xai-realtime', 'openai-realtime'],
  }

  function defaultRuntimeApiForLane(lane: ProviderLane): string {
    return LANE_RUNTIME_APIS[lane][0] ?? 'openai-completions'
  }

  function customRuntimeOptionsForLane(lane: ProviderLane): SelectOption[] {
    const allowed = new Set(LANE_RUNTIME_APIS[lane])
    const filtered = RUNTIME_API_OPTIONS.filter((opt) => allowed.has(opt.value))
    return filtered.length > 0 ? filtered : CUSTOM_CHAT_RUNTIME_OPTIONS
  }

  interface BuiltinProviderMeta {
    primitives?: readonly string[]
    modalities?: readonly string[]
    supportsVocabularyPrompt?: boolean
    signIn?: ProviderSignInSpec | null
  }

  const BUILTIN_META_MAP = new Map<string, BuiltinProviderMeta>([
    ...BUILTIN_CHAT_PROVIDERS.map((p): [string, BuiltinProviderMeta] => [
      p.id,
      { signIn: p.signIn ?? null },
    ]),
    ...BUILTIN_DECISION_PROVIDERS.map((p): [string, BuiltinProviderMeta] => [
      p.id,
      { primitives: [...p.primitives], modalities: [...p.modalities] },
    ]),
    ...BUILTIN_STT_PROVIDERS.map((p): [string, BuiltinProviderMeta] => [
      p.id,
      { supportsVocabularyPrompt: p.supportsVocabularyPrompt },
    ]),
  ])

  let activeTab = $state<WorkbenchTab>('chat')
  let dbProviders = $state<ProviderRecordWithMeta[]>([])
  let loading = $state(true)
  let selectedId = $state<string>('')
  let drafts = $state<Record<string, ProviderDraft>>({})

  let savingId = $state<string | null>(null)
  let testingId = $state<string | null>(null)
  let fetchingModelsId = $state<string | null>(null)
  let deletingId = $state<string | null>(null)
  let customModelInput = $state('')

  // Add Custom Endpoint Dialog State
  let customDialogOpen = $state(false)
  let customForm = $state({
    lane: 'chat' as ProviderLane,
    id: 'radiance-local',
    label: 'Local Radiance Stack',
    baseUrl: 'http://localhost:8000/v1',
    runtimeApi: 'openai-completions',
    apiKey: '',
    visionCapable: true,
    reasoning: true,
    modelIdsText: '',
  })
  let customTesting = $state(false)
  let customSaving = $state(false)
  let customTestNote = $state<string | null>(null)

  // Headless Device-Code OAuth Dialog State
  let oauthDialogOpen = $state(false)
  let oauthModalProvider = $state<{ id: string; label: string } | null>(null)
  let oauthStatus = $state<SignInStatus | null>(null)
  let oauthLoading = $state(false)
  let oauthError = $state<string | null>(null)
  let oauthPollTimer: ReturnType<typeof setInterval> | null = null
  let oauthFlow = $state<ProviderSignInSpec | null>(null)
  let oauthCallbackInput = $state('')
  let oauthSubmittingInput = $state(false)
  const oauthWaiting = $derived(
    Boolean(oauthStatus?.login && (oauthStatus.login.phase === 'waiting' || oauthStatus.login.phase === 'starting')),
  )
  const oauthConnected = $derived(
    Boolean(oauthStatus?.signedIn && (!oauthStatus.login || oauthStatus.login.phase === 'done')),
  )

  // Live STT Mic Test & TTS Speak Test
  let sttTestOutput = $state('')
  let ttsSampleText = $state('Air fryer chicken fajitas with 45 grams of protein per serving.')
  let speakingTest = $state(false)

  // Web Research (Kagi & SearXNG) State (Site Scope Only)
  let kagiKeyDraft = $state('')
  let searxngUrlDraft = $state('http://localhost:8085')
  let savingResearchId = $state<'kagi' | 'searxng' | null>(null)
  let testingResearchId = $state<'kagi' | 'searxng' | null>(null)
  let revealedSecrets = $state<Record<string, boolean>>({})

  function toggleRevealSecret(key: string) {
    revealedSecrets = { ...revealedSecrets, [key]: !revealedSecrets[key] }
  }

  const adapter = $derived.by(() => {
    if (scope === 'household') {
      return {
        list: async (): Promise<{ providers: ProviderRecordWithMeta[]; capabilities?: AiCapabilitiesDTO }> => {
          const res = await api.listHouseholdProviders()
          return { providers: res.providers as ProviderRecordWithMeta[], capabilities: res.capabilities }
        },
        save: (id: string, body: Parameters<typeof api.saveHouseholdProvider>[1]) =>
          api.saveHouseholdProvider(id, body),
        remove: (id: string) => api.deleteHouseholdProvider(id),
        test: (id: string, body?: { baseUrl?: string; apiKey?: string; runtimeApi?: string }) =>
          api.testHouseholdProvider(id, body),
        models: (id: string, body?: { baseUrl?: string; apiKey?: string; runtimeApi?: string; saveToConfig?: boolean }) =>
          api.fetchHouseholdProviderModels(id, body),
        oauth: (id: string, action: OAuthAction, input?: string) =>
          api.householdProviderOAuth(id, action, input),
      }
    }
    return {
      list: async (): Promise<{ providers: ProviderRecordWithMeta[]; capabilities?: AiCapabilitiesDTO }> => {
        const list = await api.listProviders()
        return { providers: list as ProviderRecordWithMeta[] }
      },
      save: (id: string, body: Parameters<typeof api.saveProvider>[1]) => api.saveProvider(id, body),
      remove: (id: string) => api.deleteProvider(id),
      test: (id: string, body?: { baseUrl?: string; apiKey?: string; runtimeApi?: string }) =>
        api.testProvider(id, body),
      models: (id: string, body?: { baseUrl?: string; apiKey?: string; runtimeApi?: string; saveToConfig?: boolean }) =>
        api.fetchProviderModels(id, body),
      oauth: (id: string, action: OAuthAction, input?: string) => api.oauthAction(id, action, input),
    }
  })

  function formatCustomHeaders(headers?: Record<string, string>): string {
    if (!headers || Object.keys(headers).length === 0) return ''
    return Object.entries(headers)
      .map(([k, v]) => `${k}: ${v}`)
      .join('\n')
  }

  function parseCustomHeaders(raw: string): Record<string, string> | undefined {
    const trimmed = raw.trim()
    if (!trimmed) return undefined
    if (trimmed.startsWith('{')) {
      const parsed = JSON.parse(trimmed) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Custom Headers JSON must be a flat key-value object')
      }
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        const key = k.trim()
        if (!key || v === undefined || v === null) continue
        out[key] = String(v)
      }
      return Object.keys(out).length > 0 ? out : undefined
    }
    const out: Record<string, string> = {}
    for (const line of trimmed.split('\n')) {
      const clean = line.trim()
      if (!clean) continue
      const sep = clean.indexOf(':')
      if (sep <= 0) {
        throw new Error(`Invalid header line "${clean}" — use "Header-Name: value" or JSON object`)
      }
      const k = clean.slice(0, sep).trim()
      const v = clean.slice(sep + 1).trim()
      if (k) out[k] = v
    }
    return Object.keys(out).length > 0 ? out : undefined
  }

  function buildDraftFromProvider(p: ProviderRecordWithMeta): ProviderDraft {
    const modelIds = [...new Set([...(p.configJson?.modelIds ?? []), ...(p.models?.map((m) => m.id) ?? [])])]
    const fallbackModel = p.models?.[0]?.id ?? ''
    const fallbackVoice = p.fallbackVoices?.[0] ?? ''
    return {
      label: p.label,
      baseUrl: p.baseUrl ?? p.defaultBaseUrl ?? '',
      apiKey: '',
      authMode: p.authMode,
      runtimeApi: p.runtimeApi,
      enabled: p.enabled,
      defaultModel: p.configJson?.defaultModel ?? fallbackModel,
      defaultVoice: p.configJson?.defaultVoice ?? fallbackVoice,
      vocabularyPrompt: p.configJson?.vocabularyPrompt ?? DEFAULT_FOOD_VOCAB,
      modelIds,
      visionCapable: Boolean(p.configJson?.visionCapable ?? p.visionCapable),
      reasoning: Boolean(p.configJson?.reasoning),
      customHeadersText: formatCustomHeaders(p.configJson?.customHeaders),
      customCaPem: p.configJson?.customCaPem ?? '',
      oauthClientId: scope === 'site' ? (p.oauthClient?.clientId ?? '') : '',
      oauthClientSecret: '',
    }
  }

  function syncDrafts(list: ProviderRecordWithMeta[], forceIds?: string[]) {
    const next: Record<string, ProviderDraft> = {}
    const forceSet = forceIds ? new Set(forceIds) : null
    for (const p of list) {
      if (!forceSet || forceSet.has(p.id) || !drafts[p.id]) {
        next[p.id] = buildDraftFromProvider(p)
      } else {
        next[p.id] = drafts[p.id]!
      }
    }
    drafts = next
  }

  function getSaved(id: string): ProviderRecordWithMeta | undefined {
    return dbProviders.find((p) => p.id === id)
  }

  function laneProvidersFor(tab: WorkbenchTab): ProviderRecordWithMeta[] {
    if (tab === 'research') return []
    if (tab === 'chat') {
      return dbProviders.filter((p) => p.lane === 'chat' && !isResearchProviderId(p.id))
    }
    return dbProviders.filter((p) => p.lane === tab)
  }

  function ensureValidSelection(tab: WorkbenchTab) {
    if (tab === 'research') return
    const list = laneProvidersFor(tab)
    if (list.length === 0) {
      selectedId = ''
      return
    }
    if (list.some((p) => p.id === selectedId)) return
    const firstActive = list.find((p) => p.enabled && Boolean(p.configured))
    selectedId = (firstActive ?? list[0])!.id
  }

  async function loadProviders(forceDraftIds?: string[]) {
    loading = true
    try {
      const res = await adapter.list()
      dbProviders = res.providers
      syncDrafts(res.providers, forceDraftIds)

      if (scope === 'site') {
        const searx = res.providers.find((p) => p.id === 'searxng')
        searxngUrlDraft = searx?.baseUrl || 'http://localhost:8085'
      }

      ensureValidSelection(activeTab)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to load AI providers', 'danger')
    } finally {
      loading = false
    }
  }

  onMount(() => {
    void loadProviders()
  })

  onDestroy(() => {
    stopOAuthPolling()
  })

  function countReady(tab: WorkbenchTab): number {
    if (tab === 'research') {
      const kagi = getSaved('kagi')
      const searx = getSaved('searxng')
      return [kagi, searx].filter((p) => p && p.enabled && Boolean(p.configured)).length
    }
    return laneProvidersFor(tab).filter((p) => p.enabled && Boolean(p.configured)).length
  }

  const tabItems = $derived.by<TabItem[]>(() => {
    if (scope === 'household') {
      return [
        { value: 'chat', label: 'Chat & Vision', badge: countReady('chat') },
        { value: 'decision', label: 'Decision / System-1', badge: countReady('decision') },
        { value: 'stt', label: 'Speech-to-Text', badge: countReady('stt') },
        { value: 'voice', label: 'Voice & Realtime', badge: countReady('voice') },
      ]
    }
    return [
      { value: 'chat', label: 'Chat & Vision', badge: countReady('chat') },
      { value: 'decision', label: 'Decision / System-1', badge: countReady('decision') },
      { value: 'research', label: 'Web Research', badge: countReady('research') },
    ]
  })

  const currentLaneProviders = $derived(laneProvidersFor(activeTab))

  const selectedProvider = $derived.by<ProviderRecordWithMeta | null>(() => {
    if (activeTab === 'research') return null
    return currentLaneProviders.find((p) => p.id === selectedId) ?? currentLaneProviders[0] ?? null
  })

  const selectedMeta = $derived(
    selectedProvider ? BUILTIN_META_MAP.get(selectedProvider.id) : undefined,
  )

  const selectedDraft = $derived(selectedProvider ? drafts[selectedProvider.id] : undefined)

  function providerStatusLabel(p: ProviderRecordWithMeta): string {
    if (!p.enabled) return 'Disabled'
    if (!p.configured) return 'Not Configured'
    if (p.verified) return 'Verified'
    if (p.lastTestError) return 'Test Failed'
    return 'Configured'
  }

  function providerStatusTone(p: ProviderRecordWithMeta): 'success' | 'primary' | 'warning' | 'danger' | 'neutral' {
    if (!p.enabled) return 'neutral'
    if (!p.configured) return 'warning'
    if (p.verified) return 'success'
    if (p.lastTestError) return 'danger'
    return 'primary'
  }

  const mobileProviderOptions = $derived<SelectOption[]>(
    currentLaneProviders.map((p) => ({
      value: p.id,
      label: p.isCustom ? `${p.label} (Custom)` : p.label,
      description: `${providerStatusLabel(p)} · ${p.runtimeApi}`,
    })),
  )

  const authModeOptions = $derived.by<SelectOption[]>(() => {
    const oauthLabel =
      selectedProvider?.signIn?.flow === 'google-ai-ultra' ? 'Google OAuth (PKCE + DPoP)' : 'Device-Code OAuth'
    const opts: SelectOption[] = [
      { value: 'api-key', label: 'API Key (Bearer)' },
      { value: 'none', label: 'None (Local / Open)' },
      { value: 'custom-header', label: 'Custom Header' },
    ]
    if (selectedProvider?.supportsOAuth) {
      opts.push({ value: 'oauth', label: oauthLabel })
    }
    const allowed = selectedProvider?.authModes
    return allowed && allowed.length > 0 ? opts.filter((o) => allowed.includes(o.value as AuthMode)) : opts
  })

  function formatModelMeta(m: ProviderModelInfo): string | undefined {
    const tags: string[] = []
    if (m.contextWindow && m.contextWindow > 0) {
      tags.push(
        m.contextWindow >= 1_000_000
          ? `${Number((m.contextWindow / 1_000_000).toFixed(1))}M ctx`
          : `${Math.round(m.contextWindow / 1000)}k ctx`,
      )
    }
    if (m.vision === true) tags.push('Vision')
    else if (m.vision === false) tags.push('Text only')
    if (m.supportedEfforts && m.supportedEfforts.length > 0) {
      const nonOff = m.supportedEfforts.filter((e) => e !== 'off')
      if (nonOff.length > 0) {
        tags.push(`Thinking: ${m.supportedEfforts.map((e) => EFFORT_LABELS[e]).join('/')}`)
      }
    } else if (m.reasoning) {
      tags.push('Reasoning')
    }
    return tags.length > 0 ? tags.join(' · ') : undefined
  }

  const modelSelectOptions = $derived.by<SelectOption[]>(() => {
    if (!selectedProvider || !selectedDraft) return []
    const seen = new Set<string>()
    const out: SelectOption[] = []
    for (const m of selectedProvider.models ?? []) {
      if (seen.has(m.id)) continue
      seen.add(m.id)
      out.push({
        value: m.id,
        label: m.label || m.id,
        description: formatModelMeta(m),
      })
    }
    for (const mid of selectedDraft.modelIds) {
      if (!mid || seen.has(mid)) continue
      seen.add(mid)
      out.push({ value: mid, label: mid })
    }
    if (selectedDraft.defaultModel && !seen.has(selectedDraft.defaultModel)) {
      seen.add(selectedDraft.defaultModel)
      out.push({ value: selectedDraft.defaultModel, label: selectedDraft.defaultModel })
    }
    return out
  })

  const voiceSelectOptions = $derived.by<SelectOption[]>(() => {
    const voices = selectedProvider?.fallbackVoices ?? []
    const out = voices.map((v) => ({ value: v, label: v }))
    if (selectedDraft?.defaultVoice && !voices.includes(selectedDraft.defaultVoice)) {
      out.unshift({ value: selectedDraft.defaultVoice, label: selectedDraft.defaultVoice })
    }
    return out
  })

  function handleTabChange(next: string) {
    activeTab = next as WorkbenchTab
    customModelInput = ''
    ensureValidSelection(activeTab)
  }

  function hasUnsavedChanges(saved: ProviderRecordWithMeta, d: ProviderDraft): boolean {
    if (d.apiKey.trim().length > 0) return true
    if (d.baseUrl.trim() !== (saved.baseUrl ?? saved.defaultBaseUrl ?? '').trim()) return true
    if (d.runtimeApi.trim() !== saved.runtimeApi.trim()) return true
    if (d.authMode !== saved.authMode) return true
    if (d.label.trim() !== saved.label.trim()) return true
    const baselineModel = (saved.configJson?.defaultModel ?? saved.models?.[0]?.id ?? '').trim()
    const baselineVoice = (saved.configJson?.defaultVoice ?? saved.fallbackVoices?.[0] ?? '').trim()
    if (d.defaultModel.trim() !== baselineModel) return true
    if (d.defaultVoice.trim() !== baselineVoice) return true
    if (saved.lane === 'stt' && d.vocabularyPrompt !== (saved.configJson?.vocabularyPrompt ?? DEFAULT_FOOD_VOCAB)) {
      return true
    }
    if (
      (saved.lane === 'chat' || saved.isCustom) &&
      (d.visionCapable !== Boolean(saved.configJson?.visionCapable ?? saved.visionCapable) ||
        d.reasoning !== Boolean(saved.configJson?.reasoning))
    ) {
      return true
    }
    if (d.customCaPem !== (saved.configJson?.customCaPem ?? '')) return true
    if (d.customHeadersText.trim() !== formatCustomHeaders(saved.configJson?.customHeaders).trim()) return true
    if (scope === 'site' && saved.oauthClient) {
      if (d.oauthClientSecret.trim().length > 0) return true
      if (d.oauthClientId.trim() !== (saved.oauthClient.clientId ?? '').trim()) return true
    }
    return false
  }

  function isOAuthOnly(p: ProviderRecordWithMeta): boolean {
    return Boolean(p.authModes && p.authModes.length === 1 && p.authModes[0] === 'oauth')
  }

  function replaceProviderInList(updated: ProviderRecordWithMeta, opts?: { preserveDraft?: boolean }) {
    const idx = dbProviders.findIndex((p) => p.id === updated.id)
    if (idx >= 0) {
      dbProviders = dbProviders.map((p) => (p.id === updated.id ? updated : p))
    } else {
      dbProviders = [...dbProviders, updated]
    }
    const existingDraft = drafts[updated.id]
    if (opts?.preserveDraft && existingDraft) {
      drafts = {
        ...drafts,
        [updated.id]: {
          ...existingDraft,
          enabled: updated.enabled,
        },
      }
    } else {
      drafts = {
        ...drafts,
        [updated.id]: buildDraftFromProvider(updated),
      }
    }
  }

  async function toggleEnabled(p: ProviderRecordWithMeta, next: boolean) {
    if (readOnly) return
    savingId = p.id
    try {
      const res = await adapter.save(p.id, { enabled: next })
      if (res.provider) {
        replaceProviderInList(res.provider as ProviderRecordWithMeta, { preserveDraft: true })
      } else {
        dbProviders = dbProviders.map((item) =>
          item.id === p.id ? { ...item, enabled: next } : item,
        )
        if (drafts[p.id]) {
          drafts = {
            ...drafts,
            [p.id]: { ...drafts[p.id]!, enabled: next },
          }
        }
      }
      await appState.refreshCapabilities()
      appState.pushToast(`${p.label} ${next ? 'enabled' : 'disabled'}`, 'info', 2500)
    } catch (err) {
      if (drafts[p.id]) {
        drafts[p.id]!.enabled = p.enabled
      }
      appState.pushToast(err instanceof Error ? err.message : 'Failed to update provider status', 'danger')
    } finally {
      savingId = null
    }
  }

  async function saveProviderConfig(
    p: ProviderRecordWithMeta,
    opts?: { silent?: boolean },
  ): Promise<boolean> {
    if (readOnly) return false
    const d = drafts[p.id]
    if (!d) return false

    let parsedHeaders: Record<string, string> | undefined
    try {
      parsedHeaders = parseCustomHeaders(d.customHeadersText)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Invalid custom headers', 'danger')
      return false
    }

    savingId = p.id
    try {
      const defaultModelTrimmed = d.defaultModel.trim()
      const defaultVoiceTrimmed = d.defaultVoice.trim()
      const cleanModelIds = [...new Set(d.modelIds.map((m) => m.trim()).filter(Boolean))]
      if (defaultModelTrimmed && !cleanModelIds.includes(defaultModelTrimmed)) {
        cleanModelIds.unshift(defaultModelTrimmed)
      }

      const res = await adapter.save(p.id, {
        lane: p.lane,
        label: d.label.trim() || p.label,
        runtimeApi: d.runtimeApi.trim() || p.runtimeApi,
        baseUrl: d.baseUrl.trim(),
        authMode: isOAuthOnly(p) ? 'oauth' : d.authMode,
        apiKey: isOAuthOnly(p) ? undefined : d.apiKey.trim() || undefined,
        ...(scope === 'site' && p.oauthClient
          ? {
              oauthClientId: d.oauthClientId.trim() || null,
              ...(d.oauthClientSecret.trim() ? { oauthClientSecret: d.oauthClientSecret.trim() } : {}),
            }
          : {}),
        isCustom: p.isCustom,
        enabled: d.enabled,
        configJson: {
          modelIds: cleanModelIds.length > 0 ? cleanModelIds : undefined,
          defaultModel: defaultModelTrimmed || undefined,
          defaultVoice: defaultVoiceTrimmed || undefined,
          visionCapable: p.lane === 'chat' || p.isCustom ? d.visionCapable : undefined,
          reasoning: p.lane === 'chat' || p.isCustom ? d.reasoning : undefined,
          vocabularyPrompt: p.lane === 'stt' ? d.vocabularyPrompt : undefined,
          customHeaders: parsedHeaders,
          customCaPem: d.customCaPem.trim() || undefined,
        },
      })

      if (res.provider) {
        replaceProviderInList(res.provider as ProviderRecordWithMeta)
      } else {
        await loadProviders([p.id])
      }
      await appState.refreshCapabilities()
      if (!opts?.silent) {
        appState.pushToast(`Saved encrypted settings for ${p.label}`, 'success')
      }
      return true
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Save failed', 'danger')
      return false
    } finally {
      savingId = null
    }
  }

  async function clearProviderSecret(p: ProviderRecordWithMeta) {
    if (readOnly) return
    savingId = p.id
    try {
      const res = await adapter.save(p.id, { clearSecret: true })
      if (drafts[p.id]) drafts[p.id]!.apiKey = ''
      if (res.provider) {
        replaceProviderInList(res.provider as ProviderRecordWithMeta)
      } else {
        await loadProviders([p.id])
      }
      await appState.refreshCapabilities()
      appState.pushToast(`Cleared saved credential for ${p.label}`, 'info')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to clear credential', 'danger')
    } finally {
      savingId = null
    }
  }

  async function testConnection(p: ProviderRecordWithMeta) {
    if (readOnly) return
    const d = drafts[p.id]
    if (!d) return

    if (hasUnsavedChanges(p, d)) {
      const ok = await saveProviderConfig(p, { silent: true })
      if (!ok) return
    }

    testingId = p.id
    try {
      // Send empty override body so the backend persists `verified` and `lastTest*` to Postgres
      const res = await adapter.test(p.id, {})
      if (res.provider) {
        replaceProviderInList(res.provider as ProviderRecordWithMeta)
      } else {
        await loadProviders([p.id])
      }
      if (res.models?.length && drafts[p.id]) {
        const nextModels = res.source === 'live' ? [...res.models] : [...new Set([...drafts[p.id]!.modelIds, ...res.models])]
        drafts[p.id]!.modelIds = nextModels
        if (!drafts[p.id]!.defaultModel || (res.source === 'live' && !nextModels.includes(drafts[p.id]!.defaultModel))) {
          drafts[p.id]!.defaultModel = nextModels[0] ?? ''
        }
      }
      await appState.refreshCapabilities()

      const reachable = Boolean(res.reachable ?? res.ok)
      if (reachable) {
        appState.pushToast(
          res.message ?? `Verified ${p.label}${res.latencyMs ? ` (${res.latencyMs}ms)` : ''}`,
          'success',
        )
      } else {
        appState.pushToast(res.error ?? res.message ?? `${p.label} verification failed`, 'danger')
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Connection test failed', 'danger')
    } finally {
      testingId = null
    }
  }

  async function fetchModels(p: ProviderRecordWithMeta) {
    const d = drafts[p.id]
    if (!d) return
    fetchingModelsId = p.id
    try {
      const canSave = !readOnly && !hasUnsavedChanges(p, d)
      const res = await adapter.models(p.id, {
        baseUrl: d.baseUrl.trim(),
        apiKey: d.apiKey.trim() || undefined,
        runtimeApi: d.runtimeApi,
        saveToConfig: canSave,
      })
      if (!res.ok) throw new Error(res.error ?? 'Could not list /v1/models')
      const models = res.models ?? []
      if (models.length > 0) {
        const nextModels = res.live ? [...models] : [...new Set([...d.modelIds, ...models])]
        d.modelIds = nextModels
        if (!d.defaultModel || (res.live && !nextModels.includes(d.defaultModel))) {
          d.defaultModel = nextModels[0]!
        }
        const details = (res as { modelDetails?: ProviderModelInfo[] }).modelDetails
        if (details && details.length > 0) {
          dbProviders = dbProviders.map((row) =>
            row.id === p.id ? { ...row, models: details, modelIds: nextModels } : row,
          )
        }
      }
      if (canSave) {
        await loadProviders([p.id])
      }
      appState.pushToast(
        `Fetched ${models.length} model${models.length === 1 ? '' : 's'} for ${p.label}`,
        'success',
      )
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Model fetch failed', 'danger')
    } finally {
      fetchingModelsId = null
    }
  }

  async function deleteOrResetProvider(p: ProviderRecordWithMeta) {
    if (readOnly) return
    deletingId = p.id
    try {
      await adapter.remove(p.id)
      const nextDrafts = { ...drafts }
      delete nextDrafts[p.id]
      drafts = nextDrafts
      await loadProviders()
      await appState.refreshCapabilities()
      appState.pushToast(
        p.isCustom ? `Deleted custom endpoint ${p.label}` : `Reset ${p.label} to defaults`,
        'info',
      )
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Action failed', 'danger')
    } finally {
      deletingId = null
    }
  }

  function addCustomModelToDraft(p: ProviderRecordWithMeta) {
    const trimmed = customModelInput.trim()
    const d = drafts[p.id]
    if (!trimmed || !d) return
    if (!d.modelIds.includes(trimmed)) {
      d.modelIds = [...d.modelIds, trimmed]
    }
    d.defaultModel = trimmed
    customModelInput = ''
  }

  // Custom Endpoint Dialog Helpers
  function openCustomDialog() {
    customTestNote = null
    const lane: ProviderLane = activeTab === 'research' ? 'chat' : activeTab
    customForm = {
      lane,
      id: 'radiance-local',
      label: 'Local Radiance Stack',
      baseUrl: 'http://localhost:8000/v1',
      runtimeApi: defaultRuntimeApiForLane(lane),
      apiKey: '',
      visionCapable: true,
      reasoning: true,
      modelIdsText: '',
    }
    customDialogOpen = true
  }

  function applyCustomPreset(preset: 'radiance' | 'ollama' | 'vllm') {
    if (preset === 'radiance') {
      customForm = {
        ...customForm,
        lane: 'chat',
        id: 'radiance-local',
        label: 'Local Radiance Stack',
        baseUrl: 'http://localhost:8000/v1',
        runtimeApi: 'openai-completions',
        apiKey: '',
        visionCapable: true,
        reasoning: true,
        modelIdsText: '',
      }
    } else if (preset === 'ollama') {
      customForm = {
        ...customForm,
        lane: 'chat',
        id: 'ollama-lan',
        label: 'Ollama (LAN)',
        baseUrl: 'http://localhost:11434/v1',
        runtimeApi: 'openai-completions',
        apiKey: '',
        visionCapable: true,
        reasoning: true,
        modelIdsText: 'llama3.3, qwen2.5:32b',
      }
    } else {
      customForm = {
        ...customForm,
        lane: 'chat',
        id: 'vllm-cluster',
        label: 'vLLM Local Server',
        baseUrl: 'http://localhost:8000/v1',
        runtimeApi: 'openai-completions',
        apiKey: '',
        visionCapable: false,
        reasoning: true,
        modelIdsText: '',
      }
    }
  }

  async function probeCustomEndpoint() {
    customTesting = true
    customTestNote = null
    try {
      const slug = customForm.id.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-')
      const existing = dbProviders.some((p) => p.id === slug)
      const targetId = existing ? slug : 'openai'
      const res = await adapter.models(targetId, {
        baseUrl: customForm.baseUrl.trim(),
        apiKey: customForm.apiKey.trim() || undefined,
        runtimeApi: customForm.runtimeApi,
      })
      if (res.live && res.models?.length) {
        customForm.modelIdsText = res.models.join(', ')
        customTestNote = `Live /v1/models succeeded (${res.latencyMs ?? '?'}ms): found ${res.models.length} models.`
      } else {
        customTestNote = res.error ?? 'Connected, no live models returned — enter model IDs manually.'
      }
    } catch (err) {
      customTestNote = err instanceof Error ? err.message : 'Endpoint probe failed'
    } finally {
      customTesting = false
    }
  }

  async function saveCustomEndpoint(e: SubmitEvent) {
    e.preventDefault()
    if (readOnly) return
    const slug = customForm.id.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '')
    if (!slug || !customForm.label.trim() || !customForm.baseUrl.trim()) {
      appState.pushToast('Slug ID, Display Label, and Base URL are required', 'warning')
      return
    }
    const modelIds = [
      ...new Set(
        customForm.modelIdsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ]
    customSaving = true
    try {
      await adapter.save(slug, {
        lane: customForm.lane,
        label: customForm.label.trim(),
        runtimeApi: customForm.runtimeApi,
        baseUrl: customForm.baseUrl.trim(),
        authMode: customForm.apiKey.trim() ? 'api-key' : 'none',
        apiKey: customForm.apiKey.trim() || undefined,
        isCustom: true,
        enabled: true,
        configJson: {
          modelIds: modelIds.length > 0 ? modelIds : undefined,
          defaultModel: modelIds[0] || undefined,
          visionCapable: customForm.lane === 'chat' ? customForm.visionCapable : undefined,
          reasoning: customForm.lane === 'chat' ? customForm.reasoning : undefined,
        },
      })
      customDialogOpen = false
      activeTab = customForm.lane
      selectedId = slug
      await loadProviders([slug])
      await appState.refreshCapabilities()
      appState.pushToast(`Added custom endpoint "${customForm.label}"`, 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not save custom endpoint', 'danger')
    } finally {
      customSaving = false
    }
  }

  // Headless Device-Code OAuth Dialog
  function stopOAuthPolling() {
    if (oauthPollTimer) {
      clearInterval(oauthPollTimer)
      oauthPollTimer = null
    }
  }

  function toSignInStatus(res: Awaited<ReturnType<typeof api.oauthAction>>): SignInStatus {
    return (
      res.status ?? {
        signedIn: Boolean(res.signedIn),
        account: res.account ?? null,
        expiresAt: res.expiresAt ?? null,
        login: res.login ?? null,
      }
    )
  }

  async function openOAuthModal(id: string, label: string) {
    if (readOnly) return
    const provider = getSaved(id)
    const d = drafts[id]
    // Persist pending Client ID / Secret (Google AI Ultra) before starting the PKCE flow.
    if (provider && d && hasUnsavedChanges(provider, d)) {
      const saved = await saveProviderConfig(provider, { silent: true })
      if (!saved) return
    }
    const fresh = getSaved(id) ?? provider
    if (fresh?.oauthClient && !fresh.oauthClient.ready) {
      appState.pushToast(
        scope === 'site'
          ? 'Enter your Google Desktop-app OAuth Client ID and Client Secret first (or set GOOGLE_AI_ULTRA_CLIENT_ID / GOOGLE_AI_ULTRA_CLIENT_SECRET).'
          : 'Google AI Ultra OAuth is not configured yet. Ask a Site Admin to configure the OAuth app in Admin › AI Providers.',
        'warning',
      )
      return
    }
    oauthModalProvider = { id, label }
    oauthFlow = fresh?.signIn ?? BUILTIN_META_MAP.get(id)?.signIn ?? null
    oauthDialogOpen = true
    oauthStatus = null
    oauthError = null
    oauthCallbackInput = ''
    oauthLoading = true
    try {
      const res = await adapter.oauth(id, 'start')
      if (!oauthDialogOpen || oauthModalProvider?.id !== id) {
        await adapter.oauth(id, 'cancel').catch(() => {})
        return
      }
      oauthStatus = toSignInStatus(res)
      if (!res.ok && res.error) oauthError = res.error
      if (res.ok) startOAuthPolling(id)
    } catch (err) {
      if (oauthDialogOpen && oauthModalProvider?.id === id) {
        oauthError = err instanceof Error ? err.message : 'Could not start OAuth sign-in'
      }
    } finally {
      if (!oauthDialogOpen || oauthModalProvider?.id === id) {
        oauthLoading = false
      }
    }
  }

  async function finishOAuthSuccess(id: string, st: SignInStatus) {
    stopOAuthPolling()
    appState.pushToast(`Signed in via OAuth (${st.account ?? id})!`, 'success')
    await loadProviders([id, 'openai-codex'])
    await appState.refreshCapabilities()
  }

  function startOAuthPolling(id: string) {
    stopOAuthPolling()
    oauthPollTimer = setInterval(async () => {
      try {
        const res = await adapter.oauth(id, 'status')
        const st = toSignInStatus(res)
        oauthStatus = st
        const phase = st.login?.phase
        if (phase === 'failed') {
          oauthError = st.login?.error ?? 'OAuth sign-in failed'
        }
        if (phase === 'done' || (st.signedIn && !st.login)) {
          await finishOAuthSuccess(id, st)
        } else if (phase === 'failed' || phase === 'cancelled') {
          stopOAuthPolling()
        }
      } catch {
        // wait next poll
      }
    }, 2500)
  }

  async function submitOAuthCallback() {
    const prov = oauthModalProvider
    const input = oauthCallbackInput.trim()
    if (!prov || !input) return
    oauthSubmittingInput = true
    oauthError = null
    try {
      const res = await adapter.oauth(prov.id, 'input', input)
      const st = toSignInStatus(res)
      oauthStatus = st
      if (!res.ok) {
        oauthError = res.error ?? st.login?.error ?? 'Could not complete sign-in with that callback URL'
      } else if (st.login?.phase === 'done' || (st.signedIn && st.login?.phase !== 'waiting')) {
        oauthCallbackInput = ''
        await finishOAuthSuccess(prov.id, st)
      }
    } catch (err) {
      oauthError = err instanceof Error ? err.message : 'Could not submit callback URL'
    } finally {
      oauthSubmittingInput = false
    }
  }

  async function handleOAuthClose() {
    stopOAuthPolling()
    const prov = oauthModalProvider
    const wasConnected = oauthConnected
    oauthDialogOpen = false
    oauthModalProvider = null
    oauthCallbackInput = ''
    if (prov && !wasConnected) {
      await adapter.oauth(prov.id, 'cancel').catch(() => {})
    }
  }

  async function signOutOAuth(id: string) {
    if (readOnly) return
    try {
      await adapter.oauth(id, 'signout')
      appState.pushToast(`Signed out of ${id} OAuth`, 'info')
      await loadProviders([id])
      await appState.refreshCapabilities()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Sign-out failed', 'danger')
    }
  }

  async function testTtsSpeak(providerId: string) {
    speakingTest = true
    const d = drafts[providerId]
    try {
      const blob = await api.speakText({
        text: ttsSampleText,
        providerId,
        voice: d?.defaultVoice || undefined,
        model: d?.defaultModel || undefined,
      })
      const url = URL.createObjectURL(blob)
      const audio = new Audio(url)
      audio.onended = () => {
        URL.revokeObjectURL(url)
        speakingTest = false
      }
      audio.onerror = () => {
        URL.revokeObjectURL(url)
        speakingTest = false
        appState.pushToast('Audio playback failed', 'warning')
      }
      await audio.play()
      appState.pushToast('Playing TTS test audio', 'success')
    } catch (err) {
      speakingTest = false
      appState.pushToast(
        err instanceof Error ? err.message : 'TTS test failed — configure key or local TTS URL',
        'warning',
      )
    }
  }

  // Site Research Engines (Kagi / SearXNG)
  async function saveResearchEngine(id: 'kagi' | 'searxng', opts?: { silent?: boolean }): Promise<boolean> {
    if (readOnly || scope !== 'site') return false
    savingResearchId = id
    try {
      if (id === 'kagi') {
        await api.saveProvider('kagi', {
          lane: 'chat',
          label: 'Kagi Search & FastGPT',
          runtimeApi: 'openai-completions',
          baseUrl: 'https://kagi.com/api/v1',
          authMode: 'api-key',
          apiKey: kagiKeyDraft.trim() || undefined,
          isCustom: false,
          enabled: true,
        })
        kagiKeyDraft = ''
      } else {
        await api.saveProvider('searxng', {
          lane: 'chat',
          label: 'SearXNG Self-Hosted Metasearch',
          runtimeApi: 'openai-completions',
          baseUrl: searxngUrlDraft.trim() || 'http://localhost:8085',
          authMode: 'none',
          isCustom: false,
          enabled: true,
        })
      }
      await loadProviders()
      if (!opts?.silent) {
        appState.pushToast(`Saved ${id === 'kagi' ? 'Kagi' : 'SearXNG'} research config`, 'success')
      }
      return true
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to save research engine', 'danger')
      return false
    } finally {
      savingResearchId = null
    }
  }

  async function clearKagiSecret() {
    if (readOnly || scope !== 'site') return
    savingResearchId = 'kagi'
    try {
      kagiKeyDraft = ''
      await api.saveProvider('kagi', { clearSecret: true })
      await loadProviders()
      appState.pushToast('Cleared saved Kagi API token', 'info')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to clear Kagi token', 'danger')
    } finally {
      savingResearchId = null
    }
  }

  async function testResearchEngine(id: 'kagi' | 'searxng') {
    if (readOnly || scope !== 'site') return
    const saved = getSaved(id)
    const needsSave =
      (id === 'kagi' && (kagiKeyDraft.trim().length > 0 || !saved)) ||
      (id === 'searxng' && (searxngUrlDraft.trim() !== (saved?.baseUrl ?? '').trim() || !saved))
    if (needsSave) {
      const ok = await saveResearchEngine(id, { silent: true })
      if (!ok) return
    }
    testingResearchId = id
    try {
      const res = await api.testProvider(id, {})
      await loadProviders()
      if (res.reachable ?? res.ok) {
        appState.pushToast(res.message ?? `${id.toUpperCase()} verified`, 'success')
      } else {
        appState.pushToast(res.error ?? res.message ?? `${id.toUpperCase()} check failed`, 'danger')
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Research check failed', 'danger')
    } finally {
      testingResearchId = null
    }
  }
</script>

<div class="space-y-5 min-w-0">
  <!-- Lane Tabs -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <Tabs value={activeTab} items={tabItems} onchange={handleTabChange} />
    <div class="flex flex-wrap items-center gap-2">
      <Badge tone="success">
        <ShieldCheck class="h-3 w-3" />
        {scope === 'household' ? 'Household-Isolated Vault' : 'Site-Global Engine Vault'}
      </Badge>
      {#if !readOnly && activeTab !== 'research'}
        <Button size="sm" variant="primary" onclick={openCustomDialog}>
          <Plus class="h-3.5 w-3.5" /> Add Custom Endpoint
        </Button>
      {/if}
    </div>
  </div>

  {#if loading}
    <div class="flex items-center justify-center gap-2 py-12 text-xs text-muted">
      <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading provider configuration...
    </div>
  {:else if activeTab === 'research' && scope === 'site'}
    <!-- SITE-GLOBAL WEB RESEARCH -->
    {@const kagiSaved = getSaved('kagi')}
    {@const searxSaved = getSaved('searxng')}
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-4 min-w-0">
      <!-- Kagi -->
      <Card
        title="Kagi Search, FastGPT & Summarizer"
        subtitle="Premium ad-free search & web extraction for shared Product Researcher and Store Scout."
      >
        {#snippet actions()}
          {#if kagiSaved?.verified}
            <Badge tone="success"><CheckCircle2 class="h-3 w-3" /> Verified</Badge>
          {:else if kagiSaved?.lastTestError}
            <Badge tone="danger"><XCircle class="h-3 w-3" /> Test Failed</Badge>
          {/if}
          <Badge tone={kagiSaved?.hasSecret || kagiSaved?.hasEnvKey ? 'primary' : 'neutral'}>
            {kagiSaved?.secretMask ?? (kagiSaved?.hasEnvKey ? 'Env Key' : 'Not Configured')}
          </Badge>
        {/snippet}

        <div class="space-y-3 text-xs">
          <label class="block space-y-1">
            <span class="text-muted">Kagi API Token (AES-256-GCM encrypted)</span>
            <div class="relative">
              <input
                type="text"
                name="kagi-api-token"
                bind:value={kagiKeyDraft}
                disabled={readOnly}
                autocomplete="off"
                autocorrect="off"
                autocapitalize="off"
                spellcheck={false}
                data-1p-ignore="true"
                data-lpignore="true"
                data-bwignore="true"
                data-form-type="other"
                placeholder={kagiSaved?.hasSecret ? `Saved (${kagiSaved.secretMask}) — paste new token to replace` : 'Paste Kagi API token...'}
                class={`h-9 w-full rounded-lg border border-input bg-surface-raised pl-2.5 pr-9 font-mono text-fg disabled:opacity-60 ${kagiKeyDraft && !revealedSecrets['kagi'] ? 'secret-mask' : ''}`}
              />
              <button
                type="button"
                onclick={() => toggleRevealSecret('kagi')}
                aria-label={revealedSecrets['kagi'] ? 'Hide Kagi token' : 'Show Kagi token'}
                class="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted hover:text-fg cursor-pointer"
              >
                {#if revealedSecrets['kagi']}<EyeOff class="h-3.5 w-3.5" />{:else}<Eye class="h-3.5 w-3.5" />{/if}
              </button>
            </div>
          </label>

          {#if kagiSaved?.lastTestMessage || kagiSaved?.lastTestError}
            <div class={`rounded-lg border px-2.5 py-2 text-[11px] ${kagiSaved.verified ? 'border-success/30 bg-success/10 text-success' : 'border-danger/30 bg-danger/10 text-danger'}`}>
              <p class="font-medium break-words">{kagiSaved.lastTestError ?? kagiSaved.lastTestMessage}</p>
              {#if kagiSaved.lastTestedAt}
                <p class="mt-0.5 text-[10px] opacity-80">
                  Tested {new Date(kagiSaved.lastTestedAt).toLocaleString()}
                  {#if kagiSaved.lastTestLatencyMs !== null} · {kagiSaved.lastTestLatencyMs}ms{/if}
                </p>
              {/if}
            </div>
          {/if}

          <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
            <div class="flex flex-wrap gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                disabled={readOnly || testingResearchId === 'kagi'}
                onclick={() => testResearchEngine('kagi')}
              >
                {#if testingResearchId === 'kagi'}<Loader2 class="h-3 w-3 animate-spin" />{:else}<Play class="h-3 w-3" />{/if}
                Test Kagi
              </Button>
              {#if kagiSaved?.hasSecret && !readOnly}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={savingResearchId === 'kagi'}
                  onclick={clearKagiSecret}
                >
                  Clear Secret
                </Button>
              {/if}
            </div>
            <Button
              size="sm"
              variant="primary"
              disabled={readOnly || savingResearchId === 'kagi'}
              onclick={() => saveResearchEngine('kagi')}
            >
              {#if savingResearchId === 'kagi'}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Save class="h-3.5 w-3.5" />{/if}
              Save
            </Button>
          </div>
        </div>
      </Card>

      <!-- SearXNG -->
      <Card
        title="SearXNG Self-Hosted Metasearch"
        subtitle="Zero-cost private web search fallback for nutrition labels, recipes, and circulars."
      >
        {#snippet actions()}
          {#if searxSaved?.verified}
            <Badge tone="success"><CheckCircle2 class="h-3 w-3" /> Verified</Badge>
          {:else if searxSaved?.lastTestError}
            <Badge tone="danger"><XCircle class="h-3 w-3" /> Test Failed</Badge>
          {:else if searxSaved?.configured}
            <Badge tone="primary">Configured</Badge>
          {:else}
            <Badge tone="neutral">Default URL</Badge>
          {/if}
        {/snippet}

        <div class="space-y-3 text-xs">
          <label class="block space-y-1">
            <span class="text-muted">SearXNG Base URL</span>
            <input
              type="url"
              bind:value={searxngUrlDraft}
              disabled={readOnly}
              placeholder="http://localhost:8085"
              class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 font-mono text-fg disabled:opacity-60"
            />
          </label>

          {#if searxSaved?.lastTestMessage || searxSaved?.lastTestError}
            <div class={`rounded-lg border px-2.5 py-2 text-[11px] ${searxSaved.verified ? 'border-success/30 bg-success/10 text-success' : 'border-danger/30 bg-danger/10 text-danger'}`}>
              <p class="font-medium break-words">{searxSaved.lastTestError ?? searxSaved.lastTestMessage}</p>
              {#if searxSaved.lastTestedAt}
                <p class="mt-0.5 text-[10px] opacity-80">
                  Tested {new Date(searxSaved.lastTestedAt).toLocaleString()}
                  {#if searxSaved.lastTestLatencyMs !== null} · {searxSaved.lastTestLatencyMs}ms{/if}
                </p>
              {/if}
            </div>
          {/if}

          <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
            <Button
              size="sm"
              variant="secondary"
              disabled={readOnly || testingResearchId === 'searxng'}
              onclick={() => testResearchEngine('searxng')}
            >
              {#if testingResearchId === 'searxng'}<Loader2 class="h-3 w-3 animate-spin" />{:else}<Play class="h-3 w-3" />{/if}
              Test SearXNG
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={readOnly || savingResearchId === 'searxng'}
              onclick={() => saveResearchEngine('searxng')}
            >
              {#if savingResearchId === 'searxng'}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Save class="h-3.5 w-3.5" />{/if}
              Save
            </Button>
          </div>
        </div>
      </Card>

      <!-- Playwright Headless Browser -->
      <Card
        title="Playwright Headless Browser"
        subtitle="Shared page extraction & interactive browser service (apps/browser) for agent web tooling."
      >
        {#snippet actions()}
          <Badge tone="primary"><Globe class="h-3 w-3" /> Shared Service</Badge>
        {/snippet}

        <div class="space-y-3 text-xs">
          <div class="rounded-lg border border-border bg-surface-raised p-3 space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <span class="text-muted">Configured Endpoint</span>
              <code class="font-mono text-[11px] text-fg">BROWSER_SERVICE_URL</code>
            </div>
            <p class="font-mono text-[11px] text-primary break-all">http://localhost:4200</p>
            <p class="text-[11px] text-muted leading-relaxed">
              Powers <code class="font-mono text-fg">browser_session</code> and <code class="font-mono text-fg">extract_page</code> tools for
              <span class="font-medium text-fg">product-researcher</span> (site catalog enrichment) and
              <span class="font-medium text-fg">store-scout</span> (flyers &amp; store lookup).
            </p>
          </div>
          <p class="text-[11px] text-muted">
            Managed via container environment (<code class="font-mono">apps/browser</code>); no per-family credentials required.
          </p>
        </div>
      </Card>
    </div>
  {:else}
    <!-- STT Live Dictation Test Banner (Household STT Lane) -->
    {#if scope === 'household' && activeTab === 'stt'}
      <Card
        title="Live Microphone Dictation Test"
        subtitle="Dictate via your household's enabled and verified Speech-to-Text provider (/api/ai/transcribe)."
      >
        {#snippet actions()}
          <Badge tone={appState.sttReady ? 'success' : 'warning'}>
            {appState.sttReady ? 'STT Ready' : 'STT Locked Until Verified'}
          </Badge>
        {/snippet}
        <VoiceInput
          bind:value={sttTestOutput}
          sttReady={appState.sttReady}
          disabledReason="Enable, configure, and verify an STT provider with Test Connection to test dictation"
          placeholder="Click the microphone icon and say: “Fairlife Core Power 42g and Chobani Zero Sugar Sweet Cream”..."
        />
      </Card>
    {/if}

    <!-- Voice Sample Phrase Banner (Voice Lane) -->
    {#if activeTab === 'voice'}
      <Card
        title="Voice Synthesis Sample Phrase"
        subtitle="Used when clicking Test Speak on modular TTS providers below."
      >
        <input
          type="text"
          bind:value={ttsSampleText}
          aria-label="Voice synthesis sample phrase"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
        />
      </Card>
    {/if}

    <!-- MASTER-DETAIL WORKSPACE -->
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start min-w-0">
      <!-- Mobile Provider Selector -->
      <div class="lg:hidden space-y-2 min-w-0">
        <label class="block text-xs font-medium text-muted" for="mobile-provider-select">
          Select Provider ({currentLaneProviders.length})
        </label>
        <Select
          id="mobile-provider-select"
          ariaLabel="Select provider"
          value={selectedProvider?.id ?? ''}
          items={mobileProviderOptions}
          placeholder="Select provider..."
          onchange={(val) => {
            selectedId = val
            customModelInput = ''
          }}
        />
      </div>

      <!-- Desktop Master Rail -->
      <div class="hidden lg:block lg:col-span-4 min-w-0">
        <Card
          title="Providers"
          subtitle={`${currentLaneProviders.length} in ${activeTab} lane`}
          padded={false}
        >
          <div class="divide-y divide-border">
            {#if currentLaneProviders.length === 0}
              <p class="p-4 text-xs text-muted">No providers in this lane yet.</p>
            {:else}
              {#each currentLaneProviders as p (p.id)}
                {@const isSelected = selectedProvider?.id === p.id}
                <button
                  type="button"
                  onclick={() => {
                    selectedId = p.id
                    customModelInput = ''
                  }}
                  aria-current={isSelected ? 'true' : undefined}
                  class={`flex w-full items-start justify-between gap-2.5 px-3.5 py-3 text-left transition cursor-pointer ${
                    isSelected
                      ? 'bg-sidebar-accent text-sidebar-accent-fg'
                      : 'hover:bg-hover text-fg'
                  }`}
                >
                  <div class="min-w-0 flex-1 space-y-1">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="truncate text-xs font-semibold">{p.label}</span>
                      {#if p.isCustom}
                        <Badge tone="primary">Custom</Badge>
                      {/if}
                    </div>
                    <p class="truncate font-mono text-[11px] text-muted">{p.runtimeApi}</p>
                  </div>
                  <div class="shrink-0">
                    <Badge tone={providerStatusTone(p)}>{providerStatusLabel(p)}</Badge>
                  </div>
                </button>
              {/each}
            {/if}
          </div>
        </Card>
      </div>

      <!-- Detail Panel -->
      <div class="lg:col-span-8 min-w-0">
        {#if selectedProvider && selectedDraft}
          {@const p = selectedProvider}
          {@const d = selectedDraft}
          {@const isBrowserSpeech = p.runtimeApi === 'browser-web-speech'}
          {@const compactHouseholdOAuth = scope === 'household' && isOAuthOnly(p)}
          {@const dirty = hasUnsavedChanges(p, d)}
          <Card title={p.label} subtitle={p.description}>
            {#snippet actions()}
              <div class="flex flex-wrap items-center gap-1.5">
                {#if p.isCustom}
                  <Badge tone="primary"><Server class="h-3 w-3" /> Custom</Badge>
                {/if}
                {#if p.oauthAccountEmail}
                  <Badge tone="success"><CheckCircle2 class="h-3 w-3" /> OAuth: {p.oauthAccountEmail}</Badge>
                {:else if p.hasSecret}
                  <Badge tone="primary"><KeyRound class="h-3 w-3" /> {p.secretMask ?? 'Key Saved'}</Badge>
                {:else if p.hasEnvKey}
                  <Badge tone="primary"><KeyRound class="h-3 w-3" /> Env Key</Badge>
                {:else if p.authMode === 'none'}
                  <Badge tone="neutral">No Key Required</Badge>
                {:else}
                  <Badge tone="neutral">Not Configured</Badge>
                {/if}

                {#if p.verified}
                  <Badge tone="success"><CheckCircle2 class="h-3 w-3" /> Verified</Badge>
                {:else if p.lastTestError}
                  <Badge tone="danger"><XCircle class="h-3 w-3" /> Test Failed</Badge>
                {:else}
                  <Badge tone="warning">Untested</Badge>
                {/if}

                {#if !p.enabled}
                  <Badge tone="neutral">Disabled</Badge>
                {/if}
              </div>
            {/snippet}

            <div class="space-y-4 text-xs min-w-0">
              <!-- Persistent Enable/Disable Switch (All Lanes) -->
              <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-raised px-3.5 py-2.5">
                <Switch
                  checked={d.enabled}
                  disabled={readOnly || savingId === p.id}
                  label="Enabled in App Pickers & Capabilities"
                  description={p.enabled
                    ? 'Active when configured (Voice & STT also require a passing Test Connection).'
                    : 'Hidden from all chat, agent, and voice pickers.'}
                  onchange={(next) => {
                    d.enabled = next
                    void toggleEnabled(p, next)
                  }}
                />
                {#if (p.isCustom || p.updatedAt) && !readOnly}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={deletingId === p.id}
                    onclick={() => deleteOrResetProvider(p)}
                  >
                    {#if deletingId === p.id}
                      <Loader2 class="h-3.5 w-3.5 animate-spin" />
                    {:else if p.isCustom}
                      <Trash2 class="h-3.5 w-3.5 text-danger" />
                    {:else}
                      <RotateCcw class="h-3.5 w-3.5" />
                    {/if}
                    {p.isCustom ? 'Delete' : 'Reset'}
                  </Button>
                {/if}
              </div>

              <!-- Decision Badges -->
              {#if p.lane === 'decision' && (selectedMeta?.primitives?.length || selectedMeta?.modalities?.length)}
                <div class="flex flex-wrap gap-1.5">
                  {#each selectedMeta.primitives ?? [] as prim (prim)}
                    <Badge tone="primary">{prim}</Badge>
                  {/each}
                  {#each selectedMeta.modalities ?? [] as mod (mod)}
                    <Badge tone="neutral">{mod}</Badge>
                  {/each}
                </div>
              {/if}

              <!-- Persistent Verification Status Banner -->
              {#if p.lastTestMessage || p.lastTestError}
                <div
                  class={`rounded-xl border px-3 py-2 text-[11px] ${
                    p.verified
                      ? 'border-success/30 bg-success/10 text-success'
                      : 'border-danger/30 bg-danger/10 text-danger'
                  }`}
                >
                  <p class="font-semibold break-words">
                    {p.verified ? 'Verified Connection' : 'Verification Failed'}: {p.lastTestError ?? p.lastTestMessage}
                  </p>
                  {#if p.lastTestedAt}
                    <p class="mt-0.5 text-[10px] opacity-85">
                      Last tested {new Date(p.lastTestedAt).toLocaleString()}
                      {#if p.lastTestLatencyMs !== null} · {p.lastTestLatencyMs}ms{/if}
                    </p>
                  {/if}
                </div>
              {/if}

              {#if !readOnly && dirty}
                <div class="flex items-center gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-[11px] text-warning">
                  <AlertTriangle class="h-3.5 w-3.5 shrink-0" />
                  <span>Unsaved edits — Test Connection will save your configuration first before verifying.</span>
                </div>
              {/if}

              <!-- OAuth Sign-In Banner -->
              {#if p.supportsOAuth}
                <div class="space-y-3 rounded-xl border border-primary/25 bg-sidebar-accent/40 px-3.5 py-2.5">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="min-w-0 flex-1 text-[11px]">
                      <p class="font-semibold text-sidebar-accent-fg break-words">
                        {p.signIn?.label ?? selectedMeta?.signIn?.label ?? `Sign in with ${p.label} OAuth`}
                      </p>
                      {#if scope === 'household'}
                        {#if p.oauthAccountEmail}
                          <p class="mt-0.5 text-success break-words">Connected as {p.oauthAccountEmail}</p>
                        {:else}
                          <p class="text-muted break-words">
                            {p.signIn?.flow === 'google-ai-ultra'
                              ? 'Connect your Google AI Ultra account for this household.'
                              : 'Connect your account for this household.'}
                          </p>
                        {/if}
                      {:else}
                        <p class="text-muted break-words">
                          {#if p.signIn?.flow === 'google-ai-ultra'}
                            Google OAuth with PKCE + DPoP (RFC 9449). Works from any device: if your browser is on
                            another machine, paste the final localhost URL back here. Isolated to this site engine.
                          {:else}
                            Headless Device-Code OAuth — isolated to this site engine.
                          {/if}
                        </p>
                        {#if p.oauthAccountEmail}
                          <p class="mt-1 text-success break-words">Connected as {p.oauthAccountEmail}</p>
                        {/if}
                      {/if}
                    </div>
                    {#if !readOnly}
                      <div class="flex flex-wrap items-center gap-1.5">
                        {#if p.oauthAccountEmail}
                          <Button size="sm" variant="outline" onclick={() => signOutOAuth(p.id)}>
                            Sign Out
                          </Button>
                        {/if}
                        {#if scope === 'site' || !p.oauthClient || p.oauthClient.ready}
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={savingId === p.id ||
                              (scope === 'site' &&
                                Boolean(p.oauthClient && !p.oauthClient.ready && !(d.oauthClientId.trim() && d.oauthClientSecret.trim())))}
                            onclick={() => openOAuthModal(p.id, p.label)}
                          >
                            {p.oauthAccountEmail
                              ? 'Reconnect OAuth'
                              : p.signIn?.flow === 'google-ai-ultra'
                                ? 'Sign in with Google AI Ultra'
                                : 'Sign in with OAuth'}
                          </Button>
                        {/if}
                      </div>
                    {/if}
                  </div>

                  {#if p.oauthClient && scope === 'site'}
                    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 min-w-0">
                      <label class="space-y-1 min-w-0">
                        <span class="text-muted">Google OAuth Client ID (Desktop app)</span>
                        <input
                          type="text"
                          bind:value={d.oauthClientId}
                          disabled={readOnly}
                          autocomplete="off"
                          spellcheck="false"
                          placeholder={p.oauthClient.envConfigured ? 'Using GOOGLE_AI_ULTRA_CLIENT_ID from env' : '1234567890-abc.apps.googleusercontent.com'}
                          class="h-9 w-full min-w-0 rounded-lg border border-input bg-surface-raised px-2.5 font-mono text-xs text-fg focus:border-primary focus:outline-none disabled:opacity-60"
                        />
                      </label>
                      <label class="space-y-1 min-w-0">
                        <span class="text-muted">Google OAuth Client Secret</span>
                        <div class="relative">
                          <input
                            type="text"
                            name={`oauth-client-secret-${p.id}`}
                            bind:value={d.oauthClientSecret}
                            disabled={readOnly}
                            autocomplete="off"
                            autocorrect="off"
                            autocapitalize="off"
                            spellcheck={false}
                            data-1p-ignore="true"
                            data-lpignore="true"
                            data-bwignore="true"
                            data-form-type="other"
                            placeholder={p.oauthClient.hasClientSecret
                              ? `Saved encrypted (${p.oauthClient.clientSecretMask ?? 'masked'}) — paste to replace`
                              : p.oauthClient.envConfigured
                                ? 'Using GOOGLE_AI_ULTRA_CLIENT_SECRET from env'
                                : 'GOCSPX-...'}
                            class={`h-9 w-full min-w-0 rounded-lg border border-input bg-surface-raised pl-2.5 pr-9 font-mono text-xs text-fg focus:border-primary focus:outline-none disabled:opacity-60 ${d.oauthClientSecret && !revealedSecrets[`oauth:${p.id}`] ? 'secret-mask' : ''}`}
                          />
                          <button
                            type="button"
                            onclick={() => toggleRevealSecret(`oauth:${p.id}`)}
                            aria-label={revealedSecrets[`oauth:${p.id}`] ? 'Hide client secret' : 'Show client secret'}
                            class="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted hover:text-fg cursor-pointer"
                          >
                            {#if revealedSecrets[`oauth:${p.id}`]}<EyeOff class="h-3.5 w-3.5" />{:else}<Eye class="h-3.5 w-3.5" />{/if}
                          </button>
                        </div>
                      </label>
                      <p class="sm:col-span-2 text-[11px] text-muted break-words">
                        Create a <span class="font-medium text-fg">Desktop app</span> OAuth client in Google Cloud Console
                        approved for the Google AI Ultra plan. The secret is encrypted at rest and never shown again.
                        {#if p.oauthClient.ready}
                          <span class="text-success">Client credentials ready.</span>
                        {:else}
                          <span class="text-warning">Save a Client ID and Secret to enable sign-in.</span>
                        {/if}
                      </p>
                    </div>
                  {:else if p.oauthClient && scope === 'household' && !p.oauthClient.ready}
                    <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-[11px] text-warning">
                      <span class="break-words">
                        Google AI Ultra OAuth is not configured yet. A Site Admin must configure the OAuth app in
                        <span class="font-semibold">Admin › AI Providers</span>.
                      </span>
                      {#if appState.isAdmin}
                        <a
                          href="/admin/providers"
                          class="inline-flex h-6 shrink-0 items-center rounded-md border border-warning/40 bg-surface px-2 text-[11px] font-medium text-fg hover:bg-hover"
                        >
                          Open Admin › AI Providers
                        </a>
                      {/if}
                    </div>
                  {/if}
                </div>
              {/if}

              <!-- Core Endpoint & Credential Grid -->
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                {#if !compactHouseholdOAuth}
                  <label class="space-y-1 min-w-0">
                    <span class="text-muted">Base URL</span>
                    <input
                      type="text"
                      bind:value={d.baseUrl}
                      disabled={readOnly || isBrowserSpeech}
                      placeholder={p.defaultBaseUrl ?? 'https://...'}
                      class="h-9 w-full min-w-0 rounded-lg border border-input bg-surface-raised px-2.5 font-mono text-xs text-fg focus:border-primary focus:outline-none disabled:opacity-60"
                    />
                  </label>

                  <div class="space-y-1 min-w-0">
                    <span class="block text-muted">Auth Mode</span>
                    <Select
                      ariaLabel="Auth Mode"
                      value={d.authMode}
                      items={authModeOptions}
                      disabled={readOnly || isBrowserSpeech}
                      onchange={(val) => {
                        d.authMode = val as AuthMode
                      }}
                      class="text-xs"
                    />
                  </div>

                  <div class="space-y-1 min-w-0">
                    <span class="block text-muted">Runtime API</span>
                    {#if p.isCustom}
                      <Select
                        ariaLabel="Runtime API"
                        bind:value={d.runtimeApi}
                        items={RUNTIME_API_OPTIONS}
                        disabled={readOnly}
                        class="text-xs"
                      />
                    {:else}
                      <div class="flex h-9 items-center rounded-lg border border-border bg-surface-raised px-2.5 font-mono text-xs text-muted truncate">
                        {p.runtimeApi}
                      </div>
                    {/if}
                  </div>
                {/if}

                {#if d.authMode !== 'none' && !isBrowserSpeech && !isOAuthOnly(p)}
                  <div class="space-y-1 min-w-0">
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-muted">API Key / Token</span>
                      {#if p.hasSecret && !readOnly}
                        <button
                          type="button"
                          onclick={() => clearProviderSecret(p)}
                          class="text-[11px] font-medium text-danger hover:underline cursor-pointer"
                        >
                          Clear Key
                        </button>
                      {/if}
                    </div>
                    <div class="relative">
                      <input
                        type="text"
                        name={`provider-api-token-${p.id}`}
                        bind:value={d.apiKey}
                        disabled={readOnly}
                        autocomplete="off"
                        autocorrect="off"
                        autocapitalize="off"
                        spellcheck={false}
                        data-1p-ignore="true"
                        data-lpignore="true"
                        data-bwignore="true"
                        data-form-type="other"
                        placeholder={
                          p.hasSecret
                            ? `Saved (${p.secretMask ?? 'masked'}) — paste to replace`
                            : p.apiKeyRequirement === 'optional'
                              ? 'Optional for local server'
                              : 'Paste API key...'
                        }
                        class={`h-9 w-full min-w-0 rounded-lg border border-input bg-surface-raised pl-2.5 pr-9 font-mono text-xs text-fg focus:border-primary focus:outline-none disabled:opacity-60 ${d.apiKey && !revealedSecrets[`api:${p.id}`] ? 'secret-mask' : ''}`}
                      />
                      <button
                        type="button"
                        onclick={() => toggleRevealSecret(`api:${p.id}`)}
                        aria-label={revealedSecrets[`api:${p.id}`] ? 'Hide API key' : 'Show API key'}
                        class="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted hover:text-fg cursor-pointer"
                      >
                        {#if revealedSecrets[`api:${p.id}`]}<EyeOff class="h-3.5 w-3.5" />{:else}<Eye class="h-3.5 w-3.5" />{/if}
                      </button>
                    </div>
                  </div>
                {/if}

                {#if !isBrowserSpeech}
                  <div class="space-y-1 min-w-0">
                    <span class="block text-muted">Default Model</span>
                    <Select
                      ariaLabel="Default Model"
                      bind:value={d.defaultModel}
                      items={modelSelectOptions}
                      placeholder="Select or add model..."
                      disabled={readOnly}
                      class="text-xs"
                    />
                  </div>

                  {#if !readOnly}
                    <div class="space-y-1 min-w-0">
                      <span class="block text-muted">Add Custom Model ID</span>
                      <div class="flex gap-1.5">
                        <input
                          type="text"
                          bind:value={customModelInput}
                          placeholder="e.g. qwen3-32b"
                          onkeydown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              addCustomModelToDraft(p)
                            }
                          }}
                          class="h-9 flex-1 min-w-0 rounded-lg border border-input bg-surface-raised px-2.5 font-mono text-xs text-fg focus:border-primary focus:outline-none"
                        />
                        <Button size="sm" variant="secondary" onclick={() => addCustomModelToDraft(p)}>
                          Add
                        </Button>
                      </div>
                    </div>
                  {/if}
                {/if}

                {#if p.lane === 'voice'}
                  <div class="space-y-1 min-w-0">
                    <span class="block text-muted">Default Voice</span>
                    <Select
                      ariaLabel="Default Voice"
                      bind:value={d.defaultVoice}
                      items={voiceSelectOptions}
                      placeholder="Select voice..."
                      disabled={readOnly}
                      class="text-xs"
                    />
                  </div>
                {/if}
              </div>

              <!-- Chat / Custom Capabilities -->
              {#if p.lane === 'chat' || p.isCustom}
                <div class="flex flex-wrap gap-5 rounded-xl border border-border bg-surface-raised px-3.5 py-2.5">
                  <Switch
                    bind:checked={d.visionCapable}
                    disabled={readOnly}
                    label="Vision Capable"
                    description="Allow meal photo & receipt analysis"
                  />
                  <Switch
                    bind:checked={d.reasoning}
                    disabled={readOnly}
                    label="Reasoning / Thinking"
                    description="Expose thinking effort controls"
                  />
                </div>
              {/if}

              <!-- STT Vocabulary Prompt -->
              {#if p.lane === 'stt' && selectedMeta?.supportsVocabularyPrompt}
                <label class="block space-y-1">
                  <span class="text-muted">Food-Brand &amp; Store Vocabulary Prompt</span>
                  <textarea
                    rows="2"
                    bind:value={d.vocabularyPrompt}
                    disabled={readOnly}
                    class="w-full rounded-lg border border-input bg-surface-raised p-2.5 text-xs text-fg focus:border-primary focus:outline-none disabled:opacity-60"
                  ></textarea>
                </label>
              {/if}

              <!-- Advanced Headers & Custom CA PEM -->
              {#if !isBrowserSpeech}
                <details class="rounded-xl border border-border bg-surface-raised/60 px-3.5 py-2.5">
                  <summary class="cursor-pointer select-none font-semibold text-fg">
                    Advanced Headers &amp; Custom TLS CA PEM
                  </summary>
                  <div class="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label class="space-y-1">
                      <span class="text-muted">Custom Headers (Header: value per line, or JSON)</span>
                      <textarea
                        rows="3"
                        bind:value={d.customHeadersText}
                        disabled={readOnly}
                        placeholder="X-Proxy-Auth: token"
                        class="w-full rounded-lg border border-input bg-surface p-2 font-mono text-[11px] text-fg focus:border-primary focus:outline-none disabled:opacity-60"
                      ></textarea>
                    </label>
                    <label class="space-y-1">
                      <span class="text-muted">Custom Root CA PEM (for LAN self-signed TLS)</span>
                      <textarea
                        rows="3"
                        bind:value={d.customCaPem}
                        disabled={readOnly}
                        placeholder="-----BEGIN CERTIFICATE-----"
                        class="w-full rounded-lg border border-input bg-surface p-2 font-mono text-[11px] text-fg focus:border-primary focus:outline-none disabled:opacity-60"
                      ></textarea>
                    </label>
                  </div>
                </details>
              {/if}

              <!-- Action Footer -->
              <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                <div class="flex flex-wrap items-center gap-1.5">
                  {#if !isBrowserSpeech}
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={readOnly || testingId === p.id}
                      onclick={() => testConnection(p)}
                    >
                      {#if testingId === p.id}
                        <Loader2 class="h-3.5 w-3.5 animate-spin" />
                      {:else}
                        <Play class="h-3.5 w-3.5" />
                      {/if}
                      Test Connection
                    </Button>
                  {/if}

                  {#if p.lane === 'chat' || p.lane === 'stt' || p.isCustom}
                    {#if !isBrowserSpeech}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={fetchingModelsId === p.id}
                        onclick={() => fetchModels(p)}
                      >
                        {#if fetchingModelsId === p.id}
                          <Loader2 class="h-3.5 w-3.5 animate-spin" />
                        {:else}
                          <RefreshCw class="h-3.5 w-3.5" />
                        {/if}
                        Fetch Models
                      </Button>
                    {/if}
                  {/if}

                  {#if p.lane === 'voice' && scope === 'household'}
                    {#if p.mode === 'tts'}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={speakingTest || !p.configured}
                        onclick={() => testTtsSpeak(p.id)}
                      >
                        <Volume2 class="h-3.5 w-3.5" /> Test Speak
                      </Button>
                    {:else}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!appState.voiceReady}
                        onclick={() => appState.openVoiceMode('kitchen-chat')}
                        title={appState.voiceReady
                          ? 'Open Voice Mode'
                          : 'Enable, configure, and verify Voice Mode to unlock'}
                      >
                        <AudioWaveform class="h-3.5 w-3.5" /> Launch Voice Mode
                      </Button>
                    {/if}
                  {/if}
                </div>

                {#if !readOnly}
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={savingId === p.id}
                    onclick={() => saveProviderConfig(p)}
                  >
                    {#if savingId === p.id}
                      <Loader2 class="h-3.5 w-3.5 animate-spin" />
                    {:else}
                      <Save class="h-3.5 w-3.5" />
                    {/if}
                    Save Settings
                  </Button>
                {/if}
              </div>
            </div>
          </Card>
        {:else}
          <Card title="No Provider Selected">
            <p class="text-xs text-muted">
              Select a provider from the list or add a custom OpenAI-compatible endpoint.
            </p>
          </Card>
        {/if}
      </div>
    </div>
  {/if}
</div>

<!-- Add Custom Endpoint Dialog -->
<Dialog
  bind:open={customDialogOpen}
  title="Add Custom AI Endpoint"
  description="First-class support for Local Radiance Stack, Ollama, vLLM, Speaches, or Kokoro/Piper."
  size="lg"
>
  {#snippet headerExtra()}
    <div class="flex flex-wrap gap-1.5">
      <Button size="sm" variant="secondary" onclick={() => applyCustomPreset('radiance')}>Local Radiance</Button>
      <Button size="sm" variant="secondary" onclick={() => applyCustomPreset('ollama')}>Ollama</Button>
      <Button size="sm" variant="secondary" onclick={() => applyCustomPreset('vllm')}>vLLM</Button>
    </div>
  {/snippet}

  <form id="custom-endpoint-form" onsubmit={saveCustomEndpoint} class="space-y-3 text-xs">
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div class="space-y-1">
        <span class="block text-muted">Lane</span>
        <Select
          ariaLabel="Custom endpoint lane"
          value={customForm.lane}
          onchange={(val) => {
            const nextLane = val as ProviderLane
            customForm.lane = nextLane
            if (!LANE_RUNTIME_APIS[nextLane].includes(customForm.runtimeApi)) {
              customForm.runtimeApi = defaultRuntimeApiForLane(nextLane)
            }
          }}
          items={scope === 'household'
            ? [
                { value: 'chat', label: 'Chat & Vision' },
                { value: 'decision', label: 'Decision / System-1' },
                { value: 'stt', label: 'Speech-to-Text' },
                { value: 'voice', label: 'Voice & TTS' },
              ]
            : [
                { value: 'chat', label: 'Chat & Vision' },
                { value: 'decision', label: 'Decision / System-1' },
              ]}
        />
      </div>

      <div class="space-y-1">
        <span class="block text-muted">Runtime API</span>
        <Select
          ariaLabel="Custom endpoint runtime API"
          bind:value={customForm.runtimeApi}
          items={customRuntimeOptionsForLane(customForm.lane)}
        />
      </div>

      <label class="space-y-1">
        <span class="text-muted">Slug ID *</span>
        <input
          required
          type="text"
          bind:value={customForm.id}
          placeholder="radiance-local"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 font-mono text-fg"
        />
      </label>

      <label class="space-y-1">
        <span class="text-muted">Display Label *</span>
        <input
          required
          type="text"
          bind:value={customForm.label}
          placeholder="Local Radiance Stack"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg"
        />
      </label>

      <label class="sm:col-span-2 space-y-1">
        <span class="text-muted">Base URL *</span>
        <input
          required
          type="url"
          bind:value={customForm.baseUrl}
          placeholder="http://localhost:8000/v1"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 font-mono text-fg"
        />
      </label>

      <label class="space-y-1">
        <span class="text-muted">API Key (optional for LAN)</span>
        <div class="relative">
          <input
            type="text"
            name="custom-endpoint-api-token"
            bind:value={customForm.apiKey}
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck={false}
            data-1p-ignore="true"
            data-lpignore="true"
            data-bwignore="true"
            data-form-type="other"
            placeholder="Optional bearer token"
            class={`h-9 w-full rounded-lg border border-input bg-surface-raised pl-2.5 pr-9 font-mono text-fg ${customForm.apiKey && !revealedSecrets['custom'] ? 'secret-mask' : ''}`}
          />
          <button
            type="button"
            onclick={() => toggleRevealSecret('custom')}
            aria-label={revealedSecrets['custom'] ? 'Hide API key' : 'Show API key'}
            class="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted hover:text-fg cursor-pointer"
          >
            {#if revealedSecrets['custom']}<EyeOff class="h-3.5 w-3.5" />{:else}<Eye class="h-3.5 w-3.5" />{/if}
          </button>
        </div>
      </label>

      <label class="space-y-1">
        <span class="text-muted">Model IDs (comma-separated)</span>
        <input
          type="text"
          bind:value={customForm.modelIdsText}
          placeholder="qwen3-32b, llama-4-scout"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 font-mono text-fg"
        />
      </label>
    </div>

    {#if customForm.lane === 'chat'}
      <div class="flex flex-wrap gap-5 pt-1">
        <Switch bind:checked={customForm.visionCapable} label="Vision Capable" />
        <Switch bind:checked={customForm.reasoning} label="Reasoning / Thinking" />
      </div>
    {/if}

    {#if customTestNote}
      <p class="rounded-lg border border-border bg-surface-raised px-3 py-2 text-[11px] text-fg">
        {customTestNote}
      </p>
    {/if}
  </form>

  {#snippet footer()}
    <div class="flex w-full flex-wrap items-center justify-between gap-2">
      <Button type="button" size="sm" variant="secondary" disabled={customTesting} onclick={probeCustomEndpoint}>
        {#if customTesting}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<RefreshCw class="h-3.5 w-3.5" />{/if}
        Probe /v1/models
      </Button>
      <div class="flex items-center gap-2">
        <Button type="button" size="sm" variant="ghost" onclick={() => (customDialogOpen = false)}>
          Cancel
        </Button>
        <Button type="submit" form="custom-endpoint-form" size="sm" variant="primary" disabled={customSaving}>
          {#if customSaving}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Save class="h-3.5 w-3.5" />{/if}
          Save Endpoint
        </Button>
      </div>
    </div>
  {/snippet}
</Dialog>

<!-- Headless OAuth Dialog (device-code or PKCE loopback + manual callback paste) -->
<Dialog
  bind:open={oauthDialogOpen}
  title={`Sign in with ${oauthModalProvider?.label ?? 'OAuth'}`}
  description={oauthFlow?.flow === 'google-ai-ultra'
    ? 'Google OAuth (PKCE + DPoP) — credentials stay encrypted and isolated to this scope.'
    : 'Headless Device-Code OAuth Flow — credentials stay strictly isolated to this scope.'}
  size="md"
  onclose={handleOAuthClose}
>
  {#if oauthLoading}
    <div class="flex flex-col items-center gap-2 py-8 text-xs text-muted">
      <Loader2 class="h-6 w-6 animate-spin text-primary" />
      <span>{oauthFlow?.manualCallback ? 'Preparing secure Google sign-in link...' : 'Requesting verification code...'}</span>
    </div>
  {:else if oauthConnected}
    <div class="space-y-2 py-6 text-center">
      <CheckCircle2 class="mx-auto h-10 w-10 text-success" />
      <p class="text-sm font-bold text-fg">Connected!</p>
      <p class="text-xs text-muted break-words">
        Signed in as {oauthStatus?.account ?? oauthModalProvider?.label}. Live models are being discovered in the background.
      </p>
    </div>
  {:else}
    <div class="min-w-0 space-y-4 text-xs">
      {#if oauthError}
        <div class="rounded-xl border border-danger/35 bg-danger/10 p-3 text-danger break-words">
          {oauthError}
        </div>
      {/if}

      {#if oauthStatus?.login?.userCode}
        <div class="space-y-2 rounded-xl border border-primary/35 bg-sidebar-accent/50 p-4 text-center">
          <p class="text-[11px] font-semibold uppercase tracking-wider text-muted">
            Your One-Time Device Code
          </p>
          <p class="font-mono text-2xl font-bold tracking-widest text-fg">
            {oauthStatus.login.userCode}
          </p>
          <Button
            size="sm"
            variant="secondary"
            onclick={() => {
              if (oauthStatus?.login?.userCode) {
                void navigator.clipboard.writeText(oauthStatus.login.userCode)
                appState.pushToast('Copied device code', 'success', 2000)
              }
            }}
          >
            <Copy class="h-3 w-3" /> Copy Code
          </Button>
        </div>
      {/if}

      {#if oauthStatus?.login?.verificationUri}
        <div class="flex flex-col gap-2 sm:flex-row">
          <a
            href={oauthStatus.login.verificationUri}
            target="_blank"
            rel="noopener noreferrer"
            class="flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-xs font-semibold text-primary-fg hover:brightness-110"
          >
            {oauthFlow?.manualCallback ? 'Open Google Sign-In (new tab)' : 'Open Verification Page'}
            <ExternalLink class="h-3.5 w-3.5" />
          </a>
          {#if oauthFlow?.manualCallback}
            <Button
              size="sm"
              variant="secondary"
              onclick={() => {
                if (oauthStatus?.login?.verificationUri) {
                  void navigator.clipboard.writeText(oauthStatus.login.verificationUri)
                  appState.pushToast('Copied sign-in link', 'success', 2000)
                }
              }}
            >
              <Copy class="h-3 w-3" /> Copy Link
            </Button>
          {/if}
        </div>
      {/if}

      {#if oauthStatus?.login?.notice}
        <p class="rounded-lg border border-border bg-surface-raised p-2.5 text-[11px] text-muted break-words">
          {oauthStatus.login.notice}
          {#each oauthStatus.login.noticeLinks ?? [] as link (link.url)}
            {@const safeNoticeUrl = sanitizeHref(link.url)}
            {#if safeNoticeUrl}
              <a href={safeNoticeUrl} target="_blank" rel="noopener noreferrer" class="ml-1 text-primary underline">{link.label}</a>
            {/if}
          {/each}
        </p>
      {/if}

      {#if oauthFlow?.manualCallback && oauthWaiting}
        <form
          class="space-y-1.5"
          onsubmit={(e) => {
            e.preventDefault()
            void submitOAuthCallback()
          }}
        >
          <label for="oauth-callback-input" class="block font-medium text-fg">
            Signed in on another device? Paste the final callback URL (or code)
          </label>
          <p class="text-[11px] text-muted break-words">
            {oauthStatus?.login?.inputMessage ??
              'After approving, your browser lands on a localhost page that may not load. Copy the full URL from its address bar and paste it here.'}
          </p>
          <div class="flex flex-col gap-1.5 sm:flex-row">
            <input
              id="oauth-callback-input"
              type="text"
              bind:value={oauthCallbackInput}
              autocomplete="off"
              spellcheck="false"
              placeholder={oauthStatus?.login?.inputPlaceholder ?? 'http://127.0.0.1:PORT/oauth2callback?state=...&code=...'}
              class="h-9 min-w-0 flex-1 rounded-lg border border-input bg-surface-raised px-2.5 font-mono text-[11px] text-fg focus:border-primary focus:outline-none"
            />
            <Button size="sm" variant="primary" type="submit" disabled={oauthSubmittingInput || !oauthCallbackInput.trim()}>
              {#if oauthSubmittingInput}<Loader2 class="h-3 w-3 animate-spin" />{/if}
              Complete Sign-In
            </Button>
          </div>
        </form>
      {/if}

      {#if oauthWaiting || !oauthStatus}
        <div class="flex items-center justify-center gap-2 text-muted">
          <Loader2 class="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
          <span class="break-words">
            {oauthStatus?.login?.message ?? 'Waiting for you to approve sign-in in your browser...'}
          </span>
        </div>
      {:else if oauthStatus?.login?.phase === 'cancelled'}
        <p class="text-center text-muted">Sign-in cancelled.</p>
      {/if}
    </div>
  {/if}

  {#snippet footer()}
    {#if !oauthConnected && oauthStatus?.login && (oauthStatus.login.phase === 'failed' || oauthStatus.login.phase === 'cancelled') && oauthModalProvider}
      <Button
        size="sm"
        variant="secondary"
        onclick={() => {
          const prov = oauthModalProvider
          if (prov) void openOAuthModal(prov.id, prov.label)
        }}
      >
        <RotateCcw class="h-3 w-3" /> Try Again
      </Button>
    {/if}
    <Button size="sm" variant="ghost" onclick={handleOAuthClose}>
      {oauthConnected ? 'Close' : 'Cancel'}
    </Button>
  {/snippet}
</Dialog>

<style>
  .secret-mask {
    -webkit-text-security: disc;
  }
</style>
