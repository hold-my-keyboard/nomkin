<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import type { ScaleReferenceKind } from '@meal-plan/domain'
  import { Badge, Button, Dialog, VoiceInput } from '@meal-plan/ui'
  import {
    AlertCircle,
    ArrowLeft,
    Barcode,
    Camera,
    Check,
    Clock,
    CloudOff,
    Loader2,
    PencilLine,
    Plus,
    Search,
    Sparkles,
    Upload,
    X,
  } from '@lucide/svelte'
  import { api, type ProductDTO } from '$lib/client/api'
  import {
    SERVING_PRESETS,
    computePerServingFromTotals,
    computeTotalsFromPerServing,
    formatServings,
    formatTotalBanner,
    normalizeServings,
    parseNum,
    resolveEntryTotals,
    type MacroInputMode,
  } from '$lib/client/log-math'
  import {
    analyzePlatePhotoBreakdown,
    createMealOrProductLog,
    type VisionMealComponentDTO,
  } from '$lib/client/meal-breakdown-api'
  import {
    QUICK_TIME_PRESETS,
    buildLoggedAtIso,
    extractTimeHHMM,
    formatClockReadable,
    legacyMealSlotForTime,
    resolveInitialModalTime,
    toLocalIsoDate,
  } from '$lib/client/time-slots'
  import ProductThumb from '$lib/components/ProductThumb.svelte'

  export type AddFoodMode = 'describe' | 'search' | 'photo' | 'barcode' | 'manual'

  interface DinnerwareOption {
    id: string
    name: string
    kind: string
    diameterCm: number
  }

  interface EditableDetectedItem extends VisionMealComponentDTO {
    selected: boolean
    baseGrams: number
    currentGrams: number
  }

  interface Props {
    open?: boolean
    logDate: string
    initialTime?: string | null
    initialMode?: AddFoodMode
    memberId?: string | null
    householdId?: string | null
    sttReady?: boolean
    chatReady?: boolean
    online?: boolean
    dinnerwareProfiles?: DinnerwareOption[]
    onclose: () => void
    onsaved: (info?: { count: number; message?: string }) => void
    onofflinequeue?: (input: {
      logDate: string
      loggedAt: string
      mealSlot: 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink'
      text: string
      captureMethod: 'voice' | 'manual'
    }) => void
    ontoast?: (msg: string, tone?: 'info' | 'success' | 'warning' | 'danger') => void
  }

  let {
    open = $bindable(false),
    logDate,
    initialTime = null,
    initialMode = 'describe',
    memberId = null,
    householdId = null,
    sttReady = false,
    chatReady = true,
    online = true,
    dinnerwareProfiles = [],
    onclose,
    onsaved,
    onofflinequeue,
    ontoast,
  }: Props = $props()

  let mode = $state<AddFoodMode>('describe')
  let timeHHMM = $state('12:30')
  let errorMsg = $state<string | null>(null)
  let saving = $state(false)
  let addedInSession = $state(0)

  // --- Mode 1: Describe / Voice ---
  let describeText = $state('')

  // --- Mode 2: Catalog Search ---
  let searchQuery = $state('')
  let searchLoading = $state(false)
  let searchResults = $state<ProductDTO[]>([])
  let searchServings = $state<Record<string, number>>({})
  let addingProductId = $state<string | null>(null)
  let searchDebounce: ReturnType<typeof setTimeout> | null = null

  // --- Mode 3: Plate Photo ---
  let photoDataUrl = $state<string | null>(null)
  let photoBase64 = $state<string | null>(null)
  let photoMime = $state('image/jpeg')
  let photoNotes = $state('')
  let selectedDinnerwareId = $state('default-dinner')
  let selectedScale = $state<ScaleReferenceKind>('standard_fork')
  let calibrationMode = $state<'dinnerware' | 'scale'>('dinnerware')
  let analyzingPhoto = $state(false)
  let photoSummary = $state<string | null>(null)
  let photoMealTitle = $state('')
  let photoGrouping = $state<'meal' | 'separate'>('meal')
  let photoItems = $state<EditableDetectedItem[]>([])

  // --- Mode 4: Barcode / UPC ---
  let barcodeInput = $state('')
  let barcodeLoading = $state(false)
  let barcodeProduct = $state<ProductDTO | null>(null)
  let barcodeServings = $state(1)
  let barcodeScanning = $state(false)
  let videoEl = $state<HTMLVideoElement | null>(null)
  let activeStream: MediaStream | null = null
  let scanFrameId: number | null = null

  // --- Mode 5: Manual Entry ---
  let manualMode = $state<MacroInputMode>('per_serving')
  let manualTitle = $state('')
  let manualServingsInput = $state<number | null>(1)
  let manualGrams = $state<number | null>(null)
  let manualCalories = $state<number | null>(null)
  let manualProteinG = $state<number | null>(null)
  let manualCarbsG = $state<number | null>(null)
  let manualFatG = $state<number | null>(null)
  let manualFiberG = $state<number | null>(null)

  const effectiveDinnerware = $derived(
    dinnerwareProfiles.length > 0
      ? dinnerwareProfiles
      : [
          { id: 'default-dinner', name: 'Standard Dinner Plate (10.5 in)', kind: 'dinner_plate', diameterCm: 26.7 },
          { id: 'default-bowl', name: 'Everyday Bowl (6 in)', kind: 'bowl', diameterCm: 15.2 },
        ],
  )

  const manualServings = $derived(normalizeServings(parseNum(manualServingsInput)))
  const manualTotals = $derived(
    resolveEntryTotals(
      {
        calories: parseNum(manualCalories),
        proteinG: parseNum(manualProteinG),
        carbsG: parseNum(manualCarbsG),
        fatG: parseNum(manualFatG),
        fiberG: parseNum(manualFiberG),
        grams: parseNum(manualGrams),
      },
      manualServings,
      manualMode,
    ),
  )
  const manualPerServingKcal = $derived(
    manualMode === 'per_serving'
      ? (parseNum(manualCalories) ?? 0)
      : computePerServingFromTotals(manualTotals, manualServings).calories,
  )

  const friendlyDateLabel = $derived.by(() => {
    const today = toLocalIsoDate()
    if (logDate === today) return 'Today'
    const [y, m, d] = logDate.split('-').map(Number)
    const dt = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1)
    return dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
  })

  const isToday = $derived(logDate === toLocalIsoDate())
  const nowHHMM = $derived(extractTimeHHMM(new Date()))

  const primaryActionLabel = $derived.by(() => {
    if (saving) return 'Saving…'
    if (mode === 'search') return addedInSession > 0 ? `Done (${addedInSession})` : 'Done'
    if (mode === 'photo' && photoItems.length === 0) return analyzingPhoto ? 'Scanning…' : 'Scan Photo'
    if (mode === 'barcode' && !barcodeProduct) return barcodeLoading ? 'Looking up…' : 'Look Up'
    if (!online && mode === 'describe') return 'Queue Offline'
    return 'Save'
  })

  const primaryDisabled = $derived.by(() => {
    if (saving || analyzingPhoto || barcodeLoading) return true
    if (mode === 'describe') return !describeText.trim()
    if (mode === 'search') return false
    if (mode === 'photo') {
      if (photoItems.length === 0) return !photoBase64 || !chatReady
      return !photoItems.some((i) => i.selected)
    }
    if (mode === 'barcode') {
      if (!barcodeProduct) return !barcodeInput.trim()
      return false
    }
    if (mode === 'manual') return !manualTitle.trim()
    return false
  })

  function stopBarcodeCamera() {
    if (scanFrameId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(scanFrameId)
      scanFrameId = null
    }
    if (activeStream) {
      for (const t of activeStream.getTracks()) t.stop()
      activeStream = null
    }
    barcodeScanning = false
  }

  onDestroy(() => {
    stopBarcodeCamera()
    if (searchDebounce) {
      clearTimeout(searchDebounce)
      searchDebounce = null
    }
  })

  function resetAll() {
    stopBarcodeCamera()
    if (searchDebounce) clearTimeout(searchDebounce)
    errorMsg = null
    saving = false
    addedInSession = 0
    describeText = ''
    searchQuery = ''
    searchResults = []
    searchServings = {}
    addingProductId = null
    photoDataUrl = null
    photoBase64 = null
    photoNotes = ''
    analyzingPhoto = false
    photoSummary = null
    photoMealTitle = ''
    photoGrouping = 'meal'
    photoItems = []
    barcodeInput = ''
    barcodeLoading = false
    barcodeProduct = null
    barcodeServings = 1
    manualMode = 'per_serving'
    manualTitle = ''
    manualServingsInput = 1
    manualGrams = null
    manualCalories = null
    manualProteinG = null
    manualCarbsG = null
    manualFatG = null
    manualFiberG = null
  }

  $effect(() => {
    if (open) {
      untrack(() => {
        resetAll()
        mode = initialMode
        timeHHMM = resolveInitialModalTime(initialTime, logDate, new Date())
        if (effectiveDinnerware.length > 0) {
          selectedDinnerwareId = effectiveDinnerware[0]!.id
        }
        if (initialMode === 'search') {
          void runCatalogSearch('')
        }
      })
    } else {
      untrack(() => stopBarcodeCamera())
    }
  })

  function closeModal() {
    stopBarcodeCamera()
    open = false
    onclose()
  }

  function switchMode(next: AddFoodMode) {
    if (mode === 'barcode' && next !== 'barcode') stopBarcodeCamera()
    mode = next
    errorMsg = null
    if (next === 'search' && searchResults.length === 0 && !searchLoading) {
      void runCatalogSearch(searchQuery)
    }
  }

  function currentLoggedAt(): { loggedAt: string; mealSlot: 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'drink' } {
    return {
      loggedAt: buildLoggedAtIso(logDate, timeHHMM),
      mealSlot: legacyMealSlotForTime(timeHHMM),
    }
  }

  // --- Submit Handlers ---
  async function saveDescribe(overrideText?: string) {
    const raw = (overrideText ?? describeText).trim()
    if (!raw || saving) return
    const { loggedAt, mealSlot } = currentLoggedAt()

    if (!online && onofflinequeue) {
      onofflinequeue({
        logDate,
        loggedAt,
        mealSlot,
        text: raw,
        captureMethod: sttReady ? 'voice' : 'manual',
      })
      ontoast?.('Saved to offline queue — will sync automatically.', 'info')
      onsaved({ count: 1, message: 'Queued offline' })
      closeModal()
      return
    }

    saving = true
    errorMsg = null
    try {
      await createMealOrProductLog({
        memberId: memberId ?? undefined,
        logDate,
        loggedAt,
        mealSlot,
        title: raw,
        rawInputText: raw,
        captureMethod: sttReady ? 'voice' : 'manual',
        enqueueSolidify: true,
        servings: 1,
      })
      ontoast?.('Saved — Nomkin AI is researching nutrition details', 'success')
      onsaved({ count: 1 })
      closeModal()
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to save food entry'
    } finally {
      saving = false
    }
  }

  async function runCatalogSearch(q: string) {
    searchLoading = true
    errorMsg = null
    try {
      const res = await api.searchProducts({ q: q.trim(), limit: 24 })
      searchResults = res.products
      const nextServings: Record<string, number> = { ...searchServings }
      for (const p of res.products) {
        if (!nextServings[p.id]) nextServings[p.id] = 1
      }
      searchServings = nextServings
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Product search failed'
    } finally {
      searchLoading = false
    }
  }

  function handleSearchInput(val: string) {
    searchQuery = val
    if (searchDebounce) clearTimeout(searchDebounce)
    searchDebounce = setTimeout(() => {
      void runCatalogSearch(val)
    }, 240)
  }

  async function addSearchedProduct(prod: ProductDTO) {
    if (addingProductId) return
    addingProductId = prod.id
    errorMsg = null
    try {
      const servings = normalizeServings(searchServings[prod.id] ?? 1)
      const { loggedAt, mealSlot } = currentLoggedAt()
      const totals = computeTotalsFromPerServing(
        {
          calories: prod.calories,
          proteinG: prod.proteinG,
          carbsG: prod.carbsG,
          fatG: prod.fatG,
          fiberG: prod.fiberG,
          addedSugarG: prod.addedSugarG,
          sodiumMg: prod.sodiumMg,
          grams: prod.servingWeightGrams || null,
        },
        servings,
      )
      await createMealOrProductLog({
        memberId: memberId ?? undefined,
        logDate,
        loggedAt,
        mealSlot,
        productId: prod.id,
        entryKind: 'product',
        title: prod.brand ? `${prod.brand} ${prod.name}` : prod.name,
        captureMethod: 'db_search',
        servings,
        grams: totals.grams,
        calories: totals.calories,
        proteinG: totals.proteinG,
        carbsG: totals.carbsG,
        fatG: totals.fatG,
        fiberG: totals.fiberG,
        addedSugarG: totals.addedSugarG,
        sodiumMg: totals.sodiumMg,
      })
      addedInSession += 1
      ontoast?.(`Added ${prod.name} (${totals.calories} kcal)`, 'success')
      onsaved({ count: 1 })
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not add product'
    } finally {
      addingProductId = null
    }
  }

  function handlePhotoFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    if (!file) return
    errorMsg = null
    const reader = new FileReader()
    reader.onload = () => {
      photoMime = file.type || 'image/jpeg'
      const result = String(reader.result ?? '')
      photoDataUrl = result
      const comma = result.indexOf(',')
      photoBase64 = comma >= 0 ? result.slice(comma + 1) : result
      photoItems = []
      photoSummary = null
    }
    reader.readAsDataURL(file)
  }

  async function scanPhoto() {
    if (!photoBase64 || analyzingPhoto) return
    analyzingPhoto = true
    errorMsg = null
    try {
      const res = await analyzePlatePhotoBreakdown({
        imageBase64: photoBase64,
        mimeType: photoMime,
        householdId: householdId ?? null,
        dinnerwareId: calibrationMode === 'dinnerware' ? selectedDinnerwareId : null,
        scaleReference: calibrationMode === 'dinnerware' ? 'dinnerware' : selectedScale,
        notes: photoNotes.trim() || undefined,
      })
      if (!res.ok && res.components.length === 0) {
        throw new Error(res.error ?? 'Could not analyze plate photo')
      }
      photoSummary = res.calibrationSummary ?? 'Calibrated plate estimate'
      photoMealTitle = res.mealTitle
      photoGrouping = res.components.length > 1 ? res.recommendedGrouping : 'separate'
      photoItems = res.components.map((c) => ({
        ...c,
        selected: true,
        baseGrams: Math.max(1, c.grams || 100),
        currentGrams: Math.max(1, c.grams || 100),
      }))
      if (photoItems.length === 0) {
        errorMsg = 'No foods detected — try a clearer photo or add a quick note.'
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Photo scan failed'
    } finally {
      analyzingPhoto = false
    }
  }

  async function savePhotoItems() {
    const selected = photoItems.filter((i) => i.selected)
    if (!selected.length || saving) return
    saving = true
    errorMsg = null
    try {
      const { loggedAt, mealSlot } = currentLoggedAt()
      const logAsMeal = photoGrouping === 'meal' && selected.length > 1
      const scaleVal = (v: number, it: EditableDetectedItem) =>
        it.baseGrams > 0 ? Math.round(v * (it.currentGrams / it.baseGrams) * 10) / 10 : v

      if (logAsMeal) {
        const title = photoMealTitle.trim() || selected.map((s) => s.name).slice(0, 2).join(' & ')
        await createMealOrProductLog({
          memberId: memberId ?? undefined,
          logDate,
          loggedAt,
          mealSlot,
          entryKind: 'meal',
          title,
          rawInputText: photoNotes.trim() || `Plate photo: ${selected.map((s) => s.name).join(', ')}`,
          captureMethod: 'photo',
          servings: 1,
          items: selected.map((it) => {
            const factor = it.baseGrams > 0 ? it.currentGrams / it.baseGrams : 1
            return {
              productId: it.productId ?? null,
              name: it.name,
              canonicalKey: it.canonicalKey ?? null,
              rawText: it.rawText ?? `${Math.round(it.currentGrams)}g ${it.name}`,
              quantity: Math.max(0.01, Math.round(it.quantity * factor * 100) / 100),
              unit: it.unit || 'serving',
              servings: Math.max(0.01, Math.round(it.servings * factor * 100) / 100),
              grams: Math.round(it.currentGrams),
              calories: Math.round(it.calories * factor),
              proteinG: scaleVal(it.proteinG, it),
              carbsG: scaleVal(it.carbsG, it),
              fatG: scaleVal(it.fatG, it),
              fiberG: scaleVal(it.fiberG ?? 0, it),
              enrichmentStatus: it.productId ? 'verified' : 'estimated',
              matchConfidence: it.matchConfidence ?? (it.productId ? 'high' : 'medium'),
              isAmbiguous: Boolean(it.isAmbiguous),
            }
          }),
        })
      } else {
        const groupId = selected.length > 1 ? crypto.randomUUID() : null
        for (let idx = 0; idx < selected.length; idx++) {
          const it = selected[idx]!
          const factor = it.baseGrams > 0 ? it.currentGrams / it.baseGrams : 1
          await createMealOrProductLog({
            memberId: memberId ?? undefined,
            logDate,
            loggedAt,
            mealSlot,
            productId: it.productId ?? null,
            captureGroupId: groupId,
            captureGroupIndex: groupId ? idx : null,
            entryKind: it.productId ? 'product' : 'quick_manual',
            title: it.name,
            rawInputText: photoNotes.trim() || `Plate photo (${Math.round(it.currentGrams)}g)`,
            captureMethod: 'photo',
            servings: Math.max(0.01, Math.round(it.servings * factor * 100) / 100),
            grams: Math.round(it.currentGrams),
            calories: Math.round(it.calories * factor),
            proteinG: scaleVal(it.proteinG, it),
            carbsG: scaleVal(it.carbsG, it),
            fatG: scaleVal(it.fatG, it),
            fiberG: scaleVal(it.fiberG ?? 0, it),
          })
        }
      }
      ontoast?.(`Saved ${selected.length} photo item${selected.length === 1 ? '' : 's'}`, 'success')
      onsaved({ count: selected.length })
      closeModal()
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to save photo items'
    } finally {
      saving = false
    }
  }

  async function lookupBarcode(code?: string) {
    const clean = (code ?? barcodeInput).replace(/\D/g, '')
    if (!clean || barcodeLoading) return
    barcodeInput = clean
    barcodeLoading = true
    errorMsg = null
    barcodeProduct = null
    try {
      const res = await api.lookupBarcode(clean)
      if (!res.product) {
        errorMsg = `No product found for barcode ${clean}. Try Describe or Search instead.`
        return
      }
      barcodeProduct = res.product
      barcodeServings = 1
      stopBarcodeCamera()
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Barcode lookup failed'
    } finally {
      barcodeLoading = false
    }
  }

  async function startBarcodeCamera() {
    errorMsg = null
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      errorMsg = 'Camera not available in this browser — enter the barcode digits below.'
      return
    }
    try {
      activeStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      })
      if (!open || mode !== 'barcode') {
        stopBarcodeCamera()
        return
      }
      barcodeScanning = true
      await new Promise((r) => setTimeout(r, 60))
      if (videoEl) {
        videoEl.srcObject = activeStream
        await videoEl.play()
      }
      const Detector = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => { detect: (el: HTMLVideoElement) => Promise<Array<{ rawValue: string }>> } }).BarcodeDetector
      if (Detector && videoEl) {
        const detector = new Detector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'] })
        const tick = async () => {
          if (!barcodeScanning || !videoEl) return
          try {
            const hits = await detector.detect(videoEl)
            if (hits.length > 0 && hits[0]?.rawValue) {
              void lookupBarcode(hits[0].rawValue)
              return
            }
          } catch {
            // keep scanning
          }
          scanFrameId = requestAnimationFrame(() => void tick())
        }
        scanFrameId = requestAnimationFrame(() => void tick())
      }
    } catch (err) {
      stopBarcodeCamera()
      errorMsg = err instanceof Error ? err.message : 'Camera permission denied — type digits instead.'
    }
  }

  async function saveBarcodeProduct() {
    if (!barcodeProduct || saving) return
    saving = true
    errorMsg = null
    try {
      const servings = normalizeServings(barcodeServings)
      const { loggedAt, mealSlot } = currentLoggedAt()
      const totals = computeTotalsFromPerServing(
        {
          calories: barcodeProduct.calories,
          proteinG: barcodeProduct.proteinG,
          carbsG: barcodeProduct.carbsG,
          fatG: barcodeProduct.fatG,
          fiberG: barcodeProduct.fiberG,
          addedSugarG: barcodeProduct.addedSugarG,
          sodiumMg: barcodeProduct.sodiumMg,
          grams: barcodeProduct.servingWeightGrams || null,
        },
        servings,
      )
      await createMealOrProductLog({
        memberId: memberId ?? undefined,
        logDate,
        loggedAt,
        mealSlot,
        productId: barcodeProduct.id,
        entryKind: 'product',
        title: barcodeProduct.brand ? `${barcodeProduct.brand} ${barcodeProduct.name}` : barcodeProduct.name,
        captureMethod: 'barcode',
        servings,
        grams: totals.grams,
        calories: totals.calories,
        proteinG: totals.proteinG,
        carbsG: totals.carbsG,
        fatG: totals.fatG,
        fiberG: totals.fiberG,
        addedSugarG: totals.addedSugarG,
        sodiumMg: totals.sodiumMg,
      })
      ontoast?.(`Saved ${barcodeProduct.name} (${totals.calories} kcal)`, 'success')
      onsaved({ count: 1 })
      closeModal()
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to save barcode product'
    } finally {
      saving = false
    }
  }

  async function saveManual() {
    if (!manualTitle.trim() || saving) return
    saving = true
    errorMsg = null
    try {
      const { loggedAt, mealSlot } = currentLoggedAt()
      await createMealOrProductLog({
        memberId: memberId ?? undefined,
        logDate,
        loggedAt,
        mealSlot,
        entryKind: 'quick_manual',
        title: manualTitle.trim(),
        captureMethod: 'manual',
        servings: manualServings,
        grams: manualTotals.grams,
        calories: manualTotals.calories,
        proteinG: manualTotals.proteinG,
        carbsG: manualTotals.carbsG,
        fatG: manualTotals.fatG,
        fiberG: manualTotals.fiberG,
      })
      ontoast?.(`Saved ${manualTitle.trim()} (${manualTotals.calories} kcal)`, 'success')
      onsaved({ count: 1 })
      closeModal()
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to save manual entry'
    } finally {
      saving = false
    }
  }

  async function handlePrimaryAction() {
    if (mode === 'describe') return saveDescribe()
    if (mode === 'search') return closeModal()
    if (mode === 'photo') {
      return photoItems.length === 0 ? scanPhoto() : savePhotoItems()
    }
    if (mode === 'barcode') {
      return barcodeProduct ? saveBarcodeProduct() : lookupBarcode()
    }
    if (mode === 'manual') return saveManual()
  }

  const MODE_TABS: Array<{ id: AddFoodMode; label: string }> = [
    { id: 'describe', label: 'Describe' },
    { id: 'search', label: 'Search' },
    { id: 'photo', label: 'Photo' },
    { id: 'barcode', label: 'Barcode' },
    { id: 'manual', label: 'Manual' },
  ]
</script>

<Dialog
  bind:open
  title="Add Food"
  description={`${friendlyDateLabel} · ${formatClockReadable(timeHHMM)}`}
  size="lg"
  fullscreenMobile={true}
  hideHeader={true}
  padded={false}
  bodyClass="flex min-h-0 flex-1 flex-col overflow-hidden"
  onclose={() => {
    stopBarcodeCamera()
    onclose()
  }}
>
      <!-- Top Bar: Mobile-native Back/Cancel + Title + Save -->
      <header class="shrink-0 border-b border-border bg-surface-raised px-3.5 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-5 sm:py-3.5">
        <div class="flex items-center justify-between gap-2">
          <button
            type="button"
            onclick={closeModal}
            class="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-border bg-surface px-2.5 text-xs font-semibold text-fg hover:bg-hover active:scale-95 transition cursor-pointer"
          >
            <ArrowLeft class="h-4 w-4 sm:hidden" />
            <X class="hidden h-4 w-4 sm:block" />
            <span>{addedInSession > 0 ? 'Close' : 'Cancel'}</span>
          </button>

          <div class="min-w-0 flex-1 text-center">
            <h2 class="text-sm sm:text-base font-extrabold tracking-tight text-fg truncate">
              Add Food
            </h2>
            <p class="text-[11px] text-muted truncate">
              {friendlyDateLabel} · {formatClockReadable(timeHHMM)}
            </p>
          </div>

          <Button
            size="sm"
            variant="primary"
            disabled={primaryDisabled}
            onclick={() => void handlePrimaryAction()}
            class="min-h-10 px-3.5"
          >
            {#if saving || analyzingPhoto || barcodeLoading}
              <Loader2 class="h-3.5 w-3.5 animate-spin" />
            {:else if mode === 'search'}
              <Check class="h-3.5 w-3.5" />
            {/if}
            {primaryActionLabel}
          </Button>
        </div>

        <!-- "When" Time Picker Bar -->
        <div class="mt-3 flex items-center gap-2 overflow-x-auto pb-0.5">
          <label
            class="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-primary/45 bg-sidebar-accent px-2.5 py-1.5 text-xs font-bold text-sidebar-accent-fg cursor-pointer"
            title="Time eaten"
          >
            <Clock class="h-3.5 w-3.5 text-primary" />
            <input
              type="time"
              aria-label="Time eaten"
              bind:value={timeHHMM}
              class="bg-transparent font-mono text-xs font-bold text-sidebar-accent-fg focus:outline-none cursor-pointer"
            />
          </label>

          {#if isToday}
            <button
              type="button"
              onclick={() => (timeHHMM = extractTimeHHMM(new Date()))}
              class={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                timeHHMM === nowHHMM
                  ? 'border-primary bg-primary text-primary-fg'
                  : 'border-border bg-surface text-muted hover:text-fg hover:bg-hover'
              }`}
            >
              Now
            </button>
          {/if}

          {#each QUICK_TIME_PRESETS as preset (preset.time)}
            <button
              type="button"
              onclick={() => (timeHHMM = preset.time)}
              class={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                timeHHMM === preset.time
                  ? 'border-primary bg-primary text-primary-fg'
                  : 'border-border bg-surface text-muted hover:text-fg hover:bg-hover'
              }`}
            >
              {preset.label}
            </button>
          {/each}
        </div>

        <!-- 5 Capture Modes Segmented Strip -->
        <div class="mt-2.5 grid grid-cols-5 gap-1 rounded-xl border border-border bg-surface p-1">
          {#each MODE_TABS as tab (tab.id)}
            <button
              type="button"
              aria-pressed={mode === tab.id}
              onclick={() => switchMode(tab.id)}
              class={`flex flex-col sm:flex-row items-center justify-center gap-1 rounded-lg py-1.5 px-1 text-[11px] font-semibold transition cursor-pointer ${
                mode === tab.id
                  ? 'bg-primary text-primary-fg shadow-xs'
                  : 'text-muted hover:text-fg hover:bg-hover'
              }`}
            >
              {#if tab.id === 'describe'}
                <Sparkles class="h-3.5 w-3.5 shrink-0" />
              {:else if tab.id === 'search'}
                <Search class="h-3.5 w-3.5 shrink-0" />
              {:else if tab.id === 'photo'}
                <Camera class="h-3.5 w-3.5 shrink-0" />
              {:else if tab.id === 'barcode'}
                <Barcode class="h-3.5 w-3.5 shrink-0" />
              {:else}
                <PencilLine class="h-3.5 w-3.5 shrink-0" />
              {/if}
              <span class="truncate">{tab.label}</span>
            </button>
          {/each}
        </div>
      </header>

      <!-- Scrollable Body -->
      <div class="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
        {#if errorMsg}
          <div class="flex items-start gap-2 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2.5 text-xs text-danger">
            <AlertCircle class="h-4 w-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        {/if}

        {#if mode === 'describe'}
          <div class="space-y-3">
            <div class="flex items-center justify-between gap-2">
              <p class="text-xs font-semibold text-fg">What did you have?</p>
              {#if !online}
                <Badge tone="warning"><CloudOff class="h-3 w-3" /> Offline Queue</Badge>
              {/if}
            </div>

            <VoiceInput
              bind:value={describeText}
              {sttReady}
              disabledReason="Dictation requires an enabled STT provider in Settings › AI Providers"
              multiline={true}
              rows={4}
              placeholder={sttReady
                ? 'Speak or type naturally: "2 eggs, 2 slices of wheat bread, iced coffee with oat milk"'
                : 'Type naturally: "tuna sandwich with 2 eggs and 1 tbsp mayo + a can of Pepsi"'}
              onsubmit={(v) => void saveDescribe(v)}
            />

            <div class="rounded-xl border border-border bg-surface-raised p-3 text-xs text-muted space-y-1">
              <p class="font-semibold text-fg flex items-center gap-1.5">
                <Sparkles class="h-3.5 w-3.5 text-primary" /> Smart Meal Breakdown
              </p>
              <p class="leading-relaxed">
                Nomkin splits composed meals and drinks automatically, researches real nutrition labels, and respects any exact calories you mention (like "100 cal each").
              </p>
            </div>
          </div>
        {:else if mode === 'search'}
          <div class="space-y-3">
            <div class="relative">
              <Search class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
              <input
                type="search"
                value={searchQuery}
                oninput={(e) => handleSearchInput((e.currentTarget as HTMLInputElement).value)}
                placeholder="Search products, brands, whole foods..."
                class="h-11 w-full rounded-xl border border-input bg-surface-raised pl-9 pr-3 text-sm text-fg focus:border-primary focus:outline-none"
              />
            </div>

            {#if addedInSession > 0}
              <div class="flex items-center justify-between rounded-xl border border-success/35 bg-success/10 px-3 py-2 text-xs text-success">
                <span class="font-semibold">Added {addedInSession} item{addedInSession === 1 ? '' : 's'} at {formatClockReadable(timeHHMM)}</span>
                <button type="button" onclick={closeModal} class="font-bold underline cursor-pointer">Done</button>
              </div>
            {/if}

            {#if searchLoading}
              <div class="flex items-center justify-center gap-2 py-10 text-xs text-muted">
                <Loader2 class="h-4 w-4 animate-spin text-primary" /> Searching catalog…
              </div>
            {:else if searchResults.length === 0}
              <div class="rounded-xl border border-dashed border-border py-10 px-4 text-center space-y-1">
                <p class="text-xs font-semibold text-fg">No matching products yet</p>
                <p class="text-[11px] text-muted">Switch to <strong>Describe</strong> and let Nomkin AI research it for you.</p>
              </div>
            {:else}
              <div class="space-y-2">
                {#each searchResults as prod (prod.id)}
                  {@const qty = searchServings[prod.id] ?? 1}
                  <div class="flex items-center justify-between gap-2.5 rounded-xl border border-border bg-surface-raised p-2.5">
                    <ProductThumb src={prod.imageUrl} alt={prod.name} size="sm" class="h-10 w-10 shrink-0 rounded-lg" />
                    <div class="min-w-0 flex-1">
                      <p class="text-xs font-semibold text-fg truncate">
                        {prod.brand ? `${prod.brand} ` : ''}{prod.name}
                      </p>
                      <p class="text-[11px] text-muted truncate tabular-nums">
                        {prod.servingSizeText} · <strong class="text-fg">{Math.round(prod.calories * qty)} kcal</strong> · {Math.round(prod.proteinG * qty * 10) / 10}g P
                      </p>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                      <input
                        type="number"
                        step="any"
                        min="0.01"
                        aria-label="Servings"
                        value={qty}
                        oninput={(e) => {
                          const v = parseNum((e.currentTarget as HTMLInputElement).value)
                          if (v && v > 0) searchServings = { ...searchServings, [prod.id]: v }
                        }}
                        class="h-8 w-14 rounded-lg border border-input bg-surface px-1.5 text-center text-xs font-semibold tabular-nums text-fg focus:border-primary focus:outline-none"
                      />
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={addingProductId === prod.id}
                        onclick={() => void addSearchedProduct(prod)}
                      >
                        {#if addingProductId === prod.id}
                          <Loader2 class="h-3.5 w-3.5 animate-spin" />
                        {:else}
                          <Plus class="h-3.5 w-3.5" />
                        {/if}
                        Add
                      </Button>
                    </div>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {:else if mode === 'photo'}
          <div class="space-y-3.5">
            <label class="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-border bg-surface-raised p-5 text-center hover:border-primary/60 transition">
              <input type="file" accept="image/*" capture="environment" class="hidden" onchange={handlePhotoFile} />
              {#if photoDataUrl}
                <img src={photoDataUrl} alt="Meal preview" class="max-h-48 rounded-xl object-contain" />
                <span class="text-[11px] font-medium text-primary">Tap to replace photo</span>
              {:else}
                <span class="flex h-11 w-11 items-center justify-center rounded-2xl bg-sidebar-accent text-primary">
                  <Upload class="h-5 w-5" />
                </span>
                <p class="text-xs font-semibold text-fg">Snap a plate photo or choose from gallery</p>
                <p class="text-[11px] text-muted">Nomkin estimates portions & breaks down each item</p>
              {/if}
            </label>

            <div class="grid grid-cols-2 gap-2">
              <button
                type="button"
                onclick={() => (calibrationMode = 'dinnerware')}
                class={`rounded-xl border px-3 py-2 text-xs font-semibold transition cursor-pointer ${
                  calibrationMode === 'dinnerware'
                    ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg'
                    : 'border-border bg-surface-raised text-muted'
                }`}
              >
                Plate / Bowl Size
              </button>
              <button
                type="button"
                onclick={() => (calibrationMode = 'scale')}
                class={`rounded-xl border px-3 py-2 text-xs font-semibold transition cursor-pointer ${
                  calibrationMode === 'scale'
                    ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg'
                    : 'border-border bg-surface-raised text-muted'
                }`}
              >
                Fork / Reference
              </button>
            </div>

            {#if calibrationMode === 'dinnerware'}
              <select
                bind:value={selectedDinnerwareId}
                class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-xs font-medium text-fg focus:border-primary focus:outline-none"
              >
                {#each effectiveDinnerware as dw (dw.id)}
                  <option value={dw.id}>{dw.name}</option>
                {/each}
              </select>
            {:else}
              <select
                bind:value={selectedScale}
                class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-xs font-medium text-fg focus:border-primary focus:outline-none"
              >
                <option value="standard_fork">Standard Fork (19 cm)</option>
                <option value="credit_card">Credit Card (8.5 cm)</option>
                <option value="us_quarter">US Quarter</option>
                <option value="none">No reference object</option>
              </select>
            {/if}

            <input
              type="text"
              bind:value={photoNotes}
              placeholder="Optional note (e.g. half the fries, sugar-free dressing)"
              class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-xs text-fg focus:border-primary focus:outline-none"
            />

            {#if photoBase64 && photoItems.length === 0}
              <Button variant="primary" class="w-full" disabled={analyzingPhoto || !chatReady} onclick={() => void scanPhoto()}>
                {#if analyzingPhoto}
                  <Loader2 class="h-4 w-4 animate-spin" /> Analyzing plate…
                {:else}
                  <Sparkles class="h-4 w-4" /> Scan Plate Photo
                {/if}
              </Button>
            {/if}

            {#if photoItems.length > 0}
              <div class="space-y-2 rounded-2xl border border-primary/35 bg-sidebar-accent/25 p-3">
                <div class="flex items-center justify-between gap-2">
                  <p class="text-xs font-bold text-fg">{photoSummary ?? 'Detected Items'}</p>
                  <Badge tone="primary">{photoItems.filter((i) => i.selected).length} selected</Badge>
                </div>
                {#each photoItems as it, i (i)}
                  {@const factor = it.baseGrams > 0 ? it.currentGrams / it.baseGrams : 1}
                  <div class="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface px-2.5 py-2">
                    <label class="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                      <input type="checkbox" bind:checked={it.selected} class="h-4 w-4 accent-primary" />
                      <span class="min-w-0">
                        <span class="block text-xs font-semibold text-fg truncate">{it.name}</span>
                        <span class="block text-[10px] text-muted tabular-nums">
                          {Math.round(it.calories * factor)} kcal · {Math.round(it.proteinG * factor * 10) / 10}g P
                        </span>
                      </span>
                    </label>
                    <div class="flex items-center gap-1 shrink-0">
                      <input
                        type="number"
                        step="any"
                        min="1"
                        bind:value={it.currentGrams}
                        class="h-8 w-16 rounded-lg border border-input bg-surface-raised px-1.5 text-right text-xs font-semibold tabular-nums text-fg"
                      />
                      <span class="text-[11px] text-muted">g</span>
                    </div>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {:else if mode === 'barcode'}
          <div class="space-y-3.5">
            <div class="flex items-center gap-2">
              <input
                type="text"
                inputmode="numeric"
                bind:value={barcodeInput}
                onkeydown={(e) => {
                  if (e.key === 'Enter') void lookupBarcode()
                }}
                placeholder="Enter UPC / EAN barcode digits..."
                class="h-11 flex-1 rounded-xl border border-input bg-surface-raised px-3 text-sm font-mono text-fg focus:border-primary focus:outline-none"
              />
              <Button variant="primary" class="h-11" disabled={barcodeLoading || !barcodeInput.trim()} onclick={() => void lookupBarcode()}>
                {#if barcodeLoading}
                  <Loader2 class="h-4 w-4 animate-spin" />
                {:else}
                  Look Up
                {/if}
              </Button>
            </div>

            {#if barcodeScanning}
              <div class="relative overflow-hidden rounded-2xl border border-primary/50 bg-black">
                <video bind:this={videoEl} playsinline muted class="h-56 w-full object-cover"></video>
                <button
                  type="button"
                  onclick={stopBarcodeCamera}
                  class="absolute right-2.5 top-2.5 rounded-lg bg-black/75 px-2.5 py-1 text-xs font-semibold text-white cursor-pointer"
                >
                  Stop Camera
                </button>
              </div>
            {:else}
              <Button variant="secondary" class="w-full" onclick={() => void startBarcodeCamera()}>
                <Camera class="h-4 w-4 text-primary" /> Scan Barcode with Camera
              </Button>
            {/if}

            {#if barcodeProduct}
              {@const preview = computeTotalsFromPerServing(
                {
                  calories: barcodeProduct.calories,
                  proteinG: barcodeProduct.proteinG,
                  carbsG: barcodeProduct.carbsG,
                  fatG: barcodeProduct.fatG,
                  fiberG: barcodeProduct.fiberG,
                  grams: barcodeProduct.servingWeightGrams || null,
                },
                normalizeServings(barcodeServings),
              )}
              <div class="rounded-2xl border border-primary/40 bg-sidebar-accent/35 p-3.5 space-y-3">
                <div class="flex items-center gap-3">
                  <ProductThumb src={barcodeProduct.imageUrl} alt={barcodeProduct.name} size="md" class="h-14 w-14 rounded-xl shrink-0" />
                  <div class="min-w-0 flex-1">
                    <p class="text-sm font-bold text-fg">
                      {barcodeProduct.brand ? `${barcodeProduct.brand} ` : ''}{barcodeProduct.name}
                    </p>
                    <p class="text-xs text-muted">{barcodeProduct.servingSizeText}</p>
                    <p class="mt-1 text-xs font-bold text-primary tabular-nums">
                      {preview.calories} kcal · {preview.proteinG}g P · {preview.carbsG}g C · {preview.fatG}g F
                    </p>
                  </div>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-xs font-semibold text-fg">Servings:</span>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    bind:value={barcodeServings}
                    class="h-9 w-20 rounded-xl border border-input bg-surface px-2 text-center text-sm font-bold tabular-nums text-fg"
                  />
                  {#each SERVING_PRESETS as p (p)}
                    <button
                      type="button"
                      onclick={() => (barcodeServings = p)}
                      class={`rounded-full border px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                        Math.abs(barcodeServings - p) < 0.01
                          ? 'border-primary bg-primary text-primary-fg'
                          : 'border-border bg-surface text-muted hover:text-fg'
                      }`}
                    >
                      {p}×
                    </button>
                  {/each}
                </div>
              </div>
            {/if}
          </div>
        {:else if mode === 'manual'}
          <div class="space-y-3.5">
            <div>
              <label for="add-manual-title" class="block text-xs font-semibold text-fg mb-1">Food or Meal Name</label>
              <input
                id="add-manual-title"
                type="text"
                bind:value={manualTitle}
                placeholder="e.g. Grilled Chicken Salad, Protein Shake"
                class="h-11 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
              />
            </div>

            <!-- Per Serving vs Total + Servings -->
            <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised p-2.5">
              <div class="inline-flex rounded-lg border border-border bg-surface p-0.5 text-xs">
                <button
                  type="button"
                  onclick={() => (manualMode = 'per_serving')}
                  class={`rounded-md px-2.5 py-1 font-semibold cursor-pointer ${
                    manualMode === 'per_serving' ? 'bg-primary text-primary-fg' : 'text-muted'
                  }`}
                >
                  Per Serving
                </button>
                <button
                  type="button"
                  onclick={() => (manualMode = 'total')}
                  class={`rounded-md px-2.5 py-1 font-semibold cursor-pointer ${
                    manualMode === 'total' ? 'bg-primary text-primary-fg' : 'text-muted'
                  }`}
                >
                  Total Eaten
                </button>
              </div>

              <div class="flex items-center gap-1.5">
                <span class="text-xs font-semibold text-muted">Servings</span>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  bind:value={manualServingsInput}
                  class="h-8 w-16 rounded-lg border border-input bg-surface px-1.5 text-center text-xs font-bold tabular-nums text-fg"
                />
              </div>
            </div>

            <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <div>
                <label for="m-kcal" class="block text-[11px] font-semibold text-muted mb-1">Calories</label>
                <input id="m-kcal" type="number" step="any" min="0" bind:value={manualCalories} placeholder="0" class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-semibold tabular-nums text-fg focus:border-primary focus:outline-none" />
              </div>
              <div>
                <label for="m-pro" class="block text-[11px] font-semibold text-macro-protein mb-1">Protein (g)</label>
                <input id="m-pro" type="number" step="any" min="0" bind:value={manualProteinG} placeholder="0" class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-semibold tabular-nums text-fg focus:border-primary focus:outline-none" />
              </div>
              <div>
                <label for="m-carb" class="block text-[11px] font-semibold text-macro-carbs mb-1">Carbs (g)</label>
                <input id="m-carb" type="number" step="any" min="0" bind:value={manualCarbsG} placeholder="0" class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-semibold tabular-nums text-fg focus:border-primary focus:outline-none" />
              </div>
              <div>
                <label for="m-fat" class="block text-[11px] font-semibold text-macro-fat mb-1">Fat (g)</label>
                <input id="m-fat" type="number" step="any" min="0" bind:value={manualFatG} placeholder="0" class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-semibold tabular-nums text-fg focus:border-primary focus:outline-none" />
              </div>
              <div>
                <label for="m-fib" class="block text-[11px] font-semibold text-macro-fiber mb-1">Fiber (g)</label>
                <input id="m-fib" type="number" step="any" min="0" bind:value={manualFiberG} placeholder="0" class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-semibold tabular-nums text-fg focus:border-primary focus:outline-none" />
              </div>
              <div>
                <label for="m-g" class="block text-[11px] font-semibold text-muted mb-1">Weight (g)</label>
                <input id="m-g" type="number" step="any" min="0" bind:value={manualGrams} placeholder="optional" class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm tabular-nums text-fg focus:border-primary focus:outline-none" />
              </div>
            </div>

            <div class="rounded-xl border border-primary/35 bg-sidebar-accent/45 px-3.5 py-2.5 text-xs font-semibold text-sidebar-accent-fg tabular-nums">
              {formatTotalBanner(manualPerServingKcal, manualServings, manualTotals)}
              {#if manualServings !== 1}
                <span class="font-normal opacity-80">({formatServings(manualServings)})</span>
              {/if}
            </div>
          </div>
        {/if}
      </div>

      <!-- Sticky Bottom Bar (Thumb-friendly Save on mobile, crisp footer on desktop) -->
      <footer class="shrink-0 flex items-center justify-between gap-2.5 border-t border-border bg-surface-raised px-4 pt-3 pb-[max(0.85rem,env(safe-area-inset-bottom))] sm:px-5 sm:py-3">
        <Button variant="secondary" onclick={closeModal} class="h-11 sm:h-9 px-4">
          {addedInSession > 0 ? 'Close' : 'Cancel'}
        </Button>
        <Button
          variant="primary"
          disabled={primaryDisabled}
          onclick={() => void handlePrimaryAction()}
          class="h-11 sm:h-9 flex-1 sm:flex-initial sm:min-w-36"
        >
          {#if saving || analyzingPhoto || barcodeLoading}
            <Loader2 class="h-4 w-4 animate-spin" />
          {:else if mode === 'describe'}
            <Sparkles class="h-4 w-4" />
          {:else if mode === 'search'}
            <Check class="h-4 w-4" />
          {/if}
          {primaryActionLabel}
        </Button>
      </footer>
</Dialog>
