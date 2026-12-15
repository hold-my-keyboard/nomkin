<script lang="ts">
  /**
   * Compact "Model & Tools" pill for Kitchen AI.
   * One click opens a popover with per-session provider/model/thinking/speed/tool overrides,
   * so power users can hot-swap models without cluttering the chat header.
   */
  import {
    AGENT_ROSTER,
    EFFORT_LABELS,
    SPEED_LABELS,
    clampEffort,
    isResearchProviderId,
    type AgentEffort,
    type AgentSessionOverrides,
    type AgentSpeed,
  } from '@meal-plan/ai'
  import { Button, Popover, Switch } from '@meal-plan/ui'
  import { AlertTriangle, ChevronDown, ChevronRight, Cpu, RotateCcw, SlidersHorizontal } from '@lucide/svelte'
  import type { AgentConfigDTO, ProviderRecordDTO } from '$lib/client/api'

  interface Props {
    agentId: string
    agentConfig?: AgentConfigDTO | null
    providers?: ProviderRecordDTO[]
    overrides: AgentSessionOverrides
    onchange: (next: AgentSessionOverrides) => void
    align?: 'start' | 'center' | 'end'
  }

  let { agentId, agentConfig = null, providers = [], overrides, onchange, align = 'end' }: Props = $props()

  let open = $state(false)
  let toolsExpanded = $state(false)
  let customModelDraft = $state('')

  const TOOL_LABELS: Record<string, string> = {
    search_catalog: 'Search product catalog',
    research_product: 'Research new products',
    log_food: 'Log food for you',
    search_web: 'Search the web',
    pantry_lookup: 'Check your pantry',
    medical_rag: 'Nutrition science library',
    recipe_search: 'Search recipes',
    import_recipe_url: 'Import recipes from links',
    get_store_deals: 'Look up store deals',
    save_meal_plan: 'Save meal plans',
    discover_local_stores: 'Find local stores',
    report_discovered_store: 'Save discovered stores',
    flag_non_grocery_stores: 'Filter non-grocery places',
    save_store_deal: 'Save deals',
    optimize_haul: 'Plan shopping trips',
    browser_session: 'Browse store websites',
    extract_page: 'Read web pages',
    save_product_card: 'Save Product Cards',
    compare_swaps: 'Compare swaps',
  }

  const rosterDef = $derived(AGENT_ROSTER.find((a) => a.id === agentId) ?? AGENT_ROSTER[0]!)

  // Strict enabled && configured filtering — zero BUILTIN_* pre-seeding
  const chatProviders = $derived.by(() =>
    (providers ?? [])
      .filter((p) => p.lane === 'chat' && !isResearchProviderId(p.id) && p.enabled && Boolean(p.configured))
      .map((p) => {
        const models: Array<{
          id: string
          label: string
          supportedEfforts?: AgentEffort[]
          serviceTiers?: AgentSpeed[]
          contextWindow?: number
          vision?: boolean
          reasoning?: boolean
        }> = (p.models ?? []).map((m) => ({
          id: m.id,
          label: m.label || m.id,
          supportedEfforts: m.supportedEfforts,
          serviceTiers: m.serviceTiers,
          contextWindow: m.contextWindow,
          vision: m.vision,
          reasoning: m.reasoning,
        }))
        const seen = new Set(models.map((m) => m.id))
        for (const mid of p.configJson?.modelIds ?? []) {
          if (!mid || seen.has(mid)) continue
          seen.add(mid)
          models.push({
            id: mid,
            label: mid,
            supportedEfforts: p.configJson?.reasoning ? (['off', 'low', 'medium', 'high'] as AgentEffort[]) : ['off'],
            vision: p.configJson?.visionCapable ?? p.visionCapable,
            reasoning: p.configJson?.reasoning,
          })
        }
        const defaultModel = p.configJson?.defaultModel
        if (defaultModel && !seen.has(defaultModel)) {
          seen.add(defaultModel)
          models.unshift({
            id: defaultModel,
            label: defaultModel,
            vision: p.configJson?.visionCapable ?? p.visionCapable,
            reasoning: p.configJson?.reasoning,
          })
        }
        if (models.length === 0) models.push({ id: 'default', label: 'default' })
        return {
          id: p.id,
          label: p.label,
          isCustom: p.isCustom,
          serviceTiers: p.serviceTiers ?? [],
          models,
        }
      }),
  )

  const defaultProviderId = $derived(agentConfig?.providerId ?? rosterDef.defaultProvider)
  const defaultModelId = $derived(agentConfig?.modelId ?? rosterDef.defaultModel)
  const defaultEffort = $derived<AgentEffort>(agentConfig?.effort ?? rosterDef.defaultEffort)
  const defaultSpeed = $derived<AgentSpeed>(agentConfig?.speed ?? rosterDef.defaultSpeed)

  const requestedProviderId = $derived(overrides.model?.provider ?? defaultProviderId)
  const hasSelectedActiveProvider = $derived(chatProviders.some((p) => p.id === requestedProviderId))
  const currentProvider = $derived(chatProviders.find((p) => p.id === requestedProviderId) ?? chatProviders[0] ?? null)
  const currentProviderId = $derived(currentProvider?.id ?? '')
  const currentModelId = $derived.by(() => {
    if (!currentProvider) return ''
    if (hasSelectedActiveProvider) {
      if (overrides.model?.model) return overrides.model.model
      if (currentProvider.id === defaultProviderId && defaultModelId) return defaultModelId
    }
    return currentProvider.models.find((m) => m.id === defaultModelId)?.id ?? currentProvider.models[0]?.id ?? ''
  })
  const currentEffort = $derived<AgentEffort>(overrides.model?.effort ?? defaultEffort)
  const currentSpeed = $derived<AgentSpeed>(overrides.model?.speed ?? defaultSpeed)

  const currentModelMeta = $derived(currentProvider?.models.find((m) => m.id === currentModelId))
  const supportedEfforts = $derived<readonly AgentEffort[]>(
    currentModelMeta?.supportedEfforts && currentModelMeta.supportedEfforts.length > 0
      ? currentModelMeta.supportedEfforts
      : currentModelMeta?.reasoning === true
        ? ['off', 'low', 'medium', 'high']
        : ['off'],
  )
  const effectiveEffort = $derived(clampEffort(supportedEfforts, currentEffort) ?? supportedEfforts[0] ?? 'off')
  const supportedSpeeds = $derived<readonly AgentSpeed[]>(
    currentModelMeta?.serviceTiers && currentModelMeta.serviceTiers.length > 0
      ? currentModelMeta.serviceTiers
      : currentProvider?.serviceTiers && currentProvider.serviceTiers.length > 0
        ? currentProvider.serviceTiers
        : ['standard'],
  )
  const effectiveSpeed = $derived<AgentSpeed>(
    supportedSpeeds.includes(currentSpeed) ? currentSpeed : (supportedSpeeds[0] ?? 'standard'),
  )
  const showSpeedPicker = $derived(supportedSpeeds.length > 1)
  const thinkingSupported = $derived(supportedEfforts.some((e) => e !== 'off'))

  function fmtCtx(n?: number): string {
    if (!n || n <= 0) return ''
    return n >= 1_000_000 ? `${Number((n / 1_000_000).toFixed(1))}M` : `${Math.round(n / 1000)}k`
  }

  const modelOptions = $derived.by(() => {
    if (!currentProvider) return [] as Array<{ id: string; label: string }>
    const items = currentProvider.models.map((m) => {
      const tags: string[] = []
      const ctx = fmtCtx(m.contextWindow)
      if (ctx) tags.push(ctx)
      if (m.vision) tags.push('Vision')
      return { id: m.id, label: tags.length > 0 ? `${m.label} (${tags.join(' · ')})` : m.label }
    })
    if (hasSelectedActiveProvider && currentModelId && !currentProvider.models.some((m) => m.id === currentModelId)) {
      items.unshift({ id: currentModelId, label: currentModelId })
    }
    return items
  })

  const availableTools = $derived.by(() => {
    const set = new Set<string>(rosterDef.defaultTools)
    if (agentConfig?.enabledTools) for (const k of Object.keys(agentConfig.enabledTools)) set.add(k)
    return [...set]
  })

  const resolvedTools = $derived.by(() => {
    const result: Record<string, boolean> = {}
    for (const tool of availableTools) {
      const base = agentConfig?.enabledTools?.[tool] ?? true
      result[tool] = overrides.tools?.[tool] ?? base
    }
    return result
  })

  const activeToolCount = $derived(Object.values(resolvedTools).filter(Boolean).length)
  const hasAnyOverride = $derived(Boolean(overrides.model || (overrides.tools && Object.keys(overrides.tools).length > 0)))
  const noProviders = $derived(chatProviders.length === 0)

  const pillLabel = $derived(
    noProviders ? 'Set up AI' : `${currentModelId || 'default'} · ${activeToolCount} tool${activeToolCount === 1 ? '' : 's'}`,
  )

  function updateModelPatch(patch: Partial<{ provider: string; model: string; effort: AgentEffort; speed: AgentSpeed }>) {
    const nextProvider = patch.provider ?? currentProviderId
    if (!nextProvider) return
    const providerObj = chatProviders.find((p) => p.id === nextProvider)
    let nextModel = patch.model ?? currentModelId
    if (patch.provider && !patch.model && providerObj && !providerObj.models.some((m) => m.id === nextModel)) {
      nextModel = providerObj.models[0]?.id ?? nextModel
    }
    const nextModelMeta = providerObj?.models.find((m) => m.id === nextModel)
    const nextEfforts: readonly AgentEffort[] =
      nextModelMeta?.supportedEfforts && nextModelMeta.supportedEfforts.length > 0
        ? nextModelMeta.supportedEfforts
        : nextModelMeta?.reasoning === true
          ? ['off', 'low', 'medium', 'high']
          : ['off']
    const nextEffort =
      clampEffort(nextEfforts, patch.effort ?? effectiveEffort) ?? nextEfforts[0] ?? 'off'
    const nextSpeeds: readonly AgentSpeed[] =
      nextModelMeta?.serviceTiers && nextModelMeta.serviceTiers.length > 0
        ? nextModelMeta.serviceTiers
        : providerObj?.serviceTiers && providerObj.serviceTiers.length > 0
          ? providerObj.serviceTiers
          : ['standard']
    const wantedSpeed = patch.speed ?? effectiveSpeed
    const nextSpeed: AgentSpeed = nextSpeeds.includes(wantedSpeed) ? wantedSpeed : (nextSpeeds[0] ?? 'standard')
    onchange({
      ...overrides,
      model: {
        provider: nextProvider,
        model: nextModel,
        effort: nextEffort,
        speed: nextSpeed,
      },
    })
  }

  function toggleTool(toolName: string, nextVal: boolean) {
    onchange({ ...overrides, tools: { ...(overrides.tools ?? {}), [toolName]: nextVal } })
  }

  function applyCustomModel() {
    const trimmed = customModelDraft.trim()
    if (!trimmed) return
    updateModelPatch({ model: trimmed })
    customModelDraft = ''
  }

  const selectClass =
    'h-8 w-full min-w-0 cursor-pointer rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40'
</script>

<Popover bind:open {align} class="w-[min(92vw,20rem)] p-0">
  {#snippet triggerChild({ props })}
    <button
      {...props}
      type="button"
      title="Model & tools for this chat"
      class={`inline-flex h-8 max-w-[15rem] items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
        noProviders
          ? 'border-warning/40 bg-warning/10 text-warning'
          : hasAnyOverride
            ? 'border-primary/40 bg-sidebar-accent text-sidebar-accent-fg'
            : 'border-border bg-surface-raised text-muted hover:bg-hover hover:text-fg'
      }`}
    >
      {#if noProviders}
        <AlertTriangle class="h-3.5 w-3.5 shrink-0" />
      {:else}
        <Cpu class="h-3.5 w-3.5 shrink-0 text-primary" />
      {/if}
      <span class="truncate font-mono text-[11px]">{pillLabel}</span>
      {#if hasAnyOverride}<span class="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-label="Custom settings"></span>{/if}
      <ChevronDown class="h-3 w-3 shrink-0 opacity-70" />
    </button>
  {/snippet}

  <div class="flex items-center justify-between border-b border-border px-3 py-2.5">
    <span class="flex items-center gap-1.5 text-xs font-semibold text-fg">
      <SlidersHorizontal class="h-3.5 w-3.5 text-primary" /> Model &amp; Tools
    </span>
    {#if hasAnyOverride}
      <Button size="sm" variant="ghost" class="h-6 px-1.5 text-[11px]" onclick={() => onchange({})} title="Reset to defaults">
        <RotateCcw class="h-3 w-3" /> Reset
      </Button>
    {:else}
      <span class="text-[10px] text-muted">This chat only</span>
    {/if}
  </div>

  <div class="max-h-[min(70dvh,30rem)] space-y-3 overflow-y-auto p-3">
    {#if noProviders}
      <div class="space-y-2 text-xs text-muted">
        <p>No AI provider is connected for your family yet.</p>
        <a
          href="/settings/providers"
          class="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-xs font-semibold text-primary-fg hover:brightness-110"
        >
          Connect Family AI
        </a>
      </div>
    {:else}
      <div class="grid grid-cols-2 gap-2">
        <label class="col-span-2 space-y-1">
          <span class="block text-[10px] font-semibold uppercase tracking-wide text-muted">Provider</span>
          <select
            class={selectClass}
            value={currentProviderId}
            onchange={(e) => updateModelPatch({ provider: e.currentTarget.value })}
          >
            {#each chatProviders as p (p.id)}
              <option value={p.id}>{p.isCustom ? `${p.label} (Custom)` : p.label}</option>
            {/each}
          </select>
        </label>

        <label class="col-span-2 space-y-1">
          <span class="block text-[10px] font-semibold uppercase tracking-wide text-muted">Model</span>
          <select class={selectClass} value={currentModelId} onchange={(e) => updateModelPatch({ model: e.currentTarget.value })}>
            {#each modelOptions as m (m.id)}
              <option value={m.id}>{m.label}</option>
            {/each}
          </select>
        </label>

        <label class={showSpeedPicker ? 'space-y-1' : 'col-span-2 space-y-1'}>
          <span class="block text-[10px] font-semibold uppercase tracking-wide text-muted">
            Thinking{thinkingSupported ? '' : ' (N/A)'}
          </span>
          <select
            class={`${selectClass} disabled:cursor-not-allowed disabled:opacity-60`}
            value={effectiveEffort}
            disabled={supportedEfforts.length <= 1}
            onchange={(e) => updateModelPatch({ effort: e.currentTarget.value as AgentEffort })}
          >
            {#each supportedEfforts as lvl (lvl)}
              <option value={lvl}>{EFFORT_LABELS[lvl]}</option>
            {/each}
          </select>
        </label>

        {#if showSpeedPicker}
          <label class="space-y-1">
            <span class="block text-[10px] font-semibold uppercase tracking-wide text-muted">Speed</span>
            <select
              class={selectClass}
              value={effectiveSpeed}
              onchange={(e) => updateModelPatch({ speed: e.currentTarget.value as AgentSpeed })}
            >
              {#each supportedSpeeds as spd (spd)}
                <option value={spd}>{SPEED_LABELS[spd]}</option>
              {/each}
            </select>
          </label>
        {/if}
      </div>

      {#if !hasSelectedActiveProvider}
        <p class="rounded-lg border border-warning/35 bg-warning/10 px-2 py-1.5 text-[11px] text-warning">
          Default provider “{requestedProviderId}” isn’t connected — using {currentProvider?.label}.
        </p>
      {/if}

      <div class="rounded-xl border border-border">
        <button
          type="button"
          class="flex w-full items-center justify-between px-2.5 py-2 text-xs font-medium text-fg cursor-pointer"
          onclick={() => (toolsExpanded = !toolsExpanded)}
        >
          <span class="flex items-center gap-1.5">
            {#if toolsExpanded}<ChevronDown class="h-3 w-3" />{:else}<ChevronRight class="h-3 w-3" />{/if}
            Tools
          </span>
          <span class="text-[11px] text-muted tabular-nums">{activeToolCount}/{availableTools.length} on</span>
        </button>
        {#if toolsExpanded}
          <div class="space-y-1 border-t border-border p-2">
            {#each availableTools as tool (tool)}
              <div class="flex items-center justify-between gap-2 rounded-lg px-1.5 py-1 hover:bg-hover">
                <span class="min-w-0 truncate text-[11px] text-fg" title={tool}>{TOOL_LABELS[tool] ?? tool}</span>
                <Switch
                  ariaLabel={`Toggle ${TOOL_LABELS[tool] ?? tool}`}
                  checked={Boolean(resolvedTools[tool])}
                  onchange={(next) => toggleTool(tool, next)}
                />
              </div>
            {/each}
          </div>
        {/if}
      </div>

      <div class="space-y-1">
        <span class="block text-[10px] font-semibold uppercase tracking-wide text-muted">Exact model ID</span>
        <div class="flex gap-1.5">
          <input
            type="text"
            bind:value={customModelDraft}
            placeholder="e.g. grok-4-fast"
            onkeydown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                applyCustomModel()
              }
            }}
            class="h-8 min-w-0 flex-1 rounded-lg border border-input bg-surface-raised px-2 text-xs text-fg focus:border-primary focus:outline-none"
          />
          <Button size="sm" variant="secondary" disabled={!currentProviderId || !customModelDraft.trim()} onclick={applyCustomModel}>
            Set
          </Button>
        </div>
      </div>
    {/if}
  </div>
</Popover>
