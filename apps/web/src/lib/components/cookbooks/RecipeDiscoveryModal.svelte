<script lang="ts">
  import { onDestroy } from 'svelte'
  import { sanitizeHref } from '$lib/client/markdown'
  import {
    Badge,
    Button,
    Dialog,
    Select,
    Switch,
    Tabs,
    VoiceInput,
    type SelectOption,
    type TabItem,
  } from '@meal-plan/ui'
  import {
    Activity,
    AlertTriangle,
    BookOpen,
    Check,
    CheckCircle2,
    ChefHat,
    ChevronDown,
    ChevronRight,
    Clock,
    ExternalLink,
    Filter,
    Flame,
    Globe,
    Link2,
    Loader2,
    Package,
    Search,
    Sparkles,
    Square,
    UtensilsCrossed,
  } from '@lucide/svelte'
  import { appState } from '$lib/client/state.svelte'

  /* ==========================================================================
   * Local Self-Contained Types (zero compile dependency on cookbooks-api.ts)
   * ========================================================================== */

  type DiscoveryTab = 'hunt' | 'url'
  type DedupResolution = 'variant' | 'standalone' | 'skip'

  interface StepItem {
    id: string
    step: number
    stage: string
    label: string
    status: 'running' | 'done' | 'error'
    detail?: string
    elapsedMs?: number
  }

  interface ActivityItem {
    id: string
    at: number
    stage: string
    message: string
  }

  interface FilteredHit {
    url: string
    title: string
    reason: string
    stage: string
  }

  interface ParsedIngredient {
    raw?: string
    canonicalName: string
    canonicalKey?: string
    quantity?: number | null
    quantityMax?: number | null
    unit?: string | null
    amountText?: string
    packageSizeText?: string | null
    grams?: number | null
    prepNote?: string | null
    groupName?: string | null
    isOptional?: boolean
    isStaple?: boolean
  }

  interface DedupBadge {
    status: 'new' | 'already_in_family' | 'already_in_global' | 'similar_in_cookbook'
    matchedRecipeId?: string | null
    matchedRecipeTitle?: string | null
    matchedScope?: 'global' | 'household' | null
    similarity?: number | null
  }

  interface PreviewRecipeCard {
    id: string
    origin: 'hunt' | 'url'
    url: string
    sourceName: string
    sourceAuthor: string | null
    title: string
    summary: string | null
    imageUrl: string | null
    servings: number
    prepMinutes: number | null
    cookMinutes: number | null
    totalMinutes: number | null
    effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
    caloriesPerServing: number
    proteinPerServingG: number
    carbsPerServingG: number
    fatPerServingG: number
    fiberPerServingG: number
    sugarPerServingG: number
    saturatedFatPerServingG: number
    sodiumPerServingMg: number
    tags: string[]
    equipmentTags: string[]
    ingredients: ParsedIngredient[]
    rawIngredients: string[]
    stepsJson: string[]
    extractionLayer?: string
    dedupBadge: DedupBadge
    pantryMatchCount?: number
    pantryMatchedKeys?: string[]
  }

  interface CookbookOption {
    id: string
    scope: 'global' | 'household' | 'personal'
    title: string
    isDefault?: boolean
  }

  interface Props {
    open: boolean
    defaultTab?: DiscoveryTab
    defaultCookbookId?: string | null
    onclose: () => void
    onimported?: (recipes: Array<{ id: string; title: string }>, autoMatchJobIds?: string[]) => void
  }

  let {
    open,
    defaultTab = 'hunt',
    defaultCookbookId = null,
    onclose,
    onimported,
  }: Props = $props()

  const TAB_ITEMS: TabItem[] = [
    { value: 'hunt', label: 'Ask AI to Find Recipes' },
    { value: 'url', label: 'Import from URL' },
  ]

  const starterChips = $derived<Array<{
    label: string
    query: string
    usePantry?: boolean
    maxMinutes?: string
    minProtein?: string
  }>>([
    { label: 'High-Protein Lunches', query: 'high protein easy lunch meal prep', minProtein: '35' },
    appState.pantryEnabled
      ? { label: 'Use Expiring Pantry', query: 'quick dinner using pantry staples', usePantry: true }
      : { label: 'Easy Weeknight Staples', query: 'quick weeknight dinner easy ingredients' },
    { label: '≤15m Weeknight Dinners', query: '15 minute healthy weeknight dinner', maxMinutes: '15' },
    { label: 'High-Fiber Meal Prep', query: 'high fiber high protein meal prep bowls' },
  ])

  let activeTab = $state<DiscoveryTab>('hunt')

  // Target cookbook + auto-match store toggle
  let cookbooks = $state<CookbookOption[]>([])
  let selectedCookbookId = $state<string>('')
  let autoMatchStores = $state(true)

  // Tab 1: AI Hunter controls
  let huntQuery = $state('')
  let maxCaloriesStr = $state('')
  let minProteinStr = $state('')
  let maxMinutesStr = $state('')
  let prioritizePantry = $state(false)
  let kidFriendly = $state(false)

  // Tab 1: Stream state
  let hunting = $state(false)
  let huntStartedAt = $state(0)
  let steps = $state<StepItem[]>([])
  let activities = $state<ActivityItem[]>([])
  let filteredHits = $state<FilteredHit[]>([])
  let activeInspector = $state<'none' | 'activity' | 'filtered'>('none')
  let huntStatusMsg = $state<string | null>(null)
  let huntError = $state<string | null>(null)

  // Tab 2: URL Import controls
  let urlsText = $state('')
  let previewingUrls = $state(false)
  let urlPreviewProgress = $state<{ current: number; total: number } | null>(null)
  let urlErrors = $state<Array<{ url: string; error: string }>>([])

  // Shared preview cards & selection
  let cards = $state<PreviewRecipeCard[]>([])
  let recentIds = $state<Set<string>>(new Set())
  let selectedIds = $state<Set<string>>(new Set())
  let dedupChoices = $state<Record<string, DedupResolution>>({})
  let expandedCardIds = $state<Set<string>>(new Set())
  let brokenImageIds = $state<Set<string>>(new Set())
  let importing = $state(false)

  let abortCtrl: AbortController | null = null
  let stepStartedAt = new Map<string, number>()

  const cookbookSelectItems = $derived.by((): SelectOption[] => {
    const writable = cookbooks.filter((c) => c.scope !== 'global')
    if (writable.length === 0) {
      return [{ value: '', label: 'Default Family Cookbook' }]
    }
    return writable.map((c) => ({
      value: c.id,
      label: c.isDefault ? `${c.title} (Default)` : c.title,
    }))
  })

  const visibleCards = $derived(cards.filter((c) => c.origin === activeTab))
  const selectedVisibleCards = $derived(
    visibleCards.filter((c) => selectedIds.has(c.id) && dedupChoices[c.id] !== 'skip'),
  )
  const activeStep = $derived(steps.find((s) => s.status === 'running') ?? null)

  const parsedUrls = $derived(
    urlsText
      .split(/[\n\r]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .slice(0, 5),
  )

  function formatRelSec(at: number): string {
    if (!huntStartedAt) return '0.0s'
    return `${Math.max(0, (at - huntStartedAt) / 1000).toFixed(1)}s`
  }

  function proxyImageUrl(rawUrl: string | null): string | null {
    if (!rawUrl) return null
    return `/api/products/image-proxy?url=${encodeURIComponent(rawUrl)}`
  }

  function hostForUrl(raw: string): string {
    try {
      return new URL(raw).hostname.replace(/^www\./, '')
    } catch {
      return raw
    }
  }

  function markRecent(id: string) {
    const next = new Set(recentIds)
    next.add(id)
    recentIds = next
    setTimeout(() => {
      const cleaned = new Set(recentIds)
      cleaned.delete(id)
      recentIds = cleaned
    }, 2600)
  }

  function markImageBroken(id: string) {
    const next = new Set(brokenImageIds)
    next.add(id)
    brokenImageIds = next
  }

  function toggleCardSelection(card: PreviewRecipeCard) {
    const next = new Set(selectedIds)
    if (next.has(card.id)) {
      next.delete(card.id)
    } else {
      next.add(card.id)
      if (dedupChoices[card.id] === 'skip') {
        dedupChoices = { ...dedupChoices, [card.id]: 'standalone' }
      }
    }
    selectedIds = next
  }

  function setDedupResolution(card: PreviewRecipeCard, mode: DedupResolution) {
    dedupChoices = { ...dedupChoices, [card.id]: mode }
    const next = new Set(selectedIds)
    if (mode === 'skip') {
      next.delete(card.id)
    } else {
      next.add(card.id)
    }
    selectedIds = next
  }

  function toggleExpandCard(id: string) {
    const next = new Set(expandedCardIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    expandedCardIds = next
  }

  function selectAllNew() {
    const next = new Set(selectedIds)
    for (const c of visibleCards) {
      if (c.dedupBadge.status === 'new') {
        next.add(c.id)
      }
    }
    selectedIds = next
  }

  function clearSelection() {
    const next = new Set(selectedIds)
    for (const c of visibleCards) {
      next.delete(c.id)
    }
    selectedIds = next
  }

  function applyStarterChip(chip: (typeof starterChips)[number]) {
    huntQuery = chip.query
    if (appState.pantryEnabled && chip.usePantry !== undefined) prioritizePantry = chip.usePantry
    if (chip.maxMinutes) maxMinutesStr = chip.maxMinutes
    if (chip.minProtein) minProteinStr = chip.minProtein
  }

  function upsertStep(raw: Record<string, unknown>) {
    const stage = String(raw.stage ?? `step-${raw.step ?? steps.length + 1}`)
    const stepNum = typeof raw.step === 'number' ? raw.step : steps.length + 1
    const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label : `Step ${stepNum}`
    const status =
      raw.status === 'done' || raw.status === 'running' || raw.status === 'error'
        ? raw.status
        : 'running'
    const detail = typeof raw.detail === 'string' ? raw.detail : undefined

    if (status === 'running' && !stepStartedAt.has(stage)) {
      stepStartedAt.set(stage, Date.now())
    }
    const elapsedMs =
      status === 'done' && stepStartedAt.has(stage)
        ? Math.max(0, Date.now() - stepStartedAt.get(stage)!)
        : undefined

    const idx = steps.findIndex((s) => s.stage === stage)
    const item: StepItem = { id: stage, step: stepNum, stage, label, status, detail, elapsedMs }
    if (idx >= 0) {
      steps = steps.map((s, i) => (i === idx ? item : s))
    } else {
      steps = [...steps, item]
    }
  }

  function pushActivity(stage: string, message: string) {
    activities = [
      ...activities,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        at: Date.now(),
        stage,
        message,
      },
    ]
  }

  function addPreviewCard(card: PreviewRecipeCard) {
    if (cards.some((c) => c.id === card.id || (c.origin === card.origin && c.url === card.url))) {
      return
    }
    cards = [...cards, card]
    markRecent(card.id)
    if (card.dedupBadge.status === 'new') {
      const next = new Set(selectedIds)
      next.add(card.id)
      selectedIds = next
    } else {
      dedupChoices = {
        ...dedupChoices,
        [card.id]: card.dedupBadge.status === 'similar_in_cookbook' ? 'variant' : 'skip',
      }
      if (card.dedupBadge.status === 'similar_in_cookbook') {
        const next = new Set(selectedIds)
        next.add(card.id)
        selectedIds = next
      }
    }
  }

  async function loadCookbooks() {
    try {
      const res = await fetch('/api/cookbooks?scope=all', { credentials: 'include' })
      if (!res.ok) return
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        cookbooks?: CookbookOption[]
      } | null
      const list = Array.isArray(data?.cookbooks) ? data.cookbooks : []
      cookbooks = list
      const writable = list.filter((c) => c.scope !== 'global')
      if (defaultCookbookId && writable.some((c) => c.id === defaultCookbookId)) {
        selectedCookbookId = defaultCookbookId
      } else if (!selectedCookbookId || !writable.some((c) => c.id === selectedCookbookId)) {
        const def = writable.find((c) => c.isDefault) ?? writable[0]
        selectedCookbookId = def?.id ?? ''
      }
    } catch {
      // Non-fatal: server defaults to household default cookbook when omitted
    }
  }

  /** \r\n-safe SSE stream parser with per-frame try/catch */
  async function consumeSseStream(
    body: ReadableStream<Uint8Array>,
    onFrame: (eventName: string, payload: Record<string, unknown>) => void,
  ) {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    const dispatchRaw = (rawFrame: string) => {
      const trimmed = rawFrame.trim()
      if (!trimmed) return
      let eventName = 'message'
      const dataLines: string[] = []
      for (const rawLine of rawFrame.split('\n')) {
        const line = rawLine.trimEnd()
        if (!line || line.startsWith(':')) continue
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart())
        }
      }
      if (!dataLines.length) return
      try {
        const parsed = JSON.parse(dataLines.join('\n')) as unknown
        if (parsed && typeof parsed === 'object') {
          onFrame(eventName, parsed as Record<string, unknown>)
        }
      } catch {
        // Ignore malformed SSE frame cleanly
      }
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
        let boundaryIdx = buffer.indexOf('\n\n')
        while (boundaryIdx !== -1) {
          const rawFrame = buffer.slice(0, boundaryIdx)
          buffer = buffer.slice(boundaryIdx + 2)
          boundaryIdx = buffer.indexOf('\n\n')
          dispatchRaw(rawFrame)
        }
      }
      const tail = decoder.decode().replace(/\r\n/g, '\n')
      if (tail) buffer += tail
      if (buffer.trim()) dispatchRaw(buffer)
    } finally {
      reader.releaseLock()
    }
  }

  async function startHunt(overrideQuery?: string) {
    const query = (overrideQuery ?? huntQuery).trim()
    if (query.length < 2) {
      huntError = 'Enter at least 2 characters to search for recipes.'
      return
    }
    huntQuery = query

    abortCtrl?.abort()
    abortCtrl = new AbortController()

    hunting = true
    huntStartedAt = Date.now()
    stepStartedAt = new Map()
    steps = []
    activities = []
    filteredHits = []
    huntStatusMsg = null
    huntError = null
    activeInspector = 'none'

    // Replace previous hunt cards while keeping any URL tab previews intact
    cards = cards.filter((c) => c.origin !== 'hunt')
    const keptSelected = new Set<string>()
    for (const c of cards) {
      if (selectedIds.has(c.id)) keptSelected.add(c.id)
    }
    selectedIds = keptSelected

    const maxCalories = maxCaloriesStr.trim() ? Number(maxCaloriesStr) : null
    const minProteinG = minProteinStr.trim() ? Number(minProteinStr) : null
    const maxMinutes = maxMinutesStr.trim() ? Number(maxMinutesStr) : null

    try {
      const res = await fetch('/api/recipes/hunt/stream', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        credentials: 'include',
        signal: abortCtrl.signal,
        body: JSON.stringify({
          query,
          targetCount: 6,
          usePantry: appState.pantryEnabled ? prioritizePantry : false,
          maxCalories: maxCalories && Number.isFinite(maxCalories) && maxCalories >= 50 ? Math.round(maxCalories) : null,
          minProteinG: minProteinG && Number.isFinite(minProteinG) && minProteinG > 0 ? minProteinG : null,
          maxMinutes: maxMinutes && Number.isFinite(maxMinutes) && maxMinutes >= 5 ? Math.round(maxMinutes) : null,
          dietaryTags: kidFriendly ? ['kid-friendly', 'family-friendly'] : undefined,
          memberId: appState.activeMemberId ?? null,
        }),
      })

      if (!res.ok || !res.body) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
        throw new Error(errBody.error ?? errBody.message ?? `Recipe hunt failed (HTTP ${res.status})`)
      }

      await consumeSseStream(res.body, (eventName, payload) => {
        if (eventName === 'step') {
          upsertStep(payload)
          if (typeof payload.label === 'string') {
            pushActivity(
              String(payload.stage ?? 'step'),
              payload.detail ? `${payload.label} — ${String(payload.detail)}` : payload.label,
            )
          }
        } else if (eventName === 'activity') {
          const msg = String(payload.message ?? payload.detail ?? '')
          if (msg) pushActivity(String(payload.stage ?? 'activity'), msg)
        } else if (eventName === 'filtered') {
          const item = (payload.item ?? payload) as unknown as FilteredHit
          if (item && item.url) {
            filteredHits = [...filteredHits, item]
          }
        } else if (eventName === 'recipe') {
          const rawCard = (payload.card ?? payload) as Record<string, unknown>
          if (rawCard && typeof rawCard.title === 'string') {
            const card: PreviewRecipeCard = {
              id: String(rawCard.id ?? `hunt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
              origin: 'hunt',
              url: String(rawCard.url ?? ''),
              sourceName: String(rawCard.sourceName ?? hostForUrl(String(rawCard.url ?? ''))),
              sourceAuthor: typeof rawCard.sourceAuthor === 'string' ? rawCard.sourceAuthor : null,
              title: rawCard.title,
              summary: typeof rawCard.summary === 'string' ? rawCard.summary : null,
              imageUrl: typeof rawCard.imageUrl === 'string' ? rawCard.imageUrl : null,
              servings: Number(rawCard.servings) || 4,
              prepMinutes: typeof rawCard.prepMinutes === 'number' ? rawCard.prepMinutes : null,
              cookMinutes: typeof rawCard.cookMinutes === 'number' ? rawCard.cookMinutes : null,
              totalMinutes: typeof rawCard.totalMinutes === 'number' ? rawCard.totalMinutes : null,
              effortLevel:
                rawCard.effortLevel === 'quick_15' ||
                rawCard.effortLevel === 'weeknight_30' ||
                rawCard.effortLevel === 'batch_prep' ||
                rawCard.effortLevel === 'weekend'
                  ? rawCard.effortLevel
                  : 'weeknight_30',
              caloriesPerServing: Number(rawCard.caloriesPerServing) || 0,
              proteinPerServingG: Number(rawCard.proteinPerServingG) || 0,
              carbsPerServingG: Number(rawCard.carbsPerServingG) || 0,
              fatPerServingG: Number(rawCard.fatPerServingG) || 0,
              fiberPerServingG: Number(rawCard.fiberPerServingG) || 0,
              sugarPerServingG: Number(rawCard.sugarPerServingG) || 0,
              saturatedFatPerServingG: Number(rawCard.saturatedFatPerServingG) || 0,
              sodiumPerServingMg: Number(rawCard.sodiumPerServingMg) || 0,
              tags: Array.isArray(rawCard.tags) ? rawCard.tags.map(String) : [],
              equipmentTags: Array.isArray(rawCard.equipmentTags) ? rawCard.equipmentTags.map(String) : [],
              ingredients: Array.isArray(rawCard.ingredients) ? (rawCard.ingredients as ParsedIngredient[]) : [],
              rawIngredients: Array.isArray(rawCard.rawIngredients) ? rawCard.rawIngredients.map(String) : [],
              stepsJson: Array.isArray(rawCard.stepsJson) ? rawCard.stepsJson.map(String) : [],
              extractionLayer: typeof rawCard.extractionLayer === 'string' ? rawCard.extractionLayer : undefined,
              dedupBadge: (rawCard.dedupBadge as DedupBadge) ?? { status: 'new' },
              pantryMatchCount: Number(rawCard.pantryMatchCount) || 0,
              pantryMatchedKeys: Array.isArray(rawCard.pantryMatchedKeys)
                ? rawCard.pantryMatchedKeys.map(String)
                : [],
            }
            addPreviewCard(card)
          }
        } else if (eventName === 'done') {
          const result = (payload.result ?? payload) as { message?: string }
          if (result?.message) huntStatusMsg = result.message
          steps = steps.map((s) => (s.status === 'running' ? { ...s, status: 'done' } : s))
        } else if (eventName === 'error') {
          huntError = String(payload.message ?? payload.error ?? 'Recipe hunt failed')
        }
      })
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        huntError = err instanceof Error ? err.message : 'Recipe hunt failed'
      }
    } finally {
      hunting = false
    }
  }

  function stopHunt() {
    abortCtrl?.abort()
    hunting = false
  }

  async function previewUrls() {
    const urls = parsedUrls
    if (urls.length === 0 || previewingUrls) return

    abortCtrl?.abort()
    abortCtrl = new AbortController()
    previewingUrls = true
    urlErrors = []
    urlPreviewProgress = { current: 0, total: urls.length }

    // Clear previous URL previews before extracting fresh list
    cards = cards.filter((c) => c.origin !== 'url')

    try {
      for (let i = 0; i < urls.length; i++) {
        if (abortCtrl.signal.aborted) break
        const targetUrl = urls[i]!
        urlPreviewProgress = { current: i + 1, total: urls.length }

        try {
          const res = await fetch('/api/recipes/import-url', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            signal: abortCtrl.signal,
            body: JSON.stringify({
              url: targetUrl,
              previewOnly: true,
              cookbookId: selectedCookbookId || null,
              autoMatchStores,
            }),
          })
          const data = (await res.json().catch(() => ({}))) as {
            ok?: boolean
            error?: string
            finalUrl?: string
            layer?: string
            dedup?: DedupBadge
            draft?: {
              title: string
              summary: string | null
              sourceUrl: string
              sourceName: string | null
              sourceAuthor: string | null
              imageUrl: string | null
              servings: number
              prepMinutes: number | null
              cookMinutes: number | null
              effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
              equipmentTags: string[]
              tags: string[]
              parsedIngredients: ParsedIngredient[]
              stepsJson: string[]
              caloriesPerServing: number
              proteinPerServingG: number
              carbsPerServingG: number
              fatPerServingG: number
              fiberPerServingG: number
              sugarPerServingG: number
              saturatedFatPerServingG: number
              sodiumPerServingMg: number
            }
          }

          if (!res.ok || !data.draft) {
            urlErrors = [
              ...urlErrors,
              { url: targetUrl, error: data.error ?? `Could not extract recipe (HTTP ${res.status})` },
            ]
            continue
          }

          const d = data.draft
          const totalMinutes =
            d.prepMinutes !== null || d.cookMinutes !== null
              ? (d.prepMinutes ?? 0) + (d.cookMinutes ?? 0)
              : null

          const card: PreviewRecipeCard = {
            id: `url-${i}-${Date.now()}`,
            origin: 'url',
            url: data.finalUrl || d.sourceUrl || targetUrl,
            sourceName: d.sourceName || hostForUrl(targetUrl),
            sourceAuthor: d.sourceAuthor,
            title: d.title,
            summary: d.summary,
            imageUrl: d.imageUrl,
            servings: d.servings || 4,
            prepMinutes: d.prepMinutes,
            cookMinutes: d.cookMinutes,
            totalMinutes,
            effortLevel: d.effortLevel ?? 'weeknight_30',
            caloriesPerServing: d.caloriesPerServing ?? 0,
            proteinPerServingG: d.proteinPerServingG ?? 0,
            carbsPerServingG: d.carbsPerServingG ?? 0,
            fatPerServingG: d.fatPerServingG ?? 0,
            fiberPerServingG: d.fiberPerServingG ?? 0,
            sugarPerServingG: d.sugarPerServingG ?? 0,
            saturatedFatPerServingG: d.saturatedFatPerServingG ?? 0,
            sodiumPerServingMg: d.sodiumPerServingMg ?? 0,
            tags: d.tags ?? [],
            equipmentTags: d.equipmentTags ?? [],
            ingredients: d.parsedIngredients ?? [],
            rawIngredients: (d.parsedIngredients ?? []).map(
              (p) => p.raw || `${p.amountText ?? ''} ${p.canonicalName}`.trim(),
            ),
            stepsJson: d.stepsJson ?? [],
            extractionLayer: data.layer,
            dedupBadge: data.dedup ?? { status: 'new' },
            pantryMatchCount: 0,
            pantryMatchedKeys: [],
          }

          addPreviewCard(card)
        } catch (err) {
          if ((err as { name?: string })?.name === 'AbortError') break
          urlErrors = [
            ...urlErrors,
            { url: targetUrl, error: err instanceof Error ? err.message : 'Preview request failed' },
          ]
        }
      }
    } finally {
      previewingUrls = false
      urlPreviewProgress = null
    }
  }

  async function importSelected() {
    if (selectedVisibleCards.length === 0 || importing) return
    abortCtrl?.abort()
    importing = true

    try {
      const payloadRecipes = selectedVisibleCards.map((card) => {
        const resChoice = dedupChoices[card.id]
        const variantNote =
          resChoice === 'variant' && card.dedupBadge.matchedRecipeTitle
            ? `Imported as a variant related to **${card.dedupBadge.matchedRecipeTitle}**.\n\nSource: ${card.sourceName}`
            : undefined

        const ingredients =
          card.ingredients.length > 0
            ? card.ingredients.slice(0, 80).map((i) => ({
                canonicalName: (i.canonicalName || i.raw || 'Ingredient').trim().slice(0, 240) || 'Ingredient',
                canonicalKey: i.canonicalKey ? i.canonicalKey.trim().slice(0, 120) : undefined,
                quantity: typeof i.quantity === 'number' && Number.isFinite(i.quantity) && i.quantity > 0 ? i.quantity : null,
                quantityMax:
                  typeof i.quantityMax === 'number' && Number.isFinite(i.quantityMax) && i.quantityMax > 0
                    ? i.quantityMax
                    : null,
                unit: i.unit ? i.unit.trim().slice(0, 60) : null,
                amountText: (i.amountText || '1').trim().slice(0, 120),
                packageSizeText: i.packageSizeText ? i.packageSizeText.trim().slice(0, 120) : null,
                grams: typeof i.grams === 'number' && Number.isFinite(i.grams) && i.grams >= 0 ? i.grams : null,
                prepNote: i.prepNote ? i.prepNote.trim().slice(0, 240) : null,
                groupName: i.groupName ? i.groupName.trim().slice(0, 120) : null,
                isOptional: Boolean(i.isOptional),
                isStaple: Boolean(i.isStaple),
              }))
            : card.rawIngredients.length > 0
              ? card.rawIngredients
                  .map((s) => s.trim().slice(0, 400))
                  .filter(Boolean)
                  .slice(0, 80)
              : ['1 serving recipe base']

        const clampMinutes = (m: number | null) =>
          typeof m === 'number' && Number.isFinite(m) && m >= 0 ? Math.min(1440, Math.round(m)) : null

        return {
          title: card.title.trim().slice(0, 240) || 'Imported Recipe',
          url: card.url ? card.url.trim().slice(0, 2048) : null,
          sourceName: card.sourceName ? card.sourceName.trim().slice(0, 160) : null,
          sourceAuthor: card.sourceAuthor ? card.sourceAuthor.trim().slice(0, 160) : null,
          summary: card.summary ? card.summary.trim().slice(0, 1000) : null,
          imageUrl: card.imageUrl ? card.imageUrl.trim().slice(0, 2048) : null,
          servings: card.servings > 0 && card.servings <= 100 ? card.servings : 4,
          prepMinutes: clampMinutes(card.prepMinutes),
          cookMinutes: clampMinutes(card.cookMinutes),
          effortLevel: card.effortLevel,
          equipmentTags: card.equipmentTags
            .map((t) => t.trim().slice(0, 60))
            .filter(Boolean)
            .slice(0, 15),
          tags: card.tags
            .map((t) => t.trim().slice(0, 60))
            .filter(Boolean)
            .slice(0, 20),
          ingredients,
          stepsJson: card.stepsJson
            .map((s) => s.trim().slice(0, 2000))
            .filter(Boolean)
            .slice(0, 80),
          ...(variantNote ? { wikiMarkdown: variantNote } : {}),
          caloriesPerServing: Math.max(0, Number(card.caloriesPerServing) || 0),
          proteinPerServingG: Math.max(0, Number(card.proteinPerServingG) || 0),
          carbsPerServingG: Math.max(0, Number(card.carbsPerServingG) || 0),
          fatPerServingG: Math.max(0, Number(card.fatPerServingG) || 0),
          fiberPerServingG: Math.max(0, Number(card.fiberPerServingG) || 0),
          sugarPerServingG: Math.max(0, Number(card.sugarPerServingG) || 0),
          saturatedFatPerServingG: Math.max(0, Number(card.saturatedFatPerServingG) || 0),
          sodiumPerServingMg: Math.max(0, Number(card.sodiumPerServingMg) || 0),
        }
      })

      const res = await fetch('/api/recipes/hunt/import-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          recipes: payloadRecipes,
          cookbookId: selectedCookbookId || null,
          autoMatchStores,
        }),
      })

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        error?: string
        importedCount?: number
        failedCount?: number
        recipes?: Array<{ id: string; title: string }>
        autoMatchTriggered?: boolean
        autoMatchJobIds?: string[]
      }

      if (!res.ok || !data.recipes?.length) {
        throw new Error(data.error ?? `Import failed (HTTP ${res.status})`)
      }

      const count = data.recipes.length
      appState.pushToast(
        `Imported ${count} recipe${count === 1 ? '' : 's'}${data.autoMatchTriggered ? ' — matching local store products in background!' : '!'}`,
        'success',
        5000,
      )

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('mealplan:job-finished', {
            detail: { jobType: 'hunt_recipes', importedCount: count },
          }),
        )
      }

      onimported?.(
        data.recipes.map((r) => ({ id: r.id, title: r.title })),
        data.autoMatchJobIds,
      )
      handleClose()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not import selected recipes', 'danger')
    } finally {
      importing = false
    }
  }

  function handleClose() {
    abortCtrl?.abort()
    hunting = false
    previewingUrls = false
    onclose()
  }

  let wasOpen = false
  $effect(() => {
    if (open && !wasOpen) {
      wasOpen = true
      activeTab = defaultTab
      void loadCookbooks()
    } else if (!open && wasOpen) {
      wasOpen = false
      abortCtrl?.abort()
      hunting = false
      previewingUrls = false
    }
  })

  onDestroy(() => {
    abortCtrl?.abort()
  })
</script>

<Dialog
  {open}
  size="xl"
  title="Discover & Import Recipes"
  description="Ask AI to hunt structured recipes from trusted culinary sources or preview and import directly from recipe URLs."
  onclose={handleClose}
>
  <div class="space-y-4">
    <!-- Top Tabs + Target Cookbook & Auto-Match Bar -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <Tabs
        value={activeTab}
        items={TAB_ITEMS}
        onchange={(v) => (activeTab = v as DiscoveryTab)}
      />

      <div class="flex flex-wrap items-center gap-3 text-xs">
        <div class="flex items-center gap-1.5">
          <BookOpen class="h-3.5 w-3.5 text-primary shrink-0" />
          <div class="w-48">
            <Select
              ariaLabel="Target Family Cookbook"
              items={cookbookSelectItems}
              value={selectedCookbookId}
              onchange={(v) => (selectedCookbookId = v)}
              class="h-8 text-xs"
            />
          </div>
        </div>
        <Switch
          bind:checked={autoMatchStores}
          label='Auto-run "Match to My Local Stores"'
          class="items-center"
        />
      </div>
    </div>

    <!-- ======================================================================
         TAB 1: ASK AI TO FIND RECIPES
         ====================================================================== -->
    {#if activeTab === 'hunt'}
      <div class="rounded-xl border border-border bg-surface-raised p-3.5 space-y-3">
        <!-- Query Input + Hunt CTA -->
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div class="flex-1 min-w-0">
            <VoiceInput
              bind:value={huntQuery}
              sttReady={appState.sttReady}
              disabled={hunting}
              ariaLabel="Describe recipes to find"
              placeholder="e.g. high protein chicken bowls under 30 minutes, no dairy..."
              onsubmit={(val) => startHunt(val)}
            />
          </div>
          {#if hunting}
            <Button type="button" size="md" variant="danger" class="h-10 shrink-0" onclick={stopHunt}>
              <Square class="h-3.5 w-3.5" /> Stop Hunt
            </Button>
          {:else}
            <Button
              type="button"
              size="md"
              variant="primary"
              class="h-10 shrink-0"
              disabled={huntQuery.trim().length < 2}
              onclick={() => startHunt()}
            >
              <Sparkles class="h-4 w-4" /> Hunt Recipes
            </Button>
          {/if}
        </div>

        <!-- Starter Chips -->
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-[11px] font-medium text-muted mr-0.5">Try:</span>
          {#each starterChips as chip (chip.label)}
            <button
              type="button"
              disabled={hunting}
              onclick={() => applyStarterChip(chip)}
              class="rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-fg hover:border-primary/50 hover:bg-hover transition cursor-pointer disabled:opacity-50"
            >
              {chip.label}
            </button>
          {/each}
        </div>

        <!-- Compact Filters -->
        <div class={`grid grid-cols-2 ${appState.pantryEnabled ? 'sm:grid-cols-5' : 'sm:grid-cols-4'} gap-2 pt-1 border-t border-border/70 text-xs`}>
          <label class="space-y-0.5">
            <span class="text-[10px] font-medium text-muted">Max kcal / serv</span>
            <input
              type="number"
              min="100"
              max="2500"
              step="50"
              bind:value={maxCaloriesStr}
              disabled={hunting}
              placeholder="e.g. 600"
              class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg"
            />
          </label>
          <label class="space-y-0.5">
            <span class="text-[10px] font-medium text-muted">Min protein (g)</span>
            <input
              type="number"
              min="0"
              max="150"
              step="5"
              bind:value={minProteinStr}
              disabled={hunting}
              placeholder="e.g. 30"
              class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg"
            />
          </label>
          <label class="space-y-0.5">
            <span class="text-[10px] font-medium text-muted">Max time (min)</span>
            <input
              type="number"
              min="5"
              max="240"
              step="5"
              bind:value={maxMinutesStr}
              disabled={hunting}
              placeholder="e.g. 30"
              class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg"
            />
          </label>
          {#if appState.pantryEnabled}
            <div class="flex items-end">
              <button
                type="button"
                disabled={hunting}
                onclick={() => (prioritizePantry = !prioritizePantry)}
                class={`flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border px-2 text-[11px] font-medium transition cursor-pointer ${
                  prioritizePantry
                    ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg'
                    : 'border-border bg-surface text-muted hover:text-fg'
                }`}
              >
                <Package class="h-3.5 w-3.5" /> Prioritize Pantry
              </button>
            </div>
          {/if}
          <div class="flex items-end">
            <button
              type="button"
              disabled={hunting}
              onclick={() => (kidFriendly = !kidFriendly)}
              class={`flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border px-2 text-[11px] font-medium transition cursor-pointer ${
                kidFriendly
                  ? 'border-success bg-success/15 text-success'
                  : 'border-border bg-surface text-muted hover:text-fg'
              }`}
            >
              <ChefHat class="h-3.5 w-3.5" /> Kid-Friendly
            </button>
          </div>
        </div>
      </div>

      <!-- Live Streaming Progress & Inspectors (StoreDiscoveryModal style) -->
      {#if hunting || steps.length > 0 || huntError}
        <div class="rounded-xl border border-border bg-surface-raised p-3.5 space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="flex items-center gap-2 min-w-0">
              {#if hunting}
                <Loader2 class="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
                <span class="font-semibold text-fg truncate">
                  {activeStep ? activeStep.label : 'Hunting verified recipes...'}
                </span>
              {:else if huntError}
                <AlertTriangle class="h-3.5 w-3.5 text-danger shrink-0" />
                <span class="font-semibold text-fg">Hunt interrupted — {visibleCards.length} recipe{visibleCards.length === 1 ? '' : 's'} ready</span>
              {:else}
                <CheckCircle2 class="h-3.5 w-3.5 text-success shrink-0" />
                <span class="font-semibold text-fg">
                  {huntStatusMsg ?? `Found ${visibleCards.length} verified recipe${visibleCards.length === 1 ? '' : 's'}`}
                </span>
              {/if}
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onclick={() => (activeInspector = activeInspector === 'activity' ? 'none' : 'activity')}
                class={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                  activeInspector === 'activity'
                    ? 'border-primary/60 bg-sidebar-accent text-primary'
                    : 'border-border bg-surface text-muted hover:text-fg'
                }`}
              >
                <Activity class="h-3 w-3" />
                Live Feed ({activities.length})
              </button>

              {#if filteredHits.length > 0}
                <button
                  type="button"
                  onclick={() => (activeInspector = activeInspector === 'filtered' ? 'none' : 'filtered')}
                  class={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                    activeInspector === 'filtered'
                      ? 'border-warning/60 bg-warning/15 text-warning'
                      : 'border-border bg-surface text-muted hover:text-fg'
                  }`}
                >
                  <Filter class="h-3 w-3" />
                  Skipped / Filtered ({filteredHits.length})
                </button>
              {/if}
            </div>
          </div>

          <!-- Compact Step Timeline -->
          {#if steps.length > 0}
            <div class="space-y-1">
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
                      <span class="font-medium text-fg">{step.label}</span>
                      {#if typeof step.elapsedMs === 'number'}
                        <span class="text-[10px] text-muted tabular-nums">{(step.elapsedMs / 1000).toFixed(1)}s</span>
                      {/if}
                    </div>
                    {#if step.detail}
                      <p class="text-[11px] text-muted break-words">{step.detail}</p>
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          {/if}

          <!-- Live Feed Inspector -->
          {#if activeInspector === 'activity'}
            <div class="rounded-lg border border-border bg-surface p-2.5 space-y-1.5">
              <div class="flex items-center justify-between text-[11px] font-semibold text-fg">
                <span class="flex items-center gap-1.5">
                  <Activity class="h-3 w-3 text-primary" /> Real-Time Recipe Hunter Feed
                </span>
                <button
                  type="button"
                  onclick={() => (activeInspector = 'none')}
                  class="text-[10px] text-muted hover:text-fg cursor-pointer"
                >
                  Hide
                </button>
              </div>
              <div class="max-h-40 overflow-y-auto space-y-1 pr-1">
                {#each activities as act (act.id)}
                  <div class="flex items-start justify-between gap-2 rounded-md border border-border/60 bg-surface-raised px-2 py-1 text-[11px]">
                    <span class="text-fg/90 break-words">{act.message}</span>
                    <span class="text-[10px] text-muted tabular-nums shrink-0">{formatRelSec(act.at)}</span>
                  </div>
                {/each}
              </div>
            </div>
          {/if}

          <!-- Skipped / Filtered Inspector -->
          {#if activeInspector === 'filtered'}
            <div class="rounded-lg border border-warning/35 bg-surface p-2.5 space-y-1.5">
              <div class="flex items-center justify-between text-[11px] font-semibold text-fg">
                <span class="flex items-center gap-1.5">
                  <Filter class="h-3 w-3 text-warning" /> Skipped &amp; Filtered Pages ({filteredHits.length})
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
                {#each filteredHits as fh, idx (`${fh.url}-${idx}`)}
                  <div class="py-1.5 flex items-center justify-between gap-2 text-[11px]">
                    <div class="min-w-0 flex-1">
                      <span class="font-medium text-fg truncate block">{fh.title || hostForUrl(fh.url)}</span>
                      <span class="text-[10px] text-muted truncate block">{hostForUrl(fh.url)}</span>
                    </div>
                    <Badge tone="neutral" class="shrink-0">{fh.reason}</Badge>
                  </div>
                {/each}
              </div>
            </div>
          {/if}
        </div>
      {/if}

      {#if huntError}
        <div class="rounded-xl border border-danger/35 bg-danger/10 p-3 text-xs text-danger">
          {huntError}
        </div>
      {/if}
    {:else}
      <!-- ====================================================================
           TAB 2: IMPORT FROM URL (1-5 URLs with Preview + Dedup Check)
           ==================================================================== -->
      <div class="rounded-xl border border-border bg-surface-raised p-3.5 space-y-3 text-xs">
        <div class="space-y-1">
          <div class="flex items-center justify-between gap-2">
            <label for="recipe-discovery-urls" class="font-semibold text-fg flex items-center gap-1.5">
              <Link2 class="h-3.5 w-3.5 text-primary" /> Paste 1–5 Recipe URLs (one per line)
            </label>
            <span class="text-[11px] text-muted tabular-nums">{parsedUrls.length} / 5 URLs</span>
          </div>
          <textarea
            id="recipe-discovery-urls"
            rows={4}
            bind:value={urlsText}
            disabled={previewingUrls}
            placeholder="https://www.seriouseats.com/classic-tuna-salad-sandwich-recipe&#10;https://www.budgetbytes.com/..."
            class="w-full rounded-lg border border-input bg-surface p-2.5 font-mono text-xs text-fg placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          ></textarea>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-[11px] text-muted">
            Uses 5-layer SSRF-safe extraction (JSON-LD → Microdata → Browser → AI) with instant Cookbook dedup check before saving.
          </span>
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={parsedUrls.length === 0 || previewingUrls}
            onclick={previewUrls}
          >
            {#if previewingUrls}
              <Loader2 class="h-3.5 w-3.5 animate-spin" />
              Extracting {urlPreviewProgress?.current ?? 1}/{urlPreviewProgress?.total ?? parsedUrls.length}...
            {:else}
              <Search class="h-3.5 w-3.5" /> Preview {parsedUrls.length || ''} URL{parsedUrls.length === 1 ? '' : 's'}
            {/if}
          </Button>
        </div>

        {#if urlErrors.length > 0}
          <div class="space-y-1 pt-1">
            {#each urlErrors as ue (ue.url)}
              <div class="rounded-lg border border-danger/35 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger flex items-start gap-1.5">
                <AlertTriangle class="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span class="break-all"><strong>{hostForUrl(ue.url)}:</strong> {ue.error}</span>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    <!-- ======================================================================
         STREAMING PREVIEW CARDS LIST (Shared by Tab 1 & Tab 2)
         ====================================================================== -->
    {#if visibleCards.length > 0}
      <div class="space-y-2.5">
        <div class="flex items-center justify-between gap-2 text-xs">
          <span class="font-semibold text-fg">
            Preview Recipes ({visibleCards.length})
          </span>
          <span class="text-[11px] text-muted">
            {selectedVisibleCards.length} selected for import
          </span>
        </div>

        <div class="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
          {#each visibleCards as card (card.id)}
            {@const checked = selectedIds.has(card.id) && dedupChoices[card.id] !== 'skip'}
            {@const isFresh = recentIds.has(card.id)}
            {@const isExpanded = expandedCardIds.has(card.id)}
            {@const hasDedupMatch = card.dedupBadge.status !== 'new'}
            {@const currentDedupMode = dedupChoices[card.id] ?? 'standalone'}
            {@const proxied = proxyImageUrl(card.imageUrl)}
            {@const imgBroken = brokenImageIds.has(card.id)}

            <article
              class={`rounded-xl border p-3 transition ${
                isFresh
                  ? 'border-primary bg-primary/10 shadow-xs'
                  : checked
                    ? 'border-primary/45 bg-sidebar-accent/25'
                    : 'border-border bg-surface-raised'
              }`}
            >
              <div class="flex items-start gap-3">
                <!-- Selection Checkbox -->
                <button
                  type="button"
                  onclick={() => toggleCardSelection(card)}
                  aria-label={`Select ${card.title}`}
                  class={`mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded border transition cursor-pointer ${
                    checked
                      ? 'border-primary bg-primary text-primary-fg'
                      : 'border-input bg-surface hover:border-primary/60'
                  }`}
                >
                  {#if checked}
                    <Check class="h-3.5 w-3.5" />
                  {/if}
                </button>

                <!-- Real Proxied Recipe Photo -->
                <div class="h-18 w-22 shrink-0 overflow-hidden rounded-lg border border-border bg-surface flex items-center justify-center">
                  {#if proxied && !imgBroken}
                    <img
                      src={proxied}
                      alt={card.title}
                      loading="lazy"
                      onerror={() => markImageBroken(card.id)}
                      class="h-full w-full object-cover"
                    />
                  {:else}
                    <UtensilsCrossed class="h-6 w-6 text-muted/60" />
                  {/if}
                </div>

                <!-- Card Details -->
                <div class="min-w-0 flex-1 space-y-1.5">
                  <div class="flex flex-wrap items-start justify-between gap-2">
                    <div class="min-w-0 flex-1">
                      <h4 class="text-sm font-bold text-fg leading-snug break-words">{card.title}</h4>
                      <div class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
                        {#if card.url}
                          {@const safeCardUrl = sanitizeHref(card.url)}
                          {#if safeCardUrl}
                            <a
                              href={safeCardUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              class="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                            >
                              <Globe class="h-3 w-3" /> {card.sourceName || hostForUrl(card.url)}
                              <ExternalLink class="h-2.5 w-2.5" />
                            </a>
                          {:else}
                            <span>{card.sourceName || hostForUrl(card.url)}</span>
                          {/if}
                        {:else}
                          <span>{card.sourceName}</span>
                        {/if}
                        {#if card.sourceAuthor}
                          <span>· by {card.sourceAuthor}</span>
                        {/if}
                        {#if card.extractionLayer}
                          <span class="uppercase text-[9px] tracking-wide opacity-75">· {card.extractionLayer}</span>
                        {/if}
                      </div>
                    </div>

                    <!-- Cookbook Dedup Badge -->
                    <div class="shrink-0">
                      {#if !hasDedupMatch}
                        <Badge tone="success">New Recipe</Badge>
                      {:else}
                        {@const simPct = Math.round((card.dedupBadge.similarity ?? 0.85) * 100)}
                        <Badge tone="warning">
                          {simPct}% match to "{card.dedupBadge.matchedRecipeTitle ?? 'existing recipe'}"
                        </Badge>
                      {/if}
                    </div>
                  </div>

                  <!-- Macro / Time / Ingredients Strip -->
                  <div class="flex flex-wrap items-center gap-2 text-[11px] tabular-nums">
                    {#if card.caloriesPerServing > 0}
                      <span class="inline-flex items-center gap-1 font-semibold text-fg">
                        <Flame class="h-3 w-3 text-warning" /> {Math.round(card.caloriesPerServing)} kcal
                      </span>
                    {/if}
                    {#if card.proteinPerServingG > 0}
                      <span class="font-semibold text-macro-protein">{card.proteinPerServingG}g P</span>
                    {/if}
                    {#if card.totalMinutes}
                      <span class="inline-flex items-center gap-1 text-muted">
                        <Clock class="h-3 w-3" /> {card.totalMinutes}m
                      </span>
                    {/if}
                    <span class="text-muted">
                      {card.ingredients.length || card.rawIngredients.length} ingredients · {card.servings} serv
                    </span>
                    {#if appState.pantryEnabled && (card.pantryMatchCount ?? 0) > 0}
                      <Badge tone="primary">
                        <Package class="h-3 w-3" /> {card.pantryMatchCount} in Pantry
                      </Badge>
                    {/if}
                  </div>

                  <!-- Dedup Resolution Controls when match detected -->
                  {#if hasDedupMatch}
                    <div class="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                      <span class="text-muted">Action:</span>
                      {#each [
                        { value: 'variant', label: 'Import as Variant' },
                        { value: 'standalone', label: 'Standalone' },
                        { value: 'skip', label: 'Skip' },
                      ] as opt (opt.value)}
                        <button
                          type="button"
                          onclick={() => setDedupResolution(card, opt.value as DedupResolution)}
                          class={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                            currentDedupMode === opt.value
                              ? 'border-primary bg-primary text-primary-fg'
                              : 'border-border bg-surface text-muted hover:text-fg'
                          }`}
                        >
                          {opt.label}
                        </button>
                      {/each}
                    </div>
                  {/if}

                  <!-- Expandable Ingredients & Steps Preview -->
                  <div class="pt-0.5">
                    <button
                      type="button"
                      onclick={() => toggleExpandCard(card.id)}
                      class="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline cursor-pointer"
                    >
                      {#if isExpanded}<ChevronDown class="h-3 w-3" />{:else}<ChevronRight class="h-3 w-3" />{/if}
                      {isExpanded ? 'Hide ingredients & steps' : 'Preview ingredients & steps'}
                    </button>

                    {#if isExpanded}
                      <div class="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-border bg-surface p-2.5 text-[11px]">
                        <div class="space-y-1">
                          <p class="font-semibold text-fg">
                            Ingredients ({card.ingredients.length || card.rawIngredients.length})
                          </p>
                          <ul class="list-disc pl-4 space-y-0.5 text-muted max-h-36 overflow-y-auto">
                            {#if card.ingredients.length > 0}
                              {#each card.ingredients as ing, i (`ing-${i}`)}
                                <li>{ing.raw || `${ing.amountText ?? ''} ${ing.canonicalName}`.trim()}</li>
                              {/each}
                            {:else}
                              {#each card.rawIngredients as line, i (`raw-${i}`)}
                                <li>{line}</li>
                              {/each}
                            {/if}
                          </ul>
                        </div>
                        <div class="space-y-1">
                          <p class="font-semibold text-fg">Steps ({card.stepsJson.length})</p>
                          {#if card.stepsJson.length > 0}
                            <ol class="list-decimal pl-4 space-y-1 text-muted max-h-36 overflow-y-auto">
                              {#each card.stepsJson as step, i (`step-${i}`)}
                                <li>{step}</li>
                              {/each}
                            </ol>
                          {:else}
                            <p class="text-muted italic">No instructions extracted — editable after import.</p>
                          {/if}
                        </div>
                      </div>
                    {/if}
                  </div>
                </div>
              </div>
            </article>
          {/each}
        </div>
      </div>
    {:else if hunting}
      <div class="rounded-xl border border-border bg-surface-raised py-10 text-center space-y-2 text-xs text-muted">
        <Sparkles class="h-7 w-7 mx-auto text-primary animate-pulse" />
        <p class="font-medium text-fg">Hunting verified recipes across culinary sites...</p>
        <p class="text-[11px]">Cards stream in live with real photos &amp; Cookbook dedup badges.</p>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <div class="flex w-full flex-wrap items-center justify-between gap-2">
      <div class="flex items-center gap-1.5">
        {#if visibleCards.length > 0}
          <Button type="button" size="sm" variant="ghost" onclick={selectAllNew}>Select All New</Button>
          <Button type="button" size="sm" variant="ghost" onclick={clearSelection}>Clear</Button>
        {:else}
          <span class="text-xs text-muted">
            {activeTab === 'hunt'
              ? 'Search for recipes to stream live preview cards.'
              : 'Paste 1–5 URLs above and click Preview first.'}
          </span>
        {/if}
      </div>

      <div class="flex items-center gap-2">
        <Button type="button" size="sm" variant="ghost" onclick={handleClose}>Close</Button>
        <Button
          type="button"
          size="sm"
          variant="primary"
          disabled={importing || selectedVisibleCards.length === 0}
          onclick={importSelected}
        >
          {#if importing}
            <Loader2 class="h-3.5 w-3.5 animate-spin" /> Importing...
          {:else}
            <CheckCircle2 class="h-3.5 w-3.5" />
            Import {selectedVisibleCards.length} Recipe{selectedVisibleCards.length === 1 ? '' : 's'}
          {/if}
        </Button>
      </div>
    </div>
  {/snippet}
</Dialog>
