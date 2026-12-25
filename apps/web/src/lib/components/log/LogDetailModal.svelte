<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte'
  import { formatCents } from '@meal-plan/domain'
  import { Badge, Button, Dialog, ProductCard, Switch } from '@meal-plan/ui'
  import {
    AlertTriangle,
    ArrowLeft,
    ArrowLeftRight,
    Check,
    CheckCircle2,
    Clock,
    Loader2,
    Lock,
    RefreshCw,
    Search,
    Sparkles,
    Trash2,
    Unlink,
    UtensilsCrossed,
    X,
  } from '@lucide/svelte'
  import { api, toProductCardData, type ProductDTO } from '$lib/client/api'
  import { appState } from '$lib/client/state.svelte'
  import {
    SERVING_PRESETS,
    computePerServingFromTotals,
    formatServings,
    normalizeServings,
    parseNum,
    rescaleMacrosForServings,
  } from '$lib/client/log-math'
  import {
    acceptOfficialLabel,
    buildDirtyLogPatch,
    confirmMealLog,
    fmtMacro1,
    getLogOverrideBanner,
    isFoodLogNotFoundError,
    isMealLikeLog,
    patchFoodLog,
    reResearchMealLog,
    searchCatalogProductsRanked,
    type CatalogProductMatch,
    type FoodLogWithItemsDTO,
    type HydratedProductPreviewDTO,
  } from '$lib/client/meal-breakdown-api'
  import ProductThumb from '$lib/components/ProductThumb.svelte'
  import {
    QUICK_TIME_PRESETS,
    buildLoggedAtIso,
    extractTimeHHMM,
    formatClockReadable,
    legacyMealSlotForTime,
  } from '$lib/client/time-slots'
  import MealBreakdownStudio from './MealBreakdownStudio.svelte'

  interface Props {
    log: FoodLogWithItemsDTO | null
    isPediatric?: boolean
    onclose: () => void
    onupdated: (log: FoodLogWithItemsDTO) => void
    ondeleted: (id: string) => void
    onstalelog?: (logId: string, kind: 'log' | 'item') => void
    onsavetocookbook?: (log: FoodLogWithItemsDTO) => void
    ontoast?: (msg: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void
  }

  let {
    log,
    isPediatric = false,
    onclose,
    onupdated,
    ondeleted,
    onstalelog,
    onsavetocookbook,
    ontoast,
  }: Props = $props()

  let open = $derived(Boolean(log))
  const isMeal = $derived(Boolean(log && isMealLikeLog(log)))

  // Standalone editor state (keyed strictly by log.id so polling never overwrites user typing!)
  let initializedId = $state<string | null>(null)
  let titleDraft = $state('')
  let timeDraft = $state('12:30')
  let initialTime = $state('12:30')
  let servingsDraft = $state<number>(1)
  let gramsDraft = $state<number | null>(null)
  let caloriesDraft = $state<number>(0)
  let proteinDraft = $state<number>(0)
  let carbsDraft = $state<number>(0)
  let fatDraft = $state<number>(0)
  let fiberDraft = $state<number>(0)
  let autoScale = $state(true)
  let originalSnapshot = $state<FoodLogWithItemsDTO | null>(null)

  let linkedProduct = $state<ProductDTO | 'loading' | null>(null)
  let saving = $state(false)
  let confirming = $state(false)
  let researching = $state(false)
  let acceptingLabel = $state(false)
  let deleting = $state(false)
  let errorMsg = $state<string | null>(null)

  // Standalone Swap / Free-Type AI Product Lookup Drawer
  let standaloneSwapOpen = $state(false)
  let standaloneQuery = $state('')
  let standaloneInputEl = $state<HTMLInputElement | null>(null)
  let standaloneMatches = $state<CatalogProductMatch[]>([])
  let standaloneSearchLoading = $state(false)
  let standaloneLookingUp = $state(false)
  let standaloneSearchSeq = 0
  let standaloneSearchTimer: ReturnType<typeof setTimeout> | null = null

  const busy = $derived(saving || confirming || researching || acceptingLabel || deleting || standaloneLookingUp)

  onDestroy(() => {
    if (standaloneSearchTimer) clearTimeout(standaloneSearchTimer)
  })

  async function runStandaloneSearch(term: string) {
    const seq = ++standaloneSearchSeq
    standaloneSearchLoading = true
    try {
      const list = await searchCatalogProductsRanked(term, {
        includePantry: appState.pantryEnabled,
        limit: 8,
      })
      if (seq === standaloneSearchSeq) standaloneMatches = list
    } catch {
      if (seq === standaloneSearchSeq) standaloneMatches = []
    } finally {
      if (seq === standaloneSearchSeq) standaloneSearchLoading = false
    }
  }

  function scheduleStandaloneSearch(term: string) {
    if (standaloneSearchTimer) clearTimeout(standaloneSearchTimer)
    standaloneSearchTimer = setTimeout(() => {
      void runStandaloneSearch(term.trim() || titleDraft || log?.title || '')
    }, 180)
  }

  async function toggleStandaloneSwap() {
    if (standaloneSwapOpen) {
      standaloneSwapOpen = false
      return
    }
    standaloneQuery = ''
    standaloneSwapOpen = true
    void runStandaloneSearch(titleDraft || log?.title || '')
    await tick()
    standaloneInputEl?.focus()
  }

  async function bindStandaloneProduct(prod: HydratedProductPreviewDTO) {
    if (!log || busy) return
    saving = true
    errorMsg = null
    try {
      const displayTitle =
        prod.brand && !prod.name.toLowerCase().startsWith(prod.brand.toLowerCase())
          ? `${prod.brand} ${prod.name}`
          : prod.name
      const res = await patchFoodLog(log.id, {
        productId: prod.id,
        title: displayTitle,
        enrichmentStatus: 'verified',
        recalculateFromProduct: true,
        clearLocks: true,
      })
      standaloneSwapOpen = false
      standaloneQuery = ''
      initializedId = null
      onupdated(res.log)
      ontoast?.(`Swapped to ${displayTitle}`, 'success')
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not bind product'
    } finally {
      saving = false
    }
  }

  async function handleStandaloneResearchProduct() {
    if (!log || busy) return
    const q = standaloneQuery.trim() || titleDraft.trim() || log.title
    if (!q) return
    standaloneLookingUp = true
    errorMsg = null
    try {
      const res = await api.researchProduct({ query: q, mode: 'single' })
      const cards = res.productCards ?? res.products ?? []
      const first = cards[0]
      if (!first?.id) {
        errorMsg = res.error ?? `No verified product found for "${q}" — try a shorter brand + product name.`
        return
      }
      standaloneLookingUp = false
      await bindStandaloneProduct(first as HydratedProductPreviewDTO)
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Product lookup failed'
    } finally {
      standaloneLookingUp = false
    }
  }

  async function handleUnlinkStandaloneProduct() {
    if (!log?.productId || busy) return
    saving = true
    errorMsg = null
    try {
      const res = await patchFoodLog(log.id, { productId: null })
      standaloneSwapOpen = false
      initializedId = null
      onupdated(res.log)
      ontoast?.('Unlinked product card', 'info')
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not unlink product'
    } finally {
      saving = false
    }
  }
  const overrideBanner = $derived(log ? getLogOverrideBanner(log) : null)

  const perServing = $derived(
    computePerServingFromTotals(
      {
        calories: parseNum(caloriesDraft),
        proteinG: parseNum(proteinDraft),
        carbsG: parseNum(carbsDraft),
        fatG: parseNum(fatDraft),
        fiberG: parseNum(fiberDraft),
        grams: parseNum(gramsDraft),
      },
      normalizeServings(parseNum(servingsDraft)),
    ),
  )

  async function fetchLinkedProduct(productId: string) {
    linkedProduct = 'loading'
    try {
      const res = await fetch(`/api/products/${encodeURIComponent(productId)}`, {
        headers: { accept: 'application/json' },
      })
      const json = (await res.json().catch(() => null)) as { product?: ProductDTO } | null
      linkedProduct = res.ok && json?.product ? json.product : null
    } catch {
      linkedProduct = null
    }
  }

  $effect(() => {
    const nextId = log?.id ?? null
    if (nextId === initializedId) return
    untrack(() => {
      initializedId = nextId
      errorMsg = null
      linkedProduct = null
      standaloneSwapOpen = false
      standaloneQuery = ''
      if (!log) {
        originalSnapshot = null
        return
      }
      originalSnapshot = { ...log }
      titleDraft = log.title
      const t = extractTimeHHMM(log.loggedAt, '12:30')
      timeDraft = t
      initialTime = t
      servingsDraft = normalizeServings(log.servings)
      gramsDraft = log.grams ?? null
      caloriesDraft = Math.round(log.calories)
      proteinDraft = Math.round(log.proteinG * 10) / 10
      carbsDraft = Math.round(log.carbsG * 10) / 10
      fatDraft = Math.round(log.fatG * 10) / 10
      fiberDraft = Math.round(log.fiberG * 10) / 10
      autoScale = true
      if (log.productId && !isMealLikeLog(log)) {
        void fetchLinkedProduct(log.productId)
      }
    })
  })

  function onServingsInput(raw: string) {
    const parsed = parseNum(raw)
    if (parsed === null || parsed <= 0) return
    const next = normalizeServings(parsed)
    servingsDraft = next
    if (!autoScale || !originalSnapshot) return
    const scaled = rescaleMacrosForServings(
      {
        calories: originalSnapshot.calories,
        proteinG: originalSnapshot.proteinG,
        carbsG: originalSnapshot.carbsG,
        fatG: originalSnapshot.fatG,
        fiberG: originalSnapshot.fiberG,
        grams: originalSnapshot.grams,
      },
      originalSnapshot.servings,
      next,
    )
    gramsDraft = scaled.grams
    caloriesDraft = scaled.calories
    proteinDraft = scaled.proteinG
    carbsDraft = scaled.carbsG
    fatDraft = scaled.fatG
    fiberDraft = scaled.fiberG
  }

  async function handleSaveStandalone() {
    if (!log || !originalSnapshot || busy) return
    saving = true
    errorMsg = null
    try {
      const timeChanged = timeDraft !== initialTime
      const nextSlot = timeChanged ? legacyMealSlotForTime(timeDraft) : originalSnapshot.mealSlot
      const dirty = buildDirtyLogPatch(
        originalSnapshot,
        {
          title: titleDraft.trim() || originalSnapshot.title,
          mealSlot: nextSlot,
          servings: normalizeServings(parseNum(servingsDraft)),
          grams: parseNum(gramsDraft),
          calories: Math.round(parseNum(caloriesDraft) ?? 0),
          proteinG: parseNum(proteinDraft) ?? 0,
          carbsG: parseNum(carbsDraft) ?? 0,
          fatG: parseNum(fatDraft) ?? 0,
          fiberG: parseNum(fiberDraft) ?? 0,
        },
        { autoScale },
      )
      if (timeChanged) {
        dirty.loggedAt = buildLoggedAtIso(originalSnapshot.logDate, timeDraft)
      }
      if (Object.keys(dirty).length === 0) {
        onclose()
        return
      }
      const res = await patchFoodLog(log.id, dirty)
      onupdated(res.log)
      ontoast?.('Saved changes', 'success')
      onclose()
    } catch (err) {
      if (isFoodLogNotFoundError(err)) {
        onstalelog?.(log.id, 'log')
        return
      }
      errorMsg = err instanceof Error ? err.message : 'Failed to save changes'
    } finally {
      saving = false
    }
  }

  async function handleConfirmStandalone() {
    if (!log || busy) return
    confirming = true
    errorMsg = null
    try {
      const res = await confirmMealLog(log.id)
      onupdated(res.log)
      ontoast?.('Marked verified', 'success')
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to confirm entry'
    } finally {
      confirming = false
    }
  }

  async function handleReResearch() {
    if (!log || busy) return
    researching = true
    errorMsg = null
    try {
      const res = await reResearchMealLog(log.id)
      if (res.log) onupdated(res.log)
      ontoast?.(res.note ?? 'Nomkin AI is re-researching nutrition details', 'info')
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to trigger AI research'
    } finally {
      researching = false
    }
  }

  async function handleAcceptOfficialLabel() {
    if (!log || busy) return
    acceptingLabel = true
    errorMsg = null
    try {
      const res = await acceptOfficialLabel(log.id)
      onupdated(res.log)
      initializedId = null
      ontoast?.('Applied official label nutrition', 'success')
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not apply label nutrition'
    } finally {
      acceptingLabel = false
    }
  }

  async function handleDelete() {
    if (!log || busy) return
    deleting = true
    errorMsg = null
    try {
      await api.deleteLog(log.id)
      const id = log.id
      ontoast?.('Removed entry', 'info')
      ondeleted(id)
      onclose()
    } catch (err) {
      if (isFoodLogNotFoundError(err)) {
        const id = log.id
        ontoast?.('Entry was already removed — refreshed your log', 'info')
        ondeleted(id)
        onclose()
        return
      }
      errorMsg = err instanceof Error ? err.message : 'Failed to delete entry'
    } finally {
      deleting = false
    }
  }
</script>

<Dialog
  {open}
  title={log?.title ?? 'Food Details'}
  description={log ? `${log.logDate} · ${formatClockReadable(timeDraft)}` : undefined}
  size="xl"
  fullscreenMobile={true}
  hideHeader={true}
  padded={false}
  bodyClass="flex min-h-0 flex-1 flex-col overflow-hidden"
  {onclose}
>
      {#if log}
        <header class="shrink-0 border-b border-border bg-surface-raised px-3.5 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-5 sm:py-3.5">
          <div class="flex items-center justify-between gap-2">
            <button
              type="button"
              onclick={onclose}
              class="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-border bg-surface px-2.5 text-xs font-semibold text-fg hover:bg-hover active:scale-95 transition cursor-pointer"
            >
              <ArrowLeft class="h-4 w-4 sm:hidden" />
              <X class="hidden h-4 w-4 sm:block" />
              <span>Back</span>
            </button>

            <div class="min-w-0 flex-1 text-center">
              <h2 class="text-sm sm:text-base font-extrabold tracking-tight text-fg truncate">
                {log.title}
              </h2>
              <p class="text-[11px] text-muted truncate">
                {log.logDate} · {formatClockReadable(timeDraft)}
                {#if !isPediatric}
                  · {Math.round(log.calories)} kcal
                {/if}
              </p>
            </div>

            {#if !isMeal}
              <Button size="sm" variant="primary" disabled={busy} onclick={() => void handleSaveStandalone()} class="min-h-10 px-3.5">
                {#if saving}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Check class="h-3.5 w-3.5" />{/if}
                Save
              </Button>
            {:else}
              <Button size="sm" variant="danger" disabled={busy} onclick={() => void handleDelete()} title="Delete entry" class="min-h-10">
                {#if deleting}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Trash2 class="h-3.5 w-3.5" />{/if}
              </Button>
            {/if}
          </div>
        </header>

        <div class="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {#if errorMsg}
            <div class="rounded-xl border border-danger/40 bg-danger/10 px-3 py-2.5 text-xs text-danger">
              {errorMsg}
            </div>
          {/if}

          {#if isMeal}
            <MealBreakdownStudio
              {log}
              {isPediatric}
              onUpdated={(updated) => onupdated(updated)}
              onStaleLog={(kind) => onstalelog?.(log.id, kind)}
              onSaveToCookbook={(l) => onsavetocookbook?.(l)}
              onClose={onclose}
              onToast={ontoast}
            />
          {:else}
            <!-- Standalone Product / Manual Entry Editor -->
            {#if overrideBanner && !isPediatric}
              <div class="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-primary/40 bg-sidebar-accent/55 px-3.5 py-2.5 text-xs">
                <div class="flex items-start gap-2 min-w-0 flex-1">
                  <Lock class="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                  <p class="text-fg">
                    <strong class="font-semibold">Using your stated {overrideBanner.userCalories} kcal</strong>
                    (official label says {overrideBanner.labelCalories} kcal).
                  </p>
                </div>
                <Button size="sm" variant="secondary" disabled={acceptingLabel} onclick={() => void handleAcceptOfficialLabel()}>
                  {#if acceptingLabel}<Loader2 class="h-3 w-3 animate-spin" />{/if}
                  Use label
                </Button>
              </div>
            {/if}

            <!-- Status + Quick Actions -->
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-1.5">
                {#if log.enrichmentStatus === 'verified'}
                  <Badge tone="success"><CheckCircle2 class="h-3 w-3" /> Verified</Badge>
                {:else if log.enrichmentStatus === 'needs_confirm'}
                  <Badge tone="warning"><AlertTriangle class="h-3 w-3" /> Needs Confirm</Badge>
                {:else if log.enrichmentStatus === 'queued' || log.enrichmentStatus === 'researching'}
                  <Badge tone="primary"><Loader2 class="h-3 w-3 animate-spin" /> Researching…</Badge>
                {:else}
                  <Badge tone="neutral">Estimated</Badge>
                {/if}
                <Badge tone="neutral">{log.captureMethod}</Badge>
              </div>

              <div class="flex flex-wrap items-center gap-1.5">
                <Button
                  size="sm"
                  variant={standaloneSwapOpen ? 'primary' : 'secondary'}
                  disabled={busy}
                  onclick={() => void toggleStandaloneSwap()}
                >
                  {#if standaloneSwapOpen}
                    <X class="h-3.5 w-3.5" /> Close
                  {:else}
                    <ArrowLeftRight class="h-3.5 w-3.5 text-primary" />
                    {log.productId ? 'Swap / Look Up' : 'Match / Look Up'}
                  {/if}
                </Button>
                {#if log.enrichmentStatus !== 'verified'}
                  <Button size="sm" variant="secondary" disabled={busy} onclick={() => void handleConfirmStandalone()}>
                    {#if confirming}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Check class="h-3.5 w-3.5 text-success" />{/if}
                    Confirm
                  </Button>
                {/if}
                <Button size="sm" variant="ghost" disabled={busy} onclick={() => void handleReResearch()}>
                  {#if researching}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Sparkles class="h-3.5 w-3.5 text-primary" />{/if}
                  Re-research
                </Button>
              </div>
            </div>

            {#if standaloneSwapOpen}
              <div class="border-l-2 border-primary/70 pl-3 py-1 space-y-2.5">
                <form
                  onsubmit={(e) => {
                    e.preventDefault()
                    void handleStandaloneResearchProduct()
                  }}
                  class="flex items-center gap-2"
                >
                  <div class="relative min-w-0 flex-1">
                    <Search class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                    <input
                      bind:this={standaloneInputEl}
                      type="text"
                      bind:value={standaloneQuery}
                      disabled={busy}
                      oninput={(e) => scheduleStandaloneSearch(e.currentTarget.value)}
                      onkeydown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          e.stopPropagation()
                          standaloneSwapOpen = false
                        }
                      }}
                      placeholder='Type exact brand/product to search or look up with AI…'
                      class="h-9 w-full rounded-lg bg-surface-raised/95 pl-8 pr-7 text-xs text-fg placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/45"
                    />
                    {#if standaloneQuery}
                      <button
                        type="button"
                        onclick={() => {
                          standaloneQuery = ''
                          void runStandaloneSearch(titleDraft || log?.title || '')
                          standaloneInputEl?.focus()
                        }}
                        aria-label="Clear search"
                        class="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 items-center justify-center rounded text-muted hover:text-fg cursor-pointer"
                      >
                        <X class="h-3 w-3" />
                      </button>
                    {/if}
                  </div>
                  <Button type="submit" size="sm" variant="primary" disabled={busy} class="h-9 shrink-0 px-3">
                    {#if standaloneLookingUp}
                      <Loader2 class="h-3.5 w-3.5 animate-spin" /> Looking up…
                    {:else}
                      <Sparkles class="h-3.5 w-3.5" /> Look Up
                    {/if}
                  </Button>
                </form>

                {#if standaloneSearchLoading}
                  <div class="flex items-center gap-1.5 text-[11px] text-muted py-1">
                    <Loader2 class="h-3 w-3 animate-spin text-primary" /> Searching product catalog…
                  </div>
                {:else if standaloneMatches.length > 0}
                  <div class="max-h-48 overflow-y-auto divide-y divide-border/40 rounded-lg bg-surface-raised/65">
                    {#each standaloneMatches as match, idx (`${match.product.id}-${idx}`)}
                      {@const p = match.product}
                      <button
                        type="button"
                        disabled={busy}
                        onclick={() => void bindStandaloneProduct(p)}
                        class="flex w-full items-center gap-2.5 px-2.5 py-2 text-left hover:bg-hover/80 transition cursor-pointer disabled:opacity-50"
                      >
                        <ProductThumb src={p.imageUrl} alt={p.name} size="sm" class="h-8 w-8 shrink-0 rounded-md" />
                        <div class="min-w-0 flex-1">
                          <div class="flex items-center gap-1.5">
                            <span class="truncate text-xs font-semibold text-fg">
                              {p.brand ? `${p.brand} ` : ''}{p.name}
                            </span>
                          </div>
                          <p class="truncate text-[10px] text-muted tabular-nums">
                            {p.servingSizeText || '1 serving'}
                            {#if !isPediatric}
                              · <strong class="text-fg/90">{Math.round(p.calories)} kcal</strong>
                            {/if}
                            · <span class="text-macro-protein font-medium">{fmtMacro1(p.proteinG)}g P</span>
                            {#if match.lowestPriceCents !== null}
                              · {formatCents(match.lowestPriceCents)}
                            {/if}
                          </p>
                        </div>
                        {#if p.verified}
                          <CheckCircle2 class="h-3.5 w-3.5 shrink-0 text-success/80" />
                        {/if}
                      </button>
                    {/each}
                  </div>
                {:else if standaloneQuery.trim()}
                  <p class="text-[11px] text-muted">
                    Not in your catalog yet — press <strong class="text-fg">Enter</strong> or click <strong class="text-fg">Look Up</strong> to research the real nutrition label.
                  </p>
                {/if}

                {#if log.productId}
                  <div class="flex justify-start pt-0.5">
                    <button
                      type="button"
                      disabled={busy}
                      onclick={() => void handleUnlinkStandaloneProduct()}
                      class="inline-flex items-center gap-1 text-[11px] text-muted hover:text-danger transition cursor-pointer disabled:opacity-40"
                    >
                      <Unlink class="h-3 w-3" /> Unlink product card
                    </button>
                  </div>
                {/if}
              </div>
            {/if}

            <!-- Time Eaten -->
            <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-2">
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-semibold text-fg">Time Eaten</span>
                <label class="inline-flex items-center gap-1.5 rounded-lg border border-primary/45 bg-sidebar-accent px-2.5 py-1 text-xs font-bold text-sidebar-accent-fg cursor-pointer">
                  <Clock class="h-3.5 w-3.5 text-primary" />
                  <input
                    type="time"
                    aria-label="Time eaten"
                    bind:value={timeDraft}
                    class="bg-transparent font-mono text-xs font-bold text-sidebar-accent-fg focus:outline-none cursor-pointer"
                  />
                </label>
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                {#each QUICK_TIME_PRESETS as preset (preset.time)}
                  <button
                    type="button"
                    onclick={() => (timeDraft = preset.time)}
                    class={`rounded-full border px-2.5 py-1 text-[11px] font-semibold cursor-pointer transition ${
                      timeDraft === preset.time
                        ? 'border-primary bg-primary text-primary-fg'
                        : 'border-border bg-surface text-muted hover:text-fg'
                    }`}
                  >
                    {preset.label}
                  </button>
                {/each}
              </div>
            </div>

            <!-- Editable Name & Servings -->
            <div class="space-y-3">
              <div>
                <label for="detail-title" class="block text-xs font-semibold text-fg mb-1">Name</label>
                <input
                  id="detail-title"
                  type="text"
                  bind:value={titleDraft}
                  class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-semibold text-fg focus:border-primary focus:outline-none"
                />
              </div>

              <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised p-3">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="text-xs font-semibold text-fg">Servings:</span>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    value={servingsDraft}
                    oninput={(e) => onServingsInput((e.currentTarget as HTMLInputElement).value)}
                    class="h-9 w-20 rounded-lg border border-input bg-surface px-2 text-center text-sm font-bold tabular-nums text-fg"
                  />
                  {#each SERVING_PRESETS as p (p)}
                    <button
                      type="button"
                      onclick={() => onServingsInput(String(p))}
                      class={`rounded-full border px-2 py-0.5 text-xs font-semibold cursor-pointer ${
                        Math.abs(servingsDraft - p) < 0.01
                          ? 'border-primary bg-primary text-primary-fg'
                          : 'border-border bg-surface text-muted hover:text-fg'
                      }`}
                    >
                      {p}×
                    </button>
                  {/each}
                </div>
                <Switch bind:checked={autoScale} label="Auto-scale macros" />
              </div>

              {#if !isPediatric}
                <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label for="d-kcal" class="block text-[11px] font-semibold text-muted mb-1">Total kcal</label>
                    <input id="d-kcal" type="number" step="any" min="0" bind:value={caloriesDraft} class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-bold tabular-nums text-fg" />
                  </div>
                  <div>
                    <label for="d-pro" class="block text-[11px] font-semibold text-macro-protein mb-1">Protein (g)</label>
                    <input id="d-pro" type="number" step="any" min="0" bind:value={proteinDraft} class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-semibold tabular-nums text-fg" />
                  </div>
                  <div>
                    <label for="d-carb" class="block text-[11px] font-semibold text-macro-carbs mb-1">Carbs (g)</label>
                    <input id="d-carb" type="number" step="any" min="0" bind:value={carbsDraft} class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-semibold tabular-nums text-fg" />
                  </div>
                  <div>
                    <label for="d-fat" class="block text-[11px] font-semibold text-macro-fat mb-1">Fat (g)</label>
                    <input id="d-fat" type="number" step="any" min="0" bind:value={fatDraft} class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-semibold tabular-nums text-fg" />
                  </div>
                  <div>
                    <label for="d-fib" class="block text-[11px] font-semibold text-macro-fiber mb-1">Fiber (g)</label>
                    <input id="d-fib" type="number" step="any" min="0" bind:value={fiberDraft} class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-semibold tabular-nums text-fg" />
                  </div>
                  <div>
                    <label for="d-g" class="block text-[11px] font-semibold text-muted mb-1">Weight (g)</label>
                    <input id="d-g" type="number" step="any" min="0" bind:value={gramsDraft} placeholder="—" class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm tabular-nums text-fg" />
                  </div>
                </div>

                <p class="text-[11px] text-muted tabular-nums">
                  Per serving ({formatServings(servingsDraft)}): {perServing.calories} kcal · {perServing.proteinG}g P · {perServing.carbsG}g C · {perServing.fatG}g F
                </p>
              {/if}

              {#if log.enrichmentNotes}
                <div class="rounded-xl border border-border bg-surface-raised p-3 text-xs text-muted">
                  <span class="font-semibold text-fg">AI Research Notes:</span> {log.enrichmentNotes}
                </div>
              {/if}

              {#if linkedProduct === 'loading'}
                <div class="flex items-center gap-2 text-xs text-muted py-2">
                  <Loader2 class="h-3.5 w-3.5 animate-spin text-primary" /> Loading product card…
                </div>
              {:else if linkedProduct}
                <div class="pt-1">
                  <p class="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">Linked Product Card</p>
                  <div class="max-w-sm">
                    <ProductCard product={toProductCardData(linkedProduct)} />
                  </div>
                </div>
              {/if}
            </div>
          {/if}
        </div>

        {#if !isMeal}
          <footer class="shrink-0 flex items-center justify-between gap-2 border-t border-border bg-surface-raised px-4 pt-3 pb-[max(0.85rem,env(safe-area-inset-bottom))] sm:px-5 sm:py-3">
            <Button variant="danger" size="sm" disabled={busy} onclick={() => void handleDelete()} class="h-10 sm:h-9">
              {#if deleting}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Trash2 class="h-3.5 w-3.5" />{/if}
              Delete
            </Button>
            <div class="flex items-center gap-2">
              <Button variant="secondary" onclick={onclose} class="h-10 sm:h-9">Cancel</Button>
              <Button variant="primary" disabled={busy} onclick={() => void handleSaveStandalone()} class="h-10 sm:h-9 px-5">
                {#if saving}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Check class="h-3.5 w-3.5" />{/if}
                Save
              </Button>
            </div>
          </footer>
        {/if}
      {/if}
</Dialog>
