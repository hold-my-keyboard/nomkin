<script lang="ts">
  import { page } from '$app/state'
  import { AlertTriangle, Home, MessageSquare, RefreshCw } from '@lucide/svelte'

  const status = $derived(page.status || 500)
  const errMessage = $derived(
    page.error?.message || (status === 404 ? 'Page not found.' : 'Something tripped in the kitchen.'),
  )
  const errDetail = $derived(page.error?.detail ?? null)
  const errId = $derived(page.error?.errorId ?? null)
  const isNotFound = $derived(status === 404)

  function reloadPage() {
    if (typeof window !== 'undefined') {
      window.location.reload()
    }
  }
</script>

<div class="flex min-h-dvh w-full items-center justify-center bg-bg px-4 py-12 text-fg">
  <div class="w-full max-w-md rounded-2xl border border-border bg-surface p-6 shadow-xl space-y-5">
    <div class="flex items-start gap-3.5">
      <img
        src="/brand/staff/chat.png"
        alt="Pip"
        class="h-12 w-12 shrink-0 rounded-xl border border-border bg-surface-raised p-1 pixel-art"
      />
      <div class="min-w-0 flex-1 space-y-1">
        <div class="flex items-center gap-2">
          <span
            class={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
              isNotFound
                ? 'bg-warning/15 text-warning border border-warning/30'
                : 'bg-danger/15 text-danger border border-danger/30'
            }`}
          >
            <AlertTriangle class="h-3 w-3" />
            {status}
          </span>
          {#if errId}
            <span class="font-mono text-[10px] text-muted">ref {errId}</span>
          {/if}
        </div>
        <h1 class="text-base font-extrabold tracking-tight text-fg">
          {isNotFound ? 'That page isn’t on the menu' : 'Something tripped in the kitchen'}
        </h1>
        <p class="text-xs leading-relaxed text-muted">{errMessage}</p>
      </div>
    </div>

    {#if errDetail && errDetail !== errMessage}
      <div class="rounded-xl border border-border bg-surface-raised px-3 py-2.5">
        <p class="text-[10px] font-semibold uppercase tracking-wider text-muted mb-1">Details</p>
        <p class="font-mono text-[11px] leading-snug text-fg/90 break-words">{errDetail}</p>
      </div>
    {/if}

    <div class="flex flex-wrap items-center gap-2 pt-1">
      <button
        type="button"
        onclick={reloadPage}
        class="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl bg-primary px-3.5 text-xs font-semibold text-primary-fg shadow-xs transition hover:brightness-110 cursor-pointer"
      >
        <RefreshCw class="h-3.5 w-3.5" />
        <span>Reload Page</span>
      </button>
      <a
        href="/chat"
        data-sveltekit-reload
        class="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-border bg-surface-raised px-3.5 text-xs font-semibold text-fg transition hover:bg-hover"
      >
        <MessageSquare class="h-3.5 w-3.5 text-primary" />
        <span>Crew Chat</span>
      </a>
      <a
        href="/"
        data-sveltekit-reload
        class="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-border bg-surface-raised px-3.5 text-xs font-medium text-muted transition hover:bg-hover hover:text-fg"
      >
        <Home class="h-3.5 w-3.5" />
        <span>Dashboard</span>
      </a>
    </div>
  </div>
</div>
