<script module lang="ts">
  /** Read an optional image URL off a product-like object (tolerates older normalizers without the field). */
  export function productImageUrl(product: unknown): string | null {
    if (!product || typeof product !== 'object') return null
    const p = product as { imageUrl?: unknown; image_url?: unknown }
    const raw = typeof p.imageUrl === 'string' ? p.imageUrl : typeof p.image_url === 'string' ? p.image_url : ''
    const trimmed = raw.trim()
    return trimmed && /^(https?:|data:image\/|\/)/i.test(trimmed) ? trimmed : null
  }

  /** Read an optional per-serving weight (grams) off a product-like object. */
  export function productServingGrams(product: unknown): number | null {
    if (!product || typeof product !== 'object') return null
    const p = product as { servingWeightGrams?: unknown; serving_weight_grams?: unknown }
    const raw = p.servingWeightGrams ?? p.serving_weight_grams
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null
  }
</script>

<script lang="ts">
  import { Package } from '@lucide/svelte'

  interface Props {
    src?: string | null
    alt?: string
    size?: 'sm' | 'md' | 'lg'
    class?: string
  }

  let { src = null, alt = '', size = 'md', class: className = '' }: Props = $props()

  function proxiedUrl(url: string | null): string | null {
    if (!url) return null
    const trimmed = url.trim()
    if (!trimmed) return null
    if (trimmed.startsWith('/api/products/image-proxy') || trimmed.startsWith('data:')) return trimmed
    if (/^https?:\/\//i.test(trimmed)) return `/api/products/image-proxy?url=${encodeURIComponent(trimmed)}`
    return null
  }

  // Direct load first, then the SSRF-safe server proxy (hotlink-blocking CDNs), then a placeholder.
  let errState = $state<{ src: string | null; count: number }>({ src: null, count: 0 })
  const errorCount = $derived(errState.src === src ? errState.count : 0)
  const proxySrc = $derived(proxiedUrl(src))
  const currentSrc = $derived(!src ? null : errorCount === 0 ? src : errorCount === 1 && proxySrc ? proxySrc : null)

  function handleError() {
    errState = { src, count: errorCount + 1 }
  }

  const sizeClasses = {
    sm: 'h-11 w-11 rounded-lg',
    md: 'h-14 w-14 rounded-xl',
    lg: 'h-20 w-20 rounded-2xl',
  } as const
  const iconClasses = {
    sm: 'h-5 w-5',
    md: 'h-6 w-6',
    lg: 'h-8 w-8',
  } as const
</script>

<div
  class={`relative shrink-0 overflow-hidden border border-border bg-surface flex items-center justify-center ${sizeClasses[size]} ${className}`}
>
  {#if currentSrc}
    <img
      src={currentSrc}
      {alt}
      loading="lazy"
      decoding="async"
      referrerpolicy="no-referrer"
      class="h-full w-full object-contain bg-white"
      onerror={handleError}
    />
  {:else}
    <Package class={`${iconClasses[size]} text-muted`} aria-hidden="true" />
    <span class="sr-only">{alt ? `${alt} (no image)` : 'No product image'}</span>
  {/if}
</div>
