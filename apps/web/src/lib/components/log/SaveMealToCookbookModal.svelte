<script lang="ts">
  import { Badge, Button, Dialog, Select, Switch, type SelectOption } from '@meal-plan/ui'
  import {
    BookMarked,
    CheckCircle2,
    Globe2,
    Loader2,
  } from '@lucide/svelte'
  import {
    fetchDishFamilies,
    fetchHouseholdCookbooks,
    fmtMacro1,
    saveLogToCookbook,
    type CookbookDTO,
    type DishFamilyDTO,
    type FoodLogWithItemsDTO,
  } from '$lib/client/meal-breakdown-api'

  interface Props {
    open?: boolean
    log: FoodLogWithItemsDTO | null
    isPediatric?: boolean
    onclose?: () => void
    onSaved?: (recipe: { id: string; title: string }) => void
    onPromoteRequested?: (recipeId: string) => void
  }

  let {
    open = $bindable(false),
    log,
    isPediatric = false,
    onclose,
    onSaved,
    onPromoteRequested,
  }: Props = $props()

  let title = $state('')
  let cookbookId = $state('')
  let dishFamilyId = $state('')
  let servings = $state<number>(1)
  let prepMinutes = $state<string>('10')
  let alsoPromoteGlobal = $state(false)
  let selectedItemIds = $state<Record<string, boolean>>({})

  let cookbooks = $state<CookbookDTO[]>([])
  let families = $state<DishFamilyDTO[]>([])
  let loadingMeta = $state(false)
  let saving = $state(false)
  let errorMsg = $state<string | null>(null)
  let initKey = ''

  const cookbookOptions = $derived<SelectOption[]>(
    cookbooks.map((c) => ({
      value: c.id,
      label: `${c.title}${c.isDefault ? ' (Default)' : ''}`,
    })),
  )

  const familyOptions = $derived<SelectOption[]>([
    { value: '', label: 'Auto / Uncategorized' },
    ...families.map((f) => ({
      value: f.id,
      label: f.depth > 0 ? `${'  '.repeat(Math.min(2, f.depth))}↳ ${f.name}` : f.name,
    })),
  ])

  async function loadCookbooksAndFamilies() {
    loadingMeta = true
    try {
      const [cbs, df] = await Promise.all([fetchHouseholdCookbooks(), fetchDishFamilies()])
      cookbooks = cbs
      families = df.families
      if (!cookbookId && cbs.length > 0) {
        const def = cbs.find((c) => c.isDefault) ?? cbs[0]!
        cookbookId = def.id
      }
    } catch {
      // Non-fatal; backend still defaults to household cookbook
    } finally {
      loadingMeta = false
    }
  }

  $effect(() => {
    if (!open || !log) {
      initKey = ''
      return
    }
    const key = `${log.id}:${log.items.map((i) => i.id).join(',')}`
    if (initKey === key) return
    initKey = key
    title = log.title
    servings = Math.max(1, Math.round(log.servings || 1))
    prepMinutes = '10'
    alsoPromoteGlobal = false
    errorMsg = null
    const nextSel: Record<string, boolean> = {}
    for (const it of log.items) {
      nextSel[it.id] = true
    }
    selectedItemIds = nextSel
    void loadCookbooksAndFamilies()
  })

  const includedItems = $derived(
    log ? log.items.filter((it) => selectedItemIds[it.id] !== false) : [],
  )

  const safeServings = $derived(
    typeof servings === 'number' && Number.isFinite(servings) && servings > 0 ? servings : 1,
  )

  const previewPerServing = $derived.by(() => {
    if (!log) {
      return { calories: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0, grams: 0 }
    }
    if (log.items.length === 0) {
      return {
        calories: Math.round(log.calories / safeServings),
        proteinG: Math.round((log.proteinG / safeServings) * 10) / 10,
        carbsG: Math.round((log.carbsG / safeServings) * 10) / 10,
        fatG: Math.round((log.fatG / safeServings) * 10) / 10,
        fiberG: Math.round((log.fiberG / safeServings) * 10) / 10,
        grams: log.grams ? Math.round(log.grams / safeServings) : 0,
      }
    }
    const sumCal = includedItems.reduce((s, i) => s + i.calories, 0)
    const sumP = includedItems.reduce((s, i) => s + i.proteinG, 0)
    const sumC = includedItems.reduce((s, i) => s + i.carbsG, 0)
    const sumF = includedItems.reduce((s, i) => s + i.fatG, 0)
    const sumFib = includedItems.reduce((s, i) => s + i.fiberG, 0)
    const sumG = includedItems.reduce((s, i) => s + (i.grams ?? 0), 0)
    return {
      calories: Math.round(sumCal / safeServings),
      proteinG: Math.round((sumP / safeServings) * 10) / 10,
      carbsG: Math.round((sumC / safeServings) * 10) / 10,
      fatG: Math.round((sumF / safeServings) * 10) / 10,
      fiberG: Math.round((sumFib / safeServings) * 10) / 10,
      grams: Math.round(sumG / safeServings),
    }
  })

  function toggleIngredient(id: string) {
    selectedItemIds = { ...selectedItemIds, [id]: !selectedItemIds[id] }
  }

  function handleClose() {
    open = false
    onclose?.()
  }

  async function handleSave(e: SubmitEvent) {
    e.preventDefault()
    if (!log || saving) return
    const trimmed = title.trim()
    if (!trimmed) {
      errorMsg = 'Please enter a recipe title.'
      return
    }
    if (log.items.length > 0 && includedItems.length === 0) {
      errorMsg = 'Select at least one ingredient to save.'
      return
    }

    saving = true
    errorMsg = null
    try {
      const parsedPrep =
        prepMinutes.trim() !== '' && Number.isFinite(Number(prepMinutes)) && Number(prepMinutes) >= 0
          ? Math.round(Number(prepMinutes))
          : null

      const res = await saveLogToCookbook(
        log.id,
        {
          title: trimmed,
          cookbookId: cookbookId || null,
          dishFamilyId: dishFamilyId || null,
          servings: safeServings,
          prepMinutes: parsedPrep,
          includedItemIds: log.items.length > 0 ? includedItems.map((i) => i.id) : undefined,
        },
        log.items,
      )

      const savedId = res.recipe.id
      const savedTitle = res.recipe.title
      const promoteNow = alsoPromoteGlobal

      open = false
      onclose?.()
      onSaved?.({ id: savedId, title: savedTitle })
      if (promoteNow && savedId) {
        onPromoteRequested?.(savedId)
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to save recipe to cookbook'
    } finally {
      saving = false
    }
  }
</script>

<Dialog
  bind:open
  title="Save Meal to Cookbook"
  description="Turn this logged meal into a reusable Family Cookbook recipe with your real local store bindings."
  size="md"
  onclose={() => onclose?.()}
>
  {#if log}
    <form id="save-meal-cookbook-form" onsubmit={handleSave} class="space-y-4 text-xs">
      <!-- Recipe Title -->
      <div class="space-y-1">
        <label for="smcb-title" class="block text-[11px] font-semibold text-fg">Recipe Title</label>
        <input
          id="smcb-title"
          type="text"
          required
          bind:value={title}
          placeholder="e.g. Ryan's Tuna Fish Sandwich #1"
          class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-medium text-fg focus:border-primary focus:outline-none"
        />
      </div>

      <!-- Cookbook + Dish Family Pickers -->
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="space-y-1">
          <span class="block text-[11px] font-semibold text-fg">Target Family Cookbook</span>
          {#if loadingMeta && cookbookOptions.length === 0}
            <div class="flex h-10 items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-3 text-xs text-muted">
              <Loader2 class="h-3.5 w-3.5 animate-spin" /> Loading cookbooks…
            </div>
          {:else if cookbookOptions.length > 0}
            <Select
              ariaLabel="Target family cookbook"
              items={cookbookOptions}
              value={cookbookId}
              onchange={(v) => (cookbookId = v)}
              class="h-10 text-xs"
            />
          {:else}
            <div class="flex h-10 items-center rounded-xl border border-border bg-surface-raised px-3 text-xs text-muted">
              Default Household Cookbook
            </div>
          {/if}
        </div>

        <div class="space-y-1">
          <span class="block text-[11px] font-semibold text-fg">Category / Dish Family</span>
          <Select
            ariaLabel="Dish family"
            items={familyOptions}
            value={dishFamilyId}
            onchange={(v) => (dishFamilyId = v)}
            class="h-10 text-xs"
          />
        </div>
      </div>

      <!-- Servings + Prep mins -->
      <div class="grid grid-cols-2 gap-3">
        <label class="space-y-1">
          <span class="block text-[11px] font-semibold text-fg">Servings</span>
          <input
            type="number"
            min="1"
            max="50"
            step="any"
            bind:value={servings}
            class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm font-semibold text-fg tabular-nums focus:border-primary focus:outline-none"
          />
        </label>
        <label class="space-y-1">
          <span class="block text-[11px] font-semibold text-fg">Prep Time (mins)</span>
          <input
            type="number"
            min="0"
            max="480"
            step="1"
            bind:value={prepMinutes}
            placeholder="10"
            class="h-10 w-full rounded-xl border border-input bg-surface-raised px-3 text-sm text-fg tabular-nums focus:border-primary focus:outline-none"
          />
        </label>
      </div>

      <!-- Ingredient Checkboxes -->
      {#if log.items.length > 0}
        <div class="space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[11px] font-semibold text-fg">
              Ingredients to Include ({includedItems.length}/{log.items.length})
            </span>
            <span class="text-[10px] text-muted">Uncheck sides or one-off extras</span>
          </div>

          <div class="max-h-48 overflow-y-auto rounded-xl border border-border bg-surface-raised divide-y divide-border/70">
            {#each log.items as it (it.id)}
              {@const checked = selectedItemIds[it.id] !== false}
              <label
                class={`flex items-start gap-2.5 px-3 py-2 cursor-pointer transition ${
                  checked ? 'hover:bg-hover/60' : 'opacity-55 hover:opacity-80'
                }`}
              >
                <input
                  type="checkbox"
                  {checked}
                  onchange={() => toggleIngredient(it.id)}
                  class="mt-0.5 h-4 w-4 rounded border-input accent-primary cursor-pointer"
                />
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="font-semibold text-fg truncate">{it.name}</span>
                    {#if it.productId}
                      <Badge tone="success" class="px-1.5 py-0 text-[10px]">
                        <CheckCircle2 class="h-2.5 w-2.5" /> Bound
                      </Badge>
                    {:else}
                      <Badge tone="neutral" class="px-1.5 py-0 text-[10px]">Fallback</Badge>
                    {/if}
                  </div>
                  <p class="text-[11px] text-muted tabular-nums">
                    {it.quantity} {it.unit ?? 'serving'}{#if it.grams} ({Math.round(it.grams)}g){/if}
                    {#if !isPediatric} · {Math.round(it.calories)} kcal{/if}
                    · {fmtMacro1(it.proteinG)}g P
                  </p>
                </div>
              </label>
            {/each}
          </div>
        </div>
      {/if}

      <!-- Computed Macros Preview -->
      <div class="rounded-xl border border-primary/30 bg-sidebar-accent/40 px-3.5 py-2.5 space-y-1 tabular-nums">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-semibold uppercase tracking-wider text-muted">
            Computed Recipe Preview · Per Serving
          </span>
          {#if previewPerServing.grams > 0}
            <span class="text-[11px] text-muted">{previewPerServing.grams}g / serving</span>
          {/if}
        </div>
        <div class="flex flex-wrap items-center gap-3 text-xs">
          {#if !isPediatric}
            <strong class="text-sm text-fg">{previewPerServing.calories} kcal</strong>
          {/if}
          <span class="font-semibold text-macro-protein">{fmtMacro1(previewPerServing.proteinG)}g P</span>
          <span class="text-macro-carbs">{fmtMacro1(previewPerServing.carbsG)}g C</span>
          <span class="text-macro-fat">{fmtMacro1(previewPerServing.fatG)}g F</span>
          <span class="text-macro-fiber">{fmtMacro1(previewPerServing.fiberG)}g Fib</span>
        </div>
      </div>

      <!-- Promote to Global Toggle -->
      <div class="rounded-xl border border-border bg-surface-raised p-3">
        <Switch
          bind:checked={alsoPromoteGlobal}
          label="Also promote to Global Official Cookbook"
          description="Opens the Promote-to-Global Studio after saving so you can publish a brand-free canonical version while keeping your private family bindings."
          class="w-full"
        />
      </div>

      {#if errorMsg}
        <p class="text-xs text-danger break-words">{errorMsg}</p>
      {/if}
    </form>
  {/if}

  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" disabled={saving} onclick={handleClose}>
      Cancel
    </Button>
    <Button
      type="submit"
      form="save-meal-cookbook-form"
      size="sm"
      variant="primary"
      disabled={saving || !log || !title.trim() || (log.items.length > 0 && includedItems.length === 0)}
    >
      {#if saving}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Saving Recipe…
      {:else if alsoPromoteGlobal}
        <Globe2 class="h-3.5 w-3.5" /> Save & Open Global Promote
      {:else}
        <BookMarked class="h-3.5 w-3.5" /> Save to Cookbook
      {/if}
    </Button>
  {/snippet}
</Dialog>
