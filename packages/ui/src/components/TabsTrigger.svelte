<script lang="ts">
  import type { Snippet } from 'svelte'
  import { Tabs as BitsTabs } from 'bits-ui'

  interface Props {
    value: string
    disabled?: boolean
    badge?: string | number
    class?: string
    children?: Snippet
  }

  let { value, disabled = false, badge, class: className = '', children }: Props = $props()
</script>

<BitsTabs.Trigger
  {value}
  {disabled}
  class={`group inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-muted transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-primary data-[state=active]:text-primary-fg data-[state=active]:shadow-xs ${className}`}
>
  {@render children?.()}
  {#if badge !== undefined}
    <span class="rounded-full border border-border/60 bg-surface px-1.5 py-0.5 text-[10px] leading-none text-fg tabular-nums group-data-[state=active]:border-transparent group-data-[state=active]:bg-primary-fg/15 group-data-[state=active]:text-primary-fg">
      {badge}
    </span>
  {/if}
</BitsTabs.Trigger>
