<script lang="ts">
  import { onMount } from 'svelte'
  import { goto } from '$app/navigation'
  import {
    GROCERY_AISLES,
    assessMealGlycemicImpact,
    computeCarbChoices,
    computeNetCarbsG,
    hasDiabetesManagement,
    normalizeDiabetesProfile,
    type GroceryAisle,
    type MealPlanMemberTweak,
  } from '@meal-plan/domain'
  import { Badge, Button, Card, Select, Sheet, type SelectOption } from '@meal-plan/ui'
  import {
    AlertTriangle,
    CalendarDays,
    CheckCircle2,
    ChevronLeft,
    ChevronRight,
    Droplets,
    Loader2,
    Pencil,
    Plus,
    Trash2,
    UtensilsCrossed,
  } from '@lucide/svelte'
  import { api, type MealPlanEntryDTO, type MealPlanNeedsSummaryDTO } from '$lib/client/api'
  import { normalizeServings } from '$lib/client/log-math'
  import { appState, shiftIsoDate, startOfWeekIso, todayIso } from '$lib/client/state.svelte'
  import PlanRecipePickerDialog from '$lib/components/cookbooks/PlanRecipePickerDialog.svelte'
  import MealPlanNeedsPanel from '$lib/components/meals/MealPlanNeedsPanel.svelte'
  import { useMobileShell } from '../_lib/context.svelte'

  const shell = useMobileShell()

  let weekStart = $state(startOfWeekIso(todayIso()))
  const weekEnd = $derived(shiftIsoDate(weekStart, 6))
  let entries = $state<MealPlanEntryDTO[]>([])
  let loadingPlan = $state(true)
  let needsRefreshKey = $state(0)
  let needsSummary = $state<MealPlanNeedsSummaryDTO>({
    totalCount: 0,
    neededCount: 0,
    haveItCount: 0,
    onListCount: 0,
    unsentNeededCount: 0,
    estimatedTotalCents: null,
  })

  // Plan Meal Picker Dialog
  let pickerOpen = $state(false)
  let pickerDate = $state(todayIso())
  let pickerSlot = $state<'breakfast' | 'lunch' | 'dinner' | 'snack'>('dinner')
  let pickerMode = $state<'recipe' | 'adhoc'>('recipe')

  // Edit Planned Meal Sheet
  interface MobileMemberTweakDraft {
    portion: string
    targetCarbsG: string
    carbSwap: string
    platingNote: string
  }

  let editOpen = $state(false)
  let editingEntry = $state<MealPlanEntryDTO | null>(null)
  let editTitle = $state('')
  let editDate = $state('')
  let editSlot = $state<'breakfast' | 'lunch' | 'dinner' | 'snack'>('dinner')
  let editServings = $state('1')
  let editNotes = $state('')
  let editMemberTweaks = $state<Record<string, MobileMemberTweakDraft>>({})
  let savingEdit = $state(false)
  let editNewItemName = $state('')
  let editNewItemQty = $state('1')
  let editNewItemUnit = $state('')
  let editNewItemCategory = $state<GroceryAisle | ''>('')
  let addingEditItem = $state(false)

  const diabeticMembers = $derived(appState.members.filter((m) => hasDiabetesManagement(m)))
  const defaultCarbChoiceGrams = $derived.by(() => {
    const first = diabeticMembers[0]
    if (!first) return 15
    return normalizeDiabetesProfile(first.diabetesProfileJson).carbChoiceGrams || 15
  })

  function getMobileEntryPlating(entry: MealPlanEntryDTO) {
    const recipeCarbs = entry.recipe?.carbsPerServingG ?? null
    return appState.members.map((m) => {
      const tweak = entry.memberTweaksJson?.[m.id]
      const rawPortion = tweak?.portionMultiplier ?? entry.memberPortionsJson?.[m.id]
      const portion = typeof rawPortion === 'number' && Number.isFinite(rawPortion) ? rawPortion : 1
      const isDiabetic = hasDiabetesManagement(m)
      const dp = isDiabetic ? normalizeDiabetesProfile(m.diabetesProfileJson) : null
      const carbSwap = tweak?.carbSwap?.trim() || null
      const platingNote = tweak?.platingNote?.trim() || null
      const targetCarbsG = typeof tweak?.targetCarbsG === 'number' ? tweak.targetCarbsG : null
      const estCarbsG =
        targetCarbsG !== null
          ? Math.round(targetCarbsG)
          : recipeCarbs !== null && recipeCarbs > 0
            ? Math.round(recipeCarbs * portion)
            : null
      const hasTweak = Boolean(carbSwap || platingNote || targetCarbsG !== null)
      const overBudget = Boolean(
        dp?.perMealCarbTargetG != null && estCarbsG !== null && estCarbsG > dp.perMealCarbTargetG,
      )
      return {
        id: m.id,
        firstName: m.displayName.split(' ')[0] ?? m.displayName,
        portion,
        isDiabetic,
        perMealCarbTargetG: dp?.perMealCarbTargetG ?? null,
        estCarbsG,
        carbSwap,
        platingNote,
        hasTweak,
        overBudget,
      }
    })
  }

  function getMobileGlycemic(entry: MealPlanEntryDTO) {
    if (!entry.recipe) return null
    const carbsG = Number(entry.recipe.carbsPerServingG ?? 0)
    const fiberG = Number(entry.recipe.fiberPerServingG ?? 0)
    const fatG = Number(entry.recipe.fatPerServingG ?? 0)
    const proteinG = Number(entry.recipe.proteinPerServingG ?? 0)
    const assessment = assessMealGlycemicImpact({
      carbsG,
      fiberG,
      proteinG,
      fatG,
      sugarG: Number(entry.recipe.sugarPerServingG ?? 0),
      addedSugarG: Number(entry.recipe.addedSugarPerServingG ?? 0),
      carbChoiceGrams: defaultCarbChoiceGrams,
    })
    return {
      carbsG: Math.round(carbsG * 10) / 10,
      fiberG: Math.round(fiberG * 10) / 10,
      netCarbsG: computeNetCarbsG(carbsG, fiberG),
      carbChoices: computeCarbChoices(carbsG, defaultCarbChoiceGrams),
      fatProteinDelayWarning: assessment.fatProteinDelayWarning,
    }
  }

  const SLOT_ORDER: Record<string, number> = { breakfast: 0, lunch: 1, dinner: 2, snack: 3 }
  const SLOT_OPTIONS: SelectOption[] = [
    { value: 'breakfast', label: 'Breakfast' },
    { value: 'lunch', label: 'Lunch' },
    { value: 'dinner', label: 'Dinner' },
    { value: 'snack', label: 'Snack' },
  ]

  const weekDays = $derived(
    Array.from({ length: 7 }, (_, i) => {
      const iso = shiftIsoDate(weekStart, i)
      const [y, m, d] = iso.split('-').map(Number)
      const dt = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1)
      return {
        iso,
        label: dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
      }
    }),
  )

  onMount(() => {
    if (!appState.user) {
      void appState.refreshSession()
    }
  })

  $effect(() => {
    if (shell.activeMemberId && appState.activeMemberId !== shell.activeMemberId) {
      appState.setActiveMember(shell.activeMemberId)
    }
  })

  async function loadMealPlan() {
    loadingPlan = true
    try {
      entries = await api.getMealPlan(weekStart)
      if (editingEntry) {
        const refreshed = entries.find((e) => e.id === editingEntry!.id)
        if (refreshed) editingEntry = refreshed
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not load meal plan', 'danger')
    } finally {
      loadingPlan = false
    }
  }

  $effect(() => {
    void weekStart
    if (!shell.authLoaded || shell.unauthorized) return
    void loadMealPlan()
  })

  function defaultPickerDateForWeek(): string {
    const today = todayIso()
    return today >= weekStart && today <= weekEnd ? today : weekStart
  }

  function openPicker(opts?: {
    date?: string
    slot?: 'breakfast' | 'lunch' | 'dinner' | 'snack'
    mode?: 'recipe' | 'adhoc'
  }) {
    pickerDate = opts?.date ?? defaultPickerDateForWeek()
    pickerSlot = opts?.slot ?? 'dinner'
    pickerMode = opts?.mode ?? 'recipe'
    pickerOpen = true
  }

  function openEdit(entry: MealPlanEntryDTO) {
    editingEntry = entry
    editTitle = entry.title
    editDate = entry.planDate
    editSlot = entry.mealSlot
    editServings = String(entry.servings ?? entry.recipe?.servings ?? 1)
    editNotes = entry.notes ?? ''
    const nextTweaks: Record<string, MobileMemberTweakDraft> = {}
    for (const m of appState.members) {
      const existing = entry.memberTweaksJson?.[m.id]
      const portion = existing?.portionMultiplier ?? entry.memberPortionsJson?.[m.id] ?? 1
      nextTweaks[m.id] = {
        portion: String(portion),
        targetCarbsG: existing?.targetCarbsG != null ? String(existing.targetCarbsG) : '',
        carbSwap: existing?.carbSwap ?? '',
        platingNote: existing?.platingNote ?? '',
      }
    }
    editMemberTweaks = nextTweaks
    editNewItemName = ''
    editNewItemQty = '1'
    editNewItemUnit = ''
    editNewItemCategory = ''
    editOpen = true
  }

  async function saveEdit(e: SubmitEvent) {
    e.preventDefault()
    if (!editingEntry || savingEdit || !editTitle.trim()) return
    const parsedServings = Number(editServings)
    const servings =
      Number.isFinite(parsedServings) && parsedServings > 0
        ? Math.round(parsedServings * 100) / 100
        : editingEntry.servings ?? editingEntry.recipe?.servings ?? 1

    const memberPortionsJson: Record<string, number> = {
      ...(editingEntry.memberPortionsJson ?? {}),
    }
    const memberTweaksJson: Record<string, MealPlanMemberTweak> = {
      ...(editingEntry.memberTweaksJson ?? {}),
    }
    for (const m of appState.members) {
      const draft = editMemberTweaks[m.id]
      if (!draft) continue
      const pNum = Number(draft.portion)
      const fallbackPortion = editingEntry.memberPortionsJson?.[m.id] ?? 1
      const portion =
        Number.isFinite(pNum) && pNum >= 0 && pNum <= 20
          ? Math.round(pNum * 100) / 100
          : fallbackPortion
      memberPortionsJson[m.id] = portion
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
        tweak.portionMultiplier = portion
        memberTweaksJson[m.id] = tweak
      } else {
        delete memberTweaksJson[m.id]
      }
    }

    savingEdit = true
    try {
      await api.updateMealPlanEntry(editingEntry.id, {
        title: editTitle.trim(),
        planDate: editDate,
        mealSlot: editSlot,
        servings,
        notes: editNotes.trim() || null,
        memberPortionsJson,
        memberTweaksJson,
      })
      editOpen = false
      appState.pushToast('Updated meal', 'success')
      await loadMealPlan()
      needsRefreshKey += 1
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not update meal', 'danger')
    } finally {
      savingEdit = false
    }
  }

  async function addCustomItem() {
    if (!editingEntry || !editNewItemName.trim() || addingEditItem) return
    addingEditItem = true
    try {
      const q = Number(editNewItemQty)
      await api.createMealPlanItem({
        weekStartDate: startOfWeekIso(editDate || editingEntry.planDate),
        mealPlanEntryId: editingEntry.id,
        name: editNewItemName.trim(),
        quantity: Number.isFinite(q) && q > 0 ? q : 1,
        unit: editNewItemUnit.trim() || null,
        category: editNewItemCategory || null,
      })
      editNewItemName = ''
      editNewItemQty = '1'
      editNewItemUnit = ''
      editNewItemCategory = ''
      await loadMealPlan()
      needsRefreshKey += 1
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not add item', 'danger')
    } finally {
      addingEditItem = false
    }
  }

  async function removeCustomItem(itemId: string) {
    try {
      await api.deleteMealPlanItem(itemId)
      await loadMealPlan()
      needsRefreshKey += 1
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not remove item', 'danger')
    }
  }

  async function adjustServings(entry: MealPlanEntryDTO, delta: number) {
    const cur = entry.servings ?? entry.recipe?.servings ?? 1
    const next = Math.max(0.5, Math.round((cur + delta) * 2) / 2)
    try {
      await api.updateMealPlanEntry(entry.id, { servings: next })
      entries = entries.map((e) => (e.id === entry.id ? { ...e, servings: next } : e))
      needsRefreshKey += 1
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not update servings', 'danger')
    }
  }

  async function deleteEntry(id: string) {
    try {
      await api.deleteMealPlanEntry(id)
      entries = entries.filter((e) => e.id !== id)
      needsRefreshKey += 1
      appState.pushToast('Removed meal from plan', 'info')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not remove meal', 'danger')
    }
  }

  async function logEntry(entry: MealPlanEntryDTO) {
    const memberId = shell.activeMember?.id ?? appState.activeMemberId
    const portion = normalizeServings((memberId ? entry.memberPortionsJson?.[memberId] : undefined) ?? 1)
    try {
      if (entry.recipeId) {
        await api.createLog({
          memberId,
          logDate: entry.planDate,
          mealSlot: entry.mealSlot,
          recipeId: entry.recipeId,
          title: entry.title,
          captureMethod: 'planned_meal',
          servings: portion,
        })
        appState.pushToast(`Logged "${entry.title}"`, 'success')
      } else {
        await api.createLog({
          memberId,
          logDate: entry.planDate,
          mealSlot: entry.mealSlot,
          title: entry.title,
          rawInputText: portion === 1 ? entry.title : `${portion} servings of ${entry.title}`,
          captureMethod: 'planned_meal',
          servings: portion,
          enqueueSolidify: true,
        })
        appState.pushToast(`Logged "${entry.title}"`, 'success')
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not log meal', 'danger')
    }
  }
</script>

<div class="px-3.5 py-3 space-y-3.5 min-w-0">
  <!-- Week Navigator & Add Actions -->
  <Card padded={false} bodyClass="p-3 space-y-2.5">
    <div class="flex items-center justify-between gap-1.5">
      <button
        type="button"
        onclick={() => (weekStart = shiftIsoDate(weekStart, -7))}
        aria-label="Previous week"
        class="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface-raised text-fg hover:bg-hover cursor-pointer"
      >
        <ChevronLeft class="h-4 w-4" />
      </button>

      <div class="min-w-0 text-center">
        <p class="text-xs font-extrabold text-fg flex items-center justify-center gap-1.5">
          <CalendarDays class="h-3.5 w-3.5 text-primary" />
          Week of {weekStart}
        </p>
        <button
          type="button"
          onclick={() => (weekStart = startOfWeekIso(todayIso()))}
          class="text-[10px] font-semibold text-primary hover:underline cursor-pointer"
        >
          Jump to This Week
        </button>
      </div>

      <button
        type="button"
        onclick={() => (weekStart = shiftIsoDate(weekStart, 7))}
        aria-label="Next week"
        class="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface-raised text-fg hover:bg-hover cursor-pointer"
      >
        <ChevronRight class="h-4 w-4" />
      </button>
    </div>

    <div class="grid grid-cols-2 gap-2">
      <Button
        size="sm"
        variant="primary"
        class="h-10 text-xs"
        onclick={() => openPicker({ date: defaultPickerDateForWeek(), mode: 'recipe' })}
      >
        <Plus class="h-3.5 w-3.5" /> Add Meal
      </Button>
      <Button
        size="sm"
        variant="secondary"
        class="h-10 text-xs"
        onclick={() => openPicker({ date: defaultPickerDateForWeek(), mode: 'adhoc' })}
      >
        <UtensilsCrossed class="h-3.5 w-3.5" /> Quick Meal
      </Button>
    </div>
  </Card>

  <!-- Compact Day-by-Day Weekly Plan -->
  {#if loadingPlan}
    <div class="flex items-center justify-center gap-2 py-8 text-xs text-muted">
      <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading week plan...
    </div>
  {:else}
    <div class="space-y-2">
      {#each weekDays as day (day.iso)}
        {@const dayEntries = entries
          .filter((e) => e.planDate === day.iso)
          .sort((a, b) => (SLOT_ORDER[a.mealSlot] ?? 9) - (SLOT_ORDER[b.mealSlot] ?? 9))}
        {@const isToday = day.iso === todayIso()}
        <div
          class={`rounded-2xl border bg-surface p-3 space-y-2 ${
            isToday ? 'border-primary ring-1 ring-primary/20' : 'border-border'
          }`}
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class={`text-xs font-bold ${isToday ? 'text-primary' : 'text-fg'}`}>{day.label}</span>
              {#if isToday}
                <Badge tone="primary">Today</Badge>
              {/if}
            </div>
            <button
              type="button"
              onclick={() => openPicker({ date: day.iso, mode: 'recipe' })}
              aria-label={`Add meal on ${day.iso}`}
              class="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-surface-raised px-2 text-[11px] font-semibold text-fg hover:bg-hover cursor-pointer"
            >
              <Plus class="h-3 w-3" /> Add
            </button>
          </div>

          {#if dayEntries.length === 0}
            <p class="text-[11px] text-muted">No meals planned</p>
          {:else}
            <div class="space-y-2">
              {#each dayEntries as entry (entry.id)}
                {@const effServings = entry.servings ?? entry.recipe?.servings ?? 1}
                {@const glycemic = getMobileGlycemic(entry)}
                {@const platingRows = getMobileEntryPlating(entry)}
                {@const kitchenRows = platingRows.filter((r) => r.hasTweak || (r.isDiabetic && r.estCarbsG !== null))}
                {@const simplePortionRows = platingRows.filter((r) => !r.hasTweak && !(r.isDiabetic && r.estCarbsG !== null))}
                <div class="rounded-xl border border-border bg-surface-raised p-2.5 space-y-2">
                  <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0 flex-1 space-y-0.5">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <Badge tone="primary" class="capitalize">{entry.mealSlot}</Badge>
                        {#if entry.recipeId}
                          <a
                            href={`/m/recipes/${entry.recipeId}`}
                            class="text-xs font-bold text-fg hover:text-primary truncate"
                          >
                            {entry.title}
                          </a>
                        {:else}
                          <span class="text-xs font-bold text-fg truncate">{entry.title}</span>
                        {/if}
                      </div>

                      {#if entry.recipe && glycemic && (glycemic.carbsG > 0 || entry.recipe.caloriesPerServing > 0)}
                        <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted tabular-nums">
                          {#if !appState.isKidProfile && entry.recipe.caloriesPerServing > 0}
                            <span>{Math.round(entry.recipe.caloriesPerServing)} kcal</span>
                            <span>{entry.recipe.proteinPerServingG}g P</span>
                          {/if}
                          <span class="font-semibold text-macro-carbs">{glycemic.carbsG}g C</span>
                          <span class="font-medium text-fg">{glycemic.netCarbsG}g net</span>
                          <span>{glycemic.carbChoices} ch</span>
                          {#if glycemic.fatProteinDelayWarning}
                            <span class="inline-flex items-center gap-0.5 text-warning font-semibold">
                              <AlertTriangle class="h-2.5 w-2.5" /> High Fat+Protein
                            </span>
                          {/if}
                        </div>
                      {/if}
                    </div>

                    <div class="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onclick={() => openEdit(entry)}
                        aria-label={`Edit ${entry.title}`}
                        class="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:text-primary cursor-pointer"
                      >
                        <Pencil class="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onclick={() => void deleteEntry(entry.id)}
                        aria-label={`Remove ${entry.title}`}
                        class="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:text-danger cursor-pointer"
                      >
                        <Trash2 class="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {#if entry.notes}
                    <p class="rounded-md border-l-2 border-primary/40 bg-surface px-2 py-1 text-[11px] italic text-muted">
                      {entry.notes}
                    </p>
                  {/if}

                  <!-- Per-Member Kitchen Plating Tweaks & Carbs -->
                  {#if kitchenRows.length > 0}
                    <div class="space-y-1">
                      {#each kitchenRows as row (row.id)}
                        <div
                          class={`rounded-lg border px-2 py-1.5 text-[11px] leading-snug ${
                            row.overBudget
                              ? 'border-warning/40 bg-warning/10'
                              : row.isDiabetic
                                ? 'border-primary/30 bg-sidebar-accent/35'
                                : 'border-border bg-surface'
                          }`}
                        >
                          <div class="flex flex-wrap items-center gap-1.5 font-semibold text-fg tabular-nums">
                            {#if row.isDiabetic}
                              <Droplets class="h-3 w-3 text-primary shrink-0" />
                            {/if}
                            <span>{row.firstName}</span>
                            <span class="text-muted">· {row.portion}×</span>
                            {#if row.estCarbsG !== null}
                              <span class={row.overBudget ? 'text-warning' : 'text-macro-carbs'}>
                                · ~{row.estCarbsG}g C
                              </span>
                            {/if}
                            {#if row.overBudget && row.perMealCarbTargetG != null}
                              <span class="text-[10px] text-warning">(budget ≤{row.perMealCarbTargetG}g)</span>
                            {/if}
                          </div>
                          {#if row.carbSwap || row.platingNote}
                            <p class="text-[11px] text-muted mt-0.5">
                              {#if row.carbSwap}<span class="font-medium text-fg">{row.carbSwap}</span>{/if}
                              {#if row.carbSwap && row.platingNote} · {/if}
                              {#if row.platingNote}{row.platingNote}{/if}
                            </p>
                          {/if}
                        </div>
                      {/each}
                    </div>
                  {/if}

                  {#if simplePortionRows.length > 0 && (kitchenRows.length > 0 || Object.keys(entry.memberPortionsJson ?? {}).length > 0)}
                    <div class="flex flex-wrap gap-1">
                      {#each simplePortionRows as row (row.id)}
                        <span class="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10px] text-muted tabular-nums">
                          {row.firstName}: {row.portion}×
                        </span>
                      {/each}
                    </div>
                  {/if}

                  {#if entry.items && entry.items.length > 0}
                    <div class="flex flex-wrap gap-1">
                      {#each entry.items as item (item.id)}
                        <span class="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10px] text-fg">
                          {item.quantity}{item.unit ? ` ${item.unit}` : ''} {item.name}
                        </span>
                      {/each}
                    </div>
                  {/if}

                  <div class="flex items-center justify-between gap-2">
                    <div class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2 py-1 text-[11px]">
                      <span class="text-muted">Serv:</span>
                      <button
                        type="button"
                        onclick={() => void adjustServings(entry, -1)}
                        aria-label="Decrease servings"
                        class="px-1 font-bold text-muted hover:text-primary cursor-pointer"
                      >
                        −
                      </button>
                      <span class="font-bold tabular-nums text-fg">{effServings}</span>
                      <button
                        type="button"
                        onclick={() => void adjustServings(entry, 1)}
                        aria-label="Increase servings"
                        class="px-1 font-bold text-muted hover:text-primary cursor-pointer"
                      >
                        +
                      </button>
                    </div>

                    <button
                      type="button"
                      onclick={() => void logEntry(entry)}
                      class="inline-flex h-7 items-center gap-1 rounded-lg border border-primary/30 bg-sidebar-accent/70 px-2.5 text-[11px] font-semibold text-sidebar-accent-fg cursor-pointer"
                    >
                      <CheckCircle2 class="h-3 w-3" /> Log
                    </button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}

  <!-- Integrated Mobile What's Needed Panel -->
  <Card
    title="What’s Needed This Week"
    subtitle={needsSummary.neededCount > 0
      ? `${needsSummary.neededCount} items needed · tap Have it if already in your kitchen`
      : 'Aggregated ingredients & custom items for this week'}
    padded={false}
    bodyClass="p-3"
  >
    <MealPlanNeedsPanel
      {weekStart}
      {weekEnd}
      compact={true}
      refreshKey={needsRefreshKey}
      onNeedsChanged={(next) => (needsSummary = next)}
      onSentToGroceryList={(res) => {
        void goto(`/m/groceries?list=${encodeURIComponent(res.listId)}`)
      }}
    />
  </Card>
</div>

<PlanRecipePickerDialog
  bind:open={pickerOpen}
  initialDate={pickerDate}
  initialSlot={pickerSlot}
  initialMode={pickerMode}
  onclose={() => (pickerOpen = false)}
  onscheduled={() => {
    void loadMealPlan()
    needsRefreshKey += 1
  }}
/>

<Sheet
  bind:open={editOpen}
  title="Edit Planned Meal"
  description="Update servings or manage custom needed items"
  onclose={() => (editOpen = false)}
  bodyClass="space-y-4 text-xs"
>
  {#if editingEntry}
    <form id="mobile-edit-meal-form" onsubmit={saveEdit} class="space-y-3">
      <label class="block space-y-1">
        <span class="font-semibold text-fg">Meal Title</span>
        <input
          type="text"
          required
          bind:value={editTitle}
          class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm text-fg"
        />
      </label>

      <div class="grid grid-cols-3 gap-2">
        <label class="space-y-1">
          <span class="font-semibold text-fg">Date</span>
          <input
            type="date"
            required
            bind:value={editDate}
            class="h-10 w-full rounded-xl border border-input bg-surface-raised px-2 text-xs text-fg"
          />
        </label>
        <div class="space-y-1">
          <span class="font-semibold text-fg block">Slot</span>
          <Select
            ariaLabel="Meal slot"
            items={SLOT_OPTIONS}
            value={editSlot}
            onchange={(v) => (editSlot = v as typeof editSlot)}
          />
        </div>
        <label class="space-y-1">
          <span class="font-semibold text-fg">Servings</span>
          <input
            type="number"
            step="any"
            min="0.25"
            max="200"
            required
            bind:value={editServings}
            class="h-10 w-full rounded-xl border border-input bg-surface-raised px-2 text-center font-semibold tabular-nums text-fg"
          />
        </label>
      </div>

      <label class="block space-y-1">
        <span class="font-semibold text-fg">Notes</span>
        <input
          type="text"
          bind:value={editNotes}
          placeholder="Optional notes..."
          class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-xs text-fg"
        />
      </label>

      {#if appState.members.length > 0}
        <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-2">
          <p class="font-semibold text-fg">Per-Member Portions &amp; Plating Tweaks</p>
          {#each appState.members as m (m.id)}
            {@const draft = editMemberTweaks[m.id]}
            {#if draft}
              {@const isDiab = hasDiabetesManagement(m)}
              {@const dp = isDiab ? normalizeDiabetesProfile(m.diabetesProfileJson) : null}
              <div class={`rounded-lg border p-2 space-y-1.5 ${isDiab ? 'border-primary/35 bg-sidebar-accent/20' : 'border-border bg-surface'}`}>
                <div class="flex items-center justify-between gap-2">
                  <span class="font-bold text-fg flex items-center gap-1">
                    {#if isDiab}<Droplets class="h-3 w-3 text-primary" />{/if}
                    {m.displayName}
                  </span>
                  <div class="flex items-center gap-1.5">
                    <input
                      type="number"
                      step="any"
                      min="0.1"
                      max="6"
                      bind:value={draft.portion}
                      aria-label={`${m.displayName} portion`}
                      class="h-8 w-14 rounded-lg border border-input bg-surface-raised px-1.5 text-center text-xs font-semibold tabular-nums text-fg"
                    />
                    <span class="text-[10px] text-muted">×</span>
                  </div>
                </div>
                <div class="grid grid-cols-3 gap-1.5">
                  <input
                    type="number"
                    min="0"
                    max="300"
                    bind:value={draft.targetCarbsG}
                    placeholder={dp?.perMealCarbTargetG != null ? `${dp.perMealCarbTargetG}g C` : 'Carbs (g)'}
                    aria-label={`${m.displayName} target carbs`}
                    class="h-8 rounded-lg border border-input bg-surface-raised px-2 text-[11px] tabular-nums text-fg"
                  />
                  <input
                    type="text"
                    maxlength="240"
                    bind:value={draft.carbSwap}
                    placeholder="Carb / starch swap"
                    aria-label={`${m.displayName} carb swap`}
                    class="col-span-2 h-8 rounded-lg border border-input bg-surface-raised px-2 text-[11px] text-fg"
                  />
                </div>
                <input
                  type="text"
                  maxlength="400"
                  bind:value={draft.platingNote}
                  placeholder="Plating note (e.g. sauce on the side)"
                  aria-label={`${m.displayName} plating note`}
                  class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-[11px] text-fg"
                />
              </div>
            {/if}
          {/each}
        </div>
      {/if}

      <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-2.5">
        <p class="font-semibold text-fg">Needed Items on This Meal</p>
        {#if editingEntry.items && editingEntry.items.length > 0}
          <div class="space-y-1.5">
            {#each editingEntry.items as item (item.id)}
              <div class="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5">
                <span class="truncate font-medium text-fg">
                  {item.quantity}{item.unit ? ` ${item.unit}` : ''} {item.name}
                </span>
                <button
                  type="button"
                  onclick={() => void removeCustomItem(item.id)}
                  aria-label={`Remove ${item.name}`}
                  class="text-muted hover:text-danger cursor-pointer"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
            {/each}
          </div>
        {/if}

        <div class="grid grid-cols-12 gap-1.5">
          <input
            type="text"
            bind:value={editNewItemName}
            placeholder="Item name..."
            class="col-span-12 h-9 rounded-lg border border-input bg-surface px-2.5 text-xs text-fg"
          />
          <input
            type="number"
            step="any"
            min="0.01"
            bind:value={editNewItemQty}
            aria-label="Quantity"
            class="col-span-3 h-9 rounded-lg border border-input bg-surface px-2 text-center text-xs tabular-nums text-fg"
          />
          <input
            type="text"
            bind:value={editNewItemUnit}
            aria-label="Unit"
            placeholder="Unit"
            class="col-span-4 h-9 rounded-lg border border-input bg-surface px-2 text-xs text-fg"
          />
          <select
            bind:value={editNewItemCategory}
            aria-label="Aisle"
            class="col-span-5 h-9 rounded-lg border border-input bg-surface px-1.5 text-[11px] text-fg"
          >
            <option value="">Auto aisle</option>
            {#each GROCERY_AISLES as aisle (aisle)}
              <option value={aisle}>{aisle}</option>
            {/each}
          </select>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          class="w-full"
          disabled={addingEditItem || !editNewItemName.trim()}
          onclick={() => void addCustomItem()}
        >
          <Plus class="h-3.5 w-3.5" /> Add Needed Item
        </Button>
      </div>

      <div class="flex gap-2 pt-1">
        <Button type="button" variant="ghost" class="flex-1" onclick={() => (editOpen = false)}>Cancel</Button>
        <Button type="submit" variant="primary" class="flex-1" disabled={savingEdit}>
          {savingEdit ? 'Saving...' : 'Save Changes'}
        </Button>
      </div>
    </form>
  {/if}
</Sheet>
