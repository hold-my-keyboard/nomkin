<script lang="ts">
  import { onDestroy } from 'svelte'
  import { formatCents } from '@meal-plan/domain'
  import { Badge, Button, Select, type SelectOption } from '@meal-plan/ui'
  import {
    AlertTriangle,
    ArrowLeftRight,
    CheckCircle2,
    Circle,
    Loader2,
    Lock,
    Minus,
    PackageCheck,
    Plus,
    Search,
    Sparkles,
    Trash2,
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
    itemNeedsBrand,
    searchCatalogAndPantry,
    streamResearchLogItem,
    updateLogItem,
    type FoodLogWithItemsDTO,
    type HydratedFoodLogItemDTO,
    type HydratedProductPreviewDTO,
    type LockableNutritionField,
    type PantryCatalogMatch,
    type ResearchLogItemActivity,
    type ResearchLogItemStep,
  } from '$lib/client/meal-breakdown-api'
  import ProductThumb from '../../../routes/m/_components/ProductThumb.svelte'
  import NomkinActor from '$lib/components/nomkin/NomkinActor.svelte'
  import ComponentMatchPopover from './ComponentMatchPopover.svelte'

  interface Props {
    logId: string
    item: HydratedFoodLogItemDTO
    variant?: 'desktop' | 'mobile'
    isPediatric?: boolean
    pantryPercentByProductId?: Record<string, number>
    onUpdated: (log: FoodLogWithItemsDTO) => void
    onOpenPicker?: (item: HydratedFoodLogItemDTO) => void
    onToast?: (msg: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void
  }

  let {
    logId,
    item,
    variant = 'desktop',
    isPediatric = false,
    pantryPercentByProductId = {},
    onUpdated,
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
  const pantryPct = $derived(
    item.productId && typeof pantryPercentByProductId[item.productId] === 'number'
      ? pantryPercentByProductId[item.productId]
      : null,
  )
  const lockBadges = $derived(extractLockBadges(item.userLocksJson, item.unit))

  // Local input states keyed cleanly to this component instance (never clobbered by polling!)
  let brandHint = $state('')
  let qtyInput = $state('1')
  let lastSyncedQty = $state<number | null>(null)
  let saving = $state(false)
  let researching = $state(false)
  let researchQueryLabel = $state('')
  let researchElapsedSec = $state(0)
  let researchSteps = $state<ResearchLogItemStep[]>([])
  let researchFeed = $state<ResearchLogItemActivity[]>([])
  let showResearchDetails = $state(false)

  const latestResearchSpeech = $derived.by(() => {
    const lastEv = researchFeed[researchFeed.length - 1]
    if (lastEv) return `${lastEv.title}${lastEv.detail ? ` — ${lastEv.detail}` : ''}`
    const running = researchSteps.find((s) => s.status === 'running')
    if (running) return running.detail || running.label
    return `Sniffing out verified nutrition labels for “${researchQueryLabel}”…`
  })
  let researchAbort: AbortController | null = null
  let elapsedTimer: ReturnType<typeof setInterval> | null = null
  let removing = $state(false)
  let swapOpen = $state(false)
  let justResolved = $state(false)
  let inlineError = $state<string | null>(null)
  let flashTimer: ReturnType<typeof setTimeout> | null = null

  // Quick-pick suggestions for uncertain/needs-brand rows
  let quickMatches = $state<PantryCatalogMatch[]>([])
  let loadingQuick = $state(false)
  let loadedQuickForKey = ''

  $effect(() => {
    if (lastSyncedQty !== item.quantity) {
      lastSyncedQty = item.quantity
      qtyInput = Number.isInteger(item.quantity)
        ? String(item.quantity)
        : String(Math.round(item.quantity * 100) / 100)
    }
  })

  $effect(() => {
    if (!needsBrand) return
    const key = `${item.id}:${item.name}:${(item.candidateProductIds ?? []).join(',')}`
    if (loadedQuickForKey === key) return
    loadedQuickForKey = key
    loadingQuick = true
    void searchCatalogAndPantry(item.name, {
      candidateProductIds: item.candidateProductIds,
      limit: 5,
    })
      .then((list) => {
        if (loadedQuickForKey === key) {
          quickMatches = list.slice(0, 4)
        }
      })
      .catch(() => {
        if (loadedQuickForKey === key) quickMatches = []
      })
      .finally(() => {
        if (loadedQuickForKey === key) loadingQuick = false
      })
  })

  onDestroy(() => {
    if (flashTimer) clearTimeout(flashTimer)
    if (elapsedTimer) clearInterval(elapsedTimer)
    researchAbort?.abort()
  })

  function triggerResolvedFlash() {
    justResolved = true
    if (flashTimer) clearTimeout(flashTimer)
    flashTimer = setTimeout(() => {
      justResolved = false
    }, 2200)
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
      inlineError = err instanceof Error ? err.message : 'Failed to update quantity'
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
      inlineError = err instanceof Error ? err.message : 'Failed to update unit'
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
      onUpdated(res.log)
      triggerResolvedFlash()
      onToast?.(`Matched ${product.brand ? `${product.brand} ` : ''}${product.name}`, 'success')
    } catch (err) {
      inlineError = err instanceof Error ? err.message : 'Could not bind product'
      onToast?.(inlineError, 'danger')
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
    const hint = brandHint.trim()
    const query = customQuery?.trim() || ''
    researchQueryLabel = hint || query || item.name
    researching = true
    inlineError = null
    researchElapsedSec = 0
    researchFeed = []
    researchSteps = [
      { id: 'catalog', label: 'Checking Pantry & Catalog', status: 'running', detail: `Looking for "${researchQueryLabel}"` },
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
          ...(query ? { query } : !hint ? { query: item.name } : {}),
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
        brandHint = ''
        triggerResolvedFlash()
        onToast?.(
          res.product
            ? `Verified ${res.product.brand ? `${res.product.brand} ` : ''}${res.product.name}`
            : 'Matched real product card',
          'success',
        )
      } else {
        inlineError = res.warning ?? 'No exact product card found yet — try a shorter brand + product name.'
      }
    } catch (err) {
      if (researchAbort?.signal.aborted) return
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
      inlineError = err instanceof Error ? err.message : 'Failed to unlock field'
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
      inlineError = err instanceof Error ? err.message : 'Could not apply official label'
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
      onUpdated(res.log)
      triggerResolvedFlash()
    } catch (err) {
      inlineError = err instanceof Error ? err.message : 'Failed to confirm ingredient'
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
      inlineError = err instanceof Error ? err.message : 'Failed to remove ingredient'
    } finally {
      removing = false
    }
  }

  const rowToneClass = $derived(
    justResolved
      ? 'bg-success/10 rounded-xl px-2.5'
      : researching
        ? 'bg-sidebar-accent/25 rounded-xl px-2.5'
        : 'px-0.5',
  )
</script>

<!-- Clean Flat Ingredient Row (NO nested card borders!) -->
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
        {#if pantryPct !== null}
          <span class="inline-flex items-center gap-0.5 text-success">
            <PackageCheck class="h-3 w-3" /> Pantry {pantryPct}%
          </span>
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

    <!-- Subtle Action Buttons -->
    <div class="flex items-center gap-1">
      {#if variant === 'desktop'}
        <ComponentMatchPopover
          bind:open={swapOpen}
          initialQuery={item.name}
          candidateProductIds={item.candidateProductIds ?? []}
          triggerLabel={item.productId ? 'Swap' : 'Match'}
          triggerTone="subtle"
          disabled={saving || researching}
          {isPediatric}
          onselect={handleSelectProduct}
          onresearch={(q) => void handleResearchRealProduct(q)}
        />
      {:else}
        <Button
          size="sm"
          variant="ghost"
          disabled={saving || researching}
          onclick={() => onOpenPicker?.(item)}
          class="h-8 px-2 text-xs"
        >
          <ArrowLeftRight class="h-3.5 w-3.5" />
          {item.productId ? 'Swap' : 'Match'}
        </Button>
      {/if}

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
  {:else if needsBrand}
    <!-- Flat Left-Accent Clarification Strip (ZERO nested boxes!) -->
    <div class="ml-13 border-l-2 border-warning/70 pl-3 py-0.5 space-y-2">
      <div class="flex items-center justify-between gap-2 text-xs">
        <p class="text-muted leading-snug">
          {#if item.clarifyingQuestion}
            {item.clarifyingQuestion}
          {:else}
            Homemade or generic? Tap <strong class="text-fg">Looks Good</strong> — or look up a specific product below.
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

      {#if loadingQuick}
        <div class="flex items-center gap-1.5 text-[11px] text-muted">
          <Loader2 class="h-3 w-3 animate-spin text-primary" /> Checking catalog matches…
        </div>
      {:else if quickMatches.length > 0}
        <div class={`flex gap-1.5 ${variant === 'mobile' ? 'overflow-x-auto pb-1' : 'flex-wrap'}`}>
          {#each quickMatches as match (match.product.id)}
            {@const p = match.product}
            <button
              type="button"
              disabled={saving || researching}
              onclick={() => handleSelectProduct(p)}
              class="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-surface-raised px-2.5 py-1 text-[11px] font-medium text-fg hover:bg-hover transition cursor-pointer disabled:opacity-50"
            >
              {#if match.inPantry}
                <PackageCheck class="h-3 w-3 text-success shrink-0" />
              {/if}
              <span class="max-w-[13rem] truncate">
                {p.brand ? `${p.brand} ` : ''}{p.name}
              </span>
              {#if !isPediatric}
                <span class="text-[10px] font-semibold text-muted tabular-nums">
                  {Math.round(p.calories)} cal
                </span>
              {/if}
            </button>
          {/each}
          {#if variant === 'mobile' && onOpenPicker}
            <button
              type="button"
              disabled={saving || researching}
              onclick={() => onOpenPicker?.(item)}
              class="inline-flex shrink-0 items-center gap-1 rounded-lg bg-sidebar-accent/60 px-2.5 py-1 text-[11px] font-semibold text-primary cursor-pointer"
            >
              <Search class="h-3 w-3" /> Catalog
            </button>
          {/if}
        </div>
      {/if}

      <form
        onsubmit={(e) => {
          e.preventDefault()
          void handleResearchRealProduct()
        }}
        class="flex items-center gap-2"
      >
        <input
          type="text"
          bind:value={brandHint}
          disabled={researching}
          placeholder='Optional: brand or detail (e.g. "Duke’s Light Mayo")'
          class={`min-w-0 flex-1 rounded-lg bg-surface-raised/90 px-2.5 text-xs text-fg placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/40 ${variant === 'mobile' ? 'h-9' : 'h-8'}`}
        />
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={researching || saving}
          class={variant === 'mobile' ? 'h-9 shrink-0' : 'h-8 shrink-0 px-3'}
        >
          <Sparkles class="h-3.5 w-3.5" /> Look Up
        </Button>
      </form>
    </div>
  {/if}

  {#if inlineError}
    <p class="pl-13 text-[11px] text-danger break-words">{inlineError}</p>
  {/if}
</div>
