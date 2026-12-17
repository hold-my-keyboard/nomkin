<script lang="ts">
  import { onMount } from 'svelte'
  import { Ban, ListChecks, MessageCircle, Moon, Sparkles, Volume2, VolumeX, X } from '@lucide/svelte'
  import type { AiJobDTO } from '$lib/client/jobs-api'
  import { isSfxEnabled, playSfx, setSfxEnabled } from '$lib/client/nomkin-sfx'
  import {
    NOMKIN_STAFF,
    humanizeJobTitle,
    staffForJobType,
    type NomkinStaffId,
  } from '$lib/client/nomkin-staff'
  import NomkinPixelSprite from './NomkinPixelSprite.svelte'

  interface Props {
    staffId?: NomkinStaffId
    dockedJobs?: readonly AiJobDTO[]
    totalActiveCount?: number
    snoozed?: boolean
    isChatRoute?: boolean
    now?: number
    tips?: readonly string[]
    onToggleSnooze?: () => void
    onOpenQueue?: () => void
    onCancelJob?: (job: AiJobDTO) => void
  }

  let {
    staffId = 'chat',
    dockedJobs = [],
    totalActiveCount = 0,
    snoozed = false,
    isChatRoute = false,
    now = Date.now(),
    tips = [],
    onToggleSnooze,
    onOpenQueue,
    onCancelJob,
  }: Props = $props()

  let open = $state(false)
  let tipIndex = $state(0)
  let sfxOn = $state(false)

  onMount(() => {
    sfxOn = isSfxEnabled()
  })

  const leadStaff = $derived(
    dockedJobs[0] ? staffForJobType(dockedJobs[0].jobType) : (NOMKIN_STAFF[staffId] ?? NOMKIN_STAFF.chat),
  )

  const positionClass = $derived(
    isChatRoute
      ? 'top-16 right-3 sm:right-4'
      : 'bottom-[5.25rem] right-3 md:bottom-4 md:right-4',
  )

  const panelPositionClass = $derived(isChatRoute ? 'top-full mt-2 right-0' : 'bottom-full mb-2 right-0')

  function toggleSfx() {
    sfxOn = !sfxOn
    setSfxEnabled(sfxOn)
    if (sfxOn) playSfx('tap', true)
  }

  function elapsedSec(job: AiJobDTO): number {
    const start = new Date(job.startedAt ?? job.createdAt).getTime()
    return Math.max(0, Math.round((now - start) / 1000))
  }
</script>

<div class={`pointer-events-auto fixed z-[44] ${positionClass}`}>
  {#if open}
    <div
      class={`absolute w-[min(21rem,calc(100vw-1.5rem))] rounded-2xl border border-border bg-surface/98 p-3.5 shadow-2xl backdrop-blur-md ${panelPositionClass}`}
    >
      <div class="flex items-center justify-between gap-2 border-b border-border pb-2">
        <div class="flex items-center gap-2 min-w-0">
          <div class="nomkin-anim-idle">
            <NomkinPixelSprite
              staff={leadStaff.id}
              mood={snoozed ? 'sleep' : dockedJobs.length > 0 ? leadStaff.defaultMood : 'idle'}
              size="sm"
            />
          </div>
          <div class="min-w-0">
            <p class="text-xs font-extrabold text-fg truncate">
              {leadStaff.name} · Hearth Dock
            </p>
            <p class="text-[10px] text-muted truncate">
              {totalActiveCount > 0
                ? `${totalActiveCount} crew task${totalActiveCount === 1 ? '' : 's'} running`
                : snoozed
                  ? 'Resting quietly at home'
                  : 'Crew resting — ready when you are'}
            </p>
          </div>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onclick={toggleSfx}
            title={sfxOn ? 'Mute 8-bit SFX' : 'Enable 8-bit SFX'}
            aria-label={sfxOn ? 'Mute sound effects' : 'Enable sound effects'}
            class="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border text-muted hover:bg-hover hover:text-fg cursor-pointer"
          >
            {#if sfxOn}
              <Volume2 class="h-3.5 w-3.5 text-primary" />
            {:else}
              <VolumeX class="h-3.5 w-3.5" />
            {/if}
          </button>
          {#if onToggleSnooze}
            <button
              type="button"
              onclick={onToggleSnooze}
              title={snoozed ? 'Wake crew animations' : 'Snooze crew animations'}
              aria-label={snoozed ? 'Wake crew animations' : 'Snooze crew animations'}
              class="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border text-muted hover:bg-hover hover:text-fg cursor-pointer"
            >
              <Moon class={`h-3.5 w-3.5 ${snoozed ? 'text-xp' : ''}`} />
            </button>
          {/if}
          <button
            type="button"
            onclick={() => (open = false)}
            aria-label="Close Hearth Dock"
            class="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg cursor-pointer"
          >
            <X class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {#if dockedJobs.length > 0}
        <div class="mt-2.5 space-y-2 max-h-48 overflow-y-auto pr-0.5">
          {#each dockedJobs as job (job.id)}
            {@const st = staffForJobType(job.jobType)}
            {@const sec = elapsedSec(job)}
            <div class="rounded-xl border border-border bg-surface-raised p-2">
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5 min-w-0">
                  <NomkinPixelSprite staff={st.id} mood={st.defaultMood} size="xs" />
                  <div class="min-w-0">
                    <p class="text-[11px] font-bold text-fg truncate">
                      {st.name} · {humanizeJobTitle(job.title)}
                    </p>
                    <p class="text-[10px] text-muted truncate">
                      {job.currentStep?.trim() || 'Working in background…'}
                    </p>
                  </div>
                </div>
                <span class="font-mono text-[10px] text-muted tabular-nums shrink-0">{sec}s</span>
              </div>
              <div class="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-border/60">
                <div
                  class="h-full rounded-full bg-primary transition-[width] duration-700"
                  style={`width:${Math.max(job.status === 'queued' ? 10 : 16, job.progressPct)}%`}
                ></div>
              </div>
              {#if sec >= 30 || onCancelJob}
                <div class="mt-1.5 flex items-center justify-end gap-1.5">
                  {#if onCancelJob}
                    <button
                      type="button"
                      onclick={() => onCancelJob(job)}
                      class="inline-flex items-center gap-0.5 rounded-md border border-border px-1.5 py-0.5 text-[10px] font-semibold text-muted hover:border-danger/50 hover:text-danger cursor-pointer"
                    >
                      <Ban class="h-2.5 w-2.5" /> Cancel
                    </button>
                  {/if}
                </div>
              {/if}
            </div>
          {/each}
        </div>
      {:else}
        <div class="mt-2.5 rounded-xl border border-border/80 bg-surface-raised px-2.5 py-2">
          <p class="text-[11px] leading-snug text-fg/90">
            {tips[tipIndex % Math.max(1, tips.length)] ?? 'Tap Crew Chat or log a meal, workout, or habit to keep streaks glowing!'}
          </p>
          {#if tips.length > 1}
            <button
              type="button"
              onclick={() => (tipIndex += 1)}
              class="mt-1 text-[10px] font-semibold text-primary hover:underline cursor-pointer"
            >
              Next tip →
            </button>
          {/if}
        </div>
      {/if}

      <div class="mt-2.5 flex items-center gap-1.5">
        <a
          href="/chat"
          onclick={() => (open = false)}
          class="inline-flex flex-1 h-7 items-center justify-center gap-1 rounded-lg bg-primary px-2.5 text-[11px] font-bold text-primary-fg hover:brightness-110 transition"
        >
          <MessageCircle class="h-3 w-3" /> Ask Crew
        </a>
        {#if onOpenQueue}
          <button
            type="button"
            onclick={() => {
              open = false
              onOpenQueue()
            }}
            class="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-surface-raised px-2.5 text-[11px] font-semibold text-fg hover:bg-hover transition cursor-pointer"
          >
            <ListChecks class="h-3 w-3" /> Queue
          </button>
        {/if}
      </div>
    </div>
  {/if}

  <!-- Compact Dock Pill (Never blocks chat composer or main content!) -->
  <button
    type="button"
    onclick={() => {
      open = !open
      if (sfxOn) playSfx('tap')
    }}
    title="Open Nomkin Hearth Dock"
    class={`group inline-flex items-center gap-2 rounded-full border bg-surface/95 pl-1.5 pr-3 py-1 shadow-lg backdrop-blur-md transition hover:border-primary/50 cursor-pointer ${
      dockedJobs.length > 0 ? 'border-primary/55 ring-1 ring-primary/25' : 'border-border'
    }`}
  >
    <div class={dockedJobs.length > 0 ? 'nomkin-anim-dance' : snoozed ? 'opacity-75' : 'nomkin-anim-idle'}>
      <NomkinPixelSprite
        staff={leadStaff.id}
        mood={snoozed ? 'sleep' : dockedJobs.length > 0 ? leadStaff.defaultMood : 'idle'}
        size="xs"
      />
    </div>
    <div class="text-left leading-tight">
      <div class="flex items-center gap-1">
        <span class="text-[11px] font-extrabold text-fg">
          {dockedJobs.length > 0 ? leadStaff.name : 'Hearth'}
        </span>
        {#if totalActiveCount > 0}
          <span class="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary/15 px-1 text-[9px] font-bold text-primary tabular-nums">
            {totalActiveCount}
          </span>
        {:else if !snoozed}
          <Sparkles class="h-2.5 w-2.5 text-gold" />
        {/if}
      </div>
      <p class="text-[9px] text-muted max-w-[7.5rem] truncate">
        {dockedJobs.length > 0
          ? dockedJobs[0]!.currentStep?.trim() || 'Working…'
          : snoozed
            ? 'zzz'
            : 'Crew ready'}
      </p>
    </div>
  </button>
</div>
