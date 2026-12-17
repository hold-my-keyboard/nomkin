/**
 * Browser-only Realtime Voice WebSocket client supporting OpenAI & xAI Grok Realtime APIs.
 * Streams 24 kHz mono PCM16 mic audio via `input_audio_buffer.append` and schedules
 * gapless PCM16 playback from `response.audio.delta` / `response.output_audio.delta`.
 */

export type RealtimePhase = 'connecting' | 'listening' | 'thinking' | 'speaking' | 'idle'

export interface RealtimeVoiceConnectOptions {
  wsUrl: string
  secret: string
  voice?: string
  instructions?: string
  muted?: boolean
  speakerEnabled?: boolean
  onPhase?: (phase: RealtimePhase) => void
  onLevel?: (level: number) => void
  onUserTranscript?: (text: string) => void
  onAssistantDelta?: (delta: string) => void
  onAssistantDone?: (text: string) => void
  onError?: (message: string) => void
  onClose?: () => void
}

const TARGET_SAMPLE_RATE = 24_000

function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function base64ToInt16(b64: string): Int16Array {
  const binary = atob(b64)
  const len = binary.length - (binary.length % 2)
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Int16Array(bytes.buffer)
}

function resampleFloat32(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) return input
  const ratio = fromRate / toRate
  const outLen = Math.max(1, Math.floor(input.length / ratio))
  const out = new Float32Array(outLen)
  for (let i = 0; i < outLen; i++) {
    const srcIdx = i * ratio
    const lo = Math.floor(srcIdx)
    const hi = Math.min(input.length - 1, lo + 1)
    const frac = srcIdx - lo
    out[i] = input[lo]! * (1 - frac) + input[hi]! * frac
  }
  return out
}

function float32ToPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length)
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!))
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff
  }
  return out
}

const WORKLET_CODE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0]?.[0];
    if (input && input.length > 0) {
      this.port.postMessage(new Float32Array(input));
    }
    return true;
  }
}
registerProcessor('nomkin-pcm-capture', PcmCaptureProcessor);
`

export class RealtimeVoiceClient {
  private ws: WebSocket | null = null
  private captureCtx: AudioContext | null = null
  private playbackCtx: AudioContext | null = null
  private mediaStream: MediaStream | null = null
  private sourceNode: MediaStreamAudioSourceNode | null = null
  private workletNode: AudioWorkletNode | null = null
  private scriptNode: ScriptProcessorNode | null = null
  private workletBlobUrl: string | null = null
  private activePlaybackNodes = new Set<AudioBufferSourceNode>()
  private nextPlayTime = 0
  private muted = false
  private speakerEnabled = true
  private closed = false
  private opts: RealtimeVoiceConnectOptions

  constructor(opts: RealtimeVoiceConnectOptions) {
    this.opts = opts
    this.muted = Boolean(opts.muted)
    this.speakerEnabled = opts.speakerEnabled !== false
  }

  async start(): Promise<void> {
    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Realtime audio capture requires a browser context with microphone access.')
    }
    this.opts.onPhase?.('connecting')

    this.playbackCtx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE })
    if (this.playbackCtx.state === 'suspended') {
      await this.playbackCtx.resume().catch(() => {})
    }

    const ws = new WebSocket(this.opts.wsUrl, ['realtime', `openai-insecure-api-key.${this.opts.secret}`])
    this.ws = ws

    await new Promise<void>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          reject(new Error('Realtime voice handshake timed out'))
        }
      }, 12_000)

      ws.onopen = async () => {
        if (this.closed || this.ws !== ws) {
          clearTimeout(timer)
          return
        }
        try {
          ws.send(
            JSON.stringify({
              type: 'session.update',
              session: {
                modalities: ['audio', 'text'],
                input_audio_format: 'pcm16',
                output_audio_format: 'pcm16',
                input_audio_transcription: { model: 'whisper-1' },
                turn_detection: {
                  type: 'server_vad',
                  threshold: 0.5,
                  prefix_padding_ms: 250,
                  silence_duration_ms: 600,
                },
                ...(this.opts.voice ? { voice: this.opts.voice } : {}),
                ...(this.opts.instructions ? { instructions: this.opts.instructions } : {}),
              },
            }),
          )
          await this.startMicCapture()
          clearTimeout(timer)
          if (!settled) {
            settled = true
            this.opts.onPhase?.('listening')
            resolve()
          }
        } catch (err) {
          clearTimeout(timer)
          if (!settled) {
            settled = true
            reject(err)
          }
        }
      }

      ws.onerror = () => {
        clearTimeout(timer)
        const msg = 'Realtime audio connection failed'
        if (!settled) {
          settled = true
          reject(new Error(msg))
        } else if (!this.closed) {
          this.opts.onError?.(msg)
        }
      }

      ws.onclose = () => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          reject(new Error('Realtime socket closed during setup'))
          return
        }
        if (!this.closed) {
          this.cleanupMedia()
          this.opts.onPhase?.('idle')
          this.opts.onClose?.()
        }
      }

      ws.onmessage = (ev) => {
        if (this.closed || this.ws !== ws) return
        this.handleServerMessage(ev.data)
      }
    })
  }

  setMuted(muted: boolean): void {
    this.muted = muted
  }

  setSpeakerEnabled(enabled: boolean): void {
    this.speakerEnabled = enabled
    if (!enabled) this.stopPlayback()
  }

  sendTextMessage(text: string): void {
    const clean = text.trim()
    if (!clean || !this.ws || this.ws.readyState !== WebSocket.OPEN) return
    this.stopPlayback()
    this.ws.send(
      JSON.stringify({
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: clean }],
        },
      }),
    )
    this.ws.send(JSON.stringify({ type: 'response.create' }))
    this.opts.onPhase?.('thinking')
  }

  interrupt(): void {
    this.stopPlayback()
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'response.cancel' }))
    }
    this.opts.onPhase?.('listening')
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.stopPlayback()
    this.cleanupMedia()
    if (this.ws) {
      this.ws.onopen = null
      this.ws.onmessage = null
      this.ws.onerror = null
      this.ws.onclose = null
      try {
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
    if (this.playbackCtx) {
      void this.playbackCtx.close().catch(() => {})
      this.playbackCtx = null
    }
  }

  private async startMicCapture(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: TARGET_SAMPLE_RATE,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
    if (this.closed) {
      for (const t of stream.getTracks()) t.stop()
      return
    }
    this.mediaStream = stream
    const ctx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE })
    this.captureCtx = ctx
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {})
    }
    const source = ctx.createMediaStreamSource(stream)
    this.sourceNode = source

    const handleSamples = (raw: Float32Array) => {
      if (this.closed) return
      let sumSq = 0
      for (let i = 0; i < raw.length; i++) sumSq += raw[i]! * raw[i]!
      const rms = Math.min(1, Math.sqrt(sumSq / Math.max(1, raw.length)) * 4.5)
      this.opts.onLevel?.(this.muted ? 0 : rms)

      if (this.muted || !this.ws || this.ws.readyState !== WebSocket.OPEN) return
      const resampled = resampleFloat32(raw, ctx.sampleRate, TARGET_SAMPLE_RATE)
      const pcm = float32ToPcm16(resampled)
      this.ws.send(
        JSON.stringify({
          type: 'input_audio_buffer.append',
          audio: int16ToBase64(pcm),
        }),
      )
    }

    if (ctx.audioWorklet) {
      try {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' })
        const url = URL.createObjectURL(blob)
        this.workletBlobUrl = url
        await ctx.audioWorklet.addModule(url)
        if (this.closed) return
        const node = new AudioWorkletNode(ctx, 'nomkin-pcm-capture')
        node.port.onmessage = (e) => {
          if (e.data instanceof Float32Array) handleSamples(e.data)
        }
        source.connect(node)
        const silentGain = ctx.createGain()
        silentGain.gain.value = 0
        node.connect(silentGain)
        silentGain.connect(ctx.destination)
        this.workletNode = node
        return
      } catch {
        // Fallback to ScriptProcessorNode below
      }
    }

    const script = ctx.createScriptProcessor(2048, 1, 1)
    script.onaudioprocess = (ev) => {
      handleSamples(ev.inputBuffer.getChannelData(0))
    }
    source.connect(script)
    const silentGain = ctx.createGain()
    silentGain.gain.value = 0
    script.connect(silentGain)
    silentGain.connect(ctx.destination)
    this.scriptNode = script
  }

  private handleServerMessage(rawData: unknown): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(String(rawData)) as Record<string, unknown>
    } catch {
      return
    }
    const type = typeof msg.type === 'string' ? msg.type : ''

    if (type === 'input_audio_buffer.speech_started') {
      // Barge-in: stop AI speech immediately when user starts speaking
      this.stopPlayback()
      this.opts.onPhase?.('listening')
    } else if (type === 'input_audio_buffer.speech_stopped') {
      this.opts.onPhase?.('thinking')
    } else if (type === 'conversation.item.input_audio_transcription.completed') {
      const t = typeof msg.transcript === 'string' ? msg.transcript.trim() : ''
      if (t) this.opts.onUserTranscript?.(t)
    } else if (type === 'response.audio.delta' || type === 'response.output_audio.delta') {
      const delta = typeof msg.delta === 'string' ? msg.delta : ''
      if (delta) {
        this.opts.onPhase?.('speaking')
        if (this.speakerEnabled) this.enqueuePcmChunk(delta)
      }
    } else if (
      type === 'response.audio_transcript.delta' ||
      type === 'response.output_audio_transcript.delta'
    ) {
      const delta = typeof msg.delta === 'string' ? msg.delta : ''
      if (delta) this.opts.onAssistantDelta?.(delta)
    } else if (
      type === 'response.audio_transcript.done' ||
      type === 'response.output_audio_transcript.done'
    ) {
      const t = typeof msg.transcript === 'string' ? msg.transcript.trim() : ''
      if (t) this.opts.onAssistantDone?.(t)
    } else if (type === 'response.done') {
      if (this.activePlaybackNodes.size === 0) {
        this.opts.onPhase?.('listening')
      }
    } else if (type === 'error') {
      const errObj = (msg.error && typeof msg.error === 'object' ? msg.error : {}) as {
        message?: string
      }
      this.opts.onError?.(errObj.message || 'Realtime voice error')
    }
  }

  private enqueuePcmChunk(base64Pcm: string): void {
    const ctx = this.playbackCtx
    if (!ctx || this.closed) return
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {})
    }
    const pcm16 = base64ToInt16(base64Pcm)
    if (pcm16.length === 0) return

    const float32 = new Float32Array(pcm16.length)
    for (let i = 0; i < pcm16.length; i++) {
      float32[i] = pcm16[i]! / 32768
    }

    const buffer = ctx.createBuffer(1, float32.length, TARGET_SAMPLE_RATE)
    buffer.copyToChannel(float32, 0)
    const src = ctx.createBufferSource()
    src.buffer = buffer
    src.connect(ctx.destination)

    const startAt = Math.max(ctx.currentTime, this.nextPlayTime)
    this.nextPlayTime = startAt + buffer.duration
    this.activePlaybackNodes.add(src)
    src.onended = () => {
      this.activePlaybackNodes.delete(src)
      if (!this.closed && this.activePlaybackNodes.size === 0) {
        this.opts.onPhase?.('listening')
      }
    }
    src.start(startAt)
  }

  private stopPlayback(): void {
    for (const node of this.activePlaybackNodes) {
      node.onended = null
      try {
        node.stop()
      } catch {
        // ignore
      }
    }
    this.activePlaybackNodes.clear()
    if (this.playbackCtx) {
      this.nextPlayTime = this.playbackCtx.currentTime
    } else {
      this.nextPlayTime = 0
    }
  }

  private cleanupMedia(): void {
    try {
      this.workletNode?.disconnect()
      this.scriptNode?.disconnect()
      this.sourceNode?.disconnect()
    } catch {
      // ignore
    }
    this.workletNode = null
    this.scriptNode = null
    this.sourceNode = null
    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl)
      this.workletBlobUrl = null
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) track.stop()
      this.mediaStream = null
    }
    if (this.captureCtx) {
      void this.captureCtx.close().catch(() => {})
      this.captureCtx = null
    }
  }
}
