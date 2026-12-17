<script lang="ts">
  import { onDestroy } from 'svelte'
  import { Badge, Button, Dialog, Select, type SelectOption } from '@meal-plan/ui'
  import {
    Activity,
    AlertTriangle,
    BookOpen,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Eye,
    FolderTree,
    GitBranch,
    Globe,
    Loader2,
    Lock,
    Plus,
    RefreshCw,
    ShieldCheck,
    Sparkles,
  } from '@lucide/svelte'
  import { appState } from '$lib/client/state.svelte'
  import MarkdownView from '$lib/components/MarkdownView.svelte'

  /* ==========================================================================
   * Local Self-Contained Types (zero compile dependency on cookbooks-api.ts)
   * ========================================================================== */

  type PromoteDecision = 'new_canonical' | 'linked_variant' | 'wiki_merge'

  interface StepItem {
    id: string
    step: number
    stage: string
    label: string
    status: 'pending' | 'running' | 'done' | 'error'
    detail?: string
    elapsedMs?: number
  }

  interface ActivityItem {
    id: string
    at: number
    stage: string
    message: string
  }

  interface CanonicalPreviewIngredient {
    sourceIngredientId: string | null
    sortOrder: number
    groupName: string | null
    originalName: string
    canonicalName: string
    canonicalKey: string
    quantity: number | null
    quantityMax: number | null
    unit: string | null
    amountText: string
    packageSizeText: string | null
    grams: number | null
    prepNote: string | null
    isOptional: boolean
    isStaple: boolean
    wasBrandStripped: boolean
    strippedProductId: string | null
    strippedProductLabel: string | null
    fallbackCalories: number
    fallbackProteinG: number
    fallbackCarbsG: number
    fallbackFatG: number
    fallbackFiberG: number
    fallbackSugarG: number
    fallbackAddedSugarG: number
    fallbackSaturatedFatG: number
    fallbackSodiumMg: number
    fallbackSource: string
  }

  interface UnresolvedIngredientWarning {
    sourceIngredientId: string | null
    canonicalName: string
    canonicalKey: string
    reason: 'zero_calories' | 'missing_grams' | 'zero_calories_and_missing_grams'
    message: string
  }

  interface StrippedPrivateItem {
    kind: 'member_tweaks' | 'local_product_binding' | 'source_food_log' | 'household_scope'
    label: string
    detail: string
  }

  interface PromotionScoreResult {
    exactFingerprintMatch: boolean
    exactAnchorMatch: boolean
    weightedJaccard: number
    anchorOverlap: number
    titleSimilarity: number
    combinedScore: number
    suggestedAction: PromoteDecision
    sharedKeys: string[]
    addedKeys: string[]
    missingKeys: string[]
  }

  interface PromotionCandidateMatch {
    recipeId: string
    title: string
    slug: string | null
    dishFamilyId: string | null
    dishFamilyName: string | null
    canonicalRecipeId: string | null
    currentRevision: number
    imageUrl: string | null
    servings: number
    caloriesPerServing: number
    proteinPerServingG: number
    carbsPerServingG: number
    fatPerServingG: number
    fiberPerServingG: number
    macroDelta: {
      calories: number
      proteinG: number
      carbsG: number
      fatG: number
      fiberG: number
    }
    score: PromotionScoreResult
    retrievedVia?: string[]
  }

  interface DishFamilyOption {
    id: string
    parentId: string | null
    nodeKind: 'category' | 'dish_family'
    slug: string
    path: string
    depth: number
    name: string
    aliases: string[]
  }

  interface PromoteAnalysisResult {
    ok: true
    sourceRecipeId: string
    sourceTitle: string
    variantDisplayName: string
    isEmptyGlobalCatalog: boolean
    allowVariantOrWikiMerge: boolean
    verdict: 'distinct_dish' | 'variant' | 'same_recipe_wiki_tip'
    recommendedAction: PromoteDecision
    matchedCanonicalRecipeId: string | null
    matchedCanonicalTitle: string | null
    suggestedDishFamilyId: string | null
    suggestedDishFamilyName: string | null
    suggestedDishFamilyPath: string | null
    variantDiffSummary: string | null
    suggestedWikiTip: string | null
    rationale: string
    confidence: number
    usedAiJudge: boolean
    globalPreview: {
      canonicalTitle: string
      summary: string | null
      servings: number
      prepMinutes: number | null
      cookMinutes: number | null
      effortLevel: string
      equipmentTags: string[]
      tags: string[]
      allergens: string[]
      stepsJson: string[]
      wikiMarkdown: string
      ingredients: CanonicalPreviewIngredient[]
      strippedPrivateItems: StrippedPrivateItem[]
      strippedLocalProductCount: number
      perServingMacros: {
        calories: number
        proteinG: number
        carbsG: number
        fatG: number
        fiberG: number
        sugarG: number
        addedSugarG: number
        saturatedFatG: number
        sodiumMg: number
      }
    }
    unresolvedWarnings: UnresolvedIngredientWarning[]
    candidates: PromotionCandidateMatch[]
    dishFamilies: DishFamilyOption[]
  }

  interface Props {
    open: boolean
    recipeId: string | null
    recipeTitle?: string
    onclose: () => void
    onpromoted?: (result: { mode: string; globalRecipeId?: string }) => void
  }

  let { open, recipeId, recipeTitle = '', onclose, onpromoted }: Props = $props()

  const DEFAULT_STEPS: StepItem[] = [
    {
      id: 'normalize',
      step: 1,
      stage: 'normalize',
      label: 'Normalizing ingredients & stripping store locks',
      status: 'pending',
    },
    {
      id: 'retrieve',
      step: 2,
      stage: 'retrieve',
      label: 'Scanning Global Cookbook for duplicates & dish families',
      status: 'pending',
    },
    {
      id: 'judge',
      step: 3,
      stage: 'judge',
      label: 'Generating category & variant diff',
      status: 'pending',
    },
  ]

  let running = $state(false)
  let startedAt = $state(0)
  let steps = $state<StepItem[]>(DEFAULT_STEPS.map((s) => ({ ...s })))
  let activities = $state<ActivityItem[]>([])
  let feedOpen = $state(false)
  let errorMsg = $state<string | null>(null)
  let conflictMsg = $state<string | null>(null)
  let analysis = $state<PromoteAnalysisResult | null>(null)

  // Dish families (from GET /api/dish-families + analysis)
  let dishFamilies = $state<DishFamilyOption[]>([])
  let selectedDishFamilyId = $state<string>('')
  let showNewFamilyForm = $state(false)
  let newFamilyName = $state('')
  let newFamilyParentId = $state('')
  let creatingFamily = $state(false)

  // User editable decision state
  let decision = $state<PromoteDecision>('new_canonical')
  let selectedCandidateId = $state<string>('')
  let canonicalTitle = $state('')
  let variantDisplayName = $state('')
  let variantDiffSummary = $state('')
  let wikiTipMarkdown = $state('')
  let showWikiPreview = $state(false)
  let committing = $state(false)

  let abortCtrl: AbortController | null = null
  let stepStartedAt = new Map<string, number>()

  const hasCandidates = $derived((analysis?.candidates.length ?? 0) > 0)
  const activeStep = $derived(steps.find((s) => s.status === 'running') ?? null)
  const selectedCandidate = $derived.by(() => {
    if (!analysis?.candidates.length) return null
    return (
      analysis.candidates.find((c) => c.recipeId === selectedCandidateId) ??
      analysis.candidates[0] ??
      null
    )
  })

  const dishFamilySelectItems = $derived.by((): SelectOption[] => {
    const sorted = [...dishFamilies].sort((a, b) => a.path.localeCompare(b.path))
    return [
      { value: '', label: 'Uncategorized (optional)' },
      ...sorted.map((f) => ({
        value: f.id,
        label: f.depth > 0 ? `${'— '.repeat(Math.min(f.depth, 3))}${f.name}` : f.name,
      })),
    ]
  })

  const parentCategorySelectItems = $derived.by((): SelectOption[] => {
    const categories = dishFamilies
      .filter((f) => f.nodeKind === 'category' || f.depth === 0)
      .sort((a, b) => a.name.localeCompare(b.name))
    return [
      { value: '', label: 'Top-level Category' },
      ...categories.map((c) => ({ value: c.id, label: c.name })),
    ]
  })

  const canCommit = $derived.by(() => {
    if (!analysis || running || committing) return false
    if (decision === 'new_canonical') return canonicalTitle.trim().length > 0
    if (decision === 'linked_variant') {
      return hasCandidates && Boolean(selectedCandidate) && (variantDisplayName.trim().length > 0 || canonicalTitle.trim().length > 0)
    }
    if (decision === 'wiki_merge') {
      return hasCandidates && Boolean(selectedCandidate) && wikiTipMarkdown.trim().length > 0
    }
    return false
  })

  function formatRelSec(at: number): string {
    if (!startedAt) return '0.0s'
    return `${Math.max(0, (at - startedAt) / 1000).toFixed(1)}s`
  }

  function formatKeyLabel(key: string): string {
    return key.replace(/_/g, ' ')
  }

  function formatDelta(val: number, unit: string): string {
    const rounded = Math.round(val * 10) / 10
    const sign = rounded > 0 ? '+' : ''
    return `${sign}${rounded}${unit}`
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

    const idx = steps.findIndex((s) => s.stage === stage || s.step === stepNum)
    const nextItem: StepItem = {
      id: stage,
      step: stepNum,
      stage,
      label,
      status,
      detail,
      elapsedMs,
    }
    if (idx >= 0) {
      steps = steps.map((s, i) => (i === idx ? { ...s, ...nextItem } : s))
    } else {
      steps = [...steps, nextItem]
    }
  }

  function applyAnalysis(res: PromoteAnalysisResult, preserveEdits = false) {
    analysis = res
    if (Array.isArray(res.dishFamilies) && res.dishFamilies.length > 0) {
      mergeDishFamilies(res.dishFamilies)
    }

    if (!preserveEdits) {
      canonicalTitle = res.globalPreview.canonicalTitle || res.sourceTitle
      variantDisplayName = res.variantDisplayName || res.sourceTitle
      selectedDishFamilyId = res.suggestedDishFamilyId ?? ''
      variantDiffSummary = res.variantDiffSummary ?? ''
      wikiTipMarkdown =
        res.suggestedWikiTip?.trim() ||
        `### Variation Note (${res.variantDisplayName || res.sourceTitle})\n${res.globalPreview.wikiMarkdown?.trim() || 'Describe what makes this preparation shine.'}`
    }

    if (res.candidates.length === 0) {
      // Day-1 Empty Global Guard: force New Canonical
      decision = 'new_canonical'
      selectedCandidateId = ''
    } else {
      const preferredId =
        (preserveEdits && selectedCandidateId && res.candidates.some((c) => c.recipeId === selectedCandidateId)
          ? selectedCandidateId
          : null) ??
        res.matchedCanonicalRecipeId ??
        res.candidates[0]!.recipeId
      selectedCandidateId = preferredId
      if (!preserveEdits) {
        decision = res.recommendedAction
      }
    }
  }

  function mergeDishFamilies(incoming: DishFamilyOption[]) {
    const byId = new Map<string, DishFamilyOption>()
    for (const f of dishFamilies) byId.set(f.id, f)
    for (const f of incoming) byId.set(f.id, f)
    dishFamilies = [...byId.values()]
  }

  async function loadDishFamilies() {
    try {
      const res = await fetch('/api/dish-families', { credentials: 'include' })
      if (!res.ok) return
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean
        families?: DishFamilyOption[]
      } | null
      if (data?.families && Array.isArray(data.families)) {
        mergeDishFamilies(data.families)
      }
    } catch {
      // Non-fatal: analysis stream also supplies dishFamilies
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
        // Resilient per-frame parse guard — ignore malformed SSE data frame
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

  async function startAnalysis(preserveEdits = false) {
    if (!recipeId) return
    abortCtrl?.abort()
    abortCtrl = new AbortController()

    running = true
    startedAt = Date.now()
    stepStartedAt = new Map()
    steps = DEFAULT_STEPS.map((s) => ({ ...s }))
    activities = []
    errorMsg = null
    conflictMsg = null
    if (!preserveEdits) {
      analysis = null
      showNewFamilyForm = false
      showWikiPreview = false
    }

    void loadDishFamilies()

    try {
      const res = await fetch(`/api/recipes/${encodeURIComponent(recipeId)}/promote/analyze/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        credentials: 'include',
        signal: abortCtrl.signal,
        body: JSON.stringify({}),
      })

      if (!res.ok || !res.body) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string; message?: string }
        throw new Error(errBody.error ?? errBody.message ?? `Analysis failed (HTTP ${res.status})`)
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
        } else if (eventName === 'analysis') {
          const result = (payload.result ?? payload) as unknown as PromoteAnalysisResult
          if (result && result.globalPreview) {
            applyAnalysis(result, preserveEdits)
          }
        } else if (eventName === 'done') {
          const maybeAnalysis = (payload.analysis ?? payload.result) as PromoteAnalysisResult | undefined
          if (maybeAnalysis && maybeAnalysis.globalPreview && !analysis) {
            applyAnalysis(maybeAnalysis, preserveEdits)
          }
          steps = steps.map((s) => (s.status === 'running' || s.status === 'pending' ? { ...s, status: 'done' } : s))
        } else if (eventName === 'error') {
          errorMsg = String(payload.message ?? payload.error ?? 'Promotion analysis failed')
          steps = steps.map((s) => (s.status === 'running' ? { ...s, status: 'error' } : s))
        }
      })
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        errorMsg = err instanceof Error ? err.message : 'Promotion analysis failed'
        steps = steps.map((s) => (s.status === 'running' ? { ...s, status: 'error' } : s))
      }
    } finally {
      running = false
    }
  }

  async function handleCreateDishFamily(e: SubmitEvent) {
    e.preventDefault()
    const trimmed = newFamilyName.trim()
    if (!trimmed || creatingFamily) return
    creatingFamily = true
    try {
      const res = await fetch('/api/dish-families', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: trimmed,
          parentId: newFamilyParentId || null,
          nodeKind: newFamilyParentId ? 'dish_family' : 'category',
        }),
      })
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        family?: DishFamilyOption
        error?: string
      }
      if (!res.ok || !payload.family) {
        throw new Error(payload.error ?? `Could not create dish family (HTTP ${res.status})`)
      }
      mergeDishFamilies([payload.family])
      selectedDishFamilyId = payload.family.id
      newFamilyName = ''
      newFamilyParentId = ''
      showNewFamilyForm = false
      appState.pushToast(`Created Dish Family "${payload.family.name}"`, 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not create dish family', 'danger')
    } finally {
      creatingFamily = false
    }
  }

  async function commitPromotion() {
    if (!recipeId || !analysis || !canCommit) return
    committing = true
    errorMsg = null
    conflictMsg = null

    try {
      const target = selectedCandidate
      const sanitizedIngredients = (analysis.globalPreview.ingredients ?? []).map((ing, idx) => ({
        sourceIngredientId: ing.sourceIngredientId ?? null,
        sortOrder: typeof ing.sortOrder === 'number' && ing.sortOrder >= 0 ? Math.round(ing.sortOrder) : idx,
        groupName: ing.groupName ? ing.groupName.trim().slice(0, 120) : null,
        canonicalName: (ing.canonicalName || ing.originalName || 'Ingredient').trim().slice(0, 240),
        canonicalKey: ing.canonicalKey ? ing.canonicalKey.trim().slice(0, 120) : undefined,
        quantity: typeof ing.quantity === 'number' && Number.isFinite(ing.quantity) && ing.quantity > 0 ? ing.quantity : null,
        quantityMax:
          typeof ing.quantityMax === 'number' && Number.isFinite(ing.quantityMax) && ing.quantityMax > 0
            ? ing.quantityMax
            : null,
        unit: ing.unit ? ing.unit.trim().slice(0, 60) : null,
        amountText: (ing.amountText || '1').trim().slice(0, 120),
        packageSizeText: ing.packageSizeText ? ing.packageSizeText.trim().slice(0, 120) : null,
        grams: typeof ing.grams === 'number' && Number.isFinite(ing.grams) && ing.grams >= 0 ? ing.grams : null,
        prepNote: ing.prepNote ? ing.prepNote.trim().slice(0, 240) : null,
        isOptional: Boolean(ing.isOptional),
        isStaple: Boolean(ing.isStaple),
        fallbackCalories: Math.max(0, Number(ing.fallbackCalories) || 0),
        fallbackProteinG: Math.max(0, Number(ing.fallbackProteinG) || 0),
        fallbackCarbsG: Math.max(0, Number(ing.fallbackCarbsG) || 0),
        fallbackFatG: Math.max(0, Number(ing.fallbackFatG) || 0),
        fallbackFiberG: Math.max(0, Number(ing.fallbackFiberG) || 0),
        fallbackSugarG: Math.max(0, Number(ing.fallbackSugarG) || 0),
        fallbackAddedSugarG: Math.max(0, Number(ing.fallbackAddedSugarG) || 0),
        fallbackSaturatedFatG: Math.max(0, Number(ing.fallbackSaturatedFatG) || 0),
        fallbackSodiumMg: Math.max(0, Number(ing.fallbackSodiumMg) || 0),
        fallbackSource: ing.fallbackSource ? ing.fallbackSource.trim().slice(0, 120) : null,
      }))

      const bodyPayload: Record<string, unknown> = {
        decision,
        dishFamilyId: selectedDishFamilyId || null,
        decisionReason: analysis.rationale ? analysis.rationale.trim().slice(0, 800) : null,
        matchedCandidates: analysis.candidates ?? [],
      }

      if (decision === 'new_canonical') {
        bodyPayload.canonicalTitle = canonicalTitle.trim().slice(0, 240)
        bodyPayload.summary = analysis.globalPreview.summary ? analysis.globalPreview.summary.trim().slice(0, 1000) : null
        bodyPayload.wikiMarkdown = (analysis.globalPreview.wikiMarkdown ?? '').slice(0, 40_000)
        bodyPayload.ingredients = sanitizedIngredients
      } else if (decision === 'linked_variant' && target) {
        bodyPayload.targetGlobalRecipeId = target.recipeId
        bodyPayload.canonicalTitle = (variantDisplayName.trim() || canonicalTitle.trim()).slice(0, 240)
        bodyPayload.variantDiffSummary = variantDiffSummary.trim() ? variantDiffSummary.trim().slice(0, 400) : null
        bodyPayload.summary = analysis.globalPreview.summary ? analysis.globalPreview.summary.trim().slice(0, 1000) : null
        bodyPayload.wikiMarkdown = (analysis.globalPreview.wikiMarkdown ?? '').slice(0, 40_000)
        bodyPayload.ingredients = sanitizedIngredients
      } else if (decision === 'wiki_merge' && target) {
        bodyPayload.targetGlobalRecipeId = target.recipeId
        bodyPayload.expectedRevision = target.currentRevision
        bodyPayload.wikiTipMarkdown = wikiTipMarkdown.trim().slice(0, 12_000)
      }

      const res = await fetch(`/api/recipes/${encodeURIComponent(recipeId)}/promote/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(bodyPayload),
      })

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        code?: string
        error?: string
        decision?: string
        globalRecipe?: { id: string; title: string }
        clonedBindingsCount?: number
        mergedRevisionNumber?: number
      }

      if (res.status === 409 || data.code === 'REVISION_CONFLICT') {
        conflictMsg =
          data.error ??
          'The target Global recipe was edited by someone else while you were reviewing. Reload the latest revision to merge safely.'
        return
      }

      if (!res.ok || data.ok === false) {
        throw new Error(data.error ?? `Promotion failed (HTTP ${res.status})`)
      }

      const globalRecipeId = data.globalRecipe?.id
      const toastText =
        decision === 'wiki_merge'
          ? `Contributed Wiki Tip (rev #${data.mergedRevisionNumber ?? 'new'}) to Global Cookbook!`
          : decision === 'linked_variant'
            ? `Published "${data.globalRecipe?.title ?? variantDisplayName}" as a Global Variant!`
            : `Published "${data.globalRecipe?.title ?? canonicalTitle}" to Global Official Cookbook!`

      appState.pushToast(toastText, 'success', 5000)

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('mealplan:job-finished', {
            detail: { jobType: 'promote_recipe', entityId: globalRecipeId ?? recipeId },
          }),
        )
      }

      onpromoted?.({ mode: decision, globalRecipeId })
      handleClose()
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to commit promotion'
      appState.pushToast(errorMsg, 'danger')
    } finally {
      committing = false
    }
  }

  function handleClose() {
    abortCtrl?.abort()
    onclose()
  }

  let lastOpenedKey = ''
  $effect(() => {
    const key = open && recipeId ? recipeId : ''
    if (key && key !== lastOpenedKey) {
      lastOpenedKey = key
      void startAnalysis(false)
    } else if (!open && lastOpenedKey) {
      lastOpenedKey = ''
      abortCtrl?.abort()
    }
  })

  onDestroy(() => {
    abortCtrl?.abort()
  })
</script>

<Dialog
  {open}
  size="xl"
  title={recipeTitle ? `Promote "${recipeTitle}" to Global Official Cookbook` : 'Promote to Global Official Cookbook'}
  description="Publishes a clean, brand-free Global copy while keeping your Family recipe, store bindings & member tweaks strictly private."
  onclose={handleClose}
>
  <div class="space-y-4">
    <!-- Stage 1: Live 3-Step SSE Pipeline Card -->
    <div class="rounded-xl border border-border bg-surface-raised p-3.5 space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex items-center gap-2 min-w-0">
          {#if running}
            <Loader2 class="h-3.5 w-3.5 animate-spin text-primary shrink-0" />
            <span class="font-semibold text-fg truncate">
              {activeStep ? activeStep.label : 'Analyzing recipe for Global Cookbook...'}
            </span>
          {:else if errorMsg}
            <AlertTriangle class="h-3.5 w-3.5 text-danger shrink-0" />
            <span class="font-semibold text-fg">Analysis interrupted</span>
          {:else if analysis}
            <CheckCircle2 class="h-3.5 w-3.5 text-success shrink-0" />
            <span class="font-semibold text-fg">
              {analysis.isEmptyGlobalCatalog || !hasCandidates
                ? 'Ready to publish as New Global Canonical Recipe'
                : `Found ${analysis.candidates.length} Global match${analysis.candidates.length === 1 ? '' : 'es'} to compare`}
            </span>
            {#if analysis.usedAiJudge}
              <Badge tone="primary"><Sparkles class="h-3 w-3" /> AI Canonicalizer</Badge>
            {/if}
          {:else}
            <Globe class="h-3.5 w-3.5 text-muted shrink-0" />
            <span class="font-semibold text-fg">Preparing promotion analysis...</span>
          {/if}
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onclick={() => (feedOpen = !feedOpen)}
            class={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
              feedOpen
                ? 'border-primary/60 bg-sidebar-accent text-primary'
                : 'border-border bg-surface text-muted hover:text-fg'
            }`}
          >
            <Activity class="h-3 w-3" />
            Live Feed ({activities.length})
            {#if feedOpen}<ChevronDown class="h-3 w-3" />{:else}<ChevronRight class="h-3 w-3" />{/if}
          </button>

          {#if !running && recipeId}
            <Button type="button" size="sm" variant="ghost" onclick={() => startAnalysis(false)}>
              <RefreshCw class="h-3 w-3" /> Re-analyze
            </Button>
          {/if}
        </div>
      </div>

      <!-- 3-Step Progress Timeline -->
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {#each steps as step (step.id)}
          <div
            class={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-xs transition ${
              step.status === 'running'
                ? 'border-primary/40 bg-sidebar-accent/35'
                : step.status === 'done'
                  ? 'border-success/25 bg-surface'
                  : step.status === 'error'
                    ? 'border-danger/35 bg-danger/5'
                    : 'border-border/70 bg-surface/60 opacity-75'
            }`}
          >
            <div class="mt-0.5 shrink-0">
              {#if step.status === 'running'}
                <Loader2 class="h-3.5 w-3.5 animate-spin text-primary" />
              {:else if step.status === 'done'}
                <CheckCircle2 class="h-3.5 w-3.5 text-success" />
              {:else if step.status === 'error'}
                <AlertTriangle class="h-3.5 w-3.5 text-danger" />
              {:else}
                <span class="flex h-3.5 w-3.5 items-center justify-center rounded-full border border-border text-[9px] font-bold text-muted">
                  {step.step}
                </span>
              {/if}
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center justify-between gap-1">
                <span class="font-semibold text-fg leading-snug">{step.label}</span>
                {#if typeof step.elapsedMs === 'number'}
                  <span class="text-[10px] text-muted tabular-nums shrink-0">{(step.elapsedMs / 1000).toFixed(1)}s</span>
                {/if}
              </div>
              {#if step.detail}
                <p class="mt-0.5 text-[11px] text-muted line-clamp-2">{step.detail}</p>
              {/if}
            </div>
          </div>
        {/each}
      </div>

      <!-- Collapsible Live Feed -->
      {#if feedOpen}
        <div class="rounded-lg border border-border bg-surface p-2.5 space-y-1.5">
          <div class="flex items-center justify-between text-[11px] font-semibold text-fg">
            <span class="flex items-center gap-1.5">
              <Activity class="h-3 w-3 text-primary" /> Live Canonicalizer Feed
            </span>
            <button
              type="button"
              onclick={() => (feedOpen = false)}
              class="text-[10px] text-muted hover:text-fg cursor-pointer"
            >
              Hide
            </button>
          </div>
          {#if activities.length === 0}
            <p class="text-[11px] text-muted py-1">Waiting for stream events...</p>
          {:else}
            <div class="max-h-36 overflow-y-auto space-y-1 pr-1">
              {#each activities as act (act.id)}
                <div class="flex items-start justify-between gap-2 rounded-md border border-border/60 bg-surface-raised px-2 py-1 text-[11px]">
                  <span class="text-fg/90 break-words">{act.message}</span>
                  <span class="text-[10px] text-muted tabular-nums shrink-0">{formatRelSec(act.at)}</span>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/if}
    </div>

    {#if errorMsg}
      <div class="rounded-xl border border-danger/35 bg-danger/10 p-3 text-xs text-danger flex items-start gap-2">
        <AlertTriangle class="h-4 w-4 shrink-0 mt-0.5" />
        <div class="min-w-0 flex-1">{errorMsg}</div>
      </div>
    {/if}

    {#if conflictMsg}
      <div class="rounded-xl border border-warning/45 bg-warning/10 p-3 text-xs text-fg flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-start gap-2 min-w-0 flex-1">
          <AlertTriangle class="h-4 w-4 text-warning shrink-0 mt-0.5" />
          <div>
            <p class="font-semibold">Wiki Revision Conflict (HTTP 409)</p>
            <p class="text-muted mt-0.5">{conflictMsg}</p>
          </div>
        </div>
        <Button type="button" size="sm" variant="secondary" onclick={() => startAnalysis(true)} disabled={running}>
          <RefreshCw class="h-3.5 w-3.5" /> Reload Latest Revision
        </Button>
      </div>
    {/if}

    <!-- Stage 2: Visual Decision View -->
    {#if analysis}
      <!-- Unresolved 0 kcal / missing gram weight warning banner -->
      {#if (analysis.unresolvedWarnings ?? []).length > 0}
        {@const warnings = analysis.unresolvedWarnings ?? []}
        <div class="rounded-xl border border-warning/40 bg-warning/10 p-3 space-y-1.5 text-xs">
          <div class="flex items-center gap-1.5 font-semibold text-fg">
            <AlertTriangle class="h-4 w-4 text-warning shrink-0" />
            <span>
              {warnings.length} ingredient{warnings.length === 1 ? '' : 's'} missing fallback calories or gram weights
            </span>
          </div>
          <ul class="list-disc pl-5 space-y-0.5 text-[11px] text-muted">
            {#each warnings as warn, idx (`${warn.canonicalKey}-${warn.reason}-${idx}`)}
              <li>{warn.message}</li>
            {/each}
          </ul>
        </div>
      {/if}

      <!-- Day-1 Empty Global Banner -->
      {#if !hasCandidates}
        <div class="rounded-xl border border-primary/30 bg-sidebar-accent/35 p-3 text-xs flex items-start gap-2.5">
          <Sparkles class="h-4 w-4 text-primary shrink-0 mt-0.5" />
          <div class="min-w-0">
            <p class="font-semibold text-fg">
              {analysis.isEmptyGlobalCatalog
                ? 'First recipe in the Global Official Cookbook!'
                : 'No existing Global match found — distinct new dish'}
            </p>
            <p class="text-[11px] text-muted mt-0.5">
              {analysis.rationale} Variant linking and Wiki Tip merging are automatically disabled until matching Global recipes exist.
            </p>
          </div>
        </div>
      {/if}

      <!-- Editable Global Canonical Title, Variant Display Name & Category / Dish Family -->
      <div class="rounded-xl border border-border bg-surface-raised p-3.5 space-y-3 text-xs">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label class="space-y-1">
            <span class="font-medium text-fg flex items-center justify-between gap-2">
              <span>Global Canonical Title</span>
              <span class="text-[10px] font-normal text-muted">Brand &amp; owner stripped</span>
            </span>
            <input
              type="text"
              bind:value={canonicalTitle}
              placeholder="e.g. Tuna & Hard-Boiled Egg Salad Sandwich"
              class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </label>

          <label class="space-y-1">
            <span class="font-medium text-fg flex items-center justify-between gap-2">
              <span>Variant Display Name</span>
              <span class="text-[10px] font-normal text-muted">Used if linking as named variant</span>
            </span>
            <input
              type="text"
              bind:value={variantDisplayName}
              placeholder="e.g. Ryan's Tuna Fish Sandwich #1"
              class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </label>
        </div>

        <!-- Category & Dish Family Selector + Inline Creator -->
        <div class="space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-medium text-fg flex items-center gap-1.5">
              <FolderTree class="h-3.5 w-3.5 text-primary" /> Category &amp; Dish Family
              {#if analysis.suggestedDishFamilyName}
                <Badge tone="primary">Suggested: {analysis.suggestedDishFamilyName}</Badge>
              {/if}
            </span>
            <button
              type="button"
              onclick={() => (showNewFamilyForm = !showNewFamilyForm)}
              class="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline cursor-pointer"
            >
              <Plus class="h-3 w-3" /> {showNewFamilyForm ? 'Cancel New Family' : '+ New Dish Family'}
            </button>
          </div>

          <Select
            ariaLabel="Category & Dish Family"
            items={dishFamilySelectItems}
            value={selectedDishFamilyId}
            onchange={(v) => (selectedDishFamilyId = v)}
          />

          {#if showNewFamilyForm}
            <form
              onsubmit={handleCreateDishFamily}
              class="rounded-lg border border-primary/30 bg-surface p-2.5 grid grid-cols-1 sm:grid-cols-12 gap-2 items-end"
            >
              <label class="sm:col-span-5 space-y-1">
                <span class="text-[11px] text-muted">New Dish Family Name</span>
                <input
                  required
                  type="text"
                  bind:value={newFamilyName}
                  placeholder="e.g. Tuna Fish Meals"
                  class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg"
                />
              </label>
              <div class="sm:col-span-5 space-y-1">
                <span class="text-[11px] text-muted block">Parent Category</span>
                <Select
                  ariaLabel="Parent Category"
                  items={parentCategorySelectItems}
                  value={newFamilyParentId}
                  onchange={(v) => (newFamilyParentId = v)}
                  class="h-8 text-xs"
                />
              </div>
              <div class="sm:col-span-2">
                <Button
                  type="submit"
                  size="sm"
                  variant="primary"
                  class="w-full h-8"
                  disabled={creatingFamily || !newFamilyName.trim()}
                >
                  {#if creatingFamily}<Loader2 class="h-3 w-3 animate-spin" />{:else}<Plus class="h-3 w-3" />{/if}
                  Create
                </Button>
              </div>
            </form>
          {/if}
        </div>
      </div>

      <!-- Ranked Top Global Matches Panel -->
      {#if hasCandidates}
        <div class="rounded-xl border border-border bg-surface-raised p-3.5 space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-xs font-semibold text-fg flex items-center gap-1.5">
              <GitBranch class="h-3.5 w-3.5 text-primary" /> Ranked Top Global Matches ({analysis.candidates.length})
            </h3>
            <span class="text-[11px] text-muted">Select a target match if linking a variant or merging a Wiki tip</span>
          </div>

          <div class="space-y-2 max-h-56 overflow-y-auto pr-1">
            {#each analysis.candidates as cand (cand.recipeId)}
              {@const isSelected = selectedCandidate?.recipeId === cand.recipeId}
              {@const overlapPct = Math.round(cand.score.combinedScore * 100)}
              <button
                type="button"
                onclick={() => (selectedCandidateId = cand.recipeId)}
                class={`w-full rounded-xl border p-3 text-left transition cursor-pointer ${
                  isSelected
                    ? 'border-primary bg-sidebar-accent/35 shadow-2xs'
                    : 'border-border bg-surface hover:bg-hover'
                }`}
              >
                <div class="flex flex-wrap items-start justify-between gap-2">
                  <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="text-xs font-bold text-fg">{cand.title}</span>
                      <Badge tone={overlapPct >= 80 ? 'warning' : overlapPct >= 55 ? 'primary' : 'neutral'}>
                        {overlapPct}% match
                      </Badge>
                      {#if cand.dishFamilyName}
                        <Badge tone="neutral">{cand.dishFamilyName}</Badge>
                      {/if}
                      <span class="text-[10px] text-muted tabular-nums">rev #{cand.currentRevision}</span>
                    </div>
                    <p class="mt-1 text-[11px] text-muted tabular-nums">
                      Global: {cand.caloriesPerServing} kcal · {cand.proteinPerServingG}g P · {cand.carbsPerServingG}g C · {cand.fatPerServingG}g F
                      <span class="mx-1">·</span>
                      Delta:
                      <strong class="text-fg">{formatDelta(cand.macroDelta.calories, ' kcal')}</strong>,
                      <strong class="text-fg">{formatDelta(cand.macroDelta.proteinG, 'g P')}</strong>
                    </p>
                  </div>
                  {#if isSelected}
                    <Badge tone="primary">Selected Target</Badge>
                  {/if}
                </div>

                <!-- Ingredient Diff Chips -->
                {#if cand.score.sharedKeys.length > 0 || cand.score.addedKeys.length > 0 || cand.score.missingKeys.length > 0}
                  <div class="mt-2 flex flex-wrap gap-1 text-[10px]">
                    {#each cand.score.sharedKeys.slice(0, 6) as k}
                      <span class="rounded-full border border-border bg-surface-raised px-2 py-0.5 text-muted">
                        = {formatKeyLabel(k)}
                      </span>
                    {/each}
                    {#each cand.score.addedKeys.slice(0, 5) as k}
                      <span class="rounded-full border border-success/35 bg-success/10 px-2 py-0.5 text-success font-medium">
                        + {formatKeyLabel(k)}
                      </span>
                    {/each}
                    {#each cand.score.missingKeys.slice(0, 5) as k}
                      <span class="rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 text-warning font-medium">
                        - {formatKeyLabel(k)}
                      </span>
                    {/each}
                  </div>
                {/if}
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <!-- 3 Clear Radio Action Cards -->
      <div class="space-y-2">
        <h3 class="text-xs font-semibold text-fg">Choose Promotion Action</h3>
        <div class="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          <!-- Option 1: Publish New Canonical -->
          <label
            class={`flex flex-col gap-1.5 rounded-xl border p-3 text-xs transition cursor-pointer ${
              decision === 'new_canonical'
                ? 'border-primary bg-sidebar-accent/40 ring-1 ring-primary/30'
                : 'border-border bg-surface-raised hover:bg-hover'
            }`}
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <input
                  type="radio"
                  name="promote-decision"
                  value="new_canonical"
                  checked={decision === 'new_canonical'}
                  onchange={() => (decision = 'new_canonical')}
                  class="accent-primary"
                />
                <span class="font-bold text-fg">Publish New Canonical</span>
              </div>
              {#if analysis.recommendedAction === 'new_canonical'}
                <Badge tone="success">Recommended</Badge>
              {/if}
            </div>
            <p class="text-[11px] text-muted leading-relaxed pl-5">
              Creates a brand-new standalone Global Official recipe under its Dish Family with brand-free ingredients.
            </p>
          </label>

          <!-- Option 2: Link as Named Variant -->
          <label
            class={`flex flex-col gap-1.5 rounded-xl border p-3 text-xs transition ${
              !hasCandidates
                ? 'border-border/60 bg-surface/50 opacity-50 cursor-not-allowed'
                : decision === 'linked_variant'
                  ? 'border-primary bg-sidebar-accent/40 ring-1 ring-primary/30 cursor-pointer'
                  : 'border-border bg-surface-raised hover:bg-hover cursor-pointer'
            }`}
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <input
                  type="radio"
                  name="promote-decision"
                  value="linked_variant"
                  disabled={!hasCandidates}
                  checked={decision === 'linked_variant'}
                  onchange={() => (decision = 'linked_variant')}
                  class="accent-primary"
                />
                <span class="font-bold text-fg">Link as Named Variant</span>
              </div>
              {#if hasCandidates && analysis.recommendedAction === 'linked_variant'}
                <Badge tone="success">Recommended</Badge>
              {/if}
            </div>
            <p class="text-[11px] text-muted leading-relaxed pl-5">
              {#if hasCandidates}
                Publishes your spin linked under "{selectedCandidate?.title}" so families can compare variations side by side.
              {:else}
                Disabled until a matching Global recipe exists to link against.
              {/if}
            </p>
          </label>

          <!-- Option 3: Contribute Wiki Tip -->
          <label
            class={`flex flex-col gap-1.5 rounded-xl border p-3 text-xs transition ${
              !hasCandidates
                ? 'border-border/60 bg-surface/50 opacity-50 cursor-not-allowed'
                : decision === 'wiki_merge'
                  ? 'border-primary bg-sidebar-accent/40 ring-1 ring-primary/30 cursor-pointer'
                  : 'border-border bg-surface-raised hover:bg-hover cursor-pointer'
            }`}
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <input
                  type="radio"
                  name="promote-decision"
                  value="wiki_merge"
                  disabled={!hasCandidates}
                  checked={decision === 'wiki_merge'}
                  onchange={() => (decision = 'wiki_merge')}
                  class="accent-primary"
                />
                <span class="font-bold text-fg">Contribute Wiki Tip</span>
              </div>
              {#if hasCandidates && analysis.recommendedAction === 'wiki_merge'}
                <Badge tone="success">Recommended</Badge>
              {/if}
            </div>
            <p class="text-[11px] text-muted leading-relaxed pl-5">
              {#if hasCandidates}
                Appends an attributed, versioned Markdown tip onto "{selectedCandidate?.title}" without creating a duplicate card.
              {:else}
                Disabled until a matching Global recipe exists to enrich.
              {/if}
            </p>
          </label>
        </div>

        <!-- Contextual Editor for Linked Variant or Wiki Tip -->
        {#if decision === 'linked_variant' && selectedCandidate}
          <div class="rounded-xl border border-primary/25 bg-surface-raised p-3 space-y-2 text-xs">
            <label class="space-y-1 block">
              <span class="font-medium text-fg">What distinguishes this variant from "{selectedCandidate.title}"?</span>
              <input
                type="text"
                bind:value={variantDiffSummary}
                placeholder="e.g. Adds hard-boiled eggs and uses light mayo for extra protein"
                class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-fg"
              />
            </label>
          </div>
        {:else if decision === 'wiki_merge' && selectedCandidate}
          <div class="rounded-xl border border-primary/25 bg-surface-raised p-3 space-y-2 text-xs">
            <div class="flex items-center justify-between gap-2">
              <span class="font-semibold text-fg flex items-center gap-1.5">
                <BookOpen class="h-3.5 w-3.5 text-primary" />
                Markdown Tip to Append to "{selectedCandidate.title}" (rev #{selectedCandidate.currentRevision})
              </span>
              <button
                type="button"
                onclick={() => (showWikiPreview = !showWikiPreview)}
                class="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-[11px] font-medium text-fg hover:bg-hover cursor-pointer"
              >
                <Eye class="h-3 w-3" /> {showWikiPreview ? 'Edit Markdown' : 'Preview'}
              </button>
            </div>
            {#if showWikiPreview}
              <div class="rounded-lg border border-border bg-surface p-3">
                <MarkdownView content={wikiTipMarkdown} />
              </div>
            {:else}
              <textarea
                rows={4}
                bind:value={wikiTipMarkdown}
                placeholder="### Variation Tip&#10;Write your preparation notes in Markdown..."
                class="w-full rounded-lg border border-input bg-surface p-2.5 font-mono text-xs text-fg focus:border-primary focus:outline-none"
              ></textarea>
            {/if}
          </div>
        {/if}
      </div>

      <!-- 2-Column Trust Preview: Goes Public vs. Stays Private to Family -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <!-- Left Col: Goes Public -->
        <div class="rounded-xl border border-success/30 bg-surface-raised p-3.5 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <h4 class="font-bold text-fg flex items-center gap-1.5">
              <Globe class="h-4 w-4 text-success" /> Goes Public (Global Official)
            </h4>
            <Badge tone="success">Brand-Free</Badge>
          </div>
          <p class="text-[11px] text-muted">
            Store-agnostic canonical recipe ({analysis.globalPreview.perServingMacros.calories} kcal ·
            {analysis.globalPreview.perServingMacros.proteinG}g P / serv · {analysis.globalPreview.servings} serv).
          </p>
          <div class="max-h-44 overflow-y-auto space-y-1 pr-1">
            {#each analysis.globalPreview.ingredients as ing, idx (`${ing.canonicalKey}-${idx}`)}
              <div class="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-surface px-2.5 py-1.5 text-[11px]">
                <div class="min-w-0 flex-1">
                  <span class="font-medium text-fg">{ing.amountText} {ing.canonicalName}</span>
                  {#if ing.wasBrandStripped}
                    <span class="ml-1 text-[10px] text-success">(brand stripped)</span>
                  {/if}
                </div>
                <span class="text-[10px] text-muted tabular-nums shrink-0">
                  {ing.grams ? `${Math.round(ing.grams)}g` : '—'} · {Math.round(ing.fallbackCalories)} kcal
                </span>
              </div>
            {/each}
          </div>
        </div>

        <!-- Right Col: Stays Private to Family -->
        <div class="rounded-xl border border-primary/30 bg-surface-raised p-3.5 space-y-2.5">
          <div class="flex items-center justify-between gap-2">
            <h4 class="font-bold text-fg flex items-center gap-1.5">
              <Lock class="h-4 w-4 text-primary" /> Stays Private to Your Family
            </h4>
            <Badge tone="primary"><ShieldCheck class="h-3 w-3" /> Copy-on-Promote</Badge>
          </div>
          <p class="text-[11px] text-muted">
            Your original Family copy stays untouched. Local store SKUs and member tweaks are NEVER published — and your local store bindings automatically clone privately onto the Global entry for your household.
          </p>
          <div class="space-y-1.5 max-h-44 overflow-y-auto pr-1">
            {#if analysis.globalPreview.strippedPrivateItems.length > 0}
              {#each analysis.globalPreview.strippedPrivateItems as item, idx (`${item.kind}-${item.label}-${idx}`)}
                <div class="rounded-lg border border-border/70 bg-surface px-2.5 py-1.5 text-[11px]">
                  <p class="font-semibold text-fg">{item.label}</p>
                  <p class="text-muted text-[10px] mt-0.5">{item.detail}</p>
                </div>
              {/each}
            {:else}
              <div class="rounded-lg border border-border/70 bg-surface px-2.5 py-2 text-[11px] text-muted">
                No private store locks or member tweaks detected — your Family copy remains separately editable at any time.
              </div>
            {/if}
          </div>
        </div>
      </div>
    {:else if running}
      <div class="rounded-xl border border-border bg-surface-raised py-10 text-center space-y-2 text-xs text-muted">
        <Globe class="h-7 w-7 mx-auto text-primary animate-pulse" />
        <p class="font-medium text-fg">Normalizing ingredients &amp; scanning the Global Official Cookbook...</p>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <div class="flex w-full flex-wrap items-center justify-between gap-2">
      <span class="text-[11px] text-muted">
        {#if analysis}
          Copy-on-promote guarantees zero private family data leaks.
        {:else}
          Streaming analysis from canonicalizer...
        {/if}
      </span>
      <div class="flex items-center gap-2">
        <Button type="button" size="sm" variant="ghost" onclick={handleClose}>Cancel</Button>
        <Button
          type="button"
          size="sm"
          variant="primary"
          disabled={!canCommit}
          onclick={commitPromotion}
        >
          {#if committing}
            <Loader2 class="h-3.5 w-3.5 animate-spin" /> Publishing...
          {:else if decision === 'wiki_merge'}
            <BookOpen class="h-3.5 w-3.5" /> Append Wiki Tip
          {:else if decision === 'linked_variant'}
            <GitBranch class="h-3.5 w-3.5" /> Publish Global Variant
          {:else}
            <Globe class="h-3.5 w-3.5" /> Publish to Global Cookbook
          {/if}
        </Button>
      </div>
    </div>
  {/snippet}
</Dialog>
