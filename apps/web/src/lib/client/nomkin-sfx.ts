/**
 * Lightweight opt-in Web Audio 8-bit chiptune SFX synthesizer for Nomkin celebrations,
 * PRs, companion petting, and quest completions. Muted by default!
 */

const SFX_STORAGE_KEY = 'nomkin:sfx-enabled:v1'

export type NomkinSfxKind = 'tap' | 'complete' | 'levelup' | 'pr' | 'pet' | 'error'

let cachedCtx: AudioContext | null = null

export function isSfxEnabled(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(SFX_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function setSfxEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(SFX_STORAGE_KEY, enabled ? '1' : '0')
  } catch {
    // ignore storage failures
  }
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  try {
    if (!cachedCtx || cachedCtx.state === 'closed') {
      cachedCtx = new Ctor()
    }
    if (cachedCtx.state === 'suspended') {
      void cachedCtx.resume().catch(() => {})
    }
    return cachedCtx
  } catch {
    return null
  }
}

interface ToneStep {
  freq: number
  startOffsetSec: number
  durationSec: number
  type?: OscillatorType
  gain?: number
}

const SOUND_PATTERNS: Record<NomkinSfxKind, readonly ToneStep[]> = {
  tap: [{ freq: 523.25, startOffsetSec: 0, durationSec: 0.045, type: 'triangle', gain: 0.05 }],
  pet: [
    { freq: 523.25, startOffsetSec: 0, durationSec: 0.07, type: 'triangle', gain: 0.06 },
    { freq: 659.25, startOffsetSec: 0.07, durationSec: 0.08, type: 'triangle', gain: 0.07 },
    { freq: 783.99, startOffsetSec: 0.14, durationSec: 0.11, type: 'sine', gain: 0.07 },
  ],
  complete: [
    { freq: 523.25, startOffsetSec: 0, durationSec: 0.075, type: 'square', gain: 0.04 },
    { freq: 659.25, startOffsetSec: 0.075, durationSec: 0.075, type: 'square', gain: 0.04 },
    { freq: 783.99, startOffsetSec: 0.15, durationSec: 0.14, type: 'triangle', gain: 0.07 },
  ],
  pr: [
    { freq: 440, startOffsetSec: 0, durationSec: 0.07, type: 'square', gain: 0.045 },
    { freq: 554.37, startOffsetSec: 0.07, durationSec: 0.07, type: 'square', gain: 0.045 },
    { freq: 659.25, startOffsetSec: 0.14, durationSec: 0.07, type: 'square', gain: 0.045 },
    { freq: 880, startOffsetSec: 0.21, durationSec: 0.18, type: 'triangle', gain: 0.08 },
  ],
  levelup: [
    { freq: 523.25, startOffsetSec: 0, durationSec: 0.07, type: 'square', gain: 0.045 },
    { freq: 659.25, startOffsetSec: 0.07, durationSec: 0.07, type: 'square', gain: 0.045 },
    { freq: 783.99, startOffsetSec: 0.14, durationSec: 0.07, type: 'square', gain: 0.045 },
    { freq: 1046.5, startOffsetSec: 0.21, durationSec: 0.22, type: 'triangle', gain: 0.08 },
  ],
  error: [
    { freq: 293.66, startOffsetSec: 0, durationSec: 0.09, type: 'sawtooth', gain: 0.04 },
    { freq: 220, startOffsetSec: 0.09, durationSec: 0.14, type: 'sawtooth', gain: 0.04 },
  ],
}

export function playSfx(kind: NomkinSfxKind, force = false): void {
  if (!force && !isSfxEnabled()) return
  const ctx = getAudioContext()
  if (!ctx) return
  try {
    const base = ctx.currentTime + 0.005
    for (const step of SOUND_PATTERNS[kind]) {
      const osc = ctx.createOscillator()
      const gainNode = ctx.createGain()
      osc.type = step.type ?? 'triangle'
      osc.frequency.setValueAtTime(step.freq, base + step.startOffsetSec)
      const peak = step.gain ?? 0.05
      gainNode.gain.setValueAtTime(0.0001, base + step.startOffsetSec)
      gainNode.gain.exponentialRampToValueAtTime(peak, base + step.startOffsetSec + 0.012)
      gainNode.gain.exponentialRampToValueAtTime(0.0001, base + step.startOffsetSec + step.durationSec)
      osc.connect(gainNode)
      gainNode.connect(ctx.destination)
      osc.start(base + step.startOffsetSec)
      osc.stop(base + step.startOffsetSec + step.durationSec + 0.02)
    }
  } catch {
    // ignore Web Audio blocks or autoplay restrictions
  }
}
