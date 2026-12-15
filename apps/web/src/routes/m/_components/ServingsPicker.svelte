<script lang="ts">
  import { untrack } from 'svelte'
  import { Minus, Plus } from '@lucide/svelte'
  import { normalizeServings, parseNum, SERVING_PRESETS } from '$lib/client/log-math'

  interface Props {
    servings: number
    label?: string
    hint?: string
    step?: number
    id?: string
    onchange?: (next: number) => void
    class?: string
  }

  let {
    servings = $bindable(1),
    label = 'Servings',
    hint,
    step = 0.25,
    id = 'm-servings',
    onchange,
    class: className = '',
  }: Props = $props()

  let draft = $state('1')

  // Keep the text box in sync when the parent changes servings (reset, preset, etc.)
  $effect(() => {
    const s = servings
    untrack(() => {
      if (parseNum(draft) !== s) draft = String(s)
    })
  })

  function round2(n: number): number {
    return Math.round(n * 100) / 100
  }

  function commit(next: number) {
    const n = round2(normalizeServings(next))
    servings = n
    draft = String(n)
    onchange?.(n)
  }

  function stepBy(dir: 1 | -1) {
    const snapped = Math.round((servings + dir * step) / step) * step
    commit(Math.max(step, snapped))
  }

  function handleInput(e: Event & { currentTarget: HTMLInputElement }) {
    draft = e.currentTarget.value
    const n = parseNum(draft)
    if (n !== null && n > 0) {
      const v = round2(Math.min(100, n))
      if (v !== servings) {
        servings = v
        onchange?.(v)
      }
    }
  }

  function handleBlur() {
    const n = parseNum(draft)
    if (n === null || n <= 0) draft = String(servings)
  }

  const isPreset = (p: number) => Math.abs(servings - p) < 1e-9
  const isCustom = $derived(!SERVING_PRESETS.some((p) => Math.abs(servings - p) < 1e-9))
</script>

<div class={`rounded-xl border border-border bg-surface-raised p-3 space-y-2.5 min-w-0 ${className}`}>
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="min-w-0">
      <label for={id} class="block text-xs font-semibold text-fg">{label}</label>
      {#if hint}
        <p class="text-[11px] text-muted break-words">{hint}</p>
      {/if}
    </div>
    <div class="flex items-center gap-1.5">
      <button
        type="button"
        onclick={() => stepBy(-1)}
        disabled={servings <= step}
        class="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-surface text-fg hover:bg-hover active:scale-95 transition disabled:opacity-40 cursor-pointer"
        aria-label="Decrease servings"
      >
        <Minus class="h-4 w-4" />
      </button>
      <input
        {id}
        type="text"
        inputmode="decimal"
        autocomplete="off"
        value={draft}
        oninput={handleInput}
        onblur={handleBlur}
        aria-label={`${label} (custom amount)`}
        class={`h-10 w-16 rounded-xl border bg-surface px-1 text-center text-base font-bold tabular-nums text-fg focus:border-primary focus:outline-none ${
          isCustom ? 'border-primary' : 'border-input'
        }`}
      />
      <button
        type="button"
        onclick={() => stepBy(1)}
        disabled={servings >= 100}
        class="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-surface text-fg hover:bg-hover active:scale-95 transition disabled:opacity-40 cursor-pointer"
        aria-label="Increase servings"
      >
        <Plus class="h-4 w-4" />
      </button>
    </div>
  </div>
  <div class="grid grid-cols-4 gap-1.5" role="group" aria-label="Serving presets">
    {#each SERVING_PRESETS as preset (preset)}
      <button
        type="button"
        aria-pressed={isPreset(preset)}
        onclick={() => commit(preset)}
        class={`h-10 rounded-lg border text-xs font-semibold tabular-nums transition cursor-pointer ${
          isPreset(preset)
            ? 'border-primary bg-primary text-primary-fg'
            : 'border-border bg-surface text-fg hover:bg-hover'
        }`}
      >
        {preset}×
      </button>
    {/each}
  </div>
  {#if isCustom}
    <p class="text-[11px] text-muted">Custom: {servings}× servings</p>
  {/if}
</div>
