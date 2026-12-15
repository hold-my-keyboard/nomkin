<script lang="ts">
  import {
    AlertTriangle,
    BookOpen,
    Check,
    Eye,
    Image as ImageIcon,
    Loader2,
    PenLine,
    Plus,
    X,
  } from '@lucide/svelte'
  import { Button, Dialog, Tabs, TabsList, TabsTrigger } from '@meal-plan/ui'
  import type { CookbookDTO, CookbookScope } from '$lib/client/api'
  import {
    COOKBOOK_COVER_THEMES,
    cookbooksApi,
    isRevisionConflictError,
  } from '$lib/client/cookbooks-api'
  import { appState } from '$lib/client/state.svelte'
  import MarkdownView from '$lib/components/MarkdownView.svelte'

  interface Props {
    open?: boolean
    cookbook?: CookbookDTO | null
    onclose: () => void
    onsaved: (cookbook: CookbookDTO) => void
  }

  let { open = $bindable(false), cookbook = null, onclose, onsaved }: Props = $props()

  let title = $state('')
  let scope = $state<CookbookScope>('household')
  let description = $state('')
  let coverMode = $state<'preset' | 'url'>('preset')
  let coverTheme = $state<string>('sage')
  let coverImageUrl = $state('')
  let chapters = $state<string[]>([])
  let newChapter = $state('')
  let wikiMarkdown = $state('')
  let wikiTab = $state<'write' | 'preview'>('write')
  let editSummary = $state('')
  let expectedRevision = $state(1)

  let saving = $state(false)
  let errorMsg = $state<string | null>(null)
  let conflictMessage = $state<string | null>(null)
  let hydratedKey = $state<string | null>(null)

  const isEditing = $derived(Boolean(cookbook?.id))

  $effect(() => {
    if (!open) {
      hydratedKey = null
      return
    }
    const key = cookbook ? `${cookbook.id}:${cookbook.currentRevision}` : 'new'
    if (hydratedKey === key) return
    hydratedKey = key
    errorMsg = null
    conflictMessage = null
    wikiTab = 'write'
    editSummary = ''

    if (cookbook) {
      title = cookbook.title
      scope = cookbook.scope
      description = cookbook.description ?? ''
      coverTheme = cookbook.coverTheme ?? 'sage'
      coverImageUrl = cookbook.coverImageUrl ?? ''
      coverMode = cookbook.coverImageUrl ? 'url' : 'preset'
      chapters = [...(cookbook.chaptersJson ?? [])]
      wikiMarkdown = cookbook.wikiMarkdown ?? ''
      expectedRevision = cookbook.currentRevision ?? 1
    } else {
      title = ''
      scope = 'household'
      description = ''
      coverTheme = 'sage'
      coverImageUrl = ''
      coverMode = 'preset'
      chapters = ['Weeknight Favorites', 'High-Protein Staples', 'Quick Lunches']
      wikiMarkdown = ''
      expectedRevision = 1
    }
  })

  function addChapter() {
    const clean = newChapter.trim()
    if (!clean) return
    if (!chapters.some((c) => c.toLowerCase() === clean.toLowerCase())) {
      chapters = [...chapters, clean]
    }
    newChapter = ''
  }

  function removeChapter(idx: number) {
    chapters = chapters.filter((_, i) => i !== idx)
  }

  async function reloadLatestCookbook() {
    if (!cookbook) return
    try {
      const detail = await cookbooksApi.getCookbook(cookbook.id)
      expectedRevision = detail.cookbook.currentRevision
      title = detail.cookbook.title
      description = detail.cookbook.description ?? ''
      chapters = [...(detail.cookbook.chaptersJson ?? [])]
      wikiMarkdown = detail.cookbook.wikiMarkdown ?? ''
      coverTheme = detail.cookbook.coverTheme ?? 'sage'
      coverImageUrl = detail.cookbook.coverImageUrl ?? ''
      coverMode = detail.cookbook.coverImageUrl ? 'url' : 'preset'
      conflictMessage = null
      appState.pushToast(`Reloaded cookbook v${detail.cookbook.currentRevision}`, 'info')
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to reload latest cookbook'
    }
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault()
    if (!title.trim() || saving) return
    saving = true
    errorMsg = null
    conflictMessage = null

    const cleanCoverUrl = coverMode === 'url' && coverImageUrl.trim() ? coverImageUrl.trim() : null
    const cleanTheme = coverMode === 'preset' ? coverTheme : null

    try {
      if (isEditing && cookbook) {
        const res = await cookbooksApi.updateCookbook(cookbook.id, {
          expectedRevision,
          title: title.trim(),
          description: description.trim() || null,
          coverImageUrl: cleanCoverUrl,
          coverTheme: cleanTheme,
          chaptersJson: chapters,
          wikiMarkdown,
          summary: editSummary.trim() || 'Updated cookbook details',
        })
        appState.pushToast(`Saved "${res.cookbook.title}" (v${res.cookbook.currentRevision})`, 'success')
        onsaved(res.cookbook)
        onclose()
      } else {
        const res = await cookbooksApi.createCookbook({
          scope,
          title: title.trim(),
          description: description.trim() || null,
          coverImageUrl: cleanCoverUrl,
          coverTheme: cleanTheme,
          chaptersJson: chapters,
          wikiMarkdown,
          summary: 'Created cookbook',
        })
        appState.pushToast(`Created cookbook "${res.cookbook.title}"`, 'success')
        onsaved(res.cookbook)
        onclose()
      }
    } catch (err) {
      if (isRevisionConflictError(err)) {
        conflictMessage = err.message
      } else {
        errorMsg = err instanceof Error ? err.message : 'Could not save cookbook'
      }
    } finally {
      saving = false
    }
  }
</script>

<Dialog
  bind:open
  {onclose}
  size="lg"
  title={isEditing ? `Edit Cookbook — ${cookbook?.title ?? ''}` : 'Create New Cookbook'}
  description={isEditing
    ? `Revision v${expectedRevision} · Updates are versioned in Wiki History.`
    : 'Organize family staples, meal prep guides, and personal collections with Markdown Wiki notes.'}
>
  <form id="cookbook-editor-form" onsubmit={handleSubmit} class="space-y-4 text-xs">
    {#if conflictMessage}
      <div class="rounded-xl border border-warning/40 bg-warning/10 p-3 space-y-2">
        <div class="flex items-start gap-2 text-warning">
          <AlertTriangle class="h-4 w-4 shrink-0 mt-0.5" />
          <div class="min-w-0">
            <p class="font-semibold">Concurrent edit detected (409)</p>
            <p class="mt-0.5 text-fg">{conflictMessage}</p>
          </div>
        </div>
        <div class="flex justify-end">
          <Button type="button" size="sm" variant="secondary" onclick={reloadLatestCookbook}>
            Reload Latest Version
          </Button>
        </div>
      </div>
    {/if}

    {#if errorMsg}
      <div class="rounded-xl border border-danger/35 bg-danger/10 px-3 py-2 text-danger">
        {errorMsg}
      </div>
    {/if}

    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <label class="sm:col-span-2 space-y-1">
        <span class="font-medium text-fg">Cookbook Title *</span>
        <input
          type="text"
          required
          maxlength="180"
          bind:value={title}
          placeholder="e.g. Weeknight High-Protein Staples"
          class="h-9 w-full rounded-lg border border-input bg-surface-raised px-3 text-sm text-fg focus:border-primary focus:outline-none"
        />
      </label>

      {#if !isEditing}
        <label class="space-y-1">
          <span class="font-medium text-fg">Scope</span>
          <select
            bind:value={scope}
            class="h-9 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-sm text-fg focus:border-primary focus:outline-none"
          >
            <option value="household">Family Cookbook</option>
            <option value="personal">Personal Collection</option>
            {#if appState.isAdmin}
              <option value="global">Global Official</option>
            {/if}
          </select>
        </label>
      {:else}
        <div class="space-y-1">
          <span class="font-medium text-fg block">Scope</span>
          <div class="flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-raised px-3 capitalize text-muted">
            <BookOpen class="h-3.5 w-3.5 text-primary" />
            {scope === 'global' ? 'Global Official' : scope === 'personal' ? 'Personal' : 'Family'}
          </div>
        </div>
      {/if}
    </div>

    <label class="block space-y-1">
      <span class="font-medium text-fg">Short Description</span>
      <input
        type="text"
        maxlength="400"
        bind:value={description}
        placeholder="What kinds of meals live in this cookbook?"
        class="h-9 w-full rounded-lg border border-input bg-surface-raised px-3 text-xs text-fg focus:border-primary focus:outline-none"
      />
    </label>

    <!-- Cover Style: Botanical Gradient Presets or Cover URL -->
    <div class="space-y-2 rounded-xl border border-border bg-surface-raised/60 p-3">
      <div class="flex items-center justify-between gap-2">
        <span class="font-semibold text-fg flex items-center gap-1.5">
          <ImageIcon class="h-3.5 w-3.5 text-primary" /> Cover Appearance
        </span>
        <div class="inline-flex rounded-lg border border-border bg-surface p-0.5 text-[11px]">
          <button
            type="button"
            onclick={() => (coverMode = 'preset')}
            class={`rounded-md px-2.5 py-1 cursor-pointer transition ${
              coverMode === 'preset' ? 'bg-primary text-primary-fg font-semibold' : 'text-muted hover:text-fg'
            }`}
          >
            Botanical Gradients
          </button>
          <button
            type="button"
            onclick={() => (coverMode = 'url')}
            class={`rounded-md px-2.5 py-1 cursor-pointer transition ${
              coverMode === 'url' ? 'bg-primary text-primary-fg font-semibold' : 'text-muted hover:text-fg'
            }`}
          >
            Image URL
          </button>
        </div>
      </div>

      {#if coverMode === 'preset'}
        <div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {#each COOKBOOK_COVER_THEMES as preset (preset.id)}
            {@const selected = coverTheme === preset.id}
            <button
              type="button"
              onclick={() => (coverTheme = preset.id)}
              class={`relative flex h-12 cursor-pointer items-center justify-between overflow-hidden rounded-xl bg-gradient-to-br px-3 text-left transition ${preset.gradient} ${
                selected ? 'ring-2 ring-primary ring-offset-2 ring-offset-surface' : 'opacity-85 hover:opacity-100'
              }`}
            >
              <span class={`text-[11px] font-semibold drop-shadow-xs ${preset.accentText}`}>
                {preset.label}
              </span>
              {#if selected}
                <span class="inline-flex h-5 w-5 items-center justify-center rounded-full bg-white/25 text-white backdrop-blur-xs">
                  <Check class="h-3 w-3" />
                </span>
              {/if}
            </button>
          {/each}
        </div>
      {:else}
        <input
          type="url"
          bind:value={coverImageUrl}
          placeholder="https://example.com/cookbook-cover.jpg"
          class="h-9 w-full rounded-lg border border-input bg-surface px-3 text-xs text-fg focus:border-primary focus:outline-none"
        />
      {/if}
    </div>

    <!-- Chapters Builder -->
    <div class="space-y-2">
      <span class="font-medium text-fg block">Chapters / Sections</span>
      <div class="flex flex-wrap gap-1.5">
        {#each chapters as ch, idx (`${ch}-${idx}`)}
          <span class="inline-flex items-center gap-1 rounded-full border border-border bg-surface-raised px-2.5 py-1 text-[11px] font-medium text-fg">
            {ch}
            <button
              type="button"
              onclick={() => removeChapter(idx)}
              aria-label={`Remove chapter ${ch}`}
              class="cursor-pointer text-muted hover:text-danger"
            >
              <X class="h-3 w-3" />
            </button>
          </span>
        {/each}
      </div>
      <div class="flex gap-2">
        <input
          type="text"
          bind:value={newChapter}
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              addChapter()
            }
          }}
          placeholder="Add chapter (e.g. Air Fryer Mains, Lunchbox Ideas)..."
          class="h-8 flex-1 rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
        />
        <Button type="button" size="sm" variant="secondary" onclick={addChapter} disabled={!newChapter.trim()}>
          <Plus class="h-3.5 w-3.5" /> Add
        </Button>
      </div>
    </div>

    <!-- Markdown Wiki Intro -->
    <div class="space-y-2">
      <div class="flex items-center justify-between gap-2">
        <span class="font-medium text-fg">Cookbook Wiki Intro (Markdown)</span>
        <Tabs value={wikiTab} onchange={(v) => (wikiTab = v as 'write' | 'preview')}>
          <TabsList>
            <TabsTrigger value="write">
              <PenLine class="h-3 w-3" /> Write
            </TabsTrigger>
            <TabsTrigger value="preview">
              <Eye class="h-3 w-3" /> Preview
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {#if wikiTab === 'write'}
        <textarea
          rows="5"
          bind:value={wikiMarkdown}
          placeholder="# Kitchen Notes&#10;Write prep tips, seasoning staples, or family meal rules..."
          class="w-full rounded-xl border border-input bg-surface-raised p-3 font-mono text-xs text-fg focus:border-primary focus:outline-none"
        ></textarea>
      {:else}
        <div class="min-h-28 rounded-xl border border-border bg-surface-raised p-3">
          {#if wikiMarkdown.trim()}
            <MarkdownView content={wikiMarkdown} />
          {:else}
            <p class="italic text-muted">Nothing written yet.</p>
          {/if}
        </div>
      {/if}
    </div>

    {#if isEditing}
      <label class="block space-y-1">
        <span class="font-medium text-fg">Revision Summary (optional)</span>
        <input
          type="text"
          maxlength="300"
          bind:value={editSummary}
          placeholder="e.g. Added Quick Lunches chapter and prep notes"
          class="h-8 w-full rounded-lg border border-input bg-surface-raised px-2.5 text-xs text-fg focus:border-primary focus:outline-none"
        />
      </label>
    {/if}
  </form>

  {#snippet footer()}
    <Button type="button" size="sm" variant="ghost" onclick={onclose}>Cancel</Button>
    <Button type="submit" form="cookbook-editor-form" size="sm" variant="primary" disabled={saving || !title.trim()}>
      {#if saving}
        <Loader2 class="h-3.5 w-3.5 animate-spin" /> Saving...
      {:else}
        {isEditing ? 'Save Changes' : 'Create Cookbook'}
      {/if}
    </Button>
  {/snippet}
</Dialog>
