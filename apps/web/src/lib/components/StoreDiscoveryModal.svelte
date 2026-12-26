<script lang="ts">
  import { Badge, Button, Dialog, Select, type SelectOption } from '@meal-plan/ui'
  import {
    Activity,
    AlertTriangle,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Compass,
    ExternalLink,
    Filter,
    Globe,
    Loader2,
    MapPin,
    Sparkles,
    Store,
  } from '@lucide/svelte'
  import {
    api,
    type LocalStoreDTO,
    type ShoppingBoundaryDTO,
    type StoreSuggestionDTO,
  } from '$lib/client/api'
  import { appState } from '$lib/client/state.svelte'
  import { buildGoogleMapsUrl, normalizeSafeHttpUrl } from '$lib/client/store-links'
  import type { GeoPoint } from './StoreGeoMap.svelte'

  interface StepItem {
    id: string
    label: string
    status: 'running' | 'done' | 'error'
    detail: string
    elapsedMs?: number
  }

  interface ActivityItem {
    id: string
    at: number
    kind: 'geo' | 'scan' | 'search' | 'ai_think' | 'store' | 'filter' | 'note' | 'error'
    title: string
    detail: string
    items?: Array<{ label: string; sub?: string; url?: string }>
  }

  interface FilteredPlace {
    name: string
    reason: string
    address?: string | null
    source: string
  }

  interface Props {
    open: boolean
    home: GeoPoint | null
    zipCode: string
    radiusMiles: number
    boundary: ShoppingBoundaryDTO
    useAgent?: boolean
    onclose: () => void
    onPreviewPoint?: (pt: GeoPoint) => void
    onComplete?: (result: {
      addedCount: number
      home?: { lat: number; lng: number; zipCode: string | null }
      agentNotes?: string | null
    }) => void
  }

  let {
    open = $bindable(),
    home,
    zipCode,
    radiusMiles,
    boundary,
    useAgent = false,
    onclose,
    onPreviewPoint,
    onComplete,
  }: Props = $props()

  const STORE_ROLES: SelectOption[] = [
    { value: 'primary', label: 'Primary Grocer' },
    { value: 'bulk', label: 'Bulk Warehouse' },
    { value: 'deals', label: 'Deals / Discount' },
    { value: 'farmers_market', label: 'Farmers Market' },
    { value: 'specialty', label: 'Specialty' },
    { value: 'delivery', label: 'Delivery' },
  ]

  let running = $state(false)
  let startedAt = $state(0)
  let steps = $state<StepItem[]>([])
  let activities = $state<ActivityItem[]>([])
  let filteredPlaces = $state<FilteredPlace[]>([])
  let discovered = $state<StoreSuggestionDTO[]>([])
  let recentKeys = $state<Set<string>>(new Set())
  let selectedKeys = $state<Set<string>>(new Set())
  let roleOverrides = $state<Record<string, LocalStoreDTO['storeRole']>>({})
  let categoryFilter = $state<'all' | 'new' | 'ai' | LocalStoreDTO['storeRole']>('all')
  let activeInspector = $state<'none' | 'activity' | 'filtered'>('none')
  let expandedActivityIds = $state<Set<string>>(new Set())
  let agentNotes = $state<string | null>(null)
  let resolvedHome = $state<{ lat: number; lng: number; zipCode: string | null } | null>(null)
  let errorMsg = $state<string | null>(null)
  let saving = $state(false)
  let abortCtrl: AbortController | null = null

  function keyFor(s: { name: string; latitude: number; longitude: number }): string {
    return `${s.name.toLowerCase()}@${s.latitude.toFixed(4)},${s.longitude.toFixed(4)}`
  }

  function formatRelSec(at: number): string {
    if (!startedAt) return '0.0s'
    return `${Math.max(0, (at - startedAt) / 1000).toFixed(1)}s`
  }

  const selectableDiscovered = $derived(discovered.filter((s) => !s.alreadyApproved))
  const aiFoundCount = $derived(discovered.filter((s) => s.source === 'store-scout').length)

  const sortedDiscovered = $derived(
    [...discovered].sort((a, b) => {
      // Keep AI-found gems prominent right alongside distance-sorted stores
      if (a.source === 'store-scout' && b.source !== 'store-scout') return -1
      if (b.source === 'store-scout' && a.source !== 'store-scout') return 1
      return a.distanceMiles - b.distanceMiles
    }),
  )

  const filteredDiscovered = $derived.by(() => {
    if (categoryFilter === 'all') return sortedDiscovered
    if (categoryFilter === 'new') return sortedDiscovered.filter((s) => !s.existingStoreId)
    if (categoryFilter === 'ai') return sortedDiscovered.filter((s) => s.source === 'store-scout')
    return sortedDiscovered.filter((s) => (roleOverrides[keyFor(s)] ?? s.storeRole) === categoryFilter)
  })

  const selectedList = $derived(discovered.filter((s) => selectedKeys.has(keyFor(s))))
  const activeStep = $derived(steps.find((s) => s.status === 'running') ?? null)

  function toggleSelection(s: StoreSuggestionDTO) {
    if (s.alreadyApproved) return
    const k = keyFor(s)
    const next = new Set(selectedKeys)
    if (next.has(k)) next.delete(k)
    else next.add(k)
    selectedKeys = next
  }

  function selectAllVisible() {
    const next = new Set(selectedKeys)
    for (const s of filteredDiscovered) {
      if (!s.alreadyApproved) next.add(keyFor(s))
    }
    selectedKeys = next
  }

  function clearSelection() {
    selectedKeys = new Set()
  }

  function toggleActivityExpand(id: string) {
    const next = new Set(expandedActivityIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    expandedActivityIds = next
  }

  function upsertStep(incoming: StepItem) {
    const idx = steps.findIndex((s) => s.id === incoming.id)
    if (idx >= 0) {
      steps = steps.map((s, i) => (i === idx ? incoming : s))
    } else {
      steps = [...steps, incoming]
    }
  }

  function markRecent(k: string) {
    const next = new Set(recentKeys)
    next.add(k)
    recentKeys = next
    setTimeout(() => {
      const cleaned = new Set(recentKeys)
      cleaned.delete(k)
      recentKeys = cleaned
    }, 2600)
  }

  async function startStream() {
    abortCtrl?.abort()
    abortCtrl = new AbortController()

    running = true
    startedAt = Date.now()
    steps = []
    activities = []
    filteredPlaces = []
    discovered = []
    recentKeys = new Set()
    selectedKeys = new Set()
    roleOverrides = {}
    categoryFilter = 'all'
    activeInspector = useAgent ? 'activity' : 'none'
    expandedActivityIds = new Set()
    agentNotes = null
    resolvedHome = null
    errorMsg = null

    try {
      const res = await fetch('/api/stores/discover/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        signal: abortCtrl.signal,
        body: JSON.stringify({
          zipCode: zipCode.trim() || null,
          latitude: home?.lat ?? null,
          longitude: home?.lng ?? null,
          maxTravelMiles: radiusMiles,
          boundary,
          useAgent,
        }),
      })

      if (!res.ok || !res.body) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(errBody.error ?? `Discovery failed (HTTP ${res.status})`)
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        let boundaryIdx = buffer.indexOf('\n\n')
        while (boundaryIdx !== -1) {
          const rawEvent = buffer.slice(0, boundaryIdx)
          buffer = buffer.slice(boundaryIdx + 2)
          boundaryIdx = buffer.indexOf('\n\n')

          let eventName = 'message'
          const dataLines: string[] = []
          for (const line of rawEvent.split('\n')) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim()
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
          }
          if (!dataLines.length) continue
          const payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>

          if (eventName === 'step') {
            upsertStep(payload as unknown as StepItem)
          } else if (eventName === 'activity') {
            const act = payload as unknown as ActivityItem
            const existingIdx = activities.findIndex((a) => a.id === act.id)
            if (existingIdx >= 0) {
              activities = activities.map((a, i) => (i === existingIdx ? act : a))
            } else {
              activities = [...activities, act]
            }
            if (act.items && act.items.length > 0 && act.kind === 'search') {
              const nextExp = new Set(expandedActivityIds)
              nextExp.add(act.id)
              expandedActivityIds = nextExp
            }
          } else if (eventName === 'filtered') {
            const fp = payload as unknown as FilteredPlace
            filteredPlaces = [...filteredPlaces, fp]
          } else if (eventName === 'store') {
            const store = payload.store as StoreSuggestionDTO
            const k = keyFor(store)
            if (!discovered.some((d) => keyFor(d) === k)) {
              discovered = [...discovered, store]
              markRecent(k)
              if (
                !store.alreadyApproved &&
                (store.source === 'store-scout' ||
                  store.supportsPickup ||
                  store.supportsDelivery ||
                  store.storeRole === 'bulk' ||
                  store.storeRole === 'deals' ||
                  store.storeRole === 'farmers_market')
              ) {
                const next = new Set(selectedKeys)
                next.add(k)
                selectedKeys = next
              }
            }
          } else if (eventName === 'remove_store') {
            const remName = String(payload.name ?? '').toLowerCase()
            const target = discovered.find((d) => d.name.toLowerCase() === remName)
            if (target) {
              const tk = keyFor(target)
              discovered = discovered.filter((d) => keyFor(d) !== tk)
              const nextSel = new Set(selectedKeys)
              nextSel.delete(tk)
              selectedKeys = nextSel
            }
          } else if (eventName === 'done') {
            if (payload.home) {
              resolvedHome = payload.home as { lat: number; lng: number; zipCode: string | null }
            }
            if (typeof payload.agentNotes === 'string') {
              agentNotes = payload.agentNotes
            }
          } else if (eventName === 'error') {
            errorMsg = String(payload.message ?? 'Discovery failed')
          }
        }
      }
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        errorMsg = err instanceof Error ? err.message : 'Store discovery failed'
      }
    } finally {
      running = false
    }
  }

  let wasOpen = false
  $effect(() => {
    if (open && !wasOpen) {
      wasOpen = true
      void startStream()
    } else if (!open && wasOpen) {
      wasOpen = false
      abortCtrl?.abort()
    }
  })

  async function saveSelectedStores() {
    abortCtrl?.abort()
    if (selectedList.length === 0) {
      onComplete?.({ addedCount: 0, home: resolvedHome ?? undefined, agentNotes })
      open = false
      onclose()
      return
    }

    saving = true
    try {
      let addedCount = 0
      for (const s of selectedList) {
        const chosenRole = roleOverrides[keyFor(s)] ?? s.storeRole
        if (s.existingStoreId) {
          await api.updateStore(s.existingStoreId, { approved: true, storeRole: chosenRole })
          addedCount += 1
        } else {
          await api.createStore({
            name: s.name,
            chainSlug: s.chainSlug,
            storeRole: chosenRole,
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
          addedCount += 1
        }
      }
      appState.pushToast(`Added & approved ${addedCount} store${addedCount === 1 ? '' : 's'}`, 'success')
      onComplete?.({ addedCount, home: resolvedHome ?? undefined, agentNotes })
      open = false
      onclose()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not save selected stores', 'danger')
    } finally {
      saving = false
    }
  }

  function handleClose() {
    abortCtrl?.abort()
    open = false
    onclose()
  }
</script>

<Dialog
  bind:open
  size="xl"
  title={useAgent ? 'AI Store Scout (Map Scan + Web Search)' : 'Map Directory Scan'}
  description={useAgent
    ? 'Scans map directories first, then uses AI web search to find missing local grocers, prune non-food places, and summarize top picks.'
    : 'Fast scan of map directories (supermarkets, markets, warehouse clubs, butchers) inside your zone — no AI web search.'}
  onclose={handleClose}
>
  <div class="space-y-3.5">
    <!-- Live Pipeline Status + Drill-Down Inspector Toggles -->
    <div class="rounded-xl border border-border bg-surface-raised p-3.5 space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex items-center gap-2 min-w-0">
          {#if running}
            <Loader2 class="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
            <span class="font-semibold text-fg truncate">
              {activeStep ? activeStep.detail : 'Scanning selected region...'}
            </span>
          {:else if errorMsg}
            <AlertTriangle class="h-3.5 w-3.5 text-danger shrink-0" />
            <span class="font-semibold text-fg">Scan interrupted — {discovered.length} stores ready</span>
          {:else}
            <CheckCircle2 class="h-3.5 w-3.5 text-success shrink-0" />
            <span class="font-semibold text-fg">Found {discovered.length} grocery &amp; food stores</span>
          {/if}
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onclick={() => (activeInspector = activeInspector === 'activity' ? 'none' : 'activity')}
            title={useAgent
              ? 'Show or hide the step-by-step log of directory sweeps and AI web searches'
              : 'Show or hide the step-by-step log of directory sweeps'}
            aria-expanded={activeInspector === 'activity'}
            class={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
              activeInspector === 'activity'
                ? 'border-primary/60 bg-sidebar-accent text-primary'
                : 'border-border bg-surface text-muted hover:text-fg'
            }`}
          >
            <Activity class="h-3 w-3" />
            Scan Log ({activities.length})
            {#if activeInspector === 'activity'}
              <ChevronDown class="h-3 w-3" />
            {:else}
              <ChevronRight class="h-3 w-3" />
            {/if}
          </button>

          {#if filteredPlaces.length > 0}
            <button
              type="button"
              onclick={() => (activeInspector = activeInspector === 'filtered' ? 'none' : 'filtered')}
              title="Show or hide non-grocery places inside your zone that were automatically skipped"
              aria-expanded={activeInspector === 'filtered'}
              class={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                activeInspector === 'filtered'
                  ? 'border-warning/60 bg-warning/15 text-warning'
                  : 'border-border bg-surface text-muted hover:text-fg'
              }`}
            >
              <Filter class="h-3 w-3" />
              Skipped ({filteredPlaces.length})
              {#if activeInspector === 'filtered'}
                <ChevronDown class="h-3 w-3" />
              {:else}
                <ChevronRight class="h-3 w-3" />
              {/if}
            </button>
          {/if}

          {#if !running}
            <Button size="sm" variant="ghost" onclick={() => startStream()}>Re-scan</Button>
          {/if}
        </div>
      </div>

      <!-- Compact Step Progress -->
      <div class="space-y-1.5">
        {#each steps as step (step.id)}
          <div class="flex items-start gap-2 text-xs">
            <div class="mt-0.5 shrink-0">
              {#if step.status === 'running'}
                <Loader2 class="h-3.5 w-3.5 animate-spin text-primary" />
              {:else if step.status === 'done'}
                <CheckCircle2 class="h-3.5 w-3.5 text-success" />
              {:else}
                <AlertTriangle class="h-3.5 w-3.5 text-danger" />
              {/if}
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center justify-between gap-2">
                <span class="font-semibold text-fg">{step.label}</span>
                {#if typeof step.elapsedMs === 'number'}
                  <span class="text-[10px] text-muted tabular-nums">{(step.elapsedMs / 1000).toFixed(1)}s</span>
                {/if}
              </div>
              <p class="text-[11px] text-muted break-words">{step.detail}</p>
            </div>
          </div>
        {/each}
      </div>

      <!-- Drill-Down Live Activity Inspector -->
      {#if activeInspector === 'activity'}
        <div class="mt-2 rounded-lg border border-border bg-surface p-2.5 space-y-1.5">
          <div class="flex items-center justify-between text-[11px] font-semibold text-fg">
            <span class="flex items-center gap-1.5">
              <Activity class="h-3 w-3 text-primary" /> {useAgent
                ? 'Scan Log (Directory Sweeps & AI Searches)'
                : 'Scan Log (Directory Sweeps)'}
            </span>
            <button
              type="button"
              onclick={() => (activeInspector = 'none')}
              class="text-[10px] text-muted hover:text-fg cursor-pointer"
            >
              Hide
            </button>
          </div>

          {#if activities.length === 0}
            <p class="text-[11px] text-muted py-2">Starting regional scan...</p>
          {:else}
            <div class="max-h-48 overflow-y-auto space-y-1.5 pr-1">
              {#each activities as act (act.id)}
                {@const hasItems = Boolean(act.items && act.items.length > 0)}
                {@const isExpanded = expandedActivityIds.has(act.id)}
                <div class="rounded-md border border-border/70 bg-surface-raised px-2.5 py-1.5 text-[11px]">
                  <div class="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      disabled={!hasItems}
                      onclick={() => hasItems && toggleActivityExpand(act.id)}
                      class="flex items-start gap-1.5 min-w-0 flex-1 text-left cursor-pointer disabled:cursor-default"
                    >
                      <span class="mt-0.5 shrink-0">
                        {#if act.kind === 'search'}
                          <Globe class="h-3 w-3 text-primary" />
                        {:else if act.kind === 'store'}
                          <Sparkles class="h-3 w-3 text-success" />
                        {:else if act.kind === 'filter'}
                          <Filter class="h-3 w-3 text-warning" />
                        {:else if act.kind === 'error'}
                          <AlertTriangle class="h-3 w-3 text-danger" />
                        {:else}
                          <Store class="h-3 w-3 text-muted" />
                        {/if}
                      </span>
                      <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5">
                          <span class="font-semibold text-fg">{act.title}</span>
                          {#if hasItems}
                            {#if isExpanded}
                              <ChevronDown class="h-3 w-3 text-muted" />
                            {:else}
                              <ChevronRight class="h-3 w-3 text-muted" />
                            {/if}
                          {/if}
                        </div>
                        <p class="text-muted break-words">{act.detail}</p>
                      </div>
                    </button>
                    <span class="text-[10px] text-muted tabular-nums shrink-0">{formatRelSec(act.at)}</span>
                  </div>

                  {#if hasItems && isExpanded}
                    <div class="mt-1.5 pl-4 border-l border-border space-y-1">
                      {#each act.items ?? [] as item}
                        <div class="text-[10px] text-fg/85">
                          {#if item.url}
                            <a
                              href={item.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              class="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                            >
                              {item.label} <ExternalLink class="h-2.5 w-2.5" />
                            </a>
                          {:else}
                            <span class="font-medium">{item.label}</span>
                          {/if}
                          {#if item.sub}
                            <p class="text-muted line-clamp-2">{item.sub}</p>
                          {/if}
                        </div>
                      {/each}
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}

      <!-- Drill-Down Filtered Non-Grocery Places Inspector -->
      {#if activeInspector === 'filtered'}
        <div class="mt-2 rounded-lg border border-warning/35 bg-surface p-2.5 space-y-1.5">
          <div class="flex items-center justify-between text-[11px] font-semibold text-fg">
            <span class="flex items-center gap-1.5">
              <Filter class="h-3 w-3 text-warning" /> Skipped Non-Grocery Places Inside Zone ({filteredPlaces.length})
            </span>
            <button
              type="button"
              onclick={() => (activeInspector = 'none')}
              class="text-[10px] text-muted hover:text-fg cursor-pointer"
            >
              Hide
            </button>
          </div>
          <div class="max-h-40 overflow-y-auto divide-y divide-border/60">
            {#each filteredPlaces as fp}
              <div class="py-1.5 flex items-center justify-between gap-2 text-[11px]">
                <div class="min-w-0">
                  <span class="font-medium text-fg">{fp.name}</span>
                  {#if fp.address}
                    <span class="text-muted"> · {fp.address}</span>
                  {/if}
                </div>
                <Badge tone="neutral">{fp.reason}</Badge>
              </div>
            {/each}
          </div>
        </div>
      {/if}
    </div>

    {#if errorMsg}
      <div class="rounded-xl border border-danger/35 bg-danger/10 p-3 text-xs text-danger">
        {errorMsg}
      </div>
    {/if}

    <!-- AI Store Scout Summary -->
    {#if agentNotes}
      <div class="rounded-xl border border-primary/35 bg-sidebar-accent/35 p-3 space-y-1.5 text-xs">
        <div class="flex items-center gap-1.5 font-semibold text-primary">
          <Sparkles class="h-3.5 w-3.5" /> AI Store Scout Recommendations
        </div>
        <div class="whitespace-pre-wrap text-fg/90 leading-relaxed max-h-36 overflow-y-auto text-[11px]">
          {agentNotes}
        </div>
      </div>
    {/if}

    <!-- Live Store Picker -->
    <div class="space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-1.5">
          {#each [
            { id: 'all', label: `All (${discovered.length})` },
            { id: 'new', label: `New (${discovered.filter((s) => !s.existingStoreId).length})` },
            ...(aiFoundCount > 0 ? [{ id: 'ai', label: `AI Found (${aiFoundCount})` }] : []),
            { id: 'primary', label: 'Primary' },
            { id: 'bulk', label: 'Bulk' },
            { id: 'deals', label: 'Deals' },
            { id: 'farmers_market', label: 'Farmers Market' },
            { id: 'specialty', label: 'Specialty' },
          ] as f}
            <button
              type="button"
              onclick={() => (categoryFilter = f.id as typeof categoryFilter)}
              class={`rounded-full px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                categoryFilter === f.id
                  ? 'bg-primary text-primary-fg'
                  : 'bg-surface-raised text-muted hover:text-fg border border-border'
              }`}
            >
              {f.label}
            </button>
          {/each}
        </div>

        {#if selectableDiscovered.length > 0}
          <div class="flex items-center gap-1.5 text-xs">
            <Button size="sm" variant="ghost" onclick={selectAllVisible}>Select All</Button>
            <Button size="sm" variant="ghost" onclick={clearSelection}>Clear</Button>
          </div>
        {/if}
      </div>

      {#if discovered.length === 0 && running}
        <div class="rounded-xl border border-border bg-surface-raised py-10 text-center space-y-2 text-xs text-muted">
          <Compass class="h-7 w-7 mx-auto text-primary animate-pulse" />
          <p class="font-medium text-fg">Scanning your map region for grocery &amp; food stores...</p>
        </div>
      {:else if filteredDiscovered.length === 0}
        <div class="rounded-xl border border-border bg-surface-raised py-8 text-center text-xs text-muted">
          {discovered.length === 0
            ? 'No grocery stores found inside this boundary. Try widening the area.'
            : 'No stores match this filter.'}
        </div>
      {:else}
        <div class="max-h-[340px] overflow-y-auto rounded-xl border border-border bg-surface-raised divide-y divide-border">
          {#each filteredDiscovered as s (keyFor(s))}
            {@const k = keyFor(s)}
            {@const checked = selectedKeys.has(k)}
            {@const isFresh = recentKeys.has(k)}
            {@const mapsUrl = buildGoogleMapsUrl(s)}
            {@const safeWebsite = normalizeSafeHttpUrl(s.websiteUrl)}
            <div
              class={`flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 px-3 py-2.5 text-xs transition ${
                s.alreadyApproved
                  ? 'opacity-70 bg-surface/40'
                  : isFresh
                    ? 'bg-primary/15'
                    : checked
                      ? 'bg-sidebar-accent/35'
                      : 'hover:bg-hover'
              }`}
            >
              <button
                type="button"
                disabled={s.alreadyApproved}
                onclick={() => toggleSelection(s)}
                class="flex items-start gap-2.5 min-w-0 flex-1 text-left cursor-pointer disabled:cursor-default"
              >
                <span
                  class={`mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded border transition ${
                    s.alreadyApproved
                      ? 'border-success bg-success/20 text-success'
                      : checked
                        ? 'border-primary bg-primary text-primary-fg'
                        : 'border-input bg-surface'
                  }`}
                >
                  {#if checked || s.alreadyApproved}
                    <Check class="h-3 w-3" />
                  {/if}
                </span>

                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <Store class="h-3.5 w-3.5 text-primary shrink-0" />
                    <span class="font-bold text-fg truncate">{s.name}</span>
                    <Badge tone="neutral">{s.distanceMiles.toFixed(1)} mi</Badge>
                    {#if s.source === 'store-scout'}
                      <Badge tone="primary">AI Found</Badge>
                    {/if}
                    {#if s.alreadyApproved}
                      <Badge tone="success">Already Approved</Badge>
                    {:else if s.existingStoreId}
                      <Badge tone="warning">Saved</Badge>
                    {/if}
                    {#if s.supportsPickup}<Badge tone="neutral">Pickup</Badge>{/if}
                    {#if s.supportsDelivery}<Badge tone="neutral">Delivery</Badge>{/if}
                  </div>
                  <p
                    class="mt-0.5 text-[11px] text-muted line-clamp-2"
                    title={s.address ?? `${s.latitude.toFixed(4)}, ${s.longitude.toFixed(4)}`}
                  >
                    {s.address ?? `${s.latitude.toFixed(4)}, ${s.longitude.toFixed(4)}`}
                  </p>
                  {#if s.aiReason}
                    <p class="mt-0.5 text-[11px] text-primary/90 truncate">{s.aiReason}</p>
                  {/if}
                </div>
              </button>

              <div class="flex items-center gap-1.5 shrink-0 w-full sm:w-auto justify-end">
                {#if !s.alreadyApproved}
                  <div class="w-36">
                    <Select
                      ariaLabel={`Role for ${s.name}`}
                      items={STORE_ROLES}
                      value={roleOverrides[k] ?? s.storeRole}
                      onchange={(v) => {
                        roleOverrides = { ...roleOverrides, [k]: v as LocalStoreDTO['storeRole'] }
                      }}
                      class="h-8 text-xs"
                    />
                  </div>
                {/if}
                {#if mapsUrl}
                  <a
                    href={mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface px-2 text-[11px] font-medium text-muted hover:border-primary/40 hover:text-primary transition"
                    title={`Open ${s.name} in Google Maps`}
                    aria-label={`Open ${s.name} in Google Maps`}
                  >
                    <span>Maps</span>
                    <ExternalLink class="h-3 w-3 shrink-0" />
                  </a>
                {/if}
                {#if safeWebsite}
                  <a
                    href={safeWebsite}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface text-muted hover:border-primary/40 hover:text-primary transition"
                    title={`Visit website: ${safeWebsite}`}
                    aria-label={`Visit ${s.name} website`}
                  >
                    <Globe class="h-3.5 w-3.5" />
                  </a>
                {/if}
                {#if onPreviewPoint}
                  <button
                    type="button"
                    onclick={() => onPreviewPoint({ lat: s.latitude, lng: s.longitude })}
                    class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface text-muted hover:text-primary cursor-pointer"
                    title="Focus on map"
                    aria-label={`Locate ${s.name} on map`}
                  >
                    <MapPin class="h-3.5 w-3.5" />
                  </button>
                {/if}
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>

  {#snippet footer()}
    <div class="flex w-full flex-wrap items-center justify-between gap-2">
      <span class="text-xs text-muted">
        {#if running}
          <strong class="text-fg">{discovered.length}</strong> stores found so far — you can add selected stores anytime
        {:else}
          <strong class="text-fg">{selectedList.length}</strong> store{selectedList.length === 1 ? '' : 's'} selected to add &amp; approve
        {/if}
      </span>
      <div class="flex items-center gap-2">
        <Button type="button" size="sm" variant="ghost" onclick={handleClose}>Cancel</Button>
        <Button
          type="button"
          size="sm"
          variant="primary"
          disabled={saving || selectedList.length === 0}
          onclick={saveSelectedStores}
        >
          {#if saving}
            <Loader2 class="h-3.5 w-3.5 animate-spin" /> Adding...
          {:else}
            <CheckCircle2 class="h-3.5 w-3.5" /> Add &amp; Approve {selectedList.length} Store{selectedList.length === 1 ? '' : 's'}
          {/if}
        </Button>
      </div>
    </div>
  {/snippet}
</Dialog>
