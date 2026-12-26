<script lang="ts">
  import { onMount } from 'svelte'
  import { page } from '$app/state'
  import { goto } from '$app/navigation'
  import { Button, Card, Tabs, TabsList, TabsTrigger } from '@meal-plan/ui'
  import { AlertTriangle, CheckCircle2, Globe, KeyRound, Loader2, LogOut, ShieldCheck, Users } from '@lucide/svelte'
  import { api } from '$lib/client/api'
  import { clearAllDrafts } from '$lib/client/draft-storage'
  import { appState } from '$lib/client/state.svelte'
  import { resolveSsoErrorMessage } from '$lib/shared/sso-errors'

  const token = $derived(page.params.token ?? '')

  interface InviteDetails {
    id: string
    householdId: string
    householdName: string
    email: string | null
    memberDisplayName: string | null
    expiresAt: string
    expired: boolean
    accepted: boolean
  }

  let invite = $state<InviteDetails | null>(null)
  let loadingInvite = $state(true)
  let inviteLoadError = $state<string | null>(null)

  let authMode = $state<'register' | 'login'>('register')
  let email = $state('')
  let password = $state('')
  let name = $state('')
  let loading = $state(false)
  let accepted = $state(false)
  let errorMsg = $state<string | null>(null)

  const emailLocked = $derived(Boolean(invite?.email))
  const signedInEmailMismatch = $derived(
    Boolean(
      appState.user &&
        invite?.email &&
        appState.user.email.trim().toLowerCase() !== invite.email.trim().toLowerCase(),
    ),
  )

  type SsoProvider = {
    id: string
    name: string
    kind: 'oidc'
    preset: string
    icon: 'shield' | 'key' | 'globe'
  }

  let ssoProviders = $state<SsoProvider[]>([])
  const ssoError = $derived(resolveSsoErrorMessage(page.url.searchParams.get('ssoError')))

  onMount(async () => {
    const [, inviteRes, providersRes] = await Promise.all([
      appState.refreshSession(),
      token
        ? api.getInvite(token).catch((err) => ({
            ok: false as const,
            error: err instanceof Error ? err.message : 'Invalid or expired invite link',
            invite: undefined,
          }))
        : Promise.resolve({ ok: false as const, error: 'Missing invite token', invite: undefined }),
      api.getAuthProviders().catch(() => ({ ok: false as const, providers: [] as SsoProvider[] })),
    ])

    if (providersRes.ok && Array.isArray(providersRes.providers)) {
      ssoProviders = providersRes.providers
    }

    if (inviteRes.ok && inviteRes.invite) {
      invite = inviteRes.invite
      if (inviteRes.invite.email) {
        email = inviteRes.invite.email
      }
      if (inviteRes.invite.memberDisplayName) {
        name = inviteRes.invite.memberDisplayName
      }
    } else {
      inviteLoadError = inviteRes.error ?? 'Invalid or expired invite link'
    }
    loadingInvite = false
  })

  async function acceptNow() {
    if (!token) return
    loading = true
    errorMsg = null
    try {
      const res = await api.acceptInvite(token)
      if (!res.ok) throw new Error(res.error ?? 'Could not accept invitation')
      accepted = true
      clearAllDrafts()
      await appState.refreshSession()
      appState.pushToast('Joined household successfully!', 'success')
      setTimeout(() => {
        void goto('/')
      }, 1200)
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Invitation expired or invalid'
    } finally {
      loading = false
    }
  }

  async function signOutForInvite() {
    loading = true
    errorMsg = null
    clearAllDrafts()
    try {
      await api.logout()
      appState.clearSession()
      await appState.refreshSession()
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to sign out'
    } finally {
      loading = false
    }
  }

  async function handleAuthAndAccept(e: SubmitEvent) {
    e.preventDefault()
    loading = true
    errorMsg = null
    try {
      const targetEmail = (invite?.email ?? email).trim()
      if (authMode === 'register') {
        const reg = await api.register({
          email: targetEmail,
          password,
          name: name.trim(),
          inviteToken: token,
        })
        if (!reg.ok) throw new Error(reg.error ?? 'Registration failed')
        // POST /api/auth/register atomically claims the invite and joins the household
        accepted = true
        clearAllDrafts()
        await appState.refreshSession()
        appState.pushToast('Account created and joined household!', 'success')
        setTimeout(() => {
          void goto('/')
        }, 1200)
      } else {
        const log = await api.login({ email: targetEmail, password })
        if (!log.ok) throw new Error(log.error ?? 'Sign in failed')
        clearAllDrafts()
        await appState.refreshSession()
        await acceptNow()
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to join household'
      loading = false
    }
  }
</script>

<div class="min-h-dvh bg-bg text-fg flex flex-col items-center justify-center p-4">
  <div class="w-full max-w-md space-y-4">
    <div class="flex flex-col items-center text-center gap-2">
      <img
        src="/brand/nomkin-mascot.png"
        alt="Nomkin mascot"
        class="h-20 w-20 pixel-art drop-shadow-md"
      />
      <h1 class="text-xl font-extrabold tracking-tight text-fg">
        {#if invite?.householdName}
          Join {invite.householdName}
        {:else}
          Nomkin Family Invitation
        {/if}
      </h1>
      <p class="text-xs text-muted">
        Accept your household invite to share cookbooks, food logs, meal plans, blood sugar tracking, and grocery lists.
      </p>
    </div>

    <Card>
      {#if accepted}
        <div class="py-6 text-center space-y-3">
          <CheckCircle2 class="h-10 w-10 text-success mx-auto" />
          <h2 class="text-base font-bold text-fg">You’re in!</h2>
          <p class="text-xs text-muted">Redirecting to your family kitchen dashboard...</p>
        </div>
      {:else if loadingInvite}
        <div class="py-8 flex flex-col items-center gap-2 text-xs text-muted">
          <Loader2 class="h-6 w-6 animate-spin text-primary" />
          <span>Validating invitation...</span>
        </div>
      {:else if inviteLoadError || invite?.expired || invite?.accepted}
        <div class="py-6 text-center space-y-3">
          <AlertTriangle class="h-9 w-9 text-warning mx-auto" />
          <h2 class="text-base font-bold text-fg">
            {#if invite?.accepted}
              Invitation Already Used
            {:else if invite?.expired}
              Invitation Expired
            {:else}
              Invalid Invitation Link
            {/if}
          </h2>
          <p class="text-xs text-muted">
            {#if invite?.accepted}
              This invite link has already been claimed. If you already created your account, sign in below.
            {:else if invite?.expired}
              This invite link has expired. Ask your household admin to generate a fresh invite link in Family Settings.
            {:else}
              {inviteLoadError}
            {/if}
          </p>
          <Button variant="primary" size="md" onclick={() => void goto('/login')}>
            Go to Sign In
          </Button>
        </div>
      {:else if appState.user}
        <div class="space-y-4">
          <div class="rounded-xl border border-border bg-surface-raised p-3.5 flex items-center gap-3">
            <Users class="h-5 w-5 text-primary shrink-0" />
            <div class="min-w-0 text-xs">
              <p class="truncate font-semibold text-fg">Signed in as {appState.user.name}</p>
              <p class="truncate text-muted">{appState.user.email}</p>
            </div>
          </div>

          {#if signedInEmailMismatch && invite?.email}
            <div class="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2.5 text-xs text-fg space-y-2">
              <p>
                This invite was issued specifically for <strong class="font-semibold">{invite.email}</strong>.
                Sign out to create or sign in with that account.
              </p>
              <Button variant="secondary" size="sm" disabled={loading} onclick={signOutForInvite}>
                <LogOut class="h-3.5 w-3.5" /> Sign Out & Use {invite.email}
              </Button>
            </div>
          {/if}

          {#if errorMsg}
            <div class="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
              {errorMsg}
            </div>
          {/if}

          {#if !signedInEmailMismatch}
            <Button variant="primary" size="lg" class="w-full" disabled={loading} onclick={acceptNow}>
              {#if loading}
                <Loader2 class="h-4 w-4 animate-spin" /> Joining Household...
              {:else}
                Accept Family Invitation
              {/if}
            </Button>
          {/if}
        </div>
      {:else}
        {#if ssoError}
          <div class="mb-3 rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
            {ssoError}
          </div>
        {/if}

        {#if ssoProviders.length > 0}
          <div class="mb-4 space-y-2">
            {#each ssoProviders as provider (provider.id)}
              <a
                href={`/api/auth/oauth/${encodeURIComponent(provider.id)}/start?next=${encodeURIComponent(`/invite/${token}`)}`}
                class="flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-primary/40 bg-sidebar-accent/70 px-3 text-sm font-semibold text-sidebar-accent-fg hover:bg-sidebar-accent transition"
              >
                {#if provider.icon === 'key'}
                  <KeyRound class="h-4 w-4 text-primary" />
                {:else if provider.icon === 'globe'}
                  <Globe class="h-4 w-4 text-primary" />
                {:else}
                  <ShieldCheck class="h-4 w-4 text-primary" />
                {/if}
                <span>Continue with {provider.name} &amp; Join</span>
              </a>
            {/each}
            <div class="relative py-1.5">
              <div class="absolute inset-0 flex items-center">
                <span class="w-full border-t border-border"></span>
              </div>
              <div class="relative flex justify-center text-[10px] uppercase tracking-wider">
                <span class="bg-surface px-2 text-muted">or use email &amp; password</span>
              </div>
            </div>
          </div>
        {/if}

        {#if invite?.email}
          <div class="mb-4 rounded-xl border border-primary/30 bg-sidebar-accent/60 px-3.5 py-2.5 text-xs text-sidebar-accent-fg">
            Invited as <strong class="font-semibold">{invite.email}</strong>
            {#if invite.householdName}
              to join <strong class="font-semibold">{invite.householdName}</strong>
            {/if}{#if authMode === 'register'}. Choose a password below to finish setting up your account.{:else}.{/if}
          </div>
        {/if}

        <Tabs
          value={authMode}
          onchange={(v) => {
            authMode = v as 'register' | 'login'
            errorMsg = null
          }}
          class="mb-4"
        >
          <TabsList class="w-full">
            <TabsTrigger value="register" class="flex-1 justify-center">Create Account & Join</TabsTrigger>
            <TabsTrigger value="login" class="flex-1 justify-center">Sign In & Join</TabsTrigger>
          </TabsList>
        </Tabs>

        <form onsubmit={handleAuthAndAccept} class="space-y-3">
          {#if authMode === 'register'}
            <div>
              <label for="inv-name" class="block text-xs font-medium text-fg mb-1">Your Name</label>
              <input
                id="inv-name"
                type="text"
                required
                bind:value={name}
                placeholder="Your name"
                class="h-10 w-full rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
              />
            </div>
          {/if}

          <div>
            <label for="inv-email" class="block text-xs font-medium text-fg mb-1">
              Email
              {#if emailLocked}
                <span class="font-normal text-muted">(locked to invitation)</span>
              {/if}
            </label>
            <input
              id="inv-email"
              type="email"
              required
              readonly={emailLocked}
              bind:value={email}
              placeholder="you@example.com"
              class="h-10 w-full rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none read-only:opacity-75 read-only:cursor-not-allowed"
            />
          </div>

          <div>
            <label for="inv-pw" class="block text-xs font-medium text-fg mb-1">
              {authMode === 'register' ? 'Choose a Password (min 8 characters)' : 'Password'}
            </label>
            <input
              id="inv-pw"
              type="password"
              required
              minlength={authMode === 'register' ? 8 : 6}
              autocomplete={authMode === 'register' ? 'new-password' : 'current-password'}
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

          <Button type="submit" variant="primary" size="lg" class="w-full" disabled={loading}>
            {#if loading}
              <Loader2 class="h-4 w-4 animate-spin" /> Joining...
            {:else if authMode === 'register'}
              Set Password & Join Kitchen
            {:else}
              Sign In & Accept Invite
            {/if}
          </Button>
        </form>
      {/if}
    </Card>
  </div>
</div>
