<script lang="ts">
  import { Palette, Sparkles } from '@lucide/svelte'
  import Popover from './Popover.svelte'
  import Tabs, { type TabItem } from './Tabs.svelte'
  import {
    THEME_PRESETS,
    normalizeThemeId,
    type ThemeMode,
    type ThemePreference,
  } from '../themes'

  interface Props {
    preference: ThemePreference
    onchange: (next: ThemePreference) => void
    align?: 'start' | 'center' | 'end'
    side?: 'top' | 'bottom' | 'left' | 'right'
    class?: string
    inline?: boolean
  }

  let {
    preference,
    onchange,
    align = 'end',
    side = 'bottom',
    class: className = '',
    inline = false,
  }: Props = $props()

  let open = $state(false)

  const lightPresets = THEME_PRESETS.filter((p) => p.mode === 'light')
  const darkPresets = THEME_PRESETS.filter((p) => p.mode === 'dark')
  const activeLight = $derived(normalizeThemeId(preference.lightTheme, 'light'))
  const activeDark = $derived(normalizeThemeId(preference.darkTheme, 'dark'))

  const modeItems: TabItem[] = [
    { value: 'system', label: 'Auto' },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
  ]

  function setMode(mode: ThemeMode) {
    onchange({ ...preference, mode })
  }

  function pickLight(id: string) {
    onchange({ ...preference, lightTheme: id })
    open = false
  }

  function pickDark(id: string) {
    onchange({ ...preference, darkTheme: id })
    open = false
  }
</script>

{#snippet appearancePanel()}
  <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
    <span class="inline-flex items-center gap-1.5 text-xs font-semibold text-fg">
      <Sparkles class="h-3.5 w-3.5 text-gold" />
      Themes
    </span>
    <Tabs
      value={preference.mode}
      items={modeItems}
      onchange={(v) => setMode(v as ThemeMode)}
    />
  </div>

  <div class="max-h-88 space-y-3 overflow-y-auto pr-1">
    <div>
      <p class="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">Light Worlds</p>
      <div class="grid grid-cols-2 gap-1.5">
        {#each lightPresets as preset (preset.id)}
          <button
            type="button"
            aria-pressed={activeLight === preset.id}
            onclick={() => pickLight(preset.id)}
            class={`flex cursor-pointer items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
              activeLight === preset.id
                ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg shadow-xs'
                : 'border-border bg-surface-raised text-fg hover:bg-hover'
            }`}
          >
            <span class="flex shrink-0 -space-x-1">
              {#each preset.swatch as color, i (i)}
                <span class="h-3.5 w-3.5 rounded-full border border-black/20" style={`background:${color}`}></span>
              {/each}
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-xs font-semibold leading-tight">{preset.label}</span>
              <span class="block truncate text-[10px] opacity-75">{preset.tagline}</span>
            </span>
          </button>
        {/each}
      </div>
    </div>

    <div>
      <p class="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">Dark Worlds</p>
      <div class="grid grid-cols-2 gap-1.5">
        {#each darkPresets as preset (preset.id)}
          <button
            type="button"
            aria-pressed={activeDark === preset.id}
            onclick={() => pickDark(preset.id)}
            class={`flex cursor-pointer items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
              activeDark === preset.id
                ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg shadow-xs'
                : 'border-border bg-surface-raised text-fg hover:bg-hover'
            }`}
          >
            <span class="flex shrink-0 -space-x-1">
              {#each preset.swatch as color, i (i)}
                <span class="h-3.5 w-3.5 rounded-full border border-white/20" style={`background:${color}`}></span>
              {/each}
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-xs font-semibold leading-tight">{preset.label}</span>
              <span class="block truncate text-[10px] opacity-75">{preset.tagline}</span>
            </span>
          </button>
        {/each}
      </div>
    </div>
  </div>
{/snippet}

{#if inline}
  <div class={`w-full ${className}`}>
    {@render appearancePanel()}
  </div>
{:else}
  <Popover
    bind:open
    {align}
    {side}
    triggerAriaLabel="Theme & light/dark mode"
    triggerTitle="Theme & light/dark mode"
    class={`w-88 max-w-[calc(100vw-1.5rem)] ${className}`}
  >
    {#snippet trigger()}
      <Palette class="h-3.5 w-3.5 text-primary" />
      <span class="hidden sm:inline">Theme</span>
    {/snippet}

    {@render appearancePanel()}
  </Popover>
{/if}
