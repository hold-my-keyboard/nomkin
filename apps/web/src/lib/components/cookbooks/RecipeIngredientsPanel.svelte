<script lang="ts">
  import {
    ArrowLeftRight,
    Check,
    CheckCircle2,
    Loader2,
    PackageCheck,
    Search,
    ShoppingCart,
    Sparkles,
    Store,
    Trash2,
    X,
  } from '@lucide/svelte'
  import { formatCents } from '@meal-plan/domain'
  import { Badge, Button, Card, Dialog } from '@meal-plan/ui'
  import {
    api,
    type LocalStoreDTO,
    type PantryItemDTO,
    type ProductDTO,
    type ShoppingListDTO,
  } from '$lib/client/api'
  import { productImageSrc } from '$lib/client/catalog-api'
  import {
    cookbooksApi,
    formatScaledIngredientAmount,
    type HydratedRecipeDTO,
    type HydratedRecipeIngredientDTO,
  } from '$lib/client/cookbooks-api'
  import { appState } from '$lib/client/state.svelte'

  interface Props {
    recipe: HydratedRecipeDTO
    scaleFactor?: number
    canEditBindings?: boolean
    isPediatric?: boolean
    onRecipeUpdated: (next: HydratedRecipeDTO) => void
    /** Hook wired in Phase 3D to mount LocalStoreMatcherModal. */
    onOpenStoreMatcher?: () => void
  }

  let {
    recipe,
    scaleFactor = 1,
    canEditBindings = true,
    isPediatric = false,
    onRecipeUpdated,
    onOpenStoreMatcher,
  }: Props = $props()

  // Swap Product Picker Modal State
  let swapIng = $state<HydratedRecipeIngredientDTO | null>(null)
  let swapQuery = $state('')
  let searchingProducts = $state(false)
  let productResults = $state<ProductDTO[]>([])
  let pantryItems = $state<PantryItemDTO[]>([])
  let stores = $state<LocalStoreDTO[]>([])
  let selectedStoreId = $state<string>('')
  let rememberAsDefault = $state(true)
  let savingBinding = $state(false)

  // Shopping list modal/action state
  let addingToList = $state(false)
  let includeStaples = $state(false)
  let queueingMatch = $state(false)

  const bindingsByIngId = $derived.by(() => {
    const map = new Map<string, HydratedRecipeDTO['bindings'][number]>()
    for (const b of recipe.bindings ?? []) {
      map.set(b.recipeIngredientId, b)
    }
    return map
  })

  const groupedIngredients = $derived.by(() => {
    const groups: Array<{ name: string | null; items: HydratedRecipeIngredientDTO[] }> = []
    const byName = new Map<string, HydratedRecipeIngredientDTO[]>()
    for (const ing of recipe.ingredients ?? []) {
      const key = ing.groupName?.trim() || '__main__'
      const arr = byName.get(key) ?? []
      arr.push(ing)
      byName.set(key, arr)
    }
    for (const [key, items] of byName.entries()) {
      groups.push({ name: key === '__main__' ? null : key, items })
    }
    return groups
  })

  const coreItems = $derived(
    (recipe.ingredients ?? []).filter(
      (i) => !i.resolved.isStaple && !i.resolved.isOptional,
    ),
  )

  const missingNonPantryItems = $derived(
    appState.pantryEnabled
      ? coreItems.filter((i) => !i.resolved.inPantry)
      : coreItems,
  )

  const actionableCount = $derived(
    includeStaples
      ? (recipe.ingredients ?? []).filter((i) => !i.resolved.isOptional).length
      : missingNonPantryItems.length,
  )

  const matchedPantryForSwap = $derived.by(() => {
    if (!appState.pantryEnabled || !swapIng) return [] as PantryItemDTO[]
    const q = (swapQuery.trim() || swapIng.canonicalName).toLowerCase()
    return pantryItems
      .filter((p) => p.percentRemaining > 0 && p.productId && p.name.toLowerCase().includes(q.split(' ')[0] ?? ''))
      .slice(0, 6)
  })

  const estimatedShopCents = $derived.by(() => {
    if (includeStaples) {
      let sum = 0
      let any = false
      for (const ing of recipe.ingredients ?? []) {
        if (ing.resolved.isOptional) continue
        if (typeof ing.resolved.packagePriceCents === 'number' && Number.isFinite(ing.resolved.packagePriceCents)) {
          sum += ing.resolved.packagePriceCents
          any = true
        }
      }
      return any ? sum : null
    }
    return recipe.outOfPocketToShopCents ?? null
  })

  function tierLabel(tier: string): { text: string; tone: 'success' | 'primary' | 'neutral' | 'warning' } {
    switch (tier) {
      case 'explicit_binding':
        return { text: 'Bound SKU', tone: 'primary' }
      case 'pantry_auto':
        return { text: 'Pantry Match', tone: 'success' }
      case 'household_staple_default':
        return { text: 'Staple Default', tone: 'primary' }
      case 'household_default_product':
        return { text: 'Family Default', tone: 'primary' }
      default:
        return { text: 'Generic Fallback', tone: 'neutral' }
    }
  }

  async function openSwapPicker(ing: HydratedRecipeIngredientDTO) {
    swapIng = ing
    swapQuery = ing.canonicalName
    rememberAsDefault = true
    selectedStoreId = bindingsByIngId.get(ing.id)?.preferredStoreId ?? ''
    productResults = []

    // Load stores + optional pantry + initial catalog search in parallel
    searchingProducts = true
    try {
      const [storeList, pantryList, search] = await Promise.all([
        stores.length > 0 ? Promise.resolve(stores) : api.listStores().catch(() => []),
        appState.pantryEnabled
          ? pantryItems.length > 0
            ? Promise.resolve(pantryItems)
            : api.listPantry().catch(() => [])
          : Promise.resolve([] as PantryItemDTO[]),
        api.searchProducts({ q: ing.canonicalName, limit: 20 }),
      ])
      stores = storeList
      pantryItems = pantryList
      productResults = search.products
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Product search failed', 'danger')
    } finally {
      searchingProducts = false
    }
  }

  async function runProductSearch() {
    if (!swapQuery.trim()) return
    searchingProducts = true
    try {
      const res = await api.searchProducts({ q: swapQuery.trim(), limit: 25 })
      productResults = res.products
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Search failed', 'danger')
    } finally {
      searchingProducts = false
    }
  }

  async function bindProduct(productId: string) {
    if (!swapIng || savingBinding) return
    savingBinding = true
    try {
      const res = await cookbooksApi.patchRecipeIngredientBinding(recipe.id, swapIng.id, {
        productId,
        preferredStoreId: selectedStoreId || null,
        bindingSource: 'user_selected',
        lockedByUser: true,
        updateDefault: rememberAsDefault,
      })
      if (res.recipe) onRecipeUpdated(res.recipe)
      appState.pushToast(
        rememberAsDefault
          ? 'Bound product & saved as household staple default'
          : 'Bound product to recipe ingredient',
        'success',
      )
      swapIng = null
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not bind product', 'danger')
    } finally {
      savingBinding = false
    }
  }

  async function clearBinding(ingredientId: string) {
    if (savingBinding) return
    savingBinding = true
    try {
      const res = await cookbooksApi.deleteRecipeIngredientBinding(recipe.id, ingredientId)
      if (res.recipe) onRecipeUpdated(res.recipe)
      appState.pushToast('Cleared custom product binding', 'info')
      swapIng = null
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not remove binding', 'danger')
    } finally {
      savingBinding = false
    }
  }

  async function handleMatchAllStores() {
    if (onOpenStoreMatcher) {
      onOpenStoreMatcher()
      return
    }
    if (queueingMatch) return
    queueingMatch = true
    try {
      const res = await cookbooksApi.queueLocalStoreMatch(recipe.id, {
        allowResearch: true,
        memberId: appState.activeMemberId,
      })
      appState.pushToast(
        res.jobId
          ? 'Local store matching queued in AI Jobs — bindings will refresh automatically!'
          : 'Local store matching started',
        'success',
      )
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not start store matcher', 'danger')
    } finally {
      queueingMatch = false
    }
  }

  async function getOrCreateActiveList(): Promise<ShoppingListDTO> {
    const lists = await api.listShoppingLists()
    const existing = lists.find((l) => l.status === 'active') ?? lists.find((l) => l.status === 'draft')
    if (existing) return existing
    const created = await api.createShoppingList({ title: 'Family Shopping List' })
    return { ...created.list, items: created.list.items ?? [] }
  }

  async function handleAddToShoppingList() {
    if (addingToList) return
    addingToList = true
    try {
      const list = await getOrCreateActiveList()
      const res = await cookbooksApi.addRecipeToShoppingList(list.id, {
        recipeId: recipe.id,
        scale: scaleFactor,
        includePantry: includeStaples,
        includeStaples,
        includeOptional: false,
      })
      const count = res.addedItems.length
      if (count === 0) {
        appState.pushToast(
          appState.pantryEnabled && (res.skippedInPantry?.length ?? 0) > 0
            ? 'All ingredients are already stocked in your pantry!'
            : 'No eligible ingredients to add for this recipe.',
          'info',
        )
      } else {
        const storeSummary = res.byStore
          .map((s) => `${s.storeName} (${s.itemCount})`)
          .join(', ')
        appState.pushToast(
          `Added ${count} item${count === 1 ? '' : 's'} to "${list.title}"${storeSummary ? ` · ${storeSummary}` : ''}`,
          'success',
        )
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not add ingredients to shopping list', 'danger')
    } finally {
      addingToList = false
    }
  }
</script>

<Card
  title="Ingredients & Local Store Products"
  subtitle={`${recipe.bindingCoverage.boundCount}/${recipe.bindingCoverage.totalNonStapleCount} local SKUs bound`}
>
  {#snippet actions()}
    {#if canEditBindings}
      <Button size="sm" variant="secondary" disabled={queueingMatch} onclick={handleMatchAllStores}>
        {#if queueingMatch}
          <Loader2 class="h-3.5 w-3.5 animate-spin" /> Matching...
        {:else}
          <Sparkles class="h-3.5 w-3.5 text-primary" /> Match All to Local Stores
        {/if}
      </Button>
    {/if}
    <Button
      size="sm"
      variant="primary"
      disabled={addingToList || actionableCount === 0}
      onclick={handleAddToShoppingList}
    >
      {#if addingToList}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Adding...
      {:else}
        <ShoppingCart class="h-3.5 w-3.5" />
        {appState.pantryEnabled && !includeStaples ? 'Add Missing to List' : 'Add to Grocery List'}
        ({actionableCount}{#if estimatedShopCents && estimatedShopCents > 0} · {formatCents(estimatedShopCents)}{/if})
      {/if}
    </Button>
  {/snippet}

  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
      <div class="flex flex-wrap items-center gap-1.5">
        {#if appState.pantryEnabled && recipe.pantryCoverage}
          <Badge tone={recipe.pantryCoverage.missingKeys.length === 0 && recipe.pantryCoverage.totalNonStapleCount > 0 ? 'success' : 'neutral'}>
            <PackageCheck class="h-3 w-3" />
            {recipe.pantryCoverage.inPantryCount}/{recipe.pantryCoverage.totalNonStapleCount} in pantry
          </Badge>
        {/if}
        <Badge tone={recipe.bindingCoverage.isComplete ? 'success' : 'neutral'}>
          {recipe.bindingCoverage.boundCount}/{recipe.bindingCoverage.totalNonStapleCount} local SKUs bound
        </Badge>
        {#if recipe.costCoverage.isPartial && recipe.estimatedLocalCostPerServingCents}
          <Badge tone="warning">
            Partial local pricing ({recipe.costCoverage.pricedCount}/{recipe.costCoverage.totalNonStapleCount} priced)
          </Badge>
        {/if}
      </div>

      <label class="inline-flex items-center gap-1.5 text-[11px] text-muted cursor-pointer">
        <input type="checkbox" bind:checked={includeStaples} class="rounded accent-primary" />
        {appState.pantryEnabled
          ? 'Include in-pantry & staple items when adding to list'
          : 'Include basic staples when adding to list'}
      </label>
    </div>

    {#if recipe.ingredients.length === 0}
      <p class="py-8 text-center text-xs text-muted">
        No structured ingredients listed for this recipe yet.
      </p>
    {:else}
      <div class="space-y-4">
        {#each groupedIngredients as group (group.name ?? '__main__')}
          <div class="space-y-2">
            {#if group.name}
              <h4 class="text-xs font-bold uppercase tracking-wider text-muted border-b border-border pb-1">
                {group.name}
              </h4>
            {/if}

            <div class="divide-y divide-border/70 rounded-xl border border-border overflow-hidden">
              {#each group.items as ing (ing.id)}
                {@const binding = bindingsByIngId.get(ing.id) ?? null}
                {@const res = ing.resolved}
                {@const tier = tierLabel(res.resolutionTier)}
                {@const scaledAmt = formatScaledIngredientAmount(ing, scaleFactor)}
                {@const scaledCal = Math.round((res.macros.calories ?? 0) * scaleFactor)}
                {@const scaledP = Math.round((res.macros.proteinG ?? 0) * scaleFactor * 10) / 10}
                {@const scaledC = Math.round((res.macros.carbsG ?? 0) * scaleFactor * 10) / 10}
                {@const scaledF = Math.round((res.macros.fatG ?? 0) * scaleFactor * 10) / 10}
                {@const thumb = productImageSrc(binding?.product?.imageUrl)}
                <div class="grid grid-cols-1 lg:grid-cols-12 gap-3 bg-surface p-3 hover:bg-surface-raised/40 transition">
                  <!-- Left: Scaled Canonical Ingredient -->
                  <div class="lg:col-span-5 flex items-start gap-2.5 min-w-0">
                    <span
                      class={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                        appState.pantryEnabled && res.inPantry
                          ? 'bg-success'
                          : res.isStaple
                            ? 'bg-muted/50'
                            : res.productId
                              ? 'bg-primary'
                              : 'bg-warning'
                      }`}
                    ></span>
                    <div class="min-w-0 space-y-0.5">
                      <p class="text-sm leading-snug text-fg">
                        {#if scaledAmt}
                          <strong class="font-bold tabular-nums text-primary">{scaledAmt}</strong>
                          {' '}
                        {/if}
                        <span class="font-medium">{ing.canonicalName}</span>
                        {#if ing.prepNote}
                          <span class="text-xs text-muted">, {ing.prepNote}</span>
                        {/if}
                      </p>
                      <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                        {#if res.usedGrams}
                          <span class="tabular-nums">~{Math.round(res.usedGrams * scaleFactor)}g</span>
                        {/if}
                        {#if ing.isOptional}
                          <Badge tone="neutral">Optional</Badge>
                        {/if}
                        {#if ing.isStaple}
                          <Badge tone="neutral">Staple</Badge>
                        {/if}
                        {#if appState.pantryEnabled && res.inPantry}
                          <Badge tone="success">
                            <CheckCircle2 class="h-2.5 w-2.5" /> In Pantry
                          </Badge>
                        {/if}
                      </div>
                    </div>
                  </div>

                  <!-- Right: Bound Local Product Card Mini-Row -->
                  <div class="lg:col-span-7 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 rounded-xl border border-border/80 bg-surface-raised px-2.5 py-2">
                    <div class="flex items-center gap-2.5 min-w-0 flex-1">
                      {#if thumb}
                        <img
                          src={thumb}
                          alt=""
                          loading="lazy"
                          referrerpolicy="no-referrer"
                          class="h-10 w-10 shrink-0 rounded-lg border border-border bg-surface object-contain p-0.5"
                        />
                      {:else}
                        <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-muted">
                          <Store class="h-4 w-4" />
                        </div>
                      {/if}

                      <div class="min-w-0 flex-1">
                        <div class="flex flex-wrap items-center gap-1.5">
                          <p class="truncate text-xs font-semibold text-fg">
                            {#if res.productName}
                              {res.productBrand ? `${res.productBrand} · ` : ''}{res.productName}
                            {:else}
                              <span class="italic text-muted">Unbound — generic baseline</span>
                            {/if}
                          </p>
                          <Badge tone={tier.tone}>{tier.text}</Badge>
                        </div>

                        <div class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums text-muted">
                          {#if !isPediatric}
                            <span class="font-semibold text-fg">{scaledCal} kcal</span>
                          {/if}
                          <span class="text-macro-protein font-medium">{scaledP}g P</span>
                          <span>{scaledC}g C</span>
                          <span>{scaledF}g F</span>
                          {#if typeof res.amortizedCents === 'number' && res.amortizedCents > 0}
                            <span class="font-semibold text-primary">
                              · {formatCents(Math.round(res.amortizedCents * scaleFactor))} used
                            </span>
                          {:else if typeof res.packagePriceCents === 'number' && res.packagePriceCents > 0}
                            <span>· pkg {formatCents(res.packagePriceCents)}</span>
                          {/if}
                        </div>
                      </div>
                    </div>

                    {#if canEditBindings}
                      <Button
                        size="sm"
                        variant="outline"
                        class="shrink-0"
                        onclick={() => openSwapPicker(ing)}
                      >
                        <ArrowLeftRight class="h-3 w-3" /> Swap
                      </Button>
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</Card>

<!-- 1-Click Swap Local Product Dialog -->
<Dialog
  open={swapIng !== null}
  onclose={() => (swapIng = null)}
  size="lg"
  title={swapIng ? `Bind Local Product — ${swapIng.canonicalName}` : 'Bind Product'}
  description={appState.pantryEnabled
    ? 'Search your Pantry or active Product Catalog to compute exact macros & local store pricing for this ingredient.'
    : 'Search your active Product Catalog to compute exact macros & local store pricing for this ingredient.'}
>
  {#if swapIng}
    {@const activeBinding = bindingsByIngId.get(swapIng.id) ?? null}
    <div class="space-y-4 text-xs">
      <!-- Search Bar + Preferred Store + Default Staple Checkbox -->
      <form
        onsubmit={(e) => {
          e.preventDefault()
          void runProductSearch()
        }}
        class="flex flex-col sm:flex-row gap-2"
      >
        <div class="relative flex-1">
          <Search class="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted" />
          <input
            type="text"
            bind:value={swapQuery}
            placeholder="Search brand or product (e.g. Duke's Light Mayo, StarKist Tuna)..."
            class="h-9 w-full rounded-lg border border-input bg-surface-raised pl-8 pr-3 text-xs text-fg focus:border-primary focus:outline-none"
          />
        </div>
        <Button type="submit" size="sm" variant="primary" disabled={searchingProducts}>
          {#if searchingProducts}
            <Loader2 class="h-3.5 w-3.5 animate-spin" /> Searching...
          {:else}
            Search Catalog
          {/if}
        </Button>
      </form>

      <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised p-2.5">
        <label class="inline-flex items-center gap-2 cursor-pointer text-fg">
          <input type="checkbox" bind:checked={rememberAsDefault} class="rounded accent-primary" />
          <span>Remember as household staple default for <strong>{swapIng.canonicalKey}</strong></span>
        </label>

        {#if stores.length > 0}
          <select
            bind:value={selectedStoreId}
            aria-label="Preferred local store"
            class="h-8 rounded-lg border border-input bg-surface px-2 text-xs text-fg"
          >
            <option value="">Auto-route store</option>
            {#each stores.filter((s) => s.approved) as st (st.id)}
              <option value={st.id}>{st.name}</option>
            {/each}
          </select>
        {/if}
      </div>

      <!-- Pantry Matches -->
      {#if appState.pantryEnabled && matchedPantryForSwap.length > 0}
        <div class="space-y-1.5">
          <p class="font-semibold text-fg flex items-center gap-1.5">
            <PackageCheck class="h-3.5 w-3.5 text-success" /> In Your Pantry
          </p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {#each matchedPantryForSwap as item (item.id)}
              <button
                type="button"
                disabled={savingBinding || !item.productId}
                onclick={() => item.productId && bindProduct(item.productId)}
                class="flex items-center justify-between gap-2 rounded-xl border border-success/30 bg-success/8 p-2.5 text-left hover:bg-success/15 transition cursor-pointer"
              >
                <div class="min-w-0">
                  <p class="truncate font-semibold text-fg">{item.name}</p>
                  <p class="text-[11px] text-muted">{item.quantityText} · {item.percentRemaining}% left</p>
                </div>
                <Badge tone="success">Use</Badge>
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <!-- Catalog Search Results -->
      <div class="space-y-1.5">
        <p class="font-semibold text-fg">Active Product Catalog ({productResults.length})</p>
        {#if searchingProducts}
          <div class="flex items-center justify-center gap-2 py-8 text-muted">
            <Loader2 class="h-4 w-4 animate-spin" /> Searching catalog...
          </div>
        {:else if productResults.length === 0}
          <p class="py-6 text-center text-muted">
            No matching products found. Try a broader search or run <em>Match All to Local Stores</em>.
          </p>
        {:else}
          <div class="max-h-72 overflow-y-auto space-y-1.5 pr-0.5">
            {#each productResults as prod (prod.id)}
              {@const isBound = activeBinding?.productId === prod.id}
              {@const thumb = productImageSrc(prod.imageUrl)}
              <button
                type="button"
                disabled={savingBinding}
                onclick={() => bindProduct(prod.id)}
                class={`flex w-full items-center justify-between gap-3 rounded-xl border p-2.5 text-left transition cursor-pointer ${
                  isBound
                    ? 'border-primary bg-sidebar-accent/60'
                    : 'border-border bg-surface-raised hover:border-primary/40 hover:bg-hover'
                }`}
              >
                <div class="flex items-center gap-2.5 min-w-0">
                  {#if thumb}
                    <img
                      src={thumb}
                      alt=""
                      loading="lazy"
                      referrerpolicy="no-referrer"
                      class="h-10 w-10 shrink-0 rounded-lg border border-border bg-surface object-contain p-0.5"
                    />
                  {:else}
                    <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-muted">
                      <Store class="h-4 w-4" />
                    </div>
                  {/if}
                  <div class="min-w-0">
                    <p class="truncate font-semibold text-fg">
                      {prod.brand ? `${prod.brand} — ` : ''}{prod.name}
                    </p>
                    <p class="text-[11px] text-muted tabular-nums">
                      {prod.servingSizeText} · {Math.round(prod.calories)} kcal · {prod.proteinG}g P · {prod.carbsG}g C · {prod.fatG}g F
                    </p>
                  </div>
                </div>
                <span class="shrink-0">
                  {#if isBound}
                    <Badge tone="primary"><Check class="h-3 w-3" /> Bound</Badge>
                  {:else}
                    <Badge tone="neutral">Select</Badge>
                  {/if}
                </span>
              </button>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  {/if}

  {#snippet footer()}
    {#if swapIng && bindingsByIngId.has(swapIng.id)}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={savingBinding}
        onclick={() => swapIng && clearBinding(swapIng.id)}
        class="mr-auto text-danger"
      >
        <Trash2 class="h-3.5 w-3.5" /> Remove Binding
      </Button>
    {/if}
    <Button type="button" size="sm" variant="secondary" onclick={() => (swapIng = null)}>
      <X class="h-3.5 w-3.5" /> Close
    </Button>
  {/snippet}
</Dialog>
