<script lang="ts">
  import { formatCents } from '@meal-plan/domain'
  import { Badge, Button, Sheet } from '@meal-plan/ui'
  import {
    CheckCircle2,
    Loader2,
    PackageCheck,
    Plus,
    Search,
    Sparkles,
  } from '@lucide/svelte'
  import {
    addLogItem,
    fmtMacro1,
    researchLogItem,
    searchCatalogProductsRanked,
    updateLogItem,
    type CatalogProductMatch,
    type FoodLogWithItemsDTO,
    type HydratedFoodLogItemDTO,
    type HydratedProductPreviewDTO,
  } from '$lib/client/meal-breakdown-api'
  import { useMobileShell } from '../_lib/context.svelte'
  import { researchMobileProduct } from './product-api'
  import ProductThumb from '$lib/components/ProductThumb.svelte'

  interface Props {
    open?: boolean
    logId: string
    mode: 'swap' | 'add'
    targetItem?: HydratedFoodLogItemDTO | null
    isPediatric?: boolean
    onclose: () => void
    onUpdated: (log: FoodLogWithItemsDTO) => void
  }

  let {
    open = $bindable(false),
    logId,
    mode = 'add',
    targetItem = null,
    isPediatric = false,
    onclose,
    onUpdated,
  }: Props = $props()

  const shell = useMobileShell()

  let query = $state('')
  let results = $state<CatalogProductMatch[]>([])
  let loading = $state(false)
  let applyingId = $state<string | null>(null)
  let researching = $state(false)
  let addingManual = $state(false)
  let showManualForm = $state(false)
  let manualQty = $state('1')
  let manualUnit = $state('serving')
  let manualCalories = $state('')
  let errorMsg = $state<string | null>(null)
  let statusNote = $state<string | null>(null)

  let searchSeq = 0
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let openedKey = ''

  async function runSearch(term: string) {
    const mySeq = ++searchSeq
    loading = true
    errorMsg = null
    try {
      const list = await searchCatalogProductsRanked(term, {
        candidateProductIds: mode === 'swap' ? (targetItem?.candidateProductIds ?? []) : [],
        includePantry: shell.pantryEnabled,
        limit: 16,
      })
      if (mySeq !== searchSeq) return
      results = list
    } catch (err) {
      if (mySeq !== searchSeq) return
      errorMsg = err instanceof Error ? err.message : 'Search failed'
    } finally {
      if (mySeq === searchSeq) loading = false
    }
  }

  function scheduleSearch(term: string) {
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      void runSearch(term)
    }, 220)
  }

  $effect(() => {
    if (!open) {
      openedKey = ''
      if (debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
      return
    }
    const key = `${mode}:${targetItem?.id ?? 'new'}`
    if (openedKey === key) return
    openedKey = key
    query = mode === 'swap' ? (targetItem?.name ?? '') : ''
    errorMsg = null
    statusNote = null
    showManualForm = false
    manualQty = '1'
    manualUnit = 'serving'
    manualCalories = ''
    void runSearch(query)
  })

  function closeSheet() {
    open = false
    onclose()
  }

  async function selectProduct(prod: HydratedProductPreviewDTO) {
    if (applyingId || researching) return
    applyingId = prod.id
    errorMsg = null
    try {
      const displayName = prod.brand ? `${prod.brand} ${prod.name}` : prod.name
      if (mode === 'swap' && targetItem) {
        const res = await updateLogItem(logId, targetItem.id, {
          productId: prod.id,
          clearAmbiguity: true,
          recalculateFromProduct: true,
        })
        onUpdated(res.log)
      } else {
        const res = await addLogItem(logId, {
          productId: prod.id,
          name: displayName,
          quantity: 1,
          unit: 'serving',
        })
        onUpdated(res.log)
      }
      closeSheet()
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not apply product'
    } finally {
      applyingId = null
    }
  }

  async function handleResearchRealProduct() {
    const term = query.trim() || targetItem?.name || ''
    if (!term || researching || applyingId) return
    researching = true
    errorMsg = null
    statusNote = null
    try {
      if (mode === 'swap' && targetItem) {
        const res = await researchLogItem(logId, targetItem.id, {
          query: targetItem.name,
          brandHint: term !== targetItem.name ? term : undefined,
        })
        onUpdated(res.log)
        if (res.matched) {
          closeSheet()
          return
        }
        statusNote = res.warning ?? 'No exact match found yet — try adding a brand name.'
      } else {
        const res = await researchMobileProduct(term)
        if (res.error && res.products.length === 0) {
          errorMsg = res.error
          return
        }
        const first = res.products[0]
        if (first?.id) {
          const added = await addLogItem(logId, {
            productId: first.id,
            name: first.brand ? `${first.brand} ${first.name}` : first.name,
            quantity: 1,
            unit: 'serving',
          })
          onUpdated(added.log)
          closeSheet()
          return
        }
        statusNote = 'No verified product card returned yet — try refining your search.'
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Product research failed'
    } finally {
      researching = false
    }
  }

  async function handleQuickManualAdd(e: SubmitEvent) {
    e.preventDefault()
    const cleanName = query.trim()
    if (!cleanName || addingManual) return
    addingManual = true
    errorMsg = null
    try {
      const qty = Math.max(0.1, Number(manualQty) || 1)
      const calVal =
        manualCalories.trim() !== '' && Number.isFinite(Number(manualCalories))
          ? Math.max(0, Number(manualCalories))
          : undefined
      const res = await addLogItem(logId, {
        name: cleanName,
        quantity: qty,
        unit: manualUnit.trim() || 'serving',
        ...(calVal !== undefined ? { calories: Math.round(calVal) } : {}),
        enrichmentStatus: calVal !== undefined ? 'estimated' : 'needs_confirm',
        isAmbiguous: calVal === undefined,
      })
      onUpdated(res.log)
      closeSheet()
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not add ingredient'
    } finally {
      addingManual = false
    }
  }
</script>

<Sheet
  bind:open
  title={mode === 'swap' ? `Match Product` : 'Add Ingredient'}
  description={mode === 'swap' && targetItem ? `Pick a real product for “${targetItem.name}”` : 'Pick from Catalog or AI Research'}
  onclose={onclose}
  bodyClass="space-y-3"
>
  <!-- Search + Research Bar -->
  <form
    onsubmit={(e) => {
      e.preventDefault()
      void handleResearchRealProduct()
    }}
    class="space-y-2"
  >
    <div class="relative">
      <Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
      <input
        type="text"
        bind:value={query}
        oninput={(e) => scheduleSearch(e.currentTarget.value)}
        placeholder='Search or type brand, e.g. "Mission Carb Balance tortilla"...'
        class="h-11 w-full rounded-xl border border-input bg-surface-raised pl-9 pr-3 text-sm text-fg placeholder:text-muted focus:border-primary focus:outline-none"
      />
    </div>

    <div class="flex flex-wrap gap-2">
      <Button
        type="submit"
        size="sm"
        variant="primary"
        class="flex-1 h-10"
        disabled={researching || (!query.trim() && !targetItem?.name)}
      >
        {#if researching}
          <Loader2 class="h-4 w-4 animate-spin" /> Researching…
        {:else}
          <Sparkles class="h-4 w-4" /> Research Real Product
        {/if}
      </Button>

      {#if mode === 'add'}
        <Button
          type="button"
          size="sm"
          variant={showManualForm ? 'secondary' : 'outline'}
          class="h-10"
          onclick={() => (showManualForm = !showManualForm)}
        >
          <Plus class="h-4 w-4" /> Manual
        </Button>
      {/if}
    </div>
  </form>

  {#if showManualForm && mode === 'add'}
    <form onsubmit={handleQuickManualAdd} class="rounded-xl border border-primary/35 bg-surface-raised p-3 space-y-2.5 text-xs">
      <p class="font-semibold text-fg">Quick Manual Ingredient</p>
      <p class="text-[11px] text-muted">Uses the search text above as the ingredient name.</p>
      <div class="grid grid-cols-3 gap-2">
        <label class="space-y-1">
          <span class="text-[10px] text-muted">Qty</span>
          <input
            type="number"
            inputmode="decimal"
            step="any"
            min="0.1"
            bind:value={manualQty}
            class="h-10 w-full rounded-lg border border-input bg-surface px-2.5 text-sm text-fg tabular-nums"
          />
        </label>
        <label class="space-y-1">
          <span class="text-[10px] text-muted">Unit</span>
          <input
            type="text"
            bind:value={manualUnit}
            placeholder="serving"
            class="h-10 w-full rounded-lg border border-input bg-surface px-2.5 text-sm text-fg"
          />
        </label>
        <label class="space-y-1">
          <span class="text-[10px] text-muted">{isPediatric ? 'Optional' : 'kcal (opt)'}</span>
          <input
            type="number"
            inputmode="numeric"
            min="0"
            bind:value={manualCalories}
            placeholder="auto"
            class="h-10 w-full rounded-lg border border-input bg-surface px-2.5 text-sm text-fg tabular-nums"
          />
        </label>
      </div>
      <Button type="submit" variant="primary" class="w-full h-10" disabled={addingManual || !query.trim()}>
        {#if addingManual}<Loader2 class="h-4 w-4 animate-spin" />{:else}<Plus class="h-4 w-4" />{/if}
        Add “{query.trim() || 'ingredient'}”
      </Button>
    </form>
  {/if}

  {#if errorMsg}
    <p class="rounded-xl border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger break-words">{errorMsg}</p>
  {/if}

  {#if statusNote}
    <p class="rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning break-words">{statusNote}</p>
  {/if}

  <!-- Ranked Catalog Results -->
  <div class="space-y-2">
    <div class="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted">
      <span>Catalog Matches</span>
      {#if loading}<Loader2 class="h-3.5 w-3.5 animate-spin text-primary" />{/if}
    </div>

    {#if loading && results.length === 0}
      <div class="flex items-center justify-center gap-2 py-8 text-xs text-muted">
        <Loader2 class="h-4 w-4 animate-spin text-primary" /> Searching Catalog…
      </div>
    {:else if results.length === 0}
      <div class="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted">
        No matching products in Catalog yet. Tap <strong>Research Real Product</strong> above to look it up with AI.
      </div>
    {:else}
      <div class="divide-y divide-border rounded-2xl border border-border bg-surface-raised overflow-hidden">
        {#each results as match (match.product.id)}
          {@const prod = match.product}
          {@const busy = applyingId === prod.id}
          <button
            type="button"
            disabled={Boolean(applyingId) || researching}
            onclick={() => selectProduct(prod)}
            class="flex w-full items-start gap-3 px-3 py-3 text-left transition hover:bg-hover active:bg-hover/80 cursor-pointer disabled:opacity-60"
          >
            <ProductThumb src={prod.imageUrl} alt={prod.name} size="sm" class="h-11 w-11 rounded-lg shrink-0" />
            <div class="min-w-0 flex-1 space-y-0.5">
              <div class="flex flex-wrap items-center gap-1">
                {#if prod.brand}
                  <span class="text-[10px] font-semibold uppercase tracking-wide text-muted truncate max-w-[10rem]">
                    {prod.brand}
                  </span>
                {/if}
                {#if match.inPantry}
                  <Badge tone="success" class="px-1.5 py-0 text-[10px]">
                    <PackageCheck class="h-2.5 w-2.5" /> In Pantry{match.pantryPercentRemaining != null ? ` · ${match.pantryPercentRemaining}%` : ''}
                  </Badge>
                {:else if match.isCandidate}
                  <Badge tone="primary" class="px-1.5 py-0 text-[10px]">Suggested</Badge>
                {/if}
              </div>

              <p class="text-sm font-semibold text-fg leading-snug line-clamp-2">{prod.name}</p>

              <div class="flex flex-wrap items-center justify-between gap-x-2 text-[11px] tabular-nums text-muted">
                <span>
                  {prod.servingSizeText || '1 serving'}
                  {#if !isPediatric}
                    · <strong class="text-fg">{Math.round(prod.calories)} kcal</strong>
                  {/if}
                  · <span class="font-medium text-macro-protein">{fmtMacro1(prod.proteinG)}g P</span>
                </span>
                {#if match.lowestPriceCents !== null}
                  <span class="font-semibold text-primary">
                    {formatCents(match.lowestPriceCents)}
                  </span>
                {/if}
              </div>
            </div>

            <div class="shrink-0 self-center">
              {#if busy}
                <Loader2 class="h-4 w-4 animate-spin text-primary" />
              {:else if prod.verified}
                <CheckCircle2 class="h-4 w-4 text-success/80" />
              {:else}
                <Plus class="h-4 w-4 text-primary" />
              {/if}
            </div>
          </button>
        {/each}
      </div>
    {/if}
  </div>
</Sheet>
