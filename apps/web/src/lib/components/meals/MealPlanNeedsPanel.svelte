<script lang="ts">
  import {
    Check,
    ChevronDown,
    ChevronRight,
    Loader2,
    PackageCheck,
    Pencil,
    Plus,
    RefreshCw,
    ShoppingBasket,
    ShoppingCart,
    Trash2,
    X,
  } from '@lucide/svelte'
  import { formatCents, GROCERY_AISLES, type GroceryAisle } from '@meal-plan/domain'
  import { Badge, Button } from '@meal-plan/ui'
  import {
    api,
    type MealPlanNeedDTO,
    type MealPlanNeedsSummaryDTO,
    type NeedSourceProvenance,
    type SendMealPlanToGroceryListResponseDTO,
    type ShoppingListDTO,
  } from '$lib/client/api'
  import { appState } from '$lib/client/state.svelte'

  interface Props {
    weekStart: string
    weekEnd?: string
    compact?: boolean
    refreshKey?: number
    showSendBar?: boolean
    hideSendButton?: boolean
    onNeedsChanged?: (summary: MealPlanNeedsSummaryDTO, visibleNeededCount: number) => void
    onSentToGroceryList?: (result: SendMealPlanToGroceryListResponseDTO) => void
  }

  let {
    weekStart,
    weekEnd,
    compact = false,
    refreshKey = 0,
    showSendBar = true,
    hideSendButton = false,
    onNeedsChanged,
    onSentToGroceryList,
  }: Props = $props()

  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

  let loading = $state(true)
  let sending = $state(false)
  let addingItem = $state(false)
  let needs = $state<MealPlanNeedDTO[]>([])
  let summary = $state<MealPlanNeedsSummaryDTO>({
    totalCount: 0,
    neededCount: 0,
    haveItCount: 0,
    onListCount: 0,
    unsentNeededCount: 0,
    estimatedTotalCents: null,
  })
  let lists = $state<ShoppingListDTO[]>([])
  let selectedListId = $state<string>('__auto__')

  let hideStaples = $state(false)
  let haveItOpen = $state(false)
  let addFormOpen = $state(false)
  let hasLoadedOnce = $state(false)

  // Add extra week-level item state
  let extraName = $state('')
  let extraQty = $state('1')
  let extraUnit = $state('')
  let extraCategory = $state<GroceryAisle | ''>('')

  // Inline quantity edit state
  let editingKey = $state<string | null>(null)
  let editQty = $state('')
  let editUnit = $state('')
  let busyKeys = $state<Set<string>>(new Set())

  let fetchSeq = 0

  export async function reload(silent = false) {
    if (!weekStart) return
    const seq = ++fetchSeq
    if (!silent) loading = true
    try {
      const [needsRes, listRes] = await Promise.all([
        api.getMealPlanNeeds(weekStart, weekEnd),
        showSendBar ? api.listShoppingLists().catch(() => []) : Promise.resolve([] as ShoppingListDTO[]),
      ])
      if (seq !== fetchSeq) return
      needs = needsRes.needs
      summary = needsRes.summary
      if (showSendBar) lists = listRes
      hasLoadedOnce = true
    } catch (err) {
      if (seq !== fetchSeq) return
      appState.pushToast(err instanceof Error ? err.message : 'Could not load meal plan needs', 'danger')
    } finally {
      if (seq === fetchSeq) loading = false
    }
  }

  $effect(() => {
    void weekStart
    void weekEnd
    void refreshKey
    void reload(false)
  })

  function formatProvenance(sources: readonly NeedSourceProvenance[]): string {
    const labels = [
      ...new Set(
        sources.map((src) => {
          if (src.planDate && src.mealSlot) {
            const [y, m, d] = src.planDate.split('-').map(Number) as [number, number, number]
            const dayName = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? src.planDate
            const slotLabel = src.mealSlot.charAt(0).toUpperCase() + src.mealSlot.slice(1)
            return `${dayName} ${slotLabel}`
          }
          return src.mealTitle
        }),
      ),
    ].filter(Boolean)
    if (labels.length === 0) return ''
    if (labels.length <= 3) return labels.join(' · ')
    return `${labels.slice(0, 3).join(' · ')} +${labels.length - 3}`
  }

  function formatNeedQty(need: MealPlanNeedDTO): string {
    const q = Math.round(need.effectiveQuantity * 100) / 100
    return need.effectiveUnit ? `${q} ${need.effectiveUnit}` : `${q}`
  }

  const visibleNeeds = $derived.by(() =>
    needs.filter((n) => {
      if (hideStaples && n.isStaple) return false
      return true
    }),
  )

  const neededItems = $derived(visibleNeeds.filter((n) => n.status === 'needed'))
  const haveItItems = $derived(visibleNeeds.filter((n) => n.status === 'have_it'))
  const stapleCount = $derived(needs.filter((n) => n.isStaple).length)

  $effect(() => {
    if (!hasLoadedOnce) return
    onNeedsChanged?.(summary, neededItems.length)
  })

  const groupedNeededByAisle = $derived.by(() => {
    const map = new Map<GroceryAisle, MealPlanNeedDTO[]>()
    for (const need of neededItems) {
      const arr = map.get(need.aisle) ?? []
      arr.push(need)
      map.set(need.aisle, arr)
    }
    return GROCERY_AISLES.filter((a) => map.has(a)).map((aisle) => ({
      aisle,
      items: map.get(aisle)!,
    }))
  })

  function setBusy(needKey: string, val: boolean) {
    const next = new Set(busyKeys)
    if (val) next.add(needKey)
    else next.delete(needKey)
    busyKeys = next
  }

  async function toggleNeedStatus(need: MealPlanNeedDTO, nextStatus: 'needed' | 'have_it') {
    if (busyKeys.has(need.needKey)) return
    setBusy(need.needKey, true)
    // Optimistic update
    const prevStatus = need.status
    needs = needs.map((n) => (n.needKey === need.needKey ? { ...n, status: nextStatus } : n))
    try {
      await api.updateMealPlanNeedState({
        weekStart,
        needKey: need.needKey,
        status: nextStatus,
      })
      await reload(true)
    } catch (err) {
      needs = needs.map((n) => (n.needKey === need.needKey ? { ...n, status: prevStatus } : n))
      appState.pushToast(err instanceof Error ? err.message : 'Could not update item status', 'danger')
    } finally {
      setBusy(need.needKey, false)
    }
  }

  function startEditQty(need: MealPlanNeedDTO) {
    editingKey = need.needKey
    editQty = String(need.effectiveQuantity)
    editUnit = need.effectiveUnit ?? ''
  }

  async function saveEditQty(need: MealPlanNeedDTO) {
    const parsed = Number(editQty)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      editingKey = null
      return
    }
    setBusy(need.needKey, true)
    try {
      await api.updateMealPlanNeedState({
        weekStart,
        needKey: need.needKey,
        adjustedQuantity: Math.round(parsed * 100) / 100,
        adjustedUnit: editUnit.trim() || null,
      })
      editingKey = null
      await reload(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not update quantity', 'danger')
    } finally {
      setBusy(need.needKey, false)
    }
  }

  async function handleAddExtraItem(e: SubmitEvent) {
    e.preventDefault()
    const clean = extraName.trim()
    if (!clean || addingItem) return
    addingItem = true
    try {
      const q = Number(extraQty)
      await api.createMealPlanItem({
        weekStartDate: weekStart,
        mealPlanEntryId: null,
        name: clean,
        quantity: Number.isFinite(q) && q > 0 ? q : 1,
        unit: extraUnit.trim() || null,
        category: extraCategory || null,
      })
      extraName = ''
      extraQty = '1'
      extraUnit = ''
      extraCategory = ''
      addFormOpen = false
      appState.pushToast(`Added "${clean}" to this week’s needs`, 'success')
      await reload(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not add extra item', 'danger')
    } finally {
      addingItem = false
    }
  }

  async function handleRemoveStandaloneItem(need: MealPlanNeedDTO) {
    const itemId = need.customItemIds[0]
    if (!itemId || busyKeys.has(need.needKey)) return
    setBusy(need.needKey, true)
    try {
      await api.deleteMealPlanItem(itemId)
      appState.pushToast(`Removed "${need.name}"`, 'info')
      await reload(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not remove item', 'danger')
    } finally {
      setBusy(need.needKey, false)
    }
  }

  export async function sendToGroceryList() {
    if (sending || neededItems.length === 0) return null
    sending = true
    try {
      const res = await api.sendMealPlanToGroceryList({
        weekStart,
        endDate: weekEnd,
        listId: selectedListId === '__auto__' ? undefined : selectedListId,
        includeStaples: !hideStaples,
        includeOptional: false,
      })
      const parts: string[] = []
      if (res.addedCount > 0) parts.push(`added ${res.addedCount}`)
      if (res.updatedCount > 0) parts.push(`updated ${res.updatedCount}`)
      appState.pushToast(
        parts.length > 0
          ? `Grocery list "${res.listTitle}" (${parts.join(', ')})`
          : `Grocery list "${res.listTitle}" is up to date`,
        'success',
      )
      await reload(true)
      onSentToGroceryList?.(res)
      return res
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not build grocery list', 'danger')
      return null
    } finally {
      sending = false
    }
  }
</script>

<div class="space-y-3 text-xs">
  <!-- Summary & Quick Actions Header -->
  <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised px-3 py-2.5">
    <div class="flex flex-wrap items-center gap-2">
      <span class="inline-flex items-center gap-1.5 font-semibold text-fg">
        <ShoppingBasket class="h-4 w-4 text-primary" />
        What’s Needed
      </span>
      <Badge tone="primary">{neededItems.length} needed</Badge>
      {#if haveItItems.length > 0}
        <Badge tone="success">{haveItItems.length} have it</Badge>
      {/if}
      {#if appState.pantryEnabled && (summary.pantryCoveredCount ?? 0) > 0}
        <Badge tone="success">
          <PackageCheck class="h-3 w-3" /> {summary.pantryCoveredCount} in pantry
        </Badge>
      {/if}
      {#if summary.onListCount > 0}
        <Badge tone="neutral">{summary.onListCount} on list</Badge>
      {/if}
      {#if typeof summary.estimatedTotalCents === 'number' && summary.estimatedTotalCents > 0}
        <span class="font-semibold tabular-nums text-muted">
          Est. {formatCents(summary.estimatedTotalCents)}
        </span>
      {/if}
    </div>

    <div class="flex flex-wrap items-center gap-2">
      {#if stapleCount > 0}
        <label class="inline-flex items-center gap-1.5 text-[11px] text-muted cursor-pointer">
          <input type="checkbox" bind:checked={hideStaples} class="rounded accent-primary" />
          Hide basics ({stapleCount})
        </label>
      {/if}
      <Button
        type="button"
        size="sm"
        variant={addFormOpen ? 'primary' : 'secondary'}
        onclick={() => (addFormOpen = !addFormOpen)}
      >
        <Plus class="h-3.5 w-3.5" />
        {compact ? 'Add' : 'Add extra item'}
      </Button>
      <button
        type="button"
        onclick={() => void reload(false)}
        aria-label="Refresh needed items"
        class="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-surface text-muted hover:text-fg cursor-pointer"
      >
        <RefreshCw class={`h-3.5 w-3.5 ${loading ? 'animate-spin text-primary' : ''}`} />
      </button>
    </div>
  </div>

  <!-- Add Extra Week-Level Item Form -->
  {#if addFormOpen}
    <form
      onsubmit={handleAddExtraItem}
      class="grid grid-cols-12 gap-1.5 rounded-xl border border-primary/35 bg-surface-raised p-2.5 items-center"
    >
      <input
        type="text"
        required
        bind:value={extraName}
        placeholder="Extra item needed this week (e.g. Coffee filters, Bananas)"
        class="col-span-12 sm:col-span-5 h-8 rounded-lg border border-input bg-surface px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
      />
      <input
        type="number"
        step="any"
        min="0.01"
        bind:value={extraQty}
        aria-label="Quantity"
        class="col-span-4 sm:col-span-2 h-8 rounded-lg border border-input bg-surface px-2 text-center text-xs tabular-nums text-fg"
      />
      <input
        type="text"
        bind:value={extraUnit}
        placeholder="Unit"
        aria-label="Unit"
        class="col-span-4 sm:col-span-2 h-8 rounded-lg border border-input bg-surface px-2 text-xs text-fg"
      />
      <select
        bind:value={extraCategory}
        aria-label="Grocery aisle"
        class="col-span-4 sm:col-span-2 h-8 rounded-lg border border-input bg-surface px-1.5 text-[11px] text-fg"
      >
        <option value="">Auto aisle</option>
        {#each GROCERY_AISLES as aisle (aisle)}
          <option value={aisle}>{aisle}</option>
        {/each}
      </select>
      <Button
        type="submit"
        size="sm"
        variant="primary"
        disabled={addingItem || !extraName.trim()}
        class="col-span-12 sm:col-span-1 h-8"
      >
        {#if addingItem}
          <Loader2 class="h-3.5 w-3.5 animate-spin" />
        {:else}
          Add
        {/if}
      </Button>
    </form>
  {/if}

  <!-- Body -->
  {#if loading}
    <div class="flex items-center justify-center gap-2 py-10 text-muted">
      <Loader2 class="h-4 w-4 animate-spin text-primary" /> Calculating what’s needed this week...
    </div>
  {:else if needs.length === 0}
    <div class="rounded-xl border border-dashed border-border bg-surface-raised/40 p-6 text-center space-y-1.5">
      <p class="font-semibold text-fg">Nothing needed yet for this week</p>
      <p class="text-[11px] text-muted">
        Add a recipe or quick meal to your plan, or tap <strong>Add extra item</strong> above to track week-level groceries.
      </p>
    </div>
  {:else}
    <!-- Needed Items Grouped by Aisle -->
    {#if groupedNeededByAisle.length === 0}
      <div class="rounded-xl border border-success/30 bg-success/8 p-4 text-center text-success font-medium">
        You marked everything as “Already have for this plan”!
      </div>
    {:else}
      <div class="space-y-3 max-h-[26rem] overflow-y-auto pr-0.5">
        {#each groupedNeededByAisle as group (group.aisle)}
          <div class="rounded-xl border border-border bg-surface overflow-hidden">
            <div class="flex items-center justify-between border-b border-border/70 bg-surface-raised px-3 py-1.5">
              <span class="font-semibold text-fg">{group.aisle}</span>
              <span class="text-[10px] font-medium tabular-nums text-muted">
                {group.items.length} item{group.items.length === 1 ? '' : 's'}
              </span>
            </div>

            <ul class="divide-y divide-border/60">
              {#each group.items as need (need.needKey)}
                {@const isBusy = busyKeys.has(need.needKey)}
                {@const provenance = formatProvenance(need.sources)}
                {@const isStandaloneCustom =
                  need.customItemIds.length === 1 && need.sources.every((s) => !s.entryId)}
                <li class="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 px-3 py-2 hover:bg-hover/40 transition">
                  <div class="min-w-0 flex-1 space-y-0.5">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="font-semibold text-fg">{need.name}</span>

                      {#if editingKey === need.needKey}
                        <form
                          onsubmit={(e) => {
                            e.preventDefault()
                            void saveEditQty(need)
                          }}
                          class="inline-flex items-center gap-1"
                        >
                          <input
                            type="number"
                            step="any"
                            min="0.01"
                            bind:value={editQty}
                            aria-label="Adjusted quantity"
                            class="h-6 w-14 rounded border border-primary bg-surface-raised px-1 text-center text-[11px] tabular-nums text-fg"
                          />
                          <input
                            type="text"
                            bind:value={editUnit}
                            aria-label="Adjusted unit"
                            placeholder="unit"
                            class="h-6 w-14 rounded border border-input bg-surface-raised px-1 text-[11px] text-fg"
                          />
                          <button
                            type="submit"
                            class="inline-flex h-6 w-6 items-center justify-center rounded bg-primary text-primary-fg cursor-pointer"
                            aria-label="Save quantity"
                          >
                            <Check class="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onclick={() => (editingKey = null)}
                            class="inline-flex h-6 w-6 items-center justify-center rounded border border-border text-muted hover:text-fg cursor-pointer"
                            aria-label="Cancel edit"
                          >
                            <X class="h-3 w-3" />
                          </button>
                        </form>
                      {:else}
                        <button
                          type="button"
                          onclick={() => startEditQty(need)}
                          title="Click to adjust quantity"
                          class="inline-flex items-center gap-1 rounded-md border border-border bg-surface-raised px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-primary hover:border-primary/50 cursor-pointer"
                        >
                          <span>{formatNeedQty(need)}</span>
                          <Pencil class="h-2.5 w-2.5 opacity-60" />
                        </button>
                      {/if}

                      {#if need.onShoppingList}
                        <Badge tone="success">On list</Badge>
                      {/if}
                      {#if appState.pantryEnabled && need.inPantry}
                        <Badge tone="warning">
                          <PackageCheck class="h-2.5 w-2.5" /> In Pantry{need.pantryPercentRemaining != null ? ` · ${need.pantryPercentRemaining}%` : ''}
                        </Badge>
                      {/if}
                      {#if need.isStaple}
                        <Badge tone="neutral">Basic</Badge>
                      {/if}
                    </div>

                    {#if provenance}
                      <p class="text-[10px] text-muted truncate">For: {provenance}</p>
                    {/if}
                  </div>

                  <div class="flex items-center gap-1.5 shrink-0">
                    {#if typeof need.estimatedPriceCents === 'number' && need.estimatedPriceCents > 0}
                      <span class="text-[11px] font-medium tabular-nums text-muted">
                        {formatCents(need.estimatedPriceCents)}
                      </span>
                    {/if}
                    <button
                      type="button"
                      disabled={isBusy}
                      onclick={() => void toggleNeedStatus(need, 'have_it')}
                      class="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-surface-raised px-2 text-[11px] font-medium text-fg hover:border-success/50 hover:bg-success/10 hover:text-success transition cursor-pointer disabled:opacity-50"
                    >
                      <Check class="h-3 w-3" /> Have it
                    </button>
                    {#if isStandaloneCustom}
                      <button
                        type="button"
                        disabled={isBusy}
                        onclick={() => void handleRemoveStandaloneItem(need)}
                        aria-label={`Remove ${need.name}`}
                        class="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-danger/10 hover:text-danger transition cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 class="h-3.5 w-3.5" />
                      </button>
                    {/if}
                  </div>
                </li>
              {/each}
            </ul>
          </div>
        {/each}
      </div>
    {/if}

    <!-- Collapsible "Already have for this plan" section -->
    {#if haveItItems.length > 0}
      <div class="rounded-xl border border-border bg-surface-raised/60 overflow-hidden">
        <button
          type="button"
          onclick={() => (haveItOpen = !haveItOpen)}
          class="flex w-full items-center justify-between px-3 py-2 text-xs font-semibold text-muted hover:text-fg cursor-pointer"
        >
          <span class="flex items-center gap-1.5">
            {#if haveItOpen}
              <ChevronDown class="h-3.5 w-3.5" />
            {:else}
              <ChevronRight class="h-3.5 w-3.5" />
            {/if}
            Already have for this plan ({haveItItems.length})
          </span>
          <span class="text-[10px] font-normal">Won’t be added to grocery list</span>
        </button>

        {#if haveItOpen}
          <ul class="divide-y divide-border/50 border-t border-border/70">
            {#each haveItItems as need (need.needKey)}
              {@const isBusy = busyKeys.has(need.needKey)}
              <li class="flex items-center justify-between gap-2 px-3 py-2 opacity-80">
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <p class="truncate font-medium text-fg line-through">
                      {formatNeedQty(need)} {need.name}
                    </p>
                    {#if appState.pantryEnabled && need.inPantry}
                      <Badge tone="success">
                        <PackageCheck class="h-2.5 w-2.5" /> In Pantry{need.pantryPercentRemaining != null ? ` · ${need.pantryPercentRemaining}%` : ''}
                      </Badge>
                    {/if}
                  </div>
                  <p class="text-[10px] text-muted truncate">{need.aisle}</p>
                </div>
                <button
                  type="button"
                  disabled={isBusy}
                  onclick={() => void toggleNeedStatus(need, 'needed')}
                  class="shrink-0 rounded-lg border border-border bg-surface px-2 py-1 text-[11px] font-medium text-fg hover:border-primary hover:text-primary cursor-pointer disabled:opacity-50"
                >
                  Need it
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}
  {/if}

  <!-- Send to Grocery List Bar -->
  {#if showSendBar && needs.length > 0}
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-primary/30 bg-sidebar-accent/35 p-3">
      <label class="flex items-center gap-2 min-w-0 flex-1">
        <span class="font-semibold text-fg shrink-0">Target List:</span>
        <select
          bind:value={selectedListId}
          aria-label="Target grocery list"
          class="h-8 min-w-0 flex-1 rounded-lg border border-input bg-surface px-2.5 text-xs text-fg"
        >
          <option value="__auto__">Active list for this week (auto)</option>
          <option value="__new__">+ New list ("Groceries · Week of {weekStart}")</option>
          {#each lists.filter((l) => l.status !== 'completed') as l (l.id)}
            <option value={l.id}>{l.title}</option>
          {/each}
        </select>
      </label>

      {#if !hideSendButton}
        <Button
          type="button"
          size="sm"
          variant="primary"
          disabled={sending || loading || neededItems.length === 0}
          onclick={() => void sendToGroceryList()}
        >
          {#if sending}
            <Loader2 class="h-3.5 w-3.5 animate-spin" /> Syncing...
          {:else}
            <ShoppingCart class="h-3.5 w-3.5" /> Build / Update Grocery List ({neededItems.length})
          {/if}
        </Button>
      {/if}
    </div>
  {/if}
</div>
