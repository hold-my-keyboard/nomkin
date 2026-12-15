<script lang="ts">
  import { onDestroy } from 'svelte'
  import { formatCents } from '@meal-plan/domain'
  import { Badge, Button, Dialog } from '@meal-plan/ui'
  import {
    Activity,
    AlertTriangle,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Clock,
    DollarSign,
    Loader2,
    Lock,
    Package,
    RefreshCw,
    ShoppingBag,
    Sparkles,
    Store,
  } from '@lucide/svelte'
  import { appState } from '$lib/client/state.svelte'

  /* ==========================================================================
   * Local Self-Contained Types (zero compile dependency on cookbooks-api.ts)
   * ========================================================================== */

  type BindingSource =
    | 'user_selected'
    | 'pantry_auto'
    | 'prior_binding'
    | 'catalog_auto'
    | 'ai_researched'

  interface StepItem {
    id: string
    step: number
    stage: string
    label: string
    status: 'pending' | 'running' | 'done' | 'error'
    detail?: string
    elapsedMs?: number
  }

  interface ActivityItem {
    id: string
    at: number
    stage: string
    message: string
  }

  interface MatchedIngredientItem {
    recipeIngredientId: string
    canonicalName: string
    canonicalKey: string
    status: 'matched' | 'locked' | 'skipped_staple' | 'unmatched'
    bindingSource: BindingSource | null
    productId: string | null
    productName: string | null
    productBrand: string | null
    preferredStoreId: string | null
    preferredStoreName: string | null
    storeListingId: string | null
    priceCents: number | null
    confidence: number | null
    lockedByUser: boolean
    inPantry: boolean
  }

  interface RecipeEconomics {
    servings: number
    estimatedTotalRecipeCostCents: number | null
    estimatedLocalCostPerServingCents: number | null
    costCoverage: {
      pricedCount: number
      totalNonStapleCount: number
      isPartial: boolean
    }
    outOfPocketToShopCents: number | null
    pantryCoverage: {
      inPantryCount: number
      totalNonStapleCount: number
      missingKeys: string[]
    }
    perServingMacros?: {
      calories: number
      proteinG: number
      carbsG: number
      fatG: number
      fiberG: number
    }
  }

  interface HandoffNotice {
    jobId: string | null
    matchedSoFar?: number
    remainingCount?: number
    message: string
  }

  interface Props {
    open: boolean
    recipeId: string | null
    recipeTitle?: string
    onclose: () => void
    onmatched?: () => void
  }

  let { open, recipeId, recipeTitle = '', onclose, onmatched }: Props = $props()

  const DEFAULT_STEPS: StepItem[] = [
    {
      id: 'local_match',
      step: 1,
      stage: 'local_match',
      label: 'Matching against Pantry, staples & local store catalog',
      status: 'pending',
    },
    {
      id: 'research',
      step: 2,
      stage: 'research',
      label: 'Researching unmatched ingredients at your approved stores',
      status: 'pending',
    },
    {
      id: 'rollup',
      step: 3,
      stage: 'rollup',
      label: 'Computing honest amortized cost & pantry coverage',
      status: 'pending',
    },
  ]

  let running = $state(false)
  let startedAt = $state(0)
  let steps = $state<StepItem[]>(DEFAULT_STEPS.map((s) => ({ ...s })))
  let activities = $state<ActivityItem[]>([])
  let feedOpen = $state(false)
  let items = $state<MatchedIngredientItem[]>([])
  let recentIds = $state<Set<string>>(new Set())
  let economics = $state<RecipeEconomics | null>(null)
  let handoff = $state<HandoffNotice | null>(null)
  let errorMsg = $state<string | null>(null)
  let approvedStoresCount = $state<number | null>(null)
  let completedOnce = $state(false)

  let abortCtrl: AbortController | null = null
  let stepStartedAt = new Map<string, number>()

  const activeStep = $derived(steps.find((s) => s.status === 'running') ?? null)
  const matchedCount = $derived(items.filter((i) => i.status === 'matched' || i.status === 'locked').length)
  const unmatchedCount = $derived(items.filter((i) => i.status === 'unmatched').length)
  const pantryHitCount = $derived(items.filter((i) => i.inPantry && i.status !== 'skipped_staple').length)

  function formatRelSec(at: number): string {
    if (!startedAt) return '0.0s'
    return `${Math.max(0, (at - startedAt) / 1000).toFixed(1)}s`
  }

  function safeFormatCents(cents: number | null | undefined): string {
    if (typeof cents !== 'number' || !Number.isFinite(cents)) return '—'
    return formatCents(cents)
  }

  function markRecent(id: string) {
    const next = new Set(recentIds)
    next.add(id)
    recentIds = next
    setTimeout(() => {
      const cleaned = new Set(recentIds)
      cleaned.delete(id)
      recentIds = cleaned
    }, 2400)
  }

  function pushActivity(stage: string, message: string) {
    activities = [
      ...activities,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        at: Date.now(),
        stage,
        message,
      },
    ]
  }

  function upsertStep(raw: Record<string, unknown>) {
    const stage = String(raw.stage ?? `step-${raw.step ?? steps.length + 1}`)
    const stepNum = typeof raw.step === 'number' ? raw.step : steps.length + 1
    const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label : `Step ${stepNum}`
    const status =
      raw.status === 'done' || raw.status === 'running' || raw.status === 'error'
        ? raw.status
        : 'running'
    const detail = typeof raw.detail === 'string' ? raw.detail : undefined

    if (status === 'running' && !stepStartedAt.has(stage)) {
      stepStartedAt.set(stage, Date.now())
    }
    const elapsedMs =
      status === 'done' && stepStartedAt.has(stage)
        ? Math.max(0, Date.now() - stepStartedAt.get(stage)!)
        : undefined

    const idx = steps.findIndex((s) => s.stage === stage || s.step === stepNum)
    const nextStep: StepItem = { id: stage, step: stepNum, stage, label, status, detail, elapsedMs }
    if (idx >= 0) {
      steps = steps.map((s, i) => (i === idx ? { ...s, ...nextStep } : s))
    } else {
      steps = [...steps, nextStep]
    }
  }

  function upsertItem(incoming: MatchedIngredientItem) {
    const idx = items.findIndex((i) => i.recipeIngredientId === incoming.recipeIngredientId)
    if (idx >= 0) {
      items = items.map((i, k) => (k === idx ? incoming : i))
    } else {
      items = [...items, incoming]
    }
    markRecent(incoming.recipeIngredientId)
  }

  function sourceBadgeMeta(item: MatchedIngredientItem): {
    label: string
    tone: 'success' | 'primary' | 'neutral' | 'warning'
  } {
    if (item.status === 'skipped_staple') {
      return { label: 'Staple', tone: 'neutral' }
    }
    if (item.status === 'unmatched') {
      return { label: 'Unmatched', tone: 'warning' }
    }
    if (item.status === 'locked' || item.lockedByUser) {
      return { label: 'Locked Selection', tone: 'primary' }
    }
    switch (item.bindingSource) {
      case 'pantry_auto':
        return { label: 'Pantry', tone: 'success' }
      case 'prior_binding':
      case 'user_selected':
        return { label: 'Household Staple', tone: 'primary' }
      case 'ai_researched': {
        const storePart = item.preferredStoreName ? ` at ${item.preferredStoreName}` : ''
        const pricePart =
          typeof item.priceCents === 'number' && Number.isFinite(item.priceCents) && item.priceCents > 0
            ? ` · ${formatCents(item.priceCents)}`
            : ''
        return { label: `AI Researched${storePart}${pricePart}`, tone: 'primary' }
      }
      case 'catalog_auto':
      default:
        return { label: 'Catalog', tone: 'neutral' }
    }
  }

  /** \r\n-safe SSE stream parser with per-frame try/catch */
  async function consumeSseStream(
    body: ReadableStream<Uint8Array>,
    onFrame: (eventName: string, payload: Record<string, unknown>) => void,
  ) {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    const dispatchRaw = (rawFrame: string) => {
      const trimmed = rawFrame.trim()
      if (!trimmed) return
      let eventName = 'message'
      const dataLines: string[] = []
      for (const rawLine of rawFrame.split('\n')) {
        const line = rawLine.trimEnd()
        if (!line || line.startsWith(':')) continue
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart())
        }
      }
      if (!dataLines.length) return
      try {
        const parsed = JSON.parse(dataLines.join('\n')) as unknown
        if (parsed && typeof parsed === 'object') {
          onFrame(eventName, parsed as Record<string, unknown>)
        }
      } catch {
        // Ignore malformed SSE frame cleanly
      }
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
        let boundaryIdx = buffer.indexOf('\n\n')
        while (boundaryIdx !== -1) {
          const rawFrame = buffer.slice(0, boundaryIdx)
          buffer = buffer.slice(boundaryIdx + 2)
          boundaryIdx = buffer.indexOf('\n\n')
          dispatchRaw(rawFrame)
        }
      }
      const tail = decoder.decode().replace(/\r\n/g, '\n')
      if (tail) buffer += tail
      if (buffer.trim()) dispatchRaw(buffer)
    } finally {
      reader.releaseLock()
    }
  }

  async function startMatchStream(force = false) {
    if (!recipeId) return
    abortCtrl?.abort()
    abortCtrl = new AbortController()

    running = true
    startedAt = Date.now()
    stepStartedAt = new Map()
    steps = DEFAULT_STEPS.map((s) => ({ ...s }))
    activities = []
    items = []
    recentIds = new Set()
    economics = null
    handoff = null
    errorMsg = null
    completedOnce = false

    try {
      const res = await fetch(
        `/api/recipes/${encodeURIComponent(recipeId)}/match-stores?stream=true`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          credentials: 'include',
          signal: abortCtrl.signal,
          body: JSON.stringify({
            stream: true,
            force,
            allowResearch: true,
            memberId: appState.activeMemberId ?? null,
          }),
        },
      )

      if (!res.ok || !res.body) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
        throw new Error(errBody.error ?? errBody.message ?? `Store matching failed (HTTP ${res.status})`)
      }

      await consumeSseStream(res.body, (eventName, payload) => {
        if (eventName === 'step') {
          upsertStep(payload)
          if (typeof payload.label === 'string') {
            pushActivity(
              String(payload.stage ?? 'step'),
              payload.detail ? `${payload.label} — ${String(payload.detail)}` : payload.label,
            )
          }
        } else if (eventName === 'activity') {
          const msg = String(payload.message ?? payload.detail ?? '')
          if (msg) pushActivity(String(payload.stage ?? 'activity'), msg)
        } else if (eventName === 'item') {
          const item = (payload.item ?? payload) as unknown as MatchedIngredientItem
          if (item && item.recipeIngredientId) {
            upsertItem(item)
          }
        } else if (eventName === 'handoff') {
          handoff = {
            jobId: typeof payload.jobId === 'string' ? payload.jobId : null,
            matchedSoFar: typeof payload.matchedSoFar === 'number' ? payload.matchedSoFar : undefined,
            remainingCount: typeof payload.remainingCount === 'number' ? payload.remainingCount : undefined,
            message:
              typeof payload.message === 'string' && payload.message.trim()
                ? payload.message
                : 'Continuing remaining items in background Job Queue.',
          }
          pushActivity('handoff', handoff.message)
          completedOnce = true
        } else if (eventName === 'done') {
          const result = (payload.result ?? payload) as {
            items?: MatchedIngredientItem[]
            economics?: RecipeEconomics
            approvedStoresCount?: number
            handedOffToBackground?: boolean
            remainingResearchCount?: number
            jobId?: string | null
          }
          if (Array.isArray(result?.items) && result.items.length > 0) {
            items = result.items
          }
          if (result?.economics) {
            economics = result.economics
          }
          if (typeof result?.approvedStoresCount === 'number') {
            approvedStoresCount = result.approvedStoresCount
          }
          if (result?.handedOffToBackground && !handoff) {
            handoff = {
              jobId: result.jobId ?? null,
              remainingCount: result.remainingResearchCount,
              message: 'Continuing remaining items in background Job Queue.',
            }
          }
          steps = steps.map((s) => (s.status === 'running' || s.status === 'pending' ? { ...s, status: 'done' } : s))
          completedOnce = true
        } else if (eventName === 'error') {
          errorMsg = String(payload.message ?? payload.error ?? 'Local store matching failed')
          steps = steps.map((s) => (s.status === 'running' ? { ...s, status: 'error' } : s))
        }
      })
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        errorMsg = err instanceof Error ? err.message : 'Local store matching failed'
        steps = steps.map((s) => (s.status === 'running' ? { ...s, status: 'error' } : s))
      }
    } finally {
      running = false
    }
  }

  function applyAndFinish() {
    abortCtrl?.abort()
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('mealplan:job-finished', {
          detail: { jobType: 'match_recipe_stores', entityId: recipeId },
        }),
      )
    }
    onmatched?.()
    onclose()
  }

  function handleClose() {
    abortCtrl?.abort()
    if (completedOnce) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('mealplan:job-finished', {
            detail: { jobType: 'match_recipe_stores', entityId: recipeId },
          }),
        )
      }
      onmatched?.()
    }
    onclose()
  }

  let lastOpenedKey = ''
  $effect(() => {
    const key = open && recipeId ? recipeId : ''
    if (key && key !== lastOpenedKey) {
      lastOpenedKey = key
      void startMatchStream(false)
    } else if (!open && lastOpenedKey) {
      lastOpenedKey = ''
      abortCtrl?.abort()
    }
  })

  onDestroy(() => {
    abortCtrl?.abort()
  })
</script>

<Dialog
  {open}
  size="xl"
  title={recipeTitle ? `Match Local Store Products — ${recipeTitle}` : 'Match Local Store Products'}
  description="Binds each recipe ingredient to your Pantry, Household Staples, and approved local grocery stores for accurate macros and honest amortized pricing."
  onclose={handleClose}
>
  <div class="space-y-4">
    <!-- Live Pipeline Status + Timeline -->
    <div class="rounded-xl border border-border bg-surface-raised p-3.5 space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex items-center gap-2 min-w-0">
          {#if running}
            <Loader2 class="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
            <span class="font-semibold text-fg truncate">
              {activeStep ? activeStep.label : 'Matching recipe ingredients to your local stores...'}
            </span>
          {:else if handoff}
            <Clock class="h-3.5 w-3.5 text-primary shrink-0" />
            <span class="font-semibold text-fg">
              Matched {matchedCount} so far — continuing remaining items in background Job Queue
            </span>
          {:else if errorMsg}
            <AlertTriangle class="h-3.5 w-3.5 text-danger shrink-0" />
            <span class="font-semibold text-fg">Matching interrupted — {matchedCount} bound</span>
          {:else}
            <CheckCircle2 class="h-3.5 w-3.5 text-success shrink-0" />
            <span class="font-semibold text-fg">
              Matched {matchedCount} ingredient{matchedCount === 1 ? '' : 's'}
              {#if unmatchedCount > 0} · {unmatchedCount} unmatched{/if}
            </span>
          {/if}
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onclick={() => (feedOpen = !feedOpen)}
            class={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
              feedOpen
                ? 'border-primary/60 bg-sidebar-accent text-primary'
                : 'border-border bg-surface text-muted hover:text-fg'
            }`}
          >
            <Activity class="h-3 w-3" />
            Live Feed ({activities.length})
            {#if feedOpen}<ChevronDown class="h-3 w-3" />{:else}<ChevronRight class="h-3 w-3" />{/if}
          </button>

          {#if !running && recipeId}
            <Button type="button" size="sm" variant="ghost" onclick={() => startMatchStream(false)}>
              <RefreshCw class="h-3 w-3" /> Re-run
            </Button>
          {/if}
        </div>
      </div>

      <!-- 3-Step Timeline -->
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {#each steps as step (step.id)}
          <div
            class={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs transition ${
              step.status === 'running'
                ? 'border-primary/40 bg-sidebar-accent/35'
                : step.status === 'done'
                  ? 'border-success/25 bg-surface'
                  : step.status === 'error'
                    ? 'border-danger/35 bg-danger/5'
                    : 'border-border/70 bg-surface/60 opacity-75'
            }`}
          >
            <div class="mt-0.5 shrink-0">
              {#if step.status === 'running'}
                <Loader2 class="h-3.5 w-3.5 animate-spin text-primary" />
              {:else if step.status === 'done'}
                <CheckCircle2 class="h-3.5 w-3.5 text-success" />
              {:else if step.status === 'error'}
                <AlertTriangle class="h-3.5 w-3.5 text-danger" />
              {:else}
                <span class="flex h-3.5 w-3.5 items-center justify-center rounded-full border border-border text-[9px] font-bold text-muted">
                  {step.step}
                </span>
              {/if}
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center justify-between gap-1">
                <span class="font-semibold text-fg leading-snug">{step.label}</span>
                {#if typeof step.elapsedMs === 'number'}
                  <span class="text-[10px] text-muted tabular-nums shrink-0">{(step.elapsedMs / 1000).toFixed(1)}s</span>
                {/if}
              </div>
              {#if step.detail}
                <p class="mt-0.5 text-[11px] text-muted line-clamp-2">{step.detail}</p>
              {/if}
            </div>
          </div>
        {/each}
      </div>

      {#if feedOpen}
        <div class="rounded-lg border border-border bg-surface p-2.5 space-y-1.5">
          <div class="flex items-center justify-between text-[11px] font-semibold text-fg">
            <span class="flex items-center gap-1.5">
              <Activity class="h-3 w-3 text-primary" /> Real-Time Store Matching Activity
            </span>
            <button
              type="button"
              onclick={() => (feedOpen = false)}
              class="text-[10px] text-muted hover:text-fg cursor-pointer"
            >
              Hide
            </button>
          </div>
          {#if activities.length === 0}
            <p class="text-[11px] text-muted py-1">Waiting for matching activity...</p>
          {:else}
            <div class="max-h-36 overflow-y-auto space-y-1 pr-1">
              {#each activities as act (act.id)}
                <div class="flex items-start justify-between gap-2 rounded-md border border-border/60 bg-surface-raised px-2 py-1 text-[11px]">
                  <span class="text-fg/90 break-words">{act.message}</span>
                  <span class="text-[10px] text-muted tabular-nums shrink-0">{formatRelSec(act.at)}</span>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>

    <!-- 145s Background Handoff Banner (Clean, Non-Error!) -->
    {#if handoff}
      <div class="rounded-xl border border-primary/35 bg-sidebar-accent/40 p-3 text-xs flex items-start gap-2.5">
        <Clock class="h-4 w-4 text-primary shrink-0 mt-0.5" />
        <div class="min-w-0 space-y-0.5">
          <p class="font-semibold text-fg">Continuing remaining items in background Job Queue</p>
          <p class="text-[11px] text-muted">
            {handoff.message} You can safely close this window — bindings will save automatically and appear in your AI Job Queue when finished.
          </p>
        </div>
      </div>
    {/if}

    {#if errorMsg}
      <div class="rounded-xl border border-danger/35 bg-danger/10 p-3 text-xs text-danger flex items-start gap-2">
        <AlertTriangle class="h-4 w-4 shrink-0 mt-0.5" />
        <div class="min-w-0 flex-1">{errorMsg}</div>
      </div>
    {/if}

    <!-- Honest Amortized Economics & Pantry Coverage Strip -->
    {#if economics}
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
        <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-1">
          <p class="text-[11px] text-muted flex items-center gap-1">
            <DollarSign class="h-3.5 w-3.5 text-primary" /> Honest Amortized Cost / Serving
          </p>
          <p class="text-base font-bold text-fg tabular-nums">
            {#if economics.estimatedLocalCostPerServingCents !== null}
              {economics.costCoverage.isPartial ? '~' : ''}{safeFormatCents(economics.estimatedLocalCostPerServingCents)}/serv{economics.costCoverage.isPartial ? '*' : ''}
            {:else}
              —
            {/if}
          </p>
          <p class="text-[10px] text-muted tabular-nums">
            {economics.costCoverage.pricedCount} / {economics.costCoverage.totalNonStapleCount} non-staple ingredients priced
            {economics.costCoverage.isPartial ? ' (partial coverage)' : ''}
          </p>
        </div>

        <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-1">
          <p class="text-[11px] text-muted flex items-center gap-1">
            <Package class="h-3.5 w-3.5 text-success" /> Pantry Coverage
          </p>
          <p class="text-base font-bold text-fg tabular-nums">
            {economics.pantryCoverage.inPantryCount} / {economics.pantryCoverage.totalNonStapleCount}
            <span class="text-xs font-normal text-muted">in Pantry</span>
          </p>
          <p class="text-[10px] text-muted">
            {economics.pantryCoverage.missingKeys.length === 0
              ? 'Everything non-staple is on hand!'
              : `${economics.pantryCoverage.missingKeys.length} item${economics.pantryCoverage.missingKeys.length === 1 ? '' : 's'} needed to shop`}
          </p>
        </div>

        <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-1">
          <p class="text-[11px] text-muted flex items-center gap-1">
            <ShoppingBag class="h-3.5 w-3.5 text-primary" /> Out-of-Pocket to Shop
          </p>
          <p class="text-base font-bold text-fg tabular-nums">
            {safeFormatCents(economics.outOfPocketToShopCents)}
          </p>
          <p class="text-[10px] text-muted">
            {#if approvedStoresCount !== null}
              Across {approvedStoresCount} approved local store{approvedStoresCount === 1 ? '' : 's'}
            {:else}
              Excludes items already in your Pantry
            {/if}
          </p>
        </div>
      </div>
    {/if}

    <!-- Live Per-Ingredient Binding Cards -->
    <div class="space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span class="font-semibold text-fg flex items-center gap-1.5">
          <Store class="h-3.5 w-3.5 text-primary" />
          Ingredient Bindings ({items.length})
        </span>
        {#if pantryHitCount > 0}
          <Badge tone="success"><Package class="h-3 w-3" /> {pantryHitCount} In Pantry</Badge>
        {/if}
      </div>

      {#if items.length === 0 && running}
        <div class="rounded-xl border border-border bg-surface-raised py-10 text-center space-y-2 text-xs text-muted">
          <Store class="h-7 w-7 mx-auto text-primary animate-pulse" />
          <p class="font-medium text-fg">Scanning Pantry, staples, and approved store catalog...</p>
        </div>
      {:else if items.length === 0}
        <div class="rounded-xl border border-border bg-surface-raised py-8 text-center text-xs text-muted">
          No ingredients found on this recipe to bind.
        </div>
      {:else}
        <div class="max-h-[340px] overflow-y-auto rounded-xl border border-border bg-surface-raised divide-y divide-border">
          {#each items as item (item.recipeIngredientId)}
            {@const badge = sourceBadgeMeta(item)}
            {@const isFresh = recentIds.has(item.recipeIngredientId)}
            <div
              class={`flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 px-3.5 py-2.5 text-xs transition ${
                isFresh
                  ? 'bg-primary/15'
                  : item.status === 'skipped_staple'
                    ? 'opacity-65 bg-surface/40'
                    : 'hover:bg-hover'
              }`}
            >
              <div class="min-w-0 flex-1 space-y-0.5">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-semibold text-fg">{item.canonicalName}</span>
                  <Badge tone={badge.tone}>
                    {#if item.bindingSource === 'ai_researched'}
                      <Sparkles class="h-3 w-3" />
                    {:else if item.lockedByUser || item.status === 'locked'}
                      <Lock class="h-3 w-3" />
                    {:else if item.bindingSource === 'pantry_auto'}
                      <Package class="h-3 w-3" />
                    {/if}
                    {badge.label}
                  </Badge>
                  {#if item.inPantry && item.bindingSource !== 'pantry_auto' && item.status !== 'skipped_staple'}
                    <Badge tone="success">In Pantry</Badge>
                  {/if}
                </div>

                {#if item.productName}
                  <p class="text-[11px] text-muted truncate">
                    {item.productBrand ? `${item.productBrand} · ` : ''}{item.productName}
                    {#if item.preferredStoreName && item.bindingSource !== 'ai_researched'}
                      <span> · {item.preferredStoreName}</span>
                    {/if}
                  </p>
                {:else if item.status === 'unmatched'}
                  <p class="text-[11px] text-warning">
                    {running ? 'Waiting for local store lookup...' : 'No exact store match found — bind manually in Recipe Ingredients.'}
                  </p>
                {/if}
              </div>

              <div class="flex items-center gap-2 shrink-0 tabular-nums">
                {#if typeof item.priceCents === 'number' && Number.isFinite(item.priceCents) && item.priceCents > 0}
                  <span class="font-semibold text-fg">{formatCents(item.priceCents)}</span>
                {/if}
                {#if typeof item.confidence === 'number' && Number.isFinite(item.confidence)}
                  <Badge tone={item.confidence >= 0.85 ? 'success' : item.confidence >= 0.7 ? 'primary' : 'neutral'}>
                    {Math.round(item.confidence * 100)}%
                  </Badge>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>

  {#snippet footer()}
    <div class="flex w-full flex-wrap items-center justify-between gap-2">
      <span class="text-xs text-muted">
        {#if running}
          Bindings persist automatically as each ingredient matches.
        {:else if handoff}
          Remaining items continue seamlessly in AI Job Queue.
        {:else}
          {matchedCount} bound · {unmatchedCount} unmatched
        {/if}
      </span>
      <div class="flex items-center gap-2">
        <Button type="button" size="sm" variant="ghost" onclick={handleClose}>Close</Button>
        <Button type="button" size="sm" variant="primary" onclick={applyAndFinish}>
          <CheckCircle2 class="h-3.5 w-3.5" /> {running ? 'Continue in Background' : 'Apply & Refresh'}
        </Button>
      </div>
    </div>
  {/snippet}
</Dialog>
