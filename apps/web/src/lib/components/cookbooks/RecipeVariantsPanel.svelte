<script lang="ts">
  import {
    ArrowLeftRight,
    Clock,
    GitBranch,
    GitFork,
    Globe2,
    Home,
    Layers,
    Loader2,
    Sparkles,
  } from '@lucide/svelte'
  import { Badge, Button, Card, Dialog } from '@meal-plan/ui'
  import {
    cookbooksApi,
    type CanonicalRecipeSummaryDTO,
    type HydratedRecipeDTO,
    type RecipeSiblingDTO,
  } from '$lib/client/cookbooks-api'
  import { appState } from '$lib/client/state.svelte'
  import MarkdownView from '$lib/components/MarkdownView.svelte'

  interface Props {
    recipe: HydratedRecipeDTO
    canonicalRecipe?: CanonicalRecipeSummaryDTO | null
    recipeBasePath?: string
    canFork?: boolean
    isPediatric?: boolean
    onForked?: (forked: HydratedRecipeDTO) => void
  }

  let {
    recipe,
    canonicalRecipe = null,
    recipeBasePath = '/meals/recipes',
    canFork = true,
    isPediatric = false,
    onForked,
  }: Props = $props()

  let forkOpen = $state(false)
  let forkTitle = $state('')
  let forking = $state(false)

  let compareOpen = $state(false)
  let compareLoading = $state(false)
  let comparedRecipe = $state<HydratedRecipeDTO | null>(null)

  const siblings = $derived(recipe.siblings ?? [])
  const currentMacros = $derived(recipe.localMacrosPerServing ?? recipe.canonicalMacrosPerServing)

  const currentKeys = $derived.by(() => {
    const map = new Map<string, string>()
    for (const ing of recipe.ingredients ?? []) {
      map.set(ing.canonicalKey.toLowerCase(), ing.canonicalName)
    }
    return map
  })

  const compareIngredientDiff = $derived.by(() => {
    if (!comparedRecipe) return { added: [] as string[], removed: [] as string[], shared: [] as string[] }
    const otherMap = new Map<string, string>()
    for (const ing of comparedRecipe.ingredients ?? []) {
      otherMap.set(ing.canonicalKey.toLowerCase(), ing.canonicalName)
    }
    const added: string[] = []
    const removed: string[] = []
    const shared: string[] = []
    for (const [k, name] of otherMap.entries()) {
      if (currentKeys.has(k)) shared.push(name)
      else added.push(name)
    }
    for (const [k, name] of currentKeys.entries()) {
      if (!otherMap.has(k)) removed.push(name)
    }
    return { added, removed, shared }
  })

  function macroDelta(sib: RecipeSiblingDTO) {
    const kcal = Math.round((sib.caloriesPerServing ?? 0) - (currentMacros?.calories ?? recipe.caloriesPerServing ?? 0))
    const prot = Math.round(((sib.proteinPerServingG ?? 0) - (currentMacros?.proteinG ?? recipe.proteinPerServingG ?? 0)) * 10) / 10
    const fiber = Math.round(((sib.fiberPerServingG ?? 0) - (currentMacros?.fiberG ?? recipe.fiberPerServingG ?? 0)) * 10) / 10
    return { kcal, prot, fiber }
  }

  function openForkDialog() {
    forkTitle = `${recipe.title} (Variant)`
    forkOpen = true
  }

  async function handleFork(e: SubmitEvent) {
    e.preventDefault()
    if (forking) return
    forking = true
    try {
      const res = await cookbooksApi.forkRecipe(recipe.id, {
        title: forkTitle.trim() || undefined,
      })
      forkOpen = false
      appState.pushToast(`Created variant "${res.recipe.title}"`, 'success')
      onForked?.(res.recipe)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not fork variant', 'danger')
    } finally {
      forking = false
    }
  }

  async function openCompare(siblingId: string) {
    compareOpen = true
    compareLoading = true
    comparedRecipe = null
    try {
      const detail = await cookbooksApi.getRecipe(siblingId)
      comparedRecipe = detail.recipe
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not load variant for comparison', 'danger')
      compareOpen = false
    } finally {
      compareLoading = false
    }
  }
</script>

<div class="space-y-4">
  <Card
    title="Dish Family & Recipe Variants"
    subtitle={recipe.dishFamily
      ? `Taxonomy: ${recipe.dishFamily.path.replace(/\//g, ' › ')}`
      : 'Group related twists, higher-protein swaps, and family adaptations under one canonical root.'}
  >
    {#snippet actions()}
      {#if canFork}
        <Button size="sm" variant="primary" onclick={openForkDialog}>
          <GitFork class="h-3.5 w-3.5" /> Fork New Variant
        </Button>
      {/if}
    {/snippet}

    <div class="space-y-4 text-xs">
      <!-- Canonical Root Node -->
      {#if canonicalRecipe && canonicalRecipe.id !== recipe.id}
        <div class="rounded-xl border border-primary/30 bg-sidebar-accent/40 p-3.5 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              <Badge tone="primary">
                <Globe2 class="h-3 w-3" /> Canonical Root
              </Badge>
              <a
                href={`${recipeBasePath}/${canonicalRecipe.id}`}
                class="truncate text-sm font-bold text-fg hover:text-primary"
              >
                {canonicalRecipe.title}
              </a>
            </div>
            <div class="flex items-center gap-1.5">
              <Button size="sm" variant="secondary" onclick={() => openCompare(canonicalRecipe.id)}>
                <ArrowLeftRight class="h-3.5 w-3.5" /> Compare
              </Button>
              <a
                href={`${recipeBasePath}/${canonicalRecipe.id}`}
                class="inline-flex h-8 items-center rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-fg hover:bg-hover"
              >
                Open
              </a>
            </div>
          </div>
          {#if recipe.variantDiffSummary}
            <p class="text-xs text-muted flex items-center gap-1.5">
              <Sparkles class="h-3.5 w-3.5 text-primary shrink-0" />
              <span>This variant: {recipe.variantDiffSummary}</span>
            </p>
          {/if}
        </div>
      {:else}
        <div class="rounded-xl border border-border bg-surface-raised p-3 flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <GitBranch class="h-4 w-4 text-primary shrink-0" />
            <div class="min-w-0">
              <p class="font-semibold text-fg truncate">
                {recipe.title}
                <span class="ml-1.5 text-[11px] font-normal text-muted">(Viewing)</span>
              </p>
              <p class="text-[11px] text-muted">
                {recipe.scope === 'global'
                  ? 'Canonical Global Official recipe'
                  : 'Standalone Family recipe — Promote to Global or Fork to start a variant tree'}
              </p>
            </div>
          </div>
          <Badge tone={recipe.scope === 'global' ? 'primary' : 'neutral'}>
            {recipe.scope === 'global' ? 'Global' : 'Family'}
          </Badge>
        </div>
      {/if}

      <!-- Sibling Variants Tree -->
      {#if siblings.length === 0}
        <div class="rounded-xl border border-dashed border-border p-6 text-center space-y-2">
          <Layers class="h-7 w-7 mx-auto text-muted/70" />
          <p class="font-semibold text-fg">No sibling variants yet</p>
          <p class="text-muted max-w-md mx-auto">
            Fork a new variant to experiment with higher-protein swaps, air-fryer timing, or dairy-free alternatives while keeping the original intact.
          </p>
        </div>
      {:else}
        <div class="space-y-2 pl-3 border-l-2 border-primary/25">
          {#each siblings as sib (sib.id)}
            {@const d = macroDelta(sib)}
            {@const mins = (sib.prepMinutes ?? 0) + (sib.cookMinutes ?? 0)}
            <div class="rounded-xl border border-border bg-surface-raised p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="min-w-0 space-y-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <Badge tone={sib.scope === 'global' ? 'primary' : 'neutral'}>
                    {#if sib.scope === 'global'}
                      <Globe2 class="h-2.5 w-2.5" /> Global
                    {:else}
                      <Home class="h-2.5 w-2.5" /> Family
                    {/if}
                  </Badge>
                  <a
                    href={`${recipeBasePath}/${sib.id}`}
                    class="font-semibold text-sm text-fg hover:text-primary truncate"
                  >
                    {sib.title}
                  </a>
                  {#if mins > 0}
                    <span class="inline-flex items-center gap-0.5 text-[11px] text-muted tabular-nums">
                      <Clock class="h-3 w-3" /> {mins}m
                    </span>
                  {/if}
                </div>

                {#if sib.variantDiffSummary}
                  <p class="text-[11px] text-muted">{sib.variantDiffSummary}</p>
                {/if}

                <!-- Macro Delta Chips -->
                <div class="flex flex-wrap items-center gap-1.5 pt-0.5 tabular-nums">
                  {#if d.prot !== 0}
                    <Badge tone={d.prot > 0 ? 'success' : 'neutral'}>
                      {d.prot > 0 ? '+' : ''}{d.prot}g P
                    </Badge>
                  {/if}
                  {#if !isPediatric && d.kcal !== 0}
                    <Badge tone={d.kcal < 0 ? 'success' : 'warning'}>
                      {d.kcal > 0 ? '+' : ''}{d.kcal} kcal
                    </Badge>
                  {/if}
                  {#if d.fiber !== 0}
                    <Badge tone={d.fiber > 0 ? 'success' : 'neutral'}>
                      {d.fiber > 0 ? '+' : ''}{d.fiber}g fiber
                    </Badge>
                  {/if}
                  <span class="text-[11px] text-muted">
                    ({Math.round(sib.caloriesPerServing)} kcal · {sib.proteinPerServingG}g P)
                  </span>
                </div>
              </div>

              <div class="flex shrink-0 items-center gap-1.5">
                <Button size="sm" variant="secondary" onclick={() => openCompare(sib.id)}>
                  <ArrowLeftRight class="h-3.5 w-3.5" /> Compare
                </Button>
                <a
                  href={`${recipeBasePath}/${sib.id}`}
                  class="inline-flex h-8 items-center rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-fg hover:bg-hover"
                >
                  View
                </a>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </Card>
</div>

<!-- Fork Variant Dialog -->
<Dialog
  bind:open={forkOpen}
  onclose={() => (forkOpen = false)}
  size="sm"
  title="Fork New Variant"
  description="Creates a linked Family Cookbook copy so you can tweak ingredients, macros, or cooking method freely."
>
  <form id="fork-variant-form" onsubmit={handleFork} class="space-y-3 text-xs">
    <label class="block space-y-1">
      <span class="font-medium text-fg">Variant Title</span>
      <input
        type="text"
        required
        bind:value={forkTitle}
        class="h-9 w-full rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
      />
    </label>
  </form>
  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={() => (forkOpen = false)}>Cancel</Button>
    <Button type="submit" form="fork-variant-form" size="sm" variant="primary" disabled={forking}>
      {#if forking}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Forking...
      {:else}
        <GitFork class="h-3.5 w-3.5" /> Create Variant
      {/if}
    </Button>
  {/snippet}
</Dialog>

<!-- Side-by-Side Variant Comparison Dialog -->
<Dialog
  bind:open={compareOpen}
  onclose={() => (compareOpen = false)}
  size="xl"
  title={comparedRecipe ? `Compare: ${recipe.title} vs. ${comparedRecipe.title}` : 'Comparing Variants...'}
>
  {#if compareLoading}
    <div class="flex items-center justify-center gap-2 py-12 text-xs text-muted">
      <Loader2 class="h-4 w-4 animate-spin" /> Loading variant details...
    </div>
  {:else if comparedRecipe}
    {@const otherMacros = comparedRecipe.localMacrosPerServing ?? comparedRecipe.canonicalMacrosPerServing}
    <div class="space-y-4 text-xs">
      <!-- Ingredient Diff Chips -->
      <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-2">
        <p class="font-semibold text-fg">Ingredient Changes (compared to {recipe.title})</p>
        <div class="flex flex-wrap gap-1.5">
          {#each compareIngredientDiff.added as item, idx (`${item}-${idx}`)}
            <Badge tone="success">+ {item}</Badge>
          {/each}
          {#each compareIngredientDiff.removed as item, idx (`${item}-${idx}`)}
            <Badge tone="danger">− {item}</Badge>
          {/each}
          {#if compareIngredientDiff.added.length === 0 && compareIngredientDiff.removed.length === 0}
            <Badge tone="neutral">⇄ Same core ingredients (quantities or method differ)</Badge>
          {/if}
        </div>
      </div>

      <!-- Two-column Comparison -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        {#each [
          { label: 'Current Recipe', item: recipe, macros: currentMacros },
          { label: 'Compared Variant', item: comparedRecipe, macros: otherMacros },
        ] as col (col.item.id)}
          <div class="rounded-xl border border-border bg-surface-raised p-3.5 space-y-3">
            <div>
              <Badge tone={col.item.scope === 'global' ? 'primary' : 'neutral'}>{col.label}</Badge>
              <h4 class="mt-1 text-sm font-bold text-fg">{col.item.title}</h4>
              <p class="text-[11px] text-muted">
                {col.item.servings} serv · {(col.item.prepMinutes ?? 0) + (col.item.cookMinutes ?? 0)} min
              </p>
            </div>

            <div class="grid grid-cols-4 gap-1.5 rounded-lg border border-border bg-surface p-2 text-center tabular-nums">
              <div>
                <p class="text-[10px] text-muted">{isPediatric ? 'Fiber' : 'Kcal'}</p>
                <p class="font-bold text-fg">
                  {isPediatric ? `${col.macros?.fiberG ?? 0}g` : Math.round(col.macros?.calories ?? 0)}
                </p>
              </div>
              <div>
                <p class="text-[10px] text-muted">Protein</p>
                <p class="font-bold text-macro-protein">{col.macros?.proteinG ?? 0}g</p>
              </div>
              <div>
                <p class="text-[10px] text-muted">Carbs</p>
                <p class="font-bold text-macro-carbs">{col.macros?.carbsG ?? 0}g</p>
              </div>
              <div>
                <p class="text-[10px] text-muted">Fat</p>
                <p class="font-bold text-macro-fat">{col.macros?.fatG ?? 0}g</p>
              </div>
            </div>

            <div>
              <p class="font-semibold text-fg mb-1">Ingredients</p>
              <ul class="space-y-1 text-fg">
                {#each col.item.ingredients as ing (ing.id)}
                  <li class="flex items-baseline gap-1.5">
                    <span class="font-medium text-muted shrink-0">{ing.amountText}</span>
                    <span>{ing.canonicalName}</span>
                  </li>
                {/each}
              </ul>
            </div>

            {#if col.item.wikiMarkdown?.trim()}
              <div class="border-t border-border pt-2">
                <p class="font-semibold text-fg mb-1">Wiki Notes</p>
                <MarkdownView content={col.item.wikiMarkdown} class="text-xs" />
              </div>
            {/if}
          </div>
        {/each}
      </div>
    </div>
  {/if}
  {#snippet footer()}
    {#if comparedRecipe}
      <a
        href={`${recipeBasePath}/${comparedRecipe.id}`}
        class="inline-flex h-8 items-center rounded-lg border border-border bg-surface px-3 text-xs font-medium text-fg hover:bg-hover"
      >
        Open Variant Page
      </a>
    {/if}
    <Button type="button" size="sm" variant="primary" onclick={() => (compareOpen = false)}>Close</Button>
  {/snippet}
</Dialog>
