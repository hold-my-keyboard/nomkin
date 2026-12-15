<script lang="ts">
  import {
    CalendarDays,
    Check,
    Clock,
    Globe2,
    Home,
    Loader2,
    PackageCheck,
    Search,
    Share2,
    Sprout,
  } from '@lucide/svelte'
  import { formatCents } from '@meal-plan/domain'
  import { Badge, Button, Dialog, Select, type SelectOption } from '@meal-plan/ui'
  import { api } from '$lib/client/api'
  import { cookbooksApi, type HydratedRecipeDTO } from '$lib/client/cookbooks-api'
  import { appState, todayIso } from '$lib/client/state.svelte'

  interface Props {
    open?: boolean
    initialDate?: string
    initialSlot?: 'breakfast' | 'lunch' | 'dinner' | 'snack'
    preselectedRecipe?: HydratedRecipeDTO | null
    onclose: () => void
    onscheduled: () => void
  }

  let {
    open = $bindable(false),
    initialDate = todayIso(),
    initialSlot = 'dinner',
    preselectedRecipe = null,
    onclose,
    onscheduled,
  }: Props = $props()

  const SLOT_OPTIONS: SelectOption[] = [
    { value: 'breakfast', label: 'Breakfast' },
    { value: 'lunch', label: 'Lunch' },
    { value: 'dinner', label: 'Dinner' },
    { value: 'snack', label: 'Snack' },
  ]

  let planDate = $state(todayIso())
  let mealSlot = $state<'breakfast' | 'lunch' | 'dinner' | 'snack'>('dinner')
  let scope = $state<'all' | 'household' | 'global' | 'shared'>('all')
  let searchQ = $state('')
  let manualTitle = $state('')
  let notes = $state('')
  let selectedRecipe = $state<HydratedRecipeDTO | null>(null)
  let memberPortions = $state<Record<string, number>>({})

  let results = $state<HydratedRecipeDTO[]>([])
  let loading = $state(false)
  let saving = $state(false)
  let hydratedKey = $state<string | null>(null)

  function buildDefaultPortions() {
    const out: Record<string, number> = {}
    for (const m of appState.members) {
      out[m.id] = m.role === 'child' ? 0.6 : m.role === 'owner' ? 1.2 : 1.0
    }
    return out
  }

  async function loadCandidates() {
    loading = true
    try {
      const res = await cookbooksApi.listRecipes({
        scope,
        q: searchQ.trim() || undefined,
        limit: 40,
      })
      results = res.recipes
    } catch {
      results = []
    } finally {
      loading = false
    }
  }

  $effect(() => {
    if (!open) {
      hydratedKey = null
      return
    }
    const key = `${initialDate}:${initialSlot}:${preselectedRecipe?.id ?? ''}`
    if (hydratedKey === key) return
    hydratedKey = key
    planDate = initialDate || todayIso()
    mealSlot = initialSlot || 'dinner'
    selectedRecipe = preselectedRecipe ?? null
    manualTitle = preselectedRecipe?.title ?? ''
    notes = ''
    memberPortions = buildDefaultPortions()
    void loadCandidates()
  })

  function chooseRecipe(rec: HydratedRecipeDTO) {
    selectedRecipe = rec
    manualTitle = rec.title
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault()
    const title = (selectedRecipe?.title || manualTitle).trim()
    if (!title || saving) return
    saving = true
    try {
      await api.createMealPlanEntry({
        planDate,
        mealSlot,
        recipeId: selectedRecipe?.id ?? null,
        title,
        notes: notes.trim() || null,
        memberPortionsJson: memberPortions,
      })
      appState.pushToast(`Scheduled "${title}" on ${planDate}`, 'success')
      onscheduled()
      onclose()
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not schedule meal', 'danger')
    } finally {
      saving = false
    }
  }
</script>

<Dialog
  bind:open
  {onclose}
  size="xl"
  title="Schedule Meal on Weekly Plan"
  description="Pick any Family, Global Official, or Shared cookbook recipe with live pantry & local cost indicators, or enter a custom meal."
>
  <form id="plan-picker-form" onsubmit={handleSubmit} class="space-y-4 text-xs">
    <!-- Date, Slot & Title -->
    <div class="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
      <label class="space-y-1">
        <span class="font-medium text-fg">Date</span>
        <input
          type="date"
          required
          bind:value={planDate}
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg"
        />
      </label>

      <div class="space-y-1">
        <span class="font-medium text-fg block">Meal Slot</span>
        <Select
          ariaLabel="Meal slot"
          items={SLOT_OPTIONS}
          value={mealSlot}
          onchange={(v) => (mealSlot = v as typeof mealSlot)}
        />
      </div>

      <label class="sm:col-span-2 space-y-1">
        <span class="font-medium text-fg">Meal Title *</span>
        <input
          type="text"
          required
          bind:value={manualTitle}
          oninput={() => {
            if (selectedRecipe && manualTitle !== selectedRecipe.title) selectedRecipe = null
          }}
          placeholder="Select a recipe below or type a custom meal..."
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-3 text-fg focus:border-primary focus:outline-none"
        />
      </label>
    </div>

    <!-- Cookbook Scope & Search Bar -->
    <div class="rounded-xl border border-border bg-surface-raised/60 p-3 space-y-3">
      <div class="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
        <div class="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]">
          {#each [
            { id: 'all', label: 'All Cookbooks' },
            { id: 'household', label: 'Family' },
            { id: 'global', label: 'Global Official' },
            { id: 'shared', label: 'Shared' },
          ] as tab (tab.id)}
            <button
              type="button"
              onclick={() => {
                scope = tab.id as typeof scope
                void loadCandidates()
              }}
              class={`rounded-md px-2.5 py-1 cursor-pointer transition ${
                scope === tab.id ? 'bg-primary text-primary-fg font-semibold' : 'text-muted hover:text-fg'
              }`}
            >
              {tab.label}
            </button>
          {/each}
        </div>

        <div class="flex gap-1.5 flex-1 sm:max-w-xs">
          <div class="relative flex-1">
            <Search class="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted" />
            <input
              type="text"
              bind:value={searchQ}
              oninput={() => void loadCandidates()}
              placeholder="Search recipes..."
              class="h-8 w-full rounded-lg border border-input bg-surface pl-8 pr-2.5 text-xs text-fg focus:border-primary focus:outline-none"
            />
          </div>
        </div>
      </div>

      {#if loading}
        <div class="flex items-center justify-center gap-2 py-8 text-muted">
          <Loader2 class="h-4 w-4 animate-spin" /> Loading recipes...
        </div>
      {:else if results.length === 0}
        <p class="py-6 text-center text-muted">
          No cookbook recipes match — type a custom meal title above to schedule it anyway.
        </p>
      {:else}
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-72 overflow-y-auto pr-0.5">
          {#each results as rec (rec.id)}
            {@const picked = selectedRecipe?.id === rec.id}
            {@const totalMin = (rec.prepMinutes ?? 0) + (rec.cookMinutes ?? 0)}
            {@const macros = rec.localMacrosPerServing ?? rec.canonicalMacrosPerServing}
            {@const costCents = rec.estimatedLocalCostPerServingCents}
            {@const pantryAll =
              rec.pantryCoverage.totalNonStapleCount > 0 &&
              rec.pantryCoverage.missingKeys.length === 0}
            <button
              type="button"
              onclick={() => chooseRecipe(rec)}
              class={`flex items-start justify-between gap-2 rounded-xl border p-2.5 text-left transition cursor-pointer ${
                picked
                  ? 'border-primary bg-sidebar-accent/70 ring-1 ring-primary/30'
                  : 'border-border bg-surface hover:border-primary/40 hover:bg-hover'
              }`}
            >
              <div class="min-w-0 space-y-1">
                <div class="flex items-center gap-1.5">
                  {#if rec.scope === 'global'}
                    <Globe2 class="h-3 w-3 shrink-0 text-primary" />
                  {:else if scope === 'shared'}
                    <Share2 class="h-3 w-3 shrink-0 text-muted" />
                  {:else}
                    <Home class="h-3 w-3 shrink-0 text-muted" />
                  {/if}
                  <p class="truncate font-semibold text-fg">{rec.title}</p>
                </div>

                <div class="flex flex-wrap items-center gap-1.5 text-[10px] tabular-nums">
                  {#if appState.isKidProfile}
                    <span class="inline-flex items-center gap-0.5 text-success font-semibold">
                      <Sprout class="h-2.5 w-2.5" /> {macros.proteinG}g P
                    </span>
                  {:else if macros.calories > 0}
                    <span class="font-semibold text-fg">{Math.round(macros.calories)} kcal</span>
                    <span class="text-macro-protein font-semibold">{macros.proteinG}g P</span>
                  {/if}
                  {#if totalMin > 0}
                    <span class="inline-flex items-center gap-0.5 text-muted">
                      <Clock class="h-2.5 w-2.5" /> {totalMin}m
                    </span>
                  {/if}
                  {#if rec.pantryCoverage.totalNonStapleCount > 0}
                    <Badge tone={pantryAll ? 'success' : 'neutral'}>
                      <PackageCheck class="h-2.5 w-2.5" />
                      {pantryAll
                        ? 'Pantry Ready'
                        : `${rec.pantryCoverage.inPantryCount}/${rec.pantryCoverage.totalNonStapleCount}`}
                    </Badge>
                  {/if}
                  {#if typeof costCents === 'number' && costCents > 0}
                    <Badge tone="primary">
                      {rec.costCoverage.isPartial ? '~' : ''}{formatCents(costCents)}/srv{rec.costCoverage.isPartial ? '*' : ''}
                    </Badge>
                  {/if}
                </div>
              </div>

              {#if picked}
                <span class="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-fg">
                  <Check class="h-3 w-3" />
                </span>
              {/if}
            </button>
          {/each}
        </div>
      {/if}
    </div>

    <!-- Per-member portions + Notes -->
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {#if appState.members.length > 0}
        <div class="space-y-1.5">
          <span class="font-medium text-fg block">Member Portion Multipliers</span>
          <div class="flex flex-wrap gap-2">
            {#each appState.members as m (m.id)}
              <label class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2 py-1">
                <span class="text-[11px] font-medium text-fg">{m.displayName.split(' ')[0]}</span>
                <input
                  type="number"
                  step="any"
                  min="0.2"
                  max="5"
                  bind:value={memberPortions[m.id]}
                  class="h-6 w-14 rounded border border-input bg-surface px-1.5 text-center text-xs tabular-nums text-fg"
                />
                <span class="text-[10px] text-muted">×</span>
              </label>
            {/each}
          </div>
        </div>
      {/if}

      <label class="space-y-1">
        <span class="font-medium text-fg">Notes (optional)</span>
        <input
          type="text"
          bind:value={notes}
          placeholder="e.g. Prep marinade morning of, double batch for lunches"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg"
        />
      </label>
    </div>
  </form>

  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={onclose}>Cancel</Button>
    <Button
      type="submit"
      form="plan-picker-form"
      size="sm"
      variant="primary"
      disabled={saving || !(selectedRecipe?.title || manualTitle).trim()}
    >
      {#if saving}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Scheduling...
      {:else}
        <CalendarDays class="h-3.5 w-3.5" /> Add to Plan
      {/if}
    </Button>
  {/snippet}
</Dialog>
