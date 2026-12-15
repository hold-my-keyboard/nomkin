<script lang="ts">
  import {
    CheckCircle2,
    Loader2,
    PackageCheck,
    ShoppingCart,
    Store,
  } from '@lucide/svelte'
  import { formatCents } from '@meal-plan/domain'
  import { Badge, Button, Dialog } from '@meal-plan/ui'
  import {
    api,
    type LocalStoreDTO,
    type MealPlanEntryDTO,
    type ShoppingListDTO,
  } from '$lib/client/api'
  import { cookbooksApi, type HydratedRecipeDTO } from '$lib/client/cookbooks-api'
  import { appState } from '$lib/client/state.svelte'

  interface Props {
    open?: boolean
    weekStart: string
    entries: MealPlanEntryDTO[]
    onclose: () => void
    onsent?: (listId: string) => void
  }

  let { open = $bindable(false), weekStart, entries, onclose, onsent }: Props = $props()

  interface PreviewItem {
    key: string
    name: string
    recipes: string[]
    inPantry: boolean
    isStaple: boolean
    storeId: string | null
    storeName: string
    estimatedCents: number | null
  }

  let loading = $state(false)
  let sending = $state(false)
  let includePantry = $state(false)
  let includeStaples = $state(false)
  let hydratedRecipes = $state<Map<string, HydratedRecipeDTO>>(new Map())
  let stores = $state<LocalStoreDTO[]>([])
  let lists = $state<ShoppingListDTO[]>([])
  let selectedListId = $state<string>('__new__')

  const recipeIds = $derived(
    [...new Set(entries.map((e) => e.recipeId).filter((id): id is string => Boolean(id)))],
  )

  const storesById = $derived.by(() => {
    const map = new Map<string, LocalStoreDTO>()
    for (const s of stores) map.set(s.id, s)
    return map
  })

  const previewItems = $derived.by<PreviewItem[]>(() => {
    const merged = new Map<string, PreviewItem>()
    for (const entry of entries) {
      if (!entry.recipeId) continue
      const rec = hydratedRecipes.get(entry.recipeId)
      if (!rec) continue
      for (const ing of rec.ingredients ?? []) {
        if (ing.resolved.isOptional) continue
        const key = ing.resolved.productId ?? ing.resolved.canonicalKey.toLowerCase()
        const store = ing.resolved.preferredStoreId
          ? storesById.get(ing.resolved.preferredStoreId) ?? null
          : null
        const displayName = ing.resolved.productName
          ? ing.resolved.productBrand
            ? `${ing.resolved.productBrand} ${ing.resolved.productName}`
            : ing.resolved.productName
          : ing.canonicalName
        const existing = merged.get(key)
        if (existing) {
          if (!existing.recipes.includes(rec.title)) existing.recipes.push(rec.title)
          existing.inPantry = existing.inPantry && ing.resolved.inPantry
        } else {
          merged.set(key, {
            key,
            name: displayName,
            recipes: [rec.title],
            inPantry: ing.resolved.inPantry,
            isStaple: ing.resolved.isStaple,
            storeId: store?.id ?? null,
            storeName: store?.name ?? 'Approved Store (Auto-Route)',
            estimatedCents: ing.resolved.packagePriceCents ?? null,
          })
        }
      }
    }
    return [...merged.values()]
  })

  const activeItemsToBuy = $derived(
    previewItems.filter((item) => {
      if (item.isStaple && !includeStaples) return false
      if (item.inPantry && !includePantry) return false
      return true
    }),
  )

  const excludedPantryItems = $derived(previewItems.filter((i) => i.inPantry && !i.isStaple))
  const excludedStapleItems = $derived(previewItems.filter((i) => i.isStaple))

  const groupedByStore = $derived.by(() => {
    const groups = new Map<string, { storeName: string; items: PreviewItem[]; totalCents: number }>()
    for (const item of activeItemsToBuy) {
      const k = item.storeId ?? '__auto__'
      const g = groups.get(k) ?? { storeName: item.storeName, items: [], totalCents: 0 }
      g.items.push(item)
      if (typeof item.estimatedCents === 'number' && Number.isFinite(item.estimatedCents)) {
        g.totalCents += item.estimatedCents
      }
      groups.set(k, g)
    }
    return [...groups.values()]
  })

  const grandTotalCents = $derived(
    groupedByStore.reduce((sum, g) => sum + g.totalCents, 0),
  )

  async function hydratePreview() {
    loading = true
    try {
      const [storeList, shoppingLists, ...details] = await Promise.all([
        api.listStores().catch(() => []),
        api.listShoppingLists().catch(() => []),
        ...recipeIds.map((id) => cookbooksApi.getRecipe(id).catch(() => null)),
      ])
      stores = storeList
      lists = shoppingLists
      const existingList =
        shoppingLists.find((l) => l.status === 'active' && l.weekStartDate === weekStart) ??
        shoppingLists.find((l) => l.status === 'active') ??
        shoppingLists.find((l) => l.status === 'draft')
      selectedListId = existingList?.id ?? '__new__'

      const map = new Map<string, HydratedRecipeDTO>()
      for (const d of details) {
        if (d?.recipe) map.set(d.recipe.id, d.recipe)
      }
      hydratedRecipes = map
    } finally {
      loading = false
    }
  }

  $effect(() => {
    if (open) {
      void hydratePreview()
    }
  })

  async function handleConfirmSend() {
    if (sending || recipeIds.length === 0) return
    sending = true
    try {
      let targetListId = selectedListId
      if (targetListId === '__new__' || !targetListId) {
        const created = await api.createShoppingList({
          title: `Week of ${weekStart}`,
          weekStartDate: weekStart,
        })
        targetListId = created.list.id
      }

      let addedTotal = 0
      for (const entry of entries) {
        if (!entry.recipeId || !hydratedRecipes.has(entry.recipeId)) continue
        const res = await cookbooksApi.addRecipeToShoppingList(targetListId, {
          recipeId: entry.recipeId,
          includePantry,
          includeStaples,
          includeOptional: false,
          sourceMealPlanEntryId: entry.id,
        })
        addedTotal += res.addedItems.length
      }

      appState.pushToast(
        addedTotal > 0
          ? `Routed ${addedTotal} ingredient line${addedTotal === 1 ? '' : 's'} by approved store to your Shopping List`
          : 'Everything planned this week is already covered by your Pantry!',
        'success',
      )
      onsent?.(targetListId)
      onclose()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not build shopping list', 'danger')
    } finally {
      sending = false
    }
  }
</script>

<Dialog
  bind:open
  {onclose}
  size="lg"
  title={`Week of ${weekStart} — Shopping List Preview`}
  description="Ingredients grouped by approved local store with in-stock Pantry items excluded automatically."
>
  <div class="space-y-4 text-xs">
    {#if loading}
      <div class="flex items-center justify-center gap-2 py-12 text-muted">
        <Loader2 class="h-4 w-4 animate-spin" /> Checking pantry &amp; local store routes...
      </div>
    {:else if recipeIds.length === 0}
      <div class="py-8 text-center text-muted space-y-1">
        <p class="font-semibold text-fg">No cookbook recipes linked in this week’s plan</p>
        <p>Schedule recipes from your Family or Global Cookbooks to auto-generate a store-routed shopping haul.</p>
      </div>
    {:else}
      <!-- Target List & Filter Toggles -->
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised p-3">
        <label class="flex items-center gap-2">
          <span class="font-medium text-fg shrink-0">Target List:</span>
          <select
            bind:value={selectedListId}
            class="h-8 rounded-lg border border-input bg-surface px-2.5 text-xs text-fg"
          >
            <option value="__new__">+ New list ("Week of {weekStart}")</option>
            {#each lists.filter((l) => l.status !== 'completed') as l (l.id)}
              <option value={l.id}>{l.title}</option>
            {/each}
          </select>
        </label>

        <div class="flex flex-wrap items-center gap-3 text-[11px] text-muted">
          <label class="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" bind:checked={includePantry} class="rounded accent-primary" />
            Include Pantry ({excludedPantryItems.length})
          </label>
          <label class="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" bind:checked={includeStaples} class="rounded accent-primary" />
            Include Staples ({excludedStapleItems.length})
          </label>
        </div>
      </div>

      <!-- Auto-Excluded Pantry Summary -->
      {#if excludedPantryItems.length > 0 && !includePantry}
        <div class="rounded-xl border border-success/30 bg-success/8 p-3 space-y-1.5">
          <p class="font-semibold text-success flex items-center gap-1.5">
            <PackageCheck class="h-3.5 w-3.5" />
            {excludedPantryItems.length} in-stock Pantry item{excludedPantryItems.length === 1 ? '' : 's'} auto-excluded
          </p>
          <div class="flex flex-wrap gap-1.5">
            {#each excludedPantryItems as item (item.key)}
              <Badge tone="success">
                <CheckCircle2 class="h-2.5 w-2.5" /> {item.name}
              </Badge>
            {/each}
          </div>
        </div>
      {/if}

      <!-- Store-Grouped Shopping Preview -->
      {#if groupedByStore.length === 0}
        <div class="rounded-xl border border-dashed border-border p-6 text-center text-muted">
          All planned ingredients are already in your Pantry or Staples!
        </div>
      {:else}
        <div class="space-y-3 max-h-80 overflow-y-auto pr-0.5">
          {#each groupedByStore as group (group.storeName)}
            <div class="rounded-xl border border-border bg-surface-raised overflow-hidden">
              <div class="flex items-center justify-between border-b border-border bg-surface px-3 py-2">
                <span class="font-semibold text-fg flex items-center gap-1.5">
                  <Store class="h-3.5 w-3.5 text-primary" />
                  {group.storeName}
                </span>
                <div class="flex items-center gap-2 tabular-nums">
                  <Badge tone="neutral">{group.items.length} items</Badge>
                  {#if group.totalCents > 0}
                    <span class="font-bold text-primary">{formatCents(group.totalCents)}</span>
                  {/if}
                </div>
              </div>
              <ul class="divide-y divide-border/60">
                {#each group.items as item (item.key)}
                  <li class="flex items-center justify-between gap-2 px-3 py-2">
                    <div class="min-w-0">
                      <p class="font-medium text-fg truncate">{item.name}</p>
                      <p class="text-[10px] text-muted truncate">For: {item.recipes.join(', ')}</p>
                    </div>
                    {#if item.estimatedCents && item.estimatedCents > 0}
                      <span class="shrink-0 font-semibold tabular-nums text-muted">
                        {formatCents(item.estimatedCents)}
                      </span>
                    {/if}
                  </li>
                {/each}
              </ul>
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  </div>

  {#snippet footer()}
    {#if grandTotalCents > 0}
      <span class="mr-auto text-xs font-semibold tabular-nums text-fg">
        Est. haul: <span class="text-primary">{formatCents(grandTotalCents)}</span>
      </span>
    {/if}
    <Button type="button" size="sm" variant="ghost" onclick={onclose}>Cancel</Button>
    <Button
      type="button"
      size="sm"
      variant="primary"
      disabled={sending || loading || activeItemsToBuy.length === 0}
      onclick={handleConfirmSend}
    >
      {#if sending}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Sending...
      {:else}
        <ShoppingCart class="h-3.5 w-3.5" /> Add {activeItemsToBuy.length} Items to List
      {/if}
    </Button>
  {/snippet}
</Dialog>
