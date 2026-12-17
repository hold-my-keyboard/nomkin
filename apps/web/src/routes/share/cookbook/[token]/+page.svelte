<script lang="ts">
  import { getContext, onMount } from 'svelte'
  import { goto } from '$app/navigation'
  import { page } from '$app/state'
  import { sanitizeHref } from '$lib/client/markdown'
  import {
    ArrowLeft,
    BookOpen,
    ChefHat,
    Clock,
    ExternalLink,
    GitFork,
    Loader2,
    LogIn,
    ShieldCheck,
    UtensilsCrossed,
  } from '@lucide/svelte'
  import {
    Badge,
    Button,
    Card,
    RecipeCard,
    ThemePicker,
    type ThemePreference,
  } from '@meal-plan/ui'
  import {
    cookbooksApi,
    formatScaledIngredientAmount,
    getCookbookCoverTheme,
    publicRecipeToCardData,
    type PublicSharedPayloadDTO,
    type PublicSharedRecipeDTO,
  } from '$lib/client/cookbooks-api'
  import { appState } from '$lib/client/state.svelte'
  import MarkdownView from '$lib/components/MarkdownView.svelte'

  const themeCtx = getContext<{
    preference: ThemePreference
    setPreference: (next: ThemePreference) => void
  } | undefined>('meal-plan:theme')

  const token = $derived(page.params.token ?? '')

  let loading = $state(true)
  let errorMsg = $state<string | null>(null)
  let payload = $state<PublicSharedPayloadDTO | null>(null)
  let selectedRecipeId = $state<string | null>(null)
  let scaleFactor = $state(1)
  let forking = $state(false)
  let forkError = $state<string | null>(null)
  let coverBroken = $state(false)
  let recipeHeroBroken = $state(false)

  const activeRecipe = $derived.by<PublicSharedRecipeDTO | null>(() => {
    if (!payload) return null
    if (payload.share.targetType === 'recipe') return payload.recipe ?? payload.recipes[0] ?? null
    if (!selectedRecipeId) return null
    return payload.recipes.find((r) => r.id === selectedRecipeId) ?? null
  })

  async function loadShare() {
    if (!token) {
      errorMsg = 'Invalid share link'
      loading = false
      return
    }
    loading = true
    errorMsg = null
    coverBroken = false
    try {
      const data = await cookbooksApi.getPublicShare(token)
      payload = data
      if (data.share.targetType === 'recipe') {
        selectedRecipeId = data.recipe?.id ?? data.recipes[0]?.id ?? null
      } else {
        selectedRecipeId = null
      }
    } catch (err) {
      errorMsg =
        err instanceof Error
          ? err.message
          : 'This shared cookbook link is invalid, expired, or has been revoked.'
    } finally {
      loading = false
    }
  }

  onMount(() => {
    void appState.refreshSession()
  })

  $effect(() => {
    void token
    void loadShare()
  })

  function openRecipe(rec: PublicSharedRecipeDTO) {
    selectedRecipeId = rec.id
    scaleFactor = 1
    recipeHeroBroken = false
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  async function handleFork(singleRecipeId?: string | null) {
    if (!token || forking) return
    if (!appState.user) {
      const nextPath = `/share/cookbook/${encodeURIComponent(token)}`
      await goto(`/login?next=${encodeURIComponent(nextPath)}`)
      return
    }
    forking = true
    forkError = null
    try {
      const res = await cookbooksApi.forkPublicShare(token, {
        recipeId: singleRecipeId ?? null,
      })
      if (res.kind === 'recipe' && res.recipe?.id) {
        appState.pushToast(`Forked "${res.recipe.title}" to your Family Cookbook!`, 'success')
        await goto(`/meals/recipes/${res.recipe.id}`)
      } else if (res.kind === 'cookbook' && res.cookbook?.id) {
        appState.pushToast(
          `Forked "${res.cookbook.title}" (${res.recipes.length} recipes) to your Family Cookbooks!`,
          'success',
        )
        await goto(`/meals?cookbook=${encodeURIComponent(res.cookbook.id)}`)
      } else {
        await goto('/meals')
      }
    } catch (err) {
      forkError = err instanceof Error ? err.message : 'Could not fork shared cookbook'
    } finally {
      forking = false
    }
  }
</script>

<div class="min-h-dvh bg-bg text-fg flex flex-col">
  <!-- Clean Standalone Share Header -->
  <header class="sticky top-0 z-30 border-b border-border bg-surface/95 backdrop-blur-md">
    <div class="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
      <a href="/" class="flex items-center gap-2.5 min-w-0">
        <img
          src="/brand/nomkin-icon.png"
          alt="Nomkin"
          class="h-8 w-8 shrink-0 rounded-xl border border-primary/35 shadow-xs pixel-art"
        />
        <div class="min-w-0">
          <p class="text-sm font-extrabold tracking-tight text-fg leading-none truncate">Nomkin</p>
          <p class="mt-0.5 text-[10px] text-muted leading-none">Shared Read-Only Cookbook</p>
        </div>
      </a>

      <div class="flex items-center gap-2 shrink-0">
        {#if payload?.share.allowFork}
          <Button
            size="sm"
            variant="primary"
            disabled={forking}
            onclick={() => handleFork(activeRecipe && payload?.share.targetType === 'cookbook' ? activeRecipe.id : null)}
          >
            {#if forking}
              <Loader2 class="h-3.5 w-3.5 animate-spin" /> Forking...
            {:else if !appState.user}
              <LogIn class="h-3.5 w-3.5" /> Sign In to Fork
            {:else}
              <GitFork class="h-3.5 w-3.5" />
              {activeRecipe && payload?.share.targetType === 'cookbook'
                ? 'Fork Recipe'
                : 'Fork to My Family Cookbook'}
            {/if}
          </Button>
        {/if}

        {#if appState.user}
          <a
            href="/meals"
            class="hidden sm:inline-flex h-8 items-center rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-fg hover:bg-hover"
          >
            My Cookbooks
          </a>
        {:else}
          <a
            href={`/login?next=${encodeURIComponent(`/share/cookbook/${token}`)}`}
            class="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-fg hover:bg-hover"
          >
            <LogIn class="h-3.5 w-3.5" /> Sign In
          </a>
        {/if}

        {#if themeCtx}
          <ThemePicker preference={themeCtx.preference} onchange={themeCtx.setPreference} align="end" />
        {/if}
      </div>
    </div>
  </header>

  <main class="mx-auto w-full max-w-6xl flex-1 px-4 py-6 space-y-5">
    {#if forkError}
      <div class="rounded-xl border border-danger/35 bg-danger/10 px-4 py-3 text-xs text-danger">
        {forkError}
      </div>
    {/if}

    {#if loading}
      <Card>
        <div class="flex items-center justify-center gap-2 py-20 text-xs text-muted">
          <Loader2 class="h-5 w-5 animate-spin text-primary" /> Loading shared cookbook...
        </div>
      </Card>
    {:else if errorMsg || !payload}
      <div class="mx-auto max-w-md pt-10">
        <Card>
          <div class="py-8 text-center space-y-3">
            <BookOpen class="h-10 w-10 text-muted mx-auto opacity-70" />
            <h1 class="text-base font-bold text-fg">Share Link Unavailable</h1>
            <p class="text-xs text-muted">
              {errorMsg ?? 'This shared cookbook link does not exist, has expired, or was revoked by its owner.'}
            </p>
            <a
              href="/"
              class="inline-flex h-9 items-center rounded-lg bg-primary px-4 text-xs font-semibold text-primary-fg"
            >
              Go to Nomkin
            </a>
          </div>
        </Card>
      </div>
    {:else if activeRecipe}
      <!-- Clean Single-Recipe View (either a direct single-recipe share or opened from a shared cookbook) -->
      {@const totalMinutes = (activeRecipe.prepMinutes ?? 0) + (activeRecipe.cookMinutes ?? 0)}
      {@const scaledServings = Math.round(activeRecipe.servings * scaleFactor * 10) / 10}
      <div class="space-y-4">
        {#if payload.share.targetType === 'cookbook'}
          <button
            type="button"
            onclick={() => (selectedRecipeId = null)}
            class="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg hover:bg-hover"
          >
            <ArrowLeft class="h-3.5 w-3.5" /> Back to {payload.cookbook?.title ?? 'Shared Cookbook'}
          </button>
        {/if}

        <section class="overflow-hidden rounded-2xl border border-border bg-surface shadow-xs">
          <div class="grid grid-cols-1 lg:grid-cols-12">
            <div class="relative h-56 sm:h-64 lg:h-auto lg:col-span-5 bg-surface-raised overflow-hidden">
              {#if activeRecipe.hasImage && activeRecipe.imageProxyUrl && !recipeHeroBroken}
                <img
                  src={activeRecipe.imageProxyUrl}
                  alt={activeRecipe.title}
                  referrerpolicy="no-referrer"
                  onerror={() => (recipeHeroBroken = true)}
                  class="h-full w-full object-cover"
                />
              {:else}
                <div class="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-emerald-500/20 via-teal-400/10 to-surface-raised p-6">
                  <ChefHat class="h-10 w-10 text-primary/70" />
                  <span class="text-xs font-semibold uppercase tracking-wider text-muted">
                    {activeRecipe.dishFamilyName ?? 'Shared Recipe'}
                  </span>
                </div>
              {/if}
            </div>

            <div class="lg:col-span-7 p-5 flex flex-col justify-between gap-4">
              <div class="space-y-3">
                <div class="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                  <Badge tone="primary">Shared Read-Only</Badge>
                  {#if activeRecipe.dishFamilyName}
                    <Badge tone="neutral">{activeRecipe.dishFamilyName}</Badge>
                  {/if}
                  {#if totalMinutes > 0}
                    <span class="inline-flex items-center gap-1 tabular-nums">
                      <Clock class="h-3.5 w-3.5" /> {totalMinutes} min
                    </span>
                  {/if}
                  {#if activeRecipe.sourceUrl}
                    {@const safeSourceUrl = sanitizeHref(activeRecipe.sourceUrl)}
                    {#if safeSourceUrl}
                      <a
                        href={safeSourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        class="inline-flex items-center gap-1 text-primary hover:underline"
                      >
                        <ExternalLink class="h-3 w-3" /> {activeRecipe.sourceName || 'Source'}
                      </a>
                    {/if}
                  {/if}
                </div>

                <h1 class="text-2xl font-bold text-fg leading-tight">{activeRecipe.title}</h1>
                {#if activeRecipe.summary}
                  <p class="text-xs sm:text-sm text-muted leading-relaxed">{activeRecipe.summary}</p>
                {/if}

                <!-- Live Serving Scaler -->
                <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs">
                  <span class="inline-flex items-center gap-1.5 font-semibold text-fg">
                    <UtensilsCrossed class="h-3.5 w-3.5 text-primary" />
                    Yield: <strong class="text-primary tabular-nums">{scaledServings} servings</strong>
                  </span>
                  <div class="flex items-center gap-1">
                    {#each [0.5, 1, 2, 4] as mult (mult)}
                      <button
                        type="button"
                        onclick={() => (scaleFactor = mult)}
                        class={`h-7 cursor-pointer rounded-md border px-2 text-[11px] font-semibold tabular-nums transition ${
                          Math.abs(scaleFactor - mult) < 0.01
                            ? 'border-primary bg-primary text-primary-fg'
                            : 'border-border bg-surface text-fg hover:bg-hover'
                        }`}
                      >
                        {mult}×
                      </button>
                    {/each}
                  </div>
                </div>

                <!-- Baseline Per-Serving Macros -->
                <div class="grid grid-cols-5 overflow-hidden rounded-xl border border-border bg-surface-raised text-center tabular-nums">
                  <div class="px-1.5 py-2">
                    <p class="text-[10px] uppercase text-muted">Kcal</p>
                    <p class="text-sm font-bold text-fg">{Math.round(activeRecipe.caloriesPerServing)}</p>
                  </div>
                  <div class="border-l border-border/60 bg-macro-protein/10 px-1.5 py-2">
                    <p class="text-[10px] uppercase text-muted">Protein</p>
                    <p class="text-sm font-bold text-macro-protein">{activeRecipe.proteinPerServingG}g</p>
                  </div>
                  <div class="border-l border-border/60 px-1.5 py-2">
                    <p class="text-[10px] uppercase text-muted">Carbs</p>
                    <p class="text-sm font-bold text-macro-carbs">{activeRecipe.carbsPerServingG}g</p>
                  </div>
                  <div class="border-l border-border/60 px-1.5 py-2">
                    <p class="text-[10px] uppercase text-muted">Fat</p>
                    <p class="text-sm font-bold text-macro-fat">{activeRecipe.fatPerServingG}g</p>
                  </div>
                  <div class="border-l border-border/60 px-1.5 py-2">
                    <p class="text-[10px] uppercase text-muted">Fiber</p>
                    <p class="text-sm font-bold text-macro-fiber">{activeRecipe.fiberPerServingG}g</p>
                  </div>
                </div>
              </div>

              {#if payload.share.allowFork}
                <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                  <span class="text-[11px] text-muted">
                    Forking copies canonical ingredients &amp; Wiki notes so you can bind your own local stores.
                  </span>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={forking}
                    onclick={() => handleFork(activeRecipe.id)}
                  >
                    <GitFork class="h-3.5 w-3.5" />
                    {appState.user ? 'Fork to My Family Cookbook' : 'Sign In & Fork Recipe'}
                  </Button>
                </div>
              {/if}
            </div>
          </div>
        </section>

        <!-- Ingredients & Instructions -->
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div class="lg:col-span-5">
            <Card title={`Canonical Ingredients (${activeRecipe.ingredients.length})`}>
              <ul class="divide-y divide-border/70 text-sm">
                {#each activeRecipe.ingredients as ing (ing.id)}
                  {@const amt = formatScaledIngredientAmount(ing, scaleFactor)}
                  <li class="py-2 flex items-baseline gap-2">
                    {#if amt}
                      <strong class="font-bold tabular-nums text-primary shrink-0">{amt}</strong>
                    {/if}
                    <span class="text-fg">
                      {ing.canonicalName}{#if ing.prepNote}<span class="text-xs text-muted">, {ing.prepNote}</span>{/if}
                    </span>
                  </li>
                {/each}
              </ul>
            </Card>
          </div>

          <div class="lg:col-span-7 space-y-4">
            <Card title={`Instructions (${activeRecipe.stepsJson.length} steps)`}>
              {#if activeRecipe.stepsJson.length === 0}
                <p class="text-xs text-muted">No instructions listed.</p>
              {:else}
                <ol class="space-y-3 text-sm">
                  {#each activeRecipe.stepsJson as step, idx (idx)}
                    <li class="flex items-start gap-3">
                      <span class="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-bold text-primary">
                        {idx + 1}
                      </span>
                      <p class="leading-relaxed text-fg">{step}</p>
                    </li>
                  {/each}
                </ol>
              {/if}
            </Card>

            {#if activeRecipe.wikiMarkdown?.trim()}
              <Card title="Recipe Wiki & Notes">
                <MarkdownView content={activeRecipe.wikiMarkdown} />
              </Card>
            {/if}
          </div>
        </div>
      </div>
    {:else if payload.cookbook}
      <!-- Shared Cookbook Overview + Grid -->
      {@const cb = payload.cookbook}
      {@const theme = getCookbookCoverTheme(cb.coverTheme)}
      <div class="space-y-5">
        <section
          class={`relative overflow-hidden rounded-2xl bg-gradient-to-br p-6 sm:p-8 text-white shadow-sm ${theme.gradient}`}
        >
          {#if cb.hasCoverImage && cb.coverImageProxyUrl && !coverBroken}
            <img
              src={cb.coverImageProxyUrl}
              alt={cb.title}
              referrerpolicy="no-referrer"
              onerror={() => (coverBroken = true)}
              class="absolute inset-0 h-full w-full object-cover opacity-35"
            />
            <div class="absolute inset-0 bg-gradient-to-t from-black/75 via-black/40 to-black/25"></div>
          {/if}

          <div class="relative flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div class="space-y-2 max-w-2xl">
              <div class="flex flex-wrap items-center gap-2 text-xs">
                <span class="rounded-full bg-white/20 px-2.5 py-0.5 font-semibold backdrop-blur-xs">
                  Shared Cookbook
                </span>
                <span class="rounded-full bg-black/30 px-2.5 py-0.5 font-semibold tabular-nums backdrop-blur-xs">
                  {cb.recipeCount} recipes
                </span>
                {#if payload.share.viewCount > 0}
                  <span class="rounded-full bg-black/30 px-2.5 py-0.5 tabular-nums backdrop-blur-xs">
                    {payload.share.viewCount} views
                  </span>
                {/if}
              </div>

              <h1 class="text-2xl sm:text-3xl font-bold drop-shadow-xs">{cb.title}</h1>
              {#if cb.description}
                <p class="text-sm text-white/90 leading-relaxed">{cb.description}</p>
              {/if}
            </div>

            {#if payload.share.allowFork}
              <Button
                size="lg"
                variant="secondary"
                disabled={forking}
                onclick={() => handleFork(null)}
                class="bg-surface text-fg hover:bg-surface-raised shrink-0"
              >
                {#if forking}
                  <Loader2 class="h-4 w-4 animate-spin" /> Forking Cookbook...
                {:else}
                  <GitFork class="h-4 w-4 text-primary" />
                  {appState.user ? 'Fork to My Family Cookbook' : 'Sign In to Fork Cookbook'}
                {/if}
              </Button>
            {/if}
          </div>
        </section>

        {#if cb.wikiMarkdown?.trim()}
          <Card title="Cookbook Wiki Intro">
            <MarkdownView content={cb.wikiMarkdown} />
          </Card>
        {/if}

        <!-- Shared Recipe Grid (uses scoped /api/share/cookbooks/${token}/image?recipeId=... proxy so images NEVER 401!) -->
        {#if payload.recipes.length === 0}
          <Card>
            <p class="py-10 text-center text-xs text-muted">This cookbook has no recipes yet.</p>
          </Card>
        {:else}
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {#each payload.recipes as rec (rec.id)}
              <RecipeCard
                recipe={publicRecipeToCardData(rec)}
                imageProxyBase={rec.hasImage
                  ? `/api/share/cookbooks/${encodeURIComponent(token)}/image?recipeId=${encodeURIComponent(rec.id)}`
                  : null}
                onopen={() => openRecipe(rec)}
                onfork={payload.share.allowFork ? () => handleFork(rec.id) : undefined}
              />
            {/each}
          </div>
        {/if}
      </div>
    {/if}

    <footer class="flex items-center justify-center gap-2 pt-4 pb-6 text-[11px] text-muted">
      <ShieldCheck class="h-3.5 w-3.5 text-primary" />
      <span>Private household store prices and family member tweaks are never exposed in shared links.</span>
    </footer>
  </main>
</div>
