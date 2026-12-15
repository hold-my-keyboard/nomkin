<script lang="ts">
  import { page } from '$app/state'
  import LocalStoreMatcherModal from '$lib/components/cookbooks/LocalStoreMatcherModal.svelte'
  import PromoteToGlobalModal from '$lib/components/cookbooks/PromoteToGlobalModal.svelte'
  import RecipeDetailView from '$lib/components/cookbooks/RecipeDetailView.svelte'

  const recipeId = $derived(page.params.id ?? '')

  let promoteOpen = $state(false)
  let matcherOpen = $state(false)

  $effect(() => {
    void recipeId
    promoteOpen = false
    matcherOpen = false
  })
</script>

<RecipeDetailView
  {recipeId}
  backHref="/meals?tab=cookbooks"
  recipeBasePath="/meals/recipes"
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
