<script lang="ts">
  import {
    Check,
    Copy,
    ExternalLink,
    GitFork,
    Link2,
    Loader2,
    RefreshCw,
    ShieldAlert,
    Trash2,
    Users,
  } from '@lucide/svelte'
  import { Badge, Button, Dialog, Switch } from '@meal-plan/ui'
  import type { CookbookShareDTO } from '$lib/client/api'
  import { cookbooksApi } from '$lib/client/cookbooks-api'
  import { appState } from '$lib/client/state.svelte'

  interface Props {
    open?: boolean
    cookbookId: string
    cookbookTitle: string
    /** Optional: share a single recipe inside `cookbookId` rather than the entire cookbook. */
    recipeId?: string | null
    recipeTitle?: string | null
    onclose: () => void
  }

  let {
    open = $bindable(false),
    cookbookId,
    cookbookTitle,
    recipeId = null,
    recipeTitle = null,
    onclose,
  }: Props = $props()

  let shares = $state<CookbookShareDTO[]>([])
  let loading = $state(false)
  let busy = $state(false)
  let copied = $state(false)
  let allowFork = $state(true)
  let expiresInDays = $state<string>('')
  let targetHouseholdId = $state('')
  let householdPermission = $state<'read' | 'fork'>('fork')
  let shareLabel = $state('')
  let errorMsg = $state<string | null>(null)

  const isRecipeShare = $derived(Boolean(recipeId))
  const targetDisplayTitle = $derived(recipeTitle || cookbookTitle)

  // Active link share matching either this recipe or the cookbook itself
  const activeLinkShare = $derived.by(() => {
    const now = Date.now()
    return (
      shares.find((s) => {
        if (s.shareKind !== 'link' || s.revokedAt) return false
        if (s.expiresAt && new Date(s.expiresAt).getTime() <= now) return false
        if (recipeId) return s.recipeId === recipeId
        return s.cookbookId === cookbookId && !s.recipeId
      }) ?? null
    )
  })

  const householdShares = $derived.by(() => {
    return shares.filter((s) => {
      if (s.shareKind !== 'household' || s.revokedAt) return false
      if (recipeId) return s.recipeId === recipeId
      return s.cookbookId === cookbookId && !s.recipeId
    })
  })

  const shareUrl = $derived.by(() => {
    if (!activeLinkShare?.shareToken) return ''
    const origin = typeof window !== 'undefined' ? window.location.origin : ''
    return `${origin}/share/cookbook/${activeLinkShare.shareToken}`
  })

  async function loadShares() {
    if (!cookbookId) return
    loading = true
    errorMsg = null
    try {
      shares = await cookbooksApi.listCookbookShares(cookbookId)
      if (activeLinkShare) {
        allowFork = activeLinkShare.allowFork
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not load share settings'
    } finally {
      loading = false
    }
  }

  $effect(() => {
    if (open && cookbookId) {
      void loadShares()
    }
  })

  async function enableLinkShare() {
    if (busy) return
    busy = true
    errorMsg = null
    try {
      const days = expiresInDays ? Number(expiresInDays) : null
      const res = await cookbooksApi.createCookbookShare(cookbookId, {
        shareKind: 'link',
        recipeId: recipeId ?? null,
        permission: allowFork ? 'fork' : 'read',
        allowFork,
        label: shareLabel.trim() || null,
        expiresInDays: days && days > 0 ? days : null,
      })
      shares = [res.share, ...shares]
      appState.pushToast('Read-only share link created', 'success')
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to create share link'
    } finally {
      busy = false
    }
  }

  async function revokeShare(share: CookbookShareDTO) {
    if (busy) return
    busy = true
    errorMsg = null
    try {
      await cookbooksApi.revokeCookbookShare(cookbookId, share.id)
      shares = shares.map((s) =>
        s.id === share.id ? { ...s, revokedAt: new Date().toISOString() } : s,
      )
      appState.pushToast('Share link revoked', 'info')
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to revoke share'
    } finally {
      busy = false
    }
  }

  async function rotateActiveLink() {
    if (!activeLinkShare || busy) return
    busy = true
    errorMsg = null
    try {
      const res = await cookbooksApi.rotateCookbookShare(cookbookId, activeLinkShare)
      shares = [
        res.share,
        ...shares.map((s) =>
          s.id === activeLinkShare.id ? { ...s, revokedAt: new Date().toISOString() } : s,
        ),
      ]
      appState.pushToast('Rotated share link — previous URL is now invalid', 'success')
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not rotate share link'
    } finally {
      busy = false
    }
  }

  async function toggleAllowFork(nextVal: boolean) {
    allowFork = nextVal
    if (!activeLinkShare) return
    busy = true
    errorMsg = null
    try {
      const res = await cookbooksApi.updateCookbookShare(cookbookId, activeLinkShare.id, {
        allowFork: nextVal,
        permission: nextVal ? 'fork' : 'read',
      })
      shares = shares.map((s) => (s.id === res.share.id ? res.share : s))
      appState.pushToast(nextVal ? 'Forking enabled for link holders' : 'Forking disabled', 'info')
    } catch (err) {
      allowFork = !nextVal
      errorMsg = err instanceof Error ? err.message : 'Could not update fork permission'
    } finally {
      busy = false
    }
  }

  async function copyShareUrl() {
    if (!shareUrl || typeof navigator === 'undefined') return
    try {
      await navigator.clipboard.writeText(shareUrl)
      copied = true
      appState.pushToast('Copied share link to clipboard', 'success')
      setTimeout(() => (copied = false), 2000)
    } catch {
      appState.pushToast('Select and copy the URL manually', 'warning')
    }
  }

  async function addHouseholdShare(e: SubmitEvent) {
    e.preventDefault()
    const hhId = targetHouseholdId.trim()
    if (!hhId || busy) return
    busy = true
    errorMsg = null
    try {
      const res = await cookbooksApi.createCookbookShare(cookbookId, {
        shareKind: 'household',
        targetHouseholdId: hhId,
        recipeId: recipeId ?? null,
        permission: householdPermission,
        allowFork: householdPermission === 'fork',
        label: shareLabel.trim() || null,
      })
      shares = [res.share, ...shares]
      targetHouseholdId = ''
      appState.pushToast('Shared with household', 'success')
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not share with household'
    } finally {
      busy = false
    }
  }
</script>

<Dialog
  bind:open
  {onclose}
  size="lg"
  title={isRecipeShare ? `Share Recipe — ${targetDisplayTitle}` : `Share Cookbook — ${targetDisplayTitle}`}
  description="Create a clean read-only public link or share directly with another household on your server."
>
  <div class="space-y-4 text-xs">
    <!-- Mandatory Privacy Notice Banner -->
    <div class="rounded-xl border border-warning/35 bg-warning/10 p-3.5 flex items-start gap-2.5">
      <ShieldAlert class="h-4 w-4 text-warning shrink-0 mt-0.5" />
      <div class="space-y-1">
        <p class="font-semibold text-fg">What link holders can &amp; cannot see</p>
        <p class="text-muted leading-relaxed">
          <strong class="text-fg">Shared with link holders:</strong> Titles, canonical ingredients, instructions, photos, and
          <strong class="text-fg">Markdown Wiki notes</strong>.
        </p>
        <p class="text-muted leading-relaxed">
          <strong class="text-fg">Always stays private to your household:</strong> Local store bindings, store prices, pantry stock levels, food logs, and
          <strong class="text-fg">Family Member Tweaks</strong>.
        </p>
      </div>
    </div>

    {#if errorMsg}
      <div class="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-danger">
        {errorMsg}
      </div>
    {/if}

    {#if loading}
      <div class="flex items-center justify-center gap-2 py-8 text-muted">
        <Loader2 class="h-4 w-4 animate-spin" /> Loading share settings...
      </div>
    {:else}
      <!-- Section 1: Public Read-Only Link -->
      <div class="rounded-xl border border-border bg-surface-raised p-4 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <Link2 class="h-4 w-4 text-primary" />
            <div>
              <p class="font-semibold text-fg">Read-Only Share Link</p>
              <p class="text-[11px] text-muted">
                Anyone with the secret link can view this {isRecipeShare ? 'recipe' : 'cookbook'} cleanly without signing in.
              </p>
            </div>
          </div>

          {#if activeLinkShare}
            <Button size="sm" variant="danger" disabled={busy} onclick={() => revokeShare(activeLinkShare)}>
              Revoke Link
            </Button>
          {:else}
            <Button size="sm" variant="primary" disabled={busy} onclick={enableLinkShare}>
              {#if busy}
                <Loader2 class="h-3.5 w-3.5 animate-spin" /> Creating...
              {:else}
                Enable Share Link
              {/if}
            </Button>
          {/if}
        </div>

        {#if activeLinkShare}
          <div class="space-y-2.5 pt-1">
            <div class="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                readonly
                value={shareUrl}
                aria-label="Share URL"
                class="h-9 flex-1 rounded-lg border border-input bg-surface px-3 font-mono text-[11px] text-fg select-all"
              />
              <div class="flex items-center gap-1.5">
                <Button type="button" size="sm" variant="primary" onclick={copyShareUrl}>
                  {#if copied}
                    <Check class="h-3.5 w-3.5" /> Copied
                  {:else}
                    <Copy class="h-3.5 w-3.5" /> Copy Link
                  {/if}
                </Button>
                <a
                  href={`/share/cookbook/${activeLinkShare.shareToken}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-fg hover:bg-hover transition"
                >
                  <ExternalLink class="h-3.5 w-3.5" /> Preview
                </a>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onclick={rotateActiveLink}
                  title="Generate a brand-new link and invalidate the old one"
                >
                  <RefreshCw class="h-3.5 w-3.5" /> Rotate
                </Button>
              </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-3 py-2">
              <Switch
                checked={activeLinkShare.allowFork}
                onchange={toggleAllowFork}
                disabled={busy}
                label="Allow signed-in families to Fork a copy into their own Cookbook"
              />
              <div class="flex items-center gap-2 text-[11px] text-muted tabular-nums">
                <span>{activeLinkShare.viewCount} views</span>
                <span>·</span>
                <span class="inline-flex items-center gap-1">
                  <GitFork class="h-3 w-3" /> {activeLinkShare.forkCount} forks
                </span>
                {#if activeLinkShare.expiresAt}
                  <span>· Expires {new Date(activeLinkShare.expiresAt).toLocaleDateString()}</span>
                {/if}
              </div>
            </div>
          </div>
        {:else}
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            <div class="flex h-9 items-center rounded-lg border border-border bg-surface px-3">
              <Switch bind:checked={allowFork} label="Allow Forking" />
            </div>
            <select
              bind:value={expiresInDays}
              aria-label="Link expiration"
              class="h-9 rounded-lg border border-input bg-surface px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
            >
              <option value="">Never expires</option>
              <option value="7">Expires in 7 days</option>
              <option value="30">Expires in 30 days</option>
              <option value="90">Expires in 90 days</option>
            </select>
          </div>
        {/if}
      </div>

      <!-- Section 2: Direct Household Shares -->
      {#if !isRecipeShare}
        <div class="rounded-xl border border-border bg-surface-raised p-4 space-y-3">
          <div class="flex items-center gap-2">
            <Users class="h-4 w-4 text-primary" />
            <div>
              <p class="font-semibold text-fg">Share with Another Household</p>
              <p class="text-[11px] text-muted">
                Shared cookbooks appear directly in the other family’s <em>Shared With Us</em> tab.
              </p>
            </div>
          </div>

          <form onsubmit={addHouseholdShare} class="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input
              type="text"
              bind:value={targetHouseholdId}
              placeholder="Target Household UUID..."
              class="h-8 sm:col-span-2 rounded-lg border border-input bg-surface px-2.5 font-mono text-[11px] text-fg focus:border-primary focus:outline-none"
            />
            <select
              bind:value={householdPermission}
              aria-label="Household share permission"
              class="h-8 rounded-lg border border-input bg-surface px-2 text-xs text-fg focus:border-primary focus:outline-none"
            >
              <option value="fork">Read + Fork</option>
              <option value="read">Read Only</option>
            </select>
            <Button type="submit" size="sm" variant="secondary" disabled={busy || !targetHouseholdId.trim()}>
              Grant Access
            </Button>
          </form>

          {#if householdShares.length > 0}
            <div class="space-y-1.5 pt-1">
              {#each householdShares as hs (hs.id)}
                <div class="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2">
                  <div class="min-w-0">
                    <p class="truncate font-mono text-[11px] text-fg">
                      {hs.label ? `${hs.label} · ` : ''}{hs.targetHouseholdId}
                    </p>
                    <div class="mt-0.5 flex items-center gap-1.5">
                      <Badge tone="primary" class="capitalize">{hs.permission}</Badge>
                      <span class="text-[10px] text-muted">
                        Added {new Date(hs.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onclick={() => revokeShare(hs)}
                    aria-label="Revoke household share"
                  >
                    <Trash2 class="h-3.5 w-3.5 text-danger" />
                  </Button>
                </div>
              {/each}
            </div>
          {:else}
            <p class="text-[11px] text-muted">Not shared with any other households yet.</p>
          {/if}
        </div>
      {/if}
    {/if}
  </div>

  {#snippet footer()}
    <Button type="button" size="sm" variant="secondary" onclick={onclose}>Done</Button>
  {/snippet}
</Dialog>
