<script lang="ts">
  import { untrack } from 'svelte'
  import { Check, Loader2, Plus, Search, Sparkles } from '@lucide/svelte'
  import { Badge, Button, ProductCard, Sheet } from '@meal-plan/ui'
  import { createFoodLog, MEAL_SLOTS } from '../_lib/api'
  import { researchMobileProduct, searchMobileProducts } from './product-api'
  import type { FoodLogItem, MealSlot, ProductCardData } from '../_lib/types'
  import {
    computeTotalsFromPerServing,
    formatTotalBanner,
    normalizeServings,
    type ServingMacros,
  } from '$lib/client/log-math'
  import ProductThumb, { productImageUrl, productServingGrams } from './ProductThumb.svelte'
  import ServingsPicker from './ServingsPicker.svelte'

  interface Props {
    open: boolean
    logDate: string
    memberId: string | null
    householdId: string | null
    mealSlot: MealSlot
    onclose: () => void
    onlogged: (log: FoodLogItem) => void
  }

  let { open, logDate, memberId, householdId, mealSlot = $bindable(), onclose, onlogged }: Props = $props()

  let query = $state('')
  let filterChip = $state<'all' | 'high_protein' | 'low_cal' | 'high_fiber'>('all')
  let results = $state<ProductCardData[]>([])
  let loading = $state(false)
  let researching = $state(false)
  let savingId = $state<string | null>(null)
  let selectedProduct = $state<ProductCardData | null>(null)
  let servings = $state(1)
  let errorMsg = $state<string | null>(null)
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let searchSeq = 0
  let researchSeq = 0
  let saveSeq = 0

  function perServingOf(prod: ProductCardData): ServingMacros {
    return computeTotalsFromPerServing(
      {
        calories: prod.calories,
        proteinG: prod.proteinG,
        carbsG: prod.carbsG,
        fatG: prod.fatG,
        fiberG: prod.fiberG,
        addedSugarG: prod.addedSugarG,
        sodiumMg: prod.sodiumMg,
        grams: productServingGrams(prod),
      },
      1,
    )
  }

  const selectedTotals = $derived(
    selectedProduct ? computeTotalsFromPerServing(perServingOf(selectedProduct), servings) : null,
  )
  const selectedBanner = $derived(
    selectedProduct && selectedTotals
      ? formatTotalBanner(selectedProduct.calories, normalizeServings(servings), selectedTotals)
      : '',
  )

  const shortQuery = $derived.by(() => {
    const trimmed = query.trim()
    return trimmed.length > 28 ? `${trimmed.slice(0, 28)}…` : trimmed
  })

  function resetState() {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    searchSeq++
    researchSeq++
    saveSeq++
    query = ''
    filterChip = 'all'
    results = []
    loading = false
    researching = false
    savingId = null
    selectedProduct = null
    servings = 1
    errorMsg = null
  }

  function handleClose() {
    resetState()
    onclose()
  }

  $effect(() => {
    if (!open) {
      untrack(() => resetState())
      return
    }
    const currentQuery = query
    const _chip = filterChip
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      void runSearch(currentQuery)
    }, currentQuery ? 200 : 10)
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer)
    }
  })

  async function runSearch(q: string) {
    const mySearchSeq = ++searchSeq
    loading = true
    errorMsg = null
    const filters =
      filterChip === 'high_protein'
        ? { minProtein: 15 }
        : filterChip === 'low_cal'
          ? { maxCal: 200 }
          : filterChip === 'high_fiber'
            ? { flag: 'high_fiber' }
            : undefined
    try {
      const res = await searchMobileProducts(q, filters)
      if (!open || mySearchSeq !== searchSeq) return
      if (res.error && res.products.length === 0) {
        errorMsg = res.error
      }
      results = res.products
    } catch (err) {
      if (!open || mySearchSeq !== searchSeq) return
      errorMsg = err instanceof Error ? err.message : 'Failed to search catalog.'
    } finally {
      if (mySearchSeq === searchSeq) {
        loading = false
      }
    }
  }

  async function handleResearch() {
    if (!query.trim()) return
    const myResearchSeq = ++researchSeq
    researching = true
    errorMsg = null
    try {
      const res = await researchMobileProduct(query.trim(), householdId ?? undefined)
      if (!open || myResearchSeq !== researchSeq) return
      if (res.products.length > 0) {
        results = [...res.products, ...results]
        selectedProduct = res.products[0]!
        servings = 1
      } else if (res.error) {
        errorMsg = res.error
      } else {
        errorMsg = res.response ?? 'Lookup finished — try searching again.'
      }
    } catch (err) {
      if (!open || myResearchSeq !== researchSeq) return
      errorMsg = err instanceof Error ? err.message : 'Product lookup failed.'
    } finally {
      if (myResearchSeq === researchSeq) {
        researching = false
      }
    }
  }

  async function quickLogProduct(prod: ProductCardData, mult = 1) {
    if (savingId !== null) return
    const mySaveSeq = ++saveSeq
    savingId = prod.id
    errorMsg = null
    const srv = normalizeServings(mult)
    // Rows store TOTALS: per-serving product values × servings.
    const totals = computeTotalsFromPerServing(perServingOf(prod), srv)
    try {
      const res = await createFoodLog({
        memberId: memberId ?? undefined,
        logDate,
        mealSlot,
        productId: prod.id,
        title: prod.brand ? `${prod.brand} ${prod.name}` : prod.name,
        captureMethod: 'db_search',
        enqueueSolidify: false,
        servings: srv,
        grams: totals.grams,
        calories: totals.calories,
        proteinG: totals.proteinG,
        carbsG: totals.carbsG,
        fatG: totals.fatG,
        fiberG: totals.fiberG,
        addedSugarG: totals.addedSugarG,
        sodiumMg: totals.sodiumMg,
      })
      if (!open || mySaveSeq !== saveSeq) return
      if (res.log) {
        onlogged(res.log)
        handleClose()
      } else {
        errorMsg = res.error ?? 'Failed to log item.'
      }
    } catch (err) {
      if (!open || mySaveSeq !== saveSeq) return
      errorMsg = err instanceof Error ? err.message : 'Failed to log item.'
    } finally {
      if (mySaveSeq === saveSeq) {
        savingId = null
      }
    }
  }
</script>

<Sheet
  {open}
  title="Search Food Catalog"
  description="Verified foods & nutrition catalog"
  padded={false}
  class="h-[88dvh]"
  onclose={handleClose}
>
  <div class="sticky top-0 z-10 border-b border-border bg-surface p-4 pb-3 space-y-3">
    <!-- Slot Selector -->
    <div class="flex flex-wrap items-center gap-1.5">
      {#each MEAL_SLOTS as slot (slot.id)}
        <button
          type="button"
          aria-pressed={mealSlot === slot.id}
          onclick={() => (mealSlot = slot.id)}
          class={`min-h-10 rounded-full px-3.5 text-xs font-medium border transition cursor-pointer ${
            mealSlot === slot.id
              ? 'bg-primary text-primary-fg border-primary'
              : 'bg-surface-raised text-muted border-border hover:text-fg'
          }`}
        >
          {slot.label}
        </button>
      {/each}
    </div>

    <!-- Search Input -->
    <div class="relative">
      <Search class="h-4 w-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
      <input
        type="search"
        bind:value={query}
        placeholder="Search by product, brand, or food..."
        class="w-full h-11 rounded-xl border border-input bg-surface-raised pl-10 pr-3 text-sm text-fg placeholder:text-muted focus:border-primary focus:outline-none"
      />
    </div>

    <!-- Quick Filter Chips -->
    <div class="flex flex-wrap items-center gap-1.5">
      {#each [
        { id: 'all', label: 'All' },
        { id: 'high_protein', label: '15g+ Protein' },
        { id: 'low_cal', label: '≤200 kcal' },
        { id: 'high_fiber', label: 'High Fiber' },
      ] as chip (chip.id)}
        <button
          type="button"
          aria-pressed={filterChip === chip.id}
          onclick={() => (filterChip = chip.id as typeof filterChip)}
          class={`min-h-10 rounded-lg px-3 text-[11px] font-medium border transition cursor-pointer ${
            filterChip === chip.id
              ? 'bg-sidebar-accent text-sidebar-accent-fg border-primary/40'
              : 'bg-surface-raised text-muted border-border'
          }`}
        >
          {chip.label}
        </button>
      {/each}
    </div>
  </div>

  <div class="p-4 space-y-2.5">
    {#if errorMsg}
      <div class="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-fg break-words">
        {errorMsg}
      </div>
    {/if}

    {#if selectedProduct}
      <div class="space-y-3">
        <button
          type="button"
          onclick={() => (selectedProduct = null)}
          class="min-h-10 text-xs font-medium text-primary hover:underline cursor-pointer"
        >
          ← Back to search results
        </button>
        <div class="flex items-center gap-3 min-w-0">
          <ProductThumb
            src={productImageUrl(selectedProduct)}
            alt={selectedProduct.name}
            size="lg"
          />
          <div class="min-w-0 flex-1">
            {#if selectedProduct.brand}
              <p class="text-[10px] font-semibold uppercase tracking-wide text-muted truncate">{selectedProduct.brand}</p>
            {/if}
            <p class="text-sm font-semibold text-fg break-words">{selectedProduct.name}</p>
            <p class="text-[11px] text-muted tabular-nums break-words">
              {selectedProduct.servingSizeText} · {Math.round(selectedProduct.calories)} kcal / serving
            </p>
          </div>
        </div>
        <ProductCard product={selectedProduct} />
        <ServingsPicker bind:servings id="m-catalog-servings" label="Servings" />
        {#if selectedBanner}
          <div class="rounded-xl border border-primary/40 bg-primary/10 p-3 text-xs font-semibold text-fg tabular-nums break-words" aria-live="polite">
            {selectedBanner}
          </div>
        {/if}
      </div>
    {:else}
      {#if loading}
        <div class="py-10 flex items-center justify-center gap-2 text-xs text-muted">
          <Loader2 class="h-4 w-4 animate-spin text-primary" /> Searching catalog...
        </div>
      {:else if results.length === 0}
        <div class="rounded-2xl border border-border bg-surface-raised p-5 text-center space-y-3">
          <p class="text-sm font-medium text-fg break-words">
            {shortQuery ? `No matches for "${shortQuery}"` : 'Type to search verified foods'}
          </p>
          <p class="text-xs text-muted">
            Can't find a product? Look it up online to add its nutrition details to your catalog.
          </p>
          {#if query.trim()}
            <Button
              variant="primary"
              size="md"
              class="max-w-full overflow-hidden"
              onclick={handleResearch}
              disabled={researching}
            >
              {#if researching}
                <Loader2 class="h-4 w-4 shrink-0 animate-spin" />
                <span class="truncate">Looking up...</span>
              {:else}
                <Sparkles class="h-4 w-4 shrink-0" />
                <span class="truncate">Look up "{shortQuery}" online</span>
              {/if}
            </Button>
          {/if}
        </div>
      {:else}
        {#each results as prod (prod.id)}
          <div class="rounded-xl border border-border bg-surface-raised p-2.5 flex items-center gap-2.5 min-w-0">
            <ProductThumb src={productImageUrl(prod)} alt={prod.name} size="sm" />
            <button
              type="button"
              onclick={() => {
                selectedProduct = prod
                servings = 1
              }}
              class="flex-1 min-w-0 min-h-11 text-left cursor-pointer"
            >
              <div class="flex items-center gap-1.5">
                {#if prod.brand}
                  <span class="text-[10px] font-semibold uppercase tracking-wide text-muted truncate">{prod.brand}</span>
                {/if}
                {#if prod.verified}
                  <Badge tone="success" class="text-[10px] py-0 shrink-0">Verified</Badge>
                {/if}
              </div>
              <p class="text-sm font-semibold text-fg truncate">{prod.name}</p>
              <p class="mt-0.5 text-[11px] text-muted tabular-nums break-words">
                {prod.servingSizeText} · <span class="font-semibold text-fg">{Math.round(prod.calories)} kcal</span> · P {prod.proteinG}g · C {prod.carbsG}g · F {prod.fatG}g
              </p>
            </button>
            <button
              type="button"
              disabled={savingId !== null}
              onclick={() => quickLogProduct(prod, 1)}
              class="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-fg hover:brightness-110 disabled:opacity-50 cursor-pointer"
              title="Quick log 1 serving"
              aria-label={`Quick log ${prod.name}`}
            >
              {#if savingId === prod.id}
                <Loader2 class="h-4 w-4 animate-spin" />
              {:else}
                <Plus class="h-5 w-5" />
              {/if}
            </button>
          </div>
        {/each}

        {#if query.trim()}
          <div class="pt-2">
            <Button
              variant="outline"
              class="w-full h-11 max-w-full overflow-hidden"
              onclick={handleResearch}
              disabled={researching}
            >
              {#if researching}
                <Loader2 class="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span class="truncate">Looking up "{shortQuery}"...</span>
              {:else}
                <Sparkles class="h-3.5 w-3.5 shrink-0 text-primary" />
                <span class="truncate">Not here? Look up "{shortQuery}" online</span>
              {/if}
            </Button>
          </div>
        {/if}
      {/if}
    {/if}
  </div>

  {#snippet footer()}
    {#if selectedProduct}
      <div class="w-full">
        <Button
          variant="primary"
          class="w-full h-12"
          disabled={savingId !== null}
          onclick={() => selectedProduct && quickLogProduct(selectedProduct, servings)}
        >
          {#if savingId === selectedProduct.id}
            <Loader2 class="h-4 w-4 animate-spin" /> Logging...
          {:else}
            <Check class="h-4 w-4" /> Log {selectedTotals?.calories ?? Math.round(selectedProduct.calories)} kcal · {servings}×
          {/if}
        </Button>
      </div>
    {/if}
  {/snippet}
</Sheet>
