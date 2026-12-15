<script lang="ts">
  import { onDestroy } from 'svelte'
  import { formatCents } from '@meal-plan/domain'
  import { Badge, Button, Select, type SelectOption } from '@meal-plan/ui'
  import {
    AlertTriangle,
    ArrowLeftRight,
    CheckCircle2,
    Circle,
    Globe,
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

  const cardSurfaceClass = $derived(
    justResolved
      ? 'border-success bg-success/10 ring-2 ring-success/40 shadow-sm'
      : researching
        ? 'border-primary/60 bg-sidebar-accent/20 shadow-sm'
        : needsBrand
          ? 'border-warning/50 bg-surface-raised/60'
          : 'border-border bg-surface',
  )
</script>

<div class={`rounded-xl border transition-all duration-300 ${cardSurfaceClass} p-3 space-y-2.5`}>
  <!-- Top Row: ProductThumb + Brand/Name/Pills + Macros -->
  <div class="flex items-start gap-3">
    <ProductThumb
      src={item.product?.imageUrl ?? null}
      alt={item.name}
      size="sm"
      class="h-11 w-11 shrink-0 rounded-lg"
    />

    <div class="min-w-0 flex-1 space-y-1">
      <div class="flex flex-wrap items-center gap-1.5">
        {#if item.product?.brand}
          <span class="text-[10px] font-semibold uppercase tracking-wider text-muted truncate max-w-[12rem]">
            {item.product.brand}
          </span>
        {/if}

        {#if pantryPct !== null}
          <Badge tone="success" class="px-1.5 py-0 text-[10px]">
            <PackageCheck class="h-2.5 w-2.5" /> In Pantry · {pantryPct}%
          </Badge>
        {/if}

        {#if priceMeta.priceCents !== null}
          <Badge tone="neutral" class="px-1.5 py-0 text-[10px] tabular-nums">
            {formatCents(priceMeta.priceCents)}{#if priceMeta.storeChain} · {priceMeta.storeChain}{/if}
          </Badge>
        {/if}

        {#if researching}
          <Badge tone="primary" class="px-1.5 py-0 text-[10px]">
            <Loader2 class="h-2.5 w-2.5 animate-spin" /> Researching…
          </Badge>
        {:else if needsBrand}
          <Badge tone="warning" class="px-1.5 py-0 text-[10px]">
            <AlertTriangle class="h-2.5 w-2.5" /> Needs Brand
          </Badge>
        {:else if item.productId && item.enrichmentStatus === 'verified'}
          <Badge tone="success" class="px-1.5 py-0 text-[10px]">
            <CheckCircle2 class="h-2.5 w-2.5" /> Verified
          </Badge>
        {/if}
      </div>

      <p class="text-xs sm:text-sm font-semibold text-fg leading-snug break-words">
        {item.name}
      </p>

      {#if item.product?.servingSizeText}
        <p class="text-[11px] text-muted truncate">
          Serving: {item.product.servingSizeText}
          {#if item.grams} · <span class="tabular-nums">{Math.round(item.grams)}g logged</span>{/if}
        </p>
      {:else if item.grams}
        <p class="text-[11px] text-muted tabular-nums">{Math.round(item.grams)}g estimated</p>
      {/if}
    </div>

    <!-- Live Exact Tabular Macros -->
    <div class="shrink-0 text-right tabular-nums">
      {#if !isPediatric}
        <p class="text-sm font-bold text-fg leading-tight">
          {Math.round(item.calories)} <span class="text-[10px] font-normal text-muted">kcal</span>
        </p>
      {/if}
      <p class="mt-0.5 text-[11px] text-muted">
        <span class="font-semibold text-macro-protein">{fmtMacro1(item.proteinG)}g P</span>
        <span class="mx-0.5">·</span>
        <span class="text-macro-carbs">{fmtMacro1(item.carbsG)}g C</span>
        <span class="mx-0.5">·</span>
        <span class="text-macro-fat">{fmtMacro1(item.fatG)}g F</span>
      </p>
      {#if item.fiberG > 0}
        <p class="text-[10px] text-macro-fiber">{fmtMacro1(item.fiberG)}g Fib</p>
      {/if}
    </div>
  </div>

  <!-- Structured User-Lock Pills (Clean single lock icon + hover Unlock) & Official Label Notice -->
  {#if lockBadges.length > 0 || item.officialLabelMacrosJson}
    <div class="flex flex-wrap items-center gap-1.5">
      {#each lockBadges as badge (badge.field)}
        <button
          type="button"
          disabled={saving}
          onclick={() => handleUnlockField(badge.field)}
          title="Locked from your input — click to unlock and use product label nutrition"
          class="group inline-flex items-center gap-1.5 rounded-full border border-primary/35 bg-sidebar-accent/55 px-2.5 py-0.5 text-[11px] font-medium text-sidebar-accent-fg hover:border-primary hover:bg-sidebar-accent transition cursor-pointer disabled:opacity-50"
        >
          <Lock class="h-3 w-3 shrink-0 text-primary" />
          <span class="tabular-nums">{badge.label}</span>
          <span class="text-[10px] text-muted group-hover:text-fg transition">· Unlock</span>
        </button>
      {/each}

      {#if item.officialLabelMacrosJson && !isPediatric}
        <button
          type="button"
          disabled={saving}
          onclick={handleAcceptOfficialLabel}
          class="inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2.5 py-0.5 text-[11px] font-medium text-warning hover:bg-warning/20 transition cursor-pointer disabled:opacity-50"
        >
          <span>Label: {Math.round(item.officialLabelMacrosJson.labelCalories)} kcal · Use label</span>
        </button>
      {/if}
    </div>
  {/if}

  <!-- Controls Strip: Clean Tactile Qty Stepper (No ugly native spinners!) + Unit + Swap + Remove -->
  <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
    <div class="flex items-center gap-2">
      <!-- Qty Stepper -->
      <div class="inline-flex items-stretch rounded-lg border border-input bg-surface-raised overflow-hidden">
        <button
          type="button"
          disabled={saving || researching}
          onclick={() => bumpQty(-1)}
          aria-label="Decrease quantity"
          class={`inline-flex items-center justify-center text-muted hover:bg-hover hover:text-fg transition cursor-pointer disabled:opacity-40 ${variant === 'mobile' ? 'h-9 w-9' : 'h-8 w-8'}`}
        >
          <Minus class="h-3.5 w-3.5" />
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
            if (e.key === 'Enter') {
              e.currentTarget.blur()
            }
          }}
          class={`w-11 border-x border-border/60 bg-transparent text-center text-xs font-semibold text-fg tabular-nums focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none ${variant === 'mobile' ? 'h-9' : 'h-8'}`}
        />
        <button
          type="button"
          disabled={saving || researching}
          onclick={() => bumpQty(1)}
          aria-label="Increase quantity"
          class={`inline-flex items-center justify-center text-muted hover:bg-hover hover:text-fg transition cursor-pointer disabled:opacity-40 ${variant === 'mobile' ? 'h-9 w-9' : 'h-8 w-8'}`}
        >
          <Plus class="h-3.5 w-3.5" />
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
          class={variant === 'mobile' ? 'h-9 text-xs' : 'h-8 text-xs'}
        />
      </div>

      {#if saving}
        <Loader2 class="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
      {/if}
    </div>

    <!-- Action Buttons -->
    <div class="flex items-center gap-1.5">
      {#if variant === 'desktop'}
        <ComponentMatchPopover
          bind:open={swapOpen}
          initialQuery={item.name}
          candidateProductIds={item.candidateProductIds ?? []}
          triggerLabel={item.productId ? 'Swap Product' : 'Pick Product'}
          triggerTone={needsBrand ? 'warning' : 'subtle'}
          disabled={saving || researching}
          {isPediatric}
          onselect={handleSelectProduct}
          onresearch={(q) => void handleResearchRealProduct(q)}
        />
      {:else}
        <Button
          size="sm"
          variant={needsBrand ? 'secondary' : 'outline'}
          disabled={saving || researching}
          onclick={() => onOpenPicker?.(item)}
          class="h-9"
        >
          <ArrowLeftRight class="h-3.5 w-3.5" />
          {item.productId ? 'Swap' : 'Catalog'}
        </Button>
      {/if}

      <button
        type="button"
        disabled={removing || saving || researching}
        onclick={handleRemove}
        aria-label={`Remove ${item.name}`}
        title="Remove ingredient"
        class={`inline-flex items-center justify-center rounded-lg border border-border bg-surface text-muted hover:border-danger/50 hover:text-danger transition cursor-pointer disabled:opacity-40 ${variant === 'mobile' ? 'h-9 w-9' : 'h-8 w-8'}`}
      >
        {#if removing}
          <Loader2 class="h-3.5 w-3.5 animate-spin" />
        {:else}
          <Trash2 class="h-3.5 w-3.5" />
        {/if}
      </button>
    </div>
  </div>

  <!-- Live Transparent AI Research Tracker (Visible on ANY row while researching!) -->
  {#if researching}
    <div
      class="rounded-xl border border-primary/40 bg-sidebar-accent/35 p-3 space-y-2.5"
      aria-live="polite"
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <span class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
            <Sparkles class="h-3.5 w-3.5 animate-pulse" />
          </span>
          <div class="min-w-0">
            <p class="text-xs font-semibold text-fg truncate">
              Researching “{researchQueryLabel}”
            </p>
            <p class="text-[10px] text-muted tabular-nums">
              Live AI lookup · {researchElapsedSec.toFixed(1)}s elapsed
            </p>
          </div>
        </div>
        <button
          type="button"
          onclick={cancelResearch}
          class="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1 text-[11px] font-medium text-muted hover:border-danger/50 hover:text-danger transition cursor-pointer"
        >
          <X class="h-3 w-3" /> Cancel
        </button>
      </div>

      <!-- 4-Step Compact Live Pipeline -->
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
        {#each researchSteps as step (step.id)}
          <div
            class={`flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] transition ${
              step.status === 'running'
                ? 'border-primary/45 bg-surface/90 text-fg'
                : step.status === 'done'
                  ? 'border-success/30 bg-success/5 text-fg'
                  : step.status === 'error'
                    ? 'border-danger/35 bg-danger/5 text-danger'
                    : 'border-border/50 bg-surface/40 text-muted'
            }`}
          >
            {#if step.status === 'running'}
              <Loader2 class="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
            {:else if step.status === 'done'}
              <CheckCircle2 class="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
            {:else if step.status === 'error'}
              <XCircle class="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" />
            {:else}
              <Circle class="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-40" />
            {/if}
            <div class="min-w-0 flex-1">
              <p class="font-medium leading-tight truncate">{step.label}</p>
              <p class="text-[10px] text-muted truncate mt-0.5">{step.detail}</p>
            </div>
          </div>
        {/each}
      </div>

      <!-- Real-Time Tool Activity Feed -->
      {#if researchFeed.length > 0}
        <div class="rounded-lg border border-border/60 bg-bg/60 px-2.5 py-2 space-y-1 max-h-28 overflow-y-auto">
          {#each researchFeed as ev (ev.id)}
            <div class="flex items-start gap-1.5 text-[11px] leading-snug">
              <Globe
                class={`mt-0.5 h-3 w-3 shrink-0 ${
                  ev.kind === 'verify'
                    ? 'text-success'
                    : ev.kind === 'error'
                      ? 'text-danger'
                      : 'text-primary/80'
                }`}
              />
              <span class="font-medium text-fg shrink-0">{ev.title}:</span>
              <span class="text-muted truncate">{ev.detail}</span>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {:else if needsBrand}
    <!-- Inline 3-Way Uncertain / Needs-Brand Resolver (Zero Modal Hop!) -->
    <div class="rounded-xl border border-warning/35 bg-surface/90 p-3 space-y-2.5">
      <div class="flex items-start gap-2 text-xs">
        <AlertTriangle class="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
        <p class="text-fg/95 leading-snug">
          {#if item.clarifyingQuestion}
            {item.clarifyingQuestion}
          {:else if item.ambiguityReason}
            {item.ambiguityReason}
          {:else}
            Pick the exact brand from Pantry/Catalog, or enter the brand below so AI can pull the real nutrition label.
          {/if}
        </p>
      </div>

      <!-- Way 1: High-Contrast Quick-Pick Chips -->
      {#if loadingQuick}
        <div class="flex items-center gap-1.5 text-[11px] text-muted">
          <Loader2 class="h-3 w-3 animate-spin text-primary" /> Checking pantry & catalog matches…
        </div>
      {:else if quickMatches.length > 0}
        <div class={`flex gap-1.5 ${variant === 'mobile' ? 'overflow-x-auto pb-1 -mx-0.5 px-0.5' : 'flex-wrap'}`}>
          {#each quickMatches as match (match.product.id)}
            {@const p = match.product}
            <button
              type="button"
              disabled={saving || researching}
              onclick={() => handleSelectProduct(p)}
              class="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 text-[11px] font-medium text-fg hover:border-primary hover:bg-hover transition cursor-pointer disabled:opacity-50"
            >
              {#if match.inPantry}
                <PackageCheck class="h-3 w-3 text-success shrink-0" />
              {/if}
              <span class="max-w-[13rem] truncate">
                {p.brand ? `${p.brand} ` : ''}{p.name}
              </span>
              {#if !isPediatric}
                <span class="rounded bg-bg/70 px-1.5 py-0.5 text-[10px] font-semibold text-muted tabular-nums">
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
              class="inline-flex shrink-0 items-center gap-1 rounded-lg border border-dashed border-primary/50 bg-sidebar-accent/40 px-2.5 py-1.5 text-[11px] font-semibold text-primary cursor-pointer"
            >
              <Search class="h-3 w-3" /> Browse Catalog
            </button>
          {/if}
        </div>
      {/if}

      <!-- Way 2 & 3: Inline Brand/Detail Hint + Research Real Product Button -->
      <form
        onsubmit={(e) => {
          e.preventDefault()
          void handleResearchRealProduct()
        }}
        class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
      >
        <input
          type="text"
          bind:value={brandHint}
          disabled={researching}
          placeholder='Enter exact brand & item, e.g. "Oroweat 12 Grains & Seeds Bread"'
          class={`min-w-0 flex-1 rounded-lg border border-input bg-bg/60 px-3 text-xs text-fg placeholder:text-muted focus:border-primary focus:outline-none ${variant === 'mobile' ? 'h-10' : 'h-9'}`}
        />
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={researching || saving}
          class={variant === 'mobile' ? 'h-10 shrink-0' : 'h-9 shrink-0 px-3.5'}
        >
          <Sparkles class="h-3.5 w-3.5" /> Research Real Product
        </Button>
      </form>
    </div>
  {/if}

  {#if inlineError}
    <div class="flex items-center gap-1.5 rounded-lg border border-danger/35 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger">
      <AlertTriangle class="h-3.5 w-3.5 shrink-0" />
      <span class="break-words">{inlineError}</span>
    </div>
  {/if}
</div>
