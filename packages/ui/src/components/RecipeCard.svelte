<script lang="ts">
  import type { Snippet } from 'svelte'
  import {
    Beef,
    CalendarDays,
    ChefHat,
    Clock,
    Coffee,
    Cookie,
    CupSoda,
    Drumstick,
    Egg,
    Fish,
    GitFork,
    Globe2,
    Home,
    Layers,
    Leaf,
    PackageCheck,
    Pin,
    Pizza,
    Plus,
    Salad,
    Sandwich,
    Share2,
    Soup,
    Sprout,
    Star,
    Wheat,
  } from '@lucide/svelte'

  export interface RecipeCardData {
    id: string
    title: string
    summary?: string | null
    imageUrl?: string | null
    scope?: 'global' | 'household' | 'shared'
    dishFamilyName?: string | null
    dishFamilyPath?: string | null
    categoryLabel?: string | null
    canonicalRecipeTitle?: string | null
    variantDiffSummary?: string | null
    servings: number
    prepMinutes?: number | null
    cookMinutes?: number | null
    effortLevel?: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
    kidFriendlyScore?: number | null
    caloriesPerServing: number
    proteinPerServingG: number
    carbsPerServingG: number
    fatPerServingG: number
    fiberPerServingG: number
    pantryCoverage?: {
      inPantryCount: number
      totalNonStapleCount: number
      missingKeys?: string[]
    } | null
    bindingCoverage?: {
      boundCount: number
      totalNonStapleCount: number
      percent?: number
    } | null
    estimatedLocalCostPerServingCents?: number | null
    costCoverage?: {
      pricedCount: number
      totalNonStapleCount: number
      isPartial: boolean
    } | null
    variantCount?: number
    sourceName?: string | null
    tags?: string[]
    equipmentTags?: string[]
    sectionName?: string | null
    pinned?: boolean
  }

  interface Props {
    recipe: RecipeCardData
    /** Optional navigation URL for the card surface (e.g. `/meals/recipes/${id}` or `/m/recipes/${id}`). */
    href?: string | null
    /**
     * Same-origin proxy base for external recipe images.
     * Defaults to `'/api/products/image-proxy?url='`.
     * Override on public share pages with the scoped endpoint `'/api/share/cookbooks/${token}/image?recipeId=${recipe.id}'`,
     * or pass `null` to load directly.
     */
    imageProxyBase?: string | null
    /** Adapts nutrition badges for pediatric / child-growth profiles (growth-positive, non-restrictive). */
    isPediatric?: boolean
    highlighted?: boolean
    onopen?: (recipe: RecipeCardData) => void
    onlog?: (recipe: RecipeCardData) => void
    onplan?: (recipe: RecipeCardData) => void
    onfork?: (recipe: RecipeCardData) => void
    /** Optional custom pinned bottom action slot. */
    actions?: Snippet<[RecipeCardData]>
    class?: string
  }

  let {
    recipe,
    href = null,
    imageProxyBase = '/api/products/image-proxy?url=',
    isPediatric = false,
    highlighted = false,
    onopen,
    onlog,
    onplan,
    onfork,
    actions,
    class: className = '',
  }: Props = $props()

  type Theme = { tint: string; icon: typeof ChefHat; iconTone: string }

  const THEMES: Array<{ re: RegExp; theme: Theme }> = [
    { re: /(breakfast|egg|omelet|frittata|scramble|pancake|waffle|oat)/i, theme: { tint: 'from-yellow-500/25 via-amber-300/10 to-white/5', icon: Egg, iconTone: 'text-yellow-600/75' } },
    { re: /(coffee|latte|espresso|smoothie|shake|drink|beverage|tea)/i, theme: { tint: 'from-violet-500/25 via-fuchsia-300/10 to-white/5', icon: CupSoda, iconTone: 'text-violet-600/75' } },
    { re: /(sandwich|wrap|panini|sub|burrito|taco|quesadilla|melt|burger)/i, theme: { tint: 'from-orange-500/25 via-amber-300/10 to-white/5', icon: Sandwich, iconTone: 'text-orange-600/75' } },
    { re: /(tuna|salmon|fish|shrimp|seafood|cod|tilapia|poke|crab)/i, theme: { tint: 'from-cyan-500/25 via-teal-300/10 to-white/5', icon: Fish, iconTone: 'text-cyan-600/75' } },
    { re: /(chicken|turkey|poultry|wing|rotisserie)/i, theme: { tint: 'from-amber-600/25 via-orange-300/10 to-white/5', icon: Drumstick, iconTone: 'text-orange-600/75' } },
    { re: /(beef|steak|pork|meatball|bolognese|brisket|lamb|sausage)/i, theme: { tint: 'from-red-500/25 via-rose-300/10 to-white/5', icon: Beef, iconTone: 'text-red-600/75' } },
    { re: /(soup|stew|chili|curry|broth|ramen|noodle|pho)/i, theme: { tint: 'from-orange-600/25 via-amber-400/10 to-white/5', icon: Soup, iconTone: 'text-orange-700/75' } },
    { re: /(pasta|spaghetti|lasagna|bread|grain|rice|bowl|quinoa|risotto)/i, theme: { tint: 'from-yellow-600/25 via-amber-300/10 to-white/5', icon: Wheat, iconTone: 'text-yellow-700/75' } },
    { re: /(pizza|flatbread)/i, theme: { tint: 'from-red-500/25 via-orange-300/10 to-white/5', icon: Pizza, iconTone: 'text-red-500/75' } },
    { re: /(salad|vegg?ie|greens|bowl|mediterranean|roasted vegetable|stir[- ]fry)/i, theme: { tint: 'from-emerald-500/25 via-lime-300/10 to-white/5', icon: Salad, iconTone: 'text-emerald-600/75' } },
    { re: /(dessert|cookie|brownie|cake|muffin|snack|bar|parfait|pudding)/i, theme: { tint: 'from-pink-500/25 via-rose-300/10 to-white/5', icon: Cookie, iconTone: 'text-pink-600/75' } },
    { re: /(brunch|cafe|mocha)/i, theme: { tint: 'from-amber-500/25 via-orange-400/10 to-yellow-200/5', icon: Coffee, iconTone: 'text-amber-600/75' } },
  ]

  const DEFAULT_THEME: Theme = {
    tint: 'from-emerald-500/20 via-teal-400/10 to-surface-raised',
    icon: ChefHat,
    iconTone: 'text-emerald-600/70',
  }

  let failedSrcs = $state<string[]>([])

  $effect(() => {
    // Reset image fallback state when recipe changes
    void recipe.id
    void recipe.imageUrl
    void imageProxyBase
    failedSrcs = []
  })

  const theme = $derived.by(() => {
    const hay = `${recipe.dishFamilyPath ?? ''} ${recipe.dishFamilyName ?? ''} ${recipe.categoryLabel ?? ''} ${recipe.title} ${(recipe.tags ?? []).join(' ')}`
    return THEMES.find((t) => t.re.test(hay))?.theme ?? DEFAULT_THEME
  })

  const imageCandidates = $derived.by(() => {
    const raw = recipe.imageUrl?.trim() ?? ''
    const proxy = imageProxyBase?.trim() ?? ''

    // Public share scoped proxy URL directly passed (never leak arbitrary direct URLs)
    if (proxy && proxy.includes('recipeId=')) {
      return raw ? [proxy] : []
    }

    if (!raw) return [] as string[]

    if (/^https?:\/\//i.test(raw)) {
      const direct = raw.replace(/^http:\/\//i, 'https://')
      if (!proxy) return [direct]
      const proxied = proxy.endsWith('=')
        ? `${proxy}${encodeURIComponent(raw)}`
        : `${proxy}${proxy.includes('?') ? '&' : '?'}url=${encodeURIComponent(raw)}`
      return [proxied, direct]
    }

    // Already a same-origin relative path (e.g. `/api/share/cookbooks/.../image?recipeId=...`)
    return [raw]
  })

  const imageSrc = $derived(imageCandidates.find((src) => !failedSrcs.includes(src)) ?? null)

  const totalMinutes = $derived((recipe.prepMinutes ?? 0) + (recipe.cookMinutes ?? 0))

  const proteinDensity = $derived(
    recipe.caloriesPerServing > 0
      ? Math.round((recipe.proteinPerServingG / recipe.caloriesPerServing) * 1000) / 10
      : 0,
  )

  const categoryOverline = $derived.by(() => {
    if (recipe.dishFamilyPath) {
      return recipe.dishFamilyPath
        .split('/')
        .filter(Boolean)
        .map((seg) => seg.replace(/-/g, ' '))
        .slice(-2)
        .join(' · ')
    }
    if (recipe.dishFamilyName) return recipe.dishFamilyName
    if (recipe.categoryLabel) return recipe.categoryLabel
    if (recipe.sectionName) return recipe.sectionName
    if (recipe.effortLevel) return recipe.effortLevel.replace(/_/g, ' ')
    return 'Recipe'
  })

  const scopeBadge = $derived.by(() => {
    if (recipe.scope === 'global') {
      return { label: 'Global Official', icon: Globe2, tone: 'border-primary/40 bg-surface/90 text-primary' }
    }
    if (recipe.scope === 'shared') {
      return { label: 'Shared', icon: Share2, tone: 'border-info/40 bg-surface/90 text-fg' }
    }
    return { label: 'Family', icon: Home, tone: 'border-border/80 bg-surface/90 text-fg' }
  })

  const costLabel = $derived.by(() => {
    const cents = recipe.estimatedLocalCostPerServingCents
    if (typeof cents !== 'number' || !Number.isFinite(cents) || cents <= 0) return '—'
    const formatted = `$${(cents / 100).toFixed(2)}`
    return recipe.costCoverage?.isPartial ? `~${formatted}/serv*` : `${formatted}/serv`
  })

  const pantryBadge = $derived.by(() => {
    const cov = recipe.pantryCoverage
    if (!cov || cov.totalNonStapleCount <= 0) return null
    const allIn = cov.inPantryCount >= cov.totalNonStapleCount
    return {
      allIn,
      text: allIn ? 'Pantry ready' : `${cov.inPantryCount}/${cov.totalNonStapleCount} pantry`,
    }
  })

  const hasFooterActions = $derived(Boolean(actions || onlog || onplan || onfork))

  function fmt(n: number | null | undefined): string {
    const v = Number(n ?? 0)
    if (!Number.isFinite(v)) return '0'
    return v >= 10 ? String(Math.round(v)) : String(Math.round(v * 10) / 10)
  }

  function handleImageError() {
    if (imageSrc && !failedSrcs.includes(imageSrc)) {
      failedSrcs = [...failedSrcs, imageSrc]
    }
  }
</script>

<article
  class={`group relative flex h-full flex-col overflow-hidden rounded-2xl border bg-surface shadow-xs transition duration-200 hover:-translate-y-0.5 hover:shadow-md ${
    highlighted ? 'border-primary ring-2 ring-primary/40' : 'border-border hover:border-primary/40'
  } ${className}`}
  data-recipe-id={recipe.id}
>
  {#if href}
    <a
      {href}
      class="absolute inset-0 z-0 rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
      aria-label={`Open recipe ${recipe.title}`}
    ></a>
  {:else if onopen}
    <button
      type="button"
      class="absolute inset-0 z-0 cursor-pointer rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
      aria-label={`Open recipe ${recipe.title}`}
      onclick={() => onopen(recipe)}
    ></button>
  {/if}

  <!-- Visual media banner (exact h-44 rhythm matching ProductCard) -->
  <div class="pointer-events-none relative h-44 w-full shrink-0 overflow-hidden">
    {#if imageSrc}
      <div class="absolute inset-0 bg-gradient-to-br from-surface-raised via-surface to-surface-raised"></div>
      <img
        src={imageSrc}
        alt={recipe.title}
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
        class="relative h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
        onerror={handleImageError}
      />
      <div class="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-black/20"></div>
    {:else}
      {@const ThemeIcon = theme.icon}
      <div class={`absolute inset-0 bg-gradient-to-br ${theme.tint}`}></div>
      <div class="absolute -right-6 -top-6 h-28 w-28 rounded-full bg-white/10 blur-xl"></div>
      <div class="absolute -bottom-10 -left-8 h-32 w-32 rounded-full bg-white/10 blur-2xl"></div>
      <div class="relative flex h-full w-full flex-col items-center justify-center gap-1.5">
        <div class="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/30 bg-white/30 shadow-xs backdrop-blur-sm">
          <ThemeIcon class={`h-8 w-8 ${theme.iconTone}`} />
        </div>
        <span class="max-w-[80%] truncate text-[10px] font-semibold uppercase tracking-wider text-muted capitalize">
          {categoryOverline}
        </span>
      </div>
    {/if}

    <!-- Top overlay pills -->
    <div class="absolute inset-x-2.5 top-2.5 flex items-start justify-between gap-2">
      <div class="flex min-w-0 items-center gap-1">
        <span
          class={`inline-flex max-w-full items-center gap-1 truncate rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wide shadow-xs backdrop-blur ${scopeBadge.tone}`}
        >
          <scopeBadge.icon class="h-3 w-3 shrink-0" />
          <span class="truncate">{scopeBadge.label}</span>
        </span>
        {#if recipe.pinned}
          <span
            class="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-warning/40 bg-surface/90 text-warning shadow-xs backdrop-blur"
            title="Pinned recipe"
          >
            <Pin class="h-2.5 w-2.5" />
          </span>
        {/if}
      </div>

      <div class="flex shrink-0 items-center gap-1">
        {#if totalMinutes > 0}
          <span class="inline-flex items-center gap-1 rounded-full border border-border/60 bg-surface/90 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-fg shadow-xs backdrop-blur">
            <Clock class="h-2.5 w-2.5 text-muted" />
            {totalMinutes}m
          </span>
        {/if}
        {#if isPediatric}
          <span
            class="inline-flex items-center gap-1 rounded-full bg-success px-2.5 py-0.5 text-[11px] font-bold tabular-nums text-white shadow-sm"
            title="Growth-positive protein per serving"
          >
            <Sprout class="h-3 w-3" />
            {fmt(recipe.proteinPerServingG)}g P
          </span>
        {:else if recipe.caloriesPerServing > 0}
          <span class="rounded-full bg-fg px-2.5 py-0.5 text-[11px] font-bold tabular-nums text-bg shadow-sm">
            {Math.round(recipe.caloriesPerServing)} kcal
          </span>
        {/if}
      </div>
    </div>

    <!-- Bottom-left Variant overlay pill -->
    {#if recipe.canonicalRecipeTitle}
      <div class="absolute inset-x-2.5 bottom-2 flex items-center justify-between gap-2">
        <span class="inline-flex max-w-full items-center gap-1 truncate rounded-full bg-black/65 px-2.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
          <GitFork class="h-2.5 w-2.5 shrink-0 opacity-85" />
          <span class="truncate">Variant of {recipe.canonicalRecipeTitle}</span>
        </span>
      </div>
    {:else if recipe.kidFriendlyScore && recipe.kidFriendlyScore >= 4}
      <div class="absolute bottom-2 right-2.5">
        <span class="inline-flex items-center gap-0.5 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-semibold text-amber-300 backdrop-blur-sm">
          <Star class="h-2.5 w-2.5 fill-amber-300" /> {recipe.kidFriendlyScore}/5 kid
        </span>
      </div>
    {/if}
  </div>

  <!-- Fixed-rhythm body -->
  <div class="pointer-events-none relative flex flex-1 flex-col gap-3 p-4">
    <div class="min-w-0">
      <p class="truncate text-[10px] font-semibold uppercase tracking-wider text-primary/90 capitalize">
        {categoryOverline}
      </p>
      <h4 class="mt-0.5 line-clamp-2 min-h-[2.75rem] text-sm font-bold leading-snug text-fg" title={recipe.title}>
        {recipe.title}
      </h4>
      <p class="mt-0.5 truncate text-xs text-muted">
        {recipe.servings} serv{#if recipe.sourceName}&nbsp;· {recipe.sourceName}{/if}{#if !recipe.sourceName && recipe.effortLevel}&nbsp;· {recipe.effortLevel.replace(/_/g, ' ')}{/if}
      </p>
    </div>

    <!-- 4-col macro box with protein density -->
    <div class="grid grid-cols-4 overflow-hidden rounded-xl border border-border bg-surface-raised text-center">
      <div class="bg-macro-protein/10 px-1 py-2">
        <p class="text-[10px] font-medium uppercase tracking-wide text-muted">Protein</p>
        <p class="text-sm font-bold tabular-nums text-macro-protein">{fmt(recipe.proteinPerServingG)}g</p>
      </div>
      <div class="border-l border-border/60 px-1 py-2">
        <p class="text-[10px] font-medium uppercase tracking-wide text-muted">Carbs</p>
        <p class="text-sm font-bold tabular-nums text-macro-carbs">{fmt(recipe.carbsPerServingG)}g</p>
      </div>
      <div class="border-l border-border/60 px-1 py-2">
        <p class="text-[10px] font-medium uppercase tracking-wide text-muted">Fat</p>
        <p class="text-sm font-bold tabular-nums text-macro-fat">{fmt(recipe.fatPerServingG)}g</p>
      </div>
      <div class="border-l border-border/60 px-1 py-2">
        <p class="text-[10px] font-medium uppercase tracking-wide text-muted">
          {isPediatric ? 'Fiber' : 'P / 100'}
        </p>
        {#if isPediatric}
          <p class="text-sm font-bold tabular-nums text-macro-fiber">{fmt(recipe.fiberPerServingG)}g</p>
        {:else}
          <p class={`text-sm font-bold tabular-nums ${proteinDensity >= 10 ? 'text-success' : 'text-fg'}`}>
            {proteinDensity > 0 ? `${proteinDensity}g` : '—'}
          </p>
        {/if}
      </div>
    </div>

    <!-- Single-row Pantry Coverage / fiber + honest local cost + variant count strip (fixed height) -->
    <div class="flex h-[1.75rem] min-h-[1.75rem] flex-nowrap items-center gap-1.5 overflow-hidden">
      {#if pantryBadge}
        <span
          class={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
            pantryBadge.allIn
              ? 'border-success/35 bg-success/12 text-success'
              : 'border-border bg-surface-raised text-fg'
          }`}
        >
          <PackageCheck class="h-3 w-3 shrink-0" />
          {pantryBadge.text}
        </span>
      {:else if recipe.fiberPerServingG > 0 && !isPediatric}
        <span class="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-surface-raised px-2 py-0.5 text-[10px] font-semibold text-macro-fiber">
          <Leaf class="h-2.5 w-2.5" /> {fmt(recipe.fiberPerServingG)}g fiber
        </span>
      {/if}

      <span
        class={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
          costLabel !== '—'
            ? 'border-primary/25 bg-sidebar-accent/60 text-sidebar-accent-fg'
            : 'border-border bg-surface-raised text-muted'
        }`}
        title={recipe.costCoverage?.isPartial
          ? `Partial local store pricing (${recipe.costCoverage.pricedCount}/${recipe.costCoverage.totalNonStapleCount} ingredients priced)`
          : 'Estimated local cost per serving'}
      >
        {costLabel}
      </span>

      {#if (recipe.variantCount ?? 0) > 0}
        <span class="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-surface-raised px-2 py-0.5 text-[10px] font-semibold tabular-nums text-muted">
          <Layers class="h-2.5 w-2.5" /> {recipe.variantCount}
        </span>
      {/if}
    </div>

    <!-- Pinned bottom action bar -->
    {#if hasFooterActions}
      <div class="mt-auto flex items-center gap-2 border-t border-border/60 pt-3">
        {#if actions}
          <div class="pointer-events-auto relative z-10 flex w-full items-center gap-2">
            {@render actions(recipe)}
          </div>
        {:else}
          {#if onlog}
            <button
              type="button"
              class="pointer-events-auto relative z-10 inline-flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-primary px-2.5 text-xs font-semibold text-primary-fg shadow-xs transition hover:brightness-110"
              onclick={() => onlog(recipe)}
            >
              <Plus class="h-3.5 w-3.5" /> Log
            </button>
          {/if}
          {#if onplan}
            <button
              type="button"
              class="pointer-events-auto relative z-10 inline-flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-fg transition hover:bg-hover"
              onclick={() => onplan(recipe)}
            >
              <CalendarDays class="h-3.5 w-3.5" /> Plan
            </button>
          {/if}
          {#if onfork}
            <button
              type="button"
              class="pointer-events-auto relative z-10 inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-fg transition hover:bg-hover"
              title="Fork to Family Cookbook"
              onclick={() => onfork(recipe)}
            >
              <GitFork class="h-3.5 w-3.5" /> Fork
            </button>
          {/if}
        {/if}
      </div>
    {:else}
      <div class="mt-auto"></div>
    {/if}
  </div>
</article>
