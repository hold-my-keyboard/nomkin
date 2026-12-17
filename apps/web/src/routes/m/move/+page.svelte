<script lang="ts">
  import { onMount } from 'svelte'
  import { Droplets, Dumbbell, Flame, Footprints, Loader2, Sparkles, Trophy } from '@lucide/svelte'
  import { Badge, Button, Card } from '@meal-plan/ui'
  import { playSfx } from '$lib/client/nomkin-sfx'
  import { appState } from '$lib/client/state.svelte'
  import NomkinPixelSprite from '$lib/components/nomkin/NomkinPixelSprite.svelte'
  import { useMobileShell } from '../_lib/context.svelte'
  import { toLocalDateString } from '../_lib/api'

  const shell = useMobileShell()
  const today = toLocalDateString()

  let loading = $state(true)
  let saving = $state(false)
  let isChild = $state(false)
  let waterMl = $state(0)
  let steps = $state(0)
  let title = $state('')
  let category = $state<'strength' | 'cardio' | 'mobility' | 'sports' | 'walk' | 'hiit' | 'play'>('walk')
  let durationMinutes = $state(25)
  let sessions = $state<
    Array<{
      id: string
      title: string
      category: string
      durationMinutes: number
      workoutDate: string
      sets: Array<{ isPr: boolean }>
    }>
  >([])
  let weeklyMinutes = $state(0)

  async function loadMove() {
    const mid = shell.activeMember?.id
    if (!mid) return
    loading = true
    try {
      const qs = `memberId=${encodeURIComponent(mid)}`
      const [wRes, mRes] = await Promise.all([
        fetch(`/api/workouts?${qs}`),
        fetch(`/api/metrics?${qs}`),
      ])
      if (wRes.ok) {
        const d = await wRes.json()
        sessions = d.sessions ?? []
        weeklyMinutes = d.weeklySummary?.totalMinutes ?? 0
        isChild = Boolean(d.isChild)
      }
      if (mRes.ok) {
        const d = await mRes.json()
        waterMl = d.todayMetric?.waterMl ?? 0
        steps = d.todayMetric?.steps ?? 0
      }
    } finally {
      loading = false
    }
  }

  $effect(() => {
    void shell.activeMember?.id
    void loadMove()
  })

  onMount(() => {
    void loadMove()
  })

  async function quickLog(presetTitle: string, presetCat: typeof category, presetMin: number) {
    if (!shell.activeMember?.id || saving) return
    saving = true
    try {
      const res = await fetch('/api/workouts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId: shell.activeMember.id,
          workoutDate: today,
          title: presetTitle,
          category: presetCat,
          durationMinutes: presetMin,
        }),
      })
      const data = await res.json()
      if (res.ok && data.ok) {
        playSfx('complete')
        appState.pushToast(`Logged "${presetTitle}" (+${data.xpAwarded ?? 30} XP)`, 'success', 2400)
        await loadMove()
      }
    } finally {
      saving = false
    }
  }

  async function submitCustom(e: Event) {
    e.preventDefault()
    if (!title.trim()) return
    await quickLog(title.trim(), category, Number(durationMinutes) || 20)
    title = ''
  }

  async function saveMetric(patch: { waterMl?: number; steps?: number }) {
    if (!shell.activeMember?.id) return
    const nextW = patch.waterMl ?? waterMl
    const nextS = patch.steps ?? steps
    waterMl = nextW
    steps = nextS
    const res = await fetch('/api/metrics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberId: shell.activeMember.id,
        metricDate: today,
        waterMl: nextW,
        steps: nextS,
      }),
    })
    if (res.ok) {
      playSfx('tap')
      appState.pushToast('Saved!', 'success', 1600)
    }
  }
</script>

<div class="p-3.5 space-y-3.5">
  <Card>
    <div class="flex items-center justify-between gap-3">
      <div class="flex items-center gap-2.5">
        <div class="nomkin-anim-workout">
          <NomkinPixelSprite staff="coach" mood="workout" size="sm" />
        </div>
        <div>
          <h1 class="text-sm font-extrabold text-fg">Bolt · Move HQ</h1>
          <p class="text-[11px] text-muted tabular-nums">
            {weeklyMinutes} min active last 7d
          </p>
        </div>
      </div>
      <Badge tone="warning"><Flame class="h-3 w-3" /> +30 XP</Badge>
    </div>

    <div class="mt-3 flex flex-wrap gap-1.5">
      <button
        type="button"
        disabled={saving}
        onclick={() => void quickLog('20m Brisk Walk', 'walk', 20)}
        class="rounded-full border border-border bg-surface-raised px-3 py-1 text-xs font-semibold text-fg hover:border-primary"
      >
        + 20m Walk
      </button>
      <button
        type="button"
        disabled={saving}
        onclick={() => void quickLog('15m Mobility Flow', 'mobility', 15)}
        class="rounded-full border border-border bg-surface-raised px-3 py-1 text-xs font-semibold text-fg hover:border-primary"
      >
        + 15m Mobility
      </button>
      <button
        type="button"
        disabled={saving}
        onclick={() => void quickLog(isChild ? '30m Active Play' : '30m Strength', isChild ? 'play' : 'strength', 30)}
        class="rounded-full border border-border bg-surface-raised px-3 py-1 text-xs font-semibold text-fg hover:border-primary"
      >
        + {isChild ? '30m Play' : '30m Strength'}
      </button>
    </div>
  </Card>

  <Card title="Hydration & Steps">
    <div class="space-y-3">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-bold text-fg flex items-center gap-1.5">
          <Droplets class="h-4 w-4 text-xp" /> <span class="tabular-nums">{waterMl} ml</span>
        </span>
        <div class="flex gap-1.5">
          <Button size="sm" variant="secondary" onclick={() => void saveMetric({ waterMl: waterMl + 250 })}>+250ml</Button>
          <Button size="sm" variant="secondary" onclick={() => void saveMetric({ waterMl: waterMl + 500 })}>+500ml</Button>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <Footprints class="h-4 w-4 text-primary shrink-0" />
        <input
          type="number"
          min="0"
          step="500"
          bind:value={steps}
          aria-label="Daily steps"
          class="h-8 flex-1 rounded-lg border border-input bg-surface-raised px-2.5 text-xs font-bold tabular-nums text-fg"
        />
        <Button size="sm" variant="primary" onclick={() => void saveMetric({ steps })}>Save Steps</Button>
      </div>
    </div>
  </Card>

  <Card title="Custom Session">
    <form onsubmit={submitCustom} class="space-y-2">
      <input
        type="text"
        required
        bind:value={title}
        placeholder="Session title (e.g. Kettlebell circuit)"
        class="h-9 w-full rounded-lg border border-input bg-surface-raised px-3 text-xs text-fg"
      />
      <div class="flex gap-2">
        <select bind:value={category} class="h-9 flex-1 rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg">
          <option value="walk">Walk</option>
          <option value="strength">Strength</option>
          <option value="cardio">Cardio</option>
          <option value="mobility">Mobility</option>
          <option value="sports">Sports</option>
          {#if !isChild}<option value="hiit">HIIT</option>{/if}
          <option value="play">Active Play</option>
        </select>
        <input
          type="number"
          min="1"
          max="400"
          bind:value={durationMinutes}
          class="h-9 w-20 rounded-lg border border-input bg-surface-raised px-2 text-xs tabular-nums text-fg"
        />
        <Button type="submit" size="sm" variant="primary" disabled={saving}>
          {#if saving}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Dumbbell class="h-3.5 w-3.5" />{/if}
          Log
        </Button>
      </div>
    </form>
  </Card>

  <Card title="Recent Movement">
    {#if loading}
      <div class="py-4 flex justify-center text-xs text-muted">Loading…</div>
    {:else if sessions.length === 0}
      <div class="py-4 text-center text-xs text-muted space-y-1">
        <Sparkles class="h-5 w-5 mx-auto text-primary/70" />
        <p>Tap a quick preset above to start your streak!</p>
      </div>
    {:else}
      <div class="space-y-1.5">
        {#each sessions.slice(0, 8) as s (s.id)}
          <div class="flex items-center justify-between rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs">
            <div class="min-w-0">
              <p class="font-bold text-fg truncate">{s.title}</p>
              <p class="text-[10px] text-muted">{s.workoutDate} · {s.category}</p>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              {#if s.sets?.some((st) => st.isPr)}
                <Badge tone="warning"><Trophy class="h-3 w-3" /> PR</Badge>
              {/if}
              <span class="font-bold tabular-nums text-fg">{s.durationMinutes}m</span>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </Card>
</div>
