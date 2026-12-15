<script lang="ts">
  import { onMount } from 'svelte'
  import { page } from '$app/state'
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
    BookOpen,
    CalendarDays,
    CheckCircle2,
    ChevronLeft,
    ChevronRight,
    Loader2,
    Plus,
    Search,
    ShoppingCart,
    Sparkles,
    Stethoscope,
    Trash2,
    Users,
    X,
  } from '@lucide/svelte'
  import {
    api,
    type MealPlanEntryDTO,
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
  import WeekShoppingPreviewDialog from '$lib/components/cookbooks/WeekShoppingPreviewDialog.svelte'

  // Top Tabs: Cookbooks (default) | Weekly Meal Plan | Nutrition KB
  let activeTab = $state<'cookbooks' | 'calendar' | 'kb'>('cookbooks')
  let loadedRecipeCount = $state(0)
  let cookbooksHub = $state<ReturnType<typeof CookbooksHub> | null>(null)

  // Recipe Discovery Modal (AI Hunter + 5-Layer URL Importer)
  let discoveryOpen = $state(false)
  let discoveryTab = $state<'hunt' | 'url'>('hunt')
  let discoveryCookbookId = $state<string | null>(null)
  let lastHandledTabParam = ''

  // Deep-link params from Job Queue / navigation
  const initialCookbookId = $derived(page.url.searchParams.get('cookbook'))
  const initialFamilyId = $derived(page.url.searchParams.get('family'))
  const urlTabParam = $derived(page.url.searchParams.get('tab'))

  // Weekly Meal Calendar State
  let weekStart = $state(startOfWeekIso(todayIso()))
  let entries = $state<MealPlanEntryDTO[]>([])
  let loadingPlan = $state(true)
  let generatingPlan = $state(false)
  let planGenResponse = $state<string | null>(null)

  // Upgraded Plan Recipe Picker & Week Shopping Preview Dialogs
  let pickerOpen = $state(false)
  let pickerDate = $state(todayIso())
  let pickerSlot = $state<'breakfast' | 'lunch' | 'dinner' | 'snack'>('dinner')
  let pickerPreselectedRecipe = $state<HydratedRecipeDTO | null>(null)
  let shoppingPreviewOpen = $state(false)

  // AI Generate Weekly Meal Plan modal
  type CalorieFocus = 'maintain' | 'fat_loss' | 'muscle_gain' | 'family_default'
  type ProteinFocus = 'standard' | 'high' | 'very_high'
  type PrepEffort = 'quick_15' | 'weeknight_30' | 'batch_prep' | 'mixed'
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
    prioritizePantry: true,
    kidFriendly: false,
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

  $effect(() => {
    const tabParam = urlTabParam
    if (!tabParam) {
      lastHandledTabParam = ''
      return
    }
    const key = `${page.url.pathname}?${page.url.searchParams.toString()}`
    if (key === lastHandledTabParam) return
    lastHandledTabParam = key

    if (tabParam === 'calendar' || tabParam === 'plan') {
      activeTab = 'calendar'
    } else if (tabParam === 'kb') {
      activeTab = 'kb'
    } else if (tabParam === 'hunt' || tabParam === 'import') {
      activeTab = 'cookbooks'
      discoveryTab = tabParam === 'import' ? 'url' : 'hunt'
      discoveryCookbookId = initialCookbookId
      discoveryOpen = true
    } else {
      activeTab = 'cookbooks'
    }
  })

  $effect(() => {
    void weekStart
    void loadMealPlan()
  })

  function openPlanPicker(opts?: {
    date?: string
    slot?: 'breakfast' | 'lunch' | 'dinner' | 'snack'
    recipe?: HydratedRecipeDTO | null
  }) {
    pickerDate = opts?.date ?? todayIso()
    pickerSlot = opts?.slot ?? 'dinner'
    pickerPreselectedRecipe = opts?.recipe ?? null
    pickerOpen = true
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
        prioritizePantry: genForm.prioritizePantry,
        kidFriendly: genForm.kidFriendly,
      })
      if (!res.ok && res.error) throw new Error(res.error)
      planGenResponse = res.response ?? null
      genDone = true
      if (weekStart === targetWeek) await loadMealPlan()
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
        // Server instantiates decomposed recipe food_log_items with household bindings!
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
</script>

<div class="space-y-5">
  <Tabs bind:value={activeTab}>
    <TabsList>
      <TabsTrigger value="cookbooks" badge={loadedRecipeCount > 0 ? loadedRecipeCount : undefined}>
        <BookOpen class="h-3.5 w-3.5" /> Cookbooks
      </TabsTrigger>
      <TabsTrigger value="calendar" badge={entries.length > 0 ? entries.length : undefined}>
        <CalendarDays class="h-3.5 w-3.5" /> Weekly Meal Plan
      </TabsTrigger>
      <TabsTrigger value="kb">
        <Stethoscope class="h-3.5 w-3.5" /> Nutrition KB
      </TabsTrigger>
    </TabsList>

    <!-- TAB 1 (DEFAULT): COOKBOOKS HUB -->
    <TabsContent value="cookbooks">
      <CookbooksHub
        bind:this={cookbooksHub}
        recipeBasePath="/meals/recipes"
        {initialCookbookId}
        {initialFamilyId}
        onRecipesLoaded={(list) => (loadedRecipeCount = list.length)}
        onPlanRecipe={(rec) => openPlanPicker({ recipe: rec })}
        onOpenDiscovery={(ctx) => {
          discoveryTab = 'hunt'
          discoveryCookbookId = ctx?.cookbookId ?? initialCookbookId
          discoveryOpen = true
        }}
      />
    </TabsContent>

    <!-- TAB 2: WEEKLY MEAL PLAN (UPGRADED WITH PICKER & STORE-GROUPED SHOPPING PREVIEW) -->
    <TabsContent value="calendar">
      <div class="space-y-4">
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
              <Button
                size="sm"
                variant="secondary"
                disabled={entries.length === 0}
                onclick={() => (shoppingPreviewOpen = true)}
                title={entries.length === 0
                  ? 'Plan some meals first'
                  : 'Preview store-grouped shopping haul with Pantry items auto-excluded'}
              >
                <ShoppingCart class="h-3.5 w-3.5" /> Preview Week’s Shopping List
              </Button>
              <Button size="sm" variant="secondary" onclick={() => openPlanPicker({ date: todayIso() })}>
                <Plus class="h-3.5 w-3.5" /> Schedule Recipe
              </Button>
              <Button size="sm" variant="primary" onclick={openGenerateModal}>
                {#if generatingPlan}
                  <Loader2 class="h-3.5 w-3.5 animate-spin" /> Generating... {genElapsed}s
                {:else}
                  <Sparkles class="h-3.5 w-3.5" /> AI Generate Weekly Meal Plan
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

        <!-- 7-Day Grid -->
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
                    onclick={() => openPlanPicker({ date: day.iso })}
                    aria-label={`Schedule meal on ${day.iso}`}
                    title="Schedule meal on this day"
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
                      <div class="rounded-lg border border-border bg-surface-raised p-2.5 space-y-1.5">
                        <div class="flex items-start justify-between gap-1">
                          <Badge tone="primary" class="capitalize">{entry.mealSlot}</Badge>
                          <button
                            type="button"
                            onclick={() => deletePlanEntry(entry.id)}
                            class="text-muted hover:text-danger cursor-pointer"
                            aria-label={`Remove ${entry.title}`}
                            title="Remove"
                          >
                            <Trash2 class="h-3 w-3" />
                          </button>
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
                        {:else}
                          <p class="text-xs font-semibold text-fg leading-snug">{entry.title}</p>
                        {/if}

                        {#if appState.members.length > 0}
                          <div class="flex flex-wrap gap-1">
                            {#each appState.members as m (m.id)}
                              <span class="rounded bg-surface border border-border px-1.5 py-0.5 text-[10px] text-muted">
                                {m.displayName.split(' ')[0]}: {entry.memberPortionsJson?.[m.id] ?? 1}x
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
      </div>
    </TabsContent>

    <!-- TAB 3: MEDICAL & DIET RESEARCH KB (RETAINED) -->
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
                  {#each doc.tags as tag (tag)}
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

<!-- Upgraded Weekly Meal Plan Recipe Picker -->
<PlanRecipePickerDialog
  bind:open={pickerOpen}
  initialDate={pickerDate}
  initialSlot={pickerSlot}
  preselectedRecipe={pickerPreselectedRecipe}
  onclose={() => (pickerOpen = false)}
  onscheduled={() => {
    void loadMealPlan()
    activeTab = 'calendar'
  }}
/>

<!-- Store-Grouped, Pantry-Aware Week Shopping Preview Dialog -->
<WeekShoppingPreviewDialog
  bind:open={shoppingPreviewOpen}
  {weekStart}
  {entries}
  onclose={() => (shoppingPreviewOpen = false)}
/>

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
  description={`Week of ${weekStart} · Meal Planner uses your household profiles, pantry, cookbook, and store deals.`}
  closeOnOutsideClick={!generatingPlan}
>
  <div class="space-y-4 text-xs">
    {#if generatingPlan || genDone || genError}
      {@const steps = [
        { label: 'Gathering household profiles, pantry, cookbook & deals', at: 0 },
        { label: 'Meal Planner is drafting the week', at: 4 },
        { label: 'Balancing calories, protein & prep effort', at: 20 },
        { label: 'Saving meals to your calendar', at: 40 },
      ]}
      {@const added = Math.max(0, genLiveCount - genBaselineCount)}
      <div class="space-y-3">
        <ol class="space-y-2">
          {#each steps as step, i (step.label)}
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

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <div class="flex h-9 items-center rounded-lg border border-border bg-surface-raised px-3">
          <Switch bind:checked={genForm.prioritizePantry} label="Use pantry first" />
        </div>
        <div class="flex h-9 items-center rounded-lg border border-border bg-surface-raised px-3">
          <Switch bind:checked={genForm.kidFriendly} label="Kid-friendly" />
        </div>
        <div class="flex h-9 items-center rounded-lg border border-border bg-surface-raised px-3">
          <Switch bind:checked={genForm.useCookbook} label="Reuse cookbook" />
        </div>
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
