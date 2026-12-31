<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import { formatCents } from '@meal-plan/domain'
  import { Button, Select, type SelectOption } from '@meal-plan/ui'
  import {
    AlertTriangle,
    ArrowLeftRight,
    CheckCircle2,
    Circle,
    Loader2,
    Lock,
    Minus,
    PackageCheck,
    Pencil,
    Plus,
    Search,
    Sparkles,
    Trash2,
    Unlink,
    X,
    XCircle,
  } from '@lucide/svelte'
  import {
    COMPONENT_UNITS,
    acceptItemOfficialLabel,
    deleteLogItem,
    extractLockBadges,
    fmtMacro1,
    getLowestProductPriceCents,
    isFoodLogItemNotFoundError,
    isFoodLogNotFoundError,
    itemNeedsBrand,
    searchCatalogProductsRanked,
    streamResearchLogItem,
    updateLogItem,
    type CatalogProductMatch,
    type FoodLogWithItemsDTO,
    type HydratedFoodLogItemDTO,
    type HydratedProductPreviewDTO,
    type LockableNutritionField,
    type ResearchLogItemActivity,
    type ResearchLogItemStep,
  } from '$lib/client/meal-breakdown-api'
  import { appState } from '$lib/client/state.svelte'
  import ProductThumb from '$lib/components/ProductThumb.svelte'
  import NomkinActor from '$lib/components/nomkin/NomkinActor.svelte'

  interface Props {
    logId: string
    item: HydratedFoodLogItemDTO
    variant?: 'desktop' | 'mobile'
    isPediatric?: boolean
    onUpdated: (log: FoodLogWithItemsDTO) => void
    onStaleLog?: (kind: 'log' | 'item') => void
    onOpenPicker?: (item: HydratedFoodLogItemDTO) => void
    onToast?: (msg: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void
  }

  let {
    logId,
    item,
    variant = 'desktop',
    isPediatric = false,
    onUpdated,
    onStaleLog,
    onOpenPicker,
    onToast,
  }: Props = $props()

  const baseUnitValues = new Set<string>(COMPONENT_UNITS.map((u) => u.value))
  const unitOptions = $derived.by<SelectOption[]>(() => {
    const current = item.unit?.trim() || 'serving'
    const opts: SelectOption[] = COMPONENT_UNITS.map((u) => ({ value: u.value, label: u.label }))
    if (current && !baseUnitValues.has(current)) {
      opts.unshift({ value: current, label: current })
    }
    return opts
  })

  const needsBrand = $derived(itemNeedsBrand(item))
  const priceMeta = $derived(getLowestProductPriceCents(item.product))
  const lockBadges = $derived(extractLockBadges(item.userLocksJson, item.unit))

  // Local input states keyed cleanly to this component instance (never clobbered by polling!)
  let lookupQuery = $state('')
  let lookupInputEl = $state<HTMLInputElement | null>(null)
  let swapDrawerOpen = $state(false)
  let qtyInput = $state('1')
  let lastSyncedQty = $state<number | null>(null)
  let saving = $state(false)
  let researching = $state(false)
  let researchQueryLabel = $state('')
  let researchElapsedSec = $state(0)
  let researchSteps = $state<ResearchLogItemStep[]>([])
  let researchFeed = $state<ResearchLogItemActivity[]>([])
  let showResearchDetails = $state(false)

  const showLookupPanel = $derived(!researching && (swapDrawerOpen || needsBrand))

  const latestResearchSpeech = $derived.by(() => {
    const lastEv = researchFeed[researchFeed.length - 1]
    if (lastEv) return `${lastEv.title}${lastEv.detail ? ` — ${lastEv.detail}` : ''}`
    const running = researchSteps.find((s) => s.status === 'running')
    if (running) return running.detail || running.label
    return `Looking up verified nutrition facts for “${researchQueryLabel}”…`
  })
  let researchAbort: AbortController | null = null
  let elapsedTimer: ReturnType<typeof setInterval> | null = null
  let removing = $state(false)
  let justResolved = $state(false)
  let inlineError = $state<string | null>(null)
  let flashTimer: ReturnType<typeof setTimeout> | null = null

  // Live Product Catalog search inside the inline swap/lookup drawer
  let catalogMatches = $state<CatalogProductMatch[]>([])
  let loadingMatches = $state(false)
  let searchSeq = 0
  let searchDebounce: ReturnType<typeof setTimeout> | null = null
  let lastAutoSeedKey = ''

  $effect(() => {
    if (lastSyncedQty !== item.quantity) {
      lastSyncedQty = item.quantity
      qtyInput = Number.isInteger(item.quantity)
        ? String(item.quantity)
        : String(Math.round(item.quantity * 100) / 100)
    }
  })

  async function runCatalogSearch(term: string) {
    const mySeq = ++searchSeq
    loadingMatches = true
    try {
      const list = await searchCatalogProductsRanked(term, {
        candidateProductIds: item.candidateProductIds,
        includePantry: appState.pantryEnabled,
        limit: 8,
      })
      if (mySeq === searchSeq) {
        catalogMatches = list
      }
    } catch {
      if (mySeq === searchSeq) catalogMatches = []
    } finally {
      if (mySeq === searchSeq) loadingMatches = false
    }
  }

  function scheduleCatalogSearch(term: string) {
    if (searchDebounce) clearTimeout(searchDebounce)
    searchDebounce = setTimeout(() => {
      void runCatalogSearch(term.trim() || item.name)
    }, 180)
  }

  $effect(() => {
    if (!showLookupPanel) {
      lastAutoSeedKey = ''
      return
    }
    const key = `${item.id}:${item.name}:${(item.candidateProductIds ?? []).join(',')}`
    if (lastAutoSeedKey === key) return
    lastAutoSeedKey = key
    void runCatalogSearch(lookupQuery.trim() || item.name)
  })

  onDestroy(() => {
    if (flashTimer) clearTimeout(flashTimer)
    if (elapsedTimer) clearInterval(elapsedTimer)
    if (searchDebounce) clearTimeout(searchDebounce)
    researchAbort?.abort()
  })

  function triggerResolvedFlash() {
    justResolved = true
    if (flashTimer) clearTimeout(flashTimer)
    flashTimer = setTimeout(() => {
      justResolved = false
    }, 2200)
  }

  async function toggleSwapDrawer() {
    if (swapDrawerOpen) {
      swapDrawerOpen = false
      inlineError = null
      return
    }
    inlineError = null
    lookupQuery = ''
    swapDrawerOpen = true
    void runCatalogSearch(item.name)
    await tick()
    lookupInputEl?.focus()
  }

  function handleActionError(err: unknown, fallback: string, notifyToast = false) {
    if (isFoodLogNotFoundError(err)) {
      inlineError = null
      onStaleLog?.('log')
      return
    }
    if (isFoodLogItemNotFoundError(err)) {
      inlineError = null
      onStaleLog?.('item')
      return
    }
    inlineError = err instanceof Error ? err.message : fallback
    if (notifyToast) onToast?.(inlineError, 'danger')
  }

  function stepDeltaForUnit(unit: string | null | undefined): number {
    const u = (unit ?? '').toLowerCase()
    if (u === 'g') return 10
    if (u === 'oz' || u === 'cup') return 0.25
    if (u === 'tbsp' || u === 'tsp') return 0.5
    return 0.5
  }

  async function commitQuantity(nextRaw: number) {
    const safe = Math.max(0.1, Math.round(nextRaw * 100) / 100)
    if (Math.abs(safe - item.quantity) < 0.001 || saving) return
    saving = true
    inlineError = null
    try {
      const res = await updateLogItem(logId, item.id, {
        quantity: safe,
        rescaleOnQuantityChange: true,
      })
      onUpdated(res.log)
    } catch (err) {
      handleActionError(err, 'Failed to update quantity')
      lastSyncedQty = null
    } finally {
      saving = false
    }
  }

  function bumpQty(dir: -1 | 1) {
    const step = stepDeltaForUnit(item.unit)
    const next = Math.max(step === 10 ? 5 : 0.25, Math.round((item.quantity + dir * step) * 100) / 100)
    void commitQuantity(next)
  }

  function handleQtyBlur() {
    const parsed = Number(qtyInput)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      qtyInput = String(item.quantity)
      return
    }
    void commitQuantity(parsed)
  }

  async function handleUnitChange(nextUnit: string) {
    if (!nextUnit || nextUnit === item.unit || saving) return
    saving = true
    inlineError = null
    try {
      const res = await updateLogItem(logId, item.id, {
        unit: nextUnit,
        recalculateFromProduct: Boolean(item.productId),
      })
      onUpdated(res.log)
    } catch (err) {
      handleActionError(err, 'Failed to update unit')
    } finally {
      saving = false
    }
  }

  async function handleSelectProduct(product: HydratedProductPreviewDTO) {
    if (saving || researching) return
    saving = true
    inlineError = null
    try {
      const res = await updateLogItem(logId, item.id, {
        productId: product.id,
        clearAmbiguity: true,
        recalculateFromProduct: true,
      })
      swapDrawerOpen = false
      lookupQuery = ''
      onUpdated(res.log)
      triggerResolvedFlash()
      onToast?.(`Matched ${product.brand ? `${product.brand} ` : ''}${product.name}`, 'success')
    } catch (err) {
      handleActionError(err, 'Could not bind product', true)
    } finally {
      saving = false
    }
  }

  async function handleRenameOnly() {
    const nextName = lookupQuery.trim()
    if (!nextName || saving || researching) return
    saving = true
    inlineError = null
    try {
      const res = await updateLogItem(logId, item.id, {
        name: nextName,
        clearAmbiguity: true,
      })
      swapDrawerOpen = false
      lookupQuery = ''
      onUpdated(res.log)
      triggerResolvedFlash()
      onToast?.(`Renamed to ${nextName}`, 'success')
    } catch (err) {
      handleActionError(err, 'Failed to rename ingredient')
    } finally {
      saving = false
    }
  }

  async function handleUnlinkProduct() {
    if (!item.productId || saving || researching) return
    saving = true
    inlineError = null
    try {
      const res = await updateLogItem(logId, item.id, {
        productId: null,
      })
      swapDrawerOpen = false
      onUpdated(res.log)
      onToast?.(`Unlinked product card from ${item.name}`, 'info')
    } catch (err) {
      handleActionError(err, 'Failed to unlink product')
    } finally {
      saving = false
    }
  }

  function upsertStep(step: ResearchLogItemStep) {
    const idx = researchSteps.findIndex((s) => s.id === step.id)
    if (idx >= 0) {
      researchSteps = researchSteps.map((s, i) => (i === idx ? step : s))
    } else {
      researchSteps = [...researchSteps, step]
    }
  }

  function cancelResearch() {
    researchAbort?.abort()
    researchAbort = null
    if (elapsedTimer) {
      clearInterval(elapsedTimer)
      elapsedTimer = null
    }
    researching = false
    inlineError = 'Product research canceled.'
  }

  async function handleResearchRealProduct(customQuery?: string) {
    if (researching || saving) return
    const hint = (customQuery ?? lookupQuery).trim()
    researchQueryLabel = hint || item.name
    researching = true
    inlineError = null
    researchElapsedSec = 0
    researchFeed = []
    researchSteps = [
      { id: 'catalog', label: 'Checking Product Catalog', status: 'running', detail: `Looking for "${researchQueryLabel}"` },
      { id: 'search', label: 'Searching Nutrition Labels & Stores', status: 'pending', detail: 'Waiting…' },
      { id: 'verify', label: 'Verifying Product Card & Photo', status: 'pending', detail: 'Waiting…' },
      { id: 'bind', label: 'Updating Meal & Macros', status: 'pending', detail: 'Waiting…' },
    ]

    const startedAt = Date.now()
    if (elapsedTimer) clearInterval(elapsedTimer)
    elapsedTimer = setInterval(() => {
      researchElapsedSec = Math.round(((Date.now() - startedAt) / 1000) * 10) / 10
    }, 200)

    researchAbort?.abort()
    researchAbort = new AbortController()

    try {
      const res = await streamResearchLogItem(
        logId,
        item.id,
        {
          ...(!hint ? { query: item.name } : {}),
          ...(hint ? { brandHint: hint } : {}),
        },
        {
          onStep: (step) => upsertStep(step),
          onActivity: (act) => {
            researchFeed = [...researchFeed.slice(-7), act]
          },
        },
        researchAbort.signal,
      )
      onUpdated(res.log)
      if (res.matched) {
        lookupQuery = ''
        swapDrawerOpen = false
        triggerResolvedFlash()
        onToast?.(
          res.via === 'ai-estimate'
            ? `Estimated ${res.item.name} (~${Math.round(res.item.calories)} kcal)`
            : res.product
              ? `Verified ${res.product.brand ? `${res.product.brand} ` : ''}${res.product.name}`
              : 'Matched real product card',
          'success',
        )
      } else {
        swapDrawerOpen = true
        inlineError = res.warning ?? 'No exact product card found yet — try a shorter brand + product name.'
      }
    } catch (err) {
      if (researchAbort?.signal.aborted) return
      if (isFoodLogNotFoundError(err)) {
        inlineError = null
        onStaleLog?.('log')
        return
      }
      if (isFoodLogItemNotFoundError(err)) {
        inlineError = null
        onStaleLog?.('item')
        return
      }
      swapDrawerOpen = true
      inlineError = err instanceof Error ? err.message : 'Product research failed'
    } finally {
      if (elapsedTimer) {
        clearInterval(elapsedTimer)
        elapsedTimer = null
      }
      researchAbort = null
      researching = false
    }
  }

  async function handleUnlockField(field: LockableNutritionField) {
    if (saving) return
    saving = true
    inlineError = null
    try {
      const res = await updateLogItem(logId, item.id, {
        unlockFields: [field],
        recalculateFromProduct: Boolean(item.productId),
      })
      onUpdated(res.log)
      onToast?.('Unlocked override — now using product label nutrition', 'info')
    } catch (err) {
      handleActionError(err, 'Failed to unlock field')
    } finally {
      saving = false
    }
  }

  async function handleAcceptOfficialLabel() {
    if (saving) return
    saving = true
    inlineError = null
    try {
      const res = await acceptItemOfficialLabel(logId, item.id)
      onUpdated(res.log)
      triggerResolvedFlash()
      onToast?.('Switched component to official product label nutrition', 'success')
    } catch (err) {
      handleActionError(err, 'Could not apply official label')
    } finally {
      saving = false
    }
  }

  async function handleLooksGoodGeneric() {
    if (saving || researching) return
    saving = true
    inlineError = null
    try {
      const res = await updateLogItem(logId, item.id, {
        clearAmbiguity: true,
        enrichmentStatus: 'verified',
      })
      swapDrawerOpen = false
      onUpdated(res.log)
      triggerResolvedFlash()
    } catch (err) {
      handleActionError(err, 'Failed to confirm ingredient')
    } finally {
      saving = false
    }
  }

  async function handleRemove() {
    if (removing || saving) return
    removing = true
    inlineError = null
    try {
      const res = await deleteLogItem(logId, item.id)
      onUpdated(res.log)
      onToast?.(`Removed ${item.name}`, 'info')
    } catch (err) {
      handleActionError(err, 'Failed to remove ingredient')
    } finally {
      removing = false
    }
  }

  const rowToneClass = $derived(
    justResolved
      ? 'bg-success/10 rounded-xl px-2.5'
      : researching
        ? 'bg-sidebar-accent/25 rounded-xl px-2.5'
        : swapDrawerOpen
          ? 'bg-surface-raised/35 rounded-xl px-2.5'
          : 'px-0.5',
  )
</script>

<!-- Clean Flat Ingredient Row (NO nested card borders, NO broken portaled popovers!) -->
<div class={`py-3 transition-colors duration-300 space-y-2 ${rowToneClass}`}>
  <!-- Top Row: Thumb + Name/Meta + Right-Aligned Macros -->
  <div class="flex items-start gap-3">
    <ProductThumb
      src={item.product?.imageUrl ?? null}
      alt={item.name}
      size="sm"
      class="h-10 w-10 shrink-0 rounded-lg"
    />

    <div class="min-w-0 flex-1">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <p class="text-sm font-semibold text-fg leading-snug break-words">
          {item.name}
        </p>

        {#if researching}
          <span class="inline-flex items-center gap-1 text-[11px] font-medium text-primary">
            <Loader2 class="h-3 w-3 animate-spin" /> Researching…
          </span>
        {:else if needsBrand}
          <span class="inline-flex items-center gap-1 text-[11px] font-medium text-warning">
            <AlertTriangle class="h-3 w-3" /> Check
          </span>
        {:else if item.enrichmentStatus === 'verified'}
          <CheckCircle2 class="h-3.5 w-3.5 shrink-0 text-success/85" aria-label="Verified" />
        {:else if item.enrichmentStatus === 'estimated'}
          <span
            class="inline-flex items-center rounded-full bg-surface-raised px-1.5 py-0.25 text-[10px] font-medium text-muted"
            title={item.notes || 'AI nutrition estimate — click Match / Look Up anytime to swap'}
          >
            ~ Est.
          </span>
        {/if}
      </div>

      <div class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
        {#if item.product?.brand}
          <span class="font-medium text-fg/75">{item.product.brand}</span>
        {/if}
        {#if item.product?.servingSizeText}
          <span class="truncate">
            {item.product.servingSizeText}{#if item.grams} · <span class="tabular-nums">{Math.round(item.grams)}g</span>{/if}
          </span>
        {:else if item.grams}
          <span class="tabular-nums">{Math.round(item.grams)}g</span>
        {/if}
        {#if priceMeta.priceCents !== null}
          <span class="tabular-nums">
            {formatCents(priceMeta.priceCents)}{#if priceMeta.storeChain} · {priceMeta.storeChain}{/if}
          </span>
        {/if}
      </div>
    </div>

    <!-- Live Exact Tabular Macros -->
    <div class="shrink-0 text-right tabular-nums">
      {#if !isPediatric}
        <p class="text-sm font-bold text-fg leading-tight">
          {Math.round(item.calories)} <span class="text-[10px] font-normal text-muted">kcal</span>
        </p>
      {/if}
      <p class="mt-0.5 text-[11px] text-muted">
        <span class="font-semibold text-macro-protein">{fmtMacro1(item.proteinG)}p</span>
        <span class="mx-0.5">·</span>
        <span class="text-macro-carbs">{fmtMacro1(item.carbsG)}c</span>
        <span class="mx-0.5">·</span>
        <span class="text-macro-fat">{fmtMacro1(item.fatG)}f</span>
        {#if item.fiberG > 0}
          <span class="mx-0.5">·</span>
          <span class="text-macro-fiber">{fmtMacro1(item.fiberG)}fib</span>
        {/if}
      </p>
    </div>
  </div>

  <!-- Compact Inline Controls Strip (Soft fills, NO border soup!) -->
  <div class="flex flex-wrap items-center justify-between gap-2 pl-13">
    <div class="flex flex-wrap items-center gap-2">
      <!-- Qty Stepper -->
      <div class="inline-flex items-stretch rounded-lg bg-surface-raised/90 overflow-hidden">
        <button
          type="button"
          disabled={saving || researching}
          onclick={() => bumpQty(-1)}
          aria-label="Decrease quantity"
          class={`inline-flex items-center justify-center text-muted hover:bg-hover hover:text-fg transition cursor-pointer disabled:opacity-40 ${variant === 'mobile' ? 'h-8 w-8' : 'h-7 w-7'}`}
        >
          <Minus class="h-3 w-3" />
        </button>
        <input
          type="number"
          inputmode="decimal"
          step="any"
          min="0.1"
          aria-label="Ingredient quantity"
          bind:value={qtyInput}
          onblur={handleQtyBlur}
          onkeydown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
          class={`w-10 bg-transparent text-center text-xs font-semibold text-fg tabular-nums focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none ${variant === 'mobile' ? 'h-8' : 'h-7'}`}
        />
        <button
          type="button"
          disabled={saving || researching}
          onclick={() => bumpQty(1)}
          aria-label="Increase quantity"
          class={`inline-flex items-center justify-center text-muted hover:bg-hover hover:text-fg transition cursor-pointer disabled:opacity-40 ${variant === 'mobile' ? 'h-8 w-8' : 'h-7 w-7'}`}
        >
          <Plus class="h-3 w-3" />
        </button>
      </div>

      <!-- Unit Selector -->
      <div class="w-24">
        <Select
          ariaLabel="Ingredient unit"
          items={unitOptions}
          value={item.unit ?? 'serving'}
          disabled={saving || researching}
          onchange={(v) => void handleUnitChange(v)}
          class={variant === 'mobile' ? 'h-8 text-xs' : 'h-7 text-xs'}
        />
      </div>

      <!-- Soft User-Lock Chips (Borderless!) -->
      {#each lockBadges as badge (badge.field)}
        <button
          type="button"
          disabled={saving}
          onclick={() => handleUnlockField(badge.field)}
          title="Locked from your input — click to unlock"
          class="group inline-flex items-center gap-1 rounded-full bg-sidebar-accent/70 px-2 py-0.5 text-[11px] font-medium text-sidebar-accent-fg hover:bg-sidebar-accent transition cursor-pointer disabled:opacity-50"
        >
          <Lock class="h-2.5 w-2.5 shrink-0 text-primary" />
          <span class="tabular-nums">{badge.label}</span>
          <X class="h-2.5 w-2.5 text-muted group-hover:text-fg" />
        </button>
      {/each}

      <!-- Official Label Link ONLY when linked to a real product with >0 kcal! -->
      {#if item.productId && item.officialLabelMacrosJson && item.officialLabelMacrosJson.labelCalories > 0 && !isPediatric}
        <button
          type="button"
          disabled={saving}
          onclick={handleAcceptOfficialLabel}
          class="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-[11px] font-medium text-warning hover:bg-warning/25 transition cursor-pointer disabled:opacity-50"
        >
          Use label ({Math.round(item.officialLabelMacrosJson.labelCalories)} cal)
        </button>
      {/if}

      {#if saving}
        <Loader2 class="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
      {/if}
    </div>

    <!-- Clear Always-Available Swap / Look Up + Remove Actions -->
    <div class="flex items-center gap-1">
      <button
        type="button"
        disabled={saving || researching}
        onclick={() => void toggleSwapDrawer()}
        aria-expanded={showLookupPanel}
        title="Pick a catalog product or type a brand to look up with AI"
        class={`inline-flex items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-semibold transition cursor-pointer disabled:opacity-40 ${
          variant === 'mobile' ? 'h-8' : 'h-7'
        } ${
          swapDrawerOpen
            ? 'bg-primary text-primary-fg'
            : item.productId
              ? 'bg-surface-raised/90 text-fg hover:bg-hover'
              : 'bg-sidebar-accent/75 text-sidebar-accent-fg hover:bg-sidebar-accent'
        }`}
      >
        {#if swapDrawerOpen}
          <X class="h-3 w-3" /> Close
        {:else}
          <ArrowLeftRight class="h-3 w-3" />
          <span>{item.productId ? 'Swap / Look Up' : 'Match / Look Up'}</span>
        {/if}
      </button>

      <button
        type="button"
        disabled={removing || saving || researching}
        onclick={handleRemove}
        aria-label={`Remove ${item.name}`}
        title="Remove ingredient"
        class="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-danger/10 hover:text-danger transition cursor-pointer disabled:opacity-40"
      >
        {#if removing}
          <Loader2 class="h-3.5 w-3.5 animate-spin" />
        {:else}
          <Trash2 class="h-3.5 w-3.5" />
        {/if}
      </button>
    </div>
  </div>

  <!-- Live Dancing Scout Speech Bubble -->
  {#if researching}
    <div class="pl-13 space-y-2" aria-live="polite">
      <div class="flex items-start justify-between gap-2 border-l-2 border-xp pl-3 py-1">
        <NomkinActor
          staff="researcher"
          mood="wiggle"
          thinking={true}
          size="sm"
          speech={latestResearchSpeech}
          subtext={`Looking up “${researchQueryLabel}” · ${researchElapsedSec.toFixed(1)}s`}
        />
        <div class="flex flex-col items-end gap-1 shrink-0">
          <button
            type="button"
            onclick={cancelResearch}
            class="inline-flex items-center gap-1 rounded-lg bg-surface-raised px-2 py-1 text-[11px] font-medium text-muted hover:text-danger transition cursor-pointer"
          >
            <X class="h-3 w-3" /> Cancel
          </button>
          {#if researchSteps.length > 0}
            <button
              type="button"
              onclick={() => (showResearchDetails = !showResearchDetails)}
              class="text-[10px] font-medium text-muted hover:text-fg underline cursor-pointer"
            >
              {showResearchDetails ? 'Hide steps' : 'Steps'}
            </button>
          {/if}
        </div>
      </div>

      {#if showResearchDetails && researchSteps.length > 0}
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pl-3">
          {#each researchSteps as step (step.id)}
            <div class="flex items-center gap-1.5 text-[11px] text-muted">
              {#if step.status === 'running'}
                <Loader2 class="h-3 w-3 shrink-0 animate-spin text-primary" />
              {:else if step.status === 'done'}
                <CheckCircle2 class="h-3 w-3 shrink-0 text-success" />
              {:else if step.status === 'error'}
                <XCircle class="h-3 w-3 shrink-0 text-danger" />
              {:else}
                <Circle class="h-3 w-3 shrink-0 opacity-40" />
              {/if}
              <span class="truncate text-fg">{step.label}</span>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {:else if showLookupPanel}
    <!-- Unified Inline Swap & Free-Type AI Research Panel (Always stays inside Modal DOM — zero portal/focus bugs!) -->
    <div class={`ml-13 border-l-2 pl-3 py-1 space-y-2.5 ${needsBrand ? 'border-warning/75' : 'border-primary/65'}`}>
      {#if needsBrand}
        <div class="flex items-center justify-between gap-2 text-xs">
          <p class="text-muted leading-snug">
            {#if item.clarifyingQuestion}
              {item.clarifyingQuestion}
            {:else}
              Homemade or generic? Tap <strong class="text-fg">Looks Good</strong> — or type a brand to look up below.
            {/if}
          </p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={saving || researching}
            onclick={handleLooksGoodGeneric}
            class="h-7 shrink-0 px-2.5 text-[11px]"
            title="Confirm without picking a store brand"
          >
            <CheckCircle2 class="h-3 w-3 text-success" /> Looks Good
          </Button>
        </div>
      {/if}

      <!-- Free-Type Input + Direct Enter-to-Research Form -->
      <form
        onsubmit={(e) => {
          e.preventDefault()
          void handleResearchRealProduct()
        }}
        class="flex items-center gap-2"
      >
        <div class="relative min-w-0 flex-1">
          <Search class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <input
            bind:this={lookupInputEl}
            type="text"
            bind:value={lookupQuery}
            disabled={researching || saving}
            oninput={(e) => scheduleCatalogSearch(e.currentTarget.value)}
            onkeydown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                swapDrawerOpen = false
              }
            }}
            placeholder="Describe loosely or name a brand (e.g. cheesy rice packet, Sweet Baby Ray’s)…"
            class={`w-full rounded-lg bg-surface-raised/95 pl-8 pr-7 text-xs text-fg placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/45 ${variant === 'mobile' ? 'h-9' : 'h-8'}`}
          />
          {#if lookupQuery}
            <button
              type="button"
              onclick={() => {
                lookupQuery = ''
                void runCatalogSearch(item.name)
                lookupInputEl?.focus()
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
          disabled={researching || saving}
          class={variant === 'mobile' ? 'h-9 shrink-0 px-3' : 'h-8 shrink-0 px-3'}
          title={`Research "${lookupQuery.trim() || item.name}" with AI`}
        >
          <Sparkles class="h-3.5 w-3.5" />
          <span>{lookupQuery.trim() ? 'Estimate / Look Up' : 'Research'}</span>
        </Button>
      </form>

      <!-- Live Product Catalog Matches (1-Click Swap) -->
      {#if loadingMatches}
        <div class="flex items-center gap-1.5 text-[11px] text-muted py-1">
          <Loader2 class="h-3 w-3 animate-spin text-primary" /> Searching product catalog…
        </div>
      {:else if catalogMatches.length > 0}
        <div class="space-y-1">
          <p class="text-[10px] font-semibold uppercase tracking-wider text-muted">
            In your product catalog — click to swap
          </p>
          <div class="max-h-48 overflow-y-auto divide-y divide-border/40 rounded-lg bg-surface-raised/65">
            {#each catalogMatches as match, idx (`${match.product.id}-${idx}`)}
              {@const p = match.product}
              <button
                type="button"
                disabled={saving || researching}
                onclick={() => handleSelectProduct(p)}
                class="flex w-full items-center gap-2.5 px-2.5 py-2 text-left hover:bg-hover/80 transition cursor-pointer disabled:opacity-50"
              >
                <ProductThumb src={p.imageUrl} alt={p.name} size="sm" class="h-8 w-8 shrink-0 rounded-md" />
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5">
                    <span class="truncate text-xs font-semibold text-fg">
                      {p.brand ? `${p.brand} ` : ''}{p.name}
                    </span>
                    {#if match.inPantry}
                      <span class="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-success/15 px-1.5 py-0.5 text-[9px] font-semibold text-success">
                        <PackageCheck class="h-2.5 w-2.5" /> Pantry
                      </span>
                    {/if}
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
        </div>
      {:else if lookupQuery.trim()}
        <p class="text-[11px] text-muted">
          Not in your catalog yet — press <strong class="text-fg">Enter</strong> or click <strong class="text-fg">Look Up</strong> to find the real nutrition label.
        </p>
      {/if}

      <!-- Utility Actions: Rename Only / Unlink Product / Full Mobile Sheet -->
      <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
        <div class="flex flex-wrap items-center gap-2">
          {#if lookupQuery.trim() && lookupQuery.trim().toLowerCase() !== item.name.trim().toLowerCase()}
            <button
              type="button"
              disabled={saving || researching}
              onclick={() => void handleRenameOnly()}
              class="inline-flex items-center gap-1 text-muted hover:text-fg transition cursor-pointer disabled:opacity-40"
            >
              <Pencil class="h-3 w-3" /> Just rename to “{lookupQuery.trim().slice(0, 28)}{lookupQuery.trim().length > 28 ? '…' : ''}”
            </button>
          {/if}
          {#if item.productId}
            <button
              type="button"
              disabled={saving || researching}
              onclick={() => void handleUnlinkProduct()}
              class="inline-flex items-center gap-1 text-muted hover:text-danger transition cursor-pointer disabled:opacity-40"
            >
              <Unlink class="h-3 w-3" /> Unlink product
            </button>
          {/if}
          {#if variant === 'mobile' && onOpenPicker}
            <button
              type="button"
              disabled={saving || researching}
              onclick={() => {
                swapDrawerOpen = false
                onOpenPicker?.(item)
              }}
              class="inline-flex items-center gap-1 text-primary hover:underline cursor-pointer"
            >
              <Search class="h-3 w-3" /> Browse all
            </button>
          {/if}
        </div>
        {#if !needsBrand}
          <button
            type="button"
            onclick={() => (swapDrawerOpen = false)}
            class="text-muted hover:text-fg transition cursor-pointer"
          >
            Done
          </button>
        {/if}
      </div>
    </div>
  {/if}

  {#if inlineError}
    <p class="pl-13 text-[11px] text-danger break-words">{inlineError}</p>
  {/if}
</div>
