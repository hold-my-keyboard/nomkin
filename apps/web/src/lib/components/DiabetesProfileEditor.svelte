<script module lang="ts">
  import {
    DEFAULT_DIABETES_PROFILE,
    normalizeDiabetesProfile,
    type DiabetesProfile,
    type DiabetesType,
    type GlucoseUnit,
    type InsulinDeliveryMethod,
  } from '@meal-plan/domain'
  import { toDraftNumericString } from '$lib/client/draft-storage'

  export interface DiabetesProfileDraft {
    diabetesType: DiabetesType
    glucoseUnit: GlucoseUnit
    targetLowMgDl: string
    targetHighMgDl: string
    preMealTargetHighMgDl: string
    urgentLowMgDl: string
    veryHighMgDl: string
    perMealCarbTargetG: string
    snackCarbTargetG: string
    maxAddedSugarG: string
    carbChoiceGrams: string
    showNetCarbs: boolean
    deliveryMethod: InsulinDeliveryMethod | ''
    rapidInsulinName: string
    basalInsulinName: string
    careTeamRefNotes: string
    emergencyNotes: string
  }

  export function createDiabetesDraft(
    raw?: Partial<DiabetesProfile> | null,
  ): DiabetesProfileDraft {
    const p = normalizeDiabetesProfile(raw ?? DEFAULT_DIABETES_PROFILE)
    return {
      diabetesType: p.diabetesType,
      glucoseUnit: p.glucoseUnit,
      targetLowMgDl: String(p.targetLowMgDl),
      targetHighMgDl: String(p.targetHighMgDl),
      preMealTargetHighMgDl: String(p.preMealTargetHighMgDl),
      urgentLowMgDl: String(p.urgentLowMgDl),
      veryHighMgDl: String(p.veryHighMgDl),
      perMealCarbTargetG: p.perMealCarbTargetG != null ? String(p.perMealCarbTargetG) : '',
      snackCarbTargetG: p.snackCarbTargetG != null ? String(p.snackCarbTargetG) : '',
      maxAddedSugarG: p.maxAddedSugarG != null ? String(p.maxAddedSugarG) : '',
      carbChoiceGrams: String(p.carbChoiceGrams),
      showNetCarbs: p.showNetCarbs,
      deliveryMethod: p.deliveryMethod ?? '',
      rapidInsulinName: p.rapidInsulinName ?? '',
      basalInsulinName: p.basalInsulinName ?? '',
      careTeamRefNotes: p.careTeamRefNotes ?? '',
      emergencyNotes: p.emergencyNotes ?? '',
    }
  }

  export function rehydrateDiabetesDraft(
    raw?: Partial<Record<keyof DiabetesProfileDraft, unknown>> | null,
  ): DiabetesProfileDraft {
    const base = createDiabetesDraft()
    if (!raw || typeof raw !== 'object') return base
    return {
      diabetesType:
        typeof raw.diabetesType === 'string'
          ? (raw.diabetesType as DiabetesType)
          : base.diabetesType,
      glucoseUnit:
        raw.glucoseUnit === 'mg/dL' || raw.glucoseUnit === 'mmol/L'
          ? raw.glucoseUnit
          : base.glucoseUnit,
      targetLowMgDl: toDraftNumericString(raw.targetLowMgDl) ?? base.targetLowMgDl,
      targetHighMgDl: toDraftNumericString(raw.targetHighMgDl) ?? base.targetHighMgDl,
      preMealTargetHighMgDl:
        toDraftNumericString(raw.preMealTargetHighMgDl) ?? base.preMealTargetHighMgDl,
      urgentLowMgDl: toDraftNumericString(raw.urgentLowMgDl) ?? base.urgentLowMgDl,
      veryHighMgDl: toDraftNumericString(raw.veryHighMgDl) ?? base.veryHighMgDl,
      perMealCarbTargetG: toDraftNumericString(raw.perMealCarbTargetG) ?? base.perMealCarbTargetG,
      snackCarbTargetG: toDraftNumericString(raw.snackCarbTargetG) ?? base.snackCarbTargetG,
      maxAddedSugarG: toDraftNumericString(raw.maxAddedSugarG) ?? base.maxAddedSugarG,
      carbChoiceGrams: toDraftNumericString(raw.carbChoiceGrams) ?? base.carbChoiceGrams,
      showNetCarbs: typeof raw.showNetCarbs === 'boolean' ? raw.showNetCarbs : base.showNetCarbs,
      deliveryMethod:
        typeof raw.deliveryMethod === 'string'
          ? (raw.deliveryMethod as InsulinDeliveryMethod | '')
          : base.deliveryMethod,
      rapidInsulinName:
        typeof raw.rapidInsulinName === 'string' ? raw.rapidInsulinName : base.rapidInsulinName,
      basalInsulinName:
        typeof raw.basalInsulinName === 'string' ? raw.basalInsulinName : base.basalInsulinName,
      careTeamRefNotes:
        typeof raw.careTeamRefNotes === 'string' ? raw.careTeamRefNotes : base.careTeamRefNotes,
      emergencyNotes:
        typeof raw.emergencyNotes === 'string' ? raw.emergencyNotes : base.emergencyNotes,
    }
  }

  function clampInt(raw: string | number | null | undefined, fallback: number, min: number, max: number): number {
    const trimmed = (toDraftNumericString(raw) ?? '').trim()
    if (!trimmed) return fallback
    const n = Math.round(Number(trimmed))
    if (!Number.isFinite(n)) return fallback
    return Math.max(min, Math.min(max, n))
  }

  function parseOptionalNumber(raw: string | number | null | undefined, min: number, max: number): number | null {
    const trimmed = (toDraftNumericString(raw) ?? '').trim()
    if (!trimmed) return null
    const n = Number(trimmed)
    if (!Number.isFinite(n)) return null
    return Math.max(min, Math.min(max, Math.round(n * 10) / 10))
  }

  export function buildDiabetesProfilePayload(draft: DiabetesProfileDraft): DiabetesProfile {
    const base: Partial<DiabetesProfile> = {
      diabetesType: draft.diabetesType,
      glucoseUnit: draft.glucoseUnit,
      targetLowMgDl: clampInt(draft.targetLowMgDl, 70, 55, 120),
      targetHighMgDl: clampInt(draft.targetHighMgDl, 180, 120, 300),
      preMealTargetHighMgDl: clampInt(draft.preMealTargetHighMgDl, 130, 90, 200),
      urgentLowMgDl: clampInt(draft.urgentLowMgDl, 54, 40, 70),
      veryHighMgDl: clampInt(draft.veryHighMgDl, 250, 180, 400),
      perMealCarbTargetG: parseOptionalNumber(draft.perMealCarbTargetG, 5, 200),
      snackCarbTargetG: parseOptionalNumber(draft.snackCarbTargetG, 0, 100),
      maxAddedSugarG: parseOptionalNumber(draft.maxAddedSugarG, 0, 150),
      carbChoiceGrams: parseOptionalNumber(draft.carbChoiceGrams, 5, 30) ?? 15,
      showNetCarbs: draft.showNetCarbs,
      deliveryMethod: draft.deliveryMethod ? draft.deliveryMethod : null,
      rapidInsulinName: draft.rapidInsulinName.trim() ? draft.rapidInsulinName.trim().slice(0, 80) : null,
      basalInsulinName: draft.basalInsulinName.trim() ? draft.basalInsulinName.trim().slice(0, 80) : null,
      careTeamRefNotes: draft.careTeamRefNotes.trim() ? draft.careTeamRefNotes.trim().slice(0, 800) : null,
      emergencyNotes: draft.emergencyNotes.trim() ? draft.emergencyNotes.trim().slice(0, 500) : null,
    }
    return normalizeDiabetesProfile(base)
  }
</script>

<script lang="ts">
  import {
    DIABETES_TYPE_LABELS,
    DIABETES_TYPES,
    formatGlucoseValue,
  } from '@meal-plan/domain'
  import { Badge, Select, Switch, type SelectOption } from '@meal-plan/ui'
  import { ShieldAlert } from '@lucide/svelte'

  interface Props {
    draft: DiabetesProfileDraft
    disabled?: boolean
    compact?: boolean
  }

  let { draft = $bindable(), disabled = false, compact = false }: Props = $props()

  const DIABETES_TYPE_OPTIONS: SelectOption[] = DIABETES_TYPES.map((t) => ({
    value: t,
    label: DIABETES_TYPE_LABELS[t],
  }))

  const GLUCOSE_UNIT_OPTIONS: SelectOption[] = [
    { value: 'mg/dL', label: 'mg/dL (US)' },
    { value: 'mmol/L', label: 'mmol/L (International)' },
  ]

  const DELIVERY_OPTIONS: SelectOption[] = [
    { value: '', label: 'Not specified' },
    { value: 'mdi', label: 'MDI / Pens' },
    { value: 'pump', label: 'Insulin Pump' },
    { value: 'aid_pump', label: 'AID / Closed-Loop' },
    { value: 'other', label: 'Other' },
  ]

  function mmolHint(raw: string): string {
    const n = Number(raw)
    if (!Number.isFinite(n) || n <= 0) return ''
    return `${formatGlucoseValue(n, 'mmol/L')} mmol/L`
  }

  const isActive = $derived(draft.diabetesType !== 'none')
</script>

<div class="space-y-3 text-xs">
  <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
    <div class="flex flex-col gap-1">
      <span class="text-muted font-medium block">Diabetes / Glycemic Profile</span>
      <Select
        ariaLabel="Diabetes type"
        items={DIABETES_TYPE_OPTIONS}
        value={draft.diabetesType}
        {disabled}
        onchange={(v) => (draft.diabetesType = v as DiabetesType)}
      />
    </div>

    {#if isActive}
      <div class="flex flex-col gap-1">
        <span class="text-muted font-medium block">Preferred Glucose Display Unit</span>
        <Select
          ariaLabel="Glucose unit"
          items={GLUCOSE_UNIT_OPTIONS}
          value={draft.glucoseUnit}
          {disabled}
          onchange={(v) => (draft.glucoseUnit = v as GlucoseUnit)}
        />
      </div>
    {/if}
  </div>

  {#if isActive}
    <!-- Clinical Glucose Thresholds (stored in mg/dL; live mmol/L preview if selected) -->
    <div class="rounded-lg border border-border bg-surface p-2.5 space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-1.5">
        <span class="font-semibold text-fg">Blood Glucose Target Ranges (mg/dL)</span>
        {#if draft.glucoseUnit === 'mmol/L'}
          <Badge tone="neutral">Live mmol/L conversion shown</Badge>
        {:else}
          <span class="text-[10px] text-muted">ADA standard defaults: 70–180 mg/dL</span>
        {/if}
      </div>

      <div class={`grid grid-cols-2 ${compact ? 'sm:grid-cols-3' : 'sm:grid-cols-5'} gap-2 items-end`}>
        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted flex items-center justify-between gap-1">
            <span>Target Low{draft.glucoseUnit === 'mmol/L' ? ' (mg/dL)' : ''}</span>
            {#if draft.glucoseUnit === 'mmol/L'}
              <span class="text-[10px] text-primary tabular-nums">{mmolHint(draft.targetLowMgDl)}</span>
            {/if}
          </span>
          <input
            type="number"
            min="55"
            max="120"
            bind:value={draft.targetLowMgDl}
            {disabled}
            placeholder="70"
            class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg tabular-nums disabled:opacity-60"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted flex items-center justify-between gap-1">
            <span>Target High{draft.glucoseUnit === 'mmol/L' ? ' (mg/dL)' : ''}</span>
            {#if draft.glucoseUnit === 'mmol/L'}
              <span class="text-[10px] text-primary tabular-nums">{mmolHint(draft.targetHighMgDl)}</span>
            {/if}
          </span>
          <input
            type="number"
            min="120"
            max="300"
            bind:value={draft.targetHighMgDl}
            {disabled}
            placeholder="180"
            class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg tabular-nums disabled:opacity-60"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted flex items-center justify-between gap-1">
            <span>Pre-Meal High{draft.glucoseUnit === 'mmol/L' ? ' (mg/dL)' : ''}</span>
            {#if draft.glucoseUnit === 'mmol/L'}
              <span class="text-[10px] text-primary tabular-nums">{mmolHint(draft.preMealTargetHighMgDl)}</span>
            {/if}
          </span>
          <input
            type="number"
            min="90"
            max="200"
            bind:value={draft.preMealTargetHighMgDl}
            {disabled}
            placeholder="130"
            class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg tabular-nums disabled:opacity-60"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted flex items-center justify-between gap-1">
            <span>Urgent Low{draft.glucoseUnit === 'mmol/L' ? ' (mg/dL)' : ''}</span>
            {#if draft.glucoseUnit === 'mmol/L'}
              <span class="text-[10px] text-danger tabular-nums">{mmolHint(draft.urgentLowMgDl)}</span>
            {/if}
          </span>
          <input
            type="number"
            min="40"
            max="70"
            bind:value={draft.urgentLowMgDl}
            {disabled}
            placeholder="54"
            class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg tabular-nums disabled:opacity-60"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted flex items-center justify-between gap-1">
            <span>Very High{draft.glucoseUnit === 'mmol/L' ? ' (mg/dL)' : ''}</span>
            {#if draft.glucoseUnit === 'mmol/L'}
              <span class="text-[10px] text-warning tabular-nums">{mmolHint(draft.veryHighMgDl)}</span>
            {/if}
          </span>
          <input
            type="number"
            min="180"
            max="400"
            bind:value={draft.veryHighMgDl}
            {disabled}
            placeholder="250"
            class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg tabular-nums disabled:opacity-60"
          />
        </label>
      </div>
    </div>

    <!-- Carb Counting Budgets & Net Carbs -->
    <div class="rounded-lg border border-border bg-surface p-2.5 space-y-2.5">
      <span class="font-semibold text-fg block">Carb Counting &amp; Meal Budgets</span>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 items-end">
        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted">Per-Meal Carb Budget (g)</span>
          <input
            type="number"
            min="5"
            max="200"
            step="1"
            bind:value={draft.perMealCarbTargetG}
            {disabled}
            placeholder="e.g. 45"
            class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg tabular-nums disabled:opacity-60"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted">Snack Carb Budget (g)</span>
          <input
            type="number"
            min="0"
            max="100"
            step="1"
            bind:value={draft.snackCarbTargetG}
            {disabled}
            placeholder="e.g. 15"
            class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg tabular-nums disabled:opacity-60"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted">Max Added Sugar (g/day)</span>
          <input
            type="number"
            min="0"
            max="150"
            step="1"
            bind:value={draft.maxAddedSugarG}
            {disabled}
            placeholder="e.g. 25"
            class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg tabular-nums disabled:opacity-60"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted">Carb Choice Size (g)</span>
          <input
            type="number"
            min="5"
            max="30"
            step="1"
            bind:value={draft.carbChoiceGrams}
            {disabled}
            placeholder="15"
            class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2 text-fg tabular-nums disabled:opacity-60"
          />
        </label>
      </div>

      <div class="pt-0.5">
        <Switch
          checked={draft.showNetCarbs}
          {disabled}
          label="Show Net Carbs alongside Total Carbs"
          description="Displays Total Carbs minus Dietary Fiber on recipes and planned meals."
          onchange={(checked) => (draft.showNetCarbs = checked)}
        />
      </div>
    </div>

    <!-- Insulin Delivery & Tracking Names -->
    <div class="rounded-lg border border-border bg-surface p-2.5 space-y-2">
      <span class="font-semibold text-fg block">Insulin Delivery &amp; Names (Tracking Only)</span>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
        <div class="flex flex-col gap-1">
          <span class="text-[11px] text-muted block">Delivery Method</span>
          <Select
            ariaLabel="Insulin delivery method"
            items={DELIVERY_OPTIONS}
            value={draft.deliveryMethod}
            {disabled}
            onchange={(v) => (draft.deliveryMethod = v as InsulinDeliveryMethod | '')}
          />
        </div>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted">Rapid-Acting Insulin</span>
          <input
            type="text"
            maxlength="80"
            bind:value={draft.rapidInsulinName}
            {disabled}
            placeholder="e.g. Humalog, NovoLog, Fiasp"
            class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-muted">Basal / Long-Acting Insulin</span>
          <input
            type="text"
            maxlength="80"
            bind:value={draft.basalInsulinName}
            {disabled}
            placeholder="e.g. Lantus, Tresiba, Levemir"
            class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-fg disabled:opacity-60"
          />
        </label>
      </div>
    </div>

    <!-- Care-Team Reference & Emergency Notes -->
    <div class="rounded-lg border border-warning/30 bg-warning/5 p-2.5 space-y-2.5">
      <div class="flex items-start gap-2 text-[11px] text-muted">
        <ShieldAlert class="h-4 w-4 text-warning shrink-0 mt-0.5" />
        <p>
          <strong class="text-fg">Reference from care team — Nomkin tracks only and never calculates insulin doses.</strong>
          Dosing decisions belong exclusively to you and your endocrinology care team.
        </p>
      </div>

      <label class="block space-y-1">
        <span class="text-[11px] font-medium text-fg">
          Care-Team Reference Notes (Reference from care team — Nomkin tracks only and never calculates insulin doses)
        </span>
        <textarea
          rows="2"
          maxlength="800"
          bind:value={draft.careTeamRefNotes}
          {disabled}
          placeholder="Endocrinology targets, pre-bolus timing reminders, sick-day reminders..."
          class="w-full rounded-lg border border-input bg-surface px-2.5 py-1.5 text-xs text-fg disabled:opacity-60 focus:border-primary focus:outline-none"
        ></textarea>
      </label>

      <label class="block space-y-1">
        <span class="text-[11px] font-medium text-fg">Emergency / Glucagon Notes</span>
        <input
          type="text"
          maxlength="500"
          bind:value={draft.emergencyNotes}
          {disabled}
          placeholder="e.g. Baqsimi nasal glucagon in kitchen spice cabinet; Endo clinic: (555) 123-4567"
          class="h-9 w-full rounded-lg border border-input bg-surface px-2.5 text-xs text-fg disabled:opacity-60 focus:border-primary focus:outline-none"
        />
      </label>
    </div>
  {/if}
</div>
