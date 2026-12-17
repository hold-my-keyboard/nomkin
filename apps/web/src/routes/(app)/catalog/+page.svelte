<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { sanitizeHref } from '$lib/client/markdown'
  import {
    computeSwapSavings,
    computeUnitPricing,
    formatCents,
    proteinPer100Kcal,
  } from '@meal-plan/domain'
  import { Badge, Button, Card, Dialog, ProductCard, Select, VoiceInput, type SelectOption } from '@meal-plan/ui'
  import {
    ArrowLeftRight,
    ArrowUpDown,
    Barcode,
    CheckCircle2,
    ExternalLink,
    Filter,
    ImagePlus,
    Leaf,
    Link2,
    Loader2,
    Plus,
    ScanLine,
    Search,
    ShoppingCart,
    Sparkles,
    Trash2,
    Upload,
    Wand2,
    X,
  } from '@lucide/svelte'
  import { api, type ProductDTO } from '$lib/client/api'
  import {
    DISCOVERY_IDEAS,
    catalogApi,
    fileToResizedDataUrl,
    productImageSrc,
    sortCatalogProducts,
    splitIngredients,
    storeChipsFor,
    toCatalogCardData,
    type CatalogSort,
  } from '$lib/client/catalog-api'
  import { appState, startOfWeekIso, todayIso } from '$lib/client/state.svelte'
  import MarkdownView from '$lib/components/MarkdownView.svelte'

  // Search & filters
  let query = $state('')
  let maxCal = $state<string>('')
  let minProtein = $state<string>('')
  let novaFilter = $state<string>('')
  let flagFilter = $state('')
  let storeFilter = $state('')
  let sourceFilter = $state('')
  let sortBy = $state<CatalogSort>('newest')
  let products = $state<ProductDTO[]>([])
  let totalCount = $state(0)
  let loading = $state(true)
  let catalogEverLoaded = $state(false)

  // AI discovery
  let researchQuery = $state('')
  let researching = $state(false)
  let activePrompt = $state('')
  let researchSummary = $state<string | null>(null)
  let researchError = $state<string | null>(null)
  let builtCards = $state<ProductDTO[]>([])
  let highlightIds = $state<string[]>([])
  let researchElapsed = $state(0)
  let researchTimer: ReturnType<typeof setInterval> | null = null

  // Detail modal
  let detailOpen = $state(false)
  let detailId = $state<string | null>(null)
  let logMultiplier = $state(1)
  let confirmDelete = $state(false)
  let deleting = $state(false)
  let imageUrlInput = $state('')
  let showUrlInput = $state(false)
  let uploadingImage = $state(false)
  let detailImgFailures = $state<string[]>([])
  let fileInput = $state<HTMLInputElement | null>(null)

  // Photo discovery
  let findingImageIds = $state<string[]>([])

  // Swap Comparison Dialog
  let swapDialogOpen = $state(false)
  let swapCurrent = $state<ProductDTO | null>(null)
  let swapTarget = $state<ProductDTO | null>(null)
  let servingsPerWeek = $state(7)

  // Manual product creation (blank form — never prefilled demo products)
  const BLANK_PRODUCT = {
    name: '',
    brand: '',
    servingSizeText: '',
    servingWeightGrams: 0,
    servingsPerContainer: 0,
    calories: 0,
    proteinG: 0,
    carbsG: 0,
    fatG: 0,
    fiberG: 0,
    addedSugarG: 0,
    sodiumMg: 0,
    upc: '',
    imageUrl: '',
    ingredientsText: '',
  }
  let createOpen = $state(false)
  let newProd = $state({ ...BLANK_PRODUCT })

  // Quick Barcode
  let upcQuery = $state('')
  let lookingUpUpc = $state(false)

  let searchTimer: ReturnType<typeof setTimeout> | null = null

  const NOVA_OPTIONS: SelectOption[] = [
    { value: '', label: 'Any NOVA' },
    { value: '1', label: 'NOVA 1 (Unprocessed)' },
    { value: '2', label: 'NOVA 2 (Culinary)' },
    { value: '3', label: 'NOVA 3 (Processed)' },
    { value: '4', label: 'NOVA 4 (Ultra-Processed)' },
  ]

  const FLAG_OPTIONS: SelectOption[] = [
    { value: '', label: 'All Ingredient Flags' },
    { value: 'high_protein', label: 'High Protein (≥10g/100kcal)' },
    { value: 'high_fiber', label: 'High Fiber (≥5g)' },
    { value: 'high_added_sugar', label: 'High Added Sugar' },
    { value: 'seed_oils', label: 'Seed Oils' },
    { value: 'artificial_sweeteners', label: 'Artificial Sweeteners' },
    { value: 'high_sodium', label: 'High Sodium' },
    { value: 'ultra_processed_markers', label: 'UPF Markers' },
  ]

  let storeOptions = $state<SelectOption[]>([{ value: '', label: 'All Stores' }])

  const SOURCE_OPTIONS: SelectOption[] = [
    { value: '', label: 'All Sources' },
    { value: 'ai_researched', label: 'AI Researched' },
    { value: 'opennutrition', label: 'OpenNutrition' },
    { value: 'usda', label: 'USDA FDC' },
    { value: 'openfoodfacts', label: 'Open Food Facts' },
    { value: 'manual', label: 'Manual' },
    { value: 'label_ocr', label: 'Label Photo' },
  ]

  const SORT_OPTIONS: SelectOption[] = [
    { value: 'newest', label: 'Newest' },
    { value: 'protein', label: 'Highest Protein' },
    { value: 'calories', label: 'Lowest Calories' },
    { value: 'density', label: 'Best Protein Density' },
  ]

  const RESEARCH_PHASES = [
    { at: 0, label: 'Searching stores, manufacturers & Open Food Facts' },
    { at: 10, label: 'Reading nutrition labels & ingredient lists' },
    { at: 28, label: 'Finding real product photos & store prices' },
    { at: 50, label: 'Building your visual product cards' },
    { at: 85, label: 'Finishing up — comparing the best picks' },
  ]

  const filtersActive = $derived(
    Boolean(query.trim() || maxCal || minProtein || novaFilter || flagFilter || storeFilter || sourceFilter),
  )

  const researchPhase = $derived(
    [...RESEARCH_PHASES].reverse().find((p) => researchElapsed >= p.at)?.label ?? RESEARCH_PHASES[0]!.label,
  )
  const researchProgress = $derived(Math.min(95, Math.round(8 + (researchElapsed / 100) * 87)))

  /** Freshly built cards float to the top (highlighted); the rest follow the chosen sort. */
  const displayProducts = $derived.by(() => {
    const highlighted = highlightIds
      .map((id) => products.find((p) => p.id === id) ?? builtCards.find((p) => p.id === id))
      .filter((p): p is ProductDTO => Boolean(p))
    const rest = products.filter((p) => !highlightIds.includes(p.id))
    return [...highlighted, ...sortCatalogProducts(rest, sortBy)]
  })

  const detailProduct = $derived(
    detailId ? (products.find((p) => p.id === detailId) ?? builtCards.find((p) => p.id === detailId) ?? null) : null,
  )

  const detailImageCandidates = $derived.by(() => {
    const raw = detailProduct?.imageUrl?.trim()
    if (!raw) return [] as string[]
    const proxied = productImageSrc(raw)
    return [...new Set([proxied, raw].filter((u): u is string => Boolean(u)))]
  })
  const detailImageSrc = $derived(detailImageCandidates.find((u) => !detailImgFailures.includes(u)) ?? null)

  const productOptions = $derived<SelectOption[]>(
    products.map((p) => ({
      value: p.id,
      label: `${p.brand ? `${p.brand} ` : ''}${p.name} (${p.calories} kcal)`,
    })),
  )

  function swapStateFor(p: ProductDTO): 'current' | 'target' | null {
    if (swapCurrent?.id === p.id) return 'current'
    if (swapTarget?.id === p.id) return 'target'
    return null
  }

  function replaceProduct(updated: ProductDTO) {
    products = products.map((p) => (p.id === updated.id ? { ...p, ...updated } : p))
    builtCards = builtCards.map((p) => (p.id === updated.id ? { ...p, ...updated } : p))
    if (swapCurrent?.id === updated.id) swapCurrent = { ...swapCurrent, ...updated }
    if (swapTarget?.id === updated.id) swapTarget = { ...swapTarget, ...updated }
  }

  async function runSearch() {
    loading = true
    try {
      const res = await api.searchProducts({
        q: query.trim() || undefined,
        maxCal: maxCal ? Number(maxCal) : null,
        minProtein: minProtein ? Number(minProtein) : null,
        novaGroup: novaFilter ? Number(novaFilter) : null,
        flag: flagFilter || undefined,
        store: storeFilter || undefined,
        source: sourceFilter || undefined,
        limit: 60,
      })
      products = res.products
      totalCount = res.total
      catalogEverLoaded = true
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Catalog search failed', 'danger')
    } finally {
      loading = false
    }
  }

  function scheduleSearch() {
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      void runSearch()
    }, 220)
  }

  function clearFilters() {
    query = ''
    maxCal = ''
    minProtein = ''
    novaFilter = ''
    flagFilter = ''
    storeFilter = ''
    sourceFilter = ''
    void runSearch()
  }

  onMount(() => {
    void runSearch()
    void api
      .listStores()
      .then((storesList) => {
        const seen = new Set<string>()
        const opts: SelectOption[] = [{ value: '', label: 'All Stores' }]
        for (const s of storesList) {
          if (!s.chainSlug || seen.has(s.chainSlug)) continue
          seen.add(s.chainSlug)
          opts.push({ value: s.chainSlug, label: s.name })
        }
        storeOptions = opts
      })
      .catch(() => {})
    const onJobFinished = (event: Event) => {
      const detail = (event as CustomEvent<{ jobType?: string; kind?: string }>).detail
      const jt = detail?.jobType ?? detail?.kind
      if (!jt || jt === 'product_research' || jt === 'log_solidify') {
        void runSearch()
      }
    }
    window.addEventListener('mealplan:job-finished', onJobFinished)
    return () => window.removeEventListener('mealplan:job-finished', onJobFinished)
  })

  onDestroy(() => {
    if (researchTimer) clearInterval(researchTimer)
    if (searchTimer) clearTimeout(searchTimer)
  })

  async function runAiResearch(prompt = researchQuery, mode: 'auto' | 'discover' = 'auto') {
    const q = prompt.trim()
    if (!q || researching) return
    researching = true
    activePrompt = q
    researchError = null
    researchSummary = null
    researchElapsed = 0
    if (researchTimer) clearInterval(researchTimer)
    researchTimer = setInterval(() => {
      researchElapsed += 1
    }, 1000)
    try {
      const res = await catalogApi.researchProducts({
        query: q,
        householdId: appState.household?.id ?? null,
        mode,
      })
      if (!res.ok && res.error) researchError = res.error
      if (res.warning && res.via === 'usda-fallback') researchError = res.warning
      researchSummary = res.response ?? null
      const cards = res.productCards ?? res.products ?? []
      if (res.via === 'product-researcher') {
        builtCards = cards
        highlightIds = cards.map((c) => c.id)
        if (cards.length > 0) {
          appState.pushToast(`Built ${cards.length} visual product card${cards.length === 1 ? '' : 's'}`, 'success')
        }
      } else {
        builtCards = []
        highlightIds = []
      }
      researchQuery = ''
      await runSearch()
    } catch (err) {
      researchError = err instanceof Error ? err.message : 'AI product research failed'
    } finally {
      researching = false
      if (researchTimer) clearInterval(researchTimer)
      researchTimer = null
    }
  }

  function compareBuiltSwaps() {
    if (builtCards.length < 2) return
    swapCurrent = builtCards[0] ?? null
    swapTarget = builtCards[1] ?? null
    swapDialogOpen = true
  }

  function clearHighlights() {
    highlightIds = []
    builtCards = []
    researchSummary = null
    researchError = null
  }

  async function lookupUpc() {
    const code = upcQuery.trim()
    if (!code) return
    lookingUpUpc = true
    try {
      const res = await api.lookupBarcode(code)
      if (!res.product) throw new Error(res.error ?? 'Barcode not found')
      appState.pushToast(`Found & saved: ${res.product.name}`, 'success')
      upcQuery = ''
      await runSearch()
      if (res.product.id) {
        highlightIds = [res.product.id, ...highlightIds.filter((id) => id !== res.product!.id)]
        if (!products.some((p) => p.id === res.product!.id)) builtCards = [res.product, ...builtCards]
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Barcode lookup failed', 'danger')
    } finally {
      lookingUpUpc = false
    }
  }

  async function createManualProduct(e: SubmitEvent) {
    e.preventDefault()
    if (!newProd.name.trim()) return
    try {
      const res = await api.createProduct({
        name: newProd.name.trim(),
        brand: newProd.brand.trim() || null,
        servingSizeText: newProd.servingSizeText.trim() || '1 serving',
        servingWeightGrams: newProd.servingWeightGrams > 0 ? newProd.servingWeightGrams : 100,
        servingsPerContainer: newProd.servingsPerContainer > 0 ? newProd.servingsPerContainer : null,
        calories: newProd.calories,
        proteinG: newProd.proteinG,
        carbsG: newProd.carbsG,
        fatG: newProd.fatG,
        fiberG: newProd.fiberG,
        addedSugarG: newProd.addedSugarG,
        sodiumMg: newProd.sodiumMg,
        upc: newProd.upc.trim() || null,
        imageUrl: newProd.imageUrl.trim() || null,
        ingredientsText: newProd.ingredientsText.trim() || null,
        source: 'manual',
      })
      createOpen = false
      appState.pushToast(`Saved "${newProd.name}" to catalog`, 'success')
      newProd = { ...BLANK_PRODUCT }
      await runSearch()
      if (res.product?.id) highlightIds = [res.product.id, ...highlightIds]
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not save product', 'danger')
    }
  }

  async function logProduct(prod: ProductDTO, multiplier = 1) {
    const m = Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1
    const scale = (n: number | undefined | null) => Math.round(Number(n ?? 0) * m * 10) / 10
    try {
      await api.createLog({
        memberId: appState.activeMemberId,
        logDate: todayIso(),
        mealSlot: 'snack',
        productId: prod.id,
        title: prod.brand ? `${prod.brand} ${prod.name}` : prod.name,
        captureMethod: 'db_search',
        servings: m,
        grams: prod.servingWeightGrams ? Math.round(prod.servingWeightGrams * m) : null,
        calories: Math.round(prod.calories * m),
        proteinG: scale(prod.proteinG),
        carbsG: scale(prod.carbsG),
        fatG: scale(prod.fatG),
        fiberG: scale(prod.fiberG),
        addedSugarG: scale(prod.addedSugarG),
        sodiumMg: Math.round(prod.sodiumMg * m),
      })
      appState.pushToast(`Logged ${m === 1 ? '' : `${m}× `}${prod.name} to today’s food log`, 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Log failed', 'danger')
    }
  }

  async function addProductToShoppingList(prod: ProductDTO) {
    try {
      const lists = await api.listShoppingLists()
      let listId = (lists.find((l) => l.status === 'active') ?? lists[0])?.id
      if (!listId) {
        const created = await api.createShoppingList({ title: 'Weekly Family Haul', weekStartDate: startOfWeekIso(todayIso()) })
        listId = created.list.id
      }
      const firstStore = storeChipsFor(prod)[0]
      await api.addShoppingListItem(listId, {
        name: prod.brand ? `${prod.brand} ${prod.name}` : prod.name,
        quantity: 1,
        productId: prod.id,
        estimatedPriceCents: firstStore?.priceCents ?? null,
      })
      appState.pushToast(`Added ${prod.name} to shopping list`, 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not add to list', 'danger')
    }
  }

  function pinForSwap(prod: ProductDTO) {
    if (swapCurrent?.id === prod.id) {
      swapCurrent = null
    } else if (swapTarget?.id === prod.id) {
      swapTarget = null
    } else if (!swapCurrent) {
      swapCurrent = prod
      appState.pushToast(`Pinned "${prod.name}" as current habit — pick a swap to compare`, 'info')
      return
    } else {
      swapTarget = prod
    }
    if (swapCurrent && swapTarget) swapDialogOpen = true
  }

  function openDetail(prod: ProductDTO) {
    detailId = prod.id
    logMultiplier = 1
    confirmDelete = false
    showUrlInput = false
    imageUrlInput = ''
    detailImgFailures = []
    detailOpen = true
  }

  async function findImage(prod: ProductDTO) {
    if (findingImageIds.includes(prod.id)) return
    findingImageIds = [...findingImageIds, prod.id]
    try {
      const res = await catalogApi.findProductImage(prod.id)
      if (res.product) replaceProduct(res.product)
      detailImgFailures = []
      if (res.found) appState.pushToast(`Found a photo for ${prod.name}`, 'success')
      else appState.pushToast(res.message ?? 'No reliable photo found — try pasting a URL or uploading one', 'warning')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Photo search failed', 'danger')
    } finally {
      findingImageIds = findingImageIds.filter((id) => id !== prod.id)
    }
  }

  async function saveImageUrl(prod: ProductDTO) {
    const url = imageUrlInput.trim()
    if (!url) return
    uploadingImage = true
    try {
      const res = await catalogApi.setProductImage(prod.id, { imageUrl: url })
      if (res.product) replaceProduct(res.product)
      detailImgFailures = []
      imageUrlInput = ''
      showUrlInput = false
      appState.pushToast('Photo updated', 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not save image URL', 'danger')
    } finally {
      uploadingImage = false
    }
  }

  async function uploadImage(prod: ProductDTO, e: Event) {
    const input = e.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    uploadingImage = true
    try {
      const dataUrl = await fileToResizedDataUrl(file)
      const res = await catalogApi.setProductImage(prod.id, { imageDataUrl: dataUrl })
      if (res.product) replaceProduct(res.product)
      detailImgFailures = []
      appState.pushToast('Photo uploaded', 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Upload failed', 'danger')
    } finally {
      uploadingImage = false
    }
  }

  async function deleteProduct(prod: ProductDTO) {
    deleting = true
    try {
      await catalogApi.deleteProduct(prod.id)
      products = products.filter((p) => p.id !== prod.id)
      builtCards = builtCards.filter((p) => p.id !== prod.id)
      highlightIds = highlightIds.filter((id) => id !== prod.id)
      if (swapCurrent?.id === prod.id) swapCurrent = null
      if (swapTarget?.id === prod.id) swapTarget = null
      totalCount = Math.max(0, totalCount - 1)
      detailOpen = false
      appState.pushToast(`Deleted ${prod.name}`, 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Delete failed', 'danger')
    } finally {
      deleting = false
      confirmDelete = false
    }
  }

  function productPricePerServingCents(p: ProductDTO | null): number | null {
    if (!p) return null
    const rawPrice = storeChipsFor(p)[0]?.priceCents ?? null
    if (typeof rawPrice !== 'number' || rawPrice <= 0) return null
    const servings = p.servingsPerContainer && p.servingsPerContainer > 0 ? p.servingsPerContainer : 6
    return computeUnitPricing({
      priceCents: rawPrice,
      servingsPerPackage: servings,
      proteinPerServingG: p.proteinG,
      caloriesPerServing: p.calories,
      packageWeightGrams: p.packageWeightGrams,
    }).pricePerServingCents
  }

  const swapComparison = $derived.by(() => {
    if (!swapCurrent || !swapTarget) return null
    const curPrice = productPricePerServingCents(swapCurrent)
    const swpPrice = productPricePerServingCents(swapTarget)
    const savings = computeSwapSavings({
      currentCaloriesPerServing: swapCurrent.calories,
      swapCaloriesPerServing: swapTarget.calories,
      currentAddedSugarPerServingG: swapCurrent.addedSugarG,
      swapAddedSugarPerServingG: swapTarget.addedSugarG,
      currentPricePerServingCents: curPrice,
      swapPricePerServingCents: swpPrice,
      servingsPerWeek,
    })
    return {
      savings,
      proteinDeltaPerServing: Math.round((swapTarget.proteinG - swapCurrent.proteinG) * 10) / 10,
      proteinDeltaPerWeek: Math.round((swapTarget.proteinG - swapCurrent.proteinG) * servingsPerWeek * 10) / 10,
      curDensity: proteinPer100Kcal(swapCurrent),
      swpDensity: proteinPer100Kcal(swapTarget),
    }
  })

  const INGREDIENT_TONES: Record<string, string> = {
    seed_oil: 'border-warning/40 bg-warning/12 text-warning',
    sweetener: 'border-primary/40 bg-sidebar-accent text-sidebar-accent-fg',
    sugar: 'border-danger/35 bg-danger/10 text-danger',
    upf: 'border-warning/40 bg-warning/12 text-warning',
    allergen: 'border-macro-protein/35 bg-macro-protein/10 text-macro-protein',
  }

  const INGREDIENT_LABELS: Record<string, string> = {
    seed_oil: 'Seed oil',
    sweetener: 'Sweetener',
    sugar: 'Sugar',
    upf: 'UPF marker',
    allergen: 'Allergen',
  }

  function n1(v: number | null | undefined): string {
    const x = Number(v ?? 0)
    return Number.isFinite(x) ? String(Math.round(x * 10) / 10) : '0'
  }
</script>

<div class="space-y-5">
  <!-- AI Product Discovery -->
  <section data-crew-anchor="catalog" class="relative overflow-hidden rounded-2xl border border-border bg-surface p-5 shadow-xs">
    <div class="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-primary/10 blur-3xl"></div>
    <div class="pointer-events-none absolute -bottom-20 left-10 h-48 w-48 rounded-full bg-emerald-400/10 blur-3xl"></div>

    <div class="relative flex flex-col gap-4">
      <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 class="flex items-center gap-2 text-lg font-bold text-fg">
            <Sparkles class="h-5 w-5 text-primary" /> Discover Products with AI
          </h2>
          <p class="mt-0.5 text-sm text-muted">
            Ask for a product, a better swap, or a whole category — the AI researcher builds real visual cards with photos, macros & store prices.
          </p>
        </div>
        <div class="flex shrink-0 gap-2">
          <Button size="sm" variant="secondary" onclick={() => (swapDialogOpen = true)}>
            <ArrowLeftRight class="h-3.5 w-3.5 text-primary" />
            Compare {#if swapCurrent || swapTarget}({[swapCurrent, swapTarget].filter(Boolean).length}/2){/if}
          </Button>
          <Button size="sm" variant="outline" onclick={() => (createOpen = true)}>
            <Plus class="h-3.5 w-3.5" /> Add Manually
          </Button>
        </div>
      </div>

      <div class="flex flex-col gap-2.5 sm:flex-row">
        <div class="min-w-0 flex-1">
          <VoiceInput
            bind:value={researchQuery}
            sttReady={appState.sttReady}
            ariaLabel="Ask the AI product researcher"
            placeholder="e.g. “alternative creamer ideas”, “Chobani Zero Sugar Sweet Cream”, “high-protein snacks”…"
            disabled={researching}
            onsubmit={(val) => runAiResearch(val)}
          />
        </div>
        <Button
          variant="primary"
          class="h-10 shrink-0"
          disabled={!researchQuery.trim() || researching}
          onclick={() => runAiResearch()}
        >
          {#if researching}
            <Loader2 class="h-4 w-4 animate-spin" /> Researching…
          {:else}
            <Wand2 class="h-4 w-4" /> Build Cards
          {/if}
        </Button>
      </div>

      <div class="flex flex-wrap gap-2">
        {#each DISCOVERY_IDEAS as idea (idea.label)}
          <button
            type="button"
            disabled={researching}
            onclick={() => runAiResearch(idea.prompt, 'discover')}
            class="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium text-fg transition hover:border-primary hover:bg-sidebar-accent hover:text-sidebar-accent-fg disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Sparkles class="h-3 w-3 text-primary" />
            {idea.label}
          </button>
        {/each}
      </div>

      {#if researching}
        <div class="rounded-xl border border-primary/30 bg-sidebar-accent/40 p-3.5" aria-live="polite">
          <div class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2.5">
              <Loader2 class="h-4 w-4 shrink-0 animate-spin text-primary" />
              <div class="min-w-0">
                <p class="truncate text-sm font-semibold text-fg">Researching “{activePrompt}”</p>
                <p class="truncate text-xs text-muted">{researchPhase}…</p>
              </div>
            </div>
            <span class="shrink-0 text-xs tabular-nums text-muted">{researchElapsed}s</span>
          </div>
          <div class="mt-3 h-1.5 overflow-hidden rounded-full bg-border/60">
            <div class="h-full rounded-full bg-primary transition-all duration-1000 ease-out" style={`width: ${researchProgress}%`}></div>
          </div>
        </div>
      {/if}

      {#if researchError}
        <div class="rounded-xl border border-danger/35 bg-danger/10 p-3 text-xs text-danger">{researchError}</div>
      {/if}

      {#if !researching && (researchSummary || builtCards.length > 0)}
        <div class="rounded-xl border border-primary/25 bg-sidebar-accent/30 p-3.5">
          <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p class="flex items-center gap-1.5 text-sm font-semibold text-fg">
              <CheckCircle2 class="h-4 w-4 text-success" />
              {#if builtCards.length > 0}
                Built {builtCards.length} card{builtCards.length === 1 ? '' : 's'} — highlighted at the top of your catalog
              {:else}
                Research summary
              {/if}
            </p>
            <div class="flex gap-2">
              {#if builtCards.length >= 2}
                <Button size="sm" variant="primary" onclick={compareBuiltSwaps}>
                  <ArrowLeftRight class="h-3.5 w-3.5" /> Compare these swaps
                </Button>
              {/if}
              <Button size="sm" variant="ghost" onclick={clearHighlights}>
                <X class="h-3.5 w-3.5" /> Dismiss
              </Button>
            </div>
          </div>
          {#if researchSummary}
            <div class="max-h-72 overflow-y-auto text-sm">
              <MarkdownView content={researchSummary} />
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </section>

  <!-- Search, filter & sort toolbar -->
  <Card>
    <div class="space-y-3">
      <div class="flex flex-col gap-2.5 md:flex-row">
        <div class="relative min-w-0 flex-1">
          <Search class="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
          <input
            type="search"
            bind:value={query}
            oninput={scheduleSearch}
            aria-label="Search catalog"
            placeholder="Search your catalog by food, brand, ingredient, or UPC…"
            class="h-9 w-full rounded-lg border border-input bg-surface-raised pl-9 pr-3 text-sm text-fg placeholder:text-muted focus:border-primary focus:outline-none"
          />
        </div>

        <form
          onsubmit={(e) => {
            e.preventDefault()
            void lookupUpc()
          }}
          class="flex gap-1.5"
        >
          <div class="relative min-w-0 flex-1 sm:w-44">
            <Barcode class="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted" />
            <input
              type="text"
              inputmode="numeric"
              bind:value={upcQuery}
              aria-label="UPC barcode"
              placeholder="Scan / type UPC…"
              class="h-9 w-full rounded-lg border border-input bg-surface-raised pl-8 pr-2 text-xs text-fg focus:border-primary focus:outline-none"
            />
          </div>
          <Button type="submit" size="sm" variant="secondary" disabled={lookingUpUpc || !upcQuery.trim()} class="h-9 shrink-0">
            {#if lookingUpUpc}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<ScanLine class="h-3.5 w-3.5" /> Lookup{/if}
          </Button>
        </form>
      </div>

      <div class="grid grid-cols-2 items-center gap-2 text-xs sm:flex sm:flex-wrap">
        <span class="col-span-2 inline-flex items-center gap-1 font-medium text-muted">
          <Filter class="h-3.5 w-3.5" /> Filters
        </span>

        <input
          type="number"
          min="0"
          placeholder="Max kcal"
          aria-label="Maximum calories"
          bind:value={maxCal}
          oninput={scheduleSearch}
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg sm:w-24"
        />
        <input
          type="number"
          min="0"
          placeholder="Min protein (g)"
          aria-label="Minimum protein"
          bind:value={minProtein}
          oninput={scheduleSearch}
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg sm:w-32"
        />
        <div class="w-full sm:w-40">
          <Select ariaLabel="NOVA Group" items={NOVA_OPTIONS} value={novaFilter} onchange={(v) => { novaFilter = v; void runSearch() }} />
        </div>
        <div class="w-full sm:w-44">
          <Select ariaLabel="Ingredient Flag" items={FLAG_OPTIONS} value={flagFilter} onchange={(v) => { flagFilter = v; void runSearch() }} />
        </div>
        <div class="w-full sm:w-36">
          <Select ariaLabel="Store Filter" items={storeOptions} value={storeFilter} onchange={(v) => { storeFilter = v; void runSearch() }} />
        </div>
        <div class="w-full sm:w-36">
          <Select ariaLabel="Source Filter" items={SOURCE_OPTIONS} value={sourceFilter} onchange={(v) => { sourceFilter = v; void runSearch() }} />
        </div>
        <div class="col-span-2 flex items-center gap-1.5 sm:w-48">
          <ArrowUpDown class="h-3.5 w-3.5 shrink-0 text-muted" />
          <div class="flex-1">
            <Select ariaLabel="Sort products" items={SORT_OPTIONS} value={sortBy} onchange={(v) => (sortBy = (v || 'newest') as CatalogSort)} />
          </div>
        </div>

        <div class="col-span-2 flex items-center gap-2 sm:ml-auto">
          {#if filtersActive}
            <button type="button" onclick={clearFilters} class="cursor-pointer text-[11px] font-medium text-primary hover:underline">
              Clear filters
            </button>
          {/if}
          <span class="text-[11px] tabular-nums text-muted">
            {totalCount.toLocaleString()} product{totalCount === 1 ? '' : 's'}
          </span>
        </div>
      </div>
    </div>
  </Card>

  <!-- Uniform visual card grid -->
  {#if loading && !catalogEverLoaded}
    <div class="grid grid-cols-1 items-stretch gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {#each Array.from({ length: 6 }, (_, i) => i) as i (i)}
        <div class="flex h-[29rem] animate-pulse flex-col overflow-hidden rounded-2xl border border-border bg-surface">
          <div class="h-44 bg-surface-raised"></div>
          <div class="flex flex-1 flex-col gap-3 p-4">
            <div class="h-4 w-3/4 rounded bg-surface-raised"></div>
            <div class="h-3 w-1/2 rounded bg-surface-raised"></div>
            <div class="h-12 rounded-xl bg-surface-raised"></div>
            <div class="h-5 w-2/3 rounded-full bg-surface-raised"></div>
            <div class="mt-auto h-8 rounded-lg bg-surface-raised"></div>
          </div>
        </div>
      {/each}
    </div>
  {:else if displayProducts.length === 0 && !filtersActive}
    <!-- Inviting empty state (zero hardcoded demo products) -->
    <section class="relative overflow-hidden rounded-2xl border border-dashed border-border bg-surface px-6 py-12 text-center">
      <div class="pointer-events-none absolute inset-0 bg-gradient-to-br from-emerald-500/5 via-transparent to-primary/5"></div>
      <div class="relative mx-auto flex max-w-xl flex-col items-center gap-4">
        <div class="flex h-16 w-16 items-center justify-center rounded-2xl border border-border bg-surface-raised shadow-xs">
          <Leaf class="h-8 w-8 text-emerald-500" />
        </div>
        <div>
          <h3 class="text-base font-bold text-fg">Your visual food catalog is empty</h3>
          <p class="mt-1 text-sm text-muted">
            Ask the AI to research a product or a whole category, scan a barcode, or add one manually — every card gets a real photo, macros & store prices.
          </p>
        </div>
        <div class="flex flex-wrap justify-center gap-2">
          {#each DISCOVERY_IDEAS.slice(0, 4) as idea (idea.label)}
            <button
              type="button"
              disabled={researching}
              onclick={() => runAiResearch(idea.prompt, 'discover')}
              class="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-primary/30 bg-sidebar-accent/50 px-3 py-1.5 text-xs font-medium text-sidebar-accent-fg transition hover:border-primary disabled:opacity-50"
            >
              <Sparkles class="h-3 w-3" /> {idea.label}
            </button>
          {/each}
        </div>
        <div class="flex flex-wrap justify-center gap-2">
          <Button size="sm" variant="outline" onclick={() => (createOpen = true)}>
            <Plus class="h-3.5 w-3.5" /> Add manually
          </Button>
        </div>
      </div>
    </section>
  {:else if displayProducts.length === 0}
    <Card>
      <div class="space-y-2 py-10 text-center">
        <p class="text-sm font-semibold text-fg">No products match your current filters</p>
        <p class="text-xs text-muted">Loosen the filters, or ask the AI above to research something new.</p>
        <Button size="sm" variant="secondary" onclick={clearFilters}>Clear filters</Button>
      </div>
    </Card>
  {:else}
    <div class={`grid grid-cols-1 items-stretch gap-5 sm:grid-cols-2 lg:grid-cols-3 transition-opacity ${loading ? 'opacity-60' : ''}`}>
      {#each displayProducts as prod (prod.id)}
        <ProductCard
          product={toCatalogCardData(prod)}
          highlighted={highlightIds.includes(prod.id)}
          swapState={swapStateFor(prod)}
          findingImage={findingImageIds.includes(prod.id)}
          onopen={() => openDetail(prod)}
          onlog={() => logProduct(prod)}
          onaddlist={() => addProductToShoppingList(prod)}
          onswap={() => pinForSwap(prod)}
          onfindimage={() => findImage(prod)}
        />
      {/each}
    </div>
  {/if}
</div>

<!-- Rich Product Detail Modal -->
<Dialog
  bind:open={detailOpen}
  title={detailProduct ? `${detailProduct.brand ? `${detailProduct.brand} · ` : ''}${detailProduct.name}` : 'Product details'}
  description={detailProduct ? `${detailProduct.servingSizeText}${detailProduct.upc ? ` · UPC ${detailProduct.upc}` : ''}` : undefined}
  size="xl"
>
  {#if detailProduct}
    {@const p = detailProduct}
    {@const ingredients = splitIngredients(p.ingredientsText)}
    {@const chips = storeChipsFor(p)}
    <div class="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <!-- Media column -->
      <div class="space-y-3">
        <div class="relative flex h-64 items-center justify-center overflow-hidden rounded-2xl border border-border bg-gradient-to-br from-surface-raised via-surface to-surface-raised">
          {#if detailImageSrc}
            <img
              src={detailImageSrc}
              alt={p.name}
              referrerpolicy="no-referrer"
              class="h-full w-full object-contain p-5"
              onerror={() => {
                if (detailImageSrc) detailImgFailures = [...detailImgFailures, detailImageSrc]
              }}
            />
          {:else}
            <div class="flex flex-col items-center gap-2 text-muted">
              <ImagePlus class="h-10 w-10 opacity-60" />
              <span class="text-xs">No photo yet</span>
            </div>
          {/if}
          <div class="absolute right-3 top-3 flex items-center gap-1.5">
            {#if p.verified}
              <Badge tone="success"><CheckCircle2 class="h-3 w-3" /> Verified</Badge>
            {:else}
              <Badge tone="primary"><Sparkles class="h-3 w-3" /> AI card</Badge>
            {/if}
          </div>
        </div>

        <div class="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={findingImageIds.includes(p.id)} onclick={() => findImage(p)}>
            {#if findingImageIds.includes(p.id)}
              <Loader2 class="h-3.5 w-3.5 animate-spin" /> Finding…
            {:else}
              <Wand2 class="h-3.5 w-3.5" /> {p.imageUrl ? 'Find better photo' : 'Find photo'}
            {/if}
          </Button>
          <Button size="sm" variant="ghost" onclick={() => (showUrlInput = !showUrlInput)}>
            <Link2 class="h-3.5 w-3.5" /> Paste URL
          </Button>
          <Button size="sm" variant="ghost" disabled={uploadingImage} onclick={() => fileInput?.click()}>
            {#if uploadingImage}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Upload class="h-3.5 w-3.5" />{/if} Upload
          </Button>
          <input
            bind:this={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/avif"
            capture="environment"
            class="hidden"
            onchange={(e) => uploadImage(p, e)}
          />
        </div>

        {#if showUrlInput}
          <form
            class="flex gap-1.5"
            onsubmit={(e) => {
              e.preventDefault()
              void saveImageUrl(p)
            }}
          >
            <input
              type="url"
              bind:value={imageUrlInput}
              aria-label="Image URL"
              placeholder="https://…/product.jpg"
              class="h-8 min-w-0 flex-1 rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
            />
            <Button type="submit" size="sm" variant="primary" disabled={!imageUrlInput.trim() || uploadingImage}>Save</Button>
          </form>
        {/if}

        <!-- Store prices -->
        <div class="rounded-xl border border-border bg-surface-raised p-3">
          <p class="mb-2 text-[11px] font-bold uppercase tracking-wide text-muted">Store prices</p>
          {#if chips.length > 0}
            <div class="space-y-1.5">
              {#each chips as store, i (`${store.chain}-${i}`)}
                <div class="flex items-center justify-between gap-2 text-xs">
                  <span class="font-medium capitalize text-fg">{store.chain}</span>
                  <span class="flex items-center gap-2">
                    {#if typeof store.priceCents === 'number'}
                      <span class="font-semibold tabular-nums text-primary">{formatCents(store.priceCents)}</span>
                    {/if}
                    {#if store.url}
                      {@const safeStoreUrl = sanitizeHref(store.url)}
                      {#if safeStoreUrl}
                        <a href={safeStoreUrl} target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-0.5 text-muted hover:text-primary">
                          Open <ExternalLink class="h-3 w-3" />
                        </a>
                      {/if}
                    {/if}
                  </span>
                </div>
              {/each}
            </div>
          {:else}
            <p class="text-xs italic text-muted">No store prices yet — ask the AI to research this product at your stores.</p>
          {/if}
        </div>
      </div>

      <!-- Facts column -->
      <div class="space-y-4">
        <div class="rounded-xl border-2 border-fg/80 p-3.5">
          <div class="flex items-end justify-between border-b-4 border-fg/80 pb-1.5">
            <div>
              <p class="text-base font-extrabold leading-none text-fg">Nutrition Facts</p>
              <p class="mt-1 text-[11px] text-muted">Per {p.servingSizeText}{p.servingWeightGrams ? ` (${p.servingWeightGrams} g)` : ''}</p>
            </div>
            <div class="text-right">
              <p class="text-[10px] font-semibold uppercase text-muted">Calories</p>
              <p class="text-3xl font-extrabold leading-none tabular-nums text-fg">{Math.round(p.calories)}</p>
            </div>
          </div>
          <dl class="divide-y divide-border text-xs">
            {#each [
              { label: 'Protein', value: `${n1(p.proteinG)} g`, strong: true },
              { label: 'Total Carbohydrate', value: `${n1(p.carbsG)} g`, strong: true },
              { label: 'Dietary Fiber', value: `${n1(p.fiberG)} g`, indent: true },
              { label: 'Total Sugars', value: `${n1(p.sugarG)} g`, indent: true },
              { label: 'Added Sugars', value: `${n1(p.addedSugarG)} g`, indent: true },
              { label: 'Total Fat', value: `${n1(p.fatG)} g`, strong: true },
              { label: 'Saturated Fat', value: `${n1(p.saturatedFatG)} g`, indent: true },
              { label: 'Sodium', value: `${Math.round(p.sodiumMg)} mg`, strong: true },
              { label: 'Cholesterol', value: `${Math.round(p.cholesterolMg ?? 0)} mg`, strong: true },
              { label: 'Protein density', value: `${proteinPer100Kcal(p)} g / 100 kcal`, strong: true },
            ] as row (row.label)}
              <div class={`flex justify-between py-1.5 ${row.indent ? 'pl-4' : ''}`}>
                <dt class={row.strong ? 'font-semibold text-fg' : 'text-muted'}>{row.label}</dt>
                <dd class="tabular-nums text-fg">{row.value}</dd>
              </div>
            {/each}
          </dl>
        </div>

        <div class="flex flex-wrap gap-1.5">
          {#if p.novaGroup}
            <Badge tone={p.novaGroup >= 4 ? 'warning' : 'neutral'}>NOVA {p.novaGroup}</Badge>
          {/if}
          {#each p.ingredientFlags ?? [] as flag, idx (`${flag}-${idx}`)}
            <Badge tone={flag === 'high_protein' || flag === 'high_fiber' ? 'success' : 'warning'}>{flag.replace(/_/g, ' ')}</Badge>
          {/each}
          {#each p.allergens ?? [] as allergen, idx (`${allergen}-${idx}`)}
            <Badge tone="danger">{allergen}</Badge>
          {/each}
          <Badge tone="neutral">{p.source.replace(/_/g, ' ')}</Badge>
        </div>

        <div>
          <p class="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-muted">Ingredients</p>
          {#if ingredients.length > 0}
            <div class="flex flex-wrap gap-1">
              {#each ingredients as ing, i (`${ing.text}-${i}`)}
                <span
                  class={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] ${ing.kind ? INGREDIENT_TONES[ing.kind] : 'border-border bg-surface-raised text-fg'}`}
                  title={ing.kind ? INGREDIENT_LABELS[ing.kind] : undefined}
                >
                  {ing.text}
                </span>
              {/each}
            </div>
            <div class="mt-2 flex flex-wrap gap-2 text-[10px] text-muted">
              {#each Object.entries(INGREDIENT_LABELS) as [kind, label] (kind)}
                <span class="inline-flex items-center gap-1"><span class={`h-2 w-2 rounded-full border ${INGREDIENT_TONES[kind]}`}></span>{label}</span>
              {/each}
            </div>
          {:else}
            <p class="text-xs italic text-muted">No ingredient list on this card yet.</p>
          {/if}
        </div>

        {#if p.aiResearchNotes}
          <div class="rounded-xl border border-primary/25 bg-sidebar-accent/30 p-3">
            <p class="mb-1 flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-primary">
              <Sparkles class="h-3 w-3" /> AI research notes
            </p>
            <div class="text-xs"><MarkdownView content={p.aiResearchNotes} /></div>
          </div>
        {/if}
      </div>
    </div>
  {/if}

  {#snippet footer()}
    {#if detailProduct}
      {@const p = detailProduct}
      <div class="flex w-full flex-wrap items-center gap-2">
        {#if confirmDelete}
          <span class="text-xs text-danger">Delete this card permanently?</span>
          <Button size="sm" variant="danger" disabled={deleting} onclick={() => deleteProduct(p)}>
            {#if deleting}<Loader2 class="h-3.5 w-3.5 animate-spin" />{/if} Delete
          </Button>
          <Button size="sm" variant="ghost" onclick={() => (confirmDelete = false)}>Cancel</Button>
        {:else}
          <Button size="sm" variant="ghost" class="text-danger" onclick={() => (confirmDelete = true)}>
            <Trash2 class="h-3.5 w-3.5" /> Delete card
          </Button>
        {/if}
        <div class="ml-auto flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onclick={() => pinForSwap(p)}>
            <ArrowLeftRight class="h-3.5 w-3.5" /> Compare swap
          </Button>
          <Button size="sm" variant="secondary" onclick={() => addProductToShoppingList(p)}>
            <ShoppingCart class="h-3.5 w-3.5" /> Add to list
          </Button>
          <div class="flex items-center overflow-hidden rounded-lg border border-border">
            <button
              type="button"
              aria-label="Fewer servings"
              class="h-8 w-8 cursor-pointer text-sm text-fg hover:bg-hover"
              onclick={() => (logMultiplier = Math.max(0.25, Math.round((logMultiplier - 0.5) * 4) / 4))}>−</button
            >
            <input
              type="number"
              min="0.25"
              step="any"
              aria-label="Servings to log"
              bind:value={logMultiplier}
              class="h-8 w-14 border-x border-border bg-surface-raised text-center text-xs tabular-nums text-fg"
            />
            <button
              type="button"
              aria-label="More servings"
              class="h-8 w-8 cursor-pointer text-sm text-fg hover:bg-hover"
              onclick={() => (logMultiplier = Math.round((logMultiplier + 0.5) * 4) / 4)}>+</button
            >
          </div>
          <Button size="sm" variant="primary" onclick={() => logProduct(p, logMultiplier)}>
            <Plus class="h-3.5 w-3.5" /> Log {logMultiplier !== 1 ? `${logMultiplier}×` : ''} ({Math.round(p.calories * (logMultiplier || 1))} kcal)
          </Button>
        </div>
      </div>
    {/if}
  {/snippet}
</Dialog>

<!-- Manual Add Product Dialog -->
<Dialog
  bind:open={createOpen}
  title="Add Custom Product Card"
  description="Save nutrition facts and ingredients to your household food catalog."
  size="lg"
>
  <form id="create-product-form" onsubmit={createManualProduct} class="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
    <label class="col-span-2 space-y-1">
      <span class="text-muted">Product Name *</span>
      <input required type="text" bind:value={newProd.name} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="space-y-1">
      <span class="text-muted">Brand</span>
      <input type="text" bind:value={newProd.brand} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="space-y-1">
      <span class="text-muted">UPC Barcode</span>
      <input type="text" bind:value={newProd.upc} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="space-y-1">
      <span class="text-muted">Serving Text</span>
      <input type="text" placeholder="1 cup (240 mL)" bind:value={newProd.servingSizeText} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="space-y-1">
      <span class="text-muted">Serving Grams</span>
      <input type="number" min="0" bind:value={newProd.servingWeightGrams} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="space-y-1">
      <span class="text-muted">Calories</span>
      <input type="number" min="0" bind:value={newProd.calories} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="space-y-1">
      <span class="text-muted">Protein (g)</span>
      <input type="number" min="0" step="any" bind:value={newProd.proteinG} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="space-y-1">
      <span class="text-muted">Carbs (g)</span>
      <input type="number" min="0" step="any" bind:value={newProd.carbsG} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="space-y-1">
      <span class="text-muted">Fat (g)</span>
      <input type="number" min="0" step="any" bind:value={newProd.fatG} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="space-y-1">
      <span class="text-muted">Fiber (g)</span>
      <input type="number" min="0" step="any" bind:value={newProd.fiberG} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="space-y-1">
      <span class="text-muted">Added Sugar (g)</span>
      <input type="number" min="0" step="any" bind:value={newProd.addedSugarG} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="space-y-1">
      <span class="text-muted">Sodium (mg)</span>
      <input type="number" min="0" bind:value={newProd.sodiumMg} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="space-y-1">
      <span class="text-muted">Servings / Container</span>
      <input type="number" min="0" bind:value={newProd.servingsPerContainer} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="col-span-2 space-y-1 sm:col-span-4">
      <span class="text-muted">Photo URL (optional — or use “Find photo” on the card later)</span>
      <input type="url" placeholder="https://…" bind:value={newProd.imageUrl} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
    <label class="col-span-2 space-y-1 sm:col-span-4">
      <span class="text-muted">Ingredients List (auto-computes NOVA & flags)</span>
      <textarea rows="2" bind:value={newProd.ingredientsText} class="w-full rounded-lg border border-input bg-surface-raised p-2 text-fg"></textarea>
    </label>
  </form>

  {#snippet footer()}
    <Button type="button" variant="ghost" size="sm" onclick={() => (createOpen = false)}>Cancel</Button>
    <Button type="submit" form="create-product-form" variant="primary" size="sm">Save Product Card</Button>
  {/snippet}
</Dialog>

<!-- Side-by-Side Swap Comparison Dialog -->
<Dialog
  bind:open={swapDialogOpen}
  title="Compare Products Side by Side"
  description="Compare two catalog items for weekly calorie, sugar, protein, and cost impact."
  size="lg"
>
  <div class="space-y-4">
    <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
      {#each [
        { key: 'current', label: 'Current Item', item: swapCurrent },
        { key: 'target', label: 'Smart Swap Candidate', item: swapTarget },
      ] as slot (slot.key)}
        {@const src = productImageSrc(slot.item?.imageUrl)}
        <div class={`rounded-xl border p-3.5 ${slot.key === 'target' ? 'border-primary/35 bg-sidebar-accent/40' : 'border-border bg-surface-raised'}`}>
          <div class="mb-2 flex items-center justify-between">
            <span class={`text-[11px] font-bold uppercase tracking-wide ${slot.key === 'target' ? 'text-primary' : 'text-muted'}`}>{slot.label}</span>
            {#if slot.item}
              <button
                type="button"
                onclick={() => (slot.key === 'current' ? (swapCurrent = null) : (swapTarget = null))}
                class="cursor-pointer text-xs text-danger hover:underline">Clear</button
              >
            {/if}
          </div>
          {#if slot.item}
            <div class="flex items-center gap-3">
              <div class="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-surface">
                {#if src}
                  <img src={src} alt={slot.item.name} class="h-full w-full object-contain p-1" referrerpolicy="no-referrer" />
                {:else}
                  <Leaf class="h-5 w-5 text-muted" />
                {/if}
              </div>
              <div class="min-w-0">
                <p class="line-clamp-2 text-sm font-bold text-fg">{slot.item.brand ? `${slot.item.brand} ` : ''}{slot.item.name}</p>
                <p class="mt-0.5 text-xs tabular-nums text-muted">
                  {slot.item.calories} kcal · {slot.item.proteinG}g P · {slot.item.addedSugarG}g sugar · {slot.item.servingSizeText}
                </p>
              </div>
            </div>
          {:else}
            <Select
              ariaLabel={`Choose ${slot.label.toLowerCase()}`}
              placeholder="Select product…"
              items={productOptions}
              value=""
              onchange={(id) => {
                const found = products.find((pp) => pp.id === id) ?? null
                if (slot.key === 'current') swapCurrent = found
                else swapTarget = found
              }}
            />
          {/if}
        </div>
      {/each}
    </div>

    <div class="flex items-center gap-3 text-xs">
      <span class="whitespace-nowrap font-medium text-fg">Servings / Week: <strong class="tabular-nums">{servingsPerWeek}x</strong></span>
      <input type="range" min="1" max="28" bind:value={servingsPerWeek} aria-label="Servings per week" class="flex-1 cursor-pointer accent-primary" />
    </div>

    {#if swapComparison}
      <div class="grid grid-cols-2 gap-2.5 text-center sm:grid-cols-4">
        <div class="rounded-xl border border-border bg-surface-raised p-3">
          <p class="text-[10px] uppercase text-muted">Weekly Calories</p>
          <p class={`text-base font-bold tabular-nums ${swapComparison.savings.caloriesSavedPerWeek >= 0 ? 'text-success' : 'text-warning'}`}>
            {swapComparison.savings.caloriesSavedPerWeek >= 0 ? '-' : '+'}{Math.abs(swapComparison.savings.caloriesSavedPerWeek)} kcal
          </p>
        </div>
        <div class="rounded-xl border border-border bg-surface-raised p-3">
          <p class="text-[10px] uppercase text-muted">Weekly Added Sugar</p>
          <p class={`text-base font-bold tabular-nums ${swapComparison.savings.addedSugarSavedPerWeekG >= 0 ? 'text-success' : 'text-warning'}`}>
            {swapComparison.savings.addedSugarSavedPerWeekG >= 0 ? '-' : '+'}{Math.abs(swapComparison.savings.addedSugarSavedPerWeekG)}g
          </p>
        </div>
        <div class="rounded-xl border border-border bg-surface-raised p-3">
          <p class="text-[10px] uppercase text-muted">Weekly Protein</p>
          <p class="text-base font-bold tabular-nums text-macro-protein">
            {swapComparison.proteinDeltaPerWeek >= 0 ? '+' : ''}{swapComparison.proteinDeltaPerWeek}g
          </p>
          <p class="text-[10px] tabular-nums text-muted">{swapComparison.curDensity} → {swapComparison.swpDensity} g/100kcal</p>
        </div>
        <div class="rounded-xl border border-border bg-surface-raised p-3">
          <p class="text-[10px] uppercase text-muted">Est. Monthly $ Delta</p>
          <p class="text-base font-bold tabular-nums text-fg">
            {swapComparison.savings.estimatedMonthlySavingsCents !== null
              ? formatCents(swapComparison.savings.estimatedMonthlySavingsCents)
              : 'Add prices'}
          </p>
        </div>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <Button type="button" size="sm" variant="secondary" onclick={() => (swapDialogOpen = false)}>Close</Button>
  {/snippet}
</Dialog>
