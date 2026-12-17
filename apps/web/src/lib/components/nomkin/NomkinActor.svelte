<script lang="ts">
  import {
    NOMKIN_STAFF,
    type NomkinMood,
    type NomkinStaffId,
    type NomkinStaffMember,
  } from '$lib/client/nomkin-staff'
  import NomkinPixelSprite from './NomkinPixelSprite.svelte'

  interface Props {
    staff?: NomkinStaffId | NomkinStaffMember
    mood?: NomkinMood
    facing?: 'left' | 'right'
    accessory?: string | null
    speech?: string | null
    subtext?: string | null
    size?: 'sm' | 'md' | 'lg'
    showRole?: boolean
    thinking?: boolean
    onclick?: () => void
    class?: string
  }

  let {
    staff = 'chef',
    mood,
    facing = 'right',
    accessory = null,
    speech = null,
    subtext = null,
    size = 'md',
    showRole = false,
    thinking = false,
    onclick,
    class: className = '',
  }: Props = $props()

  const member = $derived(
    (typeof staff === 'string' ? NOMKIN_STAFF[staff] : staff) ?? NOMKIN_STAFF.chef,
  )
  const effectiveMood = $derived(mood ?? member.defaultMood)

  const animClass = $derived.by(() => {
    switch (effectiveMood) {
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
      case 'eating':
        return 'nomkin-anim-eating'
      case 'workout':
        return 'nomkin-anim-workout'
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

  const shadowSizes: Record<NonNullable<Props['size']>, string> = {
    sm: 'w-7 h-1.5',
    md: 'w-9 h-2',
    lg: 'w-12 h-2.5',
  }
</script>

<div class={`inline-flex items-end gap-2.5 ${className}`}>
  <!-- Animated Pixel Sprite + Ground Shadow -->
  <div class="relative flex flex-col items-center shrink-0 select-none">
    {#if effectiveMood === 'celebrate' || effectiveMood === 'petted'}
      <span
        aria-hidden="true"
        class={`pointer-events-none absolute -top-2 -right-1 text-xs animate-bounce ${
          effectiveMood === 'petted' ? 'text-danger' : 'text-gold'
        }`}
      >
        {effectiveMood === 'petted' ? '♥' : '★'}
      </span>
    {:else if effectiveMood === 'oops'}
      <span
        aria-hidden="true"
        class="pointer-events-none absolute -top-2 -right-1 inline-flex h-4 w-4 items-center justify-center rounded-full bg-danger text-[10px] font-black text-white shadow-sm animate-bounce"
      >
        !
      </span>
    {:else if thinking}
      <span
        aria-hidden="true"
        class="pointer-events-none absolute -top-1.5 -right-1 flex gap-0.5 rounded-full bg-surface border border-border px-1.5 py-0.5 shadow-xs"
      >
        <span class="h-1 w-1 rounded-full bg-primary animate-bounce" style="animation-delay:0ms"></span>
        <span class="h-1 w-1 rounded-full bg-gold animate-bounce" style="animation-delay:140ms"></span>
        <span class="h-1 w-1 rounded-full bg-xp animate-bounce" style="animation-delay:280ms"></span>
      </span>
    {/if}

    <div class={animClass}>
      <NomkinPixelSprite
        staff={member.id}
        mood={effectiveMood}
        {facing}
        {accessory}
        {size}
        class="drop-shadow-sm"
      />
    </div>
    <span
      aria-hidden="true"
      class={`mt-0.5 rounded-full bg-black/40 blur-[1px] ${shadowSizes[size]} ${
        effectiveMood === 'dance' ||
        effectiveMood === 'celebrate' ||
        effectiveMood === 'walk' ||
        effectiveMood === 'workout'
          ? 'nomkin-shadow'
          : 'opacity-25'
      }`}
    ></span>
  </div>

  <!-- Speech Bubble -->
  {#if speech}
    {#if onclick}
      <button
        type="button"
        {onclick}
        class={`relative min-w-0 max-w-[min(20rem,calc(100vw-2rem))] rounded-2xl rounded-bl-sm border bg-surface px-3 py-2 text-left shadow-sm transition hover:brightness-105 cursor-pointer ${
          effectiveMood === 'oops' ? 'border-danger/55' : member.bubbleAccent
        }`}
      >
        <div class="flex items-center gap-1.5">
          <span class="text-[11px] font-extrabold tracking-tight text-fg">{member.name}</span>
          {#if showRole}
            <span class="text-[10px] font-medium text-muted">· {member.role}</span>
          {/if}
        </div>
        <p class="mt-0.5 text-xs leading-snug text-fg/95 break-words">{speech}</p>
        {#if subtext}
          <p class="mt-0.5 text-[10px] text-muted truncate">{subtext}</p>
        {/if}
      </button>
    {:else}
      <div
        class={`relative min-w-0 max-w-[min(20rem,calc(100vw-2rem))] rounded-2xl rounded-bl-sm border bg-surface px-3 py-2 text-left shadow-sm ${
          effectiveMood === 'oops' ? 'border-danger/55' : member.bubbleAccent
        }`}
      >
        <div class="flex items-center gap-1.5">
          <span class="text-[11px] font-extrabold tracking-tight text-fg">{member.name}</span>
          {#if showRole}
            <span class="text-[10px] font-medium text-muted">· {member.role}</span>
          {/if}
        </div>
        <p class="mt-0.5 text-xs leading-snug text-fg/95 break-words">{speech}</p>
        {#if subtext}
          <p class="mt-0.5 text-[10px] text-muted truncate">{subtext}</p>
        {/if}
      </div>
    {/if}
  {/if}
</div>
