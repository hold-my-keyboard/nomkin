<script lang="ts">
  import type { Snippet } from 'svelte'
  import { Popover as BitsPopover } from 'bits-ui'

  interface Props {
    open?: boolean
    align?: 'start' | 'center' | 'end'
    side?: 'top' | 'bottom' | 'left' | 'right'
    sideOffset?: number
    disabled?: boolean
    class?: string
    triggerClass?: string
    triggerAriaLabel?: string
    triggerTitle?: string
    onopenchange?: (open: boolean) => void
    trigger?: Snippet
    triggerChild?: Snippet<[{ props: Record<string, unknown> }]>
    children: Snippet
  }

  let {
    open = $bindable(false),
    align = 'end',
    side = 'bottom',
    sideOffset = 6,
    disabled = false,
    class: className = '',
    triggerClass = 'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-fg transition hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-not-allowed disabled:opacity-50',
    triggerAriaLabel,
    triggerTitle,
    onopenchange,
    trigger,
    triggerChild,
    children,
  }: Props = $props()

  function handleOpenChange(next: boolean) {
    onopenchange?.(next)
  }
</script>

<BitsPopover.Root bind:open onOpenChange={handleOpenChange}>
  {#if triggerChild}
    <BitsPopover.Trigger {disabled} child={triggerChild} />
  {:else}
    <BitsPopover.Trigger
      type="button"
      {disabled}
      aria-label={triggerAriaLabel}
      title={triggerTitle}
      class={triggerClass}
    >
      {@render trigger?.()}
    </BitsPopover.Trigger>
  {/if}

  <BitsPopover.Portal>
    <BitsPopover.Content
      {align}
      {side}
      {sideOffset}
      strategy="fixed"
      collisionPadding={8}
      class={`z-[60] max-w-[calc(100vw-1.5rem)] rounded-xl border border-border bg-surface p-3 text-fg shadow-xl outline-none ${className}`}
    >
      {@render children()}
    </BitsPopover.Content>
  </BitsPopover.Portal>
</BitsPopover.Root>
