<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import type * as Monaco from 'monaco-editor'

  interface Props {
    original: string
    modified: string
    language?: string
    height?: string
    dark?: boolean
  }

  let { original, modified, language = 'markdown', height = '420px', dark = true }: Props = $props()

  let container: HTMLDivElement | undefined
  let diffEditor: Monaco.editor.IStandaloneDiffEditor | undefined
  let monacoMod: typeof Monaco | undefined
  let origModel: Monaco.editor.ITextModel | undefined
  let modModel: Monaco.editor.ITextModel | undefined
  let disposed = false

  onMount(async () => {
    if (!container) return
    const { ensureMonacoEnvironment } = await import('../monaco')
    ensureMonacoEnvironment()
    const monaco = await import('monaco-editor')
    if (disposed || !container) return
    monacoMod = monaco
    diffEditor = monaco.editor.createDiffEditor(container, {
      theme: dark ? 'vs-dark' : 'vs',
      readOnly: true,
      renderSideBySide: true,
      minimap: { enabled: false },
      wordWrap: 'on',
      fontSize: 13,
      automaticLayout: true,
    })
    origModel = monaco.editor.createModel(original, language)
    modModel = monaco.editor.createModel(modified, language)
    diffEditor.setModel({ original: origModel, modified: modModel })
  })

  $effect(() => {
    if (origModel && origModel.getValue() !== original) origModel.setValue(original)
    if (modModel && modModel.getValue() !== modified) modModel.setValue(modified)
  })

  $effect(() => {
    if (monacoMod) monacoMod.editor.setTheme(dark ? 'vs-dark' : 'vs')
  })

  onDestroy(() => {
    disposed = true
    diffEditor?.dispose()
    origModel?.dispose()
    modModel?.dispose()
  })
</script>

<div
  bind:this={container}
  class="w-full overflow-hidden rounded-xl border border-border bg-surface-raised"
  style={`height:${height}`}
></div>
