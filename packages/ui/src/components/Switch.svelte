<script lang="ts">
  import { Switch as BitsSwitch } from 'bits-ui'

  interface Props {
    checked?: boolean
    label?: string
    description?: string
    disabled?: boolean
    required?: boolean
    name?: string
    id?: string
    ariaLabel?: string
    class?: string
    onchange?: (checked: boolean) => void
  }

  const uid = $props.id()

  let {
    checked = $bindable(false),
    label,
    description,
    disabled = false,
    required = false,
    name,
    id,
    ariaLabel,
    class: className = '',
    onchange,
  }: Props = $props()

  const switchId = $derived(id ?? `mp-switch-${uid}`)

  function handleCheckedChange(next: boolean) {
    onchange?.(next)
  }
</script>

<div class={`inline-flex items-start gap-3 ${className}`}>
  <BitsSwitch.Root
    id={switchId}
    bind:checked
    {disabled}
    {required}
    {name}
    aria-label={ariaLabel ?? (!label ? 'Toggle' : undefined)}
    onCheckedChange={handleCheckedChange}
    class="mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=unchecked]:bg-input"
  >
    <BitsSwitch.Thumb
      class="pointer-events-none block h-5 w-5 rounded-full bg-white shadow-sm ring-0 transition-transform data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0.5"
    />
  </BitsSwitch.Root>

  {#if label || description}
    <label for={switchId} class={`min-w-0 select-none ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
      {#if label}
        <span class="block text-sm font-medium leading-snug text-fg">{label}</span>
      {/if}
      {#if description}
        <span class="mt-0.5 block text-xs leading-relaxed text-muted">{description}</span>
      {/if}
    </label>
  {/if}
</div>
