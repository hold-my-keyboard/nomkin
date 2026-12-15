<script lang="ts">
  import { parseTypedIngredientLine } from '@meal-plan/domain'
  import { Badge, Button } from '@meal-plan/ui'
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
    Sparkles,
    UtensilsCrossed,
  } from '@lucide/svelte'
  import {
    acceptOfficialLabel,
    addLogItem,
    computeLiveMealTotals,
    confirmMealLog,
    fmtMacro1,
    formatEstimatedCost,
    getLogOverrideBanner,
    patchFoodLog,
    reResearchMealLog,
    type FoodLogWithItemsDTO,
    type HydratedProductPreviewDTO,
  } from '$lib/client/meal-breakdown-api'
  import {
    buildLoggedAtIso,
    extractTimeHHMM,
    legacyMealSlotForTime,
  } from '$lib/client/time-slots'
  import ComponentMatchPopover from './ComponentMatchPopover.svelte'
  import MealComponentRow from './MealComponentRow.svelte'

  interface Props {
    log: FoodLogWithItemsDTO
    isPediatric?: boolean
    canSaveToCookbook?: boolean
    pantryPercentByProductId?: Record<string, number>
    recipeHrefBase?: string
    onUpdated: (log: FoodLogWithItemsDTO) => void
    onSaveToCookbook?: (log: FoodLogWithItemsDTO) => void
    onClose?: () => void
    onToast?: (msg: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void
  }

  let {
    log,
    isPediatric = false,
    canSaveToCookbook = true,
    pantryPercentByProductId = {},
    recipeHrefBase = '/meals/recipes',
    onUpdated,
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

  // Add ingredient inline bar
  let addPopoverOpen = $state(false)
  let showQuickManual = $state(false)
  let manualName = $state('')
  let manualQty = $state('1')
  let manualUnit = $state('serving')
  let manualCalories = $state('')
  let manualProtein = $state('')
  let addingItem = $state(false)

  // Studio actions
  let confirming = $state(false)
  let reResearching = $state(false)
  let errorMsg = $state<string | null>(null)

  const liveTotals = $derived(computeLiveMealTotals(log, log.items))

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
      errorMsg = err instanceof Error ? err.message : 'Failed to update meal details'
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
      errorMsg = err instanceof Error ? err.message : 'Failed to apply official nutrition'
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
      onUpdated(res.log)
      onToast?.(`Added ${displayName}`, 'success')
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to add ingredient'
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
      errorMsg = err instanceof Error ? err.message : 'Failed to add manual ingredient'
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
      errorMsg = err instanceof Error ? err.message : 'Failed to confirm meal'
    } finally {
      confirming = false
    }
  }

  async function handleReResearchMeal() {
    if (reResearching) return
    reResearching = true
    errorMsg = null
    try {
      const res = await reResearchMealLog(log.id)
      if (res.log) onUpdated(res.log)
      onToast?.(res.note ?? 'AI is re-researching unresolved items in the background', 'info')
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not start re-research'
    } finally {
      reResearching = false
    }
  }
</script>

<div class="rounded-2xl border border-primary/35 bg-surface-raised/80 p-3.5 sm:p-4 space-y-3.5 shadow-sm">
  <!-- Studio Header: Editable Title + Slot + Status -->
  <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 pb-3">
    <div class="flex flex-wrap items-center gap-2 min-w-0 flex-1">
      <span class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sidebar-accent text-primary">
        <UtensilsCrossed class="h-4 w-4" />
      </span>

      <input
        type="text"
        aria-label="Meal title"
        bind:value={titleDraft}
        onkeydown={(e) => {
          if (e.key === 'Enter' && headerDirty) void saveHeaderChanges()
        }}
        class="h-8 min-w-[10rem] flex-1 rounded-lg border border-input bg-surface px-2.5 text-sm font-semibold text-fg focus:border-primary focus:outline-none"
      />

      <label
        class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-input bg-surface px-2 text-xs font-semibold text-fg cursor-pointer"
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
        <Button size="sm" variant="secondary" disabled={savingHeader} onclick={saveHeaderChanges}>
          {#if savingHeader}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Check class="h-3.5 w-3.5" />{/if}
          Save
        </Button>
      {/if}
    </div>

    <div class="flex items-center gap-1.5">
      {#if log.recipeId}
        <a
          href={`${recipeHrefBase}/${encodeURIComponent(log.recipeId)}`}
          class="inline-flex h-7 items-center gap-1 rounded-full border border-primary/40 bg-sidebar-accent px-2.5 text-[11px] font-semibold text-sidebar-accent-fg hover:brightness-110 transition"
        >
          <BookMarked class="h-3 w-3" /> Recipe <ExternalLink class="h-2.5 w-2.5" />
        </a>
      {/if}
      {#if onClose}
        <Button size="sm" variant="ghost" onclick={onClose}>Done</Button>
      {/if}
    </div>
  </div>

  {#if log.rawInputText && log.rawInputText !== log.title}
    <p class="text-[11px] text-muted leading-relaxed">
      <span class="font-semibold text-fg">Original capture:</span> “{log.rawInputText}”
    </p>
  {/if}

  <!-- User-Override Respect Banner -->
  {#if overrideBanner && !isPediatric}
    <div class="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-primary/40 bg-sidebar-accent/55 px-3 py-2.5 text-xs">
      <div class="flex items-start gap-2 min-w-0 flex-1">
        <Lock class="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
        <div class="min-w-0">
          <p class="font-semibold text-fg">
            Respecting your {overrideBanner.userCalories} kcal override
          </p>
          <p class="text-[11px] text-muted tabular-nums">
            {overrideBanner.sourceLabel} lists {overrideBanner.labelCalories} kcal ({overrideBanner.labelProteinG}g P · {overrideBanner.labelCarbsG}g C · {overrideBanner.labelFatG}g F).
          </p>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-1.5 shrink-0">
        <Button
          size="sm"
          variant="outline"
          disabled={applyingLabel}
          onclick={() => (keptOverride = true)}
        >
          Keep my {overrideBanner.userCalories} kcal
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={applyingLabel}
          onclick={handleAcceptLabelOrRollup}
        >
          {#if applyingLabel}<Loader2 class="h-3.5 w-3.5 animate-spin" />{/if}
          Use label {overrideBanner.labelCalories} kcal
        </Button>
      </div>
    </div>
  {/if}

  <!-- Component Rows List -->
  {#if log.items.length === 0}
    <div class="rounded-xl border border-dashed border-border bg-surface/60 px-4 py-5 text-center space-y-1.5">
      <p class="text-xs font-semibold text-fg">No ingredient breakdown rows yet</p>
      <p class="text-[11px] text-muted">
        Add real products from your Pantry or Catalog below, or click Re-research Meal to decompose automatically.
      </p>
    </div>
  {:else}
    <div class="space-y-2">
      {#each log.items as item (item.id)}
        <MealComponentRow
          logId={log.id}
          {item}
          variant="desktop"
          {isPediatric}
          {pantryPercentByProductId}
          {onUpdated}
          {onToast}
        />
      {/each}
    </div>
  {/if}

  <!-- + Add Ingredient Inline Bar -->
  <div class="rounded-xl border border-dashed border-border bg-surface/60 p-2.5 space-y-2.5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs font-semibold text-fg flex items-center gap-1.5">
        <Plus class="h-3.5 w-3.5 text-primary" /> Add ingredient to this meal
      </span>
      <div class="flex flex-wrap items-center gap-1.5">
        <ComponentMatchPopover
          bind:open={addPopoverOpen}
          initialQuery=""
          triggerLabel="Search Pantry / Catalog"
          align="end"
          disabled={addingItem}
          {isPediatric}
          onselect={handleAddProduct}
        />
        <Button
          size="sm"
          variant={showQuickManual ? 'primary' : 'outline'}
          onclick={() => (showQuickManual = !showQuickManual)}
        >
          <Plus class="h-3.5 w-3.5" /> Quick Manual
        </Button>
      </div>
    </div>

    {#if showQuickManual}
      <form onsubmit={handleAddManual} class="grid grid-cols-2 sm:grid-cols-6 gap-2 items-end pt-1">
        <label class="col-span-2 space-y-1">
          <span class="text-[10px] font-medium text-muted">Ingredient name</span>
          <input
            type="text"
            required
            bind:value={manualName}
            placeholder="e.g. Sliced pickles, 1 tbsp relish"
            class="h-8 w-full rounded-lg border border-input bg-surface px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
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
            class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
        </label>
        <label class="space-y-1">
          <span class="text-[10px] font-medium text-muted">Unit</span>
          <input
            type="text"
            bind:value={manualUnit}
            placeholder="serving"
            class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg"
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
              class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg tabular-nums"
            />
          {:else}
            <input
              type="number"
              inputmode="decimal"
              step="any"
              min="0"
              bind:value={manualCalories}
              placeholder="auto"
              class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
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

  <!-- Live $derived Total Bar -->
  <div class="rounded-xl border border-primary/30 bg-surface px-3.5 py-3 flex flex-wrap items-center justify-between gap-3">
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs tabular-nums">
      {#if !isPediatric}
        <div>
          <span class="block text-[10px] uppercase tracking-wider text-muted">Meal Total</span>
          <span class="text-base font-bold text-fg">{liveTotals.calories} kcal</span>
        </div>
      {/if}
      <div>
        <span class="block text-[10px] uppercase tracking-wider text-muted">Macros</span>
        <span class="font-semibold">
          <span class="text-macro-protein">{fmtMacro1(liveTotals.proteinG)}g P</span>
          <span class="text-muted mx-1">·</span>
          <span class="text-macro-carbs">{fmtMacro1(liveTotals.carbsG)}g C</span>
          <span class="text-muted mx-1">·</span>
          <span class="text-macro-fat">{fmtMacro1(liveTotals.fatG)}g F</span>
          <span class="text-muted mx-1">·</span>
          <span class="text-macro-fiber">{fmtMacro1(liveTotals.fiberG)}g Fib</span>
        </span>
      </div>

      {#if liveTotals.grams !== null && liveTotals.grams > 0}
        <div>
          <span class="block text-[10px] uppercase tracking-wider text-muted">Weight</span>
          <span class="font-semibold text-fg flex items-center gap-1">
            <Scale class="h-3 w-3 text-muted" /> {Math.round(liveTotals.grams)}g
          </span>
        </div>
      {/if}

      <div>
        <span class="block text-[10px] uppercase tracking-wider text-muted">Est. Cost</span>
        <span class="font-semibold text-fg">
          {formatEstimatedCost(liveTotals.estimatedCostCents, liveTotals.costIsPartial)}
        </span>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      <Badge tone={liveTotals.verifiedProductCount === liveTotals.totalItemCount && liveTotals.totalItemCount > 0 ? 'success' : 'neutral'}>
        <CheckCircle2 class="h-3 w-3" />
        {liveTotals.verifiedProductCount}/{liveTotals.totalItemCount} verified products
      </Badge>
      {#if liveTotals.needsBrandCount > 0}
        <Badge tone="warning">
          <AlertTriangle class="h-3 w-3" />
          {liveTotals.needsBrandCount} need brand
        </Badge>
      {/if}
    </div>
  </div>

  {#if errorMsg}
    <p class="text-xs text-danger break-words">{errorMsg}</p>
  {/if}

  <!-- Action Bar: Re-research Meal | Save to Cookbook | Confirm Meal -->
  <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
    <div class="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="secondary"
        disabled={reResearching || log.enrichmentStatus === 'researching'}
        onclick={handleReResearchMeal}
      >
        {#if reResearching || log.enrichmentStatus === 'researching'}
          <Loader2 class="h-3.5 w-3.5 animate-spin" />
        {:else}
          <RefreshCw class="h-3.5 w-3.5 text-primary" />
        {/if}
        Re-research Meal
      </Button>

      {#if canSaveToCookbook && onSaveToCookbook}
        <Button
          size="sm"
          variant="outline"
          onclick={() => onSaveToCookbook?.(log)}
        >
          <BookMarked class="h-3.5 w-3.5 text-primary" />
          {log.recipeId ? 'Save New Copy to Cookbook' : 'Save to Cookbook'}
        </Button>
      {/if}
    </div>

    <!-- Never blocks confirmation even if 1 item is still estimated or needs brand -->
    <Button
      size="sm"
      variant="primary"
      disabled={confirming}
      onclick={handleConfirmMeal}
    >
      {#if confirming}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Confirming…
      {:else if log.enrichmentStatus === 'verified' && !liveTotals.needsBrandCount}
        <CheckCircle2 class="h-3.5 w-3.5" /> Re-confirm Meal
      {:else}
        <Sparkles class="h-3.5 w-3.5" /> Confirm Meal
      {/if}
    </Button>
  </div>
</div>
