<script lang="ts">
  import { onMount } from 'svelte'
  import { goto } from '$app/navigation'

  onMount(() => {
    void goto('/admin/providers', { replaceState: true })
  })
</script>

<div class="p-6 text-sm text-muted">
  Redirecting to <a href="/admin/providers" class="text-primary underline">Shared Engine Providers</a>...
</div>
