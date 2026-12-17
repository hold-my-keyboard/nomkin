<script lang="ts">
  import { onMount } from 'svelte'
  import {
    Activity,
    Droplets,
    Dumbbell,
    Flame,
    Footprints,
    HeartPulse,
    Loader2,
    MessageCircle,
    Moon,
    Plus,
    Sparkles,
    Trash2,
    Trophy,
    Zap,
  } from '@lucide/svelte'
  import { Badge, Button, Card } from '@meal-plan/ui'
  import { playSfx } from '$lib/client/nomkin-sfx'
  import { appState, todayIso } from '$lib/client/state.svelte'
  import NomkinPixelSprite from '$lib/components/nomkin/NomkinPixelSprite.svelte'

  interface WorkoutSetDTO {
    id: string
    exerciseName: string
    reps: number | null
    weightKg: number | null
    durationSec: number | null
    distanceMeters: number | null
    isPr: boolean
  }

  interface WorkoutSessionDTO {
    id: string
    workoutDate: string
    title: string
    category: string
    durationMinutes: number
    rpe: number | null
    caloriesBurnedEst: number | null
    notes: string | null
    sets: WorkoutSetDTO[]
  }

  interface ExerciseCatalogItem {
    id: string
    slug: string
    name: string
    category: string
    muscleGroup: string
    equipment: string
    metValue: number
    kidFriendly: boolean
  }

  interface WeeklySummaryDTO {
    totalSessions: number
    totalMinutes: number
    activeDays: number
    totalCaloriesBurned: number | null
  }

  interface BodyMetricDTO {
    waterMl: number | null
    steps: number | null
    sleepMinutes: number | null
    energyScore: number | null
    moodScore: number | null
  }

  let loading = $state(true)
  let saving = $state(false)
  let savingMetric = $state(false)
  let sessions = $state<WorkoutSessionDTO[]>([])
  let weeklySummary = $state<WeeklySummaryDTO>({
    totalSessions: 0,
    totalMinutes: 0,
    activeDays: 0,
    totalCaloriesBurned: null,
  })
  let exercises = $state<ExerciseCatalogItem[]>([])
  let todayMetric = $state<BodyMetricDTO | null>(null)
  let isChild = $state(false)

  // Quick logger state
  let title = $state('')
  let category = $state<'strength' | 'cardio' | 'mobility' | 'sports' | 'walk' | 'hiit' | 'play'>('strength')
  let durationMinutes = $state(30)
  let rpe = $state<number | null>(7)
  let notes = $state('')
  let sets = $state<Array<{ exerciseName: string; reps: string; weightKg: string; durationSec: string }>>([
    { exerciseName: '', reps: '8', weightKg: '', durationSec: '' },
  ])

  // Check-in metrics state
  let waterInput = $state(0)
  let stepsInput = $state(0)
  let sleepHoursInput = $state(7.5)
  let energyScore = $state(4)

  const presets: Array<{
    label: string
    title: string
    category: typeof category
    minutes: number
    kidOk: boolean
  }> = [
    { label: 'Full-Body Strength', title: 'Full-Body Strength', category: 'strength', minutes: 35, kidOk: false },
    { label: '20m Brisk Walk', title: 'Brisk Walk', category: 'walk', minutes: 20, kidOk: true },
    { label: '15m Desk Mobility', title: 'Mobility & Stretch Reset', category: 'mobility', minutes: 15, kidOk: true },
    { label: 'Quick 15m HIIT', title: 'Quick 15m Circuit', category: 'hiit', minutes: 15, kidOk: false },
    { label: 'Active Family Play', title: 'Family Park / Play Time', category: 'play', minutes: 30, kidOk: true },
  ]

  async function loadAll() {
    const memberId = appState.activeMember?.id
    if (!memberId) return
    loading = true
    try {
      const qs = `memberId=${encodeURIComponent(memberId)}`
      const [wRes, mRes, exRes] = await Promise.all([
        fetch(`/api/workouts?${qs}`),
        fetch(`/api/metrics?${qs}`),
        fetch(`/api/workouts/exercises?limit=60${appState.isKidProfile ? '&kidFriendly=true' : ''}`),
      ])
      if (wRes.ok) {
        const d = await wRes.json()
        sessions = d.sessions ?? []
        weeklySummary = d.weeklySummary ?? weeklySummary
        isChild = Boolean(d.isChild)
      }
      if (mRes.ok) {
        const d = await mRes.json()
        todayMetric = d.todayMetric ?? null
        waterInput = todayMetric?.waterMl ?? 0
        stepsInput = todayMetric?.steps ?? 0
        sleepHoursInput = todayMetric?.sleepMinutes ? Math.round((todayMetric.sleepMinutes / 60) * 10) / 10 : 7.5
        energyScore = todayMetric?.energyScore ?? 4
      }
      if (exRes.ok) {
        const d = await exRes.json()
        exercises = d.exercises ?? []
      }
    } catch {
      appState.pushToast('Could not load movement data', 'warning')
    } finally {
      loading = false
    }
  }

  $effect(() => {
    void appState.activeMember?.id
    void loadAll()
  })

  onMount(() => {
    void loadAll()
  })

  function addSetRow() {
    sets = [...sets, { exerciseName: sets[sets.length - 1]?.exerciseName ?? '', reps: '8', weightKg: '', durationSec: '' }]
  }

  function removeSetRow(idx: number) {
    sets = sets.filter((_, i) => i !== idx)
  }

  function applyPreset(p: (typeof presets)[number]) {
    title = p.title
    category = p.category
    durationMinutes = p.minutes
  }

  async function submitWorkout(e: Event) {
    e.preventDefault()
    if (!title.trim() || !appState.activeMember?.id) return
    saving = true
    try {
      const cleanSets = sets
        .filter((s) => s.exerciseName.trim())
        .map((s) => ({
          exerciseName: s.exerciseName.trim(),
          reps: s.reps ? Number(s.reps) : null,
          weightKg: s.weightKg ? Number(s.weightKg) : null,
          durationSec: s.durationSec ? Number(s.durationSec) : null,
        }))

      const res = await fetch('/api/workouts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId: appState.activeMember.id,
          workoutDate: todayIso(),
          title: title.trim(),
          category,
          durationMinutes: Number(durationMinutes) || 20,
          rpe: rpe ? Number(rpe) : null,
          notes: notes.trim() || null,
          sets: cleanSets,
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) {
        appState.pushToast(data.error ?? 'Failed to save workout', 'danger')
        return
      }
      playSfx(data.prCount > 0 ? 'pr' : 'complete')
      appState.pushToast(
        data.prCount > 0
          ? `New PR hit! +${data.xpAwarded ?? 40} XP earned!`
          : `Logged "${title.trim()}" (+${data.xpAwarded ?? 30} XP)`,
        'success',
      )
      title = ''
      notes = ''
      sets = [{ exerciseName: '', reps: '8', weightKg: '', durationSec: '' }]
      await loadAll()
    } catch {
      appState.pushToast('Could not save workout', 'danger')
    } finally {
      saving = false
    }
  }

  async function quickAddWater(deltaMl: number) {
    if (!appState.activeMember?.id) return
    const nextWater = Math.max(0, Math.min(10000, waterInput + deltaMl))
    waterInput = nextWater
    await saveMetrics({ waterMl: nextWater })
  }

  async function saveMetrics(override?: Partial<{ waterMl: number; steps: number; sleepMinutes: number; energyScore: number }>) {
    if (!appState.activeMember?.id) return
    savingMetric = true
    try {
      const res = await fetch('/api/metrics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId: appState.activeMember.id,
          metricDate: todayIso(),
          waterMl: override?.waterMl ?? waterInput,
          steps: override?.steps ?? stepsInput,
          sleepMinutes: override?.sleepMinutes ?? Math.round((Number(sleepHoursInput) || 7.5) * 60),
          energyScore: override?.energyScore ?? energyScore,
        }),
      })
      if (res.ok) {
        playSfx('tap')
        appState.pushToast('Daily recovery & hydration updated!', 'success', 2000)
      }
    } finally {
      savingMetric = false
    }
  }

  async function deleteSession(id: string) {
    const res = await fetch(`/api/workouts/${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (res.ok) {
      sessions = sessions.filter((s) => s.id !== id)
      appState.pushToast('Workout removed', 'info', 2000)
      await loadAll()
    }
  }

  const visiblePresets = $derived(isChild ? presets.filter((p) => p.kidOk) : presets)
</script>

<div class="space-y-5">
  <!-- Bolt Coach Header Banner -->
  <section data-crew-anchor="workouts" class="relative overflow-hidden rounded-2xl border border-border bg-surface p-5 nk-card">
    <div class="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
      <div class="flex items-center gap-3.5">
        <div class="nomkin-anim-workout shrink-0 rounded-2xl border border-streak/30 bg-surface-raised p-2">
          <NomkinPixelSprite staff="coach" mood="workout" size="md" />
        </div>
        <div>
          <div class="flex flex-wrap items-center gap-2">
            <h1 class="text-lg font-extrabold tracking-tight text-fg">Move & Exercise</h1>
            <Badge tone="warning">Bolt · Movement Coach</Badge>
            {#if isChild}
              <Badge tone="success">Growth & Play Mode</Badge>
            {/if}
          </div>
          <p class="mt-0.5 text-xs text-muted">
            {isChild
              ? 'Fun movement, sports skills, playground time, and hydration — celebrate active days!'
              : 'Log strength sets, cardio, walks, PRs, and recovery check-ins cleanly.'}
          </p>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <a
          href="/chat?agent=fitness-coach"
          class="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-3.5 text-xs font-bold text-primary-fg hover:brightness-110 transition nk-bevel-primary"
        >
          <MessageCircle class="h-3.5 w-3.5" /> Ask Bolt for a Workout
        </a>
      </div>
    </div>

    <!-- 7-Day Movement Stats Row (Strictly hides calorie burn for kids!) -->
    <div class="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
      <div class="rounded-xl border border-border bg-surface-raised p-3">
        <p class="text-[11px] font-medium text-muted flex items-center gap-1">
          <Activity class="h-3.5 w-3.5 text-primary" /> Sessions (7d)
        </p>
        <p class="mt-1 text-xl font-extrabold text-fg tabular-nums">{weeklySummary.totalSessions}</p>
      </div>
      <div class="rounded-xl border border-border bg-surface-raised p-3">
        <p class="text-[11px] font-medium text-muted flex items-center gap-1">
          <Zap class="h-3.5 w-3.5 text-gold" /> Active Minutes
        </p>
        <p class="mt-1 text-xl font-extrabold text-fg tabular-nums">{weeklySummary.totalMinutes} min</p>
      </div>
      <div class="rounded-xl border border-border bg-surface-raised p-3">
        <p class="text-[11px] font-medium text-muted flex items-center gap-1">
          <Flame class="h-3.5 w-3.5 text-streak" /> Active Days
        </p>
        <p class="mt-1 text-xl font-extrabold text-fg tabular-nums">{weeklySummary.activeDays} / 7</p>
      </div>
      <div class="rounded-xl border border-border bg-surface-raised p-3">
        {#if !isChild}
          <p class="text-[11px] font-medium text-muted flex items-center gap-1">
            <HeartPulse class="h-3.5 w-3.5 text-xp" /> Est. Burn (7d)
          </p>
          <p class="mt-1 text-xl font-extrabold text-fg tabular-nums">
            {weeklySummary.totalCaloriesBurned != null ? `${weeklySummary.totalCaloriesBurned} kcal` : '—'}
          </p>
        {:else}
          <p class="text-[11px] font-medium text-muted flex items-center gap-1">
            <Droplets class="h-3.5 w-3.5 text-xp" /> Hydration Today
          </p>
          <p class="mt-1 text-xl font-extrabold text-fg tabular-nums">{waterInput} ml</p>
        {/if}
      </div>
    </div>
  </section>

  <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
    <!-- Left: Log Workout + Presets -->
    <div class="xl:col-span-7 space-y-4">
      <Card title="Log Movement Session" subtitle="Start from a preset or log sets with automatic PR detection">
        <div class="flex flex-wrap gap-1.5 mb-3">
          {#each visiblePresets as p (p.label)}
            <button
              type="button"
              onclick={() => applyPreset(p)}
              class="rounded-lg border border-border bg-surface-raised px-2.5 py-1 text-[11px] font-semibold text-fg hover:border-primary/50 hover:bg-hover transition cursor-pointer"
            >
              + {p.label}
            </button>
          {/each}
        </div>

        <form onsubmit={submitWorkout} class="space-y-3">
          <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
            <input
              type="text"
              required
              bind:value={title}
              placeholder="Workout title (e.g. Upper Push, Evening Walk, Soccer)"
              class="sm:col-span-6 h-9 rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
            />
            <select
              bind:value={category}
              aria-label="Workout category"
              class="sm:col-span-3 h-9 rounded-lg border border-input bg-surface-raised px-2.5 text-xs font-medium text-fg"
            >
              <option value="strength">Strength</option>
              <option value="walk">Walk</option>
              <option value="cardio">Cardio</option>
              <option value="mobility">Mobility</option>
              <option value="sports">Sports</option>
              {#if !isChild}<option value="hiit">HIIT</option>{/if}
              <option value="play">Active Play</option>
            </select>
            <div class="sm:col-span-3 flex items-center gap-1.5">
              <input
                type="number"
                min="1"
                max="600"
                bind:value={durationMinutes}
                aria-label="Duration minutes"
                class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-sm tabular-nums text-fg"
              />
              <span class="text-xs text-muted shrink-0">min</span>
            </div>
          </div>

          <!-- Sets Builder -->
          <div class="rounded-xl border border-border bg-surface-raised/60 p-3 space-y-2">
            <div class="flex items-center justify-between">
              <p class="text-xs font-bold text-fg">Exercises / Sets (optional)</p>
              <button
                type="button"
                onclick={addSetRow}
                class="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline cursor-pointer"
              >
                <Plus class="h-3 w-3" /> Add Set
              </button>
            </div>

            <datalist id="exercise-catalog-list">
              {#each exercises as ex (ex.id)}
                <option value={ex.name}></option>
              {/each}
            </datalist>

            {#each sets as row, idx (idx)}
              <div class="grid grid-cols-12 gap-1.5 items-center">
                <input
                  type="text"
                  list="exercise-catalog-list"
                  bind:value={row.exerciseName}
                  placeholder="Exercise name"
                  class="col-span-12 sm:col-span-5 h-8 rounded-lg border border-input bg-surface px-2.5 text-xs text-fg"
                />
                <input
                  type="number"
                  min="0"
                  bind:value={row.reps}
                  placeholder="Reps"
                  class="col-span-4 sm:col-span-2 h-8 rounded-lg border border-input bg-surface px-2 text-xs text-fg tabular-nums"
                />
                {#if !isChild}
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    bind:value={row.weightKg}
                    placeholder="kg"
                    class="col-span-4 sm:col-span-2 h-8 rounded-lg border border-input bg-surface px-2 text-xs text-fg tabular-nums"
                  />
                {/if}
                <input
                  type="number"
                  min="0"
                  bind:value={row.durationSec}
                  placeholder="sec"
                  class="col-span-3 sm:col-span-2 h-8 rounded-lg border border-input bg-surface px-2 text-xs text-fg tabular-nums"
                />
                {#if sets.length > 1}
                  <button
                    type="button"
                    onclick={() => removeSetRow(idx)}
                    aria-label="Remove set"
                    class="col-span-1 inline-flex h-8 items-center justify-center rounded-lg text-muted hover:text-danger cursor-pointer"
                  >
                    <Trash2 class="h-3.5 w-3.5" />
                  </button>
                {/if}
              </div>
            {/each}
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
            <label class="inline-flex items-center gap-2 text-xs text-muted">
              <span>RPE Effort (1–10):</span>
              <input
                type="number"
                min="1"
                max="10"
                bind:value={rpe}
                class="h-8 w-14 rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg tabular-nums"
              />
            </label>
            <Button type="submit" size="sm" variant="primary" disabled={saving}>
              {#if saving}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Dumbbell class="h-3.5 w-3.5" />{/if}
              Save Session (+30 XP)
            </Button>
          </div>
        </form>
      </Card>

      <!-- Recent Workouts Feed -->
      <Card title="Recent Sessions" subtitle="PR sets light up automatically">
        {#if loading}
          <div class="py-8 flex items-center justify-center gap-2 text-xs text-muted">
            <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading sessions…
          </div>
        {:else if sessions.length === 0}
          <div class="py-8 text-center space-y-2">
            <Sparkles class="h-7 w-7 mx-auto text-primary/70" />
            <p class="text-xs text-muted">No sessions logged yet this week — log one above or chat with Bolt!</p>
          </div>
        {:else}
          <div class="space-y-2.5">
            {#each sessions as s (s.id)}
              <div class="rounded-xl border border-border bg-surface-raised p-3">
                <div class="flex items-start justify-between gap-2">
                  <div>
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="text-sm font-bold text-fg">{s.title}</span>
                      <Badge tone="neutral">{s.category}</Badge>
                      {#if s.sets.some((st) => st.isPr)}
                        <Badge tone="warning"><Trophy class="h-3 w-3" /> PR</Badge>
                      {/if}
                    </div>
                    <p class="mt-0.5 text-[11px] text-muted tabular-nums">
                      {s.workoutDate} · {s.durationMinutes} min
                      {#if !isChild && s.caloriesBurnedEst} · ~{s.caloriesBurnedEst} kcal{/if}
                    </p>
                  </div>
                  <button
                    type="button"
                    onclick={() => deleteSession(s.id)}
                    aria-label="Delete workout"
                    class="rounded-md p-1 text-muted hover:bg-hover hover:text-danger cursor-pointer"
                  >
                    <Trash2 class="h-3.5 w-3.5" />
                  </button>
                </div>
                {#if s.sets.length > 0}
                  <div class="mt-2 flex flex-wrap gap-1.5">
                    {#each s.sets as st (st.id)}
                      <span
                        class={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] ${
                          st.isPr
                            ? 'border-gold/50 bg-gold/10 font-semibold text-gold'
                            : 'border-border bg-surface text-fg/90'
                        }`}
                      >
                        {st.exerciseName}
                        {#if st.reps} · {st.reps} reps{/if}
                        {#if !isChild && st.weightKg} @ {st.weightKg}kg{/if}
                        {#if st.durationSec} · {st.durationSec}s{/if}
                        {#if st.isPr}★{/if}
                      </span>
                    {/each}
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      </Card>
    </div>

    <!-- Right: Hydration, Steps, Sleep & Energy Check-in -->
    <div class="xl:col-span-5 space-y-4">
      <Card title="Hydration & Recovery Pulse" subtitle="Quick daily check-in for energy, sleep & hydration">
        <div class="space-y-4">
          <div class="rounded-xl border border-border bg-surface-raised p-3.5 space-y-2.5">
            <div class="flex items-center justify-between">
              <span class="text-xs font-bold text-fg flex items-center gap-1.5">
                <Droplets class="h-4 w-4 text-xp" /> Water Intake
              </span>
              <span class="text-sm font-extrabold text-xp tabular-nums">{waterInput} ml</span>
            </div>
            <div class="h-2 w-full overflow-hidden rounded-full bg-border/60">
              <div
                class="h-full rounded-full bg-xp transition-[width] duration-300"
                style={`width:${Math.min(100, Math.round((waterInput / 2500) * 100))}%`}
              ></div>
            </div>
            <div class="flex flex-wrap gap-1.5">
              <Button size="sm" variant="secondary" onclick={() => void quickAddWater(250)}>+250 ml</Button>
              <Button size="sm" variant="secondary" onclick={() => void quickAddWater(500)}>+500 ml</Button>
              <Button size="sm" variant="outline" onclick={() => void quickAddWater(750)}>+750 ml Bottle</Button>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-2.5">
            <label class="rounded-xl border border-border bg-surface-raised p-3 space-y-1">
              <span class="text-[11px] font-medium text-muted flex items-center gap-1">
                <Footprints class="h-3.5 w-3.5 text-primary" /> Steps Today
              </span>
              <input
                type="number"
                min="0"
                step="250"
                bind:value={stepsInput}
                class="h-8 w-full rounded-lg border border-input bg-surface px-2.5 text-sm font-bold tabular-nums text-fg"
              />
            </label>
            <label class="rounded-xl border border-border bg-surface-raised p-3 space-y-1">
              <span class="text-[11px] font-medium text-muted flex items-center gap-1">
                <Moon class="h-3.5 w-3.5 text-level" /> Sleep (hrs)
              </span>
              <input
                type="number"
                min="0"
                max="16"
                step="0.5"
                bind:value={sleepHoursInput}
                class="h-8 w-full rounded-lg border border-input bg-surface px-2.5 text-sm font-bold tabular-nums text-fg"
              />
            </label>
          </div>

          <div class="space-y-1.5">
            <p class="text-[11px] font-medium text-muted">Energy Check-In (1–5)</p>
            <div class="flex gap-1.5">
              {#each [1, 2, 3, 4, 5] as lvl (lvl)}
                <button
                  type="button"
                  onclick={() => (energyScore = lvl)}
                  class={`flex-1 h-8 rounded-lg border text-xs font-bold transition cursor-pointer ${
                    energyScore === lvl
                      ? 'border-primary bg-primary text-primary-fg'
                      : 'border-border bg-surface-raised text-fg hover:bg-hover'
                  }`}
                >
                  {lvl}
                </button>
              {/each}
            </div>
          </div>

          <Button size="sm" variant="primary" class="w-full" disabled={savingMetric} onclick={() => void saveMetrics()}>
            {#if savingMetric}<Loader2 class="h-3.5 w-3.5 animate-spin" />{/if}
            Save Recovery Check-In
          </Button>
        </div>
      </Card>
    </div>
  </div>
</div>
