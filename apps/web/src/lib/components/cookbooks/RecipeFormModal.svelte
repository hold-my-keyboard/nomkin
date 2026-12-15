<script lang="ts">
  import {
    AlertTriangle,
    ArrowDown,
    ArrowUp,
    ListPlus,
    Loader2,
    Plus,
    Trash2,
  } from '@lucide/svelte'
  import { parseTypedIngredientLine } from '@meal-plan/domain'
  import { Button, Dialog } from '@meal-plan/ui'
  import type { CookbookDTO, DishFamilyDTO } from '$lib/client/api'
  import {
    cookbooksApi,
    isRevisionConflictError,
    type HydratedRecipeDTO,
    type StructuredIngredientWriteInput,
  } from '$lib/client/cookbooks-api'
  import { appState } from '$lib/client/state.svelte'

  interface Props {
    open?: boolean
    recipe?: HydratedRecipeDTO | null
    cookbooks?: CookbookDTO[]
    families?: DishFamilyDTO[]
    defaultCookbookId?: string | null
    defaultDishFamilyId?: string | null
    onclose: () => void
    onsaved: (recipe: HydratedRecipeDTO) => void
  }

  let {
    open = $bindable(false),
    recipe = null,
    cookbooks = [],
    families = [],
    defaultCookbookId = null,
    defaultDishFamilyId = null,
    onclose,
    onsaved,
  }: Props = $props()

  interface IngredientDraftRow {
    localKey: string
    id?: string | null
    quantity: string
    unit: string
    canonicalName: string
    grams: string
    prepNote: string
    groupName: string
    isOptional: boolean
    isStaple: boolean
  }

  interface TweakDraftRow {
    who: string
    note: string
  }

  const EQUIPMENT_OPTIONS = [
    'air_fryer',
    'instant_pot',
    'one_pan',
    'sheet_pan',
    'grill',
    'slow_cooker',
    'blender',
    'no_cook',
  ]

  let title = $state('')
  let summary = $state('')
  let cookbookId = $state('')
  let dishFamilyId = $state('')
  let servings = $state(4)
  let prepMinutes = $state<number | null>(10)
  let cookMinutes = $state<number | null>(15)
  let effortLevel = $state<'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'>('weeknight_30')
  let kidFriendlyScore = $state<number | null>(4)
  let imageUrl = $state('')
  let sourceName = $state('')
  let sourceUrl = $state('')
  let equipmentTags = $state<string[]>([])
  let tagsText = $state('')
  let caloriesPerServing = $state(0)
  let proteinPerServingG = $state(0)
  let carbsPerServingG = $state(0)
  let fatPerServingG = $state(0)
  let fiberPerServingG = $state(0)
  let ingredientRows = $state<IngredientDraftRow[]>([])
  let pasteIngredientsOpen = $state(false)
  let pasteIngredientsText = $state('')
  let steps = $state<string[]>([''])
  let tweaks = $state<TweakDraftRow[]>([])
  let wikiMarkdown = $state('')
  let revisionSummary = $state('')
  let expectedRevision = $state(1)

  let saving = $state(false)
  let errorMsg = $state<string | null>(null)
  let conflictMsg = $state<string | null>(null)
  let hydratedKey = $state<string | null>(null)

  const isEditing = $derived(Boolean(recipe?.id))
  const householdCookbooks = $derived(cookbooks.filter((c) => c.scope !== 'global'))

  function mkKey() {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  }

  function makeEmptyIngredient(): IngredientDraftRow {
    return {
      localKey: mkKey(),
      id: null,
      quantity: '',
      unit: '',
      canonicalName: '',
      grams: '',
      prepNote: '',
      groupName: '',
      isOptional: false,
      isStaple: false,
    }
  }

  $effect(() => {
    if (!open) {
      hydratedKey = null
      return
    }
    const key = recipe ? `${recipe.id}:${recipe.currentRevision ?? 1}` : `new:${defaultCookbookId ?? ''}:${defaultDishFamilyId ?? ''}`
    if (hydratedKey === key) return
    hydratedKey = key
    errorMsg = null
    conflictMsg = null
    pasteIngredientsOpen = false
    pasteIngredientsText = ''
    revisionSummary = ''

    if (recipe) {
      title = recipe.title
      summary = recipe.summary ?? ''
      cookbookId = recipe.cookbookIds?.[0] ?? defaultCookbookId ?? ''
      dishFamilyId = recipe.dishFamilyId ?? ''
      servings = recipe.servings || 4
      prepMinutes = recipe.prepMinutes ?? null
      cookMinutes = recipe.cookMinutes ?? null
      effortLevel = recipe.effortLevel ?? 'weeknight_30'
      kidFriendlyScore = recipe.kidFriendlyScore ?? null
      imageUrl = recipe.imageUrl ?? ''
      sourceName = recipe.sourceName ?? ''
      sourceUrl = recipe.sourceUrl ?? ''
      equipmentTags = [...(recipe.equipmentTags ?? [])]
      tagsText = (recipe.tags ?? []).join(', ')
      caloriesPerServing = Math.round(recipe.caloriesPerServing ?? 0)
      proteinPerServingG = Number(recipe.proteinPerServingG ?? 0)
      carbsPerServingG = Number(recipe.carbsPerServingG ?? 0)
      fatPerServingG = Number(recipe.fatPerServingG ?? 0)
      fiberPerServingG = Number(recipe.fiberPerServingG ?? 0)
      expectedRevision = recipe.currentRevision ?? 1
      wikiMarkdown = recipe.wikiMarkdown ?? ''
      ingredientRows =
        (recipe.ingredients ?? []).length > 0
          ? recipe.ingredients.map((i) => ({
              localKey: i.id,
              id: i.id,
              quantity: i.quantity !== null ? String(i.quantity) : '',
              unit: i.unit ?? '',
              canonicalName: i.canonicalName,
              grams: i.grams !== null ? String(i.grams) : '',
              prepNote: i.prepNote ?? '',
              groupName: i.groupName ?? '',
              isOptional: Boolean(i.isOptional),
              isStaple: Boolean(i.isStaple),
            }))
          : [makeEmptyIngredient()]
      steps = recipe.stepsJson && recipe.stepsJson.length > 0 ? [...recipe.stepsJson] : ['']
      tweaks = Object.entries(recipe.memberTweaksJson ?? {}).map(([who, note]) => ({ who, note }))
    } else {
      title = ''
      summary = ''
      cookbookId = defaultCookbookId ?? householdCookbooks[0]?.id ?? ''
      dishFamilyId = defaultDishFamilyId ?? ''
      servings = 4
      prepMinutes = 10
      cookMinutes = 15
      effortLevel = 'weeknight_30'
      kidFriendlyScore = 4
      imageUrl = ''
      sourceName = ''
      sourceUrl = ''
      equipmentTags = []
      tagsText = ''
      caloriesPerServing = 0
      proteinPerServingG = 0
      carbsPerServingG = 0
      fatPerServingG = 0
      fiberPerServingG = 0
      expectedRevision = 1
      wikiMarkdown = ''
      ingredientRows = [makeEmptyIngredient(), makeEmptyIngredient()]
      steps = ['']
      tweaks = []
    }
  })

  function toggleEquipment(tag: string) {
    equipmentTags = equipmentTags.includes(tag)
      ? equipmentTags.filter((t) => t !== tag)
      : [...equipmentTags, tag]
  }

  function appendPastedIngredients() {
    const lines = pasteIngredientsText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    if (lines.length === 0) return

    const parsed: IngredientDraftRow[] = lines.map((line) => {
      const p = parseTypedIngredientLine(line)
      return {
        localKey: mkKey(),
        id: null,
        quantity: p.quantity !== null ? String(p.quantity) : '',
        unit: p.unit ?? '',
        canonicalName: p.canonicalName || line,
        grams: p.grams !== null ? String(p.grams) : '',
        prepNote: p.prepNote ?? '',
        groupName: p.groupName ?? '',
        isOptional: p.isOptional,
        isStaple: p.isStaple,
      }
    })

    const nonEmptyExisting = ingredientRows.filter((r) => r.canonicalName.trim())
    ingredientRows = [...nonEmptyExisting, ...parsed]
    pasteIngredientsText = ''
    pasteIngredientsOpen = false
  }

  function moveStep(idx: number, dir: -1 | 1) {
    const next = idx + dir
    if (next < 0 || next >= steps.length) return
    const copy = [...steps]
    const tmp = copy[idx]!
    copy[idx] = copy[next]!
    copy[next] = tmp
    steps = copy
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault()
    if (!title.trim() || saving) return
    saving = true
    errorMsg = null
    conflictMsg = null

    const structuredIngredients: StructuredIngredientWriteInput[] = ingredientRows
      .filter((r) => r.canonicalName.trim().length > 0)
      .map((r, idx) => {
        const q = r.quantity.trim() ? Number(r.quantity) : null
        const g = r.grams.trim() ? Number(r.grams) : null
        const amountText = [r.quantity.trim(), r.unit.trim()].filter(Boolean).join(' ') || '1'
        return {
          ...(r.id ? { id: r.id } : {}),
          sortOrder: idx,
          groupName: r.groupName.trim() || null,
          canonicalName: r.canonicalName.trim(),
          quantity: q !== null && Number.isFinite(q) && q >= 0 ? q : null,
          unit: r.unit.trim() || null,
          amountText,
          grams: g !== null && Number.isFinite(g) && g >= 0 ? g : null,
          prepNote: r.prepNote.trim() || null,
          isOptional: r.isOptional,
          isStaple: r.isStaple,
        }
      })

    const cleanSteps = steps.map((s) => s.trim()).filter(Boolean)
    const cleanTags = tagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
    const memberTweaksJson: Record<string, string> = {}
    for (const tw of tweaks) {
      if (tw.who.trim() && tw.note.trim()) {
        memberTweaksJson[tw.who.trim()] = tw.note.trim()
      }
    }

    const commonPayload = {
      title: title.trim(),
      summary: summary.trim() || null,
      dishFamilyId: dishFamilyId || null,
      servings: Math.max(0.5, Number(servings) || 4),
      prepMinutes: prepMinutes !== null && Number.isFinite(Number(prepMinutes)) ? Number(prepMinutes) : null,
      cookMinutes: cookMinutes !== null && Number.isFinite(Number(cookMinutes)) ? Number(cookMinutes) : null,
      effortLevel,
      equipmentTags,
      kidFriendlyScore: kidFriendlyScore ? Number(kidFriendlyScore) : null,
      imageUrl: imageUrl.trim() || null,
      sourceName: sourceName.trim() || null,
      sourceUrl: sourceUrl.trim() || null,
      ingredients: structuredIngredients,
      stepsJson: cleanSteps,
      tags: cleanTags,
      memberTweaksJson,
      caloriesPerServing: Math.max(0, Number(caloriesPerServing) || 0),
      proteinPerServingG: Math.max(0, Number(proteinPerServingG) || 0),
      carbsPerServingG: Math.max(0, Number(carbsPerServingG) || 0),
      fatPerServingG: Math.max(0, Number(fatPerServingG) || 0),
      fiberPerServingG: Math.max(0, Number(fiberPerServingG) || 0),
      wikiMarkdown,
    }

    try {
      if (isEditing && recipe) {
        const res = await cookbooksApi.updateRecipe(recipe.id, {
          ...commonPayload,
          expectedRevision,
          revisionSummary: revisionSummary.trim() || 'Edited recipe',
        })
        appState.pushToast(`Saved "${res.recipe.title}" (v${res.recipe.currentRevision})`, 'success')
        onsaved(res.recipe)
        onclose()
      } else {
        const res = await cookbooksApi.createRecipe({
          ...commonPayload,
          scope: 'household',
          cookbookId: cookbookId || null,
          revisionSummary: 'Created recipe',
        })
        appState.pushToast(`Created "${res.recipe.title}"`, 'success')
        onsaved(res.recipe)
        onclose()
      }
    } catch (err) {
      if (isRevisionConflictError(err)) {
        conflictMsg = err.message
      } else {
        errorMsg = err instanceof Error ? err.message : 'Could not save recipe'
      }
    } finally {
      saving = false
    }
  }
</script>

<Dialog
  bind:open
  {onclose}
  size="xl"
  title={isEditing ? `Edit Recipe — ${recipe?.title ?? ''}` : 'Create Family Recipe'}
  description={isEditing
    ? `Editing v${expectedRevision} · Existing local store bindings stay linked to preserved ingredients.`
    : 'Author a typed, scalable recipe with structured ingredients, steps, and optional family tweaks.'}
>
  <form id="recipe-form" onsubmit={handleSubmit} class="space-y-5 text-xs">
    {#if conflictMsg}
      <div class="rounded-xl border border-warning/40 bg-warning/10 p-3 flex items-start gap-2">
        <AlertTriangle class="h-4 w-4 text-warning shrink-0 mt-0.5" />
        <div class="space-y-1">
          <p class="font-semibold text-warning">Revision conflict (409)</p>
          <p class="text-fg">{conflictMsg}</p>
        </div>
      </div>
    {/if}

    {#if errorMsg}
      <div class="rounded-xl border border-danger/35 bg-danger/10 px-3 py-2 text-danger">
        {errorMsg}
      </div>
    {/if}

    <!-- Basics -->
    <div class="grid grid-cols-1 sm:grid-cols-6 gap-3">
      <label class="sm:col-span-4 space-y-1">
        <span class="font-medium text-fg">Recipe Title *</span>
        <input
          type="text"
          required
          bind:value={title}
          placeholder="e.g. Ryan's High-Protein Tuna Fish Sandwich"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
        />
      </label>

      <label class="sm:col-span-2 space-y-1">
        <span class="font-medium text-fg">Category / Dish Family</span>
        <select
          bind:value={dishFamilyId}
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
        >
          <option value="">Uncategorized</option>
          {#each families as f (f.id)}
            <option value={f.id}>{'— '.repeat(f.depth)}{f.name}</option>
          {/each}
        </select>
      </label>

      <label class="sm:col-span-4 space-y-1">
        <span class="font-medium text-fg">Summary</span>
        <input
          type="text"
          bind:value={summary}
          placeholder="Quick 1-line description of why your family loves this meal"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-3 text-xs text-fg focus:border-primary focus:outline-none"
        />
      </label>

      {#if !isEditing}
        <label class="sm:col-span-2 space-y-1">
          <span class="font-medium text-fg">Save to Cookbook</span>
          <select
            bind:value={cookbookId}
            class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
          >
            <option value="">Default Family Cookbook</option>
            {#each householdCookbooks as cb (cb.id)}
              <option value={cb.id}>{cb.title}</option>
            {/each}
          </select>
        </label>
      {:else}
        <label class="sm:col-span-2 space-y-1">
          <span class="font-medium text-fg">Effort Level</span>
          <select
            bind:value={effortLevel}
            class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
          >
            <option value="quick_15">≤15 min Quick</option>
            <option value="weeknight_30">≤30 min Weeknight</option>
            <option value="batch_prep">Batch Prep</option>
            <option value="weekend">Weekend Project</option>
          </select>
        </label>
      {/if}
    </div>

    <!-- Timing, Servings & Optional Media -->
    <div class="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
      <label class="space-y-1">
        <span class="text-muted">Servings</span>
        <input type="number" step="any" min="0.5" bind:value={servings} class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
      </label>
      <label class="space-y-1">
        <span class="text-muted">Prep (min)</span>
        <input type="number" min="0" bind:value={prepMinutes} class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
      </label>
      <label class="space-y-1">
        <span class="text-muted">Cook (min)</span>
        <input type="number" min="0" bind:value={cookMinutes} class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
      </label>
      <label class="space-y-1">
        <span class="text-muted">Kid Score (1–5)</span>
        <input type="number" min="1" max="5" bind:value={kidFriendlyScore} class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
      </label>
      <label class="col-span-2 space-y-1">
        <span class="text-muted">Photo URL (optional)</span>
        <input type="url" bind:value={imageUrl} placeholder="https://..." class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg" />
      </label>
    </div>

    <!-- Equipment & Tags -->
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div class="space-y-1.5">
        <span class="font-medium text-fg block">Kitchen Equipment</span>
        <div class="flex flex-wrap gap-1.5">
          {#each EQUIPMENT_OPTIONS as tag (tag)}
            <button
              type="button"
              onclick={() => toggleEquipment(tag)}
              class={`rounded-lg border px-2 py-1 text-[11px] capitalize cursor-pointer transition ${
                equipmentTags.includes(tag)
                  ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg font-semibold'
                  : 'border-border bg-surface-raised text-muted hover:text-fg'
              }`}
            >
              {tag.replace(/_/g, ' ')}
            </button>
          {/each}
        </div>
      </div>

      <label class="space-y-1">
        <span class="font-medium text-fg">Tags (comma-separated)</span>
        <input
          type="text"
          bind:value={tagsText}
          placeholder="high-protein, meal-prep, gluten-free, lunch"
          class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
        />
      </label>
    </div>

    <!-- Structured Typed Ingredients -->
    <div class="space-y-2 rounded-xl border border-border bg-surface-raised/50 p-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="font-semibold text-fg">Structured Ingredients</p>
          <p class="text-[11px] text-muted">Typed quantities scale automatically with the Serving Scaler.</p>
        </div>
        <div class="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onclick={() => (pasteIngredientsOpen = !pasteIngredientsOpen)}
          >
            <ListPlus class="h-3.5 w-3.5" /> Paste List
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onclick={() => (ingredientRows = [...ingredientRows, makeEmptyIngredient()])}
          >
            <Plus class="h-3.5 w-3.5" /> Add Row
          </Button>
        </div>
      </div>

      {#if pasteIngredientsOpen}
        <div class="space-y-2 rounded-lg border border-primary/30 bg-surface p-2.5">
          <textarea
            rows="3"
            bind:value={pasteIngredientsText}
            placeholder="Paste one ingredient per line, e.g.&#10;1 can (5 oz) albacore tuna, drained&#10;1 tbsp light mayonnaise&#10;2 slices whole wheat bread"
            class="w-full rounded-lg border border-input bg-surface-raised p-2 text-xs text-fg focus:border-primary focus:outline-none"
          ></textarea>
          <div class="flex justify-end gap-1.5">
            <Button type="button" size="sm" variant="ghost" onclick={() => (pasteIngredientsOpen = false)}>Cancel</Button>
            <Button type="button" size="sm" variant="primary" onclick={appendPastedIngredients}>
              Parse &amp; Append
            </Button>
          </div>
        </div>
      {/if}

      <div class="space-y-1.5">
        {#each ingredientRows as row, idx (row.localKey)}
          <div class="grid grid-cols-12 items-center gap-1.5">
            <input
              type="text"
              bind:value={row.quantity}
              placeholder="Qty"
              aria-label="Quantity"
              class="col-span-2 sm:col-span-1 h-8 rounded-lg border border-input bg-surface px-2 text-xs text-fg"
            />
            <input
              type="text"
              bind:value={row.unit}
              placeholder="Unit"
              aria-label="Unit"
              class="col-span-3 sm:col-span-2 h-8 rounded-lg border border-input bg-surface px-2 text-xs text-fg"
            />
            <input
              type="text"
              bind:value={row.canonicalName}
              placeholder="Ingredient name (e.g. albacore tuna)"
              aria-label="Ingredient name"
              class="col-span-7 sm:col-span-4 h-8 rounded-lg border border-input bg-surface px-2.5 text-xs text-fg"
            />
            <input
              type="text"
              bind:value={row.prepNote}
              placeholder="Prep note (drained, diced)"
              aria-label="Prep note"
              class="col-span-6 sm:col-span-3 h-8 rounded-lg border border-input bg-surface px-2 text-xs text-fg"
            />
            <input
              type="number"
              min="0"
              bind:value={row.grams}
              placeholder="g"
              aria-label="Grams"
              class="col-span-4 sm:col-span-1 h-8 rounded-lg border border-input bg-surface px-2 text-xs text-fg"
            />
            <button
              type="button"
              onclick={() => (ingredientRows = ingredientRows.filter((_, i) => i !== idx))}
              aria-label="Remove ingredient"
              class="col-span-2 sm:col-span-1 inline-flex h-8 cursor-pointer items-center justify-center rounded-lg text-muted hover:bg-danger/10 hover:text-danger"
            >
              <Trash2 class="h-3.5 w-3.5" />
            </button>
          </div>
        {/each}
      </div>
    </div>

    <!-- Steps -->
    <div class="space-y-2 rounded-xl border border-border bg-surface-raised/50 p-3">
      <div class="flex items-center justify-between gap-2">
        <p class="font-semibold text-fg">Cooking Steps</p>
        <Button type="button" size="sm" variant="secondary" onclick={() => (steps = [...steps, ''])}>
          <Plus class="h-3.5 w-3.5" /> Add Step
        </Button>
      </div>
      <div class="space-y-2">
        {#each steps as _step, idx (idx)}
          <div class="flex items-start gap-2">
            <span class="mt-2 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[10px] font-bold text-primary">
              {idx + 1}
            </span>
            <textarea
              rows="2"
              bind:value={steps[idx]}
              placeholder={`Step ${idx + 1} — include timings like "Bake for 15 minutes" to auto-create Cook Mode timers!`}
              class="flex-1 rounded-lg border border-input bg-surface p-2 text-xs text-fg focus:border-primary focus:outline-none"
            ></textarea>
            <div class="flex flex-col gap-1">
              <button
                type="button"
                onclick={() => moveStep(idx, -1)}
                disabled={idx === 0}
                aria-label="Move step up"
                class="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border bg-surface text-muted hover:text-fg disabled:opacity-30"
              >
                <ArrowUp class="h-3 w-3" />
              </button>
              <button
                type="button"
                onclick={() => moveStep(idx, 1)}
                disabled={idx === steps.length - 1}
                aria-label="Move step down"
                class="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border bg-surface text-muted hover:text-fg disabled:opacity-30"
              >
                <ArrowDown class="h-3 w-3" />
              </button>
              <button
                type="button"
                onclick={() => (steps = steps.filter((_, i) => i !== idx))}
                aria-label="Remove step"
                class="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border border-border bg-surface text-muted hover:text-danger"
              >
                <Trash2 class="h-3 w-3" />
              </button>
            </div>
          </div>
        {/each}
      </div>
    </div>

    <!-- Optional Baseline Macros & Family Tweaks -->
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div class="space-y-2 rounded-xl border border-border bg-surface-raised/50 p-3">
        <p class="font-semibold text-fg">Baseline Nutrition / Serving (optional)</p>
        <p class="text-[11px] text-muted">Automatically refined once you bind local store products.</p>
        <div class="grid grid-cols-5 gap-1.5">
          <label class="space-y-0.5">
            <span class="text-[10px] text-muted">Kcal</span>
            <input type="number" min="0" bind:value={caloriesPerServing} class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-fg" />
          </label>
          <label class="space-y-0.5">
            <span class="text-[10px] text-muted">Prot (g)</span>
            <input type="number" min="0" step="any" bind:value={proteinPerServingG} class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-fg" />
          </label>
          <label class="space-y-0.5">
            <span class="text-[10px] text-muted">Carb (g)</span>
            <input type="number" min="0" step="any" bind:value={carbsPerServingG} class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-fg" />
          </label>
          <label class="space-y-0.5">
            <span class="text-[10px] text-muted">Fat (g)</span>
            <input type="number" min="0" step="any" bind:value={fatPerServingG} class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-fg" />
          </label>
          <label class="space-y-0.5">
            <span class="text-[10px] text-muted">Fib (g)</span>
            <input type="number" min="0" step="any" bind:value={fiberPerServingG} class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-fg" />
          </label>
        </div>
      </div>

      <div class="space-y-2 rounded-xl border border-border bg-surface-raised/50 p-3">
        <div class="flex items-center justify-between gap-2">
          <p class="font-semibold text-fg">Private Family Member Tweaks</p>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onclick={() => (tweaks = [...tweaks, { who: '', note: '' }])}
          >
            <Plus class="h-3 w-3" /> Add Tweak
          </Button>
        </div>
        {#if tweaks.length === 0}
          <p class="text-[11px] text-muted">e.g. Adults: spicy mayo · Kids: served deconstructed with crackers</p>
        {:else}
          <div class="space-y-1.5">
            {#each tweaks as tw, idx (idx)}
              <div class="flex items-center gap-1.5">
                <input
                  type="text"
                  bind:value={tw.who}
                  placeholder="Who"
                  class="h-8 w-24 rounded-lg border border-input bg-surface px-2 text-xs text-fg"
                />
                <input
                  type="text"
                  bind:value={tw.note}
                  placeholder="Plating or spice tweak..."
                  class="h-8 flex-1 rounded-lg border border-input bg-surface px-2 text-xs text-fg"
                />
                <button
                  type="button"
                  onclick={() => (tweaks = tweaks.filter((_, i) => i !== idx))}
                  aria-label="Remove tweak"
                  class="inline-flex h-8 w-7 cursor-pointer items-center justify-center rounded text-muted hover:text-danger"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </div>

    {#if isEditing}
      <label class="block space-y-1">
        <span class="font-medium text-fg">Edit Summary</span>
        <input
          type="text"
          bind:value={revisionSummary}
          placeholder="Describe what you changed for Wiki revision history..."
          class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
        />
      </label>
    {/if}
  </form>

  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={onclose}>Cancel</Button>
    <Button type="submit" form="recipe-form" size="sm" variant="primary" disabled={saving || !title.trim()}>
      {#if saving}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Saving...
      {:else}
        {isEditing ? 'Save Revision' : 'Save to Cookbook'}
      {/if}
    </Button>
  {/snippet}
</Dialog>
