<script lang="ts">
  import {
    classifyGlucoseLevel,
    formatGlucose,
    formatGlucoseValue,
    GLUCOSE_CONTEXT_LABELS,
    normalizeDiabetesProfile,
    type DiabetesProfile,
    type HourlyAgpBucket,
  } from '@meal-plan/domain'
  import type { ChartReading } from './GlucoseTrendChart.svelte'

  let {
    readings = [],
    hourlyProfile = [],
    profile = null,
  }: {
    readings: ChartReading[]
    hourlyProfile: HourlyAgpBucket[]
    profile?: Partial<DiabetesProfile> | null
  } = $props()

  const normProfile = $derived(normalizeDiabetesProfile(profile))
  const unit = $derived(normProfile.glucoseUnit)

  const W = 820
  const H = 240
  const padL = 48
  const padR = 20
  const padT = 16
  const padB = 34
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const yBounds = $derived.by(() => {
    const maxVal = readings.reduce((m, r) => Math.max(m, r.valueMgDl), normProfile.veryHighMgDl + 15)
    return {
      minY: 35,
      maxY: Math.max(280, Math.min(520, Math.ceil((maxVal + 15) / 50) * 50)),
    }
  })

  function xForHour(hourDecimal: number): number {
    const clamped = Math.max(0, Math.min(24, hourDecimal))
    return padL + (clamped / 24) * plotW
  }

  function yFor(mgdl: number): number {
    const { minY, maxY } = yBounds
    const clamped = Math.max(minY, Math.min(maxY, mgdl))
    return padT + plotH - ((clamped - minY) / Math.max(1, maxY - minY)) * plotH
  }

  function decimalHour(readingTime: string, recordedAt: string): number {
    if (/^\d{1,2}:\d{2}/.test(readingTime)) {
      const [h, m] = readingTime.split(':').map(Number)
      if (Number.isFinite(h) && Number.isFinite(m)) return (h ?? 0) + (m ?? 0) / 60
    }
    const d = new Date(recordedAt)
    return Number.isNaN(d.getTime()) ? 12 : d.getHours() + d.getMinutes() / 60
  }

  const activeHours = $derived(hourlyProfile.filter((b) => b.count > 0 && b.medianMgDl !== null))

  const medianPolyline = $derived(
    activeHours
      .map((b) => `${xForHour(b.hour + 0.5).toFixed(1)},${yFor(b.medianMgDl!).toFixed(1)}`)
      .join(' '),
  )

  const iqrPolygon = $derived.by(() => {
    if (activeHours.length < 2) return ''
    const upper = activeHours.map(
      (b) => `${xForHour(b.hour + 0.5).toFixed(1)},${yFor(b.p75MgDl ?? b.medianMgDl!).toFixed(1)}`,
    )
    const lower = [...activeHours]
      .reverse()
      .map(
        (b) => `${xForHour(b.hour + 0.5).toFixed(1)},${yFor(b.p25MgDl ?? b.medianMgDl!).toFixed(1)}`,
      )
    return [...upper, ...lower].join(' ')
  })

  const scatterPoints = $derived(
    readings.map((r) => {
      const h = decimalHour(r.readingTime, r.recordedAt)
      const cls = classifyGlucoseLevel(r.valueMgDl, normProfile)
      const color =
        cls.level === 'in_range'
          ? '#16a34a'
          : cls.level === 'high'
            ? '#f59e0b'
            : cls.level === 'very_high'
              ? '#ea580c'
              : '#ef4444'
      return {
        ...r,
        x: xForHour(h),
        y: yFor(r.valueMgDl),
        cls,
        color,
      }
    }),
  )

  const hourLabels = [
    { h: 0, label: '12a' },
    { h: 3, label: '3a' },
    { h: 6, label: '6a' },
    { h: 9, label: '9a' },
    { h: 12, label: '12p' },
    { h: 15, label: '3p' },
    { h: 18, label: '6p' },
    { h: 21, label: '9p' },
    { h: 24, label: '12a' },
  ]

  const yTicks = $derived(
    Array.from(
      new Set(
        [normProfile.targetLowMgDl, 120, normProfile.targetHighMgDl, normProfile.veryHighMgDl].filter(
          (v) => v <= yBounds.maxY,
        ),
      ),
    ).sort((a, b) => a - b),
  )
</script>

<div class="space-y-2">
  <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
    <span>All readings overlaid onto a 24-hour clock to spot dawn rises, post-meal spikes, or overnight dips.</span>
    <span class="inline-flex items-center gap-3 text-[11px]">
      <span class="inline-flex items-center gap-1">
        <span class="inline-block h-2 w-4 rounded-xs bg-primary/25"></span> 25th–75th pct
      </span>
      <span class="inline-flex items-center gap-1">
        <span class="inline-block h-0.5 w-4 bg-primary"></span> Median
      </span>
    </span>
  </div>

  <div class="w-full overflow-hidden rounded-xl border border-border/60 bg-surface">
    <svg
      viewBox={`0 0 ${W} ${H}`}
      class="block h-auto w-full select-none"
      role="img"
      aria-label="24-hour time-of-day blood glucose pattern chart"
    >
      <!-- Target band -->
      <rect
        x={padL}
        y={yFor(normProfile.targetHighMgDl)}
        width={plotW}
        height={Math.max(1, yFor(normProfile.targetLowMgDl) - yFor(normProfile.targetHighMgDl))}
        fill="#16a34a"
        fill-opacity="0.10"
      />

      <!-- Horizontal gridlines -->
      {#each yTicks as tick (tick)}
        {@const y = yFor(tick)}
        <line
          x1={padL}
          x2={W - padR}
          y1={y}
          y2={y}
          stroke={tick === normProfile.targetLowMgDl || tick === normProfile.targetHighMgDl ? '#16a34a' : 'currentColor'}
          stroke-opacity={tick === normProfile.targetLowMgDl || tick === normProfile.targetHighMgDl ? 0.4 : 0.12}
          stroke-dasharray={tick === normProfile.veryHighMgDl ? '4 4' : undefined}
        />
        <text
          x={padL - 8}
          y={y + 3.5}
          text-anchor="end"
          font-size="10.5"
          fill="currentColor"
          opacity="0.6"
          class="tabular-nums"
        >
          {formatGlucoseValue(tick, unit)}
        </text>
      {/each}

      <!-- Vertical 3-hour ticks -->
      {#each hourLabels as tick (tick.h)}
        {@const x = xForHour(tick.h)}
        <line
          x1={x}
          x2={x}
          y1={padT}
          y2={padT + plotH}
          stroke="currentColor"
          stroke-opacity="0.07"
        />
        <text
          x={x}
          y={H - 10}
          text-anchor={tick.h === 0 ? 'start' : tick.h === 24 ? 'end' : 'middle'}
          font-size="10.5"
          fill="currentColor"
          opacity="0.6"
          class="tabular-nums"
        >
          {tick.label}
        </text>
      {/each}

      <!-- IQR Band -->
      {#if iqrPolygon}
        <polygon points={iqrPolygon} fill="#3b82f6" fill-opacity="0.16" />
      {/if}

      <!-- Median Curve -->
      {#if activeHours.length >= 2}
        <polyline
          points={medianPolyline}
          fill="none"
          stroke="#3b82f6"
          stroke-width="2.5"
          stroke-linejoin="round"
          stroke-linecap="round"
        />
      {/if}

      <!-- Individual scatter readings -->
      {#each scatterPoints as pt (pt.id)}
        <circle
          cx={pt.x}
          cy={pt.y}
          r="3.6"
          fill={pt.color}
          fill-opacity="0.78"
          stroke="var(--mp-surface, #ffffff)"
          stroke-width="1"
        >
          <title>
            {formatGlucose(pt.valueMgDl, unit)} ({GLUCOSE_CONTEXT_LABELS[pt.context]}) — {pt.readingDate} {pt.readingTime}
          </title>
        </circle>
      {/each}

      {#if scatterPoints.length === 0}
        <text
          x={W / 2}
          y={padT + plotH / 2}
          text-anchor="middle"
          font-size="13"
          fill="currentColor"
          opacity="0.5"
        >
          Log readings across the day to reveal time-of-day patterns
        </text>
      {/if}
    </svg>
  </div>
</div>
