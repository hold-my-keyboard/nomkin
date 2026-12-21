<script lang="ts">
  import {
    classifyGlucoseLevel,
    formatGlucose,
    formatGlucoseValue,
    GLUCOSE_CONTEXT_LABELS,
    normalizeDiabetesProfile,
    type DiabetesProfile,
    type GlucoseReadingContext,
    type GlucoseRangeLevel,
  } from '@meal-plan/domain'

  export interface ChartReading {
    id: string
    recordedAt: string
    readingDate: string
    readingTime: string
    valueMgDl: number
    context: GlucoseReadingContext
    source?: string
    carbsConsumedG?: number | null
    rescueCarbsG?: number | null
    ketonesMmol?: number | null
    notes?: string | null
  }

  export interface ChartInsulin {
    id: string
    administeredAt: string
    logDate: string
    logTime: string
    insulinKind: string
    insulinName?: string | null
    units: number
    carbsCoveredG?: number | null
  }

  export interface ChartMeal {
    foodLogId: string
    title: string
    loggedAt: string
    carbsG: number
    netCarbsG: number
  }

  let {
    readings = [],
    insulinLogs = [],
    meals = [],
    profile = null,
    days = 14,
    compact = false,
    onSelectReading,
  }: {
    readings: ChartReading[]
    insulinLogs?: ChartInsulin[]
    meals?: ChartMeal[]
    profile?: Partial<DiabetesProfile> | null
    days?: number
    compact?: boolean
    onSelectReading?: (reading: ChartReading) => void
  } = $props()

  const normProfile = $derived(normalizeDiabetesProfile(profile))
  const unit = $derived(normProfile.glucoseUnit)

  const W = 820
  const H = $derived(compact ? 230 : 300)
  const padL = 48
  const padR = 22
  const padT = 18
  const padB = $derived(compact ? 38 : 54)
  const plotW = W - padL - padR
  const plotH = $derived(H - padT - padB)

  let hoveredId = $state<string | null>(null)
  let hoveredInsulinId = $state<string | null>(null)

  const sortedReadings = $derived(
    [...readings]
      .filter((r) => Number.isFinite(r.valueMgDl) && !Number.isNaN(new Date(r.recordedAt).getTime()))
      .sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime()),
  )

  const timeBounds = $derived.by(() => {
    const now = Date.now()
    const windowMs = Math.max(1, days) * 24 * 60 * 60 * 1000
    let minT = now - windowMs
    let maxT = now
    if (sortedReadings.length > 0) {
      const firstT = new Date(sortedReadings[0]!.recordedAt).getTime()
      const lastT = new Date(sortedReadings[sortedReadings.length - 1]!.recordedAt).getTime()
      minT = Math.min(minT, firstT)
      maxT = Math.max(maxT, lastT)
    }
    if (maxT - minT < 3600_000) {
      minT = maxT - 24 * 3600_000
    }
    // Small horizontal padding so edge dots aren't clipped
    const span = maxT - minT
    return {
      minT: minT - span * 0.02,
      maxT: maxT + span * 0.02,
    }
  })

  const yBounds = $derived.by(() => {
    const maxVal = sortedReadings.reduce((m, r) => Math.max(m, r.valueMgDl), normProfile.veryHighMgDl + 20)
    const maxY = Math.max(280, Math.min(550, Math.ceil((maxVal + 20) / 50) * 50))
    const minY = 35
    return { minY, maxY }
  })

  function xFor(ts: number): number {
    const { minT, maxT } = timeBounds
    const ratio = (ts - minT) / Math.max(1, maxT - minT)
    return padL + Math.max(0, Math.min(1, ratio)) * plotW
  }

  function yFor(mgdl: number): number {
    const { minY, maxY } = yBounds
    const clamped = Math.max(minY, Math.min(maxY, mgdl))
    const ratio = (clamped - minY) / Math.max(1, maxY - minY)
    return padT + plotH - ratio * plotH
  }

  function colorForLevel(level: GlucoseRangeLevel): string {
    switch (level) {
      case 'urgent_low':
        return '#dc2626'
      case 'low':
        return '#ef4444'
      case 'in_range':
        return '#16a34a'
      case 'high':
        return '#f59e0b'
      case 'very_high':
        return '#ea580c'
    }
  }

  const points = $derived(
    sortedReadings.map((r) => {
      const ts = new Date(r.recordedAt).getTime()
      const cls = classifyGlucoseLevel(r.valueMgDl, normProfile)
      return {
        ...r,
        ts,
        x: xFor(ts),
        y: yFor(r.valueMgDl),
        cls,
        color: colorForLevel(cls.level),
      }
    }),
  )

  const polylineSegments = $derived.by(() => {
    if (points.length < 2) return [] as string[]
    // Break connecting line across large gaps (> 36h on short windows, > 7d on long windows)
    const maxGapMs = days <= 7 ? 36 * 3600_000 : 7 * 24 * 3600_000
    const segs: string[] = []
    let current: string[] = [`${points[0]!.x.toFixed(1)},${points[0]!.y.toFixed(1)}`]
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1]!
      const cur = points[i]!
      if (cur.ts - prev.ts > maxGapMs) {
        if (current.length >= 2) segs.push(current.join(' '))
        current = [`${cur.x.toFixed(1)},${cur.y.toFixed(1)}`]
      } else {
        current.push(`${cur.x.toFixed(1)},${cur.y.toFixed(1)}`)
      }
    }
    if (current.length >= 2) segs.push(current.join(' '))
    return segs
  })

  const insulinPoints = $derived(
    insulinLogs
      .map((i) => {
        const ts = new Date(i.administeredAt).getTime()
        if (Number.isNaN(ts) || ts < timeBounds.minT || ts > timeBounds.maxT) return null
        return { ...i, ts, x: xFor(ts) }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null),
  )

  const mealPoints = $derived(
    meals
      .map((m) => {
        const ts = new Date(m.loggedAt).getTime()
        if (Number.isNaN(ts) || ts < timeBounds.minT || ts > timeBounds.maxT) return null
        return { ...m, ts, x: xFor(ts) }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null),
  )

  const yTicks = $derived.by(() => {
    const base = [normProfile.urgentLowMgDl, normProfile.targetLowMgDl, 120, normProfile.targetHighMgDl, normProfile.veryHighMgDl]
    if (yBounds.maxY >= 320) base.push(320)
    if (yBounds.maxY >= 400) base.push(400)
    return Array.from(new Set(base))
      .filter((v) => v >= yBounds.minY && v <= yBounds.maxY)
      .sort((a, b) => a - b)
  })

  const xTicks = $derived.by(() => {
    const { minT, maxT } = timeBounds
    const count = compact ? 4 : 6
    const ticks: { x: number; label: string }[] = []
    for (let i = 0; i <= count; i++) {
      const ts = minT + ((maxT - minT) * i) / count
      const d = new Date(ts)
      const label =
        days <= 2
          ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
          : d.toLocaleDateString([], { month: 'short', day: 'numeric' })
      ticks.push({ x: xFor(ts), label })
    }
    return ticks
  })

  const activePoint = $derived(
    hoveredId ? points.find((p) => p.id === hoveredId) ?? null : points[points.length - 1] ?? null,
  )

  const activeInsulin = $derived(
    hoveredInsulinId ? insulinPoints.find((i) => i.id === hoveredInsulinId) ?? null : null,
  )

  const targetBandYTop = $derived(yFor(normProfile.targetHighMgDl))
  const targetBandYBottom = $derived(yFor(normProfile.targetLowMgDl))
</script>

<div class="space-y-2.5">
  <!-- Interactive Inspector Header -->
  <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-surface-muted/40 px-3 py-2 text-xs">
    {#if activeInsulin}
      <div class="flex flex-wrap items-center gap-2">
        <span class="inline-flex h-2.5 w-2.5 rotate-45 bg-indigo-500"></span>
        <span class="font-bold text-fg tabular-nums">
          {activeInsulin.units}u {activeInsulin.insulinKind}
          {#if activeInsulin.insulinName}({activeInsulin.insulinName}){/if}
        </span>
        <span class="text-muted">{activeInsulin.logDate} · {activeInsulin.logTime}</span>
        {#if activeInsulin.carbsCoveredG != null}
          <span class="rounded-full bg-surface px-2 py-0.5 font-medium text-fg tabular-nums">
            {activeInsulin.carbsCoveredG}g carbs
          </span>
        {/if}
      </div>
    {:else if activePoint}
      <div class="flex flex-wrap items-center gap-2">
        <span
          class="inline-block h-2.5 w-2.5 rounded-full"
          style:background-color={activePoint.color}
        ></span>
        <span class="font-extrabold text-fg tabular-nums">
          {formatGlucose(activePoint.valueMgDl, unit)}
        </span>
        <span
          class={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
            activePoint.cls.tone === 'success'
              ? 'bg-success/15 text-success'
              : activePoint.cls.tone === 'warning'
                ? 'bg-warning/15 text-warning'
                : 'bg-danger/15 text-danger'
          }`}
        >
          {activePoint.cls.label}
        </span>
        <span class="text-muted">
          {GLUCOSE_CONTEXT_LABELS[activePoint.context] ?? activePoint.context} · {activePoint.readingDate} {activePoint.readingTime}
        </span>
        {#if activePoint.ketonesMmol != null}
          <span class="rounded-full bg-danger/10 px-2 py-0.5 font-semibold text-danger tabular-nums">
            Ketones {activePoint.ketonesMmol} mmol/L
          </span>
        {/if}
        {#if activePoint.rescueCarbsG != null}
          <span class="rounded-full bg-warning/15 px-2 py-0.5 font-semibold text-warning tabular-nums">
            Rescue +{activePoint.rescueCarbsG}g carbs
          </span>
        {/if}
        {#if activePoint.notes}
          <span class="max-w-[260px] truncate text-muted italic">"{activePoint.notes}"</span>
        {/if}
      </div>
    {:else}
      <span class="text-muted">Log meter or CGM readings to see blood sugar trends over time.</span>
    {/if}

    <div class="flex items-center gap-3 text-[11px] text-muted">
      <span class="inline-flex items-center gap-1">
        <span class="inline-block h-2.5 w-2.5 rounded-sm bg-success/25 border border-success/50"></span>
        Target {formatGlucoseValue(normProfile.targetLowMgDl, unit)}–{formatGlucoseValue(normProfile.targetHighMgDl, unit)}
      </span>
      {#if !compact}
        <span class="inline-flex items-center gap-1">
          <span class="inline-block h-2 w-2 rotate-45 bg-indigo-500"></span>
          Insulin
        </span>
        <span class="inline-flex items-center gap-1">
          <span class="inline-block h-2 w-2 rounded-xs bg-amber-500"></span>
          Meals
        </span>
      {/if}
    </div>
  </div>

  <!-- SVG Plot -->
  <div class="relative w-full overflow-hidden rounded-xl border border-border/60 bg-surface">
    <svg
      viewBox={`0 0 ${W} ${H}`}
      class="block h-auto w-full select-none"
      role="img"
      aria-label="Blood glucose trend chart over time"
    >
      <!-- Shaded ADA Target Zone (default 70–180 mg/dL) -->
      <rect
        x={padL}
        y={targetBandYTop}
        width={plotW}
        height={Math.max(1, targetBandYBottom - targetBandYTop)}
        fill="#16a34a"
        fill-opacity="0.10"
      />

      <!-- Horizontal gridlines & labels -->
      {#each yTicks as tick (tick)}
        {@const y = yFor(tick)}
        {@const isTargetEdge = tick === normProfile.targetLowMgDl || tick === normProfile.targetHighMgDl}
        {@const isUrgent = tick === normProfile.urgentLowMgDl || tick === normProfile.veryHighMgDl}
        <line
          x1={padL}
          x2={W - padR}
          y1={y}
          y2={y}
          stroke={isTargetEdge ? '#16a34a' : isUrgent ? '#ef4444' : 'currentColor'}
          stroke-opacity={isTargetEdge ? 0.45 : isUrgent ? 0.35 : 0.12}
          stroke-width={isTargetEdge ? 1.25 : 1}
          stroke-dasharray={isUrgent ? '4 4' : isTargetEdge ? '2 2' : undefined}
        />
        <text
          x={padL - 8}
          y={y + 3.5}
          text-anchor="end"
          font-size="10.5"
          fill="currentColor"
          opacity={isTargetEdge ? 0.85 : 0.55}
          class="tabular-nums font-medium"
        >
          {formatGlucoseValue(tick, unit)}
        </text>
      {/each}

      <!-- X-axis date ticks -->
      {#each xTicks as tick, idx (idx)}
        <line
          x1={tick.x}
          x2={tick.x}
          y1={padT}
          y2={padT + plotH}
          stroke="currentColor"
          stroke-opacity="0.06"
          stroke-width="1"
        />
        <text
          x={tick.x}
          y={H - (compact ? 8 : 10)}
          text-anchor={idx === 0 ? 'start' : idx === xTicks.length - 1 ? 'end' : 'middle'}
          font-size="10.5"
          fill="currentColor"
          opacity="0.6"
          class="tabular-nums"
        >
          {tick.label}
        </text>
      {/each}

      <!-- Bottom event rail (Meals & Insulin) -->
      {#if !compact}
        <line
          x1={padL}
          x2={W - padR}
          y1={padT + plotH + 14}
          y2={padT + plotH + 14}
          stroke="currentColor"
          stroke-opacity="0.12"
          stroke-width="1"
        />

        {#each mealPoints as m (m.foodLogId)}
          <g transform={`translate(${m.x.toFixed(1)}, ${(padT + plotH + 22).toFixed(1)})`}>
            <rect x="-3" y="-3" width="6" height="6" rx="1.5" fill="#f59e0b" fill-opacity="0.85">
              <title>{m.title} ({m.carbsG}g carbs / {m.netCarbsG}g net)</title>
            </rect>
          </g>
        {/each}

        {#each insulinPoints as ins (ins.id)}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <g
            transform={`translate(${ins.x.toFixed(1)}, ${(padT + plotH + 9).toFixed(1)})`}
            class="cursor-pointer"
            onmouseenter={() => {
              hoveredInsulinId = ins.id
            }}
            onmouseleave={() => {
              if (hoveredInsulinId === ins.id) hoveredInsulinId = null
            }}
          >
            <polygon
              points="0,-5 5,0 0,5 -5,0"
              fill={ins.insulinKind === 'basal' ? '#0ea5e9' : '#6366f1'}
              stroke="white"
              stroke-width="1"
            >
              <title>{ins.units}u {ins.insulinKind} {ins.insulinName ?? ''} ({ins.logDate} {ins.logTime})</title>
            </polygon>
          </g>
        {/each}
      {/if}

      <!-- Connecting glucose trend lines -->
      {#each polylineSegments as seg, idx (idx)}
        <polyline
          points={seg}
          fill="none"
          stroke="var(--mp-primary, #3b82f6)"
          stroke-width="2.25"
          stroke-linejoin="round"
          stroke-linecap="round"
          stroke-opacity="0.72"
        />
      {/each}

      <!-- Individual meter/CGM points -->
      {#each points as pt (pt.id)}
        {@const isActive = activePoint?.id === pt.id && !activeInsulin}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <g
          class="cursor-pointer"
          onmouseenter={() => {
            hoveredInsulinId = null
            hoveredId = pt.id
          }}
          onclick={() => {
            hoveredInsulinId = null
            hoveredId = pt.id
            onSelectReading?.(pt)
          }}
        >
          {#if isActive || pt.cls.level === 'urgent_low' || pt.cls.level === 'very_high'}
            <circle
              cx={pt.x}
              cy={pt.y}
              r={isActive ? 9 : 7}
              fill={pt.color}
              fill-opacity="0.22"
            />
          {/if}
          <circle
            cx={pt.x}
            cy={pt.y}
            r={isActive ? 5.5 : 4.2}
            fill={pt.color}
            stroke="var(--mp-surface, #ffffff)"
            stroke-width="1.6"
          >
            <title>
              {formatGlucose(pt.valueMgDl, unit)} ({pt.cls.label}) — {GLUCOSE_CONTEXT_LABELS[pt.context]} @ {pt.readingDate} {pt.readingTime}
            </title>
          </circle>
        </g>
      {/each}

      <!-- Empty state inside SVG -->
      {#if points.length === 0}
        <text
          x={W / 2}
          y={padT + plotH / 2}
          text-anchor="middle"
          font-size="13"
          fill="currentColor"
          opacity="0.5"
        >
          No blood glucose readings in the last {days} {days === 1 ? 'day' : 'days'}
        </text>
      {/if}
    </svg>
  </div>
</div>
