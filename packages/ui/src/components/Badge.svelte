<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'

  interface Props extends HTMLAttributes<HTMLSpanElement> {
    tone?: 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'gold' | 'xp' | 'streak'
    class?: string
    children?: Snippet
  }

  let { tone = 'neutral', class: className = '', children, ...rest }: Props = $props()

  const tones: Record<NonNullable<Props['tone']>, string> = {
    neutral: 'bg-surface-raised text-muted border-border',
    primary: 'bg-sidebar-accent text-sidebar-accent-fg border-primary/35',
    success: 'bg-success/15 text-success border-success/35',
    warning: 'bg-warning/15 text-warning border-warning/35',
    danger: 'bg-danger/15 text-danger border-danger/35',
    gold: 'bg-gold/15 text-gold border-gold/40',
    xp: 'bg-xp/15 text-xp border-xp/40',
    streak: 'bg-streak/15 text-streak border-streak/40',
  }
</script>

<span
  {...rest}
  class={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-tight ${tones[tone]} ${className}`}
>
  {@render children?.()}
</span>
