<script lang="ts">
  import {
    AlertTriangle,
    Bold,
    Check,
    Eye,
    Flame,
    Heading2,
    History,
    Italic,
    List,
    Loader2,
    Lock,
    PenLine,
    Plus,
    Quote,
    RefreshCw,
    Save,
    Table,
    Trash2,
    X,
  } from '@lucide/svelte'
  import { Badge, Button, Card } from '@meal-plan/ui'
  import {
    cookbooksApi,
    isRevisionConflictError,
    type HydratedRecipeDTO,
  } from '$lib/client/cookbooks-api'
  import { appState } from '$lib/client/state.svelte'
  import MarkdownView from '$lib/components/MarkdownView.svelte'

  interface Props {
    recipe: HydratedRecipeDTO
    canEditWiki: boolean
    canEditStructure: boolean
    onRecipeUpdated: (next: HydratedRecipeDTO) => void
    onOpenHistory: () => void
  }

  let { recipe, canEditWiki, canEditStructure, onRecipeUpdated, onOpenHistory }: Props = $props()

  let editingWiki = $state(false)
  let mobileEditorTab = $state<'write' | 'preview'>('write')
  let draftWiki = $state('')
  let editSummary = $state('')
  let draftExpectedRev = $state(1)
  let savingWiki = $state(false)
  let textareaEl = $state<HTMLTextAreaElement | null>(null)

  // Optimistic concurrency conflict state (409 REVISION_CONFLICT)
  let conflictInfo = $state<{
    message: string
    serverRevision: number | null
    latestWiki: string | null
  } | null>(null)

  // Structured Family Member Tweaks editing (household recipes only)
  let addingTweak = $state(false)
  let tweakWho = $state('')
  let tweakNote = $state('')
  let savingTweak = $state(false)

  const isGlobal = $derived(recipe.scope === 'global')
  const tweaksEntries = $derived(Object.entries(recipe.memberTweaksJson ?? {}))

  function startEditingWiki() {
    draftWiki = recipe.wikiMarkdown ?? ''
    draftExpectedRev = recipe.currentRevision ?? 1
    editSummary = ''
    conflictInfo = null
    mobileEditorTab = 'write'
    editingWiki = true
  }

  function cancelEditingWiki() {
    editingWiki = false
    conflictInfo = null
  }

  function insertSnippet(before: string, after = '', placeholder = '') {
    if (!textareaEl) {
      draftWiki += `${before}${placeholder}${after}`
      return
    }
    const start = textareaEl.selectionStart ?? draftWiki.length
    const end = textareaEl.selectionEnd ?? draftWiki.length
    const selected = draftWiki.slice(start, end) || placeholder
    draftWiki = draftWiki.slice(0, start) + before + selected + after + draftWiki.slice(end)
    queueMicrotask(() => {
      if (!textareaEl) return
      textareaEl.focus()
      const cursor = start + before.length + selected.length + after.length
      textareaEl.setSelectionRange(cursor, cursor)
    })
  }

  async function saveWiki(overrideExpectedRev?: number) {
    if (savingWiki) return
    savingWiki = true
    conflictInfo = null
    try {
      const res = await cookbooksApi.updateRecipe(recipe.id, {
        expectedRevision: overrideExpectedRev ?? draftExpectedRev,
        wikiMarkdown: draftWiki,
        revisionSummary: editSummary.trim() || 'Updated recipe Wiki notes',
      })
      onRecipeUpdated(res.recipe)
      editingWiki = false
      appState.pushToast(`Saved Wiki revision v${res.recipe.currentRevision ?? ''}`, 'success')
    } catch (err) {
      if (isRevisionConflictError(err)) {
        // Fetch latest server version so the user can merge or reload without losing edits
        let latestWiki: string | null = null
        let latestRev: number | null = err.currentRevision
        try {
          const fresh = await cookbooksApi.getRecipe(recipe.id)
          latestWiki = fresh.recipe.wikiMarkdown ?? ''
          latestRev = fresh.recipe.currentRevision ?? latestRev
          onRecipeUpdated(fresh.recipe)
        } catch {
          // ignore secondary fetch failure
        }
        conflictInfo = {
          message: err.message,
          serverRevision: latestRev,
          latestWiki,
        }
      } else {
        appState.pushToast(err instanceof Error ? err.message : 'Could not save Wiki notes', 'danger')
      }
    } finally {
      savingWiki = false
    }
  }

  function appendLatestForManualMerge() {
    if (!conflictInfo) return
    if (conflictInfo.latestWiki !== null) {
      draftWiki = `${draftWiki.trim()}\n\n<!-- Latest server version (v${conflictInfo.serverRevision ?? ''}) below — merge and remove this marker -->\n\n${conflictInfo.latestWiki.trim()}`
    }
    if (conflictInfo.serverRevision) {
      draftExpectedRev = conflictInfo.serverRevision
    }
    conflictInfo = null
    appState.pushToast('Appended latest server content to editor — merge and save', 'info')
  }

  function reloadDiscardLocal() {
    if (!conflictInfo) return
    if (conflictInfo.latestWiki !== null) draftWiki = conflictInfo.latestWiki
    if (conflictInfo.serverRevision) draftExpectedRev = conflictInfo.serverRevision
    conflictInfo = null
    appState.pushToast('Reloaded latest Wiki revision', 'info')
  }

  async function saveTweak(e: SubmitEvent) {
    e.preventDefault()
    if (!tweakWho.trim() || !tweakNote.trim() || savingTweak) return
    savingTweak = true
    try {
      const nextTweaks = {
        ...(recipe.memberTweaksJson ?? {}),
        [tweakWho.trim()]: tweakNote.trim(),
      }
      const res = await cookbooksApi.updateRecipe(recipe.id, {
        expectedRevision: recipe.currentRevision ?? 1,
        memberTweaksJson: nextTweaks,
        revisionSummary: `Updated family tweak for ${tweakWho.trim()}`,
      })
      onRecipeUpdated(res.recipe)
      tweakWho = ''
      tweakNote = ''
      addingTweak = false
      appState.pushToast('Saved family member tweak', 'success')
    } catch (err) {
      appState.pushToast(
        isRevisionConflictError(err)
          ? 'Recipe changed in another tab — reload and try again.'
          : err instanceof Error
            ? err.message
            : 'Could not save tweak',
        'danger',
      )
    } finally {
      savingTweak = false
    }
  }

  async function deleteTweak(who: string) {
    if (savingTweak) return
    savingTweak = true
    try {
      const nextTweaks = { ...(recipe.memberTweaksJson ?? {}) }
      delete nextTweaks[who]
      const res = await cookbooksApi.updateRecipe(recipe.id, {
        expectedRevision: recipe.currentRevision ?? 1,
        memberTweaksJson: nextTweaks,
        revisionSummary: `Removed family tweak for ${who}`,
      })
      onRecipeUpdated(res.recipe)
      appState.pushToast(`Removed tweak for ${who}`, 'info')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not remove tweak', 'danger')
    } finally {
      savingTweak = false
    }
  }
</script>

<div class="space-y-4">
  <!-- Structured Family Member Tweaks (Private to household recipes) -->
  {#if !isGlobal}
    <Card
      title="Family Member Plating & Spice Tweaks"
      subtitle="Private to your household — stripped automatically on Global promotions and public shares."
    >
      {#snippet actions()}
        <Badge tone="neutral">
          <Lock class="h-3 w-3" /> Private
        </Badge>
        {#if canEditStructure}
          <Button size="sm" variant="secondary" onclick={() => (addingTweak = !addingTweak)}>
            {#if addingTweak}
              <X class="h-3.5 w-3.5" /> Close
            {:else}
              <Plus class="h-3.5 w-3.5" /> Add Tweak
            {/if}
          </Button>
        {/if}
      {/snippet}

      {#if addingTweak}
        <form onsubmit={saveTweak} class="mb-3 grid grid-cols-1 sm:grid-cols-4 gap-2 rounded-xl border border-primary/30 bg-surface-raised p-3 text-xs">
          <input
            type="text"
            required
            bind:value={tweakWho}
            list="family-member-tweak-suggestions"
            placeholder="Who (e.g. Ryan, Kids)"
            class="h-8 rounded-lg border border-input bg-surface px-2.5 text-fg focus:border-primary focus:outline-none"
          />
          <datalist id="family-member-tweak-suggestions">
            <option value="Adults"></option>
            <option value="Kids"></option>
            {#each appState.members as m (m.id)}
              <option value={m.displayName}></option>
            {/each}
          </datalist>
          <input
            type="text"
            required
            bind:value={tweakNote}
            placeholder="e.g. Extra jalapenos & toasted sourdough, or deconstructed with crackers"
            class="h-8 sm:col-span-2 rounded-lg border border-input bg-surface px-2.5 text-fg focus:border-primary focus:outline-none"
          />
          <Button type="submit" size="sm" variant="primary" disabled={savingTweak}>
            {#if savingTweak}
              <Loader2 class="h-3.5 w-3.5 animate-spin" />
            {:else}
              <Check class="h-3.5 w-3.5" /> Save Tweak
            {/if}
          </Button>
        </form>
      {/if}

      {#if tweaksEntries.length === 0}
        <p class="text-xs text-muted">
          No member-specific plating tweaks yet. Add notes for spice tolerance, picky eaters, or higher-protein adult portions!
        </p>
      {:else}
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {#each tweaksEntries as [who, note] (who)}
            <div class="flex items-start justify-between gap-2 rounded-xl border border-primary/25 bg-sidebar-accent/40 p-3">
              <div class="min-w-0 space-y-0.5">
                <p class="flex items-center gap-1.5 text-xs font-bold text-sidebar-accent-fg capitalize">
                  <Flame class="h-3.5 w-3.5 shrink-0 text-primary" />
                  {who}
                </p>
                <p class="text-xs text-fg leading-relaxed">{note}</p>
              </div>
              {#if canEditStructure}
                <button
                  type="button"
                  onclick={() => deleteTweak(who)}
                  disabled={savingTweak}
                  aria-label={`Remove tweak for ${who}`}
                  class="cursor-pointer rounded p-1 text-muted hover:bg-danger/10 hover:text-danger"
                >
                  <Trash2 class="h-3.5 w-3.5" />
                </button>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </Card>
  {/if}

  <!-- Recipe Markdown Wiki -->
  <Card
    title="Recipe Wiki & Culinary Notes"
    subtitle={`Revision v${recipe.currentRevision ?? 1} · ${isGlobal ? 'Community-editable Wiki (attributed & versioned)' : 'Household-editable Wiki with full revision history'}`}
  >
    {#snippet actions()}
      <Button size="sm" variant="secondary" onclick={onOpenHistory}>
        <History class="h-3.5 w-3.5" /> History (v{recipe.currentRevision ?? 1})
      </Button>
      {#if canEditWiki && !editingWiki}
        <Button size="sm" variant="primary" onclick={startEditingWiki}>
          <PenLine class="h-3.5 w-3.5" /> Edit Wiki
        </Button>
      {/if}
    {/snippet}

    {#if editingWiki}
      <div class="space-y-3">
        <!-- 409 REVISION_CONFLICT Banner -->
        {#if conflictInfo}
          <div class="rounded-xl border border-warning/40 bg-warning/10 p-3.5 space-y-2.5 text-xs">
            <div class="flex items-start gap-2">
              <AlertTriangle class="h-4 w-4 text-warning shrink-0 mt-0.5" />
              <div class="space-y-1">
                <p class="font-semibold text-warning">
                  Revision conflict (409) — another update saved v{conflictInfo.serverRevision ?? '?'} while you were editing
                </p>
                <p class="text-fg">{conflictInfo.message}</p>
              </div>
            </div>
            <div class="flex flex-wrap items-center justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onclick={reloadDiscardLocal}>
                <RefreshCw class="h-3.5 w-3.5" /> Reload Latest (Discard Mine)
              </Button>
              <Button type="button" size="sm" variant="secondary" onclick={appendLatestForManualMerge}>
                Merge Latest Into Draft
              </Button>
              {#if conflictInfo.serverRevision}
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  disabled={savingWiki}
                  onclick={() => saveWiki(conflictInfo?.serverRevision ?? undefined)}
                >
                  Save My Draft as v{(conflictInfo.serverRevision ?? 1) + 1}
                </Button>
              {/if}
            </div>
          </div>
        {/if}

        <!-- Formatting Toolbar + Mobile Write/Preview Switcher -->
        <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface-raised px-2.5 py-1.5">
          <div class="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onclick={() => insertSnippet('## ', '', 'Prep & Storage Tips')}
              title="Heading"
              class="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
            >
              <Heading2 class="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onclick={() => insertSnippet('**', '**', 'bold text')}
              title="Bold"
              class="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
            >
              <Bold class="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onclick={() => insertSnippet('*', '*', 'italic text')}
              title="Italic"
              class="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
            >
              <Italic class="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onclick={() => insertSnippet('\n- ', '', 'Key tip or substitution')}
              title="Bullet list"
              class="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
            >
              <List class="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onclick={() => insertSnippet('\n> ', '', 'Chef tip: toast the bread lightly so it never gets soggy.')}
              title="Tip blockquote"
              class="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
            >
              <Quote class="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onclick={() =>
                insertSnippet(
                  '\n| Swap | Effect |\n|---|---|\n| Greek yogurt for half the mayo | +8g protein, -45 kcal |\n',
                )}
              title="Substitution table"
              class="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
            >
              <Table class="h-3.5 w-3.5" />
            </button>
          </div>

          <!-- Mobile Write/Preview toggle (desktop shows split pane!) -->
          <div class="inline-flex lg:hidden rounded-lg border border-border bg-surface p-0.5 text-[11px]">
            <button
              type="button"
              onclick={() => (mobileEditorTab = 'write')}
              class={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 cursor-pointer ${
                mobileEditorTab === 'write' ? 'bg-primary text-primary-fg font-semibold' : 'text-muted'
              }`}
            >
              <PenLine class="h-3 w-3" /> Write
            </button>
            <button
              type="button"
              onclick={() => (mobileEditorTab = 'preview')}
              class={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 cursor-pointer ${
                mobileEditorTab === 'preview' ? 'bg-primary text-primary-fg font-semibold' : 'text-muted'
              }`}
            >
              <Eye class="h-3 w-3" /> Preview
            </button>
          </div>
        </div>

        <!-- Split Editor (desktop) / Tabbed Editor (mobile) -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div class={mobileEditorTab === 'preview' ? 'hidden lg:block' : 'block'}>
            <textarea
              bind:this={textareaEl}
              rows="12"
              bind:value={draftWiki}
              placeholder="Write prep tips, make-ahead instructions, substitution notes, reheating temps, or pairing ideas in Markdown..."
              class="w-full rounded-xl border border-input bg-surface-raised p-3 font-mono text-xs leading-relaxed text-fg focus:border-primary focus:outline-none"
            ></textarea>
          </div>
          <div
            class={`rounded-xl border border-border bg-surface-raised/60 p-3.5 overflow-y-auto max-h-80 ${
              mobileEditorTab === 'write' ? 'hidden lg:block' : 'block'
            }`}
          >
            <p class="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted">
              Live Sanitized Preview
            </p>
            {#if draftWiki.trim()}
              <MarkdownView content={draftWiki} />
            {:else}
              <p class="text-xs italic text-muted">Nothing written yet.</p>
            {/if}
          </div>
        </div>

        <!-- Summary + Actions -->
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <input
            type="text"
            bind:value={editSummary}
            maxlength="300"
            placeholder="Edit summary (e.g. Added air-fryer temp & meal-prep storage tip)"
            class="h-9 flex-1 rounded-lg border border-input bg-surface-raised px-3 text-xs text-fg focus:border-primary focus:outline-none"
          />
          <div class="flex items-center justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onclick={cancelEditingWiki}>Cancel</Button>
            <Button type="button" size="sm" variant="primary" disabled={savingWiki} onclick={() => saveWiki()}>
              {#if savingWiki}
                <Loader2 class="h-3.5 w-3.5 animate-spin" /> Saving...
              {:else}
                <Save class="h-3.5 w-3.5" /> Save Revision
              {/if}
            </Button>
          </div>
        </div>
      </div>
    {:else if recipe.wikiMarkdown && recipe.wikiMarkdown.trim().length > 0}
      <MarkdownView content={recipe.wikiMarkdown} />
    {:else}
      <div class="py-6 text-center space-y-2">
        <p class="text-xs text-muted">No Wiki notes written for this recipe yet.</p>
        {#if canEditWiki}
          <Button size="sm" variant="secondary" onclick={startEditingWiki}>
            <PenLine class="h-3.5 w-3.5" /> Start Recipe Wiki
          </Button>
        {/if}
      </div>
    {/if}
  </Card>
</div>
