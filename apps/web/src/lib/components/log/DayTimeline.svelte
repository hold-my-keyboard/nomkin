<script lang="ts">
  import { tick } from 'svelte'
  import {
    AlertTriangle,
    CheckCircle2,
    Clock,
    CloudOff,
    Loader2,
    Plus,
    UtensilsCrossed,
  } from '@lucide/svelte'
  import {
    countItemsNeedingBrand,
    isMealLikeLog,
    type FoodLogWithItemsDTO,
  } from '$lib/client/meal-breakdown-api'
  import {
    displayClockForLog,
    groupLogsByQuarterHour,
    type TimelineLogLike,
  } from '$lib/client/time-slots'
  import ProductThumb from '$lib/components/ProductThumb.svelte'

  export type TimelineEntry = TimelineLogLike & {
    title: string
    servings?: number
    entryKind?: string
    productId?: string | null
    productImageUrl?: string | null
    product?: { imageUrl?: string | null } | null
    items?: Array<{
      id: string
      name: string
      isAmbiguous?: boolean
      enrichmentStatus?: string
    }>
    _offlineLocalId?: string
  }

  interface Props {
    logs: readonly TimelineEntry[]
    selectedDate: string
    isPediatric?: boolean
    compact?: boolean
    selectedLogId?: string | null
    workouts?: readonly {
      id: string
      title: string
      category: string
      durationMinutes: number
      caloriesBurnedEst?: number | null
    }[]
    habits?: readonly {
      id: string
      title: string
      category: string
      completedToday: boolean
      xpValue?: number
    }[]
    onAddAtTime: (timeHHMM: string) => void
    onSelectLog: (log: TimelineEntry) => void
  }

  let {
    logs,
    selectedDate,
    isPediatric = false,
    compact = false,
    selectedLogId = null,
    workouts = [],
    habits = [],
    onAddAtTime,
    onSelectLog,
  }: Props = $props()

  let timelineFilter = $state<'all' | 'meals' | 'workouts' | 'habits'>('all')

  let scrollEl = $state<HTMLDivElement | null>(null)
  let lastAutoScrolledDate = ''

  // Live clock tick every 30s so the horizontal NOW line glides cleanly minute-by-minute
  let nowTick = $state(Date.now())
  $effect(() => {
    if (typeof window === 'undefined') return
    const t = setInterval(() => {
      nowTick = Date.now()
    }, 30_000)
    return () => clearInterval(t)
  })

  const timeline = $derived(groupLogsByQuarterHour(logs, selectedDate, new Date(nowTick)))

  function scrollToSlotIndex(slotIndex: number, behavior: ScrollBehavior = 'auto') {
    if (!scrollEl) return
    const rowEl = scrollEl.querySelector<HTMLElement>(`[data-slot-index="${slotIndex}"]`)
    if (!rowEl) return
    const targetTop = Math.max(0, rowEl.offsetTop - scrollEl.clientHeight * 0.35)
    scrollEl.scrollTo({ top: targetTop, behavior })
  }

  export function jumpToNow() {
    if (timeline.currentSlotIndex !== null) {
      scrollToSlotIndex(timeline.currentSlotIndex, 'smooth')
    }
  }

  // Auto-position the scrollable timeline cleanly when opening or changing days (never hijacks page scroll!)
  $effect(() => {
    const dateKey = selectedDate
    const container = scrollEl
    if (!container || lastAutoScrolledDate === dateKey) return
    lastAutoScrolledDate = dateKey
    void tick().then(() => {
      if (timeline.currentSlotIndex !== null) {
        scrollToSlotIndex(timeline.currentSlotIndex, 'auto')
      } else if (timeline.firstLoggedSlotIndex !== null) {
        scrollToSlotIndex(Math.max(0, timeline.firstLoggedSlotIndex - 4), 'auto')
      } else {
        // Default to 7:00 AM (slot 28) on empty non-today days
        scrollToSlotIndex(28, 'auto')
      }
    })
  })

  function fmt1(n: number | null | undefined): string {
    if (typeof n !== 'number' || !Number.isFinite(n)) return '0'
    return Number.isInteger(n) ? String(n) : n.toFixed(1)
  }

  function isPending(entry: TimelineEntry): boolean {
    return entry.enrichmentStatus === 'queued' || entry.enrichmentStatus === 'researching'
  }

  function needsAttention(entry: TimelineEntry): boolean {
    if (entry._offlineLocalId) return false
    if (entry.enrichmentStatus === 'needs_confirm') return true
    if (entry.items && entry.items.length > 0) {
      return countItemsNeedingBrand(entry as unknown as FoodLogWithItemsDTO) > 0
    }
    return false
  }

  function isComposedMeal(entry: TimelineEntry): boolean {
    if (entry._offlineLocalId) return false
    return isMealLikeLog(entry as unknown as FoodLogWithItemsDTO)
  }

  function thumbUrl(entry: TimelineEntry): string | null {
    return entry.productImageUrl ?? entry.product?.imageUrl ?? null
  }
</script>

<div data-crew-target="timeline" class="relative overflow-hidden rounded-2xl border border-border bg-surface nk-card">
  <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 bg-surface-raised/60 px-3.5 py-2">
    <div class="flex flex-wrap items-center gap-1.5">
      {#each [
        { id: 'all', label: 'All Activity' },
        { id: 'meals', label: `Meals (${logs.length})` },
        { id: 'workouts', label: `Workouts (${workouts.length})` },
        { id: 'habits', label: `Habits & Tasks (${habits.filter((h) => h.completedToday).length}/${habits.length})` },
      ] as tab (tab.id)}
        <button
          type="button"
          onclick={() => (timelineFilter = tab.id as typeof timelineFilter)}
          class={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
            timelineFilter === tab.id
              ? 'bg-primary text-primary-fg shadow-2xs'
              : 'bg-surface text-muted hover:text-fg hover:bg-hover border border-border'
          }`}
        >
          {tab.label}
        </button>
      {/each}
    </div>
  </div>

  {#if (timelineFilter === 'all' || timelineFilter === 'workouts') && workouts.length > 0}
    <div class="border-b border-border/70 bg-streak/5 px-3.5 py-2 space-y-1.5">
      <div class="flex items-center justify-between">
        <span class="text-[10px] font-bold uppercase tracking-wider text-streak">Movement Today (Bolt)</span>
        <a href="/move" class="text-[10px] font-semibold text-primary hover:underline">Open Move →</a>
      </div>
      <div class="flex flex-wrap gap-1.5">
        {#each workouts as w (w.id)}
          <span class="inline-flex items-center gap-1.5 rounded-xl border border-streak/30 bg-surface px-2.5 py-1 text-xs font-semibold text-fg">
            <span>{w.title}</span>
            <span class="text-[10px] text-muted tabular-nums">· {w.durationMinutes}m</span>
            {#if !isPediatric && w.caloriesBurnedEst}
              <span class="text-[10px] text-streak tabular-nums">~{w.caloriesBurnedEst} kcal</span>
            {/if}
          </span>
        {/each}
      </div>
    </div>
  {/if}

  {#if (timelineFilter === 'all' || timelineFilter === 'habits') && habits.length > 0}
    <div class="border-b border-border/70 bg-level/5 px-3.5 py-2 space-y-1.5">
      <div class="flex items-center justify-between">
        <span class="text-[10px] font-bold uppercase tracking-wider text-level">Habits & Quests (Tally)</span>
        <a href="/quests" class="text-[10px] font-semibold text-primary hover:underline">Open Quests →</a>
      </div>
      <div class="flex flex-wrap gap-1.5">
        {#each habits as h (h.id)}
          <span
            class={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-xs font-medium ${
              h.completedToday
                ? 'border-success/40 bg-success/10 text-success'
                : 'border-border bg-surface text-muted'
            }`}
          >
            <span>{h.completedToday ? '✓' : '○'}</span>
            <span>{h.title}</span>
          </span>
        {/each}
      </div>
    </div>
  {/if}

  {#if timelineFilter === 'all' || timelineFilter === 'meals'}
  <!-- Subtle Top Strip: Scrollable 15-min Scale + Jump to Now -->
  <div class="flex items-center justify-between gap-2 border-b border-border bg-surface-raised/85 px-3 py-1.5 text-[11px]">
    <span class="font-mono text-muted">15-min timeline · tap any slot to add</span>
    {#if timeline.isToday && timeline.currentSlotIndex !== null}
      <button
        type="button"
        onclick={jumpToNow}
        class="inline-flex items-center gap-1 rounded-full border border-streak/45 bg-streak/12 px-2 py-0.5 text-[10px] font-bold text-streak hover:bg-streak hover:text-white transition cursor-pointer"
      >
        <Clock class="h-2.5 w-2.5" />
        Now ({timeline.slots[timeline.currentSlotIndex]?.nowClockLabel})
      </button>
    {/if}
  </div>

  <!-- Scrollable Vertical 15-Minute Grid (96 slots: 12:00 AM → 11:45 PM) -->
  <div
    bind:this={scrollEl}
    class={`relative overflow-y-auto overscroll-contain scroll-smooth ${
      compact ? 'h-[430px] sm:h-[480px]' : 'h-[68dvh] min-h-[460px] max-h-[820px]'
    }`}
  >
    <div class="relative">
      {#each timeline.slots as slot (slot.slotIndex)}
        {@const isHourStart = slot.minute === 0}
        {@const isHalfHour = slot.minute === 30}
        {@const hasItems = slot.items.length > 0}
        <div
          data-slot-index={slot.slotIndex}
          class={`group/slot relative flex items-stretch transition-colors ${
            slot.slotIndex === 0
              ? ''
              : isHourStart
                ? 'border-t border-border'
                : isHalfHour
                  ? 'border-t border-border/55'
                  : 'border-t border-dashed border-border/30'
          } ${
            slot.isCurrentSlot
              ? 'bg-streak/[0.04]'
              : hasItems
                ? 'bg-primary/[0.03]'
                : 'hover:bg-hover/40'
          } min-h-[34px]`}
        >
          <!-- Left Fixed Time Gutter -->
          <div class="flex w-14 sm:w-16 shrink-0 items-start justify-end border-r border-border/80 pr-2 pt-1.5 select-none">
            {#if slot.hourLabel}
              <span
                class={`font-mono text-[11px] leading-none tabular-nums ${
                  slot.isCurrentSlot
                    ? 'font-extrabold text-streak'
                    : hasItems
                      ? 'font-bold text-fg'
                      : 'font-semibold text-fg/75'
                }`}
              >
                {slot.hourLabel}
              </span>
            {:else if slot.minuteTick}
              <span
                class={`font-mono text-[9px] leading-none tabular-nums transition-opacity ${
                  hasItems || slot.isCurrentSlot
                    ? 'font-semibold text-muted opacity-90'
                    : isHalfHour
                      ? 'text-muted/55 group-hover/slot:text-muted'
                      : 'text-muted/35 opacity-60 group-hover/slot:opacity-100'
                }`}
              >
                {slot.minuteTick}
              </span>
            {/if}
          </div>

          <!-- Live Horizontal Current-Time Indicator Line (exact minute inside this 15-min slot!) -->
          {#if slot.isCurrentSlot && slot.nowOffsetPct !== null}
            <div
              aria-label={`Current time ${slot.nowClockLabel}`}
              class="pointer-events-none absolute left-0 right-0 z-10 flex items-center"
              style={`top: ${Math.max(4, Math.min(96, slot.nowOffsetPct))}%; transform: translateY(-50%);`}
            >
              <div class="relative z-20 flex w-14 sm:w-16 shrink-0 justify-end pr-1">
                <span class="rounded bg-streak px-1 py-0.5 font-mono text-[9px] font-extrabold leading-none text-white shadow-sm tabular-nums">
                  {slot.nowClockLabel}
                </span>
              </div>
              <span class="relative z-20 h-2.5 w-2.5 -ml-1.5 shrink-0 rounded-full bg-streak ring-2 ring-surface shadow-sm"></span>
              <div class="h-[2px] flex-1 bg-streak/90 shadow-xs"></div>
            </div>
          {/if}

          <!-- Right 15-Minute Lane: Summary Pills + Subtle "+" Button -->
          <div class="relative flex min-w-0 flex-1 items-center justify-between gap-2 px-2 py-1 sm:px-2.5">
            {#if hasItems}
              <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                {#each slot.items as entry, idx (`${entry.id}-${idx}`)}
                  {@const clock = displayClockForLog(entry)}
                  {@const pending = isPending(entry)}
                  {@const review = needsAttention(entry)}
                  {@const meal = isComposedMeal(entry)}
                  {@const img = !meal ? thumbUrl(entry) : null}
                  {@const active = selectedLogId === entry.id}
                  <button
                    type="button"
                    data-log-id={entry.id}
                    onclick={() => onSelectLog(entry)}
                    class={`relative z-20 inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-left transition cursor-pointer active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
                      active
                        ? 'border-primary bg-sidebar-accent shadow-xs'
                        : review
                          ? 'border-warning/60 bg-warning/10 hover:border-warning'
                          : pending
                            ? 'border-primary/45 bg-sidebar-accent/50 hover:border-primary'
                            : 'border-border bg-surface-raised hover:border-primary/60 hover:bg-hover/85 shadow-[0_1px_0_0_rgba(0,0,0,0.06)]'
                    }`}
                  >
                    {#if img}
                      <ProductThumb src={img} alt={entry.title} size="sm" class="h-4.5 w-4.5 shrink-0 rounded-full" />
                    {:else if entry._offlineLocalId}
                      <CloudOff class="h-3 w-3 shrink-0 text-warning" />
                    {:else if pending}
                      <Loader2 class="h-3 w-3 shrink-0 animate-spin text-primary" />
                    {:else if review}
                      <AlertTriangle class="h-3 w-3 shrink-0 text-warning" />
                    {:else if meal}
                      <UtensilsCrossed class="h-3 w-3 shrink-0 text-primary" />
                    {:else}
                      <CheckCircle2 class="h-3 w-3 shrink-0 text-success" />
                    {/if}

                    {#if clock}
                      <span class="font-mono text-[10px] font-semibold text-muted tabular-nums shrink-0">
                        {clock}
                      </span>
                    {/if}

                    <span class="truncate text-xs font-semibold text-fg max-w-[13rem] sm:max-w-[20rem]">
                      {entry.title}
                    </span>

                    {#if entry.servings && Math.abs(entry.servings - 1) > 0.01}
                      <span class="text-[10px] font-semibold text-muted tabular-nums shrink-0">×{fmt1(entry.servings)}</span>
                    {/if}

                    {#if !isPediatric}
                      <span class="shrink-0 rounded-full bg-surface px-1.5 py-0.25 text-[10px] font-bold tabular-nums text-fg border border-border/70">
                        {#if pending && !entry.calories}
                          …
                        {:else}
                          {Math.round(entry.calories)}
                          <span class="font-normal text-muted">cal</span>
                          {#if entry.proteinG > 0}
                            <span class="text-macro-protein ml-0.5">{Math.round(entry.proteinG)}p</span>
                          {/if}
                        {/if}
                      </span>
                    {/if}
                  </button>
                {/each}
              </div>
            {:else}
              <!-- Full-width clickable empty 15-min band -->
              <button
                type="button"
                onclick={() => onAddAtTime(slot.timeHHMM)}
                aria-label={`Add food at ${slot.shortTime}`}
                class="h-full min-h-[24px] flex-1 cursor-pointer text-left focus-visible:outline-none"
              >
                <span class="hidden sm:inline font-mono text-[10px] text-muted/0 group-hover/slot:text-muted/70 transition">
                  + {slot.shortTime}
                </span>
              </button>
            {/if}

            <!-- Quick "+" Button for this exact 15-minute slot -->
            <button
              type="button"
              onclick={() => onAddAtTime(slot.timeHHMM)}
              aria-label={`Add food at ${slot.shortTime}`}
              title={`Add food at ${slot.shortTime}`}
              class={`relative z-20 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border transition cursor-pointer active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
                hasItems || slot.isCurrentSlot
                  ? 'border-border bg-surface-raised text-fg hover:border-primary hover:bg-primary hover:text-primary-fg'
                  : 'border-transparent text-muted/50 hover:border-primary hover:bg-primary hover:text-primary-fg sm:opacity-0 sm:group-hover/slot:opacity-100'
              }`}
            >
              <Plus class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      {/each}
    </div>
  </div>
  {/if}
</div>
