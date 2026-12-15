<script lang="ts">
  import {
    ChevronDown,
    ChevronRight,
    Folder,
    FolderOpen,
    Layers,
    Plus,
    Search,
    Tag,
    X,
  } from '@lucide/svelte'
  import { Button } from '@meal-plan/ui'
  import type { DishFamilyDTO } from '$lib/client/api'
  import { cookbooksApi } from '$lib/client/cookbooks-api'
  import { appState } from '$lib/client/state.svelte'

  interface Props {
    tree: DishFamilyDTO[]
    selectedId: string | null
    onselect: (family: DishFamilyDTO | null) => void
    totalCount?: number
    canCreate?: boolean
    oncreated?: (family: DishFamilyDTO) => void
    compact?: boolean
    class?: string
  }

  let {
    tree,
    selectedId,
    onselect,
    totalCount = 0,
    canCreate = false,
    oncreated,
    compact = false,
    class: className = '',
  }: Props = $props()

  let query = $state('')
  let expandedIds = $state<Record<string, boolean>>({})
  let creating = $state(false)
  let newName = $state('')
  let newParentId = $state<string>('')
  let submitting = $state(false)

  // Flatten top-level categories for parent select when creating a Dish Family
  const categoryOptions = $derived.by(() => {
    const out: Array<{ id: string; label: string }> = []
    const walk = (nodes: DishFamilyDTO[], prefix = '') => {
      for (const n of nodes) {
        out.push({ id: n.id, label: prefix ? `${prefix} › ${n.name}` : n.name })
        if (n.children && n.children.length > 0 && n.depth < 2) {
          walk(n.children, prefix ? `${prefix} › ${n.name}` : n.name)
        }
      }
    }
    walk(tree)
    return out
  })

  // Auto-expand nodes containing the active selection or search match
  $effect(() => {
    if (!selectedId) return
    const pathIds: string[] = []
    const findPath = (nodes: DishFamilyDTO[]): boolean => {
      for (const n of nodes) {
        if (n.id === selectedId) return true
        if (n.children && n.children.length > 0 && findPath(n.children)) {
          pathIds.push(n.id)
          return true
        }
      }
      return false
    }
    findPath(tree)
    if (pathIds.length > 0) {
      let changed = false
      const next = { ...expandedIds }
      for (const id of pathIds) {
        if (!next[id]) {
          next[id] = true
          changed = true
        }
      }
      if (changed) expandedIds = next
    }
  })

  function subtreeCount(node: DishFamilyDTO): number {
    let sum = node.recipeCount ?? 0
    if (node.children) {
      for (const child of node.children) sum += subtreeCount(child)
    }
    return sum
  }

  function filterNodes(nodes: DishFamilyDTO[], q: string): DishFamilyDTO[] {
    if (!q) return nodes
    const lower = q.toLowerCase()
    const out: DishFamilyDTO[] = []
    for (const n of nodes) {
      const childMatches = n.children ? filterNodes(n.children, q) : []
      const selfMatches =
        n.name.toLowerCase().includes(lower) ||
        (n.aliases ?? []).some((a) => a.toLowerCase().includes(lower))
      if (selfMatches || childMatches.length > 0) {
        out.push({
          ...n,
          children: selfMatches && childMatches.length === 0 ? n.children : childMatches,
        })
      }
    }
    return out
  }

  const visibleTree = $derived(filterNodes(tree, query.trim()))

  function toggleExpand(id: string) {
    expandedIds = { ...expandedIds, [id]: !expandedIds[id] }
  }

  function isExpanded(node: DishFamilyDTO): boolean {
    if (query.trim().length > 0) return true
    if (expandedIds[node.id] !== undefined) return Boolean(expandedIds[node.id])
    // Default expand top-level categories that have recipes
    return node.depth === 0 && subtreeCount(node) > 0
  }

  async function handleCreateFamily(e: SubmitEvent) {
    e.preventDefault()
    if (!newName.trim() || submitting) return
    submitting = true
    try {
      const res = await cookbooksApi.createDishFamily({
        name: newName.trim(),
        parentId: newParentId || null,
        nodeKind: newParentId ? 'dish_family' : 'category',
      })
      newName = ''
      creating = false
      appState.pushToast(`Added "${res.family.name}" to taxonomy`, 'success')
      oncreated?.(res.family)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not create dish family', 'danger')
    } finally {
      submitting = false
    }
  }
</script>

{#snippet renderBranch(nodes: DishFamilyDTO[], depth: number)}
  {#each nodes as node (node.id)}
    {@const hasChildren = Boolean(node.children && node.children.length > 0)}
    {@const open = hasChildren && isExpanded(node)}
    {@const active = selectedId === node.id}
    {@const count = subtreeCount(node)}
    <div>
      <div
        class={`group flex items-center gap-1 rounded-lg px-1.5 py-1.5 text-xs transition ${
          active
            ? 'bg-sidebar-accent text-sidebar-accent-fg font-semibold'
            : 'text-fg hover:bg-hover'
        }`}
        style={`padding-left: ${0.4 + depth * 0.75}rem`}
      >
        {#if hasChildren}
          <button
            type="button"
            onclick={() => toggleExpand(node.id)}
            aria-label={open ? `Collapse ${node.name}` : `Expand ${node.name}`}
            class="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted hover:text-fg"
          >
            {#if open}
              <ChevronDown class="h-3.5 w-3.5" />
            {:else}
              <ChevronRight class="h-3.5 w-3.5" />
            {/if}
          </button>
        {:else}
          <span class="inline-flex h-5 w-5 shrink-0 items-center justify-center text-muted/70">
            <Tag class="h-3 w-3" />
          </span>
        {/if}

        <button
          type="button"
          onclick={() => onselect(active ? null : node)}
          class="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 text-left"
        >
          <span class="flex min-w-0 items-center gap-1.5">
            {#if hasChildren}
              {#if open}
                <FolderOpen class={`h-3.5 w-3.5 shrink-0 ${active ? 'text-primary' : 'text-muted'}`} />
              {:else}
                <Folder class={`h-3.5 w-3.5 shrink-0 ${active ? 'text-primary' : 'text-muted'}`} />
              {/if}
            {/if}
            <span class="truncate">{node.name}</span>
          </span>
          {#if count > 0}
            <span
              class={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                active ? 'bg-primary text-primary-fg' : 'bg-surface-raised text-muted'
              }`}
            >
              {count}
            </span>
          {/if}
        </button>
      </div>

      {#if open && node.children && node.children.length > 0}
        <div class="mt-0.5 space-y-0.5">
          {@render renderBranch(node.children, depth + 1)}
        </div>
      {/if}
    </div>
  {/each}
{/snippet}

<div class={`flex flex-col gap-2.5 ${className}`}>
  <div class="flex items-center justify-between gap-2">
    <div class="flex items-center gap-1.5 text-xs font-semibold text-fg">
      <Layers class="h-3.5 w-3.5 text-primary" />
      <span>Categories & Dish Families</span>
    </div>
    {#if canCreate}
      <button
        type="button"
        onclick={() => (creating = !creating)}
        class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border bg-surface-raised px-2 text-[11px] font-medium text-muted hover:text-fg hover:bg-hover"
        title="Add a dish family or category"
      >
        {#if creating}
          <X class="h-3 w-3" /> Close
        {:else}
          <Plus class="h-3 w-3" /> New
        {/if}
      </button>
    {/if}
  </div>

  {#if creating}
    <form
      onsubmit={handleCreateFamily}
      class="space-y-2 rounded-xl border border-primary/30 bg-surface-raised p-2.5 text-xs"
    >
      <input
        type="text"
        required
        bind:value={newName}
        placeholder="e.g. Tuna Fish Meals"
        class="h-8 w-full rounded-lg border border-input bg-surface px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
      />
      <select
        bind:value={newParentId}
        aria-label="Parent category"
        class="h-8 w-full rounded-lg border border-input bg-surface px-2 text-xs text-fg focus:border-primary focus:outline-none"
      >
        <option value="">Top-level Category</option>
        {#each categoryOptions as opt (opt.id)}
          <option value={opt.id}>{opt.label}</option>
        {/each}
      </select>
      <div class="flex justify-end gap-1.5">
        <Button type="button" size="sm" variant="ghost" onclick={() => (creating = false)}>Cancel</Button>
        <Button type="submit" size="sm" variant="primary" disabled={submitting || !newName.trim()}>
          {submitting ? 'Adding…' : 'Add'}
        </Button>
      </div>
    </form>
  {/if}

  <div class="relative">
    <Search class="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted" />
    <input
      type="text"
      bind:value={query}
      placeholder="Filter categories..."
      class="h-8 w-full rounded-lg border border-input bg-surface-raised pl-8 pr-7 text-xs text-fg focus:border-primary focus:outline-none"
    />
    {#if query}
      <button
        type="button"
        onclick={() => (query = '')}
        aria-label="Clear category filter"
        class="absolute right-2 top-2 cursor-pointer text-muted hover:text-fg"
      >
        <X class="h-3.5 w-3.5" />
      </button>
    {/if}
  </div>

  <div class={`space-y-0.5 ${compact ? '' : 'max-h-[60vh] overflow-y-auto pr-0.5'}`}>
    <button
      type="button"
      onclick={() => onselect(null)}
      class={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition ${
        selectedId === null
          ? 'bg-primary text-primary-fg font-semibold'
          : 'text-fg hover:bg-hover'
      }`}
    >
      <span>All Recipes</span>
      {#if totalCount > 0}
        <span
          class={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
            selectedId === null ? 'bg-primary-fg/20 text-primary-fg' : 'bg-surface-raised text-muted'
          }`}
        >
          {totalCount}
        </span>
      {/if}
    </button>

    {#if visibleTree.length === 0}
      <p class="py-4 text-center text-[11px] text-muted">
        {query ? 'No matching dish families' : 'No categories yet'}
      </p>
    {:else}
      {@render renderBranch(visibleTree, 0)}
    {/if}
  </div>
</div>
