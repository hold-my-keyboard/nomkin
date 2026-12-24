<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import type * as LeafletNS from 'leaflet'
  import type { LocalStoreDTO, StoreSuggestionDTO } from '$lib/client/api'

  export type GeoPoint = { lat: number; lng: number }
  export type DrawTool = 'pan' | 'home' | 'polygon' | 'lasso'

  interface Props {
    home: GeoPoint | null
    canEditHome?: boolean
    boundaryMode: 'circle' | 'polygon'
    radiusMiles: number
    polygon: GeoPoint[]
    drawTool: DrawTool
    stores: LocalStoreDTO[]
    searchPreviews?: StoreSuggestionDTO[]
    selectedStoreId?: string | null
    focusPoint?: { lat: number; lng: number; zoom?: number; seq: number } | null
    onHomeChange?: (pt: GeoPoint) => void
    onPolygonChange?: (pts: GeoPoint[]) => void
    onFinishLasso?: (pts: GeoPoint[]) => void
    onUndoPolygon?: () => void
    onClearPolygon?: () => void
    onApplyZone?: () => void
    canUndo?: boolean
    canApply?: boolean
    savingZone?: boolean
    onSelectStore?: (storeId: string) => void
    onToggleApprove?: (store: LocalStoreDTO) => void
    onQuickAddSuggestion?: (suggestion: StoreSuggestionDTO) => void
  }

  let {
    home,
    canEditHome = true,
    boundaryMode,
    radiusMiles,
    polygon,
    drawTool,
    stores,
    searchPreviews = [],
    selectedStoreId = null,
    focusPoint = null,
    onHomeChange,
    onPolygonChange,
    onFinishLasso,
    onUndoPolygon,
    onClearPolygon,
    onApplyZone,
    canUndo = false,
    canApply = false,
    savingZone = false,
    onSelectStore,
    onToggleApprove,
    onQuickAddSuggestion,
  }: Props = $props()

  let containerEl = $state<HTMLDivElement | null>(null)
  let L = $state<typeof LeafletNS | null>(null)
  let map = $state<LeafletNS.Map | null>(null)
  let tileLayer: LeafletNS.TileLayer | null = null
  let homeMarker: LeafletNS.Marker | null = null
  let circleLayer: LeafletNS.Circle | null = null
  let polygonLayer: LeafletNS.Polygon | null = null
  let draftLineLayer: LeafletNS.Polyline | null = null
  let vertexGroup: LeafletNS.LayerGroup | null = null
  let storesGroup: LeafletNS.LayerGroup | null = null
  let previewGroup: LeafletNS.LayerGroup | null = null
  let storeMarkers = new Map<string, LeafletNS.Marker>()
  let themeObserver: MutationObserver | null = null
  let isDark = $state(false)
  let mapStyle = $state<'streets' | 'satellite'>('streets')

  // Freehand lasso live state
  let lassoActive = false
  let lassoPoints: GeoPoint[] = []
  let lassoPolyline: LeafletNS.Polyline | null = null
  let lastFocusSeq = -1
  let hasAutoCentered = false

  function detectDarkTheme(): boolean {
    if (typeof document === 'undefined') return true
    const el = document.documentElement
    if (el.classList.contains('dark')) return true
    if (el.dataset.themeMode === 'dark') return true
    const bg = getComputedStyle(el).getPropertyValue('--mp-bg').trim()
    if (bg.startsWith('#') && bg.length >= 7) {
      const r = parseInt(bg.slice(1, 3), 16)
      const g = parseInt(bg.slice(3, 5), 16)
      const b = parseInt(bg.slice(5, 7), 16)
      return r * 0.299 + g * 0.587 + b * 0.114 < 128
    }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  }

  function escapeHtml(input: string): string {
    return input
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;')
  }

  function simplifyPoints(pts: GeoPoint[], minDelta = 0.0025): GeoPoint[] {
    if (pts.length <= 4) return pts
    const out: GeoPoint[] = [pts[0]!]
    for (let i = 1; i < pts.length; i++) {
      const prev = out[out.length - 1]!
      const cur = pts[i]!
      const dist = Math.hypot(cur.lat - prev.lat, cur.lng - prev.lng)
      if (dist >= minDelta) out.push(cur)
    }
    // Cap at 80 clean vertices
    if (out.length > 80) {
      const step = Math.ceil(out.length / 80)
      return out.filter((_, idx) => idx % step === 0)
    }
    return out
  }

  let labelLayer: LeafletNS.TileLayer | null = null

  function applyTileLayer() {
    if (!L || !map) return
    if (tileLayer) {
      map.removeLayer(tileLayer)
      tileLayer = null
    }
    if (labelLayer) {
      map.removeLayer(labelLayer)
      labelLayer = null
    }

    if (mapStyle === 'satellite') {
      tileLayer = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          attribution: '&copy; Esri &copy; OpenStreetMap',
          maxZoom: 19,
        },
      ).addTo(map)
      labelLayer = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        {
          maxZoom: 19,
          opacity: 0.9,
        },
      ).addTo(map)
      return
    }

    tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map)
  }

  function makePinIcon(kind: 'home' | 'approved' | 'discovered' | 'preview', active = false): LeafletNS.DivIcon {
    const palette =
      kind === 'home'
        ? { bg: '#2563eb', ring: '#93c5fd', inner: '⌂', size: 32 }
        : kind === 'approved'
          ? { bg: '#16a34a', ring: '#86efac', inner: '✓', size: active ? 32 : 26 }
          : kind === 'preview'
            ? { bg: '#0284c7', ring: '#7dd3fc', inner: '+', size: 28 }
            : { bg: '#d97706', ring: '#fde68a', inner: '•', size: active ? 28 : 22 }

    const s = palette.size
    return L!.divIcon({
      className: 'mp-map-pin-wrapper',
      html: `<div style="
        width:${s}px;height:${s}px;border-radius:9999px;
        background:${palette.bg};color:#fff;
        border:2.5px solid ${active ? '#ffffff' : palette.ring};
        box-shadow:0 3px 12px rgba(0,0,0,0.42)${active ? ',0 0 0 4px rgba(34,197,94,0.35)' : ''};
        display:flex;align-items:center;justify-content:center;
        font-weight:700;font-size:${kind === 'home' ? 15 : 13}px;line-height:1;
        transition:transform .15s ease;
      ">${palette.inner}</div>`,
      iconSize: [s, s],
      iconAnchor: [s / 2, s / 2],
      popupAnchor: [0, -(s / 2 + 4)],
    })
  }

  function fitActiveZone(animate = true): boolean {
    if (!L || !map) return false
    if (boundaryMode === 'polygon' && polygonLayer && polygon.length >= 3) {
      const bounds = polygonLayer.getBounds()
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [32, 32], maxZoom: 15, animate })
        return true
      }
    }
    if (boundaryMode === 'circle' && circleLayer) {
      const bounds = circleLayer.getBounds()
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [32, 32], maxZoom: 15, animate })
        return true
      }
    }
    if (home) {
      map.setView([home.lat, home.lng], 13, { animate })
      return true
    }
    return false
  }

  function syncBoundaryLayers() {
    if (!L || !map) return

    if (circleLayer) {
      map.removeLayer(circleLayer)
      circleLayer = null
    }
    if (polygonLayer) {
      map.removeLayer(polygonLayer)
      polygonLayer = null
    }
    if (draftLineLayer) {
      map.removeLayer(draftLineLayer)
      draftLineLayer = null
    }
    vertexGroup?.clearLayers()

    if (boundaryMode === 'circle' && home) {
      circleLayer = L.circle([home.lat, home.lng], {
        radius: Math.max(0.5, radiusMiles) * 1609.34,
        color: '#22c55e',
        weight: 2,
        dashArray: '6 6',
        fillColor: '#22c55e',
        fillOpacity: isDark ? 0.14 : 0.11,
        interactive: false,
      }).addTo(map)
    }

    if (boundaryMode === 'polygon' && polygon.length > 0) {
      const latLngs = polygon.map((p) => [p.lat, p.lng] as [number, number])
      if (latLngs.length >= 3) {
        polygonLayer = L.polygon(latLngs, {
          color: '#22c55e',
          weight: 2.5,
          fillColor: '#22c55e',
          fillOpacity: isDark ? 0.18 : 0.14,
          interactive: false,
        }).addTo(map)
      } else {
        draftLineLayer = L.polyline(latLngs, {
          color: '#22c55e',
          weight: 2.5,
          dashArray: '5 5',
          interactive: false,
        }).addTo(map)
      }

      // Draggable vertex handles when in polygon edit mode (or <= 24 vertices)
      if (vertexGroup && (drawTool === 'polygon' || polygon.length <= 24)) {
        polygon.forEach((pt, idx) => {
          const handle = L!.marker([pt.lat, pt.lng], {
            draggable: true,
            icon: L!.divIcon({
              className: 'mp-vertex-handle',
              html: `<div style="width:12px;height:12px;border-radius:9999px;background:#ffffff;border:2.5px solid #16a34a;box-shadow:0 1px 4px rgba(0,0,0,0.45);cursor:grab;"></div>`,
              iconSize: [12, 12],
              iconAnchor: [6, 6],
            }),
          })
          handle.on('dragend', () => {
            const pos = handle.getLatLng()
            const next = polygon.map((p, i) =>
              i === idx ? { lat: Number(pos.lat.toFixed(6)), lng: Number(pos.lng.toFixed(6)) } : p,
            )
            onPolygonChange?.(next)
          })
          handle.addTo(vertexGroup!)
        })
      }
    }

    if (
      !hasAutoCentered &&
      drawTool !== 'polygon' &&
      ((boundaryMode === 'polygon' && polygon.length >= 3) || Boolean(home))
    ) {
      if (fitActiveZone(false)) {
        hasAutoCentered = true
      }
    }
  }

  function syncHomeMarker() {
    if (!L || !map) return
    if (!home) {
      if (homeMarker) {
        map.removeLayer(homeMarker)
        homeMarker = null
      }
      return
    }
    if (!homeMarker) {
      homeMarker = L.marker([home.lat, home.lng], {
        draggable: canEditHome,
        zIndexOffset: 900,
        icon: makePinIcon('home', true),
      }).addTo(map)
      homeMarker.bindTooltip(
        canEditHome ? 'Home Base (drag to move)' : 'Kitchen Home Base (use Drop Home Pin to move)',
        {
          direction: 'top',
          offset: [0, -14],
        },
      )
      homeMarker.on('dragend', () => {
        const pos = homeMarker!.getLatLng()
        onHomeChange?.({
          lat: Number(pos.lat.toFixed(6)),
          lng: Number(pos.lng.toFixed(6)),
        })
      })
    } else {
      homeMarker.setLatLng([home.lat, home.lng])
      if (canEditHome) {
        homeMarker.dragging?.enable()
      } else {
        homeMarker.dragging?.disable()
      }
      homeMarker.setTooltipContent(
        canEditHome ? 'Home Base (drag to move)' : 'Kitchen Home Base (use Drop Home Pin to move)',
      )
    }
  }

  function syncStoreMarkers() {
    if (!L || !map || !storesGroup) return
    storesGroup.clearLayers()
    storeMarkers.clear()

    for (const st of stores) {
      if (typeof st.latitude !== 'number' || typeof st.longitude !== 'number') continue
      const isSelected = st.id === selectedStoreId
      const marker = L.marker([st.latitude, st.longitude], {
        icon: makePinIcon(st.approved ? 'approved' : 'discovered', isSelected),
        zIndexOffset: st.approved ? 500 : 250,
      })

      const popupEl = document.createElement('div')
      popupEl.style.cssText = 'min-width:190px;font-family:inherit;'
      popupEl.innerHTML = `
        <div style="font-weight:700;font-size:13px;margin-bottom:2px;">${escapeHtml(st.name)}</div>
        <div style="font-size:11px;opacity:0.78;margin-bottom:6px;">
          ${typeof st.distanceMiles === 'number' ? `${st.distanceMiles.toFixed(1)} mi · ` : ''}${escapeHtml(st.address ?? st.chainSlug)}
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <span style="font-size:10px;padding:2px 6px;border-radius:999px;background:${st.approved ? 'rgba(22,163,74,0.18)' : 'rgba(217,119,6,0.18)'};color:${st.approved ? '#16a34a' : '#d97706'};font-weight:600;">
            ${st.approved ? 'Approved' : 'Discovered'}
          </span>
          <button type="button" data-action="toggle-approve" style="font-size:11px;font-weight:600;padding:4px 10px;border-radius:8px;border:none;cursor:pointer;background:${st.approved ? '#334155' : '#16a34a'};color:#fff;">
            ${st.approved ? 'Remove Approval' : 'Approve Store'}
          </button>
        </div>
      `
      const btn = popupEl.querySelector('[data-action="toggle-approve"]')
      btn?.addEventListener('click', (ev) => {
        ev.stopPropagation()
        onToggleApprove?.(st)
      })

      marker.bindPopup(popupEl, { maxWidth: 260 })
      marker.on('click', () => {
        onSelectStore?.(st.id)
      })
      marker.addTo(storesGroup)
      storeMarkers.set(st.id, marker)
    }
  }

  function syncPreviewMarkers() {
    if (!L || !map || !previewGroup) return
    previewGroup.clearLayers()

    for (const s of searchPreviews) {
      if (s.existingStoreId) continue
      const marker = L.marker([s.latitude, s.longitude], {
        icon: makePinIcon('preview', true),
        zIndexOffset: 700,
      })

      const popupEl = document.createElement('div')
      popupEl.style.cssText = 'min-width:190px;font-family:inherit;'
      popupEl.innerHTML = `
        <div style="font-weight:700;font-size:13px;margin-bottom:2px;">${escapeHtml(s.name)}</div>
        <div style="font-size:11px;opacity:0.78;margin-bottom:6px;">
          ${s.distanceMiles ? `${s.distanceMiles.toFixed(1)} mi · ` : ''}${escapeHtml(s.address ?? s.chainSlug)}
        </div>
        <button type="button" data-action="quick-add" style="width:100%;font-size:11px;font-weight:600;padding:5px 10px;border-radius:8px;border:none;cursor:pointer;background:#0284c7;color:#fff;">
          + Add &amp; Approve Store
        </button>
      `
      popupEl.querySelector('[data-action="quick-add"]')?.addEventListener('click', (ev) => {
        ev.stopPropagation()
        onQuickAddSuggestion?.(s)
      })

      marker.bindPopup(popupEl, { maxWidth: 260 })
      marker.addTo(previewGroup)
    }
  }

  onMount(() => {
    let cleanupListeners: (() => void) | null = null
    let destroyed = false

    void (async () => {
      await import('leaflet/dist/leaflet.css')
      const mod = await import('leaflet')
      if (destroyed) return
      L = mod.default ?? mod
      if (!containerEl || !L) return

      isDark = detectDarkTheme()
      const initialCenter: [number, number] = home ? [home.lat, home.lng] : [39.105, -78.185]
      const initialZoom = home ? 11 : 5

      const instance = L.map(containerEl, {
        center: initialCenter,
        zoom: initialZoom,
        zoomControl: true,
      })
      map = instance

      applyTileLayer()
      vertexGroup = L.layerGroup().addTo(instance)
      storesGroup = L.layerGroup().addTo(instance)
      previewGroup = L.layerGroup().addTo(instance)

      instance.on('click', (e: LeafletNS.LeafletMouseEvent) => {
        const pt = { lat: Number(e.latlng.lat.toFixed(6)), lng: Number(e.latlng.lng.toFixed(6)) }
        if (drawTool === 'home') {
          onHomeChange?.(pt)
        } else if (drawTool === 'polygon') {
          onPolygonChange?.([...polygon, pt])
        }
      })

      // Freehand Lasso drawing via pointer events
      const startLasso = (e: MouseEvent | TouchEvent) => {
        if (drawTool !== 'lasso' || !map || !L) return
        const target = e.target as HTMLElement | null
        if (target?.closest('.leaflet-control, .leaflet-popup')) return
        const client = 'touches' in e ? e.touches[0] : e
        if (!client) return
        const rect = containerEl!.getBoundingClientRect()
        const latlng = map.containerPointToLatLng([client.clientX - rect.left, client.clientY - rect.top])
        lassoActive = true
        lassoPoints = [{ lat: Number(latlng.lat.toFixed(6)), lng: Number(latlng.lng.toFixed(6)) }]
        if (lassoPolyline) {
          map.removeLayer(lassoPolyline)
          lassoPolyline = null
        }
        lassoPolyline = L.polyline([[latlng.lat, latlng.lng]], {
          color: '#22c55e',
          weight: 3,
          dashArray: '4 4',
        }).addTo(map)
        e.preventDefault()
      }

      const moveLasso = (e: MouseEvent | TouchEvent) => {
        if (!lassoActive || !map || !lassoPolyline) return
        const client = 'touches' in e ? e.touches[0] : e
        if (!client) return
        const rect = containerEl!.getBoundingClientRect()
        const latlng = map.containerPointToLatLng([client.clientX - rect.left, client.clientY - rect.top])
        const pt = { lat: Number(latlng.lat.toFixed(6)), lng: Number(latlng.lng.toFixed(6)) }
        lassoPoints.push(pt)
        lassoPolyline.addLatLng([pt.lat, pt.lng])
        e.preventDefault()
      }

      const endLasso = () => {
        if (!lassoActive || !map) return
        lassoActive = false
        if (lassoPolyline) {
          map.removeLayer(lassoPolyline)
          lassoPolyline = null
        }
        const simplified = simplifyPoints(lassoPoints)
        lassoPoints = []
        if (simplified.length >= 3) {
          if (onFinishLasso) onFinishLasso(simplified)
          else onPolygonChange?.(simplified)
        }
      }

      containerEl.addEventListener('mousedown', startLasso)
      window.addEventListener('mousemove', moveLasso)
      window.addEventListener('mouseup', endLasso)
      containerEl.addEventListener('touchstart', startLasso, { passive: false })
      window.addEventListener('touchmove', moveLasso, { passive: false })
      window.addEventListener('touchend', endLasso)

      themeObserver = new MutationObserver(() => {
        const nextDark = detectDarkTheme()
        if (nextDark !== isDark) {
          isDark = nextDark
          applyTileLayer()
          syncBoundaryLayers()
        }
      })
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'data-theme', 'data-mode', 'data-theme-mode', 'style'],
      })

      syncHomeMarker()
      syncBoundaryLayers()
      syncStoreMarkers()
      syncPreviewMarkers()

      cleanupListeners = () => {
        containerEl?.removeEventListener('mousedown', startLasso)
        window.removeEventListener('mousemove', moveLasso)
        window.removeEventListener('mouseup', endLasso)
        containerEl?.removeEventListener('touchstart', startLasso)
        window.removeEventListener('touchmove', moveLasso)
        window.removeEventListener('touchend', endLasso)
      }
    })()

    return () => {
      destroyed = true
      cleanupListeners?.()
    }
  })

  // Toggle Leaflet drag vs lasso drawing cursor cleanly
  $effect(() => {
    if (!map) return
    if (drawTool === 'lasso') {
      map.dragging.disable()
      map.doubleClickZoom.disable()
    } else {
      map.dragging.enable()
      map.doubleClickZoom.enable()
    }
  })

  $effect(() => {
    void mapStyle
    applyTileLayer()
  })

  $effect(() => {
    void home?.lat
    void home?.lng
    void canEditHome
    syncHomeMarker()
  })

  $effect(() => {
    void home
    void boundaryMode
    void radiusMiles
    void polygon
    void drawTool
    void isDark
    syncBoundaryLayers()
  })

  $effect(() => {
    void stores
    void selectedStoreId
    syncStoreMarkers()
  })

  $effect(() => {
    void searchPreviews
    syncPreviewMarkers()
  })

  $effect(() => {
    if (!map || !focusPoint || focusPoint.seq === lastFocusSeq) return
    lastFocusSeq = focusPoint.seq
    map.flyTo([focusPoint.lat, focusPoint.lng], focusPoint.zoom ?? Math.max(map.getZoom(), 12), {
      duration: 0.6,
    })
  })

  $effect(() => {
    if (!selectedStoreId || !map) return
    const marker = storeMarkers.get(selectedStoreId)
    if (marker) {
      const pos = marker.getLatLng()
      map.flyTo(pos, Math.max(map.getZoom(), 12), { duration: 0.5 })
      marker.openPopup()
    }
  })

  onDestroy(() => {
    themeObserver?.disconnect()
    map?.remove()
    map = null
  })
</script>

<div
  class={`relative isolate z-0 w-full h-full min-h-[360px] lg:min-h-[540px] rounded-xl overflow-hidden border border-border bg-surface-raised ${
    isDark && mapStyle === 'streets' ? 'mp-osm-dark' : ''
  } ${
    drawTool === 'polygon' || drawTool === 'lasso' || drawTool === 'home' ? 'mp-draw-cursor select-none' : ''
  } ${drawTool === 'lasso' ? 'touch-none' : ''}`}
>
  <div
    bind:this={containerEl}
    class="w-full h-full min-h-[360px] lg:min-h-[540px]"
  ></div>

  <!-- Fit Zone + Map / Satellite Toggle -->
  <div class="absolute top-3 right-3 z-[450] flex items-center gap-1.5">
    {#if (boundaryMode === 'polygon' && polygon.length >= 3) || Boolean(home)}
      <button
        type="button"
        onclick={() => fitActiveZone(true)}
        class="rounded-lg border border-border bg-surface/95 px-2.5 py-1.5 text-[11px] font-semibold text-fg shadow backdrop-blur hover:bg-hover transition cursor-pointer"
        title="Zoom map to fit your selected shopping zone"
      >
        Fit Zone
      </button>
    {/if}
    <div class="flex items-center rounded-lg border border-border bg-surface/95 p-0.5 text-[11px] font-semibold shadow backdrop-blur">
      <button
        type="button"
        onclick={() => (mapStyle = 'streets')}
        class={`rounded-md px-2.5 py-1 transition cursor-pointer ${
          mapStyle === 'streets' ? 'bg-primary text-primary-fg' : 'text-muted hover:text-fg'
        }`}
      >
        Map
      </button>
      <button
        type="button"
        onclick={() => (mapStyle = 'satellite')}
        class={`rounded-md px-2.5 py-1 transition cursor-pointer ${
          mapStyle === 'satellite' ? 'bg-primary text-primary-fg' : 'text-muted hover:text-fg'
        }`}
      >
        Satellite
      </button>
    </div>
  </div>

  <!-- Floating Draw Mode Hint + Finish Controls -->
  {#if drawTool === 'lasso'}
    <div class="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-[450] rounded-full border border-primary/50 bg-surface/95 px-3.5 py-1.5 text-xs font-semibold text-primary shadow-lg backdrop-blur">
      Click &amp; drag to sketch your shopping zone · release to finish
    </div>
  {:else if drawTool === 'polygon'}
    <div class="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-[450] rounded-full border border-primary/50 bg-surface/95 px-3.5 py-1.5 text-xs font-semibold text-primary shadow-lg backdrop-blur">
      Click points to outline your zone · drag white handles · click Apply Zone when ready
    </div>
  {:else if drawTool === 'home'}
    <div class="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-[450] rounded-full border border-primary/50 bg-surface/95 px-3.5 py-1.5 text-xs font-semibold text-primary shadow-lg backdrop-blur">
      Click anywhere on the map to drop your Home Base pin
    </div>
  {/if}

  <!-- Legend -->
  <div class="pointer-events-none absolute bottom-3 left-3 z-[450] flex flex-wrap items-center gap-2.5 rounded-lg border border-border bg-surface/90 px-2.5 py-1.5 text-[11px] text-fg shadow backdrop-blur">
    <span class="inline-flex items-center gap-1"><span class="h-2.5 w-2.5 rounded-full bg-blue-600 inline-block"></span> Home</span>
    <span class="inline-flex items-center gap-1"><span class="h-2.5 w-2.5 rounded-full bg-green-600 inline-block"></span> Approved</span>
    <span class="inline-flex items-center gap-1"><span class="h-2.5 w-2.5 rounded-full bg-amber-600 inline-block"></span> Discovered</span>
    {#if searchPreviews.length > 0}
      <span class="inline-flex items-center gap-1"><span class="h-2.5 w-2.5 rounded-full bg-sky-600 inline-block"></span> Search</span>
    {/if}
  </div>

  <!-- On-Map Draw Controls (Undo / Clear / Apply Zone) -->
  {#if boundaryMode === 'polygon' || canApply}
    <div class="absolute bottom-3 right-3 z-[450] flex items-center gap-1.5 rounded-xl border border-border bg-surface/95 p-1.5 shadow-xl backdrop-blur">
      {#if boundaryMode === 'polygon'}
        <button
          type="button"
          disabled={!canUndo}
          onclick={() => onUndoPolygon?.()}
          class="rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 text-xs font-semibold text-fg hover:bg-hover disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
        >
          Undo
        </button>
        <button
          type="button"
          disabled={polygon.length === 0}
          onclick={() => onClearPolygon?.()}
          class="rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 text-xs font-semibold text-danger hover:bg-danger/10 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
        >
          Clear
        </button>
      {/if}
      {#if canApply || drawTool === 'polygon' || drawTool === 'lasso'}
        <button
          type="button"
          disabled={savingZone || (boundaryMode === 'polygon' && polygon.length < 3)}
          onclick={() => onApplyZone?.()}
          class="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-fg hover:opacity-90 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
        >
          {savingZone ? 'Saving...' : 'Apply Zone'}
        </button>
      {/if}
    </div>
  {/if}
</div>

<style>
  :global(.mp-draw-cursor .leaflet-container) {
    cursor: crosshair !important;
  }
  :global(.mp-osm-dark .leaflet-tile-pane) {
    filter: invert(100%) hue-rotate(180deg) brightness(92%) contrast(92%) saturate(85%);
  }
  :global(.leaflet-popup-content-wrapper) {
    background: var(--mp-surface, #18181b) !important;
    color: var(--mp-fg, #f4f4f5) !important;
    border: 1px solid var(--mp-border, #27272a);
    border-radius: 12px !important;
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.35) !important;
  }
  :global(.leaflet-popup-tip) {
    background: var(--mp-surface, #18181b) !important;
  }
  :global(.mp-map-pin-wrapper),
  :global(.mp-vertex-handle) {
    background: transparent !important;
    border: none !important;
  }
</style>
