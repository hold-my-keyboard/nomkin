<script lang="ts">
  import { onMount } from 'svelte'
  import { goto } from '$app/navigation'

  onMount(() => {
    void goto('/settings/family', { replaceState: true })
  })
</script>

<div class="p-6 text-sm text-muted">
  Redirecting to <a href="/settings/family" class="text-primary underline">Family & Kitchen Settings</a>...
</div>
