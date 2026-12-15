<script lang="ts">
  import { Badge } from '@meal-plan/ui'
  import { Info, ShieldCheck } from '@lucide/svelte'
  import ProviderMasterDetail from '$lib/components/ProviderMasterDetail.svelte'
  import { appState } from '$lib/client/state.svelte'
</script>

<div class="space-y-5 min-w-0">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="min-w-0 flex-1">
      <h1 class="text-xl font-bold text-fg">Family AI Providers</h1>
      <p class="mt-1 text-xs text-muted leading-relaxed">
        Configure AI models, API keys, and OAuth sign-ins exclusively for <span class="font-medium text-fg">{appState.household?.name ?? 'your household'}</span>.
        These providers power your family's Chat Copilot, Meal Photo Vision, Voice Mode, Meal Planner, and Store Scout — completely isolated from other families and site-global research.
      </p>
    </div>
    <Badge tone="success"><ShieldCheck class="h-3 w-3" /> Strict Household Tenant Isolation</Badge>
  </div>

  {#if !appState.loadingSession && !appState.isHouseholdAdmin}
    <div class="flex items-start gap-2.5 rounded-xl border border-warning/35 bg-warning/10 px-4 py-3 text-xs text-warning">
      <Info class="mt-0.5 h-4 w-4 shrink-0" />
      <p>
        Read-only view: only adult household owners or admins can modify your family's AI providers, API keys, or OAuth sessions.
      </p>
    </div>
  {/if}

  <ProviderMasterDetail scope="household" readOnly={!appState.isHouseholdAdmin} />
</div>
