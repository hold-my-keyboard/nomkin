<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte'
  import { page } from '$app/state'
  import {
    AlertTriangle,
    Ban,
    CheckCircle2,
    ListChecks,
    MessageCircle,
    Moon,
    RotateCcw,
    Sparkles,
    X,
  } from '@lucide/svelte'
  import type { AiJobDTO } from '$lib/client/jobs-api'
  import {
    NOMKIN_STAFF,
    friendlyJobError,
    humanizeJobTitle,
    routeIdleTips,
    staffForJobType,
    type NomkinMood,
    type NomkinStaffMember,
  } from '$lib/client/nomkin-staff'

  interface Props {
    activeJobs: readonly AiJobDTO[]
    failedJobs?: readonly AiJobDTO[]
    recentCompletedJob?: AiJobDTO | null
    connectionStatus?: 'live' | 'reconnecting' | 'polling' | 'idle'
    onOpenQueue?: () => void
    onRetryJob?: (job: AiJobDTO) => void
    onCancelJob?: (job: AiJobDTO) => void
    onDismissJob?: (job: AiJobDTO) => void
  }

  let {
    activeJobs,
    failedJobs = [],
    recentCompletedJob = null,
    connectionStatus = 'live',
    onOpenQueue,
    onRetryJob,
    onCancelJob,
    onDismissJob,
  }: Props = $props()

  const SNOOZE_KEY = 'nomkin:crew-idle-snoozed:v1'
  const SPRITE_SIZE = 56

  /** Portal directly to document.body so sticky headers with backdrop-blur can NEVER trap or clip us! */
  function portalToBody(node: HTMLElement) {
    if (typeof document !== 'undefined') {
      document.body.appendChild(node)
    }
    return {
      destroy() {
        node.remove()
      },
    }
  }

  let vw = $state(typeof window !== 'undefined' ? window.innerWidth : 1280)
  let vh = $state(typeof window !== 'undefined' ? window.innerHeight : 800)
  let now = $state(Date.now())
  let quipTick = $state(0)
  let idleSnoozed = $state(false)
  let idleBubbleOpen = $state(false)
  let idleTipIndex = $state(0)
  let dismissedActiveSig = $state('')
  let dismissedFailedIds = $state<Set<string>>(new Set())

  let celebrateJob = $state<AiJobDTO | null>(null)
  let celebrateTimer: ReturnType<typeof setTimeout> | null = null
  let lastCelebratedId = ''

  interface ActorMotion {
    x: number
    y: number
    facing: 'left' | 'right'
    walking: boolean
    pinnedByUser: boolean
  }

  let positions = $state<Record<string, ActorMotion>>({})
  let dragState = $state<{
    key: string
    pointerId: number
    offsetX: number
    offsetY: number
    startX: number
    startY: number
    moved: boolean
  } | null>(null)

  const walkStopTimers = new Map<string, ReturnType<typeof setTimeout>>()

  function safeBounds() {
    const isMobile = vw < 768
    const minX = 16
    const maxX = Math.max(minX + 20, vw - SPRITE_SIZE - 20)
    const minY = 76
    const maxY = Math.max(minY + 20, vh - SPRITE_SIZE - (isMobile ? 96 : 26))
    return { minX, maxX, minY, maxY, isMobile }
  }

  function clampPoint(x: number, y: number): { x: number; y: number } {
    const b = safeBounds()
    return {
      x: Math.round(Math.max(b.minX, Math.min(b.maxX, x))),
      y: Math.round(Math.max(b.minY, Math.min(b.maxY, y))),
    }
  }

  function defaultHomePoint(slotIdx = 0): { x: number; y: number } {
    const b = safeBounds()
    const offset = slotIdx * 84
    return clampPoint(b.maxX - 18 - offset, b.maxY - 6)
  }

  /** Finds a visible DOM anchor for a job (exact food pill, timeline, or main content margin). */
  function findTargetPointForJob(job: AiJobDTO, slotIdx: number, patrolStep: number): { x: number; y: number } {
    const b = safeBounds()
    if (typeof document !== 'undefined') {
      // 1. Exact food log pill on the timeline or dashboard rollup!
      if (job.entityId) {
        const escapedId =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(job.entityId)
            : job.entityId.replace(/["\\]/g, '\\$&')
        const exactEl = document.querySelector<HTMLElement>(`[data-log-id="${escapedId}"]`)
        if (exactEl) {
          const rect = exactEl.getBoundingClientRect()
          const visible = rect.width > 0 && rect.height > 0 && rect.bottom > b.minY && rect.top < b.maxY
          if (visible) {
            const paceShift = patrolStep % 2 === 0 ? 12 : -18
            const preferRight = rect.right + SPRITE_SIZE + 28 < vw
            const tx = preferRight ? rect.right + 10 + paceShift : rect.left - SPRITE_SIZE - 10 + paceShift
            const ty = rect.top + rect.height / 2 - SPRITE_SIZE / 2
            return clampPoint(tx, ty)
          }
        }
      }

      // 2. Active page landmark (timeline / macros / main container edges)
      const landmark =
        document.querySelector<HTMLElement>('[data-crew-target="timeline"]') ??
        document.querySelector<HTMLElement>('[data-crew-target="macros"]') ??
        document.querySelector<HTMLElement>('main')
      if (landmark) {
        const rect = landmark.getBoundingClientRect()
        if (rect.width > 120) {
          const waypointsDesktop = [
            { x: Math.min(b.maxX - 24, rect.right - 72), y: b.maxY - 12 },
            { x: Math.min(b.maxX - 24, rect.right - 220), y: b.maxY - 10 },
            { x: Math.min(b.maxX - 16, rect.right + 14), y: Math.min(b.maxY - 40, Math.max(b.minY + 120, vh * 0.56)) },
            { x: Math.max(b.minX + 20, rect.left + 32), y: b.maxY - 12 },
          ]
          const waypointsMobile = [
            { x: b.maxX - 10, y: b.maxY - 4 },
            { x: Math.max(b.minX + 12, b.maxX - 120), y: b.maxY - 4 },
          ]
          const pts = b.isMobile ? waypointsMobile : waypointsDesktop
          const chosen = pts[(patrolStep + slotIdx * 2) % pts.length]!
          return clampPoint(chosen.x - slotIdx * 76, chosen.y)
        }
      }
    }
    return defaultHomePoint(slotIdx)
  }

  function moveActor(key: string, target: { x: number; y: number }, animateWalk = true) {
    const prev = positions[key]
    const clamped = clampPoint(target.x, target.y)
    if (!prev) {
      positions = {
        ...positions,
        [key]: { x: clamped.x, y: clamped.y, facing: 'left', walking: false, pinnedByUser: false },
      }
      return
    }
    if (prev.pinnedByUser) return
    const dx = clamped.x - prev.x
    const dy = clamped.y - prev.y
    const dist = Math.hypot(dx, dy)
    if (dist < 6) return

    const nextFacing: 'left' | 'right' = dx < -4 ? 'left' : dx > 4 ? 'right' : prev.facing
    positions = {
      ...positions,
      [key]: {
        ...prev,
        x: clamped.x,
        y: clamped.y,
        facing: nextFacing,
        walking: animateWalk,
      },
    }

    if (animateWalk) {
      const existing = walkStopTimers.get(key)
      if (existing) clearTimeout(existing)
      walkStopTimers.set(
        key,
        setTimeout(() => {
          const cur = positions[key]
          if (cur && cur.walking) {
            positions = { ...positions, [key]: { ...cur, walking: false } }
          }
        }, 1150),
      )
    }
  }

  // Visible failed alerts (newest un-dismissed failures)
  const visibleFailedJobs = $derived(
    failedJobs.filter((j) => !dismissedFailedIds.has(j.id)).slice(0, 1),
  )

  const activeSig = $derived(activeJobs.map((j) => j.id).sort().join(','))
  const visibleActiveJobs = $derived(
    activeSig.length > 0 && dismissedActiveSig === activeSig ? [] : activeJobs.slice(0, 2),
  )

  const showCelebrate = $derived(
    visibleFailedJobs.length === 0 && visibleActiveJobs.length === 0 && celebrateJob !== null,
  )

  const showIdlePip = $derived(
    visibleFailedJobs.length === 0 && visibleActiveJobs.length === 0 && !showCelebrate,
  )

  // Trigger celebration when a watched job finishes cleanly
  $effect(() => {
    if (recentCompletedJob && recentCompletedJob.id !== lastCelebratedId) {
      lastCelebratedId = recentCompletedJob.id
      celebrateJob = recentCompletedJob
      if (celebrateTimer) clearTimeout(celebrateTimer)
      celebrateTimer = setTimeout(() => {
        celebrateJob = null
      }, 5500)
    }
  })

  // Ensure actors spawn at smart targets immediately when jobs / failures appear.
  // IMPORTANT: Read `positions`, viewport, and `quipTick` inside `untrack(...)` so mutating
  // `positions` never feeds back into this effect as a self-dependency cycle.
  $effect(() => {
    const failed = visibleFailedJobs
    const running = visibleActiveJobs
    const celeb = showCelebrate ? celebrateJob : null
    const idle = showIdlePip

    untrack(() => {
      let nextPositions: Record<string, ActorMotion> | null = null
      const ensure = () => {
        if (!nextPositions) nextPositions = { ...positions }
        return nextPositions
      }
      const pendingMoves: Array<{ key: string; job: AiJobDTO; idx: number; step: number }> = []

      for (let i = 0; i < failed.length; i++) {
        const j = failed[i]!
        const key = `fail:${j.id}`
        if (!positions[key] && !nextPositions?.[key]) {
          const start = defaultHomePoint(i)
          ensure()[key] = { x: start.x, y: start.y, facing: 'left', walking: false, pinnedByUser: false }
          pendingMoves.push({ key, job: j, idx: i, step: 0 })
        }
      }

      for (let i = 0; i < running.length; i++) {
        const j = running[i]!
        const key = `job:${j.id}`
        if (!positions[key] && !nextPositions?.[key]) {
          const start = defaultHomePoint(i)
          ensure()[key] = { x: start.x, y: start.y, facing: 'left', walking: false, pinnedByUser: false }
          pendingMoves.push({ key, job: j, idx: i, step: quipTick })
        }
      }

      if (celeb) {
        const key = `done:${celeb.id}`
        if (!positions[key] && !nextPositions?.[key]) {
          const inherited = positions[`job:${celeb.id}`]
          const pt = inherited ? { x: inherited.x, y: inherited.y } : findTargetPointForJob(celeb, 0, 0)
          ensure()[key] = { x: pt.x, y: pt.y, facing: 'left', walking: false, pinnedByUser: false }
        }
      }

      if (idle && !positions['idle:pip'] && !nextPositions?.['idle:pip']) {
        const home = defaultHomePoint(0)
        ensure()['idle:pip'] = { x: home.x, y: home.y, facing: 'left', walking: false, pinnedByUser: false }
      }

      if (nextPositions) {
        positions = nextPositions
      }
      for (const m of pendingMoves) {
        queueMicrotask(() => moveActor(m.key, findTargetPointForJob(m.job, m.idx, m.step), true))
      }
    })
  })

  // Live clock + roaming patrol loop + idle Pip strolls
  onMount(() => {
    try {
      idleSnoozed = window.localStorage.getItem(SNOOZE_KEY) === '1'
    } catch {
      idleSnoozed = false
    }

    const onResize = () => {
      vw = window.innerWidth
      vh = window.innerHeight
      // Re-clamp all sprites inside viewport on resize
      const next: Record<string, ActorMotion> = {}
      for (const [k, m] of Object.entries(positions)) {
        const c = clampPoint(m.x, m.y)
        next[k] = { ...m, x: c.x, y: c.y }
      }
      positions = next
    }
    window.addEventListener('resize', onResize)

    const tickTimer = setInterval(() => {
      now = Date.now()
    }, 1000)

    const patrolTimer = setInterval(() => {
      quipTick += 1
      // Active jobs roam toward their target element or patrol the page!
      visibleActiveJobs.forEach((job, idx) => {
        const key = `job:${job.id}`
        if (dragState?.key === key) return
        moveActor(key, findTargetPointForJob(job, idx, quipTick), true)
      })
    }, 3600)

    const idleStrollTimer = setInterval(() => {
      if (!showIdlePip || idleSnoozed || idleBubbleOpen || dragState?.key === 'idle:pip') return
      const cur = positions['idle:pip']
      if (!cur || cur.pinnedByUser) return
      const b = safeBounds()
      const delta = (Math.random() > 0.5 ? 1 : -1) * (90 + Math.random() * 140)
      const nextX = Math.max(b.minX + 16, Math.min(b.maxX - 12, cur.x + delta))
      moveActor('idle:pip', { x: nextX, y: b.maxY - 6 }, true)
    }, 10_500)

    return () => {
      window.removeEventListener('resize', onResize)
      clearInterval(tickTimer)
      clearInterval(patrolTimer)
      clearInterval(idleStrollTimer)
    }
  })

  onDestroy(() => {
    if (celebrateTimer) clearTimeout(celebrateTimer)
    for (const t of walkStopTimers.values()) clearTimeout(t)
    walkStopTimers.clear()
  })

  function setSnooze(next: boolean) {
    idleSnoozed = next
    idleBubbleOpen = false
    try {
      window.localStorage.setItem(SNOOZE_KEY, next ? '1' : '0')
    } catch {
      // ignore storage errors
    }
  }

  function startDrag(key: string, e: PointerEvent) {
    if (e.button !== 0) return
    const cur = positions[key] ?? { ...defaultHomePoint(0), facing: 'left' as const, walking: false, pinnedByUser: false }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    dragState = {
      key,
      pointerId: e.pointerId,
      offsetX: e.clientX - cur.x,
      offsetY: e.clientY - cur.y,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
    }
  }

  function onDragMove(key: string, e: PointerEvent) {
    if (!dragState || dragState.key !== key || dragState.pointerId !== e.pointerId) return
    const moved = dragState.moved || Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY) > 6
    if (!moved) return
    const c = clampPoint(e.clientX - dragState.offsetX, e.clientY - dragState.offsetY)
    const prev = positions[key]
    const dx = prev ? c.x - prev.x : 0
    dragState = { ...dragState, moved: true }
    positions = {
      ...positions,
      [key]: {
        x: c.x,
        y: c.y,
        facing: dx < -2 ? 'left' : dx > 2 ? 'right' : (prev?.facing ?? 'left'),
        walking: false,
        pinnedByUser: true,
      },
    }
  }

  function endDrag(key: string, e: PointerEvent, onClickWhenNotDragged?: () => void) {
    if (!dragState || dragState.key !== key || dragState.pointerId !== e.pointerId) return
    const wasMoved = dragState.moved
    dragState = null
    if (!wasMoved) {
      onClickWhenNotDragged?.()
    }
  }

  function elapsedSec(job: AiJobDTO): number {
    const start = new Date(job.startedAt ?? job.createdAt).getTime()
    return Math.max(0, Math.round((now - start) / 1000))
  }

  function activeSpeechFor(job: AiJobDTO, staff: NomkinStaffMember): string {
    const step = job.currentStep?.trim()
    if (step && !/^queued$/i.test(step) && !/^starting research$/i.test(step)) {
      return step
    }
    return staff.quips[quipTick % staff.quips.length] ?? staff.quips[0]
  }

  function spriteAnimClass(mood: NomkinMood, isDragged: boolean): string {
    if (isDragged) return 'nomkin-anim-wiggle'
    switch (mood) {
      case 'walk':
        return 'nomkin-anim-walk'
      case 'dance':
        return 'nomkin-anim-dance'
      case 'wiggle':
        return 'nomkin-anim-wiggle'
      case 'think':
        return 'nomkin-anim-think'
      case 'celebrate':
        return 'nomkin-anim-celebrate'
      case 'oops':
        return 'nomkin-anim-oops'
      case 'idle':
        return 'nomkin-anim-idle'
      default:
        return ''
    }
  }

  function bubblePlacementClasses(motion: ActorMotion): string {
    const alignRight = motion.x > vw * 0.48
    const placeBelow = motion.y < 230
    return `${alignRight ? 'right-0' : 'left-0'} ${placeBelow ? 'top-full mt-2' : 'bottom-full mb-2'}`
  }

  function dismissFailure(job: AiJobDTO) {
    dismissedFailedIds = new Set([...dismissedFailedIds, job.id])
    onDismissJob?.(job)
  }

  const currentTips = $derived(routeIdleTips(page.url.pathname))
</script>

<!-- Full-Viewport Portaled Companion Layer (NEVER clipped by headers or scroll containers!) -->
<div
  use:portalToBody
  aria-live="polite"
  aria-label="Kitchen crew live activity"
  class="pointer-events-none fixed inset-0 z-[45] overflow-hidden"
>
  <!-- 1. FAILED JOB ALERT (Unmissable, Plain-English Reason + Retry / Details / Dismiss) -->
  {#each visibleFailedJobs as job, idx (`${job.id}-${idx}`)}
    {@const staff = staffForJobType(job.jobType)}
    {@const key = `fail:${job.id}`}
    {@const motion = positions[key] ?? { ...defaultHomePoint(idx), facing: 'left', walking: false, pinnedByUser: false }}
    {@const isDragged = dragState?.key === key && dragState.moved}
    {@const mood: NomkinMood = motion.walking ? 'walk' : 'oops'}
    <div
      class="pointer-events-auto fixed"
      style={`left:${motion.x}px;top:${motion.y}px;${isDragged ? '' : 'transition:left 1.1s cubic-bezier(0.34,1.15,0.64,1),top 1.1s cubic-bezier(0.34,1.15,0.64,1);'}`}
    >
      <!-- Error Speech Bubble (auto-flips inside viewport!) -->
      <div
        class={`absolute w-[min(20rem,calc(100vw-2rem))] rounded-2xl border-2 border-danger/60 bg-surface/98 p-3 shadow-2xl backdrop-blur-md ${bubblePlacementClasses(motion)}`}
      >
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            <AlertTriangle class="h-3.5 w-3.5 shrink-0 text-danger" />
            <span class="text-xs font-extrabold text-fg truncate">{staff.name} hit a snag!</span>
            <span class="rounded-full bg-danger/15 px-1.5 py-0.25 text-[9px] font-bold uppercase tracking-wide text-danger shrink-0">
              Failed
            </span>
          </div>
          <button
            type="button"
            onclick={() => dismissFailure(job)}
            aria-label="Dismiss error"
            class="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg cursor-pointer"
          >
            <X class="h-3.5 w-3.5" />
          </button>
        </div>

        <p class="mt-1 text-[11px] font-semibold text-fg truncate">
          {humanizeJobTitle(job.title)}
        </p>
        <p class="mt-0.5 text-[11px] leading-snug text-danger break-words">
          {friendlyJobError(job.errorText)}
        </p>

        <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
          {#if onRetryJob}
            <button
              type="button"
              onclick={() => {
                dismissedFailedIds = new Set([...dismissedFailedIds, job.id])
                onRetryJob(job)
              }}
              class="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-2.5 text-[11px] font-bold text-primary-fg hover:brightness-110 transition cursor-pointer"
            >
              <RotateCcw class="h-3 w-3" /> Retry
            </button>
          {/if}
          {#if onOpenQueue}
            <button
              type="button"
              onclick={onOpenQueue}
              class="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-surface-raised px-2.5 text-[11px] font-semibold text-fg hover:bg-hover transition cursor-pointer"
            >
              <ListChecks class="h-3 w-3" /> Details
            </button>
          {/if}
          <button
            type="button"
            onclick={() => dismissFailure(job)}
            class="inline-flex h-7 items-center rounded-lg px-2 text-[11px] font-medium text-muted hover:text-fg cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      </div>

      <!-- Draggable Pixel Sprite -->
      <div
        role="button"
        tabindex="0"
        title={`${staff.name} (${staff.role}) — drag to move`}
        onpointerdown={(e) => startDrag(key, e)}
        onpointermove={(e) => onDragMove(key, e)}
        onpointerup={(e) => endDrag(key, e, onOpenQueue)}
        onkeydown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onOpenQueue?.()
        }}
        class="relative flex flex-col items-center select-none touch-none cursor-grab active:cursor-grabbing"
      >
        <span
          aria-hidden="true"
          class="pointer-events-none absolute -top-2 -right-0.5 inline-flex h-4.5 w-4.5 items-center justify-center rounded-full bg-danger text-[10px] font-black text-white shadow-sm animate-bounce"
        >
          !
        </span>
        <div class={motion.facing === 'left' ? '-scale-x-100' : ''}>
          <img
            src={staff.sprite}
            alt={staff.name}
            draggable="false"
            class={`h-14 w-14 pixel-art drop-shadow-md ${spriteAnimClass(mood, isDragged)}`}
          />
        </div>
        <span aria-hidden="true" class="mt-0.5 h-2 w-9 rounded-full bg-black/45 blur-[1px] opacity-35"></span>
      </div>
    </div>
  {/each}

  <!-- 2. ACTIVE RUNNING / QUEUED JOBS (Roaming & Interacting with Page Elements!) -->
  {#each visibleActiveJobs as job, idx (`${job.id}-${idx}`)}
    {@const staff = staffForJobType(job.jobType)}
    {@const key = `job:${job.id}`}
    {@const motion = positions[key] ?? { ...defaultHomePoint(idx), facing: 'left', walking: false, pinnedByUser: false }}
    {@const isDragged = dragState?.key === key && dragState.moved}
    {@const sec = elapsedSec(job)}
    {@const isSlow = sec >= 45}
    {@const mood: NomkinMood = motion.walking ? 'walk' : job.status === 'queued' ? 'think' : staff.defaultMood}
    <div
      class="pointer-events-auto fixed"
      style={`left:${motion.x}px;top:${motion.y}px;${isDragged ? '' : 'transition:left 1.15s cubic-bezier(0.34,1.15,0.64,1),top 1.15s cubic-bezier(0.34,1.15,0.64,1);'}`}
    >
      <!-- Live Commentary Bubble -->
      <div
        class={`absolute w-[min(18.5rem,calc(100vw-2rem))] rounded-2xl border bg-surface/96 p-2.5 shadow-xl backdrop-blur-md ${
          isSlow ? 'border-warning/60' : staff.bubbleAccent
        } ${bubblePlacementClasses(motion)}`}
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="text-xs font-extrabold text-fg">{staff.name}</span>
            <span class="text-[10px] font-medium text-muted truncate">· {staff.role}</span>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <span class="font-mono text-[10px] font-semibold text-muted tabular-nums">{sec}s</span>
            <button
              type="button"
              onclick={() => (dismissedActiveSig = activeSig)}
              aria-label="Hide live bubble"
              class="inline-flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg cursor-pointer"
            >
              <X class="h-3 w-3" />
            </button>
          </div>
        </div>

        <p class="mt-0.5 text-xs font-medium leading-snug text-fg/95 break-words">
          {activeSpeechFor(job, staff)}
        </p>
        <p class="mt-0.5 text-[10px] text-muted truncate">
          {humanizeJobTitle(job.title)}
        </p>

        <!-- Compact Live Progress Bar -->
        <div class="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-border/60">
          <div
            class={`h-full rounded-full bg-primary transition-[width] duration-700 ${job.status === 'queued' ? 'animate-pulse' : ''}`}
            style={`width:${Math.max(job.status === 'queued' ? 8 : 14, job.progressPct)}%`}
          ></div>
        </div>

        {#if isSlow || connectionStatus === 'reconnecting'}
          <div class="mt-2 flex items-center justify-between gap-2 border-t border-border/70 pt-1.5 text-[10px]">
            <span class="text-warning font-medium">
              {connectionStatus === 'reconnecting'
                ? 'Reconnecting to worker…'
                : 'Taking longer than usual — still working'}
            </span>
            <div class="flex items-center gap-1 shrink-0">
              {#if onCancelJob}
                <button
                  type="button"
                  onclick={() => onCancelJob(job)}
                  class="inline-flex items-center gap-0.5 rounded-md border border-border px-1.5 py-0.5 font-semibold text-muted hover:border-danger/50 hover:text-danger cursor-pointer"
                >
                  <Ban class="h-2.5 w-2.5" /> Cancel
                </button>
              {/if}
              {#if onOpenQueue}
                <button
                  type="button"
                  onclick={onOpenQueue}
                  class="rounded-md bg-sidebar-accent px-1.5 py-0.5 font-semibold text-sidebar-accent-fg hover:brightness-110 cursor-pointer"
                >
                  Queue
                </button>
              {/if}
            </div>
          </div>
        {:else if activeJobs.length > 2 && idx === 0 && onOpenQueue}
          <button
            type="button"
            onclick={onOpenQueue}
              class="mt-1.5 text-[10px] font-bold text-primary hover:underline cursor-pointer"
            >
              +{activeJobs.length - 2} more running · Open Activity
            </button>
        {/if}
      </div>

      <!-- Roaming Draggable Pixel Sprite -->
      <div
        role="button"
        tabindex="0"
        title={`${staff.name} is working — click for Job Queue or drag to move`}
        onpointerdown={(e) => startDrag(key, e)}
        onpointermove={(e) => onDragMove(key, e)}
        onpointerup={(e) => endDrag(key, e, onOpenQueue)}
        onkeydown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onOpenQueue?.()
        }}
        class="relative flex flex-col items-center select-none touch-none cursor-grab active:cursor-grabbing"
      >
        <span
          aria-hidden="true"
          class="pointer-events-none absolute -top-1.5 -right-1 flex gap-0.5 rounded-full bg-surface border border-border px-1.5 py-0.5 shadow-xs"
        >
          <span class="h-1 w-1 rounded-full bg-primary animate-bounce" style="animation-delay:0ms"></span>
          <span class="h-1 w-1 rounded-full bg-gold animate-bounce" style="animation-delay:140ms"></span>
          <span class="h-1 w-1 rounded-full bg-xp animate-bounce" style="animation-delay:280ms"></span>
        </span>
        <div class={motion.facing === 'left' ? '-scale-x-100' : ''}>
          <img
            src={staff.sprite}
            alt={staff.name}
            draggable="false"
            class={`h-14 w-14 pixel-art drop-shadow-md ${spriteAnimClass(mood, isDragged)}`}
          />
        </div>
        <span aria-hidden="true" class="mt-0.5 h-2 w-9 rounded-full bg-black/45 blur-[1px] nomkin-shadow"></span>
      </div>
    </div>
  {/each}

  <!-- 3. CELEBRATION ON COMPLETION -->
  {#if showCelebrate && celebrateJob}
    {@const doneStaff = staffForJobType(celebrateJob.jobType)}
    {@const key = `done:${celebrateJob.id}`}
    {@const motion = positions[key] ?? { ...defaultHomePoint(0), facing: 'left', walking: false, pinnedByUser: false }}
    <div
      class="pointer-events-auto fixed"
      style={`left:${motion.x}px;top:${motion.y}px;transition:left 0.8s ease,top 0.8s ease;`}
    >
      <div
        class={`absolute w-[min(18rem,calc(100vw-2rem))] rounded-2xl border-2 border-gold/60 bg-surface/96 p-2.5 shadow-xl backdrop-blur-md ${bubblePlacementClasses(motion)}`}
      >
        <div class="flex items-center justify-between gap-2">
          <span class="inline-flex items-center gap-1 text-xs font-extrabold text-fg">
            <CheckCircle2 class="h-3.5 w-3.5 text-success" /> {doneStaff.name} finished!
          </span>
          <button
            type="button"
            onclick={() => (celebrateJob = null)}
            aria-label="Close"
            class="inline-flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg cursor-pointer"
          >
            <X class="h-3 w-3" />
          </button>
        </div>
        <p class="mt-0.5 text-xs font-medium text-fg/95 leading-snug break-words">
          {celebrateJob.currentStep?.trim() || celebrateJob.summary?.trim() || 'All verified!'}
        </p>
        <p class="mt-0.5 text-[10px] text-muted truncate">{humanizeJobTitle(celebrateJob.title)}</p>
      </div>

      <button
        type="button"
        onclick={() => {
          celebrateJob = null
          onOpenQueue?.()
        }}
        class="relative flex flex-col items-center select-none cursor-pointer"
      >
        <span aria-hidden="true" class="pointer-events-none absolute -top-2 -right-1 text-sm animate-bounce text-gold">
          ★
        </span>
        <img
          src={doneStaff.sprite}
          alt={doneStaff.name}
          draggable="false"
          class="h-14 w-14 pixel-art drop-shadow-md nomkin-anim-celebrate"
        />
        <span aria-hidden="true" class="mt-0.5 h-2 w-9 rounded-full bg-black/45 blur-[1px] nomkin-shadow"></span>
      </button>
    </div>
  {/if}

  <!-- 4. IDLE ROAMING BUDDY (Pip chilling & strolling along the bottom floor; draggable & snoozable!) -->
  {#if showIdlePip}
    {#if idleSnoozed}
      <button
        type="button"
        onclick={() => setSnooze(false)}
        title="Wake Pip"
        class="pointer-events-auto fixed bottom-24 right-3 sm:bottom-4 sm:right-4 inline-flex items-center gap-1.5 rounded-full border border-border bg-surface/90 px-2.5 py-1.5 text-[11px] font-semibold text-muted shadow-md backdrop-blur hover:border-primary/50 hover:text-fg transition cursor-pointer"
      >
        <img src={NOMKIN_STAFF.chat.sprite} alt="Pip sleeping" class="h-5 w-5 pixel-art opacity-75" />
        <span class="font-mono text-[10px]">zzz</span>
      </button>
    {:else}
      {@const pip = NOMKIN_STAFF.chat}
      {@const key = 'idle:pip'}
      {@const motion = positions[key] ?? { ...defaultHomePoint(0), facing: 'left', walking: false, pinnedByUser: false }}
      {@const isDragged = dragState?.key === key && dragState.moved}
      {@const mood: NomkinMood = motion.walking ? 'walk' : idleBubbleOpen ? 'dance' : 'idle'}
      <div
        class="pointer-events-auto fixed"
        style={`left:${motion.x}px;top:${motion.y}px;${isDragged ? '' : 'transition:left 1.8s cubic-bezier(0.37,0,0.63,1),top 1.4s cubic-bezier(0.37,0,0.63,1);'}`}
      >
        {#if idleBubbleOpen}
          <div
            class={`absolute w-[min(17.5rem,calc(100vw-2rem))] rounded-2xl border border-primary/45 bg-surface/96 p-3 shadow-xl backdrop-blur-md ${bubblePlacementClasses(motion)}`}
          >
            <div class="flex items-center justify-between gap-2">
              <span class="inline-flex items-center gap-1 text-xs font-extrabold text-fg">
                <Sparkles class="h-3 w-3 text-primary" /> {pip.name}
                <span class="font-medium text-[10px] text-muted">· {pip.role}</span>
              </span>
              <button
                type="button"
                onclick={() => (idleBubbleOpen = false)}
                aria-label="Close bubble"
                class="inline-flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg cursor-pointer"
              >
                <X class="h-3 w-3" />
              </button>
            </div>
            <p class="mt-1 text-xs leading-snug text-fg/95">
              {currentTips[idleTipIndex % currentTips.length]}
            </p>
            <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
              <a
                href="/chat"
                onclick={() => (idleBubbleOpen = false)}
                class="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-2.5 text-[11px] font-bold text-primary-fg hover:brightness-110 transition"
              >
                <MessageCircle class="h-3 w-3" /> Chat with Pip
              </a>
              {#if onOpenQueue}
                <button
                  type="button"
                  onclick={() => {
                    idleBubbleOpen = false
                    onOpenQueue()
                  }}
                  class="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-surface-raised px-2 text-[11px] font-semibold text-fg hover:bg-hover cursor-pointer"
                >
                  <ListChecks class="h-3 w-3" /> Activity
                </button>
              {/if}
              <button
                type="button"
                onclick={() => setSnooze(true)}
                title="Snooze Pip while idle (active jobs & errors still wake the crew)"
                class="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-muted hover:text-fg cursor-pointer"
              >
                <Moon class="h-3 w-3" /> Snooze
              </button>
            </div>
          </div>
        {/if}

        <div
          role="button"
          tabindex="0"
          title="Pip — click to chat or drag me anywhere!"
          onpointerdown={(e) => startDrag(key, e)}
          onpointermove={(e) => onDragMove(key, e)}
          onpointerup={(e) =>
            endDrag(key, e, () => {
              idleBubbleOpen = !idleBubbleOpen
              if (idleBubbleOpen) idleTipIndex = (idleTipIndex + 1) % currentTips.length
            })}
          onkeydown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              idleBubbleOpen = !idleBubbleOpen
              if (idleBubbleOpen) idleTipIndex = (idleTipIndex + 1) % currentTips.length
            }
          }}
          class="group relative flex flex-col items-center select-none touch-none cursor-grab active:cursor-grabbing"
        >
          <div class={motion.facing === 'left' ? '-scale-x-100' : ''}>
            <img
              src={pip.sprite}
              alt={pip.name}
              draggable="false"
              class={`h-12 w-12 pixel-art drop-shadow-md transition-transform group-hover:scale-110 ${spriteAnimClass(mood, isDragged)}`}
            />
          </div>
          <span
            aria-hidden="true"
            class={`mt-0.5 h-1.5 w-8 rounded-full bg-black/40 blur-[1px] ${
              motion.walking || idleBubbleOpen ? 'nomkin-shadow' : 'opacity-25'
            }`}
          ></span>
        </div>
      </div>
    {/if}
  {/if}
</div>
