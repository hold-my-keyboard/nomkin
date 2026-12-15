<script lang="ts">
  import { onMount } from 'svelte'
  import { page } from '$app/state'
  import { appState } from '$lib/client/state.svelte'
  import type { HydratedRecipeDTO } from '$lib/client/cookbooks-api'
  import CookbooksHub from '$lib/components/cookbooks/CookbooksHub.svelte'
  import PlanRecipePickerDialog from '$lib/components/cookbooks/PlanRecipePickerDialog.svelte'
  import RecipeDiscoveryModal from '$lib/components/cookbooks/RecipeDiscoveryModal.svelte'
  import { useMobileShell } from '../_lib/context.svelte'

  const shell = useMobileShell()

  const initialCookbookId = $derived(page.url.searchParams.get('cookbook'))
  const initialFamilyId = $derived(page.url.searchParams.get('family'))
  const urlTabParam = $derived(page.url.searchParams.get('tab'))

  let cookbooksHub = $state<ReturnType<typeof CookbooksHub> | null>(null)
  let planOpen = $state(false)
  let planRecipe = $state<HydratedRecipeDTO | null>(null)
  let discoveryOpen = $state(false)
  let discoveryTab = $state<'hunt' | 'url'>('hunt')
  let discoveryCookbookId = $state<string | null>(null)
  let lastHandledTabParam = ''

  onMount(() => {
    if (!appState.user) {
      void appState.refreshSession()
    }
  })

  $effect(() => {
    if (shell.activeMemberId && appState.activeMemberId !== shell.activeMemberId) {
      appState.setActiveMember(shell.activeMemberId)
    }
  })

  $effect(() => {
    const tabParam = urlTabParam
    if (tabParam !== 'hunt' && tabParam !== 'import') {
      lastHandledTabParam = ''
      return
    }
    const key = `${page.url.pathname}?${page.url.searchParams.toString()}`
    if (key === lastHandledTabParam) return
    lastHandledTabParam = key
    discoveryTab = tabParam === 'import' ? 'url' : 'hunt'
    discoveryCookbookId = initialCookbookId
    discoveryOpen = true
  })
</script>

<div class="px-3.5 py-4 space-y-4">
  <CookbooksHub
    bind:this={cookbooksHub}
    recipeBasePath="/m/recipes"
    {initialCookbookId}
    {initialFamilyId}
    compact={true}
    isPediatric={shell.isPediatric}
    onPlanRecipe={(rec) => {
      planRecipe = rec
      planOpen = true
    }}
    onOpenDiscovery={(ctx) => {
      discoveryTab = 'hunt'
      discoveryCookbookId = ctx?.cookbookId ?? initialCookbookId
      discoveryOpen = true
    }}
  />
</div>

<PlanRecipePickerDialog
  bind:open={planOpen}
  preselectedRecipe={planRecipe}
  onclose={() => (planOpen = false)}
  onscheduled={() => {}}
/>

<RecipeDiscoveryModal
  open={discoveryOpen}
  defaultTab={discoveryTab}
  defaultCookbookId={discoveryCookbookId}
  onclose={() => (discoveryOpen = false)}
  onimported={() => {
    cookbooksHub?.refresh()
  }}
/>
