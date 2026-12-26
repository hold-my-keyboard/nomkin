<script module lang="ts">
  import {
    sanitizeDietaryInstructions,
    type DietaryInstructions,
    type DietaryLimitDirection,
    type DietaryLimitPeriod,
    type DietaryLimitUnit,
  } from '@meal-plan/domain'

  export interface DietaryLimitRow {
    id: string
    nutrient: string
    direction: DietaryLimitDirection
    amount: string
    unit: DietaryLimitUnit
    period: DietaryLimitPeriod
  }

  export interface DietaryInstructionsDraft {
    exclusions: string[]
    limits: DietaryLimitRow[]
    preferences: string[]
  }

  let nextRowId = 1

  export function makeLimitRowId(): string {
    return `dl-${nextRowId++}`
  }

  export function createDietaryInstructionsDraft(
    raw?: DietaryInstructions | null,
  ): DietaryInstructionsDraft {
    const clean = sanitizeDietaryInstructions(raw)
    return {
      exclusions: [...clean.exclusions],
      limits: clean.limits.map((l) => ({
        id: makeLimitRowId(),
        nutrient: l.nutrient,
        direction: l.direction,
        amount: String(l.amount),
        unit: l.unit,
        period: l.period,
      })),
      preferences: [...clean.preferences],
    }
  }

  export function rehydrateDietaryInstructionsDraft(
    raw?: Partial<DietaryInstructionsDraft> | null,
  ): DietaryInstructionsDraft {
    const exclusions = Array.isArray(raw?.exclusions)
      ? raw.exclusions.filter((x): x is string => typeof x === 'string')
      : []
    const preferences = Array.isArray(raw?.preferences)
      ? raw.preferences.filter((x): x is string => typeof x === 'string')
      : []
    const limits: DietaryLimitRow[] = Array.isArray(raw?.limits)
      ? raw.limits
          .filter((row): row is DietaryLimitRow => Boolean(row && typeof row === 'object'))
          .map((row) => ({
            id: makeLimitRowId(),
            nutrient: typeof row.nutrient === 'string' ? row.nutrient : '',
            direction: row.direction,
            amount:
              typeof row.amount === 'number' && Number.isFinite(row.amount)
                ? String(row.amount)
                : typeof row.amount === 'string'
                  ? row.amount
                  : '',
            unit: row.unit,
            period: row.period,
          }))
      : []
    return { exclusions, limits, preferences }
  }

  export function normalizeDietaryDraftForCompare(draft?: Partial<DietaryInstructionsDraft> | null) {
    return {
      exclusions: Array.isArray(draft?.exclusions) ? draft.exclusions : [],
      limits: Array.isArray(draft?.limits)
        ? draft.limits.map((row) => ({
            nutrient: typeof row.nutrient === 'string' ? row.nutrient : '',
            direction: row.direction,
            amount:
              typeof row.amount === 'number' && Number.isFinite(row.amount)
                ? String(row.amount)
                : typeof row.amount === 'string'
                  ? row.amount
                  : '',
            unit: row.unit,
            period: row.period,
          }))
        : [],
      preferences: Array.isArray(draft?.preferences) ? draft.preferences : [],
    }
  }

  export function buildDietaryInstructionsPayload(
    draft: DietaryInstructionsDraft,
  ): DietaryInstructions {
    const limits = draft.limits
      .map((row) => {
        const amount = Number(row.amount)
        const nutrient = row.nutrient.trim()
        if (!nutrient || !Number.isFinite(amount) || amount < 0) return null
        return {
          nutrient,
          direction: row.direction,
          amount: Math.min(20000, Math.round(amount * 10) / 10),
          unit: row.unit,
          period: row.period,
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)

    return sanitizeDietaryInstructions({
      exclusions: draft.exclusions,
      limits,
      preferences: draft.preferences,
    })
  }
</script>

<script lang="ts">
  import {
    DIETARY_LIMIT_DIRECTIONS,
    DIETARY_LIMIT_PERIODS,
    DIETARY_LIMIT_UNITS,
    containsMedicalConditionTerm,
    formatDietaryLimit,
  } from '@meal-plan/domain'
  import { Badge, Button } from '@meal-plan/ui'
  import {
    AlertTriangle,
    Loader2,
    Plus,
    RotateCcw,
    Save,
    ShieldCheck,
    Trash2,
    X,
  } from '@lucide/svelte'

  interface Props {
    draft: DietaryInstructionsDraft
    disabled?: boolean
    readonly?: boolean
    compact?: boolean
    saving?: boolean
    regenerating?: boolean
    onchange?: () => void
    onSave?: () => void | Promise<void>
    onRegenerate?: () => void | Promise<void>
  }

  let {
    draft = $bindable(),
    disabled = false,
    readonly = false,
    compact = false,
    saving = false,
    regenerating = false,
    onchange,
    onSave,
    onRegenerate,
  }: Props = $props()

  const DIRECTION_LABELS: Record<DietaryLimitDirection, string> = {
    max: 'at most',
    min: 'at least',
    target: 'target',
  }

  const PERIOD_LABELS: Record<DietaryLimitPeriod, string> = {
    per_meal: 'per meal',
    per_snack: 'per snack',
    per_day: 'per day',
  }

  const COMMON_NUTRIENTS = [
    'carbohydrates',
    'added_sugar',
    'fiber',
    'sodium',
    'protein',
    'calories',
    'fat',
    'saturated_fat',
  ]

  const nutrientDatalistId = `dietary-nutrients-${Math.random().toString(36).slice(2, 8)}`

  let newExclusion = $state('')
  let newPreference = $state('')
  let exclusionFilteredWarning = $state<string | null>(null)
  let preferenceFilteredWarning = $state<string | null>(null)

  const exclusionInputHasCondition = $derived(
    newExclusion.trim().length > 0 && containsMedicalConditionTerm(newExclusion),
  )

  const preferenceInputHasCondition = $derived(
    newPreference.trim().length > 0 && containsMedicalConditionTerm(newPreference),
  )

  const draftHasBlockedLimitNutrient = $derived(
    draft.limits.some((row) => containsMedicalConditionTerm(row.nutrient)),
  )

  const sanitizedPreview = $derived(buildDietaryInstructionsPayload(draft))

  const hasAnyItems = $derived(
    sanitizedPreview.exclusions.length > 0 ||
      sanitizedPreview.limits.length > 0 ||
      sanitizedPreview.preferences.length > 0,
  )

  function notifyChange() {
    onchange?.()
  }

  function addExclusionItems() {
    if (disabled || readonly) return
    const parts = newExclusion
      .split(',')
      .map((s) => s.replace(/\s+/g, ' ').trim().slice(0, 60))
      .filter(Boolean)
    if (parts.length === 0) return

    const rejected: string[] = []
    const existingKeys = new Set(draft.exclusions.map((e) => e.toLowerCase()))
    const next = [...draft.exclusions]

    for (const item of parts) {
      if (containsMedicalConditionTerm(item)) {
        rejected.push(item)
        continue
      }
      const key = item.toLowerCase()
      if (existingKeys.has(key) || next.length >= 30) continue
      existingKeys.add(key)
      next.push(item)
    }

    if (next.length !== draft.exclusions.length) {
      draft.exclusions = next
      notifyChange()
    }
    exclusionFilteredWarning =
      rejected.length > 0
        ? `Filtered out medical/condition term (${rejected.join(', ')}). Enter specific food exclusions instead (e.g., peanuts, gluten).`
        : null
    newExclusion = ''
  }

  function removeExclusion(index: number) {
    if (disabled || readonly) return
    draft.exclusions = draft.exclusions.filter((_, i) => i !== index)
    notifyChange()
  }

  function addLimitRow() {
    if (disabled || readonly || draft.limits.length >= 20) return
    draft.limits = [
      ...draft.limits,
      {
        id: makeLimitRowId(),
        direction: 'max',
        amount: '45',
        unit: 'g',
        nutrient: 'carbohydrates',
        period: 'per_meal',
      },
    ]
    notifyChange()
  }

  function removeLimitRow(id: string) {
    if (disabled || readonly) return
    draft.limits = draft.limits.filter((r) => r.id !== id)
    notifyChange()
  }

  function addPreferenceItems() {
    if (disabled || readonly) return
    const cleaned = newPreference.replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!cleaned) return

    if (containsMedicalConditionTerm(cleaned)) {
      preferenceFilteredWarning =
        'Medical condition, biomarker, or medication terms are filtered out. Describe the food style instead (e.g., low added sugar, high fiber).'
      return
    }

    const exists = draft.preferences.some((p) => p.toLowerCase() === cleaned.toLowerCase())
    if (!exists && draft.preferences.length < 30) {
      draft.preferences = [...draft.preferences, cleaned]
      notifyChange()
    }
    preferenceFilteredWarning = null
    newPreference = ''
  }

  function removePreference(index: number) {
    if (disabled || readonly) return
    draft.preferences = draft.preferences.filter((_, i) => i !== index)
    notifyChange()
  }

  function handleExclusionKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault()
      addExclusionItems()
    }
  }

  function handlePreferenceKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault()
      addPreferenceItems()
    }
  }
</script>

<div class="space-y-3 text-xs">
  <!-- Privacy-preserving explanatory subtext -->
  <div class="rounded-lg border border-primary/25 bg-sidebar-accent/30 px-3 py-2 flex items-start gap-2">
    <ShieldCheck class="h-4 w-4 text-primary shrink-0 mt-0.5" />
    <p class="text-[11px] text-muted leading-relaxed">
      Auto-generated from your profile without medical condition names — this is what Meal Planner,
      Recipe Search, and Kitchen Chat see.
    </p>
  </div>

  {#if readonly}
    <!-- Read-only display for non-admins -->
    {#if !hasAnyItems}
      <p class="text-muted">
        No specific dietary exclusions, nutrient limits, or culinary preferences are set yet.
      </p>
    {:else}
      <div class="space-y-2.5">
        {#if sanitizedPreview.exclusions.length > 0}
          <div class="space-y-1">
            <p class="text-[11px] font-semibold text-fg">Exclusions (Strict)</p>
            <div class="flex flex-wrap gap-1.5">
              {#each sanitizedPreview.exclusions as item}
                <Badge tone="danger">No {item}</Badge>
              {/each}
            </div>
          </div>
        {/if}

        {#if sanitizedPreview.limits.length > 0}
          <div class="space-y-1">
            <p class="text-[11px] font-semibold text-fg">Nutrient Limits</p>
            <div class="flex flex-wrap gap-1.5">
              {#each sanitizedPreview.limits as limit}
                <Badge tone="primary">{formatDietaryLimit(limit)}</Badge>
              {/each}
            </div>
          </div>
        {/if}

        {#if sanitizedPreview.preferences.length > 0}
          <div class="space-y-1">
            <p class="text-[11px] font-semibold text-fg">Preferences</p>
            <div class="flex flex-wrap gap-1.5">
              {#each sanitizedPreview.preferences as pref}
                <Badge tone="neutral">{pref}</Badge>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    {/if}
  {:else}
    <!-- Editable Exclusions -->
    <div class="rounded-lg border border-border bg-surface p-2.5 space-y-2">
      <div class="flex items-center justify-between gap-2">
        <span class="font-semibold text-fg">Exclusions (Strict)</span>
        <span class="text-[10px] text-muted">Ingredients or allergens to strictly avoid</span>
      </div>

      {#if draft.exclusions.length > 0}
        <div class="flex flex-wrap gap-1.5">
          {#each draft.exclusions as item, idx (item)}
            <span class="inline-flex items-center gap-1 rounded-full border border-danger/35 bg-danger/10 px-2.5 py-0.5 text-[11px] font-medium text-fg">
              <span>{item}</span>
              <button
                type="button"
                disabled={disabled}
                onclick={() => removeExclusion(idx)}
                aria-label={`Remove exclusion ${item}`}
                class="text-muted hover:text-danger transition cursor-pointer disabled:opacity-50"
              >
                <X class="h-3 w-3" />
              </button>
            </span>
          {/each}
        </div>
      {:else}
        <p class="text-[11px] text-muted">No exclusions yet (e.g., peanuts, tree nuts, shellfish).</p>
      {/if}

      <div class="flex gap-2">
        <input
          type="text"
          bind:value={newExclusion}
          onkeydown={handleExclusionKeydown}
          {disabled}
          maxlength="120"
          placeholder="Add exclusion(s), comma-separated (e.g., peanuts, tree nuts)"
          aria-label="Add dietary exclusion"
          class="h-8 flex-1 rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg disabled:opacity-60"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled || !newExclusion.trim()}
          onclick={addExclusionItems}
        >
          <Plus class="h-3.5 w-3.5" /> Add
        </Button>
      </div>

      {#if exclusionInputHasCondition || exclusionFilteredWarning}
        <div class="flex items-start gap-1.5 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">
          <AlertTriangle class="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>
            {exclusionFilteredWarning ??
              'Medical condition, diagnosis, or medication terms are automatically filtered out — enter food exclusions instead (e.g., peanuts, gluten).'}
          </span>
        </div>
      {/if}
    </div>

    <!-- Editable Nutrient Limits -->
    <div class="rounded-lg border border-border bg-surface p-2.5 space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span class="font-semibold text-fg">Nutrient Limits</span>
          <span class="ml-2 text-[10px] text-muted">Structured numeric caps or targets</span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled || draft.limits.length >= 20}
          onclick={addLimitRow}
        >
          <Plus class="h-3.5 w-3.5" /> Add Limit
        </Button>
      </div>

      <datalist id={nutrientDatalistId}>
        {#each COMMON_NUTRIENTS as n}
          <option value={n}></option>
        {/each}
      </datalist>

      {#if draft.limits.length === 0}
        <p class="text-[11px] text-muted">
          No nutrient limits yet (e.g., at most 45 g carbohydrates per meal, at most 25 g added sugar per day).
        </p>
      {:else}
        <div class="space-y-2">
          {#each draft.limits as row (row.id)}
            {@const rowBlocked = containsMedicalConditionTerm(row.nutrient)}
            <div class="space-y-1">
              <div
                class={`grid grid-cols-2 ${compact ? 'sm:grid-cols-12' : 'md:grid-cols-12'} gap-1.5 items-center`}
              >
                <select
                  bind:value={row.direction}
                  onchange={notifyChange}
                  {disabled}
                  aria-label="Limit direction"
                  class="col-span-1 sm:col-span-2 h-8 rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg disabled:opacity-60"
                >
                  {#each DIETARY_LIMIT_DIRECTIONS as dir}
                    <option value={dir}>{DIRECTION_LABELS[dir]}</option>
                  {/each}
                </select>

                <input
                  type="number"
                  min="0"
                  max="20000"
                  step="any"
                  bind:value={row.amount}
                  oninput={notifyChange}
                  {disabled}
                  aria-label="Limit amount"
                  placeholder="45"
                  class="col-span-1 sm:col-span-2 h-8 rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg tabular-nums disabled:opacity-60"
                />

                <select
                  bind:value={row.unit}
                  onchange={notifyChange}
                  {disabled}
                  aria-label="Limit unit"
                  class="col-span-1 sm:col-span-2 h-8 rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg disabled:opacity-60"
                >
                  {#each DIETARY_LIMIT_UNITS as u}
                    <option value={u}>{u}</option>
                  {/each}
                </select>

                <input
                  type="text"
                  list={nutrientDatalistId}
                  maxlength="40"
                  bind:value={row.nutrient}
                  oninput={notifyChange}
                  {disabled}
                  aria-label="Nutrient name"
                  placeholder="carbohydrates"
                  class={`col-span-1 sm:col-span-3 h-8 rounded-lg border px-2 text-xs text-fg disabled:opacity-60 ${
                    rowBlocked
                      ? 'border-warning bg-warning/10'
                      : 'border-input bg-surface-raised'
                  }`}
                />

                <select
                  bind:value={row.period}
                  onchange={notifyChange}
                  {disabled}
                  aria-label="Limit period"
                  class="col-span-1 sm:col-span-2 h-8 rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg disabled:opacity-60"
                >
                  {#each DIETARY_LIMIT_PERIODS as period}
                    <option value={period}>{PERIOD_LABELS[period]}</option>
                  {/each}
                </select>

                <div class="col-span-1 sm:col-span-1 flex justify-end">
                  <button
                    type="button"
                    {disabled}
                    onclick={() => removeLimitRow(row.id)}
                    aria-label={`Remove ${row.nutrient || 'nutrient'} limit`}
                    class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface-raised text-muted hover:text-danger hover:border-danger/40 transition cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 class="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {#if rowBlocked}
                <p class="flex items-center gap-1 text-[11px] text-warning pl-1">
                  <AlertTriangle class="h-3 w-3 shrink-0" />
                  Condition or biomarker terms are filtered out — use a nutrient name such as carbohydrates, added_sugar, fiber, or sodium.
                </p>
              {/if}
            </div>
          {/each}
        </div>
      {/if}

      {#if draftHasBlockedLimitNutrient}
        <div class="flex items-start gap-1.5 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">
          <AlertTriangle class="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>One or more limit rows contain a medical term and will be dropped on save.</span>
        </div>
      {/if}
    </div>

    <!-- Editable Preferences -->
    <div class="rounded-lg border border-border bg-surface p-2.5 space-y-2">
      <div class="flex items-center justify-between gap-2">
        <span class="font-semibold text-fg">Preferences &amp; Culinary Style</span>
        <span class="text-[10px] text-muted">Condition-free meal &amp; plating guidance</span>
      </div>

      {#if draft.preferences.length > 0}
        <div class="flex flex-wrap gap-1.5">
          {#each draft.preferences as pref, idx (pref)}
            <span class="inline-flex items-center gap-1 rounded-full border border-border bg-surface-raised px-2.5 py-0.5 text-[11px] text-fg">
              <span>{pref}</span>
              <button
                type="button"
                disabled={disabled}
                onclick={() => removePreference(idx)}
                aria-label={`Remove preference ${pref}`}
                class="text-muted hover:text-danger transition cursor-pointer disabled:opacity-50"
              >
                <X class="h-3 w-3" />
              </button>
            </span>
          {/each}
        </div>
      {:else}
        <p class="text-[11px] text-muted">
          No culinary preferences yet (e.g., low added sugar, prefer slow-digesting high-fiber carbohydrates).
        </p>
      {/if}

      <div class="flex gap-2">
        <input
          type="text"
          bind:value={newPreference}
          onkeydown={handlePreferenceKeydown}
          {disabled}
          maxlength="80"
          placeholder="Add preference (e.g., low added sugar, keep starches on the side)"
          aria-label="Add dietary preference"
          class="h-8 flex-1 rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg disabled:opacity-60"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled || !newPreference.trim()}
          onclick={addPreferenceItems}
        >
          <Plus class="h-3.5 w-3.5" /> Add
        </Button>
      </div>

      {#if preferenceInputHasCondition || preferenceFilteredWarning}
        <div class="flex items-start gap-1.5 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">
          <AlertTriangle class="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>
            {preferenceFilteredWarning ??
              'Medical condition, diagnosis, or medication terms are automatically filtered out — describe the meal style instead (e.g., low added sugar, high fiber).'}
          </span>
        </div>
      {/if}
    </div>

    <!-- Optional Action Bar (Standalone Save &/or Regenerate) -->
    {#if onRegenerate || onSave}
      <div class="flex flex-wrap items-center justify-end gap-2 pt-1">
        {#if onRegenerate}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disabled || regenerating || saving}
            onclick={onRegenerate}
          >
            {#if regenerating}
              <Loader2 class="h-3.5 w-3.5 animate-spin" /> Regenerating...
            {:else}
              <RotateCcw class="h-3.5 w-3.5" /> Regenerate from Profile
            {/if}
          </Button>
        {/if}

        {#if onSave}
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={disabled || saving || regenerating}
            onclick={onSave}
          >
            {#if saving}
              <Loader2 class="h-3.5 w-3.5 animate-spin" /> Saving...
            {:else}
              <Save class="h-3.5 w-3.5" /> Save Dietary Instructions
            {/if}
          </Button>
        {/if}
      </div>
    {/if}
  {/if}
</div>
