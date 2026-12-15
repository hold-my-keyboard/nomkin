<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { HTMLButtonAttributes } from 'svelte/elements'

  interface Props extends HTMLButtonAttributes {
    variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'gold'
    size?: 'sm' | 'md' | 'lg'
    children?: Snippet
  }

  let { variant = 'primary', size = 'md', class: className = '', children, ...rest }: Props = $props()

  const variants: Record<NonNullable<Props['variant']>, string> = {
    primary: 'bg-primary text-primary-fg hover:brightness-110 border border-transparent nk-bevel-primary',
    secondary: 'bg-surface-raised text-fg hover:bg-hover border border-border nk-bevel-surface',
    outline: 'bg-transparent text-fg hover:bg-hover border border-border',
    ghost: 'bg-transparent text-muted hover:text-fg hover:bg-hover border border-transparent',
    danger: 'bg-danger text-white hover:brightness-110 border border-transparent nk-bevel-danger',
    gold: 'bg-gold text-[#1d1200] hover:brightness-110 border border-transparent nk-bevel-gold',
  }

  const sizes: Record<NonNullable<Props['size']>, string> = {
    sm: 'h-8 px-2.5 text-xs gap-1.5 rounded-xl',
    md: 'h-9 px-3.5 text-sm gap-2 rounded-xl',
    lg: 'h-11 px-5 text-sm gap-2 rounded-xl',
  }
</script>

<button
  {...rest}
  class={`inline-flex items-center justify-center font-semibold transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/45 disabled:opacity-50 disabled:cursor-not-allowed ${variants[variant]} ${sizes[size]} ${className}`}
>
  {@render children?.()}
</button>
