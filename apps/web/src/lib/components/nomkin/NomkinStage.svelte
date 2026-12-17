<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte'
  import { page } from '$app/state'
  import {
    AlertTriangle,
    Ban,
    CheckCircle2,
    ListChecks,
    RotateCcw,
    X,
  } from '@lucide/svelte'
  import type { AiJobDTO } from '$lib/client/jobs-api'
  import { playSfx } from '$lib/client/nomkin-sfx'
  import {
    friendlyJobError,
    humanizeJobTitle,
    staffForJobType,
    type NomkinMood,
    type NomkinStaffMember,
  } from '$lib/client/nomkin-staff'
  import NomkinPixelSprite from './NomkinPixelSprite.svelte'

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
  const CELEBRATE_DURATION_MS = 2500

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
  let idleSnoozed = $state(false)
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

  function dockOriginPoint(slotIdx = 0): { x: number; y: number } {
    const b = safeBounds()
    return clampPoint(b.maxX - 18 - slotIdx * 84, b.maxY - 6)
  }

  function anchorNamesForJob(job: AiJobDTO): readonly string[] {
    const kind = (job.jobType ?? '').toLowerCase()
    if (kind === 'solidify_log' || kind === 'analyze_meal_photo') {
      return ['timeline', 'macros']
    }
    if (kind === 'generate_meal_plan' || kind === 'plan_week' || kind === 'hunt_recipes' || kind === 'import_recipe') {
      return ['recipes', 'timeline']
    }
    if (kind === 'scout_stores' || kind === 'scout_deals' || kind === 'discover_stores' || kind === 'match_recipe_stores') {
      return ['stores', 'groceries', 'recipes']
    }
    if (kind === 'research_product') {
      return ['catalog', 'groceries', 'timeline']
    }
    return ['timeline', 'macros']
  }

  /**
   * Resolves a purposeful visible DOM anchor for an active/completed job.
   * When no relevant card/timeline anchor exists on the current page (e.g. `/chat`),
   * returns `{ anchored: false }` so the bot rests cleanly inside the Hearth Dock
   * instead of floating randomly over UI controls.
   */
  function findAnchorPointForJob(
    job: AiJobDTO,
    slotIdx: number,
  ): { anchored: true; x: number; y: number } | { anchored: false } {
    if (typeof document === 'undefined') return { anchored: false }
    const b = safeBounds()

    const fitRectEdge = (rect: DOMRect): { anchored: true; x: number; y: number } | null => {
      const visible = rect.width > 0 && rect.height > 0 && rect.bottom > b.minY + 12 && rect.top < b.maxY - 12
      if (!visible) return null
      const preferRight = rect.right + SPRITE_SIZE + 28 < vw
      const tx = preferRight ? rect.right + 10 : Math.max(b.minX, rect.right - SPRITE_SIZE - 14 - slotIdx * 72)
      const ty = Math.min(b.maxY, Math.max(b.minY, rect.top + 12))
      const clamped = clampPoint(tx, ty)
      return { anchored: true, x: clamped.x, y: clamped.y }
    }

    // 1. Exact logged food pill or entity anchor
    if (job.entityId) {
      const escapedId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(job.entityId)
          : job.entityId.replace(/["\\]/g, '\\$&')
      const exactEl = document.querySelector<HTMLElement>(`[data-log-id="${escapedId}"]`)
      if (exactEl) {
        const hit = fitRectEdge(exactEl.getBoundingClientRect())
        if (hit) return hit
      }
    }

    // 2. Semantic page landmark (`data-crew-anchor` or legacy `data-crew-target`)
    for (const anchor of anchorNamesForJob(job)) {
      const el =
        document.querySelector<HTMLElement>(`[data-crew-anchor="${anchor}"]`) ??
        document.querySelector<HTMLElement>(`[data-crew-target="${anchor}"]`)
      if (el) {
        const hit = fitRectEdge(el.getBoundingClientRect())
        if (hit) return hit
      }
    }

    return { anchored: false }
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
    if (Math.hypot(dx, dy) < 6) return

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
        }, 950),
      )
    }
  }

  const currentPath = $derived(page.url.pathname)
  const isChatRoute = $derived(currentPath === '/chat' || currentPath.startsWith('/chat/'))

  // Deduplicate active jobs by ID and collapse duplicate jobs per staff role into one sprite + badge!
  const dedupedActiveJobs = $derived.by(() => {
    const byId = new Map<string, AiJobDTO>()
    for (const j of activeJobs) {
      if (j?.id && !byId.has(j.id)) byId.set(j.id, j)
    }
    return [...byId.values()]
  })

  const collapsedActiveGroups = $derived.by(() => {
    const byStaff = new Map<string, { primary: AiJobDTO; extraCount: number; staff: NomkinStaffMember }>()
    for (const job of dedupedActiveJobs) {
      const staff = staffForJobType(job.jobType)
      const existing = byStaff.get(staff.id)
      if (!existing) {
        byStaff.set(staff.id, { primary: job, extraCount: 0, staff })
      } else {
        existing.extraCount += 1
      }
    }
    return [...byStaff.values()]
  })

  const activeSig = $derived(dedupedActiveJobs.map((j) => j.id).sort().join(','))

  // Split collapsed active jobs into:
  // - anchoredActiveGroups (max 2 visible on-page beside their target anchor)
  // - dockedActiveJobs (when hidden/dismissed OR when current page has no anchor for that job!)
  const splitActive = $derived.by(() => {
    const anchored: Array<{
      primary: AiJobDTO
      extraCount: number
      staff: NomkinStaffMember
      anchor: { x: number; y: number }
    }> = []
    const docked: AiJobDTO[] = []

    const suppressed = idleSnoozed || (activeSig.length > 0 && dismissedActiveSig === activeSig)
    // Read `currentPath`, `vw`, `vh` so anchor detection recalculates cleanly on route/resize
    void currentPath
    void vw
    void vh

    for (let i = 0; i < collapsedActiveGroups.length; i++) {
      const g = collapsedActiveGroups[i]!
      if (suppressed || anchored.length >= 2) {
        docked.push(g.primary)
        continue
      }
      const target = findAnchorPointForJob(g.primary, i)
      if (target.anchored) {
        anchored.push({ ...g, anchor: { x: target.x, y: target.y } })
      } else {
        docked.push(g.primary)
      }
    }
    return { anchored, docked }
  })

  const visibleFailedJobs = $derived(
    failedJobs.filter((j) => !dismissedFailedIds.has(j.id)).slice(0, 1),
  )

  const celebrateAnchor = $derived.by(() => {
    if (visibleFailedJobs.length > 0 || !celebrateJob || idleSnoozed) return null
    void currentPath
    const target = findAnchorPointForJob(celebrateJob, 0)
    return target.anchored ? { job: celebrateJob, x: target.x, y: target.y } : null
  })

  // Celebrate briefly (2.5s) then clear back into calm Hearth Dock resting state
  $effect(() => {
    if (recentCompletedJob && recentCompletedJob.id !== lastCelebratedId) {
      lastCelebratedId = recentCompletedJob.id
      celebrateJob = recentCompletedJob
      playSfx('complete')
      if (celebrateTimer) clearTimeout(celebrateTimer)
      celebrateTimer = setTimeout(() => {
        celebrateJob = null
      }, CELEBRATE_DURATION_MS)
    }
  })

  // Move anchored actors only when anchored targets appear or change
  $effect(() => {
    const failed = visibleFailedJobs
    const anchored = splitActive.anchored
    const celeb = celebrateAnchor

    untrack(() => {
      let nextPositions: Record<string, ActorMotion> | null = null
      const ensure = () => {
        if (!nextPositions) nextPositions = { ...positions }
        return nextPositions
      }
      const moves: Array<{ key: string; target: { x: number; y: number } }> = []

      for (let i = 0; i < failed.length; i++) {
        const j = failed[i]!
        const key = `fail:${j.id}`
        const anchor = findAnchorPointForJob(j, i)
        const target = anchor.anchored ? anchor : dockOriginPoint(i)
        if (!positions[key] && !nextPositions?.[key]) {
          const origin = dockOriginPoint(i)
          ensure()[key] = { x: origin.x, y: origin.y, facing: 'left', walking: false, pinnedByUser: false }
          moves.push({ key, target })
        }
      }

      for (let i = 0; i < anchored.length; i++) {
        const item = anchored[i]!
        const key = `job:${item.primary.id}`
        if (!positions[key] && !nextPositions?.[key]) {
          const origin = dockOriginPoint(i)
          ensure()[key] = { x: origin.x, y: origin.y, facing: 'left', walking: false, pinnedByUser: false }
        }
        moves.push({ key, target: item.anchor })
      }

      if (celeb) {
        const key = `done:${celeb.job.id}`
        if (!positions[key] && !nextPositions?.[key]) {
          const inherited = positions[`job:${celeb.job.id}`]
          const pt = inherited ? { x: inherited.x, y: inherited.y } : { x: celeb.x, y: celeb.y }
          ensure()[key] = { x: pt.x, y: pt.y, facing: 'left', walking: false, pinnedByUser: false }
        }
      }

      if (nextPositions) {
        positions = nextPositions
      }
      for (const m of moves) {
        queueMicrotask(() => moveActor(m.key, m.target, true))
      }
    })
  })

  onMount(() => {
    try {
      idleSnoozed = window.localStorage.getItem(SNOOZE_KEY) === '1'
    } catch {
      idleSnoozed = false
    }

    const onSnoozeStorage = (ev: Event) => {
      const detail = (ev as CustomEvent<{ snoozed?: boolean }>).detail
      if (typeof detail?.snoozed === 'boolean') {
        idleSnoozed = detail.snoozed
        return
      }
      try {
        idleSnoozed = window.localStorage.getItem(SNOOZE_KEY) === '1'
      } catch {
        idleSnoozed = false
      }
    }
    window.addEventListener('nomkin:crew-snooze-changed', onSnoozeStorage)

    const onResize = () => {
      vw = window.innerWidth
      vh = window.innerHeight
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

    return () => {
      window.removeEventListener('nomkin:crew-snooze-changed', onSnoozeStorage)
      window.removeEventListener('resize', onResize)
      clearInterval(tickTimer)
    }
  })

  onDestroy(() => {
    if (celebrateTimer) clearTimeout(celebrateTimer)
    for (const t of walkStopTimers.values()) clearTimeout(t)
    walkStopTimers.clear()
  })

  function toggleSnooze() {
    idleSnoozed = !idleSnoozed
    try {
      window.localStorage.setItem(SNOOZE_KEY, idleSnoozed ? '1' : '0')
    } catch {
      // ignore storage errors
    }
  }

  function startDrag(key: string, e: PointerEvent) {
    if (e.button !== 0) return
    const cur = positions[key] ?? { ...dockOriginPoint(0), facing: 'left' as const, walking: false, pinnedByUser: false }
    try {
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    } catch {
      // ignore pointer capture failure
    }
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
    return staff.quips[0] ?? 'Working cleanly on your task…'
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
      case 'workout':
        return 'nomkin-anim-workout'
      case 'eating':
        return 'nomkin-anim-eating'
      case 'petted':
        return 'nomkin-anim-petted'
      case 'sleep':
        return 'nomkin-anim-sleep'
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
</script>

<!-- Full-Viewport Portaled Companion Layer (NEVER wanders aimlessly or covers inputs) -->
<div
  use:portalToBody
  aria-live="polite"
  aria-label="Nomkin crew live activity"
  class="pointer-events-none fixed inset-0 z-[45] overflow-hidden"
>
  <!-- 1. FAILED JOB ALERT (Plain-English Reason + Retry / Details / Dismiss) -->
  {#each visibleFailedJobs as job, idx (job.id)}
    {@const staff = staffForJobType(job.jobType)}
    {@const key = `fail:${job.id}`}
    {@const motion = positions[key] ?? { ...dockOriginPoint(idx), facing: 'left', walking: false, pinnedByUser: false }}
    {@const isDragged = dragState?.key === key && dragState.moved}
    {@const mood: NomkinMood = motion.walking ? 'walk' : 'oops'}
    <div
      class="pointer-events-auto fixed"
      style={`left:${motion.x}px;top:${motion.y}px;${isDragged ? '' : 'transition:left 0.9s cubic-bezier(0.34,1.15,0.64,1),top 0.9s cubic-bezier(0.34,1.15,0.64,1);'}`}
    >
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

        <p class="mt-1 text-[11px] font-semibold text-fg truncate">{humanizeJobTitle(job.title)}</p>
        <p class="mt-0.5 text-[11px] leading-snug text-danger break-words">{friendlyJobError(job.errorText)}</p>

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

      <div
        role="button"
        tabindex="0"
        title={`${staff.name} (${staff.role}) — drag to move`}
        onpointerdown={(e) => startDrag(key, e)}
        onpointermove={(e) => onDragMove(key, e)}
        onpointerup={(e) => endDrag(key, e, onOpenQueue)}
        onpointercancel={(e) => endDrag(key, e)}
        onkeydown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onOpenQueue?.()
        }}
        class="relative flex flex-col items-center select-none touch-none cursor-grab active:cursor-grabbing"
      >
        <div class={spriteAnimClass(mood, isDragged)}>
          <NomkinPixelSprite staff={staff.id} {mood} facing={motion.facing} size="md" class="drop-shadow-md" />
        </div>
      </div>
    </div>
  {/each}

  <!-- 2. ANCHORED ACTIVE JOBS (Perching beside exact food pills / timelines when visible!) -->
  {#each splitActive.anchored as item (item.primary.id)}
    {@const job = item.primary}
    {@const staff = item.staff}
    {@const key = `job:${job.id}`}
    {@const motion = positions[key] ?? { ...item.anchor, facing: 'left', walking: false, pinnedByUser: false }}
    {@const isDragged = dragState?.key === key && dragState.moved}
    {@const sec = elapsedSec(job)}
    {@const isSlow = sec >= 45}
    {@const mood: NomkinMood = motion.walking ? 'walk' : job.status === 'queued' ? 'think' : staff.defaultMood}
    <div
      class="pointer-events-auto fixed"
      style={`left:${motion.x}px;top:${motion.y}px;${isDragged ? '' : 'transition:left 0.9s cubic-bezier(0.34,1.15,0.64,1),top 0.9s cubic-bezier(0.34,1.15,0.64,1);'}`}
    >
      <div
        class={`absolute w-[min(18.5rem,calc(100vw-2rem))] rounded-2xl border bg-surface/96 p-2.5 shadow-xl backdrop-blur-md ${
          isSlow ? 'border-warning/60' : staff.bubbleAccent
        } ${bubblePlacementClasses(motion)}`}
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="text-xs font-extrabold text-fg">{staff.name}</span>
            {#if item.extraCount > 0}
              <span class="rounded-full bg-primary/15 px-1.5 py-0.25 text-[9px] font-bold text-primary">
                ×{item.extraCount + 1}
              </span>
            {/if}
            <span class="text-[10px] font-medium text-muted truncate">· {staff.role}</span>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <span class="font-mono text-[10px] font-semibold text-muted tabular-nums">{sec}s</span>
            <button
              type="button"
              onclick={() => (dismissedActiveSig = activeSig)}
              aria-label="Minimize to Hearth Dock"
              class="inline-flex h-5 w-5 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg cursor-pointer"
            >
              <X class="h-3 w-3" />
            </button>
          </div>
        </div>

        <p class="mt-0.5 text-xs font-medium leading-snug text-fg/95 break-words">
          {activeSpeechFor(job, staff)}
        </p>
        <p class="mt-0.5 text-[10px] text-muted truncate">{humanizeJobTitle(job.title)}</p>

        <div class="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-border/60">
          <div
            class={`h-full rounded-full bg-primary transition-[width] duration-700 ${job.status === 'queued' ? 'animate-pulse' : ''}`}
            style={`width:${Math.max(job.status === 'queued' ? 10 : 16, job.progressPct)}%`}
          ></div>
        </div>

        {#if isSlow || connectionStatus === 'reconnecting'}
          <div class="mt-2 flex items-center justify-between gap-2 border-t border-border/70 pt-1.5 text-[10px]">
            <span class="text-warning font-medium">
              {connectionStatus === 'reconnecting'
                ? 'Reconnecting to worker…'
                : 'Still working — feel free to browse'}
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
        {/if}
      </div>

      <div
        role="button"
        tabindex="0"
        title={`${staff.name} is working — click for Queue or drag to reposition`}
        onpointerdown={(e) => startDrag(key, e)}
        onpointermove={(e) => onDragMove(key, e)}
        onpointerup={(e) => endDrag(key, e, onOpenQueue)}
        onpointercancel={(e) => endDrag(key, e)}
        onkeydown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onOpenQueue?.()
        }}
        class="relative flex flex-col items-center select-none touch-none cursor-grab active:cursor-grabbing"
      >
        <div class={spriteAnimClass(mood, isDragged)}>
          <NomkinPixelSprite staff={staff.id} {mood} facing={motion.facing} size="md" class="drop-shadow-md" />
        </div>
      </div>
    </div>
  {/each}

  <!-- 3. BRIEF 2.5s CELEBRATION AT ANCHOR ON COMPLETION -->
  {#if celebrateAnchor}
    {@const doneStaff = staffForJobType(celebrateAnchor.job.jobType)}
    {@const key = `done:${celebrateAnchor.job.id}`}
    {@const motion = positions[key] ?? { x: celebrateAnchor.x, y: celebrateAnchor.y, facing: 'left', walking: false, pinnedByUser: false }}
    <div
      class="pointer-events-auto fixed"
      style={`left:${motion.x}px;top:${motion.y}px;transition:left 0.6s ease,top 0.6s ease;`}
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
          {celebrateAnchor.job.currentStep?.trim() || celebrateAnchor.job.summary?.trim() || 'All verified!'}
        </p>
      </div>

      <button
        type="button"
        onclick={() => {
          celebrateJob = null
          onOpenQueue?.()
        }}
        class="relative flex flex-col items-center select-none cursor-pointer nomkin-anim-celebrate"
      >
        <NomkinPixelSprite staff={doneStaff.id} mood="celebrate" size="md" class="drop-shadow-md" />
      </button>
    </div>
  {/if}

  <!-- 4. ACTIVE-ONLY FLOATING CORNER PILL (Rendered ONLY when background jobs have no on-page anchor; disappears when idle!) -->
  {#if splitActive.docked.length > 0 && !idleSnoozed}
    {@const leadJob = splitActive.docked[0]!}
    {@const leadStaff = staffForJobType(leadJob.jobType)}
    {@const leadSec = elapsedSec(leadJob)}
    <div
      class={`pointer-events-auto fixed z-[44] ${
        isChatRoute ? 'top-16 right-3 sm:right-4' : 'bottom-[5.25rem] right-3 md:bottom-4 md:right-4'
      }`}
    >
      <div class="flex items-center gap-2.5 rounded-2xl border border-primary/45 bg-surface/96 px-3 py-2 shadow-xl backdrop-blur-md">
        <button
          type="button"
          onclick={() => onOpenQueue?.()}
          title={`${leadStaff.name} · ${humanizeJobTitle(leadJob.title)}`}
          class="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
        >
          <NomkinPixelSprite staff={leadStaff.id} mood={leadStaff.defaultMood} size="xs" animate={true} />
          <div class="min-w-0 max-w-[11rem]">
            <div class="flex items-center gap-1.5">
              <span class="text-[11px] font-extrabold text-fg truncate">{leadStaff.name}</span>
              {#if dedupedActiveJobs.length > 1}
                <span class="rounded-full bg-primary/15 px-1.5 text-[9px] font-bold text-primary tabular-nums">
                  {dedupedActiveJobs.length}
                </span>
              {/if}
              <span class="font-mono text-[10px] text-muted tabular-nums">{leadSec}s</span>
            </div>
            <p class="text-[10px] text-muted truncate">
              {leadJob.currentStep?.trim() || humanizeJobTitle(leadJob.title)}
            </p>
          </div>
        </button>
        {#if onCancelJob && leadSec >= 30}
          <button
            type="button"
            onclick={() => onCancelJob(leadJob)}
            title="Cancel task"
            aria-label="Cancel background task"
            class="inline-flex h-6 w-6 items-center justify-center rounded-lg border border-border text-muted hover:border-danger/50 hover:text-danger cursor-pointer"
          >
            <Ban class="h-3 w-3" />
          </button>
        {/if}
        <button
          type="button"
          onclick={() => (dismissedActiveSig = activeSig)}
          aria-label="Hide floating indicator"
          title="Hide indicator (view anytime in Crew Queue)"
          class="inline-flex h-6 w-6 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg cursor-pointer"
        >
          <X class="h-3 w-3" />
        </button>
      </div>
    </div>
  {/if}
</div>
