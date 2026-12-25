<script lang="ts">
  import { onMount } from 'svelte'
  import { goto } from '$app/navigation'
  import { page } from '$app/state'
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
  import {
    Badge,
    Button,
    Card,
    Dialog,
    Select,
    Switch,
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
    type SelectOption,
  } from '@meal-plan/ui'
  import {
    AlertTriangle,
    BookOpen,
    CalendarDays,
    CheckCircle2,
    ChevronLeft,
    ChevronRight,
    Droplets,
    Loader2,
    Pencil,
    Plus,
    Search,
    ShoppingBasket,
    Sparkles,
    Stethoscope,
    Trash2,
    Users,
    UtensilsCrossed,
    X,
  } from '@lucide/svelte'
  import {
    api,
    type MealPlanEntryDTO,
    type MealPlanNeedsSummaryDTO,
    type NutritionKnowledgeDocDTO,
  } from '$lib/client/api'
  import { productImageSrc } from '$lib/client/catalog-api'
  import type { HydratedRecipeDTO } from '$lib/client/cookbooks-api'
  import { normalizeServings } from '$lib/client/log-math'
  import { appState, shiftIsoDate, startOfWeekIso, todayIso } from '$lib/client/state.svelte'
  import MarkdownView from '$lib/components/MarkdownView.svelte'
  import CookbooksHub from '$lib/components/cookbooks/CookbooksHub.svelte'
  import PlanRecipePickerDialog from '$lib/components/cookbooks/PlanRecipePickerDialog.svelte'
  import RecipeDiscoveryModal from '$lib/components/cookbooks/RecipeDiscoveryModal.svelte'
  import MealPlanNeedsPanel from '$lib/components/meals/MealPlanNeedsPanel.svelte'

  // Top Tabs: Weekly Plan & What's Needed (default) | Cookbooks | Nutrition KB
  let activeTab = $state<'plan' | 'cookbooks' | 'kb'>('plan')
  let loadedRecipeCount = $state(0)
  let cookbooksHub = $state<ReturnType<typeof CookbooksHub> | null>(null)

  // Recipe Discovery Modal (AI Hunter + 5-Layer URL Importer)
  let discoveryOpen = $state(false)
  let discoveryTab = $state<'hunt' | 'url'>('hunt')
  let discoveryCookbookId = $state<string | null>(null)
  let lastHandledUrlKey = ''

  // Deep-link params from Job Queue / navigation
  const initialCookbookId = $derived(page.url.searchParams.get('cookbook'))
  const initialFamilyId = $derived(page.url.searchParams.get('family'))
  const urlTabParam = $derived(page.url.searchParams.get('tab'))

  // Weekly Meal Calendar State
  let weekStart = $state(startOfWeekIso(todayIso()))
  const weekEnd = $derived(shiftIsoDate(weekStart, 6))
  let entries = $state<MealPlanEntryDTO[]>([])
  let loadingPlan = $state(true)
  let generatingPlan = $state(false)
  let planGenResponse = $state<string | null>(null)
  let needsRefreshKey = $state(0)
  let needsSummary = $state<MealPlanNeedsSummaryDTO>({
    totalCount: 0,
    neededCount: 0,
    haveItCount: 0,
    onListCount: 0,
    unsentNeededCount: 0,
    estimatedTotalCents: null,
  })

  // Plan Meal Picker Dialog (Cookbook recipes OR Quick / Ad-Hoc meals)
  let pickerOpen = $state(false)
  let pickerDate = $state(todayIso())
  let pickerSlot = $state<'breakfast' | 'lunch' | 'dinner' | 'snack'>('dinner')
  let pickerMode = $state<'recipe' | 'adhoc'>('recipe')
  let pickerPreselectedRecipe = $state<HydratedRecipeDTO | null>(null)

  // Edit Planned Meal Dialog (servings, slot, date, title, notes, custom needed items, per-member tweaks)
  interface MemberTweakDraft {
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
  let editMemberTweaks = $state<Record<string, MemberTweakDraft>>({})
  let savingEdit = $state(false)
  let editNewItemName = $state('')
  let editNewItemQty = $state('1')
  let editNewItemUnit = $state('')
  let editNewItemCategory = $state<GroceryAisle | ''>('')
  let addingEditItem = $state(false)

  const PORTION_PRESETS = [0.5, 0.75, 1, 1.25, 1.5] as const
  const diabeticMembers = $derived(appState.members.filter((m) => hasDiabetesManagement(m)))
  const defaultCarbChoiceGrams = $derived.by(() => {
    const first = diabeticMembers[0]
    if (!first) return 15
    return normalizeDiabetesProfile(first.diabetesProfileJson).carbChoiceGrams || 15
  })

  function getEntryMemberDisplay(entry: MealPlanEntryDTO) {
    const rows: Array<{
      id: string
      firstName: string
      portion: number
      isDiabetic: boolean
      perMealCarbTargetG: number | null
      estCarbsG: number | null
      carbSwap: string | null
      platingNote: string | null
      targetCarbsG: number | null
      hasTweak: boolean
      overBudget: boolean
    }> = []

    const recipeCarbs = entry.recipe?.carbsPerServingG ?? null

    for (const m of appState.members) {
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
      rows.push({
        id: m.id,
        firstName: m.displayName.split(' ')[0] ?? m.displayName,
        portion,
        isDiabetic,
        perMealCarbTargetG: dp?.perMealCarbTargetG ?? null,
        estCarbsG,
        carbSwap,
        platingNote,
        targetCarbsG,
        hasTweak,
        overBudget,
      })
    }

    return rows
  }

  function getEntryGlycemicSummary(entry: MealPlanEntryDTO) {
    if (!entry.recipe) return null
    const carbsG = Number(entry.recipe.carbsPerServingG ?? 0)
    const fiberG = Number(entry.recipe.fiberPerServingG ?? 0)
    const fatG = Number(entry.recipe.fatPerServingG ?? 0)
    const proteinG = Number(entry.recipe.proteinPerServingG ?? 0)
    const sugarG = Number(entry.recipe.sugarPerServingG ?? 0)
    const addedSugarG = Number(entry.recipe.addedSugarPerServingG ?? 0)

    const netCarbsG = computeNetCarbsG(carbsG, fiberG)
    const carbChoices = computeCarbChoices(carbsG, defaultCarbChoiceGrams)
    const baseAssessment = assessMealGlycemicImpact({
      carbsG,
      fiberG,
      sugarG,
      addedSugarG,
      proteinG,
      fatG,
      carbChoiceGrams: defaultCarbChoiceGrams,
    })

    const budgetWarnings: Array<{ label: string; severe: boolean }> = []
    for (const dm of diabeticMembers) {
      const dp = normalizeDiabetesProfile(dm.diabetesProfileJson)
      if (dp.perMealCarbTargetG == null) continue
      const tweak = entry.memberTweaksJson?.[dm.id]
      const portion = tweak?.portionMultiplier ?? entry.memberPortionsJson?.[dm.id] ?? 1
      const memberCarbs =
        typeof tweak?.targetCarbsG === 'number' ? tweak.targetCarbsG : Math.round(carbsG * portion)
      const firstName = dm.displayName.split(' ')[0] ?? dm.displayName
      if (memberCarbs > dp.perMealCarbTargetG) {
        budgetWarnings.push({
          label: `${firstName}: ~${Math.round(memberCarbs)}g > ${dp.perMealCarbTargetG}g budget`,
          severe: true,
        })
      } else if (carbsG > dp.perMealCarbTargetG) {
        budgetWarnings.push({
          label: `Base ${Math.round(carbsG)}g > ${firstName} ${dp.perMealCarbTargetG}g`,
          severe: false,
        })
      }
    }

    return {
      carbsG: Math.round(carbsG * 10) / 10,
      fiberG: Math.round(fiberG * 10) / 10,
      netCarbsG,
      carbChoices,
      fatProteinDelayWarning: baseAssessment.fatProteinDelayWarning,
      budgetWarnings,
    }
  }

  // AI Generate Weekly Meal Plan modal
  type CalorieFocus = 'maintain' | 'fat_loss' | 'muscle_gain' | 'family_default'
  type ProteinFocus = 'standard' | 'high' | 'very_high'
  type PrepEffort = 'quick_15' | 'weeknight_30' | 'batch_prep' | 'mixed'
  const SLOT_OPTIONS: SelectOption[] = [
    { value: 'breakfast', label: 'Breakfast' },
    { value: 'lunch', label: 'Lunch' },
    { value: 'dinner', label: 'Dinner' },
    { value: 'snack', label: 'Snack' },
  ]
  const CALORIE_FOCUS_OPTIONS: SelectOption[] = [
    { value: 'family_default', label: 'Use each member’s targets', description: 'Follow household profile calorie goals' },
    { value: 'fat_loss', label: 'Fat loss (adults)', description: 'Moderate adult deficit; kids always fully fueled' },
    { value: 'maintain', label: 'Maintain', description: 'Hold current weight' },
    { value: 'muscle_gain', label: 'Lean gain', description: 'Small surplus for training adults' },
  ]
  const PROTEIN_FOCUS_OPTIONS: SelectOption[] = [
    { value: 'standard', label: 'Standard protein' },
    { value: 'high', label: 'High protein (~30g+/meal)' },
    { value: 'very_high', label: 'Very high protein (~40g+/meal)' },
  ]
  const PREP_EFFORT_OPTIONS: SelectOption[] = [
    { value: 'quick_15', label: '≤15 min quick meals' },
    { value: 'weeknight_30', label: '≤30 min weeknight' },
    { value: 'batch_prep', label: 'Sunday batch prep + reheat' },
    { value: 'mixed', label: 'Mixed (quick weekdays, fun weekend)' },
  ]
  const GEN_SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'] as const
  let genOpen = $state(false)
  let genForm = $state({
    calorieFocus: 'family_default' as CalorieFocus,
    proteinFocus: 'high' as ProteinFocus,
    prepEffort: 'weeknight_30' as PrepEffort,
    slots: { breakfast: false, lunch: false, dinner: true, snack: false },
    kidFriendly: false,
    prioritizePantry: true,
    useCookbook: true,
    preferences: '',
  })
  let genElapsed = $state(0)
  let genBaselineCount = $state(0)
  let genLiveCount = $state(0)
  let genError = $state<string | null>(null)
  let genDone = $state(false)

  // Clinical Nutrition RAG KB State
  let kbQuery = $state('')
  let kbTopic = $state('all')
  let kbDocs = $state<NutritionKnowledgeDocDTO[]>([])
  let loadingKb = $state(false)
  let expandedDocId = $state<string | null>(null)

  const SLOT_ORDER: Record<string, number> = { breakfast: 0, lunch: 1, dinner: 2, snack: 3 }

  const weekDays = $derived(
    Array.from({ length: 7 }, (_, i) => {
      const iso = shiftIsoDate(weekStart, i)
      const [y, m, d] = iso.split('-').map(Number)
      const dt = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1)
      return {
        iso,
        weekday: dt.toLocaleDateString(undefined, { weekday: 'short' }),
        dayNum: dt.getDate(),
        monthShort: dt.toLocaleDateString(undefined, { month: 'short' }),
      }
    }),
  )

  const hasKids = $derived(appState.members.some((m) => m.role === 'child'))
  const kbTopics = $derived(['all', ...new Set(kbDocs.map((d) => d.topic))])
  const filteredKbDocs = $derived(kbDocs.filter((d) => kbTopic === 'all' || d.topic === kbTopic))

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

  async function loadKb() {
    loadingKb = true
    try {
      kbDocs = await api.searchNutritionKb(kbQuery.trim())
      if (kbDocs.length > 0 && !expandedDocId) {
        expandedDocId = kbDocs[0]!.id
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to load clinical KB', 'danger')
    } finally {
      loadingKb = false
    }
  }

  onMount(() => {
    void loadKb()
  })

  // Deep-link rule: auto-select 'cookbooks' whenever ?cookbook=, ?family=, or ?tab=cookbooks|hunt|import is present.
  $effect(() => {
    const tabParam = urlTabParam
    const cbId = initialCookbookId
    const famId = initialFamilyId
    const key = `${page.url.pathname}?tab=${tabParam ?? ''}&cookbook=${cbId ?? ''}&family=${famId ?? ''}`
    if (key === lastHandledUrlKey) return
    lastHandledUrlKey = key

    if (cbId || famId || tabParam === 'cookbooks' || tabParam === 'hunt' || tabParam === 'import') {
      activeTab = 'cookbooks'
      if (tabParam === 'hunt' || tabParam === 'import') {
        discoveryTab = tabParam === 'import' ? 'url' : 'hunt'
        discoveryCookbookId = cbId
        discoveryOpen = true
      }
    } else if (tabParam === 'kb') {
      activeTab = 'kb'
    } else if (tabParam === 'plan' || tabParam === 'calendar') {
      activeTab = 'plan'
    }
  })

  $effect(() => {
    void weekStart
    void loadMealPlan()
  })

  function defaultPickerDateForWeek(): string {
    const today = todayIso()
    return today >= weekStart && today <= weekEnd ? today : weekStart
  }

  function openPlanPicker(opts?: {
    date?: string
    slot?: 'breakfast' | 'lunch' | 'dinner' | 'snack'
    mode?: 'recipe' | 'adhoc'
    recipe?: HydratedRecipeDTO | null
  }) {
    pickerDate = opts?.date ?? defaultPickerDateForWeek()
    pickerSlot = opts?.slot ?? 'dinner'
    pickerMode = opts?.recipe ? 'recipe' : (opts?.mode ?? 'recipe')
    pickerPreselectedRecipe = opts?.recipe ?? null
    pickerOpen = true
  }

  function openEditModal(entry: MealPlanEntryDTO) {
    editingEntry = entry
    editTitle = entry.title
    editDate = entry.planDate
    editSlot = entry.mealSlot
    editServings = String(entry.servings ?? entry.recipe?.servings ?? 1)
    editNotes = entry.notes ?? ''
    const nextTweaks: Record<string, MemberTweakDraft> = {}
    for (const m of appState.members) {
      const existingTweak = entry.memberTweaksJson?.[m.id]
      const existingPortion = existingTweak?.portionMultiplier ?? entry.memberPortionsJson?.[m.id] ?? 1
      nextTweaks[m.id] = {
        portion: String(existingPortion),
        targetCarbsG: existingTweak?.targetCarbsG != null ? String(existingTweak.targetCarbsG) : '',
        carbSwap: existingTweak?.carbSwap ?? '',
        platingNote: existingTweak?.platingNote ?? '',
      }
    }
    editMemberTweaks = nextTweaks
    editNewItemName = ''
    editNewItemQty = '1'
    editNewItemUnit = ''
    editNewItemCategory = ''
    editOpen = true
  }

  async function saveEditEntry(e: SubmitEvent) {
    e.preventDefault()
    if (!editingEntry || savingEdit) return
    const title = editTitle.trim()
    if (!title) return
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
        title,
        planDate: editDate,
        mealSlot: editSlot,
        servings,
        notes: editNotes.trim() || null,
        memberPortionsJson,
        memberTweaksJson,
      })
      appState.pushToast(`Updated "${title}"`, 'success')
      editOpen = false
      await loadMealPlan()
      needsRefreshKey += 1
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not update meal', 'danger')
    } finally {
      savingEdit = false
    }
  }

  async function addItemToEditingEntry() {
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

  async function removeMealPlanCustomItem(itemId: string) {
    try {
      await api.deleteMealPlanItem(itemId)
      await loadMealPlan()
      needsRefreshKey += 1
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not remove item', 'danger')
    }
  }

  async function adjustEntryServings(entry: MealPlanEntryDTO, delta: number) {
    const current = entry.servings ?? entry.recipe?.servings ?? 1
    const next = Math.max(0.5, Math.round((current + delta) * 2) / 2)
    try {
      await api.updateMealPlanEntry(entry.id, { servings: next })
      entries = entries.map((e) => (e.id === entry.id ? { ...e, servings: next } : e))
      needsRefreshKey += 1
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not update servings', 'danger')
    }
  }

  function openGenerateModal() {
    genError = null
    genDone = false
    if (!generatingPlan) genForm.kidFriendly = hasKids
    genOpen = true
  }

  function buildGenerateNotes(): string {
    const slots = (Object.entries(genForm.slots) as Array<[string, boolean]>)
      .filter(([, on]) => on)
      .map(([s]) => s)
    const calorie: Record<CalorieFocus, string> = {
      family_default: 'Calorie focus: hit each member’s profile calorie target.',
      fat_loss: 'Calorie focus: moderate calorie deficit for adults only (children must never be in a deficit).',
      maintain: 'Calorie focus: maintenance calories for every member.',
      muscle_gain: 'Calorie focus: small lean-gain surplus for training adults.',
    }
    const protein: Record<ProteinFocus, string> = {
      standard: 'Protein: standard balanced protein.',
      high: 'Protein: high — aim for ~30g+ protein per adult main meal.',
      very_high: 'Protein: very high — aim for ~40g+ protein per adult main meal.',
    }
    const effort: Record<PrepEffort, string> = {
      quick_15: 'Prep effort: every meal ≤15 minutes hands-on.',
      weeknight_30: 'Prep effort: weeknight meals ≤30 minutes total.',
      batch_prep: 'Prep effort: one Sunday batch-prep session, then quick reheat/assemble meals all week.',
      mixed: 'Prep effort: quick ≤30 min weekdays, more involved weekend meals are OK.',
    }
    return [
      `Plan these meal slots for all 7 days: ${slots.length ? slots.join(', ') : 'dinner'}.`,
      calorie[genForm.calorieFocus],
      protein[genForm.proteinFocus],
      effort[genForm.prepEffort],
      genForm.useCookbook ? 'Reuse saved household cookbook recipes where they fit (reference their recipeId).' : '',
      genForm.preferences.trim() ? `Family preferences: ${genForm.preferences.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n')
  }

  async function handleGenerateWeekPlan() {
    generatingPlan = true
    genDone = false
    genError = null
    planGenResponse = null
    genElapsed = 0
    genBaselineCount = entries.length
    genLiveCount = entries.length
    const targetWeek = weekStart
    const started = Date.now()
    const tick = setInterval(() => (genElapsed = Math.round((Date.now() - started) / 1000)), 1000)
    const poll = setInterval(async () => {
      try {
        const live = await api.getMealPlan(targetWeek)
        genLiveCount = live.length
        if (weekStart === targetWeek) entries = live
      } catch {
        // ignore transient polling errors
      }
    }, 5000)
    try {
      const res = await api.generateMealPlan({
        weekStart: targetWeek,
        notes: buildGenerateNotes(),
        prioritizePantry: appState.pantryEnabled ? genForm.prioritizePantry : undefined,
        kidFriendly: genForm.kidFriendly,
      })
      if (!res.ok && res.error) throw new Error(res.error)
      planGenResponse = res.response ?? null
      genDone = true
      if (weekStart === targetWeek) {
        await loadMealPlan()
        needsRefreshKey += 1
      }
      genLiveCount = weekStart === targetWeek ? entries.length : genLiveCount
      const added = Math.max(0, genLiveCount - genBaselineCount)
      appState.pushToast(
        added > 0 ? `AI Meal Planner added ${added} meal${added === 1 ? '' : 's'} to your week` : 'AI Meal Planner finished',
        'success',
      )
    } catch (err) {
      genError = err instanceof Error ? err.message : 'Plan generation failed'
      appState.pushToast(genError, 'danger')
    } finally {
      clearInterval(tick)
      clearInterval(poll)
      generatingPlan = false
    }
  }

  async function deletePlanEntry(id: string) {
    try {
      await api.deleteMealPlanEntry(id)
      entries = entries.filter((e) => e.id !== id)
      needsRefreshKey += 1
      appState.pushToast('Removed meal from plan', 'info')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Delete failed', 'danger')
    }
  }

  async function logMealEntry(entry: MealPlanEntryDTO) {
    const portion = normalizeServings(
      (appState.activeMemberId ? entry.memberPortionsJson?.[appState.activeMemberId] : undefined) ?? 1,
    )
    try {
      if (entry.recipeId) {
        await api.createLog({
          memberId: appState.activeMemberId,
          logDate: entry.planDate,
          mealSlot: entry.mealSlot,
          recipeId: entry.recipeId,
          title: entry.title,
          captureMethod: 'planned_meal',
          servings: portion,
        })
        appState.pushToast(`Logged "${entry.title}" (${portion}×) for ${entry.planDate}`, 'success')
      } else {
        await api.createLog({
          memberId: appState.activeMemberId,
          logDate: entry.planDate,
          mealSlot: entry.mealSlot,
          title: entry.title,
          rawInputText: portion === 1 ? entry.title : `${portion} servings of ${entry.title}`,
          captureMethod: 'planned_meal',
          servings: portion,
          enqueueSolidify: true,
        })
        appState.pushToast(`Logged "${entry.title}" — AI is researching nutrition`, 'success')
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to log meal', 'danger')
    }
  }

  function scrollToNeedsPanel() {
    if (typeof document !== 'undefined') {
      document.getElementById('whats-needed-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }
</script>

<div class="space-y-5">
  <Tabs bind:value={activeTab}>
    <TabsList>
      <TabsTrigger value="plan" badge={entries.length > 0 ? entries.length : undefined}>
        <CalendarDays class="h-3.5 w-3.5" /> Weekly Plan &amp; What’s Needed
      </TabsTrigger>
      <TabsTrigger value="cookbooks" badge={loadedRecipeCount > 0 ? loadedRecipeCount : undefined}>
        <BookOpen class="h-3.5 w-3.5" /> Cookbooks
      </TabsTrigger>
      <TabsTrigger value="kb">
        <Stethoscope class="h-3.5 w-3.5" /> Nutrition KB
      </TabsTrigger>
    </TabsList>

    <!-- TAB 1 (DEFAULT): WEEKLY MEAL PLAN & WHAT'S NEEDED -->
    <TabsContent value="plan">
      <div data-crew-anchor="recipes" class="space-y-5">
        <Card>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" onclick={() => (weekStart = shiftIsoDate(weekStart, -7))}>
                <ChevronLeft class="h-4 w-4" /> Prev Week
              </Button>
              <Button size="sm" variant="outline" onclick={() => (weekStart = startOfWeekIso(todayIso()))}>
                This Week
              </Button>
              <Button size="sm" variant="secondary" onclick={() => (weekStart = shiftIsoDate(weekStart, 7))}>
                Next Week <ChevronRight class="h-4 w-4" />
              </Button>
              <span class="text-xs font-semibold text-fg ml-1">Week of {weekStart}</span>
            </div>

            <div class="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              {#if needsSummary.neededCount > 0}
                <Button size="sm" variant="outline" onclick={scrollToNeedsPanel}>
                  <ShoppingBasket class="h-3.5 w-3.5 text-primary" />
                  What’s Needed ({needsSummary.neededCount})
                </Button>
              {/if}
              <Button size="sm" variant="secondary" onclick={() => openPlanPicker({ date: defaultPickerDateForWeek(), mode: 'adhoc' })}>
                <UtensilsCrossed class="h-3.5 w-3.5" /> Quick / Ad-Hoc Meal
              </Button>
              <Button size="sm" variant="primary" onclick={() => openPlanPicker({ date: defaultPickerDateForWeek(), mode: 'recipe' })}>
                <Plus class="h-3.5 w-3.5" /> Add Meal
              </Button>
              <Button size="sm" variant="secondary" onclick={openGenerateModal}>
                {#if generatingPlan}
                  <Loader2 class="h-3.5 w-3.5 animate-spin" /> Generating... {genElapsed}s
                {:else}
                  <Sparkles class="h-3.5 w-3.5 text-primary" /> AI Plan Week
                {/if}
              </Button>
            </div>
          </div>

          {#if planGenResponse && !genOpen}
            <div class="mt-3 rounded-xl border border-primary/25 bg-sidebar-accent/40 p-3">
              <div class="flex items-center justify-between gap-2 mb-1">
                <p class="text-xs font-semibold text-sidebar-accent-fg flex items-center gap-1.5">
                  <Sparkles class="h-3.5 w-3.5" /> Meal Planner notes
                </p>
                <button
                  type="button"
                  class="text-muted hover:text-fg cursor-pointer"
                  aria-label="Dismiss planner notes"
                  onclick={() => (planGenResponse = null)}
                >
                  <X class="h-3.5 w-3.5" />
                </button>
              </div>
              <MarkdownView content={planGenResponse} />
            </div>
          {/if}
        </Card>

        <!-- 7-Day Calendar Grid (Mon–Sun) -->
        {#if loadingPlan}
          <p class="py-10 text-center text-xs text-muted">Loading weekly meal calendar...</p>
        {:else}
          <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-7 gap-3">
            {#each weekDays as day (day.iso)}
              {@const dayEntries = entries
                .filter((e) => e.planDate === day.iso)
                .sort((a, b) => (SLOT_ORDER[a.mealSlot] ?? 9) - (SLOT_ORDER[b.mealSlot] ?? 9))}
              {@const isToday = day.iso === todayIso()}
              <div
                class={`flex flex-col rounded-xl border bg-surface p-3 min-h-60 ${
                  isToday ? 'border-primary ring-1 ring-primary/20' : 'border-border'
                }`}
              >
                <div class="flex items-center justify-between border-b border-border pb-2 mb-2.5">
                  <div>
                    <p class={`text-xs font-bold ${isToday ? 'text-primary' : 'text-fg'}`}>
                      {day.weekday} {day.dayNum}
                    </p>
                    <p class="text-[10px] text-muted">{day.monthShort}</p>
                  </div>
                  <button
                    type="button"
                    onclick={() => openPlanPicker({ date: day.iso, mode: 'recipe' })}
                    aria-label={`Schedule meal on ${day.iso}`}
                    title="Add meal on this day"
                    class="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border bg-surface-raised text-muted hover:text-fg hover:bg-hover cursor-pointer"
                  >
                    <Plus class="h-3 w-3" />
                  </button>
                </div>

                <div class="flex-1 space-y-2">
                  {#if dayEntries.length === 0}
                    <p class="text-[11px] text-muted/80 py-3 text-center">Open day</p>
                  {:else}
                    {#each dayEntries as entry (entry.id)}
                      {@const entryThumb = productImageSrc(entry.recipe?.imageUrl)}
                      {@const effServings = entry.servings ?? entry.recipe?.servings ?? 1}
                      {@const glycemic = getEntryGlycemicSummary(entry)}
                      {@const memberRows = getEntryMemberDisplay(entry)}
                      {@const detailedMemberRows = memberRows.filter((r) => r.hasTweak || (r.isDiabetic && r.estCarbsG !== null))}
                      {@const compactMemberRows = memberRows.filter((r) => !r.hasTweak && !(r.isDiabetic && r.estCarbsG !== null))}
                      <div class="rounded-lg border border-border bg-surface-raised p-2.5 space-y-1.5">
                        <div class="flex items-start justify-between gap-1">
                          <Badge tone="primary" class="capitalize">{entry.mealSlot}</Badge>
                          <div class="flex items-center gap-1">
                            <button
                              type="button"
                              onclick={() => openEditModal(entry)}
                              class="text-muted hover:text-primary cursor-pointer p-0.5"
                              aria-label={`Edit ${entry.title}`}
                              title="Edit meal, servings, portions & plating tweaks"
                            >
                              <Pencil class="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onclick={() => deletePlanEntry(entry.id)}
                              class="text-muted hover:text-danger cursor-pointer p-0.5"
                              aria-label={`Remove ${entry.title}`}
                              title="Remove"
                            >
                              <Trash2 class="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        {#if entryThumb}
                          <img
                            src={entryThumb}
                            alt=""
                            loading="lazy"
                            referrerpolicy="no-referrer"
                            class="h-16 w-full rounded-md object-cover"
                          />
                        {/if}

                        {#if entry.recipeId}
                          <a
                            href={`/meals/recipes/${entry.recipeId}`}
                            class="block text-xs font-semibold text-fg leading-snug hover:text-primary"
                          >
                            {entry.title}
                          </a>
                          {#if entry.recipe && entry.recipe.caloriesPerServing > 0}
                            <p class="text-[10px] text-muted tabular-nums">
                              {#if appState.isKidProfile}
                                {entry.recipe.proteinPerServingG}g protein / srv
                              {:else}
                                {Math.round(entry.recipe.caloriesPerServing)} kcal · {entry.recipe.proteinPerServingG}g P / srv
                              {/if}
                            </p>
                          {/if}
                          {#if glycemic && (glycemic.carbsG > 0 || glycemic.fiberG > 0)}
                            <p class="text-[10px] text-muted tabular-nums leading-snug">
                              <span class="font-semibold text-macro-carbs">{glycemic.carbsG}g C</span>
                              · {glycemic.fiberG}g fib
                              · <span class="font-medium text-fg">{glycemic.netCarbsG}g net</span>
                              · {glycemic.carbChoices} ch ({defaultCarbChoiceGrams}g)
                            </p>
                          {/if}
                        {:else}
                          <p class="text-xs font-semibold text-fg leading-snug">{entry.title}</p>
                        {/if}

                        <!-- Diabetic Carb Budget & Delayed Rise Badges -->
                        {#if glycemic && (glycemic.budgetWarnings.length > 0 || glycemic.fatProteinDelayWarning)}
                          <div class="flex flex-wrap gap-1">
                            {#each glycemic.budgetWarnings as warn (warn.label)}
                              <span
                                class={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold leading-tight ${
                                  warn.severe
                                    ? 'border border-warning/40 bg-warning/15 text-warning'
                                    : 'border border-border bg-surface text-muted'
                                }`}
                              >
                                <AlertTriangle class="h-2.5 w-2.5 shrink-0" /> {warn.label}
                              </span>
                            {/each}
                            {#if glycemic.fatProteinDelayWarning}
                              <span class="inline-flex items-center gap-0.5 rounded border border-warning/35 bg-warning/10 px-1.5 py-0.5 text-[10px] font-medium text-warning leading-tight">
                                High Fat+Protein · delayed rise
                              </span>
                            {/if}
                          </div>
                        {/if}

                        {#if entry.notes}
                          <p class="rounded border-l-2 border-primary/40 bg-surface px-1.5 py-1 text-[10px] italic text-muted leading-snug">
                            {entry.notes}
                          </p>
                        {/if}

                        <!-- Servings Quick Adjuster -->
                        <div class="flex items-center justify-between gap-1 rounded-md border border-border/80 bg-surface px-1.5 py-0.5 text-[10px]">
                          <span class="text-muted">Servings</span>
                          <div class="flex items-center gap-1 tabular-nums font-semibold text-fg">
                            <button
                              type="button"
                              onclick={() => void adjustEntryServings(entry, -1)}
                              aria-label={`Decrease servings for ${entry.title}`}
                              class="px-1 text-muted hover:text-primary cursor-pointer"
                            >
                              −
                            </button>
                            <span>{effServings}</span>
                            <button
                              type="button"
                              onclick={() => void adjustEntryServings(entry, 1)}
                              aria-label={`Increase servings for ${entry.title}`}
                              class="px-1 text-muted hover:text-primary cursor-pointer"
                            >
                              +
                            </button>
                          </div>
                        </div>

                        <!-- Custom Needed Items Attached to This Meal -->
                        {#if entry.items && entry.items.length > 0}
                          <div class="space-y-1 pt-0.5">
                            <p class="text-[10px] font-semibold text-muted">Needed items:</p>
                            <div class="flex flex-wrap gap-1">
                              {#each entry.items as item (item.id)}
                                <span class="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 text-[10px] text-fg">
                                  <span class="truncate max-w-28">{item.quantity}{item.unit ? ` ${item.unit}` : ''} {item.name}</span>
                                </span>
                              {/each}
                            </div>
                          </div>
                        {/if}

                        <!-- Per-Member Differentiated Plating Details -->
                        {#if detailedMemberRows.length > 0}
                          <div class="space-y-1 pt-0.5">
                            {#each detailedMemberRows as row (row.id)}
                              <div
                                class={`rounded-md border px-1.5 py-1 text-[10px] leading-snug ${
                                  row.overBudget
                                    ? 'border-warning/40 bg-warning/10'
                                    : row.isDiabetic
                                      ? 'border-primary/30 bg-sidebar-accent/35'
                                      : 'border-border bg-surface'
                                }`}
                              >
                                <div class="flex flex-wrap items-center gap-1 font-semibold text-fg tabular-nums">
                                  {#if row.isDiabetic}
                                    <Droplets class="h-2.5 w-2.5 text-primary shrink-0" />
                                  {/if}
                                  <span>{row.firstName}</span>
                                  <span class="text-muted">· {row.portion}×</span>
                                  {#if row.estCarbsG !== null}
                                    <span class={row.overBudget ? 'text-warning' : 'text-macro-carbs'}>
                                      · ~{row.estCarbsG}g C
                                    </span>
                                  {/if}
                                </div>
                                {#if row.carbSwap || row.platingNote}
                                  <p class="text-muted mt-0.5">
                                    {#if row.carbSwap}<span class="text-fg font-medium">{row.carbSwap}</span>{/if}
                                    {#if row.carbSwap && row.platingNote} · {/if}
                                    {#if row.platingNote}{row.platingNote}{/if}
                                  </p>
                                {/if}
                              </div>
                            {/each}
                          </div>
                        {/if}

                        {#if compactMemberRows.length > 0}
                          <div class="flex flex-wrap gap-1">
                            {#each compactMemberRows as row (row.id)}
                              <span class="rounded bg-surface border border-border px-1.5 py-0.5 text-[10px] text-muted tabular-nums">
                                {row.firstName}: {row.portion}×
                              </span>
                            {/each}
                          </div>
                        {/if}

                        <button
                          type="button"
                          onclick={() => logMealEntry(entry)}
                          class="mt-1 inline-flex w-full items-center justify-center gap-1 rounded-md border border-primary/30 bg-sidebar-accent/60 py-1 text-[11px] font-semibold text-sidebar-accent-fg hover:brightness-95 cursor-pointer"
                        >
                          <CheckCircle2 class="h-3 w-3" /> 1-Tap Log
                        </button>
                      </div>
                    {/each}
                  {/if}
                </div>
              </div>
            {/each}
          </div>
        {/if}

        <!-- Live Integrated "What's Needed This Week" Panel -->
        <section id="whats-needed-panel" aria-label="What's Needed This Week">
          <Card
            title="What’s Needed This Week"
            subtitle={`Aggregated ingredients & custom items for ${weekStart} to ${weekEnd} — mark anything you already have for this week, then build your grocery list.`}
          >
            <MealPlanNeedsPanel
              {weekStart}
              {weekEnd}
              refreshKey={needsRefreshKey}
              onNeedsChanged={(next) => (needsSummary = next)}
              onSentToGroceryList={(res) => {
                void goto(`/groceries?list=${encodeURIComponent(res.listId)}`)
              }}
            />
          </Card>
        </section>
      </div>
    </TabsContent>

    <!-- TAB 2: COOKBOOKS HUB -->
    <TabsContent value="cookbooks">
      <CookbooksHub
        bind:this={cookbooksHub}
        recipeBasePath="/meals/recipes"
        {initialCookbookId}
        {initialFamilyId}
        onRecipesLoaded={(list) => (loadedRecipeCount = list.length)}
        onPlanRecipe={(rec) => openPlanPicker({ recipe: rec, mode: 'recipe' })}
        onOpenDiscovery={(ctx) => {
          discoveryTab = 'hunt'
          discoveryCookbookId = ctx?.cookbookId ?? initialCookbookId
          discoveryOpen = true
        }}
      />
    </TabsContent>

    <!-- TAB 3: MEDICAL & DIET RESEARCH KB -->
    <TabsContent value="kb">
      <div class="space-y-4">
        <Card
          title="Evidence-Based Clinical Nutrition & Habit Research KB"
          subtitle="Peer-reviewed nutrition protocols used to guide family meal planning."
        >
          <div class="flex flex-col sm:flex-row gap-2.5">
            <div class="relative flex-1 min-w-0">
              <Search class="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted" />
              <input
                type="text"
                bind:value={kbQuery}
                oninput={() => void loadKb()}
                placeholder="Search protein leverage, liquid calories, fiber, NOVA 4, pediatric nutrition..."
                class="h-9 w-full rounded-lg border border-input bg-surface-raised pl-9 pr-3 text-sm text-fg focus:border-primary focus:outline-none"
              />
            </div>
            <div class="flex flex-wrap gap-1.5">
              {#each kbTopics as topic (topic)}
                <button
                  type="button"
                  onclick={() => (kbTopic = topic)}
                  class={`rounded-lg border px-2.5 py-1.5 text-xs font-medium capitalize cursor-pointer ${
                    kbTopic === topic
                      ? 'border-primary bg-primary text-primary-fg'
                      : 'border-border bg-surface-raised text-muted hover:text-fg'
                  }`}
                >
                  {topic.replace(/-/g, ' ')}
                </button>
              {/each}
            </div>
          </div>
        </Card>

        {#if loadingKb}
          <p class="py-8 text-center text-xs text-muted">Searching clinical nutrition library...</p>
        {:else}
          <div class="space-y-3">
            {#each filteredKbDocs as doc (doc.id)}
              <Card title={doc.title} subtitle={doc.citation}>
                {#snippet actions()}
                  <Badge tone="primary" class="capitalize">{doc.topic.replace(/-/g, ' ')}</Badge>
                  <Button
                    size="sm"
                    variant="ghost"
                    onclick={() => (expandedDocId = expandedDocId === doc.id ? null : doc.id)}
                  >
                    {expandedDocId === doc.id ? 'Collapse' : 'Read Full Paper Notes'}
                  </Button>
                {/snippet}

                <p class="text-xs text-fg mb-2.5">{doc.summary}</p>
                <div class="flex flex-wrap gap-1.5 mb-2">
                  {#each doc.tags as tag, tIdx (`${tag}-${tIdx}`)}
                    <Badge tone="neutral">#{tag}</Badge>
                  {/each}
                </div>

                {#if expandedDocId === doc.id}
                  <div class="mt-3 rounded-xl border border-border bg-surface-raised p-4">
                    <MarkdownView content={doc.bodyMarkdown} />
                  </div>
                {/if}
              </Card>
            {/each}
          </div>
        {/if}
      </div>
    </TabsContent>
  </Tabs>
</div>

<!-- Plan Meal Picker Dialog (Cookbook recipes OR Quick / Ad-Hoc meals) -->
<PlanRecipePickerDialog
  bind:open={pickerOpen}
  initialDate={pickerDate}
  initialSlot={pickerSlot}
  initialMode={pickerMode}
  preselectedRecipe={pickerPreselectedRecipe}
  onclose={() => (pickerOpen = false)}
  onscheduled={() => {
    void loadMealPlan()
    needsRefreshKey += 1
    activeTab = 'plan'
  }}
/>

<!-- Edit Planned Meal Dialog (Title, Date, Slot, Servings & Custom Needed Items) -->
<Dialog
  bind:open={editOpen}
  onclose={() => (editOpen = false)}
  size="lg"
  title="Edit Planned Meal"
  description="Adjust servings, reschedule, or manage needed items for this planned meal."
>
  {#if editingEntry}
    <form id="edit-meal-form" onsubmit={saveEditEntry} class="space-y-4 text-xs">
      <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
        <label class="sm:col-span-5 space-y-1">
          <span class="font-medium text-fg">Meal Title</span>
          <input
            type="text"
            required
            bind:value={editTitle}
            class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg focus:border-primary focus:outline-none"
          />
        </label>
        <label class="sm:col-span-3 space-y-1">
          <span class="font-medium text-fg">Date</span>
          <input
            type="date"
            required
            bind:value={editDate}
            class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg"
          />
        </label>
        <div class="sm:col-span-2 space-y-1">
          <span class="font-medium text-fg block">Slot</span>
          <Select
            ariaLabel="Meal slot"
            items={SLOT_OPTIONS}
            value={editSlot}
            onchange={(v) => (editSlot = v as typeof editSlot)}
          />
        </div>
        <label class="sm:col-span-2 space-y-1">
          <span class="font-medium text-fg">Servings</span>
          <input
            type="number"
            step="any"
            min="0.25"
            max="200"
            required
            bind:value={editServings}
            class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2 text-center font-semibold tabular-nums text-fg"
          />
        </label>
      </div>

      <label class="block space-y-1">
        <span class="font-medium text-fg">Notes (optional)</span>
        <input
          type="text"
          bind:value={editNotes}
          placeholder="Prep notes or reminders..."
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg"
        />
      </label>

      <!-- Per-Member Portions & Diabetic Plating Tweaks -->
      {#if appState.members.length > 0}
        <div class="rounded-xl border border-border bg-surface-raised/60 p-3 space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p class="font-semibold text-fg flex items-center gap-1.5">
                <Users class="h-3.5 w-3.5 text-primary" />
                Per-Member Portions &amp; Diabetic Plating Tweaks
              </p>
              <p class="text-[11px] text-muted">
                Differentiate starch swaps, portion sizes, and plating instructions for each family member from one shared meal.
              </p>
            </div>
            {#if editingEntry.recipe}
              <Badge tone="neutral">
                Base: {Math.round(editingEntry.recipe.carbsPerServingG)}g C · {computeNetCarbsG(editingEntry.recipe.carbsPerServingG, editingEntry.recipe.fiberPerServingG)}g net / srv
              </Badge>
            {/if}
          </div>

          <div class="space-y-2">
            {#each appState.members as m (m.id)}
              {@const draft = editMemberTweaks[m.id]}
              {#if draft}
                {@const isDiab = hasDiabetesManagement(m)}
                {@const dp = isDiab ? normalizeDiabetesProfile(m.diabetesProfileJson) : null}
                {@const portionNum = Number(draft.portion) > 0 ? Number(draft.portion) : 1}
                {@const scaledCarbs = editingEntry.recipe ? Math.round(editingEntry.recipe.carbsPerServingG * portionNum) : null}
                {@const overLimit = Boolean(dp?.perMealCarbTargetG != null && scaledCarbs !== null && scaledCarbs > dp.perMealCarbTargetG)}
                <div
                  class={`rounded-lg border p-2.5 space-y-2 ${
                    isDiab ? 'border-primary/35 bg-sidebar-accent/20' : 'border-border bg-surface'
                  }`}
                >
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="font-bold text-fg">{m.displayName}</span>
                      {#if isDiab}
                        <Badge tone="warning">
                          <Droplets class="h-2.5 w-2.5" />
                          {dp?.perMealCarbTargetG != null ? `≤${dp.perMealCarbTargetG}g carbs/meal` : 'Diabetes Profile'}
                        </Badge>
                      {/if}
                    </div>
                    {#if scaledCarbs !== null}
                      <span
                        class={`text-[11px] font-semibold tabular-nums ${
                          overLimit ? 'text-warning' : isDiab ? 'text-success' : 'text-muted'
                        }`}
                      >
                        ~{scaledCarbs}g carbs at {portionNum}×
                      </span>
                    {/if}
                  </div>

                  <div class="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                    <div class="sm:col-span-5 space-y-1">
                      <span class="text-[10px] text-muted block">Portion Multiplier</span>
                      <div class="flex items-center gap-1">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          max="20"
                          bind:value={draft.portion}
                          aria-label={`${m.displayName} portion multiplier`}
                          class="h-8 w-16 rounded-lg border border-input bg-surface-raised px-2 text-center text-xs font-semibold tabular-nums text-fg"
                        />
                        <div class="flex flex-wrap gap-1">
                          {#each PORTION_PRESETS as preset (preset)}
                            <button
                              type="button"
                              onclick={() => (draft.portion = String(preset))}
                              class={`h-7 rounded border px-1.5 text-[10px] font-semibold tabular-nums cursor-pointer ${
                                Math.abs(portionNum - preset) < 0.01
                                  ? 'border-primary bg-primary text-primary-fg'
                                  : 'border-border bg-surface-raised text-muted hover:text-fg'
                              }`}
                            >
                              {preset}×
                            </button>
                          {/each}
                        </div>
                      </div>
                    </div>

                    <label class="sm:col-span-2 space-y-1">
                      <span class="text-[10px] text-muted">Target Carbs (g)</span>
                      <input
                        type="number"
                        step="1"
                        min="0"
                        max="300"
                        bind:value={draft.targetCarbsG}
                        placeholder={dp?.perMealCarbTargetG != null ? String(dp.perMealCarbTargetG) : 'opt'}
                        class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs tabular-nums text-fg"
                      />
                    </label>

                    <label class="sm:col-span-5 space-y-1">
                      <span class="text-[10px] text-muted">Carb / Starch Swap</span>
                      <input
                        type="text"
                        maxlength="240"
                        bind:value={draft.carbSwap}
                        placeholder="e.g. Cauliflower rice + 1/3 cup brown rice"
                        class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg"
                      />
                    </label>
                  </div>

                  <label class="block space-y-1">
                    <span class="text-[10px] text-muted">Plating Note</span>
                    <input
                      type="text"
                      maxlength="400"
                      bind:value={draft.platingNote}
                      placeholder="e.g. Extra chicken, sauce on the side"
                      class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg"
                    />
                  </label>
                </div>
              {/if}
            {/each}
          </div>
        </div>
      {/if}

      <!-- Custom Needed Items on this Meal -->
      <div class="rounded-xl border border-border bg-surface-raised/60 p-3 space-y-2.5">
        <p class="font-semibold text-fg">
          {editingEntry.recipeId ? 'Extra Needed Items on This Meal' : 'Ingredients / Items Needed for This Meal'}
        </p>

        {#if editingEntry.items && editingEntry.items.length > 0}
          <div class="space-y-1.5">
            {#each editingEntry.items as item (item.id)}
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
                  onclick={() => void removeMealPlanCustomItem(item.id)}
                  aria-label={`Remove ${item.name}`}
                  class="text-muted hover:text-danger cursor-pointer"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
            {/each}
          </div>
        {:else}
          <p class="text-[11px] text-muted">No custom items attached yet.</p>
        {/if}

        <div class="grid grid-cols-12 gap-1.5 items-center">
          <input
            type="text"
            bind:value={editNewItemName}
            placeholder="Add needed item (e.g. Tortillas)"
            class="col-span-12 sm:col-span-5 h-8 rounded-lg border border-input bg-surface px-2.5 text-xs text-fg"
          />
          <input
            type="number"
            step="any"
            min="0.01"
            bind:value={editNewItemQty}
            aria-label="Quantity"
            class="col-span-4 sm:col-span-2 h-8 rounded-lg border border-input bg-surface px-2 text-center text-xs tabular-nums text-fg"
          />
          <input
            type="text"
            bind:value={editNewItemUnit}
            aria-label="Unit"
            placeholder="Unit"
            class="col-span-4 sm:col-span-2 h-8 rounded-lg border border-input bg-surface px-2 text-xs text-fg"
          />
          <select
            bind:value={editNewItemCategory}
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
            disabled={addingEditItem || !editNewItemName.trim()}
            onclick={() => void addItemToEditingEntry()}
            class="col-span-12 sm:col-span-1 h-8 px-2"
            aria-label="Add item to meal"
          >
            {#if addingEditItem}
              <Loader2 class="h-3.5 w-3.5 animate-spin" />
            {:else}
              <Plus class="h-3.5 w-3.5" />
            {/if}
          </Button>
        </div>
      </div>
    </form>
  {/if}

  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={() => (editOpen = false)}>Cancel</Button>
    <Button type="submit" form="edit-meal-form" size="sm" variant="primary" disabled={savingEdit}>
      {#if savingEdit}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Saving...
      {:else}
        Save Changes
      {/if}
    </Button>
  {/snippet}
</Dialog>

<!-- Streaming AI Recipe Hunter + 5-Layer URL Importer -->
<RecipeDiscoveryModal
  open={discoveryOpen}
  defaultTab={discoveryTab}
  defaultCookbookId={discoveryCookbookId}
  onclose={() => (discoveryOpen = false)}
  onimported={() => {
    cookbooksHub?.refresh()
  }}
/>

<!-- AI Generate Weekly Meal Plan Dialog -->
<Dialog
  open={genOpen}
  onclose={() => (genOpen = false)}
  size="lg"
  title="AI Generate Weekly Meal Plan"
  description={`Week of ${weekStart} · Meal Planner uses your household profiles, cookbook recipes, and local store deals.`}
  closeOnOutsideClick={!generatingPlan}
>
  <div class="space-y-4 text-xs">
    {#if generatingPlan || genDone || genError}
      {@const steps = [
        { label: 'Gathering household profiles, cookbook & deals', at: 0 },
        { label: 'Meal Planner is drafting the week', at: 4 },
        { label: 'Balancing calories, protein & prep effort', at: 20 },
        { label: 'Saving meals to your calendar', at: 40 },
      ]}
      {@const added = Math.max(0, genLiveCount - genBaselineCount)}
      <div class="space-y-3">
        <ol class="space-y-2">
          {#each steps as step, i (`${step.label}-${i}`)}
            {@const next = steps[i + 1]}
            {@const reached = genDone || genElapsed >= step.at}
            {@const active = generatingPlan && reached && (!next || genElapsed < next.at)}
            <li class="flex items-center gap-2">
              {#if genDone || (reached && !active && !genError)}
                <CheckCircle2 class="h-4 w-4 text-success shrink-0" />
              {:else if active}
                <Loader2 class="h-4 w-4 animate-spin text-primary shrink-0" />
              {:else}
                <span class="h-4 w-4 shrink-0 rounded-full border border-border"></span>
              {/if}
              <span class={reached ? 'text-fg' : 'text-muted'}>{step.label}</span>
            </li>
          {/each}
        </ol>

        <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-raised px-3 py-2">
          <span class="text-muted tabular-nums">Elapsed {genElapsed}s</span>
          <span class="font-semibold text-fg tabular-nums">
            {added} meal{added === 1 ? '' : 's'} added to this week{generatingPlan ? ' so far' : ''}
          </span>
        </div>

        {#if genError}
          <div class="rounded-xl border border-danger/30 bg-danger/10 p-3 space-y-1">
            <p class="font-semibold text-danger">Generation failed</p>
            <p class="text-fg">{genError}</p>
          </div>
        {/if}

        {#if genDone && planGenResponse}
          <div class="max-h-72 overflow-y-auto rounded-xl border border-primary/25 bg-sidebar-accent/40 p-3">
            <MarkdownView content={planGenResponse} />
          </div>
        {/if}
      </div>
    {:else}
      {#if appState.members.length > 0}
        <div class="rounded-lg border border-border bg-surface-raised p-2.5 space-y-1.5">
          <p class="font-semibold text-fg flex items-center gap-1.5"><Users class="h-3.5 w-3.5" /> Planning for</p>
          <div class="flex flex-wrap gap-1.5">
            {#each appState.members as m (m.id)}
              <span class="rounded-md border border-border bg-surface px-2 py-1 text-[11px] text-fg">
                {m.displayName}
                <span class="text-muted capitalize">· {m.role}{m.dailyCalorieTarget ? ` · ${m.dailyCalorieTarget} kcal` : ''}{m.dailyProteinTargetG ? ` · ${m.dailyProteinTargetG}g P` : ''}</span>
              </span>
            {/each}
          </div>
          <p class="text-[11px] text-muted">Allergies and dislikes from each profile are sent automatically.</p>
        </div>
      {/if}

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div class="space-y-1">
          <span class="text-[11px] text-muted block">Calorie focus</span>
          <Select ariaLabel="Calorie focus" items={CALORIE_FOCUS_OPTIONS} value={genForm.calorieFocus} onchange={(v) => (genForm.calorieFocus = v as CalorieFocus)} />
        </div>
        <div class="space-y-1">
          <span class="text-[11px] text-muted block">Protein focus</span>
          <Select ariaLabel="Protein focus" items={PROTEIN_FOCUS_OPTIONS} value={genForm.proteinFocus} onchange={(v) => (genForm.proteinFocus = v as ProteinFocus)} />
        </div>
        <div class="space-y-1">
          <span class="text-[11px] text-muted block">Prep effort</span>
          <Select ariaLabel="Prep effort" items={PREP_EFFORT_OPTIONS} value={genForm.prepEffort} onchange={(v) => (genForm.prepEffort = v as PrepEffort)} />
        </div>
      </div>

      <div class="space-y-1">
        <span class="text-[11px] text-muted block">Meals to plan each day</span>
        <div class="flex flex-wrap gap-1.5">
          {#each GEN_SLOTS as slot (slot)}
            <button
              type="button"
              onclick={() => (genForm.slots[slot] = !genForm.slots[slot])}
              aria-pressed={genForm.slots[slot]}
              class={`rounded-md border px-2.5 py-1 capitalize cursor-pointer ${
                genForm.slots[slot]
                  ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg font-semibold'
                  : 'border-border bg-surface-raised text-muted hover:text-fg'
              }`}
            >
              {slot}
            </button>
          {/each}
        </div>
      </div>

      <label class="block space-y-1">
        <span class="text-[11px] text-muted">Family preferences (optional)</span>
        <textarea
          rows="3"
          bind:value={genForm.preferences}
          placeholder="Cuisines you love, foods to avoid, budget, nights you eat out, equipment you want to use..."
          class="w-full rounded-lg border border-input bg-surface-raised p-2 text-fg focus:border-primary focus:outline-none"
        ></textarea>
      </label>

      <div class={`grid grid-cols-1 ${appState.pantryEnabled ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-2`}>
        <div class="flex h-9 items-center rounded-lg border border-border bg-surface-raised px-3">
          <Switch bind:checked={genForm.kidFriendly} label="Kid-friendly" />
        </div>
        <div class="flex h-9 items-center rounded-lg border border-border bg-surface-raised px-3">
          <Switch bind:checked={genForm.useCookbook} label="Reuse cookbook" />
        </div>
        {#if appState.pantryEnabled}
          <div class="flex h-9 items-center rounded-lg border border-border bg-surface-raised px-3">
            <Switch bind:checked={genForm.prioritizePantry} label="Use pantry first" />
          </div>
        {/if}
      </div>

      {#if entries.length > 0}
        <p class="text-[11px] text-warning">
          This week already has {entries.length} planned meal{entries.length === 1 ? '' : 's'}. New meals are added alongside them.
        </p>
      {/if}
    {/if}
  </div>

  {#snippet footer()}
    {#if generatingPlan}
      <Button type="button" size="sm" variant="secondary" onclick={() => (genOpen = false)}>Run in background</Button>
    {:else if genDone || genError}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onclick={() => {
          genDone = false
          genError = null
        }}
      >
        Adjust &amp; regenerate
      </Button>
      <Button type="button" size="sm" variant="primary" onclick={() => (genOpen = false)}>
        {genDone ? 'View week' : 'Close'}
      </Button>
    {:else}
      <Button type="button" size="sm" variant="ghost" onclick={() => (genOpen = false)}>Cancel</Button>
      <Button type="button" size="sm" variant="primary" onclick={handleGenerateWeekPlan}>
        <Sparkles class="h-3.5 w-3.5" /> Generate Plan
      </Button>
    {/if}
  {/snippet}
</Dialog>
