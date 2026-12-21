<script lang="ts">
  import { onDestroy } from 'svelte'
  import { Loader2, Mic, Square } from '@lucide/svelte'

  interface Props {
    value?: string
    placeholder?: string
    multiline?: boolean
    rows?: number
    transcribeEndpoint?: string
    disabled?: boolean
    sttReady?: boolean
    disabledReason?: string
    id?: string
    ariaLabel?: string
    class?: string
    onsubmit?: (value: string) => void
  }

  let {
    value = $bindable(''),
    placeholder = 'Type or dictate...',
    multiline = false,
    rows = 2,
    transcribeEndpoint = '/api/ai/transcribe',
    disabled = false,
    sttReady = false,
    disabledReason = 'Speech-to-text requires an enabled, configured, and verified STT provider',
    id,
    ariaLabel,
    class: className = '',
    onsubmit,
  }: Props = $props()

  let recording = $state(false)
  let transcribing = $state(false)
  let sttError = $state<string | null>(null)
  let mediaRecorder: MediaRecorder | null = null
  let activeStream: MediaStream | null = null
  let activeSpeechRec: { stop?: () => void } | null = null
  let chunks: Blob[] = []

  onDestroy(() => {
    try {
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        mediaRecorder.stop()
      }
    } catch {
      // ignore
    }
    if (activeStream) {
      for (const track of activeStream.getTracks()) track.stop()
      activeStream = null
    }
    try {
      activeSpeechRec?.stop?.()
    } catch {
      // ignore
    }
    activeSpeechRec = null
  })

  const micDisabled = $derived(disabled || transcribing || !sttReady)
  const micTitle = $derived(
    !sttReady
      ? disabledReason
      : recording
        ? 'Stop recording'
        : 'Dictate via configured Speech-to-Text AI',
  )

  function startBrowserSpeechFallback(): boolean {
    if (!sttReady || disabled) return false
    const SR = (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown }).SpeechRecognition
      ?? (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition
    if (!SR) return false
    const rec = new SR() as {
      lang: string
      interimResults: boolean
      onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
      onerror: ((ev: { error: string }) => void) | null
      onend: (() => void) | null
      start: () => void
      stop?: () => void
    }
    activeSpeechRec = rec
    rec.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US'
    rec.interimResults = false
    recording = true
    sttError = null
    rec.onresult = (ev) => {
      const transcript = ev.results[0]?.[0]?.transcript?.trim()
      if (transcript) value = value ? `${value} ${transcript}` : transcript
    }
    rec.onerror = (ev) => {
      sttError = `Speech error: ${ev.error}`
      recording = false
    }
    rec.onend = () => {
      recording = false
    }
    rec.start()
    return true
  }

  async function toggleDictation() {
    if (disabled || !sttReady) return
    sttError = null
    if (recording && mediaRecorder) {
      mediaRecorder.stop()
      recording = false
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      if (!startBrowserSpeechFallback()) {
        sttError = 'Microphone access is unavailable in this browser context.'
      }
      return
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      activeStream = stream
      chunks = []
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm'
      const recorder = new MediaRecorder(stream, { mimeType })
      mediaRecorder = recorder
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data)
      }
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop())
        if (activeStream === stream) activeStream = null
        const blob = new Blob(chunks, { type: mimeType })
        if (blob.size < 100) return
        transcribing = true
        try {
          const form = new FormData()
          form.append('audio', blob, 'dictation.webm')
          const res = await fetch(transcribeEndpoint, { method: 'POST', body: form })
          if (!res.ok) {
            const errJson = (await res.json().catch(() => ({}))) as { error?: string; fallbackBrowser?: boolean }
            if (errJson.fallbackBrowser && startBrowserSpeechFallback()) return
            throw new Error(errJson.error ?? `Transcription HTTP ${res.status}`)
          }
          const data = (await res.json()) as { text?: string }
          if (data.text) value = value ? `${value} ${data.text}` : data.text
        } catch (err) {
          sttError = err instanceof Error ? err.message : 'Transcription failed'
        } finally {
          transcribing = false
        }
      }
      recorder.start()
      recording = true
    } catch {
      if (!startBrowserSpeechFallback()) {
        sttError = 'Could not access microphone.'
      }
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && onsubmit && value.trim()) {
      e.preventDefault()
      onsubmit(value)
    }
  }
</script>

<div class={`w-full ${className}`}>
  <div class="relative flex items-end gap-1.5 rounded-xl border border-input bg-surface-raised px-3 py-2 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
    {#if multiline}
      <textarea
        {id}
        bind:value
        {placeholder}
        {rows}
        {disabled}
        aria-label={ariaLabel}
        onkeydown={handleKeydown}
        class="w-full resize-none bg-transparent text-sm text-fg placeholder:text-muted focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
      ></textarea>
    {:else}
      <input
        {id}
        type="text"
        bind:value
        {placeholder}
        {disabled}
        aria-label={ariaLabel}
        onkeydown={handleKeydown}
        class="w-full bg-transparent text-sm text-fg placeholder:text-muted focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
      />
    {/if}

    <button
      type="button"
      onclick={toggleDictation}
      disabled={micDisabled}
      aria-disabled={micDisabled}
      aria-label={micTitle}
      title={micTitle}
      class={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50 ${
        recording
          ? 'animate-pulse border-danger bg-danger text-white'
          : 'border-border bg-surface text-muted hover:bg-hover hover:text-fg'
      } ${micDisabled ? '' : 'cursor-pointer'}`}
    >
      {#if transcribing}
        <Loader2 class="h-4 w-4 animate-spin" />
      {:else if recording}
        <Square class="h-3.5 w-3.5" />
      {:else}
        <Mic class="h-4 w-4" />
      {/if}
    </button>
  </div>
  {#if sttError}
    <p class="mt-1 text-[11px] text-danger">{sttError}</p>
  {/if}
</div>
