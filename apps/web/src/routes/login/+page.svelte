<script lang="ts">
  import { getContext, onMount } from 'svelte'
  import { page } from '$app/state'
  import { goto } from '$app/navigation'
  import {
    Button,
    Card,
    Tabs,
    TabsList,
    TabsTrigger,
    ThemePicker,
    type ThemePreference,
    type ThemePreset,
  } from '@meal-plan/ui'
  import { ArrowRight, Globe, KeyRound, Loader2, ShieldCheck, Users } from '@lucide/svelte'
  import { api } from '$lib/client/api'
  import { clearAllDrafts } from '$lib/client/draft-storage'
  import { appState } from '$lib/client/state.svelte'
  import { resolveSsoErrorMessage } from '$lib/shared/sso-errors'

  const themeCtx = getContext<{
    preference: ThemePreference
    active: ThemePreset
    setPreference: (next: ThemePreference) => void
  }>('meal-plan:theme')

  let mode = $state<'login' | 'register'>('login')
  let email = $state('')
  let password = $state('')
  let name = $state('')
  let householdName = $state('')
  let submitting = $state(false)
  let errorMsg = $state<string | null>(null)

  type SsoProvider = {
    id: string
    name: string
    kind: 'oidc'
    preset: string
    icon: 'shield' | 'key' | 'globe'
  }

  let ssoProviders = $state<SsoProvider[]>([])
  const nextUrl = $derived(page.url.searchParams.get('next') || '/')
  const ssoError = $derived(resolveSsoErrorMessage(page.url.searchParams.get('ssoError')))

  onMount(async () => {
    try {
      const res = await api.getAuthProviders()
      if (res.ok && Array.isArray(res.providers)) {
        ssoProviders = res.providers
      }
    } catch {
      ssoProviders = []
    }
  })

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault()
    errorMsg = null
    submitting = true
    try {
      if (mode === 'login') {
        const res = await api.login({ email: email.trim(), password })
        if (!res.ok) throw new Error(res.error ?? 'Invalid email or password')
      } else {
        const res = await api.register({
          email: email.trim(),
          password,
          name: name.trim(),
          householdName: householdName.trim() || undefined,
        })
        if (!res.ok) throw new Error(res.error ?? 'Registration failed')
      }
      clearAllDrafts()
      await appState.refreshSession()
      appState.pushToast(mode === 'login' ? 'Welcome back!' : 'Family account created!', 'success')
      await goto(nextUrl)
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Authentication failed'
    } finally {
      submitting = false
    }
  }
</script>

<div class="min-h-dvh bg-bg text-fg flex flex-col">
  <header class="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-border bg-surface">
    <a href="/" class="flex items-center gap-2.5">
      <img
        src="/brand/nomkin-icon.png"
        alt="Nomkin"
        class="h-8 w-8 rounded-xl border border-primary/35 shadow-xs pixel-art"
      />
      <span class="text-sm font-extrabold tracking-tight text-fg">Nomkin</span>
    </a>
    <div class="flex items-center gap-2">
      {#if themeCtx}
        <ThemePicker preference={themeCtx.preference} onchange={themeCtx.setPreference} />
      {/if}
    </div>
  </header>

  <main class="flex flex-1 items-center justify-center p-4">
    <div class="w-full max-w-md space-y-4">
      <div class="text-center space-y-2">
        <img
          src="/brand/nomkin-mascot.png"
          alt="Nomkin mascot"
          class="mx-auto h-24 w-24 pixel-art drop-shadow-md"
        />
        <h1 class="text-2xl font-extrabold tracking-tight text-fg">
          {mode === 'login' ? 'Welcome back to Nomkin' : 'Start your Nomkin kitchen'}
        </h1>
        <p class="text-xs text-muted">
          Self-hosted family nutrition, smart meal logging, shared cookbooks, and local grocery intel.
        </p>
      </div>

      <!-- Pre-Added Household Member Link Callout -->
      <div class="rounded-xl border border-primary/30 bg-sidebar-accent/70 p-3.5 flex items-start gap-2.5 text-xs">
        <Users class="h-4 w-4 text-primary shrink-0 mt-0.5" />
        <p class="text-sidebar-accent-fg leading-relaxed">
          <strong class="font-semibold">Already added to a household?</strong> Sign in with the exact verified email a family admin added for you. Accounts without a household join automatically when one household matches; if you already have a household (or multiple pending requests), accept the request in the app after signing in.
        </p>
      </div>

      <Card>
        {#if ssoError}
          <div class="mb-3 rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
            {ssoError}
          </div>
        {/if}

        {#if ssoProviders.length > 0}
          <div class="mb-4 space-y-2">
            {#each ssoProviders as provider (provider.id)}
              <a
                href={`/api/auth/oauth/${encodeURIComponent(provider.id)}/start?next=${encodeURIComponent(nextUrl)}`}
                class="flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-primary/40 bg-sidebar-accent/70 px-3 text-sm font-semibold text-sidebar-accent-fg hover:bg-sidebar-accent transition"
              >
                {#if provider.icon === 'key'}
                  <KeyRound class="h-4 w-4 text-primary" />
                {:else if provider.icon === 'globe'}
                  <Globe class="h-4 w-4 text-primary" />
                {:else}
                  <ShieldCheck class="h-4 w-4 text-primary" />
                {/if}
                <span>Continue with {provider.name}</span>
              </a>
            {/each}
            <div class="relative py-1.5">
              <div class="absolute inset-0 flex items-center">
                <span class="w-full border-t border-border"></span>
              </div>
              <div class="relative flex justify-center text-[10px] uppercase tracking-wider">
                <span class="bg-surface px-2 text-muted">or continue with email &amp; password</span>
              </div>
            </div>
          </div>
        {/if}

        <Tabs
          value={mode}
          onchange={(v) => {
            mode = v as 'login' | 'register'
            errorMsg = null
          }}
          class="mb-4"
        >
          <TabsList class="w-full">
            <TabsTrigger value="login" class="flex-1 justify-center">Sign In</TabsTrigger>
            <TabsTrigger value="register" class="flex-1 justify-center">Create Family Account</TabsTrigger>
          </TabsList>
        </Tabs>

        <form onsubmit={handleSubmit} class="space-y-3.5">
          {#if mode === 'register'}
            <div>
              <label for="auth-name" class="block text-xs font-medium text-fg mb-1">Your Name</label>
              <input
                id="auth-name"
                type="text"
                required
                bind:value={name}
                placeholder="e.g. Ryan"
                class="h-10 w-full rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
              />
            </div>

            <div>
              <label for="auth-household" class="block text-xs font-medium text-fg mb-1">
                Household Name <span class="text-muted font-normal">(optional if joining a pre-added email)</span>
              </label>
              <input
                id="auth-household"
                type="text"
                bind:value={householdName}
                placeholder="e.g. The Reck Family Kitchen"
                class="h-10 w-full rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
              />
            </div>
          {/if}

          <div>
            <label for="auth-email" class="block text-xs font-medium text-fg mb-1">Email Address</label>
            <input
              id="auth-email"
              type="email"
              required
              autocomplete="email"
              bind:value={email}
              placeholder="you@example.com"
              class="h-10 w-full rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label for="auth-password" class="block text-xs font-medium text-fg mb-1">Password</label>
            <input
              id="auth-password"
              type="password"
              required
              minlength="6"
              autocomplete={mode === 'login' ? 'current-password' : 'new-password'}
              bind:value={password}
              placeholder="••••••••"
              class="h-10 w-full rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
            />
          </div>

          {#if errorMsg}
            <div class="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
              {errorMsg}
            </div>
          {/if}

          <Button type="submit" variant="primary" size="lg" class="w-full" disabled={submitting}>
            {#if submitting}
              <Loader2 class="h-4 w-4 animate-spin" />
              {mode === 'login' ? 'Signing in...' : 'Creating account...'}
            {:else}
              {mode === 'login' ? 'Sign In' : 'Create Account & Enter Kitchen'}
              <ArrowRight class="h-4 w-4" />
            {/if}
          </Button>
        </form>

        <div class="mt-4 flex items-center gap-2 border-t border-border pt-3 text-[11px] text-muted">
          <ShieldCheck class="h-4 w-4 text-primary shrink-0" />
          <span>First registered account becomes Household Admin and can manage your family’s AI providers in Family Settings.</span>
        </div>
      </Card>
    </div>
  </main>
</div>
