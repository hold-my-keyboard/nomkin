<script lang="ts">
  import { onMount } from 'svelte'
  import {
    Check,
    CheckSquare,
    Flame,
    ListChecks,
    Loader2,
    MessageCircle,
    Plus,
    Sparkles,
    Trash2,
  } from '@lucide/svelte'
  import { Badge, Button, Card } from '@meal-plan/ui'
  import { playSfx } from '$lib/client/nomkin-sfx'
  import { appState, todayIso } from '$lib/client/state.svelte'
  import NomkinPixelSprite from '$lib/components/nomkin/NomkinPixelSprite.svelte'

  interface HabitDTO {
    id: string
    title: string
    category: string
    cadence: string
    autoRuleType: string | null
    autoRuleThreshold: number | null
    xpValue: number
    isFamilyShared: boolean
    completedToday: boolean
    autoCompletedToday: boolean
    streak: {
      currentStreak: number
      longestStreak: number
      graceUsed: boolean
    }
  }

  interface ChecklistItemDTO {
    id: string
    title: string
    checked: boolean
    xpValue: number
  }

  interface ChecklistDTO {
    id: string
    title: string
    kind: string
    items: ChecklistItemDTO[]
    progress: { completed: number; total: number; pct: number }
  }

  let loading = $state(true)
  let habits = $state<HabitDTO[]>([])
  let lists = $state<ChecklistDTO[]>([])
  let isChild = $state(false)

  // New Habit form
  let newHabitTitle = $state('')
  let newHabitCategory = $state<'nutrition' | 'movement' | 'hydration' | 'sleep' | 'mindfulness' | 'chore' | 'custom'>('hydration')
  let newHabitRule = $state<'' | 'log_meals' | 'hit_protein' | 'hit_fiber' | 'workout_minutes' | 'water_ml'>('')
  let newHabitThreshold = $state(2)
  let addingHabit = $state(false)

  // New Checklist form
  let newListTitle = $state('')
  let newListKind = $state<'daily' | 'prep' | 'packing' | 'chore' | 'custom'>('daily')
  let addingList = $state(false)
  let newItemInputs = $state<Record<string, string>>({})

  async function loadAll() {
    const memberId = appState.activeMember?.id
    if (!memberId) return
    loading = true
    try {
      const qs = `memberId=${encodeURIComponent(memberId)}`
      const [hRes, cRes] = await Promise.all([
        fetch(`/api/habits?${qs}`),
        fetch(`/api/checklists?${qs}`),
      ])
      if (hRes.ok) {
        const d = await hRes.json()
        habits = d.habits ?? []
        isChild = Boolean(d.isChild)
      }
      if (cRes.ok) {
        const d = await cRes.json()
        lists = d.checklists ?? []
      }
    } catch {
      appState.pushToast('Could not load quests and habits', 'warning')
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

  async function toggleHabit(h: HabitDTO) {
    if (!appState.activeMember?.id) return
    const res = await fetch(`/api/habits/${encodeURIComponent(h.id)}/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId: appState.activeMember.id, date: todayIso() }),
    })
    const data = await res.json()
    if (res.ok && data.ok) {
      if (data.completed) {
        playSfx('complete')
        appState.pushToast(`Checked off "${h.title}" (+${data.xpAwarded || h.xpValue} XP)`, 'success', 2400)
      }
      await loadAll()
    }
  }

  async function createHabit(e: Event) {
    e.preventDefault()
    if (!newHabitTitle.trim() || !appState.activeMember?.id) return
    addingHabit = true
    try {
      const res = await fetch('/api/habits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId: appState.activeMember.id,
          title: newHabitTitle.trim(),
          category: newHabitCategory,
          autoRuleType: newHabitRule || null,
          autoRuleThreshold: newHabitRule ? Number(newHabitThreshold) || 1 : null,
        }),
      })
      if (res.ok) {
        newHabitTitle = ''
        newHabitRule = ''
        playSfx('tap')
        await loadAll()
      }
    } finally {
      addingHabit = false
    }
  }

  async function deleteHabit(id: string) {
    const res = await fetch(`/api/habits/${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (res.ok) {
      habits = habits.filter((h) => h.id !== id)
    }
  }

  async function createChecklist(e: Event) {
    e.preventDefault()
    if (!newListTitle.trim() || !appState.activeMember?.id) return
    addingList = true
    try {
      const res = await fetch('/api/checklists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId: appState.activeMember.id,
          title: newListTitle.trim(),
          kind: newListKind,
        }),
      })
      if (res.ok) {
        newListTitle = ''
        playSfx('tap')
        await loadAll()
      }
    } finally {
      addingList = false
    }
  }

  async function addChecklistItem(listId: string, e: Event) {
    e.preventDefault()
    const title = (newItemInputs[listId] ?? '').trim()
    if (!title) return
    const res = await fetch(`/api/checklists/${encodeURIComponent(listId)}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    })
    if (res.ok) {
      newItemInputs = { ...newItemInputs, [listId]: '' }
      playSfx('tap')
      await loadAll()
    }
  }

  async function toggleChecklistItem(listId: string, item: ChecklistItemDTO) {
    const res = await fetch(
      `/api/checklists/${encodeURIComponent(listId)}/items/${encodeURIComponent(item.id)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          checked: !item.checked,
          memberId: appState.activeMember?.id,
        }),
      },
    )
    const data = await res.json()
    if (res.ok && data.ok) {
      if (!item.checked) {
        playSfx('complete')
        if (data.xpAwarded > 0) {
          appState.pushToast(`+${data.xpAwarded} XP for "${item.title}"`, 'success', 2000)
        }
      }
      await loadAll()
    }
  }

  async function deleteChecklist(listId: string) {
    const res = await fetch(`/api/checklists/${encodeURIComponent(listId)}`, { method: 'DELETE' })
    if (res.ok) {
      lists = lists.filter((l) => l.id !== listId)
    }
  }

  const completedHabitsCount = $derived(habits.filter((h) => h.completedToday).length)
</script>

<div class="space-y-5">
  <!-- Tally Quests & Habits Header -->
  <section data-crew-anchor="quests" class="rounded-2xl border border-border bg-surface p-5 nk-card">
    <div class="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
      <div class="flex items-center gap-3.5">
        <div class="nomkin-anim-dance shrink-0 rounded-2xl border border-level/30 bg-surface-raised p-2">
          <NomkinPixelSprite staff="keeper" mood="dance" size="md" />
        </div>
        <div>
          <div class="flex flex-wrap items-center gap-2">
            <h1 class="text-lg font-extrabold tracking-tight text-fg">Quests, Routines & Habits</h1>
            <Badge tone="primary">Tally · Quest Keeper</Badge>
            {#if habits.length > 0}
              <Badge tone="success">{completedHabitsCount}/{habits.length} done today</Badge>
            {/if}
          </div>
          <p class="mt-0.5 text-xs text-muted">
            Compassionate streaks with built-in rest-day grace protection, Auto-Habits, and family checklist boards.
          </p>
        </div>
      </div>

      <a
        href="/chat?agent=quest-keeper"
        class="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-3.5 text-xs font-bold text-primary-fg hover:brightness-110 transition nk-bevel-primary"
      >
        <MessageCircle class="h-3.5 w-3.5" /> Plan Routines with Tally
      </a>
    </div>
  </section>

  <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
    <!-- Left Column: Daily Habits & Auto-Habits -->
    <div class="xl:col-span-5 space-y-4">
      <Card title="Today’s Habits" subtitle="1 tap to complete — Auto-Habits trigger automatically from your logs">
        {#if loading}
          <div class="py-8 flex items-center justify-center gap-2 text-xs text-muted">
            <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading habits…
          </div>
        {:else if habits.length === 0}
          <div class="py-6 text-center space-y-1.5">
            <Sparkles class="h-7 w-7 mx-auto text-primary/70" />
            <p class="text-xs text-muted">Create your first habit below (or try an Auto-Habit!).</p>
          </div>
        {:else}
          <div class="space-y-2">
            {#each habits as h (h.id)}
              <div
                class={`flex items-center justify-between gap-2.5 rounded-xl border p-2.5 transition ${
                  h.completedToday
                    ? 'border-success/45 bg-success/10'
                    : 'border-border bg-surface-raised'
                }`}
              >
                <button
                  type="button"
                  onclick={() => void toggleHabit(h)}
                  class="flex flex-1 items-center gap-2.5 text-left min-w-0 cursor-pointer"
                >
                  <span
                    class={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border transition ${
                      h.completedToday
                        ? 'border-success bg-success text-primary-fg'
                        : 'border-input bg-surface text-transparent hover:border-primary'
                    }`}
                  >
                    <Check class="h-3.5 w-3.5" />
                  </span>
                  <div class="min-w-0 flex-1">
                    <p class={`text-xs font-bold truncate ${h.completedToday ? 'line-through text-muted' : 'text-fg'}`}>
                      {h.title}
                    </p>
                    <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted">
                      <span class="inline-flex items-center gap-0.5 font-semibold text-streak tabular-nums">
                        <Flame class="h-3 w-3" /> {h.streak.currentStreak}d
                      </span>
                      <span>· +{h.xpValue} XP</span>
                      {#if h.autoCompletedToday}
                        <Badge tone="success">Auto</Badge>
                      {:else if h.autoRuleType}
                        <Badge tone="neutral">Auto-Rule</Badge>
                      {/if}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onclick={() => void deleteHabit(h.id)}
                  aria-label="Delete habit"
                  class="rounded-md p-1 text-muted hover:text-danger cursor-pointer"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              </div>
            {/each}
          </div>
        {/if}

        <form onsubmit={createHabit} class="mt-4 pt-3 border-t border-border space-y-2">
          <p class="text-[11px] font-bold text-fg">Add New Habit</p>
          <input
            type="text"
            required
            bind:value={newHabitTitle}
            placeholder="e.g. Drink 2L water, 20m walk, Colorful veggies"
            class="h-9 w-full rounded-lg border border-input bg-surface-raised px-3 text-xs text-fg"
          />
          <div class="grid grid-cols-2 gap-2">
            <select
              bind:value={newHabitCategory}
              aria-label="Habit category"
              class="h-8 rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg"
            >
              <option value="hydration">Hydration</option>
              <option value="movement">Movement</option>
              <option value="nutrition">Nutrition</option>
              <option value="sleep">Sleep</option>
              <option value="mindfulness">Mindfulness</option>
              <option value="chore">Chore / Prep</option>
              <option value="custom">Custom</option>
            </select>
            <select
              bind:value={newHabitRule}
              aria-label="Optional auto-complete rule"
              class="h-8 rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg"
            >
              <option value="">Manual check-off</option>
              <option value="log_meals">Auto: Log ≥N meals</option>
              <option value="workout_minutes">Auto: Move ≥N min</option>
              <option value="water_ml">Auto: Drink ≥N ml</option>
              <option value="hit_fiber">Auto: Fiber ≥N g</option>
              {#if !isChild}<option value="hit_protein">Auto: Protein ≥N g</option>{/if}
            </select>
          </div>
          {#if newHabitRule}
            <label class="flex items-center justify-between gap-2 text-xs text-muted">
              <span>Auto threshold (N):</span>
              <input
                type="number"
                min="1"
                bind:value={newHabitThreshold}
                class="h-8 w-24 rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg tabular-nums"
              />
            </label>
          {/if}
          <Button type="submit" size="sm" variant="primary" class="w-full" disabled={addingHabit}>
            <Plus class="h-3.5 w-3.5" /> Add Habit
          </Button>
        </form>
      </Card>
    </div>

    <!-- Right Column: Checklist Boards -->
    <div class="xl:col-span-7 space-y-4">
      <Card title="Checklist Boards & Routines" subtitle="Daily routines, Sunday meal prep, packing lists & family chores">
        <form onsubmit={createChecklist} class="flex flex-wrap gap-2 mb-4">
          <input
            type="text"
            required
            bind:value={newListTitle}
            placeholder="New checklist title (e.g. Sunday Meal Prep, Morning Routine)"
            class="h-9 flex-1 min-w-[12rem] rounded-lg border border-input bg-surface-raised px-3 text-xs text-fg"
          />
          <select
            bind:value={newListKind}
            aria-label="Checklist kind"
            class="h-9 rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg"
          >
            <option value="daily">Daily Routine</option>
            <option value="prep">Meal Prep</option>
            <option value="chore">Family Chore</option>
            <option value="packing">Packing / Gear</option>
            <option value="custom">Custom</option>
          </select>
          <Button type="submit" size="sm" variant="primary" disabled={addingList}>
            <ListChecks class="h-3.5 w-3.5" /> New Board
          </Button>
        </form>

        {#if lists.length === 0 && !loading}
          <div class="py-8 text-center rounded-xl border border-dashed border-border space-y-1.5">
            <CheckSquare class="h-7 w-7 mx-auto text-muted" />
            <p class="text-xs text-muted">No checklists yet — create a board above or ask Tally to build a routine!</p>
          </div>
        {:else}
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {#each lists as list (list.id)}
              <div class="rounded-xl border border-border bg-surface-raised p-3.5 flex flex-col justify-between gap-3">
                <div class="space-y-2.5">
                  <div class="flex items-start justify-between gap-2">
                    <div>
                      <div class="flex items-center gap-1.5">
                        <h3 class="text-sm font-bold text-fg">{list.title}</h3>
                        <Badge tone="neutral">{list.kind}</Badge>
                      </div>
                      <p class="text-[10px] text-muted tabular-nums">
                        {list.progress.completed}/{list.progress.total} completed ({list.progress.pct}%)
                      </p>
                    </div>
                    <button
                      type="button"
                      onclick={() => void deleteChecklist(list.id)}
                      aria-label="Delete checklist"
                      class="rounded-md p-1 text-muted hover:text-danger cursor-pointer"
                    >
                      <Trash2 class="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div class="h-1.5 w-full overflow-hidden rounded-full bg-border/60">
                    <div
                      class="h-full rounded-full bg-primary transition-[width] duration-300"
                      style={`width:${list.progress.pct}%`}
                    ></div>
                  </div>

                  <div class="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
                    {#each list.items as item (item.id)}
                      <button
                        type="button"
                        onclick={() => void toggleChecklistItem(list.id, item)}
                        class="flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left text-xs hover:bg-hover transition cursor-pointer"
                      >
                        <span
                          class={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                            item.checked
                              ? 'border-primary bg-primary text-primary-fg'
                              : 'border-input bg-surface'
                          }`}
                        >
                          {#if item.checked}<Check class="h-3 w-3" />{/if}
                        </span>
                        <span class={item.checked ? 'line-through text-muted flex-1' : 'text-fg flex-1'}>
                          {item.title}
                        </span>
                      </button>
                    {/each}
                  </div>
                </div>

                <form onsubmit={(e) => void addChecklistItem(list.id, e)} class="flex gap-1.5 pt-2 border-t border-border/70">
                  <input
                    type="text"
                    value={newItemInputs[list.id] ?? ''}
                    oninput={(e) =>
                      (newItemInputs = {
                        ...newItemInputs,
                        [list.id]: (e.currentTarget as HTMLInputElement).value,
                      })}
                    placeholder="Add step…"
                    class="h-8 flex-1 min-w-0 rounded-lg border border-input bg-surface px-2.5 text-xs text-fg"
                  />
                  <Button type="submit" size="sm" variant="secondary">
                    <Plus class="h-3.5 w-3.5" />
                  </Button>
                </form>
              </div>
            {/each}
          </div>
        {/if}
      </Card>
    </div>
  </div>
</div>
