<script module lang="ts">
  export interface TabItem {
    value: string
    label: string
    badge?: string | number
    disabled?: boolean
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte'
  import { Tabs as BitsTabs } from 'bits-ui'

  interface Props {
    value?: string
    items?: TabItem[]
    orientation?: 'horizontal' | 'vertical'
    class?: string
    listClass?: string
    onchange?: (value: string) => void
    children?: Snippet
  }

  let {
    value = $bindable(''),
    items,
    orientation = 'horizontal',
    class: className = '',
    listClass = '',
    onchange,
    children,
  }: Props = $props()

  function handleValueChange(next: string) {
    onchange?.(next)
  }
</script>

<BitsTabs.Root
  bind:value
  {orientation}
  onValueChange={handleValueChange}
  class={className}
>
  {#if items && items.length > 0}
    <BitsTabs.List
      class={`inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-border bg-surface-raised p-1 ${listClass}`}
    >
      {#each items as item (item.value)}
        <BitsTabs.Trigger
          value={item.value}
          disabled={item.disabled}
          class="group inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-muted transition hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-primary data-[state=active]:text-primary-fg data-[state=active]:shadow-xs"
        >
          <span>{item.label}</span>
          {#if item.badge !== undefined}
            <span class="rounded-full border border-border/60 bg-surface px-1.5 py-0.5 text-[10px] leading-none text-fg tabular-nums group-data-[state=active]:border-transparent group-data-[state=active]:bg-primary-fg/15 group-data-[state=active]:text-primary-fg">
              {item.badge}
            </span>
          {/if}
        </BitsTabs.Trigger>
      {/each}
    </BitsTabs.List>
  {/if}
  {@render children?.()}
</BitsTabs.Root>
