<script lang="ts">
  import { onDestroy } from 'svelte'
  import {
    classifyGlucoseLevel,
    exponentialMovingAverage,
    formatGlucose,
    formatGlucoseValue,
    GLUCOSE_CONTEXT_LABELS,
    hasDiabetesManagement,
    normalizeDiabetesProfile,
  } from '@meal-plan/domain'
  import { Badge, Button, Card, MacroRing } from '@meal-plan/ui'
  import {
    AlertTriangle,
    ArrowRight,
    CalendarDays,
    Check,
    CheckCircle2,
    CheckSquare,
    ChefHat,
    Droplet,
    Droplets,
    Dumbbell,
    Flame,
    Loader2,
    MessageCircle,
    Package,
    PackageSearch,
    Plus,
    RefreshCw,
    ShoppingBasket,
    SlidersHorizontal,
    Sparkles,
    Sprout,
    Store,
    TrendingUp,
    UtensilsCrossed,
    X,
  } from '@lucide/svelte'
  import {
    api,
    type FoodLogDTO,
    type LocalStoreDTO,
    type LogsDayResponse,
    type MealPlanEntryDTO,
    type MealPlanNeedsSummaryDTO,
    type PantryItemDTO,
    type RollingDaySummary,
  } from '$lib/client/api'
  import {
    fetchGlucoseDashboard,
    type GlucoseDashboardResponse,
  } from '$lib/client/glucose-api'
  import { playSfx } from '$lib/client/nomkin-sfx'
  import { appState, startOfWeekIso, todayIso } from '$lib/client/state.svelte'
  import { displayClockForLog, resolveMinutesForLog } from '$lib/client/time-slots'
  import NomkinHabitat from '$lib/components/nomkin/NomkinHabitat.svelte'
  import ProductThumb from '$lib/components/ProductThumb.svelte'

  /** Extra rolling summary returned by GET /api/logs (not yet on the shared DTO). */
  interface Rolling7dSummary {
    days: Array<RollingDaySummary & { count?: number }>
    daysLogged: number
    avgCalories: number
    avgProteinG: number
    avgCarbsG: number
    avgFatG: number
    avgFiberG: number
    emaCalories: number
  }
  type DayResponse = LogsDayResponse & { rolling7d?: Rolling7dSummary }

  let loading = $state(true)
  let dayData = $state<DayResponse | null>(null)
  let mealPlan = $state<MealPlanEntryDTO[]>([])
  let weekNeedsSummary = $state<MealPlanNeedsSummaryDTO | null>(null)
  let stores = $state<LocalStoreDTO[]>([])
  let pantryItems = $state<PantryItemDTO[]>([])
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let starterBannerDismissed = $state(false)

  // Phase 4 Today HQ state
  let habitatRef = $state<{ refreshCompanion: () => Promise<void> } | null>(null)
  let briefing = $state<{
    headline: string
    summary: string
    highlights: string[]
    tonightDinnerTitle: string | null
  } | null>(null)
  let usuals = $state<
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
      frequency: number
    }>
  >([])
  let macroTetris = $state<
    Array<{
      id: string
      kind: 'product' | 'recipe'
      title: string
      calories: number
      proteinG: number
      fiberG: number
      fitReason: string
    }>
  >([])
  let todayWorkouts = $state<Array<{ id: string; title: string; durationMinutes: number; category: string }>>([])
  let todayWaterMl = $state(0)
  let todayHabits = $state<
    Array<{
      id: string
      title: string
      xpValue: number
      completedToday: boolean
      streak: { currentStreak: number }
    }>
  >([])
  let quickLoggingKey = $state<string | null>(null)
  let glucoseSnapshot = $state<GlucoseDashboardResponse | null>(null)

  const diabeticMember = $derived.by(() => {
    const active = appState.activeMember
    if (active && hasDiabetesManagement(active)) return active
    return appState.members.find((m) => hasDiabetesManagement(m)) ?? null
  })

  function starterBannerKey(memberId: string): string {
    return `meal-plan:dismiss-starter-profile-banner:v1:${memberId}`
  }

  $effect(() => {
    const mid = appState.activeMember?.id
    if (!mid || typeof window === 'undefined') {
      starterBannerDismissed = false
      return
    }
    starterBannerDismissed = window.localStorage.getItem(starterBannerKey(mid)) === '1'
  })

  function dismissStarterBanner() {
    starterBannerDismissed = true
    const mid = appState.activeMember?.id
    if (mid && typeof window !== 'undefined') {
      window.localStorage.setItem(starterBannerKey(mid), '1')
    }
  }

  const today = todayIso()
  const weekStart = startOfWeekIso(today)
  const todayLabel = new Date().toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  })

  const logs = $derived<FoodLogDTO[]>(dayData?.logs ?? [])
  const sortedLogs = $derived.by(() =>
    [...logs].sort((a, b) => resolveMinutesForLog(a) - resolveMinutesForLog(b)),
  )
  const pendingLogs = $derived(
    logs.filter((l) => l.enrichmentStatus === 'queued' || l.enrichmentStatus === 'researching'),
  )
  const reviewLogs = $derived(logs.filter((l) => l.enrichmentStatus === 'needs_confirm'))

  const approvedStores = $derived(stores.filter((s) => s.approved))

  /** Chronological rollup of this week's planned meals (upcoming first, no special-casing). */
  const weekPlanEntries = $derived.by(() => {
    const upcoming = mealPlan
      .filter((e) => e.planDate >= today)
      .sort((a, b) => a.planDate.localeCompare(b.planDate) || a.title.localeCompare(b.title))
    if (upcoming.length > 0) return upcoming.slice(0, 6)
    return [...mealPlan]
      .sort((a, b) => a.planDate.localeCompare(b.planDate) || a.title.localeCompare(b.title))
      .slice(0, 6)
  })

  const targets = $derived({
    calories: dayData?.target?.calories ?? appState.activeMember?.dailyCalorieTarget ?? 2000,
    proteinG: dayData?.target?.proteinG ?? appState.activeMember?.dailyProteinTargetG ?? 150,
    carbsG: dayData?.target?.carbsG ?? appState.activeMember?.dailyCarbsTargetG ?? 200,
    fatG: dayData?.target?.fatG ?? appState.activeMember?.dailyFatTargetG ?? 65,
    fiberG: dayData?.target?.fiberG ?? appState.activeMember?.dailyFiberTargetG ?? 32,
  })

  const showStarterTargetBanner = $derived.by(() => {
    const m = appState.activeMember
    if (appState.loadingSession || !m || appState.isKidProfile || starterBannerDismissed) return false
    const onPlaceholderHeightWeight =
      (m.heightCm === 175 && m.weightKg === 80) || (m.heightCm == null && m.weightKg == null)
    const onStarterCalories = m.dailyCalorieTarget === 2444 || targets.calories === 2444
    return onPlaceholderHeightWeight || onStarterCalories
  })

  /** Log rows already store TOTAL macros (servings multiplied) — sum directly. */
  function sumLogs(rows: FoodLogDTO[]) {
    const t = rows.reduce(
      (acc, l) => {
        acc.calories += Number(l.calories) || 0
        acc.proteinG += Number(l.proteinG) || 0
        acc.carbsG += Number(l.carbsG) || 0
        acc.fatG += Number(l.fatG) || 0
        acc.fiberG += Number(l.fiberG) || 0
        acc.addedSugarG += Number(l.addedSugarG) || 0
        acc.sodiumMg += Number(l.sodiumMg) || 0
        return acc
      },
      { calories: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0, addedSugarG: 0, sodiumMg: 0 },
    )
    return {
      calories: Math.round(t.calories),
      proteinG: Math.round(t.proteinG * 10) / 10,
      carbsG: Math.round(t.carbsG * 10) / 10,
      fatG: Math.round(t.fatG * 10) / 10,
      fiberG: Math.round(t.fiberG * 10) / 10,
      addedSugarG: Math.round(t.addedSugarG * 10) / 10,
      sodiumMg: Math.round(t.sodiumMg),
    }
  }

  const totals = $derived(sumLogs(logs))
  const caloriesRemaining = $derived(targets.calories - totals.calories)

  const macroBars = $derived([
    { key: 'protein', label: 'Protein', value: totals.proteinG, target: targets.proteinG, color: 'var(--color-macro-protein)' },
    { key: 'carbs', label: 'Carbs', value: totals.carbsG, target: targets.carbsG, color: 'var(--color-macro-carbs)' },
    { key: 'fat', label: 'Fat', value: totals.fatG, target: targets.fatG, color: 'var(--color-macro-fat)' },
    { key: 'fiber', label: 'Fiber', value: totals.fiberG, target: targets.fiberG, color: 'var(--color-macro-fiber)' },
  ])

  const trendDays = $derived<Array<RollingDaySummary & { count?: number }>>(
    dayData?.rolling7d?.days ?? dayData?.rolling7Days ?? [],
  )
  const trendLogged = $derived(trendDays.filter((d) => (d.count ?? (d.calories > 0 ? 1 : 0)) > 0))
  const trendStats = $derived({
    daysLogged: dayData?.rolling7d?.daysLogged ?? trendLogged.length,
    avgCalories:
      dayData?.rolling7d?.avgCalories ??
      (trendLogged.length ? Math.round(trendLogged.reduce((s, d) => s + d.calories, 0) / trendLogged.length) : 0),
    avgProteinG:
      dayData?.rolling7d?.avgProteinG ??
      (trendLogged.length ? Math.round(trendLogged.reduce((s, d) => s + d.proteinG, 0) / trendLogged.length) : 0),
    emaCalories: Math.round(dayData?.rolling7d?.emaCalories ?? 0),
  })

  /** EMA per day: updates on logged days, carries forward across unlogged days. */
  const emaPerDay = $derived.by(() => {
    const series = exponentialMovingAverage(trendLogged.map((d) => d.calories))
    let idx = -1
    let last: number | null = null
    return trendDays.map((d) => {
      const logged = (d.count ?? (d.calories > 0 ? 1 : 0)) > 0
      if (logged) {
        idx += 1
        last = series[idx] ?? last
      }
      return last
    })
  })

  const trendScaleMax = $derived(
    Math.max(targets.calories * 1.2, ...trendDays.map((d) => d.calories), ...emaPerDay.map((v) => v ?? 0), 1),
  )

  const emaPoints = $derived.by(() => {
    const n = trendDays.length
    if (n === 0) return ''
    return emaPerDay
      .map((v, i) => (v === null ? null : `${((i + 0.5) / n) * 100},${100 - (v / trendScaleMax) * 100}`))
      .filter((p): p is string => p !== null)
      .join(' ')
  })

  async function loadDashboard(silent = false) {
    if (!silent) loading = true
    const mid = appState.activeMemberId
    const diabeticMid = diabeticMember?.id ?? null
    const qs = mid ? `memberId=${encodeURIComponent(mid)}` : ''
    try {
      const [
        logsRes,
        planRes,
        needsRes,
        storesRes,
        briefRes,
        usualsRes,
        tetrisRes,
        workRes,
        metricsRes,
        habitRes,
        glucoseRes,
        pantryRes,
      ] = await Promise.allSettled([
        api.getLogs(today, mid),
        api.getMealPlan(weekStart),
        api.getMealPlanNeeds(weekStart),
        api.listStores(),
        fetch(`/api/coach/briefing${qs ? `?${qs}` : ''}`).then((r) => (r.ok ? r.json() : null)),
        fetch(`/api/logs/usuals${qs ? `?${qs}` : ''}`).then((r) => (r.ok ? r.json() : null)),
        fetch(`/api/coach/macro-tetris${qs ? `?${qs}` : ''}`).then((r) => (r.ok ? r.json() : null)),
        fetch(`/api/workouts?date=${encodeURIComponent(today)}${qs ? `&${qs}` : ''}`).then((r) => (r.ok ? r.json() : null)),
        fetch(`/api/metrics?date=${encodeURIComponent(today)}${qs ? `&${qs}` : ''}`).then((r) => (r.ok ? r.json() : null)),
        fetch(`/api/habits?date=${encodeURIComponent(today)}${qs ? `&${qs}` : ''}`).then((r) => (r.ok ? r.json() : null)),
        diabeticMid
          ? fetchGlucoseDashboard({ memberId: diabeticMid, days: 14 })
          : Promise.resolve(null),
        appState.pantryEnabled ? api.listPantry() : Promise.resolve([] as PantryItemDTO[]),
      ])
      if (logsRes.status === 'fulfilled') {
        dayData = logsRes.value as DayResponse
        appState.pendingSolidifyCount = logsRes.value.pendingQueueCount
      }
      if (planRes.status === 'fulfilled') mealPlan = planRes.value
      if (needsRes.status === 'fulfilled') weekNeedsSummary = needsRes.value.summary
      if (storesRes.status === 'fulfilled') stores = storesRes.value
      if (briefRes.status === 'fulfilled' && briefRes.value?.ok) briefing = briefRes.value.briefing
      if (usualsRes.status === 'fulfilled' && usualsRes.value?.ok) usuals = usualsRes.value.usuals ?? []
      if (tetrisRes.status === 'fulfilled' && tetrisRes.value?.ok) macroTetris = tetrisRes.value.suggestions ?? []
      if (workRes.status === 'fulfilled' && workRes.value?.ok) todayWorkouts = workRes.value.sessions ?? []
      if (metricsRes.status === 'fulfilled' && metricsRes.value?.ok) todayWaterMl = metricsRes.value.todayMetric?.waterMl ?? 0
      if (habitRes.status === 'fulfilled' && habitRes.value?.ok) todayHabits = habitRes.value.habits ?? []
      if (glucoseRes.status === 'fulfilled') {
        glucoseSnapshot = glucoseRes.value
      }
      if (pantryRes.status === 'fulfilled') {
        pantryItems = pantryRes.value
      }
    } finally {
      if (!silent) loading = false
    }
  }

  async function quickLogUsual(item: (typeof usuals)[number]) {
    if (!appState.activeMember?.id || quickLoggingKey) return
    quickLoggingKey = item.key
    try {
      await api.createLog({
        memberId: appState.activeMember.id,
        logDate: today,
        mealSlot: item.mealSlot,
        title: item.title,
        productId: item.productId,
        recipeId: item.recipeId,
        servings: item.servings,
        grams: item.grams,
        calories: item.calories,
        proteinG: item.proteinG,
        carbsG: item.carbsG,
        fatG: item.fatG,
        fiberG: item.fiberG,
        addedSugarG: item.addedSugarG,
        sodiumMg: item.sodiumMg,
        captureMethod: 'manual',
      })
      playSfx('complete')
      appState.pushToast(`Logged "${item.title}" (+15 XP)`, 'success', 2500)
      await Promise.all([loadDashboard(true), habitatRef?.refreshCompanion()])
    } catch {
      appState.pushToast('Could not quick-log meal', 'danger')
    } finally {
      quickLoggingKey = null
    }
  }

  async function quickLogTetrisItem(s: (typeof macroTetris)[number]) {
    if (!appState.activeMember?.id || quickLoggingKey) return
    quickLoggingKey = s.id
    try {
      await api.createLog({
        memberId: appState.activeMember.id,
        logDate: today,
        title: s.title,
        productId: s.kind === 'product' ? s.id : null,
        recipeId: s.kind === 'recipe' ? s.id : null,
        servings: 1,
        captureMethod: 'db_search',
      })
      playSfx('complete')
      appState.pushToast(`Added "${s.title}" (+15 XP)`, 'success', 2500)
      await Promise.all([loadDashboard(true), habitatRef?.refreshCompanion()])
    } catch {
      appState.pushToast('Could not log suggestion', 'danger')
    } finally {
      quickLoggingKey = null
    }
  }

  async function quickToggleHabit(h: (typeof todayHabits)[number]) {
    if (!appState.activeMember?.id) return
    const res = await fetch(`/api/habits/${encodeURIComponent(h.id)}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId: appState.activeMember.id, date: today }),
    })
    const data = await res.json()
    if (res.ok && data.ok) {
      if (data.completed) {
        playSfx('complete')
        appState.pushToast(`Done: "${h.title}" (+${data.xpAwarded || h.xpValue} XP)`, 'success', 2200)
      }
      await Promise.all([loadDashboard(true), habitatRef?.refreshCompanion()])
    }
  }

  async function quickAddWater(deltaMl: number) {
    if (!appState.activeMember?.id) return
    const nextWater = Math.min(10000, todayWaterMl + deltaMl)
    const res = await fetch('/api/metrics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberId: appState.activeMember.id,
        metricDate: today,
        waterMl: nextWater,
      }),
    })
    if (res.ok) {
      todayWaterMl = nextWater
      playSfx('tap')
      void habitatRef?.refreshCompanion()
    }
  }

  $effect(() => {
    void appState.activeMemberId
    void diabeticMember?.id
    void appState.pantryEnabled
    void loadDashboard()
  })

  // Keep rollup totals fresh while background nutrition jobs are running.
  $effect(() => {
    const active = pendingLogs.length > 0
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (active) {
      pollTimer = setInterval(() => void loadDashboard(true), 4000)
    }
  })

  $effect(() => {
    const onJobFinished = () => {
      void loadDashboard(true)
    }
    window.addEventListener('mealplan:job-finished', onJobFinished)
    return () => window.removeEventListener('mealplan:job-finished', onJobFinished)
  })

  onDestroy(() => {
    if (pollTimer) clearInterval(pollTimer)
  })

  function logHref(entry: FoodLogDTO): string {
    return `/log?date=${encodeURIComponent(entry.logDate)}&focus=${encodeURIComponent(entry.id)}`
  }

  function planEntryHref(entry: MealPlanEntryDTO): string {
    if (entry.recipeId) return `/meals/recipes/${encodeURIComponent(entry.recipeId)}`
    return '/meals'
  }

  function dayShort(iso: string): string {
    const [y, m, d] = iso.split('-').map(Number)
    const dt = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1)
    return dt.toLocaleDateString(undefined, { weekday: 'short' })
  }

  function formatPlanDateChip(iso: string): string {
    if (iso === today) return 'Today'
    const [y, m, d] = iso.split('-').map(Number)
    const dt = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1)
    return dt.toLocaleDateString(undefined, { weekday: 'short', month: 'numeric', day: 'numeric' })
  }

  function pct(value: number, target: number): number {
    if (!target || target <= 0) return 0
    return Math.max(0, Math.min(100, Math.round((value / target) * 100)))
  }

  function fmt1(n: number): string {
    return Number.isInteger(n) ? String(n) : n.toFixed(1)
  }

  function isPending(entry: FoodLogDTO): boolean {
    return entry.enrichmentStatus === 'queued' || entry.enrichmentStatus === 'researching'
  }
</script>

<div class="space-y-5">
  <!-- Header -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="min-w-0">
      <h2 class="text-xl font-bold text-fg">
        {appState.activeMember ? `${appState.activeMember.displayName}’s Dashboard` : 'Dashboard'}
      </h2>
      <p class="text-xs text-muted mt-0.5">{todayLabel} · Daily nutrition rollup &amp; overview</p>
    </div>
    <div class="flex items-center gap-2">
      <Button size="sm" variant="ghost" onclick={() => loadDashboard()} disabled={loading}>
        <RefreshCw class={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
      </Button>
      <a
        href="/log"
        class="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-fg shadow-xs transition hover:brightness-110"
      >
        <UtensilsCrossed class="h-3.5 w-3.5" /> Open Food Log <ArrowRight class="h-3.5 w-3.5" />
      </a>
    </div>
  </div>

  {#if showStarterTargetBanner}
    <div class="flex items-center justify-between gap-3 rounded-xl border border-primary/25 bg-sidebar-accent/40 px-3.5 py-2 text-xs">
      <a
        href="/settings/profile"
        class="flex min-w-0 flex-1 items-center gap-2 font-medium text-sidebar-accent-fg hover:underline"
      >
        <SlidersHorizontal class="h-3.5 w-3.5 shrink-0 text-primary" />
        <span class="truncate">Using starter calorie target — personalize your stats &amp; goals →</span>
      </a>
      <button
        type="button"
        aria-label="Dismiss starter target reminder"
        onclick={dismissStarterBanner}
        class="shrink-0 rounded-md p-1 text-muted hover:bg-hover hover:text-fg cursor-pointer"
      >
        <X class="h-3.5 w-3.5" />
      </button>
    </div>
  {/if}

  <!-- Row 0 (Hero): Morning Briefing & 1-Tap Usuals + Interactive Nomkin Habitat -->
  <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
    <Card class="xl:col-span-7" title={briefing?.headline ?? 'Daily Pulse'} subtitle={briefing?.summary ?? 'Your food, movement, and quests in one view'}>
      <div class="space-y-3.5">
        {#if briefing?.highlights?.length}
          <ul class="space-y-1.5 text-xs text-fg/90">
            {#each briefing.highlights as item, idx (idx)}
              <li class="flex items-start gap-2">
                <Sparkles class="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
                <span>{item}</span>
              </li>
            {/each}
          </ul>
        {/if}

        {#if usuals.length > 0}
          <div class="border-t border-border pt-3 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <span class="text-[11px] font-bold uppercase tracking-wider text-muted">1-Tap Your Usuals</span>
              <a href="/log" class="text-[11px] font-semibold text-primary hover:underline">Full Timeline →</a>
            </div>
            <div class="flex flex-wrap gap-1.5">
              {#each usuals.slice(0, 6) as u (u.key)}
                <button
                  type="button"
                  disabled={quickLoggingKey === u.key}
                  onclick={() => void quickLogUsual(u)}
                  class="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-raised px-3 py-1 text-xs font-semibold text-fg hover:border-primary/50 hover:bg-hover transition cursor-pointer disabled:opacity-60"
                >
                  <Plus class="h-3 w-3 text-primary" />
                  <span class="truncate max-w-[12rem]">{u.title}</span>
                  {#if !appState.isKidProfile}
                    <span class="text-[10px] text-muted tabular-nums">{u.calories} kcal</span>
                  {/if}
                </button>
              {/each}
            </div>
          </div>
        {/if}

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
          <a href="/log" class="flex items-center gap-2 rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs font-bold text-fg hover:border-primary/50 transition">
            <UtensilsCrossed class="h-3.5 w-3.5 text-primary shrink-0" /> Log Meal
          </a>
          <a href="/move" class="flex items-center gap-2 rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs font-bold text-fg hover:border-primary/50 transition">
            <Dumbbell class="h-3.5 w-3.5 text-streak shrink-0" /> Move (Bolt)
          </a>
          <a href="/quests" class="flex items-center gap-2 rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs font-bold text-fg hover:border-primary/50 transition">
            <CheckSquare class="h-3.5 w-3.5 text-level shrink-0" /> Quests (Tally)
          </a>
          <a href="/chat" class="flex items-center gap-2 rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs font-bold text-fg hover:border-primary/50 transition">
            <MessageCircle class="h-3.5 w-3.5 text-xp shrink-0" /> Ask Crew
          </a>
        </div>
      </div>
    </Card>

    <div class="xl:col-span-5">
      <NomkinHabitat bind:this={habitatRef} />
    </div>
  </div>

  <!-- Core App Pillars (Navigation Hub — Meals, Plan, Groceries, Catalog) -->
  <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
    <a
      href="/log"
      class="group flex items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2.5 transition hover:border-primary/45 hover:bg-surface-raised nk-card"
    >
      <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-primary">
        <UtensilsCrossed class="h-4 w-4" />
      </span>
      <span class="min-w-0">
        <span class="block text-xs font-bold text-fg group-hover:text-primary transition">Food Log</span>
        <span class="block text-[11px] text-muted truncate tabular-nums">
          {logs.length > 0 ? `${logs.length} today · ${totals.calories} kcal` : 'Open 15-min day timeline'}
        </span>
      </span>
    </a>

    <a
      href="/meals"
      class="group flex items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2.5 transition hover:border-primary/45 hover:bg-surface-raised nk-card"
    >
      <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-primary">
        <ChefHat class="h-4 w-4" />
      </span>
      <span class="min-w-0">
        <span class="block text-xs font-bold text-fg group-hover:text-primary transition">Meal Planner</span>
        <span class="block text-[11px] text-muted truncate tabular-nums">
          {mealPlan.length > 0 ? `${mealPlan.length} planned this week` : 'Plan meals & what’s needed'}
        </span>
      </span>
    </a>

    <a
      href="/groceries"
      class="group flex items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2.5 transition hover:border-primary/45 hover:bg-surface-raised nk-card"
    >
      <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-primary">
        <ShoppingBasket class="h-4 w-4" />
      </span>
      <span class="min-w-0">
        <span class="block text-xs font-bold text-fg group-hover:text-primary transition">Grocery Lists</span>
        <span class="block text-[11px] text-muted truncate tabular-nums">
          {weekNeedsSummary && weekNeedsSummary.neededCount > 0
            ? `${weekNeedsSummary.neededCount} needed · ${weekNeedsSummary.onListCount} on list`
            : 'Build & shop by aisle'}
        </span>
      </span>
    </a>

    <a
      href="/catalog"
      class="group flex items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2.5 transition hover:border-primary/45 hover:bg-surface-raised nk-card"
    >
      <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-primary">
        <PackageSearch class="h-4 w-4" />
      </span>
      <span class="min-w-0">
        <span class="block text-xs font-bold text-fg group-hover:text-primary transition">Product Catalog</span>
        <span class="block text-[11px] text-muted truncate">Verified product cards &amp; nutrition</span>
      </span>
    </a>

    {#if appState.pantryEnabled}
      {@const pantryExpiringSoon = pantryItems.filter((p) => p.expiresAt && new Date(p.expiresAt).getTime() <= Date.now() + 5 * 24 * 60 * 60 * 1000).length}
      {@const pantryLow = pantryItems.filter((p) => p.percentRemaining <= 25).length}
      <a
        href="/pantry"
        class="group flex items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2.5 transition hover:border-primary/45 hover:bg-surface-raised nk-card"
      >
        <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-primary">
          <Package class="h-4 w-4" />
        </span>
        <span class="min-w-0">
          <span class="block text-xs font-bold text-fg group-hover:text-primary transition">Digital Pantry</span>
          <span class="block text-[11px] text-muted truncate tabular-nums">
            {#if pantryExpiringSoon > 0}
              {pantryExpiringSoon} expiring soon · {pantryItems.length} stocked
            {:else if pantryLow > 0}
              {pantryLow} running low · {pantryItems.length} stocked
            {:else if pantryItems.length > 0}
              {pantryItems.length} stocked items
            {:else}
              Track fridge, freezer &amp; pantry
            {/if}
          </span>
        </span>
      </a>
    {/if}
  </div>

  <!-- Blood Sugar Snapshot (Shown only when a household member has diabetes management enabled) -->
  {#if diabeticMember}
    {@const gProfile = normalizeDiabetesProfile(glucoseSnapshot?.profile ?? diabeticMember.diabetesProfileJson)}
    {@const gUnit = gProfile.glucoseUnit}
    {@const gStats = glucoseSnapshot?.stats ?? null}
    {@const gLatest = gStats?.latestReading ?? null}
    {@const gLatestCls = gLatest ? classifyGlucoseLevel(gLatest.valueMgDl, gProfile) : null}
    <Card class="border-primary/25">
      <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div class="flex items-start gap-3 min-w-0">
          <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
            <Droplet class="h-5 w-5" />
          </span>
          <div class="min-w-0 space-y-0.5">
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="text-sm font-bold text-fg">
                {diabeticMember.displayName}’s Blood Sugar Snapshot
              </h3>
              <Badge tone="primary">14-Day</Badge>
            </div>
            <p class="text-xs text-muted">
              Target {formatGlucoseValue(gProfile.targetLowMgDl, gUnit)}–{formatGlucoseValue(gProfile.targetHighMgDl, gUnit)} {gUnit}
              {#if gStats && gStats.count > 0}
                · {gStats.count} {gStats.count === 1 ? 'reading' : 'readings'} logged
              {/if}
            </p>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-3 sm:gap-5">
          <!-- Latest Reading -->
          <div class="min-w-[125px]">
            <p class="text-[10px] font-semibold uppercase tracking-wider text-muted">Latest Reading</p>
            {#if gLatest && gLatestCls}
              {@const gDate = new Date(gLatest.recordedAt)}
              {@const gAgeMs = Date.now() - gDate.getTime()}
              {@const isStale = Number.isFinite(gAgeMs) && gAgeMs > 24 * 3600_000}
              {@const gStamp = Number.isNaN(gDate.getTime()) ? '' : gDate.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
              <div class="flex items-center gap-2 mt-0.5">
                <span class="text-lg font-extrabold text-fg tabular-nums">
                  {formatGlucose(gLatest.valueMgDl, gUnit)}
                </span>
                <Badge tone={gLatestCls.tone}>{gLatestCls.label}</Badge>
              </div>
              <p class={`text-[10px] truncate ${isStale ? 'text-warning font-medium' : 'text-muted'}`}>
                {GLUCOSE_CONTEXT_LABELS[gLatest.context] ?? gLatest.context}{gStamp ? ` · ${gStamp}` : ''}{isStale ? ' · Stale (>24h)' : ''}
              </p>
            {:else}
              <p class="text-sm font-semibold text-muted mt-0.5">No readings yet</p>
            {/if}
          </div>

          <!-- 14-Day TIR -->
          <div class="min-w-[110px]">
            <p class="text-[10px] font-semibold uppercase tracking-wider text-muted">14-Day TIR</p>
            <p class="text-lg font-extrabold text-fg tabular-nums mt-0.5">
              {gStats && gStats.count > 0 ? `${gStats.tir.inRangePct}%` : '—'}
            </p>
            <div class="mt-1 flex h-1.5 w-24 overflow-hidden rounded-full bg-surface-raised border border-border">
              {#if gStats && gStats.count > 0}
                {#if gStats.tir.urgentLowPct > 0}
                  <div style={`width:${gStats.tir.urgentLowPct}%;background:#991b1b`}></div>
                {/if}
                {#if gStats.tir.lowPct > 0}
                  <div style={`width:${gStats.tir.lowPct}%;background:#ef4444`}></div>
                {/if}
                {#if gStats.tir.inRangePct > 0}
                  <div style={`width:${gStats.tir.inRangePct}%;background:#16a34a`}></div>
                {/if}
                {#if gStats.tir.highPct > 0}
                  <div style={`width:${gStats.tir.highPct}%;background:#f59e0b`}></div>
                {/if}
                {#if gStats.tir.veryHighPct > 0}
                  <div style={`width:${gStats.tir.veryHighPct}%;background:#ea580c`}></div>
                {/if}
              {/if}
            </div>
          </div>

          <!-- 14-Day GMI -->
          <div class="min-w-[72px]">
            <p class="text-[10px] font-semibold uppercase tracking-wider text-muted">GMI</p>
            <p class="text-lg font-extrabold text-primary tabular-nums mt-0.5">
              {gStats?.gmiPct != null ? `${gStats.gmiPct.toFixed(1)}%` : '—'}
            </p>
            <p class="text-[10px] text-muted tabular-nums">
              {gStats?.meanMgDl != null ? `Avg ${formatGlucoseValue(gStats.meanMgDl, gUnit)}` : 'Est. A1C'}
            </p>
          </div>

          <a
            href="/glucose"
            class="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-3.5 text-xs font-semibold text-primary-fg shadow-xs transition hover:brightness-110 shrink-0"
          >
            <Droplet class="h-3.5 w-3.5" /> Log Meter Reading <ArrowRight class="h-3.5 w-3.5" />
          </a>
        </div>
      </div>
    </Card>
  {/if}

  <!-- Row 1: Daily Kcal & Macro Rollup + 7-Day Trend -->
  <div data-crew-target="macros" class="grid grid-cols-1 xl:grid-cols-12 gap-5">
    <Card
      class="xl:col-span-7"
      title={appState.isKidProfile ? 'Today’s Growth & Nourishment' : 'Today’s Kcal & Macros'}
      subtitle={appState.isKidProfile
        ? 'Protein, fiber and wholesome energy — no deficit counters'
        : `Target ${targets.calories} kcal · ${targets.proteinG}g P · ${targets.carbsG}g C · ${targets.fatG}g F · ${targets.fiberG}g fiber`}
    >
      {#snippet actions()}
        {#if appState.isKidProfile}
          <Badge tone="success"><Sprout class="h-3 w-3" /> Growth Mode</Badge>
        {:else}
          <a href="/log" class="text-xs font-medium text-primary hover:underline">Food Log →</a>
        {/if}
      {/snippet}

      <div class="flex flex-col sm:flex-row items-center gap-5">
        {#if !appState.isKidProfile}
          <div class="flex flex-col items-center gap-1.5 shrink-0">
            <MacroRing
              value={totals.calories}
              target={targets.calories}
              label="Calories"
              unit="kcal"
              color={caloriesRemaining < 0 ? 'var(--color-warning)' : 'var(--mp-primary)'}
              size={140}
            />
            <p class="text-xs tabular-nums {caloriesRemaining < 0 ? 'text-warning font-semibold' : 'text-muted'}">
              {caloriesRemaining >= 0
                ? `${caloriesRemaining} kcal remaining`
                : `${Math.abs(caloriesRemaining)} kcal over`}
            </p>
          </div>
        {/if}

        <div class="w-full flex-1 min-w-0 space-y-3">
          {#each macroBars as bar (bar.key)}
            {@const p = pct(bar.value, bar.target)}
            <div>
              <div class="flex items-baseline justify-between gap-2 text-xs">
                <span class="font-medium text-fg">{bar.label}</span>
                <span class="tabular-nums text-muted">
                  <strong class="text-fg">{fmt1(bar.value)}g</strong> / {bar.target}g
                  <span class="ml-1 text-[11px]">{p}%</span>
                </span>
              </div>
              <div class="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface-raised border border-border">
                <div
                  class="h-full rounded-full transition-all duration-500"
                  style={`width:${p}%;background:${bar.color}`}
                ></div>
              </div>
            </div>
          {/each}
        </div>
      </div>

      <div class="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-border pt-3 text-xs text-muted">
        <span>Added sugar <strong class="text-fg tabular-nums">{fmt1(totals.addedSugarG)}g</strong></span>
        <span>Sodium <strong class="text-fg tabular-nums">{totals.sodiumMg} mg</strong></span>
        <span>Logged <strong class="text-fg tabular-nums">{logs.length}</strong></span>
        {#if pendingLogs.length > 0}
          <a href="/log" class="inline-flex items-center gap-1 text-primary hover:underline">
            <Loader2 class="h-3 w-3 animate-spin" /> {pendingLogs.length} researching — totals updating
          </a>
        {/if}
        {#if reviewLogs.length > 0}
          <a href="/log" class="inline-flex items-center gap-1 text-warning font-medium hover:underline">
            <AlertTriangle class="h-3 w-3" /> {reviewLogs.length} needs review
          </a>
        {/if}
      </div>
    </Card>

    <Card
      class="xl:col-span-5"
      title={appState.isKidProfile ? '7-Day Energy Pattern' : '7-Day Trend'}
      subtitle={trendStats.daysLogged > 0
        ? `${trendStats.daysLogged}/7 days logged · click any day to open its log`
        : 'Log meals in Food Log to build your 7-day trend'}
    >
      {#snippet actions()}
        <Badge tone="neutral"><TrendingUp class="h-3 w-3" /> EMA</Badge>
      {/snippet}

      <div class="relative h-40 pt-2">
        <div class="flex h-full items-end justify-between gap-1 sm:gap-2">
          {#each trendDays as day (day.date)}
            {@const goal = day.targetCalories || targets.calories || 1}
            {@const barH = Math.max(day.calories > 0 ? 4 : 2, Math.round((day.calories / trendScaleMax) * 100))}
            {@const over = !appState.isKidProfile && day.calories > goal * 1.05}
            <a
              href={`/log?date=${encodeURIComponent(day.date)}`}
              title={`Open Food Log for ${day.date} (${Math.round(day.calories)} kcal)`}
              class="group/bar flex h-full flex-1 min-w-0 flex-col items-center justify-end gap-1 rounded-md transition hover:bg-hover/40"
            >
              <span class="text-[10px] font-medium text-muted tabular-nums truncate max-w-full">
                {day.calories > 0 ? Math.round(day.calories) : '—'}
              </span>
              <div class="relative flex w-full max-w-9 flex-1 items-end">
                <div
                  class={`w-full rounded-md transition-all duration-300 group-hover/bar:brightness-110 ${
                    day.calories === 0 ? 'bg-border/60' : over ? 'bg-warning/80' : 'bg-primary/80'
                  }`}
                  style={`height:${barH}%`}
                ></div>
              </div>
              <span class={`text-[11px] ${day.date === today ? 'text-primary font-bold' : 'text-muted font-medium'}`}>
                {dayShort(day.date)}
              </span>
            </a>
          {/each}
        </div>

        {#if trendDays.length > 0}
          <div class="pointer-events-none absolute inset-x-0 top-[calc(0.5rem+19px)] bottom-[21px]">
            {#if !appState.isKidProfile}
              <div
                class="absolute inset-x-0 border-t border-dashed border-fg/30"
                style={`bottom:${(targets.calories / trendScaleMax) * 100}%`}
                title="Daily target"
              ></div>
            {/if}
            {#if emaPoints}
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" class="absolute inset-0 h-full w-full overflow-visible">
                <polyline
                  points={emaPoints}
                  fill="none"
                  stroke="var(--color-macro-protein)"
                  stroke-width="2"
                  vector-effect="non-scaling-stroke"
                  stroke-linejoin="round"
                  stroke-linecap="round"
                />
              </svg>
            {/if}
          </div>
        {/if}
      </div>

      <div class="mt-3 grid grid-cols-3 gap-2 rounded-xl border border-border bg-surface-raised p-2.5 text-center">
        <div>
          <p class="text-[10px] text-muted">7-day avg</p>
          <p class="text-sm font-bold text-fg tabular-nums">{trendStats.avgCalories || '—'}{trendStats.avgCalories ? ' kcal' : ''}</p>
        </div>
        <div>
          <p class="text-[10px] text-muted">EMA trend</p>
          <p class="text-sm font-bold tabular-nums" style="color:var(--color-macro-protein)">
            {trendStats.emaCalories || '—'}{trendStats.emaCalories ? ' kcal' : ''}
          </p>
        </div>
        <div>
          <p class="text-[10px] text-muted">Avg protein</p>
          <p class="text-sm font-bold text-fg tabular-nums">{trendStats.avgProteinG ? `${Math.round(trendStats.avgProteinG)}g` : '—'}</p>
        </div>
      </div>
    </Card>
  </div>

  <!-- Row 1.5: Macro Tetris / Growth Boosters + Today's Movement (Bolt) + Quests & Habits (Tally) -->
  <div class="grid grid-cols-1 xl:grid-cols-12 gap-5">
    <Card
      class="xl:col-span-4"
      title={appState.isKidProfile ? 'Growth Boosters' : 'Smart Macro Fits'}
      subtitle={appState.isKidProfile
        ? 'Colorful whole-food fuel & fiber snacks'
        : 'Real foods & recipes that fit your remaining targets cleanly'}
    >
      {#if macroTetris.length === 0}
        <p class="py-4 text-xs text-muted">
          Save more verified Product Cards or Recipes to unlock personalized smart fits.
        </p>
      {:else}
        <div class="space-y-2">
          {#each macroTetris as item (item.id)}
            <div class="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised px-3 py-2">
              <div class="min-w-0">
                <p class="text-xs font-bold text-fg truncate">{item.title}</p>
                <p class="text-[10px] text-muted truncate">
                  {item.fitReason}{!appState.isKidProfile ? ` · ${item.calories} kcal` : ''}
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={quickLoggingKey === item.id}
                onclick={() => void quickLogTetrisItem(item)}
              >
                <Plus class="h-3 w-3" /> Log
              </Button>
            </div>
          {/each}
        </div>
      {/if}
    </Card>

    <div data-crew-anchor="workouts" class="xl:col-span-4">
      <Card
        title="Movement & Hydration (Bolt)"
        subtitle={todayWorkouts.length > 0
          ? `${todayWorkouts.reduce((s, w) => s + w.durationMinutes, 0)} min active today`
          : 'Log sessions, steps, or hydration for +30 XP'}
      >
        {#snippet actions()}
          <a href="/move" class="text-xs font-semibold text-primary hover:underline">Move HQ →</a>
        {/snippet}
        <div class="space-y-3">
          <div class="flex items-center justify-between rounded-xl border border-border bg-surface-raised px-3 py-2">
            <span class="text-xs font-bold text-fg flex items-center gap-1.5">
              <Droplets class="h-3.5 w-3.5 text-xp" /> Water: <span class="tabular-nums text-xp">{todayWaterMl} ml</span>
            </span>
            <div class="flex gap-1.5">
              <Button size="sm" variant="secondary" onclick={() => void quickAddWater(250)}>+250ml</Button>
              <Button size="sm" variant="outline" onclick={() => void quickAddWater(500)}>+500ml</Button>
            </div>
          </div>

          {#if todayWorkouts.length > 0}
            <div class="space-y-1.5">
              {#each todayWorkouts.slice(0, 3) as w (w.id)}
                <div class="flex items-center justify-between rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs">
                  <span class="font-semibold text-fg truncate">{w.title}</span>
                  <span class="text-[11px] text-muted tabular-nums shrink-0">{w.durationMinutes} min</span>
                </div>
              {/each}
            </div>
          {:else}
            <p class="text-xs text-muted">No workouts logged today yet — jump to Move HQ or ask Bolt!</p>
          {/if}
        </div>
      </Card>
    </div>

    <div data-crew-anchor="quests" class="xl:col-span-4">
      <Card
        title="Today’s Quests & Habits (Tally)"
        subtitle={todayHabits.length > 0
          ? `${todayHabits.filter((h) => h.completedToday).length}/${todayHabits.length} done today`
          : 'Track daily habits with grace-day protection'}
      >
        {#snippet actions()}
          <a href="/quests" class="text-xs font-semibold text-primary hover:underline">Quests →</a>
        {/snippet}
        {#if todayHabits.length === 0}
          <div class="py-3 space-y-2">
            <p class="text-xs text-muted">No daily habits yet — build your board with Tally!</p>
            <a href="/quests" class="inline-flex text-xs font-semibold text-primary hover:underline">
              + Create First Habit →
            </a>
          </div>
        {:else}
          <div class="space-y-1.5">
            {#each todayHabits.slice(0, 5) as h (h.id)}
              <button
                type="button"
                onclick={() => void quickToggleHabit(h)}
                class={`flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                  h.completedToday
                    ? 'border-success/45 bg-success/10 text-success'
                    : 'border-border bg-surface-raised text-fg hover:border-primary/40'
                }`}
              >
                <span class="flex items-center gap-2 min-w-0">
                  <span
                    class={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                      h.completedToday ? 'border-success bg-success text-primary-fg' : 'border-input bg-surface'
                    }`}
                  >
                    {#if h.completedToday}<Check class="h-3 w-3" />{/if}
                  </span>
                  <span class={`truncate font-semibold ${h.completedToday ? 'line-through' : ''}`}>{h.title}</span>
                </span>
                <span class="text-[10px] font-bold text-streak shrink-0 tabular-nums">
                  {h.streak?.currentStreak ?? 0}d
                </span>
              </button>
            {/each}
          </div>
        {/if}
      </Card>
    </div>
  </div>

  <!-- Row 2: Read-Only Today's Meals Rollup + Weekly Plan & Stores Snapshot -->
  <div data-crew-anchor="timeline" class="grid grid-cols-1 xl:grid-cols-12 gap-5">
    <Card
      class="xl:col-span-7"
      title="Today’s Meals Rollup"
      subtitle={sortedLogs.length > 0
        ? `${sortedLogs.length} ${sortedLogs.length === 1 ? 'item' : 'items'} · ${totals.calories} kcal · ${fmt1(totals.proteinG)}g P · ${fmt1(totals.carbsG)}g C · ${fmt1(totals.fatG)}g F`
        : 'Read-only summary of today’s logged foods'}
    >
      {#snippet actions()}
        <a href="/log" class="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">
          Manage in Food Log <ArrowRight class="h-3.5 w-3.5" />
        </a>
      {/snippet}

      {#if loading && !dayData}
        <div class="py-10 flex items-center justify-center gap-2 text-xs text-muted">
          <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading today’s rollup…
        </div>
      {:else if sortedLogs.length === 0}
        <div class="py-8 text-center space-y-3">
          <img
            src="/brand/nomkin-icon.png"
            alt="Nomkin"
            class="h-12 w-12 mx-auto rounded-2xl border border-border pixel-art opacity-90"
          />
          <div>
            <p class="text-sm font-semibold text-fg">Nothing logged yet today</p>
            <p class="mt-0.5 text-xs text-muted">Use Food Log to add meals on your 15-minute day timeline.</p>
          </div>
          <a
            href="/log"
            class="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-fg hover:brightness-110 transition"
          >
            Open Food Log <ArrowRight class="h-3.5 w-3.5" />
          </a>
        </div>
      {:else}
        <div class="divide-y divide-border/70 -mx-1">
          {#each sortedLogs as entry (entry.id)}
            {@const clock = displayClockForLog(entry)}
            {@const pending = isPending(entry)}
            {@const review = entry.enrichmentStatus === 'needs_confirm'}
            {@const img = entry.productImageUrl ?? null}
            <a
              href={logHref(entry)}
              data-log-id={entry.id}
              class="group flex items-center justify-between gap-3 rounded-lg px-2 py-2.5 transition hover:bg-hover/65"
            >
              <div class="flex min-w-0 items-center gap-2.5">
                <span class="inline-flex w-14 shrink-0 items-center justify-center rounded-md border border-border/70 bg-surface-raised px-1.5 py-0.5 font-mono text-[10px] font-semibold text-muted tabular-nums">
                  {clock || '—'}
                </span>

                {#if img}
                  <ProductThumb src={img} alt={entry.title} size="sm" class="h-7 w-7 shrink-0 rounded-lg" />
                {:else if pending}
                  <span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-primary">
                    <Loader2 class="h-3.5 w-3.5 animate-spin" />
                  </span>
                {:else if review}
                  <span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-warning/15 text-warning">
                    <AlertTriangle class="h-3.5 w-3.5" />
                  </span>
                {:else}
                  <span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-surface-raised border border-border text-primary">
                    {#if entry.entryKind === 'meal' || (entry.items && entry.items.length > 1)}
                      <UtensilsCrossed class="h-3.5 w-3.5" />
                    {:else}
                      <CheckCircle2 class="h-3.5 w-3.5 text-success" />
                    {/if}
                  </span>
                {/if}

                <div class="min-w-0">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span class="truncate text-xs font-semibold text-fg group-hover:text-primary transition">
                      {entry.title}
                    </span>
                    {#if entry.servings && Math.abs(entry.servings - 1) > 0.01}
                      <span class="shrink-0 rounded bg-surface-raised border border-border px-1 py-0.25 text-[10px] font-semibold text-muted tabular-nums">
                        ×{fmt1(entry.servings)}
                      </span>
                    {/if}
                  </div>
                  <div class="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted tabular-nums">
                    {#if pending}
                      <span class="text-primary font-medium">Researching nutrition…</span>
                    {:else if review}
                      <span class="text-warning font-medium">Needs confirmation</span>
                    {:else}
                      <span class="text-macro-protein font-medium">{fmt1(entry.proteinG)}g P</span>
                      <span>· {fmt1(entry.carbsG)}g C</span>
                      <span>· {fmt1(entry.fatG)}g F</span>
                    {/if}
                  </div>
                </div>
              </div>

              <div class="flex shrink-0 items-center gap-2">
                {#if !appState.isKidProfile}
                  <span class="text-xs font-bold text-fg tabular-nums">
                    {pending && !entry.calories ? '…' : `${Math.round(entry.calories)} kcal`}
                  </span>
                {/if}
                <ArrowRight class="h-3.5 w-3.5 text-muted opacity-0 group-hover:opacity-100 transition" />
              </div>
            </a>
          {/each}
        </div>
      {/if}
    </Card>

    <Card
      class="xl:col-span-5"
      title="This Week’s Meals &amp; Grocery Needs"
      subtitle={mealPlan.length > 0
        ? `${mealPlan.length} planned ${mealPlan.length === 1 ? 'meal' : 'meals'} · ${weekNeedsSummary?.neededCount ?? 0} needed items`
        : 'Schedule meals and build your grocery list'}
    >
      {#snippet actions()}
        <a href="/meals" class="text-xs font-medium text-primary hover:underline">Meal Planner →</a>
      {/snippet}

      <div class="space-y-4">
        {#if weekNeedsSummary && (weekNeedsSummary.totalCount > 0 || weekNeedsSummary.neededCount > 0)}
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-sidebar-accent/35 px-3 py-2.5">
            <div class="flex flex-wrap items-center gap-1.5 text-xs">
              <Badge tone="primary">{weekNeedsSummary.neededCount} needed</Badge>
              {#if weekNeedsSummary.onListCount > 0}
                <Badge tone="success">{weekNeedsSummary.onListCount} on list</Badge>
              {/if}
              {#if weekNeedsSummary.haveItCount > 0}
                <Badge tone="neutral">{weekNeedsSummary.haveItCount} have it</Badge>
              {/if}
            </div>
            <a
              href="/groceries"
              class="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
            >
              Grocery List <ArrowRight class="h-3 w-3" />
            </a>
          </div>
        {/if}

        {#if weekPlanEntries.length > 0}
          <div class="space-y-1.5">
            {#each weekPlanEntries as entry (entry.id)}
              <a
                href={planEntryHref(entry)}
                class="group flex items-center justify-between gap-2.5 rounded-xl border border-border bg-surface-raised/70 px-3 py-2 transition hover:border-primary/45 hover:bg-hover/60"
              >
                <div class="flex min-w-0 items-center gap-2.5">
                  <span
                    class={`shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                      entry.planDate === today
                        ? 'bg-sidebar-accent text-sidebar-accent-fg border border-primary/35'
                        : 'bg-surface border border-border text-muted'
                    }`}
                  >
                    {formatPlanDateChip(entry.planDate)}
                  </span>
                  <div class="min-w-0">
                    <p class="truncate text-xs font-semibold text-fg group-hover:text-primary transition">
                      {entry.title}
                    </p>
                    {#if entry.recipe && entry.recipe.caloriesPerServing > 0}
                      <p class="text-[10px] text-muted tabular-nums">
                        {Math.round(entry.recipe.caloriesPerServing)} kcal · {fmt1(entry.recipe.proteinPerServingG)}g P / serving
                      </p>
                    {:else if entry.items && entry.items.length > 0}
                      <p class="text-[10px] text-muted tabular-nums">
                        {entry.items.length} needed {entry.items.length === 1 ? 'item' : 'items'}
                      </p>
                    {/if}
                  </div>
                </div>
                <ArrowRight class="h-3.5 w-3.5 shrink-0 text-muted group-hover:text-primary transition" />
              </a>
            {/each}
          </div>
        {:else}
          <div class="rounded-xl border border-dashed border-border bg-surface-raised/50 p-4 text-center space-y-2">
            <CalendarDays class="h-6 w-6 text-muted mx-auto" />
            <p class="text-xs text-muted">No meals scheduled for this week yet.</p>
            <div class="flex flex-wrap items-center justify-center gap-2 pt-0.5">
              <a
                href="/meals"
                class="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-2.5 text-[11px] font-semibold text-primary-fg hover:brightness-110"
              >
                Open Meal Planner <ArrowRight class="h-3 w-3" />
              </a>
              <a
                href="/meals?tab=cookbooks"
                class="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-surface px-2.5 text-[11px] font-semibold text-fg hover:bg-hover"
              >
                Cookbooks
              </a>
            </div>
          </div>
        {/if}

        <!-- Quick Grocery & Approved Stores Snapshot -->
        <div class="border-t border-border pt-3 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="flex items-center gap-1.5 text-xs font-semibold text-fg">
              <Store class="h-3.5 w-3.5 text-primary" /> Local Stores
            </span>
            <div class="flex items-center gap-3">
              <a href="/groceries" class="text-[11px] font-medium text-primary hover:underline">
                Grocery Lists →
              </a>
              <a href="/stores" class="text-[11px] font-medium text-muted hover:text-primary hover:underline">
                Manage Stores →
              </a>
            </div>
          </div>
          {#if approvedStores.length > 0}
            <div class="flex flex-wrap gap-1.5">
              {#each approvedStores.slice(0, 5) as store (store.id)}
                <a
                  href="/stores"
                  class="inline-flex items-center gap-1 rounded-full border border-border bg-surface-raised px-2.5 py-0.5 text-[11px] font-medium text-fg hover:border-primary/50"
                >
                  <span>{store.name}</span>
                </a>
              {/each}
              {#if approvedStores.length > 5}
                <a
                  href="/stores"
                  class="inline-flex items-center rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-muted hover:text-fg"
                >
                  +{approvedStores.length - 5} more
                </a>
              {/if}
            </div>
          {:else}
            <p class="text-[11px] text-muted">
              No approved local stores yet — <a href="/stores" class="text-primary font-medium hover:underline">find stores near you</a>.
            </p>
          {/if}
        </div>
      </div>
    </Card>
  </div>
</div>
