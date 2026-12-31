<script lang="ts">
  import { onMount, type Snippet } from 'svelte'
  import { page } from '$app/state'
  import { goto } from '$app/navigation'
  import { Badge, Button, Sheet } from '@meal-plan/ui'
  import {
    ArrowLeft,
    Bot,
    Bug,
    Cpu,
    LogOut,
    Menu,
    ShieldCheck,
    User,
    X,
  } from '@lucide/svelte'
  import { api, type AuthUser } from '$lib/client/api'
  import { clearAllDrafts } from '$lib/client/draft-storage'
  import { appState } from '$lib/client/state.svelte'

  interface Props {
    data: {
      user: AuthUser
    }
    children?: Snippet
  }

  let { data, children }: Props = $props()

  let mobileDrawerOpen = $state(false)

  const adminNav = [
    { href: '/admin/providers', label: 'Shared Engine Providers', icon: Cpu },
    { href: '/admin/agents', label: 'Global Agents & Prompts', icon: Bot },
    { href: '/admin/bugs', label: 'Bug Reports', icon: Bug },
  ]

  const currentPath = $derived(page.url.pathname)

  const pageTitle = $derived.by(() => {
    const exact = adminNav.find((n) => n.href === currentPath)
    if (exact) return exact.label
    const prefix = adminNav.find((n) => currentPath.startsWith(n.href))
    return prefix?.label ?? 'Site Admin Console'
  })

  function isActiveRoute(href: string): boolean {
    return currentPath === href || currentPath.startsWith(`${href}/`)
  }

  async function handleLogout() {
    clearAllDrafts()
    try {
      await api.logout()
      appState.clearSession()
      mobileDrawerOpen = false
      appState.pushToast('Signed out', 'info')
      await goto('/login')
    } catch {
      appState.pushToast('Sign out failed', 'danger')
    }
  }

  onMount(() => {
    void appState.refreshSession()
  })
</script>

{#snippet sidebarBody(isMobile: boolean)}
  {#if !isMobile}
    <div class="flex h-14 items-center border-b border-border px-4">
      <a href="/admin/providers" class="flex items-center gap-2.5">
        <div class="flex h-8 w-8 items-center justify-center rounded-xl bg-primary text-primary-fg shadow-xs">
          <ShieldCheck class="h-4.5 w-4.5" />
        </div>
        <div>
          <p class="text-sm font-bold leading-tight text-fg">Site Admin Console</p>
          <p class="text-[10px] font-medium text-muted">Shared Engine & Global Prompts</p>
        </div>
      </a>
    </div>
  {/if}

  <nav
    aria-label="Site admin navigation"
    class={`px-3 py-3 space-y-4 ${isMobile ? 'flex-1 min-h-0 overflow-y-auto' : 'flex-auto'}`}
  >
    <div class="space-y-1">
      <p class="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
        Shared Engine
      </p>
      {#each adminNav as item (item.href)}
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
          <Icon class={`h-4 w-4 shrink-0 ${active ? 'text-primary' : 'text-muted'}`} />
          <span class="truncate">{item.label}</span>
        </a>
      {/each}
    </div>

    <div class="border-t border-border pt-3">
      <a
        href="/"
        onclick={() => (mobileDrawerOpen = false)}
        class="flex items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-2 text-xs font-medium text-fg hover:bg-hover transition"
      >
        <ArrowLeft class="h-3.5 w-3.5 text-primary shrink-0" />
        <span>Back to Family App</span>
      </a>
    </div>
  </nav>

  <div class="border-t border-border p-3">
    <div class="flex items-center justify-between gap-2 text-xs">
      <div class="flex items-center gap-2 min-w-0">
        <User class="h-3.5 w-3.5 text-muted shrink-0" />
        <span class="truncate text-muted">{data.user.email}</span>
      </div>
      <Button type="button" size="sm" variant="ghost" onclick={handleLogout} title="Sign out" aria-label="Sign out">
        <LogOut class="h-3.5 w-3.5" />
      </Button>
    </div>
  </div>
{/snippet}

<div class="flex min-h-dvh bg-bg text-fg">
  <aside class="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:sticky lg:bottom-0 lg:self-end lg:min-h-dvh border-r border-border bg-sidebar">
    {@render sidebarBody(false)}
  </aside>

  <Sheet
    bind:open={mobileDrawerOpen}
    side="left"
    title="Site Admin Console"
    description="Shared Engine & Global Prompts"
    padded={false}
    class="bg-sidebar"
    bodyClass="flex flex-col"
  >
    {@render sidebarBody(true)}
  </Sheet>

  <div class="flex min-w-0 flex-1 flex-col">
    <header class="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-border bg-surface/90 px-4 lg:px-6 backdrop-blur">
      <div class="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onclick={() => (mobileDrawerOpen = true)}
          aria-label="Open admin menu"
          class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-raised text-fg hover:bg-hover lg:hidden cursor-pointer"
        >
          <Menu class="h-4 w-4" />
        </button>
        <h1 class="truncate text-base font-bold text-fg">{pageTitle}</h1>
        <Badge tone="primary" class="hidden sm:inline-flex shrink-0">Site Admin</Badge>
      </div>

      <a
        href="/"
        class="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-fg hover:bg-hover transition"
      >
        <ArrowLeft class="h-3.5 w-3.5 text-primary" />
        <span class="hidden sm:inline">Back to Family App</span>
        <span class="sm:hidden">App</span>
      </a>
    </header>

    <main class="flex-1 min-w-0 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
      {@render children?.()}
    </main>
  </div>
</div>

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
