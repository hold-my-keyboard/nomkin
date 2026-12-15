<script lang="ts">
  import type { Snippet } from 'svelte'
  import { Tabs as BitsTabs } from 'bits-ui'

  interface Props {
    value: string
    class?: string
    children?: Snippet
  }

  let { value, class: className = '', children }: Props = $props()
</script>

<BitsTabs.Content {value} class={`mt-3 focus-visible:outline-none ${className}`}>
  {@render children?.()}
</BitsTabs.Content>
