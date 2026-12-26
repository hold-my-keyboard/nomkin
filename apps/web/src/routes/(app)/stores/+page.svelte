<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { page } from '$app/state'
  import { formatCents } from '@meal-plan/domain'
  import { sanitizeHref } from '$lib/client/markdown'
  import { buildStoreSearchDeepLink, getSeasonalProduceForMonth, isWithinShoppingBoundary } from '@meal-plan/stores'
  import { Badge, Button, Card, Dialog, Select, Switch, Tabs, type SelectOption, type TabItem } from '@meal-plan/ui'
  import {
    CheckCircle2,
    CircleDot,
    Compass,
    Copy,
    Crosshair,
    ExternalLink,
    Globe,
    Hand,
    Lasso,
    Loader2,
    MapPin,
    Pentagon,
    Plus,
    Puzzle,
    RotateCcw,
    Save,
    Search,
    ShoppingCart,
    Sparkles,
    Sprout,
    Store,
    Tag,
    Trash2,
    Wand2,
    X,
  } from '@lucide/svelte'
  import {
    api,
    type HouseholdDTO,
    type LocalStoreDTO,
    type ShoppingBoundaryDTO,
    type ShoppingListDTO,
    type ShoppingListItemDTO,
    type StoreDealDTO,
    type StoreSuggestionDTO,
  } from '$lib/client/api'
  import { appState, startOfWeekIso, todayIso } from '$lib/client/state.svelte'
  import { clearDraft, loadDraft, saveDraft } from '$lib/client/draft-storage'
  import { buildGoogleMapsUrl, normalizeSafeHttpUrl } from '$lib/client/store-links'
  import StoreDiscoveryModal from '$lib/components/StoreDiscoveryModal.svelte'
  import StoreGeoMap, { type DrawTool, type GeoPoint } from '$lib/components/StoreGeoMap.svelte'

  const STORE_ROLES: SelectOption[] = [
    { value: 'primary', label: 'Primary Grocer' },
    { value: 'bulk', label: 'Bulk Warehouse' },
    { value: 'deals', label: 'Deals / Discount' },
    { value: 'farmers_market', label: 'Farmers Market' },
    { value: 'specialty', label: 'Specialty' },
    { value: 'delivery', label: 'Delivery' },
  ]

  type PageTab = 'map' | 'lists' | 'deals'
  let activeTab = $state<PageTab>('map')
  let lastHandledTabParam = ''

  $effect(() => {
    const tabParam = page.url.searchParams.get('tab')
    if (!tabParam) {
      lastHandledTabParam = ''
      return
    }
    if (tabParam === lastHandledTabParam) return
    lastHandledTabParam = tabParam
    if (tabParam === 'lists' || tabParam === 'deals' || tabParam === 'map') {
      activeTab = tabParam
    }
  })

  // Geo & Map Boundary State
  let zipCode = $state('')
  let countryCode = $state<string | null>(null)
  let homeAddress = $state<string | null>(null)
  let home = $state<GeoPoint | null>(null)
  let boundaryMode = $state<'circle' | 'polygon'>('circle')
  let radiusMiles = $state(15)
  let polygon = $state<GeoPoint[]>([])
  let polygonHistory = $state<GeoPoint[][]>([])
  let drawTool = $state<DrawTool>('pan')

  function updatePolygonWithHistory(next: GeoPoint[]) {
    polygonHistory = [...polygonHistory.slice(-24), [...polygon]]
    boundaryMode = 'polygon'
    polygon = next
    geoDirty = true
  }

  function handleUndoPolygon() {
    if (polygonHistory.length > 0) {
      const prev = polygonHistory[polygonHistory.length - 1]!
      polygonHistory = polygonHistory.slice(0, -1)
      polygon = prev
      geoDirty = true
      return
    }
    if (polygon.length > 0) {
      polygon = polygon.slice(0, -1)
      geoDirty = true
    }
  }

  function handleClearPolygon() {
    if (polygon.length === 0) return
    polygonHistory = [...polygonHistory.slice(-24), [...polygon]]
    polygon = []
    geoDirty = true
  }

  async function handleApplyZone() {
    if (boundaryMode === 'polygon' && polygon.length < 3) {
      appState.pushToast('Draw at least 3 points to apply a custom zone', 'warning')
      return
    }
    drawTool = 'pan'
    await saveGeoSettings(false)
  }
  let focusPoint = $state<{ lat: number; lng: number; zoom?: number; seq: number } | null>(null)
  let focusSeq = 0
  let geoDirty = $state(false)
  let savingGeo = $state(false)
  let discoveryModalOpen = $state(false)
  let discoveryUseAgent = $state(false)
  let aiScoutNotes = $state<string | null>(null)

  // Store IntelliSense Autocomplete & Manual Custom Store
  let storeSearchQuery = $state('')
  let storeSuggestions = $state<StoreSuggestionDTO[]>([])
  let storeSearching = $state(false)
  let storeDropdownOpen = $state(false)
  let addingSuggestionKey = $state<string | null>(null)
  let storeSearchTimer: ReturnType<typeof setTimeout> | null = null
  let customStoreOpen = $state(false)
  let savingCustomStore = $state(false)
  let customStore = $state({
    name: '',
    storeRole: 'primary' as LocalStoreDTO['storeRole'],
    address: '',
    zipCode: '',
    websiteUrl: '',
    supportsPickup: false,
    supportsDelivery: false,
  })

  // Stores & Filtering
  let stores = $state<LocalStoreDTO[]>([])
  let selectedStoreId = $state<string | null>(null)
  let roleFilter = $state<'all' | 'approved' | LocalStoreDTO['storeRole']>('all')
  let approvingBatch = $state(false)

  // Deals
  let deals = $state<StoreDealDTO[]>([])
  let addDealOpen = $state(false)
  let newDeal = $state({
    title: '',
    storeId: '',
    dealPriceDollars: '',
    regularPriceDollars: '',
    couponCode: '',
    description: '',
  })

  // Shopping Lists & Haul
  let lists = $state<ShoppingListDTO[]>([])
  let selectedListId = $state<string | null>(null)
  let newItemName = $state('')
  let newItemQty = $state(1)
  let newItemAisle = $state('')
  let optimizing = $state(false)
  let creatingList = $state(false)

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

  const seasonalProduce = getSeasonalProduceForMonth(new Date().getMonth() + 1)

  const activeBoundary = $derived<ShoppingBoundaryDTO>({
    mode: boundaryMode,
    radiusMiles,
    polygon: boundaryMode === 'polygon' ? polygon : undefined,
  })

  const activeList = $derived(lists.find((l) => l.id === selectedListId) ?? lists[0] ?? null)
  const approvedStores = $derived(stores.filter((s) => s.approved))

  const storesInZoneCount = $derived.by(() => {
    if (!home) return stores.length
    return stores.filter((s) => {
      if (typeof s.latitude !== 'number' || typeof s.longitude !== 'number') return true
      return isWithinShoppingBoundary(home!, { lat: s.latitude, lng: s.longitude }, radiusMiles, activeBoundary)
    }).length
  })

  const filteredStores = $derived.by(() => {
    let list = [...stores]
    if (roleFilter === 'approved') {
      list = list.filter((s) => s.approved)
    } else if (roleFilter !== 'all') {
      list = list.filter((s) => s.storeRole === roleFilter)
    }
    return list.sort((a, b) => {
      if (a.approved !== b.approved) return a.approved ? -1 : 1
      return (a.distanceMiles ?? 999) - (b.distanceMiles ?? 999)
    })
  })

  const tabItems = $derived<TabItem[]>([
    { value: 'map', label: 'Geo Map & Stores', badge: approvedStores.length },
    { value: 'lists', label: 'Shopping Lists & Carts', badge: activeList?.items.filter((i) => !i.checked).length ?? 0 },
    { value: 'deals', label: 'Weekly Deals & Coupons', badge: deals.length },
  ])

  const listOptions = $derived<SelectOption[]>(lists.map((l) => ({ value: l.id, label: l.title })))
  const dealStoreOptions = $derived<SelectOption[]>([
    { value: '', label: 'Select Store...' },
    ...stores.map((s) => ({ value: s.id, label: s.name })),
  ])

  const groupedListItems = $derived.by(() => {
    const items = activeList?.items ?? []
    const groups = new Map<string, { storeName: string; chainSlug: string; items: ShoppingListItemDTO[] }>()
    for (const item of items) {
      const st = stores.find((s) => s.id === item.assignedStoreId)
      const key = st?.id ?? 'unassigned'
      const existing = groups.get(key)
      if (existing) {
        existing.items.push(item)
      } else {
        groups.set(key, {
          storeName: st?.name ?? item.assignedStoreName ?? 'Unassigned (Click Optimize)',
          chainSlug: st?.chainSlug ?? item.chainSlug ?? 'walmart',
          items: [item],
        })
      }
    }
    return [...groups.values()]
  })

  const totalListCents = $derived(
    (activeList?.items ?? [])
      .filter((i) => !i.checked)
      .reduce((acc, i) => acc + (i.estimatedPriceCents ?? 0) * Math.max(1, i.quantity), 0),
  )

  function flyTo(lat: number, lng: number, zoom = 12) {
    focusSeq += 1
    focusPoint = { lat, lng, zoom, seq: focusSeq }
  }

  let lastHydratedGeoKey = $state('')
  let lastDraftCheckedKey = $state('')
  let geoMutationSeq = 0
  let restoredGeoDraft = $state(false)

  interface StoresGeoDraft {
    baseGeoKey?: string
    zipCode: string
    countryCode: string | null
    homeAddress: string | null
    home: GeoPoint | null
    boundaryMode: 'circle' | 'polygon'
    radiusMiles: number
    polygon: GeoPoint[]
  }

  const geoDraftKey = $derived(
    appState.user && appState.household
      ? `stores-geo:${appState.user.id}:${appState.household.id}`
      : null,
  )

  function householdGeoKey(hh: HouseholdDTO): string {
    return JSON.stringify([
      hh.id,
      hh.zipCode ?? null,
      hh.countryCode ?? null,
      hh.homeAddress ?? null,
      hh.latitude ?? null,
      hh.longitude ?? null,
      hh.maxTravelMiles ?? null,
      hh.shoppingBoundary ?? null,
    ])
  }

  function hydrateGeoFromHousehold(hh: HouseholdDTO) {
    const nextKey = householdGeoKey(hh)
    const uid = appState.user?.id ?? ''
    const isAdmin = appState.isHouseholdAdmin
    const draftCheckKey = `${nextKey}:${uid}:${isAdmin ? 1 : 0}`
    if (nextKey === lastHydratedGeoKey && draftCheckKey === lastDraftCheckedKey) return

    if (nextKey !== lastHydratedGeoKey) {
      lastHydratedGeoKey = nextKey
      zipCode = hh.zipCode ?? ''
      countryCode = hh.countryCode ?? null
      homeAddress = hh.homeAddress ?? null
      if (typeof hh.latitude === 'number' && typeof hh.longitude === 'number') {
        home = { lat: hh.latitude, lng: hh.longitude }
      } else {
        home = null
      }
      radiusMiles = hh.maxTravelMiles ?? 15
      if (hh.shoppingBoundary?.mode === 'polygon' && hh.shoppingBoundary.polygon?.length) {
        boundaryMode = 'polygon'
        polygon = hh.shoppingBoundary.polygon
      } else {
        boundaryMode = 'circle'
        polygon = []
        if (hh.shoppingBoundary?.radiusMiles) {
          radiusMiles = hh.shoppingBoundary.radiusMiles
        }
      }
    }

    if (draftCheckKey !== lastDraftCheckedKey) {
      lastDraftCheckedKey = draftCheckKey
      if (isAdmin && uid) {
        const key = `stores-geo:${uid}:${hh.id}`
        const savedDraft = loadDraft<StoresGeoDraft>(key, { userId: uid })
        if (savedDraft?.data) {
          const d = savedDraft.data
          if (d.baseGeoKey === nextKey) {
            if (typeof d.zipCode === 'string') zipCode = d.zipCode
            if (d.countryCode === null || typeof d.countryCode === 'string') countryCode = d.countryCode
            if (d.homeAddress === null || typeof d.homeAddress === 'string') homeAddress = d.homeAddress
            if (d.home && typeof d.home.lat === 'number' && typeof d.home.lng === 'number') home = d.home
            if (d.boundaryMode === 'circle' || d.boundaryMode === 'polygon') boundaryMode = d.boundaryMode
            if (typeof d.radiusMiles === 'number' && Number.isFinite(d.radiusMiles)) radiusMiles = d.radiusMiles
            if (Array.isArray(d.polygon)) polygon = d.polygon
            geoDirty = true
            restoredGeoDraft = true
          } else {
            clearDraft(key)
          }
        }
      }
    }
  }

  $effect(() => {
    const hh = appState.household
    // Track user/admin readiness so draft restore re-evaluates once refreshSession() finishes.
    void appState.user?.id
    void appState.isHouseholdAdmin
    if (!hh || geoDirty || savingGeo) return
    hydrateGeoFromHousehold(hh)
  })

  $effect(() => {
    const key = geoDraftKey
    const uid = appState.user?.id
    if (!key || !uid || !appState.isHouseholdAdmin) return
    const expectedDraftCheckKey = lastHydratedGeoKey ? `${lastHydratedGeoKey}:${uid}:1` : ''
    if (!lastHydratedGeoKey || lastDraftCheckedKey !== expectedDraftCheckKey) return
    if (geoDirty) {
      saveDraft<StoresGeoDraft>(
        key,
        {
          baseGeoKey: lastHydratedGeoKey,
          zipCode,
          countryCode,
          homeAddress,
          home,
          boundaryMode,
          radiusMiles,
          polygon: [...polygon],
        },
        { userId: uid },
      )
    } else {
      clearDraft(key)
      if (restoredGeoDraft) restoredGeoDraft = false
    }
  })

  async function loadAll() {
    const seqAtStart = geoMutationSeq
    const [hhRes, stRes, dlRes, lsRes] = await Promise.allSettled([
      api.getHousehold(),
      api.listStores(),
      api.listDeals(),
      api.listShoppingLists(),
    ])
    if (
      hhRes.status === 'fulfilled' &&
      hhRes.value.household &&
      seqAtStart === geoMutationSeq &&
      !geoDirty &&
      !savingGeo
    ) {
      appState.household = hhRes.value.household
      hydrateGeoFromHousehold(hhRes.value.household)
    }
    if (stRes.status === 'fulfilled') stores = stRes.value
    if (dlRes.status === 'fulfilled') deals = dlRes.value
    if (lsRes.status === 'fulfilled') {
      lists = lsRes.value
      if (!selectedListId && lists.length > 0) selectedListId = lists[0]!.id
    }
  }

  onMount(() => {
    void loadAll()
  })

  onDestroy(() => {
    if (storeSearchTimer) clearTimeout(storeSearchTimer)
    stopScoutTimers()
  })

  async function saveGeoSettings(silent = false) {
    geoMutationSeq += 1
    if (!appState.isHouseholdAdmin) {
      appState.pushToast('Only household adults can update the shared kitchen location', 'warning')
      if (appState.household) {
        if (geoDraftKey) clearDraft(geoDraftKey)
        restoredGeoDraft = false
        lastHydratedGeoKey = ''
        lastDraftCheckedKey = ''
        geoDirty = false
        hydrateGeoFromHousehold(appState.household)
      }
      return
    }
    savingGeo = true
    try {
      const canPersistBoundary = boundaryMode === 'circle' || polygon.length >= 3
      const res = await api.updateHousehold({
        ...(countryCode ? { countryCode } : {}),
        zipCode: zipCode.trim() || null,
        homeAddress: homeAddress?.trim().slice(0, 240) || null,
        latitude: home?.lat ?? null,
        longitude: home?.lng ?? null,
        maxTravelMiles: radiusMiles,
        ...(canPersistBoundary ? { shoppingBoundary: activeBoundary } : {}),
      })
      geoDirty = !canPersistBoundary
      if (canPersistBoundary) {
        restoredGeoDraft = false
        if (geoDraftKey) clearDraft(geoDraftKey)
      }
      if (res.household) {
        const nextKey = householdGeoKey(res.household)
        lastHydratedGeoKey = nextKey
        if (appState.user?.id && appState.isHouseholdAdmin) {
          lastDraftCheckedKey = `${nextKey}:${appState.user.id}:1`
        }
        appState.household = res.household
      }
      await appState.refreshSession()
      if (!silent) {
        appState.pushToast('Saved shopping zone & home pin', 'success')
      } else {
        appState.pushToast('Saved kitchen home pin', 'success', 2200)
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not save location', 'danger')
    } finally {
      savingGeo = false
    }
  }

  // --- Open Live Streaming Discovery Modal ---
  function openDiscoveryModal(useAgent = false) {
    if (boundaryMode === 'polygon' && polygon.length < 3) {
      appState.pushToast('Draw at least 3 points (or switch to Radius Circle) before scanning', 'warning')
      return
    }
    if (!home && !zipCode.trim() && polygon.length < 3) {
      appState.pushToast('Set your kitchen Home Base in Family Settings or draw a zone on the map first', 'warning')
      return
    }
    discoveryUseAgent = useAgent
    discoveryModalOpen = true
  }

  // --- Store IntelliSense Search ---
  function handleStoreSearchInput(val: string) {
    storeSearchQuery = val
    if (storeSearchTimer) clearTimeout(storeSearchTimer)
    const trimmed = val.trim()
    if (trimmed.length < 2) {
      storeSuggestions = []
      storeDropdownOpen = false
      return
    }
    storeDropdownOpen = true
    storeSearchTimer = setTimeout(async () => {
      storeSearching = true
      try {
        storeSuggestions = await api.searchStoreSuggestions({
          q: trimmed,
          lat: home?.lat ?? null,
          lng: home?.lng ?? null,
          radiusMiles,
        })
      } catch {
        storeSuggestions = []
      } finally {
        storeSearching = false
      }
    }, 220)
  }

  async function addStoreFromSuggestion(s: StoreSuggestionDTO) {
    const key = `${s.name}@${s.latitude},${s.longitude}`
    addingSuggestionKey = key
    try {
      if (s.existingStoreId) {
        await api.updateStore(s.existingStoreId, { approved: true })
        appState.pushToast(`Approved ${s.name}`, 'success')
        selectedStoreId = s.existingStoreId
      } else {
        const res = await api.createStore({
          name: s.name,
          chainSlug: s.chainSlug,
          storeRole: s.storeRole,
          address: s.address,
          zipCode: s.zipCode,
          latitude: s.latitude,
          longitude: s.longitude,
          distanceMiles: s.distanceMiles,
          websiteUrl: s.websiteUrl,
          supportsPickup: s.supportsPickup,
          supportsDelivery: s.supportsDelivery,
          approved: true,
        })
        appState.pushToast(`Added & approved ${s.name}`, 'success')
        selectedStoreId = res.store.id
      }
      storeSuggestions = storeSuggestions.filter((item) => item !== s)
      flyTo(s.latitude, s.longitude, 13)
      await loadAll()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not add store', 'danger')
    } finally {
      addingSuggestionKey = null
    }
  }

  function openCustomStoreForm(prefillName = '') {
    customStore = {
      name: prefillName.trim(),
      storeRole: 'primary',
      address: '',
      zipCode: zipCode.trim(),
      websiteUrl: '',
      supportsPickup: false,
      supportsDelivery: false,
    }
    customStoreOpen = true
    storeDropdownOpen = false
  }

  async function handleCreateCustomStore(e: SubmitEvent) {
    e.preventDefault()
    const cleanName = customStore.name.trim()
    if (!cleanName) return
    savingCustomStore = true
    try {
      const res = await api.createStore({
        name: cleanName,
        storeRole: customStore.storeRole,
        address: customStore.address.trim() || null,
        zipCode: customStore.zipCode.trim() || null,
        websiteUrl: customStore.websiteUrl.trim() || null,
        supportsPickup: customStore.supportsPickup,
        supportsDelivery: customStore.supportsDelivery,
        approved: true,
        metadata: { source: 'manual' },
      })
      appState.pushToast(`Added & approved ${res.store.name}`, 'success')
      selectedStoreId = res.store.id
      customStoreOpen = false
      storeSearchQuery = ''
      storeSuggestions = []
      if (typeof res.store.latitude === 'number' && typeof res.store.longitude === 'number') {
        flyTo(res.store.latitude, res.store.longitude, 13)
      }
      await loadAll()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not save custom store', 'danger')
    } finally {
      savingCustomStore = false
    }
  }

  async function setStoreApproved(st: LocalStoreDTO, next: boolean) {
    const prev = st.approved
    st.approved = next
    try {
      await api.updateStore(st.id, { approved: next })
      appState.pushToast(next ? `Approved ${st.name}` : `Removed ${st.name} from Approved`, 'info', 2200)
    } catch (err) {
      st.approved = prev
      appState.pushToast(err instanceof Error ? err.message : 'Update failed', 'danger')
    }
  }

  async function approveAllInZone() {
    const targets = stores.filter((s) => {
      if (s.approved) return false
      if (!home || typeof s.latitude !== 'number' || typeof s.longitude !== 'number') return true
      return isWithinShoppingBoundary(home, { lat: s.latitude, lng: s.longitude }, radiusMiles, activeBoundary)
    })
    if (targets.length === 0) return
    approvingBatch = true
    try {
      await Promise.all(targets.map((s) => api.updateStore(s.id, { approved: true })))
      appState.pushToast(`Approved ${targets.length} stores inside your shopping zone`, 'success')
      await loadAll()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Batch approve failed', 'danger')
    } finally {
      approvingBatch = false
    }
  }

  async function updateStoreRole(st: LocalStoreDTO, role: LocalStoreDTO['storeRole']) {
    st.storeRole = role
    try {
      await api.updateStore(st.id, { storeRole: role })
      appState.pushToast(`Updated ${st.name} role`, 'success', 2000)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Role update failed', 'danger')
    }
  }

  async function removeStore(id: string) {
    try {
      await api.deleteStore(id)
      if (selectedStoreId === id) selectedStoreId = null
      stores = stores.filter((s) => s.id !== id)
      appState.pushToast('Removed store', 'info', 2000)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Delete failed', 'danger')
    }
  }

  // --- Deals ---
  async function handleCreateDeal(e: SubmitEvent) {
    e.preventDefault()
    if (!newDeal.title.trim()) return
    try {
      await api.createDeal({
        title: newDeal.title.trim(),
        storeId: newDeal.storeId || null,
        dealPriceCents: newDeal.dealPriceDollars ? Math.round(Number(newDeal.dealPriceDollars) * 100) : null,
        regularPriceCents: newDeal.regularPriceDollars ? Math.round(Number(newDeal.regularPriceDollars) * 100) : null,
        couponCode: newDeal.couponCode.trim() || null,
        description: newDeal.description.trim() || null,
      })
      addDealOpen = false
      newDeal.title = ''
      newDeal.couponCode = ''
      newDeal.description = ''
      appState.pushToast('Saved weekly deal', 'success')
      await loadAll()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not save deal', 'danger')
    }
  }

  async function removeDeal(id: string) {
    try {
      await api.deleteDeal(id)
      deals = deals.filter((d) => d.id !== id)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Delete failed', 'danger')
    }
  }

  // --- AI Scout Weekly Deals (real store-scout agent research per approved store) ---
  type ScoutStepStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped'
  interface ScoutStep {
    storeId: string
    storeName: string
    status: ScoutStepStatus
    startedAt: number | null
    finishedAt: number | null
    newDeals: number
    summary: string | null
    error: string | null
  }

  const SCOUT_CONCURRENCY = 2
  let scoutRunning = $state(false)
  let scoutCancelRequested = $state(false)
  let scoutSteps = $state<ScoutStep[]>([])
  let scoutBaselineIds = $state<Set<string>>(new Set())
  let scoutFreshIds = $state<Set<string>>(new Set())
  let scoutNow = $state(Date.now())
  let scoutTick: ReturnType<typeof setInterval> | null = null
  let scoutPoll: ReturnType<typeof setInterval> | null = null
  let dealStoreFilter = $state<string>('all')

  const scoutDoneCount = $derived(scoutSteps.filter((s) => s.status === 'done' || s.status === 'error' || s.status === 'skipped').length)
  const scoutNewTotal = $derived(scoutFreshIds.size)
  const scoutProgressPct = $derived(scoutSteps.length ? Math.round((scoutDoneCount / scoutSteps.length) * 100) : 0)

  const dealFilterOptions = $derived.by(() => {
    const ids = new Set(deals.map((d) => d.storeId ?? ''))
    const opts: Array<{ id: string; label: string; count: number }> = [{ id: 'all', label: 'All', count: deals.length }]
    for (const st of stores) {
      if (!ids.has(st.id)) continue
      opts.push({ id: st.id, label: st.name, count: deals.filter((d) => d.storeId === st.id).length })
    }
    const unassigned = deals.filter((d) => !d.storeId).length
    if (unassigned > 0) opts.push({ id: '', label: 'Other', count: unassigned })
    return opts
  })

  const visibleDeals = $derived.by(() => {
    const list = dealStoreFilter === 'all' ? deals : deals.filter((d) => (d.storeId ?? '') === dealStoreFilter)
    // Freshly scouted deals first, then newest.
    return [...list].sort((a, b) => Number(scoutFreshIds.has(b.id)) - Number(scoutFreshIds.has(a.id)))
  })

  function markFreshDeals(next: StoreDealDTO[]) {
    const fresh = new Set(scoutFreshIds)
    for (const d of next) if (!scoutBaselineIds.has(d.id)) fresh.add(d.id)
    scoutFreshIds = fresh
  }

  async function refreshDealsDuringScout() {
    try {
      const next = await api.listDeals()
      deals = next
      markFreshDeals(next)
      return next
    } catch {
      return deals
    }
  }

  function stopScoutTimers() {
    if (scoutTick) clearInterval(scoutTick)
    if (scoutPoll) clearInterval(scoutPoll)
    scoutTick = null
    scoutPoll = null
  }

  function buildScoutPrompt(st: LocalStoreDTO): string {
    const existing = deals
      .filter((d) => d.storeId === st.id && (!d.endsAt || new Date(d.endsAt).getTime() >= Date.now()))
      .map((d) => d.title)
      .slice(0, 40)
    const lines = [
      `Weekly deal scout — ${st.name}: research this week's circular / weekly ad and digital coupons.`,
      '',
      `Today is ${todayIso()}. Store details (household-approved store):`,
      `- storeId: ${st.id}`,
      `- name: ${st.name}`,
      `- chain: ${st.chainSlug}`,
      st.address ? `- address: ${st.address}` : null,
      st.zipCode ? `- ZIP: ${st.zipCode}` : null,
      st.websiteUrl ? `- website: ${st.websiteUrl}` : null,
      '',
      'Instructions:',
      '1. Use search_web / browser_session to find the CURRENT weekly ad, circular, or digital coupon page for this store (prefer the exact location / ZIP).',
      '2. For each real, verifiable GROCERY/FOOD deal valid this week (max 15, prioritize produce, proteins, dairy, dry goods & staples), call save_store_deal with:',
      `   storeId="${st.id}", title (product + size), dealPriceCents (integer cents), regularPriceCents if shown, couponCode if any, dealUrl (the source page), endsAt (ISO date the ad/coupon expires), and a short description (e.g. "BOGO", "Digital coupon", "$/lb").`,
      '3. Never invent or estimate deals. If you cannot verify a current circular, save nothing and say so.',
      existing.length ? `4. Skip deals already saved for this store: ${existing.join('; ')}` : null,
      '',
      'Finish with a one-paragraph summary: circular date range, number of deals saved, and the source.',
    ]
    return lines.filter((l): l is string => l !== null).join('\n')
  }

  async function scoutOneStore(step: ScoutStep, st: LocalStoreDTO) {
    if (scoutCancelRequested) {
      step.status = 'skipped'
      return
    }
    step.status = 'running'
    step.startedAt = Date.now()
    try {
      const res = await api.sendChatTurn({
        agentId: 'store-scout',
        memberId: appState.activeMemberId,
        message: buildScoutPrompt(st),
      })
      if (res.ok === false) throw new Error(res.error ?? 'Store Scout returned an error')
      const next = await refreshDealsDuringScout()
      step.newDeals = next.filter((d) => d.storeId === st.id && !scoutBaselineIds.has(d.id)).length
      step.summary = res.response?.trim() || null
      step.status = 'done'
    } catch (err) {
      // The proxy may time out while the agent keeps saving deals — trust what actually landed.
      const next = await refreshDealsDuringScout()
      const landed = next.filter((d) => d.storeId === st.id && !scoutBaselineIds.has(d.id)).length
      const msg = err instanceof Error ? err.message : 'Scout failed'
      if (landed > 0) {
        step.newDeals = landed
        step.summary = `Saved ${landed} deal${landed === 1 ? '' : 's'} (agent reply interrupted: ${msg})`
        step.status = 'done'
      } else {
        step.status = 'error'
        step.error = msg
      }
    } finally {
      step.finishedAt = Date.now()
    }
  }

  async function runDealScout() {
    if (scoutRunning) return
    const targets = approvedStores
    if (targets.length === 0) {
      appState.pushToast('Approve at least one store on the Geo Map tab before scouting deals', 'warning')
      return
    }
    scoutRunning = true
    scoutCancelRequested = false
    scoutBaselineIds = new Set(deals.map((d) => d.id))
    scoutFreshIds = new Set()
    scoutSteps = targets.map((st) => ({
      storeId: st.id,
      storeName: st.name,
      status: 'pending',
      startedAt: null,
      finishedAt: null,
      newDeals: 0,
      summary: null,
      error: null,
    }))
    scoutNow = Date.now()
    stopScoutTimers()
    scoutTick = setInterval(() => (scoutNow = Date.now()), 1000)
    // Live refresh: deals saved by the agent mid-turn appear while it is still researching.
    scoutPoll = setInterval(() => void refreshDealsDuringScout(), 5000)

    try {
      let cursor = 0
      const worker = async () => {
        while (cursor < targets.length) {
          const idx = cursor++
          const st = targets[idx]!
          const step = scoutSteps[idx]!
          await scoutOneStore(step, st)
        }
      }
      await Promise.all(Array.from({ length: Math.min(SCOUT_CONCURRENCY, targets.length) }, worker))
      await refreshDealsDuringScout()
      const failed = scoutSteps.filter((s) => s.status === 'error').length
      const found = scoutFreshIds.size
      if (scoutCancelRequested) {
        appState.pushToast(`Deal scout stopped — ${found} new deals saved`, 'info')
      } else if (failed === scoutSteps.length) {
        appState.pushToast(scoutSteps[0]?.error ?? 'Store Scout could not run — check AI Agents service', 'danger')
      } else {
        appState.pushToast(
          `Deal scout finished: ${found} new deal${found === 1 ? '' : 's'} across ${scoutSteps.length - failed} store${scoutSteps.length - failed === 1 ? '' : 's'}`,
          found > 0 ? 'success' : 'info',
        )
      }
    } finally {
      stopScoutTimers()
      scoutRunning = false
      scoutCancelRequested = false
    }
  }

  function scoutElapsed(step: ScoutStep): string {
    if (!step.startedAt) return ''
    const end = step.finishedAt ?? scoutNow
    const s = Math.max(0, Math.round((end - step.startedAt) / 1000))
    return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`
  }

  function formatDealDate(iso: string | null): string | null {
    if (!iso) return null
    const dt = new Date(iso)
    if (Number.isNaN(dt.getTime())) return null
    return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  }

  function dealHost(url: string | null): string | null {
    if (!url) return null
    try {
      return new URL(url).hostname.replace(/^www\./, '')
    } catch {
      return null
    }
  }

  // --- Shopping Lists & Haul ---
  async function createNewList() {
    creatingList = true
    try {
      const res = await api.createShoppingList({
        title: `Family Haul (${todayIso()})`,
        weekStartDate: startOfWeekIso(todayIso()),
      })
      selectedListId = res.list.id
      appState.pushToast('Created new shopping list', 'success')
      await loadAll()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not create list', 'danger')
    } finally {
      creatingList = false
    }
  }

  async function addListItem(e: SubmitEvent) {
    e.preventDefault()
    if (!newItemName.trim()) return
    try {
      let listId = activeList?.id
      if (!listId) {
        const res = await api.createShoppingList({
          title: 'Weekly Family Haul',
          weekStartDate: startOfWeekIso(todayIso()),
        })
        listId = res.list.id
        selectedListId = listId
      }
      await api.addShoppingListItem(listId, {
        name: newItemName.trim(),
        quantity: Number(newItemQty) || 1,
        aisle: newItemAisle.trim() || undefined,
      })
      newItemName = ''
      newItemQty = 1
      newItemAisle = ''
      await loadAll()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not add item', 'danger')
    }
  }

  async function setListItemChecked(item: ShoppingListItemDTO, next: boolean) {
    if (!activeList) return
    const prev = item.checked
    item.checked = next
    try {
      await api.updateShoppingListItem(activeList.id, item.id, { checked: next })
    } catch (err) {
      item.checked = prev
      appState.pushToast(err instanceof Error ? err.message : 'Update failed', 'danger')
    }
  }

  async function deleteListItem(item: ShoppingListItemDTO) {
    if (!activeList) return
    try {
      await api.deleteShoppingListItem(activeList.id, item.id)
      await loadAll()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Delete failed', 'danger')
    }
  }

  async function handleOptimizeHaul() {
    if (!activeList) return
    optimizing = true
    try {
      const res = await api.optimizeShoppingList(activeList.id)
      if (!res.ok) throw new Error(res.error ?? 'Optimization failed')
      appState.pushToast('Optimized haul across your Approved Stores', 'success')
      await loadAll()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Haul optimization failed', 'danger')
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
</script>

<div class="space-y-5">
  <!-- Header & Tabs -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="min-w-0">
      <h2 class="text-xl font-bold text-fg">Local Stores</h2>
      <p class="text-xs text-muted mt-0.5">
        Set your shopping area, manage approved stores, scout weekly deals, or open <a href="/groceries" class="text-primary font-semibold hover:underline">Grocery Lists →</a>
      </p>
    </div>
    <Tabs value={activeTab} items={tabItems} onchange={(v) => (activeTab = v as PageTab)} />
  </div>

  {#if activeTab === 'map'}
    <!-- Interactive Geo Boundary Toolbar -->
    <div data-crew-anchor="stores">
    <Card>
      <div class="space-y-3">
        <!-- Row 1: Kitchen Home Base Summary + Scan CTAs -->
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
          <div class="flex flex-wrap items-center gap-2 min-w-0 text-xs">
            <span
              class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-3 py-2 text-fg max-w-full"
              title={home ? `${home.lat.toFixed(6)}, ${home.lng.toFixed(6)}` : undefined}
            >
              <MapPin class="h-3.5 w-3.5 text-primary shrink-0" />
              <span class="font-semibold shrink-0">Kitchen Home Base:</span>
              {#if homeAddress}
                <span class="text-muted truncate max-w-xs sm:max-w-sm">{homeAddress}</span>
              {:else if home}
                <span class="text-muted tabular-nums">{home.lat.toFixed(5)}, {home.lng.toFixed(5)}</span>
              {:else if zipCode}
                <span class="text-muted">Postal {zipCode}{countryCode ? ` (${countryCode})` : ''}</span>
              {:else}
                <span class="text-warning font-medium">Not set</span>
              {/if}
            </span>
            <a
              href="/settings/family"
              class="text-xs font-medium text-primary hover:underline whitespace-nowrap"
            >
              {home ? 'Change in Family Settings →' : 'Set in Family Settings →'}
            </a>
          </div>

          <div class="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              size="sm"
              variant="primary"
              class="h-10"
              title="Fast map-directory scan for supermarkets, markets, and grocers inside your zone (no AI)"
              onclick={() => openDiscoveryModal(false)}
            >
              <Compass class="h-4 w-4" /> Map Scan
            </Button>
            <Button
              size="sm"
              variant="secondary"
              class="h-10"
              title="Runs the map scan plus AI web search to find missing local grocers, prune non-food spots, and summarize top picks"
              onclick={() => openDiscoveryModal(true)}
            >
              <Sparkles class="h-4 w-4 text-primary" /> AI Store Scout
            </Button>
          </div>
        </div>

        <!-- Row 2: Boundary Mode + Interactive Drawing Tools -->
        <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[11px] font-semibold uppercase tracking-wide text-muted mr-1">Zone Tool:</span>

            <Button
              size="sm"
              variant={boundaryMode === 'circle' && drawTool === 'pan' ? 'primary' : 'outline'}
              onclick={() => {
                boundaryMode = 'circle'
                drawTool = 'pan'
                geoDirty = true
              }}
            >
              <CircleDot class="h-3.5 w-3.5" /> Radius Circle
            </Button>

            <Button
              size="sm"
              variant={drawTool === 'lasso' ? 'primary' : 'outline'}
              onclick={() => {
                boundaryMode = 'polygon'
                drawTool = drawTool === 'lasso' ? 'pan' : 'lasso'
              }}
            >
              <Lasso class="h-3.5 w-3.5" /> Freehand Draw
            </Button>

            <Button
              size="sm"
              variant={drawTool === 'polygon' ? 'primary' : 'outline'}
              onclick={() => {
                boundaryMode = 'polygon'
                drawTool = drawTool === 'polygon' ? 'pan' : 'polygon'
              }}
            >
              <Pentagon class="h-3.5 w-3.5" /> Click Polygon
            </Button>

            {#if appState.isHouseholdAdmin}
              <Button
                size="sm"
                variant={drawTool === 'home' ? 'primary' : 'outline'}
                onclick={() => (drawTool = drawTool === 'home' ? 'pan' : 'home')}
              >
                <Crosshair class="h-3.5 w-3.5" /> Drop Home Pin
              </Button>
            {/if}

            {#if drawTool !== 'pan'}
              <Button size="sm" variant="ghost" onclick={() => (drawTool = 'pan')}>
                <Hand class="h-3.5 w-3.5" /> Pan Map
              </Button>
            {/if}
          </div>

          <div class="flex flex-wrap items-center gap-2">
            {#if boundaryMode === 'circle'}
              <label class="flex items-center gap-2">
                <span class="text-muted whitespace-nowrap">Radius: <strong class="text-fg tabular-nums">{radiusMiles} mi</strong></span>
                <input
                  type="range"
                  min="2"
                  max="50"
                  step="1"
                  bind:value={radiusMiles}
                  oninput={() => (geoDirty = true)}
                  class="w-28 sm:w-36 accent-primary"
                />
              </label>
            {:else}
              <Badge tone={polygon.length >= 3 ? 'success' : 'warning'}>
                {polygon.length} {polygon.length === 1 ? 'point' : 'points'}
              </Badge>
              {#if polygon.length > 0 || polygonHistory.length > 0}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={polygon.length === 0 && polygonHistory.length === 0}
                  onclick={handleUndoPolygon}
                >
                  <RotateCcw class="h-3.5 w-3.5" /> Undo
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={polygon.length === 0}
                  onclick={handleClearPolygon}
                >
                  Clear
                </Button>
              {/if}
            {/if}

            {#if restoredGeoDraft && geoDirty}
              <Badge tone="warning">Restored draft</Badge>
            {/if}

            {#if drawTool === 'polygon' || drawTool === 'lasso' || (appState.isHouseholdAdmin && geoDirty)}
              <Button
                size="sm"
                variant="primary"
                disabled={savingGeo || (boundaryMode === 'polygon' && polygon.length < 3)}
                onclick={handleApplyZone}
              >
                {#if savingGeo}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Save class="h-3.5 w-3.5" />{/if}
                Apply Zone
              </Button>
            {/if}
          </div>
        </div>
      </div>
    </Card>
    </div>

    <!-- Main Split Workspace: Interactive Map (Left) + Store IntelliSense & Cards (Right) -->
    <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
      <!-- Interactive Leaflet Geo Canvas -->
      <div class="xl:col-span-7 space-y-3">
        <StoreGeoMap
          {home}
          canEditHome={appState.isHouseholdAdmin && drawTool === 'home'}
          {boundaryMode}
          {radiusMiles}
          {polygon}
          {drawTool}
          {stores}
          searchPreviews={storeDropdownOpen ? storeSuggestions : []}
          {selectedStoreId}
          {focusPoint}
          onHomeChange={(pt) => {
            home = pt
            homeAddress = null
            drawTool = 'pan'
            geoDirty = true
            void saveGeoSettings(true)
          }}
          onPolygonChange={(pts) => updatePolygonWithHistory(pts)}
          onFinishLasso={(pts) => {
            drawTool = 'pan'
            updatePolygonWithHistory(pts)
            appState.pushToast('Zone sketched — Undo, Clear, or click Apply Zone', 'info', 3000)
          }}
          onUndoPolygon={handleUndoPolygon}
          onClearPolygon={handleClearPolygon}
          onApplyZone={handleApplyZone}
          canUndo={polygon.length > 0 || polygonHistory.length > 0}
          canApply={geoDirty}
          savingZone={savingGeo}
          onSelectStore={(id) => (selectedStoreId = id)}
          onToggleApprove={(st) => setStoreApproved(st, !st.approved)}
          onQuickAddSuggestion={(s) => addStoreFromSuggestion(s)}
        />

        <!-- Seasonal Produce + AI Scout Brief -->
        {#if aiScoutNotes}
          <Card title="AI Store Scout Local Brief" subtitle="Live web research from AI Store Scout">
            {#snippet actions()}
              <Button size="sm" variant="ghost" onclick={() => (aiScoutNotes = null)}>Dismiss</Button>
            {/snippet}
            <div class="whitespace-pre-wrap text-xs text-fg leading-relaxed max-h-60 overflow-y-auto">
              {aiScoutNotes}
            </div>
          </Card>
        {/if}

        <div class="flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-2 text-xs">
          <span class="inline-flex items-center gap-1 font-semibold text-success mr-1">
            <Sprout class="h-3.5 w-3.5" /> Peak Seasonal Produce:
          </span>
          {#each seasonalProduce as produce}
            <Badge tone="success">{produce}</Badge>
          {/each}
        </div>
      </div>

      <!-- Right Column: Store IntelliSense + Approved/Discovered Store Directory -->
      <div class="xl:col-span-5 space-y-3 min-w-0">
        <!-- Real-Time Store IntelliSense Search + Manual Custom Store -->
        <Card
          title="Find & Add a Store"
          subtitle="Search nearby stores or add any local grocer manually."
        >
          {#snippet actions()}
            <Button
              size="sm"
              variant={customStoreOpen ? 'primary' : 'secondary'}
              onclick={() => {
                if (customStoreOpen) {
                  customStoreOpen = false
                } else {
                  openCustomStoreForm(storeSearchQuery)
                }
              }}
            >
              {#if customStoreOpen}
                <X class="h-3.5 w-3.5" /> Close
              {:else}
                <Plus class="h-3.5 w-3.5" /> Custom Store
              {/if}
            </Button>
          {/snippet}

          {#if customStoreOpen}
            <form onsubmit={handleCreateCustomStore} class="mb-3 space-y-2.5 rounded-xl border border-primary/30 bg-surface-raised p-3 text-xs">
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label class="space-y-1">
                  <span class="text-muted">Store Name *</span>
                  <input
                    required
                    type="text"
                    bind:value={customStore.name}
                    placeholder="e.g. Supermercado El Torito"
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg focus:border-primary focus:outline-none"
                  />
                </label>
                <div class="space-y-1">
                  <span class="block text-muted">Store Role</span>
                  <Select
                    ariaLabel="Custom store role"
                    items={STORE_ROLES}
                    value={customStore.storeRole}
                    onchange={(v) => (customStore.storeRole = v as LocalStoreDTO['storeRole'])}
                    class="h-9 text-xs"
                  />
                </div>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label class="sm:col-span-2 space-y-1">
                  <span class="text-muted">Address (optional — auto-pinned if found)</span>
                  <input
                    type="text"
                    bind:value={customStore.address}
                    placeholder="e.g. Carretera Oriente 56, Ajijic, Jalisco"
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg focus:border-primary focus:outline-none"
                  />
                </label>
                <label class="space-y-1">
                  <span class="text-muted">Postal / ZIP</span>
                  <input
                    type="text"
                    bind:value={customStore.zipCode}
                    placeholder="45920"
                    class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg focus:border-primary focus:outline-none"
                  />
                </label>
              </div>
              <label class="block space-y-1">
                <span class="text-muted">Website (optional — used by Deal Scout)</span>
                <input
                  type="text"
                  bind:value={customStore.websiteUrl}
                  placeholder="https://..."
                  class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg focus:border-primary focus:outline-none"
                />
              </label>
              <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div class="flex items-center gap-4">
                  <Switch bind:checked={customStore.supportsPickup} label="Pickup" />
                  <Switch bind:checked={customStore.supportsDelivery} label="Delivery" />
                </div>
                <div class="flex items-center gap-1.5">
                  <Button type="button" size="sm" variant="ghost" onclick={() => (customStoreOpen = false)}>
                    Cancel
                  </Button>
                  <Button type="submit" size="sm" variant="primary" disabled={savingCustomStore || !customStore.name.trim()}>
                    {#if savingCustomStore}
                      <Loader2 class="h-3.5 w-3.5 animate-spin" /> Saving...
                    {:else}
                      <CheckCircle2 class="h-3.5 w-3.5" /> Save &amp; Approve
                    {/if}
                  </Button>
                </div>
              </div>
            </form>
          {/if}

          <div class="relative">
            <div class="relative flex items-center">
              <Search class="pointer-events-none absolute left-3 h-4 w-4 text-primary" />
              <input
                type="text"
                value={storeSearchQuery}
                oninput={(e) => handleStoreSearchInput((e.currentTarget as HTMLInputElement).value)}
                onfocus={() => {
                  if (storeSuggestions.length > 0 || storeSearchQuery.trim().length >= 2) storeDropdownOpen = true
                }}
                placeholder="Search local grocers, markets, or add a custom store..."
                aria-label="Search nearby stores"
                class="h-10 w-full rounded-lg border border-input bg-surface-raised pl-9 pr-9 text-sm text-fg focus:border-primary focus:outline-none"
              />
              {#if storeSearching}
                <Loader2 class="absolute right-3 h-4 w-4 animate-spin text-primary" />
              {:else if storeSearchQuery}
                <button
                  type="button"
                  onclick={() => {
                    storeSearchQuery = ''
                    storeSuggestions = []
                    storeDropdownOpen = false
                  }}
                  class="absolute right-2.5 text-muted hover:text-fg cursor-pointer"
                  aria-label="Clear store search"
                >
                  <X class="h-4 w-4" />
                </button>
              {/if}
            </div>

            {#if storeDropdownOpen && (storeSuggestions.length > 0 || storeSearching || storeSearchQuery.trim().length >= 2)}
              <div class="mt-2 max-h-72 overflow-y-auto rounded-xl border border-primary/35 bg-surface-raised divide-y divide-border shadow-lg">
                {#if storeSearching && storeSuggestions.length === 0}
                  <p class="px-3 py-4 text-center text-xs text-muted flex items-center justify-center gap-2">
                    <Loader2 class="h-3.5 w-3.5 animate-spin text-primary" /> Searching local stores...
                  </p>
                {:else}
                  {#each storeSuggestions as s (`${s.name}@${s.latitude},${s.longitude}`)}
                    {@const sKey = `${s.name}@${s.latitude},${s.longitude}`}
                    {@const mapsUrl = buildGoogleMapsUrl(s)}
                    {@const safeWebsite = normalizeSafeHttpUrl(s.websiteUrl)}
                    <div
                      role="button"
                      tabindex="0"
                      onclick={() => flyTo(s.latitude, s.longitude, 13)}
                      onkeydown={(e) => e.key === 'Enter' && flyTo(s.latitude, s.longitude, 13)}
                      class="flex items-center justify-between gap-2 px-3 py-2.5 hover:bg-hover cursor-pointer"
                    >
                      <div class="min-w-0 flex-1">
                        <div class="flex flex-wrap items-center gap-1.5">
                          <span class="text-xs font-bold text-fg truncate">{s.name}</span>
                          <Badge tone={s.insideBoundary ? 'success' : 'neutral'}>
                            {s.distanceMiles ? `${s.distanceMiles.toFixed(1)} mi` : 'Nearby'}
                          </Badge>
                        </div>
                        <p class="text-[11px] text-muted truncate mt-0.5" title={s.address ?? s.chainSlug}>{s.address ?? s.chainSlug}</p>
                      </div>
                      <div class="flex items-center gap-1.5 shrink-0">
                        {#if mapsUrl}
                          <a
                            href={mapsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onclick={(e) => e.stopPropagation()}
                            class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface text-muted hover:border-primary/40 hover:text-primary transition"
                            title={`Open ${s.name} in Google Maps`}
                            aria-label={`Open ${s.name} in Google Maps`}
                          >
                            <ExternalLink class="h-3.5 w-3.5" />
                          </a>
                        {/if}
                        {#if safeWebsite}
                          <a
                            href={safeWebsite}
                            target="_blank"
                            rel="noopener noreferrer"
                            onclick={(e) => e.stopPropagation()}
                            class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface text-muted hover:border-primary/40 hover:text-primary transition"
                            title={`Visit website: ${safeWebsite}`}
                            aria-label={`Visit ${s.name} website`}
                          >
                            <Globe class="h-3.5 w-3.5" />
                          </a>
                        {/if}
                        <Button
                          size="sm"
                          variant={s.alreadyApproved ? 'outline' : 'primary'}
                          class="shrink-0"
                          disabled={addingSuggestionKey === sKey || s.alreadyApproved}
                          onclick={(e) => {
                            e.stopPropagation()
                            void addStoreFromSuggestion(s)
                          }}
                        >
                          {#if addingSuggestionKey === sKey}
                            <Loader2 class="h-3.5 w-3.5 animate-spin" />
                          {:else if s.alreadyApproved}
                            <CheckCircle2 class="h-3.5 w-3.5 text-success" /> Approved
                          {:else}
                            <Plus class="h-3.5 w-3.5" /> Add
                          {/if}
                        </Button>
                      </div>
                    </div>
                  {/each}
                  {#if !storeSearching && storeSearchQuery.trim().length >= 2}
                    <div class="flex items-center justify-between gap-2 bg-surface/60 px-3 py-2 text-xs">
                      <span class="text-muted truncate">
                        {storeSuggestions.length === 0
                          ? `No directory matches for “${storeSearchQuery.trim()}”`
                          : 'Store not listed above?'}
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        class="shrink-0"
                        onclick={() => openCustomStoreForm(storeSearchQuery)}
                      >
                        <Plus class="h-3.5 w-3.5" /> Add Custom
                      </Button>
                    </div>
                  {/if}
                {/if}
              </div>
            {/if}
          </div>
        </Card>

        <!-- Discovered & Approved Store Cards -->
        <Card
          title={`Your Stores (${approvedStores.length} Approved · ${stores.length} Total)`}
          subtitle={`${storesInZoneCount} inside active zone · click any store to fly the map there`}
        >
          {#snippet actions()}
            {#if stores.some((s) => !s.approved)}
              <Button size="sm" variant="secondary" disabled={approvingBatch} onclick={approveAllInZone}>
                {#if approvingBatch}<Loader2 class="h-3 w-3 animate-spin" />{:else}<CheckCircle2 class="h-3 w-3 text-success" />{/if}
                Approve All
              </Button>
            {/if}
          {/snippet}

          <!-- Filter Pills -->
          <div class="mb-3 flex flex-wrap items-center gap-1.5">
            {#each [
              { id: 'all', label: `All (${stores.length})` },
              { id: 'approved', label: `Approved (${approvedStores.length})` },
              { id: 'primary', label: 'Primary' },
              { id: 'bulk', label: 'Bulk' },
              { id: 'deals', label: 'Deals' },
              { id: 'farmers_market', label: 'Farmers Market' },
              { id: 'specialty', label: 'Specialty' },
            ] as f}
              <button
                type="button"
                onclick={() => (roleFilter = f.id as typeof roleFilter)}
                class={`rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                  roleFilter === f.id
                    ? 'bg-primary text-primary-fg'
                    : 'bg-surface-raised text-muted hover:text-fg border border-border'
                }`}
              >
                {f.label}
              </button>
            {/each}
          </div>

          {#if filteredStores.length === 0}
            <div class="py-8 text-center space-y-2 text-xs text-muted">
              <Compass class="h-7 w-7 mx-auto text-primary/70" />
              <p class="font-medium text-fg">No stores match this view yet.</p>
              <p>Sketch a zone on the map or click <strong>Scan Zone for Stores</strong>, or search any store above.</p>
            </div>
          {:else}
            <div class="space-y-2 max-h-[440px] overflow-y-auto pr-0.5">
              {#each filteredStores as st (st.id)}
                {@const stMapsUrl = buildGoogleMapsUrl(st)}
                {@const stWebsite = normalizeSafeHttpUrl(st.websiteUrl)}
                <div
                  role="button"
                  tabindex="0"
                  onclick={() => {
                    selectedStoreId = st.id
                    if (typeof st.latitude === 'number' && typeof st.longitude === 'number') {
                      flyTo(st.latitude, st.longitude, 13)
                    }
                  }}
                  onkeydown={(e) => {
                    if (e.key === 'Enter') selectedStoreId = st.id
                  }}
                  class={`rounded-xl border p-3 space-y-2 transition cursor-pointer ${
                    selectedStoreId === st.id
                      ? 'border-primary bg-sidebar-accent/45 ring-1 ring-primary/40'
                      : st.approved
                        ? 'border-primary/35 bg-sidebar-accent/20 hover:bg-sidebar-accent/35'
                        : 'border-border bg-surface-raised hover:bg-hover'
                  }`}
                >
                  <div class="flex items-start justify-between gap-2">
                    <div class="flex items-start gap-2.5 min-w-0 flex-1">
                      <div onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()} role="presentation">
                        <Switch
                          checked={st.approved}
                          ariaLabel={`Approve ${st.name}`}
                          onchange={(next) => setStoreApproved(st, next)}
                          class="mt-0.5 shrink-0"
                        />
                      </div>
                      <div class="min-w-0">
                        <p class="text-xs font-bold text-fg truncate">{st.name}</p>
                        <p class="text-[11px] text-muted truncate">
                          {#if typeof st.distanceMiles === 'number'}{st.distanceMiles.toFixed(1)} mi · {/if}
                          {st.address ?? st.chainSlug}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onclick={(e) => {
                        e.stopPropagation()
                        void removeStore(st.id)
                      }}
                      class="text-muted hover:text-danger cursor-pointer shrink-0 p-0.5"
                      aria-label={`Delete ${st.name}`}
                      title="Remove store"
                    >
                      <Trash2 class="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div
                    class="flex flex-wrap items-center justify-between gap-2"
                    onclick={(e) => e.stopPropagation()}
                    onkeydown={(e) => e.stopPropagation()}
                    role="presentation"
                  >
                    <div class="min-w-0 flex-1 max-w-44">
                      <Select
                        ariaLabel={`Role for ${st.name}`}
                        items={STORE_ROLES}
                        value={st.storeRole}
                        onchange={(v) => updateStoreRole(st, v as LocalStoreDTO['storeRole'])}
                        class="h-8 text-xs"
                      />
                    </div>
                    <div class="flex items-center gap-1.5">
                      {#if st.supportsPickup}<Badge tone="neutral">Pickup</Badge>{/if}
                      {#if st.supportsDelivery}<Badge tone="neutral">Delivery</Badge>{/if}
                      {#if stMapsUrl}
                        <a
                          href={stMapsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          class="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface px-2 text-[11px] font-medium text-muted hover:border-primary/40 hover:text-primary transition"
                          title={`Open ${st.name} in Google Maps`}
                          aria-label={`Open ${st.name} in Google Maps`}
                        >
                          <span>Maps</span>
                          <ExternalLink class="h-3 w-3 shrink-0" />
                        </a>
                      {/if}
                      {#if stWebsite}
                        <a
                          href={stWebsite}
                          target="_blank"
                          rel="noopener noreferrer"
                          class="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border bg-surface text-muted hover:border-primary/40 hover:text-primary transition"
                          title={`Visit website: ${stWebsite}`}
                          aria-label={`Visit ${st.name} website`}
                        >
                          <Globe class="h-3.5 w-3.5" />
                        </a>
                      {/if}
                    </div>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </Card>
      </div>
    </div>
  {:else if activeTab === 'lists'}
    <!-- Multi-Store Split Shopping List + Walmart Extension Trigger -->
    <Card
      title={activeList ? `Multi-Store Shopping List: ${activeList.title}` : 'Multi-Store Split Shopping List'}
      subtitle="Optimize items across your Approved Stores, click store deep links, or load your Walmart pickup cart via the Companion Extension."
    >
      {#snippet actions()}
        <div class="flex flex-wrap items-center gap-1.5">
          {#if lists.length > 1}
            <div class="w-full sm:w-48">
              <Select
                ariaLabel="Select shopping list"
                items={listOptions}
                value={selectedListId ?? ''}
                onchange={(v) => (selectedListId = v)}
                class="h-8 text-xs"
              />
            </div>
          {/if}
          <Button size="sm" variant="secondary" disabled={creatingList} onclick={createNewList}>
            <Plus class="h-3.5 w-3.5" /> New List
          </Button>
          <Button size="sm" variant="primary" disabled={!activeList || optimizing} onclick={handleOptimizeHaul}>
            {#if optimizing}
              <Loader2 class="h-3.5 w-3.5 animate-spin" /> Optimizing...
            {:else}
              <Wand2 class="h-3.5 w-3.5" /> Optimize Across Approved Stores
            {/if}
          </Button>
          <Button size="sm" variant="secondary" disabled={!activeList} onclick={triggerWalmartExtension}>
            <Puzzle class="h-3.5 w-3.5 text-primary" /> Load Walmart Cart via Extension
          </Button>
          <a
            href={activeList ? `/groceries?list=${encodeURIComponent(activeList.id)}` : '/groceries'}
            class="inline-flex h-8 items-center gap-1 rounded-lg border border-primary/35 bg-sidebar-accent px-2.5 text-xs font-semibold text-sidebar-accent-fg hover:brightness-95 transition"
          >
            <ShoppingCart class="h-3.5 w-3.5" /> Open Grocery Lists
          </a>
        </div>
      {/snippet}

      <form onsubmit={addListItem} class="mb-4 flex flex-wrap sm:flex-nowrap gap-2 text-xs">
        <input
          type="text"
          bind:value={newItemName}
          placeholder="Add item (name, size, or brand)..."
          class="h-9 w-full sm:w-auto sm:flex-1 min-w-0 rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
        />
        <input
          type="number"
          min="1"
          bind:value={newItemQty}
          class="h-9 flex-1 sm:flex-none sm:w-16 rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg"
          title="Quantity"
          aria-label="Quantity"
        />
        <input
          type="text"
          bind:value={newItemAisle}
          placeholder="Aisle (opt.)"
          class="h-9 flex-1 sm:flex-none sm:w-28 rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg"
        />
        <Button type="submit" size="sm" variant="primary" class="h-9 shrink-0" disabled={!newItemName.trim()}>
          <Plus class="h-4 w-4" /> Add
        </Button>
      </form>

      {#if !activeList || activeList.items.length === 0}
        <div class="py-8 text-center space-y-2 text-xs text-muted">
          <ShoppingCart class="h-7 w-7 mx-auto" />
          <p>Your shopping list is empty. Add items above, pull from your <a href="/meals" class="text-primary font-semibold hover:underline">Meal Planner</a>, or open <a href="/groceries" class="text-primary font-semibold hover:underline">Grocery Lists</a>.</p>
        </div>
      {:else}
        <div class="space-y-4">
          {#each groupedListItems as group (group.storeName)}
            <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-2">
              <div class="flex items-center justify-between border-b border-border pb-2">
                <span class="inline-flex items-center gap-1.5 text-xs font-bold text-fg">
                  <Store class="h-3.5 w-3.5 text-primary" /> {group.storeName}
                </span>
                <Badge tone="neutral">{group.items.length} item{group.items.length === 1 ? '' : 's'}</Badge>
              </div>

              <div class="divide-y divide-border">
                {#each group.items as item (item.id)}
                  {@const deepLink = item.storeItemUrl || buildStoreSearchDeepLink(group.chainSlug, item.name, item.storeSku)}
                  <div class="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0 text-xs">
                    <div class="flex items-center gap-2.5 min-w-0 flex-1">
                      <Switch
                        checked={item.checked}
                        ariaLabel={`Mark ${item.name} checked`}
                        onchange={(next) => setListItemChecked(item, next)}
                        class="shrink-0"
                      />
                      <div class="min-w-0">
                        <p class={`font-medium truncate ${item.checked ? 'line-through text-muted' : 'text-fg'}`}>
                          {item.quantity > 1 ? `${item.quantity}× ` : ''}{item.name}
                        </p>
                        {#if item.aisle || item.notes}
                          <p class="text-[11px] text-muted truncate">{[item.aisle, item.notes].filter(Boolean).join(' · ')}</p>
                        {/if}
                      </div>
                    </div>

                    <div class="flex items-center gap-2 shrink-0">
                      {#if typeof item.estimatedPriceCents === 'number'}
                        <span class="font-semibold text-fg tabular-nums">{formatCents(item.estimatedPriceCents * item.quantity)}</span>
                      {/if}
                      <a
                        href={deepLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        class="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface px-2 text-[11px] font-medium text-primary hover:bg-hover"
                        title="Open Store Deep Link"
                      >
                        Shop <ExternalLink class="h-3 w-3" />
                      </a>
                      <button
                        type="button"
                        onclick={() => deleteListItem(item)}
                        class="text-muted hover:text-danger cursor-pointer"
                        aria-label={`Remove ${item.name}`}
                      >
                        <Trash2 class="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                {/each}
              </div>
            </div>
          {/each}

          <div class="flex items-center justify-between border-t border-border pt-3 text-xs">
            <span class="text-muted">Estimated Open Haul Total</span>
            <span class="text-base font-bold text-primary tabular-nums">{formatCents(totalListCents)}</span>
          </div>
        </div>
      {/if}
    </Card>
  {:else}
    <!-- Weekly Deals & Coupons Board -->
    <Card
      title="Weekly Deals & Coupons"
      subtitle="Circular specials and promo codes from your approved stores, factored into multi-store haul splits"
    >
      {#snippet actions()}
        <div class="flex flex-wrap items-center gap-2">
          {#if scoutRunning}
            <Button
              size="sm"
              variant="ghost"
              disabled={scoutCancelRequested}
              onclick={() => (scoutCancelRequested = true)}
            >
              <X class="h-3.5 w-3.5" /> {scoutCancelRequested ? 'Stopping…' : 'Stop'}
            </Button>
          {/if}
          <Button
            size="sm"
            variant="primary"
            disabled={scoutRunning || approvedStores.length === 0}
            onclick={runDealScout}
            title={approvedStores.length === 0 ? 'Approve stores on the Geo Map tab first' : 'Research current circulars & coupons for your approved stores'}
          >
            {#if scoutRunning}
              <Loader2 class="h-3.5 w-3.5 animate-spin" /> Scouting {scoutDoneCount}/{scoutSteps.length}…
            {:else}
              <Wand2 class="h-3.5 w-3.5" /> AI Scout Weekly Deals
            {/if}
          </Button>
          <Button size="sm" variant="secondary" onclick={() => (addDealOpen = !addDealOpen)}>
            <Plus class="h-3.5 w-3.5" /> Add Deal
          </Button>
        </div>
      {/snippet}

      {#if scoutSteps.length > 0}
        <div class="mb-4 rounded-xl border border-primary/30 bg-surface-raised p-3 space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="flex items-center gap-2 font-semibold text-fg">
              {#if scoutRunning}
                <Loader2 class="h-4 w-4 animate-spin text-primary" /> AI Store Scout researching weekly circulars…
              {:else}
                <Sparkles class="h-4 w-4 text-primary" /> Deal scout complete
              {/if}
            </div>
            <div class="flex items-center gap-2">
              <Badge tone={scoutNewTotal > 0 ? 'success' : 'neutral'}>
                <Tag class="h-3 w-3" /> {scoutNewTotal} new deal{scoutNewTotal === 1 ? '' : 's'}
              </Badge>
              {#if !scoutRunning}
                <button
                  type="button"
                  onclick={() => (scoutSteps = [])}
                  class="text-muted hover:text-fg cursor-pointer"
                  aria-label="Dismiss scout progress"
                >
                  <X class="h-3.5 w-3.5" />
                </button>
              {/if}
            </div>
          </div>

          <div class="h-1.5 w-full overflow-hidden rounded-full bg-border/60">
            <div class="h-full rounded-full bg-primary transition-all duration-500" style={`width:${scoutRunning ? Math.max(4, scoutProgressPct) : 100}%`}></div>
          </div>

          <div class="divide-y divide-border/70 rounded-lg border border-border bg-surface">
            {#each scoutSteps as step (step.storeId)}
              <div class="px-3 py-2 text-xs">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex min-w-0 items-center gap-2">
                    {#if step.status === 'running'}
                      <Loader2 class="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
                    {:else if step.status === 'done'}
                      <CheckCircle2 class="h-3.5 w-3.5 shrink-0 text-success" />
                    {:else if step.status === 'error'}
                      <X class="h-3.5 w-3.5 shrink-0 text-danger" />
                    {:else}
                      <CircleDot class="h-3.5 w-3.5 shrink-0 text-muted" />
                    {/if}
                    <span class="truncate font-medium text-fg">{step.storeName}</span>
                  </div>
                  <span class="shrink-0 tabular-nums text-muted">
                    {#if step.status === 'pending'}
                      Queued
                    {:else if step.status === 'skipped'}
                      Skipped
                    {:else if step.status === 'running'}
                      Searching circular & coupons · {scoutElapsed(step)}
                    {:else if step.status === 'done'}
                      {step.newDeals} new · {scoutElapsed(step)}
                    {:else}
                      Failed · {scoutElapsed(step)}
                    {/if}
                  </span>
                </div>
                {#if step.error}
                  <p class="mt-1 pl-5.5 text-[11px] text-danger">{step.error}</p>
                {:else if step.summary}
                  <p class="mt-1 pl-5.5 text-[11px] text-muted line-clamp-2" title={step.summary}>{step.summary}</p>
                {/if}
              </div>
            {/each}
          </div>
        </div>
      {/if}

      {#if addDealOpen}
        <form onsubmit={handleCreateDeal} class="mb-4 grid grid-cols-1 md:grid-cols-7 gap-2 rounded-xl border border-border bg-surface-raised p-3 text-xs">
          <input required type="text" bind:value={newDeal.title} placeholder="Deal title (product + size)" class="md:col-span-2 h-9 rounded-lg border border-input bg-surface px-2.5 text-fg" />
          <Select ariaLabel="Deal store" placeholder="Select Store..." items={dealStoreOptions} bind:value={newDeal.storeId} />
          <input type="number" step="0.01" min="0" bind:value={newDeal.dealPriceDollars} placeholder="Sale $" class="h-9 rounded-lg border border-input bg-surface px-2.5 text-fg" />
          <input type="number" step="0.01" min="0" bind:value={newDeal.regularPriceDollars} placeholder="Regular $" class="h-9 rounded-lg border border-input bg-surface px-2.5 text-fg" />
          <input type="text" bind:value={newDeal.couponCode} placeholder="Coupon (opt.)" class="h-9 rounded-lg border border-input bg-surface px-2.5 text-fg" />
          <Button type="submit" size="sm" variant="primary" class="h-9">Save Deal</Button>
        </form>
      {/if}

      {#if deals.length === 0}
        <div class="py-10 text-center space-y-2 text-xs text-muted">
          <Tag class="h-7 w-7 mx-auto" />
          {#if approvedStores.length === 0}
            <p>No deals yet. Approve your stores on the Geo Map tab, then run <strong class="text-fg">AI Scout Weekly Deals</strong>.</p>
          {:else if scoutRunning}
            <p>Store Scout is reading this week’s circulars — deals appear here as they are saved.</p>
          {:else}
            <p>
              No active weekly deals saved yet. Run <strong class="text-fg">AI Scout Weekly Deals</strong> to research circulars & coupons for your
              {approvedStores.length} approved store{approvedStores.length === 1 ? '' : 's'}, or add one manually.
            </p>
          {/if}
        </div>
      {:else}
        {#if dealFilterOptions.length > 2}
          <div class="mb-3 flex flex-wrap items-center gap-1.5">
            {#each dealFilterOptions as f (f.id)}
              <button
                type="button"
                onclick={() => (dealStoreFilter = f.id)}
                class={`rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                  dealStoreFilter === f.id
                    ? 'bg-primary text-primary-fg'
                    : 'bg-surface-raised text-muted hover:text-fg border border-border'
                }`}
              >
                {f.label} ({f.count})
              </button>
            {/each}
          </div>
        {/if}
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {#each visibleDeals as deal (deal.id)}
            {@const stName = stores.find((s) => s.id === deal.storeId)?.name ?? deal.storeName ?? 'Unassigned store'}
            {@const ends = formatDealDate(deal.endsAt)}
            {@const host = dealHost(deal.dealUrl)}
            {@const isFresh = scoutFreshIds.has(deal.id)}
            <div class={`rounded-xl border p-3 space-y-1.5 ${isFresh ? 'border-primary/40 bg-sidebar-accent/40' : 'border-border bg-surface-raised'}`}>
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <div class="flex items-center gap-1.5">
                    <p class="text-xs font-bold text-fg truncate" title={deal.title}>{deal.title}</p>
                    {#if isFresh}
                      <Badge tone="primary">New</Badge>
                    {/if}
                  </div>
                  <p class="text-[11px] text-muted truncate">
                    {stName}{#if ends} · ends {ends}{/if}
                  </p>
                </div>
                <button
                  type="button"
                  onclick={() => removeDeal(deal.id)}
                  class="text-muted hover:text-danger cursor-pointer shrink-0"
                  aria-label={`Delete ${deal.title}`}
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
              {#if deal.description}
                <p class="text-[11px] text-muted line-clamp-2">{deal.description}</p>
              {/if}
              <div class="flex items-center justify-between gap-2 text-xs">
                <div class="flex items-baseline gap-1.5 tabular-nums">
                  {#if deal.dealPriceCents !== null}
                    <span class="font-bold text-success">{formatCents(deal.dealPriceCents)}</span>
                  {/if}
                  {#if deal.regularPriceCents !== null}
                    <span class="text-[11px] text-muted line-through">{formatCents(deal.regularPriceCents)}</span>
                  {/if}
                </div>
                <div class="flex items-center gap-2 min-w-0">
                  {#if deal.couponCode}
                    <button
                      type="button"
                      onclick={() => copyText(deal.couponCode!, 'coupon code')}
                      class="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-sidebar-accent px-2 py-0.5 font-mono text-[11px] font-semibold text-sidebar-accent-fg cursor-pointer"
                    >
                      {deal.couponCode} <Copy class="h-3 w-3" />
                    </button>
                  {/if}
                  {#if deal.dealUrl && host}
                    {@const safeDealUrl = sanitizeHref(deal.dealUrl)}
                    {#if safeDealUrl}
                      <a
                        href={safeDealUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        class="inline-flex min-w-0 items-center gap-1 text-[11px] text-primary hover:underline"
                        title={deal.dealUrl}
                      >
                        <span class="truncate max-w-28">{host}</span> <ExternalLink class="h-3 w-3 shrink-0" />
                      </a>
                    {/if}
                  {/if}
                </div>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </Card>
  {/if}
</div>

<!-- Live Streaming Store Discovery & Selection Modal -->
<StoreDiscoveryModal
  bind:open={discoveryModalOpen}
  {home}
  {zipCode}
  {radiusMiles}
  boundary={activeBoundary}
  useAgent={discoveryUseAgent}
  onclose={() => (discoveryModalOpen = false)}
  onPreviewPoint={(pt) => flyTo(pt.lat, pt.lng, 13)}
  onComplete={async (res) => {
    if (res.home) {
      home = { lat: res.home.lat, lng: res.home.lng }
      if (res.home.zipCode) zipCode = res.home.zipCode
      geoDirty = false
      restoredGeoDraft = false
      if (geoDraftKey) clearDraft(geoDraftKey)
    }
    if (res.agentNotes) aiScoutNotes = res.agentNotes
    await loadAll()
  }}
/>

<!-- Walmart Companion Extension Payload Dialog -->
<Dialog
  bind:open={extModalOpen}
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
        <p class="text-muted">No items are currently assigned to Walmart. Click “Optimize Across Approved Stores” first!</p>
      {/if}
    </div>
  {/if}

  {#snippet footer()}
    <Button type="button" size="sm" variant="primary" onclick={() => (extModalOpen = false)}>Done</Button>
  {/snippet}
</Dialog>
