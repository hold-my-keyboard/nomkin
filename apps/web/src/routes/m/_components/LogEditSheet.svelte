<script lang="ts">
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
    Sparkles,
    Trash2,
    UtensilsCrossed,
  } from '@lucide/svelte'
  import { Badge, Button, Sheet, Switch } from '@meal-plan/ui'
  import {
    computePerServingFromTotals,
    formatServings,
    normalizeServings,
    parseNum,
    rescaleMacrosForServings,
    type ServingMacros,
  } from '$lib/client/log-math'
  import {
    acceptOfficialLabel,
    buildDirtyLogPatch,
    computeLiveMealTotals,
    confirmMealLog,
    fmtMacro1,
    formatEstimatedCost,
    getLogOverrideBanner,
    isMealLikeLog,
    patchFoodLog,
    reResearchMealLog,
    type FoodLogWithItemsDTO,
    type HydratedFoodLogItemDTO,
  } from '$lib/client/meal-breakdown-api'
  import MealComponentRow from '$lib/components/log/MealComponentRow.svelte'
  import SaveMealToCookbookModal from '$lib/components/log/SaveMealToCookbookModal.svelte'
  import ComponentPickerSheet from './ComponentPickerSheet.svelte'
  import ServingsPicker from './ServingsPicker.svelte'
  import { deleteFoodLog } from '../_lib/api'
  import {
    QUICK_TIME_PRESETS,
    buildLoggedAtIso,
    extractTimeHHMM,
    formatClockReadable,
    legacyMealSlotForTime,
  } from '$lib/client/time-slots'
  import { useMobileShell } from '../_lib/context.svelte'
  import type { FoodLogItem, MealSlot } from '../_lib/types'

  interface Props {
    item: FoodLogItem | null
    pantryPercentByProductId?: Record<string, number>
    onclose: () => void
    onupdated: (log: FoodLogItem) => void
    ondeleted: (id: string, offlineLocalId?: string) => void
    onPromoteRequested?: (recipeId: string, recipeTitle?: string) => void
  }

  let {
    item,
    pantryPercentByProductId = {},
    onclose,
    onupdated,
    ondeleted,
    onPromoteRequested,
  }: Props = $props()

  const shell = useMobileShell()

  // Strictly keyed on item?.id so 3.5s background polling NEVER clobbers user typing!
  let initializedItemId = $state<string | null>(null)
  let activeTab = $state<'ingredients' | 'details'>('ingredients')

  let title = $state('')
  let mealSlot = $state<MealSlot>('snack')
  let timeHHMM = $state('12:30')
  let initialTimeHHMM = $state('12:30')
  let servings = $state(1)
  let grams = $state<string | number | null>('')
  let calories = $state<number | null>(0)
  let proteinG = $state<number | null>(0)
  let carbsG = $state<number | null>(0)
  let fatG = $state<number | null>(0)
  let fiberG = $state<number | null>(0)
  let addedSugarG = $state(0)
  let sodiumMg = $state(0)

  let saving = $state(false)
  let solidifying = $state(false)
  let deleting = $state(false)
  let confirmingMeal = $state(false)
  let acceptingLabel = $state(false)
  let keptOverride = $state(false)
  const busy = $derived(saving || solidifying || deleting || confirmingMeal || acceptingLabel)
  let errorMsg = $state<string | null>(null)
  let savedRecipeBanner = $state<{ id: string; title: string } | null>(null)
  let actionSeq = 0

  // Sub-sheets / Modals
  let pickerOpen = $state(false)
  let pickerMode = $state<'swap' | 'add'>('add')
  let pickerTargetItem = $state<HydratedFoodLogItemDTO | null>(null)
  let saveToCookbookOpen = $state(false)

  // Auto-scale: when servings change, rescale macro inputs from the ORIGINAL entry (not cumulatively).
  let autoScale = $state(true)
  let originalServings = $state(1)
  let originalTotals: ServingMacros | null = null
  let originalSnapshot: FoodLogItem | null = null

  function parseOptionalNonNegNum(raw: string | number | null | undefined): number | null {
    if (raw === null || raw === undefined) return null
    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw >= 0 ? raw : null
    }
    const trimmed = String(raw).trim()
    if (!trimmed) return null
    const n = Number(trimmed)
    return Number.isFinite(n) && n >= 0 ? n : null
  }

  function toFiniteNum(raw: string | number | null | undefined, fallback = 0): number {
    return parseOptionalNonNegNum(raw) ?? fallback
  }

  function round1(n: number): number {
    return Math.round(n * 10) / 10
  }

  const isMeal = $derived(Boolean(item && !item._offlineLocalId && isMealLikeLog(item)))
  const itemRows = $derived<HydratedFoodLogItemDTO[]>(item?.items ?? [])
  const liveMealTotals = $derived(item && isMeal ? computeLiveMealTotals(item, itemRows) : null)
  const overrideBanner = $derived(item && !keptOverride ? getLogOverrideBanner(item) : null)
  const canSaveCookbook = $derived(!shell.isPediatric && shell.isHouseholdAdmin)
  const hydratedLogForModal = $derived<FoodLogWithItemsDTO | null>(
    item && !item._offlineLocalId
      ? ({
          ...item,
          householdId: item.householdId ?? shell.household?.id ?? '',
          entryKind: item.entryKind ?? (itemRows.length > 0 ? 'meal' : item.productId ? 'product' : 'quick_manual'),
          productId: item.productId ?? null,
          recipeId: item.recipeId ?? null,
          rawInputText: item.rawInputText ?? null,
          photoUrl: item.photoUrl ?? null,
          enrichmentNotes: item.enrichmentNotes ?? null,
          grams: item.grams ?? null,
          items: itemRows,
          productStatus: item.productStatus ?? null,
          productImageUrl: item.productImageUrl ?? null,
          userLocksJson: item.userLocksJson ?? {},
          computedMacrosJson: item.computedMacrosJson ?? null,
          officialLabelMacrosJson: item.officialLabelMacrosJson ?? null,
          hasAmbiguousItems: Boolean(item.hasAmbiguousItems),
          loggedAt: item.loggedAt ?? new Date().toISOString(),
        } as FoodLogWithItemsDTO)
      : null,
  )

  $effect(() => {
    const nextId = item?.id ?? null
    if (nextId === initializedItemId) return
    initializedItemId = nextId
    actionSeq++
    saving = false
    solidifying = false
    deleting = false
    confirmingMeal = false
    acceptingLabel = false
    keptOverride = false
    errorMsg = null
    savedRecipeBanner = null
    pickerOpen = false
    saveToCookbookOpen = false

    if (!item) return

    activeTab = isMealLikeLog(item) ? 'ingredients' : 'details'
    title = item.title
    mealSlot = item.mealSlot
    const parsedTime = extractTimeHHMM(item.loggedAt, '12:30')
    timeHHMM = parsedTime
    initialTimeHHMM = parsedTime
    servings = normalizeServings(item.servings)
    grams = item.grams != null ? String(round1(item.grams)) : ''
    calories = Math.round(item.calories)
    proteinG = round1(item.proteinG)
    carbsG = round1(item.carbsG)
    fatG = round1(item.fatG)
    fiberG = round1(item.fiberG)
    addedSugarG = round1(item.addedSugarG)
    sodiumMg = Math.round(item.sodiumMg)
    autoScale = true

    originalServings = normalizeServings(item.servings)
    originalSnapshot = { ...item }
    originalTotals = {
      calories: item.calories,
      proteinG: item.proteinG,
      carbsG: item.carbsG,
      fatG: item.fatG,
      fiberG: item.fiberG,
      addedSugarG: item.addedSugarG,
      sodiumMg: item.sodiumMg,
      grams: item.grams ?? null,
    }
  })

  function handleServingsChange(next: number) {
    if (!autoScale || !originalTotals) return
    const scaled = rescaleMacrosForServings(originalTotals, originalServings, next)
    calories = scaled.calories
    proteinG = scaled.proteinG
    carbsG = scaled.carbsG
    fatG = scaled.fatG
    fiberG = scaled.fiberG
    addedSugarG = scaled.addedSugarG
    sodiumMg = scaled.sodiumMg
    if (scaled.grams !== null) grams = String(scaled.grams)
  }

  const currentTotals = $derived<ServingMacros>({
    calories: Math.round(parseNum(calories) ?? 0),
    proteinG: round1(parseNum(proteinG) ?? 0),
    carbsG: round1(parseNum(carbsG) ?? 0),
    fatG: round1(parseNum(fatG) ?? 0),
    fiberG: round1(parseNum(fiberG) ?? 0),
    addedSugarG: round1(parseNum(addedSugarG) ?? 0),
    sodiumMg: Math.round(parseNum(sodiumMg) ?? 0),
    grams: parseNum(grams),
  })
  const safeServings = $derived(normalizeServings(servings))
  const perServingView = $derived(computePerServingFromTotals(currentTotals, safeServings))

  function handleClose() {
    actionSeq++
    pickerOpen = false
    saveToCookbookOpen = false
    onclose()
  }

  function handleComponentLogUpdated(updated: FoodLogWithItemsDTO) {
    onupdated(updated)
  }

  function openAddPicker() {
    pickerMode = 'add'
    pickerTargetItem = null
    pickerOpen = true
  }

  function openSwapPicker(target: HydratedFoodLogItemDTO) {
    pickerMode = 'swap'
    pickerTargetItem = target
    pickerOpen = true
  }

  async function saveDirtyFields(markVerified = false) {
    if (!item || item._offlineLocalId || busy) return
    const mySeq = ++actionSeq
    const targetId = item.id
    saving = true
    errorMsg = null
    try {
      const base = originalSnapshot ?? item
      const timeChanged = timeHHMM !== initialTimeHHMM
      const nextLoggedAt = timeChanged ? buildLoggedAtIso(base.logDate, timeHHMM) : undefined
      const nextSlot = timeChanged ? legacyMealSlotForTime(timeHHMM) : mealSlot
      const patch = isMeal
        ? {
            ...(title.trim() && title.trim() !== base.title ? { title: title.trim() } : {}),
            ...(nextLoggedAt ? { loggedAt: nextLoggedAt, mealSlot: nextSlot } : {}),
            ...(markVerified ? { enrichmentStatus: 'verified' as const } : {}),
          }
        : {
            ...buildDirtyLogPatch(
              base,
              {
                title: title.trim() || base.title,
                mealSlot: nextSlot,
                servings: normalizeServings(servings),
                grams: parseOptionalNonNegNum(grams),
                calories: Math.min(20000, toFiniteNum(calories, 0)),
                proteinG: Math.min(2000, toFiniteNum(proteinG, 0)),
                carbsG: Math.min(2000, toFiniteNum(carbsG, 0)),
                fatG: Math.min(2000, toFiniteNum(fatG, 0)),
                fiberG: Math.min(500, toFiniteNum(fiberG, 0)),
                addedSugarG: Math.min(1000, toFiniteNum(addedSugarG, 0)),
                sodiumMg: Math.min(50000, toFiniteNum(sodiumMg, 0)),
              },
              {
                autoScale,
                ...(markVerified ? { enrichmentStatus: 'verified' } : {}),
              },
            ),
            ...(nextLoggedAt ? { loggedAt: nextLoggedAt } : {}),
          }

      if (Object.keys(patch).length === 0) {
        saving = false
        handleClose()
        return
      }

      const res = await patchFoodLog(targetId, patch)
      if (!item || item.id !== targetId || mySeq !== actionSeq) return
      saving = false
      onupdated(res.log)
      originalSnapshot = { ...res.log }
      handleClose()
    } catch (err) {
      if (!item || item.id !== targetId || mySeq !== actionSeq) return
      errorMsg = err instanceof Error ? err.message : 'Could not save changes.'
    } finally {
      if (item && item.id === targetId && mySeq === actionSeq) {
        saving = false
      }
    }
  }

  async function handleConfirmMeal() {
    if (!item || item._offlineLocalId || busy) return
    const mySeq = ++actionSeq
    const targetId = item.id
    confirmingMeal = true
    errorMsg = null
    try {
      const base = originalSnapshot ?? item
      const headerPatch: { title?: string; loggedAt?: string; mealSlot?: MealSlot } = {}
      if (title.trim() && title.trim() !== base.title) headerPatch.title = title.trim()
      if (timeHHMM !== initialTimeHHMM) {
        headerPatch.loggedAt = buildLoggedAtIso(base.logDate, timeHHMM)
        headerPatch.mealSlot = legacyMealSlotForTime(timeHHMM)
      }
      if (Object.keys(headerPatch).length > 0) {
        await patchFoodLog(targetId, headerPatch)
      }
      const res = await confirmMealLog(targetId)
      if (!item || item.id !== targetId || mySeq !== actionSeq) return
      onupdated(res.log)
      handleClose()
    } catch (err) {
      if (!item || item.id !== targetId || mySeq !== actionSeq) return
      errorMsg = err instanceof Error ? err.message : 'Could not confirm meal.'
    } finally {
      if (item && item.id === targetId && mySeq === actionSeq) {
        confirmingMeal = false
      }
    }
  }

  async function handleAcceptOfficialLabel() {
    if (!item || item._offlineLocalId || !overrideBanner || busy) return
    const mySeq = ++actionSeq
    const targetId = item.id
    acceptingLabel = true
    errorMsg = null
    try {
      const res = overrideBanner.canAcceptOfficialLabel
        ? await acceptOfficialLabel(targetId)
        : await patchFoodLog(targetId, { clearLocks: true })
      if (!item || item.id !== targetId || mySeq !== actionSeq) return
      onupdated(res.log)
      originalSnapshot = { ...res.log }
      calories = Math.round(res.log.calories)
      proteinG = round1(res.log.proteinG)
      carbsG = round1(res.log.carbsG)
      fatG = round1(res.log.fatG)
      fiberG = round1(res.log.fiberG)
    } catch (err) {
      if (!item || item.id !== targetId || mySeq !== actionSeq) return
      errorMsg = err instanceof Error ? err.message : 'Could not apply official label.'
    } finally {
      if (item && item.id === targetId && mySeq === actionSeq) {
        acceptingLabel = false
      }
    }
  }

  async function handleReResearch(forceReset = false) {
    if (!item || item._offlineLocalId || busy) return
    const mySeq = ++actionSeq
    const targetId = item.id
    solidifying = true
    errorMsg = null
    try {
      const res = await reResearchMealLog(targetId, { forceReset })
      if (!item || item.id !== targetId || mySeq !== actionSeq) return
      solidifying = false
      onupdated(
        res.log ?? {
          ...item,
          enrichmentStatus: 'queued',
        },
      )
      handleClose()
    } catch (err) {
      if (!item || item.id !== targetId || mySeq !== actionSeq) return
      errorMsg = err instanceof Error ? err.message : 'Could not start nutrition refresh.'
    } finally {
      if (item && item.id === targetId && mySeq === actionSeq) {
        solidifying = false
      }
    }
  }

  async function handleDelete() {
    if (!item || busy) return
    if (item._offlineLocalId) {
      actionSeq++
      ondeleted(item.id, item._offlineLocalId)
      handleClose()
      return
    }
    const mySeq = ++actionSeq
    const targetId = item.id
    deleting = true
    errorMsg = null
    try {
      const res = await deleteFoodLog(targetId)
      if (!item || item.id !== targetId || mySeq !== actionSeq) return
      deleting = false
      if (res.ok) {
        ondeleted(targetId)
        handleClose()
      } else {
        errorMsg = res.error ?? 'Failed to delete log entry.'
      }
    } catch (err) {
      if (!item || item.id !== targetId || mySeq !== actionSeq) return
      errorMsg = err instanceof Error ? err.message : 'Failed to delete log entry.'
    } finally {
      if (item && item.id === targetId && mySeq === actionSeq) {
        deleting = false
      }
    }
  }
</script>

<Sheet
  open={Boolean(item)}
  title={item?.title ?? 'Edit Meal'}
  description={item ? `${item.logDate} · ${formatClockReadable(timeHHMM)}` : undefined}
  onclose={handleClose}
  class="h-dvh max-h-dvh rounded-none sm:h-auto sm:max-h-[90dvh] sm:rounded-t-2xl"
  bodyClass="space-y-4"
>
  {#snippet headerExtra()}
    {#if item}
      {#if isMeal}
        <Badge tone="primary"><UtensilsCrossed class="h-3 w-3" /> Meal · {itemRows.length}</Badge>
      {/if}
      {#if item._offlineLocalId}
        <Badge tone="warning">Offline Queue</Badge>
      {:else if item.enrichmentStatus === 'verified'}
        <Badge tone="success">Verified</Badge>
      {:else if item.enrichmentStatus === 'researching'}
        <Badge tone="primary">Looking up...</Badge>
      {:else if item.enrichmentStatus === 'needs_confirm'}
        <Badge tone="warning">Confirm?</Badge>
      {:else if item.enrichmentStatus === 'queued'}
        <Badge tone="warning">Pending</Badge>
      {:else}
        <Badge tone="neutral">Estimated</Badge>
      {/if}
    {/if}
  {/snippet}

  {#if item}
    {#if item._offlineLocalId}
      <div class="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-fg space-y-1.5 break-words">
        <p class="font-semibold">Waiting to sync when online</p>
        <p class="text-muted">Original note: "{item.rawInputText ?? item.title}"</p>
      </div>
    {:else}
      <!-- Saved Recipe Link Banner -->
      {#if savedRecipeBanner || item.recipeId}
        {@const recId = savedRecipeBanner?.id ?? item.recipeId!}
        {@const recTitle = savedRecipeBanner?.title ?? item.title}
        <div class="flex items-center justify-between gap-2 rounded-xl border border-success/35 bg-success/10 px-3 py-2 text-xs">
          <span class="font-semibold text-success flex items-center gap-1.5 truncate">
            <BookMarked class="h-3.5 w-3.5 shrink-0" />
            <span class="truncate">{savedRecipeBanner ? `Saved “${recTitle}”` : 'Linked Cookbook Recipe'}</span>
          </span>
          <a
            href={`/m/recipes/${encodeURIComponent(recId)}`}
            onclick={handleClose}
            class="inline-flex shrink-0 items-center gap-1 font-semibold text-primary hover:underline"
          >
            Open <ExternalLink class="h-3 w-3" />
          </a>
        </div>
      {/if}

      <!-- Legacy Quarantined Banner -->
      {#if item.productStatus === 'quarantined'}
        <div class="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs space-y-2">
          <p class="text-fg">
            <strong>Legacy combined entry</strong> — logged before automatic ingredient breakdown.
          </p>
          <Button size="sm" variant="secondary" disabled={busy} onclick={() => handleReResearch(true)}>
            <Sparkles class="h-3.5 w-3.5 text-primary" /> Decompose / Re-research
          </Button>
        </div>
      {/if}

      <!-- User-Override Respect Banner -->
      {#if overrideBanner && !shell.isPediatric}
        <div class="rounded-xl border border-primary/40 bg-sidebar-accent/55 p-3 text-xs space-y-2">
          <div class="flex items-start gap-2">
            <Lock class="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
            <div class="min-w-0 flex-1">
              <p class="font-semibold text-fg">Keeping your {overrideBanner.userCalories} kcal override</p>
              <p class="text-[11px] text-muted tabular-nums">
                {overrideBanner.sourceLabel} lists {overrideBanner.labelCalories} kcal ({overrideBanner.labelProteinG}g P · {overrideBanner.labelCarbsG}g C · {overrideBanner.labelFatG}g F).
              </p>
            </div>
          </div>
          <div class="grid grid-cols-2 gap-1.5">
            <Button size="sm" variant="outline" disabled={busy} onclick={() => (keptOverride = true)}>
              Keep {overrideBanner.userCalories} kcal
            </Button>
            <Button size="sm" variant="primary" disabled={busy} onclick={handleAcceptOfficialLabel}>
              {#if acceptingLabel}<Loader2 class="h-3.5 w-3.5 animate-spin" />{/if}
              Use {overrideBanner.labelCalories} kcal
            </Button>
          </div>
        </div>
      {/if}

      <!-- 2-Segment Top Pill Switcher for Composed Meals -->
      {#if isMeal}
        <div class="grid grid-cols-2 gap-1 rounded-xl border border-border bg-surface-raised p-1" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'ingredients'}
            onclick={() => (activeTab = 'ingredients')}
            class={`min-h-10 rounded-lg px-2 text-xs font-semibold transition cursor-pointer ${
              activeTab === 'ingredients'
                ? 'bg-primary text-primary-fg shadow-xs'
                : 'text-muted hover:text-fg'
            }`}
          >
            Ingredients ({itemRows.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'details'}
            onclick={() => (activeTab = 'details')}
            class={`min-h-10 rounded-lg px-2 text-xs font-semibold transition cursor-pointer ${
              activeTab === 'details'
                ? 'bg-primary text-primary-fg shadow-xs'
                : 'text-muted hover:text-fg'
            }`}
          >
            Details & Slot
          </button>
        </div>
      {/if}

      {#if isMeal && activeTab === 'ingredients'}
        <!-- Mobile Meal Breakdown Studio -->
        {#if item.rawInputText && item.rawInputText !== item.title}
          <div class="rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs break-words">
            <span class="font-semibold text-muted">Capture:</span>
            <span class="text-fg"> “{item.rawInputText}”</span>
          </div>
        {/if}

        <div class="space-y-2.5">
          {#if itemRows.length === 0}
            <div class="rounded-xl border border-dashed border-border bg-surface-raised/60 p-4 text-center text-xs text-muted">
              No ingredient rows yet — tap <strong>Add Ingredient</strong> below.
            </div>
          {:else}
            {#each itemRows as row (row.id)}
              <MealComponentRow
                logId={item.id}
                item={row}
                variant="mobile"
                isPediatric={shell.isPediatric}
                {pantryPercentByProductId}
                onUpdated={handleComponentLogUpdated}
                onOpenPicker={openSwapPicker}
              />
            {/each}
          {/if}

          <Button variant="secondary" class="w-full h-11" onclick={openAddPicker}>
            <Plus class="h-4 w-4 text-primary" /> Add Ingredient
          </Button>
        </div>

        <!-- Sticky Live Macro Bar -->
        {#if liveMealTotals}
          <div class="sticky bottom-0 z-10 rounded-xl border border-primary/40 bg-surface/95 backdrop-blur-sm p-3 shadow-md space-y-1.5 tabular-nums">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                {#if !shell.isPediatric}
                  <span class="text-base font-bold text-fg">{liveMealTotals.calories} kcal</span>
                {:else}
                  <span class="text-xs font-bold text-success">Growth Fuel</span>
                {/if}
                {#if liveMealTotals.grams && liveMealTotals.grams > 0}
                  <span class="text-[11px] text-muted">{Math.round(liveMealTotals.grams)}g</span>
                {/if}
                {#if liveMealTotals.estimatedCostCents !== null}
                  <span class="text-[11px] font-semibold text-primary">
                    {formatEstimatedCost(liveMealTotals.estimatedCostCents, liveMealTotals.costIsPartial)}
                  </span>
                {/if}
              </div>

              {#if liveMealTotals.needsBrandCount > 0}
                <Badge tone="warning" class="text-[10px]">
                  <AlertTriangle class="h-2.5 w-2.5" /> {liveMealTotals.needsBrandCount} need brand
                </Badge>
              {:else}
                <Badge tone="success" class="text-[10px]">
                  <CheckCircle2 class="h-2.5 w-2.5" /> {liveMealTotals.verifiedProductCount}/{liveMealTotals.totalItemCount} verified
                </Badge>
              {/if}
            </div>
            <p class="text-xs text-muted">
              <strong class="text-macro-protein">{fmtMacro1(liveMealTotals.proteinG)}g P</strong> ·
              <span class="text-macro-carbs">{fmtMacro1(liveMealTotals.carbsG)}g C</span> ·
              <span class="text-macro-fat">{fmtMacro1(liveMealTotals.fatG)}g F</span> ·
              <span class="text-macro-fiber">{fmtMacro1(liveMealTotals.fiberG)}g Fib</span>
            </p>
          </div>
        {/if}
      {:else}
        <!-- Details & Slot (or full Standalone Product/Manual Editor) -->
        {#if item.rawInputText && item.rawInputText !== item.title}
          <div class="rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs break-words">
            <span class="font-semibold text-muted">Original capture:</span>
            <span class="text-fg"> "{item.rawInputText}"</span>
          </div>
        {/if}

        {#if item.enrichmentNotes}
          <div class="rounded-xl border border-primary/30 bg-sidebar-accent/60 px-3 py-2 text-xs text-fg">
            <span class="font-semibold flex items-center gap-1 mb-0.5">
              <Sparkles class="h-3.5 w-3.5 text-primary" /> Nutrition Notes
            </span>
            <p class="text-muted leading-relaxed break-words">{item.enrichmentNotes}</p>
          </div>
        {/if}

        <!-- Time Eaten -->
        <div class="space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-semibold text-fg">Time Eaten</span>
            <label class="inline-flex items-center gap-1.5 rounded-xl border border-primary/45 bg-sidebar-accent px-2.5 py-1.5 text-xs font-bold text-sidebar-accent-fg cursor-pointer">
              <Clock class="h-3.5 w-3.5 text-primary" />
              <input
                type="time"
                aria-label="Time eaten"
                bind:value={timeHHMM}
                class="bg-transparent font-mono text-xs font-bold text-sidebar-accent-fg focus:outline-none cursor-pointer"
              />
            </label>
          </div>
          <div class="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {#each QUICK_TIME_PRESETS as preset (preset.time)}
              <button
                type="button"
                onclick={() => (timeHHMM = preset.time)}
                class={`min-h-9 shrink-0 rounded-full px-3 text-xs font-semibold border transition cursor-pointer ${
                  timeHHMM === preset.time
                    ? 'bg-primary text-primary-fg border-primary'
                    : 'bg-surface-raised text-muted border-border hover:text-fg'
                }`}
              >
                {preset.label}
              </button>
            {/each}
          </div>
        </div>

        <!-- Title -->
        <div class="space-y-1">
          <label for="m-edit-title" class="text-xs font-semibold text-fg">Name</label>
          <input
            id="m-edit-title"
            type="text"
            bind:value={title}
            class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
          />
        </div>

        {#if !isMeal}
          <!-- Servings + auto-scale (Standalone Product / Manual only) -->
          <ServingsPicker
            bind:servings
            id="m-edit-servings"
            label="Servings"
            hint={autoScale ? 'Macros below rescale from the original entry.' : 'Macros below stay as typed.'}
            onchange={handleServingsChange}
          />
          <div class="rounded-xl border border-border bg-surface-raised p-3">
            <Switch
              bind:checked={autoScale}
              label="Auto-scale macros when servings change"
              description={`Original: ${formatServings(originalServings)}${!shell.isPediatric ? ` · ${Math.round(item.calories)} kcal total` : ''}`}
              class="w-full"
            />
          </div>

          <!-- Calories & Grams -->
          <div class="grid grid-cols-2 gap-2">
            {#if !shell.isPediatric}
              <div class="space-y-1 min-w-0">
                <label for="m-edit-cal" class="block truncate text-[11px] font-semibold text-fg">Total calories (kcal)</label>
                <input
                  id="m-edit-cal"
                  type="number"
                  inputmode="decimal"
                  min="0"
                  bind:value={calories}
                  class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm font-semibold text-fg tabular-nums focus:border-primary focus:outline-none"
                />
              </div>
            {/if}
            <div class={`space-y-1 min-w-0 ${shell.isPediatric ? 'col-span-2' : ''}`}>
              <label for="m-edit-grams" class="block truncate text-[11px] font-semibold text-fg">Total weight (g)</label>
              <input
                id="m-edit-grams"
                type="number"
                inputmode="decimal"
                min="0"
                bind:value={grams}
                placeholder="—"
                class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
              />
            </div>
          </div>

          <!-- Macros Grid -->
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div class="space-y-1 min-w-0">
              <label for="m-edit-p" class="block truncate text-[11px] font-semibold text-macro-protein">Protein g (total)</label>
              <input
                id="m-edit-p"
                type="number"
                inputmode="decimal"
                min="0"
                step="any"
                bind:value={proteinG}
                class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
              />
            </div>
            <div class="space-y-1 min-w-0">
              <label for="m-edit-c" class="block truncate text-[11px] font-semibold text-macro-carbs">Carbs g (total)</label>
              <input
                id="m-edit-c"
                type="number"
                inputmode="decimal"
                min="0"
                step="any"
                bind:value={carbsG}
                class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
              />
            </div>
            <div class="space-y-1 min-w-0">
              <label for="m-edit-f" class="block truncate text-[11px] font-semibold text-macro-fat">Fat g (total)</label>
              <input
                id="m-edit-f"
                type="number"
                inputmode="decimal"
                min="0"
                step="any"
                bind:value={fatG}
                class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
              />
            </div>
            <div class="space-y-1 min-w-0">
              <label for="m-edit-fib" class="block truncate text-[11px] font-semibold text-macro-fiber">Fiber g (total)</label>
              <input
                id="m-edit-fib"
                type="number"
                inputmode="decimal"
                min="0"
                step="any"
                bind:value={fiberG}
                class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
              />
            </div>
          </div>

          <!-- Per-serving vs total breakdown -->
          <div class="grid grid-cols-2 gap-2 text-xs" aria-live="polite">
            <div class="rounded-xl border border-border bg-surface-raised p-2.5 min-w-0 space-y-0.5">
              <p class="text-[10px] font-semibold uppercase tracking-wide text-muted">Per serving</p>
              {#if !shell.isPediatric}
                <p class="text-sm font-bold text-fg tabular-nums">{perServingView.calories} kcal</p>
              {/if}
              <p class="text-[11px] text-muted tabular-nums break-words">
                {perServingView.proteinG}g P · {perServingView.carbsG}g C · {perServingView.fatG}g F{#if perServingView.grams !== null && perServingView.grams > 0}{' '}· {perServingView.grams}g{/if}
              </p>
            </div>
            <div class="rounded-xl border border-primary/40 bg-primary/10 p-2.5 min-w-0 space-y-0.5">
              <p class="text-[10px] font-semibold uppercase tracking-wide text-muted">
                Total · {formatServings(safeServings)}
              </p>
              {#if !shell.isPediatric}
                <p class="text-sm font-bold text-fg tabular-nums">{currentTotals.calories} kcal</p>
              {/if}
              <p class="text-[11px] text-muted tabular-nums break-words">
                {currentTotals.proteinG}g P · {currentTotals.carbsG}g C · {currentTotals.fatG}g F{#if currentTotals.grams !== null && currentTotals.grams > 0}{' '}· {currentTotals.grams}g{/if}
              </p>
            </div>
          </div>
        {:else}
          <p class="rounded-xl border border-border bg-surface-raised/70 p-3 text-xs text-muted leading-relaxed">
            Totals for composed meals roll up automatically from the <strong>Ingredients</strong> tab so every component stays accurate.
          </p>
        {/if}
      {/if}

      {#if errorMsg}
        <p class="text-xs text-danger break-words">{errorMsg}</p>
      {/if}
    {/if}
  {/if}

  {#snippet footer()}
    {#if item}
      <div class="w-full space-y-2">
        {#if item._offlineLocalId}
          <Button variant="danger" class="w-full h-11" disabled={busy} onclick={handleDelete}>
            <Trash2 class="h-4 w-4" /> Remove from Offline Queue
          </Button>
        {:else if isMeal && activeTab === 'ingredients'}
          <Button variant="primary" class="w-full h-12 text-sm" disabled={busy} onclick={handleConfirmMeal}>
            {#if confirmingMeal}
              <Loader2 class="h-4 w-4 animate-spin" /> Confirming Meal...
            {:else}
              <CheckCircle2 class="h-4 w-4" /> Confirm Meal
            {/if}
          </Button>

          <div class={`grid gap-2 ${canSaveCookbook ? 'grid-cols-2' : 'grid-cols-1'}`}>
            {#if canSaveCookbook}
              <Button variant="secondary" class="h-11" disabled={busy} onclick={() => (saveToCookbookOpen = true)}>
                <BookMarked class="h-4 w-4 text-primary" /> Save to Cookbook
              </Button>
            {/if}
            <Button variant="outline" class="h-11" disabled={busy} onclick={() => handleReResearch(false)}>
              {#if solidifying}
                <Loader2 class="h-4 w-4 animate-spin" /> Refreshing...
              {:else}
                <RefreshCw class="h-4 w-4 text-primary" /> Re-research
              {/if}
            </Button>
          </div>
        {:else}
          {#if item.enrichmentStatus === 'needs_confirm' && !isMeal}
            <Button variant="primary" class="w-full h-12 text-sm" disabled={busy} onclick={() => saveDirtyFields(true)}>
              {#if saving}
                <Loader2 class="h-4 w-4 animate-spin" /> Confirming...
              {:else}
                <CheckCircle2 class="h-4 w-4" /> Confirm & Mark Verified
              {/if}
            </Button>
          {:else}
            <Button variant="primary" class="w-full h-12 text-sm" disabled={busy} onclick={() => saveDirtyFields(false)}>
              {#if saving}
                <Loader2 class="h-4 w-4 animate-spin" /> Saving...
              {:else}
                <Check class="h-4 w-4" /> Save Changes
              {/if}
            </Button>
          {/if}

          <div class="grid grid-cols-2 gap-2">
            <Button variant="secondary" class="h-11" disabled={busy} onclick={() => handleReResearch(false)}>
              {#if solidifying}
                <Loader2 class="h-4 w-4 animate-spin" /> Refreshing...
              {:else}
                <RefreshCw class="h-4 w-4 text-primary" /> Refresh Nutrition
              {/if}
            </Button>
            <Button variant="danger" class="h-11" disabled={busy} onclick={handleDelete}>
              {#if deleting}
                <Loader2 class="h-4 w-4 animate-spin" /> Deleting...
              {:else}
                <Trash2 class="h-4 w-4" /> Delete
              {/if}
            </Button>
          </div>
        {/if}
      </div>
    {/if}
  {/snippet}
</Sheet>

{#if item && !item._offlineLocalId}
  <ComponentPickerSheet
    bind:open={pickerOpen}
    logId={item.id}
    mode={pickerMode}
    targetItem={pickerTargetItem}
    isPediatric={shell.isPediatric}
    onclose={() => (pickerOpen = false)}
    onUpdated={handleComponentLogUpdated}
  />

  <SaveMealToCookbookModal
    bind:open={saveToCookbookOpen}
    log={hydratedLogForModal}
    isPediatric={shell.isPediatric}
    onclose={() => (saveToCookbookOpen = false)}
    onSaved={(recipe) => {
      savedRecipeBanner = recipe
      onupdated({ ...item, recipeId: recipe.id })
    }}
    onPromoteRequested={(recipeId) => {
      const recTitle = savedRecipeBanner?.title ?? item.title
      handleClose()
      onPromoteRequested?.(recipeId, recTitle)
    }}
  />
{/if}
