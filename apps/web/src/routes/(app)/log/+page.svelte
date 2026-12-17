<script lang="ts">
  import { onDestroy } from 'svelte'
  import { page } from '$app/state'
  import { Badge, Button } from '@meal-plan/ui'
  import {
    ChevronLeft,
    ChevronRight,
    Loader2,
    Plus,
    RefreshCw,
    Sprout,
  } from '@lucide/svelte'
  import { api } from '$lib/client/api'
  import {
    fetchDayLogsWithItems,
    fetchSingleFoodLog,
    type FoodLogWithItemsDTO,
    type HydratedDayLogsResponse,
  } from '$lib/client/meal-breakdown-api'
  import { appState, shiftIsoDate, todayIso } from '$lib/client/state.svelte'
  import AddFoodModal, { type AddFoodMode } from '$lib/components/log/AddFoodModal.svelte'
  import DayTimeline, { type TimelineEntry } from '$lib/components/log/DayTimeline.svelte'
  import LogDetailModal from '$lib/components/log/LogDetailModal.svelte'
  import SaveMealToCookbookModal from '$lib/components/log/SaveMealToCookbookModal.svelte'
  import PromoteToGlobalModal from '$lib/components/cookbooks/PromoteToGlobalModal.svelte'

  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
  const initialDateParam = page.url.searchParams.get('date')
  let selectedDate = $state(initialDateParam && ISO_DATE.test(initialDateParam) ? initialDateParam : todayIso())
  let pendingFocusId = $state<string | null>(page.url.searchParams.get('focus'))

  let dayData = $state<HydratedDayLogsResponse | null>(null)
  let dayWorkouts = $state<Array<{ id: string; title: string; category: string; durationMinutes: number; caloriesBurnedEst?: number | null }>>([])
  let dayHabits = $state<Array<{ id: string; title: string; category: string; completedToday: boolean; xpValue?: number }>>([])
  let loading = $state(true)

  // Add Food Modal state
  let addModalOpen = $state(false)
  let addModalTime = $state<string | null>(null)
  let addModalMode = $state<AddFoodMode>('describe')

  // Detail / Breakdown Modal state (keyed by ID so polling keeps it fresh)
  let selectedLogId = $state<string | null>(null)

  // Cookbook & Promote modals
  let saveToCookbookOpen = $state(false)
  let saveToCookbookLog = $state<FoodLogWithItemsDTO | null>(null)
  let promoteOpen = $state(false)
  let promoteRecipeId = $state<string | null>(null)
  let promoteRecipeTitle = $state('')

  const logs = $derived<FoodLogWithItemsDTO[]>(dayData?.logs ?? [])
  const selectedLog = $derived<FoodLogWithItemsDTO | null>(
    selectedLogId ? (logs.find((l) => l.id === selectedLogId) ?? null) : null,
  )

  const totals = $derived.by(() => {
    const t = logs.reduce(
      (acc, l) => {
        acc.calories += Number(l.calories) || 0
        acc.proteinG += Number(l.proteinG) || 0
        acc.carbsG += Number(l.carbsG) || 0
        acc.fatG += Number(l.fatG) || 0
        acc.fiberG += Number(l.fiberG) || 0
        return acc
      },
      { calories: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0 },
    )
    return {
      calories: Math.round(t.calories),
      proteinG: Math.round(t.proteinG * 10) / 10,
      carbsG: Math.round(t.carbsG * 10) / 10,
      fatG: Math.round(t.fatG * 10) / 10,
      fiberG: Math.round(t.fiberG * 10) / 10,
    }
  })

  const targets = $derived(
    dayData?.target ?? {
      calories: appState.activeMember?.dailyCalorieTarget ?? 2000,
      proteinG: appState.activeMember?.dailyProteinTargetG ?? 150,
      carbsG: appState.activeMember?.dailyCarbsTargetG ?? 200,
      fatG: appState.activeMember?.dailyFatTargetG ?? 65,
      fiberG: appState.activeMember?.dailyFiberTargetG ?? 32,
    },
  )

  const pendingCount = $derived(
    logs.filter((l) => l.enrichmentStatus === 'queued' || l.enrichmentStatus === 'researching').length,
  )

  let loadSeq = 0
  let lastLoadedAt = 0
  async function loadDay(silent = false) {
    const seq = ++loadSeq
    if (!silent) loading = true
    try {
      const res = await fetchDayLogsWithItems(selectedDate, appState.activeMemberId)
      if (seq !== loadSeq) return
      lastLoadedAt = Date.now()
      dayData = res
      appState.pendingSolidifyCount = res.pendingQueueCount
      const mid = appState.activeMemberId ?? res.memberId
      if (mid) {
        const qs = `memberId=${encodeURIComponent(mid)}&date=${encodeURIComponent(selectedDate)}`
        Promise.all([fetch(`/api/workouts?${qs}`), fetch(`/api/habits?${qs}`)])
          .then(async ([wR, hR]) => {
            if (seq !== loadSeq) return
            if (wR.ok) {
              const wd = await wR.json()
              dayWorkouts = wd.sessions ?? []
            }
            if (hR.ok) {
              const hd = await hR.json()
              dayHabits = hd.habits ?? []
            }
          })
          .catch(() => {})
      }
      if (selectedLogId && !res.logs.some((l) => l.id === selectedLogId)) {
        selectedLogId = null
      }
      if (pendingFocusId) {
        const hit = res.logs.find((l) => l.id === pendingFocusId)
        if (hit) {
          selectedLogId = hit.id
          pendingFocusId = null
        }
      }
    } catch (err) {
      if (seq === loadSeq && !silent) {
        appState.pushToast(err instanceof Error ? err.message : 'Failed to load food log', 'danger')
      }
    } finally {
      if (seq === loadSeq) loading = false
    }
  }

  async function handleStaleLog(logId: string, kind: 'log' | 'item') {
    if (kind === 'item') {
      try {
        const fresh = await fetchSingleFoodLog(logId)
        applyUpdatedLog(fresh)
        appState.pushToast('Refreshed meal breakdown with latest items.', 'info')
        return
      } catch {
        // Fall through to full day reload if parent log is also gone
      }
    }
    await loadDay(true)
    const stillExists = Boolean(dayData?.logs.some((l) => l.id === logId))
    if (!stillExists) {
      if (selectedLogId === logId) selectedLogId = null
      appState.pushToast('That food log entry was updated or removed — refreshed your timeline.', 'info')
    } else {
      appState.pushToast('Refreshed your food log.', 'info')
    }
  }

  $effect(() => {
    void selectedDate
    void appState.activeMemberId
    void loadDay()
  })

  // Live poll while any entry is queued or researching
  let pollTimer: ReturnType<typeof setInterval> | null = null
  $effect(() => {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (pendingCount > 0) {
      pollTimer = setInterval(() => void loadDay(true), 3500)
    }
  })

  $effect(() => {
    if (typeof window === 'undefined') return
    const onJobFinished = (event: Event) => {
      const detail = (event as CustomEvent<{ jobType?: string }>).detail
      if (!detail?.jobType || detail.jobType === 'solidify_log' || detail.jobType === 'analyze_meal_photo') {
        void loadDay(true)
      }
    }
    const onTabReturn = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastLoadedAt > 4000) {
        void loadDay(true)
      }
    }
    window.addEventListener('mealplan:job-finished', onJobFinished)
    window.addEventListener('focus', onTabReturn)
    document.addEventListener('visibilitychange', onTabReturn)
    return () => {
      window.removeEventListener('mealplan:job-finished', onJobFinished)
      window.removeEventListener('focus', onTabReturn)
      document.removeEventListener('visibilitychange', onTabReturn)
    }
  })

  onDestroy(() => {
    if (pollTimer) clearInterval(pollTimer)
  })

  function openAddModal(timeHHMM: string | null = null, mode: AddFoodMode = 'describe') {
    addModalTime = timeHHMM
    addModalMode = mode
    addModalOpen = true
  }

  function applyUpdatedLog(updated: FoodLogWithItemsDTO) {
    if (!dayData) return
    const exists = dayData.logs.some((l) => l.id === updated.id)
    const nextLogs = exists
      ? dayData.logs.map((l) => (l.id === updated.id ? updated : l))
      : [...dayData.logs, updated]
    dayData = { ...dayData, logs: nextLogs }
  }

  function handleSelectTimelineLog(entry: TimelineEntry) {
    selectedLogId = entry.id
  }

  function openSaveToCookbook(log: FoodLogWithItemsDTO) {
    saveToCookbookLog = log
    saveToCookbookOpen = true
  }

  function handleSavedToCookbook(recipe: { id: string; title: string }) {
    void loadDay(true)
    promoteRecipeId = recipe.id
    promoteRecipeTitle = recipe.title
  }

  function handlePromoteRequested(recipeId: string) {
    promoteRecipeId = recipeId
    promoteOpen = true
  }

  const formattedDateHeading = $derived.by(() => {
    const [y, m, d] = selectedDate.split('-').map(Number)
    const dt = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1)
    return dt.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  })

  function pct(val: number, target: number): number {
    if (!target || target <= 0) return 0
    return Math.min(100, Math.round((val / target) * 100))
  }
</script>

<div class="space-y-4 sm:space-y-5">
  <!-- Compact Date Navigator + Primary "+ Log Food" Action -->
  <div class="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-border bg-surface p-3 sm:p-3.5 nk-card">
    <div class="flex flex-wrap items-center gap-1.5 sm:gap-2">
      <Button size="sm" variant="secondary" onclick={() => (selectedDate = shiftIsoDate(selectedDate, -1))}>
        <ChevronLeft class="h-4 w-4" />
        <span class="hidden sm:inline">Prev</span>
      </Button>
      <input
        type="date"
        aria-label="Log date"
        bind:value={selectedDate}
        class="h-8 rounded-xl border border-input bg-surface-raised px-2.5 text-xs font-semibold text-fg focus:border-primary focus:outline-none"
      />
      <Button
        size="sm"
        variant={selectedDate === todayIso() ? 'primary' : 'outline'}
        onclick={() => (selectedDate = todayIso())}
      >
        Today
      </Button>
      <Button size="sm" variant="secondary" onclick={() => (selectedDate = shiftIsoDate(selectedDate, 1))}>
        <span class="hidden sm:inline">Next</span>
        <ChevronRight class="h-4 w-4" />
      </Button>
    </div>

    <div class="flex items-center gap-2">
      <span class="hidden md:inline text-xs font-semibold text-muted">{formattedDateHeading}</span>
      <Button size="sm" variant="ghost" onclick={() => loadDay()} disabled={loading} title="Refresh day">
        <RefreshCw class={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
      </Button>
      <Button size="sm" variant="primary" onclick={() => openAddModal(null, 'describe')}>
        <Plus class="h-4 w-4" /> Add Food
      </Button>
    </div>
  </div>

  <!-- Active Member Daily Macro Summary Bar -->
  <div
    class={`rounded-2xl border p-3.5 sm:p-4 nk-card space-y-3 ${
      appState.isKidProfile ? 'border-success/35 bg-success/10' : 'border-border bg-surface'
    }`}
  >
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <h2 class="text-sm font-extrabold tracking-tight text-fg">
          {appState.activeMember?.displayName ?? 'Active Family Member'}
        </h2>
        {#if appState.isKidProfile}
          <Badge tone="success"><Sprout class="h-3 w-3" /> Growth Mode</Badge>
        {:else}
          <Badge tone="primary">{selectedDate === todayIso() ? 'Today' : formattedDateHeading}</Badge>
        {/if}
        {#if pendingCount > 0}
          <Badge tone="xp">
            <Loader2 class="h-3 w-3 animate-spin" /> {pendingCount} researching
          </Badge>
        {/if}
      </div>

      <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums">
        {#if !appState.isKidProfile}
          <span>
            <strong class="text-base font-extrabold text-fg">{totals.calories}</strong>
            <span class="text-muted"> / {targets.calories} kcal</span>
          </span>
        {/if}
        <span><strong class="font-bold text-macro-protein">{totals.proteinG}g</strong> <span class="text-muted">P</span></span>
        <span><strong class="font-bold text-macro-carbs">{totals.carbsG}g</strong> <span class="text-muted">C</span></span>
        <span><strong class="font-bold text-macro-fat">{totals.fatG}g</strong> <span class="text-muted">F</span></span>
        <span><strong class="font-bold text-macro-fiber">{totals.fiberG}g</strong> <span class="text-muted">Fib</span></span>
      </div>
    </div>

    {#if !appState.isKidProfile}
      <div class="h-2 w-full overflow-hidden rounded-full bg-surface-raised border border-border">
        <div
          class="h-full rounded-full bg-primary transition-all duration-500"
          style={`width: ${pct(totals.calories, targets.calories)}%`}
        ></div>
      </div>
    {/if}
  </div>

  <!-- Top-Down Chronological Day Timeline -->
  {#if loading && !dayData}
    <div class="flex items-center justify-center gap-2 py-16 text-xs text-muted">
      <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading your day…
    </div>
  {:else}
    <DayTimeline
      {logs}
      {selectedDate}
      isPediatric={appState.isKidProfile}
      {selectedLogId}
      workouts={dayWorkouts}
      habits={dayHabits}
      onAddAtTime={(hhmm) => openAddModal(hhmm, 'describe')}
      onSelectLog={handleSelectTimelineLog}
    />
  {/if}
</div>

<!-- Unified Responsive Add Food Modal (Full-screen on mobile, centered modal on desktop) -->
<AddFoodModal
  bind:open={addModalOpen}
  logDate={selectedDate}
  initialTime={addModalTime}
  initialMode={addModalMode}
  memberId={appState.activeMemberId}
  householdId={appState.household?.id ?? null}
  sttReady={appState.sttReady}
  chatReady={appState.chatReady}
  dinnerwareProfiles={appState.household?.dinnerwareProfiles ?? []}
  onclose={() => (addModalOpen = false)}
  onsaved={() => void loadDay(true)}
  ontoast={(msg, tone) => appState.pushToast(msg, tone)}
/>

<!-- Responsive Food Pill Detail / Breakdown Modal -->
<LogDetailModal
  log={selectedLog}
  isPediatric={appState.isKidProfile}
  onclose={() => (selectedLogId = null)}
  onupdated={(updated) => {
    applyUpdatedLog(updated)
    void loadDay(true)
  }}
  ondeleted={() => {
    selectedLogId = null
    void loadDay(true)
  }}
  onstalelog={(logId, kind) => void handleStaleLog(logId, kind)}
  onsavetocookbook={openSaveToCookbook}
  ontoast={(msg, tone) => appState.pushToast(msg, tone)}
/>

<SaveMealToCookbookModal
  open={saveToCookbookOpen}
  log={saveToCookbookLog}
  onclose={() => {
    saveToCookbookOpen = false
    saveToCookbookLog = null
  }}
  onSaved={handleSavedToCookbook}
  onPromoteRequested={handlePromoteRequested}
/>

<PromoteToGlobalModal
  open={promoteOpen}
  recipeId={promoteRecipeId}
  recipeTitle={promoteRecipeTitle}
  onclose={() => {
    promoteOpen = false
    promoteRecipeId = null
  }}
  onpromoted={() => void loadDay(true)}
/>
