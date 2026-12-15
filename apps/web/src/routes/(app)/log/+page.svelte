<script lang="ts">
  import { onDestroy } from 'svelte'
  import { page } from '$app/state'
  import { Badge, Button, Card, Dialog, ProductCard, Select, Switch, VoiceInput, type SelectOption } from '@meal-plan/ui'
  import {
    AlertTriangle,
    Barcode,
    BookMarked,
    Camera,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Clock,
    Edit3,
    ExternalLink,
    ImageOff,
    Loader2,
    Lock,
    Package,
    Plus,
    RefreshCw,
    Search,
    Sparkles,
    Sprout,
    Trash2,
    UtensilsCrossed,
  } from '@lucide/svelte'
  import {
    api,
    toProductCardData,
    type EnrichmentStatus,
    type MealSlot,
    type ProductDTO,
  } from '$lib/client/api'
  import {
    acceptOfficialLabel,
    buildDirtyLogPatch,
    confirmMealLog,
    countItemsNeedingBrand,
    fetchDayLogsWithItems,
    getLogOverrideBanner,
    isMealLikeLog,
    patchFoodLog,
    reResearchMealLog,
    type FoodLogWithItemsDTO,
    type HydratedDayLogsResponse,
  } from '$lib/client/meal-breakdown-api'
  import {
    SERVING_PRESETS,
    computePerServingFromTotals,
    computeTotalsFromPerServing,
    formatServings,
    formatTotalBanner,
    normalizeServings,
    parseNum,
    rescaleMacrosForServings,
    resolveEntryTotals,
    type MacroInputMode,
  } from '$lib/client/log-math'
  import { renderMarkdown } from '$lib/client/markdown'
  import { appState, shiftIsoDate, todayIso } from '$lib/client/state.svelte'
  import PlatePhotoModal from '$lib/components/PlatePhotoModal.svelte'
  import MealBreakdownStudio from '$lib/components/log/MealBreakdownStudio.svelte'
  import SaveMealToCookbookModal from '$lib/components/log/SaveMealToCookbookModal.svelte'
  import PromoteToGlobalModal from '$lib/components/cookbooks/PromoteToGlobalModal.svelte'
  import ProductThumb from '../../m/_components/ProductThumb.svelte'

  const SLOTS: Array<{ id: MealSlot; label: string }> = [
    { id: 'breakfast', label: 'Breakfast' },
    { id: 'lunch', label: 'Lunch' },
    { id: 'dinner', label: 'Dinner' },
    { id: 'snack', label: 'Snacks' },
    { id: 'drink', label: 'Drinks' },
  ]

  const SLOT_OPTIONS: SelectOption[] = SLOTS.map((s) => ({ value: s.id, label: s.label }))

  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
  const initialDateParam = page.url.searchParams.get('date')
  let selectedDate = $state(initialDateParam && ISO_DATE.test(initialDateParam) ? initialDateParam : todayIso())
  // Deep link from dashboard: /log?date=YYYY-MM-DD&focus=<logId> auto-expands that entry
  let pendingFocusId = $state<string | null>(page.url.searchParams.get('focus'))
  let activeSlot = $state<MealSlot>('lunch')
  let dayData = $state<HydratedDayLogsResponse | null>(null)
  let loading = $state(true)
  let pantryPercentByProductId = $state<Record<string, number>>({})
  let saveToCookbookOpen = $state(false)
  let saveToCookbookLog = $state<FoodLogWithItemsDTO | null>(null)
  let promoteOpen = $state(false)
  let promoteRecipeId = $state<string | null>(null)
  let promoteRecipeTitle = $state('')
  let acceptingLabelId = $state<string | null>(null)

  // Quick capture
  let quickInput = $state('')
  let submittingQuick = $state(false)

  // Manual entry dialog
  type ManualForm = {
    title: string
    servings: number | null
    grams: number | null
    calories: number | null
    proteinG: number | null
    carbsG: number | null
    fatG: number | null
    fiberG: number | null
    addedSugarG: number | null
    sodiumMg: number | null
  }
  const emptyManualForm = (): ManualForm => ({
    title: '',
    servings: 1,
    grams: null,
    calories: null,
    proteinG: null,
    carbsG: null,
    fatG: null,
    fiberG: null,
    addedSugarG: null,
    sodiumMg: null,
  })
  let manualOpen = $state(false)
  let manualMode = $state<MacroInputMode>('per_serving')
  let manualForm = $state<ManualForm>(emptyManualForm())
  let savingManual = $state(false)

  const manualServings = $derived(normalizeServings(parseNum(manualForm.servings)))
  const manualTotals = $derived(
    resolveEntryTotals(
      {
        calories: parseNum(manualForm.calories),
        proteinG: parseNum(manualForm.proteinG),
        carbsG: parseNum(manualForm.carbsG),
        fatG: parseNum(manualForm.fatG),
        fiberG: parseNum(manualForm.fiberG),
        addedSugarG: parseNum(manualForm.addedSugarG),
        sodiumMg: parseNum(manualForm.sodiumMg),
        grams: parseNum(manualForm.grams),
      },
      manualServings,
      manualMode,
    ),
  )
  const manualPerServingKcal = $derived(
    manualMode === 'per_serving'
      ? (parseNum(manualForm.calories) ?? 0)
      : computePerServingFromTotals(manualTotals, manualServings).calories,
  )
  const unitSuffix = $derived(manualMode === 'per_serving' ? ' / serving' : ' (total)')

  // Plate Photo Modal
  let photoModalOpen = $state(false)

  // Barcode Lookup dialog
  let barcodeOpen = $state(false)
  let barcodeInput = $state('')
  let barcodeLoading = $state(false)
  let barcodeProduct = $state<ProductDTO | null>(null)
  let barcodeError = $state<string | null>(null)

  // Catalog Search dialog
  let searchOpen = $state(false)
  let searchQuery = $state('')
  let searchResults = $state<ProductDTO[]>([])
  let searchLoading = $state(false)

  // Per-product servings picker (product id -> servings)
  let productServings = $state<Record<string, number>>({})
  let customServingFor = $state<string | null>(null)
  let loggingProductId = $state<string | null>(null)
  let brokenImages = $state<Record<string, boolean>>({})

  function servingsFor(id: string): number {
    return normalizeServings(productServings[id] ?? 1)
  }

  function setProductServings(id: string, value: number | null) {
    productServings = { ...productServings, [id]: normalizeServings(value) }
  }

  function productTotals(prod: ProductDTO, servings: number) {
    return computeTotalsFromPerServing(
      {
        calories: prod.calories,
        proteinG: prod.proteinG,
        carbsG: prod.carbsG,
        fatG: prod.fatG,
        fiberG: prod.fiberG,
        addedSugarG: prod.addedSugarG,
        sodiumMg: prod.sodiumMg,
        grams: prod.servingWeightGrams > 0 ? prod.servingWeightGrams : null,
      },
      servings,
    )
  }

  // Inline Editor State (standalone product / manual entries only; composed meals use MealBreakdownStudio!)
  type EditDraft = {
    title: string
    mealSlot: MealSlot
    servings: number
    grams: number | null
    calories: number
    proteinG: number
    carbsG: number
    fatG: number
    fiberG: number
  }
  let editingId = $state<string | null>(null)
  let editOriginal = $state<FoodLogWithItemsDTO | null>(null)
  let autoScaleEdit = $state(true)
  let editDraft = $state<EditDraft>({
    title: '',
    mealSlot: 'lunch',
    servings: 1,
    grams: null,
    calories: 0,
    proteinG: 0,
    carbsG: 0,
    fatG: 0,
    fiberG: 0,
  })
  let savingEdit = $state(false)
  let solidifyingId = $state<string | null>(null)

  // Inspect / expand (for composed meals, expanded opens MealBreakdownStudio directly)
  let expandedId = $state<string | null>(null)
  let linkedProducts = $state<Record<string, ProductDTO | null | 'loading'>>({})

  let pollTimer: ReturnType<typeof setInterval> | null = null

  const targets = $derived({
    calories: dayData?.target?.calories ?? appState.activeMember?.dailyCalorieTarget ?? 2000,
    proteinG: dayData?.target?.proteinG ?? appState.activeMember?.dailyProteinTargetG ?? 150,
    carbsG: dayData?.target?.carbsG ?? appState.activeMember?.dailyCarbsTargetG ?? 200,
    fatG: dayData?.target?.fatG ?? appState.activeMember?.dailyFatTargetG ?? 65,
    fiberG: dayData?.target?.fiberG ?? appState.activeMember?.dailyFiberTargetG ?? 32,
  })

  const totals = $derived(
    dayData?.totals ?? { calories: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0, addedSugarG: 0, sodiumMg: 0 },
  )

  const logsBySlot = $derived.by(() => {
    const map: Record<MealSlot, FoodLogWithItemsDTO[]> = {
      breakfast: [],
      lunch: [],
      dinner: [],
      snack: [],
      drink: [],
    }
    for (const log of dayData?.logs ?? []) {
      const slot: MealSlot = map[log.mealSlot] ? log.mealSlot : 'snack'
      map[slot].push(log)
    }
    return map
  })

  const hasActiveQueue = $derived(
    (dayData?.logs ?? []).some((l) => l.enrichmentStatus === 'queued' || l.enrichmentStatus === 'researching'),
  )

  const canSaveCookbook = $derived(!appState.isKidProfile && appState.isHouseholdAdmin)

  async function loadPantryMap() {
    try {
      const items = await api.listPantry()
      const map: Record<string, number> = {}
      for (const p of items) {
        if (p.productId && p.percentRemaining > 0) {
          map[p.productId] = p.percentRemaining
        }
      }
      pantryPercentByProductId = map
    } catch {
      // non-fatal
    }
  }

  async function loadDay(silent = false) {
    if (!silent) loading = true
    try {
      const res = await fetchDayLogsWithItems(selectedDate, appState.activeMemberId)
      dayData = res
      appState.pendingSolidifyCount = res.pendingQueueCount
      // Keep active Save-to-Cookbook target synced if open
      if (saveToCookbookLog) {
        const refreshed = res.logs.find((l) => l.id === saveToCookbookLog!.id)
        if (refreshed) saveToCookbookLog = refreshed
      }
      if (pendingFocusId) {
        const focusLog = res.logs.find((l) => l.id === pendingFocusId)
        pendingFocusId = null
        if (focusLog) {
          toggleExpand(focusLog)
          requestAnimationFrame(() =>
            document.getElementById(`log-${focusLog.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
          )
        }
      }
    } catch (err) {
      if (!silent) appState.pushToast(err instanceof Error ? err.message : 'Failed to load logs', 'danger')
    } finally {
      loading = false
    }
  }

  $effect(() => {
    void selectedDate
    void appState.activeMemberId
    void loadDay()
  })

  $effect(() => {
    if (appState.household?.id) {
      void loadPantryMap()
    }
  })

  $effect(() => {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (hasActiveQueue) {
      pollTimer = setInterval(() => {
        void loadDay(true)
      }, 3500)
    }
  })

  $effect(() => {
    const onJobFinished = (event: Event) => {
      const detail = (event as CustomEvent<{ jobType?: string }>).detail
      if (!detail?.jobType || detail.jobType === 'solidify_log' || detail.jobType === 'analyze_meal_photo') {
        void loadDay(true)
      }
    }
    window.addEventListener('mealplan:job-finished', onJobFinished)
    return () => window.removeEventListener('mealplan:job-finished', onJobFinished)
  })

  onDestroy(() => {
    if (pollTimer) clearInterval(pollTimer)
  })

  async function handleQuickCapture(text = quickInput) {
    const trimmed = text.trim()
    if (!trimmed) return
    submittingQuick = true
    try {
      await api.createLog({
        memberId: appState.activeMemberId,
        logDate: selectedDate,
        mealSlot: activeSlot,
        title: trimmed,
        rawInputText: trimmed,
        captureMethod: 'voice',
        enqueueSolidify: true,
        servings: 1,
      })
      quickInput = ''
      appState.pushToast('Added — AI is researching nutrition', 'success')
      await loadDay(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to save log', 'danger')
    } finally {
      submittingQuick = false
    }
  }

  function openManual(slot?: MealSlot) {
    if (slot) activeSlot = slot
    manualForm = emptyManualForm()
    manualMode = 'per_serving'
    manualOpen = true
  }

  async function handleManualSubmit(e: SubmitEvent) {
    e.preventDefault()
    if (!manualForm.title.trim()) return
    savingManual = true
    try {
      // Rows always store TOTALS: per-serving values are multiplied by servings here
      // (e.g. 410 kcal × 2 servings = 820 kcal).
      const t = manualTotals
      await api.createLog({
        memberId: appState.activeMemberId,
        logDate: selectedDate,
        mealSlot: activeSlot,
        title: manualForm.title.trim(),
        captureMethod: 'manual',
        servings: manualServings,
        grams: t.grams,
        calories: t.calories,
        proteinG: t.proteinG,
        carbsG: t.carbsG,
        fatG: t.fatG,
        fiberG: t.fiberG,
        addedSugarG: t.addedSugarG,
        sodiumMg: t.sodiumMg,
      })
      manualOpen = false
      manualForm = emptyManualForm()
      appState.pushToast(`Logged ${t.calories} kcal`, 'success')
      await loadDay(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to log manual entry', 'danger')
    } finally {
      savingManual = false
    }
  }

  async function runBarcodeLookup() {
    const upc = barcodeInput.trim()
    if (!upc) return
    barcodeLoading = true
    barcodeError = null
    barcodeProduct = null
    try {
      const res = await api.lookupBarcode(upc)
      if (!res.product) throw new Error(res.error ?? 'UPC not found in catalog')
      barcodeProduct = res.product
    } catch (err) {
      barcodeError = err instanceof Error ? err.message : 'Barcode lookup failed'
    } finally {
      barcodeLoading = false
    }
  }

  let searchSeq = 0
  async function runProductSearch() {
    const seq = ++searchSeq
    searchLoading = true
    try {
      const res = await api.searchProducts({ q: searchQuery.trim(), limit: 12 })
      if (seq === searchSeq) searchResults = res.products
    } catch (err) {
      if (seq === searchSeq) appState.pushToast(err instanceof Error ? err.message : 'Product search failed', 'danger')
    } finally {
      if (seq === searchSeq) searchLoading = false
    }
  }

  async function logProduct(prod: ProductDTO, method: 'barcode' | 'db_search') {
    const servings = servingsFor(prod.id)
    const t = productTotals(prod, servings)
    loggingProductId = prod.id
    try {
      await api.createLog({
        memberId: appState.activeMemberId,
        logDate: selectedDate,
        mealSlot: activeSlot,
        productId: prod.id,
        title: prod.brand ? `${prod.brand} ${prod.name}` : prod.name,
        captureMethod: method,
        servings,
        grams: t.grams,
        calories: t.calories,
        proteinG: t.proteinG,
        carbsG: t.carbsG,
        fatG: t.fatG,
        fiberG: t.fiberG,
        addedSugarG: t.addedSugarG,
        sodiumMg: t.sodiumMg,
      })
      appState.pushToast(`Logged ${prod.name} · ${formatServings(servings)} · ${t.calories} kcal`, 'success')
      await loadDay(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to log product', 'danger')
    } finally {
      loggingProductId = null
    }
  }

  function startEdit(log: FoodLogWithItemsDTO) {
    // Retire competing flat macro editor for composed meals: open MealBreakdownStudio directly!
    if (isMealLikeLog(log)) {
      editingId = null
      editOriginal = null
      expandedId = expandedId === log.id ? null : log.id
      return
    }
    if (editingId === log.id) {
      editingId = null
      editOriginal = null
      return
    }
    editingId = log.id
    editOriginal = { ...log }
    autoScaleEdit = true
    editDraft = {
      title: log.title,
      mealSlot: log.mealSlot,
      servings: log.servings,
      grams: log.grams ?? null,
      calories: log.calories,
      proteinG: log.proteinG,
      carbsG: log.carbsG,
      fatG: log.fatG,
      fiberG: log.fiberG,
    }
  }

  function onEditServingsInput(raw: string) {
    const parsed = parseNum(raw)
    if (parsed === null || parsed <= 0) return
    const next = normalizeServings(parsed)
    if (!autoScaleEdit || !editOriginal) {
      editDraft = { ...editDraft, servings: next }
      return
    }
    // Always rescale from the ORIGINAL stored entry so repeated edits never compound rounding.
    const scaled = rescaleMacrosForServings(
      {
        calories: editOriginal.calories,
        proteinG: editOriginal.proteinG,
        carbsG: editOriginal.carbsG,
        fatG: editOriginal.fatG,
        fiberG: editOriginal.fiberG,
        grams: editOriginal.grams,
      },
      editOriginal.servings,
      next,
    )
    editDraft = {
      ...editDraft,
      servings: next,
      grams: scaled.grams,
      calories: scaled.calories,
      proteinG: scaled.proteinG,
      carbsG: scaled.carbsG,
      fatG: scaled.fatG,
      fiberG: scaled.fiberG,
    }
  }

  function bumpEditServings(delta: number) {
    const next = Math.max(0.25, Math.round((normalizeServings(editDraft.servings) + delta) * 100) / 100)
    onEditServingsInput(String(next))
  }

  const editPerServing = $derived(
    computePerServingFromTotals(
      {
        calories: parseNum(editDraft.calories),
        proteinG: parseNum(editDraft.proteinG),
        carbsG: parseNum(editDraft.carbsG),
        fatG: parseNum(editDraft.fatG),
        fiberG: parseNum(editDraft.fiberG),
        grams: parseNum(editDraft.grams),
      },
      normalizeServings(parseNum(editDraft.servings)),
    ),
  )

  async function saveEdit(id: string) {
    if (!editOriginal) return
    savingEdit = true
    try {
      const servings = normalizeServings(parseNum(editDraft.servings))
      // Dirty-only PATCH: NEVER send unchanged macros or silently lock them when only title/mealSlot changed!
      const dirtyPatch = buildDirtyLogPatch(
        editOriginal,
        {
          title: editDraft.title.trim() || editOriginal.title,
          mealSlot: editDraft.mealSlot,
          servings,
          grams: parseNum(editDraft.grams),
          calories: Math.round(parseNum(editDraft.calories) ?? 0),
          proteinG: parseNum(editDraft.proteinG) ?? 0,
          carbsG: parseNum(editDraft.carbsG) ?? 0,
          fatG: parseNum(editDraft.fatG) ?? 0,
          fiberG: parseNum(editDraft.fiberG) ?? 0,
        },
        { autoScale: autoScaleEdit },
      )

      if (Object.keys(dirtyPatch).length === 0) {
        editingId = null
        editOriginal = null
        return
      }

      await patchFoodLog(id, dirtyPatch)
      editingId = null
      editOriginal = null
      appState.pushToast('Updated food log entry', 'success')
      await loadDay(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to save changes', 'danger')
    } finally {
      savingEdit = false
    }
  }

  async function removeLog(id: string) {
    try {
      await api.deleteLog(id)
      if (expandedId === id) expandedId = null
      if (editingId === id) {
        editingId = null
        editOriginal = null
      }
      appState.pushToast('Removed entry', 'info')
      await loadDay(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to delete entry', 'danger')
    }
  }

  async function triggerSolidify(id: string, options?: { forceReset?: boolean }) {
    solidifyingId = id
    try {
      const res = await reResearchMealLog(id, options)
      if (res.log) applyUpdatedLog(res.log)
      appState.pushToast(res.note ?? 'AI is re-researching nutrition details', 'info')
      await loadDay(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not refresh nutrition details', 'danger')
    } finally {
      solidifyingId = null
    }
  }

  async function confirmLog(log: FoodLogWithItemsDTO) {
    // For composed meals needing review, open MealBreakdownStudio directly unless already expanded
    if (isMealLikeLog(log) && expandedId !== log.id && countItemsNeedingBrand(log) > 0) {
      expandedId = log.id
      return
    }
    try {
      const res = await confirmMealLog(log.id)
      applyUpdatedLog(res.log)
      appState.pushToast('Marked log entry as verified', 'success')
      await loadDay(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to confirm entry', 'danger')
    }
  }

  async function handleAcceptStandaloneOfficialLabel(logId: string) {
    acceptingLabelId = logId
    try {
      const res = await acceptOfficialLabel(logId)
      applyUpdatedLog(res.log)
      appState.pushToast('Updated to official product label nutrition', 'success')
      await loadDay(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to apply official label', 'danger')
    } finally {
      acceptingLabelId = null
    }
  }

  function applyUpdatedLog(updated: FoodLogWithItemsDTO) {
    if (!dayData) return
    const nextLogs = dayData.logs.map((l) => (l.id === updated.id ? updated : l))
    const nextTotals = nextLogs.reduce(
      (acc, l) => ({
        calories: Math.round(acc.calories + l.calories),
        proteinG: Math.round((acc.proteinG + l.proteinG) * 10) / 10,
        carbsG: Math.round((acc.carbsG + l.carbsG) * 10) / 10,
        fatG: Math.round((acc.fatG + l.fatG) * 10) / 10,
        fiberG: Math.round((acc.fiberG + l.fiberG) * 10) / 10,
        addedSugarG: Math.round((acc.addedSugarG + l.addedSugarG) * 10) / 10,
        sodiumMg: Math.round(acc.sodiumMg + l.sodiumMg),
      }),
      { calories: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0, addedSugarG: 0, sodiumMg: 0 },
    )
    dayData = { ...dayData, logs: nextLogs, totals: nextTotals }
  }

  function openSaveToCookbook(log: FoodLogWithItemsDTO) {
    saveToCookbookLog = log
    saveToCookbookOpen = true
  }

  function handleRecipeSaved(recipe: { id: string; title: string }) {
    promoteRecipeTitle = recipe.title
    appState.pushToast(`Saved “${recipe.title}” to your Family Cookbook`, 'success')
    void loadDay(true)
  }

  function handlePromoteRequested(recipeId: string) {
    promoteRecipeId = recipeId
    promoteOpen = true
  }

  async function loadLinkedProduct(productId: string) {
    if (linkedProducts[productId] !== undefined) return
    linkedProducts = { ...linkedProducts, [productId]: 'loading' }
    try {
      const res = await fetch(`/api/products/${encodeURIComponent(productId)}`, {
        headers: { accept: 'application/json' },
      })
      const json = (await res.json().catch(() => null)) as { product?: ProductDTO } | null
      linkedProducts = { ...linkedProducts, [productId]: res.ok && json?.product ? json.product : null }
    } catch {
      linkedProducts = { ...linkedProducts, [productId]: null }
    }
  }

  function toggleExpand(log: FoodLogWithItemsDTO) {
    if (expandedId === log.id) {
      expandedId = null
      return
    }
    expandedId = log.id
    if (isMealLikeLog(log)) {
      editingId = null
      editOriginal = null
    }
    if (log.productId && !isMealLikeLog(log)) void loadLinkedProduct(log.productId)
  }

  function calibrationSummary(c: Record<string, unknown> | null | undefined): Array<[string, string]> {
    if (!c || typeof c !== 'object') return []
    const out: Array<[string, string]> = []
    for (const [k, v] of Object.entries(c)) {
      if (v === null || v === undefined || typeof v === 'object') continue
      out.push([k.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').trim(), String(v)])
      if (out.length >= 8) break
    }
    return out
  }

  function fmt1(n: number | null | undefined): string {
    if (typeof n !== 'number' || !Number.isFinite(n)) return '0'
    return Number.isInteger(n) ? String(n) : n.toFixed(1)
  }

  function statusTone(status: EnrichmentStatus): 'success' | 'warning' | 'primary' | 'neutral' {
    if (status === 'verified') return 'success'
    if (status === 'needs_confirm') return 'warning'
    if (status === 'queued' || status === 'researching') return 'primary'
    return 'neutral'
  }

  function statusLabel(status: EnrichmentStatus): string {
    switch (status) {
      case 'verified':
        return 'Verified'
      case 'queued':
        return 'Queued'
      case 'researching':
        return 'Researching...'
      case 'needs_confirm':
        return 'Needs Confirm'
      default:
        return 'Estimated'
    }
  }

  const formattedDateHeading = $derived.by(() => {
    const [y, m, d] = selectedDate.split('-').map(Number)
    const dt = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1)
    return dt.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  })
</script>

<div class="space-y-5">
  <!-- Date Navigator -->
  <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-3.5 shadow-xs">
    <div class="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="secondary" onclick={() => (selectedDate = shiftIsoDate(selectedDate, -1))}>
        <ChevronLeft class="h-4 w-4" /> Prev Day
      </Button>
      <input
        type="date"
        aria-label="Log date"
        bind:value={selectedDate}
        class="h-8 rounded-lg border border-input bg-surface-raised px-2.5 text-xs font-semibold text-fg focus:border-primary focus:outline-none"
      />
      <Button
        size="sm"
        variant={selectedDate === todayIso() ? 'primary' : 'outline'}
        onclick={() => (selectedDate = todayIso())}
      >
        Today
      </Button>
      <Button size="sm" variant="secondary" onclick={() => (selectedDate = shiftIsoDate(selectedDate, 1))}>
        Next <ChevronRight class="h-4 w-4" />
      </Button>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <span class="text-xs font-semibold text-fg">{formattedDateHeading}</span>
      <Button size="sm" variant="ghost" onclick={() => loadDay()} disabled={loading}>
        <RefreshCw class={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
      </Button>
    </div>
  </div>

  <!-- Active Member Nutrition Banner -->
  <div
    class={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-4 ${
      appState.isKidProfile
        ? 'border-success/35 bg-success/10'
        : 'border-border bg-surface'
    }`}
  >
    <div class="space-y-1">
      <div class="flex items-center gap-2">
        <h2 class="text-sm font-bold text-fg">
          {appState.activeMember?.displayName ?? 'Active Family Member'}
        </h2>
        {#if appState.isKidProfile}
          <Badge tone="success"><Sprout class="h-3 w-3" /> Pediatric Growth-Positive</Badge>
        {:else}
          <Badge tone="primary">{selectedDate === todayIso() ? 'Today’s Totals' : 'Historical Day'}</Badge>
        {/if}
      </div>
      <p class="text-xs text-muted">
        {#if appState.isKidProfile}
          Tracking wholesome nourishment for healthy growth — calorie-deficit language is hidden.
        {:else}
          Edit any day in history — adjust servings, grams, macros, or refresh nutrition details anytime.
        {/if}
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-4 text-xs tabular-nums">
      {#if !appState.isKidProfile}
        <div>
          <p class="text-[10px] text-muted uppercase">Calories</p>
          <p class="text-base font-bold text-fg">
            {Math.round(totals.calories)} <span class="text-xs font-normal text-muted">/ {targets.calories}</span>
          </p>
        </div>
      {/if}
      <div>
        <p class="text-[10px] text-muted uppercase">Protein</p>
        <p class="text-base font-bold text-macro-protein">
          {totals.proteinG}g <span class="text-xs font-normal text-muted">/ {targets.proteinG}g</span>
        </p>
      </div>
      <div>
        <p class="text-[10px] text-muted uppercase">Carbs</p>
        <p class="text-base font-bold text-macro-carbs">{totals.carbsG}g</p>
      </div>
      <div>
        <p class="text-[10px] text-muted uppercase">Fat</p>
        <p class="text-base font-bold text-macro-fat">{totals.fatG}g</p>
      </div>
      <div>
        <p class="text-[10px] text-muted uppercase">Fiber</p>
        <p class="text-base font-bold text-macro-fiber">{totals.fiberG}g</p>
      </div>
    </div>
  </div>

  <!-- Multi-Modal Capture Console -->
  <Card title="Log Food to {selectedDate}">
    {#snippet actions()}
      <div class="flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="secondary" onclick={() => (photoModalOpen = true)}>
          <Camera class="h-3.5 w-3.5 text-primary" /> Plate Photo
        </Button>
        <Button
          size="sm"
          variant={barcodeOpen ? 'primary' : 'secondary'}
          onclick={() => {
            barcodeOpen = true
            searchOpen = false
          }}
        >
          <Barcode class="h-3.5 w-3.5" /> Barcode
        </Button>
        <Button
          size="sm"
          variant={searchOpen ? 'primary' : 'secondary'}
          onclick={() => {
            searchOpen = true
            barcodeOpen = false
            if (searchResults.length === 0) void runProductSearch()
          }}
        >
          <Search class="h-3.5 w-3.5" /> Search Catalog
        </Button>
        <Button size="sm" variant="outline" onclick={() => openManual()}>
          <Plus class="h-3.5 w-3.5" /> Manual
        </Button>
      </div>
    {/snippet}

    <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
      <div class="w-full sm:w-36 shrink-0">
        <Select
          ariaLabel="Meal slot"
          items={SLOT_OPTIONS}
          value={activeSlot}
          onchange={(v) => (activeSlot = v as MealSlot)}
          class="h-10"
        />
      </div>

      <div class="flex-1 min-w-0">
        <VoiceInput
          bind:value={quickInput}
          sttReady={appState.sttReady}
          ariaLabel="Quick food log"
          placeholder="Dictate or type anything (e.g. Greek yogurt + 1 cup strawberries)..."
          onsubmit={(val) => handleQuickCapture(val)}
        />
      </div>

      <Button
        variant="primary"
        class="h-10 shrink-0"
        disabled={!quickInput.trim() || submittingQuick}
        onclick={() => handleQuickCapture()}
      >
        {#if submittingQuick}
          <Loader2 class="h-4 w-4 animate-spin" />
        {:else}
          <Plus class="h-4 w-4" />
        {/if}
        Add to {SLOTS.find((s) => s.id === activeSlot)?.label}
      </Button>
    </div>
  </Card>

  <!-- Meal Slot Groups -->
  <div class="space-y-4">
    {#each SLOTS as slot (slot.id)}
      {@const items = logsBySlot[slot.id]}
      {@const slotCals = Math.round(items.reduce((s, i) => s + i.calories, 0))}
      {@const slotProtein = Math.round(items.reduce((s, i) => s + i.proteinG, 0) * 10) / 10}
      <Card title={slot.label}>
        {#snippet actions()}
          <div class="flex items-center gap-2 text-xs tabular-nums">
            {#if !appState.isKidProfile}
              <span class="font-semibold text-fg">{slotCals} kcal</span>
            {/if}
            <span class="text-macro-protein font-semibold">{slotProtein}g P</span>
            <Button
              size="sm"
              variant="ghost"
              onclick={() => openManual(slot.id)}
            >
              <Plus class="h-3.5 w-3.5" /> Add
            </Button>
          </div>
        {/snippet}

        {#if items.length === 0}
          <p class="text-xs text-muted py-2">Nothing logged for {slot.label.toLowerCase()} yet.</p>
        {:else}
          <div class="divide-y divide-border">
            {#each items as log (log.id)}
              {@const expanded = expandedId === log.id}
              {@const isMeal = isMealLikeLog(log)}
              {@const isProduct = !isMeal && (log.entryKind === 'product' || Boolean(log.productId))}
              {@const needsBrandCount = isMeal ? countItemsNeedingBrand(log) : 0}
              {@const overrideBanner = getLogOverrideBanner(log)}
              {@const isQuarantinedLegacy = log.productStatus === 'quarantined'}
              {@const perServing = computePerServingFromTotals(log, log.servings)}
              <div
                id={`log-${log.id}`}
                class={`py-3 first:pt-0 last:pb-0 space-y-2.5 scroll-mt-24 ${
                  isMeal ? 'border-l-[3px] border-l-primary/75 pl-3 -ml-1 rounded-r-xl' : ''
                }`}
              >
                <div class="flex flex-wrap items-start justify-between gap-3">
                  <button
                    type="button"
                    class="min-w-0 flex-1 flex items-start gap-2.5 text-left rounded-lg -m-1 p-1 hover:bg-surface-raised/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 cursor-pointer"
                    onclick={() => toggleExpand(log)}
                    aria-expanded={expanded}
                    title={isMeal ? 'Open Meal Breakdown Studio' : 'Inspect entry details'}
                  >
                    {#if isProduct}
                      <ProductThumb
                        src={log.productImageUrl ?? log.product?.imageUrl ?? null}
                        alt={log.title}
                        size="sm"
                        class="h-9 w-9 shrink-0 rounded-lg mt-0.5"
                      />
                    {/if}

                    <div class="min-w-0 flex-1 space-y-1">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <ChevronDown
                          class={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${expanded ? 'rotate-180' : ''}`}
                        />
                        <span class="text-sm font-semibold text-fg">{log.title}</span>

                        {#if isMeal}
                          <Badge tone="primary">
                            <UtensilsCrossed class="h-3 w-3" />
                            {log.entryKind === 'recipe' ? 'Recipe' : 'Meal'}
                          </Badge>
                          {#if log.items.length > 0}
                            <Badge tone="neutral">{log.items.length} item{log.items.length === 1 ? '' : 's'}</Badge>
                          {/if}
                          {#if needsBrandCount > 0}
                            <Badge tone="warning">
                              <AlertTriangle class="h-3 w-3" /> {needsBrandCount} need brand
                            </Badge>
                          {/if}
                        {:else if isProduct}
                          <Badge tone="neutral">
                            <Package class="h-3 w-3" /> Product
                          </Badge>
                        {/if}

                        <Badge tone={statusTone(log.enrichmentStatus)}>
                          {#if log.enrichmentStatus === 'researching' || log.enrichmentStatus === 'queued'}
                            <Clock class="h-3 w-3 animate-pulse" />
                          {:else if log.enrichmentStatus === 'verified'}
                            <CheckCircle2 class="h-3 w-3" />
                          {/if}
                          {statusLabel(log.enrichmentStatus)}
                        </Badge>

                        {#if overrideBanner && !appState.isKidProfile}
                          <Badge tone="warning" title="Your custom calorie override differs from the official label">
                            <Lock class="h-2.5 w-2.5" />
                            {overrideBanner.userCalories} vs label {overrideBanner.labelCalories} kcal
                          </Badge>
                        {/if}

                        {#if isQuarantinedLegacy}
                          <Badge tone="warning">Legacy combined entry</Badge>
                        {/if}
                      </div>

                      {#if isMeal && log.items.length > 0}
                        <p class="text-xs text-muted truncate">
                          {log.items
                            .slice(0, 4)
                            .map((it) => it.name)
                            .join(' · ')}{log.items.length > 4 ? ` +${log.items.length - 4} more` : ''}
                        </p>
                      {:else}
                        <p class="text-xs text-muted tabular-nums truncate">
                          {formatServings(log.servings)}
                          {#if log.servings !== 1 && !appState.isKidProfile}
                            · {perServing.calories} kcal each
                          {/if}
                          {#if log.grams} · {Math.round(log.grams)}g{/if}
                        </p>
                      {/if}
                    </div>
                  </button>

                  <div class="flex flex-wrap items-center gap-3">
                    <div class="text-right text-xs tabular-nums">
                      {#if !appState.isKidProfile}
                        <p class="font-bold text-fg">{Math.round(log.calories)} kcal</p>
                      {/if}
                      <p class="text-[11px] text-muted">
                        <span class="text-macro-protein font-semibold">{fmt1(log.proteinG)}g P</span> ·
                        <span class="text-macro-carbs">{fmt1(log.carbsG)}g C</span> ·
                        <span class="text-macro-fat">{fmt1(log.fatG)}g F</span> ·
                        <span class="text-macro-fiber">{fmt1(log.fiberG)}g Fib</span>
                      </p>
                    </div>

                    <div class="flex items-center gap-1">
                      {#if log.recipeId}
                        <a
                          href={`/meals/recipes/${encodeURIComponent(log.recipeId)}`}
                          class="inline-flex h-8 items-center gap-1 rounded-lg border border-primary/40 bg-sidebar-accent px-2 text-xs font-semibold text-sidebar-accent-fg hover:brightness-110 transition"
                          title="Open saved recipe in Cookbooks"
                        >
                          <BookMarked class="h-3.5 w-3.5" />
                          <span class="hidden sm:inline">Recipe</span>
                          <ExternalLink class="h-3 w-3" />
                        </a>
                      {/if}

                      {#if log.enrichmentStatus !== 'verified'}
                        <Button
                          size="sm"
                          variant={isMeal && needsBrandCount > 0 ? 'primary' : 'outline'}
                          onclick={() => confirmLog(log)}
                          title={isMeal && needsBrandCount > 0 ? 'Review components and confirm meal' : 'Mark as Verified'}
                        >
                          <Check class="h-3.5 w-3.5 {isMeal && needsBrandCount > 0 ? '' : 'text-success'}" />
                          {isMeal && needsBrandCount > 0 ? 'Review & Confirm' : 'Confirm'}
                        </Button>
                      {/if}

                      {#if isMeal && canSaveCookbook}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onclick={() => openSaveToCookbook(log)}
                          title="Save meal to Family Cookbook"
                          aria-label={`Save ${log.title} to Cookbook`}
                        >
                          <BookMarked class="h-3.5 w-3.5 text-primary" />
                        </Button>
                      {/if}

                      <Button
                        type="button"
                        size="sm"
                        variant={isMeal ? (expanded ? 'primary' : 'outline') : editingId === log.id ? 'primary' : 'outline'}
                        onclick={() => startEdit(log)}
                        title={isMeal ? 'Edit ingredients in Meal Breakdown Studio' : 'Edit servings, grams & macros'}
                        aria-label={`Edit ${log.title}`}
                      >
                        <Edit3 class="h-3.5 w-3.5" />
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onclick={() => removeLog(log.id)}
                        title="Delete entry"
                        aria-label={`Delete ${log.title}`}
                      >
                        <Trash2 class="h-3.5 w-3.5 text-danger" />
                      </Button>
                    </div>
                  </div>
                </div>

                <!-- Legacy Quarantined Combined Entry Banner -->
                {#if isQuarantinedLegacy}
                  <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
                    <div class="flex items-start gap-2 min-w-0 flex-1">
                      <AlertTriangle class="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                      <p class="text-fg">
                        <strong>Legacy combined entry</strong> — logged before automatic ingredient breakdown. Your historical macros are safely preserved, or you can decompose it into real atomic ingredients.
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={solidifyingId === log.id}
                      onclick={() => triggerSolidify(log.id, { forceReset: true })}
                    >
                      {#if solidifyingId === log.id}
                        <Loader2 class="h-3.5 w-3.5 animate-spin" />
                      {:else}
                        <Sparkles class="h-3.5 w-3.5 text-primary" />
                      {/if}
                      Decompose / Re-research
                    </Button>
                  </div>
                {/if}

                <!-- Composed Meal Breakdown Studio (Direct Expansion & Edit Target for Meals) -->
                {#if expanded && isMeal}
                  <MealBreakdownStudio
                    {log}
                    isPediatric={appState.isKidProfile}
                    canSaveToCookbook={canSaveCookbook}
                    {pantryPercentByProductId}
                    onUpdated={(updated) => applyUpdatedLog(updated)}
                    onSaveToCookbook={(target) => openSaveToCookbook(target)}
                    onClose={() => (expandedId = null)}
                    onToast={(msg, tone) => appState.pushToast(msg, tone)}
                  />
                {:else if expanded}
                  <!-- Standalone Product / Manual Inspect Panel -->
                  {@const calib = calibrationSummary(log.calibrationJson)}
                  {@const linked = log.productId ? linkedProducts[log.productId] : undefined}
                  <div class="rounded-xl border border-border bg-surface-raised/60 p-3 space-y-3 text-xs">
                    {#if overrideBanner && !appState.isKidProfile}
                      <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/35 bg-sidebar-accent/55 px-3 py-2">
                        <div class="min-w-0 flex-1">
                          <p class="font-semibold text-fg flex items-center gap-1.5">
                            <Lock class="h-3.5 w-3.5 text-primary" />
                            Keeping your locked {overrideBanner.userCalories} kcal
                          </p>
                          <p class="text-[11px] text-muted tabular-nums">
                            {overrideBanner.sourceLabel} lists {overrideBanner.labelCalories} kcal ({overrideBanner.labelProteinG}g P · {overrideBanner.labelCarbsG}g C · {overrideBanner.labelFatG}g F).
                          </p>
                        </div>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={acceptingLabelId === log.id}
                          onclick={() => handleAcceptStandaloneOfficialLabel(log.id)}
                        >
                          {#if acceptingLabelId === log.id}<Loader2 class="h-3.5 w-3.5 animate-spin" />{/if}
                          Use label {overrideBanner.labelCalories} kcal
                        </Button>
                      </div>
                    {/if}

                    <div class="overflow-x-auto">
                      <table class="w-full min-w-[420px] tabular-nums">
                        <thead>
                          <tr class="text-[10px] uppercase text-muted">
                            <th class="text-left font-medium py-1"></th>
                            {#if !appState.isKidProfile}<th class="text-right font-medium">kcal</th>{/if}
                            <th class="text-right font-medium">Protein</th>
                            <th class="text-right font-medium">Carbs</th>
                            <th class="text-right font-medium">Fat</th>
                            <th class="text-right font-medium">Fiber</th>
                            <th class="text-right font-medium">Grams</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr class="text-muted">
                            <td class="py-1">Per serving</td>
                            {#if !appState.isKidProfile}<td class="text-right">{perServing.calories}</td>{/if}
                            <td class="text-right">{fmt1(perServing.proteinG)}g</td>
                            <td class="text-right">{fmt1(perServing.carbsG)}g</td>
                            <td class="text-right">{fmt1(perServing.fatG)}g</td>
                            <td class="text-right">{fmt1(perServing.fiberG)}g</td>
                            <td class="text-right">{perServing.grams !== null ? `${fmt1(perServing.grams)}g` : '—'}</td>
                          </tr>
                          <tr class="font-semibold text-fg border-t border-border">
                            <td class="py-1">× {fmt1(log.servings)} = Total</td>
                            {#if !appState.isKidProfile}<td class="text-right">{Math.round(log.calories)}</td>{/if}
                            <td class="text-right text-macro-protein">{fmt1(log.proteinG)}g</td>
                            <td class="text-right">{fmt1(log.carbsG)}g</td>
                            <td class="text-right">{fmt1(log.fatG)}g</td>
                            <td class="text-right">{fmt1(log.fiberG)}g</td>
                            <td class="text-right">{log.grams ? `${fmt1(log.grams)}g` : '—'}</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    {#if log.rawInputText && log.rawInputText !== log.title}
                      <p class="text-muted"><span class="font-semibold text-fg">You said:</span> “{log.rawInputText}”</p>
                    {/if}

                    {#if log.enrichmentNotes}
                      <div class="space-y-1">
                        <p class="text-[10px] uppercase font-semibold text-muted flex items-center gap-1">
                          <Sparkles class="h-3 w-3 text-primary" /> AI research notes
                        </p>
                        <div class="text-xs text-fg leading-relaxed [&_p]:my-1 [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-4 [&_a]:text-primary [&_a]:underline">
                          {@html renderMarkdown(log.enrichmentNotes)}
                        </div>
                      </div>
                    {:else if log.enrichmentStatus === 'queued' || log.enrichmentStatus === 'researching'}
                      <p class="text-muted flex items-center gap-1.5">
                        <Loader2 class="h-3.5 w-3.5 animate-spin text-primary" /> AI is researching this item — notes appear here when done.
                      </p>
                    {:else}
                      <p class="text-muted">No AI research notes for this entry yet.</p>
                    {/if}

                    {#if calib.length > 0}
                      <div class="flex flex-wrap gap-1.5">
                        {#each calib as [k, v] (k)}
                          <span class="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10px] text-muted">
                            <span class="capitalize">{k}</span>: <span class="text-fg">{v}</span>
                          </span>
                        {/each}
                      </div>
                    {/if}

                    {#if log.photoUrl}
                      <img src={log.photoUrl} alt={log.title} class="h-28 w-auto rounded-lg border border-border object-cover" loading="lazy" />
                    {/if}

                    {#if log.productId}
                      <div class="space-y-1">
                        <p class="text-[10px] uppercase font-semibold text-muted">Linked product card</p>
                        {#if linked === 'loading'}
                          <p class="text-muted flex items-center gap-1.5"><Loader2 class="h-3.5 w-3.5 animate-spin" /> Loading product…</p>
                        {:else if linked}
                          <div class="max-w-md">
                            <ProductCard product={toProductCardData(linked)} />
                          </div>
                        {:else}
                          <p class="text-muted">Linked product is no longer in the catalog.</p>
                        {/if}
                      </div>
                    {/if}

                    <div class="flex flex-wrap justify-end gap-2 pt-1">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={solidifyingId === log.id || log.enrichmentStatus === 'researching'}
                        onclick={() => triggerSolidify(log.id)}
                      >
                        {#if solidifyingId === log.id || log.enrichmentStatus === 'researching'}
                          <Loader2 class="h-3.5 w-3.5 animate-spin" />
                        {:else}
                          <Sparkles class="h-3.5 w-3.5 text-primary" />
                        {/if}
                        Re-research with AI
                      </Button>
                      {#if editingId !== log.id}
                        <Button size="sm" variant="outline" onclick={() => startEdit(log)}>
                          <Edit3 class="h-3.5 w-3.5" /> Edit
                        </Button>
                      {/if}
                    </div>
                  </div>
                {/if}

                <!-- Inline Serving & Macro Editor (Standalone Product / Manual Entries Only) -->
                {#if editingId === log.id && !isMeal}
                  <div class="rounded-xl border border-primary/30 bg-surface-raised p-3 space-y-3">
                    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      <label class="col-span-2 space-y-1">
                        <span class="text-[10px] text-muted">Title</span>
                        <input
                          type="text"
                          bind:value={editDraft.title}
                          class="h-9 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg"
                        />
                      </label>
                      <div class="space-y-1">
                        <span class="text-[10px] text-muted block">Meal Slot</span>
                        <Select
                          ariaLabel="Edit meal slot"
                          items={SLOT_OPTIONS}
                          value={editDraft.mealSlot}
                          onchange={(v) => (editDraft.mealSlot = v as MealSlot)}
                          class="h-9 text-xs"
                        />
                      </div>
                      <div class="space-y-1">
                        <span class="text-[10px] text-muted block">Servings</span>
                        <div class="flex h-9 items-stretch rounded-lg border border-input bg-surface overflow-hidden">
                          <button
                            type="button"
                            class="px-2.5 text-sm font-bold text-muted hover:bg-surface-raised"
                            aria-label="Decrease servings"
                            onclick={() => bumpEditServings(-0.5)}>−</button
                          >
                          <input
                            type="number"
                            step="any"
                            min="0.1"
                            aria-label="Servings"
                            value={editDraft.servings}
                            oninput={(e) => onEditServingsInput(e.currentTarget.value)}
                            class="w-full min-w-0 bg-transparent px-1 text-center text-xs font-semibold text-fg focus:outline-none"
                          />
                          <button
                            type="button"
                            class="px-2.5 text-sm font-bold text-muted hover:bg-surface-raised"
                            aria-label="Increase servings"
                            onclick={() => bumpEditServings(0.5)}>+</button
                          >
                        </div>
                      </div>
                    </div>

                    <Switch
                      bind:checked={autoScaleEdit}
                      label="Auto-scale macros when servings change"
                      description="Keeps the per-serving values constant and recalculates totals live."
                    />

                    <div class="grid grid-cols-3 sm:grid-cols-6 gap-2 text-xs">
                      <label class="space-y-1">
                        <span class="text-[10px] text-muted">Total kcal</span>
                        <input type="number" bind:value={editDraft.calories} class="h-9 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg" />
                      </label>
                      <label class="space-y-1">
                        <span class="text-[10px] text-muted">Protein (g)</span>
                        <input type="number" step="any" bind:value={editDraft.proteinG} class="h-9 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg" />
                      </label>
                      <label class="space-y-1">
                        <span class="text-[10px] text-muted">Carbs (g)</span>
                        <input type="number" step="any" bind:value={editDraft.carbsG} class="h-9 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg" />
                      </label>
                      <label class="space-y-1">
                        <span class="text-[10px] text-muted">Fat (g)</span>
                        <input type="number" step="any" bind:value={editDraft.fatG} class="h-9 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg" />
                      </label>
                      <label class="space-y-1">
                        <span class="text-[10px] text-muted">Fiber (g)</span>
                        <input type="number" step="any" bind:value={editDraft.fiberG} class="h-9 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg" />
                      </label>
                      <label class="space-y-1">
                        <span class="text-[10px] text-muted">Grams (total)</span>
                        <input type="number" step="1" bind:value={editDraft.grams} placeholder="—" class="h-9 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg" />
                      </label>
                    </div>

                    <div class="rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs tabular-nums text-fg">
                      <span class="font-semibold">New total:</span>
                      {Math.round(parseNum(editDraft.calories) ?? 0)} kcal · {fmt1(parseNum(editDraft.proteinG))}g P ·
                      {fmt1(parseNum(editDraft.carbsG))}g C · {fmt1(parseNum(editDraft.fatG))}g F
                      <span class="text-muted">
                        ({editPerServing.calories} kcal × {formatServings(normalizeServings(parseNum(editDraft.servings)))})
                      </span>
                    </div>

                    <div class="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onclick={() => (editingId = null)}>Cancel</Button>
                      <Button size="sm" variant="primary" disabled={savingEdit} onclick={() => saveEdit(log.id)}>
                        {#if savingEdit}<Loader2 class="h-3.5 w-3.5 animate-spin" />{/if}
                        Save Changes
                      </Button>
                    </div>
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      </Card>
    {/each}
  </div>
</div>

{#snippet servingPicker(prod: ProductDTO)}
  {@const sv = servingsFor(prod.id)}
  {@const t = productTotals(prod, sv)}
  <div class="space-y-1.5">
    <div class="flex flex-wrap items-center gap-1" role="group" aria-label="Servings">
      {#each SERVING_PRESETS as preset (preset)}
        <button
          type="button"
          class={`h-8 min-w-[2.5rem] rounded-md border px-2 text-xs font-semibold tabular-nums transition-colors ${
            sv === preset && customServingFor !== prod.id
              ? 'border-primary bg-primary text-primary-fg'
              : 'border-border bg-surface text-fg hover:border-primary/50'
          }`}
          onclick={() => {
            customServingFor = null
            setProductServings(prod.id, preset)
          }}
        >
          {preset}×
        </button>
      {/each}
      {#if customServingFor === prod.id}
        <input
          type="number"
          step="any"
          min="0.1"
          aria-label="Custom servings"
          value={sv}
          oninput={(e) => {
            const n = parseNum(e.currentTarget.value)
            if (n !== null && n > 0) setProductServings(prod.id, n)
          }}
          class="h-8 w-16 rounded-md border border-primary bg-surface px-1.5 text-xs text-fg tabular-nums"
        />
      {:else}
        <button
          type="button"
          class="h-8 rounded-md border border-dashed border-border px-2 text-xs text-muted hover:border-primary/50"
          onclick={() => (customServingFor = prod.id)}
        >
          Custom
        </button>
      {/if}
    </div>
    <p class="text-[11px] tabular-nums text-muted">
      {formatTotalBanner(prod.calories, sv, t)}
    </p>
  </div>
{/snippet}

{#snippet productThumb(prod: ProductDTO, size: string)}
  {#if prod.imageUrl && !brokenImages[prod.id]}
    <img
      src={prod.imageUrl}
      alt={prod.name}
      loading="lazy"
      class={`${size} shrink-0 rounded-lg border border-border bg-white object-contain`}
      onerror={() => (brokenImages = { ...brokenImages, [prod.id]: true })}
    />
  {:else}
    <div class={`${size} shrink-0 rounded-lg border border-border bg-surface flex items-center justify-center text-muted`}>
      <ImageOff class="h-4 w-4 opacity-50" />
    </div>
  {/if}
{/snippet}

<!-- Barcode Lookup Dialog -->
<Dialog
  bind:open={barcodeOpen}
  title="Barcode Lookup"
  description="Scan or enter a UPC barcode, pick servings, and log."
  size="md"
>
  <div class="space-y-3">
    <form
      onsubmit={(e) => {
        e.preventDefault()
        void runBarcodeLookup()
      }}
      class="flex flex-wrap sm:flex-nowrap gap-2"
    >
      <input
        type="text"
        inputmode="numeric"
        bind:value={barcodeInput}
        placeholder="Enter UPC barcode digits"
        class="h-9 min-w-0 flex-1 rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
      />
      <Button type="submit" size="sm" variant="primary" disabled={barcodeLoading || !barcodeInput.trim()}>
        {#if barcodeLoading}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Search class="h-3.5 w-3.5" />{/if}
        Lookup UPC
      </Button>
    </form>
    {#if barcodeError}
      <p class="text-xs text-danger">{barcodeError}</p>
    {/if}
    {#if barcodeProduct}
      {@const prod = barcodeProduct}
      <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-3">
        <div class="flex items-start gap-3">
          {@render productThumb(prod, 'h-16 w-16')}
          <div class="min-w-0 flex-1">
            {#if prod.brand}<p class="text-[10px] uppercase tracking-wide text-muted">{prod.brand}</p>{/if}
            <p class="text-sm font-semibold text-fg leading-snug">{prod.name}</p>
            <p class="text-[11px] text-muted tabular-nums">
              {prod.servingSizeText} · {Math.round(prod.calories)} kcal ·
              <span class="text-macro-protein font-medium">{fmt1(prod.proteinG)}g P</span> · {fmt1(prod.carbsG)}g C · {fmt1(prod.fatG)}g F
            </p>
          </div>
        </div>
        {@render servingPicker(prod)}
        <div class="flex justify-end">
          <Button size="sm" variant="primary" disabled={loggingProductId === prod.id} onclick={() => logProduct(prod, 'barcode')}>
            {#if loggingProductId === prod.id}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Plus class="h-3.5 w-3.5" />{/if}
            Log {productTotals(prod, servingsFor(prod.id)).calories} kcal
          </Button>
        </div>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={() => (barcodeOpen = false)}>Close</Button>
  {/snippet}
</Dialog>

<!-- Search Catalog Dialog -->
<Dialog
  bind:open={searchOpen}
  title="Search Food Catalog"
  description="Search your product cards, pick servings, and add to {SLOTS.find((s) => s.id === activeSlot)?.label}."
  size="lg"
>
  <div class="space-y-3">
    <form
      onsubmit={(e) => {
        e.preventDefault()
        void runProductSearch()
      }}
      class="flex flex-wrap sm:flex-nowrap gap-2"
    >
      <input
        type="text"
        bind:value={searchQuery}
        oninput={() => void runProductSearch()}
        placeholder="Search by product, brand, or food..."
        class="h-9 min-w-0 flex-1 rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
      />
      <Button type="submit" size="sm" variant="secondary" disabled={searchLoading}>Search</Button>
    </form>

    {#if searchLoading && searchResults.length === 0}
      <p class="text-xs text-muted flex items-center gap-1.5"><Loader2 class="h-3.5 w-3.5 animate-spin" /> Searching...</p>
    {:else if searchResults.length === 0}
      <p class="text-xs text-muted">No matching products found. Try the Catalog page to research a new product with AI.</p>
    {:else}
      <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-[60vh] overflow-y-auto pr-1">
        {#each searchResults as prod (prod.id)}
          <div class="flex flex-col gap-2.5 rounded-lg border border-border bg-surface-raised p-2.5">
            <div class="flex items-start gap-2.5">
              {@render productThumb(prod, 'h-12 w-12')}
              <div class="min-w-0 flex-1">
                <p class="truncate text-xs font-semibold text-fg">
                  {prod.brand ? `${prod.brand} · ` : ''}{prod.name}
                </p>
                <p class="text-[11px] text-muted tabular-nums">
                  {prod.servingSizeText} · {Math.round(prod.calories)} kcal ·
                  <span class="text-macro-protein font-medium">{fmt1(prod.proteinG)}g P</span> · {fmt1(prod.carbsG)}g C · {fmt1(prod.fatG)}g F
                </p>
              </div>
            </div>
            {@render servingPicker(prod)}
            <Button
              size="sm"
              variant="primary"
              class="w-full"
              disabled={loggingProductId === prod.id}
              onclick={() => logProduct(prod, 'db_search')}
            >
              {#if loggingProductId === prod.id}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Plus class="h-3.5 w-3.5" />{/if}
              Log {productTotals(prod, servingsFor(prod.id)).calories} kcal
            </Button>
          </div>
        {/each}
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={() => (searchOpen = false)}>Close</Button>
  {/snippet}
</Dialog>

<!-- Manual Entry Dialog -->
<Dialog
  bind:open={manualOpen}
  title="Add Food Entry"
  description="Log custom nutrition details for {SLOTS.find((s) => s.id === activeSlot)?.label}."
  size="md"
>
  <form id="manual-log-form" onsubmit={handleManualSubmit} class="space-y-3 text-xs">
    <div>
      <label for="m-title" class="block text-[11px] text-muted mb-1">Food Name</label>
      <input
        id="m-title"
        required
        type="text"
        bind:value={manualForm.title}
        placeholder="e.g. Homemade chili"
        class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg"
      />
    </div>

    <div class="space-y-1">
      <span class="block text-[11px] text-muted">Nutrition values are…</span>
      <div class="grid grid-cols-2 gap-1 rounded-lg border border-border bg-surface-raised p-1" role="radiogroup" aria-label="Macro input mode">
        <button
          type="button"
          role="radio"
          aria-checked={manualMode === 'per_serving'}
          class={`h-9 rounded-md px-2 text-xs font-semibold transition-colors ${
            manualMode === 'per_serving' ? 'bg-primary text-primary-fg shadow-xs' : 'text-muted hover:text-fg'
          }`}
          onclick={() => (manualMode = 'per_serving')}
        >
          Per Serving (auto-multiplies)
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={manualMode === 'total'}
          class={`h-9 rounded-md px-2 text-xs font-semibold transition-colors ${
            manualMode === 'total' ? 'bg-primary text-primary-fg shadow-xs' : 'text-muted hover:text-fg'
          }`}
          onclick={() => (manualMode = 'total')}
        >
          Already Total
        </button>
      </div>
    </div>

    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
      <label class="space-y-1">
        <span class="text-[11px] text-muted">Servings</span>
        <input type="number" step="any" min="0.1" required bind:value={manualForm.servings} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg" />
      </label>
      <label class="space-y-1">
        <span class="text-[11px] text-muted">Grams{unitSuffix}</span>
        <input type="number" step="1" min="0" bind:value={manualForm.grams} placeholder="optional" class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg" />
      </label>
      <label class="space-y-1 col-span-2">
        <span class="text-[11px] text-muted font-semibold">Calories{unitSuffix}</span>
        <input type="number" step="1" min="0" bind:value={manualForm.calories} placeholder="0" class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg" />
      </label>
      <label class="space-y-1">
        <span class="text-[11px] text-muted">Protein{unitSuffix}</span>
        <input type="number" step="any" min="0" bind:value={manualForm.proteinG} placeholder="0" class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg" />
      </label>
      <label class="space-y-1">
        <span class="text-[11px] text-muted">Carbs{unitSuffix}</span>
        <input type="number" step="any" min="0" bind:value={manualForm.carbsG} placeholder="0" class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg" />
      </label>
      <label class="space-y-1">
        <span class="text-[11px] text-muted">Fat{unitSuffix}</span>
        <input type="number" step="any" min="0" bind:value={manualForm.fatG} placeholder="0" class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg" />
      </label>
      <label class="space-y-1">
        <span class="text-[11px] text-muted">Fiber{unitSuffix}</span>
        <input type="number" step="any" min="0" bind:value={manualForm.fiberG} placeholder="0" class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg" />
      </label>
      <label class="space-y-1">
        <span class="text-[11px] text-muted">Added sugar{unitSuffix}</span>
        <input type="number" step="any" min="0" bind:value={manualForm.addedSugarG} placeholder="0" class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg" />
      </label>
      <label class="space-y-1">
        <span class="text-[11px] text-muted">Sodium mg{unitSuffix}</span>
        <input type="number" step="1" min="0" bind:value={manualForm.sodiumMg} placeholder="0" class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg" />
      </label>
    </div>

    <div class="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5 tabular-nums" aria-live="polite">
      <p class="text-[10px] uppercase font-semibold text-muted mb-0.5">Will be logged as</p>
      <p class="text-sm font-semibold text-fg">{formatTotalBanner(manualPerServingKcal, manualServings, manualTotals)}</p>
    </div>
  </form>

  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={() => (manualOpen = false)}>Cancel</Button>
    <Button type="submit" form="manual-log-form" size="sm" variant="primary" disabled={savingManual}>
      {#if savingManual}<Loader2 class="h-3.5 w-3.5 animate-spin" />{/if}
      Save {manualTotals.calories} kcal
    </Button>
  {/snippet}
</Dialog>

<PlatePhotoModal
  open={photoModalOpen}
  logDate={selectedDate}
  defaultSlot={activeSlot}
  onclose={() => (photoModalOpen = false)}
  onlogged={() => loadDay(true)}
/>

<SaveMealToCookbookModal
  bind:open={saveToCookbookOpen}
  log={saveToCookbookLog}
  isPediatric={appState.isKidProfile}
  onclose={() => (saveToCookbookOpen = false)}
  onSaved={handleRecipeSaved}
  onPromoteRequested={handlePromoteRequested}
/>

<PromoteToGlobalModal
  open={promoteOpen}
  recipeId={promoteRecipeId}
  recipeTitle={promoteRecipeTitle}
  onclose={() => {
    promoteOpen = false
    promoteRecipeId = null
  }}
  onpromoted={() => {
    void loadDay(true)
  }}
/>
