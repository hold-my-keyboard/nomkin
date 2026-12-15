<script lang="ts">
  import { onDestroy } from 'svelte'
  import {
    BellRing,
    Check,
    ChefHat,
    Pause,
    Play,
    RotateCcw,
    Timer,
    Trash2,
  } from '@lucide/svelte'
  import { Button, Card } from '@meal-plan/ui'
  import {
    extractStepTimers,
    formatScaledIngredientAmount,
    formatTimerClock,
    type HydratedRecipeDTO,
  } from '$lib/client/cookbooks-api'

  interface Props {
    recipe: HydratedRecipeDTO
    scaleFactor?: number
    onLaunchCookMode: () => void
  }

  let { recipe, scaleFactor = 1, onLaunchCookMode }: Props = $props()

  interface InlineTimer {
    id: string
    label: string
    totalSeconds: number
    remainingSeconds: number
    endsAtMs: number | null
    running: boolean
    done: boolean
  }

  let completedSteps = $state<Record<number, boolean>>({})
  let activeTimers = $state<InlineTimer[]>([])
  let audioCtx: AudioContext | null = null
  let intervalId: ReturnType<typeof setInterval> | null = null

  function unlockAudio() {
    if (typeof window === 'undefined') return
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctx) return
      if (!audioCtx) audioCtx = new Ctx()
      if (audioCtx.state === 'suspended') void audioCtx.resume()
    } catch {
      // ignore unavailable WebAudio
    }
  }

  function playChime() {
    try {
      if (typeof navigator !== 'undefined') navigator.vibrate?.([180, 90, 180])
    } catch {
      // ignore
    }
    if (!audioCtx) return
    try {
      const now = audioCtx.currentTime
      const notes = [659.25, 880, 1046.5]
      notes.forEach((freq, i) => {
        if (!audioCtx) return
        const osc = audioCtx.createOscillator()
        const gain = audioCtx.createGain()
        osc.type = 'sine'
        osc.frequency.setValueAtTime(freq, now + i * 0.14)
        gain.gain.setValueAtTime(0.14, now + i * 0.14)
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.14 + 0.35)
        osc.connect(gain)
        gain.connect(audioCtx.destination)
        osc.start(now + i * 0.14)
        osc.stop(now + i * 0.14 + 0.36)
      })
    } catch {
      // ignore WebAudio errors
    }
  }

  function syncTimers() {
    const now = Date.now()
    let anyFinished = false
    let anyRunning = false
    activeTimers = activeTimers.map((t) => {
      if (!t.running || !t.endsAtMs) return t
      const rem = Math.max(0, (t.endsAtMs - now) / 1000)
      if (rem <= 0) {
        anyFinished = true
        return { ...t, remainingSeconds: 0, endsAtMs: null, running: false, done: true }
      }
      anyRunning = true
      return { ...t, remainingSeconds: rem }
    })
    if (anyFinished) playChime()
    if (!anyRunning && intervalId) {
      clearInterval(intervalId)
      intervalId = null
    }
  }

  function ensureTicker() {
    if (intervalId) return
    intervalId = setInterval(syncTimers, 250)
  }

  function startDetectedTimer(label: string, seconds: number) {
    unlockAudio()
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    activeTimers = [
      ...activeTimers,
      {
        id,
        label,
        totalSeconds: seconds,
        remainingSeconds: seconds,
        endsAtMs: Date.now() + seconds * 1000,
        running: true,
        done: false,
      },
    ]
    ensureTicker()
  }

  function toggleTimer(id: string) {
    unlockAudio()
    const now = Date.now()
    activeTimers = activeTimers.map((t) => {
      if (t.id !== id) return t
      if (t.running) {
        const rem = t.endsAtMs ? Math.max(0, (t.endsAtMs - now) / 1000) : t.remainingSeconds
        return { ...t, running: false, endsAtMs: null, remainingSeconds: rem }
      }
      const nextRem = t.done || t.remainingSeconds <= 0 ? t.totalSeconds : t.remainingSeconds
      return {
        ...t,
        running: true,
        done: false,
        remainingSeconds: nextRem,
        endsAtMs: now + nextRem * 1000,
      }
    })
    ensureTicker()
  }

  function resetTimer(id: string) {
    activeTimers = activeTimers.map((t) =>
      t.id === id
        ? { ...t, running: false, done: false, endsAtMs: null, remainingSeconds: t.totalSeconds }
        : t,
    )
  }

  function removeTimer(id: string) {
    activeTimers = activeTimers.filter((t) => t.id !== id)
  }

  $effect(() => {
    if (typeof document === 'undefined') return
    const onVis = () => {
      if (document.visibilityState === 'visible') syncTimers()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  })

  onDestroy(() => {
    if (intervalId) clearInterval(intervalId)
    void audioCtx?.close().catch(() => {})
  })

  function matchedIngredientsForStep(stepText: string) {
    const lower = stepText.toLowerCase()
    return (recipe.ingredients ?? [])
      .filter((ing) => {
        const words = ing.canonicalName
          .toLowerCase()
          .split(/\s+/)
          .filter((w) => w.length >= 4)
        return words.some((w) => lower.includes(w))
      })
      .slice(0, 6)
  }

  function toggleStep(idx: number) {
    completedSteps = { ...completedSteps, [idx]: !completedSteps[idx] }
  }
</script>

<Card
  title="Step-by-Step Instructions"
  subtitle="Tap detected time pills to start live wall-clock timers, or launch full-screen Cook Mode."
>
  {#snippet actions()}
    <Button size="sm" variant="primary" onclick={onLaunchCookMode}>
      <ChefHat class="h-3.5 w-3.5" /> Launch Cook Mode
    </Button>
  {/snippet}

  <div class="space-y-4">
    <!-- Active Inline Timers Dock -->
    {#if activeTimers.length > 0}
      <div class="flex flex-wrap gap-2 rounded-xl border border-primary/30 bg-sidebar-accent/40 p-2.5">
        {#each activeTimers as timer (timer.id)}
          <div
            class={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
              timer.done
                ? 'border-success bg-success/15 text-success animate-pulse'
                : 'border-border bg-surface text-fg'
            }`}
          >
            {#if timer.done}
              <BellRing class="h-3.5 w-3.5 shrink-0" />
            {:else}
              <Timer class="h-3.5 w-3.5 shrink-0 text-primary" />
            {/if}
            <div class="min-w-0">
              <p class="truncate text-[10px] text-muted">{timer.label}</p>
              <p class="font-mono text-sm font-bold tabular-nums leading-none">
                {timer.done ? 'Done!' : formatTimerClock(timer.remainingSeconds)}
              </p>
            </div>
            <div class="flex items-center gap-1">
              <button
                type="button"
                onclick={() => toggleTimer(timer.id)}
                aria-label={timer.running ? 'Pause timer' : 'Resume timer'}
                class="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border bg-surface-raised hover:bg-hover"
              >
                {#if timer.running}
                  <Pause class="h-3 w-3" />
                {:else}
                  <Play class="h-3 w-3" />
                {/if}
              </button>
              <button
                type="button"
                onclick={() => resetTimer(timer.id)}
                aria-label="Reset timer"
                class="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border bg-surface-raised hover:bg-hover"
              >
                <RotateCcw class="h-3 w-3" />
              </button>
              <button
                type="button"
                onclick={() => removeTimer(timer.id)}
                aria-label="Dismiss timer"
                class="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border bg-surface-raised text-muted hover:text-danger"
              >
                <Trash2 class="h-3 w-3" />
              </button>
            </div>
          </div>
        {/each}
      </div>
    {/if}

    {#if !recipe.stepsJson || recipe.stepsJson.length === 0}
      <p class="py-8 text-center text-xs text-muted">No cooking steps added yet.</p>
    {:else}
      <ol class="space-y-3">
        {#each recipe.stepsJson as step, idx (idx)}
          {@const done = Boolean(completedSteps[idx])}
          {@const timers = extractStepTimers(step, idx)}
          {@const chips = matchedIngredientsForStep(step)}
          <li
            class={`rounded-xl border p-3.5 transition ${
              done
                ? 'border-success/30 bg-success/5 opacity-75'
                : 'border-border bg-surface-raised/50'
            }`}
          >
            <div class="flex items-start gap-3">
              <button
                type="button"
                onclick={() => toggleStep(idx)}
                aria-label={done ? `Mark step ${idx + 1} incomplete` : `Mark step ${idx + 1} done`}
                class={`mt-0.5 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full border text-xs font-bold transition ${
                  done
                    ? 'border-success bg-success text-white'
                    : 'border-primary/40 bg-sidebar-accent text-sidebar-accent-fg hover:bg-primary hover:text-primary-fg'
                }`}
              >
                {#if done}
                  <Check class="h-3.5 w-3.5" />
                {:else}
                  {idx + 1}
                {/if}
              </button>

              <div class="min-w-0 flex-1 space-y-2">
                <p class={`text-sm leading-relaxed ${done ? 'line-through text-muted' : 'text-fg'}`}>
                  {step}
                </p>

                {#if timers.length > 0 || chips.length > 0}
                  <div class="flex flex-wrap items-center gap-1.5">
                    {#each timers as t (t.id)}
                      <button
                        type="button"
                        onclick={() => startDetectedTimer(t.label, t.seconds)}
                        class="inline-flex cursor-pointer items-center gap-1 rounded-full border border-primary/40 bg-sidebar-accent px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-sidebar-accent-fg transition hover:bg-primary hover:text-primary-fg"
                      >
                        <Timer class="h-3 w-3" />
                        {formatTimerClock(t.seconds)}
                      </button>
                    {/each}

                    {#each chips as ing (ing.id)}
                      {@const amt = formatScaledIngredientAmount(ing, scaleFactor)}
                      <span class="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] text-muted">
                        {#if amt}
                          <strong class="font-semibold text-fg tabular-nums">{amt}</strong>
                        {/if}
                        <span>{ing.canonicalName}</span>
                      </span>
                    {/each}
                  </div>
                {/if}
              </div>
            </div>
          </li>
        {/each}
      </ol>
    {/if}
  </div>
</Card>
