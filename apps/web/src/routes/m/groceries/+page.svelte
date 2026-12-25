<script lang="ts">
  import { onMount } from 'svelte'
  import { page } from '$app/state'
  import { classifyGroceryAisle, GROCERY_AISLES, type GroceryAisle } from '@meal-plan/domain'
  import {
    CalendarDays,
    Check,
    ExternalLink,
    Loader2,
    PackageCheck,
    Plus,
    RefreshCw,
    ShoppingBasket,
    Sparkles,
    Trash2,
  } from '@lucide/svelte'
  import { Badge, Button, Card, Select, Tabs, VoiceInput, type SelectOption, type TabItem } from '@meal-plan/ui'
  import { buildStoreSearchDeepLink } from '@meal-plan/stores'
  import { api as webApi } from '$lib/client/api'
  import { startOfWeekIso, todayIso } from '$lib/client/state.svelte'
  import {
    addShoppingListItem,
    createShoppingList,
    deleteShoppingListItem,
    fetchShoppingLists,
    fetchStores,
    optimizeShoppingList,
    updateShoppingListItem,
  } from '../_lib/api'
  import { useMobileShell } from '../_lib/context.svelte'
  import type { MobileShoppingItem, MobileShoppingList, MobileStore } from '../_lib/types'

  const shell = useMobileShell()
  const aisleOrder = new Map<GroceryAisle, number>(GROCERY_AISLES.map((a, idx) => [a, idx]))

  let stores = $state<MobileStore[]>([])
  let lists = $state<MobileShoppingList[]>([])
  let activeListId = $state<string>('')
  let selectedStoreFilter = $state<string>('all')

  let newItemText = $state('')
  let addingItem = $state(false)
  let creatingList = $state(false)
  let optimizing = $state(false)
  let pullingPlan = $state(false)
  let clearingChecked = $state(false)
  let restockingPantry = $state(false)
  let loading = $state(true)
  let errorMsg = $state<string | null>(null)
  let feedbackMsg = $state<string | null>(null)

  const urlListParam = $derived(page.url.searchParams.get('list'))
  let lastHandledListParam = ''

  const activeList = $derived<MobileShoppingList | null>(
    lists.find((l) => l.id === activeListId) ?? lists[0] ?? null,
  )

  const approvedStores = $derived(stores.filter((s) => s.approved))

  const storeById = $derived.by(() => {
    const map = new Map<string, MobileStore>()
    for (const s of stores) map.set(s.id, s)
    return map
  })

  function inferAisle(item: MobileShoppingItem): GroceryAisle {
    return classifyGroceryAisle(item.name, item.aisle)
  }

  function resolveStoreInfo(item: MobileShoppingItem): { id: string | null; name: string; chainSlug: string } {
    if (item.assignedStoreId) {
      const store = storeById.get(item.assignedStoreId)
      if (store) return { id: store.id, name: store.name, chainSlug: store.chainSlug }
    }
    if (item.assignedStoreName || item.assignedChainSlug) {
      return {
        id: item.assignedStoreId ?? item.assignedChainSlug ?? null,
        name: item.assignedStoreName ?? item.assignedChainSlug ?? 'Store',
        chainSlug: item.assignedChainSlug ?? 'walmart',
      }
    }
    return { id: null, name: 'Unassigned', chainSlug: 'walmart' }
  }

  // Filter tabs show All + Approved Stores (+ Unassigned if assigned items exist)
  const storeTabs = $derived.by(() => {
    const items = activeList?.items ?? []
    const tabs: Array<{ id: string; label: string; count: number; chainSlug?: string }> = [
      { id: 'all', label: 'All', count: items.length },
    ]
    const seen = new Set<string>()
    for (const store of approvedStores) {
      seen.add(store.id)
      const count = items.filter((i) => i.assignedStoreId === store.id || i.assignedChainSlug === store.chainSlug).length
      tabs.push({ id: store.id, label: store.name, count, chainSlug: store.chainSlug })
    }
    for (const item of items) {
      if (item.assignedStoreId && !seen.has(item.assignedStoreId)) {
        seen.add(item.assignedStoreId)
        const info = resolveStoreInfo(item)
        const count = items.filter((i) => i.assignedStoreId === item.assignedStoreId).length
        tabs.push({ id: item.assignedStoreId, label: info.name, count, chainSlug: info.chainSlug })
      }
    }
    const unassignedCount = items.filter((i) => !i.assignedStoreId && !i.assignedChainSlug).length
    if (unassignedCount > 0 && tabs.length > 1) {
      tabs.push({ id: 'unassigned', label: 'Unassigned', count: unassignedCount })
    }
    return tabs
  })

  const listOptions = $derived<SelectOption[]>(
    lists.map((l) => ({ value: l.id, label: l.title })),
  )

  const storeTabItems = $derived<TabItem[]>(
    storeTabs.map((t) => ({ value: t.id, label: t.label, badge: t.count })),
  )

  const filteredItems = $derived.by<MobileShoppingItem[]>(() => {
    const items = activeList?.items ?? []
    if (selectedStoreFilter === 'all') return items
    if (selectedStoreFilter === 'unassigned') {
      return items.filter((i) => !i.assignedStoreId && !i.assignedChainSlug)
    }
    const targetStore = storeById.get(selectedStoreFilter)
    return items.filter(
      (i) =>
        i.assignedStoreId === selectedStoreFilter ||
        (targetStore && i.assignedChainSlug === targetStore.chainSlug),
    )
  })

  const aisleGroups = $derived.by(() => {
    const map = new Map<GroceryAisle, MobileShoppingItem[]>()
    for (const item of filteredItems) {
      const aisle = inferAisle(item)
      const arr = map.get(aisle) ?? []
      arr.push(item)
      map.set(aisle, arr)
    }
    return [...map.entries()]
      .map(([aisle, items]) => {
        const sorted = [...items].sort((a, b) => Number(a.checked) - Number(b.checked))
        const remaining = sorted.filter((i) => !i.checked).length
        return { aisle, items: sorted, remaining }
      })
      .sort((a, b) => {
        if (a.remaining === 0 && b.remaining > 0) return 1
        if (b.remaining === 0 && a.remaining > 0) return -1
        return (aisleOrder.get(a.aisle) ?? 999) - (aisleOrder.get(b.aisle) ?? 999)
      })
  })

  const stats = $derived.by(() => {
    let totalCents = 0
    let checkedCents = 0
    let checkedCount = 0
    for (const item of filteredItems) {
      const lineCents = (item.estimatedPriceCents ?? 0) * Math.max(1, item.quantity)
      totalCents += lineCents
      if (item.checked) {
        checkedCount += 1
        checkedCents += lineCents
      }
    }
    const totalCount = filteredItems.length
    const progressPct = totalCount > 0 ? Math.round((checkedCount / totalCount) * 100) : 0
    return {
      totalCents,
      checkedCents,
      remainingCents: Math.max(0, totalCents - checkedCents),
      checkedCount,
      totalCount,
      progressPct,
    }
  })

  function formatMoney(cents: number): string {
    return `$${(cents / 100).toFixed(2)}`
  }

  function deepLinkForItem(item: MobileShoppingItem): string {
    if (item.storeItemUrl && /^https?:\/\//i.test(item.storeItemUrl)) {
      return item.storeItemUrl
    }
    const storeInfo = resolveStoreInfo(item)
    return buildStoreSearchDeepLink(storeInfo.chainSlug, item.name, item.storeSku)
  }

  const GROCERY_CACHE_KEY = 'nomkin:m-groceries-cache:v1'
  const GROCERY_PENDING_KEY = 'nomkin:m-groceries-pending:v1'

  interface PendingCheckOp {
    listId: string
    itemId: string
    checked: boolean
  }

  function readCachedGroceries(): { lists: MobileShoppingList[]; stores: MobileStore[] } | null {
    if (typeof window === 'undefined') return null
    try {
      const raw = window.localStorage.getItem(GROCERY_CACHE_KEY)
      return raw ? (JSON.parse(raw) as { lists: MobileShoppingList[]; stores: MobileStore[] }) : null
    } catch {
      return null
    }
  }

  function writeCachedGroceries(nextLists: MobileShoppingList[], nextStores: MobileStore[]) {
    if (typeof window === 'undefined') return
    try {
      window.localStorage.setItem(GROCERY_CACHE_KEY, JSON.stringify({ lists: nextLists, stores: nextStores }))
    } catch {
      // ignore storage quota errors
    }
  }

  function readPendingOps(): PendingCheckOp[] {
    if (typeof window === 'undefined') return []
    try {
      const raw = window.localStorage.getItem(GROCERY_PENDING_KEY)
      return raw ? (JSON.parse(raw) as PendingCheckOp[]) : []
    } catch {
      return []
    }
  }

  function writePendingOps(ops: PendingCheckOp[]) {
    if (typeof window === 'undefined') return
    try {
      window.localStorage.setItem(GROCERY_PENDING_KEY, JSON.stringify(ops))
    } catch {
      // ignore storage quota errors
    }
  }

  async function flushPendingChecks() {
    if (!shell.online) return
    const pending = readPendingOps()
    if (pending.length === 0) return
    const remaining: PendingCheckOp[] = []
    for (const op of pending) {
      const res = await updateShoppingListItem(op.listId, op.itemId, { checked: op.checked })
      if (!res.item) remaining.push(op)
    }
    writePendingOps(remaining)
  }

  async function loadAll(preferredListId?: string) {
    loading = true
    errorMsg = null
    const cached = readCachedGroceries()
    if (cached && lists.length === 0) {
      lists = cached.lists
      stores = cached.stores
    }
    if (!shell.online) {
      loading = false
      if (lists.length > 0 && !activeListId) {
        activeListId = lists[0]!.id
      }
      return
    }
    await flushPendingChecks()
    const [storesRes, listsRes] = await Promise.all([fetchStores(), fetchShoppingLists()])
    loading = false
    if (listsRes.lists.length > 0 || storesRes.stores.length > 0) {
      stores = storesRes.stores
      lists = listsRes.lists
      writeCachedGroceries(listsRes.lists, storesRes.stores)
    }
    const targetId =
      preferredListId ||
      (urlListParam && lists.some((l) => l.id === urlListParam) ? urlListParam : '') ||
      (activeListId && lists.some((l) => l.id === activeListId) ? activeListId : '') ||
      lists.find((l) => l.status === 'active')?.id ||
      lists[0]?.id ||
      ''
    if (targetId) activeListId = targetId
    if (listsRes.error && lists.length === 0) {
      errorMsg = listsRes.error
    }
  }

  onMount(() => {
    void loadAll()
  })

  $effect(() => {
    if (shell.online && readPendingOps().length > 0) {
      void flushPendingChecks().then(() => loadAll())
    }
  })

  $effect(() => {
    const param = urlListParam
    if (!param || param === lastHandledListParam) return
    lastHandledListParam = param
    if (lists.some((l) => l.id === param)) {
      activeListId = param
    }
  })

  async function handleToggleCheck(item: MobileShoppingItem) {
    if (!activeList) return
    const nextChecked = !item.checked
    lists = lists.map((l) =>
      l.id !== activeList.id
        ? l
        : {
            ...l,
            items: l.items.map((i) => (i.id === item.id ? { ...i, checked: nextChecked } : i)),
          },
    )
    writeCachedGroceries(lists, stores)
    if (!shell.online) {
      const nextOps = [
        ...readPendingOps().filter((op) => !(op.listId === activeList.id && op.itemId === item.id)),
        { listId: activeList.id, itemId: item.id, checked: nextChecked },
      ]
      writePendingOps(nextOps)
      return
    }
    const res = await updateShoppingListItem(activeList.id, item.id, { checked: nextChecked })
    if (!res.item) {
      const nextOps = [
        ...readPendingOps().filter((op) => !(op.listId === activeList.id && op.itemId === item.id)),
        { listId: activeList.id, itemId: item.id, checked: nextChecked },
      ]
      writePendingOps(nextOps)
      errorMsg = 'Offline — queued toggle for sync'
    }
  }

  async function handleAddItem(overrideText?: string) {
    const raw = (overrideText ?? newItemText).trim()
    if (!raw || addingItem) return
    addingItem = true
    errorMsg = null

    let targetList = activeList
    if (!targetList) {
      const created = await createShoppingList(`Groceries · Week of ${startOfWeekIso(todayIso())}`)
      if (created.list) {
        lists = [created.list, ...lists]
        activeListId = created.list.id
        targetList = created.list
      }
    }

    if (!targetList) {
      addingItem = false
      errorMsg = 'Sign in to create a grocery list.'
      return
    }

    const assignedStoreId =
      selectedStoreFilter !== 'all' && selectedStoreFilter !== 'unassigned' ? selectedStoreFilter : null

    const res = await addShoppingListItem(targetList.id, {
      name: raw,
      quantity: 1,
      assignedStoreId,
    })
    addingItem = false
    if (res.item) {
      const createdItem = res.item
      lists = lists.map((l) =>
        l.id !== targetList!.id ? l : { ...l, items: [createdItem, ...l.items] },
      )
      newItemText = ''
    } else {
      errorMsg = res.error ?? 'Could not add item'
    }
  }

  async function handleDeleteItem(item: MobileShoppingItem) {
    if (!activeList) return
    const prev = activeList.items
    lists = lists.map((l) =>
      l.id !== activeList.id ? l : { ...l, items: l.items.filter((i) => i.id !== item.id) },
    )
    const res = await deleteShoppingListItem(activeList.id, item.id)
    if (!res.ok) {
      lists = lists.map((l) => (l.id !== activeList.id ? l : { ...l, items: prev }))
      errorMsg = res.error ?? 'Could not remove item'
    }
  }

  async function handleCreateList() {
    creatingList = true
    errorMsg = null
    const res = await createShoppingList(
      `Groceries · ${new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`,
    )
    creatingList = false
    if (res.list) {
      lists = [res.list, ...lists]
      activeListId = res.list.id
    } else {
      errorMsg = res.error ?? 'Could not create grocery list'
    }
  }

  async function handlePullFromMealPlan() {
    if (pullingPlan) return
    pullingPlan = true
    errorMsg = null
    feedbackMsg = null
    try {
      const weekStart = startOfWeekIso(todayIso())
      const res = await webApi.sendMealPlanToGroceryList({
        weekStart,
        listId: activeList?.id ?? '__new__',
        includeStaples: true,
        includeOptional: false,
      })
      const parts: string[] = []
      if (res.addedCount > 0) parts.push(`added ${res.addedCount}`)
      if (res.updatedCount > 0) parts.push(`updated ${res.updatedCount}`)
      feedbackMsg =
        parts.length > 0
          ? `Pulled meal plan (${parts.join(', ')})`
          : 'Already up to date with your meal plan'
      await loadAll(res.listId)
      setTimeout(() => (feedbackMsg = null), 3500)
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not pull from meal plan'
    } finally {
      pullingPlan = false
    }
  }

  async function handleClearChecked() {
    if (!activeList || stats.checkedCount === 0 || clearingChecked) return
    clearingChecked = true
    errorMsg = null
    try {
      const res = await webApi.updateShoppingList(activeList.id, { action: 'clear_checked' })
      feedbackMsg = `Cleared ${res.affectedCount} checked item${res.affectedCount === 1 ? '' : 's'}`
      await loadAll(activeList.id)
      setTimeout(() => (feedbackMsg = null), 3000)
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not clear checked items'
    } finally {
      clearingChecked = false
    }
  }

  async function handleRestockToPantry() {
    if (!activeList || !shell.pantryEnabled || stats.checkedCount === 0 || restockingPantry) return
    restockingPantry = true
    errorMsg = null
    try {
      const res = await webApi.restockPantryFromGroceryList({
        listId: activeList.id,
        clearChecked: true,
      })
      feedbackMsg = `Restocked ${res.restockedCount} item${res.restockedCount === 1 ? '' : 's'} to Digital Pantry`
      await loadAll(activeList.id)
      setTimeout(() => (feedbackMsg = null), 3500)
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not restock pantry'
    } finally {
      restockingPantry = false
    }
  }

  async function handleOptimizeHaul() {
    if (!activeList || optimizing) return
    optimizing = true
    errorMsg = null
    feedbackMsg = null
    const res = await optimizeShoppingList(activeList.id)
    optimizing = false
    if (res.ok) {
      feedbackMsg = 'Split shopping list across your approved stores!'
      await loadAll(activeList.id)
      setTimeout(() => (feedbackMsg = null), 3500)
    } else {
      errorMsg = res.error ?? 'Could not split list — approve at least one store first.'
    }
  }
</script>

<div class="px-3.5 py-3 space-y-3.5 min-w-0">
  <!-- List Selector & Estimated Running Total -->
  <Card padded={false} bodyClass="p-3.5 space-y-3">
    {#snippet header()}
      <div class="flex items-center gap-2 min-w-0">
        <span class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sidebar-accent text-sidebar-accent-fg">
          <ShoppingBasket class="h-5 w-5" />
        </span>
        <div class="min-w-0 flex-1 space-y-0.5">
          {#if lists.length > 1}
            <Select
              bind:value={activeListId}
              items={listOptions}
              ariaLabel="Active grocery list"
              class="h-10 text-xs font-semibold"
            />
          {:else}
            <h1 class="text-sm font-bold text-fg truncate">{activeList?.title ?? 'Grocery Checklist'}</h1>
          {/if}
          <p class="text-[11px] text-muted tabular-nums">
            {stats.checkedCount} of {stats.totalCount} checked ({stats.progressPct}%)
          </p>
        </div>
      </div>
    {/snippet}

    {#snippet actions()}
      <Button
        size="sm"
        variant="secondary"
        onclick={handleCreateList}
        disabled={creatingList}
        aria-label="New grocery list"
        class="px-2"
      >
        <Plus class="h-3.5 w-3.5" />
      </Button>
      <Button
        size="sm"
        variant="secondary"
        onclick={() => void loadAll()}
        aria-label="Refresh grocery list"
        class="px-2"
      >
        <RefreshCw class={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
      </Button>
    {/snippet}

    <!-- Action Bar: Pull from Meal Plan + Clear Checked / Split -->
    <div class="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="primary"
        class="flex-1 min-w-36 h-9 text-xs"
        disabled={pullingPlan}
        onclick={() => void handlePullFromMealPlan()}
      >
        {#if pullingPlan}
          <Loader2 class="h-3.5 w-3.5 animate-spin" /> Pulling...
        {:else}
          <CalendarDays class="h-3.5 w-3.5" /> Pull from Meal Plan
        {/if}
      </Button>

      {#if activeList && stats.checkedCount > 0}
        {#if shell.pantryEnabled}
          <Button
            size="sm"
            variant="secondary"
            class="h-9 text-xs"
            disabled={restockingPantry || clearingChecked}
            onclick={() => void handleRestockToPantry()}
          >
            {#if restockingPantry}
              <Loader2 class="h-3.5 w-3.5 animate-spin" />
            {:else}
              <PackageCheck class="h-3.5 w-3.5 text-success" />
            {/if}
            Restock Pantry ({stats.checkedCount})
          </Button>
        {/if}
        <Button
          size="sm"
          variant="outline"
          class="h-9 text-xs"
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

      {#if activeList && approvedStores.length > 0}
        <Button
          size="sm"
          variant="secondary"
          class="h-9 text-xs"
          onclick={handleOptimizeHaul}
          disabled={optimizing}
        >
          {#if optimizing}
            <Loader2 class="h-3.5 w-3.5 animate-spin" />
          {:else}
            <Sparkles class="h-3.5 w-3.5 text-primary" />
          {/if}
          Split
        </Button>
      {/if}
    </div>

    <!-- Running Total Strip -->
    {#if stats.totalCents > 0}
      <div class="grid grid-cols-3 gap-2 rounded-xl border border-border bg-surface-raised p-2.5 text-center">
        <div>
          <p class="text-[10px] text-muted">Est. Total</p>
          <p class="text-sm font-bold text-fg tabular-nums">{formatMoney(stats.totalCents)}</p>
        </div>
        <div>
          <p class="text-[10px] text-muted">In Cart</p>
          <p class="text-sm font-bold text-success tabular-nums">{formatMoney(stats.checkedCents)}</p>
        </div>
        <div>
          <p class="text-[10px] text-muted">Remaining</p>
          <p class="text-sm font-bold text-primary tabular-nums">{formatMoney(stats.remainingCents)}</p>
        </div>
      </div>
    {/if}

    <!-- Progress Bar -->
    <div class="h-2 w-full rounded-full bg-hover overflow-hidden">
      <div
        class="h-full rounded-full bg-primary transition-all duration-300"
        style={`width: ${stats.progressPct}%`}
      ></div>
    </div>
  </Card>

  <!-- Store Filter Tabs (only when approved/assigned stores exist) -->
  {#if storeTabItems.length > 1}
    <Tabs
      bind:value={selectedStoreFilter}
      items={storeTabItems}
      class="w-full"
      listClass="w-full"
    />
  {/if}

  <!-- Quick Add Item Bar -->
  <div class="flex items-center gap-2">
    <div class="flex-1 min-w-0">
      <VoiceInput
        bind:value={newItemText}
        sttReady={shell.sttReady}
        disabledReason="Dictation requires an enabled, verified speech-to-text provider in Settings › Family AI Providers"
        placeholder="Add item (e.g. Strawberries)"
        onsubmit={(val) => handleAddItem(val)}
      />
    </div>
    <Button
      variant="primary"
      class="h-12 w-12 px-0 shrink-0 rounded-xl"
      disabled={addingItem || !newItemText.trim()}
      onclick={() => handleAddItem()}
      aria-label="Add item to grocery list"
    >
      {#if addingItem}
        <Loader2 class="h-5 w-5 animate-spin" />
      {:else}
        <Plus class="h-5 w-5" />
      {/if}
    </Button>
  </div>

  {#if feedbackMsg}
    <div class="rounded-xl border border-success/40 bg-success/10 px-3 py-2 text-xs font-medium text-success">
      {feedbackMsg}
    </div>
  {/if}

  {#if errorMsg}
    <div class="rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-fg break-words">
      {errorMsg}
    </div>
  {/if}

  <!-- Aisle-Grouped Checklist -->
  {#if loading}
    <div class="py-12 flex flex-col items-center justify-center gap-2 text-xs text-muted">
      <Loader2 class="h-6 w-6 animate-spin text-primary" />
      <span>Loading your grocery list...</span>
    </div>
  {:else if !activeList}
    <Card padded={true} bodyClass="p-6 text-center space-y-3">
      <ShoppingBasket class="h-8 w-8 mx-auto text-primary" />
      <div>
        <p class="text-sm font-bold text-fg">No active grocery list yet</p>
        <p class="mt-1 text-xs text-muted">Pull needed items from your weekly meal plan or start a fresh list.</p>
      </div>
      <div class="flex flex-wrap justify-center gap-2">
        <Button variant="primary" onclick={() => void handlePullFromMealPlan()} disabled={pullingPlan}>
          <CalendarDays class="h-4 w-4" /> Pull from Meal Plan
        </Button>
        <Button variant="secondary" onclick={handleCreateList} disabled={creatingList}>
          <Plus class="h-4 w-4" /> Start Empty List
        </Button>
      </div>
    </Card>
  {:else if aisleGroups.length === 0}
    <Card padded={true} bodyClass="p-6 text-center space-y-2">
      <p class="text-sm font-semibold text-fg">
        {selectedStoreFilter === 'all' ? 'This grocery list is empty' : 'No items for this store filter'}
      </p>
      <p class="text-xs text-muted">
        {selectedStoreFilter === 'all'
          ? 'Add an item above or tap Pull from Meal Plan to import what you need this week.'
          : 'Add an item above or tap "All" to see items assigned to other stores.'}
      </p>
    </Card>
  {:else}
    <div class="space-y-3">
      {#each aisleGroups as group (group.aisle)}
        <Card padded={false} bodyClass="divide-y divide-border">
          {#snippet header()}
            <h2 class="text-xs font-bold uppercase tracking-wide text-fg">{group.aisle}</h2>
          {/snippet}

          {#snippet actions()}
            <Badge tone={group.remaining === 0 ? 'success' : 'neutral'}>
              {group.remaining === 0 ? 'Done' : `${group.remaining} left`}
            </Badge>
          {/snippet}

          {#each group.items as item (item.id)}
            {@const storeInfo = resolveStoreInfo(item)}
            {@const linePrice = item.estimatedPriceCents != null ? item.estimatedPriceCents * Math.max(1, item.quantity) : null}
            <div class={`flex items-center gap-2 pr-2 transition ${item.checked ? 'bg-bg/70' : ''}`}>
              <button
                type="button"
                onclick={() => handleToggleCheck(item)}
                class="flex-1 min-w-0 min-h-[60px] px-3.5 py-2.5 flex items-center gap-3 text-left active:bg-hover transition cursor-pointer"
                aria-pressed={item.checked}
              >
                <span
                  class={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border-2 transition ${
                    item.checked
                      ? 'border-success bg-success text-primary-fg'
                      : 'border-input bg-surface-raised'
                  }`}
                >
                  {#if item.checked}
                    <Check class="h-4 w-4 stroke-[3]" />
                  {/if}
                </span>

                <div class="min-w-0 flex-1">
                  <p
                    class={`text-sm font-semibold leading-snug ${
                      item.checked ? 'line-through text-muted' : 'text-fg'
                    }`}
                  >
                    {item.name}
                  </p>
                  <div class="mt-0.5 flex items-center gap-1.5 flex-wrap text-[11px] text-muted">
                    <span class="tabular-nums font-medium">
                      {item.quantity} {item.unit ?? 'ea'}
                    </span>
                    {#if selectedStoreFilter === 'all' && storeInfo.id}
                      <span>·</span>
                      <span class="text-primary font-medium">{storeInfo.name}</span>
                    {/if}
                    {#if linePrice != null && linePrice > 0}
                      <span>·</span>
                      <span class="font-semibold text-fg tabular-nums">{formatMoney(linePrice)}</span>
                    {/if}
                  </div>
                  {#if item.notes}
                    <p class="mt-0.5 text-[11px] text-muted truncate">{item.notes}</p>
                  {/if}
                </div>
              </button>

              <div class="flex items-center gap-1 shrink-0">
                {#if approvedStores.length > 0 || item.storeItemUrl}
                  <a
                    href={deepLinkForItem(item)}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-surface-raised text-primary hover:bg-hover transition"
                    title={`Open ${item.name} at ${storeInfo.name}`}
                    aria-label={`Open ${item.name} at ${storeInfo.name}`}
                  >
                    <ExternalLink class="h-4 w-4" />
                  </a>
                {/if}
                <button
                  type="button"
                  onclick={() => handleDeleteItem(item)}
                  class="inline-flex h-10 w-9 items-center justify-center rounded-xl text-muted hover:text-danger hover:bg-hover transition cursor-pointer"
                  title="Remove item"
                  aria-label={`Remove ${item.name}`}
                >
                  <Trash2 class="h-4 w-4" />
                </button>
              </div>
            </div>
          {/each}
        </Card>
      {/each}
    </div>
  {/if}
</div>
