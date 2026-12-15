<script lang="ts">
  import { Loader2, ShoppingCart } from '@lucide/svelte'
  import { Button, Dialog } from '@meal-plan/ui'
  import type { MealPlanEntryDTO } from '$lib/client/api'
  import MealPlanNeedsPanel from '$lib/components/meals/MealPlanNeedsPanel.svelte'

  interface Props {
    open?: boolean
    weekStart: string
    weekEnd?: string
    entries?: MealPlanEntryDTO[]
    onclose: () => void
    onsent?: (listId: string) => void
  }

  let {
    open = $bindable(false),
    weekStart,
    weekEnd,
    entries: _entries,
    onclose,
    onsent,
  }: Props = $props()

  let panelRef = $state<MealPlanNeedsPanel | null>(null)
  let sending = $state(false)
  let visibleNeededCount = $state(0)

  $effect(() => {
    if (!open) {
      visibleNeededCount = 0
    }
  })

  async function handleConfirmSend() {
    if (!panelRef || sending) return
    sending = true
    try {
      const res = await panelRef.sendToGroceryList()
      if (res) {
        onsent?.(res.listId)
        onclose()
      }
    } finally {
      sending = false
    }
  }
</script>

<Dialog
  bind:open
  {onclose}
  size="lg"
  title={`Week of ${weekStart} — What’s Needed & Grocery List`}
  description="Review aggregated ingredients from your planned meals, mark anything you already have for this week, and send the rest to a grocery list."
>
  {#if open}
    <MealPlanNeedsPanel
      bind:this={panelRef}
      {weekStart}
      {weekEnd}
      showSendBar={true}
      hideSendButton={true}
      onNeedsChanged={(_next, count) => {
        visibleNeededCount = count
      }}
    />
  {/if}

  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={onclose}>Close</Button>
    <Button
      type="button"
      size="sm"
      variant="primary"
      disabled={sending || visibleNeededCount === 0}
      onclick={() => void handleConfirmSend()}
    >
      {#if sending}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Sending...
      {:else}
        <ShoppingCart class="h-3.5 w-3.5" /> Build / Update Grocery List ({visibleNeededCount})
      {/if}
    </Button>
  {/snippet}
</Dialog>
