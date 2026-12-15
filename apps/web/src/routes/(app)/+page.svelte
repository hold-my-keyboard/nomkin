<script lang="ts">
  import { onDestroy } from 'svelte'
  import { exponentialMovingAverage } from '@meal-plan/domain'
  import { Badge, Button, Card, MacroRing, Select, VoiceInput, type SelectOption } from '@meal-plan/ui'
  import {
    ArrowRight,
    Bot,
    Camera,
    CalendarDays,
    CheckCircle2,
    ChefHat,
    Clock,
    Loader2,
    RefreshCw,
    ScanSearch,
    SlidersHorizontal,
    Sparkles,
    Sprout,
    TrendingUp,
    X,
    Zap,
  } from '@lucide/svelte'
  import {
    api,
    type FoodLogDTO,
    type LogsDayResponse,
    type MealPlanEntryDTO,
    type MealSlot,
    type RollingDaySummary,
  } from '$lib/client/api'
  import { computeTotalsFromPerServing, formatServings } from '$lib/client/log-math'
  import { appState, startOfWeekIso, todayIso } from '$lib/client/state.svelte'
  import PlatePhotoModal from '$lib/components/PlatePhotoModal.svelte'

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

  const SLOT_ORDER: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'snack', 'drink']
  const SLOT_LABEL: Record<MealSlot, string> = {
    breakfast: 'Breakfast',
    lunch: 'Lunch',
    dinner: 'Dinner',
    snack: 'Snacks',
    drink: 'Drinks',
  }
  const QUICK_SLOTS: SelectOption[] = SLOT_ORDER.map((s) => ({
    value: s,
    label: s === 'snack' ? 'Snack' : s === 'drink' ? 'Drink' : SLOT_LABEL[s],
  }))

  function defaultSlotForNow(): MealSlot {
    const h = new Date().getHours()
    if (h < 11) return 'breakfast'
    if (h < 15) return 'lunch'
    if (h >= 17 && h < 21) return 'dinner'
    return 'snack'
  }

  let loading = $state(true)
  let dayData = $state<DayResponse | null>(null)
  let mealPlan = $state<MealPlanEntryDTO[]>([])

  // Quick log bar
  let quickText = $state('')
  let quickSlot = $state<MealSlot>(defaultSlotForNow())
  let quickSubmitting = $state(false)
  let researchingLogId = $state<string | null>(null)
  let loggingDinner = $state(false)
  let photoModalOpen = $state(false)
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let starterBannerDismissed = $state(false)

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
  const todayLabel = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })

  const logs = $derived<FoodLogDTO[]>(dayData?.logs ?? [])
  const pendingLogs = $derived(
    logs.filter((l) => l.enrichmentStatus === 'queued' || l.enrichmentStatus === 'researching'),
  )
  const reviewLogs = $derived(logs.filter((l) => l.enrichmentStatus === 'needs_confirm'))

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

  /** Log rows already store TOTAL macros (servings multiplied) — just sum them. */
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

  const slotGroups = $derived(
    SLOT_ORDER.map((slot) => {
      const rows = logs.filter((l) => l.mealSlot === slot)
      return { slot, label: SLOT_LABEL[slot], rows, totals: sumLogs(rows) }
    }).filter((g) => g.rows.length > 0),
  )

  const macroBars = $derived([
    { key: 'protein', label: 'Protein', value: totals.proteinG, target: targets.proteinG, color: 'var(--color-macro-protein)' },
    { key: 'carbs', label: 'Carbs', value: totals.carbsG, target: targets.carbsG, color: 'var(--color-macro-carbs)' },
    { key: 'fat', label: 'Fat', value: totals.fatG, target: targets.fatG, color: 'var(--color-macro-fat)' },
    { key: 'fiber', label: 'Fiber', value: totals.fiberG, target: targets.fiberG, color: 'var(--color-macro-fiber)' },
  ])

  // 7-day trend from GET /api/logs `rolling7d` (falls back to rolling7Days).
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

  const tonightsDinner = $derived(
    mealPlan.find((e) => e.planDate === today && e.mealSlot === 'dinner') ??
      mealPlan.find((e) => e.planDate === today) ??
      null,
  )
  const dinnerAlreadyLogged = $derived(
    !!tonightsDinner && logs.some((l) => l.recipeId && l.recipeId === tonightsDinner.recipeId),
  )

  async function loadDashboard(silent = false) {
    if (!silent) loading = true
    try {
      const [logsRes, planRes] = await Promise.allSettled([
        api.getLogs(today, appState.activeMemberId),
        api.getMealPlan(weekStart),
      ])
      if (logsRes.status === 'fulfilled') {
        dayData = logsRes.value as DayResponse
        appState.pendingSolidifyCount = logsRes.value.pendingQueueCount
      }
      if (planRes.status === 'fulfilled') mealPlan = planRes.value
    } finally {
      if (!silent) loading = false
    }
  }

  $effect(() => {
    void appState.activeMemberId
    void loadDashboard()
  })

  // Poll while any entry is still queued/researching so inline status stays live.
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

  async function researchLoggedMeal(logId: string) {
    researchingLogId = logId
    try {
      await api.solidifyLog(logId)
      await loadDashboard(true)
      appState.pushToast('Nutrition research updated', 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Research failed', 'danger')
    } finally {
      researchingLogId = null
    }
  }

  async function submitQuickLog(text = quickText) {
    const trimmed = text.trim()
    if (!trimmed || quickSubmitting) return
    quickSubmitting = true
    try {
      await api.createLog({
        memberId: appState.activeMemberId,
        logDate: today,
        mealSlot: quickSlot,
        title: trimmed,
        rawInputText: trimmed,
        captureMethod: 'voice',
        enqueueSolidify: true,
        servings: 1,
      })
      quickText = ''
      appState.pushToast('Logged — researching nutrition…', 'success')
      await loadDashboard(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Quick log failed', 'danger')
    } finally {
      quickSubmitting = false
    }
  }

  async function logPlannedDinner() {
    if (!tonightsDinner || loggingDinner) return
    const portion =
      (appState.activeMemberId ? tonightsDinner.memberPortionsJson?.[appState.activeMemberId] : undefined) ?? 1
    const recipe = tonightsDinner.recipe
    const hasNutrition = !!recipe && typeof recipe.caloriesPerServing === 'number' && recipe.caloriesPerServing > 0
    loggingDinner = true
    try {
      if (hasNutrition && recipe) {
        // Per-serving × portion → TOTAL macros before POST.
        const t = computeTotalsFromPerServing(
          {
            calories: recipe.caloriesPerServing,
            proteinG: recipe.proteinPerServingG,
            carbsG: recipe.carbsPerServingG,
            fatG: recipe.fatPerServingG,
            fiberG: recipe.fiberPerServingG,
          },
          portion,
        )
        await api.createLog({
          memberId: appState.activeMemberId,
          logDate: today,
          mealSlot: 'dinner',
          recipeId: tonightsDinner.recipeId,
          title: tonightsDinner.title,
          captureMethod: 'planned_meal',
          servings: portion,
          calories: t.calories,
          proteinG: t.proteinG,
          carbsG: t.carbsG,
          fatG: t.fatG,
          fiberG: t.fiberG,
        })
      } else {
        // No recipe nutrition on file — let the researcher solidify it.
        await api.createLog({
          memberId: appState.activeMemberId,
          logDate: today,
          mealSlot: 'dinner',
          recipeId: tonightsDinner.recipeId,
          title: tonightsDinner.title,
          rawInputText: tonightsDinner.title,
          captureMethod: 'planned_meal',
          servings: portion,
          enqueueSolidify: true,
        })
      }
      appState.pushToast(`Logged "${tonightsDinner.title}" (${formatServings(portion)})`, 'success')
      await loadDashboard(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not log planned dinner', 'danger')
    } finally {
      loggingDinner = false
    }
  }

  function logHref(entry: FoodLogDTO): string {
    return `/log?date=${encodeURIComponent(entry.logDate)}&focus=${encodeURIComponent(entry.id)}`
  }

  function dayShort(iso: string): string {
    const [y, m, d] = iso.split('-').map(Number)
    const dt = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1)
    return dt.toLocaleDateString(undefined, { weekday: 'short' })
  }

  function pct(value: number, target: number): number {
    if (!target || target <= 0) return 0
    return Math.max(0, Math.min(100, Math.round((value / target) * 100)))
  }

  function fmt1(n: number): string {
    return Number.isInteger(n) ? String(n) : n.toFixed(1)
  }
</script>

<div class="space-y-5">
  <!-- Header -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="min-w-0">
      <h2 class="text-xl font-bold text-fg">
        {appState.activeMember ? `${appState.activeMember.displayName}’s Today` : 'Today'}
      </h2>
      <p class="text-xs text-muted mt-0.5">{todayLabel}</p>
    </div>
    <Button size="sm" variant="ghost" onclick={() => loadDashboard()} disabled={loading}>
      <RefreshCw class={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
    </Button>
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

  <!-- Quick Log Bar -->
  <Card>
    <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
      <div class="w-full sm:w-36 shrink-0">
        <Select
          ariaLabel="Meal slot"
          items={QUICK_SLOTS}
          value={quickSlot}
          onchange={(v) => (quickSlot = v as MealSlot)}
          class="h-10"
        />
      </div>
      <div class="flex-1 min-w-0">
        <VoiceInput
          bind:value={quickText}
          sttReady={appState.sttReady}
          ariaLabel="Quick food log"
          placeholder="What did you eat? Type or dictate — nutrition is researched automatically"
          onsubmit={(val) => submitQuickLog(val)}
        />
      </div>
      <div class="flex gap-2 shrink-0">
        <Button
          variant="secondary"
          size="md"
          class="h-10"
          onclick={() => (photoModalOpen = true)}
          aria-label="Log from plate photo"
        >
          <Camera class="h-4 w-4 text-primary" /> <span class="hidden md:inline">Photo</span>
        </Button>
        <Button
          variant="primary"
          size="md"
          class="h-10"
          disabled={!quickText.trim() || quickSubmitting}
          onclick={() => submitQuickLog()}
        >
          {#if quickSubmitting}
            <Loader2 class="h-4 w-4 animate-spin" /> Saving…
          {:else}
            <Zap class="h-4 w-4" /> Log
          {/if}
        </Button>
      </div>
    </div>

    {#if pendingLogs.length > 0 || reviewLogs.length > 0}
      <div class="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
        {#each pendingLogs as entry (entry.id)}
          <a
            href={logHref(entry)}
            class="inline-flex max-w-full items-center gap-1 rounded-full border border-primary/30 bg-sidebar-accent px-2.5 py-1 font-medium text-sidebar-accent-fg hover:brightness-110"
            title="Open in Food Log"
          >
            <Loader2 class="h-3 w-3 shrink-0 animate-spin" />
            <span class="truncate">{entry.title}</span>
            <span class="text-muted shrink-0">· {entry.enrichmentStatus === 'queued' ? 'queued' : 'researching'}</span>
          </a>
        {/each}
        {#each reviewLogs as entry (entry.id)}
          <a
            href={logHref(entry)}
            class="inline-flex max-w-full items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2.5 py-1 font-medium text-fg hover:brightness-110"
            title="Review in Food Log"
          >
            <Clock class="h-3 w-3 shrink-0 text-warning" />
            <span class="truncate">{entry.title}</span>
            <span class="text-muted shrink-0">· needs review</span>
          </a>
        {/each}
      </div>
    {/if}
  </Card>

  <!-- Quick AI Actions -->
  <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
    <button
      type="button"
      onclick={() => (photoModalOpen = true)}
      class="group flex items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2.5 text-left transition hover:border-primary/40 hover:bg-surface-raised cursor-pointer"
    >
      <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-primary">
        <Camera class="h-4 w-4" />
      </span>
      <span class="min-w-0">
        <span class="block text-xs font-semibold text-fg">Scan Meal Photo</span>
        <span class="block text-[11px] text-muted truncate">Calibrated plate vision</span>
      </span>
    </button>
    <a
      href="/chat"
      class="group flex items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2.5 transition hover:border-primary/40 hover:bg-surface-raised"
    >
      <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-primary">
        <Bot class="h-4 w-4" />
      </span>
      <span class="min-w-0">
        <span class="block text-xs font-semibold text-fg">Ask Kitchen AI</span>
        <span class="block text-[11px] text-muted truncate">Recipes, swaps, nutrition</span>
      </span>
    </a>
    <a
      href="/meals"
      class="group flex items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2.5 transition hover:border-primary/40 hover:bg-surface-raised"
    >
      <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-primary">
        <CalendarDays class="h-4 w-4" />
      </span>
      <span class="min-w-0">
        <span class="block text-xs font-semibold text-fg">Plan This Week’s Meals</span>
        <span class="block text-[11px] text-muted truncate">Pantry + deals aware</span>
      </span>
    </a>
    <a
      href="/catalog"
      class="group flex items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2.5 transition hover:border-primary/40 hover:bg-surface-raised"
    >
      <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-primary">
        <ScanSearch class="h-4 w-4" />
      </span>
      <span class="min-w-0">
        <span class="block text-xs font-semibold text-fg">Research a Product</span>
        <span class="block text-[11px] text-muted truncate">Verified nutrition cards</span>
      </span>
    </a>
  </div>

  <!-- Macro Progress Hero + 7-Day Trend -->
  <div class="grid grid-cols-1 xl:grid-cols-12 gap-5">
    <Card
      class="xl:col-span-7"
      title={appState.isKidProfile ? 'Today’s Growth & Nourishment' : 'Today’s Macros'}
      subtitle={appState.isKidProfile
        ? 'Protein, fiber and wholesome energy — no deficit counters'
        : `Target ${targets.calories} kcal · ${targets.proteinG}g P · ${targets.carbsG}g C · ${targets.fatG}g F · ${targets.fiberG}g fiber`}
    >
      {#snippet actions()}
        {#if appState.isKidProfile}
          <Badge tone="success"><Sprout class="h-3 w-3" /> Growth Mode</Badge>
        {:else}
          <a href="/log" class="text-xs font-medium text-primary hover:underline">Full Log →</a>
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

      <div class="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-3 text-xs text-muted">
        <span>Added sugar <strong class="text-fg tabular-nums">{fmt1(totals.addedSugarG)}g</strong></span>
        <span>Sodium <strong class="text-fg tabular-nums">{totals.sodiumMg} mg</strong></span>
        <span>Entries <strong class="text-fg tabular-nums">{logs.length}</strong></span>
        {#if pendingLogs.length > 0}
          <span class="inline-flex items-center gap-1 text-primary">
            <Loader2 class="h-3 w-3 animate-spin" /> {pendingLogs.length} still researching — totals will update
          </span>
        {/if}
      </div>
    </Card>

    <Card
      class="xl:col-span-5"
      title={appState.isKidProfile ? '7-Day Energy Pattern' : '7-Day Trend'}
      subtitle={trendStats.daysLogged > 0
        ? `${trendStats.daysLogged}/7 days logged`
        : 'Log meals across the week to see your trend'}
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
            <div class="flex h-full flex-1 min-w-0 flex-col items-center justify-end gap-1">
              <span class="text-[10px] font-medium text-muted tabular-nums truncate max-w-full">
                {day.calories > 0 ? Math.round(day.calories) : '—'}
              </span>
              <div class="relative flex w-full max-w-9 flex-1 items-end">
                <div
                  class={`w-full rounded-md transition-all duration-300 ${
                    day.calories === 0 ? 'bg-border/60' : over ? 'bg-warning/80' : 'bg-primary/80'
                  }`}
                  style={`height:${barH}%`}
                ></div>
              </div>
              <span class={`text-[11px] ${day.date === today ? 'text-primary font-bold' : 'text-muted font-medium'}`}>
                {dayShort(day.date)}
              </span>
            </div>
          {/each}
        </div>

        {#if trendDays.length > 0}
          <!-- Target line + EMA overlay aligned to the bar area (value label above, day label below) -->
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

  <!-- Today's Meals + Tonight's Dinner -->
  <div class="grid grid-cols-1 xl:grid-cols-12 gap-5">
    <Card
      class="xl:col-span-8"
      title="Today’s Meals"
      subtitle={logs.length
        ? `${logs.length} ${logs.length === 1 ? 'entry' : 'entries'} · ${totals.calories} kcal · ${fmt1(totals.proteinG)}g P · ${fmt1(totals.carbsG)}g C · ${fmt1(totals.fatG)}g F`
        : 'Nothing logged yet today'}
    >
      {#snippet actions()}
        <a href="/log" class="text-xs font-medium text-primary hover:underline">Manage →</a>
      {/snippet}

      {#if loading && !dayData}
        <div class="py-8 flex items-center justify-center gap-2 text-xs text-muted">
          <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading today’s log…
        </div>
      {:else if slotGroups.length === 0}
        <div class="py-8 text-center space-y-1.5">
          <p class="text-sm font-medium text-fg">Your food log is empty for today</p>
          <p class="text-xs text-muted">Use the quick-log bar above, scan a plate photo, or 1-tap log tonight’s planned dinner.</p>
        </div>
      {:else}
        <div class="space-y-3">
          {#each slotGroups as group (group.slot)}
            <div class="rounded-xl border border-border overflow-hidden">
              <div class="flex flex-wrap items-center justify-between gap-2 bg-surface-raised px-3 py-2 text-xs">
                <span class="font-semibold text-fg">{group.label}</span>
                <span class="tabular-nums text-muted">
                  <strong class="text-fg">{group.totals.calories} kcal</strong>
                  · {fmt1(group.totals.proteinG)}g P · {fmt1(group.totals.carbsG)}g C · {fmt1(group.totals.fatG)}g F
                </span>
              </div>
              <div class="divide-y divide-border/70">
                {#each group.rows as entry (entry.id)}
                  {@const pending = entry.enrichmentStatus === 'queued' || entry.enrichmentStatus === 'researching'}
                  <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                    <a href={logHref(entry)} class="min-w-0 flex-1 group">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <span class="font-medium text-fg truncate group-hover:text-primary">{entry.title}</span>
                        {#if entry.servings && entry.servings !== 1}
                          <span class="text-[11px] text-muted">× {fmt1(entry.servings)}</span>
                        {/if}
                        {#if pending}
                          <Badge tone="primary"><Loader2 class="h-3 w-3 animate-spin" /> Researching</Badge>
                        {:else if entry.enrichmentStatus === 'needs_confirm'}
                          <Badge tone="warning"><Clock class="h-3 w-3" /> Review</Badge>
                        {:else if entry.enrichmentStatus === 'estimated'}
                          <Badge tone="neutral">Estimated</Badge>
                        {:else}
                          <Badge tone="success"><CheckCircle2 class="h-3 w-3" /> Verified</Badge>
                        {/if}
                      </div>
                      {#if entry.enrichmentNotes}
                        <p class="mt-0.5 text-[11px] text-muted line-clamp-1">{entry.enrichmentNotes}</p>
                      {/if}
                    </a>
                    <div class="flex items-center gap-2.5 shrink-0 tabular-nums">
                      <span class="font-semibold text-fg">{pending && !entry.calories ? '…' : `${Math.round(entry.calories)} kcal`}</span>
                      <span class="text-muted">{fmt1(Math.round(entry.proteinG * 10) / 10)}g P</span>
                      {#if !pending && (entry.enrichmentStatus === 'needs_confirm' || entry.calories === 0)}
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={researchingLogId === entry.id}
                          onclick={() => researchLoggedMeal(entry.id)}
                        >
                          {#if researchingLogId === entry.id}
                            <Loader2 class="h-3 w-3 animate-spin" />
                          {:else}
                            <Sparkles class="h-3 w-3 text-primary" />
                          {/if}
                          Research
                        </Button>
                      {/if}
                    </div>
                  </div>
                {/each}
              </div>
            </div>
          {/each}

          <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs">
            <span class="font-semibold text-fg">Day total</span>
            <span class="tabular-nums text-muted">
              <strong class="text-fg">{totals.calories} kcal</strong>
              · {fmt1(totals.proteinG)}g P · {fmt1(totals.carbsG)}g C · {fmt1(totals.fatG)}g F · {fmt1(totals.fiberG)}g fiber
            </span>
          </div>
        </div>
      {/if}
    </Card>

    <Card class="xl:col-span-4" title="Tonight’s Dinner" subtitle="From this week’s meal plan">
      {#snippet actions()}
        <a href="/meals" class="text-xs font-medium text-primary hover:underline">Plan →</a>
      {/snippet}

      {#if tonightsDinner}
        {@const myPortion =
          (appState.activeMemberId ? tonightsDinner.memberPortionsJson?.[appState.activeMemberId] : undefined) ?? 1}
        <div class="space-y-3">
          <div class="flex items-start gap-2.5 min-w-0">
            <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sidebar-accent text-primary">
              <ChefHat class="h-5 w-5" />
            </div>
            <div class="min-w-0">
              <h4 class="text-sm font-bold text-fg">{tonightsDinner.title}</h4>
              {#if tonightsDinner.recipe && tonightsDinner.recipe.caloriesPerServing > 0}
                <p class="mt-0.5 text-xs text-muted tabular-nums">
                  {Math.round(tonightsDinner.recipe.caloriesPerServing)} kcal · {tonightsDinner.recipe.proteinPerServingG}g P per serving
                </p>
              {/if}
            </div>
          </div>

          {#if appState.members.length > 1}
            <div class="flex flex-wrap gap-1.5">
              {#each appState.members as member (member.id)}
                <Badge tone={member.id === appState.activeMember?.id ? 'success' : 'neutral'}>
                  {member.displayName}: {tonightsDinner.memberPortionsJson?.[member.id] ?? 1}×
                </Badge>
              {/each}
            </div>
          {/if}

          {#if dinnerAlreadyLogged}
            <p class="flex items-center gap-1.5 text-xs text-success">
              <CheckCircle2 class="h-3.5 w-3.5" /> Logged in today’s journal
            </p>
          {:else}
            <Button size="sm" variant="primary" class="w-full" disabled={loggingDinner} onclick={logPlannedDinner}>
              {#if loggingDinner}
                <Loader2 class="h-3.5 w-3.5 animate-spin" />
              {:else}
                <CheckCircle2 class="h-3.5 w-3.5" />
              {/if}
              1-Tap Log ({formatServings(myPortion)})
            </Button>
          {/if}
        </div>
      {:else}
        <div class="py-5 text-center space-y-2.5">
          <ChefHat class="h-7 w-7 text-muted mx-auto" />
          <p class="text-xs text-muted">No dinner planned for tonight.</p>
          <a
            href="/meals"
            class="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-fg hover:brightness-110"
          >
            Plan This Week <ArrowRight class="h-3.5 w-3.5" />
          </a>
        </div>
      {/if}
    </Card>
  </div>
</div>

<PlatePhotoModal
  open={photoModalOpen}
  logDate={today}
  defaultSlot={quickSlot}
  onclose={() => (photoModalOpen = false)}
  onlogged={() => loadDashboard(true)}
/>
