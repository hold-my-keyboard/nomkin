<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte'
  import { AGENT_ROSTER, inferVoiceProviderMode, isBackgroundAgent, isResearchProviderId } from '@meal-plan/ai'
  import {
    Badge,
    Button,
    Dialog,
    ProductCard,
    Select,
    Switch,
    Tabs,
    type SelectOption,
    type TabItem,
  } from '@meal-plan/ui'
  import {
    AlertCircle,
    AudioWaveform,
    CheckCircle2,
    Loader2,
    Mic,
    MicOff,
    Radio,
    RotateCcw,
    Send,
    Settings2,
    Sparkles,
    Square,
    Volume2,
  } from '@lucide/svelte'
  import { ApiError, api, toProductCardData, type ProductDTO, type ProviderRecordDTO } from '$lib/client/api'
  import { appState, todayIso } from '$lib/client/state.svelte'

  interface Props {
    open: boolean
    agentId?: string
    onclose: () => void
    onlogged?: () => void
  }

  interface TranscriptEntry {
    id: string
    role: 'user' | 'assistant' | 'system'
    text: string
    time: string
    productCards?: ProductDTO[]
    loggedItems?: Array<{ id?: string; title: string; calories: number; proteinG: number }>
  }

  type VoiceStage = 'session' | 'transcribe' | 'chat' | 'speak'

  /* --------------------------------------------------------------------------
   * Agent safety: chat turns must only ever go to family chat agents.
   * /api/ai/chat rejects product-researcher with 403; log-solidifier and
   * vision-calibrator are internal pipeline agents.
   * ------------------------------------------------------------------------ */
  const DEFAULT_CHAT_AGENT = 'kitchen-chat'
  const familyAgents = AGENT_ROSTER.filter((a) => !isBackgroundAgent(a.id))
  const familyAgentIds = new Set(familyAgents.map((a) => a.id))
  const agentOptions: SelectOption[] = familyAgents.map((a) => ({
    value: a.id,
    label: a.label,
  }))

  function safeChatAgentId(id: string | null | undefined): string {
    const v = (id ?? '').trim()
    if (!v || isBackgroundAgent(v) || !familyAgentIds.has(v)) return DEFAULT_CHAT_AGENT
    return v
  }

  // Tiny silent WAV used to unlock HTMLAudioElement playback inside a user gesture.
  const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA='
  const BAR_COUNT = 24

  let { open, agentId = DEFAULT_CHAT_AGENT, onclose, onlogged }: Props = $props()

  let householdProviders = $state<ProviderRecordDTO[]>([])
  let loadingProviders = $state(false)
  let providerLoadError = $state<string | null>(null)

  let selectedAgentId = $state(DEFAULT_CHAT_AGENT)
  let mode = $state<'realtime' | 'modular'>('realtime')
  let providerId = $state('')
  let voiceName = $state('')
  let vadAutoStop = $state(true)
  let speakReplies = $state(true)

  let phase = $state<'idle' | 'connecting' | 'listening' | 'transcribing' | 'thinking' | 'speaking'>('idle')
  let muted = $state(false)
  let audioLevel = $state(0)
  let levelBars = $state<number[]>(new Array(BAR_COUNT).fill(0))
  let statusNote = $state<string | null>(null)
  let errorMsg = $state<string | null>(null)
  let conversationId = $state<string | null>(null)
  let textDraft = $state('')
  let voiceLoopActive = $state(false)

  let transcript = $state<TranscriptEntry[]>([])
  let transcriptEl = $state<HTMLDivElement | null>(null)

  // Audio & Realtime resources
  let mediaStream: MediaStream | null = null
  let mediaRecorder: MediaRecorder | null = null
  let audioCtx: AudioContext | null = null
  let micSource: MediaStreamAudioSourceNode | null = null
  let analyser: AnalyserNode | null = null
  let rafId = 0
  let meterFrame = 0
  let chunks: Blob[] = []
  let player: HTMLAudioElement | null = null
  let activeAudioUrl: string | null = null
  let realtimeWs: WebSocket | null = null
  let silenceStartedAt = 0
  let hadSpeech = false
  let wasOpen = false
  let micCaptureSeq = 0
  let speakSeq = 0
  let sessionInitSeq = 0
  let turnSeq = 0

  const realtimeProviders = $derived(
    householdProviders.filter(
      (p) =>
        p.lane === 'voice' &&
        p.enabled &&
        Boolean(p.configured) &&
        p.verified &&
        inferVoiceProviderMode(p) === 'realtime',
    ),
  )

  const ttsProviders = $derived(
    householdProviders.filter(
      (p) =>
        p.lane === 'voice' &&
        p.enabled &&
        Boolean(p.configured) &&
        p.verified &&
        inferVoiceProviderMode(p) === 'tts',
    ),
  )

  const chatProviders = $derived(
    householdProviders.filter(
      (p) =>
        p.lane === 'chat' &&
        !isResearchProviderId(p.id) &&
        p.enabled &&
        Boolean(p.configured),
    ),
  )

  const realtimeReady = $derived(
    appState.voiceReady && appState.capabilities.realtimeVoiceReady && realtimeProviders.length > 0,
  )

  const modularReady = $derived(
    appState.voiceReady &&
      appState.capabilities.modularVoiceReady &&
      ttsProviders.length > 0 &&
      chatProviders.length > 0,
  )

  const voiceReady = $derived(appState.voiceReady && (realtimeReady || modularReady))

  const filteredProviders = $derived(mode === 'realtime' ? realtimeProviders : ttsProviders)

  const currentProvider = $derived(
    filteredProviders.find((p) => p.id === providerId) ?? filteredProviders[0] ?? null,
  )

  const modeTabs = $derived<TabItem[]>([
    { value: 'realtime', label: 'Realtime', disabled: !realtimeReady },
    { value: 'modular', label: 'Modular', disabled: !modularReady },
  ])

  const providerOptions = $derived<SelectOption[]>(
    filteredProviders.map((p) => ({ value: p.id, label: p.label })),
  )

  const voiceOptions = $derived.by<SelectOption[]>(() => {
    if (!currentProvider) return []
    const candidates = [
      currentProvider.configJson?.defaultVoice,
      ...(currentProvider.fallbackVoices ?? []),
    ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    return Array.from(new Set(candidates)).map((v) => ({ value: v, label: v }))
  })

  const sessionActive = $derived(voiceLoopActive || phase !== 'idle')

  const lastAssistantId = $derived.by(() => {
    for (let i = transcript.length - 1; i >= 0; i--) {
      if (transcript[i]!.role === 'assistant') return transcript[i]!.id
    }
    return null
  })

  const phaseLabel = $derived(
    phase === 'idle'
      ? 'Ready'
      : phase === 'connecting'
        ? 'Connecting'
        : phase === 'listening'
          ? muted
            ? 'Muted'
            : 'Listening'
          : phase === 'transcribing'
            ? 'Transcribing'
            : phase === 'thinking'
              ? 'Thinking'
              : 'Speaking',
  )

  const phaseHint = $derived(
    phase === 'idle'
      ? 'Tap Start to begin a hands-free conversation.'
      : phase === 'connecting'
        ? 'Connecting to your family voice provider…'
        : phase === 'listening'
          ? muted
            ? 'Microphone muted. Unmute to keep talking.'
            : vadAutoStop
              ? 'Listening… I will send automatically when you pause.'
              : 'Listening… tap the mic when you are done.'
          : phase === 'transcribing'
            ? 'Transcribing what you said…'
            : phase === 'thinking'
              ? 'Your assistant is working on it…'
              : 'Speaking. Tap the orb to interrupt.',
  )

  async function loadHouseholdVoiceConfig() {
    if (!appState.user) {
      householdProviders = []
      providerLoadError = null
      return
    }
    loadingProviders = true
    providerLoadError = null
    try {
      const [res] = await Promise.all([
        api.listHouseholdProviders(),
        appState.refreshCapabilities(),
      ])
      householdProviders = res.providers
      if (res.capabilities) {
        appState.capabilities = res.capabilities
      }
    } catch (err) {
      householdProviders = []
      providerLoadError = err instanceof Error ? err.message : 'Unable to load family voice providers.'
    } finally {
      loadingProviders = false
    }
  }

  $effect(() => {
    if (open && !wasOpen) {
      wasOpen = true
      const requested = agentId
      untrack(() => {
        selectedAgentId = safeChatAgentId(requested)
        errorMsg = null
        statusNote = null
      })
      void loadHouseholdVoiceConfig()
    } else if (!open && wasOpen) {
      wasOpen = false
      untrack(() => {
        teardownAll()
        releaseAudio()
      })
    }
  })

  // Never let an excluded / unknown agent linger in the selector.
  $effect(() => {
    const safe = safeChatAgentId(selectedAgentId)
    if (safe !== selectedAgentId) selectedAgentId = safe
  })

  $effect(() => {
    if (!open || loadingProviders) return
    if (mode === 'realtime' && !realtimeReady && modularReady) {
      mode = 'modular'
    } else if (mode === 'modular' && !modularReady && realtimeReady) {
      mode = 'realtime'
    }
  })

  $effect(() => {
    if (currentProvider && !filteredProviders.some((p) => p.id === providerId)) {
      providerId = currentProvider.id
    } else if (!currentProvider && providerId !== '') {
      providerId = ''
    }
  })

  $effect(() => {
    if (voiceOptions.length === 0) {
      if (voiceName !== '') voiceName = ''
      return
    }
    if (!voiceOptions.some((o) => o.value === voiceName)) {
      voiceName = voiceOptions[0]!.value
    }
  })

  // Keep the newest bubble in view.
  $effect(() => {
    void transcript.length
    void phase
    const el = transcriptEl
    if (!el) return
    void tick().then(() => {
      el.scrollTop = el.scrollHeight
    })
  })

  function nowLabel(): string {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }

  function appendEntry(entry: Omit<TranscriptEntry, 'id' | 'time'>) {
    transcript = [
      ...transcript,
      {
        ...entry,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        time: nowLabel(),
      },
    ]
  }

  function withPeriod(s: string): string {
    const t = s.trim()
    return /[.!?…]$/.test(t) ? t : `${t}.`
  }

  /** Turn any thrown error into a human message with a status-specific hint. */
  function describeVoiceError(err: unknown, stage: VoiceStage): string {
    const stageLabel =
      stage === 'session'
        ? 'Voice session'
        : stage === 'transcribe'
          ? 'Speech-to-text'
          : stage === 'chat'
            ? 'Assistant'
            : 'Voice playback'
    if (err instanceof ApiError) {
      let detail = (err.message ?? '').trim()
      const generic = !detail || /^(request failed|tts failed|http)\b[^a-z]*\(?\d{3}\)?\.?$/i.test(detail)
      if (generic && typeof err.payload === 'string' && err.payload.trim()) {
        detail = err.payload.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220)
      } else if (generic) {
        detail = ''
      }
      const suffix = detail ? `: ${withPeriod(detail)}` : '.'
      if (err.status === 401) {
        return `${stageLabel} needs you to sign in (401)${suffix} Sign in again, then retry.`
      }
      if (err.status === 403) {
        return `${stageLabel} was denied (403)${suffix} Sign in again or check Settings › Family AI Providers.`
      }
      if (err.status === 429) {
        return `${stageLabel} is rate limited (429)${suffix} Wait a moment and retry.`
      }
      if (err.status >= 500) {
        return `${stageLabel} provider error (${err.status})${suffix}`
      }
      return `${stageLabel} failed (${err.status})${suffix}`
    }
    if (err instanceof Error && err.message) return `${stageLabel} failed: ${withPeriod(err.message)}`
    return `${stageLabel} failed. Try again.`
  }

  function withTypeHint(msg: string): string {
    return appState.chatReady ? `${msg} You can also type below.` : msg
  }

  /* --------------------------------------------------------------------------
   * Audio output: one shared AudioContext + one HTMLAudioElement, both created
   * / resumed inside the user gesture that starts the session so later
   * (non-gesture) playback of TTS MP3s is allowed by autoplay policies.
   * ------------------------------------------------------------------------ */
  function ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return null
    if (!audioCtx || audioCtx.state === 'closed') {
      try {
        audioCtx = new Ctor()
      } catch {
        audioCtx = null
        return null
      }
    }
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => {})
    }
    return audioCtx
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

  /** Call synchronously from a click/submit handler. */
  function unlockAudio() {
    ensureAudioContext()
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

  function stopAudioPlayback() {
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

  function releaseAudio() {
    stopAudioPlayback()
    player = null
    if (audioCtx) {
      void audioCtx.close().catch(() => {})
      audioCtx = null
    }
  }

  function resetLevels() {
    audioLevel = 0
    if (levelBars.some((b) => b !== 0)) levelBars = new Array(BAR_COUNT).fill(0)
  }

  function disconnectAnalyser() {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (micSource) {
      try {
        micSource.disconnect()
      } catch {
        // ignore
      }
      micSource = null
    }
    analyser = null
    resetLevels()
  }

  function teardownMic() {
    micCaptureSeq++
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
    chunks = []
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop())
      mediaStream = null
    }
    disconnectAnalyser()
  }

  function closeRealtimeSocket() {
    if (realtimeWs) {
      realtimeWs.onopen = null
      realtimeWs.onmessage = null
      realtimeWs.onerror = null
      realtimeWs.onclose = null
      try {
        realtimeWs.close()
      } catch {
        // ignore
      }
      realtimeWs = null
    }
  }

  function teardownAll() {
    sessionInitSeq++
    turnSeq++
    speakSeq++
    voiceLoopActive = false
    stopAudioPlayback()
    teardownMic()
    closeRealtimeSocket()
    phase = 'idle'
  }

  onDestroy(() => {
    teardownAll()
    releaseAudio()
  })

  function switchMode(next: string) {
    const target = next as 'realtime' | 'modular'
    if (target === mode) return
    if (target === 'realtime' && !realtimeReady) return
    if (target === 'modular' && !modularReady) return
    teardownAll()
    mode = target
    statusNote = null
    errorMsg = null
  }

  async function initVoiceSession() {
    const mySessionSeq = ++sessionInitSeq
    const startedMode = mode
    if (!voiceReady || !currentProvider) {
      phase = 'idle'
      errorMsg = 'Voice Mode requires an enabled, verified family voice provider.'
      return
    }

    errorMsg = null
    statusNote = null
    phase = 'connecting'

    try {
      const session = await api.createVoiceSession({
        agentId: safeChatAgentId(selectedAgentId),
        mode: startedMode,
        providerId: currentProvider.id,
        voice: voiceName || undefined,
      })

      if (!open || mySessionSeq !== sessionInitSeq || mode !== startedMode) {
        return
      }

      if (!session.ok) {
        phase = 'idle'
        errorMsg = withTypeHint(
          withPeriod(session.error ?? session.message ?? 'Voice session could not be started'),
        )
        return
      }

      const wsUrl = session.websocketUrl ?? session.realtimeUrl ?? session.wsUrl
      const secret = session.clientSecret ?? session.ephemeralToken
      const providerLabel = session.providerLabel ?? currentProvider.label
      const modelLabel =
        session.model ??
        currentProvider.configJson?.defaultModel ??
        currentProvider.modelIds?.[0] ??
        currentProvider.models?.[0]?.id ??
        ''

      if (session.mode === 'realtime' && wsUrl && secret && !session.fallbackModular) {
        statusNote = modelLabel ? `Connected to ${providerLabel} (${modelLabel})` : `Connected to ${providerLabel}`
        try {
          const ws = new WebSocket(wsUrl, ['realtime', `openai-insecure-api-key.${secret}`])
          realtimeWs = ws
          ws.onopen = () => {
            if (!open || mySessionSeq !== sessionInitSeq || realtimeWs !== ws) {
              if (realtimeWs === ws) {
                closeRealtimeSocket()
              } else {
                try {
                  ws.close()
                } catch {
                  // ignore
                }
              }
              return
            }
            ws.send(
              JSON.stringify({
                type: 'session.update',
                session: {
                  ...(voiceName ? { voice: voiceName } : {}),
                  turn_detection: { type: 'server_vad' },
                },
              }),
            )
            appendEntry({
              role: 'system',
              text: `Realtime voice session active (${providerLabel}). Speak naturally or interrupt anytime.`,
            })
            voiceLoopActive = true
            void startMicCapture()
          }
          ws.onmessage = (ev) => {
            if (!open || mySessionSeq !== sessionInitSeq || realtimeWs !== ws) return
            try {
              const msg = JSON.parse(String(ev.data)) as { type?: string; transcript?: string; delta?: string }
              if (msg.type === 'response.audio_transcript.done' && msg.transcript) {
                appendEntry({ role: 'assistant', text: msg.transcript })
              }
            } catch {
              // binary or non-json frame
            }
          }
          ws.onerror = () => {
            if (realtimeWs !== ws) return
            closeRealtimeSocket()
            if (!open || mySessionSeq !== sessionInitSeq) return
            if (modularReady) {
              statusNote = 'Realtime connection unavailable — switched to Modular Voice.'
              mode = 'modular'
              voiceLoopActive = true
              void startMicCapture()
            } else {
              voiceLoopActive = false
              teardownMic()
              phase = 'idle'
              errorMsg = appState.chatReady
                ? 'Realtime audio connection failed. Restart, or type a message below.'
                : 'Realtime audio connection failed. Please close and check your family voice settings.'
            }
          }
          ws.onclose = () => {
            if (realtimeWs !== ws) return
            realtimeWs = null
            if (!open || mySessionSeq !== sessionInitSeq) return
            voiceLoopActive = false
            teardownMic()
            phase = 'idle'
          }
          return
        } catch {
          closeRealtimeSocket()
          if (!open || mySessionSeq !== sessionInitSeq) return
          if (modularReady) {
            statusNote = 'Realtime socket blocked — switched to Modular Voice.'
            mode = 'modular'
          } else {
            voiceLoopActive = false
            phase = 'idle'
            errorMsg = appState.chatReady
              ? 'Could not open realtime audio connection. Restart, or type below.'
              : 'Could not open realtime audio connection.'
            return
          }
        }
      } else if (session.mode === 'modular' || session.fallbackModular) {
        if (!modularReady && !session.sttAvailable) {
          voiceLoopActive = false
          phase = 'idle'
          errorMsg = withTypeHint(
            withPeriod(session.error ?? session.fallbackReason ?? 'Modular voice pipeline is not ready'),
          )
          return
        }
        statusNote =
          session.message ??
          session.fallbackReason ??
          `Guided voice session ready (${providerLabel})`
      } else {
        voiceLoopActive = false
        phase = 'idle'
        errorMsg = withPeriod(session.error ?? 'Realtime voice session is missing connection credentials')
        return
      }

      if (!open || mySessionSeq !== sessionInitSeq) return
      voiceLoopActive = true
      await startMicCapture()
    } catch (err) {
      if (!open || mySessionSeq !== sessionInitSeq) return
      voiceLoopActive = false
      phase = 'idle'
      errorMsg = withTypeHint(describeVoiceError(err, 'session'))
    }
  }

  async function startMicCapture() {
    teardownMic()
    const captureSeq = ++micCaptureSeq
    errorMsg = null
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      voiceLoopActive = false
      phase = 'idle'
      errorMsg = withTypeHint('Microphone recording is unavailable in this browser context.')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      })
      if (!open || captureSeq !== micCaptureSeq) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      mediaStream = stream
      stream.getAudioTracks().forEach((t) => {
        t.enabled = !muted
      })
      chunks = []
      hadSpeech = false
      silenceStartedAt = 0

      const ctx = ensureAudioContext()
      if (ctx) {
        try {
          micSource = ctx.createMediaStreamSource(stream)
          analyser = ctx.createAnalyser()
          analyser.fftSize = 256
          analyser.smoothingTimeConstant = 0.6
          micSource.connect(analyser)
        } catch {
          micSource = null
          analyser = null
        }
      }

      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : MediaRecorder.isTypeSupported('audio/mp4')
            ? 'audio/mp4'
            : ''
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      const recordedType = recorder.mimeType || mimeType || 'audio/webm'
      mediaRecorder = recorder

      recorder.ondataavailable = (ev) => {
        if (!open || captureSeq !== micCaptureSeq) return
        if (ev.data.size > 0) chunks.push(ev.data)
      }

      recorder.onstop = () => {
        if (!open || captureSeq !== micCaptureSeq) return
        const blob = new Blob(chunks, { type: recordedType })
        chunks = []
        if (blob.size > 400 && phase !== 'idle') {
          const ext = recordedType.includes('mp4') ? 'm4a' : 'webm'
          void processRecordedBlob(blob, `voice-mode.${ext}`)
        } else if (phase === 'transcribing') {
          statusNote = "Didn't catch that — try again."
          if (voiceLoopActive) void startMicCapture()
          else phase = 'idle'
        }
      }

      recorder.start(250)
      phase = 'listening'
      meterFrame = 0
      monitorAudioLevel()
    } catch {
      if (!open || captureSeq !== micCaptureSeq) return
      voiceLoopActive = false
      teardownMic()
      phase = 'idle'
      errorMsg = withTypeHint('Could not access the microphone. Check browser mic permissions and restart.')
    }
  }

  function monitorAudioLevel() {
    if (phase !== 'listening') return
    if (!analyser) {
      // No analyser (Web Audio unavailable): still keep the loop alive for manual send.
      return
    }
    const timeData = new Uint8Array(analyser.fftSize)
    analyser.getByteTimeDomainData(timeData)
    let sum = 0
    for (let i = 0; i < timeData.length; i++) {
      const v = ((timeData[i] ?? 128) - 128) / 128
      sum += v * v
    }
    const rms = Math.sqrt(sum / timeData.length)
    audioLevel = muted ? 0 : Math.min(1, rms * 5.5)

    meterFrame++
    if (meterFrame % 2 === 0) {
      if (muted) {
        resetLevels()
      } else {
        const freq = new Uint8Array(analyser.frequencyBinCount)
        analyser.getByteFrequencyData(freq)
        const usable = Math.max(BAR_COUNT, Math.floor(freq.length * 0.7))
        const per = Math.max(1, Math.floor(usable / BAR_COUNT))
        const next: number[] = []
        for (let b = 0; b < BAR_COUNT; b++) {
          let acc = 0
          for (let k = 0; k < per; k++) acc += freq[b * per + k] ?? 0
          next.push(Math.min(1, Math.sqrt(acc / per / 255) * 1.15))
        }
        levelBars = next
      }
    }

    // Simple hands-free VAD end-of-speech trigger
    if (vadAutoStop && !muted) {
      if (rms > 0.032) {
        hadSpeech = true
        silenceStartedAt = 0
      } else if (hadSpeech) {
        if (!silenceStartedAt) silenceStartedAt = performance.now()
        if (performance.now() - silenceStartedAt > 1450) {
          finishListeningAndSend()
          return
        }
      }
    }

    rafId = requestAnimationFrame(monitorAudioLevel)
  }

  function finishListeningAndSend() {
    if (phase !== 'listening') return
    phase = 'transcribing'
    const recorder = mediaRecorder
    mediaRecorder = null
    if (recorder && recorder.state === 'recording') {
      recorder.stop()
    } else {
      phase = voiceLoopActive ? 'listening' : 'idle'
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop())
      mediaStream = null
    }
    disconnectAnalyser()
  }

  async function processRecordedBlob(blob: Blob, filename: string) {
    const myCaptureSeq = micCaptureSeq
    phase = 'transcribing'
    try {
      const res = await api.transcribeAudio(blob, filename)
      if (!open || myCaptureSeq !== micCaptureSeq) return
      const text = res.text?.trim() ?? ''
      if (res.ok && text) {
        await runVoiceTurn(text)
        return
      }
      if (res.ok && !text) {
        statusNote = "Didn't catch that — try again."
        if (voiceLoopActive) void startMicCapture()
        else phase = 'idle'
        return
      }
      throw new Error(res.error ?? 'Speech transcription returned no text')
    } catch (err) {
      if (!open || myCaptureSeq !== micCaptureSeq) return
      voiceLoopActive = false
      errorMsg = withTypeHint(describeVoiceError(err, 'transcribe'))
      phase = 'idle'
    }
  }

  function afterReplyFinished() {
    if (open && voiceLoopActive) {
      void startMicCapture()
    } else {
      phase = 'idle'
    }
  }

  async function runVoiceTurn(userText: string) {
    const message = userText.trim()
    if (!message) return
    const myTurnSeq = ++turnSeq
    appendEntry({ role: 'user', text: message })
    phase = 'thinking'
    errorMsg = null

    try {
      const turn = await api.sendChatTurn({
        agentId: safeChatAgentId(selectedAgentId),
        conversationId,
        memberId: appState.activeMemberId,
        message,
      })
      if (!open || myTurnSeq !== turnSeq) return
      if (turn.conversationId) conversationId = turn.conversationId
      if (!turn.ok && !turn.response) {
        const msg = withPeriod(turn.error ?? 'The assistant could not answer that')
        errorMsg = withTypeHint(msg)
        appendEntry({ role: 'system', text: msg })
        afterReplyFinished()
        return
      }
      const reply = turn.response || turn.error || 'I finished checking that for you.'
      appendEntry({
        role: 'assistant',
        text: reply,
        productCards: turn.productCards,
        loggedItems: turn.loggedItems,
      })
      if (turn.loggedItems?.length) onlogged?.()
      if (voiceReady && speakReplies) {
        await speakReply(reply)
      } else {
        afterReplyFinished()
      }
    } catch (err) {
      if (!open || myTurnSeq !== turnSeq) return
      const msg = describeVoiceError(err, 'chat')
      errorMsg = withTypeHint(msg)
      appendEntry({ role: 'system', text: msg })
      voiceLoopActive = false
      phase = 'idle'
    }
  }

  async function speakReply(text: string) {
    stopAudioPlayback()
    const mySpeakSeq = ++speakSeq
    const cleanText = text
      .replace(/[#*_`>[\]()]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 700)
    if (!cleanText) {
      afterReplyFinished()
      return
    }

    phase = 'speaking'
    const ttsProviderId = mode === 'modular' ? currentProvider?.id : ttsProviders[0]?.id

    if (!ttsProviderId || !appState.capabilities.ttsReady) {
      fallbackBrowserSpeak(cleanText, mySpeakSeq)
      return
    }

    try {
      const audioBlob = await api.speakText({
        text: cleanText,
        providerId: ttsProviderId,
        voice: voiceName || undefined,
      })
      if (!open || mySpeakSeq !== speakSeq || phase !== 'speaking') return
      if (!audioBlob || audioBlob.size === 0) throw new Error('Voice provider returned empty audio')

      const el = ensurePlayer()
      if (!el) throw new Error('Audio playback is unavailable in this browser')
      const url = URL.createObjectURL(audioBlob)
      activeAudioUrl = url
      el.muted = false
      el.onended = () => {
        if (mySpeakSeq !== speakSeq) return
        stopAudioPlayback()
        if (phase === 'speaking') afterReplyFinished()
      }
      el.onerror = () => {
        if (mySpeakSeq !== speakSeq) return
        stopAudioPlayback()
        if (!open || phase !== 'speaking') return
        fallbackBrowserSpeak(cleanText, speakSeq)
      }
      el.src = url
      await el.play()
    } catch (err) {
      if (!open || mySpeakSeq !== speakSeq || phase !== 'speaking') return
      const name = err instanceof Error ? err.name : ''
      statusNote =
        name === 'NotAllowedError'
          ? 'The browser blocked audio playback — tap Restart to re-enable spoken replies.'
          : `${describeVoiceError(err, 'speak')} Using the browser voice instead.`
      stopAudioPlayback()
      fallbackBrowserSpeak(cleanText, speakSeq)
    }
  }

  function fallbackBrowserSpeak(text: string, mySpeakSeq: number) {
    if (
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      open &&
      mySpeakSeq === speakSeq &&
      phase === 'speaking'
    ) {
      try {
        const utter = new SpeechSynthesisUtterance(text)
        utter.rate = 1.05
        utter.onend = () => {
          if (mySpeakSeq !== speakSeq || phase !== 'speaking') return
          afterReplyFinished()
        }
        utter.onerror = () => {
          if (mySpeakSeq !== speakSeq || phase !== 'speaking') return
          afterReplyFinished()
        }
        window.speechSynthesis.speak(utter)
      } catch {
        if (mySpeakSeq === speakSeq) afterReplyFinished()
      }
    } else if (mySpeakSeq === speakSeq && phase === 'speaking') {
      afterReplyFinished()
    }
  }

  /* ------------------------------ Controls ------------------------------- */

  function handleStart() {
    unlockAudio()
    void initVoiceSession()
  }

  function handleRestart() {
    unlockAudio()
    teardownAll()
    errorMsg = null
    statusNote = 'Restarting voice session…'
    void initVoiceSession()
  }

  function handleStop() {
    teardownAll()
    statusNote = 'Voice session stopped. Tap Start to talk again.'
  }

  function handleBargeIn() {
    unlockAudio()
    sessionInitSeq++
    turnSeq++
    stopAudioPlayback()
    teardownMic()
    if (realtimeWs && realtimeWs.readyState === WebSocket.OPEN) {
      realtimeWs.send(JSON.stringify({ type: 'response.cancel' }))
    }
    phase = 'connecting'
    statusNote = 'Interrupted — listening to you now.'
    voiceLoopActive = true
    void startMicCapture()
  }

  function handleOrbClick() {
    if (phase === 'idle') handleStart()
    else if (phase === 'listening') finishListeningAndSend()
    else if (phase === 'speaking') handleBargeIn()
  }

  function toggleMute() {
    muted = !muted
    if (mediaStream) {
      mediaStream.getAudioTracks().forEach((t) => {
        t.enabled = !muted
      })
    }
    if (muted) {
      hadSpeech = false
      silenceStartedAt = 0
      resetLevels()
    }
  }

  async function quickLogProduct(prod: ProductDTO) {
    try {
      await api.createLog({
        memberId: appState.activeMemberId,
        logDate: todayIso(),
        mealSlot: 'snack',
        productId: prod.id,
        title: prod.brand ? `${prod.brand} ${prod.name}` : prod.name,
        captureMethod: 'voice',
        servings: 1,
        grams: prod.servingWeightGrams,
        calories: prod.calories,
        proteinG: prod.proteinG,
        carbsG: prod.carbsG,
        fatG: prod.fatG,
        fiberG: prod.fiberG,
        addedSugarG: prod.addedSugarG,
        sodiumMg: prod.sodiumMg,
      })
      appState.pushToast(`Logged ${prod.name} to today's food log`, 'success')
      onlogged?.()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to log item', 'danger')
    }
  }

  function handleClose() {
    teardownAll()
    releaseAudio()
    onclose()
  }

  async function handleTextSend() {
    const val = textDraft.trim()
    if (!val || phase === 'thinking') return
    if (!appState.chatReady) {
      errorMsg = 'Text chat is not available yet. Check Settings › Family AI Providers.'
      return
    }
    // Inside the submit gesture: make sure the spoken reply can autoplay.
    unlockAudio()
    textDraft = ''
    stopAudioPlayback()
    if (phase === 'listening' || phase === 'transcribing' || phase === 'connecting') {
      // Keep voiceLoopActive so listening resumes after the reply.
      teardownMic()
    }
    await runVoiceTurn(val)
  }

  const orbScale = $derived(
    phase === 'listening'
      ? 1 + audioLevel * 0.35
      : phase === 'speaking'
        ? 1.1
        : phase === 'thinking' || phase === 'transcribing'
          ? 1.05
          : 1,
  )

  const orbRingClass = $derived(
    phase === 'listening'
      ? 'border-primary bg-primary/15 text-primary'
      : phase === 'speaking'
        ? 'border-success bg-success/15 text-success'
        : phase === 'thinking' || phase === 'transcribing' || phase === 'connecting'
          ? 'border-warning bg-warning/15 text-warning'
          : 'border-border bg-surface-raised text-muted',
  )

  const barToneClass = $derived(
    phase === 'listening' && !muted
      ? 'bg-primary'
      : phase === 'speaking'
        ? 'bg-success animate-pulse'
        : 'bg-border',
  )
</script>

{#snippet transcriptMessages()}
  {#each transcript as item (item.id)}
    <div class={`flex w-full min-w-0 flex-col gap-2 ${item.role === 'user' ? 'items-end' : 'items-start'}`}>
      <div
        class={`min-w-0 max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm break-words [overflow-wrap:anywhere] ${
          item.role === 'user'
            ? 'rounded-br-md bg-primary text-primary-fg'
            : item.role === 'system'
              ? 'w-full max-w-full border border-border bg-surface-raised text-xs text-muted'
              : 'rounded-bl-md border border-border bg-surface-raised text-fg'
        }`}
      >
        <p class="whitespace-pre-wrap leading-relaxed">{item.text}</p>
        <p class="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] opacity-70">
          <span>{item.time}</span>
          {#if phase === 'speaking' && item.id === lastAssistantId}
            <span class="inline-flex items-center gap-1 font-semibold text-success">
              <Volume2 class="h-3 w-3 shrink-0" /> Speaking
            </span>
          {/if}
        </p>
      </div>

      {#if item.loggedItems && item.loggedItems.length > 0}
        <div class="w-full min-w-0 max-w-[88%] space-y-1.5 rounded-xl border border-success/35 bg-success/10 p-3">
          <div class="flex items-center gap-1.5 text-xs font-semibold text-success">
            <CheckCircle2 class="h-4 w-4 shrink-0" /> Logged to Food Journal
          </div>
          {#each item.loggedItems as logged, idx (`${logged.id ?? logged.title}-${idx}`)}
            <div class="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs text-fg">
              <span class="min-w-0 font-medium break-words">{logged.title}</span>
              <span class="tabular-nums text-muted">{Math.round(logged.calories)} kcal · {logged.proteinG}g P</span>
            </div>
          {/each}
        </div>
      {/if}

      {#if item.productCards && item.productCards.length > 0}
        <div class="grid w-full min-w-0 grid-cols-1 gap-2">
          {#each item.productCards as card, idx (`${card.id}-${idx}`)}
            <ProductCard
              product={toProductCardData(card)}
              onlog={() => quickLogProduct(card)}
            />
          {/each}
        </div>
      {/if}
    </div>
  {/each}
{/snippet}

{#snippet pendingBubbles()}
  {#if voiceLoopActive && phase === 'listening'}
    <div class="flex w-full min-w-0 justify-end">
      <div class="inline-flex min-w-0 max-w-[88%] items-center gap-2 rounded-2xl rounded-br-md border border-dashed border-primary/50 bg-primary/10 px-3.5 py-2 text-sm text-primary">
        {#if muted}
          <MicOff class="h-4 w-4 shrink-0" />
          <span class="break-words">Microphone muted</span>
        {:else}
          <span class="relative flex h-2.5 w-2.5 shrink-0">
            <span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60"></span>
            <span class="relative inline-flex h-2.5 w-2.5 rounded-full bg-primary"></span>
          </span>
          <span class="break-words">Listening…</span>
        {/if}
      </div>
    </div>
  {:else if phase === 'transcribing'}
    <div class="flex w-full min-w-0 justify-end">
      <div class="inline-flex min-w-0 max-w-[88%] items-center gap-2 rounded-2xl rounded-br-md border border-dashed border-primary/50 bg-primary/10 px-3.5 py-2 text-sm text-primary">
        <Loader2 class="h-4 w-4 shrink-0 animate-spin" />
        <span class="break-words">Transcribing your words…</span>
      </div>
    </div>
  {/if}
  {#if phase === 'thinking'}
    <div class="flex w-full min-w-0 justify-start">
      <div class="inline-flex items-center gap-1.5 rounded-2xl rounded-bl-md border border-border bg-surface-raised px-3.5 py-3" aria-label="Assistant is thinking">
        <span class="h-1.5 w-1.5 animate-bounce rounded-full bg-muted [animation-delay:-0.3s]"></span>
        <span class="h-1.5 w-1.5 animate-bounce rounded-full bg-muted [animation-delay:-0.15s]"></span>
        <span class="h-1.5 w-1.5 animate-bounce rounded-full bg-muted"></span>
      </div>
    </div>
  {/if}
{/snippet}

{#snippet textFallbackForm(placeholder: string)}
  <form
    onsubmit={(e) => {
      e.preventDefault()
      void handleTextSend()
    }}
    class="flex w-full min-w-0 items-center gap-2"
  >
    <input
      type="text"
      bind:value={textDraft}
      {placeholder}
      aria-label="Type a message to your assistant"
      autocomplete="off"
      class="h-10 min-w-0 flex-1 rounded-lg border border-input bg-surface px-3 text-sm text-fg placeholder:text-muted focus:border-primary focus:outline-none"
    />
    <Button
      type="submit"
      size="md"
      variant="primary"
      disabled={!textDraft.trim() || phase === 'thinking'}
      class="h-10 shrink-0"
      aria-label="Send message"
    >
      <Send class="h-4 w-4" /><span class="hidden sm:inline">Send</span>
    </Button>
  </form>
{/snippet}

<Dialog
  {open}
  size="xl"
  padded={false}
  title="Hands-Free Voice Mode"
  description={voiceReady
    ? mode === 'realtime'
      ? 'Native speech-to-speech voice assistant'
      : 'Guided voice conversation with your family AI'
    : 'Configure and verify a family voice provider to start'}
  onclose={handleClose}
  bodyClass="flex flex-col"
>
  {#snippet headerExtra()}
    {#if voiceReady && !loadingProviders}
      <Tabs value={mode} items={modeTabs} onchange={switchMode} class="max-w-full" />
    {/if}
  {/snippet}

  {#if loadingProviders}
    <div class="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <Loader2 class="h-7 w-7 animate-spin text-primary" />
      <p class="text-sm font-medium text-fg">Checking family voice capabilities...</p>
      <Button variant="ghost" size="sm" onclick={handleClose}>Cancel</Button>
    </div>
  {:else if !voiceReady}
    <div class="min-w-0 space-y-4 p-4 sm:p-6">
      <div class="min-w-0 space-y-3 rounded-2xl border border-border bg-surface-raised p-5">
        <div class="flex min-w-0 items-start gap-3">
          <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-warning/15 text-warning">
            {#if providerLoadError}
              <AlertCircle class="h-5 w-5" />
            {:else}
              <AudioWaveform class="h-5 w-5" />
            {/if}
          </div>
          <div class="min-w-0 flex-1 space-y-1.5">
            <h3 class="text-sm font-semibold text-fg break-words">
              {!appState.user
                ? 'Sign in to use Voice Mode'
                : providerLoadError
                  ? 'Could not load voice settings'
                  : 'Voice Mode is not enabled yet'}
            </h3>
            <p class="text-xs leading-relaxed text-muted break-words">
              {#if !appState.user}
                Sign in with your household account to start hands-free voice conversations.
              {:else if providerLoadError}
                {providerLoadError}
              {:else}
                Voice Mode becomes available once your family enables and tests either a Realtime Voice provider or a Speech-to-Text + Text-to-Speech + Chat pipeline in Settings › Family AI Providers.
              {/if}
            </p>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2 pt-1">
          {#if !appState.user}
            <a
              href="/login"
              onclick={handleClose}
              class="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-fg transition hover:brightness-110"
            >
              Sign In
            </a>
          {:else if appState.isHouseholdAdmin}
            <a
              href="/settings/providers"
              onclick={handleClose}
              class="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-fg transition hover:brightness-110"
            >
              <Settings2 class="h-3.5 w-3.5" /> Open Family AI Settings
            </a>
          {/if}
          <Button variant="secondary" size="sm" onclick={handleClose}>
            Close
          </Button>
        </div>
      </div>

      {#if appState.chatReady}
        <div class="min-w-0 space-y-3 rounded-2xl border border-border bg-surface-raised p-4">
          <div class="space-y-1">
            <p class="text-xs font-semibold text-fg">Text chat is ready</p>
            <p class="text-xs text-muted break-words">
              While voice providers are offline, you can still send a quick message to your family assistant.
            </p>
          </div>

          {#if transcript.length > 0 || phase === 'thinking'}
            <div bind:this={transcriptEl} class="max-h-64 min-w-0 space-y-3 overflow-y-auto overflow-x-hidden rounded-xl border border-border bg-bg/50 p-3">
              {@render transcriptMessages()}
              {@render pendingBubbles()}
            </div>
          {/if}

          {#if errorMsg}
            <div role="alert" class="rounded-lg border border-danger/30 bg-danger/10 px-2.5 py-2 text-xs text-danger break-words">
              {errorMsg}
            </div>
          {/if}

          {@render textFallbackForm('Ask a nutrition question or log a meal...')}
        </div>
      {/if}
    </div>
  {:else}
    <!-- Main split: voice stage (left) + live conversation (right) -->
    <div class="grid min-h-0 w-full min-w-0 flex-1 grid-cols-1 md:h-[min(72dvh,660px)] md:grid-cols-2">
      <!-- Voice stage & controls -->
      <section
        class="flex min-h-0 min-w-0 flex-col overflow-hidden border-b border-border bg-bg/50 md:border-b-0 md:border-r"
        aria-label="Voice controls"
      >
        <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden p-4 sm:p-5">
          <div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <Badge tone={phase === 'listening' ? 'primary' : phase === 'speaking' ? 'success' : 'neutral'}>
              <Radio class="h-3 w-3" />
              {phaseLabel}
            </Badge>
            <Switch bind:checked={vadAutoStop} label="Auto-send on pause" ariaLabel="Automatically send when you pause speaking" />
          </div>

          <!-- Orb + mic level visualizer -->
          <div class="flex min-w-0 flex-col items-center gap-3">
            <div class="relative flex h-36 w-36 shrink-0 items-center justify-center sm:h-40 sm:w-40">
              <div
                class={`absolute inset-1 rounded-full border-2 transition-transform duration-150 ${orbRingClass} ${
                  phase === 'speaking' ? 'animate-pulse' : ''
                }`}
                style={`transform: scale(${orbScale.toFixed(3)})`}
              ></div>
              <div
                class={`absolute inset-5 rounded-full border transition-transform duration-150 ${orbRingClass}`}
                style={`transform: scale(${(1 + audioLevel * 0.2).toFixed(3)})`}
              ></div>
              <button
                type="button"
                onclick={handleOrbClick}
                disabled={phase === 'connecting' || phase === 'transcribing' || phase === 'thinking' || (phase === 'idle' && !currentProvider)}
                aria-label={phase === 'idle'
                  ? 'Start voice session'
                  : phase === 'listening'
                    ? 'Send what I said'
                    : phase === 'speaking'
                      ? 'Interrupt and speak'
                      : 'Working'}
                class={`relative z-10 flex h-24 w-24 cursor-pointer flex-col items-center justify-center rounded-full border-2 shadow-lg transition active:scale-95 disabled:cursor-wait sm:h-28 sm:w-28 ${
                  phase === 'listening'
                    ? muted
                      ? 'border-border bg-surface-raised text-muted'
                      : 'border-primary bg-primary text-primary-fg'
                    : phase === 'speaking'
                      ? 'border-success bg-success text-primary-fg'
                      : 'border-primary/50 bg-surface text-fg hover:bg-hover'
                }`}
              >
                {#if phase === 'thinking' || phase === 'transcribing' || phase === 'connecting'}
                  <Loader2 class="h-7 w-7 animate-spin sm:h-8 sm:w-8" />
                {:else if phase === 'speaking'}
                  <Volume2 class="h-7 w-7 sm:h-8 sm:w-8" />
                {:else if muted}
                  <MicOff class="h-7 w-7 sm:h-8 sm:w-8" />
                {:else}
                  <Mic class="h-7 w-7 sm:h-8 sm:w-8" />
                {/if}
                <span class="mt-1 text-[11px] font-semibold">
                  {phase === 'idle'
                    ? 'Start'
                    : phase === 'listening'
                      ? 'Send'
                      : phase === 'speaking'
                        ? 'Interrupt'
                        : 'Working'}
                </span>
              </button>
            </div>

            <div class="flex h-10 w-full max-w-[16rem] items-center justify-center gap-[3px]" aria-hidden="true">
              {#each levelBars as bar, i (i)}
                <span
                  class={`w-1 shrink-0 rounded-full transition-[height] duration-75 ${barToneClass}`}
                  style={`height: ${Math.round(12 + (phase === 'speaking' ? 30 + 25 * Math.abs(Math.sin(i * 0.9)) : bar * 88))}%`}
                ></span>
              {/each}
            </div>

            <p class="w-full text-center text-xs leading-relaxed text-muted break-words" aria-live="polite">
              {phaseHint}
            </p>
          </div>

          {#if statusNote}
            <p class="w-full rounded-lg border border-border bg-surface px-3 py-2 text-center text-[11px] leading-relaxed text-muted break-words">
              {statusNote}
            </p>
          {/if}
          {#if errorMsg}
            <div role="alert" class="flex w-full min-w-0 items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs leading-relaxed text-danger">
              <AlertCircle class="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span class="min-w-0 flex-1 break-words">{errorMsg}</span>
            </div>
          {/if}

          <!-- Session controls -->
          {#if !sessionActive}
            <Button variant="primary" size="lg" class="w-full" onclick={handleStart} disabled={!currentProvider}>
              <Mic class="h-4 w-4" /> {transcript.length > 0 || errorMsg ? 'Start Again' : 'Start Voice Session'}
            </Button>
          {:else}
            <div class="grid w-full grid-cols-3 gap-2">
              <Button
                variant={muted ? 'danger' : 'secondary'}
                size="md"
                class="w-full min-w-0 px-2"
                onclick={toggleMute}
                aria-pressed={muted}
                aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
              >
                {#if muted}<MicOff class="h-4 w-4 shrink-0" /><span class="truncate">Unmute</span>{:else}<Mic class="h-4 w-4 shrink-0" /><span class="truncate">Mute</span>{/if}
              </Button>
              <Button variant="outline" size="md" class="w-full min-w-0 px-2" onclick={handleRestart} aria-label="Restart voice session">
                <RotateCcw class="h-4 w-4 shrink-0" /><span class="truncate">Restart</span>
              </Button>
              <Button variant="outline" size="md" class="w-full min-w-0 px-2" onclick={handleStop} aria-label="Stop voice session">
                <Square class="h-4 w-4 shrink-0" /><span class="truncate">Stop</span>
              </Button>
            </div>
          {/if}

          <!-- Session settings -->
          <div class="w-full min-w-0 space-y-2.5 border-t border-border pt-3 text-xs">
            <div class="block min-w-0 space-y-1">
              <span class="block font-semibold text-fg">Assistant</span>
              <Select ariaLabel="Assistant" bind:value={selectedAgentId} items={agentOptions} class="h-9 w-full text-xs" />
            </div>
            {#if providerOptions.length > 0}
              <div class="block min-w-0 space-y-1">
                <span class="block font-semibold text-fg">Voice provider</span>
                <Select
                  ariaLabel="Voice provider"
                  bind:value={providerId}
                  items={providerOptions}
                  disabled={phase === 'connecting'}
                  class="h-9 w-full text-xs"
                />
              </div>
            {/if}
            {#if voiceOptions.length > 0}
              <div class="block min-w-0 space-y-1">
                <span class="block font-semibold text-fg">Voice preset</span>
                <Select ariaLabel="Voice preset" bind:value={voiceName} items={voiceOptions} class="h-9 w-full text-xs" />
              </div>
            {/if}
            <Switch
              bind:checked={speakReplies}
              label="Speak replies aloud"
              ariaLabel="Speak assistant replies aloud"
              onchange={(checked) => {
                if (!checked && phase === 'speaking') {
                  stopAudioPlayback()
                  afterReplyFinished()
                }
              }}
            />
          </div>
        </div>
      </section>

      <!-- Live conversation -->
      <section class="flex min-h-0 min-w-0 flex-col overflow-hidden" aria-label="Conversation">
        <div
          bind:this={transcriptEl}
          class="min-h-[14rem] max-h-[50dvh] min-w-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden p-4 md:max-h-none"
          aria-live="polite"
        >
          {#if transcript.length === 0 && phase !== 'listening' && phase !== 'transcribing' && phase !== 'thinking'}
            <div class="flex h-full min-h-[12rem] w-full min-w-0 flex-col items-center justify-center px-2 py-6 text-center">
              <Sparkles class="mb-2 h-8 w-8 shrink-0 text-primary" />
              <p class="w-full text-sm font-semibold text-fg break-words">Talk hands-free while cooking or shopping</p>
              <p class="mt-1 w-full max-w-sm text-xs leading-relaxed text-muted break-words">
                Try saying: “Log two eggs and iced coffee with creamer” or “Find high-protein Costco swaps under 200 calories.”
              </p>
            </div>
          {:else}
            {@render transcriptMessages()}
            {@render pendingBubbles()}
          {/if}
        </div>

        {#if appState.chatReady}
          <div class="shrink-0 border-t border-border bg-surface-raised p-3">
            {@render textFallbackForm('Or type a message...')}
          </div>
        {/if}
      </section>
    </div>
  {/if}
</Dialog>
