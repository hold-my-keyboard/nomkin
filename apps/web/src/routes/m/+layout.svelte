<script lang="ts">
  import { getContext, onMount, type Snippet } from 'svelte'
  import { goto } from '$app/navigation'
  import { page } from '$app/state'
  import {
    BookOpen,
    CalendarDays,
    CloudOff,
    Droplet,
    Dumbbell,
    Loader2,
    LogIn,
    MessageCircle,
    Mic,
    Monitor,
    Package,
    Plus,
    Server,
    ShoppingBasket,
    Sparkles,
    Sprout,
    User,
    UserCircle,
    UtensilsCrossed,
    WifiOff,
    X,
  } from '@lucide/svelte'
  import {
    applyThemeToElement,
    Badge,
    loadStoredThemePreference,
    resolveEffectiveTheme,
    saveThemePreference,
    ThemePicker,
    type ThemePreference,
  } from '@meal-plan/ui'
  import { hasDiabetesManagement } from '@meal-plan/domain'
  import { appState } from '$lib/client/state.svelte'
  import FamilyInboxDrawer from '$lib/components/FamilyInboxDrawer.svelte'
  import JobQueueDrawer from '$lib/components/JobQueueDrawer.svelte'
  import { createMobileShellContext } from './_lib/context.svelte'

  interface Props {
    children?: Snippet
  }

  let { children }: Props = $props()

  interface ThemeContext {
    preference: ThemePreference
    setPreference: (next: ThemePreference) => void
  }

  const rootThemeCtx = getContext<ThemeContext | undefined>('meal-plan:theme')
  let fallbackPref = $state<ThemePreference>(loadStoredThemePreference())

  const themePreference = $derived(rootThemeCtx ? rootThemeCtx.preference : fallbackPref)

  function handleThemeChange(next: ThemePreference) {
    if (rootThemeCtx) {
      rootThemeCtx.setPreference(next)
      return
    }
    fallbackPref = next
    saveThemePreference(next)
    if (typeof document !== 'undefined') {
      const osDark = window.matchMedia('(prefers-color-scheme: dark)').matches
      applyThemeToElement(document.documentElement, resolveEffectiveTheme(next, osDark))
    }
  }

  const shell = createMobileShellContext()
  let isAndroidApp = $state(false)

  onMount(() => {
    isAndroidApp =
      typeof window !== 'undefined' &&
      Boolean(
        (window as unknown as { MealPlanAndroid?: { openServerSettings?: () => void } }).MealPlanAndroid,
      )
    return shell.initClient()
  })

  function openAndroidServerSettings() {
    ;(
      window as unknown as { MealPlanAndroid?: { openServerSettings?: () => void } }
    ).MealPlanAndroid?.openServerSettings?.()
  }

  const pathname = $derived(page.url.pathname)
  const isToday = $derived(pathname === '/m' || pathname === '/m/')
  const isMove = $derived(pathname.startsWith('/m/move'))
  const isVoice = $derived(pathname.startsWith('/m/voice'))
  const isCrew = $derived(pathname.startsWith('/m/chat') || isVoice)
  const isPlan = $derived(pathname.startsWith('/m/plan'))
  const isGlucose = $derived(pathname.startsWith('/m/glucose'))
  const isCookbook = $derived(
    pathname.startsWith('/m/cookbook') || pathname.startsWith('/m/recipes'),
  )
  const isGroceries = $derived(pathname.startsWith('/m/groceries'))

  async function handleLogPlusTap() {
    if (!isToday) {
      await goto('/m')
    }
    shell.triggerQuickCapture()
  }

  async function handleQueueBadgeTap() {
    if (shell.offlineQueue.length > 0 && shell.online) {
      await shell.flushOfflineQueue()
    }
    if (!isToday) {
      await goto('/m')
    }
  }
</script>

<div class="min-h-dvh bg-bg text-fg">
  <div class="max-w-md mx-auto min-h-dvh pb-24 flex flex-col relative overflow-x-clip">
    <!-- Sticky Mobile Header -->
    <header class="sticky top-0 z-30 border-b border-border bg-surface/95 backdrop-blur-md">
      <div class="flex items-center justify-between gap-2 px-3.5 pt-2.5 pb-2">
        <div class="flex items-center gap-2 min-w-0">
          <a href="/m" class="inline-flex items-center gap-2 min-w-0">
            <img
              src="/brand/nomkin-icon.png"
              alt="Nomkin"
              class="h-8 w-8 shrink-0 rounded-xl border border-primary/35 shadow-xs pixel-art"
            />
            <div class="min-w-0">
              <p class="text-xs font-extrabold tracking-tight text-fg leading-none truncate">
                {shell.household?.name ?? 'Nomkin'}
              </p>
              <p class="mt-0.5 text-[10px] text-muted leading-none flex items-center gap-1">
                {#if !shell.online}
                  <WifiOff class="h-2.5 w-2.5 text-warning" /> Offline Mode
                {:else}
                  Nomkin Companion
                {/if}
              </p>
            </div>
          </a>
        </div>

        <div class="flex items-center gap-1 shrink-0">
          {#if shell.user?.id}
            <FamilyInboxDrawer compact={true} userId={shell.user.id} members={shell.members} />
            <JobQueueDrawer compact={true} userId={shell.user.id} />
          {/if}
          {#if shell.totalPendingCount > 0}
            <button
              type="button"
              onclick={handleQueueBadgeTap}
              class="inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning/15 px-2 py-1 text-[11px] font-semibold text-warning cursor-pointer"
              title="Pending offline sync and nutrition updates"
            >
              {#if shell.syncingQueue}
                <Loader2 class="h-3 w-3 animate-spin" />
              {:else if shell.offlineQueue.length > 0 && !shell.online}
                <CloudOff class="h-3 w-3" />
              {:else}
                <Sparkles class="h-3 w-3 animate-pulse" />
              {/if}
              <span class="tabular-nums">{shell.totalPendingCount}</span>
            </button>
          {/if}

          {#if shell.voiceReady}
            <a
              href="/m/voice"
              class={`inline-flex h-8 w-8 items-center justify-center rounded-full border transition ${
                isVoice
                  ? 'border-primary bg-primary text-primary-fg shadow-xs'
                  : 'border-primary/40 bg-sidebar-accent text-sidebar-accent-fg hover:brightness-95'
              }`}
              title="Voice Mode"
              aria-label="Open Voice Mode"
            >
              <Mic class="h-3.5 w-3.5" />
            </a>
          {/if}

          {#if isAndroidApp}
            <button
              type="button"
              onclick={openAndroidServerSettings}
              class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface-raised text-muted hover:text-fg hover:bg-hover transition cursor-pointer"
              title="Change Nomkin Server URL"
              aria-label="Change Nomkin Server URL"
            >
              <Server class="h-3.5 w-3.5" />
            </button>
          {/if}

          <a
            href="/settings/profile"
            class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface-raised text-muted hover:text-fg hover:bg-hover transition"
            title="My Profile & Goals"
            aria-label="My Profile & Goals"
          >
            <UserCircle class="h-4 w-4" />
          </a>

          <a
            href="/"
            class="inline-flex h-8 w-8 sm:w-auto items-center justify-center gap-1 rounded-lg border border-border bg-surface-raised sm:px-2 text-xs font-medium text-muted hover:text-fg hover:bg-hover transition"
            title="Switch to Desktop Workspace"
            aria-label="Switch to Desktop Workspace"
          >
            <Monitor class="h-3.5 w-3.5" />
            <span class="hidden sm:inline text-[11px]">Desktop</span>
          </a>

          <ThemePicker preference={themePreference} onchange={handleThemeChange} align="end" />
        </div>
      </div>

      <!-- Active Member Pill Switcher -->
      <div class="px-3.5 pb-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
        {#if shell.members.length > 0}
          {#each shell.members as member (member.id)}
            {@const active = shell.activeMember?.id === member.id}
            {@const isChild = member.role === 'child' || member.goalKind === 'child_growth'}
            <button
              type="button"
              onclick={() => shell.selectMember(member.id)}
              class={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition cursor-pointer ${
                active
                  ? 'border-primary bg-primary text-primary-fg shadow-xs'
                  : 'border-border bg-surface-raised text-fg hover:bg-hover'
              }`}
            >
              {#if isChild}
                <Sprout class={`h-3.5 w-3.5 ${active ? 'text-primary-fg' : 'text-success'}`} />
              {:else}
                <User class={`h-3.5 w-3.5 ${active ? 'text-primary-fg' : 'text-muted'}`} />
              {/if}
              <span>{member.displayName}</span>
              {#if isChild}
                <span
                  class={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${
                    active ? 'bg-primary-fg/20 text-primary-fg' : 'bg-success/15 text-success'
                  }`}
                >
                  Kid
                </span>
              {/if}
            </button>
          {/each}
        {:else if shell.authLoaded && shell.unauthorized}
          <a
            href="/login"
            class="w-full flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-sidebar-accent px-3 py-1.5 text-xs text-sidebar-accent-fg"
          >
            <span class="truncate">Sign in to sync family logs — offline capture still works!</span>
            <span class="inline-flex items-center gap-1 font-semibold shrink-0">
              <LogIn class="h-3.5 w-3.5" /> Sign in
            </span>
          </a>
        {:else}
          <div class="flex items-center gap-1.5">
            <Badge tone="neutral">Loading family profiles...</Badge>
          </div>
        {/if}
      </div>
      <!-- Quick Mobile Kitchen Shortcuts -->
      <div class="flex items-center gap-1.5 px-3.5 pb-2 text-[11px]">
        <a
          href="/m/plan"
          class={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-semibold transition ${
            isPlan ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg' : 'border-border bg-surface-raised text-muted hover:text-fg'
          }`}
        >
          <UtensilsCrossed class="h-3 w-3" /> Weekly Plan
        </a>
        <a
          href="/m/cookbook"
          class={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-semibold transition ${
            isCookbook ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg' : 'border-border bg-surface-raised text-muted hover:text-fg'
          }`}
        >
          <BookOpen class="h-3 w-3" /> Cookbooks
        </a>
        {#if shell.pantryEnabled}
          <a
            href="/pantry"
            class="inline-flex items-center gap-1 rounded-full border border-border bg-surface-raised px-2.5 py-0.5 font-semibold text-muted hover:text-fg transition"
          >
            <Package class="h-3 w-3" /> Pantry
          </a>
        {/if}
        {#if shell.members.some((m) => hasDiabetesManagement(m as Parameters<typeof hasDiabetesManagement>[0]))}
          <a
            href="/m/glucose"
            class={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-semibold transition ${
              isGlucose ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg' : 'border-border bg-surface-raised text-muted hover:text-fg'
            }`}
          >
            <Droplet class="h-3 w-3" /> BG
          </a>
        {/if}
      </div>
    </header>

    <!-- Main Mobile Content -->
    <main class="flex-1 flex flex-col min-w-0">
      {@render children?.()}
    </main>

    <!-- Mobile Toast Stack (sits cleanly above bottom nav) -->
    {#if appState.toasts.length > 0}
      <div class="fixed bottom-20 inset-x-0 z-40 mx-auto max-w-md px-3 space-y-1.5 pointer-events-none">
        {#each appState.toasts as toast (toast.id)}
          <div
            class={`pointer-events-auto flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-medium shadow-md backdrop-blur ${
              toast.tone === 'success'
                ? 'border-success/40 bg-surface text-success'
                : toast.tone === 'danger'
                  ? 'border-danger/40 bg-surface text-danger'
                  : toast.tone === 'warning'
                    ? 'border-warning/40 bg-surface text-warning'
                    : 'border-border bg-surface text-fg'
            }`}
          >
            <span class="min-w-0 flex-1">{toast.message}</span>
            <button
              type="button"
              onclick={() => appState.dismissToast(toast.id)}
              aria-label="Dismiss notification"
              class="shrink-0 cursor-pointer text-muted hover:text-fg"
            >
              <X class="h-3.5 w-3.5" />
            </button>
          </div>
        {/each}
      </div>
    {/if}

    <!-- Fixed Thumb-Zone Bottom Navigation Bar (Compact 5-column bar fits 360px–390px phones cleanly) -->
    <nav
      aria-label="Mobile navigation"
      class="fixed bottom-0 inset-x-0 z-30 border-t border-border bg-surface/95 backdrop-blur-md pb-safe"
    >
      <div class="max-w-md mx-auto grid grid-cols-5 gap-0.5 px-1 pt-1.5 pb-1">
        <a
          href="/m"
          class={`flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 min-h-[52px] transition ${
            isToday
              ? 'text-primary bg-sidebar-accent/70 font-semibold'
              : 'text-muted hover:text-fg hover:bg-hover'
          }`}
        >
          <CalendarDays class="h-4.5 w-4.5" />
          <span class="text-[10px] leading-none truncate max-w-full">Today</span>
        </a>

        <button
          type="button"
          onclick={handleLogPlusTap}
          class="flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 min-h-[52px] bg-primary text-primary-fg shadow-xs hover:brightness-110 active:scale-[0.98] transition cursor-pointer"
        >
          <Plus class="h-4.5 w-4.5" />
          <span class="text-[10px] font-semibold leading-none truncate max-w-full">Log+</span>
        </button>

        <a
          href="/m/move"
          class={`flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 min-h-[52px] transition ${
            isMove
              ? 'text-primary bg-sidebar-accent/70 font-semibold'
              : 'text-muted hover:text-fg hover:bg-hover'
          }`}
        >
          <Dumbbell class="h-4.5 w-4.5" />
          <span class="text-[10px] leading-none truncate max-w-full">Move</span>
        </a>

        <a
          href="/m/chat"
          class={`flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 min-h-[52px] transition ${
            isCrew
              ? 'text-primary bg-sidebar-accent/70 font-semibold'
              : 'text-muted hover:text-fg hover:bg-hover'
          }`}
        >
          <MessageCircle class="h-4.5 w-4.5" />
          <span class="text-[10px] leading-none truncate max-w-full">Crew</span>
        </a>

        <a
          href="/m/groceries"
          class={`flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 min-h-[52px] transition ${
            isGroceries
              ? 'text-primary bg-sidebar-accent/70 font-semibold'
              : 'text-muted hover:text-fg hover:bg-hover'
          }`}
        >
          <ShoppingBasket class="h-4.5 w-4.5" />
          <span class="text-[10px] leading-none truncate max-w-full">Shop</span>
        </a>
      </div>
    </nav>
  </div>
</div>

<style>
  .pb-safe {
    padding-bottom: max(0.35rem, env(safe-area-inset-bottom));
  }
  .no-scrollbar::-webkit-scrollbar {
    display: none;
  }
  .no-scrollbar {
    -ms-overflow-style: none;
    scrollbar-width: none;
  }
</style>
