<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import type * as Monaco from 'monaco-editor'

  interface Props {
    value: string
    language?: string
    readOnly?: boolean
    height?: string
    dark?: boolean
    onchange?: (value: string) => void
  }

  let { value = $bindable(''), language = 'markdown', readOnly = false, height = '420px', dark = true, onchange }: Props = $props()

  let container: HTMLDivElement | undefined
  let editor: Monaco.editor.IStandaloneCodeEditor | undefined
  let monacoMod: typeof Monaco | undefined
  let updatingFromProp = false
  let disposed = false

  onMount(async () => {
    if (!container) return
    const { ensureMonacoEnvironment } = await import('../monaco')
    ensureMonacoEnvironment()
    const monaco = await import('monaco-editor')
    if (disposed || !container) return
    monacoMod = monaco
    editor = monaco.editor.create(container, {
      value,
      language,
      readOnly,
      theme: dark ? 'vs-dark' : 'vs',
      minimap: { enabled: false },
      wordWrap: 'on',
      fontSize: 13,
      lineNumbers: 'on',
      scrollBeyondLastLine: false,
      automaticLayout: true,
      padding: { top: 12, bottom: 12 },
    })

    editor.onDidChangeModelContent(() => {
      if (updatingFromProp || !editor) return
      const next = editor.getValue()
      value = next
      onchange?.(next)
    })
  })

  $effect(() => {
    if (editor && value !== editor.getValue()) {
      updatingFromProp = true
      editor.setValue(value)
      updatingFromProp = false
    }
  })

  $effect(() => {
    if (monacoMod) {
      monacoMod.editor.setTheme(dark ? 'vs-dark' : 'vs')
    }
  })

  onDestroy(() => {
    disposed = true
    editor?.dispose()
  })
</script>

<div
  bind:this={container}
  class="w-full overflow-hidden rounded-xl border border-border bg-surface-raised"
  style={`height:${height}`}
></div>
