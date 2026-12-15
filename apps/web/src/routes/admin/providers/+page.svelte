<script lang="ts">
  import { Badge } from '@meal-plan/ui'
  import { Server } from '@lucide/svelte'
  import ProviderMasterDetail from '$lib/components/ProviderMasterDetail.svelte'
  import { appState } from '$lib/client/state.svelte'
</script>

<div class="space-y-5 min-w-0">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="min-w-0 flex-1">
      <h1 class="text-xl font-bold text-fg">Shared Backend Engine AI Providers</h1>
      <p class="mt-1 text-xs text-muted leading-relaxed">
        Configure the site-global shared AI engine powering background Product Catalog Research (<code class="font-mono text-fg">product-researcher</code>) and shared Web Research (Kagi, SearXNG, and Playwright). Individual families manage their own chat, photo, and voice AI in Family Settings.
      </p>
    </div>
    <Badge tone="primary"><Server class="h-3 w-3" /> Site-Global Shared Engine</Badge>
  </div>

  <ProviderMasterDetail scope="site" readOnly={!appState.isAdmin} />
</div>
