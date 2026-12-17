<script lang="ts">
  import { onDestroy, onMount, untrack } from 'svelte'
  import { Badge, Button, Sheet } from '@meal-plan/ui'
  import {
    AlertTriangle,
    Ban,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    CircleDashed,
    ExternalLink,
    Loader2,
    Moon,
    RotateCcw,
    Sparkles,
    Volume2,
    VolumeX,
    X,
  } from '@lucide/svelte'
  import { appState } from '$lib/client/state.svelte'
  import { isSfxEnabled, playSfx, setSfxEnabled } from '$lib/client/nomkin-sfx'
  import {
    JOB_TYPE_LABELS,
    countJobs,
    isActiveJob,
    jobsApi,
    mergeJob,
    type AiJobDTO,
  } from '$lib/client/jobs-api'
  import { humanizeJobTitle, staffForJobType } from '$lib/client/nomkin-staff'
  import NomkinStage from '$lib/components/nomkin/NomkinStage.svelte'

  interface Props {
    /** Compact pill (icon-only when idle) for tight mobile headers. */
    compact?: boolean
    /** Optional explicit user ID (used on mobile shell where appState.user may not be hydrated). */
    userId?: string | null
  }

  let { compact = false, userId = null }: Props = $props()

  let open = $state(false)
  let jobs = $state<AiJobDTO[]>([])
  let lastCompletedJob = $state<AiJobDTO | null>(null)
  let connection = $state<'live' | 'reconnecting' | 'polling' | 'idle'>('idle')
  let expanded = $state<Record<string, boolean>>({})
  let busy = $state<Record<string, boolean>>({})
  let seenFailedIds = $state<Set<string>>(new Set())
  let now = $state(Date.now())
  let sfxOn = $state(false)
  let crewSnoozed = $state(false)

  onMount(() => {
    sfxOn = isSfxEnabled()
    try {
      crewSnoozed = window.localStorage.getItem('nomkin:crew-idle-snoozed:v1') === '1'
    } catch {
      crewSnoozed = false
    }
  })

  function toggleSfxSetting() {
    sfxOn = !sfxOn
    setSfxEnabled(sfxOn)
    if (sfxOn) playSfx('tap', true)
  }

  function toggleCrewSnoozeSetting() {
    crewSnoozed = !crewSnoozed
    try {
      window.localStorage.setItem('nomkin:crew-idle-snoozed:v1', crewSnoozed ? '1' : '0')
    } catch {
      // ignore storage error
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('nomkin:crew-snooze-changed', { detail: { snoozed: crewSnoozed } }))
    }
  }

  /** Jobs observed as active in this session — used to toast only on genuine transitions. */
  const watchedActive = new Set<string>()

  let unsubscribe: (() => void) | null = null
  let subscribedUserId: string | null = null
  let clock: ReturnType<typeof setInterval> | null = null

  const activeJobs = $derived(jobs.filter(isActiveJob))
  const recentJobs = $derived(jobs.filter((j) => !isActiveJob(j)).slice(0, 25))
  const counts = $derived(countJobs(jobs))
  const unseenFailures = $derived(recentJobs.filter((j) => j.status === 'failed' && !seenFailedIds.has(j.id)).length)
  /** Surface any failure that occurred within the last 10 minutes (or during this session) right on the live stage! */
  const stageFailedJobs = $derived.by(() => {
    const cutoff = now - 10 * 60_000
    return recentJobs.filter((j) => {
      if (j.status !== 'failed' || seenFailedIds.has(j.id)) return false
      const ts = new Date(j.completedAt ?? j.updatedAt).getTime()
      return Number.isFinite(ts) ? ts >= cutoff : true
    })
  })

  function notifyTransition(job: AiJobDTO) {
    if (isActiveJob(job)) {
      watchedActive.add(job.id)
      return
    }
    if (!watchedActive.has(job.id)) return
    watchedActive.delete(job.id)
    if (job.status === 'completed') {
      lastCompletedJob = job
      appState.pushToast(`${job.currentStep ?? 'Done'} — ${job.title}`, 'success', 5000)
    } else if (job.status === 'failed') {
      appState.pushToast(`Task failed: ${humanizeJobTitle(job.title)}`, 'warning', 6000)
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mealplan:job-finished', { detail: job }))
    }
  }

  function applySnapshot(list: AiJobDTO[]) {
    const byId = new Map<string, AiJobDTO>()
    for (const j of list) {
      if (!j?.id) continue
      const existing = byId.get(j.id)
      if (!existing || j.updatedAt >= existing.updatedAt) {
        byId.set(j.id, j)
      }
    }
    const deduped = [...byId.values()]
    for (const j of deduped) notifyTransition(j)
    jobs = deduped
  }

  function applyJob(job: AiJobDTO) {
    notifyTransition(job)
    jobs = mergeJob(jobs, job)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mealplan:job-updated', { detail: job }))
    }
  }

  function connect() {
    unsubscribe?.()
    unsubscribe = jobsApi.subscribe({
      onSnapshot: (data) => applySnapshot(data.jobs),
      onJob: applyJob,
      onStatus: (s) => (connection = s),
    })
  }

  function disconnect() {
    unsubscribe?.()
    unsubscribe = null
    jobs = []
    connection = 'idle'
    watchedActive.clear()
  }

  const effectiveUserId = $derived(userId ?? appState.user?.id ?? null)

  $effect(() => {
    const uid = effectiveUserId
    if (uid && uid !== subscribedUserId) {
      subscribedUserId = uid
      connect()
    } else if (!uid && subscribedUserId) {
      subscribedUserId = null
      disconnect()
    }
  })

  $effect(() => {
    const needsClock = open || stageFailedJobs.length > 0
    if (needsClock && !clock) {
      now = Date.now()
      clock = setInterval(() => (now = Date.now()), open ? 5000 : 15000)
    } else if (!needsClock && clock) {
      clearInterval(clock)
      clock = null
    }
    if (open) {
      const failedIds = jobs.filter((j) => j.status === 'failed').map((j) => j.id)
      const prev = untrack(() => seenFailedIds)
      if (failedIds.some((id) => !prev.has(id))) {
        seenFailedIds = new Set([...prev, ...failedIds])
      }
    }
  })

  onDestroy(() => {
    unsubscribe?.()
    if (clock) clearInterval(clock)
  })

  async function runAction(job: AiJobDTO, action: 'retry' | 'cancel' | 'dismiss') {
    busy = { ...busy, [job.id]: true }
    try {
      if (action === 'dismiss') {
        await jobsApi.dismiss(job.id)
        jobs = jobs.filter((j) => j.id !== job.id)
      } else {
        const updated = action === 'retry' ? await jobsApi.retry(job.id) : await jobsApi.cancel(job.id)
        applyJob(updated)
        if (action === 'retry') appState.pushToast(`Retrying: ${job.title}`, 'info', 2500)
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Job action failed', 'danger')
    } finally {
      const { [job.id]: _omit, ...rest } = busy
      busy = rest
    }
  }

  function plainSummary(raw: string | null): string {
    if (!raw) return ''
    return raw
      .replace(/[#*_`>]+/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
  }

  function timeAgo(iso: string | null): string {
    if (!iso) return ''
    const diff = Math.max(0, now - new Date(iso).getTime())
    const s = Math.round(diff / 1000)
    if (s < 45) return 'just now'
    const m = Math.round(s / 60)
    if (m < 60) return `${m}m ago`
    const h = Math.round(m / 60)
    if (h < 24) return `${h}h ago`
    return `${Math.round(h / 24)}d ago`
  }

  function elapsed(job: AiJobDTO): string {
    const start = job.startedAt ?? job.createdAt
    const end = job.completedAt ? new Date(job.completedAt).getTime() : now
    const s = Math.max(0, Math.round((end - new Date(start).getTime()) / 1000))
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
  }

  function linkLabel(job: AiJobDTO): string {
    switch (job.jobType) {
      case 'match_recipe_stores':
      case 'promote_recipe':
        return 'Open Recipe'
      case 'hunt_recipes':
        return 'Open Recipe Hunter'
    }
    switch (job.entityType ?? job.jobType) {
      case 'food_log':
      case 'solidify_log':
      case 'analyze_meal_photo':
        return 'View in Food Log'
      case 'product':
      case 'research_product':
        return 'Open Product Card'
      case 'store':
      case 'scout_stores':
      case 'scout_deals':
        return 'Open Stores'
      case 'recipe':
        return 'Open Recipe'
      case 'cookbook':
      case 'dish_family':
        return 'Open Cookbooks'
      default:
        return 'Open in Meals'
    }
  }

  function resolvedJobHref(job: AiJobDTO): string | null {
    if (job.jobType === 'match_recipe_stores' || job.jobType === 'promote_recipe') {
      return job.entityId ? `/meals/recipes/${encodeURIComponent(job.entityId)}` : (job.href ?? '/meals')
    }
    if (job.jobType === 'hunt_recipes') {
      return job.entityId ? `/meals?cookbook=${encodeURIComponent(job.entityId)}` : '/meals?tab=hunt'
    }
    if (job.entityType === 'recipe' && job.entityId) {
      return `/meals/recipes/${encodeURIComponent(job.entityId)}`
    }
    return job.href
  }
</script>

{#if effectiveUserId}
  <button
    type="button"
    onclick={() => (open = true)}
    aria-label={counts.active > 0 ? `${counts.active} tasks running — open activity` : 'Open activity'}
    title="Activity"
    class={`relative inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
      counts.active > 0
        ? 'border-primary/40 bg-sidebar-accent text-sidebar-accent-fg shadow-xs'
        : 'border-border bg-surface-raised text-muted hover:bg-hover hover:text-fg'
    }`}
  >
    {#if counts.active > 0}
      <Loader2 class="h-3.5 w-3.5 animate-spin text-primary" />
      <span class="tabular-nums">{counts.active}<span class={compact ? 'sr-only' : ''}> {counts.active === 1 ? 'Task' : 'Tasks'}</span></span>
    {:else}
      <CheckCircle2 class="h-3.5 w-3.5 text-success" />
      <span class={compact ? 'sr-only' : 'hidden sm:inline'}>Activity</span>
    {/if}
    {#if unseenFailures > 0}
      <span class="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-surface bg-danger" aria-hidden="true"></span>
    {/if}
  </button>

  <Sheet
    bind:open
    side="right"
    title="Activity"
    description="Lookups, photo scans, and meal plans running in the background."
    class="sm:w-[26rem]"
  >
    {#snippet headerExtra()}
      <div class="flex items-center gap-2">
        <span class="inline-flex items-center gap-1.5 text-[11px] text-muted">
          <span
            class={`h-1.5 w-1.5 rounded-full ${connection === 'live' ? 'bg-success animate-pulse' : connection === 'polling' ? 'bg-warning' : 'bg-border'}`}
          ></span>
          {connection === 'live' ? 'Live' : connection === 'polling' ? 'Auto-refresh' : connection === 'reconnecting' ? 'Reconnecting…' : 'Offline'}
        </span>
        <button
          type="button"
          onclick={toggleSfxSetting}
          title={sfxOn ? 'Mute 8-bit crew SFX' : 'Enable 8-bit crew SFX'}
          aria-label={sfxOn ? 'Mute sound effects' : 'Enable sound effects'}
          class="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border text-muted hover:bg-hover hover:text-fg cursor-pointer"
        >
          {#if sfxOn}
            <Volume2 class="h-3.5 w-3.5 text-primary" />
          {:else}
            <VolumeX class="h-3.5 w-3.5" />
          {/if}
        </button>
        <button
          type="button"
          onclick={toggleCrewSnoozeSetting}
          title={crewSnoozed ? 'Show live crew animations' : 'Hide live crew pop-ups'}
          aria-label={crewSnoozed ? 'Show live crew animations' : 'Hide live crew pop-ups'}
          class="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border text-muted hover:bg-hover hover:text-fg cursor-pointer"
        >
          <Moon class={`h-3.5 w-3.5 ${crewSnoozed ? 'text-xp' : ''}`} />
        </button>
      </div>
    {/snippet}

    <div class="space-y-5">
      <!-- Active Jobs -->
      <section class="space-y-2">
        <h3 class="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted">
          <span>Active</span>
          {#if counts.active > 0}<Badge tone="primary">{counts.active}</Badge>{/if}
        </h3>

        {#if activeJobs.length === 0}
          <div class="flex items-center gap-2.5 rounded-xl border border-dashed border-border px-3 py-4 text-xs text-muted">
            <Sparkles class="h-4 w-4 text-primary shrink-0" />
            <span>Nothing running right now. Quick logs, product research and store scans show up here live.</span>
          </div>
        {:else}
          {#each activeJobs as job, idx (`${job.id}-${idx}`)}
            {@const isOpen = expanded[job.id] ?? false}
            <article class="rounded-xl border border-primary/25 bg-surface-raised p-3 space-y-2.5 shadow-2xs">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-semibold text-fg" title={job.title}>{humanizeJobTitle(job.title)}</p>
                  <p class="text-[11px] text-muted">
                    {staffForJobType(job.jobType).name} · {JOB_TYPE_LABELS[job.jobType]} · {job.status === 'queued' ? 'Queued' : elapsed(job)}
                    {#if job.attempts > 1}· attempt {job.attempts}{/if}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  class="h-7 px-2 text-[11px]"
                  disabled={busy[job.id]}
                  onclick={() => runAction(job, 'cancel')}
                  title="Cancel this job"
                >
                  <Ban class="h-3 w-3" /> Cancel
                </Button>
              </div>

              <div class="space-y-1">
                <div class="h-1.5 w-full overflow-hidden rounded-full bg-border/60">
                  <div
                    class={`h-full rounded-full bg-primary transition-[width] duration-700 ease-out ${job.status === 'queued' ? 'animate-pulse' : ''}`}
                    style={`width: ${Math.max(job.status === 'queued' ? 4 : 8, job.progressPct)}%`}
                  ></div>
                </div>
                <div class="flex items-center justify-between gap-2 text-[11px]">
                  <span class="flex min-w-0 items-center gap-1.5 text-fg">
                    {#if job.status === 'queued'}
                      <CircleDashed class="h-3 w-3 shrink-0 text-muted" />
                    {:else}
                      <Loader2 class="h-3 w-3 shrink-0 animate-spin text-primary" />
                    {/if}
                    <span class="truncate">{job.currentStep ?? 'Working…'}</span>
                  </span>
                  <span class="tabular-nums text-muted shrink-0">{job.progressPct}%</span>
                </div>
              </div>

              {#if job.steps.length > 0}
                <button
                  type="button"
                  class="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline cursor-pointer"
                  onclick={() => (expanded = { ...expanded, [job.id]: !isOpen })}
                >
                  {#if isOpen}<ChevronDown class="h-3 w-3" />{:else}<ChevronRight class="h-3 w-3" />{/if}
                  {isOpen ? 'Hide steps' : `Show ${job.steps.length} steps`}
                </button>
                {#if isOpen}
                  {@render stepTimeline(job)}
                {/if}
              {/if}
            </article>
          {/each}
        {/if}
      </section>

      <!-- Recent Jobs -->
      <section class="space-y-2">
        <h3 class="text-[11px] font-semibold uppercase tracking-wider text-muted">Recent</h3>
        {#if recentJobs.length === 0}
          <p class="px-1 text-xs text-muted">No finished jobs yet.</p>
        {:else}
          {#each recentJobs as job, idx (`${job.id}-${idx}`)}
            {@const isOpen = expanded[job.id] ?? false}
            {@const targetHref = resolvedJobHref(job)}
            <article class="group rounded-xl border border-border bg-surface p-3 space-y-1.5">
              <div class="flex items-start gap-2.5">
                <div class="mt-0.5 shrink-0">
                  {#if job.status === 'completed'}
                    <CheckCircle2 class="h-4 w-4 text-success" />
                  {:else if job.status === 'failed'}
                    <AlertTriangle class="h-4 w-4 text-danger" />
                  {:else}
                    <Ban class="h-4 w-4 text-muted" />
                  {/if}
                </div>
                <div class="min-w-0 flex-1">
                  <p class="truncate text-xs font-semibold text-fg" title={job.title}>{humanizeJobTitle(job.title)}</p>
                  {#if job.status === 'failed' && job.errorText}
                    <p class="line-clamp-2 text-[11px] text-danger">{job.errorText}</p>
                  {:else if job.status === 'completed'}
                    <p class="line-clamp-2 text-[11px] text-muted">{job.currentStep}{job.summary ? ` · ${plainSummary(job.summary)}` : ''}</p>
                  {:else}
                    <p class="text-[11px] text-muted">Canceled</p>
                  {/if}
                  <p class="mt-0.5 text-[10px] text-muted">
                    {JOB_TYPE_LABELS[job.jobType]} · {timeAgo(job.completedAt ?? job.updatedAt)}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Dismiss job"
                  title="Dismiss"
                  disabled={busy[job.id]}
                  onclick={() => runAction(job, 'dismiss')}
                  class="shrink-0 rounded-md p-1 text-muted opacity-60 hover:bg-hover hover:text-fg group-hover:opacity-100 cursor-pointer"
                >
                  <X class="h-3.5 w-3.5" />
                </button>
              </div>

              <div class="flex flex-wrap items-center gap-1.5 pl-6.5">
                {#if job.status === 'completed' && targetHref}
                  <a
                    href={targetHref}
                    onclick={() => (open = false)}
                    class="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-surface-raised px-2 text-[11px] font-medium text-primary hover:bg-hover"
                  >
                    <ExternalLink class="h-3 w-3" /> {linkLabel(job)}
                  </a>
                {/if}
                {#if job.status !== 'completed'}
                  <Button
                    size="sm"
                    variant="secondary"
                    class="h-7 px-2 text-[11px]"
                    disabled={busy[job.id]}
                    onclick={() => runAction(job, 'retry')}
                  >
                    {#if busy[job.id]}<Loader2 class="h-3 w-3 animate-spin" />{:else}<RotateCcw class="h-3 w-3" />{/if}
                    Retry
                  </Button>
                {/if}
                {#if job.steps.length > 0}
                  <button
                    type="button"
                    class="inline-flex h-7 items-center gap-1 px-1 text-[11px] text-muted hover:text-fg cursor-pointer"
                    onclick={() => (expanded = { ...expanded, [job.id]: !isOpen })}
                  >
                    {#if isOpen}<ChevronDown class="h-3 w-3" />{:else}<ChevronRight class="h-3 w-3" />{/if}
                    Steps
                  </button>
                {/if}
              </div>
              {#if isOpen}
                <div class="pl-6.5">{@render stepTimeline(job)}</div>
              {/if}
            </article>
          {/each}
        {/if}
      </section>
    </div>
  </Sheet>

  <!-- Global Live Roaming Crew Stage (Portaled directly to document.body — never clipped!) -->
  <NomkinStage
    {activeJobs}
    failedJobs={stageFailedJobs}
    recentCompletedJob={lastCompletedJob}
    connectionStatus={connection}
    onOpenQueue={() => (open = true)}
    onRetryJob={(job) => void runAction(job, 'retry')}
    onCancelJob={(job) => void runAction(job, 'cancel')}
    onDismissJob={(job) => {
      seenFailedIds = new Set([...seenFailedIds, job.id])
    }}
  />
{/if}

{#snippet stepTimeline(job: AiJobDTO)}
  <ol class="relative space-y-2 border-l border-border pl-3.5 ml-1">
    {#each job.steps as step, i (`${step.at}-${i}`)}
      <li class="relative">
        <span
          class={`absolute -left-[1.1rem] top-1 h-2 w-2 rounded-full ring-2 ring-surface ${
            step.status === 'done' ? 'bg-success' : step.status === 'error' ? 'bg-danger' : 'bg-primary animate-pulse'
          }`}
        ></span>
        <p class={`text-[11px] font-medium ${step.status === 'error' ? 'text-danger' : 'text-fg'}`}>{step.label}</p>
        {#if step.detail}
          <p class="text-[10px] leading-snug text-muted break-words">{step.detail}</p>
        {/if}
      </li>
    {/each}
  </ol>
{/snippet}
