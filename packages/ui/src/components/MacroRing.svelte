<script lang="ts">
  interface Props {
    value: number
    target: number
    label: string
    unit?: string
    color?: string
    overColor?: string
    size?: number
  }

  let { value, target, label, unit = 'kcal', color = 'var(--mp-primary)', overColor = color, size = 112 }: Props = $props()

  const stroke = 9
  const radius = $derived((size - stroke) / 2)
  const circumference = $derived(2 * Math.PI * radius)
  const ratio = $derived(target > 0 ? Math.min(1, Math.max(0, value / target)) : 0)
  const offset = $derived(circumference * (1 - ratio))
  const remaining = $derived(Math.round(target - value))
</script>

<div class="inline-flex flex-col items-center gap-1.5">
  <div class="relative inline-flex items-center justify-center" style={`width:${size}px;height:${size}px`}>
    <svg width={size} height={size} class="-rotate-90">
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="var(--mp-border)"
        stroke-width={stroke}
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke={value > target ? overColor : color}
        stroke-width={stroke}
        stroke-linecap="round"
        stroke-dasharray={circumference}
        stroke-dashoffset={offset}
        class="transition-all duration-300"
      />
    </svg>
    <div class="absolute inset-0 flex flex-col items-center justify-center text-center">
      <span class="text-lg font-bold leading-none text-fg tabular-nums">{Math.round(value)}</span>
      <span class="mt-0.5 text-[10px] text-muted tabular-nums">/ {Math.round(target)} {unit}</span>
    </div>
  </div>
  <div class="text-center">
    <p class="text-xs font-medium text-fg">{label}</p>
    <p class="text-[11px] text-muted tabular-nums">
      {#if remaining >= 0}{remaining} left{:else}{Math.abs(remaining)} over{/if}
    </p>
  </div>
</div>
