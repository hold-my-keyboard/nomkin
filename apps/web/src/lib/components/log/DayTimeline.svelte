<script lang="ts">
  import { Badge } from '@meal-plan/ui'
  import {
    AlertTriangle,
    CheckCircle2,
    CloudOff,
    CloudSun,
    Loader2,
    Moon,
    Plus,
    Sun,
    SunMedium,
    Sunrise,
    Sunset,
    UtensilsCrossed,
  } from '@lucide/svelte'
  import {
    countItemsNeedingBrand,
    isMealLikeLog,
    type FoodLogWithItemsDTO,
  } from '$lib/client/meal-breakdown-api'
  import {
    displayClockForLog,
    groupLogsByTimeSlots,
    type DayTimeSlotId,
    type TimelineLogLike,
  } from '$lib/client/time-slots'
  import ProductThumb from '../../../routes/m/_components/ProductThumb.svelte'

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
    hideEmptySlots?: boolean
    selectedLogId?: string | null
    onAddToSlot: (slotId: DayTimeSlotId) => void
    onSelectLog: (log: TimelineEntry) => void
  }

  let {
    logs,
    selectedDate,
    isPediatric = false,
    compact = false,
    hideEmptySlots = false,
    selectedLogId = null,
    onAddToSlot,
    onSelectLog,
  }: Props = $props()

  // Live clock tick every 60s so the "NOW" time slot stays accurate while left open
  let nowTick = $state(Date.now())
  $effect(() => {
    if (typeof window === 'undefined') return
    const t = setInterval(() => {
      nowTick = Date.now()
    }, 60_000)
    return () => clearInterval(t)
  })

  const buckets = $derived.by(() => {
    const all = groupLogsByTimeSlots(logs, selectedDate, new Date(nowTick))
    if (!hideEmptySlots) return all
    return all.filter((b) => b.items.length > 0 || b.isCurrentWindow)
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

  function itemSummaryPreview(entry: TimelineEntry): string {
    if (!entry.items || entry.items.length <= 1) return ''
    return entry.items
      .slice(0, 4)
      .map((i) => i.name)
      .join(' · ') + (entry.items.length > 4 ? ` +${entry.items.length - 4}` : '')
  }

  function thumbUrl(entry: TimelineEntry): string | null {
    return entry.productImageUrl ?? entry.product?.imageUrl ?? null
  }
</script>

<div class="relative">
  {#each buckets as bucket, idx (bucket.def.id)}
    {@const isLast = idx === buckets.length - 1}
    {@const hasItems = bucket.items.length > 0}
    <div class="relative flex gap-3 sm:gap-4">
      <!-- Vertical Timeline Spine & Node -->
      <div class="flex flex-col items-center shrink-0 w-7 sm:w-8">
        <div
          class={`relative z-10 flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-xl border transition ${
            bucket.isCurrentWindow
              ? 'border-primary bg-primary text-primary-fg shadow-sm ring-4 ring-primary/15'
              : hasItems
                ? 'border-primary/45 bg-sidebar-accent text-primary'
                : 'border-border bg-surface text-muted'
          }`}
          title={`${bucket.def.label} (${bucket.def.rangeLabel})`}
        >
          {#if bucket.def.id === 'early_morning'}
            <Sunrise class="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          {:else if bucket.def.id === 'late_morning'}
            <Sun class="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          {:else if bucket.def.id === 'midday'}
            <SunMedium class="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          {:else if bucket.def.id === 'afternoon'}
            <CloudSun class="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          {:else if bucket.def.id === 'evening'}
            <Sunset class="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          {:else}
            <Moon class="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          {/if}
        </div>
        {#if !isLast}
          <div
            class={`w-0.5 flex-1 my-1 rounded-full ${
              hasItems || bucket.isCurrentWindow ? 'bg-primary/30' : 'bg-border/80'
            }`}
          ></div>
        {/if}
      </div>

      <!-- Time Slot Content -->
      <div class={`min-w-0 flex-1 ${isLast ? '' : compact ? 'pb-2.5' : 'pb-3.5'}`}>
        {#if !hasItems}
          <!-- Compact Empty Time Slot Row -->
          <div
            class={`flex items-center justify-between gap-2 rounded-2xl border px-3.5 py-2 transition ${
              bucket.isCurrentWindow
                ? 'border-primary/45 bg-sidebar-accent/35'
                : 'border-dashed border-border/85 bg-surface/55 hover:border-primary/45 hover:bg-surface'
            }`}
          >
            <button
              type="button"
              onclick={() => onAddToSlot(bucket.def.id)}
              class="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer py-0.5 focus-visible:outline-none"
            >
              <span class="text-xs font-semibold text-fg/85">{bucket.def.label}</span>
              <span class="text-[11px] text-muted tabular-nums">{bucket.def.rangeLabel}</span>
              {#if bucket.isCurrentWindow}
                <span class="inline-flex items-center rounded-full bg-primary/15 border border-primary/35 px-1.5 py-0.25 text-[10px] font-bold uppercase tracking-wider text-primary">
                  Now
                </span>
              {/if}
            </button>

            <button
              type="button"
              onclick={() => onAddToSlot(bucket.def.id)}
              aria-label={`Add food to ${bucket.def.label} (${bucket.def.rangeLabel})`}
              title={`Add food (${bucket.def.rangeLabel})`}
              class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-raised text-muted hover:border-primary hover:bg-primary hover:text-primary-fg active:scale-95 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              <Plus class="h-4 w-4" />
            </button>
          </div>
        {:else}
          <!-- Filled Time Slot Card with Summary Pills -->
          <div
            class={`overflow-hidden rounded-2xl border bg-surface nk-card transition ${
              bucket.isCurrentWindow ? 'border-primary/50' : 'border-border'
            }`}
          >
            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/75 bg-surface-raised/65 px-3.5 py-2">
              <div class="flex flex-wrap items-center gap-1.5 min-w-0">
                <span class="text-xs font-bold text-fg">{bucket.def.label}</span>
                <span class="text-[11px] text-muted tabular-nums">{bucket.def.rangeLabel}</span>
                {#if bucket.isCurrentWindow}
                  <span class="inline-flex items-center rounded-full bg-primary/15 border border-primary/35 px-1.5 py-0.25 text-[10px] font-bold uppercase tracking-wider text-primary">
                    Now
                  </span>
                {/if}
                {#if bucket.hasPending}
                  <Badge tone="primary">
                    <Loader2 class="h-2.5 w-2.5 animate-spin" /> Researching
                  </Badge>
                {:else if bucket.needsConfirmCount > 0}
                  <Badge tone="warning">
                    <AlertTriangle class="h-2.5 w-2.5" /> {bucket.needsConfirmCount} review
                  </Badge>
                {/if}
              </div>

              <div class="flex items-center gap-2 shrink-0">
                {#if !isPediatric}
                  <span class="text-[11px] tabular-nums text-muted">
                    <strong class="font-bold text-fg">{bucket.totalCalories}</strong> kcal
                    {#if bucket.totalProteinG > 0}
                      <span class="hidden xs:inline"> · <span class="text-macro-protein font-semibold">{fmt1(bucket.totalProteinG)}g P</span></span>
                    {/if}
                  </span>
                {/if}
                <button
                  type="button"
                  onclick={() => onAddToSlot(bucket.def.id)}
                  aria-label={`Add food to ${bucket.def.label} (${bucket.def.rangeLabel})`}
                  title={`Add to ${bucket.def.label}`}
                  class="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-surface text-fg hover:border-primary hover:bg-primary hover:text-primary-fg active:scale-95 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                >
                  <Plus class="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <!-- Wrapping Summary Pills -->
            <div class="flex flex-wrap gap-2 p-2.5 sm:p-3">
              {#each bucket.items as entry (entry.id)}
                {@const clock = displayClockForLog(entry)}
                {@const pending = isPending(entry)}
                {@const review = needsAttention(entry)}
                {@const meal = isComposedMeal(entry)}
                {@const img = !meal ? thumbUrl(entry) : null}
                {@const preview = !compact && meal ? itemSummaryPreview(entry) : ''}
                {@const active = selectedLogId === entry.id}
                <button
                  type="button"
                  onclick={() => onSelectLog(entry)}
                  class={`group flex max-w-full items-center gap-2 rounded-2xl border px-2.5 py-2 text-left transition cursor-pointer active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
                    active
                      ? 'border-primary bg-sidebar-accent/70 shadow-xs'
                      : review
                        ? 'border-warning/50 bg-warning/5 hover:border-warning hover:bg-warning/10'
                        : pending
                          ? 'border-primary/40 bg-sidebar-accent/35 hover:border-primary'
                          : 'border-border bg-surface-raised hover:border-primary/55 hover:bg-hover/70'
                  }`}
                >
                  <!-- Visual Icon / Thumb -->
                  {#if img}
                    <ProductThumb
                      src={img}
                      alt={entry.title}
                      size="sm"
                      class="h-7 w-7 shrink-0 rounded-xl"
                    />
                  {:else if entry._offlineLocalId}
                    <span class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-warning/15 text-warning">
                      <CloudOff class="h-3.5 w-3.5" />
                    </span>
                  {:else if pending}
                    <span class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
                      <Loader2 class="h-3.5 w-3.5 animate-spin" />
                    </span>
                  {:else if review}
                    <span class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-warning/15 text-warning">
                      <AlertTriangle class="h-3.5 w-3.5" />
                    </span>
                  {:else if meal}
                    <span class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-primary">
                      <UtensilsCrossed class="h-3.5 w-3.5" />
                    </span>
                  {:else}
                    <span class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-success/15 text-success">
                      <CheckCircle2 class="h-3.5 w-3.5" />
                    </span>
                  {/if}

                  <!-- Pill Body -->
                  <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      {#if clock}
                        <span class="rounded-md bg-surface px-1.5 py-0.5 font-mono text-[10px] font-semibold text-muted tabular-nums border border-border/70">
                          {clock}
                        </span>
                      {/if}
                      <span class="text-xs font-semibold text-fg leading-snug group-hover:text-primary transition break-words">
                        {entry.title}
                      </span>
                      {#if entry.servings && Math.abs(entry.servings - 1) > 0.01}
                        <span class="text-[10px] font-semibold text-muted tabular-nums">×{fmt1(entry.servings)}</span>
                      {/if}
                      {#if meal && entry.items && entry.items.length > 0}
                        <span class="rounded-full bg-surface px-1.5 py-0.25 text-[10px] font-medium text-muted border border-border/70">
                          {entry.items.length} items
                        </span>
                      {/if}
                    </div>

                    {#if preview}
                      <p class="mt-0.5 text-[10px] text-muted line-clamp-1">{preview}</p>
                    {/if}
                  </div>

                  <!-- Pill Calorie / Macro Chip -->
                  {#if !isPediatric}
                    <div class="shrink-0 pl-1 text-right tabular-nums">
                      {#if pending && !entry.calories}
                        <span class="text-[11px] font-medium text-primary">…</span>
                      {:else}
                        <p class="text-xs font-bold text-fg leading-none">
                          {Math.round(entry.calories)}
                          <span class="text-[10px] font-normal text-muted">kcal</span>
                        </p>
                        {#if entry.proteinG > 0}
                          <p class="mt-0.5 text-[10px] font-semibold text-macro-protein leading-none">
                            {fmt1(entry.proteinG)}g P
                          </p>
                        {/if}
                      {/if}
                    </div>
                  {/if}
                </button>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    </div>
  {/each}
</div>
