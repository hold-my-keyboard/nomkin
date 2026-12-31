<script lang="ts">
  import { onDestroy } from 'svelte'
  import {
    BellRing,
    Check,
    CheckCircle2,
    ChefHat,
    ChevronLeft,
    ChevronRight,
    Flame,
    ListChecks,
    Loader2,
    PackageCheck,
    Pause,
    Play,
    Plus,
    RotateCcw,
    ShoppingCart,
    Sun,
    SunDim,
    Timer,
    Trash2,
    X,
  } from '@lucide/svelte'
  import { Badge, Button } from '@meal-plan/ui'
  import { api, type MealSlot, type PantryItemDTO } from '$lib/client/api'
  import {
    extractStepTimers,
    formatScaledIngredientAmount,
    formatTimerClock,
    type HydratedRecipeDTO,
  } from '$lib/client/cookbooks-api'
  import { appState, todayIso } from '$lib/client/state.svelte'

  interface Props {
    open?: boolean
    recipe: HydratedRecipeDTO
    scaleFactor?: number
    onclose: () => void
    onMealLogged?: () => void
  }

  let { open = $bindable(false), recipe, scaleFactor = 1, onclose, onMealLogged }: Props = $props()

  interface CookTimer {
    id: string
    label: string
    totalSeconds: number
    remainingSeconds: number
    endsAtMs: number | null
    running: boolean
    done: boolean
  }

  type PantryStepChoice = 'unchanged' | 'minus_25' | 'set_50' | 'set_25' | 'used_up_shop'

  interface PantryQuickUpdateRow {
    pantryItemId: string
    ingredientName: string
    pantryName: string
    productId: string | null
    currentPercent: number
    choice: PantryStepChoice
    originalQuantityText: string
    quantityText: string
  }

  interface WakeLockSentinelLike {
    released?: boolean
    release: () => Promise<void>
  }

  let stepIdx = $state(0)
  let showCompletion = $state(false)
  let mobileIngredientsOpen = $state(false)
  let checkedIngredients = $state<Record<string, boolean>>({})

  // Wall-clock multi-timer dock
  let timers = $state<CookTimer[]>([])
  let customMinutes = $state(5)
  let timerInterval: ReturnType<typeof setInterval> | null = null
  let audioCtx: AudioContext | null = null

  // Safe Screen Wake Lock state
  let wakeLockStatus = $state<'unsupported' | 'active' | 'inactive'>('inactive')
  let wakeSentinel: WakeLockSentinelLike | null = null

  // Completion screen state: 1-tap Log This Meal + optional Pantry Quick-Steps
  let logMemberId = $state<string>('')
  let logMealSlot = $state<MealSlot>('dinner')
  let logServings = $state(1)
  let loggingMeal = $state(false)
  let mealLogged = $state(false)

  let pantryRows = $state<PantryQuickUpdateRow[]>([])
  let loadingPantryRows = $state(false)
  let applyingPantry = $state(false)
  let pantryApplied = $state(false)

  const steps = $derived(
    recipe.stepsJson && recipe.stepsJson.length > 0
      ? recipe.stepsJson
      : ['Assemble all scaled ingredients and serve.'],
  )
  const currentStepText = $derived(steps[stepIdx] ?? '')
  const currentStepTimers = $derived(extractStepTimers(currentStepText, stepIdx))
  const tweaksEntries = $derived(Object.entries(recipe.memberTweaksJson ?? {}))
  const scaledTotalServings = $derived(Math.round(recipe.servings * scaleFactor * 10) / 10)

  function inferMealSlot(): MealSlot {
    const h = new Date().getHours()
    if (h < 10) return 'breakfast'
    if (h < 15) return 'lunch'
    if (h < 21) return 'dinner'
    return 'snack'
  }

  function unlockAudio() {
    if (typeof window === 'undefined') return
    try {
      const Ctx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctx) return
      if (!audioCtx) audioCtx = new Ctx()
      if (audioCtx.state === 'suspended') void audioCtx.resume()
    } catch {
      // ignore
    }
  }

  function playChime() {
    try {
      if (typeof navigator !== 'undefined') navigator.vibrate?.([220, 100, 220, 100, 300])
    } catch {
      // ignore
    }
    if (!audioCtx) return
    try {
      const now = audioCtx.currentTime
      const freqs = [587.33, 783.99, 1046.5]
      freqs.forEach((f, idx) => {
        if (!audioCtx) return
        const osc = audioCtx.createOscillator()
        const gain = audioCtx.createGain()
        osc.type = 'triangle'
        osc.frequency.setValueAtTime(f, now + idx * 0.16)
        gain.gain.setValueAtTime(0.18, now + idx * 0.16)
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.16 + 0.42)
        osc.connect(gain)
        gain.connect(audioCtx.destination)
        osc.start(now + idx * 0.16)
        osc.stop(now + idx * 0.16 + 0.44)
      })
    } catch {
      // ignore WebAudio failures
    }
  }

  function syncTimersFromWallClock() {
    const now = Date.now()
    let anyDone = false
    let anyRunning = false
    timers = timers.map((t) => {
      if (!t.running || !t.endsAtMs) return t
      const rem = Math.max(0, (t.endsAtMs - now) / 1000)
      if (rem <= 0) {
        anyDone = true
        return { ...t, remainingSeconds: 0, endsAtMs: null, running: false, done: true }
      }
      anyRunning = true
      return { ...t, remainingSeconds: rem }
    })
    if (anyDone) playChime()
    if (!anyRunning && timerInterval) {
      clearInterval(timerInterval)
      timerInterval = null
    }
  }

  function ensureTicker() {
    if (timerInterval) return
    timerInterval = setInterval(syncTimersFromWallClock, 250)
  }

  function startTimer(label: string, seconds: number) {
    unlockAudio()
    const cleanSecs = Math.max(5, Math.round(seconds))
    timers = [
      ...timers,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label,
        totalSeconds: cleanSecs,
        remainingSeconds: cleanSecs,
        endsAtMs: Date.now() + cleanSecs * 1000,
        running: true,
        done: false,
      },
    ]
    ensureTicker()
  }

  function toggleTimer(id: string) {
    unlockAudio()
    const now = Date.now()
    timers = timers.map((t) => {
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
    timers = timers.map((t) =>
      t.id === id
        ? { ...t, running: false, done: false, endsAtMs: null, remainingSeconds: t.totalSeconds }
        : t,
    )
  }

  function removeTimer(id: string) {
    timers = timers.filter((t) => t.id !== id)
  }

  async function acquireWakeLock() {
    if (typeof navigator === 'undefined') return
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> }
    }
    if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') {
      wakeLockStatus = 'unsupported'
      return
    }
    try {
      wakeSentinel = await nav.wakeLock.request('screen')
      wakeLockStatus = 'active'
    } catch {
      wakeLockStatus = 'inactive'
    }
  }

  async function releaseWakeLock() {
    try {
      await wakeSentinel?.release()
    } catch {
      // ignore
    }
    wakeSentinel = null
    if (wakeLockStatus === 'active') wakeLockStatus = 'inactive'
  }

  async function hydrateCompletionPantryRows() {
    if (!appState.pantryEnabled) {
      pantryRows = []
      return
    }
    const matchedIds = [
      ...new Set(
        (recipe.ingredients ?? [])
          .filter((i) => i.resolved.inPantry && i.resolved.pantryItemId)
          .map((i) => i.resolved.pantryItemId!),
      ),
    ]
    if (matchedIds.length === 0) {
      pantryRows = []
      return
    }
    loadingPantryRows = true
    try {
      const allPantry = await api.listPantry()
      const byId = new Map<string, PantryItemDTO>(allPantry.map((p) => [p.id, p]))
      const rows: PantryQuickUpdateRow[] = []
      for (const ing of recipe.ingredients ?? []) {
        if (!ing.resolved.inPantry || !ing.resolved.pantryItemId) continue
        if (rows.some((r) => r.pantryItemId === ing.resolved.pantryItemId)) continue
        const p = byId.get(ing.resolved.pantryItemId)
        if (!p) continue
        rows.push({
          pantryItemId: p.id,
          ingredientName: ing.canonicalName,
          pantryName: p.name,
          productId: p.productId ?? ing.resolved.productId ?? null,
          currentPercent: p.percentRemaining,
          choice: 'unchanged',
          originalQuantityText: p.quantityText,
          quantityText: p.quantityText,
        })
      }
      pantryRows = rows
    } catch {
      pantryRows = []
    } finally {
      loadingPantryRows = false
    }
  }

  function openCompletionScreen() {
    showCompletion = true
    mealLogged = false
    pantryApplied = false
    logMealSlot = inferMealSlot()
    logMemberId = appState.activeMemberId ?? appState.members[0]?.id ?? ''
    logServings = 1
    if (appState.pantryEnabled) {
      void hydrateCompletionPantryRows()
    }
  }

  async function handleLogMeal() {
    if (loggingMeal) return
    loggingMeal = true
    try {
      await api.createLog({
        memberId: logMemberId || appState.activeMemberId,
        logDate: todayIso(),
        mealSlot: logMealSlot,
        recipeId: recipe.id,
        title: recipe.title,
        captureMethod: 'manual',
        servings: Math.max(0.25, Number(logServings) || 1),
      })
      mealLogged = true
      appState.pushToast(`Logged "${recipe.title}" (${logServings}×) to Food Log!`, 'success')
      onMealLogged?.()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not log meal', 'danger')
    } finally {
      loggingMeal = false
    }
  }

  function targetPercentForRow(row: PantryQuickUpdateRow): number {
    switch (row.choice) {
      case 'minus_25':
        return Math.max(0, row.currentPercent - 25)
      case 'set_50':
        return 50
      case 'set_25':
        return 25
      case 'used_up_shop':
        return 0
      default:
        return row.currentPercent
    }
  }

  async function handleApplyPantryUpdates() {
    const toUpdate = pantryRows.filter((r) => {
      const trimmedQty = r.quantityText.trim()
      const qtyChanged = trimmedQty.length > 0 && trimmedQty !== r.originalQuantityText.trim()
      return r.choice !== 'unchanged' || qtyChanged
    })
    if (toUpdate.length === 0 || applyingPantry) {
      appState.pushToast('Select a stock quick-step or edit a quantity for any pantry item you want to update', 'info')
      return
    }
    applyingPantry = true
    try {
      let updatedCount = 0
      let addedToListCount = 0
      const shopQueue: PantryQuickUpdateRow[] = []

      for (const row of toUpdate) {
        const nextPct = targetPercentForRow(row)
        await api.updatePantryItem(row.pantryItemId, {
          percentRemaining: nextPct,
          quantityText: row.quantityText.trim() || undefined,
        })
        updatedCount++
        if (row.choice === 'used_up_shop') shopQueue.push(row)
      }

      if (shopQueue.length > 0) {
        const lists = await api.listShoppingLists()
        let activeList = lists.find((l) => l.status === 'active') ?? lists.find((l) => l.status === 'draft')
        if (!activeList) {
          const created = await api.createShoppingList({ title: 'Family Shopping List' })
          activeList = created.list
        }
        for (const row of shopQueue) {
          await api.addShoppingListItem(activeList.id, {
            name: row.pantryName,
            quantity: 1,
            productId: row.productId,
            notes: `Restock after cooking ${recipe.title}`,
          })
          addedToListCount++
        }
      }

      pantryApplied = true
      appState.pushToast(
        `Updated ${updatedCount} pantry item${updatedCount === 1 ? '' : 's'}${
          addedToListCount > 0 ? ` and added ${addedToListCount} to Shopping List` : ''
        }`,
        'success',
      )
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to update pantry', 'danger')
    } finally {
      applyingPantry = false
    }
  }

  // Lifecycle when Cook Mode opens/closes: Wake Lock + visibilitychange sync + keyboard navigation
  $effect(() => {
    if (!open) {
      void releaseWakeLock()
      return
    }
    stepIdx = 0
    showCompletion = false
    mobileIngredientsOpen = false
    void acquireWakeLock()

    if (typeof document === 'undefined') return
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncTimersFromWallClock()
        if (open) void acquireWakeLock()
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
        return
      }
      if (e.key === 'Escape') {
        onclose()
      } else if (e.key === 'ArrowRight' && !showCompletion) {
        if (stepIdx < steps.length - 1) stepIdx++
        else openCompletionScreen()
      } else if (e.key === 'ArrowLeft') {
        if (showCompletion) showCompletion = false
        else if (stepIdx > 0) stepIdx--
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('keydown', onKeyDown)
      void releaseWakeLock()
    }
  })

  onDestroy(() => {
    if (timerInterval) clearInterval(timerInterval)
    void releaseWakeLock()
    void audioCtx?.close().catch(() => {})
  })
</script>

{#if open}
  <div
    role="dialog"
    aria-modal="true"
    aria-label={`Cook Mode — ${recipe.title}`}
    class="fixed inset-0 z-50 flex flex-col bg-bg text-fg"
  >
    <!-- Top Kitchen Header -->
    <header class="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 sm:px-5 py-3">
      <div class="flex items-center gap-2.5 min-w-0">
        <span class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-fg">
          <ChefHat class="h-4.5 w-4.5" />
        </span>
        <div class="min-w-0">
          <h2 class="truncate text-sm sm:text-base font-bold text-fg">{recipe.title}</h2>
          <p class="text-[11px] text-muted tabular-nums">
            {scaledTotalServings} servings ({Math.round(scaleFactor * 100) / 100}×) ·
            {showCompletion ? 'Finished!' : `Step ${stepIdx + 1} of ${steps.length}`}
          </p>
        </div>
      </div>

      <div class="flex shrink-0 items-center gap-1.5 sm:gap-2">
        <!-- Wake Lock Status Pill -->
        <button
          type="button"
          onclick={() => (wakeLockStatus === 'active' ? void releaseWakeLock() : void acquireWakeLock())}
          class={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition ${
            wakeLockStatus === 'active'
              ? 'border-success/40 bg-success/15 text-success'
              : 'border-border bg-surface-raised text-muted hover:text-fg'
          }`}
          title={wakeLockStatus === 'unsupported'
            ? 'Screen Wake Lock is not supported in this browser'
            : wakeLockStatus === 'active'
              ? 'Screen kept awake while cooking'
              : 'Tap to keep screen awake'}
        >
          {#if wakeLockStatus === 'active'}
            <Sun class="h-3.5 w-3.5" />
            <span class="hidden sm:inline">Screen Awake</span>
          {:else}
            <SunDim class="h-3.5 w-3.5" />
            <span class="hidden sm:inline">
              {wakeLockStatus === 'unsupported' ? 'Wake Lock N/A' : 'Keep Awake'}
            </span>
          {/if}
        </button>

        <Button
          size="sm"
          variant="secondary"
          class="lg:hidden"
          onclick={() => (mobileIngredientsOpen = !mobileIngredientsOpen)}
        >
          <ListChecks class="h-3.5 w-3.5" />
          <span class="hidden xs:inline">Ingredients</span>
        </Button>

        <Button size="sm" variant="outline" onclick={onclose}>
          <X class="h-4 w-4" /> Exit
        </Button>
      </div>
    </header>

    <!-- Family Member Tweaks Ribbon -->
    {#if tweaksEntries.length > 0}
      <div class="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-primary/25 bg-sidebar-accent/50 px-3 sm:px-5 py-2 text-xs">
        <span class="inline-flex shrink-0 items-center gap-1 font-bold text-sidebar-accent-fg">
          <Flame class="h-3.5 w-3.5 text-primary" /> Family Tweaks:
        </span>
        {#each tweaksEntries as [who, note] (who)}
          <span class="shrink-0 rounded-full border border-primary/25 bg-surface px-2.5 py-0.5 text-[11px] text-fg">
            <strong class="capitalize text-primary">{who}:</strong> {note}
          </span>
        {/each}
      </div>
    {/if}

    <!-- Main Body: Collapsible Scaled Ingredients Sidebar + Focused Step / Completion Canvas -->
    <div class="min-h-0 flex-1 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
      <!-- Scaled Ingredients Checklist (Sidebar on Desktop, Toggle Drawer on Mobile) -->
      <aside
        class={`${
          mobileIngredientsOpen ? 'block' : 'hidden'
        } lg:block lg:col-span-4 border-b lg:border-b-0 lg:border-r border-border bg-surface/70 overflow-y-auto p-4 space-y-3`}
      >
        <div class="flex items-center justify-between">
          <h3 class="text-xs font-bold uppercase tracking-wider text-muted flex items-center gap-1.5">
            <ListChecks class="h-3.5 w-3.5 text-primary" />
            Scaled Ingredients ({scaledTotalServings} serv)
          </h3>
          <button
            type="button"
            onclick={() => (mobileIngredientsOpen = false)}
            class="lg:hidden text-xs text-primary font-semibold cursor-pointer"
          >
            Hide
          </button>
        </div>

        <ul class="space-y-1.5">
          {#each recipe.ingredients as ing (ing.id)}
            {@const checked = Boolean(checkedIngredients[ing.id])}
            {@const amt = formatScaledIngredientAmount(ing, scaleFactor)}
            <li>
              <button
                type="button"
                onclick={() => (checkedIngredients = { ...checkedIngredients, [ing.id]: !checked })}
                class={`flex w-full cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 text-left transition ${
                  checked
                    ? 'border-success/30 bg-success/10 text-muted line-through'
                    : 'border-border bg-surface hover:bg-hover text-fg'
                }`}
              >
                <span
                  class={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                    checked ? 'border-success bg-success text-white' : 'border-border bg-surface-raised'
                  }`}
                >
                  {#if checked}
                    <Check class="h-3.5 w-3.5" />
                  {/if}
                </span>
                <span class="text-sm leading-snug">
                  {#if amt}
                    <strong class="font-bold text-primary tabular-nums">{amt}</strong>{' '}
                  {/if}
                  <span>{ing.canonicalName}</span>
                  {#if ing.prepNote}
                    <span class="text-xs text-muted">, {ing.prepNote}</span>
                  {/if}
                  {#if ing.resolved.productName}
                    <span class="block text-[11px] text-muted no-underline">
                      {ing.resolved.productBrand ? `${ing.resolved.productBrand} · ` : ''}{ing.resolved.productName}
                    </span>
                  {/if}
                </span>
              </button>
            </li>
          {/each}
        </ul>
      </aside>

      <!-- Focused Step Navigator OR Completion Screen -->
      <div class="lg:col-span-8 flex min-h-0 flex-col overflow-y-auto">
        <!-- Progress Bar -->
        <div class="h-1.5 w-full bg-surface-raised shrink-0">
          <div
            class="h-full bg-primary transition-all duration-300"
            style={`width: ${showCompletion ? 100 : Math.round(((stepIdx + 1) / steps.length) * 100)}%`}
          ></div>
        </div>

        {#if !showCompletion}
          <!-- Step Display -->
          <div class="flex flex-1 flex-col justify-between p-5 sm:p-8 gap-6 max-w-3xl mx-auto w-full">
            <div class="space-y-5">
              <div class="flex items-center justify-between">
                <Badge tone="primary">Step {stepIdx + 1} of {steps.length}</Badge>
                <button
                  type="button"
                  onclick={openCompletionScreen}
                  class="text-xs font-medium text-muted hover:text-primary cursor-pointer"
                >
                  Skip to Finish &amp; Log →
                </button>
              </div>

              <p class="text-xl sm:text-3xl font-semibold leading-relaxed text-fg">
                {currentStepText}
              </p>

              <!-- Auto-detected Timer Launchers for this Step -->
              {#if currentStepTimers.length > 0}
                <div class="flex flex-wrap gap-2 pt-2">
                  {#each currentStepTimers as t (t.id)}
                    <Button
                      size="lg"
                      variant="secondary"
                      onclick={() => startTimer(t.label, t.seconds)}
                    >
                      <Timer class="h-4 w-4 text-primary" />
                      Start {formatTimerClock(t.seconds)} Timer
                    </Button>
                  {/each}
                </div>
              {/if}
            </div>

            <!-- Step Prev / Next Big Kitchen Buttons -->
            <div class="flex items-center justify-between gap-3 pt-4 border-t border-border">
              <Button
                size="lg"
                variant="secondary"
                disabled={stepIdx === 0}
                onclick={() => (stepIdx = Math.max(0, stepIdx - 1))}
                class="min-w-28"
              >
                <ChevronLeft class="h-5 w-5" /> Previous
              </Button>

              <div class="hidden sm:flex items-center gap-1.5">
                {#each steps as _s, i (i)}
                  <button
                    type="button"
                    aria-label={`Jump to step ${i + 1}`}
                    onclick={() => (stepIdx = i)}
                    class={`h-2.5 rounded-full transition cursor-pointer ${
                      i === stepIdx ? 'w-7 bg-primary' : i < stepIdx ? 'w-2.5 bg-success' : 'w-2.5 bg-border'
                    }`}
                  ></button>
                {/each}
              </div>

              {#if stepIdx < steps.length - 1}
                <Button
                  size="lg"
                  variant="primary"
                  onclick={() => (stepIdx = stepIdx + 1)}
                  class="min-w-28"
                >
                  Next <ChevronRight class="h-5 w-5" />
                </Button>
              {:else}
                <Button size="lg" variant="primary" onclick={openCompletionScreen} class="min-w-36">
                  <CheckCircle2 class="h-5 w-5" /> Finish Cooking
                </Button>
              {/if}
            </div>
          </div>
        {:else}
          <!-- Completion Screen: 1-Tap Log Meal -->
          <div class="p-5 sm:p-8 max-w-2xl mx-auto w-full space-y-6">
            <div class="text-center space-y-1.5">
              <div class="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-success/15 text-success">
                <CheckCircle2 class="h-7 w-7" />
              </div>
              <h3 class="text-xl font-bold text-fg">Dinner’s ready!</h3>
              <p class="text-xs text-muted">
                {appState.pantryEnabled
                  ? 'Log this decomposed recipe to your Food Log and optionally confirm any Pantry stock updates.'
                  : 'Log this decomposed recipe to your Food Log with one tap.'}
              </p>
            </div>

            <!-- 1-Tap Log This Meal -->
            <div class="rounded-2xl border border-primary/30 bg-surface p-4 space-y-3">
              <div class="flex items-center justify-between gap-2">
                <div>
                  <p class="text-sm font-bold text-fg">{appState.pantryEnabled ? '1. Log This Meal' : 'Log This Meal'}</p>
                  <p class="text-[11px] text-muted">
                    Instantiates a decomposed recipe log using your bound household products.
                  </p>
                </div>
                {#if mealLogged}
                  <Badge tone="success"><Check class="h-3 w-3" /> Logged!</Badge>
                {/if}
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                {#if appState.members.length > 0}
                  <label class="space-y-1">
                    <span class="text-muted">Family Member</span>
                    <select
                      bind:value={logMemberId}
                      class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg"
                    >
                      {#each appState.members as m (m.id)}
                        <option value={m.id}>{m.displayName}</option>
                      {/each}
                    </select>
                  </label>
                {/if}
                <label class="space-y-1">
                  <span class="text-muted">Meal Slot</span>
                  <select
                    bind:value={logMealSlot}
                    class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg capitalize"
                  >
                    <option value="breakfast">Breakfast</option>
                    <option value="lunch">Lunch</option>
                    <option value="dinner">Dinner</option>
                    <option value="snack">Snack</option>
                  </select>
                </label>
                <label class="space-y-1">
                  <span class="text-muted">Servings Eaten</span>
                  <input
                    type="number"
                    min="0.25"
                    step="any"
                    bind:value={logServings}
                    class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg"
                  />
                </label>
              </div>

              <Button
                size="lg"
                variant="primary"
                class="w-full"
                disabled={loggingMeal || mealLogged}
                onclick={handleLogMeal}
              >
                {#if loggingMeal}
                  <Loader2 class="h-4 w-4 animate-spin" /> Logging Decomposed Meal...
                {:else if mealLogged}
                  <CheckCircle2 class="h-4 w-4" /> Logged to Today’s Food Log
                {:else}
                  <Plus class="h-4 w-4" /> Log This Meal ({logServings}×)
                {/if}
              </Button>
            </div>

            {#if appState.pantryEnabled}
              <!-- Explicit User-Confirmed Pantry Quick-Steps -->
              <div class="rounded-2xl border border-border bg-surface p-4 space-y-3">
                <div class="flex items-center justify-between gap-2">
                  <div>
                    <p class="text-sm font-bold text-fg flex items-center gap-1.5">
                      <PackageCheck class="h-4 w-4 text-success" />
                      2. Confirm Pantry Stock Updates (Optional)
                    </p>
                    <p class="text-[11px] text-muted">
                      Nothing is auto-decremented without your tap — choose quick-steps or adjust quantity text below.
                    </p>
                  </div>
                  {#if pantryApplied}
                    <Badge tone="success"><Check class="h-3 w-3" /> Updated</Badge>
                  {/if}
                </div>

                {#if loadingPantryRows}
                  <div class="flex items-center justify-center gap-2 py-6 text-xs text-muted">
                    <Loader2 class="h-4 w-4 animate-spin" /> Loading matched pantry items...
                  </div>
                {:else if pantryRows.length === 0}
                  <p class="text-xs text-muted py-2">
                    No ingredients in this recipe are currently linked to Pantry items.
                  </p>
                {:else}
                  <div class="space-y-3">
                    {#each pantryRows as row, idx (row.pantryItemId)}
                      {@const nextPct = targetPercentForRow(row)}
                      <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-2 text-xs">
                        <div class="flex flex-wrap items-center justify-between gap-2">
                          <div class="min-w-0">
                            <p class="font-semibold text-fg truncate">{row.pantryName}</p>
                            <p class="text-[11px] text-muted">
                              Now {row.currentPercent}% → <strong class="text-fg">{nextPct}%</strong>
                            </p>
                          </div>
                          <input
                            type="text"
                            bind:value={pantryRows[idx]!.quantityText}
                            aria-label={`Quantity text for ${row.pantryName}`}
                            placeholder="e.g. 2 cans left, half jar"
                            class="h-7 w-40 rounded-lg border border-input bg-surface px-2 text-[11px] text-fg"
                          />
                        </div>

                        <div class="flex flex-wrap gap-1.5">
                          {#each [
                            { id: 'unchanged', label: 'Unchanged' },
                            { id: 'minus_25', label: '-25%' },
                            { id: 'set_50', label: '50%' },
                            { id: 'set_25', label: '25%' },
                            { id: 'used_up_shop', label: 'Used Up (0%) + Add to List' },
                          ] as opt (opt.id)}
                            <button
                              type="button"
                              onclick={() => (pantryRows[idx]!.choice = opt.id as PantryStepChoice)}
                              class={`rounded-lg border px-2 py-1 text-[11px] font-medium cursor-pointer transition ${
                                row.choice === opt.id
                                  ? opt.id === 'used_up_shop'
                                    ? 'border-warning bg-warning/20 text-warning font-semibold'
                                    : 'border-primary bg-primary text-primary-fg font-semibold'
                                  : 'border-border bg-surface text-muted hover:text-fg'
                              }`}
                            >
                              {#if opt.id === 'used_up_shop'}
                                <ShoppingCart class="inline h-3 w-3 mr-0.5" />
                              {/if}
                              {opt.label}
                            </button>
                          {/each}
                        </div>
                      </div>
                    {/each}

                    <Button
                      size="md"
                      variant="secondary"
                      class="w-full"
                      disabled={applyingPantry || pantryApplied}
                      onclick={handleApplyPantryUpdates}
                    >
                      {#if applyingPantry}
                        <Loader2 class="h-4 w-4 animate-spin" /> Updating Pantry...
                      {:else if pantryApplied}
                        <CheckCircle2 class="h-4 w-4 text-success" /> Pantry Updates Applied
                      {:else}
                        <PackageCheck class="h-4 w-4" /> Apply Confirmed Pantry Updates
                      {/if}
                    </Button>
                  </div>
                {/if}
              </div>
            {/if}

            <div class="flex items-center justify-between pt-2">
              <Button size="md" variant="ghost" onclick={() => (showCompletion = false)}>
                <ChevronLeft class="h-4 w-4" /> Back to Steps
              </Button>
              <Button size="md" variant="primary" onclick={onclose}>Done Cooking</Button>
            </div>
          </div>
        {/if}
      </div>
    </div>

    <!-- Bottom Wall-Clock Multi-Timer Dock -->
    <footer class="shrink-0 border-t border-border bg-surface px-3 sm:px-5 py-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2 min-w-0">
          {#if timers.length === 0}
            <span class="inline-flex items-center gap-1.5 text-xs text-muted">
              <Timer class="h-4 w-4" /> Kitchen Timers:
            </span>
          {:else}
            {#each timers as timer (timer.id)}
              <div
                class={`inline-flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs ${
                  timer.done
                    ? 'border-success bg-success/15 text-success animate-pulse'
                    : 'border-primary/30 bg-surface-raised text-fg'
                }`}
              >
                {#if timer.done}
                  <BellRing class="h-3.5 w-3.5 shrink-0" />
                {:else}
                  <Timer class="h-3.5 w-3.5 shrink-0 text-primary" />
                {/if}
                <div>
                  <p class="max-w-28 truncate text-[10px] text-muted">{timer.label}</p>
                  <p class="font-mono text-sm font-bold tabular-nums leading-none">
                    {timer.done ? 'DONE!' : formatTimerClock(timer.remainingSeconds)}
                  </p>
                </div>
                <button
                  type="button"
                  onclick={() => toggleTimer(timer.id)}
                  aria-label={timer.running ? 'Pause timer' : 'Start timer'}
                  class="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border bg-surface hover:bg-hover"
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
                  class="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border bg-surface hover:bg-hover"
                >
                  <RotateCcw class="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onclick={() => removeTimer(timer.id)}
                  aria-label="Remove timer"
                  class="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border bg-surface text-muted hover:text-danger"
                >
                  <Trash2 class="h-3 w-3" />
                </button>
              </div>
            {/each}
          {/if}
        </div>

        <!-- Quick-add Timer Controls -->
        <div class="flex items-center gap-1.5 text-xs">
          <button
            type="button"
            onclick={() => startTimer('Quick 5m', 5 * 60)}
            class="h-8 cursor-pointer rounded-lg border border-border bg-surface-raised px-2 font-medium text-fg hover:bg-hover"
          >
            +5m
          </button>
          <button
            type="button"
            onclick={() => startTimer('Quick 10m', 10 * 60)}
            class="h-8 cursor-pointer rounded-lg border border-border bg-surface-raised px-2 font-medium text-fg hover:bg-hover"
          >
            +10m
          </button>
          <div class="inline-flex items-center gap-1">
            <input
              type="number"
              min="1"
              max="240"
              bind:value={customMinutes}
              aria-label="Custom timer minutes"
              class="h-8 w-14 rounded-lg border border-input bg-surface-raised px-2 text-center tabular-nums text-fg"
            />
            <Button
              size="sm"
              variant="secondary"
              onclick={() => startTimer(`${customMinutes}m timer`, (Number(customMinutes) || 1) * 60)}
            >
              <Plus class="h-3.5 w-3.5" /> Min
            </Button>
          </div>
        </div>
      </div>
    </footer>
  </div>
{/if}
