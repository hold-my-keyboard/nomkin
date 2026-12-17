<script lang="ts">
  import type { AgentEffort, AgentTraceEntry } from '@meal-plan/ai'
  import { Badge } from '@meal-plan/ui'
  import {
    AlertCircle,
    Brain,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Clock,
    Cpu,
    Scale,
    Wrench,
  } from '@lucide/svelte'

  interface Props {
    reasoning?: string | null
    trace?: AgentTraceEntry[] | null
    provider?: string | null
    model?: string | null
    effort?: AgentEffort | null
    contextTokens?: number
    contextWindow?: number
    defaultOpen?: boolean
  }

  let {
    reasoning = null,
    trace = [],
    provider = null,
    model = null,
    effort = null,
    contextTokens = 0,
    contextWindow = 256000,
    defaultOpen = false,
  }: Props = $props()

  let expanded = $state(false)
  let showReasoning = $state(true)
  let expandedToolIds = $state<Record<string, boolean>>({})

  $effect(() => {
    if (defaultOpen) expanded = true
  })

  const entries = $derived(trace ?? [])
  const toolCalls = $derived(entries.filter((e) => e.kind === 'tool'))
  const decisionCalls = $derived(entries.filter((e) => e.kind === 'decision'))

  const safeContextTokens = $derived(Number.isFinite(Number(contextTokens)) ? Number(contextTokens) : 0)
  const safeContextWindow = $derived(
    Number.isFinite(Number(contextWindow)) && Number(contextWindow) > 0 ? Number(contextWindow) : 256000,
  )

  const ctxPct = $derived(
    safeContextWindow > 0 ? Math.min(100, Math.round((safeContextTokens / safeContextWindow) * 1000) / 10) : 0,
  )

  const ctxBarTone = $derived(
    ctxPct >= 88 ? 'bg-danger' : ctxPct >= 65 ? 'bg-warning' : 'bg-primary',
  )

  function durationLabel(start: number, end: number | null): string {
    if (!end || end < start) return 'running...'
    const ms = end - start
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`
  }

  function toggleTool(id: string) {
    expandedToolIds = { ...expandedToolIds, [id]: !expandedToolIds[id] }
  }
</script>

{#if reasoning || entries.length > 0 || safeContextTokens > 0 || provider}
  <div class="rounded-xl border border-border bg-surface-raised/70 text-xs">
    <button
      type="button"
      onclick={() => (expanded = !expanded)}
      class="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left hover:bg-hover/60 rounded-xl transition cursor-pointer"
    >
      <div class="flex flex-wrap items-center gap-1.5">
        {#if expanded}
          <ChevronDown class="h-3.5 w-3.5 text-muted" />
        {:else}
          <ChevronRight class="h-3.5 w-3.5 text-muted" />
        {/if}
        <span class="font-semibold text-fg">Turn Trace</span>
        {#if provider && model}
          <Badge tone="neutral">
            <Cpu class="h-3 w-3" /> {provider}/{model}
          </Badge>
        {/if}
        {#if effort && effort !== 'off'}
          <Badge tone="primary">
            <Brain class="h-3 w-3" /> {effort}
          </Badge>
        {/if}
        {#if toolCalls.length > 0}
          <Badge tone="success">
            <Wrench class="h-3 w-3" /> {toolCalls.length} tool{toolCalls.length === 1 ? '' : 's'}
          </Badge>
        {/if}
        {#if decisionCalls.length > 0}
          <Badge tone="warning">
            <Scale class="h-3 w-3" /> {decisionCalls.length} System-1
          </Badge>
        {/if}
      </div>

      {#if safeContextTokens > 0}
        <div class="flex items-center gap-2 shrink-0">
          <span class="text-[11px] text-muted tabular-nums">
            {safeContextTokens.toLocaleString()} / {safeContextWindow.toLocaleString()} ctx ({ctxPct}%)
          </span>
          <div class="h-1.5 w-20 overflow-hidden rounded-full bg-border">
            <div class={`h-full rounded-full transition-all ${ctxBarTone}`} style={`width:${ctxPct}%`}></div>
          </div>
        </div>
      {/if}
    </button>

    {#if expanded}
      <div class="border-t border-border p-3 space-y-3">
        <!-- Context Window Full Bar -->
        {#if safeContextTokens > 0}
          <div class="rounded-lg border border-border bg-surface p-2.5">
            <div class="flex items-center justify-between text-[11px] mb-1">
              <span class="font-medium text-fg">Live Context Window Usage</span>
              <span class="text-muted tabular-nums">
                {safeContextTokens.toLocaleString()} / {safeContextWindow.toLocaleString()} tokens ({ctxPct}%)
              </span>
            </div>
            <div class="h-2 w-full overflow-hidden rounded-full bg-border">
              <div class={`h-full rounded-full transition-all ${ctxBarTone}`} style={`width:${ctxPct}%`}></div>
            </div>
          </div>
        {/if}

        <!-- Reasoning ("Thinking") Block -->
        {#if reasoning}
          <div class="rounded-lg border border-primary/25 bg-sidebar-accent/40">
            <button
              type="button"
              onclick={() => (showReasoning = !showReasoning)}
              class="flex w-full items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-sidebar-accent-fg cursor-pointer"
            >
              <span class="inline-flex items-center gap-1.5">
                <Brain class="h-3.5 w-3.5" /> Reasoning ("Thinking")
              </span>
              {#if showReasoning}
                <ChevronDown class="h-3.5 w-3.5" />
              {:else}
                <ChevronRight class="h-3.5 w-3.5" />
              {/if}
            </button>
            {#if showReasoning}
              <pre class="max-h-56 overflow-y-auto whitespace-pre-wrap border-t border-primary/15 px-3 py-2 font-mono text-[11px] leading-relaxed text-fg/90">{reasoning}</pre>
            {/if}
          </div>
        {/if}

        <!-- Trace Entries -->
        {#if entries.length > 0}
          <div class="space-y-1.5">
            {#each entries as entry, idx (`${entry.id || entry.kind}-${idx}`)}
              {@const toolToggleKey = `${entry.id || entry.kind}-${idx}`}
              {#if entry.kind === 'tool'}
                <div class="rounded-lg border border-border bg-surface">
                  <button
                    type="button"
                    onclick={() => toggleTool(toolToggleKey)}
                    class="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-hover/60 rounded-lg cursor-pointer"
                  >
                    <div class="flex items-center gap-1.5 min-w-0">
                      {#if entry.error}
                        <AlertCircle class="h-3.5 w-3.5 text-danger shrink-0" />
                      {:else}
                        <CheckCircle2 class="h-3.5 w-3.5 text-success shrink-0" />
                      {/if}
                      <Wrench class="h-3 w-3 text-muted shrink-0" />
                      <span class="font-mono font-semibold text-fg truncate">{entry.name}</span>
                    </div>
                    <div class="flex items-center gap-1.5 text-[11px] text-muted shrink-0 tabular-nums">
                      <Clock class="h-3 w-3" />
                      <span>{durationLabel(entry.at, entry.finishedAt)}</span>
                      {#if expandedToolIds[toolToggleKey]}
                        <ChevronDown class="h-3 w-3" />
                      {:else}
                        <ChevronRight class="h-3 w-3" />
                      {/if}
                    </div>
                  </button>
                  {#if expandedToolIds[toolToggleKey]}
                    <div class="border-t border-border p-2.5 space-y-2">
                      <div>
                        <p class="text-[10px] font-semibold uppercase tracking-wide text-muted mb-1">Input</p>
                        <pre class="max-h-36 overflow-auto rounded-md bg-surface-raised border border-border p-2 font-mono text-[11px] text-fg">{entry.input}</pre>
                      </div>
                      {#if entry.output !== null}
                        <div>
                          <p class="text-[10px] font-semibold uppercase tracking-wide text-muted mb-1">Output</p>
                          <pre class="max-h-48 overflow-auto rounded-md bg-surface-raised border border-border p-2 font-mono text-[11px] text-fg">{entry.output}</pre>
                        </div>
                      {/if}
                    </div>
                  {/if}
                </div>
              {:else if entry.kind === 'decision'}
                <div class="rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-2">
                  <div class="flex items-center justify-between gap-2">
                    <span class="inline-flex items-center gap-1.5 font-semibold text-fg">
                      <Scale class="h-3.5 w-3.5 text-warning" />
                      System-1 Decision ({entry.provider}/{entry.model})
                    </span>
                    <span class="text-[11px] text-muted tabular-nums">
                      {entry.questions} q · {durationLabel(entry.at, entry.finishedAt)}
                    </span>
                  </div>
                  <p class="mt-1 text-[11px] text-fg/90">{entry.summary}</p>
                </div>
              {:else if entry.kind === 'model'}
                <div class="rounded-lg border border-border bg-surface px-2.5 py-1.5 flex items-center justify-between gap-2">
                  <span class="inline-flex items-center gap-1.5 text-muted">
                    <Cpu class="h-3 w-3 text-primary" />
                    <span class="font-medium text-fg">{entry.provider}/{entry.model}</span>
                    {#if entry.effort}
                      <span class="text-[10px]">({entry.effort})</span>
                    {/if}
                  </span>
                  <span class="truncate max-w-64 text-[11px] text-muted">{(entry.text ?? '').slice(0, 80)}</span>
                </div>
              {/if}
            {/each}
          </div>
        {/if}
      </div>
    {/if}
  </div>
{/if}
