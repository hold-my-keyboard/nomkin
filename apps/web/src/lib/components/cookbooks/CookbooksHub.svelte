<script lang="ts">
  import { onMount } from 'svelte'
  import { goto } from '$app/navigation'
  import {
    BookOpen,
    ChevronDown,
    ChevronUp,
    Clock,
    Filter,
    GitFork,
    Globe2,
    History,
    Home,
    Link2,
    Loader2,
    PackageCheck,
    PenLine,
    Plus,
    Search,
    Share2,
    SlidersHorizontal,
    Sparkles,
    Star,
    Store,
    X,
  } from '@lucide/svelte'
  import { Badge, Button, Card, Dialog, RecipeCard, Sheet, type RecipeCardData } from '@meal-plan/ui'
  import { api, type CookbookDTO, type DishFamilyDTO } from '$lib/client/api'
  import {
    cookbooksApi,
    getCookbookCoverTheme,
    toRecipeCardData,
    type HydratedRecipeDTO,
    type SharedWithUsCookbookDTO,
  } from '$lib/client/cookbooks-api'
  import { appState, todayIso } from '$lib/client/state.svelte'
  import MarkdownView from '$lib/components/MarkdownView.svelte'
  import CategoryFamilyTree from './CategoryFamilyTree.svelte'
  import CookbookEditorModal from './CookbookEditorModal.svelte'
  import CookbookShareModal from './CookbookShareModal.svelte'
  import RecipeFormModal from './RecipeFormModal.svelte'
  import WikiHistoryDrawer from './WikiHistoryDrawer.svelte'

  interface Props {
    recipeBasePath?: string
    /** Wired in Phase 3D to open RecipeDiscoveryModal (AI Hunter + 5-Layer URL Importer). */
    onOpenDiscovery?: (ctx?: { cookbookId: string | null }) => void
    onPlanRecipe?: (recipe: HydratedRecipeDTO) => void
    onRecipesLoaded?: (recipes: HydratedRecipeDTO[]) => void
    initialCookbookId?: string | null
    initialFamilyId?: string | null
    isPediatric?: boolean
    compact?: boolean
  }

  let {
    recipeBasePath = '/meals/recipes',
    onOpenDiscovery,
    onPlanRecipe,
    onRecipesLoaded,
    initialCookbookId = null,
    initialFamilyId = null,
    isPediatric,
    compact = false,
  }: Props = $props()

  type ScopeTab = 'household' | 'global' | 'shared'

  let scope = $state<ScopeTab>('household')
  let cookbooks = $state<CookbookDTO[]>([])
  let sharedCookbooks = $state<SharedWithUsCookbookDTO[]>([])
  let selectedCookbookId = $state<string | null>(null)
  let wikiBannerOpen = $state(false)

  let familyTree = $state<DishFamilyDTO[]>([])
  let flatFamilies = $state<DishFamilyDTO[]>([])
  let selectedFamily = $state<DishFamilyDTO | null>(null)
  let mobileTreeOpen = $state(false)

  let recipes = $state<HydratedRecipeDTO[]>([])
  let loadingCookbooks = $state(true)
  let loadingRecipes = $state(true)

  // Search, sort & smart filters
  let searchQ = $state('')
  let sortBy = $state<'newest' | 'protein_desc' | 'protein_density' | 'time_asc' | 'calories_asc'>('newest')
  let pantryReady = $state(false)
  let highProtein = $state(false)
  let quick15 = $state(false)
  let kidApproved = $state(false)
  let localBound = $state(false)
  let showAdvancedCaps = $state(false)
  let maxCalories = $state<string>('')
  let minProtein = $state<string>('')
  let maxCostDollars = $state<string>('')

  // Modals
  let cookbookEditorOpen = $state(false)
  let editingCookbook = $state<CookbookDTO | null>(null)
  let shareModalOpen = $state(false)
  let historyDrawerOpen = $state(false)
  let newRecipeOpen = $state(false)

  // Built-in fallback URL import dialog (used when Phase 3D hasn't attached `onOpenDiscovery`)
  let quickImportOpen = $state(false)
  let quickImportUrl = $state('')
  let quickImporting = $state(false)

  const pediatricMode = $derived(isPediatric ?? appState.isKidProfile)
  const canMutate = $derived(appState.isHouseholdAdmin || appState.isAdmin)

  const visibleCookbooks = $derived.by(() => {
    if (scope === 'global') return cookbooks.filter((c) => c.scope === 'global')
    if (scope === 'household') return cookbooks.filter((c) => c.scope !== 'global')
    return [] as CookbookDTO[]
  })

  const activeCookbook = $derived.by(() => {
    if (scope === 'shared') return null
    if (!selectedCookbookId) return null
    return visibleCookbooks.find((c) => c.id === selectedCookbookId) ?? null
  })

  const activeSharedCookbook = $derived.by(() => {
    if (scope !== 'shared' || !selectedCookbookId) return null
    return sharedCookbooks.find((c) => c.id === selectedCookbookId) ?? null
  })

  const displayedRecipes = $derived.by(() => {
    const maxCents =
      maxCostDollars.trim() && Number(maxCostDollars) > 0
        ? Math.round(Number(maxCostDollars) * 100)
        : null
    return recipes.filter((r) => {
      if (kidApproved && (r.kidFriendlyScore ?? 0) < 4) return false
      if (maxCents !== null) {
        const c = r.estimatedLocalCostPerServingCents
        if (typeof c !== 'number' || c > maxCents) return false
      }
      return true
    })
  })

  const recipeById = $derived.by(() => {
    const map = new Map<string, HydratedRecipeDTO>()
    for (const r of recipes) map.set(r.id, r)
    return map
  })

  async function loadCookbooksAndTaxonomy() {
    loadingCookbooks = true
    try {
      const [cbRes, famRes] = await Promise.all([
        cookbooksApi.listCookbooks('all'),
        cookbooksApi.listDishFamilies(),
      ])
      cookbooks = cbRes.cookbooks
      sharedCookbooks = cbRes.sharedWithUs
      familyTree = famRes.tree
      flatFamilies = famRes.families

      if (initialCookbookId) {
        const foundCb = cbRes.cookbooks.find((c) => c.id === initialCookbookId)
        if (foundCb) {
          scope = foundCb.scope === 'global' ? 'global' : 'household'
          selectedCookbookId = foundCb.id
        } else if (cbRes.sharedWithUs.some((c) => c.id === initialCookbookId)) {
          scope = 'shared'
          selectedCookbookId = initialCookbookId
        }
      }
      if (initialFamilyId) {
        selectedFamily = famRes.families.find((f) => f.id === initialFamilyId) ?? null
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not load cookbooks', 'danger')
    } finally {
      loadingCookbooks = false
    }
  }

  let fetchSeq = 0

  async function loadRecipes() {
    const seq = ++fetchSeq
    loadingRecipes = true
    try {
      const minProtVal = Math.max(
        highProtein ? 30 : 0,
        minProtein.trim() && Number(minProtein) > 0 ? Number(minProtein) : 0,
      )
      const maxCalVal = maxCalories.trim() && Number(maxCalories) > 0 ? Number(maxCalories) : null
      const res = await cookbooksApi.listRecipes({
        scope,
        cookbookId: selectedCookbookId ?? undefined,
        dishFamilyId: selectedFamily?.id ?? undefined,
        q: searchQ.trim() || undefined,
        pantryReady: (appState.pantryEnabled && pantryReady) || undefined,
        boundOnly: localBound || undefined,
        maxMinutes: quick15 ? 15 : undefined,
        minProtein: minProtVal > 0 ? minProtVal : undefined,
        maxCalories: !pediatricMode && maxCalVal ? maxCalVal : undefined,
        sort: sortBy,
        limit: 120,
      })
      if (seq !== fetchSeq) return
      recipes = res.recipes
      onRecipesLoaded?.(res.recipes)
    } catch (err) {
      if (seq !== fetchSeq) return
      appState.pushToast(err instanceof Error ? err.message : 'Could not load recipes', 'danger')
    } finally {
      if (seq === fetchSeq) loadingRecipes = false
    }
  }

  export function refresh() {
    void loadCookbooksAndTaxonomy().then(() => loadRecipes())
  }

  onMount(() => {
    void loadCookbooksAndTaxonomy().then(() => loadRecipes())
  })

  $effect(() => {
    if (typeof window === 'undefined') return
    const onJobFinished = (event: Event) => {
      const detail = (event as CustomEvent<{ jobType?: string }>).detail
      if (
        detail?.jobType === 'match_recipe_stores' ||
        detail?.jobType === 'promote_recipe' ||
        detail?.jobType === 'import_recipe'
      ) {
        refresh()
      }
    }
    window.addEventListener('mealplan:job-finished', onJobFinished)
    return () => window.removeEventListener('mealplan:job-finished', onJobFinished)
  })

  function switchScope(next: ScopeTab) {
    if (scope === next) return
    scope = next
    selectedCookbookId = null
    wikiBannerOpen = false
    void loadRecipes()
  }

  function selectCookbook(id: string | null) {
    selectedCookbookId = selectedCookbookId === id ? null : id
    wikiBannerOpen = false
    void loadRecipes()
  }

  function selectFamily(family: DishFamilyDTO | null) {
    selectedFamily = family
    mobileTreeOpen = false
    void loadRecipes()
  }

  function resetFilters() {
    searchQ = ''
    pantryReady = false
    highProtein = false
    quick15 = false
    kidApproved = false
    localBound = false
    maxCalories = ''
    minProtein = ''
    maxCostDollars = ''
    selectedFamily = null
    void loadRecipes()
  }

  async function handleQuickLog(card: RecipeCardData) {
    try {
      await api.createLog({
        memberId: appState.activeMemberId,
        logDate: todayIso(),
        mealSlot: new Date().getHours() < 11 ? 'breakfast' : new Date().getHours() < 16 ? 'lunch' : 'dinner',
        recipeId: card.id,
        title: card.title,
        captureMethod: 'manual',
        servings: 1,
      })
      appState.pushToast(`Logged 1 serving of "${card.title}"`, 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not log recipe', 'danger')
    }
  }

  async function handleQuickFork(card: RecipeCardData) {
    try {
      const res = await cookbooksApi.forkRecipe(card.id)
      appState.pushToast(`Forked "${res.recipe.title}" to your Family Cookbook`, 'success')
      await goto(`${recipeBasePath}/${res.recipe.id}`)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not fork recipe', 'danger')
    }
  }

  function handleDiscoveryClick() {
    if (onOpenDiscovery) {
      onOpenDiscovery({ cookbookId: scope === 'household' ? selectedCookbookId : null })
      return
    }
    quickImportOpen = true
  }

  async function handleQuickImportSubmit(e: SubmitEvent) {
    e.preventDefault()
    if (!quickImportUrl.trim() || quickImporting) return
    quickImporting = true
    try {
      const res = await cookbooksApi.importRecipeUrl({
        url: quickImportUrl.trim(),
        cookbookId: scope === 'household' ? selectedCookbookId : null,
      })
      if (!res.ok || !res.recipe) throw new Error(res.error ?? 'Could not import recipe URL')
      quickImportUrl = ''
      quickImportOpen = false
      appState.pushToast(`Imported "${res.recipe.title}"`, 'success')
      await loadRecipes()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Import failed', 'danger')
    } finally {
      quickImporting = false
    }
  }

  const activeFilterCount = $derived(
    [appState.pantryEnabled && pantryReady, highProtein, quick15, kidApproved, localBound, Boolean(maxCalories), Boolean(minProtein), Boolean(maxCostDollars), Boolean(selectedFamily)].filter(Boolean).length,
  )
</script>

<div class="space-y-4">
  <!-- Top Bar: 3-Segment Scope Switcher + Primary Actions -->
  <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
    <div
      role="tablist"
      aria-label="Cookbook Scope"
      class="inline-grid grid-cols-3 rounded-xl border border-border bg-surface p-1 shadow-xs"
    >
      <button
        type="button"
        role="tab"
        aria-selected={scope === 'household'}
        onclick={() => switchScope('household')}
        class={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 sm:px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
          scope === 'household'
            ? 'bg-primary text-primary-fg shadow-xs'
            : 'text-muted hover:text-fg hover:bg-hover'
        }`}
      >
        <Home class="h-3.5 w-3.5 shrink-0" />
        <span class="truncate">Family</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={scope === 'global'}
        onclick={() => switchScope('global')}
        class={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 sm:px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
          scope === 'global'
            ? 'bg-primary text-primary-fg shadow-xs'
            : 'text-muted hover:text-fg hover:bg-hover'
        }`}
      >
        <Globe2 class="h-3.5 w-3.5 shrink-0" />
        <span class="truncate">Global Official</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={scope === 'shared'}
        onclick={() => switchScope('shared')}
        class={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 sm:px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer ${
          scope === 'shared'
            ? 'bg-primary text-primary-fg shadow-xs'
            : 'text-muted hover:text-fg hover:bg-hover'
        }`}
      >
        <Share2 class="h-3.5 w-3.5 shrink-0" />
        <span class="truncate">Shared ({sharedCookbooks.length})</span>
      </button>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      {#if canMutate}
        <Button size="sm" variant="secondary" onclick={handleDiscoveryClick}>
          <Sparkles class="h-3.5 w-3.5 text-primary" /> Discover / Import
        </Button>
        <Button size="sm" variant="primary" onclick={() => (newRecipeOpen = true)}>
          <Plus class="h-3.5 w-3.5" /> New Recipe
        </Button>
      {/if}
    </div>
  </div>

  <!-- Horizontal Cookbook Shelf -->
  <div class="space-y-2.5">
    <div class="flex items-center justify-between gap-2">
      <p class="text-xs font-semibold text-fg flex items-center gap-1.5">
        <BookOpen class="h-3.5 w-3.5 text-primary" />
        {#if scope === 'household'}
          Family Cookbooks
        {:else if scope === 'global'}
          Global Official Collections
        {:else}
          Shared With Your Household
        {/if}
      </p>
      {#if canMutate && scope === 'household'}
        <button
          type="button"
          onclick={() => {
            editingCookbook = null
            cookbookEditorOpen = true
          }}
          class="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-fg hover:bg-hover"
        >
          <Plus class="h-3 w-3 text-primary" /> New Cookbook
        </button>
      {/if}
    </div>

    {#if loadingCookbooks}
      <div class="flex gap-2.5 overflow-x-auto pb-1">
        {#each [1, 2, 3] as n (n)}
          <div class="h-20 w-52 shrink-0 animate-pulse rounded-xl border border-border bg-surface-raised"></div>
        {/each}
      </div>
    {:else if scope === 'shared'}
      {#if sharedCookbooks.length === 0}
        <div class="rounded-xl border border-dashed border-border bg-surface p-4 text-xs text-muted">
          No other households have shared a cookbook with you yet. You can also open any <code>/share/cookbook/...</code> link directly to browse &amp; fork!
        </div>
      {:else}
        <div class="flex gap-2.5 overflow-x-auto pb-1">
          {#each sharedCookbooks as scb (scb.id)}
            {@const theme = getCookbookCoverTheme(scb.coverTheme)}
            {@const selected = selectedCookbookId === scb.id}
            <button
              type="button"
              onclick={() => selectCookbook(scb.id)}
              class={`relative flex h-20 w-56 shrink-0 cursor-pointer flex-col justify-between overflow-hidden rounded-xl bg-gradient-to-br p-3 text-left transition ${theme.gradient} ${
                selected ? 'ring-2 ring-primary ring-offset-2 ring-offset-bg' : 'opacity-90 hover:opacity-100'
              }`}
            >
              <div class="flex items-center justify-between gap-1">
                <span class="rounded-full bg-black/30 px-2 py-0.5 text-[10px] font-semibold text-white backdrop-blur-xs capitalize">
                  {scb.permission}
                </span>
                <span class="rounded-full bg-black/30 px-2 py-0.5 text-[10px] font-bold tabular-nums text-white">
                  {scb.recipeCount}
                </span>
              </div>
              <p class="truncate text-xs font-bold text-white drop-shadow-xs">{scb.title}</p>
            </button>
          {/each}
        </div>
      {/if}
    {:else}
      <div class="flex gap-2.5 overflow-x-auto pb-1">
        <!-- "All in scope" pill card -->
        <button
          type="button"
          onclick={() => selectCookbook(null)}
          class={`flex h-20 w-40 shrink-0 cursor-pointer flex-col justify-between rounded-xl border p-3 text-left transition ${
            selectedCookbookId === null
              ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg ring-1 ring-primary/30'
              : 'border-border bg-surface text-fg hover:bg-hover'
          }`}
        >
          <BookOpen class="h-4 w-4 text-primary" />
          <div>
            <p class="text-xs font-bold leading-tight">
              All {scope === 'global' ? 'Global' : 'Family'}
            </p>
            <p class="text-[10px] text-muted tabular-nums">{visibleCookbooks.length} books</p>
          </div>
        </button>

        {#each visibleCookbooks as cb (cb.id)}
          {@const theme = getCookbookCoverTheme(cb.coverTheme)}
          {@const selected = selectedCookbookId === cb.id}
          <button
            type="button"
            onclick={() => selectCookbook(cb.id)}
            class={`relative flex h-20 w-56 shrink-0 cursor-pointer flex-col justify-between overflow-hidden rounded-xl bg-gradient-to-br p-3 text-left transition ${theme.gradient} ${
              selected ? 'ring-2 ring-primary ring-offset-2 ring-offset-bg' : 'opacity-90 hover:opacity-100'
            }`}
          >
            {#if cb.coverImageUrl}
              <img
                src={`/api/products/image-proxy?url=${encodeURIComponent(cb.coverImageUrl)}`}
                alt=""
                loading="lazy"
                referrerpolicy="no-referrer"
                class="absolute inset-0 h-full w-full object-cover opacity-45"
              />
              <div class="absolute inset-0 bg-gradient-to-t from-black/70 via-black/30 to-black/20"></div>
            {/if}
            <div class="relative flex items-center justify-between gap-1">
              <span class="rounded-full bg-black/35 px-2 py-0.5 text-[10px] font-semibold text-white backdrop-blur-xs">
                {cb.isDefault ? 'Default' : cb.scope === 'personal' ? 'Personal' : cb.scope === 'global' ? 'Official' : 'Family'}
              </span>
              <span class="rounded-full bg-black/35 px-2 py-0.5 text-[10px] font-bold tabular-nums text-white backdrop-blur-xs">
                {cb.recipeCount ?? 0} recipes
              </span>
            </div>
            <div class="relative min-w-0">
              <p class="truncate text-xs font-bold text-white drop-shadow-xs">{cb.title}</p>
              {#if cb.description}
                <p class="truncate text-[10px] text-white/80">{cb.description}</p>
              {/if}
            </div>
          </button>
        {/each}
      </div>
    {/if}

    <!-- Selected Cookbook Collapsible Wiki Intro & Management Banner -->
    {#if activeCookbook || activeSharedCookbook}
      {@const cbTitle = activeCookbook?.title ?? activeSharedCookbook?.title ?? ''}
      {@const cbDesc = activeCookbook?.description ?? activeSharedCookbook?.description ?? null}
      {@const cbWiki = activeCookbook?.wikiMarkdown ?? activeSharedCookbook?.wikiMarkdown ?? ''}
      {@const cbRev = activeCookbook?.currentRevision ?? activeSharedCookbook?.currentRevision ?? 1}
      {@const cbChapters = activeCookbook?.chaptersJson ?? activeSharedCookbook?.chaptersJson ?? []}
      <div class="rounded-xl border border-border bg-surface p-3.5 space-y-2.5">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="text-sm font-bold text-fg">{cbTitle}</h3>
              <Badge tone="neutral">v{cbRev}</Badge>
            </div>
            {#if cbDesc}
              <p class="mt-0.5 text-xs text-muted">{cbDesc}</p>
            {/if}
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            {#if cbWiki.trim()}
              <Button size="sm" variant="ghost" onclick={() => (wikiBannerOpen = !wikiBannerOpen)}>
                {#if wikiBannerOpen}
                  <ChevronUp class="h-3.5 w-3.5" /> Hide Wiki Intro
                {:else}
                  <ChevronDown class="h-3.5 w-3.5" /> Read Wiki Intro
                {/if}
              </Button>
            {/if}
            {#if activeCookbook}
              <Button size="sm" variant="ghost" onclick={() => (historyDrawerOpen = true)}>
                <History class="h-3.5 w-3.5" /> History
              </Button>
              {#if canMutate && (activeCookbook.scope !== 'global' || appState.isAdmin)}
                <Button
                  size="sm"
                  variant="secondary"
                  onclick={() => {
                    editingCookbook = activeCookbook
                    cookbookEditorOpen = true
                  }}
                >
                  <PenLine class="h-3.5 w-3.5" /> Edit
                </Button>
              {/if}
              {#if canMutate && activeCookbook.scope !== 'global'}
                <Button size="sm" variant="secondary" onclick={() => (shareModalOpen = true)}>
                  <Share2 class="h-3.5 w-3.5" /> Share
                </Button>
              {/if}
            {/if}
          </div>
        </div>

        {#if cbChapters.length > 0}
          <div class="flex flex-wrap gap-1.5">
            {#each cbChapters as chapter (chapter)}
              <Badge tone="primary">{chapter}</Badge>
            {/each}
          </div>
        {/if}

        {#if wikiBannerOpen && cbWiki.trim()}
          <div class="rounded-xl border border-border bg-surface-raised p-3.5">
            <MarkdownView content={cbWiki} />
          </div>
        {/if}
      </div>
    {/if}
  </div>

  <!-- 2-Column Main Layout: Category/DishFamily Sidebar (Desktop) + Filters & Recipe Grid -->
  <div class={`grid grid-cols-1 gap-4 ${compact ? '' : 'lg:grid-cols-12'}`}>
    {#if !compact}
      <aside class="hidden lg:block lg:col-span-3">
        <Card class="sticky top-4">
          <CategoryFamilyTree
            tree={familyTree}
            selectedId={selectedFamily?.id ?? null}
            onselect={selectFamily}
            totalCount={recipes.length}
            canCreate={canMutate}
            oncreated={() => void loadCookbooksAndTaxonomy()}
          />
        </Card>
      </aside>
    {/if}

    <div class={`space-y-3 min-w-0 ${compact ? '' : 'lg:col-span-9'}`}>
      <!-- Search, Mobile Categories Trigger, Sort & Smart Filter Chips -->
      <div class="rounded-xl border border-border bg-surface p-3 space-y-2.5">
        <div class="flex flex-col sm:flex-row gap-2">
          <div class="relative flex-1 min-w-0">
            <Search class="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
            <input
              type="text"
              bind:value={searchQ}
              oninput={() => void loadRecipes()}
              placeholder="Search recipes, ingredients, dish families, or wiki notes..."
              class="h-9 w-full rounded-lg border border-input bg-surface-raised pl-9 pr-8 text-xs sm:text-sm text-fg focus:border-primary focus:outline-none"
            />
            {#if searchQ}
              <button
                type="button"
                onclick={() => {
                  searchQ = ''
                  void loadRecipes()
                }}
                aria-label="Clear search"
                class="absolute right-2.5 top-2.5 cursor-pointer text-muted hover:text-fg"
              >
                <X class="h-4 w-4" />
              </button>
            {/if}
          </div>

          <div class="flex items-center gap-1.5">
            <button
              type="button"
              onclick={() => (mobileTreeOpen = true)}
              class={`${compact ? 'inline-flex' : 'inline-flex lg:hidden'} h-9 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition ${
                selectedFamily
                  ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg'
                  : 'border-border bg-surface-raised text-fg hover:bg-hover'
              }`}
            >
              <Filter class="h-3.5 w-3.5" />
              <span class="max-w-28 truncate">{selectedFamily?.name ?? 'Categories'}</span>
            </button>

            <select
              bind:value={sortBy}
              onchange={() => void loadRecipes()}
              aria-label="Sort recipes"
              class="h-9 rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
            >
              <option value="newest">Newest</option>
              <option value="protein_desc">Highest Protein</option>
              {#if !pediatricMode}
                <option value="protein_density">Protein Density</option>
                <option value="calories_asc">Lowest Calories</option>
              {/if}
              <option value="time_asc">Quickest</option>
            </select>

            <button
              type="button"
              onclick={() => (showAdvancedCaps = !showAdvancedCaps)}
              class={`inline-flex h-9 cursor-pointer items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition ${
                showAdvancedCaps || maxCalories || minProtein || maxCostDollars
                  ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg'
                  : 'border-border bg-surface-raised text-muted hover:text-fg'
              }`}
              title="Macro & budget caps"
            >
              <SlidersHorizontal class="h-3.5 w-3.5" />
              <span class="hidden sm:inline">Caps</span>
            </button>
          </div>
        </div>

        <!-- Smart Filter Chips -->
        <div class="flex flex-wrap items-center gap-1.5">
          {#if appState.pantryEnabled}
            <button
              type="button"
              onclick={() => {
                pantryReady = !pantryReady
                void loadRecipes()
              }}
              class={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                pantryReady
                  ? 'border-success bg-success/15 text-success font-semibold'
                  : 'border-border bg-surface-raised text-fg hover:bg-hover'
              }`}
            >
              <PackageCheck class="h-3 w-3" /> Pantry Ready
            </button>
          {/if}

          <button
            type="button"
            onclick={() => {
              highProtein = !highProtein
              void loadRecipes()
            }}
            class={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
              highProtein
                ? 'border-primary bg-primary text-primary-fg font-semibold'
                : 'border-border bg-surface-raised text-fg hover:bg-hover'
            }`}
          >
            High-Protein (30g+)
          </button>

          <button
            type="button"
            onclick={() => {
              quick15 = !quick15
              void loadRecipes()
            }}
            class={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
              quick15
                ? 'border-primary bg-primary text-primary-fg font-semibold'
                : 'border-border bg-surface-raised text-fg hover:bg-hover'
            }`}
          >
            <Clock class="h-3 w-3" /> ≤15m
          </button>

          <button
            type="button"
            onclick={() => (kidApproved = !kidApproved)}
            class={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
              kidApproved
                ? 'border-warning bg-warning/15 text-warning font-semibold'
                : 'border-border bg-surface-raised text-fg hover:bg-hover'
            }`}
          >
            <Star class="h-3 w-3" /> Kid-Approved
          </button>

          <button
            type="button"
            onclick={() => {
              localBound = !localBound
              void loadRecipes()
            }}
            class={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
              localBound
                ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg font-semibold'
                : 'border-border bg-surface-raised text-fg hover:bg-hover'
            }`}
          >
            <Store class="h-3 w-3" /> Local Store Bound
          </button>

          {#if activeFilterCount > 0}
            <button
              type="button"
              onclick={resetFilters}
              class="ml-auto inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted hover:text-danger"
            >
              <X class="h-3 w-3" /> Clear ({activeFilterCount})
            </button>
          {/if}
        </div>

        <!-- Optional Macro & Budget Caps -->
        {#if showAdvancedCaps}
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 border-t border-border pt-2.5 text-xs">
            {#if !pediatricMode}
              <label class="space-y-1">
                <span class="text-[11px] text-muted">Max Calories / serv</span>
                <input
                  type="number"
                  min="50"
                  step="50"
                  bind:value={maxCalories}
                  onchange={() => void loadRecipes()}
                  placeholder="e.g. 600"
                  class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg"
                />
              </label>
            {/if}
            <label class="space-y-1">
              <span class="text-[11px] text-muted">Min Protein (g) / serv</span>
              <input
                type="number"
                min="0"
                step="5"
                bind:value={minProtein}
                onchange={() => void loadRecipes()}
                placeholder="e.g. 25"
                class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg"
              />
            </label>
            <label class="space-y-1">
              <span class="text-[11px] text-muted">Max Local Cost ($/serv)</span>
              <input
                type="number"
                min="0.5"
                step="any"
                bind:value={maxCostDollars}
                placeholder="e.g. 4.00"
                class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg"
              />
            </label>
          </div>
        {/if}
      </div>

      <!-- Active Category Filter Breadcrumb -->
      {#if selectedFamily}
        <div class="flex items-center justify-between gap-2 rounded-xl border border-primary/25 bg-sidebar-accent/40 px-3 py-2 text-xs">
          <span class="font-semibold text-sidebar-accent-fg truncate">
            Category: {selectedFamily.path.replace(/\//g, ' › ')}
          </span>
          <button
            type="button"
            onclick={() => selectFamily(null)}
            class="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            <X class="h-3.5 w-3.5" /> Show all
          </button>
        </div>
      {/if}

      <!-- Uniform RecipeCard Grid -->
      {#if loadingRecipes}
        <div class={`grid gap-4 ${compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3'}`}>
          {#each [1, 2, 3, 4, 5, 6] as n (n)}
            <div class="h-96 animate-pulse rounded-2xl border border-border bg-surface"></div>
          {/each}
        </div>
      {:else if displayedRecipes.length === 0}
        <Card>
          <div class="py-10 text-center space-y-2.5">
            <BookOpen class="h-8 w-8 text-muted mx-auto opacity-70" />
            <p class="text-sm font-semibold text-fg">
              {activeFilterCount > 0 || searchQ.trim()
                ? 'No recipes match these filters'
                : scope === 'global'
                  ? 'Global Official Cookbook is ready for your first promoted recipe'
                  : scope === 'shared'
                    ? 'No shared recipes yet'
                    : 'Your Family Cookbook is ready'}
            </p>
            <p class="text-xs text-muted max-w-md mx-auto">
              {activeFilterCount > 0 || searchQ.trim()
                ? 'Try clearing a filter chip or broadening your search.'
                : 'Create a family staple from scratch, import a recipe URL, or save any decomposed meal right from your Food Log.'}
            </p>
            <div class="flex flex-wrap justify-center gap-2 pt-1">
              {#if activeFilterCount > 0 || searchQ.trim()}
                <Button size="sm" variant="secondary" onclick={resetFilters}>Reset Filters</Button>
              {/if}
              {#if canMutate}
                <Button size="sm" variant="secondary" onclick={handleDiscoveryClick}>
                  <Sparkles class="h-3.5 w-3.5" /> Discover / Import
                </Button>
                <Button size="sm" variant="primary" onclick={() => (newRecipeOpen = true)}>
                  <Plus class="h-3.5 w-3.5" /> New Recipe
                </Button>
              {/if}
            </div>
          </div>
        </Card>
      {:else}
        <div class={`grid gap-4 ${compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3'}`}>
          {#each displayedRecipes as rec (rec.id)}
            {@const cardData = toRecipeCardData(rec, {
              scopeOverride: scope === 'shared' ? 'shared' : rec.scope,
            })}
            <RecipeCard
              recipe={cardData}
              href={`${recipeBasePath}/${rec.id}`}
              isPediatric={pediatricMode}
              onlog={handleQuickLog}
              onplan={onPlanRecipe
                ? (c) => {
                    const full = recipeById.get(c.id)
                    if (full) onPlanRecipe(full)
                  }
                : undefined}
              onfork={scope !== 'household' && canMutate ? handleQuickFork : undefined}
            />
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>

<!-- Mobile Category & Dish Family Sheet -->
<Sheet
  bind:open={mobileTreeOpen}
  onclose={() => (mobileTreeOpen = false)}
  side="bottom"
  title="Categories & Dish Families"
  description="Filter recipes across 2+ levels of culinary categories."
>
  <CategoryFamilyTree
    tree={familyTree}
    selectedId={selectedFamily?.id ?? null}
    onselect={selectFamily}
    totalCount={recipes.length}
    canCreate={canMutate}
    compact={true}
    oncreated={() => void loadCookbooksAndTaxonomy()}
  />
</Sheet>

<!-- Cookbook Editor Modal -->
<CookbookEditorModal
  bind:open={cookbookEditorOpen}
  cookbook={editingCookbook}
  onclose={() => {
    cookbookEditorOpen = false
    editingCookbook = null
  }}
  onsaved={(saved) => {
    void loadCookbooksAndTaxonomy()
    selectedCookbookId = saved.id
    void loadRecipes()
  }}
/>

<!-- Cookbook Share Modal -->
{#if activeCookbook}
  <CookbookShareModal
    bind:open={shareModalOpen}
    cookbookId={activeCookbook.id}
    cookbookTitle={activeCookbook.title}
    onclose={() => (shareModalOpen = false)}
  />

  <WikiHistoryDrawer
    bind:open={historyDrawerOpen}
    entityType="cookbook"
    entityId={activeCookbook.id}
    entityTitle={activeCookbook.title}
    scope={activeCookbook.scope}
    canRestore={canMutate}
    canRestoreStructure={activeCookbook.scope !== 'global' || appState.isAdmin}
    onclose={() => (historyDrawerOpen = false)}
    onrestoredCookbook={() => void loadCookbooksAndTaxonomy()}
  />
{/if}

<!-- + New Recipe Creator Modal -->
<RecipeFormModal
  bind:open={newRecipeOpen}
  {cookbooks}
  families={flatFamilies}
  defaultCookbookId={scope === 'household' ? selectedCookbookId : null}
  defaultDishFamilyId={selectedFamily?.id ?? null}
  onclose={() => (newRecipeOpen = false)}
  onsaved={(created) => {
    void loadCookbooksAndTaxonomy()
    void loadRecipes()
    void goto(`${recipeBasePath}/${created.id}`)
  }}
/>

<!-- Built-in Fallback URL Importer Dialog (used only when onOpenDiscovery isn't wired yet) -->
<Dialog
  bind:open={quickImportOpen}
  onclose={() => (quickImportOpen = false)}
  size="md"
  title="Import Recipe from URL"
  description="Paste any public recipe blog URL to extract typed ingredients, steps, and nutrition."
>
  <form id="quick-url-import" onsubmit={handleQuickImportSubmit} class="space-y-3 text-xs">
    <div class="relative">
      <Link2 class="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
      <input
        type="url"
        required
        bind:value={quickImportUrl}
        placeholder="https://example.com/high-protein-tuna-sandwich"
        class="h-10 w-full rounded-lg border border-input bg-surface-raised pl-9 pr-3 text-sm text-fg focus:border-primary focus:outline-none"
      />
    </div>
    <p class="text-[11px] text-muted">
      Uses our SSRF-safe 5-layer extractor with automatic duplicate detection against your Family and Global Cookbooks.
    </p>
  </form>
  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={() => (quickImportOpen = false)}>Cancel</Button>
    <Button type="submit" form="quick-url-import" size="sm" variant="primary" disabled={quickImporting || !quickImportUrl.trim()}>
      {#if quickImporting}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Extracting...
      {:else}
        <GitFork class="h-3.5 w-3.5" /> Import Recipe
      {/if}
    </Button>
  {/snippet}
</Dialog>
