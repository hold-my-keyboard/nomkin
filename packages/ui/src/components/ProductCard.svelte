<script lang="ts">
  import {
    Apple,
    ArrowLeftRight,
    Beef,
    CheckCircle2,
    Coffee,
    Cookie,
    CupSoda,
    Drumstick,
    Egg,
    ExternalLink,
    Fish,
    IceCreamCone,
    ImagePlus,
    Leaf,
    Loader2,
    Milk,
    Pizza,
    Plus,
    Salad,
    Sandwich,
    ShoppingCart,
    Soup,
    Sparkles,
    Wheat,
  } from '@lucide/svelte'

  export interface ProductCardData {
    id: string
    name: string
    brand?: string | null
    category?: string | null
    imageUrl?: string | null
    servingSizeText: string
    calories: number
    proteinG: number
    carbsG: number
    fatG: number
    fiberG: number
    sugarG?: number | null
    addedSugarG: number
    sodiumMg: number
    upc?: string | null
    novaGroup?: number | null
    ingredientFlags?: string[]
    verified?: boolean
    source?: string
    stores?: Array<{ chain: string; priceCents?: number | null; url?: string | null }>
  }

  interface Props {
    product: ProductCardData
    onlog?: (product: ProductCardData) => void
    onaddlist?: (product: ProductCardData) => void
    onswap?: (product: ProductCardData) => void
    onopen?: (product: ProductCardData) => void
    onfindimage?: (product: ProductCardData) => void
    /** Glow ring for freshly AI-built cards. */
    highlighted?: boolean
    /** Swap pin state shown on the Swap button. */
    swapState?: 'current' | 'target' | null
    /** True while a photo lookup for this card is running. */
    findingImage?: boolean
    /** Same-origin proxy for external images (avoids hotlink/CORS breakage). Pass null to load directly. */
    imageProxyBase?: string | null
    class?: string
  }

  let {
    product,
    onlog,
    onaddlist,
    onswap,
    onopen,
    onfindimage,
    highlighted = false,
    swapState = null,
    findingImage = false,
    imageProxyBase = '/api/products/image-proxy',
    class: className = '',
  }: Props = $props()

  const FLAG_LABELS: Record<string, string> = {
    high_protein: 'High protein',
    high_fiber: 'High fiber',
    high_added_sugar: 'Added sugar',
    seed_oils: 'Seed oils',
    artificial_sweeteners: 'Sweeteners',
    artificial_dyes: 'Dyes',
    high_sodium: 'High sodium',
    ultra_processed_markers: 'UPF markers',
  }

  type Theme = { tint: string; icon: typeof Leaf; iconTone: string }

  const THEMES: Array<{ re: RegExp; theme: Theme }> = [
    { re: /(creamer|coffee|latte|espresso|cold brew)/i, theme: { tint: 'from-amber-500/25 via-orange-400/10 to-yellow-200/5', icon: Coffee, iconTone: 'text-amber-600/70' } },
    { re: /(milk|yogurt|yoghurt|dairy|cheese|kefir|skyr|cottage)/i, theme: { tint: 'from-sky-400/25 via-cyan-300/10 to-white/5', icon: Milk, iconTone: 'text-sky-500/70' } },
    { re: /(ice cream|frozen dessert|gelato)/i, theme: { tint: 'from-pink-400/25 via-rose-300/10 to-white/5', icon: IceCreamCone, iconTone: 'text-pink-500/70' } },
    { re: /(wrap|sandwich|sub|burrito|hoagie)/i, theme: { tint: 'from-orange-500/25 via-amber-300/10 to-white/5', icon: Sandwich, iconTone: 'text-orange-600/70' } },
    { re: /(chicken|turkey|wing|drumstick|rotisserie)/i, theme: { tint: 'from-orange-500/25 via-red-400/10 to-white/5', icon: Drumstick, iconTone: 'text-orange-600/70' } },
    { re: /(beef|steak|jerky|pork|bacon|sausage|meat)/i, theme: { tint: 'from-red-500/25 via-rose-400/10 to-white/5', icon: Beef, iconTone: 'text-red-600/70' } },
    { re: /(salmon|tuna|fish|shrimp|seafood|cod|tilapia)/i, theme: { tint: 'from-cyan-500/25 via-teal-300/10 to-white/5', icon: Fish, iconTone: 'text-cyan-600/70' } },
    { re: /(egg)/i, theme: { tint: 'from-yellow-400/25 via-amber-200/10 to-white/5', icon: Egg, iconTone: 'text-yellow-600/70' } },
    { re: /(bread|tortilla|pasta|bagel|wheat|oat|cereal|granola|rice|noodle|flour)/i, theme: { tint: 'from-yellow-600/25 via-amber-300/10 to-white/5', icon: Wheat, iconTone: 'text-yellow-700/70' } },
    { re: /(pizza)/i, theme: { tint: 'from-red-500/25 via-orange-300/10 to-white/5', icon: Pizza, iconTone: 'text-red-500/70' } },
    { re: /(soup|broth|stew|chili)/i, theme: { tint: 'from-orange-600/25 via-amber-400/10 to-white/5', icon: Soup, iconTone: 'text-orange-700/70' } },
    { re: /(soda|drink|juice|water|tea|beverage|shake|smoothie|kombucha)/i, theme: { tint: 'from-violet-500/25 via-fuchsia-300/10 to-white/5', icon: CupSoda, iconTone: 'text-violet-500/70' } },
    { re: /(bar|snack|chip|cracker|cookie|pretzel|popcorn|crisp|bites)/i, theme: { tint: 'from-amber-600/25 via-yellow-400/10 to-white/5', icon: Cookie, iconTone: 'text-amber-700/70' } },
    { re: /(apple|berry|banana|fruit|orange|grape|mango)/i, theme: { tint: 'from-rose-500/25 via-red-300/10 to-white/5', icon: Apple, iconTone: 'text-rose-500/70' } },
    { re: /(salad|lettuce|spinach|kale|vegg?ie|broccoli|greens|vegetable)/i, theme: { tint: 'from-emerald-500/25 via-lime-300/10 to-white/5', icon: Salad, iconTone: 'text-emerald-600/70' } },
  ]

  const DEFAULT_THEME: Theme = { tint: 'from-emerald-500/20 via-teal-300/10 to-white/5', icon: Leaf, iconTone: 'text-emerald-600/60' }

  let failedSrcs = $state<string[]>([])

  const theme = $derived.by(() => {
    const hay = `${product.category ?? ''} ${product.name} ${product.brand ?? ''}`
    return THEMES.find((t) => t.re.test(hay))?.theme ?? DEFAULT_THEME
  })

  const imageCandidates = $derived.by(() => {
    const raw = product.imageUrl?.trim()
    if (!raw) return [] as string[]
    if (/^https?:\/\//i.test(raw)) {
      const direct = raw.replace(/^http:\/\//i, 'https://')
      return imageProxyBase ? [`${imageProxyBase}?url=${encodeURIComponent(raw)}`, direct] : [direct]
    }
    return [raw]
  })

  const imageSrc = $derived(imageCandidates.find((src) => !failedSrcs.includes(src)) ?? null)

  const proteinDensity = $derived(
    product.calories > 0 ? Math.round((product.proteinG / product.calories) * 1000) / 10 : 0,
  )

  const flags = $derived(product.ingredientFlags ?? [])
  const shownFlags = $derived(flags.slice(0, 2))
  const hiddenFlagCount = $derived(Math.max(0, flags.length - shownFlags.length))
  const stores = $derived(product.stores ?? [])
  const shownStores = $derived(stores.slice(0, 2))
  const hiddenStoreCount = $derived(Math.max(0, stores.length - shownStores.length))
  const sugarValue = $derived(product.addedSugarG > 0 ? product.addedSugarG : (product.sugarG ?? product.addedSugarG ?? 0))

  function fmt(n: number | null | undefined): string {
    const v = Number(n ?? 0)
    if (!Number.isFinite(v)) return '0'
    return v >= 10 ? String(Math.round(v)) : String(Math.round(v * 10) / 10)
  }

  function flagTone(flag: string): string {
    return flag === 'high_protein' || flag === 'high_fiber'
      ? 'border-success/30 bg-success/12 text-success'
      : 'border-warning/30 bg-warning/12 text-warning'
  }

  function handleImageError() {
    if (imageSrc && !failedSrcs.includes(imageSrc)) failedSrcs = [...failedSrcs, imageSrc]
  }

  function openDetails() {
    onopen?.(product)
  }
</script>

<article
  class={`group relative flex h-full flex-col overflow-hidden rounded-2xl border bg-surface shadow-xs transition duration-200 hover:-translate-y-0.5 hover:shadow-md ${
    highlighted ? 'border-primary ring-2 ring-primary/40' : 'border-border hover:border-primary/40'
  } ${className}`}
  data-product-id={product.id}
>
  {#if onopen}
    <button
      type="button"
      class="absolute inset-0 z-0 cursor-pointer rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
      aria-label={`Open details for ${product.brand ? `${product.brand} ` : ''}${product.name}`}
      onclick={openDetails}
    ></button>
  {/if}

  <!-- Visual media banner -->
  <div class="pointer-events-none relative h-44 w-full shrink-0 overflow-hidden">
    {#if imageSrc}
      <div class="absolute inset-0 bg-gradient-to-br from-surface-raised via-surface to-surface-raised"></div>
      <div class="absolute inset-x-6 bottom-3 h-4 rounded-[50%] bg-fg/10 blur-md"></div>
      <img
        src={imageSrc}
        alt={`${product.brand ? `${product.brand} ` : ''}${product.name}`}
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
        class="relative h-full w-full object-contain p-4 drop-shadow-sm transition duration-300 group-hover:scale-[1.03]"
        onerror={handleImageError}
      />
    {:else}
      {@const ThemeIcon = theme.icon}
      <div class={`absolute inset-0 bg-gradient-to-br ${theme.tint}`}></div>
      <div class="absolute -right-6 -top-6 h-28 w-28 rounded-full bg-white/10 blur-xl"></div>
      <div class="absolute -bottom-10 -left-8 h-32 w-32 rounded-full bg-white/10 blur-2xl"></div>
      <div class="relative flex h-full w-full flex-col items-center justify-center gap-1.5">
        <div class="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/30 bg-white/30 shadow-xs backdrop-blur-sm">
          <ThemeIcon class={`h-8 w-8 ${theme.iconTone}`} />
        </div>
        <span class="max-w-[80%] truncate text-[10px] font-semibold uppercase tracking-wider text-muted">
          {product.category || 'Product card'}
        </span>
      </div>
    {/if}

    <!-- Overlay pills -->
    <div class="absolute inset-x-2.5 top-2.5 flex items-start justify-between gap-2">
      {#if product.brand}
        <span class="max-w-[55%] truncate rounded-full border border-border/70 bg-surface/90 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-fg shadow-xs backdrop-blur">
          {product.brand}
        </span>
      {:else}
        <span></span>
      {/if}
      <div class="flex shrink-0 items-center gap-1">
        {#if product.verified}
          <span class="inline-flex h-6 w-6 items-center justify-center rounded-full bg-success text-white shadow-xs" title="Verified label data">
            <CheckCircle2 class="h-3.5 w-3.5" />
          </span>
        {:else}
          <span class="inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-fg shadow-xs" title="AI-estimated card">
            <Sparkles class="h-3.5 w-3.5" />
          </span>
        {/if}
        <span class="rounded-full bg-fg px-2.5 py-1 text-[11px] font-bold tabular-nums text-bg shadow-sm">
          {Math.round(product.calories)} kcal
        </span>
      </div>
    </div>

    {#if onfindimage && !imageSrc}
      <button
        type="button"
        class="pointer-events-auto absolute bottom-2.5 right-2.5 z-10 inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/70 bg-surface/90 px-2.5 py-1 text-[10px] font-semibold text-fg shadow-xs backdrop-blur transition hover:border-primary hover:text-primary disabled:cursor-wait sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
        disabled={findingImage}
        onclick={() => onfindimage(product)}
      >
        {#if findingImage}
          <Loader2 class="h-3 w-3 animate-spin" /> Finding…
        {:else}
          <ImagePlus class="h-3 w-3" /> Find photo
        {/if}
      </button>
    {/if}
  </div>

  <!-- Fixed-rhythm body -->
  <div class="pointer-events-none relative flex flex-1 flex-col gap-3 p-4">
    <div class="min-w-0">
      <h4 class="line-clamp-2 min-h-[2.75rem] text-sm font-bold leading-snug text-fg" title={product.name}>
        {product.name}
      </h4>
      <p class="mt-0.5 truncate text-xs text-muted">
        {product.servingSizeText || '1 serving'}{#if product.upc}&nbsp;· UPC {product.upc}{/if}
      </p>
    </div>

    <div class="grid grid-cols-4 overflow-hidden rounded-xl border border-border bg-surface-raised text-center">
      <div class="bg-macro-protein/10 px-1 py-2">
        <p class="text-[10px] font-medium uppercase tracking-wide text-muted">Protein</p>
        <p class="text-sm font-bold tabular-nums text-macro-protein">{fmt(product.proteinG)}g</p>
      </div>
      <div class="border-l border-border/60 px-1 py-2">
        <p class="text-[10px] font-medium uppercase tracking-wide text-muted">Carbs</p>
        <p class="text-sm font-bold tabular-nums text-macro-carbs">{fmt(product.carbsG)}g</p>
      </div>
      <div class="border-l border-border/60 px-1 py-2">
        <p class="text-[10px] font-medium uppercase tracking-wide text-muted">Fat</p>
        <p class="text-sm font-bold tabular-nums text-macro-fat">{fmt(product.fatG)}g</p>
      </div>
      <div class="border-l border-border/60 px-1 py-2">
        <p class="text-[10px] font-medium uppercase tracking-wide text-muted">Fib/Sug</p>
        <p class="text-sm font-bold tabular-nums text-macro-fiber">{fmt(product.fiberG)}/{fmt(sugarValue)}</p>
      </div>
    </div>

    <!-- Single-row tag strip (never grows) -->
    <div class="flex h-[1.6rem] min-h-[1.6rem] flex-nowrap items-center gap-1.5 overflow-hidden">
      {#if proteinDensity > 0}
        <span
          class={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
            proteinDensity >= 10 ? 'border-success/30 bg-success/12 text-success' : 'border-border bg-surface-raised text-muted'
          }`}
        >
          {proteinDensity}g / 100 kcal
        </span>
      {/if}
      {#if product.novaGroup}
        <span
          class={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
            product.novaGroup >= 4 ? 'border-warning/30 bg-warning/12 text-warning' : 'border-border bg-surface-raised text-muted'
          }`}
        >
          NOVA {product.novaGroup}
        </span>
      {/if}
      {#each shownFlags as flag, idx (`${flag}-${idx}`)}
        <span class={`inline-flex min-w-0 shrink items-center truncate rounded-full border px-2 py-0.5 text-[10px] font-medium ${flagTone(flag)}`}>
          {FLAG_LABELS[flag] ?? flag.replace(/_/g, ' ')}
        </span>
      {/each}
      {#if hiddenFlagCount > 0}
        <span class="inline-flex shrink-0 items-center rounded-full border border-border bg-surface-raised px-1.5 py-0.5 text-[10px] font-semibold text-muted">
          +{hiddenFlagCount}
        </span>
      {/if}
    </div>

    <!-- Store availability strip -->
    <div class="flex h-[1.75rem] min-h-[1.75rem] flex-nowrap items-center gap-1.5 overflow-hidden">
      {#if shownStores.length > 0}
        {#each shownStores as store, i (`${store.chain}-${i}`)}
          {#if store.url}
            <a
              href={store.url}
              target="_blank"
              rel="noopener noreferrer"
              class="pointer-events-auto relative z-10 inline-flex min-w-0 items-center gap-1 rounded-lg border border-border bg-surface-raised px-2 py-1 text-[11px] text-fg transition hover:border-primary"
            >
              <span class="truncate font-medium capitalize">{store.chain}</span>
              {#if typeof store.priceCents === 'number'}
                <span class="font-semibold tabular-nums text-primary">${(store.priceCents / 100).toFixed(2)}</span>
              {/if}
              <ExternalLink class="h-2.5 w-2.5 shrink-0 text-muted" />
            </a>
          {:else}
            <span class="inline-flex min-w-0 items-center gap-1 rounded-lg border border-border bg-surface-raised px-2 py-1 text-[11px] text-fg">
              <span class="truncate font-medium capitalize">{store.chain}</span>
              {#if typeof store.priceCents === 'number'}
                <span class="font-semibold tabular-nums text-primary">${(store.priceCents / 100).toFixed(2)}</span>
              {/if}
            </span>
          {/if}
        {/each}
        {#if hiddenStoreCount > 0}
          <span class="inline-flex shrink-0 items-center rounded-lg border border-border bg-surface-raised px-1.5 py-1 text-[10px] font-semibold text-muted">
            +{hiddenStoreCount}
          </span>
        {/if}
      {:else}
        <span class="text-[11px] italic text-muted/80">No store prices yet</span>
      {/if}
    </div>

    <!-- Pinned bottom action bar -->
    {#if onlog || onaddlist || onswap}
      <div class="mt-auto flex items-center gap-2 border-t border-border/60 pt-3">
        {#if onlog}
          <button
            type="button"
            class="pointer-events-auto relative z-10 inline-flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-primary px-2.5 text-xs font-semibold text-primary-fg shadow-xs transition hover:brightness-110"
            onclick={() => onlog(product)}
          >
            <Plus class="h-3.5 w-3.5" /> Log
          </button>
        {/if}
        {#if onaddlist}
          <button
            type="button"
            class="pointer-events-auto relative z-10 inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-fg transition hover:bg-hover"
            title="Add to shopping list"
            onclick={() => onaddlist(product)}
          >
            <ShoppingCart class="h-3.5 w-3.5" /> List
          </button>
        {/if}
        {#if onswap}
          <button
            type="button"
            class={`pointer-events-auto relative z-10 inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition ${
              swapState ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg' : 'border-border bg-surface-raised text-fg hover:bg-hover'
            }`}
            title={swapState === 'current' ? 'Pinned as current habit' : swapState === 'target' ? 'Pinned as smart swap' : 'Compare as a swap'}
            onclick={() => onswap(product)}
          >
            <ArrowLeftRight class="h-3.5 w-3.5" />
            {swapState === 'current' ? 'Current' : swapState === 'target' ? 'Swap ✓' : 'Swap'}
          </button>
        {/if}
      </div>
    {:else}
      <div class="mt-auto"></div>
    {/if}
  </div>
</article>
