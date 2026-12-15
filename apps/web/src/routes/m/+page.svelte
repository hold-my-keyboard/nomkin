<script lang="ts">
  import {
    AlertCircle,
    AlertTriangle,
    Calendar,
    Camera,
    CheckCircle2,
    ChevronLeft,
    ChevronRight,
    Clock,
    CloudOff,
    Loader2,
    Lock,
    Package,
    PencilLine,
    Plus,
    RefreshCw,
    ScanBarcode,
    Search,
    Sparkles,
    Sprout,
    UtensilsCrossed,
    WifiOff,
  } from '@lucide/svelte'
  import { Badge, Button, Card, MacroRing, VoiceInput } from '@meal-plan/ui'
  import { api as webApi } from '$lib/client/api'
  import {
    countItemsNeedingBrand,
    fetchDayLogsWithItems,
    getLogOverrideBanner,
    isMealLikeLog,
  } from '$lib/client/meal-breakdown-api'
  import {
    computeTotals,
    createFoodLog,
    defaultMealSlotForNow,
    formatFriendlyDate,
    MEAL_SLOTS,
    shiftDateString,
    toLocalDateString,
  } from './_lib/api'
  import { useMobileShell } from './_lib/context.svelte'
  import type { DailyMacroTotals, FoodLogItem, MealSlot } from './_lib/types'
  import PlatePhotoSheet from './_components/PlatePhotoSheet.svelte'
  import BarcodeSheet from './_components/BarcodeSheet.svelte'
  import CatalogSearchSheet from './_components/CatalogSearchSheet.svelte'
  import ManualEntrySheet from './_components/ManualEntrySheet.svelte'
  import LogEditSheet from './_components/LogEditSheet.svelte'
  import ProductThumb from './_components/ProductThumb.svelte'
  import PromoteToGlobalModal from '$lib/components/cookbooks/PromoteToGlobalModal.svelte'

  const shell = useMobileShell()

  // "Today" refreshes when the PWA comes back to the foreground (e.g. left open overnight).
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
  let activeSlot = $state<MealSlot>(defaultMealSlotForNow())
  let quickText = $state('')
  let submittingQuick = $state(false)
  let captureFeedback = $state<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null)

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

  // Modal sheets
  let photoSheetOpen = $state(false)
  let barcodeSheetOpen = $state(false)
  let searchSheetOpen = $state(false)
  let manualSheetOpen = $state(false)
  let editingItemId = $state<string | null>(null)
  let promoteOpen = $state(false)
  let promoteRecipeId = $state<string | null>(null)
  let promoteRecipeTitle = $state('')
  let pantryPercentByProductId = $state<Record<string, number>>({})
  let captureCardEl = $state<HTMLElement | null>(null)

  const isViewingPast = $derived(selectedDate < todayIso)
  const isViewingToday = $derived(selectedDate === todayIso)
  const isViewingYesterday = $derived(selectedDate === yesterdayIso)

  // Merge local offline queued items matching this date + member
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

  const groupedBySlot = $derived.by(() => {
    return MEAL_SLOTS.map((slot) => {
      const items = combinedLogs.filter((l) => l.mealSlot === slot.id)
      const slotCal = Math.round(items.reduce((sum, i) => sum + i.calories, 0))
      return { ...slot, items, slotCal }
    })
  })

  function pct(val: number, target: number): number {
    if (target <= 0) return 0
    return Math.min(100, Math.round((val / target) * 100))
  }

  // Guards against out-of-order responses when tapping previous/next day quickly.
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

  async function loadPantryMap() {
    try {
      const items = await webApi.listPantry()
      const map: Record<string, number> = {}
      for (const p of items) {
        if (p.productId && p.percentRemaining > 0) map[p.productId] = p.percentRemaining
      }
      pantryPercentByProductId = map
    } catch {
      // non-fatal
    }
  }

  // Reload whenever date, active member, or offline sync completes
  $effect(() => {
    const _date = selectedDate
    const _memberId = shell.activeMember?.id
    const _synced = shell.lastSyncedAt
    if (!shell.authLoaded) return
    void loadDay(false)
  })

  $effect(() => {
    if (shell.authLoaded && !shell.unauthorized && shell.household?.id) {
      void loadPantryMap()
    }
  })

  // Live polling while any log item is queued or researching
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

  // React to bottom nav "Log+" tap
  let lastSignal = 0
  $effect(() => {
    const sig = shell.quickCaptureSignal
    if (sig > lastSignal) {
      lastSignal = sig
      captureCardEl?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      const inputEl = captureCardEl?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
      setTimeout(() => inputEl?.focus(), 180)
    }
  })

  async function submitQuickCapture(textOverride?: string) {
    const raw = (textOverride ?? quickText).trim()
    if (!raw || submittingQuick) return

    submittingQuick = true
    captureFeedback = null

    const memberId = shell.activeMember?.id ?? ''

    // Immediate offline save when offline or unauthenticated
    if (!shell.online || shell.unauthorized) {
      shell.enqueueOfflineCapture({
        memberId,
        logDate: selectedDate,
        mealSlot: activeSlot,
        text: raw,
        captureMethod: 'voice',
      })
      quickText = ''
      submittingQuick = false
      captureFeedback = {
        tone: 'warning',
        text: !shell.online
          ? 'Saved offline — will sync and update nutrition automatically when back online.'
          : 'Saved locally — sign in to sync and verify nutrition.',
      }
      return
    }

    const res = await createFoodLog({
      memberId: memberId || undefined,
      logDate: selectedDate,
      mealSlot: activeSlot,
      title: raw,
      rawInputText: raw,
      captureMethod: 'voice',
      enqueueSolidify: true,
      servings: 1,
    })

    submittingQuick = false
    if (res.log) {
      logs = [res.log, ...logs]
      shell.setServerPendingCount(activeResearchingCount + 1)
      quickText = ''
      captureFeedback = {
        tone: 'success',
        text: 'Saved! Checking exact nutrition details in the background.',
      }
    } else if (res.networkError) {
      shell.enqueueOfflineCapture({
        memberId,
        logDate: selectedDate,
        mealSlot: activeSlot,
        text: raw,
        captureMethod: 'voice',
      })
      quickText = ''
      captureFeedback = {
        tone: 'warning',
        text: 'Connection lost — queued offline safely and will auto-sync when online.',
      }
    } else {
      captureFeedback = {
        tone: 'danger',
        text: res.error ?? 'Could not log item.',
      }
    }
  }

  function handleLogsAdded(added: FoodLogItem | FoodLogItem[]) {
    const list = Array.isArray(added) ? added : [added]
    logs = [...list, ...logs]
    captureFeedback = {
      tone: 'success',
      text: `Logged ${list.length} item${list.length === 1 ? '' : 's'} to ${formatFriendlyDate(selectedDate)}.`,
    }
  }

  function handleLogUpdated(updated: FoodLogItem) {
    logs = logs.map((item) => (item.id === updated.id ? updated : item))
  }

  function handleLogDeleted(id: string, offlineLocalId?: string) {
    if (offlineLocalId) {
      shell.removeOfflineItem(offlineLocalId)
      return
    }
    logs = logs.filter((item) => item.id !== id)
  }

  function openSlotCapture(slot: MealSlot) {
    activeSlot = slot
    captureCardEl?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    const inputEl = captureCardEl?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
    setTimeout(() => inputEl?.focus(), 160)
  }
</script>

<div class="px-3.5 py-3 space-y-3.5 min-w-0">
  <!-- 1-Tap Day Switcher -->
  <Card padded={false} bodyClass="p-2.5 space-y-2">
    <div class="flex items-center gap-1.5">
      <button
        type="button"
        onclick={() => goToDate(shiftDateString(selectedDate, -1))}
        class="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-raised text-fg hover:bg-hover active:scale-95 transition cursor-pointer"
        aria-label="Previous day"
      >
        <ChevronLeft class="h-5 w-5" />
      </button>

      <div class="flex-1 min-w-0 grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onclick={() => (selectedDate = yesterdayIso)}
          aria-pressed={isViewingYesterday}
          class={`h-10 rounded-xl border text-xs font-semibold transition cursor-pointer ${
            isViewingYesterday
              ? 'border-primary bg-primary text-primary-fg shadow-xs'
              : 'border-border bg-surface-raised text-fg hover:bg-hover'
          }`}
        >
          Yesterday
        </button>
        <button
          type="button"
          onclick={() => (selectedDate = todayIso)}
          aria-pressed={isViewingToday}
          class={`h-10 rounded-xl border text-xs font-semibold transition cursor-pointer ${
            isViewingToday
              ? 'border-primary bg-primary text-primary-fg shadow-xs'
              : 'border-border bg-surface-raised text-fg hover:bg-hover'
          }`}
        >
          Today
        </button>
      </div>

      <button
        type="button"
        onclick={() => goToDate(shiftDateString(selectedDate, 1))}
        class="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-raised text-fg hover:bg-hover active:scale-95 transition cursor-pointer"
        aria-label="Next day"
      >
        <ChevronRight class="h-5 w-5" />
      </button>

      <!-- Quick Date Picker -->
      <label
        class="relative inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-raised text-primary hover:bg-hover cursor-pointer"
        title="Jump to any date"
      >
        <Calendar class="h-4 w-4" />
        <input
          type="date"
          value={selectedDate}
          onchange={(e) => goToDate(e.currentTarget.value)}
          aria-label="Pick log date"
          class="absolute inset-0 opacity-0 cursor-pointer"
        />
      </label>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-1 px-1 text-xs">
      <span class="font-semibold text-fg flex items-center gap-1.5">
        <span>{formatFriendlyDate(selectedDate)}</span>
        <span class="text-[11px] font-normal text-muted tabular-nums">({selectedDate})</span>
      </span>
      {#if isViewingPast}
        <button
          type="button"
          onclick={() => (selectedDate = todayIso)}
          class="min-h-10 px-1 text-[11px] font-semibold text-primary hover:underline cursor-pointer"
        >
          Editing past day · Back to Today
        </button>
      {:else if activeResearchingCount > 0}
        <span class="inline-flex items-center gap-1 text-[11px] font-medium text-primary">
          <Loader2 class="h-3 w-3 animate-spin" /> Checking {activeResearchingCount}...
        </span>
      {:else}
        <span class="text-[11px] text-muted tabular-nums">{combinedLogs.length} logged</span>
      {/if}
    </div>
  </Card>

  <!-- Compact MacroRing + 4 Horizontal Progress Bars -->
  <Card padded={true}>
    {#if shell.isPediatric}
      <div class="mb-3 flex items-center justify-between gap-2 rounded-xl border border-success/30 bg-success/10 px-3 py-2 text-xs">
        <span class="font-semibold text-success flex items-center gap-1.5">
          <Sprout class="h-4 w-4 shrink-0" />
          Growth-Positive Mode ({shell.activeMember?.displayName})
        </span>
        <span class="text-[11px] text-muted">Adequacy focus</span>
      </div>
    {/if}

    <div class="flex items-center gap-4">
      <div class="shrink-0">
        {#if shell.isPediatric}
          <!-- Pediatric guardrail: never red / never "over", always positive growth fuel ring -->
          <div class="flex flex-col items-center">
            <MacroRing
              value={totals.calories}
              target={Math.max(targets.calories, totals.calories || 1)}
              label="Growth Fuel"
              unit="kcal"
              color="var(--mp-success)"
              size={104}
            />
            {#if totals.calories >= targets.calories}
              <Badge tone="success" class="mt-1">Fuel Goal Met</Badge>
            {/if}
          </div>
        {:else}
          <MacroRing
            value={totals.calories}
            target={targets.calories}
            label="Calories"
            unit="kcal"
            size={104}
          />
        {/if}
      </div>

      <div class="flex-1 min-w-0 space-y-2.5">
        <!-- Protein -->
        <div class="space-y-1">
          <div class="flex items-center justify-between text-xs">
            <span class="font-semibold text-fg">Protein</span>
            <span class="tabular-nums text-muted">
              <strong class="text-fg">{Math.round(totals.proteinG)}g</strong> / {targets.proteinG}g
            </span>
          </div>
          <div class="h-2 w-full rounded-full bg-hover overflow-hidden">
            <div
              class="h-full rounded-full bg-macro-protein transition-all duration-300"
              style={`width: ${pct(totals.proteinG, targets.proteinG)}%`}
            ></div>
          </div>
        </div>

        <!-- Carbs -->
        <div class="space-y-1">
          <div class="flex items-center justify-between text-xs">
            <span class="font-semibold text-fg">Carbs</span>
            <span class="tabular-nums text-muted">
              <strong class="text-fg">{Math.round(totals.carbsG)}g</strong> / {targets.carbsG}g
            </span>
          </div>
          <div class="h-2 w-full rounded-full bg-hover overflow-hidden">
            <div
              class="h-full rounded-full bg-macro-carbs transition-all duration-300"
              style={`width: ${pct(totals.carbsG, targets.carbsG)}%`}
            ></div>
          </div>
        </div>

        <!-- Fat -->
        <div class="space-y-1">
          <div class="flex items-center justify-between text-xs">
            <span class="font-semibold text-fg">{shell.isPediatric ? 'Healthy Fats' : 'Fat'}</span>
            <span class="tabular-nums text-muted">
              <strong class="text-fg">{Math.round(totals.fatG)}g</strong> / {targets.fatG}g
            </span>
          </div>
          <div class="h-2 w-full rounded-full bg-hover overflow-hidden">
            <div
              class="h-full rounded-full bg-macro-fat transition-all duration-300"
              style={`width: ${pct(totals.fatG, targets.fatG)}%`}
            ></div>
          </div>
        </div>

        <!-- Fiber -->
        <div class="space-y-1">
          <div class="flex items-center justify-between text-xs">
            <span class="font-semibold text-fg">Fiber</span>
            <span class="tabular-nums text-muted">
              <strong class="text-fg">{Math.round(totals.fiberG)}g</strong> / {targets.fiberG}g
            </span>
          </div>
          <div class="h-2 w-full rounded-full bg-hover overflow-hidden">
            <div
              class="h-full rounded-full bg-macro-fiber transition-all duration-300"
              style={`width: ${pct(totals.fiberG, targets.fiberG)}%`}
            ></div>
          </div>
        </div>
      </div>
    </div>
  </Card>

  <!-- Fast Multi-Modal Capture Bar -->
  <div bind:this={captureCardEl}>
    <Card padded={false} bodyClass="p-3.5 space-y-3">
      {#snippet header()}
        <h2 class="text-sm font-bold text-fg flex items-center gap-1.5">
          <Sparkles class="h-4 w-4 text-primary" /> Fast Capture
        </h2>
      {/snippet}

      {#snippet actions()}
        {#if !shell.online}
          <Badge tone="warning"><WifiOff class="h-3 w-3" /> Offline Ready</Badge>
        {:else if shell.offlineQueue.length > 0}
          <Button size="sm" variant="secondary" onclick={() => shell.flushOfflineQueue()}>
            <RefreshCw class={`h-3 w-3 ${shell.syncingQueue ? 'animate-spin' : ''}`} />
            Sync {shell.offlineQueue.length} queued
          </Button>
        {/if}
      {/snippet}

      <!-- Meal Slot Selector -->
      <div class="flex flex-wrap items-center gap-1.5">
        {#each MEAL_SLOTS as slot (slot.id)}
          <button
            type="button"
            aria-pressed={activeSlot === slot.id}
            onclick={() => (activeSlot = slot.id)}
            class={`min-h-10 rounded-full px-3 text-[11px] font-medium border transition cursor-pointer ${
              activeSlot === slot.id
                ? 'bg-primary text-primary-fg border-primary shadow-xs'
                : 'bg-surface-raised text-muted border-border hover:text-fg'
            }`}
          >
            {slot.label}
          </button>
        {/each}
      </div>

      <!-- VoiceInput + Quick Log -->
      <div class="space-y-2">
        <VoiceInput
          bind:value={quickText}
          sttReady={shell.sttReady}
          disabledReason="Dictation requires an enabled, verified speech-to-text provider in Settings › Family AI Providers"
          multiline={true}
          rows={2}
          placeholder={shell.sttReady
            ? 'Dictate or type: "two eggs and iced coffee"'
            : 'Type a meal (e.g. two eggs and iced coffee)'}
          onsubmit={(v) => submitQuickCapture(v)}
        />

        <Button
          variant="primary"
          class="w-full h-11 text-sm font-semibold"
          disabled={submittingQuick || !quickText.trim()}
          onclick={() => submitQuickCapture()}
        >
          {#if submittingQuick}
            <Loader2 class="h-4 w-4 animate-spin" /> Saving...
          {:else if !shell.online}
            <CloudOff class="h-4 w-4" /> Save to Offline Queue
          {:else}
            <Sparkles class="h-4 w-4" /> Quick Log
          {/if}
        </Button>
      </div>

      {#if captureFeedback}
        <div
          class={`rounded-xl border px-3 py-2 text-xs ${
            captureFeedback.tone === 'success'
              ? 'border-success/30 bg-success/10 text-success'
              : captureFeedback.tone === 'warning'
                ? 'border-warning/40 bg-warning/10 text-warning'
                : 'border-danger/30 bg-danger/10 text-danger'
          }`}
        >
          {captureFeedback.text}
        </div>
      {/if}

      <!-- 4 Big Tactile Action Tiles -->
      <div class="grid grid-cols-2 gap-2 pt-0.5">
        <button
          type="button"
          onclick={() => (photoSheetOpen = true)}
          class="flex items-center gap-2 rounded-xl border border-border bg-surface-raised p-2.5 text-left min-h-[60px] hover:border-primary hover:bg-hover active:scale-[0.98] transition cursor-pointer"
        >
          <span class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sidebar-accent text-sidebar-accent-fg">
            <Camera class="h-4 w-4" />
          </span>
          <div class="min-w-0">
            <p class="text-xs font-bold text-fg leading-tight">Plate Photo</p>
            <p class="mt-0.5 text-[10px] text-muted leading-tight">Portion + photo scan</p>
          </div>
        </button>

        <button
          type="button"
          onclick={() => (barcodeSheetOpen = true)}
          class="flex items-center gap-2 rounded-xl border border-border bg-surface-raised p-2.5 text-left min-h-[60px] hover:border-primary hover:bg-hover active:scale-[0.98] transition cursor-pointer"
        >
          <span class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sidebar-accent text-sidebar-accent-fg">
            <ScanBarcode class="h-4 w-4" />
          </span>
          <div class="min-w-0">
            <p class="text-xs font-bold text-fg leading-tight">Barcode / UPC</p>
            <p class="mt-0.5 text-[10px] text-muted leading-tight">Camera or digits</p>
          </div>
        </button>

        <button
          type="button"
          onclick={() => (searchSheetOpen = true)}
          class="flex items-center gap-2 rounded-xl border border-border bg-surface-raised p-2.5 text-left min-h-[60px] hover:border-primary hover:bg-hover active:scale-[0.98] transition cursor-pointer"
        >
          <span class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sidebar-accent text-sidebar-accent-fg">
            <Search class="h-4 w-4" />
          </span>
          <div class="min-w-0">
            <p class="text-xs font-bold text-fg leading-tight">Search Food Catalog</p>
            <p class="mt-0.5 text-[10px] text-muted leading-tight">Instant catalog</p>
          </div>
        </button>

        <button
          type="button"
          onclick={() => (manualSheetOpen = true)}
          class="flex items-center gap-2 rounded-xl border border-border bg-surface-raised p-2.5 text-left min-h-[60px] hover:border-primary hover:bg-hover active:scale-[0.98] transition cursor-pointer"
        >
          <span class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sidebar-accent text-sidebar-accent-fg">
            <PencilLine class="h-4 w-4" />
          </span>
          <div class="min-w-0">
            <p class="text-xs font-bold text-fg leading-tight">Manual Entry</p>
            <p class="mt-0.5 text-[10px] text-muted leading-tight">Exact macros</p>
          </div>
        </button>
      </div>
    </Card>
  </div>

  {#if loadError}
    <div class="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-fg flex items-center justify-between gap-2">
      <span>{loadError}</span>
      <Button size="sm" variant="secondary" onclick={() => loadDay(false)}>Retry</Button>
    </div>
  {/if}

  <!-- Day Meal Timeline Grouped by Slot -->
  <section class="space-y-3">
    <div class="flex items-center justify-between px-0.5">
      <h2 class="text-sm font-bold text-fg">
        {formatFriendlyDate(selectedDate)} Meal Timeline
      </h2>
      {#if loadingLogs}
        <Loader2 class="h-4 w-4 animate-spin text-muted" />
      {:else}
        <button
          type="button"
          onclick={() => loadDay(false)}
          class="inline-flex items-center gap-1 text-xs text-muted hover:text-fg cursor-pointer"
        >
          <RefreshCw class="h-3.5 w-3.5" /> Refresh
        </button>
      {/if}
    </div>

    {#each groupedBySlot as group (group.id)}
      <Card padded={false} bodyClass="divide-y divide-border">
        {#snippet header()}
          <div class="flex items-center gap-2">
            <h3 class="text-xs font-bold uppercase tracking-wide text-fg">{group.label}</h3>
            {#if group.items.length > 0 && !shell.isPediatric}
              <span class="text-[11px] font-semibold text-muted tabular-nums">{group.slotCal} kcal</span>
            {/if}
          </div>
        {/snippet}

        {#snippet actions()}
          <Button size="sm" variant="outline" onclick={() => openSlotCapture(group.id)}>
            <Plus class="h-3 w-3" /> Add
          </Button>
        {/snippet}

        {#if group.items.length === 0}
          <div class="px-3.5 py-3 text-xs text-muted flex items-center justify-between">
            <span>Nothing logged for {group.label.toLowerCase()}</span>
          </div>
        {:else}
          {#each group.items as item (item.id)}
            {@const isMeal = !item._offlineLocalId && isMealLikeLog(item)}
            {@const isProduct = !item._offlineLocalId && !isMeal && (item.entryKind === 'product' || Boolean(item.productId))}
            {@const needsBrandCount = isMeal ? countItemsNeedingBrand(item) : 0}
            {@const overrideBanner = !item._offlineLocalId ? getLogOverrideBanner(item) : null}
            <button
              type="button"
              onclick={() => (editingItemId = item.id)}
              class={`w-full px-3.5 py-3 text-left flex items-start justify-between gap-2.5 hover:bg-hover/60 active:bg-hover transition cursor-pointer ${
                isMeal ? 'border-l-[3px] border-l-primary/75' : ''
              }`}
            >
              {#if isProduct}
                <ProductThumb
                  src={item.productImageUrl ?? item.product?.imageUrl ?? null}
                  alt={item.title}
                  size="sm"
                  class="h-10 w-10 shrink-0 rounded-lg mt-0.5"
                />
              {/if}

              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex items-center gap-1.5 flex-wrap">
                  <p class="text-sm font-semibold text-fg leading-snug truncate max-w-full">{item.title}</p>
                  {#if isMeal}
                    <Badge tone="primary" class="px-1.5 py-0 text-[10px]">
                      <UtensilsCrossed class="h-2.5 w-2.5" /> Meal{#if (item.items?.length ?? 0) > 0} · {item.items?.length}{/if}
                    </Badge>
                    {#if needsBrandCount > 0}
                      <Badge tone="warning" class="px-1.5 py-0 text-[10px]">
                        <AlertTriangle class="h-2.5 w-2.5" /> {needsBrandCount} need brand
                      </Badge>
                    {/if}
                  {:else if isProduct}
                    <Badge tone="neutral" class="px-1.5 py-0 text-[10px]">
                      <Package class="h-2.5 w-2.5" /> Product
                    </Badge>
                  {/if}
                  {#if overrideBanner && !shell.isPediatric}
                    <Badge tone="warning" class="px-1.5 py-0 text-[10px] tabular-nums">
                      <Lock class="h-2.5 w-2.5" /> {overrideBanner.userCalories} vs {overrideBanner.labelCalories}
                    </Badge>
                  {/if}
                  {#if item.productStatus === 'quarantined'}
                    <Badge tone="warning" class="px-1.5 py-0 text-[10px]">Legacy</Badge>
                  {/if}
                </div>

                {#if isMeal && item.items && item.items.length > 0}
                  <p class="text-[11px] text-muted truncate">
                    {item.items
                      .slice(0, 3)
                      .map((it) => it.name)
                      .join(' · ')}{item.items.length > 3 ? ` +${item.items.length - 3}` : ''}
                  </p>
                {/if}

                <div class="flex items-center gap-2 flex-wrap text-[11px] text-muted tabular-nums">
                  {#if !isMeal}
                    <span>
                      {item.servings}×{#if item.grams} ({Math.round(item.grams)}g){/if}
                    </span>
                  {:else if item.grams}
                    <span>{Math.round(item.grams)}g</span>
                  {/if}
                  {#if !item._offlineLocalId && (item.calories > 0 || item.enrichmentStatus === 'verified')}
                    {#if !isMeal || item.grams}<span>·</span>{/if}
                    <span class="text-macro-protein font-medium">P {Math.round(item.proteinG)}g</span>
                    <span class="text-macro-carbs font-medium">C {Math.round(item.carbsG)}g</span>
                    <span class="text-macro-fat font-medium">F {Math.round(item.fatG)}g</span>
                  {/if}
                </div>
              </div>

              <div class="shrink-0 flex flex-col items-end gap-1">
                {#if !shell.isPediatric}
                  <span class="text-sm font-bold text-fg tabular-nums">
                    {#if item._offlineLocalId || (item.calories === 0 && (item.enrichmentStatus === 'queued' || item.enrichmentStatus === 'researching'))}
                      —
                    {:else}
                      {Math.round(item.calories)} <span class="text-[10px] font-normal text-muted">kcal</span>
                    {/if}
                  </span>
                {/if}

                <!-- Enrichment Status Pill -->
                {#if item._offlineLocalId}
                  <Badge tone="warning"><CloudOff class="h-2.5 w-2.5" /> Offline</Badge>
                {:else if item.enrichmentStatus === 'queued'}
                  <Badge tone="warning"><Clock class="h-2.5 w-2.5" /> Pending</Badge>
                {:else if item.enrichmentStatus === 'researching'}
                  <Badge tone="primary"><Loader2 class="h-2.5 w-2.5 animate-spin" /> Looking up...</Badge>
                {:else if item.enrichmentStatus === 'verified'}
                  <Badge tone="success"><CheckCircle2 class="h-2.5 w-2.5" /> Verified</Badge>
                {:else if item.enrichmentStatus === 'needs_confirm'}
                  <Badge tone="warning"><AlertCircle class="h-2.5 w-2.5" /> Confirm?</Badge>
                {:else}
                  <Badge tone="neutral">Estimated</Badge>
                {/if}
              </div>
            </button>
          {/each}
        {/if}
      </Card>
    {/each}
  </section>
</div>

<!-- Capture & Edit Bottom Sheets -->
<PlatePhotoSheet
  open={photoSheetOpen}
  dinnerwareProfiles={shell.household?.dinnerwareProfiles ?? []}
  logDate={selectedDate}
  memberId={shell.activeMember?.id ?? null}
  sttReady={shell.sttReady}
  bind:mealSlot={activeSlot}
  onclose={() => (photoSheetOpen = false)}
  onlogged={(items) => handleLogsAdded(items)}
/>

<BarcodeSheet
  open={barcodeSheetOpen}
  logDate={selectedDate}
  memberId={shell.activeMember?.id ?? null}
  bind:mealSlot={activeSlot}
  onclose={() => (barcodeSheetOpen = false)}
  onlogged={(log) => handleLogsAdded(log)}
/>

<CatalogSearchSheet
  open={searchSheetOpen}
  logDate={selectedDate}
  memberId={shell.activeMember?.id ?? null}
  householdId={shell.household?.id ?? null}
  bind:mealSlot={activeSlot}
  onclose={() => (searchSheetOpen = false)}
  onlogged={(log) => handleLogsAdded(log)}
/>

<ManualEntrySheet
  open={manualSheetOpen}
  logDate={selectedDate}
  memberId={shell.activeMember?.id ?? null}
  bind:mealSlot={activeSlot}
  onclose={() => (manualSheetOpen = false)}
  onlogged={(log) => handleLogsAdded(log)}
/>

<LogEditSheet
  item={editingItem}
  {pantryPercentByProductId}
  onclose={() => (editingItemId = null)}
  onupdated={handleLogUpdated}
  ondeleted={handleLogDeleted}
  onPromoteRequested={(recipeId, title) => {
    promoteRecipeId = recipeId
    promoteRecipeTitle = title ?? ''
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
  onpromoted={() => {
    void loadDay(true)
  }}
/>
