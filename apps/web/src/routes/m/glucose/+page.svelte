<script lang="ts">
  import {
    classifyGlucoseLevel,
    classifyKetones,
    formatGlucose,
    formatGlucoseValue,
    GLUCOSE_CONTEXT_LABELS,
    hasDiabetesManagement,
    INSULIN_KINDS,
    mgdlToMmol,
    mmolToMgdl,
    normalizeDiabetesProfile,
    type DiabetesProfile,
    type GlucoseReadingContext,
    type GlucoseSource,
    type GlucoseUnit,
    type InsulinKind,
  } from '@meal-plan/domain'
  import { Badge, Button, Card } from '@meal-plan/ui'
  import { toDraftNumericString } from '$lib/client/draft-storage'
  import {
    AlertTriangle,
    ChevronDown,
    ChevronUp,
    Clock,
    Droplet,
    ExternalLink,
    Plus,
    RefreshCw,
    ShieldAlert,
    Syringe,
    Trash2,
    X,
  } from '@lucide/svelte'
  import {
    createGlucoseReading,
    deleteGlucoseReading,
    fetchGlucoseDashboard,
    type GlucoseDashboardResponse,
  } from '$lib/client/glucose-api'
  import { appState, todayIso } from '$lib/client/state.svelte'
  import GlucoseTrendChart from '$lib/components/glucose/GlucoseTrendChart.svelte'
  import { useMobileShell } from '../_lib/context.svelte'
  import type { MobileMember } from '../_lib/types'

  type MobileMemberWithDiabetes = MobileMember & {
    medicalNotes?: string[] | null
    diabetesProfileJson?: Partial<DiabetesProfile> | null
  }

  const QUICK_CONTEXTS: GlucoseReadingContext[] = [
    'fasting',
    'pre_meal',
    'post_meal_1h',
    'post_meal_2h',
    'bedtime',
    'hypo_check',
    'other',
  ]

  const INSULIN_LABELS: Record<InsulinKind, string> = {
    bolus: 'Bolus',
    basal: 'Basal',
    correction: 'Correction',
    mixed: 'Mixed',
  }

  function currentTimeHHMM(): string {
    const now = new Date()
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  }

  function defaultContextForNow(): GlucoseReadingContext {
    const h = new Date().getHours()
    if (h >= 5 && h < 9) return 'fasting'
    if (h >= 21 || h < 5) return 'bedtime'
    return 'pre_meal'
  }

  const shell = useMobileShell()

  let selectedMemberId = $state<string | null>(null)
  let memberInitialized = $state(false)
  let days = $state<number>(14)
  let loading = $state(true)
  let loadError = $state<string | null>(null)
  let dashboard = $state<GlucoseDashboardResponse | null>(null)

  // Quick meter logger state
  let readingInput = $state('')
  let inputUnit = $state<GlucoseUnit>('mg/dL')
  let unitSyncedMember = $state<string | null>(null)
  let readingContext = $state<GlucoseReadingContext>(defaultContextForNow())
  let readingSource = $state<GlucoseSource>('meter')
  let includeInsulin = $state(false)
  let insulinUnits = $state('')
  let insulinKind = $state<InsulinKind>('bolus')
  let insulinName = $state('')
  let moreDetailsOpen = $state(false)
  let carbsConsumed = $state('')
  let rescueCarbs = $state('')
  let ketones = $state('')
  let notes = $state('')
  let saving = $state(false)
  let deletingId = $state<string | null>(null)
  let lastSafetyAlert = $state<{ label: string; message: string } | null>(null)

  function isDiabetic(member: MobileMember | null | undefined): boolean {
    if (!member) return false
    return hasDiabetesManagement(member as MobileMemberWithDiabetes)
  }

  // Selects the active member if diabetic, else the first diabetic member, else the active member, else the first member.
  $effect(() => {
    const members = shell.members
    if (members.length === 0) return
    if (memberInitialized && selectedMemberId && members.some((m) => m.id === selectedMemberId)) {
      return
    }
    const active = shell.activeMember
    if (active && isDiabetic(active)) {
      selectedMemberId = active.id
    } else {
      const firstDiabetic = members.find((m) => isDiabetic(m))
      selectedMemberId = firstDiabetic?.id ?? shell.activeMemberId ?? members[0]?.id ?? null
    }
    memberInitialized = true
  })

  const selectedMember = $derived(
    shell.members.find((m) => m.id === selectedMemberId) ?? shell.activeMember ?? null,
  )

  const profile = $derived<DiabetesProfile>(
    normalizeDiabetesProfile(
      dashboard?.profile ?? (selectedMember as MobileMemberWithDiabetes | null)?.diabetesProfileJson,
    ),
  )

  const displayUnit = $derived(profile.glucoseUnit)

  $effect(() => {
    const mid = dashboard?.memberId ?? selectedMemberId
    if (!mid || mid === unitSyncedMember) return
    inputUnit = profile.glucoseUnit
    insulinName =
      insulinKind === 'basal'
        ? (profile.basalInsulinName ?? '')
        : (profile.rapidInsulinName ?? '')
    unitSyncedMember = mid
  })

  let dashboardRequestSeq = 0
  let lastLoadedMemberId = $state<string | null>(null)

  $effect(() => {
    const mid = selectedMemberId
    if (!mid || mid === lastLoadedMemberId) return
    if (lastLoadedMemberId !== null) {
      dashboard = null
      readingInput = ''
      insulinUnits = ''
      carbsConsumed = ''
      rescueCarbs = ''
      ketones = ''
      lastSafetyAlert = null
    }
    lastLoadedMemberId = mid
  })

  async function loadDashboard(silent = false) {
    if (!selectedMemberId) return
    const targetMemberId = selectedMemberId
    const seq = ++dashboardRequestSeq
    if (!silent) loading = true
    loadError = null
    try {
      const next = await fetchGlucoseDashboard({ memberId: targetMemberId, days })
      if (seq !== dashboardRequestSeq) return
      dashboard = next
    } catch (err) {
      if (seq !== dashboardRequestSeq) return
      if (!silent) dashboard = null
      loadError = err instanceof Error ? err.message : 'Unable to load blood sugar data'
    } finally {
      if (!silent && seq === dashboardRequestSeq) loading = false
    }
  }

  $effect(() => {
    if (!selectedMemberId) return
    void days
    void loadDashboard()
  })

  const parsedValue = $derived.by(() => {
    const raw = toDraftNumericString(readingInput)
    if (!raw) return null
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? n : null
  })

  const liveMgDl = $derived.by(() => {
    if (parsedValue === null) return null
    return inputUnit === 'mmol/L' ? mmolToMgdl(parsedValue) : Math.round(parsedValue)
  })

  const liveCls = $derived(liveMgDl !== null ? classifyGlucoseLevel(liveMgDl, profile) : null)
  const isEnteredLow = $derived(liveMgDl !== null && liveMgDl < profile.targetLowMgDl)
  const isEnteredVeryHigh = $derived(liveMgDl !== null && liveMgDl >= profile.veryHighMgDl)
  const liveKetoneAlert = $derived.by(() => {
    const kStr = toDraftNumericString(ketones)
    const k = kStr ? Number(kStr) : NaN
    return Number.isFinite(k) && k >= 0.6 ? classifyKetones(k) : null
  })

  $effect(() => {
    if (isEnteredLow || isEnteredVeryHigh) {
      moreDetailsOpen = true
    }
  })

  function toggleUnit(next: GlucoseUnit) {
    if (next === inputUnit) return
    if (parsedValue !== null) {
      readingInput =
        next === 'mmol/L' ? mgdlToMmol(parsedValue).toFixed(1) : String(mmolToMgdl(parsedValue))
    }
    inputUnit = next
  }

  function handleInsulinKindChange(next: InsulinKind) {
    insulinKind = next
    const rapid = profile.rapidInsulinName ?? ''
    const basal = profile.basalInsulinName ?? ''
    if (!insulinName || insulinName === rapid || insulinName === basal) {
      insulinName = next === 'basal' ? basal : rapid
    }
  }

  async function handleSave(event: SubmitEvent) {
    event.preventDefault()
    if (parsedValue === null || saving) return
    saving = true
    try {
      const unitsStr = toDraftNumericString(insulinUnits)
      const carbsStr = toDraftNumericString(carbsConsumed)
      const rescueStr = toDraftNumericString(rescueCarbs)
      const ketonesStr = toDraftNumericString(ketones)
      const unitsNum = includeInsulin && unitsStr ? Number(unitsStr) : null
      const carbsNum = carbsStr ? Number(carbsStr) : null
      const rescueNum = rescueStr ? Number(rescueStr) : null
      const ketonesNum = ketonesStr ? Number(ketonesStr) : null

      const res = await createGlucoseReading({
        memberId: selectedMemberId ?? undefined,
        value: parsedValue,
        unit: inputUnit,
        context: readingContext,
        source: readingSource,
        recordedAt: new Date().toISOString(),
        readingDate: todayIso(),
        readingTime: currentTimeHHMM(),
        carbsConsumedG: carbsNum !== null && Number.isFinite(carbsNum) ? carbsNum : null,
        rescueCarbsG: rescueNum !== null && Number.isFinite(rescueNum) ? rescueNum : null,
        ketonesMmol: ketonesNum !== null && Number.isFinite(ketonesNum) ? ketonesNum : null,
        notes: notes.trim() || null,
        insulinUnits:
          unitsNum !== null && Number.isFinite(unitsNum) && unitsNum > 0 ? unitsNum : null,
        insulinKind: unitsNum && unitsNum > 0 ? insulinKind : undefined,
        insulinName: unitsNum && unitsNum > 0 ? insulinName.trim() || null : null,
      })

      if (res.classification.safetyAlert) {
        lastSafetyAlert = {
          label: res.classification.label,
          message: res.classification.safetyAlert,
        }
      } else {
        lastSafetyAlert = null
      }

      const formatted = formatGlucose(res.reading.valueMgDl, inputUnit)
      appState.pushToast(
        res.insulinLog
          ? `Logged ${formatted} + ${res.insulinLog.units}u ${res.insulinLog.insulinKind}`
          : `Logged ${formatted} (${res.classification.label})`,
        res.classification.tone === 'danger' ? 'warning' : 'success',
        3400,
      )

      readingInput = ''
      insulinUnits = ''
      carbsConsumed = ''
      rescueCarbs = ''
      ketones = ''
      notes = ''
      includeInsulin = false
      await loadDashboard(true)
    } catch (err) {
      appState.pushToast(
        err instanceof Error ? err.message : 'Could not save reading',
        'danger',
      )
    } finally {
      saving = false
    }
  }

  async function handleDelete(id: string) {
    if (deletingId) return
    deletingId = id
    try {
      await deleteGlucoseReading(id)
      appState.pushToast('Reading deleted', 'info', 2200)
      await loadDashboard(true)
    } catch {
      appState.pushToast('Could not delete reading', 'danger')
    } finally {
      deletingId = null
    }
  }

  const stats = $derived(dashboard?.stats ?? null)
  const recentReadings = $derived(
    [...(dashboard?.readings ?? [])]
      .sort((a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime())
      .slice(0, 15),
  )
</script>

<svelte:head>
  <title>Blood Sugar · Nomkin Mobile</title>
</svelte:head>

<div class="px-3.5 py-3 space-y-3.5">
  <!-- Header & Diabetic Member Switcher -->
  <div class="flex items-center justify-between gap-2">
    <div class="min-w-0">
      <h1 class="text-base font-extrabold text-fg flex items-center gap-1.5 truncate">
        <Droplet class="h-4 w-4 text-primary shrink-0" />
        <span class="truncate">
          {selectedMember ? `${selectedMember.displayName}’s Blood Sugar` : 'Blood Sugar'}
        </span>
      </h1>
      <p class="text-[11px] text-muted">
        Target {formatGlucoseValue(profile.targetLowMgDl, displayUnit)}–{formatGlucoseValue(profile.targetHighMgDl, displayUnit)} {displayUnit}
      </p>
    </div>

    <div class="flex items-center gap-1 shrink-0">
      <button
        type="button"
        onclick={() => void loadDashboard()}
        disabled={loading}
        aria-label="Refresh blood sugar"
        class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface text-muted hover:text-fg cursor-pointer"
      >
        <RefreshCw class={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
      </button>
      <a
        href="/glucose"
        class="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface px-2.5 text-[11px] font-semibold text-fg hover:bg-hover"
      >
        Full Hub <ExternalLink class="h-3 w-3 text-primary" />
      </a>
    </div>
  </div>

  {#if shell.members.length > 1}
    <div class="flex items-center gap-1.5 overflow-x-auto pb-0.5">
      {#each shell.members as member (member.id)}
        {@const active = member.id === selectedMemberId}
        {@const diabetic = isDiabetic(member)}
        <button
          type="button"
          onclick={() => {
            selectedMemberId = member.id
            lastSafetyAlert = null
          }}
          class={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
            active
              ? 'border-primary bg-primary text-primary-fg'
              : 'border-border bg-surface text-fg hover:bg-hover'
          }`}
        >
          {#if diabetic}
            <Droplet class={`h-3 w-3 ${active ? 'text-primary-fg' : 'text-primary'}`} />
          {/if}
          <span>{member.displayName}</span>
        </button>
      {/each}
    </div>
  {/if}

  {#if loadError}
    <div class="rounded-xl border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
      {loadError}
    </div>
  {/if}

  {#if lastSafetyAlert}
    <div class="flex items-start justify-between gap-2 rounded-2xl border-2 border-danger/50 bg-danger/10 px-3.5 py-3 text-xs">
      <div class="flex items-start gap-2 min-w-0">
        <ShieldAlert class="h-4 w-4 shrink-0 text-danger mt-0.5" />
        <div class="space-y-0.5">
          <p class="font-bold text-danger">{lastSafetyAlert.label} — Safety Reminder</p>
          <p class="text-fg leading-snug">{lastSafetyAlert.message}</p>
        </div>
      </div>
      <button
        type="button"
        aria-label="Dismiss"
        onclick={() => (lastSafetyAlert = null)}
        class="text-muted hover:text-fg p-0.5 shrink-0 cursor-pointer"
      >
        <X class="h-4 w-4" />
      </button>
    </div>
  {/if}

  <!-- Thumb-Friendly Quick Meter Reading Card -->
  <Card class="border-primary/30">
    <form onsubmit={handleSave} class="space-y-3">
      <div class="flex items-center justify-between gap-2">
        <label for="mobile-bg-input" class="text-xs font-bold text-fg">Log Meter Reading</label>
        <div class="inline-flex items-center rounded-lg border border-border bg-surface-raised p-0.5 text-[10px]">
          <button
            type="button"
            onclick={() => toggleUnit('mg/dL')}
            class={`rounded-md px-2 py-0.5 font-semibold cursor-pointer ${
              inputUnit === 'mg/dL' ? 'bg-primary text-primary-fg' : 'text-muted'
            }`}
          >
            mg/dL
          </button>
          <button
            type="button"
            onclick={() => toggleUnit('mmol/L')}
            class={`rounded-md px-2 py-0.5 font-semibold cursor-pointer ${
              inputUnit === 'mmol/L' ? 'bg-primary text-primary-fg' : 'text-muted'
            }`}
          >
            mmol/L
          </button>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <div class="relative flex-1">
          <input
            id="mobile-bg-input"
            type="number"
            inputmode="decimal"
            step={inputUnit === 'mmol/L' ? '0.1' : '1'}
            min={inputUnit === 'mmol/L' ? '1.1' : '20'}
            max={inputUnit === 'mmol/L' ? '33.3' : '600'}
            bind:value={readingInput}
            required
            class="h-14 w-full rounded-xl border-2 border-border bg-surface-raised px-4 pr-16 text-3xl font-extrabold text-fg tabular-nums focus:border-primary focus:outline-none"
          />
          <span class="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-muted">
            {inputUnit}
          </span>
        </div>

        {#if liveCls}
          <Badge tone={liveCls.tone} class="px-2.5 py-1.5 text-xs shrink-0">
            {liveCls.label}
          </Badge>
        {/if}
      </div>

      {#if isEnteredLow && liveCls}
        <div class="flex items-start gap-2 rounded-xl border border-danger/45 bg-danger/10 px-3 py-2 text-[11px] leading-snug">
          <AlertTriangle class="h-4 w-4 shrink-0 text-danger mt-0.5" />
          <p class="text-fg">{liveCls.safetyAlert}</p>
        </div>
      {:else if isEnteredVeryHigh && liveCls}
        <div class="flex items-start gap-2 rounded-xl border border-warning/50 bg-warning/10 px-3 py-2 text-[11px] leading-snug">
          <AlertTriangle class="h-4 w-4 shrink-0 text-warning mt-0.5" />
          <p class="text-fg">
            {liveCls.safetyAlert ?? 'High blood sugar — check ketones and hydrate per your care plan.'}
          </p>
        </div>
      {/if}

      <!-- Thumb-Friendly Timing Pills -->
      <div class="flex flex-wrap gap-1.5">
        {#each QUICK_CONTEXTS as ctx (ctx)}
          <button
            type="button"
            onclick={() => (readingContext = ctx)}
            class={`rounded-full border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
              readingContext === ctx
                ? 'border-primary bg-primary text-primary-fg'
                : 'border-border bg-surface-raised text-fg'
            }`}
          >
            {GLUCOSE_CONTEXT_LABELS[ctx]}
          </button>
        {/each}
      </div>

      <!-- Quick Insulin Toggle + Source -->
      <div class="flex items-center justify-between gap-2">
        <button
          type="button"
          onclick={() => (includeInsulin = !includeInsulin)}
          class={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition cursor-pointer ${
            includeInsulin
              ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg'
              : 'border-border bg-surface-raised text-fg'
          }`}
        >
          <Syringe class="h-3.5 w-3.5 text-primary" />
          <span>{includeInsulin ? 'Insulin Included' : '+ Quick Insulin'}</span>
        </button>

        <div class="inline-flex rounded-xl border border-border bg-surface-raised p-0.5 text-[11px]">
          <button
            type="button"
            onclick={() => (readingSource = 'meter')}
            class={`rounded-lg px-2.5 py-1 font-semibold cursor-pointer ${
              readingSource === 'meter' ? 'bg-primary text-primary-fg' : 'text-muted'
            }`}
          >
            Meter
          </button>
          <button
            type="button"
            onclick={() => (readingSource = 'cgm')}
            class={`rounded-lg px-2.5 py-1 font-semibold cursor-pointer ${
              readingSource === 'cgm' ? 'bg-primary text-primary-fg' : 'text-muted'
            }`}
          >
            CGM
          </button>
        </div>
      </div>

      {#if includeInsulin}
        <div class="grid grid-cols-3 gap-2 rounded-xl border border-primary/25 bg-surface-raised/70 p-2.5">
          <div class="space-y-1">
            <label for="m-ins-units" class="block text-[10px] font-semibold text-muted">Units</label>
            <input
              id="m-ins-units"
              type="number"
              inputmode="decimal"
              step="0.1"
              min="0.1"
              max="200"
              bind:value={insulinUnits}
              class="h-10 w-full rounded-lg border border-border bg-surface px-2.5 text-sm font-bold text-fg tabular-nums"
            />
          </div>
          <div class="space-y-1">
            <label for="m-ins-kind" class="block text-[10px] font-semibold text-muted">Kind</label>
            <select
              id="m-ins-kind"
              value={insulinKind}
              onchange={(e) =>
                handleInsulinKindChange((e.currentTarget as HTMLSelectElement).value as InsulinKind)}
              class="h-10 w-full rounded-lg border border-border bg-surface px-1.5 text-xs text-fg"
            >
              {#each INSULIN_KINDS as kind (kind)}
                <option value={kind}>{INSULIN_LABELS[kind]}</option>
              {/each}
            </select>
          </div>
          <div class="space-y-1">
            <label for="m-ins-name" class="block text-[10px] font-semibold text-muted">Name</label>
            <input
              id="m-ins-name"
              type="text"
              placeholder={profile.rapidInsulinName || 'Rapid'}
              bind:value={insulinName}
              class="h-10 w-full rounded-lg border border-border bg-surface px-2 text-xs text-fg"
            />
          </div>
        </div>
      {/if}

      <!-- Collapsible Carbs / Rescue Carbs / Ketones / Notes -->
      <div>
        <button
          type="button"
          onclick={() => (moreDetailsOpen = !moreDetailsOpen)}
          class="flex w-full items-center justify-between text-xs font-semibold text-muted hover:text-fg py-1 cursor-pointer"
        >
          <span>Carbs, Rescue Carbs, Ketones &amp; Notes</span>
          {#if moreDetailsOpen}
            <ChevronUp class="h-4 w-4" />
          {:else}
            <ChevronDown class="h-4 w-4" />
          {/if}
        </button>

        {#if moreDetailsOpen}
          <div class="mt-2 space-y-2 rounded-xl border border-border bg-surface-raised/50 p-2.5">
            <div class="grid grid-cols-3 gap-2">
              <div class="space-y-1">
                <label for="m-carbs" class="block text-[10px] text-muted">Carbs (g)</label>
                <input
                  id="m-carbs"
                  type="number"
                  inputmode="decimal"
                  min="0"
                  bind:value={carbsConsumed}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2 text-xs text-fg tabular-nums"
                />
              </div>
              <div class="space-y-1">
                <label
                  for="m-rescue"
                  class={`block text-[10px] font-semibold ${isEnteredLow ? 'text-danger' : 'text-muted'}`}
                >
                  Rescue (g)
                </label>
                <input
                  id="m-rescue"
                  type="number"
                  inputmode="decimal"
                  min="0"
                  bind:value={rescueCarbs}
                  class={`h-9 w-full rounded-lg border px-2 text-xs text-fg tabular-nums ${
                    isEnteredLow ? 'border-danger bg-danger/5' : 'border-border bg-surface'
                  }`}
                />
              </div>
              <div class="space-y-1">
                <label
                  for="m-ketones"
                  class={`block text-[10px] font-semibold ${isEnteredVeryHigh ? 'text-warning' : 'text-muted'}`}
                >
                  Ketones
                </label>
                <input
                  id="m-ketones"
                  type="number"
                  inputmode="decimal"
                  step="0.1"
                  min="0"
                  bind:value={ketones}
                  class={`h-9 w-full rounded-lg border px-2 text-xs text-fg tabular-nums ${
                    isEnteredVeryHigh ? 'border-warning bg-warning/5' : 'border-border bg-surface'
                  }`}
                />
              </div>
            </div>
            <input
              type="text"
              placeholder="Optional note..."
              bind:value={notes}
              class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-fg"
            />
          </div>
        {/if}
      </div>

      {#if liveKetoneAlert}
        <div
          class={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[11px] ${
            liveKetoneAlert.tone === 'danger'
              ? 'border-danger/45 bg-danger/10 text-fg'
              : 'border-warning/50 bg-warning/10 text-fg'
          }`}
        >
          <AlertTriangle
            class={`h-4 w-4 shrink-0 mt-0.5 ${liveKetoneAlert.tone === 'danger' ? 'text-danger' : 'text-warning'}`}
          />
          <span>{liveKetoneAlert.safetyAlert}</span>
        </div>
      {/if}

      <Button
        type="submit"
        size="lg"
        variant="primary"
        class="w-full"
        disabled={parsedValue === null || saving}
      >
        <Plus class="h-4 w-4" />
        <span>{saving ? 'Saving...' : 'Save Meter Reading'}</span>
      </Button>
    </form>
  </Card>

  <!-- 5-Zone TIR Bar + Quick Stats -->
  <Card>
    <div class="space-y-3">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-bold text-fg">Glycemic Snapshot</span>
        <div class="inline-flex rounded-lg border border-border bg-surface-raised p-0.5 text-[10px]">
          {#each [7, 14, 30] as d (d)}
            <button
              type="button"
              onclick={() => (days = d)}
              class={`rounded-md px-2 py-0.5 font-semibold cursor-pointer tabular-nums ${
                days === d ? 'bg-primary text-primary-fg' : 'text-muted'
              }`}
            >
              {d}d
            </button>
          {/each}
        </div>
      </div>

      <div class="grid grid-cols-3 gap-2 text-center">
        <div class="rounded-xl border border-border bg-surface-raised py-2 px-1.5">
          <p class="text-[10px] text-muted">TIR</p>
          <p class="text-base font-extrabold text-success tabular-nums">
            {stats && stats.count > 0 ? `${stats.tir.inRangePct}%` : '—'}
          </p>
        </div>
        <div class="rounded-xl border border-border bg-surface-raised py-2 px-1.5">
          <p class="text-[10px] text-muted">Average</p>
          <p class="text-base font-extrabold text-fg tabular-nums">
            {stats?.meanMgDl != null ? formatGlucoseValue(stats.meanMgDl, displayUnit) : '—'}
          </p>
        </div>
        <div class="rounded-xl border border-border bg-surface-raised py-2 px-1.5">
          <p class="text-[10px] text-muted">GMI</p>
          <p class="text-base font-extrabold text-primary tabular-nums">
            {stats?.gmiPct != null ? `${stats.gmiPct.toFixed(1)}%` : '—'}
          </p>
        </div>
      </div>

      <!-- 5-Zone Horizontal Stacked Bar -->
      <div class="space-y-1">
        <div class="flex h-3 w-full overflow-hidden rounded-full bg-surface-raised border border-border">
          {#if stats && stats.count > 0}
            {#if stats.tir.urgentLowPct > 0}
              <div style={`width:${stats.tir.urgentLowPct}%;background:#991b1b`}></div>
            {/if}
            {#if stats.tir.lowPct > 0}
              <div style={`width:${stats.tir.lowPct}%;background:#ef4444`}></div>
            {/if}
            {#if stats.tir.inRangePct > 0}
              <div style={`width:${stats.tir.inRangePct}%;background:#16a34a`}></div>
            {/if}
            {#if stats.tir.highPct > 0}
              <div style={`width:${stats.tir.highPct}%;background:#f59e0b`}></div>
            {/if}
            {#if stats.tir.veryHighPct > 0}
              <div style={`width:${stats.tir.veryHighPct}%;background:#ea580c`}></div>
            {/if}
          {/if}
        </div>
        <div class="flex items-center justify-between text-[10px] text-muted tabular-nums">
          <span>Low {stats ? `${stats.tir.belowRangePct}%` : '0%'}</span>
          <span class="font-semibold text-success">
            In Range {stats ? `${stats.tir.inRangePct}%` : '0%'}
          </span>
          <span>High {stats ? `${stats.tir.aboveRangePct}%` : '0%'}</span>
        </div>
      </div>

      <!-- Compact Trend Chart -->
      <GlucoseTrendChart
        compact={true}
        readings={dashboard?.readings ?? []}
        insulinLogs={dashboard?.insulinLogs ?? []}
        {profile}
        {days}
      />
    </div>
  </Card>

  <!-- Recent Readings List -->
  <Card title="Recent Readings" subtitle={`Last ${recentReadings.length} checks`}>
    {#if recentReadings.length === 0}
      <p class="py-4 text-center text-xs text-muted">
        No readings in the last {days} days yet. Log your first meter check above!
      </p>
    {:else}
      <div class="divide-y divide-border/70 -mx-4">
        {#each recentReadings as r (r.id)}
          {@const cls = classifyGlucoseLevel(r.valueMgDl, profile)}
          <div class="flex items-center justify-between gap-2.5 px-4 py-2.5">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="min-w-[66px]">
                <p class="text-sm font-extrabold text-fg tabular-nums leading-none">
                  {formatGlucoseValue(r.valueMgDl, displayUnit)}
                  <span class="text-[9px] font-medium text-muted">{displayUnit}</span>
                </p>
                <span
                  class={`mt-1 inline-block rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
                    cls.tone === 'success'
                      ? 'bg-success/15 text-success'
                      : cls.tone === 'warning'
                        ? 'bg-warning/15 text-warning'
                        : 'bg-danger/15 text-danger'
                  }`}
                >
                  {cls.label}
                </span>
              </div>

              <div class="min-w-0">
                <p class="text-xs font-semibold text-fg truncate">
                  {GLUCOSE_CONTEXT_LABELS[r.context] ?? r.context}
                </p>
                <p class="text-[11px] text-muted tabular-nums flex items-center gap-1">
                  <Clock class="h-3 w-3 shrink-0" /> {r.readingDate} · {r.readingTime}
                </p>
                {#if r.rescueCarbsG != null || r.ketonesMmol != null || r.notes}
                  <p class="text-[10px] text-muted truncate mt-0.5">
                    {#if r.rescueCarbsG != null}Rescue +{r.rescueCarbsG}g · {/if}
                    {#if r.ketonesMmol != null}Ketones {r.ketonesMmol} · {/if}
                    {r.notes ?? ''}
                  </p>
                {/if}
              </div>
            </div>

            <button
              type="button"
              aria-label="Delete reading"
              disabled={deletingId === r.id}
              onclick={() => void handleDelete(r.id)}
              class="rounded-lg p-1.5 text-muted hover:text-danger hover:bg-danger/10 cursor-pointer shrink-0"
            >
              <Trash2 class="h-3.5 w-3.5" />
            </button>
          </div>
        {/each}
      </div>
    {/if}
  </Card>
</div>
