<script lang="ts">
  import { onMount } from 'svelte'
  import {
    Columns2,
    History,
    Loader2,
    RotateCcw,
    Rows3,
    User,
    Bot,
    Settings,
  } from '@lucide/svelte'
  import { Badge, Button, CodeDiff, Sheet } from '@meal-plan/ui'
  import type { CookbookDTO, CookbookRevisionDTO, RecipeRevisionDTO } from '$lib/client/api'
  import {
    cookbooksApi,
    type CookbookRevisionComparisonDTO,
    type HydratedRecipeDTO,
    type RecipeRevisionComparisonDTO,
  } from '$lib/client/cookbooks-api'
  import { appState } from '$lib/client/state.svelte'

  interface Props {
    open?: boolean
    entityType: 'recipe' | 'cookbook'
    entityId: string
    entityTitle: string
    scope?: 'global' | 'household' | 'personal'
    canRestore?: boolean
    canRestoreStructure?: boolean
    onclose: () => void
    onrestoredRecipe?: (recipe: HydratedRecipeDTO) => void
    onrestoredCookbook?: (cookbook: CookbookDTO) => void
  }

  let {
    open = $bindable(false),
    entityType,
    entityId,
    entityTitle,
    scope = 'household',
    canRestore = false,
    canRestoreStructure = false,
    onclose,
    onrestoredRecipe,
    onrestoredCookbook,
  }: Props = $props()

  type GenericRevision = RecipeRevisionDTO | CookbookRevisionDTO

  let revisions = $state<GenericRevision[]>([])
  let currentRevision = $state(1)
  let selectedRev = $state<number | null>(null)
  let compareAgainstRev = $state<number | null>(null)
  let diffMode = $state<'inline' | 'side'>('inline')
  let isDark = $state(true)

  let recipeComparison = $state<RecipeRevisionComparisonDTO | null>(null)
  let cookbookComparison = $state<CookbookRevisionComparisonDTO | null>(null)
  let loading = $state(false)
  let loadingDiff = $state(false)
  let restoring = $state(false)
  let restoreWikiOnly = $state(false)
  let errorMsg = $state<string | null>(null)

  onMount(() => {
    if (typeof window !== 'undefined') {
      diffMode = window.innerWidth >= 900 ? 'side' : 'inline'
      isDark =
        document.documentElement.classList.contains('dark') ||
        document.documentElement.dataset.themeMode === 'dark' ||
        window.matchMedia('(prefers-color-scheme: dark)').matches
    }
  })

  const activeRevObj = $derived(
    revisions.find((r) => r.revisionNumber === selectedRev) ?? revisions[0] ?? null,
  )
  const baseRevObj = $derived(
    revisions.find((r) => r.revisionNumber === compareAgainstRev) ?? null,
  )

  const effectiveWikiOnly = $derived(scope === 'global' && !canRestoreStructure ? true : restoreWikiOnly)

  const wikiDiff = $derived(
    entityType === 'recipe' ? recipeComparison?.wikiDiff ?? null : cookbookComparison?.wikiDiff ?? null,
  )

  async function loadRevisions() {
    if (!entityId) return
    loading = true
    errorMsg = null
    try {
      if (entityType === 'recipe') {
        const res = await cookbooksApi.listRecipeRevisions(entityId)
        revisions = res.revisions
        currentRevision = res.currentRevision
      } else {
        const res = await cookbooksApi.listCookbookRevisions(entityId)
        revisions = res.revisions
        currentRevision = res.currentRevision
      }
      if (revisions.length > 0) {
        selectedRev = revisions[0]!.revisionNumber
        compareAgainstRev = revisions.length > 1 ? revisions[1]!.revisionNumber : revisions[0]!.revisionNumber
      } else {
        selectedRev = null
        compareAgainstRev = null
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not load revision history'
    } finally {
      loading = false
    }
  }

  async function loadDiff(fromRev: number, toRev: number) {
    if (!entityId || fromRev === toRev) {
      recipeComparison = null
      cookbookComparison = null
      return
    }
    loadingDiff = true
    try {
      const a = Math.min(fromRev, toRev)
      const b = Math.max(fromRev, toRev)
      if (entityType === 'recipe') {
        const res = await cookbooksApi.listRecipeRevisions(entityId, [a, b])
        recipeComparison = res.comparison
      } else {
        const res = await cookbooksApi.listCookbookRevisions(entityId, [a, b])
        cookbookComparison = res.comparison
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Could not compute revision diff'
    } finally {
      loadingDiff = false
    }
  }

  $effect(() => {
    if (open && entityId) {
      restoreWikiOnly = scope === 'global' && !canRestoreStructure
      void loadRevisions()
    }
  })

  $effect(() => {
    if (!open || !selectedRev || !compareAgainstRev) return
    void loadDiff(compareAgainstRev, selectedRev)
  })

  function selectRevision(revNum: number) {
    selectedRev = revNum
    const idx = revisions.findIndex((r) => r.revisionNumber === revNum)
    const older = idx >= 0 && idx + 1 < revisions.length ? revisions[idx + 1]!.revisionNumber : revNum
    compareAgainstRev = older
  }

  async function handleRestore() {
    if (!selectedRev || restoring || !canRestore) return
    restoring = true
    errorMsg = null
    try {
      if (entityType === 'recipe') {
        const res = await cookbooksApi.rollbackRecipeRevision(entityId, selectedRev, {
          expectedRevision: currentRevision,
          wikiOnly: effectiveWikiOnly,
          summary: `Restored v${selectedRev}${effectiveWikiOnly ? ' (Wiki only)' : ''}`,
        })
        appState.pushToast(
          `Restored v${selectedRev} as new revision v${res.revision.revisionNumber}`,
          'success',
        )
        onrestoredRecipe?.(res.recipe)
      } else {
        const res = await cookbooksApi.rollbackCookbookRevision(entityId, selectedRev, {
          expectedRevision: currentRevision,
          wikiOnly: effectiveWikiOnly,
          summary: `Restored v${selectedRev}${effectiveWikiOnly ? ' (Wiki only)' : ''}`,
        })
        appState.pushToast(
          `Restored v${selectedRev} as new revision v${res.revision.revisionNumber}`,
          'success',
        )
        onrestoredCookbook?.(res.cookbook)
      }
      await loadRevisions()
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Rollback failed'
      appState.pushToast(errorMsg, 'danger')
    } finally {
      restoring = false
    }
  }

  function changeBadgeTone(type: string): 'neutral' | 'primary' | 'success' | 'warning' {
    if (type === 'create' || type === 'promote') return 'success'
    if (type === 'rollback') return 'warning'
    if (type === 'wiki_merge') return 'primary'
    return 'neutral'
  }

  function formatTimestamp(iso: string): string {
    try {
      return new Date(iso).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    } catch {
      return iso
    }
  }
</script>

<Sheet
  bind:open
  {onclose}
  side="right"
  title={`Wiki & Revision History — ${entityTitle}`}
  description={`Current version: v${currentRevision} · Append-only immutable history with non-destructive rollback.`}
  class="w-[min(96vw,52rem)] sm:w-[min(92vw,52rem)]"
>
  {#snippet headerExtra()}
    <div class="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]">
      <button
        type="button"
        onclick={() => (diffMode = 'inline')}
        class={`inline-flex items-center gap-1 rounded-md px-2 py-1 cursor-pointer transition ${
          diffMode === 'inline' ? 'bg-primary text-primary-fg font-semibold' : 'text-muted hover:text-fg'
        }`}
      >
        <Rows3 class="h-3 w-3" /> Inline
      </button>
      <button
        type="button"
        onclick={() => (diffMode = 'side')}
        class={`inline-flex items-center gap-1 rounded-md px-2 py-1 cursor-pointer transition ${
          diffMode === 'side' ? 'bg-primary text-primary-fg font-semibold' : 'text-muted hover:text-fg'
        }`}
      >
        <Columns2 class="h-3 w-3" /> Side-by-Side
      </button>
    </div>
  {/snippet}

  <div class="space-y-4 text-xs">
    {#if errorMsg}
      <div class="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-danger">
        {errorMsg}
      </div>
    {/if}

    {#if loading}
      <div class="flex items-center justify-center gap-2 py-12 text-muted">
        <Loader2 class="h-4 w-4 animate-spin" /> Loading revision timeline...
      </div>
    {:else if revisions.length === 0}
      <div class="py-12 text-center text-muted space-y-2">
        <History class="h-7 w-7 mx-auto opacity-60" />
        <p>No revisions recorded yet.</p>
      </div>
    {:else}
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <!-- Timeline List -->
        <div class="lg:col-span-4 space-y-1.5 max-h-60 lg:max-h-[70vh] overflow-y-auto pr-1">
          {#each revisions as rev (rev.id)}
            {@const isSelected = selectedRev === rev.revisionNumber}
            {@const isLatest = rev.revisionNumber === currentRevision}
            <button
              type="button"
              onclick={() => selectRevision(rev.revisionNumber)}
              class={`w-full rounded-xl border p-2.5 text-left transition cursor-pointer ${
                isSelected
                  ? 'border-primary bg-sidebar-accent/70 ring-1 ring-primary/30'
                  : 'border-border bg-surface-raised hover:bg-hover'
              }`}
            >
              <div class="flex items-center justify-between gap-1.5">
                <div class="flex items-center gap-1.5">
                  <span class="font-mono text-xs font-bold text-fg">v{rev.revisionNumber}</span>
                  <Badge tone={changeBadgeTone(rev.changeType)} class="capitalize">
                    {rev.changeType.replace(/_/g, ' ')}
                  </Badge>
                  {#if isLatest}
                    <Badge tone="primary">Latest</Badge>
                  {/if}
                </div>
              </div>
              <p class="mt-1 line-clamp-2 text-[11px] font-medium text-fg">
                {rev.summary || 'Updated revision'}
              </p>
              <div class="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-muted">
                <span class="inline-flex items-center gap-1 truncate">
                  {#if rev.authorType === 'ai'}
                    <Bot class="h-3 w-3 shrink-0" />
                  {:else if rev.authorType === 'system'}
                    <Settings class="h-3 w-3 shrink-0" />
                  {:else}
                    <User class="h-3 w-3 shrink-0" />
                  {/if}
                  <span class="truncate">{rev.authorName || rev.authorType}</span>
                </span>
                <span class="shrink-0 tabular-nums">{formatTimestamp(rev.createdAt)}</span>
              </div>
            </button>
          {/each}
        </div>

        <!-- Diff & Restore Pane -->
        <div class="lg:col-span-8 space-y-3 min-w-0">
          <!-- Compare controls + Restore -->
          <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised p-3">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-[11px] text-muted">Compare</span>
              <select
                value={compareAgainstRev ?? ''}
                onchange={(e) => (compareAgainstRev = Number(e.currentTarget.value))}
                aria-label="Base revision"
                class="h-7 rounded-md border border-input bg-surface px-2 text-xs text-fg"
              >
                {#each revisions as r (r.id)}
                  <option value={r.revisionNumber}>v{r.revisionNumber}</option>
                {/each}
              </select>
              <span class="text-[11px] text-muted">→</span>
              <select
                value={selectedRev ?? ''}
                onchange={(e) => (selectedRev = Number(e.currentTarget.value))}
                aria-label="Target revision"
                class="h-7 rounded-md border border-input bg-surface px-2 text-xs text-fg"
              >
                {#each revisions as r (r.id)}
                  <option value={r.revisionNumber}>v{r.revisionNumber}</option>
                {/each}
              </select>
            </div>

            {#if canRestore && selectedRev && selectedRev !== currentRevision}
              <div class="flex flex-wrap items-center gap-2">
                {#if scope !== 'global' || canRestoreStructure}
                  <label class="inline-flex items-center gap-1.5 text-[11px] text-muted cursor-pointer">
                    <input type="checkbox" bind:checked={restoreWikiOnly} class="rounded accent-primary" />
                    Wiki notes only
                  </label>
                {:else}
                  <Badge tone="neutral">Wiki-only restore</Badge>
                {/if}
                <Button size="sm" variant="primary" disabled={restoring} onclick={handleRestore}>
                  {#if restoring}
                    <Loader2 class="h-3.5 w-3.5 animate-spin" /> Restoring...
                  {:else}
                    <RotateCcw class="h-3.5 w-3.5" /> Restore v{selectedRev}
                  {/if}
                </Button>
              </div>
            {/if}
          </div>

          <!-- Recipe structural delta badges -->
          {#if entityType === 'recipe' && recipeComparison}
            <div class="flex flex-wrap items-center gap-1.5">
              {#if recipeComparison.macroDelta.calories !== 0}
                <Badge tone={recipeComparison.macroDelta.calories > 0 ? 'warning' : 'success'}>
                  {recipeComparison.macroDelta.calories > 0 ? '+' : ''}{Math.round(recipeComparison.macroDelta.calories)} kcal
                </Badge>
              {/if}
              {#if recipeComparison.macroDelta.proteinG !== 0}
                <Badge tone={recipeComparison.macroDelta.proteinG > 0 ? 'success' : 'neutral'}>
                  {recipeComparison.macroDelta.proteinG > 0 ? '+' : ''}{recipeComparison.macroDelta.proteinG}g protein
                </Badge>
              {/if}
              {#each recipeComparison.ingredientDiff.added as added, idx (`${added}-${idx}`)}
                <Badge tone="success">+ {added}</Badge>
              {/each}
              {#each recipeComparison.ingredientDiff.removed as removed, idx (`${removed}-${idx}`)}
                <Badge tone="danger">− {removed}</Badge>
              {/each}
            </div>
          {/if}

          <!-- Diff View -->
          {#if loadingDiff}
            <div class="flex items-center justify-center gap-2 py-10 text-muted">
              <Loader2 class="h-4 w-4 animate-spin" /> Computing diff...
            </div>
          {:else if selectedRev === compareAgainstRev && activeRevObj}
            <div class="rounded-xl border border-border bg-surface-raised p-3 space-y-2">
              <p class="text-[11px] font-semibold text-muted uppercase tracking-wide">
                Wiki snapshot at v{activeRevObj.revisionNumber}
              </p>
              <pre class="max-h-96 overflow-auto whitespace-pre-wrap font-mono text-xs text-fg">{activeRevObj.wikiMarkdown || '(Empty wiki notes)'}</pre>
            </div>
          {:else if diffMode === 'side' && baseRevObj && activeRevObj}
            <div class="space-y-1.5">
              <div class="flex items-center justify-between text-[11px] text-muted px-1">
                <span>Original: v{baseRevObj.revisionNumber}</span>
                <span>Modified: v{activeRevObj.revisionNumber}</span>
              </div>
              <CodeDiff
                original={baseRevObj.wikiMarkdown ?? ''}
                modified={activeRevObj.wikiMarkdown ?? ''}
                language="markdown"
                height="380px"
                dark={isDark}
              />
            </div>
          {:else if wikiDiff}
            <div class="overflow-hidden rounded-xl border border-border bg-surface-raised">
              <div class="flex items-center justify-between border-b border-border px-3 py-2 text-[11px]">
                <span class="font-semibold text-fg">Inline Markdown Diff</span>
                <div class="flex items-center gap-2 tabular-nums">
                  <span class="text-success font-semibold">+{wikiDiff.addedLines}</span>
                  <span class="text-danger font-semibold">−{wikiDiff.removedLines}</span>
                </div>
              </div>
              {#if wikiDiff.lines.length === 0}
                <p class="p-4 text-center text-muted">No Markdown changes between these revisions.</p>
              {:else}
                <div class="max-h-[26rem] overflow-auto font-mono text-[11px] leading-relaxed">
                  {#each wikiDiff.lines as line, i (`${i}-${line.type}`)}
                    <div
                      class={`flex gap-2 px-3 py-0.5 ${
                        line.type === 'added'
                          ? 'bg-success/12 text-success'
                          : line.type === 'removed'
                            ? 'bg-danger/12 text-danger'
                            : 'text-fg/85'
                      }`}
                    >
                      <span class="w-6 shrink-0 select-none text-right text-muted/70 tabular-nums">
                        {line.oldLineNumber ?? ''}
                      </span>
                      <span class="w-6 shrink-0 select-none text-right text-muted/70 tabular-nums">
                        {line.newLineNumber ?? ''}
                      </span>
                      <span class="w-3 shrink-0 select-none font-bold">
                        {line.type === 'added' ? '+' : line.type === 'removed' ? '−' : ' '}
                      </span>
                      <span class="whitespace-pre-wrap break-all">{line.line || ' '}</span>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
          {:else}
            <p class="py-8 text-center text-muted">Select two revisions to compare changes.</p>
          {/if}
        </div>
      </div>
    {/if}
  </div>
</Sheet>
