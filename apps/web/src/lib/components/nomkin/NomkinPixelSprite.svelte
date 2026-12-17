<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import type { NomkinMood, NomkinStaffId } from '$lib/client/nomkin-staff'

  interface Props {
    staff?: NomkinStaffId
    mood?: NomkinMood
    facing?: 'left' | 'right'
    accessory?: string | null
    size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'
    class?: string
  }

  let {
    staff = 'chat',
    mood = 'idle',
    facing = 'right',
    accessory = null,
    size = 'md',
    class: className = '',
  }: Props = $props()

  let frame = $state<0 | 1 | 2 | 3>(0)
  let reduceMotion = $state(false)
  let frameTimer: ReturnType<typeof setInterval> | null = null

  const sizeClass: Record<NonNullable<Props['size']>, string> = {
    xs: 'h-6 w-6',
    sm: 'h-9 w-9',
    md: 'h-14 w-14',
    lg: 'h-20 w-20',
    xl: 'h-24 w-24',
  }

  onMount(() => {
    if (typeof window === 'undefined') return
    reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduceMotion) return
    frameTimer = setInterval(() => {
      frame = ((frame + 1) % 4) as 0 | 1 | 2 | 3
    }, 340)
  })

  onDestroy(() => {
    if (frameTimer) {
      clearInterval(frameTimer)
      frameTimer = null
    }
  })

  /** Palette anchored strictly to @meal-plan/ui CSS theme variables */
  const bodyColor = $derived.by(() => {
    switch (staff) {
      case 'chef':
        return 'var(--mp-primary)'
      case 'researcher':
        return 'var(--mp-xp)'
      case 'vision':
        return 'var(--mp-level)'
      case 'shopper':
        return 'var(--mp-gold)'
      case 'scribe':
        return 'var(--mp-warning)'
      case 'coach':
        return 'var(--mp-streak)'
      case 'keeper':
        return 'var(--mp-success)'
      default:
        return 'var(--mp-primary)'
    }
  })

  const accentColor = $derived.by(() => {
    switch (staff) {
      case 'chef':
        return 'var(--mp-gold)'
      case 'researcher':
        return 'var(--mp-primary)'
      case 'vision':
        return 'var(--mp-gold)'
      case 'shopper':
        return 'var(--mp-primary)'
      case 'scribe':
        return 'var(--mp-xp)'
      case 'coach':
        return 'var(--mp-gold)'
      case 'keeper':
        return 'var(--mp-xp)'
      default:
        return 'var(--mp-gold)'
    }
  })

  const isBlink = $derived(!reduceMotion && mood === 'idle' && frame === 3)
  const isSleep = $derived(mood === 'sleep')
  const isWalking = $derived(mood === 'walk')
  const isCelebrating = $derived(mood === 'celebrate' || mood === 'dance' || mood === 'petted')
  const isOops = $derived(mood === 'oops')
  const isWorkout = $derived(mood === 'workout')
  const isEating = $derived(mood === 'eating')
  const bounceY = $derived(
    reduceMotion
      ? 0
      : mood === 'celebrate' || mood === 'workout'
        ? frame % 2 === 1
          ? -2
          : 0
        : mood === 'walk' || mood === 'dance'
          ? frame % 2 === 1
            ? -1
            : 0
          : frame === 2
            ? -1
            : 0,
  )
  const leftFootY = $derived(isWalking && !reduceMotion && frame % 2 === 0 ? 25 : 26)
  const rightFootY = $derived(isWalking && !reduceMotion && frame % 2 === 1 ? 25 : 26)
  const effAcc = $derived(accessory ?? null)
</script>

<svg
  viewBox="0 0 32 32"
  shape-rendering="crispEdges"
  aria-hidden="true"
  class={`pixel-art select-none ${sizeClass[size]} ${facing === 'left' ? '-scale-x-100' : ''} ${className}`}
>
  <!-- Soft Ground Shadow -->
  <rect x="8" y="29" width="16" height="2" rx="1" fill="var(--mp-fg)" opacity="0.18" />

  <g transform={`translate(0 ${bounceY})`}>
    <!-- Staff Hat / Silhouette Top -->
    {#if staff === 'chef' || effAcc === 'chef-hat'}
      <!-- Crisp White Pixel Chef Toque -->
      <rect x="9" y="3" width="14" height="5" fill="var(--mp-surface)" />
      <rect x="11" y="2" width="10" height="2" fill="var(--mp-surface-raised)" />
      <rect x="9" y="8" width="14" height="2" fill="var(--mp-border)" />
    {:else if effAcc === 'crown'}
      <!-- Golden Companion Crown -->
      <rect x="10" y="3" width="2" height="4" fill="var(--mp-gold)" />
      <rect x="15" y="2" width="2" height="5" fill="var(--mp-gold)" />
      <rect x="20" y="3" width="2" height="4" fill="var(--mp-gold)" />
      <rect x="10" y="6" width="12" height="3" fill="var(--mp-gold)" />
      <rect x="15" y="7" width="2" height="1" fill="var(--mp-xp)" />
    {:else if staff === 'coach' || effAcc === 'headband'}
      <!-- Athletic Sweatband + Side Lightning Spark -->
      <rect x="14" y="6" width="4" height="2" fill="var(--mp-primary)" />
      <rect x="15" y="4" width="2" height="2" fill={effAcc === 'sprout-gold' ? 'var(--mp-gold)' : 'var(--mp-success)'} />
    {:else if staff === 'researcher'}
      <!-- Explorer Cap -->
      <rect x="9" y="6" width="14" height="3" fill="var(--mp-xp)" />
      <rect x="12" y="4" width="8" height="2" fill="var(--mp-xp)" />
      <rect x="21" y="8" width="4" height="1" fill="var(--mp-fg)" opacity="0.6" />
    {:else if staff === 'shopper'}
      <!-- Market Visor -->
      <rect x="9" y="6" width="15" height="3" fill="var(--mp-gold)" />
      <rect x="11" y="7" width="4" height="1" fill="var(--mp-surface)" />
    {:else if staff === 'scribe'}
      <!-- Beret + Feather Quill Accent -->
      <rect x="9" y="6" width="13" height="3" fill="var(--mp-warning)" />
      <rect x="21" y="3" width="2" height="4" fill="var(--mp-xp)" />
    {:else if staff === 'keeper'}
      <!-- Quest Keeper Cap with Star Pin -->
      <rect x="9" y="6" width="14" height="3" fill="var(--mp-level)" />
      <rect x="14" y="4" width="4" height="2" fill="var(--mp-gold)" />
    {:else}
      <!-- Signature Pip Leaf Sprout -->
      <rect x="15" y="6" width="2" height="3" fill="var(--mp-success)" />
      <rect x="12" y="4" width="3" height="2" fill={effAcc === 'sprout-gold' ? 'var(--mp-gold)' : 'var(--mp-success)'} />
      <rect x="17" y="4" width="3" height="2" fill={effAcc === 'sprout-gold' ? 'var(--mp-gold)' : 'var(--mp-primary)'} />
    {/if}

    <!-- Dark Crisp Pixel Outline -->
    <rect x="8" y="9" width="16" height="1" fill="var(--mp-fg)" opacity="0.7" />
    <rect x="7" y="10" width="1" height="14" fill="var(--mp-fg)" opacity="0.7" />
    <rect x="24" y="10" width="1" height="14" fill="var(--mp-fg)" opacity="0.7" />
    <rect x="8" y="24" width="16" height="1" fill="var(--mp-fg)" opacity="0.7" />

    <!-- Chibi Round Pixel Body -->
    <rect x="8" y="10" width="16" height="14" fill={bodyColor} />
    <!-- Top Specular Highlight -->
    <rect x="10" y="11" width="10" height="2" fill="var(--mp-surface)" opacity="0.28" />
    <!-- Cozy Cream Belly Patch -->
    <rect x="11" y="19" width="10" height="4" fill="var(--mp-surface-raised)" opacity="0.92" />

    <!-- Sport Sweatband Strip for Bolt or Equipped Headband -->
    {#if staff === 'coach' || effAcc === 'headband'}
      <rect x="8" y="11" width="16" height="2" fill="var(--mp-surface)" />
      <rect x="19" y="11" width="3" height="2" fill="var(--mp-gold)" />
    {/if}

    <!-- Camera Goggles for Lens (vision) or Cool Shades Accessory -->
    {#if staff === 'vision' || effAcc === 'shades'}
      <rect x="9" y="14" width="6" height="4" fill="var(--mp-fg)" />
      <rect x="17" y="14" width="6" height="4" fill="var(--mp-fg)" />
      <rect x="15" y="15" width="2" height="1" fill="var(--mp-fg)" />
      <rect x="10" y="15" width="2" height="2" fill={staff === 'vision' ? 'var(--mp-xp)' : 'var(--mp-gold)'} />
      <rect x="18" y="15" width="2" height="2" fill={staff === 'vision' ? 'var(--mp-xp)' : 'var(--mp-gold)'} />
    {:else if isSleep}
      <!-- Closed Sleepy Eyes -->
      <rect x="11" y="16" width="3" height="1" fill="var(--mp-fg)" />
      <rect x="18" y="16" width="3" height="1" fill="var(--mp-fg)" />
    {:else if isOops}
      <!-- Surprised X/Wide Eyes -->
      <rect x="11" y="14" width="3" height="3" fill="var(--mp-surface)" />
      <rect x="18" y="14" width="3" height="3" fill="var(--mp-surface)" />
      <rect x="12" y="15" width="1" height="1" fill="var(--mp-danger)" />
      <rect x="19" y="15" width="1" height="1" fill="var(--mp-danger)" />
    {:else if isBlink}
      <rect x="11" y="16" width="3" height="1" fill="var(--mp-fg)" />
      <rect x="18" y="16" width="3" height="1" fill="var(--mp-fg)" />
    {:else}
      <!-- Bright Expressive Pixel Eyes -->
      <rect x="11" y="14" width="2" height="3" fill="var(--mp-fg)" />
      <rect x="19" y="14" width="2" height="3" fill="var(--mp-fg)" />
      <rect x="11" y="14" width="1" height="1" fill="var(--mp-surface)" />
      <rect x="19" y="14" width="1" height="1" fill="var(--mp-surface)" />
    {/if}

    <!-- Cheek Blush -->
    <rect x="9" y="17" width="2" height="1" fill="var(--mp-danger)" opacity="0.35" />
    <rect x="21" y="17" width="2" height="1" fill="var(--mp-danger)" opacity="0.35" />

    <!-- Expressive Mouth -->
    {#if isEating}
      <rect x="15" y="17" width="2" height="2" fill="var(--mp-fg)" />
      <rect x="25" y="16" width="3" height="3" fill="var(--mp-gold)" />
      <rect x="26" y="17" width="1" height="1" fill="var(--mp-surface)" />
    {:else if isOops}
      <rect x="15" y="18" width="2" height="2" fill="var(--mp-fg)" />
    {:else if isCelebrating}
      <rect x="14" y="17" width="4" height="2" fill="var(--mp-fg)" />
      <rect x="15" y="18" width="2" height="1" fill="var(--mp-danger)" opacity="0.65" />
    {:else}
      <rect x="14" y="18" width="4" height="1" fill="var(--mp-fg)" />
    {/if}

    <!-- Star Pin Accessory -->
    {#if effAcc === 'star-pin' || staff === 'keeper'}
      <rect x="11" y="20" width="2" height="2" fill="var(--mp-gold)" />
    {/if}

    <!-- Arms (Animated for Celebrate / Workout / Idle) -->
    {#if isCelebrating || isWorkout}
      <rect x="5" y={frame % 2 === 0 ? 13 : 15} width="2" height="4" fill={bodyColor} />
      <rect x="25" y={frame % 2 === 1 ? 13 : 15} width="2" height="4" fill={bodyColor} />
    {:else}
      <rect x="5" y="16" width="2" height="4" fill={bodyColor} />
      <rect x="25" y="16" width="2" height="4" fill={bodyColor} />
    {/if}

    <!-- Signature Held Tool Props -->
    {#if staff === 'coach' || isWorkout}
      <!-- Mini Pixel Dumbbell -->
      <rect x="26" y={frame % 2 === 0 ? 10 : 12} width="3" height="2" fill="var(--mp-fg)" />
      <rect x="27" y={frame % 2 === 0 ? 12 : 14} width="1" height="2" fill="var(--mp-muted)" />
    {:else if staff === 'researcher'}
      <!-- Mini Magnifying Glass -->
      <rect x="26" y="14" width="3" height="3" fill="var(--mp-xp)" opacity="0.8" />
      <rect x="28" y="17" width="1" height="3" fill="var(--mp-fg)" />
    {:else if staff === 'keeper'}
      <!-- Mini Quest Checklist Board -->
      <rect x="25" y="15" width="4" height="5" fill="var(--mp-surface)" />
      <rect x="26" y="16" width="2" height="1" fill="var(--mp-success)" />
      <rect x="26" y="18" width="2" height="1" fill="var(--mp-gold)" />
    {:else if staff === 'chef'}
      <!-- Wooden Spoon -->
      <rect x="26" y="13" width="2" height="2" fill={accentColor} />
      <rect x="27" y="15" width="1" height="5" fill={accentColor} />
    {/if}

    <!-- Cozy Animated Pixel Feet -->
    <rect x="10" y={leftFootY} width="4" height="3" fill="var(--mp-fg)" opacity="0.82" />
    <rect x="18" y={rightFootY} width="4" height="3" fill="var(--mp-fg)" opacity="0.82" />
  </g>

  <!-- Floating Status Particles (Sleep Zzz, Celebrate Stars, Pet Heart) -->
  {#if isSleep}
    <rect x="25" y={frame % 2 === 0 ? 4 : 3} width="3" height="1" fill="var(--mp-xp)" />
    <rect x="26" y={frame % 2 === 0 ? 5 : 4} width="1" height="1" fill="var(--mp-xp)" />
    <rect x="25" y={frame % 2 === 0 ? 6 : 5} width="3" height="1" fill="var(--mp-xp)" />
  {:else if mood === 'petted'}
    <rect x="24" y={frame % 2 === 0 ? 4 : 3} width="2" height="2" fill="var(--mp-danger)" />
    <rect x="27" y={frame % 2 === 0 ? 4 : 3} width="2" height="2" fill="var(--mp-danger)" />
    <rect x="25" y={frame % 2 === 0 ? 6 : 5} width="3" height="2" fill="var(--mp-danger)" />
  {:else if mood === 'celebrate'}
    <rect x="3" y={frame % 2 === 0 ? 4 : 6} width="2" height="2" fill="var(--mp-gold)" />
    <rect x="27" y={frame % 2 === 1 ? 4 : 6} width="2" height="2" fill="var(--mp-xp)" />
  {/if}
</svg>
