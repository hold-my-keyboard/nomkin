<script lang="ts">
  import type { Snippet } from 'svelte'
  import { goto } from '$app/navigation'
  import { sanitizeHref } from '$lib/client/markdown'
  import {
    AlertTriangle,
    Archive,
    ArrowLeft,
    BookOpen,
    BookPlus,
    CalendarDays,
    ChefHat,
    ChevronRight,
    Clock,
    Droplets,
    ExternalLink,
    GitFork,
    Globe2,
    Home,
    Layers,
    ListChecks,
    Loader2,
    PenLine,
    Plus,
    Share2,
    Sparkles,
    Sprout,
    Star,
    UtensilsCrossed,
  } from '@lucide/svelte'
  import {
    assessMealGlycemicImpact,
    computeCarbChoices,
    computeNetCarbsG,
    formatCents,
    hasDiabetesManagement,
    normalizeDiabetesProfile,
  } from '@meal-plan/domain'
  import {
    Badge,
    Button,
    Card,
    Dialog,
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
  } from '@meal-plan/ui'
  import { api, type CookbookDTO, type DishFamilyDTO, type MealSlot } from '$lib/client/api'
  import { productImageSrc } from '$lib/client/catalog-api'
  import {
    cookbooksApi,
    type CanonicalRecipeSummaryDTO,
    type HydratedRecipeDTO,
    type RecipeCookbookMembershipDTO,
  } from '$lib/client/cookbooks-api'
  import { appState, todayIso } from '$lib/client/state.svelte'
  import CookbookShareModal from './CookbookShareModal.svelte'
  import CookModeOverlay from './CookModeOverlay.svelte'
  import PlanRecipePickerDialog from './PlanRecipePickerDialog.svelte'
  import RecipeFormModal from './RecipeFormModal.svelte'
  import RecipeIngredientsPanel from './RecipeIngredientsPanel.svelte'
  import RecipeInstructionsPanel from './RecipeInstructionsPanel.svelte'
  import RecipeVariantsPanel from './RecipeVariantsPanel.svelte'
  import RecipeWikiPanel from './RecipeWikiPanel.svelte'
  import WikiHistoryDrawer from './WikiHistoryDrawer.svelte'

  interface Props {
    recipeId: string
    backHref?: string
    recipeBasePath?: string
    compact?: boolean
    isPediatric?: boolean
    /** Clean Phase 3D hook for mounting PromoteToGlobalModal. */
    onOpenPromote?: (recipe: HydratedRecipeDTO) => void
    /** Clean Phase 3D hook for mounting LocalStoreMatcherModal. */
    onOpenStoreMatcher?: (recipe: HydratedRecipeDTO) => void
    /** Optional Phase 3D slot receiving live recipe + refresh helper. */
    extraModals?: Snippet<[{ recipe: HydratedRecipeDTO; refresh: () => Promise<void> }]>
  }

  let {
    recipeId,
    backHref = '/meals',
    recipeBasePath = '/meals/recipes',
    compact = false,
    isPediatric,
    onOpenPromote,
    onOpenStoreMatcher,
    extraModals,
  }: Props = $props()

  let loading = $state(true)
  let errorMsg = $state<string | null>(null)
  let recipe = $state<HydratedRecipeDTO | null>(null)
  let canonicalRecipe = $state<CanonicalRecipeSummaryDTO | null>(null)
  let memberCookbooks = $state<RecipeCookbookMembershipDTO[]>([])
  let canEdit = $state(false)
  let canEditWiki = $state(false)
  let canDelete = $state(false)

  let allCookbooks = $state<CookbookDTO[]>([])
  let allFamilies = $state<DishFamilyDTO[]>([])

  // Live Serving Scaler
  let scaleFactor = $state(1)
  let customServingsOpen = $state(false)
  let customServingsValue = $state(4)

  // Tabs & Overlays
  let activeTab = $state<'ingredients' | 'instructions' | 'wiki' | 'variants'>('ingredients')
  let cookModeOpen = $state(false)
  let historyOpen = $state(false)
  let editOpen = $state(false)
  let shareOpen = $state(false)
  let planOpen = $state(false)
  let logModalOpen = $state(false)
  let cookbookPickerOpen = $state(false)
  let archiveConfirmOpen = $state(false)

  // Quick Log Meal form
  let logMemberId = $state('')
  let logMealSlot = $state<MealSlot>('dinner')
  let logServings = $state(1)
  let logDate = $state(todayIso())
  let loggingMeal = $state(false)

  let forking = $state(false)
  let archiving = $state(false)
  let imageBroken = $state(false)
  let addingToCbId = $state('')

  const pediatricMode = $derived(isPediatric ?? appState.isKidProfile)
  const canMutateHousehold = $derived(appState.isHouseholdAdmin || appState.isAdmin)

  const macros = $derived.by(() => {
    if (!recipe) return null
    return recipe.localMacrosPerServing ?? recipe.canonicalMacrosPerServing
  })

  const proteinDensity = $derived(
    macros && macros.calories > 0 ? Math.round((macros.proteinG / macros.calories) * 1000) / 10 : 0,
  )

  const diabeticMembers = $derived(appState.members.filter((m) => hasDiabetesManagement(m)))

  const carbChoiceGrams = $derived.by(() => {
    const first = diabeticMembers[0]
    if (!first) return 15
    return normalizeDiabetesProfile(first.diabetesProfileJson).carbChoiceGrams || 15
  })

  const netCarbsG = $derived(macros ? computeNetCarbsG(macros.carbsG, macros.fiberG) : 0)
  const carbChoices = $derived(macros ? computeCarbChoices(macros.carbsG, carbChoiceGrams) : 0)

  const baseGlycemicAssessment = $derived.by(() => {
    if (!macros) return null
    return assessMealGlycemicImpact({
      carbsG: macros.carbsG,
      fiberG: macros.fiberG,
      sugarG: macros.sugarG,
      addedSugarG: macros.addedSugarG,
      proteinG: macros.proteinG,
      fatG: macros.fatG,
      carbChoiceGrams,
    })
  })

  const diabeticMemberAssessments = $derived.by(() => {
    if (!macros || diabeticMembers.length === 0) return []
    return diabeticMembers.map((m) => {
      const profile = normalizeDiabetesProfile(m.diabetesProfileJson)
      const assessment = assessMealGlycemicImpact({
        carbsG: macros.carbsG,
        fiberG: macros.fiberG,
        sugarG: macros.sugarG,
        addedSugarG: macros.addedSugarG,
        proteinG: macros.proteinG,
        fatG: macros.fatG,
        perMealCarbTargetG: profile.perMealCarbTargetG,
        carbChoiceGrams: profile.carbChoiceGrams,
      })
      return {
        id: m.id,
        displayName: m.displayName,
        profile,
        assessment,
      }
    })
  })

  const totalMinutes = $derived(
    recipe ? (recipe.prepMinutes ?? 0) + (recipe.cookMinutes ?? 0) : 0,
  )

  const scaledServingsCount = $derived(
    recipe ? Math.round(recipe.servings * scaleFactor * 10) / 10 : 1,
  )

  const breadcrumbSegments = $derived.by(() => {
    if (!recipe?.dishFamily?.path) return []
    return recipe.dishFamily.path
      .split('/')
      .filter(Boolean)
      .map((seg) => seg.replace(/-/g, ' '))
  })

  const heroImageSrc = $derived(recipe?.imageUrl && !imageBroken ? productImageSrc(recipe.imageUrl) : null)

  const shareParentCookbook = $derived.by(() => {
    const owned = memberCookbooks.find((c) => c.scope !== 'global')
    if (owned) return { id: owned.id, title: owned.title }
    const def = allCookbooks.find((c) => c.scope === 'household' && c.isDefault) ?? allCookbooks.find((c) => c.scope !== 'global')
    return def ? { id: def.id, title: def.title } : null
  })

  let loadSeq = 0

  export async function loadRecipe(silent = false) {
    if (!recipeId) return
    const seq = ++loadSeq
    if (!silent) loading = true
    errorMsg = null
    imageBroken = false
    try {
      const [detail, cbRes, famRes] = await Promise.all([
        cookbooksApi.getRecipe(recipeId),
        cookbooksApi.listCookbooks('all').catch(() => ({ cookbooks: [], sharedWithUs: [], total: 0 })),
        cookbooksApi.listDishFamilies().catch(() => ({ tree: [], families: [], total: 0 })),
      ])
      if (seq !== loadSeq) return
      recipe = detail.recipe
      canonicalRecipe = detail.canonicalRecipe
      memberCookbooks = detail.cookbooks
      canEdit = detail.canEdit
      canEditWiki = detail.canEditWiki
      canDelete = detail.canDelete
      allCookbooks = cbRes.cookbooks
      allFamilies = famRes.families
      customServingsValue = detail.recipe.servings || 4
    } catch (err) {
      if (seq !== loadSeq) return
      errorMsg = err instanceof Error ? err.message : 'Could not load recipe'
    } finally {
      if (seq === loadSeq) loading = false
    }
  }

  $effect(() => {
    void recipeId
    recipe = null
    scaleFactor = 1
    customServingsOpen = false
    void loadRecipe(false)
  })

  $effect(() => {
    if (typeof window === 'undefined') return
    const onJobFinished = (event: Event) => {
      const detail = (event as CustomEvent<{ jobType?: string; entityId?: string | null }>).detail
      if (detail?.jobType !== 'match_recipe_stores' && detail?.jobType !== 'promote_recipe') return
      if (detail.entityId && detail.entityId !== recipeId) return
      void loadRecipe(true)
    }
    window.addEventListener('mealplan:job-finished', onJobFinished)
    return () => window.removeEventListener('mealplan:job-finished', onJobFinished)
  })

  function applyCustomServings() {
    if (!recipe || !recipe.servings) return
    const target = Number(customServingsValue)
    if (Number.isFinite(target) && target > 0) {
      scaleFactor = Math.max(0.1, Math.min(20, target / recipe.servings))
    }
  }

  function openLogDialog() {
    const h = new Date().getHours()
    logMealSlot = h < 10 ? 'breakfast' : h < 15 ? 'lunch' : h < 21 ? 'dinner' : 'snack'
    logMemberId = appState.activeMemberId ?? appState.members[0]?.id ?? ''
    logDate = todayIso()
    logServings = 1
    logModalOpen = true
  }

  async function handleLogMeal(e: SubmitEvent) {
    e.preventDefault()
    if (!recipe || loggingMeal) return
    loggingMeal = true
    try {
      await api.createLog({
        memberId: logMemberId || appState.activeMemberId,
        logDate,
        mealSlot: logMealSlot,
        recipeId: recipe.id,
        title: recipe.title,
        captureMethod: 'manual',
        servings: Math.max(0.25, Number(logServings) || 1),
      })
      logModalOpen = false
      appState.pushToast(`Logged "${recipe.title}" (${logServings}×) to Food Log`, 'success')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not log meal', 'danger')
    } finally {
      loggingMeal = false
    }
  }

  async function handleForkToFamily() {
    if (!recipe || forking) return
    forking = true
    try {
      const res = await cookbooksApi.forkRecipe(recipe.id)
      appState.pushToast(`Forked "${res.recipe.title}" into your Family Cookbook`, 'success')
      await goto(`${recipeBasePath}/${res.recipe.id}`)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not fork recipe', 'danger')
    } finally {
      forking = false
    }
  }

  async function handleArchive() {
    if (!recipe || archiving) return
    archiving = true
    try {
      await cookbooksApi.archiveRecipe(recipe.id)
      archiveConfirmOpen = false
      appState.pushToast(`Archived "${recipe.title}"`, 'info')
      await goto(backHref)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not archive recipe', 'danger')
    } finally {
      archiving = false
    }
  }

  async function handleAddToCookbook(cbId: string) {
    if (!recipe || !cbId) return
    addingToCbId = cbId
    try {
      await cookbooksApi.addRecipeToCookbook(cbId, { recipeId: recipe.id })
      appState.pushToast('Added recipe to cookbook', 'success')
      await loadRecipe()
      cookbookPickerOpen = false
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not place recipe', 'danger')
    } finally {
      addingToCbId = ''
    }
  }

  function handlePromoteClick() {
    if (!recipe) return
    if (onOpenPromote) {
      onOpenPromote(recipe)
      return
    }
    appState.pushToast('Promote to Global Studio will open here once mounted.', 'info')
  }
</script>

<div class="space-y-4">
  <!-- Canonical Breadcrumb -->
  <nav aria-label="Breadcrumb" class="flex flex-wrap items-center gap-1.5 text-xs text-muted">
    <a
      href={backHref}
      class="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 font-medium text-fg hover:bg-hover transition"
    >
      <ArrowLeft class="h-3.5 w-3.5" /> Cookbooks
    </a>

    {#each breadcrumbSegments as seg, idx (`${seg}-${idx}`)}
      <ChevronRight class="h-3.5 w-3.5 shrink-0 opacity-60" />
      <span class="capitalize">{seg}</span>
    {/each}

    {#if recipe}
      <ChevronRight class="h-3.5 w-3.5 shrink-0 opacity-60" />
      <span class="font-semibold text-fg truncate max-w-xs">{recipe.title}</span>
    {/if}
  </nav>

  {#if loading}
    <Card>
      <div class="flex items-center justify-center gap-2 py-16 text-xs text-muted">
        <Loader2 class="h-5 w-5 animate-spin text-primary" /> Loading recipe &amp; local bindings...
      </div>
    </Card>
  {:else if errorMsg || !recipe}
    <Card>
      <div class="py-12 text-center space-y-3">
        <p class="text-sm font-semibold text-danger">{errorMsg ?? 'Recipe not found'}</p>
        <a
          href={backHref}
          class="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-fg"
        >
          Back to Cookbooks
        </a>
      </div>
    </Card>
  {:else}
    <!-- Hero Card -->
    <section class="overflow-hidden rounded-2xl border border-border bg-surface shadow-xs">
      <div class="grid grid-cols-1 lg:grid-cols-12">
        <!-- Cover Visual -->
        <div class="relative h-56 sm:h-64 lg:h-auto lg:col-span-5 bg-surface-raised overflow-hidden">
          {#if heroImageSrc}
            <img
              src={heroImageSrc}
              alt={recipe.title}
              referrerpolicy="no-referrer"
              onerror={() => (imageBroken = true)}
              class="h-full w-full object-cover"
            />
            <div class="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-black/20"></div>
          {:else}
            <div class="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-emerald-500/20 via-teal-400/10 to-surface-raised p-6">
              <div class="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/25 bg-white/25 backdrop-blur-xs">
                <ChefHat class="h-8 w-8 text-primary" />
              </div>
              <span class="text-xs font-semibold uppercase tracking-wider text-muted">
                {recipe.dishFamily?.name ?? recipe.effortLevel.replace(/_/g, ' ')}
              </span>
            </div>
          {/if}

          <!-- Overlay Badges -->
          <div class="absolute inset-x-3 top-3 flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="inline-flex items-center gap-1 rounded-full border border-border/60 bg-surface/90 px-2.5 py-0.5 text-[11px] font-semibold text-fg shadow-xs backdrop-blur">
                {#if recipe.scope === 'global'}
                  <Globe2 class="h-3 w-3 text-primary" /> Global Official
                {:else}
                  <Home class="h-3 w-3 text-primary" /> Family Recipe
                {/if}
              </span>
              <span class="rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-mono font-semibold text-white backdrop-blur-xs">
                v{recipe.currentRevision ?? 1}
              </span>
            </div>

            {#if recipe.kidFriendlyScore && recipe.kidFriendlyScore >= 4}
              <span class="inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300 backdrop-blur-xs">
                <Star class="h-3 w-3 fill-amber-300" /> {recipe.kidFriendlyScore}/5 Kid-Approved
              </span>
            {/if}
          </div>
        </div>

        <!-- Hero Info, Scaler, Macros & Cost Strip -->
        <div class="lg:col-span-7 p-4 sm:p-5 flex flex-col justify-between gap-4">
          <div class="space-y-3">
            <div>
              <div class="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                {#if recipe.dishFamily}
                  <Badge tone="primary">{recipe.dishFamily.name}</Badge>
                {/if}
                {#if totalMinutes > 0}
                  <span class="inline-flex items-center gap-1 tabular-nums">
                    <Clock class="h-3 w-3" /> {totalMinutes} min total
                    {#if recipe.prepMinutes || recipe.cookMinutes}
                      ({recipe.prepMinutes ?? 0}m prep / {recipe.cookMinutes ?? 0}m cook)
                    {/if}
                  </span>
                {/if}
                {#if recipe.sourceUrl}
                  {@const safeSourceUrl = sanitizeHref(recipe.sourceUrl)}
                  {#if safeSourceUrl}
                    <a
                      href={safeSourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      <ExternalLink class="h-3 w-3" /> {recipe.sourceName || 'Source'}
                    </a>
                  {/if}
                {:else if recipe.sourceName}
                  <span>· {recipe.sourceName}</span>
                {/if}
              </div>

              <h1 class="mt-1.5 text-xl sm:text-2xl font-bold leading-tight text-fg">
                {recipe.title}
              </h1>

              {#if recipe.summary}
                <p class="mt-1 text-xs sm:text-sm text-muted leading-relaxed">{recipe.summary}</p>
              {/if}
            </div>

            <!-- Live Serving Scaler -->
            <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs">
              <div class="flex items-center gap-1.5">
                <UtensilsCrossed class="h-3.5 w-3.5 text-primary" />
                <span class="font-semibold text-fg">Yield:</span>
                <span class="font-bold tabular-nums text-primary">{scaledServingsCount} servings</span>
                {#if scaleFactor !== 1}
                  <span class="text-[11px] text-muted">(base {recipe.servings})</span>
                {/if}
              </div>

              <div class="flex flex-wrap items-center gap-1">
                {#each [0.5, 1, 2, 4] as mult (mult)}
                  <button
                    type="button"
                    onclick={() => {
                      scaleFactor = mult
                      customServingsOpen = false
                      customServingsValue = Math.round(recipe!.servings * mult * 10) / 10
                    }}
                    class={`h-7 cursor-pointer rounded-md border px-2 text-[11px] font-semibold tabular-nums transition ${
                      !customServingsOpen && Math.abs(scaleFactor - mult) < 0.01
                        ? 'border-primary bg-primary text-primary-fg'
                        : 'border-border bg-surface text-fg hover:bg-hover'
                    }`}
                  >
                    {mult}×
                  </button>
                {/each}
                <button
                  type="button"
                  onclick={() => (customServingsOpen = !customServingsOpen)}
                  class={`h-7 cursor-pointer rounded-md border px-2 text-[11px] font-semibold transition ${
                    customServingsOpen
                      ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg'
                      : 'border-border bg-surface text-muted hover:text-fg'
                  }`}
                >
                  Custom
                </button>
                {#if customServingsOpen}
                  <input
                    type="number"
                    min="0.5"
                    max="100"
                    step="any"
                    bind:value={customServingsValue}
                    oninput={applyCustomServings}
                    aria-label="Custom servings"
                    class="h-7 w-16 rounded-md border border-primary bg-surface px-2 text-center text-xs tabular-nums text-fg"
                  />
                {/if}
              </div>
            </div>

            <!-- Per-Serving Macros Bar (Pediatric-Aware + Carb Counting Details) -->
            {#if macros}
              <div class="overflow-hidden rounded-xl border border-border bg-surface-raised">
                <div class="grid grid-cols-2 sm:grid-cols-5 text-center tabular-nums">
                  {#if pediatricMode}
                    <div class="bg-success/10 px-2 py-2.5">
                      <p class="text-[10px] font-medium uppercase tracking-wide text-muted flex items-center justify-center gap-1">
                        <Sprout class="h-3 w-3 text-success" /> Growth Fuel
                      </p>
                      <p class="text-base font-bold text-success">Balanced</p>
                    </div>
                  {:else}
                    <div class="px-2 py-2.5">
                      <p class="text-[10px] font-medium uppercase tracking-wide text-muted">Calories</p>
                      <p class="text-base font-bold text-fg">{Math.round(macros.calories)}</p>
                    </div>
                  {/if}
                  <div class="border-l border-border/60 bg-macro-protein/10 px-2 py-2.5">
                    <p class="text-[10px] font-medium uppercase tracking-wide text-muted">Protein</p>
                    <p class="text-base font-bold text-macro-protein">{macros.proteinG}g</p>
                  </div>
                  <div class="border-t sm:border-t-0 sm:border-l border-border/60 px-2 py-2.5">
                    <p class="text-[10px] font-medium uppercase tracking-wide text-muted">Total Carbs</p>
                    <p class="text-base font-bold text-macro-carbs">{macros.carbsG}g</p>
                  </div>
                  <div class="border-t sm:border-t-0 border-l border-border/60 px-2 py-2.5">
                    <p class="text-[10px] font-medium uppercase tracking-wide text-muted">Fat</p>
                    <p class="text-base font-bold text-macro-fat">{macros.fatG}g</p>
                  </div>
                  <div class="col-span-2 sm:col-span-1 border-t sm:border-t-0 sm:border-l border-border/60 px-2 py-2.5">
                    <p class="text-[10px] font-medium uppercase tracking-wide text-muted">
                      {pediatricMode ? 'Dietary Fiber' : 'Fiber / P-Dens'}
                    </p>
                    <p class="text-sm font-bold text-macro-fiber">
                      {macros.fiberG}g{#if !pediatricMode && proteinDensity > 0}<span class="text-muted font-normal"> · {proteinDensity}</span>{/if}
                    </p>
                  </div>
                </div>

                <!-- Carb Counting Sub-Row (Net Carbs, Added Sugar, Carb Choices) -->
                <div class="grid grid-cols-3 border-t border-border/70 bg-surface/70 text-center tabular-nums text-xs">
                  <div class="px-2 py-1.5">
                    <span class="text-[10px] text-muted uppercase tracking-wide block">Net Carbs</span>
                    <span class="font-bold text-fg">{netCarbsG}g</span>
                  </div>
                  <div class="border-l border-border/60 px-2 py-1.5">
                    <span class="text-[10px] text-muted uppercase tracking-wide block">Added Sugar</span>
                    <span class="font-bold text-fg">{macros.addedSugarG ?? 0}g</span>
                  </div>
                  <div class="border-l border-border/60 px-2 py-1.5">
                    <span class="text-[10px] text-muted uppercase tracking-wide block">{carbChoiceGrams}g Carb Choices</span>
                    <span class="font-bold text-primary">{carbChoices}</span>
                  </div>
                </div>
              </div>

              <!-- Diabetic Carb & Glycemic Summary Strip -->
              {#if diabeticMemberAssessments.length > 0 && baseGlycemicAssessment}
                <div class="rounded-xl border border-primary/30 bg-sidebar-accent/30 p-3 space-y-2 text-xs">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="font-semibold text-fg flex items-center gap-1.5">
                      <Droplets class="h-3.5 w-3.5 text-primary" />
                      Diabetic Carb &amp; Glycemic Summary (per serving)
                    </span>
                    <div class="flex flex-wrap items-center gap-1.5">
                      <Badge
                        tone={baseGlycemicAssessment.glycemicImpact === 'low'
                          ? 'success'
                          : baseGlycemicAssessment.glycemicImpact === 'high'
                            ? 'danger'
                            : 'warning'}
                        class="capitalize"
                      >
                        {baseGlycemicAssessment.glycemicImpact} glycemic impact
                      </Badge>
                      {#if baseGlycemicAssessment.fatProteinDelayWarning}
                        <Badge tone="warning">
                          <AlertTriangle class="h-3 w-3" /> High Fat+Protein · delayed rise (3–5h)
                        </Badge>
                      {/if}
                    </div>
                  </div>

                  <div class="flex flex-wrap gap-1.5">
                    {#each diabeticMemberAssessments as item (item.id)}
                      <div
                        class={`inline-flex flex-wrap items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] tabular-nums ${
                          item.assessment.targetStatus === 'over_target'
                            ? 'border-warning/45 bg-warning/15 text-fg'
                            : item.assessment.targetStatus === 'within_target'
                              ? 'border-success/35 bg-success/10 text-fg'
                              : 'border-border bg-surface text-fg'
                        }`}
                      >
                        <span class="font-bold">{item.displayName.split(' ')[0]}</span>
                        {#if item.profile.perMealCarbTargetG != null}
                          <span class="text-muted">({item.assessment.totalCarbsG}g / {item.profile.perMealCarbTargetG}g budget)</span>
                          {#if item.assessment.targetStatus === 'over_target'}
                            <span class="font-semibold text-warning">
                              +{Math.round((item.assessment.totalCarbsG - item.profile.perMealCarbTargetG) * 10) / 10}g over
                            </span>
                          {:else if item.assessment.targetStatus === 'near_limit'}
                            <span class="font-semibold text-warning">Near limit</span>
                          {:else}
                            <span class="font-semibold text-success">Within budget</span>
                          {/if}
                        {:else}
                          <span class="text-muted">
                            {item.assessment.totalCarbsG}g C · {item.assessment.carbChoices} choices ({item.profile.carbChoiceGrams}g)
                          </span>
                        {/if}
                      </div>
                    {/each}
                  </div>

                  {#if baseGlycemicAssessment.notes.length > 0}
                    <ul class="space-y-0.5 text-[11px] text-muted">
                      {#each baseGlycemicAssessment.notes as note (note)}
                        <li>• {note}</li>
                      {/each}
                    </ul>
                  {/if}
                </div>
              {/if}
            {/if}

            <!-- Honest Local Cost Strip -->
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <div class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 py-1.5">
                <span class="text-muted">Est. local cost:</span>
                {#if typeof recipe.estimatedLocalCostPerServingCents === 'number' && recipe.estimatedLocalCostPerServingCents > 0}
                  <strong class="font-bold tabular-nums text-primary">
                    {recipe.costCoverage.isPartial ? '~' : ''}{formatCents(recipe.estimatedLocalCostPerServingCents)}/serv{recipe.costCoverage.isPartial ? '*' : ''}
                  </strong>
                  {#if recipe.costCoverage.isPartial}
                    <span class="text-[10px] text-muted">
                      ({recipe.costCoverage.pricedCount}/{recipe.costCoverage.totalNonStapleCount} priced)
                    </span>
                  {/if}
                {:else}
                  <strong class="font-bold text-muted">—</strong>
                  <span class="text-[10px] text-muted">(bind local products to price)</span>
                {/if}
              </div>

              {#if typeof recipe.outOfPocketToShopCents === 'number' && recipe.outOfPocketToShopCents > 0}
                <div class="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 tabular-nums">
                  <span class="text-muted">Est. basket:</span>
                  <strong class="font-semibold text-fg">{formatCents(recipe.outOfPocketToShopCents)}</strong>
                </div>
              {/if}

              <Badge tone={recipe.bindingCoverage.isComplete ? 'success' : 'neutral'}>
                {recipe.bindingCoverage.boundCount}/{recipe.bindingCoverage.totalNonStapleCount} SKUs bound
              </Badge>
            </div>
          </div>

          <!-- Primary Action Bar -->
          <div class="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <Button size="sm" variant="primary" onclick={openLogDialog}>
              <Plus class="h-3.5 w-3.5" /> Log Meal
            </Button>
            <Button size="sm" variant="secondary" onclick={() => (planOpen = true)}>
              <CalendarDays class="h-3.5 w-3.5" /> Add to Plan
            </Button>
            <Button size="sm" variant="secondary" onclick={() => (cookModeOpen = true)}>
              <ChefHat class="h-3.5 w-3.5 text-primary" /> Cook Mode
            </Button>

            {#if recipe.scope === 'household' && canMutateHousehold}
              <Button size="sm" variant="secondary" onclick={handlePromoteClick}>
                <Sparkles class="h-3.5 w-3.5 text-primary" /> Promote to Global
              </Button>
            {:else if canMutateHousehold}
              <Button size="sm" variant="secondary" disabled={forking} onclick={handleForkToFamily}>
                {#if forking}
                  <Loader2 class="h-3.5 w-3.5 animate-spin" /> Forking...
                {:else}
                  <GitFork class="h-3.5 w-3.5" /> Fork to Family
                {/if}
              </Button>
            {/if}

            {#if canEdit}
              <Button size="sm" variant="outline" onclick={() => (editOpen = true)}>
                <PenLine class="h-3.5 w-3.5" /> Edit
              </Button>
            {/if}

            {#if canMutateHousehold && shareParentCookbook && recipe.scope !== 'global'}
              <Button size="sm" variant="outline" onclick={() => (shareOpen = true)}>
                <Share2 class="h-3.5 w-3.5" /> Share
              </Button>
            {/if}

            {#if canMutateHousehold}
              <Button size="sm" variant="ghost" onclick={() => (cookbookPickerOpen = true)} title="Place in Cookbook">
                <BookPlus class="h-3.5 w-3.5" />
                {#if !compact}Cookbook{/if}
              </Button>
            {/if}

            {#if canDelete}
              <Button
                size="sm"
                variant="ghost"
                onclick={() => (archiveConfirmOpen = true)}
                class="text-muted hover:text-danger ml-auto"
                title="Archive recipe"
              >
                <Archive class="h-3.5 w-3.5" />
              </Button>
            {/if}
          </div>
        </div>
      </div>
    </section>

    <!-- 4 Content Tabs -->
    <Tabs bind:value={activeTab}>
      <TabsList class="w-full overflow-x-auto">
        <TabsTrigger value="ingredients" badge={recipe.ingredients.length}>
          <ListChecks class="h-3.5 w-3.5" /> Ingredients
        </TabsTrigger>
        <TabsTrigger value="instructions" badge={recipe.stepsJson.length}>
          <ChefHat class="h-3.5 w-3.5" /> Instructions
        </TabsTrigger>
        <TabsTrigger value="wiki" badge={`v${recipe.currentRevision ?? 1}`}>
          <BookOpen class="h-3.5 w-3.5" /> Wiki &amp; Notes
        </TabsTrigger>
        <TabsTrigger value="variants" badge={recipe.variantCount}>
          <Layers class="h-3.5 w-3.5" /> Variants
        </TabsTrigger>
      </TabsList>

      <TabsContent value="ingredients">
        <RecipeIngredientsPanel
          {recipe}
          {scaleFactor}
          canEditBindings={canMutateHousehold}
          isPediatric={pediatricMode}
          onRecipeUpdated={(next) => (recipe = next)}
          onOpenStoreMatcher={onOpenStoreMatcher ? () => recipe && onOpenStoreMatcher(recipe) : undefined}
        />
      </TabsContent>

      <TabsContent value="instructions">
        <RecipeInstructionsPanel
          {recipe}
          {scaleFactor}
          onLaunchCookMode={() => (cookModeOpen = true)}
        />
      </TabsContent>

      <TabsContent value="wiki">
        <RecipeWikiPanel
          {recipe}
          {canEditWiki}
          canEditStructure={canEdit}
          onRecipeUpdated={(next) => (recipe = next)}
          onOpenHistory={() => (historyOpen = true)}
        />
      </TabsContent>

      <TabsContent value="variants">
        <RecipeVariantsPanel
          {recipe}
          {canonicalRecipe}
          {recipeBasePath}
          canFork={canMutateHousehold}
          isPediatric={pediatricMode}
          onForked={(forked) => void goto(`${recipeBasePath}/${forked.id}`)}
        />
      </TabsContent>
    </Tabs>

    <!-- Overlays & Drawers -->
    <CookModeOverlay
      bind:open={cookModeOpen}
      {recipe}
      {scaleFactor}
      onclose={() => (cookModeOpen = false)}
    />

    <WikiHistoryDrawer
      bind:open={historyOpen}
      entityType="recipe"
      entityId={recipe.id}
      entityTitle={recipe.title}
      scope={recipe.scope}
      canRestore={canEditWiki}
      canRestoreStructure={canEdit}
      onclose={() => (historyOpen = false)}
      onrestoredRecipe={(next) => (recipe = next)}
    />

    <RecipeFormModal
      bind:open={editOpen}
      {recipe}
      cookbooks={allCookbooks}
      families={allFamilies}
      onclose={() => (editOpen = false)}
      onsaved={(next) => (recipe = next)}
    />

    {#if shareParentCookbook}
      <CookbookShareModal
        bind:open={shareOpen}
        cookbookId={shareParentCookbook.id}
        cookbookTitle={shareParentCookbook.title}
        recipeId={recipe.id}
        recipeTitle={recipe.title}
        onclose={() => (shareOpen = false)}
      />
    {/if}

    <PlanRecipePickerDialog
      bind:open={planOpen}
      preselectedRecipe={recipe}
      onclose={() => (planOpen = false)}
      onscheduled={() => {}}
    />

    <!-- Optional Phase 3D Modals Slot (PromoteToGlobalModal / LocalStoreMatcherModal) -->
    {#if extraModals}
      {@render extraModals({ recipe, refresh: () => loadRecipe(true) })}
    {/if}
  {/if}
</div>

<!-- Log Meal Dialog -->
<Dialog
  bind:open={logModalOpen}
  onclose={() => (logModalOpen = false)}
  size="sm"
  title={recipe ? `Log "${recipe.title}"` : 'Log Meal'}
  description="Creates a decomposed food log entry using your household's bound products."
>
  <form id="log-recipe-form" onsubmit={handleLogMeal} class="space-y-3 text-xs">
    {#if appState.members.length > 0}
      <label class="block space-y-1">
        <span class="font-medium text-fg">Family Member</span>
        <select
          bind:value={logMemberId}
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg"
        >
          {#each appState.members as m (m.id)}
            <option value={m.id}>{m.displayName}</option>
          {/each}
        </select>
      </label>
    {/if}
    <div class="grid grid-cols-2 gap-2.5">
      <label class="space-y-1">
        <span class="font-medium text-fg">Date</span>
        <input type="date" bind:value={logDate} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
      </label>
      <label class="space-y-1">
        <span class="font-medium text-fg">Meal Slot</span>
        <select bind:value={logMealSlot} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg capitalize">
          <option value="breakfast">Breakfast</option>
          <option value="lunch">Lunch</option>
          <option value="dinner">Dinner</option>
          <option value="snack">Snack</option>
        </select>
      </label>
    </div>
    <label class="block space-y-1">
      <span class="font-medium text-fg">Servings Eaten</span>
      <input type="number" step="any" min="0.25" bind:value={logServings} class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
    </label>
  </form>
  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={() => (logModalOpen = false)}>Cancel</Button>
    <Button type="submit" form="log-recipe-form" size="sm" variant="primary" disabled={loggingMeal}>
      {#if loggingMeal}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Logging...
      {:else}
        <Plus class="h-3.5 w-3.5" /> Log Meal
      {/if}
    </Button>
  {/snippet}
</Dialog>

<!-- Add to Cookbook Dialog -->
<Dialog
  bind:open={cookbookPickerOpen}
  onclose={() => (cookbookPickerOpen = false)}
  size="sm"
  title="Place in Family Cookbook"
  description="Organize this recipe into one or more of your household cookbooks."
>
  <div class="space-y-2 text-xs">
    {#each allCookbooks.filter((c) => c.scope !== 'global') as cb (cb.id)}
      {@const alreadyIn = memberCookbooks.some((m) => m.id === cb.id)}
      <div class="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised p-2.5">
        <div class="min-w-0">
          <p class="truncate font-semibold text-fg">{cb.title}</p>
          <p class="text-[10px] text-muted">{cb.recipeCount ?? 0} recipes</p>
        </div>
        {#if alreadyIn}
          <Badge tone="success">Included</Badge>
        {:else}
          <Button
            size="sm"
            variant="secondary"
            disabled={addingToCbId === cb.id}
            onclick={() => handleAddToCookbook(cb.id)}
          >
            {addingToCbId === cb.id ? 'Adding...' : 'Add'}
          </Button>
        {/if}
      </div>
    {/each}
  </div>
  {#snippet footer()}
    <Button type="button" size="sm" variant="primary" onclick={() => (cookbookPickerOpen = false)}>Done</Button>
  {/snippet}
</Dialog>

<!-- Confirm Soft-Archive Dialog -->
<Dialog
  bind:open={archiveConfirmOpen}
  onclose={() => (archiveConfirmOpen = false)}
  size="sm"
  title="Archive this recipe?"
  description="Past food logs stay completely intact; this recipe will be hidden from Cookbooks and search."
>
  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={() => (archiveConfirmOpen = false)}>Cancel</Button>
    <Button type="button" size="sm" variant="danger" disabled={archiving} onclick={handleArchive}>
      {#if archiving}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Archiving...
      {:else}
        Archive Recipe
      {/if}
    </Button>
  {/snippet}
</Dialog>
