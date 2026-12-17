<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte'
  import { AGENT_ROSTER, inferVoiceProviderMode, isBackgroundAgent, isResearchProviderId } from '@meal-plan/ai'
  import {
    AlertCircle,
    ArrowLeft,
    AudioWaveform,
    CheckCircle2,
    Keyboard,
    Loader2,
    LogIn,
    Mic,
    MicOff,
    RotateCcw,
    Send,
    Settings2,
    Sparkles,
    Square,
  } from '@lucide/svelte'
  import { ApiError, api } from '$lib/client/api'
  import {
    Badge,
    Button,
    Card,
    ProductCard,
    Select,
    Switch,
    Tabs,
    type SelectOption,
    type TabItem,
  } from '@meal-plan/ui'
  import {
    addShoppingListItem,
    createFoodLog,
    createVoiceSession,
    defaultMealSlotForNow,
    fetchShoppingLists,
    sendVoiceChatTurn,
    toLocalDateString,
  } from '../_lib/api'
  import { useMobileShell } from '../_lib/context.svelte'
  import type { ProductCardData, VoiceModeKind, VoiceSessionConfig, VoiceTranscriptEntry } from '../_lib/types'

  const shell = useMobileShell()

  type OrbPhase = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking'

  type VoiceStage = 'session' | 'transcribe' | 'chat' | 'speak'

  /* Chat turns must only ever go to family chat agents: /api/ai/chat rejects
   * product-researcher with 403, and log-solidifier / vision-calibrator are
   * internal pipeline agents. */
  const DEFAULT_CHAT_AGENT = 'kitchen-chat'
  const familyAgents = AGENT_ROSTER.filter((a) => !isBackgroundAgent(a.id))
  const familyAgentIds = new Set(familyAgents.map((a) => a.id))
  const agentOptions: SelectOption[] = familyAgents.map((a) => ({ value: a.id, label: a.label }))

  function safeChatAgentId(id: string | null | undefined): string {
    const v = (id ?? '').trim()
    if (!v || isBackgroundAgent(v) || !familyAgentIds.has(v)) return DEFAULT_CHAT_AGENT
    return v
  }

  // Tiny silent WAV used to unlock HTMLAudioElement playback inside a user gesture.
  const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA='

  let mode = $state<VoiceModeKind>('realtime')
  let agentId = $state(DEFAULT_CHAT_AGENT)
  let errorBanner = $state<string | null>(null)
  let selectedVoiceProviderId = $state('')
  let selectedVoiceName = $state('')
  let selectedChatProviderId = $state('')
  let selectedChatModelId = $state('')
  let session = $state<VoiceSessionConfig | null>(null)
  let conversationId = $state<string | null>(null)
  let phase = $state<OrbPhase>('idle')
  let muted = $state(false)
  let speakerOn = $state(true)
  let showSettings = $state(false)
  let showTypeFallback = $state(false)
  let manualText = $state('')
  let statusBanner = $state<string | null>(null)
  let actionToast = $state<string | null>(null)
  let micLevel = $state(0)
  let lastSessionKey = ''

  let transcript = $state<VoiceTranscriptEntry[]>([
    {
      id: 'welcome',
      role: 'system',
      text: 'Tap the orb to speak hands-free while cooking or shopping. Ask to log food, compare grocery swaps, or check meal plans & grocery lists.',
      timestamp: new Date().toISOString(),
    },
  ])

  let transcriptEl = $state<HTMLElement | null>(null)

  // Audio recording / playback handles
  let mediaRecorder: MediaRecorder | null = null
  let mediaStream: MediaStream | null = null
  let audioContext: AudioContext | null = null
  let analyser: AnalyserNode | null = null
  let levelRaf = 0
  let recordedChunks: Blob[] = []
  interface SpeechRecHandle {
    onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
    onerror: ((ev: { error: string }) => void) | null
    onend: (() => void) | null
    stop: () => void
  }

  let player: HTMLAudioElement | null = null
  let playbackCtx: AudioContext | null = null
  let activeAudioUrl: string | null = null
  let activeSpeechRec: SpeechRecHandle | null = null
  let realtimeSocket: WebSocket | null = null
  let micCaptureSeq = 0
  let speakSeq = 0
  let sessionInitSeq = 0
  let turnSeq = 0
  let turnInFlight = $state(false)
  let destroyed = false

  const QUICK_PROMPTS = [
    'Log 2 scrambled eggs and iced coffee with creamer',
    'Compare low-calorie swaps for French vanilla creamer',
    'What’s on our meal plan & grocery list this week?',
  ]

  const familyVoiceProviders = $derived(
    shell.householdProviders.filter(
      (p) => p.lane === 'voice' && p.enabled && Boolean(p.configured) && p.verified,
    ),
  )

  const realtimeProviders = $derived(
    familyVoiceProviders.filter((p) => inferVoiceProviderMode(p) === 'realtime'),
  )

  const ttsProviders = $derived(
    familyVoiceProviders.filter((p) => inferVoiceProviderMode(p) === 'tts'),
  )

  const activeVoiceProviders = $derived(
    mode === 'realtime' ? realtimeProviders : ttsProviders,
  )

  const configuredChatProviders = $derived(
    shell.householdProviders.filter(
      (p) =>
        p.lane === 'chat' &&
        !isResearchProviderId(p.id) &&
        p.enabled &&
        Boolean(p.configured),
    ),
  )

  const selectedVoiceProvider = $derived(
    activeVoiceProviders.find((p) => p.id === selectedVoiceProviderId) ??
      activeVoiceProviders[0] ??
      null,
  )

  const selectedChatProvider = $derived(
    configuredChatProviders.find((p) => p.id === selectedChatProviderId) ??
      configuredChatProviders[0] ??
      null,
  )

  const voiceProviderOptions = $derived<SelectOption[]>(
    activeVoiceProviders.map((p) => ({ value: p.id, label: p.label })),
  )

  const voicePresetOptions = $derived.by<SelectOption[]>(() => {
    if (!selectedVoiceProvider) return []
    const candidates = [
      selectedVoiceProvider.configJson?.defaultVoice,
      ...(selectedVoiceProvider.fallbackVoices ?? []),
    ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    return Array.from(new Set(candidates)).map((v) => ({ value: v, label: v }))
  })

  const chatProviderOptions = $derived<SelectOption[]>(
    configuredChatProviders.map((p) => ({ value: p.id, label: p.label })),
  )

  const chatModelOptions = $derived.by<SelectOption[]>(() => {
    if (!selectedChatProvider) return []
    if (selectedChatProvider.models?.length) {
      return selectedChatProvider.models.map((m) => ({
        value: m.id,
        label: m.label || m.id,
      }))
    }
    const ids = Array.from(
      new Set(
        [
          selectedChatProvider.configJson?.defaultModel,
          ...(selectedChatProvider.modelIds ?? []),
          ...(selectedChatProvider.configJson?.modelIds ?? []),
        ].filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
      ),
    )
    return ids.map((id) => ({ value: id, label: id }))
  })

  const modeTabItems = $derived<TabItem[]>([
    {
      value: 'realtime',
      label: 'Realtime Voice',
      disabled: !shell.realtimeVoiceReady || realtimeProviders.length === 0,
    },
    {
      value: 'modular',
      label: 'Modular Voice',
      disabled: !shell.modularVoiceReady || ttsProviders.length === 0,
    },
  ])

  const providerPillLabel = $derived.by(() => {
    if (session?.providerLabel && session?.model) return `${session.providerLabel} · ${session.model}`
    if (session?.providerLabel) return session.providerLabel
    if (selectedVoiceProvider && selectedChatProvider && mode === 'modular') {
      return `${selectedVoiceProvider.label} · ${selectedChatProvider.label}`
    }
    if (selectedVoiceProvider) {
      const modelLabel =
        selectedVoiceProvider.configJson?.defaultModel ??
        selectedVoiceProvider.modelIds?.[0] ??
        selectedVoiceProvider.models?.[0]?.id
      return modelLabel ? `${selectedVoiceProvider.label} · ${modelLabel}` : selectedVoiceProvider.label
    }
    if (selectedChatProvider) return selectedChatProvider.label
    return 'Voice Ready'
  })

  // Auto-select available mode and keep selectors synced with household providers
  $effect(() => {
    if (!shell.voiceReady || !shell.householdProvidersLoaded) return
    const rtOk = shell.realtimeVoiceReady && realtimeProviders.length > 0
    const modOk = shell.modularVoiceReady && ttsProviders.length > 0
    if (mode === 'realtime' && !rtOk && modOk) {
      mode = 'modular'
    } else if (mode === 'modular' && !modOk && rtOk) {
      mode = 'realtime'
    }
  })

  $effect(() => {
    if (selectedVoiceProvider && !activeVoiceProviders.some((p) => p.id === selectedVoiceProviderId)) {
      selectedVoiceProviderId = selectedVoiceProvider.id
    } else if (!selectedVoiceProvider && selectedVoiceProviderId !== '') {
      selectedVoiceProviderId = ''
    }
  })

  $effect(() => {
    if (voicePresetOptions.length === 0) {
      if (selectedVoiceName !== '') selectedVoiceName = ''
      return
    }
    if (!voicePresetOptions.some((v) => v.value === selectedVoiceName)) {
      selectedVoiceName = voicePresetOptions[0]!.value
    }
  })

  $effect(() => {
    if (selectedChatProvider && !configuredChatProviders.some((p) => p.id === selectedChatProviderId)) {
      selectedChatProviderId = selectedChatProvider.id
    } else if (!selectedChatProvider && selectedChatProviderId !== '') {
      selectedChatProviderId = ''
    }
  })

  $effect(() => {
    if (chatModelOptions.length === 0) {
      if (selectedChatModelId !== '') selectedChatModelId = ''
      return
    }
    const defaultId = selectedChatProvider?.configJson?.defaultModel
    if (!chatModelOptions.some((m) => m.value === selectedChatModelId)) {
      selectedChatModelId =
        defaultId && chatModelOptions.some((m) => m.value === defaultId)
          ? defaultId
          : chatModelOptions[0]!.value
    }
  })

  // Strictly gate session lifecycle on shell.voiceReady
  $effect(() => {
    if (!shell.authLoaded || !shell.capabilitiesLoaded || !shell.householdProvidersLoaded) return
    if (!shell.voiceReady) {
      lastSessionKey = ''
      untrack(() => teardownAll())
      return
    }
    if (!selectedVoiceProvider) return
    const nextKey = `${mode}:${selectedVoiceProvider.id}:${safeChatAgentId(agentId)}:${selectedVoiceName}`
    if (nextKey !== lastSessionKey) {
      lastSessionKey = nextKey
      void initVoiceSession(mode)
    }
  })

  // Never let an excluded / unknown agent linger in the selector.
  $effect(() => {
    const safe = safeChatAgentId(agentId)
    if (safe !== agentId) agentId = safe
  })

  async function scrollTranscript() {
    await tick()
    if (transcriptEl) {
      transcriptEl.scrollTop = transcriptEl.scrollHeight
    }
  }

  function addEntry(entry: Omit<VoiceTranscriptEntry, 'id' | 'timestamp'>) {
    transcript = [
      ...transcript,
      {
        ...entry,
        id: `vt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toISOString(),
      },
    ]
    void scrollTranscript()
  }

  async function initVoiceSession(targetMode: VoiceModeKind) {
    const mySessionSeq = ++sessionInitSeq
    if (!shell.voiceReady || !selectedVoiceProvider) return
    statusBanner = null
    const cfg = await createVoiceSession({
      agentId: safeChatAgentId(agentId),
      mode: targetMode,
      providerId: selectedVoiceProvider.id,
      voice: selectedVoiceName || undefined,
    })
    if (destroyed || !shell.voiceReady || mySessionSeq !== sessionInitSeq || mode !== targetMode) return
    session = cfg
    if (!cfg.ok && !cfg.fallbackModular) {
      errorBanner = withTypeHint(describeVoiceError(cfg.error ?? cfg.message ?? 'Voice session could not be started', 'session'))
    } else if (!cfg.ok || cfg.fallbackModular) {
      statusBanner =
        cfg.message ??
        cfg.error ??
        (targetMode === 'realtime'
          ? 'Realtime voice unavailable right now — using Modular Voice instead.'
          : null)
    }
  }

  function cleanupAudioInput() {
    micCaptureSeq++
    if (levelRaf) {
      cancelAnimationFrame(levelRaf)
      levelRaf = 0
    }
    micLevel = 0
    if (mediaRecorder) {
      mediaRecorder.ondataavailable = null
      mediaRecorder.onstop = null
      if (mediaRecorder.state !== 'inactive') {
        try {
          mediaRecorder.stop()
        } catch {
          // ignore
        }
      }
      mediaRecorder = null
    }
    recordedChunks = []
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop())
      mediaStream = null
    }
    if (audioContext) {
      try {
        void audioContext.close().catch(() => {})
      } catch {
        // ignore
      }
      audioContext = null
    }
    analyser = null
    if (activeSpeechRec) {
      activeSpeechRec.onresult = null
      activeSpeechRec.onerror = null
      activeSpeechRec.onend = null
      try {
        activeSpeechRec.stop()
      } catch {
        // ignore
      }
      activeSpeechRec = null
    }
  }

  function stopPlayback() {
    speakSeq++
    if (player) {
      player.onended = null
      player.onerror = null
      try {
        player.pause()
      } catch {
        // ignore
      }
      if (activeAudioUrl) {
        player.removeAttribute('src')
        try {
          player.load()
        } catch {
          // ignore
        }
      }
    }
    if (activeAudioUrl) {
      URL.revokeObjectURL(activeAudioUrl)
      activeAudioUrl = null
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }
  }

  function ensurePlayer(): HTMLAudioElement | null {
    if (typeof Audio === 'undefined') return null
    if (!player) {
      player = new Audio()
      player.preload = 'auto'
      player.setAttribute('playsinline', '')
    }
    return player
  }

  /** Must be called synchronously from a tap/submit handler so later TTS playback may autoplay. */
  function unlockAudio() {
    if (typeof window !== 'undefined') {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (Ctor) {
        try {
          if (!playbackCtx || playbackCtx.state === 'closed') playbackCtx = new Ctor()
          if (playbackCtx.state === 'suspended') void playbackCtx.resume().catch(() => {})
        } catch {
          playbackCtx = null
        }
      }
    }
    const el = ensurePlayer()
    if (!el || activeAudioUrl || !el.paused) return
    try {
      el.muted = true
      el.src = SILENT_WAV
      const p = el.play()
      if (p) {
        void p
          .then(() => {
            if (player === el && !activeAudioUrl) el.pause()
          })
          .catch(() => {})
          .finally(() => {
            el.muted = false
          })
      } else {
        el.muted = false
      }
    } catch {
      el.muted = false
    }
  }

  function withPeriod(s: string): string {
    const t = s.trim()
    return /[.!?…]$/.test(t) ? t : `${t}.`
  }

  /** Human-readable error with a status-specific hint (401/403 → sign in / providers; 5xx → provider error). */
  function describeVoiceError(err: unknown, stage: VoiceStage, statusHint?: number): string {
    const stageLabel =
      stage === 'session'
        ? 'Voice session'
        : stage === 'transcribe'
          ? 'Speech-to-text'
          : stage === 'chat'
            ? 'Assistant'
            : 'Voice playback'
    let status = statusHint ?? 0
    let detail = ''
    if (err instanceof ApiError) {
      status = err.status
      detail = (err.message ?? '').trim()
      const generic = !detail || /^(request failed|tts failed|http)\b[^a-z]*\(?\d{3}\)?\.?$/i.test(detail)
      if (generic && typeof err.payload === 'string' && err.payload.trim()) {
        detail = err.payload.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220)
      } else if (generic) {
        detail = ''
      }
    } else if (err instanceof Error) {
      detail = err.message.trim()
    } else if (typeof err === 'string') {
      detail = err.trim()
    }
    if (!status) {
      const m = /\b(?:HTTP|status|failed)\s*\(?(\d{3})\)?/i.exec(detail)
      if (m) status = Number(m[1])
    }
    if (status && /^(request failed|tts failed|transcription http|http)\b[^a-z]*\(?\d{3}\)?\.?$/i.test(detail)) {
      detail = ''
    }
    const suffix = detail ? `: ${withPeriod(detail)}` : '.'
    if (status === 401) return `${stageLabel} needs you to sign in (401)${suffix} Sign in again, then retry.`
    if (status === 403) {
      return `${stageLabel} was denied (403)${suffix} Sign in again or check Settings › Family AI Providers.`
    }
    if (status === 429) return `${stageLabel} is rate limited (429)${suffix} Wait a moment and retry.`
    if (status >= 500) return `${stageLabel} provider error (${status})${suffix}`
    if (status) return `${stageLabel} failed (${status})${suffix}`
    return detail ? `${stageLabel} failed: ${withPeriod(detail)}` : `${stageLabel} failed. Try again.`
  }

  function withTypeHint(msg: string): string {
    return shell.chatReady ? `${msg} You can also type below.` : msg
  }

  function closeRealtimeSocket() {
    if (realtimeSocket) {
      realtimeSocket.onopen = null
      realtimeSocket.onmessage = null
      realtimeSocket.onerror = null
      realtimeSocket.onclose = null
      try {
        realtimeSocket.close()
      } catch {
        // ignore
      }
      realtimeSocket = null
    }
  }

  function teardownAll() {
    sessionInitSeq++
    turnSeq++
    turnInFlight = false
    cleanupAudioInput()
    stopPlayback()
    closeRealtimeSocket()
    phase = 'idle'
    session = null
  }

  onDestroy(() => {
    destroyed = true
    teardownAll()
    player = null
    if (playbackCtx) {
      void playbackCtx.close().catch(() => {})
      playbackCtx = null
    }
  })

  async function switchMode(nextMode: VoiceModeKind) {
    if (nextMode === mode) return
    if (nextMode === 'realtime' && (!shell.realtimeVoiceReady || realtimeProviders.length === 0)) return
    if (nextMode === 'modular' && (!shell.modularVoiceReady || ttsProviders.length === 0)) return
    sessionInitSeq++
    turnSeq++
    turnInFlight = false
    stopPlayback()
    cleanupAudioInput()
    closeRealtimeSocket()
    phase = 'idle'
    mode = nextMode
  }

  function startBrowserRecognitionFallback(): boolean {
    if (destroyed || typeof window === 'undefined' || !shell.sttReady) return false
    const w = window as unknown as {
      SpeechRecognition?: new () => unknown
      webkitSpeechRecognition?: new () => unknown
    }
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition
    if (!SR) return false

    const captureSeq = micCaptureSeq
    try {
      const rec = new SR() as {
        lang: string
        interimResults: boolean
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
        onerror: ((ev: { error: string }) => void) | null
        onend: (() => void) | null
        start: () => void
        stop: () => void
      }
      rec.lang = 'en-US'
      rec.interimResults = false
      activeSpeechRec = rec
      phase = 'listening'

      let captured = ''
      rec.onresult = (ev) => {
        if (destroyed || captureSeq !== micCaptureSeq) return
        captured = ev.results[0]?.[0]?.transcript?.trim() ?? ''
      }
      rec.onerror = (ev) => {
        if (destroyed || captureSeq !== micCaptureSeq) return
        statusBanner = `Speech recognition error: ${ev.error}`
        phase = 'idle'
        activeSpeechRec = null
      }
      rec.onend = () => {
        if (destroyed || captureSeq !== micCaptureSeq) return
        activeSpeechRec = null
        if (captured) {
          void handleUserUtterance(captured, true)
        } else {
          phase = 'idle'
        }
      }
      rec.start()
      return true
    } catch {
      activeSpeechRec = null
      phase = 'idle'
      return false
    }
  }

  function formatMicErrorBanner(err: unknown): string {
    const errName =
      typeof err === 'object' &&
      err !== null &&
      'name' in err &&
      typeof (err as { name?: unknown }).name === 'string'
        ? (err as { name: string }).name
        : ''
    const base =
      errName === 'NotAllowedError' || errName === 'PermissionDeniedError'
        ? 'Microphone permission denied.'
        : errName === 'NotFoundError' || errName === 'DevicesNotFoundError'
          ? 'No microphone found or microphone unavailable.'
          : 'Microphone permission denied or unavailable.'
    return shell.chatReady ? `${base} Use the quick text input below.` : base
  }

  function startMicLevelMeter(stream: MediaStream, captureSeq: number) {
    try {
      const ctx = new AudioContext()
      audioContext = ctx
      const source = ctx.createMediaStreamSource(stream)
      const analyserNode = ctx.createAnalyser()
      analyserNode.fftSize = 256
      source.connect(analyserNode)
      analyser = analyserNode
      const data = new Uint8Array(analyserNode.frequencyBinCount)
      const meter = () => {
        if (destroyed || captureSeq !== micCaptureSeq || phase !== 'listening' || !analyser) {
          micLevel = 0
          return
        }
        analyser.getByteTimeDomainData(data)
        let sum = 0
        for (let i = 0; i < data.length; i++) {
          const v = (data[i]! - 128) / 128
          sum += v * v
        }
        micLevel = Math.min(1, Math.sqrt(sum / data.length) * 4.5)
        levelRaf = requestAnimationFrame(meter)
      }
      levelRaf = requestAnimationFrame(meter)
    } catch {
      // Web Audio metering optional
    }
  }

  async function startRealtimeMicCapture(ws: WebSocket) {
    cleanupAudioInput()
    if (
      destroyed ||
      muted ||
      !shell.voiceReady ||
      mode !== 'realtime' ||
      realtimeSocket !== ws ||
      ws.readyState !== WebSocket.OPEN
    ) {
      return
    }
    const captureSeq = ++micCaptureSeq
    const startedMode = mode

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      closeRealtimeSocket()
      cleanupAudioInput()
      statusBanner = shell.chatReady
        ? 'Microphone recording unavailable in this browser context. Use the quick text input below.'
        : 'Microphone recording unavailable in this browser context.'
      if (shell.chatReady) showTypeFallback = true
      phase = 'idle'
      return
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (
        destroyed ||
        muted ||
        !shell.voiceReady ||
        realtimeSocket !== ws ||
        ws.readyState !== WebSocket.OPEN ||
        captureSeq !== micCaptureSeq ||
        mode !== startedMode
      ) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      mediaStream = stream
      phase = 'listening'
      statusBanner = `Connected live to ${providerPillLabel}`
      startMicLevelMeter(stream, captureSeq)
    } catch (err) {
      if (destroyed || realtimeSocket !== ws || captureSeq !== micCaptureSeq) return
      closeRealtimeSocket()
      cleanupAudioInput()
      statusBanner = formatMicErrorBanner(err)
      if (shell.chatReady) showTypeFallback = true
      phase = 'idle'
    }
  }

  async function beginListening() {
    if (destroyed) return
    if (!shell.voiceReady) {
      statusBanner = 'Voice Mode is not available right now.'
      phase = 'idle'
      return
    }
    if (muted) {
      muted = false
    }
    turnSeq++
    turnInFlight = false
    stopPlayback()
    cleanupAudioInput()
    closeRealtimeSocket()
    statusBanner = null
    errorBanner = null

    const beginCaptureSeq = micCaptureSeq
    const beginTurnSeq = turnSeq

    if (mode === 'realtime' && !session && shell.realtimeVoiceReady && selectedVoiceProvider) {
      phase = 'connecting'
      await initVoiceSession('realtime')
      if (
        destroyed ||
        muted ||
        !shell.voiceReady ||
        beginCaptureSeq !== micCaptureSeq ||
        beginTurnSeq !== turnSeq ||
        mode !== 'realtime'
      ) {
        return
      }
    }

    const wsUrl = session?.websocketUrl ?? session?.realtimeUrl ?? session?.wsUrl
    const secret = session?.clientSecret ?? session?.ephemeralToken

    if (mode === 'realtime' && (!wsUrl || !secret) && !session?.fallbackModular) {
      if (shell.modularVoiceReady && ttsProviders.length > 0) {
        await startModularRecording()
        return
      }
      statusBanner =
        session?.error ??
        session?.message ??
        (shell.chatReady
          ? 'Realtime voice session unavailable. Use the quick text input below.'
          : 'Realtime voice session unavailable.')
      if (shell.chatReady) showTypeFallback = true
      phase = 'idle'
      return
    }

    if (mode === 'realtime' && wsUrl && secret && !session?.fallbackModular) {
      phase = 'connecting'
      try {
        const ws = new WebSocket(wsUrl, ['realtime', `openai-insecure-api-key.${secret}`])
        realtimeSocket = ws
        ws.onopen = () => {
          if (destroyed || realtimeSocket !== ws || muted || !shell.voiceReady || mode !== 'realtime') {
            if (realtimeSocket === ws) closeRealtimeSocket()
            return
          }
          void startRealtimeMicCapture(ws)
        }
        ws.onmessage = (ev) => {
          if (destroyed || realtimeSocket !== ws) return
          try {
            const payload = JSON.parse(String(ev.data)) as { type?: string; transcript?: string; delta?: string }
            if (payload.type === 'response.audio_transcript.done' && payload.transcript) {
              addEntry({ role: 'assistant', text: payload.transcript, provider: session?.providerId, model: session?.model })
            }
          } catch {
            // binary audio frame
          }
        }
        ws.onerror = () => {
          if (destroyed || realtimeSocket !== ws) return
          closeRealtimeSocket()
          cleanupAudioInput()
          if (shell.modularVoiceReady && ttsProviders.length > 0) {
            statusBanner = 'Realtime socket unavailable — falling back to Modular Voice.'
            void startModularRecording()
          } else {
            statusBanner = shell.chatReady
              ? 'Realtime audio connection failed. Retry or tap Type to send a message.'
              : 'Realtime audio connection failed. Please retry or check Family AI Settings.'
            showTypeFallback = shell.chatReady
            phase = 'idle'
          }
        }
        ws.onclose = () => {
          if (realtimeSocket !== ws) return
          realtimeSocket = null
          cleanupAudioInput()
          stopPlayback()
          phase = 'idle'
        }
        return
      } catch {
        closeRealtimeSocket()
        if (!shell.modularVoiceReady || ttsProviders.length === 0) {
          statusBanner = shell.chatReady
            ? 'Could not connect to realtime voice. Tap Type to send a message.'
            : 'Could not connect to realtime voice.'
          showTypeFallback = shell.chatReady
          phase = 'idle'
          return
        }
      }
    }

    await startModularRecording()
  }

  async function startModularRecording() {
    cleanupAudioInput()
    if (destroyed) return

    if (!shell.modularVoiceReady && !shell.sttReady) {
      statusBanner = shell.chatReady
        ? 'Voice transcription is not verified yet. Use Type below instead.'
        : 'Voice transcription is unavailable. Check Settings › Family AI Providers.'
      showTypeFallback = shell.chatReady
      phase = 'idle'
      return
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      if (!startBrowserRecognitionFallback()) {
        statusBanner = shell.chatReady
          ? 'Microphone recording unavailable in this browser context. Use the keyboard input below.'
          : 'Microphone recording unavailable in this browser context.'
        showTypeFallback = shell.chatReady
        phase = 'idle'
      }
      return
    }

    const captureSeq = ++micCaptureSeq
    const startedMode = mode
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (destroyed || muted || !shell.voiceReady || captureSeq !== micCaptureSeq || mode !== startedMode) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      mediaStream = stream
      recordedChunks = []

      startMicLevelMeter(stream, captureSeq)

      const preferredType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : MediaRecorder.isTypeSupported('audio/mp4')
            ? 'audio/mp4'
            : ''
      const recorder = preferredType ? new MediaRecorder(stream, { mimeType: preferredType }) : new MediaRecorder(stream)
      const mimeType = recorder.mimeType || preferredType || 'audio/webm'
      mediaRecorder = recorder

      recorder.ondataavailable = (ev) => {
        if (destroyed || captureSeq !== micCaptureSeq) return
        if (ev.data.size > 0) recordedChunks.push(ev.data)
      }

      recorder.onstop = async () => {
        if (destroyed || captureSeq !== micCaptureSeq) return
        const blob = new Blob(recordedChunks, { type: mimeType })
        recordedChunks = []
        mediaRecorder = null
        if (levelRaf) {
          cancelAnimationFrame(levelRaf)
          levelRaf = 0
        }
        if (mediaStream) {
          mediaStream.getTracks().forEach((t) => t.stop())
          mediaStream = null
        }
        if (audioContext) {
          try {
            void audioContext.close().catch(() => {})
          } catch {
            // ignore
          }
          audioContext = null
        }
        analyser = null
        micLevel = 0

        if (blob.size < 120) {
          phase = 'idle'
          return
        }

        phase = 'thinking'
        let sttText = ''
        let sttFallbackBrowser = false
        let sttError: string | null = null
        try {
          const ext = blob.type.includes('mp4') ? 'm4a' : 'webm'
          const stt = await api.transcribeAudio(blob, `voice-turn.${ext}`)
          sttText = stt.text?.trim() ?? ''
          sttFallbackBrowser = stt.fallbackBrowser === true
          if (!stt.ok || !sttText) {
            sttError = stt.ok
              ? "Didn't catch that — tap the orb and try again."
              : describeVoiceError(stt.error ?? 'Speech transcription returned no text', 'transcribe')
          }
        } catch (err) {
          const payload = err instanceof ApiError ? (err.payload as { fallbackBrowser?: unknown } | null) : null
          sttFallbackBrowser = Boolean(payload && typeof payload === 'object' && payload.fallbackBrowser === true)
          sttError = describeVoiceError(err, 'transcribe')
        }
        if (destroyed || captureSeq !== micCaptureSeq) return
        if (sttText) {
          await handleUserUtterance(sttText, true)
          return
        }

        if (sttFallbackBrowser && shell.sttReady && startBrowserRecognitionFallback()) {
          statusBanner = 'Switched to browser speech dictation.'
          return
        }

        errorBanner = withTypeHint(sttError ?? 'Could not transcribe audio.')
        if (shell.chatReady) showTypeFallback = true
        phase = 'idle'
      }

      recorder.start()
      phase = 'listening'
    } catch (err) {
      if (destroyed || captureSeq !== micCaptureSeq) return
      cleanupAudioInput()
      statusBanner = formatMicErrorBanner(err)
      if (shell.chatReady) showTypeFallback = true
      phase = 'idle'
    }
  }

  function finishListening() {
    if (realtimeSocket) {
      closeRealtimeSocket()
      cleanupAudioInput()
      phase = 'idle'
      return
    }
    if (activeSpeechRec) {
      activeSpeechRec.stop()
      return
    }
    if (mediaRecorder && mediaRecorder.state === 'recording') {
      phase = 'thinking'
      mediaRecorder.stop()
    } else {
      cleanupAudioInput()
      phase = 'idle'
    }
  }

  async function handleUserUtterance(text: string, fromVoiceCapture = false) {
    if (destroyed || turnInFlight || (!fromVoiceCapture && phase === 'thinking')) {
      if (!destroyed && fromVoiceCapture && (phase === 'thinking' || phase === 'listening')) {
        phase = 'idle'
      }
      return
    }
    const trimmed = text.trim()
    if (!trimmed) {
      phase = 'idle'
      return
    }
    stopPlayback()
    if (!fromVoiceCapture) {
      cleanupAudioInput()
      closeRealtimeSocket()
    }
    const myTurnSeq = ++turnSeq
    const turnCaptureSeq = micCaptureSeq
    turnInFlight = true
    addEntry({ role: 'user', text: trimmed })
    phase = 'thinking'
    statusBanner = null
    errorBanner = null

    try {
      const turn = await sendVoiceChatTurn({
        message: trimmed,
        conversationId,
        agentId: safeChatAgentId(agentId),
        memberId: shell.activeMember?.id ?? null,
        householdId: shell.household?.id ?? null,
        providerId: selectedChatProviderId || undefined,
        modelId: selectedChatModelId || undefined,
      })

      if (destroyed || myTurnSeq !== turnSeq) return

      if (turn.conversationId) {
        conversationId = turn.conversationId
      }

      if (!turn.ok && !turn.response) {
        const errText = turn.error
          ? describeVoiceError(turn.error, 'chat')
          : 'Family AI provider is not ready — configure and test a provider in Settings › Family AI Providers.'
        addEntry({ role: 'system', text: errText })
        errorBanner = withTypeHint(errText)
        if (shell.chatReady) showTypeFallback = true
        if (turnCaptureSeq === micCaptureSeq) phase = 'idle'
        return
      }

      const replyText = turn.response || 'Done!'
      addEntry({
        role: 'assistant',
        text: replyText,
        provider: turn.provider,
        model: turn.model,
        productCards: turn.productCards,
        loggedItems: turn.loggedItems,
      })

      if (turnCaptureSeq !== micCaptureSeq || myTurnSeq !== turnSeq) return
      if (myTurnSeq === turnSeq) {
        turnInFlight = false
      }
      if (speakerOn && !muted) {
        await speakReply(replyText)
      } else {
        phase = 'idle'
      }
    } catch (err) {
      if (destroyed || myTurnSeq !== turnSeq) return
      const errText = describeVoiceError(err, 'chat')
      addEntry({ role: 'system', text: errText })
      errorBanner = withTypeHint(errText)
      if (turnCaptureSeq === micCaptureSeq) phase = 'idle'
    } finally {
      if (myTurnSeq === turnSeq) {
        turnInFlight = false
      }
    }
  }

  async function speakReply(text: string) {
    stopPlayback()
    let mySpeakSeq = ++speakSeq
    phase = 'speaking'
    const clean = text.replace(/[#*_`>[\]()]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 700)
    if (!clean) {
      phase = 'idle'
      return
    }

    const ttsProviderId =
      mode === 'modular'
        ? selectedVoiceProviderId || session?.providerId || ttsProviders[0]?.id
        : ttsProviders[0]?.id

    if (shell.ttsReady && ttsProviderId) {
      try {
        const blob = await api.speakText({
          text: clean,
          providerId: ttsProviderId,
          voice: selectedVoiceName || session?.voice || undefined,
        })
        if (destroyed || mySpeakSeq !== speakSeq || phase !== 'speaking') return
        if (!blob || blob.size === 0) throw new Error('Voice provider returned empty audio')
        const el = ensurePlayer()
        if (!el) throw new Error('Audio playback is unavailable in this browser')
        const url = URL.createObjectURL(blob)
        activeAudioUrl = url
        el.muted = false
        el.onended = () => {
          if (mySpeakSeq !== speakSeq) return
          stopPlayback()
          if (phase === 'speaking') phase = 'idle'
        }
        el.onerror = () => {
          if (mySpeakSeq !== speakSeq) return
          stopPlayback()
          if (phase === 'speaking') phase = 'idle'
        }
        el.src = url
        await el.play()
        return
      } catch (err) {
        if (destroyed || mySpeakSeq !== speakSeq || phase !== 'speaking') return
        const name = err instanceof Error ? err.name : ''
        statusBanner =
          name === 'NotAllowedError'
            ? 'The browser blocked audio playback — tap Restart to re-enable spoken replies.'
            : `${describeVoiceError(err, 'speak')} Using the browser voice instead.`
        stopPlayback()
        mySpeakSeq = speakSeq
      }
    }

    if (
      !destroyed &&
      mySpeakSeq === speakSeq &&
      shell.ttsReady &&
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      phase === 'speaking'
    ) {
      try {
        const utter = new SpeechSynthesisUtterance(clean)
        utter.rate = 1.04
        utter.onend = () => {
          if (mySpeakSeq === speakSeq && phase === 'speaking') phase = 'idle'
        }
        utter.onerror = () => {
          if (mySpeakSeq === speakSeq && phase === 'speaking') phase = 'idle'
        }
        window.speechSynthesis.speak(utter)
        return
      } catch {
        // fall through
      }
    }

    if (mySpeakSeq === speakSeq && phase === 'speaking') {
      phase = 'idle'
    }
  }

  function handleOrbTap() {
    unlockAudio()
    if (phase === 'listening' || phase === 'connecting') {
      finishListening()
      return
    }
    if (phase === 'speaking') {
      handleBargeIn()
      return
    }
    if (phase === 'thinking') {
      return
    }
    void beginListening()
  }

  function handleBargeIn() {
    unlockAudio()
    turnSeq++
    turnInFlight = false
    stopPlayback()
    cleanupAudioInput()
    closeRealtimeSocket()
    phase = 'idle'
    void beginListening()
  }

  function stopEverything() {
    sessionInitSeq++
    turnSeq++
    turnInFlight = false
    stopPlayback()
    cleanupAudioInput()
    closeRealtimeSocket()
    phase = 'idle'
  }

  function handleStop() {
    stopEverything()
    statusBanner = 'Stopped. Tap the orb to talk again.'
  }

  async function handleRestart() {
    unlockAudio()
    stopEverything()
    muted = false
    errorBanner = null
    statusBanner = 'Restarting voice session…'
    session = null
    phase = 'connecting'
    await initVoiceSession(mode)
    if (destroyed || !shell.voiceReady) return
    if (phase === 'connecting') phase = 'idle'
    void beginListening()
  }

  function sendTypedText(text: string) {
    if (destroyed || turnInFlight || phase === 'thinking') return
    const msg = text.trim()
    if (!msg) return
    unlockAudio()
    void handleUserUtterance(msg)
  }

  function toggleMute() {
    muted = !muted
    if (muted) {
      turnSeq++
      turnInFlight = false
      stopPlayback()
      cleanupAudioInput()
      closeRealtimeSocket()
      phase = 'idle'
    }
  }

  async function handleCardLog(product: ProductCardData) {
    const res = await createFoodLog({
      memberId: shell.activeMember?.id ?? undefined,
      logDate: toLocalDateString(),
      mealSlot: defaultMealSlotForNow(),
      productId: product.id,
      title: product.brand ? `${product.brand} ${product.name}` : product.name,
      captureMethod: 'voice',
      servings: 1,
      calories: product.calories,
      proteinG: product.proteinG,
      carbsG: product.carbsG,
      fatG: product.fatG,
      fiberG: product.fiberG,
      addedSugarG: product.addedSugarG,
      sodiumMg: product.sodiumMg,
    })
    actionToast = res.log ? `Logged ${product.name} to Today!` : (res.error ?? 'Could not log item.')
    setTimeout(() => (actionToast = null), 3000)
  }

  async function handleCardAddToList(product: ProductCardData) {
    const listsRes = await fetchShoppingLists()
    const list = listsRes.lists.find((l) => l.status === 'active') ?? listsRes.lists[0]
    if (!list) {
      actionToast = 'Create a shopping list in Shop tab first.'
      setTimeout(() => (actionToast = null), 3000)
      return
    }
    const res = await addShoppingListItem(list.id, {
      name: product.brand ? `${product.brand} ${product.name}` : product.name,
      quantity: 1,
      productId: product.id,
      estimatedPriceCents: product.stores?.[0]?.priceCents ?? null,
    })
    actionToast = res.item ? `Added ${product.name} to ${list.title}!` : (res.error ?? 'Could not add item.')
    setTimeout(() => (actionToast = null), 3000)
  }

  const orbScale = $derived(phase === 'listening' ? 1 + micLevel * 0.16 : 1)
</script>

<div class="flex-1 flex flex-col px-3.5 pt-3 pb-4 gap-3 min-w-0 w-full overflow-x-hidden">
  {#if !shell.authLoaded || !shell.capabilitiesLoaded || (Boolean(shell.user) && !shell.householdProvidersLoaded)}
    <Card title="Hands-Free Voice Mode" subtitle="Checking availability">
      <div class="py-10 flex flex-col items-center justify-center gap-2.5 text-center">
        <Loader2 class="h-6 w-6 animate-spin text-primary" />
        <p class="text-xs text-muted">Checking family voice capabilities...</p>
      </div>
    </Card>
  {:else if !shell.voiceReady}
    <Card
      title={shell.unauthorized ? 'Sign in to use Voice Mode' : 'Voice Mode Unavailable'}
      subtitle="Requires a verified family voice setup"
    >
      <div class="space-y-4">
        <div class="flex items-start gap-3">
          <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-warning/15 text-warning">
            <AudioWaveform class="h-5 w-5" />
          </div>
          <p class="min-w-0 flex-1 text-xs leading-relaxed text-muted break-words">
            {#if shell.unauthorized}
              Sign in with your household account to access hands-free voice conversations.
            {:else if shell.isHouseholdAdmin}
              Enable and test-verify a Realtime Voice provider (or a Speech-to-Text + Text-to-Speech + Chat pipeline) in Family Settings to unlock Voice Mode.
            {:else}
              Ask a household adult to enable and verify Voice Mode under Settings › Family AI Providers.
            {/if}
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          {#if shell.unauthorized}
            <a
              href="/login"
              class="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-fg hover:brightness-110 transition"
            >
              <LogIn class="h-3.5 w-3.5" /> Sign In
            </a>
          {:else if shell.isHouseholdAdmin}
            <a
              href="/settings/providers"
              class="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-fg hover:brightness-110 transition"
            >
              <Settings2 class="h-3.5 w-3.5" /> Open Family AI Settings
            </a>
          {/if}

          <a
            href="/m"
            class="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface-raised px-3.5 text-xs font-semibold text-fg hover:bg-hover transition"
          >
            <ArrowLeft class="h-3.5 w-3.5" /> Back to Today
          </a>
        </div>
      </div>
    </Card>
  {:else}
    <!-- Mode Switcher & Provider/Model Pill -->
    <div class="space-y-2 min-w-0">
      <Tabs
        value={mode}
        items={modeTabItems}
        onchange={(v) => void switchMode(v as VoiceModeKind)}
        class="w-full"
        listClass="w-full grid grid-cols-2"
      />

      <div class="flex min-w-0 items-start justify-between gap-2">
        <button
          type="button"
          onclick={() => (showSettings = !showSettings)}
          aria-expanded={showSettings}
          aria-label="Voice settings"
          class="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-2xl border border-border bg-surface px-3 py-1 text-left text-[11px] font-medium text-fg hover:bg-hover cursor-pointer"
        >
          <Sparkles class="h-3 w-3 text-primary shrink-0" />
          <span class="min-w-0 break-words [overflow-wrap:anywhere]">{providerPillLabel}</span>
          <Settings2 class="h-3 w-3 text-muted shrink-0" />
        </button>

        <Badge class="shrink-0" tone={phase === 'listening' ? 'danger' : phase === 'speaking' ? 'success' : phase === 'thinking' ? 'primary' : 'neutral'}>
          {#if muted}
            Muted
          {:else if phase === 'listening'}
            Listening
          {:else if phase === 'thinking'}
            Thinking
          {:else if phase === 'speaking'}
            Speaking
          {:else if phase === 'connecting'}
            Connecting
          {:else}
            Ready
          {/if}
        </Badge>
      </div>

      {#if showSettings}
        <Card title="Voice Settings" padded={false} bodyClass="p-3 space-y-3 text-xs">
          <div class="space-y-1">
            <span class="block font-semibold text-fg">Assistant</span>
            <Select
              ariaLabel="Voice Assistant"
              bind:value={agentId}
              items={agentOptions}
              class="h-8 text-xs"
            />
          </div>

          {#if voiceProviderOptions.length > 0}
            <div class="space-y-1">
              <span class="block font-semibold text-fg">Voice Provider</span>
              <Select
                ariaLabel="Voice Provider"
                bind:value={selectedVoiceProviderId}
                items={voiceProviderOptions}
                class="h-8 text-xs"
              />
            </div>
          {/if}

          {#if voicePresetOptions.length > 0}
            <div class="space-y-1">
              <span class="block font-semibold text-fg">Voice Preset</span>
              <Select
                ariaLabel="Voice Preset"
                bind:value={selectedVoiceName}
                items={voicePresetOptions}
                class="h-8 text-xs"
              />
            </div>
          {/if}

          {#if mode === 'modular' && chatProviderOptions.length > 0}
            <div class="space-y-1">
              <span class="block font-semibold text-fg">Chat Provider</span>
              <Select
                ariaLabel="Chat Provider"
                bind:value={selectedChatProviderId}
                items={chatProviderOptions}
                class="h-8 text-xs"
              />
            </div>

            {#if chatModelOptions.length > 0}
              <div class="space-y-1">
                <span class="block font-semibold text-fg">Chat Model</span>
                <Select
                  ariaLabel="Chat Model"
                  bind:value={selectedChatModelId}
                  items={chatModelOptions}
                  class="h-8 text-xs"
                />
              </div>
            {/if}
          {/if}

          <Switch
            bind:checked={speakerOn}
            label="Spoken audio replies (TTS)"
            onchange={(checked) => {
              if (!checked) {
                stopPlayback()
                if (phase === 'speaking') phase = 'idle'
              }
            }}
            class="w-full"
          />
        </Card>
      {/if}
    </div>

    {#if errorBanner}
      <div role="alert" class="flex min-w-0 items-start gap-2 rounded-xl border border-danger/35 bg-danger/10 px-3 py-2 text-xs leading-relaxed text-danger">
        <AlertCircle class="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span class="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{errorBanner}</span>
        <button
          type="button"
          onclick={() => (errorBanner = null)}
          class="shrink-0 rounded px-1 text-[11px] font-semibold text-danger/80 hover:text-danger cursor-pointer"
          aria-label="Dismiss error"
        >
          ✕
        </button>
      </div>
    {/if}

    {#if statusBanner}
      <div class="rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs leading-relaxed text-fg break-words [overflow-wrap:anywhere]">
        {statusBanner}
      </div>
    {/if}

    {#if actionToast}
      <div class="rounded-xl border border-success/40 bg-success/15 px-3 py-2 text-xs font-semibold text-success flex items-center gap-1.5">
        <CheckCircle2 class="h-4 w-4 shrink-0" /> {actionToast}
      </div>
    {/if}

    <!-- Hero Animated Listening / Speaking Orb -->
    <Card padded={false} bodyClass="py-6 px-4 flex flex-col items-center justify-center gap-4">
      <div class="relative flex items-center justify-center h-44 w-44">
        <!-- Outer Reactive Halo -->
        <span
          class={`absolute inset-0 rounded-full transition-transform duration-150 ${
            phase === 'listening'
              ? 'bg-danger/15 ring-2 ring-danger/30'
              : phase === 'speaking'
                ? 'bg-success/15 ring-2 ring-success/35 animate-pulse'
                : phase === 'thinking'
                  ? 'bg-primary/15 ring-2 ring-primary/40 animate-ping'
                  : 'bg-primary/10 ring-1 ring-border'
          }`}
          style={`transform: scale(${orbScale})`}
        ></span>

        <!-- Middle Ring -->
        <span
          class={`absolute inset-3 rounded-full border-2 transition-all duration-300 ${
            phase === 'thinking'
              ? 'border-t-primary border-r-primary/40 border-b-transparent border-l-transparent animate-spin'
              : phase === 'listening'
                ? 'border-danger/50'
                : phase === 'speaking'
                  ? 'border-success/60'
                  : 'border-border'
          }`}
        ></span>

        <!-- Core Tactile Orb Button -->
        <button
          type="button"
          onclick={handleOrbTap}
          aria-label={phase === 'listening'
            ? 'Stop listening and send'
            : phase === 'speaking'
              ? 'Interrupt and start talking'
              : phase === 'thinking'
                ? 'Assistant is thinking'
                : 'Start talking'}
          class={`relative z-10 h-32 w-32 rounded-full flex flex-col items-center justify-center gap-1.5 shadow-lg active:scale-95 transition cursor-pointer ${
            muted
              ? 'bg-surface-raised border-2 border-border text-muted'
              : phase === 'listening'
                ? 'bg-danger text-primary-fg'
                : phase === 'speaking'
                  ? 'bg-success text-primary-fg'
                  : 'bg-primary text-primary-fg'
          }`}
        >
          {#if muted}
            <MicOff class="h-9 w-9" />
            <span class="text-xs font-bold">Muted</span>
          {:else if phase === 'connecting' || phase === 'thinking'}
            <Loader2 class="h-9 w-9 animate-spin" />
            <span class="text-xs font-bold">{phase === 'connecting' ? 'Linking...' : 'Thinking...'}</span>
          {:else if phase === 'listening'}
            <Square class="h-8 w-8" />
            <span class="text-xs font-bold">Tap to Send</span>
          {:else if phase === 'speaking'}
            <AudioWaveform class="h-9 w-9 animate-pulse" />
            <span class="text-xs font-bold">Tap to Interrupt</span>
          {:else}
            <Mic class="h-9 w-9" />
            <span class="text-xs font-bold">Tap to Talk</span>
          {/if}
        </button>
      </div>

      <!-- Mic level meter -->
      <div class="flex h-6 w-full max-w-[14rem] items-center justify-center gap-[3px]" aria-hidden="true">
        {#each Array.from({ length: 18 }, (_, i) => i) as i (i)}
          <span
            class={`w-1 shrink-0 rounded-full transition-[height] duration-75 ${
              phase === 'listening' && !muted ? 'bg-danger' : phase === 'speaking' ? 'bg-success animate-pulse' : 'bg-border'
            }`}
            style={`height: ${Math.round(
              14 +
                (phase === 'listening'
                  ? micLevel * 86 * (0.45 + 0.55 * Math.abs(Math.sin((i + 1) * 1.7)))
                  : phase === 'speaking'
                    ? 30 + 30 * Math.abs(Math.sin(i * 0.9))
                    : 0),
            )}%`}
          ></span>
        {/each}
      </div>

      <!-- Tactile Controls: Mute, Stop, Restart, Type -->
      <div class="grid w-full min-w-0 grid-cols-2 gap-2 min-[400px]:grid-cols-4">
        <Button
          variant={muted ? 'danger' : 'secondary'}
          class="h-11 min-w-0 px-2 text-xs"
          onclick={toggleMute}
          aria-pressed={muted}
          aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
        >
          {#if muted}
            <MicOff class="h-4 w-4 shrink-0" /> Unmute
          {:else}
            <Mic class="h-4 w-4 shrink-0" /> Mute
          {/if}
        </Button>

        <Button
          variant="outline"
          class="h-11 min-w-0 px-2 text-xs"
          onclick={handleStop}
          disabled={phase === 'idle'}
          aria-label="Stop listening and playback"
        >
          <Square class="h-4 w-4 shrink-0" /> Stop
        </Button>

        <Button
          variant="outline"
          class="h-11 min-w-0 px-2 text-xs"
          onclick={() => void handleRestart()}
          aria-label="Restart voice session"
        >
          <RotateCcw class="h-4 w-4 shrink-0" /> Restart
        </Button>

        <Button
          variant={showTypeFallback ? 'primary' : 'secondary'}
          class="h-11 min-w-0 px-2 text-xs"
          disabled={!shell.chatReady}
          onclick={() => (showTypeFallback = !showTypeFallback)}
          aria-pressed={showTypeFallback}
          aria-label="Type a message instead"
        >
          <Keyboard class="h-4 w-4 shrink-0" /> Type
        </Button>
      </div>

      {#if showTypeFallback && shell.chatReady}
        <form
          class="flex w-full min-w-0 gap-2 pt-1"
          onsubmit={(e) => {
            e.preventDefault()
            if (destroyed || turnInFlight || phase === 'thinking') return
            if (manualText.trim()) {
              const msg = manualText
              manualText = ''
              sendTypedText(msg)
            }
          }}
        >
          <input
            type="text"
            bind:value={manualText}
            placeholder="Type a command..."
            aria-label="Type a message to your assistant"
            autocomplete="off"
            class="min-w-0 flex-1 h-10 rounded-xl border border-input bg-surface-raised px-3 text-sm text-fg placeholder:text-muted focus:border-primary focus:outline-none"
          />
          <Button
            type="submit"
            variant="primary"
            class="h-10 px-3.5 shrink-0"
            disabled={!manualText.trim() || phase === 'thinking' || turnInFlight}
            aria-label="Send message"
          >
            <Send class="h-4 w-4" />
          </Button>
        </form>
      {/if}
    </Card>

    <!-- Quick Voice Prompts -->
    {#if transcript.length <= 2 && shell.chatReady}
      <div class="flex min-w-0 max-w-full flex-wrap gap-1.5">
        {#each QUICK_PROMPTS as prompt (prompt)}
          <button
            type="button"
            disabled={phase === 'thinking' || turnInFlight}
            onclick={() => sendTypedText(prompt)}
            class="max-w-full rounded-2xl border border-border bg-surface px-3 py-1.5 text-left text-xs text-fg break-words hover:border-primary hover:bg-hover transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            "{prompt}"
          </button>
        {/each}
      </div>
    {/if}

    <!-- Live Scrolling Transcript & Tool Result Cards -->
    <Card padded={false} bodyClass="p-0">
      <div
        bind:this={transcriptEl}
        class="min-h-[210px] max-h-[42dvh] min-w-0 overflow-y-auto overflow-x-hidden p-3 space-y-3"
        aria-live="polite"
      >
        {#each transcript as entry (entry.id)}
          <div class={`flex w-full min-w-0 flex-col gap-2 ${entry.role === 'user' ? 'items-end' : 'items-start'}`}>
            <div
              class={`min-w-0 max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed break-words [overflow-wrap:anywhere] ${
                entry.role === 'user'
                  ? 'bg-primary text-primary-fg rounded-br-sm'
                  : entry.role === 'system'
                    ? 'bg-surface-raised border border-border text-muted text-xs w-full max-w-full'
                    : 'bg-surface-raised border border-border text-fg rounded-bl-sm'
              }`}
            >
              <p class="whitespace-pre-wrap">{entry.text}</p>
              {#if entry.model}
                <p class="mt-1 text-[10px] text-muted">{entry.provider ?? 'ai'} · {entry.model}</p>
              {/if}
            </div>

            <!-- Visual Meal Logged Confirmation Cards -->
            {#if entry.loggedItems && entry.loggedItems.length > 0}
              <div class="w-full min-w-0 space-y-2">
                {#each entry.loggedItems as logged, idx (`${logged.id ?? logged.title}-${idx}`)}
                  <div class="min-w-0 rounded-xl border border-success/40 bg-success/10 p-3 flex items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="flex flex-wrap items-center gap-1.5 text-xs font-bold text-success">
                        <CheckCircle2 class="h-4 w-4 shrink-0" /> Meal Logged
                        {#if logged.mealSlot}
                          <Badge tone="neutral" class="capitalize">{logged.mealSlot}</Badge>
                        {/if}
                      </div>
                      <p class="mt-0.5 text-sm font-semibold text-fg break-words">{logged.title}</p>
                      <p class="text-[11px] text-muted tabular-nums">
                        {Math.round(logged.calories)} kcal · P {logged.proteinG}g · C {logged.carbsG}g · F {logged.fatG}g
                      </p>
                    </div>
                    <a
                      href="/m"
                      class="shrink-0 rounded-lg border border-success/40 bg-surface px-2.5 py-1.5 text-xs font-semibold text-success hover:bg-hover"
                    >
                      View
                    </a>
                  </div>
                {/each}
              </div>
            {/if}

            <!-- Visual Product Cards returned by AI tool calls -->
            {#if entry.productCards && entry.productCards.length > 0}
              <div class="w-full min-w-0 space-y-2">
                {#each entry.productCards as card, idx (`${card.id}-${idx}`)}
                  <ProductCard
                    product={card}
                    onlog={(p) => handleCardLog(p)}
                    onaddlist={(p) => handleCardAddToList(p)}
                  />
                {/each}
              </div>
            {/if}
          </div>
        {/each}
      </div>
    </Card>
  {/if}
</div>
