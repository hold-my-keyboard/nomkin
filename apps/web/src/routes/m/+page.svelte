<script lang="ts">
  import {
    Calendar,
    Check,
    ChevronLeft,
    ChevronRight,
    Coins,
    Flame,
    Heart,
    Loader2,
    Plus,
    RefreshCw,
    Sprout,
    WifiOff,
  } from '@lucide/svelte'
  import { Badge, Button, Card, MacroRing } from '@meal-plan/ui'
  import { api as webApi } from '$lib/client/api'
  import { fetchDayLogsWithItems } from '$lib/client/meal-breakdown-api'
  import { playSfx } from '$lib/client/nomkin-sfx'
  import { appState } from '$lib/client/state.svelte'
  import type { NomkinMood } from '$lib/client/nomkin-staff'
  import AddFoodModal, { type AddFoodMode } from '$lib/components/log/AddFoodModal.svelte'
  import DayTimeline, { type TimelineEntry } from '$lib/components/log/DayTimeline.svelte'
  import PromoteToGlobalModal from '$lib/components/cookbooks/PromoteToGlobalModal.svelte'
  import NomkinPixelSprite from '$lib/components/nomkin/NomkinPixelSprite.svelte'
  import {
    computeTotals,
    formatFriendlyDate,
    shiftDateString,
    toLocalDateString,
  } from './_lib/api'
  import { useMobileShell } from './_lib/context.svelte'
  import type { DailyMacroTotals, FoodLogItem } from './_lib/types'
  import LogEditSheet from './_components/LogEditSheet.svelte'

  const shell = useMobileShell()

  let todayIso = $state(toLocalDateString())
  const yesterdayIso = $derived(shiftDateString(todayIso, -1))
  const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

  function goToDate(next: string) {
    if (!ISO_DATE_RE.test(next)) return
    selectedDate = next
  }

  $effect(() => {
    if (typeof document === 'undefined') return
    const refreshToday = () => {
      const now = toLocalDateString()
      if (now !== todayIso) todayIso = now
    }
    document.addEventListener('visibilitychange', refreshToday)
    window.addEventListener('focus', refreshToday)
    return () => {
      document.removeEventListener('visibilitychange', refreshToday)
      window.removeEventListener('focus', refreshToday)
    }
  })

  let selectedDate = $state(toLocalDateString())
  let logs = $state<FoodLogItem[]>([])
  let targets = $state({
    calories: 2000,
    proteinG: 140,
    carbsG: 200,
    fatG: 65,
    fiberG: 30,
  })
  let loadingLogs = $state(false)
  let loadError = $state<string | null>(null)

  // Full-screen Add Food modal
  let addModalOpen = $state(false)
  let addModalTime = $state<string | null>(null)
  let addModalMode = $state<AddFoodMode>('describe')

  // Full-screen Edit/Breakdown sheet
  let editingItemId = $state<string | null>(null)
  let promoteOpen = $state(false)
  let promoteRecipeId = $state<string | null>(null)
  let promoteRecipeTitle = $state('')

  // Mobile Companion, Usuals & Habits Strip state
  let companionMini = $state<{
    companionName: string
    level: number
    coins: number
    mood: string
    equippedAccessory: string | null
    bestStreak: number
  } | null>(null)
  let mUsuals = $state<
    Array<{
      key: string
      title: string
      mealSlot: 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink'
      productId: string | null
      recipeId: string | null
      servings: number
      grams: number | null
      calories: number
      proteinG: number
      carbsG: number
      fatG: number
      fiberG: number
      addedSugarG: number
      sodiumMg: number
    }>
  >([])
  let mHabits = $state<Array<{ id: string; title: string; category: string; completedToday: boolean; xpValue: number }>>([])
  let petActive = $state(false)

  async function refreshMobilePulse() {
    const mid = shell.activeMember?.id
    if (!mid || !shell.online) return
    const qs = `memberId=${encodeURIComponent(mid)}`
    try {
      const [cRes, uRes, hRes] = await Promise.all([
        fetch(`/api/companion?${qs}`),
        fetch(`/api/logs/usuals?${qs}&limit=6`),
        fetch(`/api/habits?${qs}&date=${encodeURIComponent(selectedDate)}`),
      ])
      if (cRes.ok) {
        const d = await cRes.json()
        if (d.profile) {
          companionMini = {
            companionName: d.profile.companionName,
            level: d.profile.level,
            coins: d.profile.coins,
            mood: d.profile.mood,
            equippedAccessory: d.profile.equippedAccessory,
            bestStreak: d.bestStreak ?? 0,
          }
        }
      }
      if (uRes.ok) {
        const d = await uRes.json()
        mUsuals = d.usuals ?? []
      }
      if (hRes.ok) {
        const d = await hRes.json()
        mHabits = d.habits ?? []
      }
    } catch {
      // non-fatal offline fallback
    }
  }

  $effect(() => {
    void shell.activeMember?.id
    void selectedDate
    void refreshMobilePulse()
  })

  async function tapMobilePet() {
    if (!shell.activeMember?.id) return
    petActive = true
    playSfx('pet')
    setTimeout(() => (petActive = false), 1400)
    const res = await fetch('/api/companion/interact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'pet', memberId: shell.activeMember.id }),
    })
    if (res.ok) await refreshMobilePulse()
  }

  async function tapMobileUsual(u: (typeof mUsuals)[number]) {
    if (!shell.activeMember?.id) return
    await webApi.createLog({
      memberId: shell.activeMember.id,
      logDate: selectedDate,
      mealSlot: u.mealSlot,
      title: u.title,
      productId: u.productId,
      recipeId: u.recipeId,
      servings: u.servings,
      grams: u.grams,
      calories: u.calories,
      proteinG: u.proteinG,
      carbsG: u.carbsG,
      fatG: u.fatG,
      fiberG: u.fiberG,
      addedSugarG: u.addedSugarG,
      sodiumMg: u.sodiumMg,
      captureMethod: 'manual',
    })
    playSfx('complete')
    appState.pushToast(`Logged "${u.title}" (+15 XP)`, 'success', 2000)
    await Promise.all([loadDay(true), refreshMobilePulse()])
  }

  async function tapMobileHabit(h: (typeof mHabits)[number]) {
    if (!shell.activeMember?.id) return
    const res = await fetch(`/api/habits/${encodeURIComponent(h.id)}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId: shell.activeMember.id, date: selectedDate }),
    })
    if (res.ok) {
      playSfx('complete')
      await refreshMobilePulse()
    }
  }

  const isViewingPast = $derived(selectedDate < todayIso)
  const isViewingToday = $derived(selectedDate === todayIso)
  const isViewingYesterday = $derived(selectedDate === yesterdayIso)

  const offlineDayItems = $derived.by<FoodLogItem[]>(() => {
    const memberId = shell.activeMember?.id ?? ''
    return shell.offlineQueue
      .filter((q) => q.logDate === selectedDate && (!memberId || !q.memberId || q.memberId === memberId))
      .map((q) => ({
        id: q.localId,
        _offlineLocalId: q.localId,
        memberId: q.memberId || memberId,
        logDate: q.logDate,
        mealSlot: q.mealSlot,
        title: q.title,
        rawInputText: q.rawInputText,
        captureMethod: q.captureMethod,
        enrichmentStatus: 'queued' as const,
        servings: 1,
        grams: null,
        calories: 0,
        proteinG: 0,
        carbsG: 0,
        fatG: 0,
        fiberG: 0,
        addedSugarG: 0,
        sodiumMg: 0,
        loggedAt: q.createdAt,
      }))
  })

  const combinedLogs = $derived([...offlineDayItems, ...logs])
  const editingItem = $derived(
    editingItemId ? (combinedLogs.find((l) => l.id === editingItemId) ?? null) : null,
  )
  const totals = $derived<DailyMacroTotals>(computeTotals(logs))
  const activeResearchingCount = $derived(
    logs.filter((l) => l.enrichmentStatus === 'queued' || l.enrichmentStatus === 'researching').length,
  )

  function pct(val: number, target: number): number {
    if (target <= 0) return 0
    return Math.min(100, Math.round((val / target) * 100))
  }

  let loadSeq = 0
  let loadedDate: string | null = null

  async function loadDay(silent = false) {
    const mySeq = ++loadSeq
    const date = selectedDate
    if (!silent) {
      loadingLogs = true
      if (loadedDate !== date) logs = []
    }
    loadError = null
    const member = shell.activeMember
    try {
      const res = await fetchDayLogsWithItems(date, member?.id ?? null)
      if (mySeq !== loadSeq || date !== selectedDate) return
      loadingLogs = false
      loadedDate = date
      logs = res.logs
      if (res.target) {
        targets = {
          calories: res.target.calories,
          proteinG: res.target.proteinG,
          carbsG: res.target.carbsG,
          fatG: res.target.fatG,
          fiberG: res.target.fiberG,
        }
      }
      shell.setServerPendingCount(res.pendingQueueCount)
    } catch (err) {
      if (mySeq !== loadSeq || date !== selectedDate) return
      loadingLogs = false
      if (!silent) {
        targets = {
          calories: member?.dailyCalorieTarget ?? 2000,
          proteinG: member?.dailyProteinTargetG ?? 140,
          carbsG: member?.dailyCarbsTargetG ?? 200,
          fatG: member?.dailyFatTargetG ?? 65,
          fiberG: member?.dailyFiberTargetG ?? 30,
        }
        if (!shell.unauthorized && shell.online) {
          loadError = err instanceof Error ? err.message : 'Failed to load logs'
        }
      }
    }
  }

  $effect(() => {
    const _date = selectedDate
    const _memberId = shell.activeMember?.id
    const _synced = shell.lastSyncedAt
    if (!shell.authLoaded) return
    void loadDay(false)
  })

  $effect(() => {
    if (activeResearchingCount === 0 || !shell.online || shell.unauthorized) return
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      void loadDay(true)
    }, 3500)
    return () => clearInterval(timer)
  })

  $effect(() => {
    if (typeof window === 'undefined') return
    const onJobFinished = (event: Event) => {
      const detail = (event as CustomEvent<{ jobType?: string }>).detail
      if (!detail?.jobType || detail.jobType === 'solidify_log' || detail.jobType === 'analyze_meal_photo') {
        void loadDay(true)
      }
    }
    window.addEventListener('mealplan:job-finished', onJobFinished)
    return () => window.removeEventListener('mealplan:job-finished', onJobFinished)
  })

  // Bottom nav "Log+" button opens our full-screen AddFoodModal directly!
  let lastSignal = 0
  $effect(() => {
    const sig = shell.quickCaptureSignal
    if (sig > lastSignal) {
      lastSignal = sig
      openAddModal(null, 'describe')
    }
  })

  function openAddModal(timeHHMM: string | null = null, mode: AddFoodMode = 'describe') {
    addModalTime = timeHHMM
    addModalMode = mode
    addModalOpen = true
  }

  function handleSelectTimelineLog(entry: TimelineEntry) {
    editingItemId = entry.id
  }

  function handleLogUpdated(updated: FoodLogItem) {
    logs = logs.map((l) => (l.id === updated.id ? updated : l))
    void loadDay(true)
  }

  function handleLogDeleted(id: string, offlineLocalId?: string) {
    if (offlineLocalId) {
      shell.removeOfflineItem(offlineLocalId)
      return
    }
    logs = logs.filter((l) => l.id !== id)
    void loadDay(true)
  }
</script>

<div class="space-y-3.5">
  <!-- Compact Date Navigator -->
  <div class="rounded-2xl border border-border bg-surface p-2 nk-card space-y-1.5">
    <div class="flex items-center justify-between gap-1.5">
      <button
        type="button"
        onclick={() => goToDate(shiftDateString(selectedDate, -1))}
        class="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-surface-raised text-fg hover:bg-hover active:scale-95 transition cursor-pointer"
        aria-label="Previous day"
      >
        <ChevronLeft class="h-4 w-4" />
      </button>

      <label
        class="relative flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl px-2 py-1.5 hover:bg-hover/60 transition cursor-pointer"
      >
        <Calendar class="h-3.5 w-3.5 text-primary shrink-0" />
        <span class="text-sm font-extrabold text-fg truncate">
          {formatFriendlyDate(selectedDate)}
        </span>
        <span class="text-[10px] font-mono text-muted shrink-0">{selectedDate}</span>
        <input
          type="date"
          aria-label="Choose date"
          value={selectedDate}
          onchange={(e) => goToDate((e.currentTarget as HTMLInputElement).value)}
          class="absolute inset-0 opacity-0 cursor-pointer"
        />
      </label>

      <button
        type="button"
        onclick={() => goToDate(shiftDateString(selectedDate, 1))}
        class="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-surface-raised text-fg hover:bg-hover active:scale-95 transition cursor-pointer"
        aria-label="Next day"
      >
        <ChevronRight class="h-4 w-4" />
      </button>
    </div>

    {#if !isViewingToday}
      <div class="flex items-center justify-between gap-2 px-1">
        <span class="text-[11px] font-medium text-muted">
          {isViewingPast ? 'Viewing past day' : 'Planning ahead'}
        </span>
        <div class="flex items-center gap-1.5">
          {#if !isViewingYesterday}
            <button
              type="button"
              onclick={() => goToDate(yesterdayIso)}
              class="rounded-full border border-border bg-surface-raised px-2.5 py-0.5 text-[11px] font-semibold text-fg hover:bg-hover cursor-pointer"
            >
              Yesterday
            </button>
          {/if}
          <button
            type="button"
            onclick={() => goToDate(todayIso)}
            class="rounded-full bg-primary px-2.5 py-0.5 text-[11px] font-semibold text-primary-fg cursor-pointer"
          >
            Jump to Today
          </button>
        </div>
      </div>
    {/if}
  </div>

  <!-- Compact Daily Macro Summary Card -->
  <Card padded={false} bodyClass="p-3.5 space-y-3">
    <div class="flex items-center gap-3.5">
      {#if !shell.isPediatric}
        <div class="shrink-0">
          <MacroRing
            value={totals.calories}
            target={targets.calories}
            size={96}
            label="kcal"
          />
        </div>
      {:else}
        <div class="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-success/15 text-success border border-success/30">
          <Sprout class="h-7 w-7" />
        </div>
      {/if}

      <div class="min-w-0 flex-1 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-extrabold text-fg truncate">
            {shell.activeMember?.displayName ?? 'Today'}
          </span>
          {#if !shell.online}
            <Badge tone="warning"><WifiOff class="h-3 w-3" /> Offline</Badge>
          {:else if shell.offlineQueue.length > 0}
            <button
              type="button"
              onclick={() => shell.flushOfflineQueue()}
              class="inline-flex items-center gap-1 rounded-full bg-warning/15 border border-warning/40 px-2 py-0.5 text-[10px] font-bold text-warning cursor-pointer"
            >
              <RefreshCw class={`h-2.5 w-2.5 ${shell.syncingQueue ? 'animate-spin' : ''}`} />
              Sync {shell.offlineQueue.length}
            </button>
          {:else}
            <Button size="sm" variant="primary" onclick={() => openAddModal(null, 'describe')} class="h-8 px-3 text-xs">
              <Plus class="h-3.5 w-3.5" /> Add
            </Button>
          {/if}
        </div>

        <div class="grid grid-cols-2 gap-x-3 gap-y-1.5">
          <div>
            <div class="flex justify-between text-[10px]">
              <span class="font-semibold text-fg">Protein</span>
              <span class="tabular-nums text-muted"><strong class="text-fg">{Math.round(totals.proteinG)}</strong>/{targets.proteinG}g</span>
            </div>
            <div class="mt-0.5 h-1.5 rounded-full bg-hover overflow-hidden">
              <div class="h-full rounded-full bg-macro-protein" style={`width:${pct(totals.proteinG, targets.proteinG)}%`}></div>
            </div>
          </div>

          <div>
            <div class="flex justify-between text-[10px]">
              <span class="font-semibold text-fg">Carbs</span>
              <span class="tabular-nums text-muted"><strong class="text-fg">{Math.round(totals.carbsG)}</strong>/{targets.carbsG}g</span>
            </div>
            <div class="mt-0.5 h-1.5 rounded-full bg-hover overflow-hidden">
              <div class="h-full rounded-full bg-macro-carbs" style={`width:${pct(totals.carbsG, targets.carbsG)}%`}></div>
            </div>
          </div>

          <div>
            <div class="flex justify-between text-[10px]">
              <span class="font-semibold text-fg">{shell.isPediatric ? 'Healthy Fats' : 'Fat'}</span>
              <span class="tabular-nums text-muted"><strong class="text-fg">{Math.round(totals.fatG)}</strong>/{targets.fatG}g</span>
            </div>
            <div class="mt-0.5 h-1.5 rounded-full bg-hover overflow-hidden">
              <div class="h-full rounded-full bg-macro-fat" style={`width:${pct(totals.fatG, targets.fatG)}%`}></div>
            </div>
          </div>

          <div>
            <div class="flex justify-between text-[10px]">
              <span class="font-semibold text-fg">Fiber</span>
              <span class="tabular-nums text-muted"><strong class="text-fg">{Math.round(totals.fiberG)}</strong>/{targets.fiberG}g</span>
            </div>
            <div class="mt-0.5 h-1.5 rounded-full bg-hover overflow-hidden">
              <div class="h-full rounded-full bg-macro-fiber" style={`width:${pct(totals.fiberG, targets.fiberG)}%`}></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Card>

  {#if loadError}
    <div class="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-fg flex items-center justify-between gap-2">
      <span>{loadError}</span>
      <Button size="sm" variant="secondary" onclick={() => loadDay(false)}>Retry</Button>
    </div>
  {/if}

  <!-- Mobile Tamagotchi Companion Strip + 1-Tap Usuals & Habits -->
  {#if companionMini}
    <div class="flex items-center justify-between gap-2 rounded-2xl border border-border bg-surface px-3 py-2">
      <button type="button" onclick={() => void tapMobilePet()} class="flex items-center gap-2.5 text-left cursor-pointer">
        <div class={petActive ? 'nomkin-anim-petted' : 'nomkin-anim-idle'}>
          <NomkinPixelSprite
            staff="chat"
            mood={petActive ? 'petted' : (companionMini.mood as NomkinMood)}
            accessory={companionMini.equippedAccessory}
            size="sm"
          />
        </div>
        <div>
          <p class="text-xs font-extrabold text-fg flex items-center gap-1.5">
            <span>{companionMini.companionName}</span>
            <Badge tone="primary">Lv.{companionMini.level}</Badge>
          </p>
          <p class="text-[10px] text-muted flex items-center gap-2 tabular-nums">
            {#if companionMini.bestStreak > 0}
              <span class="inline-flex items-center gap-0.5 text-streak font-semibold"><Flame class="h-2.5 w-2.5" /> {companionMini.bestStreak}d</span>
            {/if}
            <span class="inline-flex items-center gap-0.5 text-gold font-semibold"><Coins class="h-2.5 w-2.5" /> {companionMini.coins}</span>
          </p>
        </div>
      </button>
      <Button size="sm" variant="secondary" onclick={() => void tapMobilePet()}>
        <Heart class="h-3.5 w-3.5 text-danger" /> Pet
      </Button>
    </div>
  {/if}

  {#if mUsuals.length > 0 && shell.online}
    <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
      <span class="text-[10px] font-bold uppercase tracking-wider text-muted shrink-0">Usuals:</span>
      {#each mUsuals as u (u.key)}
        <button
          type="button"
          onclick={() => void tapMobileUsual(u)}
          class="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-fg hover:border-primary cursor-pointer"
        >
          <Plus class="h-3 w-3 text-primary" /> {u.title}
        </button>
      {/each}
    </div>
  {/if}

  {#if mHabits.length > 0 && shell.online}
    <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
      <span class="text-[10px] font-bold uppercase tracking-wider text-muted shrink-0">Habits:</span>
      {#each mHabits as h (h.id)}
        <button
          type="button"
          onclick={() => void tapMobileHabit(h)}
          class={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
            h.completedToday
              ? 'border-success/50 bg-success/15 text-success'
              : 'border-border bg-surface text-fg'
          }`}
        >
          {#if h.completedToday}<Check class="h-3 w-3" />{/if}
          <span>{h.title}</span>
        </button>
      {/each}
    </div>
  {/if}

  <!-- Top-Down Chronological Day Timeline -->
  <section class="space-y-2.5">
    <div class="flex items-center justify-between px-0.5">
      <h2 class="text-xs font-extrabold uppercase tracking-wider text-muted">
        {formatFriendlyDate(selectedDate)} Timeline
      </h2>
      {#if loadingLogs}
        <Loader2 class="h-3.5 w-3.5 animate-spin text-muted" />
      {:else}
        <button
          type="button"
          onclick={() => loadDay(false)}
          class="inline-flex items-center gap-1 text-[11px] font-medium text-muted hover:text-fg cursor-pointer"
        >
          <RefreshCw class="h-3 w-3" /> Refresh
        </button>
      {/if}
    </div>

    <DayTimeline
      logs={combinedLogs}
      {selectedDate}
      isPediatric={shell.isPediatric}
      compact={false}
      habits={mHabits}
      selectedLogId={editingItemId}
      onAddAtTime={(hhmm) => openAddModal(hhmm, 'describe')}
      onSelectLog={handleSelectTimelineLog}
    />
  </section>
</div>

<!-- Full-Screen Mobile Add Food Modal -->
<AddFoodModal
  bind:open={addModalOpen}
  logDate={selectedDate}
  initialTime={addModalTime}
  initialMode={addModalMode}
  memberId={shell.activeMember?.id ?? null}
  householdId={shell.household?.id ?? null}
  sttReady={shell.sttReady}
  chatReady={shell.chatReady}
  online={shell.online && !shell.unauthorized}
  dinnerwareProfiles={shell.household?.dinnerwareProfiles ?? []}
  onclose={() => (addModalOpen = false)}
  onsaved={() => void loadDay(true)}
  onofflinequeue={(input) => {
    shell.enqueueOfflineCapture({
      memberId: shell.activeMember?.id ?? '',
      logDate: input.logDate,
      loggedAt: input.loggedAt,
      mealSlot: input.mealSlot,
      text: input.text,
      captureMethod: input.captureMethod,
    })
  }}
/>

<!-- Full-Screen Mobile Edit / Breakdown Sheet -->
<LogEditSheet
  item={editingItem}
  onclose={() => (editingItemId = null)}
  onupdated={handleLogUpdated}
  ondeleted={handleLogDeleted}
  onPromoteRequested={(recipeId, recipeTitle) => {
    promoteRecipeId = recipeId
    promoteRecipeTitle = recipeTitle ?? ''
    promoteOpen = true
  }}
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
