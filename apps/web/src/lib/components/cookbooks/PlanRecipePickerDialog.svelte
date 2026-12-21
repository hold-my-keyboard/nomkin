<script lang="ts">
  import {
    CalendarDays,
    Check,
    ChevronDown,
    ChevronRight,
    Clock,
    Droplets,
    Globe2,
    Home,
    Loader2,
    Plus,
    Search,
    Share2,
    Sprout,
    Trash2,
    UtensilsCrossed,
  } from '@lucide/svelte'
  import {
    GROCERY_AISLES,
    computeCarbChoices,
    computeNetCarbsG,
    formatCents,
    hasDiabetesManagement,
    normalizeDiabetesProfile,
    type GroceryAisle,
    type MealPlanMemberTweak,
  } from '@meal-plan/domain'
  import { Badge, Button, Dialog, Select, type SelectOption } from '@meal-plan/ui'
  import { api } from '$lib/client/api'
  import { cookbooksApi, type HydratedRecipeDTO } from '$lib/client/cookbooks-api'
  import { appState, todayIso } from '$lib/client/state.svelte'

  interface DraftCustomItem {
    id: string
    name: string
    quantity: string
    unit: string
    category: GroceryAisle | ''
  }

  interface Props {
    open?: boolean
    initialDate?: string
    initialSlot?: 'breakfast' | 'lunch' | 'dinner' | 'snack'
    initialMode?: 'recipe' | 'adhoc'
    preselectedRecipe?: HydratedRecipeDTO | null
    onclose: () => void
    onscheduled: () => void
  }

  let {
    open = $bindable(false),
    initialDate = todayIso(),
    initialSlot = 'dinner',
    initialMode = 'recipe',
    preselectedRecipe = null,
    onclose,
    onscheduled,
  }: Props = $props()

  const SLOT_OPTIONS: SelectOption[] = [
    { value: 'breakfast', label: 'Breakfast' },
    { value: 'lunch', label: 'Lunch' },
    { value: 'dinner', label: 'Dinner' },
    { value: 'snack', label: 'Snack' },
  ]

  let mode = $state<'recipe' | 'adhoc'>('recipe')
  let planDate = $state(todayIso())
  let mealSlot = $state<'breakfast' | 'lunch' | 'dinner' | 'snack'>('dinner')
  let scope = $state<'all' | 'household' | 'global' | 'shared'>('all')
  let searchQ = $state('')
  let manualTitle = $state('')
  let servingsInput = $state<string>('4')
  let notes = $state('')
  interface DraftMemberTweak {
    targetCarbsG: string
    carbSwap: string
    platingNote: string
  }

  let selectedRecipe = $state<HydratedRecipeDTO | null>(null)
  let memberPortions = $state<Record<string, number>>({})
  let memberTweaks = $state<Record<string, DraftMemberTweak>>({})
  let expandedTweaks = $state<Record<string, boolean>>({})

  const selectedMacros = $derived(
    selectedRecipe ? (selectedRecipe.localMacrosPerServing ?? selectedRecipe.canonicalMacrosPerServing) : null,
  )

  const selectedCarbsPerServing = $derived(
    selectedMacros ? selectedMacros.carbsG : (selectedRecipe?.carbsPerServingG ?? null),
  )

  const selectedFiberPerServing = $derived(
    selectedMacros ? selectedMacros.fiberG : (selectedRecipe?.fiberPerServingG ?? 0),
  )

  function buildDefaultTweaks(): Record<string, DraftMemberTweak> {
    const out: Record<string, DraftMemberTweak> = {}
    for (const m of appState.members) {
      out[m.id] = { targetCarbsG: '', carbSwap: '', platingNote: '' }
    }
    return out
  }

  function buildDefaultExpandedTweaks(): Record<string, boolean> {
    const out: Record<string, boolean> = {}
    for (const m of appState.members) {
      out[m.id] = hasDiabetesManagement(m)
    }
    return out
  }

  // Custom needed items attached to this planned meal (great for ad-hoc meals or extra sides)
  let customItems = $state<DraftCustomItem[]>([])
  let newItemName = $state('')
  let newItemQty = $state('1')
  let newItemUnit = $state('')
  let newItemCategory = $state<GroceryAisle | ''>('')

  let results = $state<HydratedRecipeDTO[]>([])
  let loading = $state(false)
  let saving = $state(false)
  let hydratedKey = $state<string | null>(null)

  function buildDefaultPortions() {
    const out: Record<string, number> = {}
    for (const m of appState.members) {
      out[m.id] = m.role === 'child' ? 0.6 : m.role === 'owner' ? 1.2 : 1.0
    }
    return out
  }

  async function loadCandidates() {
    loading = true
    try {
      const res = await cookbooksApi.listRecipes({
        scope,
        q: searchQ.trim() || undefined,
        limit: 40,
      })
      results = res.recipes
    } catch {
      results = []
    } finally {
      loading = false
    }
  }

  $effect(() => {
    if (!open) {
      hydratedKey = null
      return
    }
    const key = `${initialDate}:${initialSlot}:${initialMode}:${preselectedRecipe?.id ?? ''}`
    if (hydratedKey === key) return
    hydratedKey = key
    mode = preselectedRecipe ? 'recipe' : initialMode
    planDate = initialDate || todayIso()
    mealSlot = initialSlot || 'dinner'
    selectedRecipe = preselectedRecipe ?? null
    manualTitle = preselectedRecipe?.title ?? ''
    servingsInput = preselectedRecipe
      ? String(preselectedRecipe.servings || 4)
      : mode === 'adhoc'
        ? '1'
        : '4'
    notes = ''
    customItems = []
    newItemName = ''
    newItemQty = '1'
    newItemUnit = ''
    newItemCategory = ''
    memberPortions = buildDefaultPortions()
    memberTweaks = buildDefaultTweaks()
    expandedTweaks = buildDefaultExpandedTweaks()
    void loadCandidates()
  })

  function chooseRecipe(rec: HydratedRecipeDTO) {
    selectedRecipe = rec
    manualTitle = rec.title
    servingsInput = String(rec.servings || 4)
    mode = 'recipe'
  }

  function switchMode(nextMode: 'recipe' | 'adhoc') {
    mode = nextMode
    if (nextMode === 'adhoc') {
      if (selectedRecipe && manualTitle === selectedRecipe.title) {
        manualTitle = ''
      }
      selectedRecipe = null
      servingsInput = '1'
    } else if (selectedRecipe) {
      servingsInput = String(selectedRecipe.servings || 4)
    }
  }

  function addDraftItem() {
    const clean = newItemName.trim()
    if (!clean) return
    const qtyNum = Number(newItemQty)
    customItems = [
      ...customItems,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: clean,
        quantity: Number.isFinite(qtyNum) && qtyNum > 0 ? String(qtyNum) : '1',
        unit: newItemUnit.trim(),
        category: newItemCategory,
      },
    ]
    newItemName = ''
    newItemQty = '1'
    newItemUnit = ''
    newItemCategory = ''
  }

  function removeDraftItem(id: string) {
    customItems = customItems.filter((it) => it.id !== id)
  }

  const effectiveTitle = $derived((selectedRecipe?.title || manualTitle).trim())

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault()
    if (!effectiveTitle || saving) return

    // Include any pending typed item if the user hasn't clicked "+ Add" yet
    const finalCustomItems = [...customItems]
    if (newItemName.trim()) {
      const q = Number(newItemQty)
      finalCustomItems.push({
        id: 'pending',
        name: newItemName.trim(),
        quantity: Number.isFinite(q) && q > 0 ? String(q) : '1',
        unit: newItemUnit.trim(),
        category: newItemCategory,
      })
    }

    const parsedServings = Number(servingsInput)
    const servings =
      Number.isFinite(parsedServings) && parsedServings > 0
        ? Math.round(parsedServings * 100) / 100
        : selectedRecipe?.servings ?? 1

    const memberTweaksPayload: Record<string, MealPlanMemberTweak> = {}
    for (const m of appState.members) {
      const draft = memberTweaks[m.id]
      if (!draft) continue
      const tweak: MealPlanMemberTweak = {}
      const trimmedSwap = draft.carbSwap.trim()
      const trimmedNote = draft.platingNote.trim()
      const trimmedTarget = draft.targetCarbsG.trim()
      if (trimmedSwap) tweak.carbSwap = trimmedSwap.slice(0, 240)
      if (trimmedNote) tweak.platingNote = trimmedNote.slice(0, 400)
      if (trimmedTarget) {
        const tc = Number(trimmedTarget)
        if (Number.isFinite(tc) && tc >= 0 && tc <= 300) {
          tweak.targetCarbsG = Math.round(tc * 10) / 10
        }
      }
      if (tweak.carbSwap || tweak.platingNote || tweak.targetCarbsG !== undefined) {
        const p = Number(memberPortions[m.id])
        if (Number.isFinite(p) && p >= 0.1 && p <= 6) {
          tweak.portionMultiplier = Math.round(p * 100) / 100
        }
        memberTweaksPayload[m.id] = tweak
      }
    }

    saving = true
    try {
      await api.createMealPlanEntry({
        planDate,
        mealSlot,
        recipeId: selectedRecipe?.id ?? null,
        title: effectiveTitle,
        servings,
        notes: notes.trim() || null,
        memberPortionsJson: memberPortions,
        ...(Object.keys(memberTweaksPayload).length > 0 ? { memberTweaksJson: memberTweaksPayload } : {}),
        items:
          finalCustomItems.length > 0
            ? finalCustomItems.map((it) => ({
                name: it.name,
                quantity: Math.max(0.01, Number(it.quantity) || 1),
                unit: it.unit.trim() || null,
                category: it.category || null,
              }))
            : undefined,
      })
      appState.pushToast(`Scheduled "${effectiveTitle}" on ${planDate}`, 'success')
      onscheduled()
      onclose()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not schedule meal', 'danger')
    } finally {
      saving = false
    }
  }
</script>

<Dialog
  bind:open
  {onclose}
  size="xl"
  title="Schedule Meal on Weekly Plan"
  description="Pick any recipe from your Cookbooks with serving scaling, or add a quick custom meal with the items you need."
>
  <form id="plan-picker-form" onsubmit={handleSubmit} class="space-y-4 text-xs">
    <!-- Mode Switcher -->
    <div class="inline-flex rounded-xl border border-border bg-surface-raised p-1 text-xs">
      <button
        type="button"
        onclick={() => switchMode('recipe')}
        class={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition cursor-pointer ${
          mode === 'recipe' ? 'bg-primary text-primary-fg shadow-xs' : 'text-muted hover:text-fg'
        }`}
      >
        <Search class="h-3.5 w-3.5" /> From Cookbooks
      </button>
      <button
        type="button"
        onclick={() => switchMode('adhoc')}
        class={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition cursor-pointer ${
          mode === 'adhoc' ? 'bg-primary text-primary-fg shadow-xs' : 'text-muted hover:text-fg'
        }`}
      >
        <UtensilsCrossed class="h-3.5 w-3.5" /> Quick / Ad-Hoc Meal
      </button>
    </div>

    <!-- Date, Slot, Title & Servings -->
    <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
      <label class="sm:col-span-3 space-y-1">
        <span class="font-medium text-fg">Date</span>
        <input
          type="date"
          required
          bind:value={planDate}
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg"
        />
      </label>

      <div class="sm:col-span-3 space-y-1">
        <span class="font-medium text-fg block">Meal Slot</span>
        <Select
          ariaLabel="Meal slot"
          items={SLOT_OPTIONS}
          value={mealSlot}
          onchange={(v) => (mealSlot = v as typeof mealSlot)}
        />
      </div>

      <label class="sm:col-span-4 space-y-1">
        <span class="font-medium text-fg">Meal Title *</span>
        <input
          type="text"
          required
          bind:value={manualTitle}
          oninput={() => {
            if (selectedRecipe && manualTitle !== selectedRecipe.title) selectedRecipe = null
          }}
          placeholder={mode === 'adhoc' ? 'e.g. Taco Night, Yogurt & Berries...' : 'Select a recipe below or type a meal...'}
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-3 text-fg focus:border-primary focus:outline-none"
        />
      </label>

      <label class="sm:col-span-2 space-y-1">
        <span class="font-medium text-fg">Servings</span>
        <input
          type="number"
          step="any"
          min="0.25"
          max="200"
          required
          bind:value={servingsInput}
          aria-label="Servings"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-center font-semibold tabular-nums text-fg focus:border-primary focus:outline-none"
        />
      </label>
    </div>

    {#if mode === 'recipe'}
      <!-- Cookbook Scope & Search Bar -->
      <div class="rounded-xl border border-border bg-surface-raised/60 p-3 space-y-3">
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
          <div class="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]">
            {#each [
              { id: 'all', label: 'All Cookbooks' },
              { id: 'household', label: 'Family' },
              { id: 'global', label: 'Global Official' },
              { id: 'shared', label: 'Shared' },
            ] as tab (tab.id)}
              <button
                type="button"
                onclick={() => {
                  scope = tab.id as typeof scope
                  void loadCandidates()
                }}
                class={`rounded-md px-2.5 py-1 cursor-pointer transition ${
                  scope === tab.id ? 'bg-primary text-primary-fg font-semibold' : 'text-muted hover:text-fg'
                }`}
              >
                {tab.label}
              </button>
            {/each}
          </div>

          <div class="flex gap-1.5 flex-1 sm:max-w-xs">
            <div class="relative flex-1">
              <Search class="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted" />
              <input
                type="text"
                bind:value={searchQ}
                oninput={() => void loadCandidates()}
                placeholder="Search recipes..."
                class="h-8 w-full rounded-lg border border-input bg-surface pl-8 pr-2.5 text-xs text-fg focus:border-primary focus:outline-none"
              />
            </div>
          </div>
        </div>

        {#if loading}
          <div class="flex items-center justify-center gap-2 py-8 text-muted">
            <Loader2 class="h-4 w-4 animate-spin" /> Loading recipes...
          </div>
        {:else if results.length === 0}
          <p class="py-6 text-center text-muted">
            No cookbook recipes match — switch to Quick / Ad-Hoc Meal or type a custom meal title above.
          </p>
        {:else}
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-0.5">
            {#each results as rec (rec.id)}
              {@const picked = selectedRecipe?.id === rec.id}
              {@const totalMin = (rec.prepMinutes ?? 0) + (rec.cookMinutes ?? 0)}
              {@const macros = rec.localMacrosPerServing ?? rec.canonicalMacrosPerServing}
              {@const costCents = rec.estimatedLocalCostPerServingCents}
              <button
                type="button"
                onclick={() => chooseRecipe(rec)}
                class={`flex items-start justify-between gap-2 rounded-xl border p-2.5 text-left transition cursor-pointer ${
                  picked
                    ? 'border-primary bg-sidebar-accent/70 ring-1 ring-primary/30'
                    : 'border-border bg-surface hover:border-primary/40 hover:bg-hover'
                }`}
              >
                <div class="min-w-0 space-y-1">
                  <div class="flex items-center gap-1.5">
                    {#if rec.scope === 'global'}
                      <Globe2 class="h-3 w-3 shrink-0 text-primary" />
                    {:else if scope === 'shared'}
                      <Share2 class="h-3 w-3 shrink-0 text-muted" />
                    {:else}
                      <Home class="h-3 w-3 shrink-0 text-muted" />
                    {/if}
                    <p class="truncate font-semibold text-fg">{rec.title}</p>
                  </div>

                  <div class="flex flex-wrap items-center gap-1.5 text-[10px] tabular-nums">
                    <span class="text-muted">{rec.servings} serv</span>
                    {#if appState.isKidProfile}
                      <span class="inline-flex items-center gap-0.5 text-success font-semibold">
                        <Sprout class="h-2.5 w-2.5" /> {macros.proteinG}g P
                      </span>
                    {:else if macros.calories > 0}
                      <span class="font-semibold text-fg">{Math.round(macros.calories)} kcal</span>
                      <span class="text-macro-protein font-semibold">{macros.proteinG}g P</span>
                      {#if macros.carbsG > 0}
                        <span class="text-macro-carbs font-semibold">{Math.round(macros.carbsG)}g C</span>
                      {/if}
                    {/if}
                    {#if totalMin > 0}
                      <span class="inline-flex items-center gap-0.5 text-muted">
                        <Clock class="h-2.5 w-2.5" /> {totalMin}m
                      </span>
                    {/if}
                    {#if typeof costCents === 'number' && costCents > 0}
                      <Badge tone="primary">
                        {rec.costCoverage.isPartial ? '~' : ''}{formatCents(costCents)}/srv{rec.costCoverage.isPartial ? '*' : ''}
                      </Badge>
                    {/if}
                  </div>
                </div>

                {#if picked}
                  <span class="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-fg">
                    <Check class="h-3 w-3" />
                  </span>
                {/if}
              </button>
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    <!-- Needed Items for this Meal (Front-and-center for Quick/Ad-Hoc meals, optional extra items for Recipe meals) -->
    <div class="rounded-xl border border-border bg-surface-raised/60 p-3 space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="font-semibold text-fg">
            {mode === 'adhoc' ? 'Ingredients / Items Needed for This Meal' : 'Extra Items Needed for This Meal (Optional)'}
          </p>
          <p class="text-[11px] text-muted">
            {mode === 'adhoc'
              ? 'Add what you need to pick up (e.g. Ground turkey, Tortillas, Shredded lettuce). They automatically appear in What’s Needed.'
              : 'Recipe ingredients are already included automatically. Add any extra sides or toppings here.'}
          </p>
        </div>
        {#if customItems.length > 0}
          <Badge tone="primary">{customItems.length} item{customItems.length === 1 ? '' : 's'}</Badge>
        {/if}
      </div>

      {#if customItems.length > 0}
        <div class="space-y-1.5">
          {#each customItems as item (item.id)}
            <div class="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5">
              <div class="min-w-0 flex items-center gap-2">
                <span class="font-semibold tabular-nums text-primary">{item.quantity}{item.unit ? ` ${item.unit}` : ''}</span>
                <span class="truncate font-medium text-fg">{item.name}</span>
                {#if item.category}
                  <Badge tone="neutral">{item.category}</Badge>
                {/if}
              </div>
              <button
                type="button"
                onclick={() => removeDraftItem(item.id)}
                aria-label={`Remove ${item.name}`}
                class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted hover:text-danger cursor-pointer"
              >
                <Trash2 class="h-3.5 w-3.5" />
              </button>
            </div>
          {/each}
        </div>
      {/if}

      <div class="grid grid-cols-12 gap-1.5 items-center">
        <input
          type="text"
          bind:value={newItemName}
          placeholder="Item name (e.g. Ground turkey)"
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              addDraftItem()
            }
          }}
          class="col-span-12 sm:col-span-5 h-8 rounded-lg border border-input bg-surface px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
        />
        <input
          type="number"
          step="any"
          min="0.01"
          bind:value={newItemQty}
          aria-label="Needed item quantity"
          placeholder="Qty"
          class="col-span-4 sm:col-span-2 h-8 rounded-lg border border-input bg-surface px-2 text-center text-xs tabular-nums text-fg"
        />
        <input
          type="text"
          bind:value={newItemUnit}
          aria-label="Needed item unit"
          placeholder="Unit (lb, pack)"
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              addDraftItem()
            }
          }}
          class="col-span-4 sm:col-span-2 h-8 rounded-lg border border-input bg-surface px-2 text-xs text-fg"
        />
        <select
          bind:value={newItemCategory}
          aria-label="Grocery aisle"
          class="col-span-4 sm:col-span-2 h-8 rounded-lg border border-input bg-surface px-1.5 text-[11px] text-fg"
        >
          <option value="">Auto aisle</option>
          {#each GROCERY_AISLES as aisle (aisle)}
            <option value={aisle}>{aisle}</option>
          {/each}
        </select>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!newItemName.trim()}
          onclick={addDraftItem}
          class="col-span-12 sm:col-span-1 h-8 px-2"
          aria-label="Add needed item"
        >
          <Plus class="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>

    <!-- Per-Member Portions & Diabetic Plating Tweaks -->
    {#if appState.members.length > 0}
      <div class="rounded-xl border border-border bg-surface-raised/60 p-3 space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span class="font-semibold text-fg block">Per-Member Portions &amp; Plating Tweaks</span>
            <span class="text-[11px] text-muted">
              Set portion multipliers and optional carb swaps or plating notes for each family member.
            </span>
          </div>
          {#if selectedCarbsPerServing !== null && selectedCarbsPerServing > 0}
            <Badge tone="neutral">
              {Math.round(selectedCarbsPerServing)}g C · {computeNetCarbsG(selectedCarbsPerServing, selectedFiberPerServing)}g net · {computeCarbChoices(selectedCarbsPerServing)} ch / srv
            </Badge>
          {/if}
        </div>

        <div class="space-y-2">
          {#each appState.members as m (m.id)}
            {@const isDiab = hasDiabetesManagement(m)}
            {@const dp = isDiab ? normalizeDiabetesProfile(m.diabetesProfileJson) : null}
            {@const portion = Number(memberPortions[m.id]) > 0 ? Number(memberPortions[m.id]) : 1}
            {@const scaledCarbs = selectedCarbsPerServing !== null ? Math.round(selectedCarbsPerServing * portion) : null}
            {@const scaledNetCarbs = selectedCarbsPerServing !== null ? computeNetCarbsG(selectedCarbsPerServing * portion, selectedFiberPerServing * portion) : null}
            {@const overBudget = Boolean(dp?.perMealCarbTargetG != null && scaledCarbs !== null && scaledCarbs > dp.perMealCarbTargetG)}
            {@const showTweak = Boolean(expandedTweaks[m.id])}
            {@const tweakDraft = memberTweaks[m.id]}
            <div
              class={`rounded-lg border p-2.5 space-y-2 ${
                isDiab ? 'border-primary/40 bg-sidebar-accent/25' : 'border-border bg-surface'
              }`}
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-1.5">
                  {#if isDiab}
                    <Droplets class="h-3.5 w-3.5 text-primary shrink-0" />
                  {/if}
                  <span class="font-semibold text-fg">{m.displayName}</span>
                  {#if isDiab}
                    <Badge tone="warning">
                      {dp?.perMealCarbTargetG != null ? `≤${dp.perMealCarbTargetG}g carbs/meal` : 'Diabetes'}
                    </Badge>
                  {/if}
                  {#if scaledCarbs !== null}
                    <span
                      class={`text-[11px] font-semibold tabular-nums ${
                        overBudget ? 'text-warning' : isDiab ? 'text-success' : 'text-muted'
                      }`}
                    >
                      ~{scaledCarbs}g C{#if dp?.showNetCarbs && scaledNetCarbs !== null} ({scaledNetCarbs}g net){/if}
                    </span>
                  {/if}
                </div>

                <div class="flex items-center gap-2">
                  <label class="inline-flex items-center gap-1">
                    <input
                      type="number"
                      step="any"
                      min="0.2"
                      max="5"
                      bind:value={memberPortions[m.id]}
                      aria-label={`${m.displayName} portion multiplier`}
                      class="h-7 w-14 rounded border border-input bg-surface-raised px-1.5 text-center text-xs font-semibold tabular-nums text-fg"
                    />
                    <span class="text-[10px] text-muted">×</span>
                  </label>
                  <button
                    type="button"
                    onclick={() => (expandedTweaks[m.id] = !showTweak)}
                    class="inline-flex items-center gap-0.5 text-[11px] font-medium text-primary hover:underline cursor-pointer"
                  >
                    {#if showTweak}
                      <ChevronDown class="h-3 w-3" /> Tweaks
                    {:else}
                      <ChevronRight class="h-3 w-3" /> + Tweak
                    {/if}
                  </button>
                </div>
              </div>

              {#if showTweak && tweakDraft}
                <div class="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-1.5 border-t border-border/70">
                  <label class="sm:col-span-3 space-y-0.5">
                    <span class="text-[10px] text-muted">Target Carbs (g)</span>
                    <input
                      type="number"
                      min="0"
                      max="300"
                      step="1"
                      bind:value={tweakDraft.targetCarbsG}
                      placeholder={dp?.perMealCarbTargetG != null ? String(dp.perMealCarbTargetG) : 'opt'}
                      class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs tabular-nums text-fg"
                    />
                  </label>
                  <label class="sm:col-span-5 space-y-0.5">
                    <span class="text-[10px] text-muted">Carb / Starch Swap</span>
                    <input
                      type="text"
                      maxlength="240"
                      bind:value={tweakDraft.carbSwap}
                      placeholder="e.g. Zucchini noodles + 1/2 pasta"
                      class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg"
                    />
                  </label>
                  <label class="sm:col-span-4 space-y-0.5">
                    <span class="text-[10px] text-muted">Plating Note</span>
                    <input
                      type="text"
                      maxlength="400"
                      bind:value={tweakDraft.platingNote}
                      placeholder="e.g. Sauce on side"
                      class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg"
                    />
                  </label>
                </div>
              {/if}
            </div>
          {/each}
        </div>
      </div>
    {/if}

    <!-- Notes -->
    <label class="block space-y-1">
      <span class="font-medium text-fg">Notes (optional)</span>
      <input
        type="text"
        bind:value={notes}
        placeholder="e.g. Prep marinade morning of, double batch for lunches"
        class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg"
      />
    </label>
  </form>

  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={onclose}>Cancel</Button>
    <Button
      type="submit"
      form="plan-picker-form"
      size="sm"
      variant="primary"
      disabled={saving || !effectiveTitle}
    >
      {#if saving}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Scheduling...
      {:else}
        <CalendarDays class="h-3.5 w-3.5" /> Add to Plan
      {/if}
    </Button>
  {/snippet}
</Dialog>
