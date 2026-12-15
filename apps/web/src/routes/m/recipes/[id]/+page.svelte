<script lang="ts">
  import { onMount } from 'svelte'
  import { page } from '$app/state'
  import { appState } from '$lib/client/state.svelte'
  import LocalStoreMatcherModal from '$lib/components/cookbooks/LocalStoreMatcherModal.svelte'
  import PromoteToGlobalModal from '$lib/components/cookbooks/PromoteToGlobalModal.svelte'
  import RecipeDetailView from '$lib/components/cookbooks/RecipeDetailView.svelte'
  import { useMobileShell } from '../../_lib/context.svelte'

  const shell = useMobileShell()
  const recipeId = $derived(page.params.id ?? '')

  let promoteOpen = $state(false)
  let matcherOpen = $state(false)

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
    void recipeId
    promoteOpen = false
    matcherOpen = false
  })
</script>

<div class="px-3.5 py-4">
  <RecipeDetailView
    {recipeId}
    backHref="/m/cookbook"
    recipeBasePath="/m/recipes"
    compact={true}
    isPediatric={shell.isPediatric}
    onOpenPromote={() => (promoteOpen = true)}
    onOpenStoreMatcher={() => (matcherOpen = true)}
  >
    {#snippet extraModals({ recipe, refresh })}
      <PromoteToGlobalModal
        open={promoteOpen}
        recipeId={recipe.id}
        recipeTitle={recipe.title}
        onclose={() => (promoteOpen = false)}
        onpromoted={() => void refresh()}
      />
      <LocalStoreMatcherModal
        open={matcherOpen}
        recipeId={recipe.id}
        recipeTitle={recipe.title}
        onclose={() => (matcherOpen = false)}
        onmatched={() => void refresh()}
      />
    {/snippet}
  </RecipeDetailView>
</div>
