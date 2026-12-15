<script lang="ts">
  import type { Snippet } from 'svelte'
  import { Tabs as BitsTabs } from 'bits-ui'

  interface Props {
    class?: string
    children?: Snippet
  }

  let { class: className = '', children }: Props = $props()
</script>

<BitsTabs.List
  class={`inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-border bg-surface-raised p-1 ${className}`}
>
  {@render children?.()}
</BitsTabs.List>
