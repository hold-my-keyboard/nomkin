<script lang="ts">
  import { onMount } from 'svelte'
  import { page } from '$app/state'
  import { goto } from '$app/navigation'
  import { Button, Card, Tabs, TabsList, TabsTrigger } from '@meal-plan/ui'
  import { CheckCircle2, Loader2, Users } from '@lucide/svelte'
  import { api } from '$lib/client/api'
  import { appState } from '$lib/client/state.svelte'

  const token = $derived(page.params.token ?? '')

  let authMode = $state<'register' | 'login'>('register')
  let email = $state('')
  let password = $state('')
  let name = $state('')
  let loading = $state(false)
  let accepted = $state(false)
  let errorMsg = $state<string | null>(null)

  onMount(() => {
    void appState.refreshSession()
  })

  async function acceptNow() {
    if (!token) return
    loading = true
    errorMsg = null
    try {
      const res = await api.acceptInvite(token)
      if (!res.ok) throw new Error(res.error ?? 'Could not accept invitation')
      accepted = true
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

  async function handleAuthAndAccept(e: SubmitEvent) {
    e.preventDefault()
    loading = true
    errorMsg = null
    try {
      if (authMode === 'register') {
        const reg = await api.register({ email: email.trim(), password, name: name.trim() })
        if (!reg.ok) throw new Error(reg.error ?? 'Registration failed')
      } else {
        const log = await api.login({ email: email.trim(), password })
        if (!log.ok) throw new Error(log.error ?? 'Sign in failed')
      }
      await appState.refreshSession()
      await acceptNow()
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
      <h1 class="text-xl font-extrabold tracking-tight text-fg">Nomkin Family Invitation</h1>
      <p class="text-xs text-muted">
        Accept your household invite to share cookbooks, food logs, shopping lists, and smart swaps.
      </p>
    </div>

    <Card>
      {#if accepted}
        <div class="py-6 text-center space-y-3">
          <CheckCircle2 class="h-10 w-10 text-success mx-auto" />
          <h2 class="text-base font-bold text-fg">You’re in!</h2>
          <p class="text-xs text-muted">Redirecting to your family kitchen dashboard...</p>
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

          {#if errorMsg}
            <div class="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
              {errorMsg}
            </div>
          {/if}

          <Button variant="primary" size="lg" class="w-full" disabled={loading} onclick={acceptNow}>
            {#if loading}
              <Loader2 class="h-4 w-4 animate-spin" /> Joining Household...
            {:else}
              Accept Family Invitation
            {/if}
          </Button>
        </div>
      {:else}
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
            <label for="inv-email" class="block text-xs font-medium text-fg mb-1">Email</label>
            <input
              id="inv-email"
              type="email"
              required
              bind:value={email}
              placeholder="you@example.com"
              class="h-10 w-full rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
            />
          </div>

          <div>
            <label for="inv-pw" class="block text-xs font-medium text-fg mb-1">Password</label>
            <input
              id="inv-pw"
              type="password"
              required
              minlength="6"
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
            {:else}
              Accept Invite & Enter Kitchen
            {/if}
          </Button>
        </form>
      {/if}
    </Card>
  </div>
</div>
