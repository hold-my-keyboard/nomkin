<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import { formatCents, parseTypedIngredientLine } from '@meal-plan/domain'
  import { Button } from '@meal-plan/ui'
  import {
    AlertTriangle,
    BookMarked,
    Check,
    CheckCircle2,
    Clock,
    ExternalLink,
    Loader2,
    Lock,
    Plus,
    RefreshCw,
    Scale,
    Search,
    Sparkles,
    X,
  } from '@lucide/svelte'
  import { api } from '$lib/client/api'
  import { appState } from '$lib/client/state.svelte'
  import {
    acceptOfficialLabel,
    addLogItem,
    computeLiveMealTotals,
    confirmMealLog,
    fmtMacro1,
    formatEstimatedCost,
    getLogOverrideBanner,
    isFoodLogItemNotFoundError,
    isFoodLogNotFoundError,
    patchFoodLog,
    reResearchMealLog,
    searchCatalogProductsRanked,
    type CatalogProductMatch,
    type FoodLogWithItemsDTO,
    type HydratedProductPreviewDTO,
  } from '$lib/client/meal-breakdown-api'
  import {
    buildLoggedAtIso,
    extractTimeHHMM,
    legacyMealSlotForTime,
  } from '$lib/client/time-slots'
  import ProductThumb from '$lib/components/ProductThumb.svelte'
  import MealComponentRow from './MealComponentRow.svelte'

  interface Props {
    log: FoodLogWithItemsDTO
    isPediatric?: boolean
    canSaveToCookbook?: boolean
    recipeHrefBase?: string
    onUpdated: (log: FoodLogWithItemsDTO) => void
    onStaleLog?: (kind: 'log' | 'item') => void
    onSaveToCookbook?: (log: FoodLogWithItemsDTO) => void
    onClose?: () => void
    onToast?: (msg: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void
  }

  let {
    log,
    isPediatric = false,
    canSaveToCookbook = true,
    recipeHrefBase = '/meals/recipes',
    onUpdated,
    onStaleLog,
    onSaveToCookbook,
    onClose,
    onToast,
  }: Props = $props()

  // Draft header fields keyed strictly on log.id so 4s polling NEVER clobbers user typing!
  let draftForId = $state<string | null>(null)
  let titleDraft = $state('')
  let timeDraft = $state('12:30')
  let initialTime = $state('12:30')
  let savingHeader = $state(false)

  $effect(() => {
    if (draftForId !== log.id) {
      draftForId = log.id
      titleDraft = log.title
      const t = extractTimeHHMM(log.loggedAt, '12:30')
      timeDraft = t
      initialTime = t
      keptOverride = false
    }
  })

  const headerDirty = $derived(
    (titleDraft.trim().length > 0 && titleDraft.trim() !== log.title) || timeDraft !== initialTime,
  )

  // Override banner state
  let keptOverride = $state(false)
  let applyingLabel = $state(false)
  const overrideBanner = $derived(keptOverride ? null : getLogOverrideBanner(log))

  // Add ingredient inline bar (zero portaled popovers inside Dialog!)
  let addCatalogOpen = $state(false)
  let addSearchQuery = $state('')
  let addSearchInputEl = $state<HTMLInputElement | null>(null)
  let addSearchResults = $state<CatalogProductMatch[]>([])
  let addSearchLoading = $state(false)
  let addResearching = $state(false)
  let addSearchSeq = 0
  let addSearchTimer: ReturnType<typeof setTimeout> | null = null
  let showQuickManual = $state(false)
  let manualName = $state('')
  let manualQty = $state('1')
  let manualUnit = $state('serving')
  let manualCalories = $state('')
  let manualProtein = $state('')
  let addingItem = $state(false)

  onDestroy(() => {
    if (addSearchTimer) clearTimeout(addSearchTimer)
  })

  async function runAddCatalogSearch(term: string) {
    const seq = ++addSearchSeq
    addSearchLoading = true
    try {
      const list = await searchCatalogProductsRanked(term, {
        includePantry: appState.pantryEnabled,
        limit: 10,
      })
      if (seq === addSearchSeq) addSearchResults = list
    } catch {
      if (seq === addSearchSeq) addSearchResults = []
    } finally {
      if (seq === addSearchSeq) addSearchLoading = false
    }
  }

  function scheduleAddCatalogSearch(term: string) {
    if (addSearchTimer) clearTimeout(addSearchTimer)
    addSearchTimer = setTimeout(() => {
      void runAddCatalogSearch(term)
    }, 180)
  }

  async function toggleAddCatalog() {
    if (addCatalogOpen) {
      addCatalogOpen = false
      return
    }
    showQuickManual = false
    addCatalogOpen = true
    void runAddCatalogSearch(addSearchQuery)
    await tick()
    addSearchInputEl?.focus()
  }

  async function handleResearchAndAddProduct() {
    const q = addSearchQuery.trim()
    if (!q || addResearching || addingItem) return
    addResearching = true
    errorMsg = null
    try {
      const res = await api.researchProduct({ query: q, mode: 'single' })
      const cards = res.productCards ?? res.products ?? []
      const first = cards[0]
      if (!first?.id) {
        errorMsg = res.error ?? `No verified product found for "${q}" — try a shorter brand + product name.`
        return
      }
      await handleAddProduct(first as HydratedProductPreviewDTO)
      addSearchQuery = ''
      addCatalogOpen = false
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Product lookup failed'
    } finally {
      addResearching = false
    }
  }

  // Studio actions
  let confirming = $state(false)
  let reResearching = $state(false)
  let errorMsg = $state<string | null>(null)

  const liveTotals = $derived(computeLiveMealTotals(log, log.items))

  function handleStudioError(err: unknown, fallback: string) {
    if (isFoodLogNotFoundError(err)) {
      errorMsg = null
      onStaleLog?.('log')
      return
    }
    if (isFoodLogItemNotFoundError(err)) {
      errorMsg = null
      onStaleLog?.('item')
      return
    }
    errorMsg = err instanceof Error ? err.message : fallback
  }

  async function saveHeaderChanges() {
    if (!headerDirty || savingHeader) return
    savingHeader = true
    errorMsg = null
    try {
      const patch: { title?: string; loggedAt?: string; mealSlot?: 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink' } = {}
      if (titleDraft.trim() && titleDraft.trim() !== log.title) patch.title = titleDraft.trim()
      if (timeDraft !== initialTime) {
        patch.loggedAt = buildLoggedAtIso(log.logDate, timeDraft)
        patch.mealSlot = legacyMealSlotForTime(timeDraft)
      }
      const res = await patchFoodLog(log.id, patch)
      initialTime = timeDraft
      onUpdated(res.log)
      onToast?.('Updated meal details', 'success')
    } catch (err) {
      handleStudioError(err, 'Failed to update meal details')
    } finally {
      savingHeader = false
    }
  }

  async function handleAcceptLabelOrRollup() {
    if (!overrideBanner || applyingLabel) return
    applyingLabel = true
    errorMsg = null
    try {
      const res = overrideBanner.canAcceptOfficialLabel
        ? await acceptOfficialLabel(log.id)
        : await patchFoodLog(log.id, { clearLocks: true })
      onUpdated(res.log)
      onToast?.('Updated meal to official nutrition values', 'success')
    } catch (err) {
      handleStudioError(err, 'Failed to apply official nutrition')
    } finally {
      applyingLabel = false
    }
  }

  async function handleAddProduct(product: HydratedProductPreviewDTO) {
    if (addingItem) return
    addingItem = true
    errorMsg = null
    try {
      const displayName = product.brand ? `${product.brand} ${product.name}` : product.name
      const res = await addLogItem(log.id, {
        productId: product.id,
        name: displayName,
        quantity: 1,
        unit: 'serving',
      })
      addCatalogOpen = false
      addSearchQuery = ''
      onUpdated(res.log)
      onToast?.(`Added ${displayName}`, 'success')
    } catch (err) {
      handleStudioError(err, 'Failed to add ingredient')
    } finally {
      addingItem = false
    }
  }

  async function handleAddManual(e: SubmitEvent) {
    e.preventDefault()
    const cleanName = manualName.trim()
    if (!cleanName || addingItem) return
    addingItem = true
    errorMsg = null
    try {
      let itemName = cleanName
      let qty = Math.max(0.01, Number(manualQty) || 1)
      let unit = manualUnit.trim() || 'serving'
      let parsedGrams: number | undefined = undefined

      // Smart parse: if user typed "1 lb ground pork" while leaving default Qty=1 / Unit=serving,
      // extract the quantity, unit, grams, and clean ingredient name automatically!
      if (qty === 1 && unit.toLowerCase() === 'serving') {
        const parsed = parseTypedIngredientLine(cleanName)
        if (parsed.quantity !== null && parsed.quantity > 0 && parsed.unit && parsed.canonicalName) {
          itemName = parsed.canonicalName
          qty = parsed.quantity
          unit = parsed.unit
          if (parsed.grams && parsed.grams > 0) parsedGrams = parsed.grams
        }
      }

      const calVal = manualCalories.trim() !== '' && Number.isFinite(Number(manualCalories)) ? Math.max(0, Number(manualCalories)) : undefined
      const protVal = manualProtein.trim() !== '' && Number.isFinite(Number(manualProtein)) ? Math.max(0, Number(manualProtein)) : undefined

      const res = await addLogItem(log.id, {
        name: itemName,
        rawText: cleanName,
        quantity: qty,
        unit,
        ...(parsedGrams !== undefined ? { grams: parsedGrams } : {}),
        ...(calVal !== undefined ? { calories: Math.round(calVal) } : {}),
        ...(protVal !== undefined ? { proteinG: Math.round(protVal * 10) / 10 } : {}),
        enrichmentStatus: calVal !== undefined ? 'estimated' : 'needs_confirm',
        isAmbiguous: calVal === undefined,
      })
      manualName = ''
      manualQty = '1'
      manualUnit = 'serving'
      manualCalories = ''
      manualProtein = ''
      showQuickManual = false
      onUpdated(res.log)
      onToast?.(`Added ${cleanName}`, 'success')
    } catch (err) {
      handleStudioError(err, 'Failed to add manual ingredient')
    } finally {
      addingItem = false
    }
  }

  async function handleConfirmMeal() {
    if (confirming) return
    confirming = true
    errorMsg = null
    try {
      // Save any pending header edits first (dirty-only!)
      if (headerDirty) {
        await saveHeaderChanges()
      }
      const res = await confirmMealLog(log.id)
      onUpdated(res.log)
      onToast?.('Meal confirmed and verified', 'success')
    } catch (err) {
      handleStudioError(err, 'Failed to confirm meal')
    } finally {
      confirming = false
    }
  }

  async function handleReResearchMeal() {
    if (reResearching) return
    reResearching = true
    errorMsg = null
    try {
      const hasRawCapture = Boolean(log.rawInputText?.trim())
      const res = await reResearchMealLog(log.id, { forceReset: hasRawCapture })
      if (res.log) onUpdated(res.log)
      onToast?.(res.note ?? 'Miso is re-analyzing this meal from scratch…', 'info')
    } catch (err) {
      handleStudioError(err, 'Could not start re-research')
    } finally {
      reResearching = false
    }
  }
</script>

<div class="space-y-4">
  <!-- Clean Flat Title + Time Bar (Zero outer wrapper box!) -->
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="flex flex-wrap items-center gap-2 min-w-0 flex-1">
      <input
        type="text"
        aria-label="Meal title"
        bind:value={titleDraft}
        onkeydown={(e) => {
          if (e.key === 'Enter' && headerDirty) void saveHeaderChanges()
        }}
        class="h-8 min-w-[10rem] flex-1 rounded-lg bg-surface-raised/80 px-2.5 text-sm font-bold text-fg focus:bg-surface-raised focus:outline-none focus:ring-2 focus:ring-primary/40"
      />

      <label
        class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-surface-raised/80 px-2.5 text-xs font-semibold text-fg cursor-pointer hover:bg-hover/70 transition"
        title="Time eaten"
      >
        <Clock class="h-3.5 w-3.5 text-primary" />
        <input
          type="time"
          aria-label="Time eaten"
          bind:value={timeDraft}
          class="bg-transparent font-mono text-xs font-semibold text-fg focus:outline-none cursor-pointer"
        />
      </label>

      {#if headerDirty}
        <Button size="sm" variant="primary" disabled={savingHeader} onclick={saveHeaderChanges}>
          {#if savingHeader}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Check class="h-3.5 w-3.5" />{/if}
          Save
        </Button>
      {/if}
    </div>

    {#if log.recipeId}
      <a
        href={`${recipeHrefBase}/${encodeURIComponent(log.recipeId)}`}
        class="inline-flex h-7 items-center gap-1 rounded-full bg-sidebar-accent px-2.5 text-[11px] font-semibold text-sidebar-accent-fg hover:brightness-110 transition"
      >
        <BookMarked class="h-3 w-3" /> Recipe <ExternalLink class="h-2.5 w-2.5" />
      </a>
    {/if}
  </div>

  <!-- Live Hero Totals Strip (Soft flat surface, zero heavy borders) -->
  <div class="rounded-xl bg-surface-raised/75 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
    <div class="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs tabular-nums">
      {#if !isPediatric}
        <span class="text-lg font-extrabold text-fg">{liveTotals.calories} <span class="text-xs font-semibold text-muted">kcal</span></span>
      {/if}
      <span class="font-semibold">
        <span class="text-macro-protein">{fmtMacro1(liveTotals.proteinG)}g P</span>
        <span class="text-muted mx-1">·</span>
        <span class="text-macro-carbs">{fmtMacro1(liveTotals.carbsG)}g C</span>
        <span class="text-muted mx-1">·</span>
        <span class="text-macro-fat">{fmtMacro1(liveTotals.fatG)}g F</span>
        {#if liveTotals.fiberG > 0}
          <span class="text-muted mx-1">·</span>
          <span class="text-macro-fiber">{fmtMacro1(liveTotals.fiberG)}g Fib</span>
        {/if}
      </span>
      {#if liveTotals.grams !== null && liveTotals.grams > 0}
        <span class="text-[11px] text-muted inline-flex items-center gap-1">
          <Scale class="h-3 w-3" /> {Math.round(liveTotals.grams)}g
        </span>
      {/if}
      {#if liveTotals.estimatedCostCents && liveTotals.estimatedCostCents > 0}
        <span class="text-[11px] text-muted">
          {formatEstimatedCost(liveTotals.estimatedCostCents, liveTotals.costIsPartial)}
        </span>
      {/if}
    </div>

    <div class="flex items-center gap-2 text-[11px] font-medium">
      {#if liveTotals.needsBrandCount > 0}
        <span class="inline-flex items-center gap-1 text-warning">
          <AlertTriangle class="h-3 w-3" /> {liveTotals.needsBrandCount} to check
        </span>
      {:else if liveTotals.totalItemCount > 0}
        <span class="inline-flex items-center gap-1 text-success">
          <CheckCircle2 class="h-3 w-3" /> {liveTotals.totalItemCount} {liveTotals.totalItemCount === 1 ? 'item' : 'items'} ready
        </span>
      {/if}
    </div>
  </div>

  {#if log.rawInputText && log.rawInputText !== log.title}
    <p class="text-[11px] text-muted leading-relaxed px-0.5">
      <span class="font-semibold text-fg/80">You said:</span> “{log.rawInputText}”
    </p>
  {/if}

  <!-- User-Override Respect Strip (Left accent bar, no box clutter) -->
  {#if overrideBanner && !isPediatric && overrideBanner.labelCalories > 0}
    <div class="flex flex-wrap items-center justify-between gap-2.5 border-l-2 border-primary bg-sidebar-accent/35 rounded-r-lg px-3 py-2 text-xs">
      <div class="flex items-start gap-2 min-w-0 flex-1">
        <Lock class="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
        <div class="min-w-0">
          <p class="font-semibold text-fg">
            Using your {overrideBanner.userCalories} kcal
          </p>
          <p class="text-[11px] text-muted tabular-nums">
            {overrideBanner.sourceLabel} lists {overrideBanner.labelCalories} kcal ({overrideBanner.labelProteinG}g P · {overrideBanner.labelCarbsG}g C · {overrideBanner.labelFatG}g F).
          </p>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-1.5 shrink-0">
        <Button size="sm" variant="ghost" disabled={applyingLabel} onclick={() => (keptOverride = true)}>
          Keep mine
        </Button>
        <Button size="sm" variant="secondary" disabled={applyingLabel} onclick={handleAcceptLabelOrRollup}>
          {#if applyingLabel}<Loader2 class="h-3.5 w-3.5 animate-spin" />{/if}
          Use {overrideBanner.labelCalories} kcal
        </Button>
      </div>
    </div>
  {/if}

  <!-- Flat Ingredients List (Single clean hairline divider between rows — ZERO nested boxes!) -->
  {#if log.items.length === 0}
    <div class="py-6 text-center space-y-1.5 border-t border-border/50">
      <p class="text-xs font-semibold text-fg">No ingredient breakdown yet</p>
      <p class="text-[11px] text-muted">
        Add ingredients below, or tap Re-research to let Miso break this meal down automatically.
      </p>
    </div>
  {:else}
    <div class="divide-y divide-border/50 border-t border-border/50">
      {#each log.items as item (item.id)}
        <MealComponentRow
          logId={log.id}
          {item}
          variant="desktop"
          {isPediatric}
          {onUpdated}
          {onStaleLog}
          {onToast}
        />
      {/each}
    </div>
  {/if}

  <!-- Clean Flat Add Ingredient Row (Inline Catalog + AI Lookup — zero broken popovers!) -->
  <div class="border-t border-border/50 pt-3 space-y-2.5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs font-semibold text-muted flex items-center gap-1.5">
        <Plus class="h-3.5 w-3.5 text-primary" /> Add ingredient
      </span>
      <div class="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant={addCatalogOpen ? 'primary' : 'secondary'}
          disabled={addingItem}
          onclick={() => void toggleAddCatalog()}
        >
          {#if addCatalogOpen}
            <X class="h-3.5 w-3.5" /> Close
          {:else}
            <Search class="h-3.5 w-3.5" /> Search / Look Up
          {/if}
        </Button>
        <Button
          size="sm"
          variant={showQuickManual ? 'primary' : 'ghost'}
          onclick={() => {
            showQuickManual = !showQuickManual
            if (showQuickManual) addCatalogOpen = false
          }}
        >
          <Plus class="h-3.5 w-3.5" /> Quick Manual
        </Button>
      </div>
    </div>

    {#if addCatalogOpen}
      <div class="border-l-2 border-primary/65 pl-3 py-1 space-y-2">
        <form
          onsubmit={(e) => {
            e.preventDefault()
            void handleResearchAndAddProduct()
          }}
          class="flex items-center gap-2"
        >
          <div class="relative min-w-0 flex-1">
            <Search class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <input
              bind:this={addSearchInputEl}
              type="text"
              bind:value={addSearchQuery}
              disabled={addingItem || addResearching}
              oninput={(e) => scheduleAddCatalogSearch(e.currentTarget.value)}
              onkeydown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  addCatalogOpen = false
                }
              }}
              placeholder='Search catalog or type a brand to look up with AI…'
              class="h-8 w-full rounded-lg bg-surface-raised/95 pl-8 pr-7 text-xs text-fg placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/45"
            />
            {#if addSearchQuery}
              <button
                type="button"
                onclick={() => {
                  addSearchQuery = ''
                  void runAddCatalogSearch('')
                  addSearchInputEl?.focus()
                }}
                aria-label="Clear search"
                class="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 items-center justify-center rounded text-muted hover:text-fg cursor-pointer"
              >
                <X class="h-3 w-3" />
              </button>
            {/if}
          </div>
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={addingItem || addResearching || !addSearchQuery.trim()}
            class="h-8 shrink-0 px-3"
          >
            {#if addResearching}
              <Loader2 class="h-3.5 w-3.5 animate-spin" /> Looking up…
            {:else}
              <Sparkles class="h-3.5 w-3.5" /> Look Up
            {/if}
          </Button>
        </form>

        {#if addSearchLoading}
          <div class="flex items-center gap-1.5 text-[11px] text-muted py-1">
            <Loader2 class="h-3 w-3 animate-spin text-primary" /> Searching product catalog…
          </div>
        {:else if addSearchResults.length > 0}
          <div class="max-h-48 overflow-y-auto divide-y divide-border/40 rounded-lg bg-surface-raised/65">
            {#each addSearchResults as match, idx (`${match.product.id}-${idx}`)}
              {@const p = match.product}
              <button
                type="button"
                disabled={addingItem || addResearching}
                onclick={() => void handleAddProduct(p)}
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
                <Plus class="h-3.5 w-3.5 shrink-0 text-primary" />
              </button>
            {/each}
          </div>
        {:else if addSearchQuery.trim()}
          <p class="text-[11px] text-muted">
            Not in your catalog yet — press <strong class="text-fg">Enter</strong> or click <strong class="text-fg">Look Up</strong> to find and add it.
          </p>
        {/if}
      </div>
    {/if}

    {#if showQuickManual}
      <form onsubmit={handleAddManual} class="grid grid-cols-2 sm:grid-cols-6 gap-2 items-end pt-1">
        <label class="col-span-2 space-y-1">
          <span class="text-[10px] font-medium text-muted">Ingredient name</span>
          <input
            type="text"
            required
            bind:value={manualName}
            placeholder="e.g. Celery, pickles, light mayo"
            class="h-8 w-full rounded-lg bg-surface-raised px-2.5 text-xs text-fg focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        </label>
        <label class="space-y-1">
          <span class="text-[10px] font-medium text-muted">Qty</span>
          <input
            type="number"
            inputmode="decimal"
            step="any"
            min="0.01"
            bind:value={manualQty}
            class="h-8 w-full rounded-lg bg-surface-raised px-2 text-xs text-fg tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
        </label>
        <label class="space-y-1">
          <span class="text-[10px] font-medium text-muted">Unit</span>
          <input
            type="text"
            bind:value={manualUnit}
            placeholder="serving"
            class="h-8 w-full rounded-lg bg-surface-raised px-2 text-xs text-fg"
          />
        </label>
        <label class="space-y-1">
          <span class="text-[10px] font-medium text-muted">{isPediatric ? 'Protein (g)' : 'kcal (opt)'}</span>
          {#if isPediatric}
            <input
              type="number"
              step="any"
              min="0"
              bind:value={manualProtein}
              placeholder="0"
              class="h-8 w-full rounded-lg bg-surface-raised px-2 text-xs text-fg tabular-nums"
            />
          {:else}
            <input
              type="number"
              inputmode="decimal"
              step="any"
              min="0"
              bind:value={manualCalories}
              placeholder="auto"
              class="h-8 w-full rounded-lg bg-surface-raised px-2 text-xs text-fg tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            />
          {/if}
        </label>
        <Button type="submit" size="sm" variant="primary" disabled={addingItem || !manualName.trim()} class="h-8">
          {#if addingItem}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Plus class="h-3.5 w-3.5" />{/if}
          Add
        </Button>
      </form>
    {/if}
  </div>

  {#if errorMsg}
    <p class="text-xs text-danger break-words">{errorMsg}</p>
  {/if}

  <!-- Clean Footer Action Bar -->
  <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
    <div class="flex flex-wrap items-center gap-1.5">
      <Button
        size="sm"
        variant="ghost"
        disabled={reResearching || log.enrichmentStatus === 'researching'}
        onclick={handleReResearchMeal}
        title="Re-run meal breakdown from your original note"
      >
        {#if reResearching || log.enrichmentStatus === 'researching'}
          <Loader2 class="h-3.5 w-3.5 animate-spin" />
        {:else}
          <RefreshCw class="h-3.5 w-3.5 text-primary" />
        {/if}
        Re-research
      </Button>

      {#if canSaveToCookbook && onSaveToCookbook}
        <Button
          size="sm"
          variant="secondary"
          onclick={() => onSaveToCookbook?.(log)}
        >
          <BookMarked class="h-3.5 w-3.5 text-primary" />
          {log.recipeId ? 'Save Copy as Recipe' : 'Save as Recipe'}
        </Button>
      {/if}
    </div>

    <Button
      size="sm"
      variant="primary"
      disabled={confirming}
      onclick={handleConfirmMeal}
    >
      {#if confirming}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Confirming…
      {:else if log.enrichmentStatus === 'verified' && !liveTotals.needsBrandCount}
        <CheckCircle2 class="h-3.5 w-3.5" /> Confirmed
      {:else}
        <Sparkles class="h-3.5 w-3.5" /> Confirm Meal
      {/if}
    </Button>
  </div>
</div>
