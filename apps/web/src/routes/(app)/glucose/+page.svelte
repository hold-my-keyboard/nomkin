<script lang="ts">
  import {
    classifyGlucoseLevel,
    classifyKetones,
    DIABETES_TYPE_LABELS,
    formatGlucose,
    formatGlucoseValue,
    GLUCOSE_CONTEXT_LABELS,
    GLUCOSE_READING_CONTEXTS,
    GLUCOSE_SYMPTOMS,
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
  import {
    Badge,
    Button,
    Card,
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
  } from '@meal-plan/ui'
  import { toDraftNumericString } from '$lib/client/draft-storage'
  import {
    Activity,
    AlertTriangle,
    ChevronDown,
    ChevronUp,
    Clock,
    Download,
    Droplet,
    FileText,
    FlaskConical,
    HeartPulse,
    Info,
    Plus,
    Printer,
    RefreshCw,
    Settings,
    ShieldAlert,
    Syringe,
    Trash2,
    UtensilsCrossed,
    X,
  } from '@lucide/svelte'
  import {
    createA1cLog,
    createGlucoseReading,
    createInsulinLog,
    deleteA1cLog,
    deleteGlucoseReading,
    deleteInsulinLog,
    fetchGlucoseDashboard,
    getGlucoseExportUrl,
    type GlucoseDashboardResponse,
  } from '$lib/client/glucose-api'
  import { appState, todayIso } from '$lib/client/state.svelte'
  import GlucoseAgpChart from '$lib/components/glucose/GlucoseAgpChart.svelte'
  import GlucoseTrendChart from '$lib/components/glucose/GlucoseTrendChart.svelte'

  const TIME_WINDOWS = [
    { days: 1, label: '24h' },
    { days: 7, label: '7d' },
    { days: 14, label: '14d' },
    { days: 30, label: '30d' },
    { days: 90, label: '90d' },
  ] as const

  const SYMPTOM_LABELS: Record<string, string> = {
    shaky: 'Shaky',
    sweaty: 'Sweaty',
    dizzy: 'Dizzy',
    irritable: 'Irritable',
    hungry: 'Hungry',
    confused: 'Confused',
    headache: 'Headache',
    thirsty: 'Thirsty',
    frequent_urination: 'Frequent Urination',
    fatigue: 'Fatigue',
    nausea: 'Nausea',
    blurred_vision: 'Blurred Vision',
  }

  const INSULIN_KIND_LABELS: Record<InsulinKind, string> = {
    bolus: 'Bolus (Meal)',
    basal: 'Basal (Long-Acting)',
    correction: 'Correction',
    mixed: 'Mixed',
  }

  const DELIVERY_METHOD_LABELS: Record<string, string> = {
    mdi: 'Multiple Daily Injections (Pens / Syringes)',
    pump: 'Insulin Pump',
    aid_pump: 'Automated Insulin Delivery (AID / Closed-Loop)',
    other: 'Other',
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

  function buildRecordedIso(dateStr: string, timeStr: string): string {
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr) && /^\d{2}:\d{2}$/.test(timeStr)) {
      const dt = new Date(`${dateStr}T${timeStr}:00`)
      if (!Number.isNaN(dt.getTime())) return dt.toISOString()
    }
    return new Date().toISOString()
  }

  // Core dashboard state
  let selectedMemberId = $state<string | null>(null)
  let memberInitialized = $state(false)
  let days = $state<number>(14)
  let loading = $state(true)
  let loadError = $state<string | null>(null)
  let dashboard = $state<GlucoseDashboardResponse | null>(null)

  // Tabs state
  let chartTab = $state('trend')
  let historyTab = $state('readings')

  // Quick-log meter reading form state
  let readingInput = $state('')
  let inputUnit = $state<GlucoseUnit>('mg/dL')
  let unitSyncedMember = $state<string | null>(null)
  let readingContext = $state<GlucoseReadingContext>(defaultContextForNow())
  let readingSource = $state<GlucoseSource>('meter')
  let readingDate = $state(todayIso())
  let readingTime = $state(currentTimeHHMM())
  let drawerOpen = $state(false)

  // Collapsible details inside Quick-Log
  let quickInsulinUnits = $state('')
  let quickInsulinKind = $state<InsulinKind>('bolus')
  let quickInsulinName = $state('')
  let quickInjectionSite = $state('')
  let quickCarbs = $state('')
  let quickRescueCarbs = $state('')
  let quickKetones = $state('')
  let quickSymptoms = $state<string[]>([])
  let quickNotes = $state('')
  let savingReading = $state(false)
  let lastSafetyAlert = $state<{ level: string; label: string; message: string } | null>(null)

  // Readings log filters
  let rangeFilter = $state<'all' | 'lows' | 'in_range' | 'highs'>('all')
  let contextFilter = $state<'all' | GlucoseReadingContext>('all')
  let deletingId = $state<string | null>(null)

  // Standalone Insulin log form
  let insUnits = $state('')
  let insKind = $state<InsulinKind>('bolus')
  let insName = $state('')
  let insCarbsCovered = $state('')
  let insSite = $state('')
  let insDate = $state(todayIso())
  let insTime = $state(currentTimeHHMM())
  let insNotes = $state('')
  let savingInsulin = $state(false)

  // Lab A1C form
  let a1cValue = $state('')
  let a1cDate = $state(todayIso())
  let a1cLabName = $state('')
  let a1cNotes = $state('')
  let savingA1c = $state(false)
  let a1cInputEl = $state<HTMLInputElement | null>(null)

  // Selects the active member if diabetic, else the first diabetic member, else the active member, else the first member.
  $effect(() => {
    const members = appState.members
    if (members.length === 0) return
    if (memberInitialized && selectedMemberId && members.some((m) => m.id === selectedMemberId)) {
      return
    }
    const active = appState.activeMember
    if (active && hasDiabetesManagement(active)) {
      selectedMemberId = active.id
    } else {
      const firstDiabetic = members.find((m) => hasDiabetesManagement(m))
      selectedMemberId = firstDiabetic?.id ?? appState.activeMemberId ?? members[0]?.id ?? null
    }
    memberInitialized = true
  })

  const selectedMember = $derived(
    appState.members.find((m) => m.id === selectedMemberId) ?? appState.activeMember ?? null,
  )

  const profile = $derived<DiabetesProfile>(
    normalizeDiabetesProfile(dashboard?.profile ?? selectedMember?.diabetesProfileJson),
  )

  // Sync preferred glucose unit & default insulin names when member/profile loads
  $effect(() => {
    const mid = dashboard?.memberId ?? selectedMemberId
    if (!mid || mid === unitSyncedMember) return
    inputUnit = profile.glucoseUnit
    quickInsulinName =
      quickInsulinKind === 'basal'
        ? (profile.basalInsulinName ?? '')
        : (profile.rapidInsulinName ?? '')
    insName =
      insKind === 'basal' ? (profile.basalInsulinName ?? '') : (profile.rapidInsulinName ?? '')
    unitSyncedMember = mid
  })

  let dashboardRequestSeq = 0
  let lastLoadedMemberId = $state<string | null>(null)

  // Reset unsaved inputs and stale dashboard whenever switching household members
  $effect(() => {
    const mid = selectedMemberId
    if (!mid || mid === lastLoadedMemberId) return
    if (lastLoadedMemberId !== null) {
      dashboard = null
      readingInput = ''
      quickInsulinUnits = ''
      quickCarbs = ''
      quickRescueCarbs = ''
      quickKetones = ''
      lastSafetyAlert = null
    }
    lastLoadedMemberId = mid
  })

  async function loadDashboard(silent = false) {
    if (!selectedMemberId && appState.loadingSession) return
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

  // Live numeric interpretation of Quick-Log input
  const parsedReadingNumber = $derived.by(() => {
    const raw = toDraftNumericString(readingInput)
    if (!raw) return null
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? n : null
  })

  const liveMgDl = $derived.by(() => {
    if (parsedReadingNumber === null) return null
    return inputUnit === 'mmol/L' ? mmolToMgdl(parsedReadingNumber) : Math.round(parsedReadingNumber)
  })

  const liveClassification = $derived(
    liveMgDl !== null ? classifyGlucoseLevel(liveMgDl, profile) : null,
  )

  const isEnteredLow = $derived(liveMgDl !== null && liveMgDl < profile.targetLowMgDl)
  const isEnteredVeryHigh = $derived(liveMgDl !== null && liveMgDl >= profile.veryHighMgDl)
  const liveKetoneAlert = $derived.by(() => {
    const kStr = toDraftNumericString(quickKetones)
    const k = kStr ? Number(kStr) : NaN
    return Number.isFinite(k) && k >= 0.6 ? classifyKetones(k) : null
  })

  // Opens the details drawer when the value is below the member's target low or at or above their very high threshold.
  $effect(() => {
    if (isEnteredLow || isEnteredVeryHigh) {
      drawerOpen = true
    }
  })

  function toggleInputUnit(nextUnit: GlucoseUnit) {
    if (nextUnit === inputUnit) return
    if (parsedReadingNumber !== null) {
      if (nextUnit === 'mmol/L') {
        readingInput = mgdlToMmol(parsedReadingNumber).toFixed(1)
      } else {
        readingInput = String(mmolToMgdl(parsedReadingNumber))
      }
    }
    inputUnit = nextUnit
  }

  function handleQuickInsulinKindChange(next: InsulinKind) {
    quickInsulinKind = next
    const prevDefaultRapid = profile.rapidInsulinName ?? ''
    const prevDefaultBasal = profile.basalInsulinName ?? ''
    if (!quickInsulinName || quickInsulinName === prevDefaultRapid || quickInsulinName === prevDefaultBasal) {
      quickInsulinName = next === 'basal' ? prevDefaultBasal : prevDefaultRapid
    }
  }

  function handleStandaloneInsulinKindChange(next: InsulinKind) {
    insKind = next
    const prevDefaultRapid = profile.rapidInsulinName ?? ''
    const prevDefaultBasal = profile.basalInsulinName ?? ''
    if (!insName || insName === prevDefaultRapid || insName === prevDefaultBasal) {
      insName = next === 'basal' ? prevDefaultBasal : prevDefaultRapid
    }
  }

  function toggleSymptom(symptom: string) {
    if (quickSymptoms.includes(symptom)) {
      quickSymptoms = quickSymptoms.filter((s) => s !== symptom)
    } else {
      quickSymptoms = [...quickSymptoms, symptom]
    }
  }

  function resetToNow() {
    readingDate = todayIso()
    readingTime = currentTimeHHMM()
  }

  async function handleSaveReading(event: SubmitEvent) {
    event.preventDefault()
    if (parsedReadingNumber === null || savingReading) return
    savingReading = true
    try {
      const unitsStr = toDraftNumericString(quickInsulinUnits)
      const carbsStr = toDraftNumericString(quickCarbs)
      const rescueStr = toDraftNumericString(quickRescueCarbs)
      const ketonesStr = toDraftNumericString(quickKetones)
      const unitsNum = unitsStr ? Number(unitsStr) : null
      const carbsNum = carbsStr ? Number(carbsStr) : null
      const rescueNum = rescueStr ? Number(rescueStr) : null
      const ketonesNum = ketonesStr ? Number(ketonesStr) : null

      const res = await createGlucoseReading({
        memberId: selectedMemberId ?? undefined,
        value: parsedReadingNumber,
        unit: inputUnit,
        context: readingContext,
        source: readingSource,
        recordedAt: buildRecordedIso(readingDate, readingTime),
        readingDate,
        readingTime,
        carbsConsumedG: carbsNum !== null && Number.isFinite(carbsNum) ? carbsNum : null,
        rescueCarbsG: rescueNum !== null && Number.isFinite(rescueNum) ? rescueNum : null,
        ketonesMmol: ketonesNum !== null && Number.isFinite(ketonesNum) ? ketonesNum : null,
        symptoms: quickSymptoms.length > 0 ? quickSymptoms : undefined,
        notes: quickNotes.trim() || null,
        insulinUnits:
          unitsNum !== null && Number.isFinite(unitsNum) && unitsNum > 0 ? unitsNum : null,
        insulinKind: unitsNum && unitsNum > 0 ? quickInsulinKind : undefined,
        insulinName: unitsNum && unitsNum > 0 ? quickInsulinName.trim() || null : null,
        injectionSite: unitsNum && unitsNum > 0 ? quickInjectionSite.trim() || null : null,
      })

      if (res.classification.safetyAlert) {
        lastSafetyAlert = {
          level: res.classification.level,
          label: res.classification.label,
          message: res.classification.safetyAlert,
        }
      } else {
        lastSafetyAlert = null
      }

      const summary = formatGlucose(res.reading.valueMgDl, inputUnit)
      appState.pushToast(
        res.insulinLog
          ? `Logged ${summary} + ${res.insulinLog.units}u ${res.insulinLog.insulinKind}`
          : `Logged ${summary} (${res.classification.label})`,
        res.classification.tone === 'danger' ? 'warning' : 'success',
        3600,
      )

      // Reset form cleanly for next entry
      readingInput = ''
      quickInsulinUnits = ''
      quickInjectionSite = ''
      quickCarbs = ''
      quickRescueCarbs = ''
      quickKetones = ''
      quickSymptoms = []
      quickNotes = ''
      resetToNow()
      await loadDashboard(true)
    } catch (err) {
      appState.pushToast(
        err instanceof Error ? err.message : 'Could not save blood sugar reading',
        'danger',
      )
    } finally {
      savingReading = false
    }
  }

  async function handleDeleteReading(id: string) {
    if (deletingId) return
    deletingId = id
    try {
      await deleteGlucoseReading(id)
      appState.pushToast('Reading deleted', 'info', 2500)
      await loadDashboard(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not delete reading', 'danger')
    } finally {
      deletingId = null
    }
  }

  async function handleSaveInsulin(event: SubmitEvent) {
    event.preventDefault()
    const unitsNum = Number(insUnits)
    if (!Number.isFinite(unitsNum) || unitsNum <= 0 || savingInsulin) return
    savingInsulin = true
    try {
      const carbsStr = toDraftNumericString(insCarbsCovered)
      const carbsNum = carbsStr ? Number(carbsStr) : null
      await createInsulinLog({
        memberId: selectedMemberId ?? undefined,
        units: unitsNum,
        insulinKind: insKind,
        insulinName: insName.trim() || null,
        carbsCoveredG: carbsNum !== null && Number.isFinite(carbsNum) ? carbsNum : null,
        injectionSite: insSite.trim() || null,
        administeredAt: buildRecordedIso(insDate, insTime),
        logDate: insDate,
        logTime: insTime,
        notes: insNotes.trim() || null,
      })
      appState.pushToast(`Logged ${unitsNum}u ${insKind} insulin`, 'success', 3000)
      insUnits = ''
      insCarbsCovered = ''
      insSite = ''
      insNotes = ''
      insDate = todayIso()
      insTime = currentTimeHHMM()
      await loadDashboard(true)
    } catch (err) {
      appState.pushToast(
        err instanceof Error ? err.message : 'Could not save insulin dose',
        'danger',
      )
    } finally {
      savingInsulin = false
    }
  }

  async function handleDeleteInsulin(id: string) {
    if (deletingId) return
    deletingId = id
    try {
      await deleteInsulinLog(id)
      appState.pushToast('Insulin log deleted', 'info', 2500)
      await loadDashboard(true)
    } catch (err) {
      appState.pushToast(
        err instanceof Error ? err.message : 'Could not delete insulin log',
        'danger',
      )
    } finally {
      deletingId = null
    }
  }

  async function handleSaveA1c(event: SubmitEvent) {
    event.preventDefault()
    const pctNum = Number(a1cValue)
    if (!Number.isFinite(pctNum) || pctNum < 3 || pctNum > 20 || savingA1c) return
    savingA1c = true
    try {
      await createA1cLog({
        memberId: selectedMemberId ?? undefined,
        a1cPct: pctNum,
        labDate: a1cDate,
        labName: a1cLabName.trim() || null,
        notes: a1cNotes.trim() || null,
      })
      appState.pushToast(`Saved Lab A1C ${pctNum.toFixed(1)}%`, 'success', 3000)
      a1cValue = ''
      a1cLabName = ''
      a1cNotes = ''
      a1cDate = todayIso()
      await loadDashboard(true)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not save A1C result', 'danger')
    } finally {
      savingA1c = false
    }
  }

  async function handleDeleteA1c(id: string) {
    if (deletingId) return
    deletingId = id
    try {
      await deleteA1cLog(id)
      appState.pushToast('Lab A1C entry deleted', 'info', 2500)
      await loadDashboard(true)
    } catch (err) {
      appState.pushToast(
        err instanceof Error ? err.message : 'Could not delete A1C result',
        'danger',
      )
    } finally {
      deletingId = null
    }
  }

  function jumpToLogA1c() {
    historyTab = 'a1c'
    if (typeof window !== 'undefined') {
      requestAnimationFrame(() => {
        a1cInputEl?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        a1cInputEl?.focus()
      })
    }
  }

  // Derived data views
  const stats = $derived(dashboard?.stats ?? null)
  const latestA1c = $derived(dashboard?.a1cLogs?.[0] ?? null)
  const displayUnit = $derived(profile.glucoseUnit)

  const chartMeals = $derived(
    (dashboard?.mealImpacts ?? []).map((m) => ({
      foodLogId: m.foodLogId,
      title: m.title,
      loggedAt: m.loggedAt,
      carbsG: m.carbsG,
      netCarbsG: m.netCarbsG,
    })),
  )

  const filteredReadings = $derived.by(() => {
    const list = [...(dashboard?.readings ?? [])].sort(
      (a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime(),
    )
    return list.filter((r) => {
      if (contextFilter !== 'all' && r.context !== contextFilter) return false
      const cls = classifyGlucoseLevel(r.valueMgDl, profile)
      if (rangeFilter === 'lows') return cls.level === 'urgent_low' || cls.level === 'low'
      if (rangeFilter === 'in_range') return cls.level === 'in_range'
      if (rangeFilter === 'highs') return cls.level === 'high' || cls.level === 'very_high'
      return true
    })
  })

  const sortedInsulinLogs = $derived(
    [...(dashboard?.insulinLogs ?? [])].sort(
      (a, b) => new Date(b.administeredAt).getTime() - new Date(a.administeredAt).getTime(),
    ),
  )

  const insulinSummary = $derived.by(() => {
    let basal = 0
    let bolus = 0
    let correction = 0
    let mixed = 0
    const daySet = new Set<string>()
    for (const log of dashboard?.insulinLogs ?? []) {
      daySet.add(log.logDate)
      if (log.insulinKind === 'basal') basal += log.units
      else if (log.insulinKind === 'bolus') bolus += log.units
      else if (log.insulinKind === 'correction') correction += log.units
      else mixed += log.units
    }
    const total = basal + bolus + correction + mixed
    const activeDays = Math.max(1, daySet.size)
    return {
      basal: Math.round(basal * 10) / 10,
      bolus: Math.round((bolus + correction) * 10) / 10,
      mixed: Math.round(mixed * 10) / 10,
      total: Math.round(total * 10) / 10,
      avgDaily: Math.round((total / activeDays) * 10) / 10,
      activeDays: daySet.size,
    }
  })

  function badgeToneForLevel(level: string): 'danger' | 'warning' | 'success' | 'neutral' {
    if (level === 'in_range') return 'success'
    if (level === 'high') return 'warning'
    if (level === 'urgent_low' || level === 'low' || level === 'very_high') return 'danger'
    return 'neutral'
  }

  function formatDelta(deltaMgDl: number | null, unit: GlucoseUnit): string {
    if (deltaMgDl === null) return '—'
    const sign = deltaMgDl > 0 ? '+' : deltaMgDl < 0 ? '-' : ''
    const abs = Math.abs(deltaMgDl)
    return unit === 'mmol/L' ? `${sign}${mgdlToMmol(abs).toFixed(1)}` : `${sign}${Math.round(abs)}`
  }

  function formatSd(sdMgDl: number | null, unit: GlucoseUnit): string {
    if (sdMgDl === null) return '—'
    return unit === 'mmol/L'
      ? `${(sdMgDl / 18.0182).toFixed(1)} mmol/L`
      : `${sdMgDl.toFixed(1)} mg/dL`
  }

  function outcomeBadge(outcome: string): { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' } {
    switch (outcome) {
      case 'steady':
        return { label: 'Steady', tone: 'success' }
      case 'moderate_rise':
        return { label: 'Moderate Rise', tone: 'warning' }
      case 'spike':
        return { label: 'Spike', tone: 'danger' }
      case 'post_low':
        return { label: 'Post-Meal Low', tone: 'danger' }
      default:
        return { label: 'Partial Pair', tone: 'neutral' }
    }
  }

  function formatRelativeStamp(iso: string): string {
    const dt = new Date(iso)
    if (Number.isNaN(dt.getTime())) return iso
    return dt.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  }
</script>

<svelte:head>
  <title>Blood Sugar &amp; Diabetes · Nomkin</title>
</svelte:head>

<div class="space-y-5 print:space-y-4">
  <!-- Header Bar -->
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="min-w-0 space-y-1">
      <div class="flex flex-wrap items-center gap-2">
        <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
          <Droplet class="h-4.5 w-4.5" />
        </span>
        <div>
          <h2 class="text-xl font-bold text-fg leading-tight">
            {selectedMember ? `${selectedMember.displayName}’s Blood Sugar Hub` : 'Blood Sugar & Diabetes Hub'}
          </h2>
          <p class="text-xs text-muted">
            Fast meter logging, ADA glycemic targets ({formatGlucoseValue(profile.targetLowMgDl, displayUnit)}–{formatGlucoseValue(profile.targetHighMgDl, displayUnit)} {displayUnit}), and meal impact trends
          </p>
        </div>
      </div>

      <!-- Member Selector Pills -->
      {#if appState.members.length > 0}
        <div class="flex flex-wrap items-center gap-1.5 pt-1.5 print:hidden">
          {#each appState.members as member (member.id)}
            {@const active = member.id === selectedMemberId}
            {@const diabetic = hasDiabetesManagement(member)}
            <button
              type="button"
              onclick={() => {
                selectedMemberId = member.id
                lastSafetyAlert = null
              }}
              class={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                active
                  ? 'border-primary bg-primary text-primary-fg shadow-xs'
                  : 'border-border bg-surface text-fg hover:bg-hover'
              }`}
            >
              {#if diabetic}
                <Droplet class={`h-3 w-3 ${active ? 'text-primary-fg' : 'text-primary'}`} />
              {/if}
              <span>{member.displayName}</span>
              {#if diabetic}
                <span
                  class={`rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${
                    active ? 'bg-primary-fg/20 text-primary-fg' : 'bg-primary/12 text-primary'
                  }`}
                >
                  {member.diabetesProfileJson?.diabetesType === 'type1' ? 'T1D' : 'BG'}
                </span>
              {/if}
            </button>
          {/each}
        </div>
      {/if}
    </div>

    <!-- Window Switcher + Export / Print / Settings -->
    <div class="flex flex-wrap items-center gap-2 print:hidden">
      <div class="inline-flex items-center rounded-xl border border-border bg-surface-raised p-0.5">
        {#each TIME_WINDOWS as win (win.days)}
          <button
            type="button"
            onclick={() => (days = win.days)}
            class={`rounded-lg px-2.5 py-1 text-xs font-semibold transition cursor-pointer tabular-nums ${
              days === win.days
                ? 'bg-primary text-primary-fg shadow-2xs'
                : 'text-muted hover:text-fg'
            }`}
          >
            {win.label}
          </button>
        {/each}
      </div>

      <Button
        type="button"
        size="sm"
        variant="ghost"
        onclick={() => void loadDashboard()}
        disabled={loading}
        title="Refresh readings"
      >
        <RefreshCw class={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
      </Button>

      <a
        href={getGlucoseExportUrl({ memberId: selectedMemberId, days })}
        download
        class="inline-flex h-8 items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-2.5 text-xs font-semibold text-fg hover:bg-hover transition"
      >
        <Download class="h-3.5 w-3.5 text-primary" /> Export CSV
      </a>

      <Button
        type="button"
        size="sm"
        variant="secondary"
        onclick={() => {
          if (typeof window !== 'undefined') window.print()
        }}
      >
        <Printer class="h-3.5 w-3.5" /> Print Report
      </Button>

      <a
        href="/settings/family"
        class="inline-flex h-8 items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-2.5 text-xs font-semibold text-fg hover:bg-hover transition"
      >
        <Settings class="h-3.5 w-3.5 text-muted" /> Diabetes Settings
      </a>
    </div>
  </div>

  {#if loadError}
    <div class="flex items-center justify-between gap-3 rounded-xl border border-danger/35 bg-danger/10 px-4 py-3 text-xs text-danger">
      <span class="flex items-center gap-2 font-medium">
        <AlertTriangle class="h-4 w-4 shrink-0" /> {loadError}
      </span>
      <Button type="button" size="sm" variant="secondary" onclick={() => void loadDashboard()}>
        Retry
      </Button>
    </div>
  {/if}

  <!-- Post-Save Clinical Safety Alert Banner -->
  {#if lastSafetyAlert}
    <div class="flex items-start justify-between gap-3 rounded-2xl border-2 border-danger/50 bg-danger/10 px-4 py-3.5 text-xs">
      <div class="flex items-start gap-2.5 min-w-0">
        <ShieldAlert class="h-5 w-5 shrink-0 text-danger mt-0.5" />
        <div class="space-y-1">
          <p class="font-bold text-danger text-sm">
            {lastSafetyAlert.label} Reading Logged — Care-Team Safety Reminder
          </p>
          <p class="text-fg leading-relaxed">{lastSafetyAlert.message}</p>
        </div>
      </div>
      <button
        type="button"
        aria-label="Dismiss safety alert"
        onclick={() => (lastSafetyAlert = null)}
        class="rounded-lg p-1 text-muted hover:bg-hover hover:text-fg cursor-pointer shrink-0"
      >
        <X class="h-4 w-4" />
      </button>
    </div>
  {/if}

  <!-- Quick-Log Meter Reading Card (Zero-Friction Caregiver Entry) -->
  <Card
    class="print:hidden border-primary/30"
    title="Quick-Log Meter Reading"
    subtitle={`Log a blood sugar check for ${selectedMember?.displayName ?? 'your family member'} in seconds`}
  >
    {#snippet actions()}
      <div class="inline-flex items-center rounded-lg border border-border bg-surface p-0.5 text-[11px]">
        <button
          type="button"
          onclick={() => toggleInputUnit('mg/dL')}
          class={`rounded-md px-2 py-0.5 font-semibold transition cursor-pointer ${
            inputUnit === 'mg/dL' ? 'bg-primary text-primary-fg' : 'text-muted hover:text-fg'
          }`}
        >
          mg/dL
        </button>
        <button
          type="button"
          onclick={() => toggleInputUnit('mmol/L')}
          class={`rounded-md px-2 py-0.5 font-semibold transition cursor-pointer ${
            inputUnit === 'mmol/L' ? 'bg-primary text-primary-fg' : 'text-muted hover:text-fg'
          }`}
        >
          mmol/L
        </button>
      </div>
    {/snippet}

    <form onsubmit={handleSaveReading} class="space-y-4">
      <!-- Row 1: Big Value Input + Live Classification + Date/Time + Source -->
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
        <div class="lg:col-span-5 space-y-1.5">
          <label for="quick-bg-input" class="block text-xs font-semibold text-fg">
            Blood Sugar Reading
          </label>
          <div class="flex items-center gap-2.5">
            <div class="relative flex-1">
              <input
                id="quick-bg-input"
                type="number"
                inputmode="decimal"
                step={inputUnit === 'mmol/L' ? '0.1' : '1'}
                min={inputUnit === 'mmol/L' ? '1.1' : '20'}
                max={inputUnit === 'mmol/L' ? '33.3' : '600'}
                bind:value={readingInput}
                required
                class="h-14 w-full rounded-xl border-2 border-border bg-surface-raised px-4 pr-20 text-3xl font-extrabold text-fg tabular-nums focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25 transition"
              />
              <span class="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-muted">
                {inputUnit}
              </span>
            </div>

            {#if liveClassification}
              <div class="shrink-0">
                <Badge tone={liveClassification.tone} class="px-3 py-1.5 text-xs">
                  {liveClassification.label}
                </Badge>
              </div>
            {/if}
          </div>
        </div>

        <div class="lg:col-span-4 grid grid-cols-2 gap-2.5">
          <div class="space-y-1">
            <label for="quick-bg-date" class="block text-xs font-semibold text-muted">Date</label>
            <input
              id="quick-bg-date"
              type="date"
              bind:value={readingDate}
              class="h-11 w-full rounded-xl border border-border bg-surface-raised px-3 text-xs font-medium text-fg tabular-nums focus:border-primary focus:outline-none"
            />
          </div>
          <div class="space-y-1">
            <div class="flex items-center justify-between">
              <label for="quick-bg-time" class="text-xs font-semibold text-muted">Time</label>
              <button
                type="button"
                onclick={resetToNow}
                class="text-[11px] font-semibold text-primary hover:underline cursor-pointer"
              >
                Now
              </button>
            </div>
            <input
              id="quick-bg-time"
              type="time"
              bind:value={readingTime}
              class="h-11 w-full rounded-xl border border-border bg-surface-raised px-3 text-xs font-medium text-fg tabular-nums focus:border-primary focus:outline-none"
            />
          </div>
        </div>

        <div class="lg:col-span-3 space-y-1">
          <span class="block text-xs font-semibold text-muted">Source</span>
          <div class="grid grid-cols-2 gap-1.5">
            {#each [
              { id: 'meter', label: 'Meter' },
              { id: 'cgm', label: 'CGM' },
            ] as src (src.id)}
              <button
                type="button"
                onclick={() => (readingSource = src.id as GlucoseSource)}
                class={`h-11 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                  readingSource === src.id
                    ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg'
                    : 'border-border bg-surface-raised text-muted hover:text-fg'
                }`}
              >
                {src.label}
              </button>
            {/each}
          </div>
        </div>
      </div>

      <!-- Live Safety Callout (Immediate guidance before saving!) -->
      {#if isEnteredLow && liveClassification}
        <div class="flex items-start gap-2.5 rounded-xl border border-danger/45 bg-danger/10 px-3.5 py-2.5 text-xs">
          <AlertTriangle class="h-4 w-4 shrink-0 text-danger mt-0.5" />
          <div class="space-y-0.5">
            <p class="font-bold text-danger">
              {liveClassification.level === 'urgent_low'
                ? `Urgent Low (<${formatGlucose(profile.urgentLowMgDl, displayUnit)}) — Emergency Hypoglycemia Protocol`
                : `Low Blood Sugar (<${formatGlucose(profile.targetLowMgDl, displayUnit)}) — ADA 15-15 Reminder`}
            </p>
            <p class="text-fg/90 leading-relaxed">
              {liveClassification.safetyAlert}
            </p>
          </div>
        </div>
      {:else if isEnteredVeryHigh && liveClassification}
        <div class="flex items-start gap-2.5 rounded-xl border border-warning/50 bg-warning/10 px-3.5 py-2.5 text-xs">
          <AlertTriangle class="h-4 w-4 shrink-0 text-warning mt-0.5" />
          <div class="space-y-0.5">
            <p class="font-bold text-warning">
              High Blood Sugar (≥{formatGlucose(profile.veryHighMgDl, displayUnit)}) — Check Ketones &amp; Hydrate
            </p>
            <p class="text-fg/90 leading-relaxed">
              {liveClassification.safetyAlert ??
                'Consider checking blood or urine ketones, drinking water, and following your care team’s high-glucose action plan.'}
            </p>
          </div>
        </div>
      {/if}

      {#if liveKetoneAlert}
        <div
          class={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs ${
            liveKetoneAlert.tone === 'danger'
              ? 'border-danger/45 bg-danger/10'
              : 'border-warning/50 bg-warning/10'
          }`}
        >
          <AlertTriangle
            class={`h-4 w-4 shrink-0 mt-0.5 ${liveKetoneAlert.tone === 'danger' ? 'text-danger' : 'text-warning'}`}
          />
          <p class="text-fg/90 leading-relaxed">{liveKetoneAlert.safetyAlert}</p>
        </div>
      {/if}

      <!-- Timing Context Pills -->
      <div class="space-y-1.5">
        <span class="block text-xs font-semibold text-muted">Timing Context</span>
        <div class="flex flex-wrap gap-1.5">
          {#each GLUCOSE_READING_CONTEXTS as ctx (ctx)}
            <button
              type="button"
              onclick={() => (readingContext = ctx)}
              class={`rounded-full border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                readingContext === ctx
                  ? 'border-primary bg-primary text-primary-fg shadow-2xs'
                  : 'border-border bg-surface-raised text-fg hover:bg-hover'
              }`}
            >
              {GLUCOSE_CONTEXT_LABELS[ctx]}
            </button>
          {/each}
        </div>
      </div>

      <!-- Collapsible Drawer: Insulin, Carbs, Ketones, Symptoms & Notes -->
      <div class="rounded-xl border border-border bg-surface-raised/60">
        <button
          type="button"
          onclick={() => (drawerOpen = !drawerOpen)}
          class="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-semibold text-fg hover:bg-hover/60 rounded-xl transition cursor-pointer"
        >
          <span class="flex items-center gap-2">
            <Syringe class="h-3.5 w-3.5 text-primary" />
            <span>Add Insulin, Carbs, Ketones, Symptoms &amp; Notes</span>
            {#if quickInsulinUnits || quickCarbs || quickRescueCarbs || quickKetones || quickSymptoms.length > 0 || quickNotes}
              <Badge tone="primary">Details added</Badge>
            {/if}
          </span>
          {#if drawerOpen}
            <ChevronUp class="h-4 w-4 text-muted" />
          {:else}
            <ChevronDown class="h-4 w-4 text-muted" />
          {/if}
        </button>

        {#if drawerOpen}
          <div class="border-t border-border p-3.5 space-y-4">
            <!-- Simultaneous Insulin Row -->
            <div class="space-y-2">
              <p class="text-[11px] font-bold uppercase tracking-wider text-muted">
                Simultaneous Insulin Dose (Optional — Tracking Only)
              </p>
              <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <div class="space-y-1">
                  <label for="quick-ins-units" class="block text-xs font-medium text-muted">Units</label>
                  <input
                    id="quick-ins-units"
                    type="number"
                    inputmode="decimal"
                    step="0.5"
                    min="0"
                    max="200"
                    placeholder="e.g. 4.5"
                    bind:value={quickInsulinUnits}
                    class="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs text-fg tabular-nums focus:border-primary focus:outline-none"
                  />
                </div>
                <div class="space-y-1">
                  <label for="quick-ins-kind" class="block text-xs font-medium text-muted">Insulin Kind</label>
                  <select
                    id="quick-ins-kind"
                    value={quickInsulinKind}
                    onchange={(e) =>
                      handleQuickInsulinKindChange(
                        (e.currentTarget as HTMLSelectElement).value as InsulinKind,
                      )}
                    class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
                  >
                    {#each INSULIN_KINDS as kind (kind)}
                      <option value={kind}>{INSULIN_KIND_LABELS[kind]}</option>
                    {/each}
                  </select>
                </div>
                <div class="space-y-1">
                  <label for="quick-ins-name" class="block text-xs font-medium text-muted">Insulin Name</label>
                  <input
                    id="quick-ins-name"
                    type="text"
                    placeholder={profile.rapidInsulinName || 'Humalog, NovoLog, Lantus...'}
                    bind:value={quickInsulinName}
                    class="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs text-fg focus:border-primary focus:outline-none"
                  />
                </div>
                <div class="space-y-1">
                  <label for="quick-ins-site" class="block text-xs font-medium text-muted">Injection Site</label>
                  <input
                    id="quick-ins-site"
                    type="text"
                    placeholder="Abdomen, thigh, arm..."
                    bind:value={quickInjectionSite}
                    class="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs text-fg focus:border-primary focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <!-- Carbs, Rescue Carbs, Ketones -->
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div class="space-y-1">
                <label for="quick-carbs" class="block text-xs font-medium text-muted">
                  Carbs Consumed (g)
                </label>
                <input
                  id="quick-carbs"
                  type="number"
                  inputmode="decimal"
                  step="1"
                  min="0"
                  max="500"
                  placeholder="e.g. 45"
                  bind:value={quickCarbs}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs text-fg tabular-nums focus:border-primary focus:outline-none"
                />
              </div>

              <div class="space-y-1">
                <label
                  for="quick-rescue-carbs"
                  class={`block text-xs font-semibold ${isEnteredLow ? 'text-danger' : 'text-muted'}`}
                >
                  Rescue Carbs (g) {isEnteredLow ? '· Recommended for Low' : ''}
                </label>
                <input
                  id="quick-rescue-carbs"
                  type="number"
                  inputmode="decimal"
                  step="1"
                  min="0"
                  max="200"
                  placeholder="e.g. 15"
                  bind:value={quickRescueCarbs}
                  class={`h-9 w-full rounded-lg border px-3 text-xs text-fg tabular-nums focus:outline-none ${
                    isEnteredLow
                      ? 'border-danger bg-danger/5 ring-1 ring-danger/30'
                      : 'border-border bg-surface focus:border-primary'
                  }`}
                />
              </div>

              <div class="space-y-1">
                <label
                  for="quick-ketones"
                  class={`block text-xs font-semibold ${isEnteredVeryHigh ? 'text-warning' : 'text-muted'}`}
                >
                  Blood Ketones (mmol/L) {isEnteredVeryHigh ? `· Check if ≥${formatGlucose(profile.veryHighMgDl, displayUnit)}` : ''}
                </label>
                <input
                  id="quick-ketones"
                  type="number"
                  inputmode="decimal"
                  step="0.1"
                  min="0"
                  max="20"
                  placeholder="e.g. 0.2"
                  bind:value={quickKetones}
                  class={`h-9 w-full rounded-lg border px-3 text-xs text-fg tabular-nums focus:outline-none ${
                    isEnteredVeryHigh
                      ? 'border-warning bg-warning/5 ring-1 ring-warning/30'
                      : 'border-border bg-surface focus:border-primary'
                  }`}
                />
              </div>
            </div>

            <!-- Symptom Toggle Chips -->
            <div class="space-y-1.5">
              <span class="block text-xs font-medium text-muted">Symptoms (Optional)</span>
              <div class="flex flex-wrap gap-1.5">
                {#each GLUCOSE_SYMPTOMS as sym (sym)}
                  {@const selected = quickSymptoms.includes(sym)}
                  <button
                    type="button"
                    onclick={() => toggleSymptom(sym)}
                    class={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition cursor-pointer ${
                      selected
                        ? 'border-primary bg-primary/15 text-primary font-semibold'
                        : 'border-border bg-surface text-muted hover:text-fg'
                    }`}
                  >
                    {SYMPTOM_LABELS[sym] ?? sym}
                  </button>
                {/each}
              </div>
            </div>

            <!-- Notes -->
            <div class="space-y-1">
              <label for="quick-notes" class="block text-xs font-medium text-muted">Notes</label>
              <input
                id="quick-notes"
                type="text"
                maxlength="500"
                placeholder="e.g. Before dinner, felt shaky after walk, new sensor..."
                bind:value={quickNotes}
                class="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs text-fg focus:border-primary focus:outline-none"
              />
            </div>
          </div>
        {/if}
      </div>

      <!-- Submit Footer -->
      <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="text-[11px] text-muted">
          Tracking &amp; care-team visibility only — Nomkin never calculates or prescribes insulin doses.
        </p>
        <Button
          type="submit"
          size="md"
          variant="primary"
          disabled={parsedReadingNumber === null || savingReading}
        >
          <Plus class="h-4 w-4" />
          <span>{savingReading ? 'Saving...' : 'Save Meter Reading'}</span>
        </Button>
      </div>
    </form>
  </Card>

  <!-- ADA Glycemic KPI Strip (4 Crisp Cards) -->
  <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
    <!-- KPI 1: Time in Range (TIR) + 5-Zone Stacked Bar -->
    <Card class="flex flex-col justify-between">
      <div class="space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div>
            <p class="text-xs font-semibold text-muted">Time in Range (TIR)</p>
            <p class="text-3xl font-extrabold text-fg tabular-nums mt-0.5">
              {stats && stats.count > 0 ? `${stats.tir.inRangePct}%` : '—'}
            </p>
          </div>
          <Badge
            tone={stats && stats.count > 0
              ? stats.tir.inRangePct >= 70
                ? 'success'
                : stats.tir.inRangePct >= 50
                  ? 'warning'
                  : 'danger'
              : 'neutral'}
          >
            Target ≥ 70%
          </Badge>
        </div>

        <!-- 5-Zone Horizontal Stacked Bar -->
        <div class="space-y-1.5">
          <div class="flex h-3.5 w-full overflow-hidden rounded-full bg-surface-raised border border-border">
            {#if stats && stats.count > 0}
              {#if stats.tir.urgentLowPct > 0}
                <div
                  style={`width:${stats.tir.urgentLowPct}%;background:#991b1b`}
                  title={`Urgent Low (<${profile.urgentLowMgDl}): ${stats.tir.urgentLowPct}% (${stats.tir.urgentLowCount})`}
                ></div>
              {/if}
              {#if stats.tir.lowPct > 0}
                <div
                  style={`width:${stats.tir.lowPct}%;background:#ef4444`}
                  title={`Low (${profile.urgentLowMgDl}–${profile.targetLowMgDl - 1}): ${stats.tir.lowPct}% (${stats.tir.lowCount})`}
                ></div>
              {/if}
              {#if stats.tir.inRangePct > 0}
                <div
                  style={`width:${stats.tir.inRangePct}%;background:#16a34a`}
                  title={`In Range (${profile.targetLowMgDl}–${profile.targetHighMgDl}): ${stats.tir.inRangePct}% (${stats.tir.inRangeCount})`}
                ></div>
              {/if}
              {#if stats.tir.highPct > 0}
                <div
                  style={`width:${stats.tir.highPct}%;background:#f59e0b`}
                  title={`High (${profile.targetHighMgDl + 1}–${profile.veryHighMgDl}): ${stats.tir.highPct}% (${stats.tir.highCount})`}
                ></div>
              {/if}
              {#if stats.tir.veryHighPct > 0}
                <div
                  style={`width:${stats.tir.veryHighPct}%;background:#ea580c`}
                  title={`Very High (>${profile.veryHighMgDl}): ${stats.tir.veryHighPct}% (${stats.tir.veryHighCount})`}
                ></div>
              {/if}
            {/if}
          </div>

          <div class="grid grid-cols-5 gap-1 text-center text-[10px] tabular-nums">
            <div>
              <span class="block font-bold" style="color:#991b1b">
                &lt;{formatGlucoseValue(profile.urgentLowMgDl, displayUnit)}
              </span>
              <span class="text-muted">
                {stats ? `${stats.tir.urgentLowPct}%` : '0%'} ({stats?.tir.urgentLowCount ?? 0})
              </span>
            </div>
            <div>
              <span class="block font-bold" style="color:#ef4444">Low</span>
              <span class="text-muted">
                {stats ? `${stats.tir.lowPct}%` : '0%'} ({stats?.tir.lowCount ?? 0})
              </span>
            </div>
            <div>
              <span class="block font-bold" style="color:#16a34a">Target</span>
              <span class="text-muted">
                {stats ? `${stats.tir.inRangePct}%` : '0%'} ({stats?.tir.inRangeCount ?? 0})
              </span>
            </div>
            <div>
              <span class="block font-bold" style="color:#f59e0b">High</span>
              <span class="text-muted">
                {stats ? `${stats.tir.highPct}%` : '0%'} ({stats?.tir.highCount ?? 0})
              </span>
            </div>
            <div>
              <span class="block font-bold" style="color:#ea580c">
                &gt;{formatGlucoseValue(profile.veryHighMgDl, displayUnit)}
              </span>
              <span class="text-muted">
                {stats ? `${stats.tir.veryHighPct}%` : '0%'} ({stats?.tir.veryHighCount ?? 0})
              </span>
            </div>
          </div>
        </div>
      </div>
    </Card>

    <!-- KPI 2: Average BG & GMI -->
    <Card class="flex flex-col justify-between">
      <div class="space-y-2.5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <p class="text-xs font-semibold text-muted">Average BG ({days}d)</p>
            <p class="text-3xl font-extrabold text-fg tabular-nums mt-0.5">
              {stats?.meanMgDl != null ? formatGlucoseValue(stats.meanMgDl, displayUnit) : '—'}
              {#if stats?.meanMgDl != null}
                <span class="text-xs font-semibold text-muted ml-0.5">{displayUnit}</span>
              {/if}
            </p>
          </div>
          <Badge tone="neutral" class="tabular-nums">
            {stats?.count ?? 0} {stats?.count === 1 ? 'check' : 'checks'}
          </Badge>
        </div>

        <div class="grid grid-cols-2 gap-2 rounded-xl border border-border bg-surface-raised p-2.5 text-xs">
          <div>
            <p class="text-[10px] text-muted">Min – Max</p>
            <p class="font-bold text-fg tabular-nums">
              {stats?.minMgDl != null && stats?.maxMgDl != null
                ? `${formatGlucoseValue(stats.minMgDl, displayUnit)}–${formatGlucoseValue(stats.maxMgDl, displayUnit)}`
                : '—'}
            </p>
          </div>
          <div>
            <p class="text-[10px] text-muted">GMI (Est. A1C)</p>
            <p class="font-bold text-primary tabular-nums">
              {stats?.gmiPct != null ? `${stats.gmiPct.toFixed(1)}%` : '—'}
            </p>
          </div>
        </div>
        <p class="text-[10px] text-muted">
          {stats && stats.count < 3
            ? 'GMI appears once at least 3 readings are logged.'
            : 'ADA GMI estimates lab A1C from mean glucose.'}
        </p>
      </div>
    </Card>

    <!-- KPI 3: Variability (%CV & SD) -->
    <Card class="flex flex-col justify-between">
      <div class="space-y-2.5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <p class="text-xs font-semibold text-muted">Variability (%CV)</p>
            <p class="text-3xl font-extrabold text-fg tabular-nums mt-0.5">
              {stats?.cvPct != null ? `${stats.cvPct.toFixed(1)}%` : '—'}
            </p>
          </div>
          {#if stats?.cvPct != null}
            <Badge tone={stats.cvPct <= 36 ? 'success' : 'warning'}>
              {stats.cvPct <= 36 ? 'Stable (≤36%)' : 'Variable (>36%)'}
            </Badge>
          {:else}
            <Badge tone="neutral">ADA ≤36%</Badge>
          {/if}
        </div>

        <div class="grid grid-cols-2 gap-2 rounded-xl border border-border bg-surface-raised p-2.5 text-xs">
          <div>
            <p class="text-[10px] text-muted">Std. Deviation (SD)</p>
            <p class="font-bold text-fg tabular-nums">{formatSd(stats?.sdMgDl ?? null, displayUnit)}</p>
          </div>
          <div>
            <p class="text-[10px] text-muted">Median BG</p>
            <p class="font-bold text-fg tabular-nums">
              {stats?.medianMgDl != null ? formatGlucose(stats.medianMgDl, displayUnit) : '—'}
            </p>
          </div>
        </div>
        <p class="text-[10px] text-muted">
          Lower %CV reflects steadier day-to-day glucose with fewer swings.
        </p>
      </div>
    </Card>

    <!-- KPI 4: Latest Reading & Lab A1C -->
    <Card class="flex flex-col justify-between">
      <div class="space-y-2.5">
        <div class="flex items-start justify-between gap-2">
          <div>
            <p class="text-xs font-semibold text-muted">Latest Reading</p>
            {#if stats?.latestReading}
              <p class="text-3xl font-extrabold text-fg tabular-nums mt-0.5">
                {formatGlucoseValue(stats.latestReading.valueMgDl, displayUnit)}
                <span class="text-xs font-semibold text-muted ml-0.5">{displayUnit}</span>
              </p>
            {:else}
              <p class="text-3xl font-extrabold text-muted mt-0.5">—</p>
            {/if}
          </div>
          {#if stats?.latestReading}
            {@const latestCls = classifyGlucoseLevel(stats.latestReading.valueMgDl, profile)}
            <Badge tone={latestCls.tone}>{latestCls.label}</Badge>
          {/if}
        </div>

        {#if stats?.latestReading}
          <p class="text-[11px] text-muted truncate">
            {GLUCOSE_CONTEXT_LABELS[stats.latestReading.context]} · {formatRelativeStamp(stats.latestReading.recordedAt)}
          </p>
        {:else}
          <p class="text-[11px] text-muted">No readings recorded in this window yet.</p>
        {/if}

        <div class="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised px-2.5 py-2 text-xs">
          <div class="min-w-0">
            <p class="text-[10px] text-muted">Latest Lab A1C</p>
            <p class="font-bold text-fg tabular-nums truncate">
              {#if latestA1c}
                {latestA1c.a1cPct.toFixed(1)}% <span class="font-normal text-muted">({latestA1c.labDate})</span>
              {:else}
                Not logged
              {/if}
            </p>
          </div>
          <Button type="button" size="sm" variant="outline" onclick={jumpToLogA1c} class="shrink-0 print:hidden">
            Log A1C
          </Button>
        </div>
      </div>
    </Card>
  </div>

  <!-- Interactive Charts Card -->
  <Card
    title="Blood Sugar Patterns &amp; Trends"
    subtitle={`Visualizing ${stats?.count ?? 0} readings over the last ${days} ${days === 1 ? 'day' : 'days'}`}
  >
    <Tabs bind:value={chartTab}>
      <TabsList class="print:hidden">
        <TabsTrigger value="trend">Trend Over Time</TabsTrigger>
        <TabsTrigger value="agp">24h Time-of-Day Pattern (AGP)</TabsTrigger>
        <TabsTrigger value="context" badge={stats?.byContext.length ?? 0}>By Meal Timing</TabsTrigger>
      </TabsList>

      <TabsContent value="trend">
        <GlucoseTrendChart
          readings={dashboard?.readings ?? []}
          insulinLogs={dashboard?.insulinLogs ?? []}
          meals={chartMeals}
          {profile}
          {days}
        />
      </TabsContent>

      <TabsContent value="agp">
        <GlucoseAgpChart
          readings={dashboard?.readings ?? []}
          hourlyProfile={stats?.hourlyProfile ?? []}
          {profile}
        />
      </TabsContent>

      <TabsContent value="context">
        {#if !stats || stats.byContext.length === 0}
          <p class="py-8 text-center text-xs text-muted">
            Log readings with timing contexts (Fasting, Pre-Meal, 2h Post-Meal, Bedtime) to compare averages by meal timing.
          </p>
        {:else}
          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead>
                <tr class="border-b border-border text-[11px] uppercase tracking-wider text-muted">
                  <th class="py-2 pr-3 font-semibold">Timing Context</th>
                  <th class="py-2 px-3 font-semibold text-right">Checks</th>
                  <th class="py-2 px-3 font-semibold text-right">Average</th>
                  <th class="py-2 px-3 font-semibold text-right">Range</th>
                  <th class="py-2 pl-3 font-semibold w-48">% In Range</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-border/70">
                {#each stats.byContext as row (row.context)}
                  {@const rowCls = classifyGlucoseLevel(row.meanMgDl, profile)}
                  <tr class="hover:bg-hover/40 transition">
                    <td class="py-2.5 pr-3 font-semibold text-fg">{row.label}</td>
                    <td class="py-2.5 px-3 text-right text-muted tabular-nums">{row.count}</td>
                    <td class="py-2.5 px-3 text-right font-bold tabular-nums">
                      <span
                        class={rowCls.tone === 'success'
                          ? 'text-success'
                          : rowCls.tone === 'warning'
                            ? 'text-warning'
                            : 'text-danger'}
                      >
                        {formatGlucose(row.meanMgDl, displayUnit)}
                      </span>
                    </td>
                    <td class="py-2.5 px-3 text-right text-muted tabular-nums">
                      {formatGlucoseValue(row.minMgDl, displayUnit)}–{formatGlucoseValue(row.maxMgDl, displayUnit)}
                    </td>
                    <td class="py-2.5 pl-3">
                      <div class="flex items-center gap-2">
                        <div class="h-2 flex-1 overflow-hidden rounded-full bg-surface-raised border border-border">
                          <div
                            class="h-full rounded-full transition-all"
                            style={`width:${row.inRangePct}%;background:${row.inRangePct >= 70 ? '#16a34a' : row.inRangePct >= 50 ? '#f59e0b' : '#ef4444'}`}
                          ></div>
                        </div>
                        <span class="w-9 text-right font-semibold text-fg tabular-nums">
                          {row.inRangePct}%
                        </span>
                      </div>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </TabsContent>
    </Tabs>
  </Card>

  <!-- Meal ↔ Blood Sugar Impact Card -->
  <Card
    title="How Meals Affected Blood Sugar"
    subtitle="Pairs logged meals with nearby pre-meal and 1–2h post-meal readings to spot steady winners vs. spikes"
  >
    {#snippet actions()}
      <a href="/log" class="text-xs font-semibold text-primary hover:underline print:hidden">
        Open Food Log →
      </a>
    {/snippet}

    {#if !dashboard || dashboard.mealImpacts.length === 0}
      <div class="flex flex-col sm:flex-row items-start sm:items-center gap-3 rounded-xl border border-dashed border-border bg-surface-raised/40 p-4 text-xs text-muted">
        <UtensilsCrossed class="h-5 w-5 shrink-0 text-primary/70" />
        <p class="leading-relaxed">
          No paired meals yet in the last {days} {days === 1 ? 'day' : 'days'}. Log a meal in Food Log and record a
          <strong class="text-fg">Pre-Meal</strong> and <strong class="text-fg">2h Post-Meal</strong> check — Nomkin automatically matches them to show how each meal moved blood sugar.
        </p>
      </div>
    {:else}
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        {#each dashboard.mealImpacts.slice(0, 12) as impact (impact.foodLogId)}
          {@const badge = outcomeBadge(impact.outcome)}
          <div class="flex flex-col justify-between gap-2.5 rounded-xl border border-border bg-surface-raised/50 p-3.5">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="font-bold text-sm text-fg truncate">{impact.title}</p>
                <p class="text-[11px] text-muted capitalize">
                  {impact.mealSlot} · {impact.logDate}
                </p>
              </div>
              <Badge tone={badge.tone} class="shrink-0">{badge.label}</Badge>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-xs">
              <div class="flex flex-wrap items-center gap-2 text-muted tabular-nums">
                <span class="rounded-md bg-surface px-2 py-0.5 font-semibold text-fg border border-border/60">
                  {impact.carbsG}g carbs
                </span>
                {#if profile.showNetCarbs}
                  <span>{impact.netCarbsG}g net</span>
                {/if}
                {#if impact.fiberG > 0}
                  <span>{impact.fiberG}g fiber</span>
                {/if}
              </div>

              <div class="flex items-center gap-1.5 font-bold tabular-nums">
                <span class="text-muted">
                  {impact.preMgDl != null ? formatGlucoseValue(impact.preMgDl, displayUnit) : '—'}
                </span>
                <span class="text-muted">→</span>
                <span class="text-fg">
                  {impact.postMgDl != null ? formatGlucoseValue(impact.postMgDl, displayUnit) : '—'}
                </span>
                {#if impact.deltaMgDl != null}
                  <span
                    class={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      impact.outcome === 'steady'
                        ? 'bg-success/15 text-success'
                        : impact.outcome === 'moderate_rise'
                          ? 'bg-warning/15 text-warning'
                          : 'bg-danger/15 text-danger'
                    }`}
                  >
                    {formatDelta(impact.deltaMgDl, displayUnit)} {displayUnit}
                  </span>
                {/if}
              </div>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </Card>

  <!-- History & Logs Tabs -->
  <Card title="Logs, Insulin, Labs &amp; Care-Team Reference">
    <Tabs bind:value={historyTab}>
      <TabsList class="print:hidden">
        <TabsTrigger value="readings" badge={dashboard?.readings.length ?? 0}>
          Readings Log
        </TabsTrigger>
        <TabsTrigger value="insulin" badge={dashboard?.insulinLogs.length ?? 0}>
          Insulin Log
        </TabsTrigger>
        <TabsTrigger value="a1c" badge={dashboard?.a1cLogs.length ?? 0}>
          Lab A1C
        </TabsTrigger>
        <TabsTrigger value="reference">Care-Team Reference</TabsTrigger>
      </TabsList>

      <!-- Tab 1: Readings Log -->
      <TabsContent value="readings">
        <div class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2 print:hidden">
            <div class="flex flex-wrap items-center gap-1.5">
              {#each [
                { id: 'all', label: 'All' },
                { id: 'lows', label: 'Lows' },
                { id: 'in_range', label: 'In Range' },
                { id: 'highs', label: 'Highs' },
              ] as f (f.id)}
                <button
                  type="button"
                  onclick={() => (rangeFilter = f.id as typeof rangeFilter)}
                  class={`rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                    rangeFilter === f.id
                      ? 'border-primary bg-primary text-primary-fg'
                      : 'border-border bg-surface-raised text-muted hover:text-fg'
                  }`}
                >
                  {f.label}
                </button>
              {/each}
            </div>

            <select
              aria-label="Filter by timing context"
              bind:value={contextFilter}
              class="h-8 rounded-lg border border-border bg-surface-raised px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
            >
              <option value="all">All timings</option>
              {#each GLUCOSE_READING_CONTEXTS as ctx (ctx)}
                <option value={ctx}>{GLUCOSE_CONTEXT_LABELS[ctx]}</option>
              {/each}
            </select>
          </div>

          {#if filteredReadings.length === 0}
            <p class="py-6 text-center text-xs text-muted">
              No readings match this filter in the selected {days}-day window.
            </p>
          {:else}
            <div class="divide-y divide-border/70 rounded-xl border border-border bg-surface">
              {#each filteredReadings as r (r.id)}
                {@const cls = classifyGlucoseLevel(r.valueMgDl, profile)}
                <div class="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 hover:bg-hover/40 transition">
                  <div class="flex items-start gap-3 min-w-0 flex-1">
                    <div class="min-w-[84px] shrink-0">
                      <p class="text-base font-extrabold text-fg tabular-nums leading-tight">
                        {formatGlucoseValue(r.valueMgDl, displayUnit)}
                        <span class="text-[10px] font-semibold text-muted">{displayUnit}</span>
                      </p>
                      <Badge tone={badgeToneForLevel(cls.level)} class="mt-1 text-[10px]">
                        {cls.label}
                      </Badge>
                    </div>

                    <div class="min-w-0 flex-1 space-y-1">
                      <div class="flex flex-wrap items-center gap-2 text-xs">
                        <span class="font-semibold text-fg">
                          {GLUCOSE_CONTEXT_LABELS[r.context] ?? r.context}
                        </span>
                        <span class="text-muted tabular-nums inline-flex items-center gap-1">
                          <Clock class="h-3 w-3" /> {r.readingDate} · {r.readingTime}
                        </span>
                        <span class="rounded-md border border-border bg-surface-raised px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted">
                          {r.source}
                        </span>
                      </div>

                      <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {#if r.carbsConsumedG != null}
                          <span class="rounded-full bg-surface-raised border border-border px-2 py-0.5 font-medium text-fg tabular-nums">
                            {r.carbsConsumedG}g carbs
                          </span>
                        {/if}
                        {#if r.rescueCarbsG != null}
                          <span class="rounded-full bg-warning/15 px-2 py-0.5 font-semibold text-warning tabular-nums">
                            Rescue +{r.rescueCarbsG}g carbs
                          </span>
                        {/if}
                        {#if r.ketonesMmol != null}
                          <span class="rounded-full bg-danger/15 px-2 py-0.5 font-semibold text-danger tabular-nums">
                            Ketones {r.ketonesMmol} mmol/L
                          </span>
                        {/if}
                        {#each r.symptoms ?? [] as sym (sym)}
                          <span class="rounded-full bg-sidebar-accent px-2 py-0.5 text-sidebar-accent-fg">
                            {SYMPTOM_LABELS[sym] ?? sym}
                          </span>
                        {/each}
                      </div>

                      {#if r.notes}
                        <p class="text-xs text-muted italic">“{r.notes}”</p>
                      {/if}
                    </div>
                  </div>

                  <button
                    type="button"
                    aria-label="Delete reading"
                    disabled={deletingId === r.id}
                    onclick={() => void handleDeleteReading(r.id)}
                    class="rounded-lg p-1.5 text-muted hover:bg-danger/10 hover:text-danger transition cursor-pointer disabled:opacity-40 print:hidden"
                  >
                    <Trash2 class="h-4 w-4" />
                  </button>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      </TabsContent>

      <!-- Tab 2: Insulin Log -->
      <TabsContent value="insulin">
        <div class="space-y-4">
          <!-- Standalone Quick-Log Insulin Form -->
          <form
            onsubmit={handleSaveInsulin}
            class="rounded-xl border border-border bg-surface-raised/60 p-3.5 space-y-3 print:hidden"
          >
            <p class="text-xs font-bold text-fg flex items-center gap-1.5">
              <Syringe class="h-3.5 w-3.5 text-primary" /> Log Administered Insulin Dose
            </p>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <div class="space-y-1">
                <label for="ins-units" class="block text-[11px] font-medium text-muted">Units *</label>
                <input
                  id="ins-units"
                  type="number"
                  inputmode="decimal"
                  step="0.1"
                  min="0.1"
                  max="200"
                  required
                  placeholder="e.g. 6"
                  bind:value={insUnits}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-fg tabular-nums focus:border-primary focus:outline-none"
                />
              </div>

              <div class="space-y-1">
                <label for="ins-kind" class="block text-[11px] font-medium text-muted">Kind</label>
                <select
                  id="ins-kind"
                  value={insKind}
                  onchange={(e) =>
                    handleStandaloneInsulinKindChange(
                      (e.currentTarget as HTMLSelectElement).value as InsulinKind,
                    )}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2 text-xs text-fg focus:border-primary focus:outline-none"
                >
                  {#each INSULIN_KINDS as kind (kind)}
                    <option value={kind}>{INSULIN_KIND_LABELS[kind]}</option>
                  {/each}
                </select>
              </div>

              <div class="space-y-1">
                <label for="ins-name" class="block text-[11px] font-medium text-muted">Insulin Name</label>
                <input
                  id="ins-name"
                  type="text"
                  placeholder={profile.rapidInsulinName || 'Humalog / Lantus'}
                  bind:value={insName}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
                />
              </div>

              <div class="space-y-1">
                <label for="ins-carbs" class="block text-[11px] font-medium text-muted">Carbs Covered (g)</label>
                <input
                  id="ins-carbs"
                  type="number"
                  inputmode="decimal"
                  min="0"
                  max="500"
                  placeholder="Optional"
                  bind:value={insCarbsCovered}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-fg tabular-nums focus:border-primary focus:outline-none"
                />
              </div>

              <div class="space-y-1">
                <label for="ins-date" class="block text-[11px] font-medium text-muted">Date</label>
                <input
                  id="ins-date"
                  type="date"
                  bind:value={insDate}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-fg tabular-nums focus:border-primary focus:outline-none"
                />
              </div>

              <div class="space-y-1">
                <label for="ins-time" class="block text-[11px] font-medium text-muted">Time</label>
                <input
                  id="ins-time"
                  type="time"
                  bind:value={insTime}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-fg tabular-nums focus:border-primary focus:outline-none"
                />
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              <div class="sm:col-span-4 space-y-1">
                <label for="ins-site" class="block text-[11px] font-medium text-muted">Injection Site</label>
                <input
                  id="ins-site"
                  type="text"
                  placeholder="Left abdomen, right thigh..."
                  bind:value={insSite}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
                />
              </div>
              <div class="sm:col-span-6 space-y-1">
                <label for="ins-notes" class="block text-[11px] font-medium text-muted">Notes</label>
                <input
                  id="ins-notes"
                  type="text"
                  placeholder="Optional dose context"
                  bind:value={insNotes}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
                />
              </div>
              <div class="sm:col-span-2">
                <Button
                  type="submit"
                  size="sm"
                  variant="primary"
                  class="w-full h-9"
                  disabled={!toDraftNumericString(insUnits) || savingInsulin}
                >
                  {savingInsulin ? 'Saving...' : 'Log Dose'}
                </Button>
              </div>
            </div>
          </form>

          <!-- Daily Basal vs. Bolus Summary Strip -->
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div class="rounded-xl border border-border bg-surface-raised p-3">
              <p class="text-[11px] text-muted">Total ({days}d)</p>
              <p class="text-lg font-extrabold text-fg tabular-nums">{insulinSummary.total}u</p>
            </div>
            <div class="rounded-xl border border-border bg-surface-raised p-3">
              <p class="text-[11px] text-muted">Bolus + Correction</p>
              <p class="text-lg font-extrabold text-primary tabular-nums">{insulinSummary.bolus}u</p>
            </div>
            <div class="rounded-xl border border-border bg-surface-raised p-3">
              <p class="text-[11px] text-muted">Basal (Long-Acting)</p>
              <p class="text-lg font-extrabold text-fg tabular-nums">{insulinSummary.basal}u</p>
            </div>
            <div class="rounded-xl border border-border bg-surface-raised p-3">
              <p class="text-[11px] text-muted">Avg Daily Total</p>
              <p class="text-lg font-extrabold text-fg tabular-nums">
                {insulinSummary.activeDays > 0 ? `${insulinSummary.avgDaily}u` : '—'}
              </p>
            </div>
          </div>

          {#if sortedInsulinLogs.length === 0}
            <p class="py-6 text-center text-xs text-muted">
              No insulin doses recorded in the last {days} {days === 1 ? 'day' : 'days'}.
            </p>
          {:else}
            <div class="divide-y divide-border/70 rounded-xl border border-border bg-surface">
              {#each sortedInsulinLogs as log (log.id)}
                <div class="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 hover:bg-hover/40 transition">
                  <div class="flex items-center gap-3 min-w-0 flex-1">
                    <div class="min-w-[68px] shrink-0">
                      <p class="text-base font-extrabold text-fg tabular-nums">{log.units}u</p>
                      <Badge
                        tone={log.insulinKind === 'basal' ? 'primary' : 'neutral'}
                        class="mt-0.5 text-[10px] capitalize"
                      >
                        {log.insulinKind}
                      </Badge>
                    </div>
                    <div class="min-w-0 flex-1 space-y-0.5">
                      <div class="flex flex-wrap items-center gap-2 text-xs">
                        <span class="font-semibold text-fg">
                          {log.insulinName || INSULIN_KIND_LABELS[log.insulinKind]}
                        </span>
                        <span class="text-muted tabular-nums">
                          {log.logDate} · {log.logTime}
                        </span>
                        {#if log.carbsCoveredG != null}
                          <span class="rounded-full bg-surface-raised border border-border px-2 py-0.5 text-[11px] text-fg tabular-nums">
                            {log.carbsCoveredG}g carbs
                          </span>
                        {/if}
                        {#if log.injectionSite}
                          <span class="text-[11px] text-muted">Site: {log.injectionSite}</span>
                        {/if}
                      </div>
                      {#if log.notes}
                        <p class="text-xs text-muted italic">“{log.notes}”</p>
                      {/if}
                    </div>
                  </div>

                  <button
                    type="button"
                    aria-label="Delete insulin log"
                    disabled={deletingId === log.id}
                    onclick={() => void handleDeleteInsulin(log.id)}
                    class="rounded-lg p-1.5 text-muted hover:bg-danger/10 hover:text-danger transition cursor-pointer disabled:opacity-40 print:hidden"
                  >
                    <Trash2 class="h-4 w-4" />
                  </button>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      </TabsContent>

      <!-- Tab 3: Lab A1C -->
      <TabsContent value="a1c">
        <div class="space-y-4">
          <form
            onsubmit={handleSaveA1c}
            class="rounded-xl border border-border bg-surface-raised/60 p-3.5 space-y-3 print:hidden"
          >
            <p class="text-xs font-bold text-fg flex items-center gap-1.5">
              <FlaskConical class="h-3.5 w-3.5 text-primary" /> Record Lab HbA1c Result
            </p>
            <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              <div class="sm:col-span-2 space-y-1">
                <label for="a1c-pct" class="block text-[11px] font-medium text-muted">A1C (%) *</label>
                <input
                  bind:this={a1cInputEl}
                  id="a1c-pct"
                  type="number"
                  inputmode="decimal"
                  step="0.1"
                  min="3.0"
                  max="20.0"
                  required
                  bind:value={a1cValue}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs font-bold text-fg tabular-nums focus:border-primary focus:outline-none"
                />
              </div>
              <div class="sm:col-span-3 space-y-1">
                <label for="a1c-date" class="block text-[11px] font-medium text-muted">Lab Date *</label>
                <input
                  id="a1c-date"
                  type="date"
                  required
                  bind:value={a1cDate}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-fg tabular-nums focus:border-primary focus:outline-none"
                />
              </div>
              <div class="sm:col-span-3 space-y-1">
                <label for="a1c-lab" class="block text-[11px] font-medium text-muted">Lab / Clinic</label>
                <input
                  id="a1c-lab"
                  type="text"
                  placeholder="Quest, Endo Clinic..."
                  bind:value={a1cLabName}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
                />
              </div>
              <div class="sm:col-span-2 space-y-1">
                <label for="a1c-notes" class="block text-[11px] font-medium text-muted">Notes</label>
                <input
                  id="a1c-notes"
                  type="text"
                  placeholder="Optional"
                  bind:value={a1cNotes}
                  class="h-9 w-full rounded-lg border border-border bg-surface px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
                />
              </div>
              <div class="sm:col-span-2">
                <Button
                  type="submit"
                  size="sm"
                  variant="primary"
                  class="w-full h-9"
                  disabled={!toDraftNumericString(a1cValue) || savingA1c}
                >
                  {savingA1c ? 'Saving...' : 'Save A1C'}
                </Button>
              </div>
            </div>
          </form>

          {#if !dashboard || dashboard.a1cLogs.length === 0}
            <p class="py-6 text-center text-xs text-muted">
              No lab HbA1c results logged yet. Add periodic lab results to compare alongside your estimated GMI.
            </p>
          {:else}
            <div class="divide-y divide-border/70 rounded-xl border border-border bg-surface">
              {#each dashboard.a1cLogs as entry (entry.id)}
                <div class="flex items-center justify-between gap-3 px-3.5 py-3">
                  <div class="flex items-center gap-3 min-w-0">
                    <span class="rounded-xl bg-primary/12 px-3 py-1.5 text-base font-extrabold text-primary tabular-nums">
                      {entry.a1cPct.toFixed(1)}%
                    </span>
                    <div class="min-w-0">
                      <p class="text-xs font-semibold text-fg tabular-nums">
                        {entry.labDate}
                        {#if entry.labName}
                          <span class="font-normal text-muted"> · {entry.labName}</span>
                        {/if}
                      </p>
                      {#if entry.notes}
                        <p class="text-xs text-muted italic truncate">“{entry.notes}”</p>
                      {/if}
                    </div>
                  </div>

                  <button
                    type="button"
                    aria-label="Delete A1C entry"
                    disabled={deletingId === entry.id}
                    onclick={() => void handleDeleteA1c(entry.id)}
                    class="rounded-lg p-1.5 text-muted hover:bg-danger/10 hover:text-danger transition cursor-pointer disabled:opacity-40 print:hidden"
                  >
                    <Trash2 class="h-4 w-4" />
                  </button>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      </TabsContent>

      <!-- Tab 4: Care-Team Reference -->
      <TabsContent value="reference">
        <div class="space-y-4">
          <div class="flex items-start gap-2.5 rounded-xl border border-primary/30 bg-sidebar-accent/45 px-4 py-3 text-xs">
            <Info class="h-4 w-4 shrink-0 text-primary mt-0.5" />
            <p class="text-fg leading-relaxed">
              <strong>Tracking &amp; care-team reference only</strong> — Nomkin never calculates or prescribes insulin doses. Always confirm targets, corrections, and sick-day plans with your endocrinologist or diabetes care team.
            </p>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <div class="rounded-xl border border-border bg-surface-raised/50 p-3.5 space-y-2.5 text-xs">
              <p class="font-bold text-fg flex items-center gap-1.5">
                <Activity class="h-3.5 w-3.5 text-primary" /> Glycemic Targets &amp; Carb Budgets
              </p>
              <dl class="grid grid-cols-2 gap-y-2 gap-x-3">
                <dt class="text-muted">Diabetes Type</dt>
                <dd class="font-semibold text-fg">{DIABETES_TYPE_LABELS[profile.diabetesType]}</dd>

                <dt class="text-muted">Preferred Unit</dt>
                <dd class="font-semibold text-fg">{profile.glucoseUnit}</dd>

                <dt class="text-muted">Target Range (TIR)</dt>
                <dd class="font-semibold text-success tabular-nums">
                  {formatGlucoseValue(profile.targetLowMgDl, displayUnit)}–{formatGlucoseValue(profile.targetHighMgDl, displayUnit)} {displayUnit}
                </dd>

                <dt class="text-muted">Pre-Meal / Post-Meal Upper</dt>
                <dd class="font-semibold text-fg tabular-nums">
                  ≤{formatGlucoseValue(profile.preMealTargetHighMgDl, displayUnit)} / ≤{formatGlucoseValue(profile.postMealTargetHighMgDl, displayUnit)} {displayUnit}
                </dd>

                <dt class="text-muted">Urgent Low / Very High</dt>
                <dd class="font-semibold text-danger tabular-nums">
                  &lt;{formatGlucoseValue(profile.urgentLowMgDl, displayUnit)} / &gt;{formatGlucoseValue(profile.veryHighMgDl, displayUnit)} {displayUnit}
                </dd>

                <dt class="text-muted">Per-Meal Carb Budget</dt>
                <dd class="font-semibold text-fg tabular-nums">
                  {profile.perMealCarbTargetG != null ? `${profile.perMealCarbTargetG}g` : 'Not set'}
                </dd>

                <dt class="text-muted">Snack Carb Budget</dt>
                <dd class="font-semibold text-fg tabular-nums">
                  {profile.snackCarbTargetG != null ? `${profile.snackCarbTargetG}g` : 'Not set'}
                </dd>

                <dt class="text-muted">Max Added Sugar / Day</dt>
                <dd class="font-semibold text-fg tabular-nums">
                  {profile.maxAddedSugarG != null ? `${profile.maxAddedSugarG}g` : 'Not set'}
                </dd>
              </dl>
            </div>

            <div class="rounded-xl border border-border bg-surface-raised/50 p-3.5 space-y-2.5 text-xs">
              <p class="font-bold text-fg flex items-center gap-1.5">
                <HeartPulse class="h-3.5 w-3.5 text-primary" /> Insulins &amp; Care-Team Notes
              </p>
              <dl class="grid grid-cols-2 gap-y-2 gap-x-3">
                <dt class="text-muted">Rapid-Acting Insulin</dt>
                <dd class="font-semibold text-fg">{profile.rapidInsulinName || 'Not specified'}</dd>

                <dt class="text-muted">Basal / Long-Acting</dt>
                <dd class="font-semibold text-fg">{profile.basalInsulinName || 'Not specified'}</dd>

                <dt class="text-muted">Delivery Method</dt>
                <dd class="font-semibold text-fg">
                  {profile.deliveryMethod
                    ? (DELIVERY_METHOD_LABELS[profile.deliveryMethod] ?? profile.deliveryMethod)
                    : 'Not specified'}
                </dd>
              </dl>

              <div class="border-t border-border pt-2.5 space-y-2">
                <div>
                  <p class="text-[11px] font-semibold text-muted flex items-center gap-1">
                    <FileText class="h-3 w-3" /> Care-Team Reference Notes
                  </p>
                  <p class="mt-0.5 text-fg whitespace-pre-wrap leading-relaxed">
                    {profile.careTeamRefNotes || 'No care-team notes saved yet.'}
                  </p>
                </div>

                <div>
                  <p class="text-[11px] font-semibold text-danger flex items-center gap-1">
                    <ShieldAlert class="h-3 w-3" /> Emergency / Glucagon Notes
                  </p>
                  <p class="mt-0.5 text-fg whitespace-pre-wrap leading-relaxed">
                    {profile.emergencyNotes || 'Add glucagon location, endo phone, or emergency instructions in Diabetes Settings.'}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div class="flex justify-end print:hidden">
            <a
              href="/settings/family"
              class="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-4 text-xs font-semibold text-primary-fg shadow-xs hover:brightness-110 transition"
            >
              <Settings class="h-3.5 w-3.5" /> Edit Diabetes Profile in Family Settings
            </a>
          </div>
        </div>
      </TabsContent>
    </Tabs>
  </Card>
</div>
