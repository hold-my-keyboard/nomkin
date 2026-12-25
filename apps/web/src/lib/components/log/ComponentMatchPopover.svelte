<script lang="ts">
  import { formatCents } from '@meal-plan/domain'
  import { Badge, Button, Popover } from '@meal-plan/ui'
  import { ArrowLeftRight, CheckCircle2, Loader2, PackageCheck, Search, Sparkles } from '@lucide/svelte'
  import { appState } from '$lib/client/state.svelte'
  import {
    fmtMacro1,
    searchCatalogProductsRanked,
    type CatalogProductMatch,
    type HydratedProductPreviewDTO,
  } from '$lib/client/meal-breakdown-api'
  import ProductThumb from '$lib/components/ProductThumb.svelte'

  interface Props {
    open?: boolean
    initialQuery?: string
    candidateProductIds?: string[]
    triggerLabel?: string
    triggerTone?: 'default' | 'warning' | 'subtle'
    align?: 'start' | 'center' | 'end'
    disabled?: boolean
    isPediatric?: boolean
    onselect: (product: HydratedProductPreviewDTO) => void
    onresearch?: (query: string) => void
  }

  let {
    open = $bindable(false),
    initialQuery = '',
    candidateProductIds = [],
    triggerLabel = 'Swap Product',
    triggerTone = 'default',
    align = 'end',
    disabled = false,
    isPediatric = false,
    onselect,
    onresearch,
  }: Props = $props()

  let query = $state('')
  let results = $state<CatalogProductMatch[]>([])
  let loading = $state(false)
  let errorMsg = $state<string | null>(null)
  let searchSeq = 0
  let debounceTimer: ReturnType<typeof setTimeout> | null = null

  async function runSearch(term: string) {
    const mySeq = ++searchSeq
    loading = true
    errorMsg = null
    try {
      const matches = await searchCatalogProductsRanked(term, {
        candidateProductIds,
        includePantry: appState.pantryEnabled,
        limit: 14,
      })
      if (mySeq !== searchSeq) return
      results = matches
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
    }, 200)
  }

  function handleOpenChange(next: boolean) {
    if (next) {
      query = initialQuery
      void runSearch(initialQuery)
    } else if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
  }

  function pickProduct(prod: HydratedProductPreviewDTO) {
    open = false
    onselect(prod)
  }

  const triggerClasses = $derived(
    triggerTone === 'warning'
      ? 'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-warning/50 bg-warning/15 px-2.5 text-xs font-semibold text-warning transition hover:bg-warning/25 disabled:cursor-not-allowed disabled:opacity-50'
      : triggerTone === 'subtle'
        ? 'inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-border bg-surface px-2 text-[11px] font-medium text-fg transition hover:border-primary/50 hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50'
        : 'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-fg transition hover:border-primary/50 hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50',
  )
</script>

<Popover
  bind:open
  {align}
  {disabled}
  onopenchange={handleOpenChange}
  triggerClass={triggerClasses}
  class="w-[min(92vw,24rem)] p-0 overflow-hidden"
>
  {#snippet trigger()}
    <ArrowLeftRight class="h-3.5 w-3.5 shrink-0" />
    <span>{triggerLabel}</span>
  {/snippet}

  <div class="border-b border-border bg-surface-raised/80 p-2.5 space-y-2">
    <div class="flex items-center justify-between gap-2">
      <span class="text-[11px] font-semibold uppercase tracking-wider text-muted">
        Product Catalog
      </span>
      {#if loading}
        <Loader2 class="h-3.5 w-3.5 animate-spin text-primary" />
      {/if}
    </div>
    <div class="relative">
      <Search class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
      <input
        type="text"
        bind:value={query}
        oninput={(e) => scheduleSearch(e.currentTarget.value)}
        placeholder="Search brand or food..."
        class="h-9 w-full rounded-lg border border-input bg-surface pl-8 pr-2.5 text-xs text-fg placeholder:text-muted focus:border-primary focus:outline-none"
      />
    </div>
  </div>

  <div class="max-h-72 overflow-y-auto divide-y divide-border/70">
    {#if errorMsg}
      <p class="p-3 text-xs text-danger">{errorMsg}</p>
    {:else if loading && results.length === 0}
      <div class="flex items-center justify-center gap-2 py-8 text-xs text-muted">
        <Loader2 class="h-4 w-4 animate-spin text-primary" /> Searching product catalog…
      </div>
    {:else if results.length === 0}
      <div class="p-4 text-center space-y-2">
        <p class="text-xs text-muted">No matching active products found for “{query || 'your query'}”.</p>
        {#if onresearch}
          <Button
            size="sm"
            variant="secondary"
            onclick={() => {
              const term = query.trim() || initialQuery
              open = false
              onresearch(term)
            }}
          >
            <Sparkles class="h-3.5 w-3.5 text-primary" /> Research Real Product
          </Button>
        {/if}
      </div>
    {:else}
      {#each results as match, idx (`${match.product.id}-${idx}`)}
        {@const prod = match.product}
        <button
          type="button"
          onclick={() => pickProduct(prod)}
          class="flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition hover:bg-hover cursor-pointer"
        >
          <ProductThumb src={prod.imageUrl} alt={prod.name} size="sm" class="h-10 w-10 rounded-lg" />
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

            <p class="text-xs font-semibold text-fg leading-snug line-clamp-2">{prod.name}</p>

            <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] tabular-nums text-muted">
              <span class="truncate">
                {prod.servingSizeText || '1 serving'}
                {#if !isPediatric}
                  · <strong class="text-fg">{Math.round(prod.calories)} kcal</strong>
                {/if}
                · <span class="text-macro-protein font-medium">{fmtMacro1(prod.proteinG)}g P</span>
              </span>
              {#if match.lowestPriceCents !== null}
                <span class="shrink-0 font-semibold text-primary">
                  {formatCents(match.lowestPriceCents)}{#if match.storeChain} · {match.storeChain}{/if}
                </span>
              {/if}
            </div>
          </div>
          {#if prod.verified}
            <CheckCircle2 class="mt-0.5 h-3.5 w-3.5 shrink-0 text-success/80" />
          {/if}
        </button>
      {/each}
    {/if}
  </div>

  {#if onresearch && results.length > 0}
    <div class="border-t border-border bg-surface-raised/60 px-3 py-2 flex items-center justify-between gap-2">
      <span class="text-[11px] text-muted">Don’t see the exact brand?</span>
      <Button
        size="sm"
        variant="ghost"
        onclick={() => {
          const term = query.trim() || initialQuery
          open = false
          onresearch(term)
        }}
      >
        <Sparkles class="h-3.5 w-3.5 text-primary" /> Look up product
      </Button>
    </div>
  {/if}
</Popover>
