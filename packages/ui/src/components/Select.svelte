<script module lang="ts">
  export interface SelectOption {
    value: string
    label: string
    disabled?: boolean
    description?: string
  }
</script>

<script lang="ts">
  import { Select as BitsSelect } from 'bits-ui'
  import { Check, ChevronDown } from '@lucide/svelte'

  interface Props {
    value?: string
    items: SelectOption[]
    placeholder?: string
    disabled?: boolean
    required?: boolean
    name?: string
    id?: string
    ariaLabel?: string
    class?: string
    onchange?: (value: string) => void
  }

  let {
    value = $bindable(''),
    items,
    placeholder = 'Select...',
    disabled = false,
    required = false,
    name,
    id,
    ariaLabel,
    class: className = '',
    onchange,
  }: Props = $props()

  const bitsItems = $derived(
    items.map((item) => ({
      value: item.value,
      label: item.label,
      disabled: item.disabled,
    })),
  )

  const selectedItem = $derived(items.find((item) => item.value === value))

  function handleValueChange(next: string) {
    onchange?.(next)
  }
</script>

<BitsSelect.Root
  type="single"
  bind:value
  items={bitsItems}
  {disabled}
  {required}
  {name}
  onValueChange={handleValueChange}
>
  <BitsSelect.Trigger
    {id}
    aria-label={ariaLabel}
    class={`inline-flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-input bg-surface-raised px-3 text-left text-sm text-fg transition hover:bg-hover focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
  >
    <span class={`truncate ${selectedItem ? 'text-fg' : 'text-muted'}`}>
      {selectedItem ? selectedItem.label : placeholder}
    </span>
    <ChevronDown class="h-4 w-4 shrink-0 text-muted" />
  </BitsSelect.Trigger>

  <BitsSelect.Portal>
    <BitsSelect.Content
      sideOffset={4}
      strategy="fixed"
      collisionPadding={8}
      class="z-[70] min-w-[var(--bits-select-anchor-width)] max-w-[calc(100vw-1.5rem)] rounded-xl border border-border bg-surface p-1 text-fg shadow-xl outline-none"
    >
      <BitsSelect.Viewport class="max-h-[min(18rem,var(--bits-select-content-available-height))] overflow-y-auto">
        {#if items.length === 0}
          <div class="px-2.5 py-2 text-xs text-muted">No options available</div>
        {:else}
          {#each items as item (item.value)}
            <BitsSelect.Item
              value={item.value}
              label={item.label}
              disabled={item.disabled}
              class="relative flex w-full cursor-pointer select-none items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-sm text-fg outline-none data-[highlighted]:bg-hover data-[selected]:bg-sidebar-accent data-[selected]:text-sidebar-accent-fg data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
            >
              {#snippet children({ selected })}
                <div class="min-w-0 flex-1">
                  <div class="truncate font-medium">{item.label}</div>
                  {#if item.description}
                    <div class="truncate text-xs text-muted">{item.description}</div>
                  {/if}
                </div>
                {#if selected}
                  <Check class="h-4 w-4 shrink-0 text-primary" />
                {/if}
              {/snippet}
            </BitsSelect.Item>
          {/each}
        {/if}
      </BitsSelect.Viewport>
    </BitsSelect.Content>
  </BitsSelect.Portal>
</BitsSelect.Root>
