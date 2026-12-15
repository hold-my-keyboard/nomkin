<script lang="ts">
  import { untrack } from 'svelte'
  import { Check, Loader2 } from '@lucide/svelte'
  import { Button, Sheet, Switch } from '@meal-plan/ui'
  import {
    computePerServingFromTotals,
    formatServings,
    formatTotalBanner,
    normalizeServings,
    resolveEntryTotals,
    type MacroInputMode,
    type PartialServingMacros,
  } from '$lib/client/log-math'
  import { createFoodLog, MEAL_SLOTS } from '../_lib/api'
  import type { FoodLogItem, MealSlot } from '../_lib/types'
  import ServingsPicker from './ServingsPicker.svelte'

  interface Props {
    open: boolean
    logDate: string
    memberId: string | null
    mealSlot: MealSlot
    onclose: () => void
    onlogged: (log: FoodLogItem) => void
  }

  let { open, logDate, memberId, mealSlot = $bindable(), onclose, onlogged }: Props = $props()

  let title = $state('')
  let inputMode = $state<MacroInputMode>('per_serving')
  let servings = $state(1)
  let grams = $state<string | number | null>('')
  let calories = $state<string | number | null>('')
  let proteinG = $state<string | number | null>('')
  let carbsG = $state<string | number | null>('')
  let fatG = $state<string | number | null>('')
  let fiberG = $state<string | number | null>('')
  let addedSugarG = $state<string | number | null>('')
  let sodiumMg = $state<string | number | null>('')
  let alsoSolidify = $state(false)
  let saving = $state(false)
  let errorMsg = $state<string | null>(null)
  let submitSeq = 0

  const perServingMode = $derived(inputMode === 'per_serving')
  const unitSuffix = $derived(perServingMode ? ' / serving' : ' (total)')

  function parseOptionalNonNegNum(raw: string | number | null | undefined): number | null {
    if (raw === null || raw === undefined) return null
    if (typeof raw === 'number') {
      return Number.isFinite(raw) && raw >= 0 ? raw : null
    }
    const trimmed = String(raw).trim()
    if (!trimmed) return null
    const n = Number(trimmed.replace(',', '.'))
    return Number.isFinite(n) && n >= 0 ? n : null
  }

  function parseOptNum(raw: string | number | null | undefined, fallback = 0): number {
    return parseOptionalNonNegNum(raw) ?? fallback
  }

  /** Values exactly as typed (per-serving or total depending on mode); blank calories auto-derive from macros. */
  const enteredValues = $derived.by<PartialServingMacros>(() => {
    const p = parseOptNum(proteinG, 0)
    const c = parseOptNum(carbsG, 0)
    const f = parseOptNum(fatG, 0)
    const typedCal = parseOptNum(calories, 0)
    return {
      calories: typedCal > 0 ? typedCal : Math.round(p * 4 + c * 4 + f * 9),
      proteinG: p,
      carbsG: c,
      fatG: f,
      fiberG: parseOptNum(fiberG, 0),
      addedSugarG: parseOptNum(addedSugarG, 0),
      sodiumMg: parseOptNum(sodiumMg, 0),
      grams: parseOptionalNonNegNum(grams),
    }
  })

  const safeServings = $derived(normalizeServings(servings))
  /** What will actually be stored on the log row (always TOTALS). */
  const totals = $derived(resolveEntryTotals(enteredValues, safeServings, inputMode))
  const perServing = $derived(
    perServingMode ? resolveEntryTotals(enteredValues, 1, 'per_serving') : computePerServingFromTotals(totals, safeServings),
  )
  const caloriesAutoDerived = $derived(parseOptNum(calories, 0) <= 0 && (enteredValues.calories ?? 0) > 0)
  const hasAnyNumbers = $derived(totals.calories > 0 || totals.proteinG > 0 || totals.carbsG > 0 || totals.fatG > 0)
  const banner = $derived(formatTotalBanner(perServing.calories, safeServings, totals))

  function resetForm() {
    submitSeq++
    title = ''
    inputMode = 'per_serving'
    servings = 1
    grams = ''
    calories = ''
    proteinG = ''
    carbsG = ''
    fatG = ''
    fiberG = ''
    addedSugarG = ''
    sodiumMg = ''
    alsoSolidify = false
    saving = false
    errorMsg = null
  }

  function handleClose() {
    resetForm()
    onclose()
  }

  $effect(() => {
    if (!open) {
      untrack(() => resetForm())
    }
  })

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault()
    if (saving) return
    if (!title.trim()) {
      errorMsg = 'Enter a food or meal name.'
      return
    }
    const mySubmitSeq = ++submitSeq
    saving = true
    errorMsg = null

    // Snapshot the computed TOTALS — the API stores totals (macroInputMode defaults to 'total').
    const t = totals
    const srv = safeServings

    try {
      const res = await createFoodLog({
        memberId: memberId ?? undefined,
        logDate,
        mealSlot,
        title: title.trim(),
        rawInputText: title.trim(),
        captureMethod: 'manual',
        enqueueSolidify: alsoSolidify || t.calories === 0,
        servings: srv,
        grams: t.grams,
        calories: t.calories,
        proteinG: t.proteinG,
        carbsG: t.carbsG,
        fatG: t.fatG,
        fiberG: t.fiberG,
        addedSugarG: t.addedSugarG,
        sodiumMg: t.sodiumMg,
      })

      if (!open || mySubmitSeq !== submitSeq) return
      if (res.log) {
        onlogged(res.log)
        resetForm()
        onclose()
      } else {
        errorMsg = res.error ?? 'Could not save entry.'
      }
    } catch (err) {
      if (!open || mySubmitSeq !== submitSeq) return
      errorMsg = err instanceof Error ? err.message : 'Could not save entry.'
    } finally {
      if (mySubmitSeq === submitSeq) {
        saving = false
      }
    }
  }
</script>

<Sheet
  {open}
  title="Manual Food Entry"
  description={`Enter exact label numbers for ${logDate}`}
  onclose={handleClose}
>
  <form id="m-manual-entry-form" class="space-y-3.5 min-w-0" onsubmit={handleSubmit}>
    <!-- Meal Slot -->
    <div class="flex flex-wrap items-center gap-1.5">
      {#each MEAL_SLOTS as slot (slot.id)}
        <button
          type="button"
          aria-pressed={mealSlot === slot.id}
          onclick={() => (mealSlot = slot.id)}
          class={`min-h-10 rounded-full px-3.5 text-xs font-medium border transition cursor-pointer ${
            mealSlot === slot.id
              ? 'bg-primary text-primary-fg border-primary'
              : 'bg-surface-raised text-muted border-border hover:text-fg'
          }`}
        >
          {slot.label}
        </button>
      {/each}
    </div>

    <div class="space-y-1">
      <label for="m-manual-title" class="text-xs font-semibold text-fg">Food / Meal Name</label>
      <input
        id="m-manual-title"
        type="text"
        required
        bind:value={title}
        placeholder="e.g. Grilled Salmon Fillet"
        class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-3 text-sm text-fg placeholder:text-muted focus:border-primary focus:outline-none"
      />
    </div>

    <!-- Per-serving vs total input mode -->
    <div class="space-y-1.5">
      <span id="m-manual-mode-label" class="text-xs font-semibold text-fg">Numbers I'm entering are…</span>
      <div
        role="radiogroup"
        aria-labelledby="m-manual-mode-label"
        class="grid grid-cols-2 gap-1 rounded-xl border border-border bg-surface-raised p-1"
      >
        <button
          type="button"
          role="radio"
          aria-checked={perServingMode}
          onclick={() => (inputMode = 'per_serving')}
          class={`min-h-10 rounded-lg px-2 text-xs font-semibold leading-tight transition cursor-pointer ${
            perServingMode ? 'bg-primary text-primary-fg shadow-xs' : 'text-muted hover:text-fg'
          }`}
        >
          Per serving <span class="block text-[10px] font-medium opacity-80">auto-multiplies</span>
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={!perServingMode}
          onclick={() => (inputMode = 'total')}
          class={`min-h-10 rounded-lg px-2 text-xs font-semibold leading-tight transition cursor-pointer ${
            !perServingMode ? 'bg-primary text-primary-fg shadow-xs' : 'text-muted hover:text-fg'
          }`}
        >
          Already total <span class="block text-[10px] font-medium opacity-80">for all servings</span>
        </button>
      </div>
    </div>

    <ServingsPicker
      bind:servings
      id="m-manual-srv"
      label="Servings eaten"
      hint={perServingMode ? 'Label values are multiplied by this.' : 'Stored for reference; totals are not multiplied.'}
    />

    <div class="grid grid-cols-2 gap-2">
      <div class="space-y-1 min-w-0">
        <label for="m-manual-cal" class="block truncate text-[11px] font-semibold text-fg">Calories{unitSuffix}</label>
        <input
          id="m-manual-cal"
          type="number"
          inputmode="decimal"
          min="0"
          step="1"
          bind:value={calories}
          placeholder="auto"
          class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
        />
      </div>
      <div class="space-y-1 min-w-0">
        <label for="m-manual-grams" class="block truncate text-[11px] font-semibold text-fg">Grams{unitSuffix}</label>
        <input
          id="m-manual-grams"
          type="number"
          inputmode="decimal"
          min="0"
          step="1"
          bind:value={grams}
          placeholder="opt"
          class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
        />
      </div>
    </div>

    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
      <div class="space-y-1 min-w-0">
        <label for="m-manual-p" class="block truncate text-[11px] font-semibold text-macro-protein">Protein g{unitSuffix}</label>
        <input
          id="m-manual-p"
          type="number"
          inputmode="decimal"
          min="0"
          step="any"
          bind:value={proteinG}
          placeholder="0"
          class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
        />
      </div>
      <div class="space-y-1 min-w-0">
        <label for="m-manual-c" class="block truncate text-[11px] font-semibold text-macro-carbs">Carbs g{unitSuffix}</label>
        <input
          id="m-manual-c"
          type="number"
          inputmode="decimal"
          min="0"
          step="any"
          bind:value={carbsG}
          placeholder="0"
          class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
        />
      </div>
      <div class="space-y-1 min-w-0">
        <label for="m-manual-f" class="block truncate text-[11px] font-semibold text-macro-fat">Fat g{unitSuffix}</label>
        <input
          id="m-manual-f"
          type="number"
          inputmode="decimal"
          min="0"
          step="any"
          bind:value={fatG}
          placeholder="0"
          class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
        />
      </div>
      <div class="space-y-1 min-w-0">
        <label for="m-manual-fib" class="block truncate text-[11px] font-semibold text-macro-fiber">Fiber g{unitSuffix}</label>
        <input
          id="m-manual-fib"
          type="number"
          inputmode="decimal"
          min="0"
          step="any"
          bind:value={fiberG}
          placeholder="0"
          class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
        />
      </div>
    </div>

    <div class="grid grid-cols-2 gap-2">
      <div class="space-y-1 min-w-0">
        <label for="m-manual-sugar" class="block truncate text-[11px] font-semibold text-muted">Added sugar g{unitSuffix}</label>
        <input
          id="m-manual-sugar"
          type="number"
          inputmode="decimal"
          min="0"
          step="any"
          bind:value={addedSugarG}
          placeholder="0"
          class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
        />
      </div>
      <div class="space-y-1 min-w-0">
        <label for="m-manual-na" class="block truncate text-[11px] font-semibold text-muted">Sodium mg{unitSuffix}</label>
        <input
          id="m-manual-na"
          type="number"
          inputmode="decimal"
          min="0"
          step="10"
          bind:value={sodiumMg}
          placeholder="0"
          class="w-full min-w-0 h-11 rounded-xl border border-input bg-surface-raised px-2.5 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
        />
      </div>
    </div>

    <!-- Live total banner: exactly what will be stored -->
    <div
      class={`rounded-xl border p-3 text-xs space-y-1 break-words ${
        hasAnyNumbers ? 'border-primary/40 bg-primary/10' : 'border-border bg-surface-raised'
      }`}
      aria-live="polite"
    >
      <p class="text-[10px] font-semibold uppercase tracking-wide text-muted">Will be logged</p>
      {#if hasAnyNumbers}
        <p class="font-semibold text-fg tabular-nums leading-relaxed">{banner}</p>
        {#if !perServingMode && safeServings !== 1}
          <p class="text-muted tabular-nums">
            ≈ {perServing.calories} kcal per serving · {formatServings(safeServings)}
          </p>
        {/if}
        {#if caloriesAutoDerived}
          <p class="text-muted">Calories estimated from protein/carbs/fat.</p>
        {/if}
      {:else}
        <p class="text-muted">
          Enter label numbers {perServingMode ? 'for one serving' : 'for everything you ate'} — leave blank to look it up automatically.
        </p>
      {/if}
    </div>

    <div class="rounded-xl border border-border bg-surface-raised p-3">
      <Switch
        bind:checked={alsoSolidify}
        label="Look up full nutrition automatically"
        description="Runs automatically if calories are blank to fill in missing macros and nutrients."
        class="w-full"
      />
    </div>

    {#if errorMsg}
      <p class="text-xs text-danger break-words">{errorMsg}</p>
    {/if}
  </form>

  {#snippet footer()}
    <div class="w-full">
      <Button
        type="submit"
        form="m-manual-entry-form"
        variant="primary"
        class="w-full h-12 text-sm"
        disabled={saving}
      >
        {#if saving}
          <Loader2 class="h-4 w-4 animate-spin" /> Saving...
        {:else}
          <Check class="h-4 w-4" />
          {hasAnyNumbers ? `Save ${totals.calories} kcal total` : 'Save Food Entry'}
        {/if}
      </Button>
    </div>
  {/snippet}
</Sheet>
