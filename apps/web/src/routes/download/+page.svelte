<script lang="ts">
  import { Download, RefreshCw, ShieldCheck } from '@lucide/svelte'
  import { Badge, Card } from '@meal-plan/ui'

  let { data } = $props()

  const sizeMb = $derived(
    data.available ? `${(data.sizeBytes / (1024 * 1024)).toFixed(1)} MB` : '',
  )
</script>

<svelte:head>
  <title>Get Nomkin for Android</title>
</svelte:head>

<div class="min-h-dvh bg-bg text-fg flex items-center justify-center p-4">
  <div class="w-full max-w-lg space-y-4">
    <div class="text-center space-y-2.5">
      <img
        src="/brand/nomkin-icon.png"
        alt="Nomkin"
        class="mx-auto h-20 w-20 rounded-2xl border-2 border-primary/40 shadow-md pixel-art"
      />
      <h1 class="text-2xl font-extrabold tracking-tight">Nomkin for Android</h1>
      <p class="text-sm text-muted">
        Install once from your server — future updates download and install with one tap inside the app.
      </p>
    </div>

    <Card>
      {#if data.available}
        <div class="space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p class="text-base font-semibold">Version v{data.versionName}</p>
              <p class="text-xs text-muted">
                Build {data.versionCode} · {sizeMb} · Built {new Date(data.builtAt).toLocaleString()}
              </p>
            </div>
            <Badge tone="success"><ShieldCheck class="h-3.5 w-3.5" /> Signed Release</Badge>
          </div>

          {#if data.notes}
            <p class="rounded-xl border border-border bg-surface-raised px-3.5 py-2.5 text-xs text-fg">
              {data.notes}
            </p>
          {/if}

          <a
            href={data.downloadUrl}
            download={data.filename}
            class="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-fg shadow-sm transition hover:brightness-110"
          >
            <Download class="h-4 w-4" />
            Download Android App ({data.filename})
          </a>

          <div class="space-y-2 rounded-xl border border-border bg-surface-raised p-3.5 text-xs">
            <p class="font-semibold text-fg">First-time install (takes 30 seconds)</p>
            <ol class="list-decimal space-y-1.5 pl-4 text-muted">
              <li>Tap <strong>Download Android App</strong> above, then tap <strong>Open</strong> when finished.</li>
              <li>If Android asks, toggle on <strong>Allow from this source</strong> and tap <strong>Install</strong>.</li>
              <li>
                Open Nomkin and enter <code class="rounded bg-surface px-1.5 py-0.5 font-mono text-fg">{data.serverOrigin}</code>.
              </li>
            </ol>
            <p class="flex items-center gap-1.5 pt-1 text-[11px] text-success">
              <RefreshCw class="h-3.5 w-3.5 shrink-0" />
              After this first install, the app checks this server automatically and updates in one tap.
            </p>
          </div>

          <p class="truncate font-mono text-[10px] text-muted" title={data.sha256}>
            SHA-256: {data.sha256}
          </p>
        </div>
      {:else}
        <div class="space-y-2 py-4 text-center text-sm text-muted">
          <p class="font-medium text-fg">Android package not built yet</p>
          <p class="text-xs">
            The next homelab deployment will automatically build and publish the signed Android APK here.
          </p>
        </div>
      {/if}
    </Card>

    <div class="text-center">
      <a href="/m" class="text-xs font-medium text-primary hover:underline">
        Open mobile web app instead →
      </a>
    </div>
  </div>
</div>
