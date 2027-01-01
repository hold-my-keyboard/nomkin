<script lang="ts">
  import { getContext, onMount, type Snippet } from 'svelte'
  import { page } from '$app/state'
  import { goto } from '$app/navigation'
  import {
    Badge,
    Button,
    Dialog,
    Popover,
    Sheet,
    ThemePicker,
    type ThemePreference,
    type ThemePreset,
  } from '@meal-plan/ui'
  import {
    AlertTriangle,
    AudioWaveform,
    CheckSquare,
    ChefHat,
    ChevronDown,
    Droplet,
    Dumbbell,
    LayoutDashboard,
    LogIn,
    LogOut,
    Menu,
    Package,
    PackageSearch,
    RefreshCw,
    Settings,
    ShieldCheck,
    ShoppingBasket,
    Smartphone,
    Sparkles,
    Sprout,
    Store,
    User,
    Users,
    UtensilsCrossed,
    X,
  } from '@lucide/svelte'
  import { hasDiabetesManagement } from '@meal-plan/domain'
  import { clearAllDrafts } from '$lib/client/draft-storage'
  import { api, type PendingHouseholdLinkDTO } from '$lib/client/api'
  import { appState, isMemberChild } from '$lib/client/state.svelte'
  import FamilyInboxDrawer from '$lib/components/FamilyInboxDrawer.svelte'
  import JobQueueDrawer from '$lib/components/JobQueueDrawer.svelte'
  import VoiceModeModal from '$lib/components/VoiceModeModal.svelte'

  interface Props {
    children?: Snippet
  }

  let { children }: Props = $props()

  const themeCtx = getContext<{
    preference: ThemePreference
    active: ThemePreset
    setPreference: (next: ThemePreference) => void
  }>('meal-plan:theme')

  let mobileDrawerOpen = $state(false)
  let memberMenuOpen = $state({ desktop: false, mobile: false })
  let accountMenuOpen = $state({ desktop: false, mobile: false })

  function closeAllMenus() {
    memberMenuOpen.desktop = false
    memberMenuOpen.mobile = false
    accountMenuOpen.desktop = false
    accountMenuOpen.mobile = false
    mobileDrawerOpen = false
  }

  $effect(() => {
    if (!mobileDrawerOpen) {
      memberMenuOpen.mobile = false
      accountMenuOpen.mobile = false
    }
  })

  interface NavItem {
    href: string
    label: string
    icon: typeof LayoutDashboard
    sprites?: readonly [string, string]
  }

  const hasAnyDiabetesMember = $derived(appState.members.some((m) => hasDiabetesManagement(m)))

  const navGroups = $derived<Array<{ group: string; items: NavItem[] }>>([
    {
      group: 'Daily',
      items: [
        { href: '/', label: 'Today HQ', icon: LayoutDashboard },
        { href: '/log', label: 'Food Log', icon: UtensilsCrossed },
        ...(hasAnyDiabetesMember ? [{ href: '/glucose', label: 'Blood Sugar', icon: Droplet }] : []),
        { href: '/move', label: 'Move', icon: Dumbbell },
        { href: '/quests', label: 'Quests & Habits', icon: CheckSquare },
      ],
    },
    {
      group: 'Kitchen',
      items: [
        { href: '/meals', label: 'Meal Planner', icon: ChefHat },
        { href: '/groceries', label: 'Grocery Lists', icon: ShoppingBasket },
        ...(appState.pantryEnabled ? [{ href: '/pantry', label: 'Pantry', icon: Package }] : []),
        { href: '/catalog', label: 'Product Catalog', icon: PackageSearch },
        { href: '/stores', label: 'Local Stores', icon: Store },
      ],
    },
    {
      group: 'Crew',
      items: [
        { href: '/chat', label: 'Crew Chat', icon: Sparkles, sprites: ['/brand/staff/chat.png', '/brand/staff/chef.png'] },
      ],
    },
  ])

  const allNavItems = $derived(navGroups.flatMap((g) => g.items))

  const currentPath = $derived(page.url.pathname)
  const isChatRoute = $derived(currentPath === '/chat' || currentPath.startsWith('/chat/'))

  const pageTitle = $derived.by(() => {
    if (isChatRoute) return 'Crew Chat'
    if (currentPath.startsWith('/glucose')) return 'Blood Sugar & Diabetes'
    if (currentPath.startsWith('/move')) return 'Move & Exercise'
    if (currentPath.startsWith('/quests')) return 'Quests & Habits'
    if (currentPath.startsWith('/pantry')) return 'Digital Pantry'
    const exact = allNavItems.find((n) => n.href === currentPath)
    if (exact) return exact.label
    if (currentPath.startsWith('/meals/recipes/')) return 'Meal Planner'
    const prefix = allNavItems.find((n) => n.href !== '/' && currentPath.startsWith(`${n.href}/`))
    return prefix?.label ?? 'Nomkin'
  })

  function isActiveRoute(href: string): boolean {
    if (href === '/') return currentPath === '/'
    return currentPath === href || currentPath.startsWith(`${href}/`)
  }

  function handleVoiceModeClick() {
    if (!appState.voiceReady) return
    mobileDrawerOpen = false
    appState.openVoiceMode('kitchen-chat')
  }

  async function handleLogout() {
    clearAllDrafts()
    try {
      await api.logout()
      appState.clearSession()
      closeAllMenus()
      appState.pushToast('Signed out', 'info')
      await goto('/login')
    } catch {
      appState.pushToast('Sign out failed', 'danger')
    }
  }

  let respondingPendingLinkId = $state<string | null>(null)
  let confirmLinkOpen = $state(false)
  let confirmingPendingLink = $state<PendingHouseholdLinkDTO | null>(null)

  function requestAcceptPendingLink(link: PendingHouseholdLinkDTO) {
    if (link.inaccessibleHouseholdName) {
      confirmingPendingLink = link
      confirmLinkOpen = true
      return
    }
    void handleAcceptPendingLink(link)
  }

  function closeConfirmPendingLink() {
    if (respondingPendingLinkId !== null) return
    confirmLinkOpen = false
    confirmingPendingLink = null
  }

  async function handleAcceptPendingLink(link: PendingHouseholdLinkDTO) {
    respondingPendingLinkId = link.memberId
    try {
      await api.acceptPendingHouseholdLink(link.memberId)
      confirmLinkOpen = false
      confirmingPendingLink = null
      clearAllDrafts()
      await appState.refreshSession()
      if (appState.household && appState.household.id !== link.householdId) {
        appState.pushToast(
          `Linked to ${link.householdName}. The app remains open on ${appState.household.name}.`,
          'info',
        )
      } else {
        appState.pushToast(`Joined ${link.householdName}`, 'success')
      }
      await goto('/')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not accept household link', 'danger')
    } finally {
      respondingPendingLinkId = null
    }
  }

  async function handleDeclinePendingLink(memberId: string, householdName: string) {
    respondingPendingLinkId = memberId
    try {
      await api.declinePendingHouseholdLink(memberId)
      await appState.refreshSession()
      appState.pushToast(`Declined link to ${householdName}`, 'info')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not decline household link', 'danger')
    } finally {
      respondingPendingLinkId = null
    }
  }

  onMount(() => {
    void appState.refreshSession()
  })
</script>

{#snippet sidebarBody(isMobile: boolean)}
  {@const slot = isMobile ? 'mobile' : 'desktop'}
  {#if !isMobile}
    <div class="flex h-14 items-center border-b border-border px-4">
      <a href="/" class="flex items-center gap-2.5 group">
        <img
          src="/brand/nomkin-icon.png"
          alt="Nomkin"
          class="h-9 w-9 shrink-0 rounded-xl border border-primary/35 shadow-xs pixel-art transition group-hover:scale-105"
        />
        <div>
          <p class="text-sm font-extrabold tracking-tight leading-tight text-fg">Nomkin</p>
          <p class="text-[10px] font-medium text-muted">Family Food & Cookbooks</p>
        </div>
      </a>
    </div>
  {/if}

  <!-- Active Family Member Switcher -->
  <div class="border-b border-border p-3">
    <Popover
      bind:open={memberMenuOpen[slot]}
      align="start"
      side="bottom"
      class="w-60 p-1.5 space-y-1"
    >
      {#snippet triggerChild({ props })}
        <button
          {...props}
          type="button"
          aria-label="Switch active family profile"
          class="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-left hover:bg-hover transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          <div class="flex items-center gap-2.5 min-w-0">
            <div
              class={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                appState.isKidProfile
                  ? 'bg-success/15 text-success border border-success/30'
                  : 'bg-sidebar-accent text-sidebar-accent-fg border border-primary/25'
              }`}
            >
              {#if appState.isKidProfile}
                <Sprout class="h-4 w-4" />
              {:else}
                {(appState.activeMember?.displayName ?? appState.user?.name ?? 'F').slice(0, 1).toUpperCase()}
              {/if}
            </div>
            <div class="min-w-0">
              <p class="truncate text-xs font-semibold text-fg">
                {appState.activeMember?.displayName ?? (appState.user ? appState.user.name : 'Guest Household')}
              </p>
              <p class="text-[10px] text-muted">
                {#if appState.isKidProfile}
                  Growth-Positive Mode
                {:else if appState.activeMember}
                  {appState.activeMember.dailyCalorieTarget ?? 2000} kcal · {appState.activeMember.role}
                {:else}
                  Switch family profile
                {/if}
              </p>
            </div>
          </div>
          <Users class="h-3.5 w-3.5 text-muted shrink-0" />
        </button>
      {/snippet}

      {#if appState.members.length === 0}
        <p class="px-2.5 py-2 text-xs text-muted">No household profiles yet.</p>
        <a
          href="/settings/family"
          onclick={closeAllMenus}
          class="block rounded-lg bg-primary px-2.5 py-1.5 text-center text-xs font-medium text-primary-fg"
        >
          Set Up Family
        </a>
      {:else}
        {#each appState.members as member (member.id)}
          {@const kid = isMemberChild(member)}
          <button
            type="button"
            onclick={() => {
              appState.setActiveMember(member.id)
              memberMenuOpen[slot] = false
              appState.pushToast(`Switched active profile to ${member.displayName}`, 'info', 2500)
            }}
            class={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition cursor-pointer ${
              appState.activeMember?.id === member.id
                ? 'bg-sidebar-accent text-sidebar-accent-fg font-semibold'
                : 'text-fg hover:bg-hover'
            }`}
          >
            <span class="truncate">{member.displayName}</span>
            {#if kid}
              <Badge tone="success">Growth</Badge>
            {:else}
              <span class="text-[10px] text-muted capitalize">{member.role}</span>
            {/if}
          </button>
        {/each}
        <div class="border-t border-border pt-1">
          <a
            href="/settings/family"
            onclick={closeAllMenus}
            class="block rounded-lg px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-hover"
          >
            + Manage Family & Invites
          </a>
        </div>
      {/if}
    </Popover>
  </div>

  <!-- Everyday Family Workspace Nav -->
  <nav
    aria-label="Workspace navigation"
    class={`px-3 py-3 space-y-3 ${isMobile || isChatRoute ? 'flex-1 min-h-0 overflow-y-auto' : 'flex-auto'}`}
  >
    {#each navGroups as section (section.group)}
      <div class="space-y-1">
        <p class="px-2.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted">
          {section.group}
        </p>
        {#each section.items as item (item.href)}
          {@const active = isActiveRoute(item.href)}
          {@const Icon = item.icon}
          <a
            href={item.href}
            onclick={() => (mobileDrawerOpen = false)}
            class={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition ${
              active
                ? 'bg-sidebar-accent text-sidebar-accent-fg font-semibold shadow-2xs'
                : 'text-fg/85 hover:bg-hover hover:text-fg'
            }`}
          >
            {#if item.sprites}
              <span class="relative inline-flex h-5 w-7 shrink-0 items-center" aria-hidden="true">
                <img src={item.sprites[1]} alt="" class="absolute right-0 top-0.5 h-[18px] w-[18px] pixel-art opacity-90" />
                <img src={item.sprites[0]} alt="" class="relative z-10 h-[18px] w-[18px] pixel-art drop-shadow-2xs" />
              </span>
            {:else}
              <Icon class={`h-4 w-4 shrink-0 ${active ? 'text-primary' : 'text-muted'}`} />
            {/if}
            <span class="truncate">{item.label}</span>
          </a>
        {/each}
      </div>
    {/each}
  </nav>

  <!-- Sidebar Footer: Single Voice Trigger + Account & Settings Popover -->
  <div class="border-t border-border p-3 space-y-2">
    <Button
      type="button"
      size="sm"
      variant="primary"
      class="w-full"
      disabled={!appState.voiceReady}
      aria-disabled={!appState.voiceReady}
      title={appState.voiceReady
        ? 'Open Hands-Free Voice Mode'
        : 'Voice Mode requires an enabled, configured, and verified voice provider in Family AI Providers'}
      onclick={handleVoiceModeClick}
    >
      <AudioWaveform class="h-4 w-4" />
      <span>Hands-Free Voice Mode</span>
    </Button>

    <Popover
      bind:open={accountMenuOpen[slot]}
      side="top"
      align="start"
      class="w-72 max-w-[calc(100vw-1.5rem)] max-h-[min(78dvh,34rem)] overflow-y-auto p-3 space-y-3"
    >
      {#snippet triggerChild({ props })}
        <button
          {...props}
          type="button"
          aria-label="Account and settings"
          class="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-surface px-2.5 py-2 text-left text-xs font-medium text-fg hover:bg-hover transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          <span class="flex items-center gap-2 min-w-0">
            <Settings class="h-3.5 w-3.5 text-muted shrink-0" />
            <span class="truncate">
              {appState.user ? appState.user.name || appState.user.email : 'Account & Settings'}
            </span>
          </span>
          <ChevronDown class="h-3.5 w-3.5 text-muted shrink-0" />
        </button>
      {/snippet}

      <div class="space-y-2.5">
        {#if appState.user}
          <div class="flex items-center justify-between gap-2 border-b border-border pb-2">
            <div class="min-w-0">
              <p class="truncate text-xs font-semibold text-fg">{appState.user.name}</p>
              <p class="truncate text-[11px] text-muted">{appState.user.email}</p>
            </div>
            {#if appState.householdRole}
              <Badge tone="neutral" class="capitalize shrink-0">{appState.householdRole}</Badge>
            {/if}
          </div>

          <a
            href="/settings/profile"
            onclick={closeAllMenus}
            class="flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-sidebar-accent/55 px-2.5 py-2 text-xs font-semibold text-sidebar-accent-fg hover:bg-sidebar-accent transition"
          >
            <span class="flex items-center gap-2 min-w-0">
              <User class="h-3.5 w-3.5 text-primary shrink-0" />
              <span class="truncate">My Profile &amp; Goals</span>
            </span>
            <span class="text-[10px] font-medium text-primary shrink-0">Edit →</span>
          </a>

          <div class="space-y-1">
            <a
              href="/settings/family"
              onclick={closeAllMenus}
              class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-fg hover:bg-hover transition"
            >
              <Users class="h-3.5 w-3.5 text-primary shrink-0" />
              <span>Family & Kitchen Settings</span>
            </a>

            <a
              href="/settings/providers"
              onclick={closeAllMenus}
              class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-fg hover:bg-hover transition"
            >
              <Sparkles class="h-3.5 w-3.5 text-primary shrink-0" />
              <span>Family AI Providers</span>
            </a>
          </div>
        {:else}
          <a
            href="/login"
            onclick={closeAllMenus}
            class="flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-fg hover:brightness-110 transition"
          >
            <LogIn class="h-3.5 w-3.5" /> Sign In / Create Account
          </a>
        {/if}

        {#if appState.isAdmin === true && !appState.isKidProfile}
          <div class="border-t border-border pt-2">
            <p class="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
              Site Administration
            </p>
            <a
              href="/admin/providers"
              onclick={closeAllMenus}
              class="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-fg hover:bg-hover transition"
            >
              <span class="flex items-center gap-2">
                <ShieldCheck class="h-3.5 w-3.5 text-primary shrink-0" />
                <span>Site Admin Console</span>
              </span>
              <Badge tone="primary">Admin</Badge>
            </a>
          </div>
        {/if}

        {#if themeCtx}
          <div class="border-t border-border pt-2.5">
            <ThemePicker inline={true} preference={themeCtx.preference} onchange={themeCtx.setPreference} />
          </div>
        {/if}

        <div class="border-t border-border pt-2 flex items-center justify-between gap-2">
          <a
            href="/m"
            onclick={closeAllMenus}
            class="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-fg hover:bg-hover transition"
          >
            <Smartphone class="h-3.5 w-3.5 text-primary shrink-0" />
            <span>Mobile Companion (/m)</span>
          </a>

          {#if appState.user}
            <Button type="button" size="sm" variant="ghost" onclick={handleLogout} title="Sign out">
              <LogOut class="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </Button>
          {/if}
        </div>
      </div>
    </Popover>
  </div>
{/snippet}

<div class={`flex bg-bg text-fg ${isChatRoute ? 'h-dvh overflow-hidden' : 'min-h-dvh'}`}>
  <!-- Desktop Left Workspace Sidebar -->
  <aside
    class={`hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col border-r border-border bg-sidebar ${
      isChatRoute ? 'lg:h-full' : 'lg:sticky lg:bottom-0 lg:self-end lg:min-h-dvh'
    }`}
  >
    {@render sidebarBody(false)}
  </aside>

  <!-- Mobile Left Navigation Sheet -->
  <Sheet
    bind:open={mobileDrawerOpen}
    side="left"
    title="Nomkin"
    description="Family Food & Cookbooks"
    padded={false}
    class="bg-sidebar"
    bodyClass="flex flex-col"
  >
    {@render sidebarBody(true)}
  </Sheet>

  <!-- Right Main Column -->
  <div class="flex min-w-0 min-h-0 flex-1 flex-col">
    <!-- Calm Top Header -->
    <header class="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-border bg-surface/90 px-4 lg:px-6 backdrop-blur">
      <div class="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onclick={() => (mobileDrawerOpen = true)}
          aria-label="Open menu"
          class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-raised text-fg hover:bg-hover lg:hidden cursor-pointer"
        >
          <Menu class="h-4 w-4" />
        </button>

        <h1 class="truncate text-base font-bold text-fg">{pageTitle}</h1>

        {#if appState.isKidProfile}
          <Badge tone="success" class="shrink-0">
            <Sprout class="h-3 w-3" /> Pediatric Growth-Positive View
          </Badge>
        {:else if appState.household}
          <span class="hidden md:inline truncate text-xs text-muted">· {appState.household.name}</span>
        {/if}
      </div>

      <div class="flex items-center gap-2 shrink-0">
        {#if appState.user}
          <svelte:boundary
            onerror={(err) => {
              console.error('[nomkin:boundary:family-inbox]', err)
            }}
          >
            <FamilyInboxDrawer />
            {#snippet failed()}{/snippet}
          </svelte:boundary>
          <!-- Unified AI Job Queue pill + slide-over drawer (live SSE) -->
          <svelte:boundary
            onerror={(err) => {
              console.error('[nomkin:boundary:job-queue]', err)
            }}
          >
            <JobQueueDrawer />
            {#snippet failed()}{/snippet}
          </svelte:boundary>
        {/if}
        {#if !appState.loadingSession && !appState.user}
          <a
            href="/login"
            class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-fg hover:bg-hover transition"
          >
            <LogIn class="h-3.5 w-3.5 text-primary" />
            <span>Sign In</span>
          </a>
        {/if}
      </div>
    </header>

    {#if !appState.loadingSession && !appState.user}
      <div class="border-b border-primary/25 bg-sidebar-accent/70 px-4 lg:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span class="text-sidebar-accent-fg font-medium">
          Sign in or create your household account to sync family nutrition logs, meal plans, and grocery lists.
        </span>
        <a
          href="/login"
          class="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 font-semibold text-primary-fg hover:brightness-110"
        >
          <LogIn class="h-3 w-3" /> Sign In / Register
        </a>
      </div>
    {/if}

    {#if appState.user && appState.pendingHouseholdLinks.length > 0}
      <div class="border-b border-primary/30 bg-sidebar-accent/70 px-4 py-2.5 space-y-2">
        {#each appState.pendingHouseholdLinks as link (link.memberId)}
          {@const opensJoined = link.opensHouseholdId === link.householdId}
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-sidebar-accent-fg">
            <span class="flex items-start gap-2 min-w-0">
              <Users class="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
              <span>
                <strong class="font-semibold">{link.householdName}</strong> added your email as
                <strong class="font-semibold">{link.displayName}</strong>.
                {#if link.inaccessibleHouseholdName}
                  {#if opensJoined}
                    Accepting will open <strong class="font-semibold">{link.opensHouseholdName}</strong>, and you will no longer be able to open <strong class="font-semibold">{link.inaccessibleHouseholdName}</strong> in this app.
                  {:else}
                    The app will keep opening <strong class="font-semibold">{link.opensHouseholdName}</strong>, and you will not be able to open <strong class="font-semibold">{link.inaccessibleHouseholdName}</strong> in this app.
                  {/if}
                {:else}
                  Accepting will open <strong class="font-semibold">{link.opensHouseholdName}</strong>.
                {/if}
              </span>
            </span>
            <div class="flex items-center gap-1.5 shrink-0">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={respondingPendingLinkId !== null}
                onclick={() => handleDeclinePendingLink(link.memberId, link.householdName)}
              >
                Decline
              </Button>
              <Button
                type="button"
                size="sm"
                variant="primary"
                disabled={respondingPendingLinkId !== null}
                onclick={() => requestAcceptPendingLink(link)}
              >
                Accept &amp; Join
              </Button>
            </div>
          </div>
        {/each}
      </div>
    {/if}

    <!-- Page Content -->
    <main
      class={isChatRoute
        ? 'flex-1 min-h-0 min-w-0 flex flex-col w-full'
        : 'flex-1 min-w-0 p-4 lg:p-6 max-w-[1440px] w-full mx-auto'}
    >
      <svelte:boundary
        onerror={(err) => {
          console.error('[nomkin:boundary:page]', currentPath, err)
        }}
      >
        {@render children?.()}
        {#snippet failed(error, reset)}
          <div class="mx-auto my-auto flex w-full max-w-md flex-col justify-center p-4">
            <div class="rounded-2xl border border-border bg-surface p-5 shadow-md space-y-4">
              <div class="flex items-start gap-3">
                <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-danger/15 text-danger">
                  <AlertTriangle class="h-4 w-4" />
                </span>
                <div class="min-w-0 flex-1 space-y-1">
                  <h2 class="text-sm font-bold text-fg">This view hit an unexpected error</h2>
                  <p class="text-xs leading-relaxed text-muted">
                    {error instanceof Error ? error.message : 'Something went wrong while rendering this view.'}
                  </p>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="primary" onclick={reset}>
                  <RefreshCw class="h-3.5 w-3.5" />
                  <span>Try Again</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onclick={() => {
                    if (typeof window !== 'undefined') window.location.reload()
                  }}
                >
                  Reload Page
                </Button>
              </div>
            </div>
          </div>
        {/snippet}
      </svelte:boundary>
    </main>
  </div>
</div>

<!-- Confirm Household Link Impact Dialog -->
<Dialog
  bind:open={confirmLinkOpen}
  title={confirmingPendingLink ? `Join ${confirmingPendingLink.householdName}?` : 'Confirm household link'}
  size="sm"
  closeOnEscape={respondingPendingLinkId === null}
  closeOnOutsideClick={respondingPendingLinkId === null}
  onclose={closeConfirmPendingLink}
>
  {#if confirmingPendingLink}
    {@const opensJoined = confirmingPendingLink.opensHouseholdId === confirmingPendingLink.householdId}
    <div class="space-y-2.5 text-xs leading-relaxed text-fg">
      <p>
        Nomkin currently opens your oldest household membership and does not yet have a household switcher.
      </p>
      {#if opensJoined}
        <p>
          If you accept, the app will open <strong class="font-semibold">{confirmingPendingLink.opensHouseholdName}</strong>, and you will no longer be able to open <strong class="font-semibold">{confirmingPendingLink.inaccessibleHouseholdName}</strong> in this app.
        </p>
      {:else}
        <p>
          If you accept, your account will be linked to <strong class="font-semibold">{confirmingPendingLink.householdName}</strong>, but the app will keep opening <strong class="font-semibold">{confirmingPendingLink.opensHouseholdName}</strong> and you will not be able to open <strong class="font-semibold">{confirmingPendingLink.inaccessibleHouseholdName}</strong> in this app.
        </p>
      {/if}
    </div>
  {/if}
  {#snippet footer()}
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={respondingPendingLinkId !== null}
      onclick={closeConfirmPendingLink}
    >
      Cancel
    </Button>
    <Button
      type="button"
      size="sm"
      variant="primary"
      disabled={respondingPendingLinkId !== null || !confirmingPendingLink}
      onclick={() => confirmingPendingLink && handleAcceptPendingLink(confirmingPendingLink)}
    >
      {respondingPendingLinkId ? 'Joining…' : 'Accept & Join'}
    </Button>
  {/snippet}
</Dialog>

<!-- Global Hands-Free Voice Mode Overlay -->
<VoiceModeModal
  open={appState.voiceModalOpen}
  agentId={appState.voiceAgentId}
  onclose={() => appState.closeVoiceMode()}
/>

<!-- Global Toasts -->
{#if appState.toasts.length > 0}
  <div class="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none">
    {#each appState.toasts as toast (toast.id)}
      <div
        class={`pointer-events-auto flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-lg bg-surface ${
          toast.tone === 'success'
            ? 'border-success/40 text-fg'
            : toast.tone === 'danger'
              ? 'border-danger/40 text-danger'
              : toast.tone === 'warning'
                ? 'border-warning/40 text-fg'
                : 'border-border text-fg'
        }`}
      >
        <span>{toast.message}</span>
        <button
          type="button"
          aria-label="Dismiss notification"
          onclick={() => appState.dismissToast(toast.id)}
          class="text-muted hover:text-fg cursor-pointer"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </div>
    {/each}
  </div>
{/if}
