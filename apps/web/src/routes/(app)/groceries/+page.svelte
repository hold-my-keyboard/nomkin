<script lang="ts">
  import { onMount } from 'svelte'
  import { page } from '$app/state'
  import {
    classifyGroceryAisle,
    estimateShoppingLineTotalCents,
    formatCents,
    GROCERY_AISLES,
    type GroceryAisle,
  } from '@meal-plan/domain'
  import { sanitizeHref } from '$lib/client/markdown'
  import { buildStoreSearchDeepLink } from '@meal-plan/stores'
  import { Badge, Button, Card, Dialog } from '@meal-plan/ui'
  import {
    CalendarDays,
    Check,
    CheckCircle2,
    Copy,
    ExternalLink,
    Layers,
    Loader2,
    PackageCheck,
    Pencil,
    Plus,
    Puzzle,
    RefreshCw,
    ShoppingBasket,
    ShoppingCart,
    Store,
    Trash2,
    Wand2,
    X,
  } from '@lucide/svelte'
  import {
    api,
    type LocalStoreDTO,
    type ShoppingListDTO,
    type ShoppingListItemDTO,
  } from '$lib/client/api'
  import { appState, startOfWeekIso, todayIso } from '$lib/client/state.svelte'

  let loading = $state(true)
  let lists = $state<ShoppingListDTO[]>([])
  let stores = $state<LocalStoreDTO[]>([])
  let selectedListId = $state<string>('')

  // Grouping mode: By Aisle (default) or By Store
  let groupBy = $state<'aisle' | 'store'>('aisle')

  // Meal Plan Sync
  let syncWeekStart = $state(startOfWeekIso(todayIso()))
  let pullingFromPlan = $state(false)

  // Quick Add Bar
  let newItemName = $state('')
  let newItemQty = $state('1')
  let newItemUnit = $state('')
  let newItemAisle = $state<GroceryAisle | ''>('')
  let addingItem = $state(false)

  // New / Rename List Dialogs & Inline States
  let newListOpen = $state(false)
  let newListTitle = $state('')
  let creatingList = $state(false)
  let renamingList = $state(false)
  let renameTitle = $state('')
  let savingRename = $state(false)
  let clearingChecked = $state(false)
  let restockingPantry = $state(false)
  let optimizing = $state(false)
  let deletingList = $state(false)

  // Walmart Extension Payload Dialog
  let extModalOpen = $state(false)
  let extLoading = $state(false)
  let extPayload = $state<{
    listId: string
    listTitle?: string
    walmartItems: Array<{
      itemId: string
      name: string
      quantity: number
      storeSku?: string | null
      storeItemUrl?: string | null
      estimatedPriceCents?: number | null
    }>
  } | null>(null)

  const urlListParam = $derived(page.url.searchParams.get('list'))
  let lastHandledListParam = ''

  const activeList = $derived<ShoppingListDTO | null>(
    lists.find((l) => l.id === selectedListId) ?? lists[0] ?? null,
  )
  const approvedStores = $derived(stores.filter((s) => s.approved))

  const stats = $derived.by(() => {
    const items = activeList?.items ?? []
    const totalCount = items.length
    const checkedCount = items.filter((i) => i.checked).length
    const remainingCount = totalCount - checkedCount
    const progressPct = totalCount > 0 ? Math.round((checkedCount / totalCount) * 100) : 0
    const estimatedRemainingCents = items
      .filter((i) => !i.checked && typeof i.estimatedPriceCents === 'number' && i.estimatedPriceCents > 0)
      .reduce(
        (sum, i) =>
          sum +
          estimateShoppingLineTotalCents({
            estimatedPriceCents: i.estimatedPriceCents,
            quantity: i.quantity,
            unit: i.unit,
          }),
        0,
      )
    return { totalCount, checkedCount, remainingCount, progressPct, estimatedRemainingCents }
  })

  const groupedByAisle = $derived.by(() => {
    const items = activeList?.items ?? []
    const map = new Map<GroceryAisle, ShoppingListItemDTO[]>()
    for (const item of items) {
      const aisle = classifyGroceryAisle(item.name, item.aisle)
      const arr = map.get(aisle) ?? []
      arr.push(item)
      map.set(aisle, arr)
    }
    return GROCERY_AISLES.filter((a) => map.has(a)).map((aisle) => {
      const sorted = [...map.get(aisle)!].sort(
        (a, b) => Number(a.checked) - Number(b.checked) || a.name.localeCompare(b.name),
      )
      return {
        key: aisle,
        label: aisle,
        remaining: sorted.filter((i) => !i.checked).length,
        items: sorted,
      }
    })
  })

  const groupedByStore = $derived.by(() => {
    const items = activeList?.items ?? []
    const groups = new Map<string, { key: string; label: string; chainSlug: string; items: ShoppingListItemDTO[] }>()
    for (const item of items) {
      const st = stores.find((s) => s.id === item.assignedStoreId)
      const key = st?.id ?? 'unassigned'
      const existing = groups.get(key)
      if (existing) {
        existing.items.push(item)
      } else {
        groups.set(key, {
          key,
          label: st?.name ?? item.assignedStoreName ?? 'Any Store / Unassigned',
          chainSlug: st?.chainSlug ?? item.chainSlug ?? 'walmart',
          items: [item],
        })
      }
    }
    return [...groups.values()].map((g) => ({
      ...g,
      remaining: g.items.filter((i) => !i.checked).length,
      items: [...g.items].sort((a, b) => Number(a.checked) - Number(b.checked) || a.name.localeCompare(b.name)),
    }))
  })

  async function loadAll(preferredListId?: string) {
    loading = true
    try {
      const [lsRes, stRes] = await Promise.allSettled([api.listShoppingLists(), api.listStores()])
      if (lsRes.status === 'fulfilled') {
        lists = lsRes.value
        const target =
          preferredListId ||
          (urlListParam && lists.some((l) => l.id === urlListParam) ? urlListParam : '') ||
          (selectedListId && lists.some((l) => l.id === selectedListId) ? selectedListId : '') ||
          lists.find((l) => l.status === 'active')?.id ||
          lists[0]?.id ||
          ''
        selectedListId = target
      }
      if (stRes.status === 'fulfilled') {
        stores = stRes.value
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to load grocery lists', 'danger')
    } finally {
      loading = false
    }
  }

  onMount(() => {
    void loadAll()
  })

  $effect(() => {
    const param = urlListParam
    if (!param || param === lastHandledListParam) return
    lastHandledListParam = param
    if (lists.some((l) => l.id === param)) {
      selectedListId = param
    }
  })

  async function handleCreateList(e: SubmitEvent) {
    e.preventDefault()
    const title = newListTitle.trim() || `Groceries · Week of ${syncWeekStart}`
    if (creatingList) return
    creatingList = true
    try {
      const res = await api.createShoppingList({
        title,
        status: 'active',
        weekStartDate: syncWeekStart,
      })
      newListOpen = false
      newListTitle = ''
      appState.pushToast(`Created "${res.list.title}"`, 'success')
      await loadAll(res.list.id)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not create list', 'danger')
    } finally {
      creatingList = false
    }
  }

  function startRename() {
    if (!activeList) return
    renameTitle = activeList.title
    renamingList = true
  }

  async function saveRename(e: SubmitEvent) {
    e.preventDefault()
    if (!activeList || !renameTitle.trim() || savingRename) return
    savingRename = true
    try {
      const res = await api.updateShoppingList(activeList.id, { title: renameTitle.trim() })
      lists = lists.map((l) => (l.id === activeList.id ? { ...l, title: res.list.title } : l))
      renamingList = false
      appState.pushToast('Renamed grocery list', 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not rename list', 'danger')
    } finally {
      savingRename = false
    }
  }

  async function handleDeleteList() {
    if (!activeList || deletingList) return
    deletingList = true
    const targetId = activeList.id
    const targetTitle = activeList.title
    try {
      await api.deleteShoppingList(targetId)
      appState.pushToast(`Deleted "${targetTitle}"`, 'info')
      selectedListId = ''
      await loadAll()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not delete list', 'danger')
    } finally {
      deletingList = false
    }
  }

  async function handlePullFromMealPlan() {
    if (pullingFromPlan) return
    pullingFromPlan = true
    try {
      const res = await api.sendMealPlanToGroceryList({
        weekStart: syncWeekStart,
        listId: activeList?.id ?? '__new__',
        includeStaples: true,
        includeOptional: false,
      })
      const parts: string[] = []
      if (res.addedCount > 0) parts.push(`added ${res.addedCount}`)
      if (res.updatedCount > 0) parts.push(`updated ${res.updatedCount}`)
      appState.pushToast(
        parts.length > 0
          ? `Pulled meal plan into "${res.listTitle}" (${parts.join(', ')})`
          : `"${res.listTitle}" is already up to date with your meal plan`,
        'success',
      )
      await loadAll(res.listId)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not pull from meal plan', 'danger')
    } finally {
      pullingFromPlan = false
    }
  }

  async function handleQuickAdd(e: SubmitEvent) {
    e.preventDefault()
    const clean = newItemName.trim()
    if (!clean || addingItem) return
    addingItem = true
    try {
      let targetListId = activeList?.id
      if (!targetListId) {
        const created = await api.createShoppingList({
          title: `Groceries · Week of ${syncWeekStart}`,
          status: 'active',
          weekStartDate: syncWeekStart,
        })
        targetListId = created.list.id
        selectedListId = targetListId
      }
      const q = Number(newItemQty)
      await api.addShoppingListItem(targetListId, {
        name: clean,
        quantity: Number.isFinite(q) && q > 0 ? q : 1,
        unit: newItemUnit.trim() || undefined,
        aisle: newItemAisle || undefined,
      })
      newItemName = ''
      newItemQty = '1'
      newItemUnit = ''
      newItemAisle = ''
      await loadAll(targetListId)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not add item', 'danger')
    } finally {
      addingItem = false
    }
  }

  async function toggleItemChecked(item: ShoppingListItemDTO) {
    if (!activeList) return
    const next = !item.checked
    // Optimistic update
    lists = lists.map((l) =>
      l.id !== activeList.id
        ? l
        : { ...l, items: l.items.map((i) => (i.id === item.id ? { ...i, checked: next } : i)) },
    )
    try {
      await api.updateShoppingListItem(activeList.id, item.id, { checked: next })
    } catch (err) {
      // Revert on failure
      lists = lists.map((l) =>
        l.id !== activeList.id
          ? l
          : { ...l, items: l.items.map((i) => (i.id === item.id ? { ...i, checked: !next } : i)) },
      )
      appState.pushToast(err instanceof Error ? err.message : 'Could not update item', 'danger')
    }
  }

  async function handleDeleteItem(item: ShoppingListItemDTO) {
    if (!activeList) return
    const prev = activeList.items
    lists = lists.map((l) =>
      l.id !== activeList.id ? l : { ...l, items: l.items.filter((i) => i.id !== item.id) },
    )
    try {
      await api.deleteShoppingListItem(activeList.id, item.id)
    } catch (err) {
      lists = lists.map((l) => (l.id !== activeList.id ? l : { ...l, items: prev }))
      appState.pushToast(err instanceof Error ? err.message : 'Could not remove item', 'danger')
    }
  }

  async function handleClearChecked() {
    if (!activeList || stats.checkedCount === 0 || clearingChecked) return
    clearingChecked = true
    try {
      const res = await api.updateShoppingList(activeList.id, { action: 'clear_checked' })
      appState.pushToast(`Cleared ${res.affectedCount} checked item${res.affectedCount === 1 ? '' : 's'}`, 'info')
      await loadAll(activeList.id)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not clear checked items', 'danger')
    } finally {
      clearingChecked = false
    }
  }

  async function handleRestockToPantry() {
    if (!activeList || !appState.pantryEnabled || stats.checkedCount === 0 || restockingPantry) return
    restockingPantry = true
    try {
      const res = await api.restockPantryFromGroceryList({
        listId: activeList.id,
        clearChecked: true,
      })
      appState.pushToast(
        `Restocked ${res.restockedCount} item${res.restockedCount === 1 ? '' : 's'} to your Digital Pantry${res.clearedCount > 0 ? ' & cleared checked' : ''}`,
        'success',
      )
      await loadAll(activeList.id)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not restock pantry', 'danger')
    } finally {
      restockingPantry = false
    }
  }

  async function handleOptimizeAcrossStores() {
    if (!activeList || optimizing) return
    optimizing = true
    try {
      const res = await api.optimizeShoppingList(activeList.id)
      if (!res.ok) throw new Error(res.error ?? 'Could not optimize across stores')
      groupBy = 'store'
      appState.pushToast('Assigned items across your approved stores', 'success')
      await loadAll(activeList.id)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Store optimization failed', 'danger')
    } finally {
      optimizing = false
    }
  }

  async function triggerWalmartExtension() {
    if (!activeList) return
    extModalOpen = true
    extLoading = true
    try {
      const res = await api.getExtensionPayload(activeList.id)
      extPayload = {
        listId: res.listId,
        listTitle: res.listTitle,
        walmartItems: res.walmartItems ?? [],
      }
      if (typeof window !== 'undefined') {
        window.postMessage(
          { type: 'MEAL_PLAN_LOAD_WALMART_CART', listId: res.listId, items: res.walmartItems ?? [] },
          window.location.origin,
        )
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not build Walmart payload', 'danger')
      extModalOpen = false
    } finally {
      extLoading = false
    }
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text)
      appState.pushToast(`Copied ${label}`, 'success', 2000)
    } catch {
      appState.pushToast('Copy failed', 'warning')
    }
  }

  function itemStoreChain(item: ShoppingListItemDTO): string {
    const st = stores.find((s) => s.id === item.assignedStoreId)
    return st?.chainSlug ?? item.chainSlug ?? item.assignedChainSlug ?? 'walmart'
  }
</script>

<div class="space-y-5">
  <!-- Header & List Selector -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="min-w-0">
      <h2 class="text-xl font-bold text-fg flex items-center gap-2">
        <ShoppingBasket class="h-5 w-5 text-primary" /> Grocery Lists
      </h2>
      <p class="text-xs text-muted mt-0.5">
        Pull what’s needed from your weekly meal plan, add everyday essentials, and shop aisle by aisle.
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <a
        href="/meals"
        class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-semibold text-fg hover:bg-hover transition"
      >
        <CalendarDays class="h-3.5 w-3.5 text-primary" /> Meal Planner
      </a>
      <Button
        size="sm"
        variant="primary"
        disabled={pullingFromPlan}
        onclick={() => void handlePullFromMealPlan()}
      >
        {#if pullingFromPlan}
          <Loader2 class="h-3.5 w-3.5 animate-spin" /> Pulling...
        {:else}
          <RefreshCw class="h-3.5 w-3.5" /> Pull from Meal Plan
        {/if}
      </Button>
    </div>
  </div>

  <!-- Active List Toolbar -->
  <div data-crew-anchor="groceries">
  <Card>
    <div class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2.5">
        <div class="flex flex-wrap items-center gap-2 min-w-0 flex-1">
          {#if renamingList && activeList}
            <form onsubmit={saveRename} class="flex items-center gap-1.5 min-w-0 flex-1 max-w-md">
              <input
                type="text"
                required
                bind:value={renameTitle}
                aria-label="List title"
                class="h-8 min-w-0 flex-1 rounded-lg border border-primary bg-surface-raised px-2.5 text-xs font-semibold text-fg"
              />
              <Button type="submit" size="sm" variant="primary" disabled={savingRename}>Save</Button>
              <Button type="button" size="sm" variant="ghost" onclick={() => (renamingList = false)}>Cancel</Button>
            </form>
          {:else if lists.length > 0}
            <select
              bind:value={selectedListId}
              aria-label="Select grocery list"
              class="h-8 min-w-48 max-w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs font-semibold text-fg"
            >
              {#each lists as list (list.id)}
                <option value={list.id}>
                  {list.title} ({list.items.filter((i) => !i.checked).length} left)
                </option>
              {/each}
            </select>
            {#if activeList}
              <button
                type="button"
                onclick={startRename}
                aria-label="Rename list"
                title="Rename list"
                class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface-raised text-muted hover:text-fg cursor-pointer"
              >
                <Pencil class="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={deletingList}
                onclick={() => void handleDeleteList()}
                aria-label="Delete list"
                title="Delete list"
                class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface-raised text-muted hover:text-danger cursor-pointer disabled:opacity-50"
              >
                <Trash2 class="h-3.5 w-3.5" />
              </button>
            {/if}
          {:else}
            <span class="text-xs font-semibold text-muted">No grocery lists yet</span>
          {/if}

          <Button
            size="sm"
            variant="secondary"
            onclick={() => {
              newListTitle = `Groceries · Week of ${syncWeekStart}`
              newListOpen = true
            }}
          >
            <Plus class="h-3.5 w-3.5" /> New List
          </Button>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <!-- Grouping Toggle -->
          <div class="inline-flex rounded-lg border border-border bg-surface-raised p-0.5 text-[11px]">
            <button
              type="button"
              onclick={() => (groupBy = 'aisle')}
              class={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 cursor-pointer transition ${
                groupBy === 'aisle' ? 'bg-primary text-primary-fg font-semibold' : 'text-muted hover:text-fg'
              }`}
            >
              <Layers class="h-3 w-3" /> By Aisle
            </button>
            <button
              type="button"
              onclick={() => (groupBy = 'store')}
              class={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 cursor-pointer transition ${
                groupBy === 'store' ? 'bg-primary text-primary-fg font-semibold' : 'text-muted hover:text-fg'
              }`}
            >
              <Store class="h-3 w-3" /> By Store
            </button>
          </div>

          {#if activeList && approvedStores.length > 0}
            <Button
              size="sm"
              variant="outline"
              disabled={optimizing || stats.totalCount === 0}
              onclick={() => void handleOptimizeAcrossStores()}
            >
              {#if optimizing}
                <Loader2 class="h-3.5 w-3.5 animate-spin" /> Optimizing...
              {:else}
                <Wand2 class="h-3.5 w-3.5 text-primary" /> Optimize Across Stores
              {/if}
            </Button>
          {/if}

          {#if activeList && stats.checkedCount > 0}
            {#if appState.pantryEnabled}
              <Button
                size="sm"
                variant="secondary"
                disabled={restockingPantry || clearingChecked}
                onclick={() => void handleRestockToPantry()}
                title="Add or refill checked items in your Digital Pantry and clear them from this list"
              >
                {#if restockingPantry}
                  <Loader2 class="h-3.5 w-3.5 animate-spin" />
                {:else}
                  <PackageCheck class="h-3.5 w-3.5 text-success" />
                {/if}
                Restock to Pantry ({stats.checkedCount})
              </Button>
            {/if}
            <Button
              size="sm"
              variant="outline"
              disabled={clearingChecked || restockingPantry}
              onclick={() => void handleClearChecked()}
            >
              {#if clearingChecked}
                <Loader2 class="h-3.5 w-3.5 animate-spin" />
              {:else}
                <Trash2 class="h-3.5 w-3.5" />
              {/if}
              Clear Checked ({stats.checkedCount})
            </Button>
          {/if}

          {#if activeList && groupBy === 'store'}
            <Button size="sm" variant="secondary" onclick={() => void triggerWalmartExtension()}>
              <Puzzle class="h-3.5 w-3.5 text-primary" /> Walmart Cart
            </Button>
          {/if}
        </div>
      </div>

      <!-- Progress Bar & Stats -->
      {#if activeList && stats.totalCount > 0}
        <div class="space-y-1.5 pt-1">
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span class="font-medium text-fg tabular-nums">
              {stats.checkedCount} of {stats.totalCount} checked ({stats.progressPct}%)
            </span>
            <div class="flex items-center gap-3 text-muted tabular-nums">
              <span>{stats.remainingCount} left to grab</span>
              {#if stats.estimatedRemainingCents > 0}
                <span class="font-semibold text-primary">Est. {formatCents(stats.estimatedRemainingCents)}</span>
              {/if}
            </div>
          </div>
          <div class="h-2 w-full overflow-hidden rounded-full border border-border bg-surface-raised">
            <div
              class="h-full rounded-full bg-primary transition-all duration-300"
              style={`width: ${stats.progressPct}%`}
            ></div>
          </div>
        </div>
      {/if}

      <!-- Fast Quick-Add Bar -->
      <form onsubmit={handleQuickAdd} class="grid grid-cols-12 gap-2 pt-1 border-t border-border/70 text-xs items-center">
        <input
          type="text"
          bind:value={newItemName}
          placeholder="Quick add grocery item (e.g. Honeycrisp apples, Olive oil, Tortillas)..."
          class="col-span-12 md:col-span-5 h-9 rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
        />
        <input
          type="number"
          step="any"
          min="0.01"
          bind:value={newItemQty}
          aria-label="Quantity"
          placeholder="Qty"
          class="col-span-4 md:col-span-2 h-9 rounded-lg border border-input bg-surface-raised px-2 text-center text-xs tabular-nums text-fg"
        />
        <input
          type="text"
          bind:value={newItemUnit}
          aria-label="Unit"
          placeholder="Unit (opt.)"
          class="col-span-4 md:col-span-2 h-9 rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg"
        />
        <select
          bind:value={newItemAisle}
          aria-label="Grocery aisle"
          class="col-span-4 md:col-span-2 h-9 rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg"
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
          disabled={addingItem || !newItemName.trim()}
          class="col-span-12 md:col-span-1 h-9"
        >
          {#if addingItem}
            <Loader2 class="h-4 w-4 animate-spin" />
          {:else}
            <Plus class="h-4 w-4" /> Add
          {/if}
        </Button>
      </form>
    </div>
  </Card>
  </div>

  <!-- Grocery Items Checklist -->
  {#if loading}
    <div class="flex items-center justify-center gap-2 py-12 text-xs text-muted">
      <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading grocery lists...
    </div>
  {:else if !activeList || activeList.items.length === 0}
    <Card>
      <div class="py-10 text-center space-y-3">
        <ShoppingCart class="h-9 w-9 mx-auto text-primary/70" />
        <div class="space-y-1">
          <p class="text-sm font-bold text-fg">
            {activeList ? `“${activeList.title}” is empty` : 'No items on your grocery list yet'}
          </p>
          <p class="text-xs text-muted max-w-md mx-auto">
            Pull needed ingredients straight from your weekly meal plan, or add items manually above. Works right away — no store setup needed.
          </p>
        </div>
        <div class="flex flex-wrap items-center justify-center gap-2 pt-1">
          <Button
            size="sm"
            variant="primary"
            disabled={pullingFromPlan}
            onclick={() => void handlePullFromMealPlan()}
          >
            <RefreshCw class={`h-3.5 w-3.5 ${pullingFromPlan ? 'animate-spin' : ''}`} /> Pull from Meal Plan
          </Button>
          <a
            href="/meals"
            class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-3 text-xs font-semibold text-fg hover:bg-hover transition"
          >
            <CalendarDays class="h-3.5 w-3.5" /> Plan Meals First
          </a>
        </div>
      </div>
    </Card>
  {:else}
    {@const groups = groupBy === 'aisle' ? groupedByAisle : groupedByStore}
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {#each groups as group (group.key)}
        <Card padded={false} bodyClass="divide-y divide-border/70">
          {#snippet header()}
            <div class="flex items-center gap-2">
              {#if groupBy === 'store'}
                <Store class="h-4 w-4 text-primary" />
              {:else}
                <ShoppingBasket class="h-4 w-4 text-primary" />
              {/if}
              <h3 class="text-xs font-bold uppercase tracking-wide text-fg">{group.label}</h3>
            </div>
          {/snippet}

          {#snippet actions()}
            <Badge tone={group.remaining === 0 ? 'success' : 'neutral'}>
              {group.remaining === 0 ? 'All checked' : `${group.remaining} left`}
            </Badge>
          {/snippet}

          {#each group.items as item (item.id)}
            {@const chain = itemStoreChain(item)}
            {@const deepLink = item.storeItemUrl || buildStoreSearchDeepLink(chain, item.name, item.storeSku)}
            <div class={`flex items-center gap-2 px-3 py-2.5 transition ${item.checked ? 'bg-surface-raised/50 opacity-75' : 'hover:bg-hover/40'}`}>
              <button
                type="button"
                onclick={() => void toggleItemChecked(item)}
                aria-pressed={item.checked}
                class="flex flex-1 min-w-0 items-center gap-3 text-left cursor-pointer"
              >
                <span
                  class={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                    item.checked
                      ? 'border-success bg-success text-primary-fg'
                      : 'border-input bg-surface-raised'
                  }`}
                >
                  {#if item.checked}
                    <Check class="h-3.5 w-3.5 stroke-[3]" />
                  {/if}
                </span>

                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class={`text-xs font-semibold ${item.checked ? 'line-through text-muted' : 'text-fg'}`}>
                      {item.name}
                    </span>
                    <span class="rounded border border-border bg-surface-raised px-1.5 py-0.25 text-[10px] font-semibold tabular-nums text-primary">
                      {item.quantity}{item.unit ? ` ${item.unit}` : ''}
                    </span>
                    {#if groupBy === 'store' && item.aisle}
                      <Badge tone="neutral">{item.aisle}</Badge>
                    {:else if groupBy === 'aisle' && item.assignedStoreName}
                      <Badge tone="neutral">{item.assignedStoreName}</Badge>
                    {/if}
                  </div>
                  {#if item.notes}
                    <p class="mt-0.5 text-[11px] text-muted truncate">{item.notes}</p>
                  {/if}
                </div>
              </button>

              <div class="flex items-center gap-1.5 shrink-0 text-xs">
                {#if typeof item.estimatedPriceCents === 'number' && item.estimatedPriceCents > 0}
                  <span class="font-semibold tabular-nums text-fg">
                    {formatCents(item.estimatedPriceCents * Math.max(1, item.quantity))}
                  </span>
                {/if}
                {#if groupBy === 'store' || item.storeItemUrl || approvedStores.length > 0}
                  <a
                    href={deepLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Search at store"
                    aria-label={`Search ${item.name} at store`}
                    class="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-surface text-muted hover:text-primary"
                  >
                    <ExternalLink class="h-3 w-3" />
                  </a>
                {/if}
                <button
                  type="button"
                  onclick={() => void handleDeleteItem(item)}
                  aria-label={`Remove ${item.name}`}
                  class="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:text-danger cursor-pointer"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          {/each}
        </Card>
      {/each}
    </div>
  {/if}
</div>

<!-- Create New Grocery List Dialog -->
<Dialog
  bind:open={newListOpen}
  onclose={() => (newListOpen = false)}
  size="sm"
  title="Create Grocery List"
  description="Start a dedicated grocery list for this week or any shopping run."
>
  <form id="new-grocery-list-form" onsubmit={handleCreateList} class="space-y-3 text-xs">
    <label class="block space-y-1">
      <span class="font-medium text-fg">List Title</span>
      <input
        type="text"
        required
        bind:value={newListTitle}
        placeholder="e.g. Groceries · Week of 2026-12-14"
        class="h-9 w-full rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
      />
    </label>
  </form>

  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={() => (newListOpen = false)}>Cancel</Button>
    <Button type="submit" form="new-grocery-list-form" size="sm" variant="primary" disabled={creatingList}>
      {#if creatingList}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Creating...
      {:else}
        Create List
      {/if}
    </Button>
  {/snippet}
</Dialog>

<!-- Walmart Companion Extension Payload Dialog -->
<Dialog
  bind:open={extModalOpen}
  onclose={() => (extModalOpen = false)}
  size="md"
  title="Load Walmart Cart via Companion Extension"
  description="Runs inside your own logged-in Walmart.com browser tab — zero credential sharing."
>
  {#if extLoading}
    <p class="py-8 text-center text-xs text-muted flex items-center justify-center gap-2">
      <Loader2 class="h-4 w-4 animate-spin text-primary" /> Building Walmart extension payload...
    </p>
  {:else if extPayload}
    <div class="space-y-3 text-xs">
      <div class="rounded-xl border border-success/35 bg-success/10 p-3 flex items-start gap-2">
        <CheckCircle2 class="h-4 w-4 text-success shrink-0 mt-0.5" />
        <div class="space-y-1 min-w-0">
          <p class="font-semibold text-fg">Extension payload ready ({extPayload.walmartItems.length} Walmart items)</p>
          <p class="text-muted">Open the Nomkin Companion Extension popup in Chrome/Edge and paste this List ID:</p>
        </div>
      </div>

      <div class="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-raised px-3 py-2 font-mono text-[11px]">
        <span class="min-w-0 flex-1 truncate text-fg">{extPayload.listId}</span>
        <Button size="sm" variant="secondary" class="shrink-0" onclick={() => copyText(extPayload!.listId, 'List ID')}>
          <Copy class="h-3 w-3" /> Copy ID
        </Button>
      </div>

      {#if extPayload.walmartItems.length > 0}
        <div class="max-h-52 overflow-y-auto divide-y divide-border rounded-xl border border-border bg-surface-raised px-3">
          {#each extPayload.walmartItems as item (item.itemId)}
            {@const safeStoreUrl = sanitizeHref(item.storeItemUrl)}
            <div class="flex items-center justify-between gap-2 py-2">
              <span class="min-w-0 truncate font-medium text-fg">{item.quantity}× {item.name}</span>
              {#if safeStoreUrl}
                <a href={safeStoreUrl} target="_blank" rel="noopener noreferrer" class="text-primary hover:underline inline-flex items-center gap-1 shrink-0">
                  Open <ExternalLink class="h-3 w-3" />
                </a>
              {/if}
            </div>
          {/each}
        </div>
      {:else}
        <p class="text-muted">No items are currently assigned to Walmart. Click “Optimize Across Stores” first if you have an approved Walmart store.</p>
      {/if}
    </div>
  {/if}

  {#snippet footer()}
    <Button type="button" size="sm" variant="primary" onclick={() => (extModalOpen = false)}>Done</Button>
  {/snippet}
</Dialog>
