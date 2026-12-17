<script lang="ts">
  import { NOMKIN_STAFF, type NomkinMood, type NomkinStaffId } from '$lib/client/nomkin-staff'

  interface Props {
    staff?: NomkinStaffId
    mood?: NomkinMood
    facing?: 'left' | 'right'
    accessory?: string | null
    size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'
    animate?: boolean
    class?: string
  }

  let {
    staff = 'chat',
    mood = 'idle',
    facing = 'right',
    accessory = null,
    size = 'md',
    animate = false,
    class: className = '',
  }: Props = $props()

  const sizeClass: Record<NonNullable<Props['size']>, string> = {
    xs: 'h-6 w-6',
    sm: 'h-9 w-9',
    md: 'h-14 w-14',
    lg: 'h-20 w-20',
    xl: 'h-24 w-24',
  }

  const member = $derived(NOMKIN_STAFF[staff] ?? NOMKIN_STAFF.chat)

  const animClass = $derived.by(() => {
    if (!animate) return ''
    switch (mood) {
      case 'walk':
        return 'nomkin-anim-walk'
      case 'dance':
        return 'nomkin-anim-dance'
      case 'wiggle':
        return 'nomkin-anim-wiggle'
      case 'think':
        return 'nomkin-anim-think'
      case 'celebrate':
        return 'nomkin-anim-celebrate'
      case 'oops':
        return 'nomkin-anim-oops'
      case 'workout':
        return 'nomkin-anim-workout'
      case 'eating':
        return 'nomkin-anim-eating'
      case 'sleep':
        return 'nomkin-anim-sleep'
      case 'petted':
        return 'nomkin-anim-petted'
      case 'idle':
        return 'nomkin-anim-idle'
      default:
        return ''
    }
  })
</script>

<span
  aria-hidden="true"
  class={`relative inline-flex shrink-0 items-center justify-center select-none ${sizeClass[size]} ${animClass} ${className}`}
>
  <img
    src={member.sprite}
    alt={member.name}
    draggable="false"
    class={`h-full w-full object-contain pixel-art select-none ${facing === 'left' ? '-scale-x-100' : ''} ${
      mood === 'sleep' ? 'opacity-80 brightness-90' : ''
    }`}
  />

  <!-- Companion Wardrobe Accessory Overlays (Today HQ Tamagotchi Gear) -->
  {#if accessory === 'crown'}
    <span class="pointer-events-none absolute -top-1.5 left-1/2 -translate-x-1/2 rounded-sm bg-gold px-1 text-[9px] font-black leading-none text-surface shadow-xs">
      ♛
    </span>
  {:else if accessory === 'chef-hat'}
    <span class="pointer-events-none absolute -top-1.5 left-1/2 -translate-x-1/2 rounded-full border border-border bg-surface px-1 py-0.25 text-[8px] font-bold leading-none text-fg shadow-xs">
      ★
    </span>
  {:else if accessory === 'shades'}
    <span class="pointer-events-none absolute top-[43%] left-1/2 -translate-x-1/2 flex items-center gap-0.5">
      <span class="h-1.5 w-3 rounded-[2px] bg-fg border border-gold/70 shadow-xs"></span>
      <span class="h-0.5 w-1 bg-fg"></span>
      <span class="h-1.5 w-3 rounded-[2px] bg-fg border border-gold/70 shadow-xs"></span>
    </span>
  {:else if accessory === 'headband'}
    <span class="pointer-events-none absolute top-[26%] inset-x-[18%] h-1 rounded-full bg-streak border border-gold/70"></span>
  {:else if accessory === 'sprout-gold'}
    <span class="pointer-events-none absolute -top-1 right-[24%] h-2.5 w-2.5 rounded-full bg-gold/90 ring-2 ring-gold/40"></span>
  {:else if accessory === 'star-pin'}
    <span class="pointer-events-none absolute bottom-[22%] left-[22%] text-[10px] leading-none text-gold drop-shadow-xs">
      ★
    </span>
  {/if}

  <!-- Floating Status Particles -->
  {#if mood === 'sleep'}
    <span class="pointer-events-none -top-1 -right-1 absolute rounded-full bg-surface/95 border border-border px-1 text-[8px] font-bold text-xp shadow-xs">
      zzz
    </span>
  {:else if mood === 'petted'}
    <span class="pointer-events-none -top-1 -right-1 absolute text-xs leading-none text-danger animate-bounce">
      ♥
    </span>
  {:else if mood === 'celebrate'}
    <span class="pointer-events-none -top-1 -right-1 absolute text-xs leading-none text-gold animate-bounce">
      ★
    </span>
  {:else if mood === 'oops'}
    <span class="pointer-events-none -top-1 -right-1 absolute inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-danger text-[9px] font-black text-white shadow-xs">
      !
    </span>
  {/if}
</span>
