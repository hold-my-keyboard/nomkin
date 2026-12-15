<script lang="ts">
  import { onMount } from 'svelte'
  import { goto } from '$app/navigation'
  import { GROCERY_AISLES, type GroceryAisle } from '@meal-plan/domain'
  import { Badge, Button, Card, Select, Sheet, type SelectOption } from '@meal-plan/ui'
  import {
    CalendarDays,
    CheckCircle2,
    ChevronLeft,
    ChevronRight,
    Loader2,
    Pencil,
    Plus,
    Trash2,
    UtensilsCrossed,
  } from '@lucide/svelte'
  import { api, type MealPlanEntryDTO, type MealPlanNeedsSummaryDTO } from '$lib/client/api'
  import { normalizeServings } from '$lib/client/log-math'
  import { appState, shiftIsoDate, startOfWeekIso, todayIso } from '$lib/client/state.svelte'
  import PlanRecipePickerDialog from '$lib/components/cookbooks/PlanRecipePickerDialog.svelte'
  import MealPlanNeedsPanel from '$lib/components/meals/MealPlanNeedsPanel.svelte'
  import { useMobileShell } from '../_lib/context.svelte'

  const shell = useMobileShell()

  let weekStart = $state(startOfWeekIso(todayIso()))
  const weekEnd = $derived(shiftIsoDate(weekStart, 6))
  let entries = $state<MealPlanEntryDTO[]>([])
  let loadingPlan = $state(true)
  let needsRefreshKey = $state(0)
  let needsSummary = $state<MealPlanNeedsSummaryDTO>({
    totalCount: 0,
    neededCount: 0,
    haveItCount: 0,
    onListCount: 0,
    unsentNeededCount: 0,
    estimatedTotalCents: null,
  })

  // Plan Meal Picker Dialog
  let pickerOpen = $state(false)
  let pickerDate = $state(todayIso())
  let pickerSlot = $state<'breakfast' | 'lunch' | 'dinner' | 'snack'>('dinner')
  let pickerMode = $state<'recipe' | 'adhoc'>('recipe')

  // Edit Planned Meal Sheet
  let editOpen = $state(false)
  let editingEntry = $state<MealPlanEntryDTO | null>(null)
  let editTitle = $state('')
  let editDate = $state('')
  let editSlot = $state<'breakfast' | 'lunch' | 'dinner' | 'snack'>('dinner')
  let editServings = $state('1')
  let editNotes = $state('')
  let savingEdit = $state(false)
  let editNewItemName = $state('')
  let editNewItemQty = $state('1')
  let editNewItemUnit = $state('')
  let editNewItemCategory = $state<GroceryAisle | ''>('')
  let addingEditItem = $state(false)

  const SLOT_ORDER: Record<string, number> = { breakfast: 0, lunch: 1, dinner: 2, snack: 3 }
  const SLOT_OPTIONS: SelectOption[] = [
    { value: 'breakfast', label: 'Breakfast' },
    { value: 'lunch', label: 'Lunch' },
    { value: 'dinner', label: 'Dinner' },
    { value: 'snack', label: 'Snack' },
  ]

  const weekDays = $derived(
    Array.from({ length: 7 }, (_, i) => {
      const iso = shiftIsoDate(weekStart, i)
      const [y, m, d] = iso.split('-').map(Number)
      const dt = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1)
      return {
        iso,
        label: dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
      }
    }),
  )

  onMount(() => {
    if (!appState.user) {
      void appState.refreshSession()
    }
  })

  $effect(() => {
    if (shell.activeMemberId && appState.activeMemberId !== shell.activeMemberId) {
      appState.setActiveMember(shell.activeMemberId)
    }
  })

  async function loadMealPlan() {
    loadingPlan = true
    try {
      entries = await api.getMealPlan(weekStart)
      if (editingEntry) {
        const refreshed = entries.find((e) => e.id === editingEntry!.id)
        if (refreshed) editingEntry = refreshed
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not load meal plan', 'danger')
    } finally {
      loadingPlan = false
    }
  }

  $effect(() => {
    void weekStart
    if (!shell.authLoaded || shell.unauthorized) return
    void loadMealPlan()
  })

  function defaultPickerDateForWeek(): string {
    const today = todayIso()
    return today >= weekStart && today <= weekEnd ? today : weekStart
  }

  function openPicker(opts?: {
    date?: string
    slot?: 'breakfast' | 'lunch' | 'dinner' | 'snack'
    mode?: 'recipe' | 'adhoc'
  }) {
    pickerDate = opts?.date ?? defaultPickerDateForWeek()
    pickerSlot = opts?.slot ?? 'dinner'
    pickerMode = opts?.mode ?? 'recipe'
    pickerOpen = true
  }

  function openEdit(entry: MealPlanEntryDTO) {
    editingEntry = entry
    editTitle = entry.title
    editDate = entry.planDate
    editSlot = entry.mealSlot
    editServings = String(entry.servings ?? entry.recipe?.servings ?? 1)
    editNotes = entry.notes ?? ''
    editNewItemName = ''
    editNewItemQty = '1'
    editNewItemUnit = ''
    editNewItemCategory = ''
    editOpen = true
  }

  async function saveEdit(e: SubmitEvent) {
    e.preventDefault()
    if (!editingEntry || savingEdit || !editTitle.trim()) return
    const parsedServings = Number(editServings)
    const servings =
      Number.isFinite(parsedServings) && parsedServings > 0
        ? Math.round(parsedServings * 100) / 100
        : editingEntry.servings ?? editingEntry.recipe?.servings ?? 1

    savingEdit = true
    try {
      await api.updateMealPlanEntry(editingEntry.id, {
        title: editTitle.trim(),
        planDate: editDate,
        mealSlot: editSlot,
        servings,
        notes: editNotes.trim() || null,
      })
      editOpen = false
      appState.pushToast('Updated meal', 'success')
      await loadMealPlan()
      needsRefreshKey += 1
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not update meal', 'danger')
    } finally {
      savingEdit = false
    }
  }

  async function addCustomItem() {
    if (!editingEntry || !editNewItemName.trim() || addingEditItem) return
    addingEditItem = true
    try {
      const q = Number(editNewItemQty)
      await api.createMealPlanItem({
        weekStartDate: startOfWeekIso(editDate || editingEntry.planDate),
        mealPlanEntryId: editingEntry.id,
        name: editNewItemName.trim(),
        quantity: Number.isFinite(q) && q > 0 ? q : 1,
        unit: editNewItemUnit.trim() || null,
        category: editNewItemCategory || null,
      })
      editNewItemName = ''
      editNewItemQty = '1'
      editNewItemUnit = ''
      editNewItemCategory = ''
      await loadMealPlan()
      needsRefreshKey += 1
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not add item', 'danger')
    } finally {
      addingEditItem = false
    }
  }

  async function removeCustomItem(itemId: string) {
    try {
      await api.deleteMealPlanItem(itemId)
      await loadMealPlan()
      needsRefreshKey += 1
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not remove item', 'danger')
    }
  }

  async function adjustServings(entry: MealPlanEntryDTO, delta: number) {
    const cur = entry.servings ?? entry.recipe?.servings ?? 1
    const next = Math.max(0.5, Math.round((cur + delta) * 2) / 2)
    try {
      await api.updateMealPlanEntry(entry.id, { servings: next })
      entries = entries.map((e) => (e.id === entry.id ? { ...e, servings: next } : e))
      needsRefreshKey += 1
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not update servings', 'danger')
    }
  }

  async function deleteEntry(id: string) {
    try {
      await api.deleteMealPlanEntry(id)
      entries = entries.filter((e) => e.id !== id)
      needsRefreshKey += 1
      appState.pushToast('Removed meal from plan', 'info')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not remove meal', 'danger')
    }
  }

  async function logEntry(entry: MealPlanEntryDTO) {
    const memberId = shell.activeMember?.id ?? appState.activeMemberId
    const portion = normalizeServings((memberId ? entry.memberPortionsJson?.[memberId] : undefined) ?? 1)
    try {
      if (entry.recipeId) {
        await api.createLog({
          memberId,
          logDate: entry.planDate,
          mealSlot: entry.mealSlot,
          recipeId: entry.recipeId,
          title: entry.title,
          captureMethod: 'planned_meal',
          servings: portion,
        })
        appState.pushToast(`Logged "${entry.title}"`, 'success')
      } else {
        await api.createLog({
          memberId,
          logDate: entry.planDate,
          mealSlot: entry.mealSlot,
          title: entry.title,
          rawInputText: portion === 1 ? entry.title : `${portion} servings of ${entry.title}`,
          captureMethod: 'planned_meal',
          servings: portion,
          enqueueSolidify: true,
        })
        appState.pushToast(`Logged "${entry.title}"`, 'success')
      }
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not log meal', 'danger')
    }
  }
</script>

<div class="px-3.5 py-3 space-y-3.5 min-w-0">
  <!-- Week Navigator & Add Actions -->
  <Card padded={false} bodyClass="p-3 space-y-2.5">
    <div class="flex items-center justify-between gap-1.5">
      <button
        type="button"
        onclick={() => (weekStart = shiftIsoDate(weekStart, -7))}
        aria-label="Previous week"
        class="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface-raised text-fg hover:bg-hover cursor-pointer"
      >
        <ChevronLeft class="h-4 w-4" />
      </button>

      <div class="min-w-0 text-center">
        <p class="text-xs font-extrabold text-fg flex items-center justify-center gap-1.5">
          <CalendarDays class="h-3.5 w-3.5 text-primary" />
          Week of {weekStart}
        </p>
        <button
          type="button"
          onclick={() => (weekStart = startOfWeekIso(todayIso()))}
          class="text-[10px] font-semibold text-primary hover:underline cursor-pointer"
        >
          Jump to This Week
        </button>
      </div>

      <button
        type="button"
        onclick={() => (weekStart = shiftIsoDate(weekStart, 7))}
        aria-label="Next week"
        class="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-surface-raised text-fg hover:bg-hover cursor-pointer"
      >
        <ChevronRight class="h-4 w-4" />
      </button>
    </div>

    <div class="grid grid-cols-2 gap-2">
      <Button
        size="sm"
        variant="primary"
        class="h-10 text-xs"
        onclick={() => openPicker({ date: defaultPickerDateForWeek(), mode: 'recipe' })}
      >
        <Plus class="h-3.5 w-3.5" /> Add Meal
      </Button>
      <Button
        size="sm"
        variant="secondary"
        class="h-10 text-xs"
        onclick={() => openPicker({ date: defaultPickerDateForWeek(), mode: 'adhoc' })}
      >
        <UtensilsCrossed class="h-3.5 w-3.5" /> Quick Meal
      </Button>
    </div>
  </Card>

  <!-- Compact Day-by-Day Weekly Plan -->
  {#if loadingPlan}
    <div class="flex items-center justify-center gap-2 py-8 text-xs text-muted">
      <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading week plan...
    </div>
  {:else}
    <div class="space-y-2">
      {#each weekDays as day (day.iso)}
        {@const dayEntries = entries
          .filter((e) => e.planDate === day.iso)
          .sort((a, b) => (SLOT_ORDER[a.mealSlot] ?? 9) - (SLOT_ORDER[b.mealSlot] ?? 9))}
        {@const isToday = day.iso === todayIso()}
        <div
          class={`rounded-2xl border bg-surface p-3 space-y-2 ${
            isToday ? 'border-primary ring-1 ring-primary/20' : 'border-border'
          }`}
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class={`text-xs font-bold ${isToday ? 'text-primary' : 'text-fg'}`}>{day.label}</span>
              {#if isToday}
                <Badge tone="primary">Today</Badge>
              {/if}
            </div>
            <button
              type="button"
              onclick={() => openPicker({ date: day.iso, mode: 'recipe' })}
              aria-label={`Add meal on ${day.iso}`}
              class="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-surface-raised px-2 text-[11px] font-semibold text-fg hover:bg-hover cursor-pointer"
            >
              <Plus class="h-3 w-3" /> Add
            </button>
          </div>

          {#if dayEntries.length === 0}
            <p class="text-[11px] text-muted">No meals planned</p>
          {:else}
            <div class="space-y-2">
              {#each dayEntries as entry (entry.id)}
                {@const effServings = entry.servings ?? entry.recipe?.servings ?? 1}
                <div class="rounded-xl border border-border bg-surface-raised p-2.5 space-y-2">
                  <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0 flex-1 space-y-0.5">
                      <div class="flex flex-wrap items-center gap-1.5">
                        <Badge tone="primary" class="capitalize">{entry.mealSlot}</Badge>
                        {#if entry.recipeId}
                          <a
                            href={`/m/recipes/${entry.recipeId}`}
                            class="text-xs font-bold text-fg hover:text-primary truncate"
                          >
                            {entry.title}
                          </a>
                        {:else}
                          <span class="text-xs font-bold text-fg truncate">{entry.title}</span>
                        {/if}
                      </div>
                    </div>

                    <div class="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onclick={() => openEdit(entry)}
                        aria-label={`Edit ${entry.title}`}
                        class="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:text-primary cursor-pointer"
                      >
                        <Pencil class="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onclick={() => void deleteEntry(entry.id)}
                        aria-label={`Remove ${entry.title}`}
                        class="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:text-danger cursor-pointer"
                      >
                        <Trash2 class="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {#if entry.items && entry.items.length > 0}
                    <div class="flex flex-wrap gap-1">
                      {#each entry.items as item (item.id)}
                        <span class="rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10px] text-fg">
                          {item.quantity}{item.unit ? ` ${item.unit}` : ''} {item.name}
                        </span>
                      {/each}
                    </div>
                  {/if}

                  <div class="flex items-center justify-between gap-2">
                    <div class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2 py-1 text-[11px]">
                      <span class="text-muted">Serv:</span>
                      <button
                        type="button"
                        onclick={() => void adjustServings(entry, -1)}
                        aria-label="Decrease servings"
                        class="px-1 font-bold text-muted hover:text-primary cursor-pointer"
                      >
                        −
                      </button>
                      <span class="font-bold tabular-nums text-fg">{effServings}</span>
                      <button
                        type="button"
                        onclick={() => void adjustServings(entry, 1)}
                        aria-label="Increase servings"
                        class="px-1 font-bold text-muted hover:text-primary cursor-pointer"
                      >
                        +
                      </button>
                    </div>

                    <button
                      type="button"
                      onclick={() => void logEntry(entry)}
                      class="inline-flex h-7 items-center gap-1 rounded-lg border border-primary/30 bg-sidebar-accent/70 px-2.5 text-[11px] font-semibold text-sidebar-accent-fg cursor-pointer"
                    >
                      <CheckCircle2 class="h-3 w-3" /> Log
                    </button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}

  <!-- Integrated Mobile What's Needed Panel -->
  <Card
    title="What’s Needed This Week"
    subtitle={needsSummary.neededCount > 0
      ? `${needsSummary.neededCount} items needed · tap Have it if already in your kitchen`
      : 'Aggregated ingredients & custom items for this week'}
    padded={false}
    bodyClass="p-3"
  >
    <MealPlanNeedsPanel
      {weekStart}
      {weekEnd}
      compact={true}
      refreshKey={needsRefreshKey}
      onNeedsChanged={(next) => (needsSummary = next)}
      onSentToGroceryList={(res) => {
        void goto(`/m/groceries?list=${encodeURIComponent(res.listId)}`)
      }}
    />
  </Card>
</div>

<PlanRecipePickerDialog
  bind:open={pickerOpen}
  initialDate={pickerDate}
  initialSlot={pickerSlot}
  initialMode={pickerMode}
  onclose={() => (pickerOpen = false)}
  onscheduled={() => {
    void loadMealPlan()
    needsRefreshKey += 1
  }}
/>

<Sheet
  bind:open={editOpen}
  title="Edit Planned Meal"
  description="Update servings or manage custom needed items"
  onclose={() => (editOpen = false)}
  bodyClass="space-y-4 text-xs"
>
  {#if editingEntry}
    <form id="mobile-edit-meal-form" onsubmit={saveEdit} class="space-y-3">
      <label class="block space-y-1">
        <span class="font-semibold text-fg">Meal Title</span>
        <input
          type="text"
          required
          bind:value={editTitle}
          class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm text-fg"
        />
      </label>

      <div class="grid grid-cols-3 gap-2">
        <label class="space-y-1">
          <span class="font-semibold text-fg">Date</span>
          <input
            type="date"
            required
            bind:value={editDate}
            class="h-10 w-full rounded-xl border border-input bg-surface-raised px-2 text-xs text-fg"
          />
        </label>
        <div class="space-y-1">
          <span class="font-semibold text-fg block">Slot</span>
          <Select
            ariaLabel="Meal slot"
            items={SLOT_OPTIONS}
            value={editSlot}
            onchange={(v) => (editSlot = v as typeof editSlot)}
          />
        </div>
        <label class="space-y-1">
          <span class="font-semibold text-fg">Servings</span>
          <input
            type="number"
            step="any"
            min="0.25"
            max="200"
            required
            bind:value={editServings}
            class="h-10 w-full rounded-xl border border-input bg-surface-raised px-2 text-center font-semibold tabular-nums text-fg"
          />
        </label>
      </div>

      <label class="block space-y-1">
        <span class="font-semibold text-fg">Notes</span>
        <input
          type="text"
          bind:value={editNotes}
          placeholder="Optional notes..."
          class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-xs text-fg"
        />
      </label>

      <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-2.5">
        <p class="font-semibold text-fg">Needed Items on This Meal</p>
        {#if editingEntry.items && editingEntry.items.length > 0}
          <div class="space-y-1.5">
            {#each editingEntry.items as item (item.id)}
              <div class="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5">
                <span class="truncate font-medium text-fg">
                  {item.quantity}{item.unit ? ` ${item.unit}` : ''} {item.name}
                </span>
                <button
                  type="button"
                  onclick={() => void removeCustomItem(item.id)}
                  aria-label={`Remove ${item.name}`}
                  class="text-muted hover:text-danger cursor-pointer"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
            {/each}
          </div>
        {/if}

        <div class="grid grid-cols-12 gap-1.5">
          <input
            type="text"
            bind:value={editNewItemName}
            placeholder="Item name..."
            class="col-span-12 h-9 rounded-lg border border-input bg-surface px-2.5 text-xs text-fg"
          />
          <input
            type="number"
            step="any"
            min="0.01"
            bind:value={editNewItemQty}
            aria-label="Quantity"
            class="col-span-3 h-9 rounded-lg border border-input bg-surface px-2 text-center text-xs tabular-nums text-fg"
          />
          <input
            type="text"
            bind:value={editNewItemUnit}
            aria-label="Unit"
            placeholder="Unit"
            class="col-span-4 h-9 rounded-lg border border-input bg-surface px-2 text-xs text-fg"
          />
          <select
            bind:value={editNewItemCategory}
            aria-label="Aisle"
            class="col-span-5 h-9 rounded-lg border border-input bg-surface px-1.5 text-[11px] text-fg"
          >
            <option value="">Auto aisle</option>
            {#each GROCERY_AISLES as aisle (aisle)}
              <option value={aisle}>{aisle}</option>
            {/each}
          </select>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          class="w-full"
          disabled={addingEditItem || !editNewItemName.trim()}
          onclick={() => void addCustomItem()}
        >
          <Plus class="h-3.5 w-3.5" /> Add Needed Item
        </Button>
      </div>

      <div class="flex gap-2 pt-1">
        <Button type="button" variant="ghost" class="flex-1" onclick={() => (editOpen = false)}>Cancel</Button>
        <Button type="submit" variant="primary" class="flex-1" disabled={savingEdit}>
          {savingEdit ? 'Saving...' : 'Save Changes'}
        </Button>
      </div>
    </form>
  {/if}
</Sheet>
