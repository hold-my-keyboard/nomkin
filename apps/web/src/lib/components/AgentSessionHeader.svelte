<script module lang="ts">
  import {
    AGENT_ROSTER,
    clampEffort,
    isResearchProviderId,
    type AgentEffort,
    type AgentSessionOverrides,
    type AgentSpeed,
  } from '@meal-plan/ai'
  import type { AgentConfigDTO, ProviderRecordDTO } from '$lib/client/api'

  export interface ResolvedChatModelMeta {
    id: string
    label: string
    supportedEfforts?: AgentEffort[]
    serviceTiers?: AgentSpeed[]
    contextWindow?: number
    vision: boolean
    reasoning?: boolean
  }

  export interface ResolvedChatProvider {
    id: string
    label: string
    isCustom: boolean
    visionCapable: boolean
    defaultModel?: string
    serviceTiers: AgentSpeed[]
    models: ResolvedChatModelMeta[]
  }

  export interface VisionFallbackTarget {
    providerId: string
    providerLabel: string
    modelId: string
    modelLabel: string
    effort: AgentEffort
    speed: AgentSpeed
  }

  export interface ResolvedSessionModelState {
    chatProviders: ResolvedChatProvider[]
    currentProvider: ResolvedChatProvider | null
    currentProviderId: string
    currentModelId: string
    currentModelLabel: string
    currentModelMeta: ResolvedChatModelMeta | null
    requestedProviderId: string
    hasSelectedActiveProvider: boolean
    supportedEfforts: readonly AgentEffort[]
    effectiveEffort: AgentEffort
    supportedSpeeds: readonly AgentSpeed[]
    effectiveSpeed: AgentSpeed
    canAttachImages: boolean
    bestVisionFallback: VisionFallbackTarget | null
  }

  function resolveEffortsForModel(modelMeta: ResolvedChatModelMeta | null | undefined): readonly AgentEffort[] {
    if (modelMeta?.supportedEfforts && modelMeta.supportedEfforts.length > 0) {
      return modelMeta.supportedEfforts
    }
    return modelMeta?.reasoning === true ? ['off', 'low', 'medium', 'high'] : ['off']
  }

  function resolveSpeedsForModel(
    provider: ResolvedChatProvider | null | undefined,
    modelMeta: ResolvedChatModelMeta | null | undefined,
  ): readonly AgentSpeed[] {
    if (modelMeta?.serviceTiers && modelMeta.serviceTiers.length > 0) {
      return modelMeta.serviceTiers
    }
    if (provider?.serviceTiers && provider.serviceTiers.length > 0) {
      return provider.serviceTiers
    }
    return ['standard']
  }

  const FLAGSHIP_VISION_RE = /grok-4|gemini-2\.5|gemini-3|gpt-4o|gpt-5|claude-(sonnet|opus|3\.5|3\.7|4)/i

  export function resolveSessionModelState(params: {
    agentId: string
    agentConfig?: AgentConfigDTO | null
    providers?: ProviderRecordDTO[]
    overrides: AgentSessionOverrides
  }): ResolvedSessionModelState {
    const rosterDef = AGENT_ROSTER.find((a) => a.id === params.agentId) ?? AGENT_ROSTER[0]!

    // Strict enabled && configured filtering — zero BUILTIN_* pre-seeding
    const chatProviders: ResolvedChatProvider[] = (params.providers ?? [])
      .filter((p) => p.lane === 'chat' && !isResearchProviderId(p.id) && p.enabled && Boolean(p.configured))
      .map((p) => {
        const providerVision = Boolean(p.configJson?.visionCapable ?? p.visionCapable)
        const models: ResolvedChatModelMeta[] = (p.models ?? []).map((m) => ({
          id: m.id,
          label: m.label || m.id,
          supportedEfforts: m.supportedEfforts,
          serviceTiers: m.serviceTiers,
          contextWindow: m.contextWindow,
          vision: typeof m.vision === 'boolean' ? m.vision : providerVision,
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
            vision: providerVision,
            reasoning: p.configJson?.reasoning,
          })
        }
        const defaultModel = p.configJson?.defaultModel
        if (defaultModel && !seen.has(defaultModel)) {
          seen.add(defaultModel)
          models.unshift({
            id: defaultModel,
            label: defaultModel,
            vision: providerVision,
            reasoning: p.configJson?.reasoning,
          })
        }
        if (models.length === 0) {
          models.push({ id: 'default', label: 'default', vision: providerVision })
        }
        return {
          id: p.id,
          label: p.label,
          isCustom: p.isCustom,
          visionCapable: providerVision,
          defaultModel: p.configJson?.defaultModel,
          serviceTiers: p.serviceTiers ?? [],
          models,
        }
      })

    const defaultProviderId = params.agentConfig?.providerId ?? rosterDef.defaultProvider
    const defaultModelId = params.agentConfig?.modelId ?? rosterDef.defaultModel
    const defaultEffort: AgentEffort = params.agentConfig?.effort ?? rosterDef.defaultEffort
    const defaultSpeed: AgentSpeed = params.agentConfig?.speed ?? rosterDef.defaultSpeed

    const requestedProviderId = params.overrides.model?.provider ?? defaultProviderId
    const hasSelectedActiveProvider = chatProviders.some((p) => p.id === requestedProviderId)
    const currentProvider = chatProviders.find((p) => p.id === requestedProviderId) ?? chatProviders[0] ?? null
    const currentProviderId = currentProvider?.id ?? ''

    let currentModelId = ''
    if (currentProvider) {
      if (hasSelectedActiveProvider) {
        if (params.overrides.model?.model) {
          currentModelId = params.overrides.model.model
        } else if (currentProvider.id === defaultProviderId && defaultModelId) {
          currentModelId = defaultModelId
        }
      }
      if (!currentModelId) {
        currentModelId =
          currentProvider.models.find((m) => m.id === defaultModelId)?.id ??
          currentProvider.models[0]?.id ??
          ''
      }
    }

    const currentModelMeta = currentProvider?.models.find((m) => m.id === currentModelId) ?? null
    const currentModelLabel = currentModelMeta?.label || currentModelId || 'default'

    const currentEffort: AgentEffort = params.overrides.model?.effort ?? defaultEffort
    const currentSpeed: AgentSpeed = params.overrides.model?.speed ?? defaultSpeed

    const supportedEfforts = resolveEffortsForModel(currentModelMeta)
    const effectiveEffort = clampEffort(supportedEfforts, currentEffort) ?? supportedEfforts[0] ?? 'off'
    const supportedSpeeds = resolveSpeedsForModel(currentProvider, currentModelMeta)
    const effectiveSpeed: AgentSpeed = supportedSpeeds.includes(currentSpeed)
      ? currentSpeed
      : (supportedSpeeds[0] ?? 'standard')

    const canAttachImages = Boolean(
      currentProvider &&
        currentModelId &&
        (currentModelMeta ? currentModelMeta.vision : currentProvider.visionCapable),
    )

    // Pick best enabled, configured vision-capable model across household providers
    let bestVisionFallback: VisionFallbackTarget | null = null
    let bestScore = -1
    for (const p of chatProviders) {
      for (const m of p.models) {
        if (!m.vision) continue
        let score = 0
        if (p.id === currentProviderId) score += 100
        if (FLAGSHIP_VISION_RE.test(m.id)) score += 25
        if (m.id === defaultModelId || m.id === p.defaultModel) score += 10
        if (score > bestScore) {
          bestScore = score
          const mEfforts = resolveEffortsForModel(m)
          const mSpeeds = resolveSpeedsForModel(p, m)
          bestVisionFallback = {
            providerId: p.id,
            providerLabel: p.label,
            modelId: m.id,
            modelLabel: m.label || m.id,
            effort: clampEffort(mEfforts, effectiveEffort) ?? mEfforts[0] ?? 'off',
            speed: mSpeeds.includes(effectiveSpeed) ? effectiveSpeed : (mSpeeds[0] ?? 'standard'),
          }
        }
      }
    }

    return {
      chatProviders,
      currentProvider,
      currentProviderId,
      currentModelId,
      currentModelLabel,
      currentModelMeta,
      requestedProviderId,
      hasSelectedActiveProvider,
      supportedEfforts,
      effectiveEffort,
      supportedSpeeds,
      effectiveSpeed,
      canAttachImages,
      bestVisionFallback,
    }
  }

  export function buildSessionModelOverrides(
    state: ResolvedSessionModelState,
    overrides: AgentSessionOverrides,
    patch: Partial<{ provider: string; model: string; effort: AgentEffort; speed: AgentSpeed }>,
  ): AgentSessionOverrides {
    const nextProvider = patch.provider ?? state.currentProviderId
    if (!nextProvider) return overrides
    const providerObj = state.chatProviders.find((p) => p.id === nextProvider)
    let nextModel = patch.model ?? state.currentModelId
    if (patch.provider && !patch.model && providerObj && !providerObj.models.some((m) => m.id === nextModel)) {
      nextModel = providerObj.models[0]?.id ?? nextModel
    }
    const nextModelMeta = providerObj?.models.find((m) => m.id === nextModel) ?? null
    const nextEfforts = resolveEffortsForModel(nextModelMeta)
    const nextEffort = clampEffort(nextEfforts, patch.effort ?? state.effectiveEffort) ?? nextEfforts[0] ?? 'off'
    const nextSpeeds = resolveSpeedsForModel(providerObj, nextModelMeta)
    const wantedSpeed = patch.speed ?? state.effectiveSpeed
    const nextSpeed: AgentSpeed = nextSpeeds.includes(wantedSpeed) ? wantedSpeed : (nextSpeeds[0] ?? 'standard')
    return {
      ...overrides,
      model: {
        provider: nextProvider,
        model: nextModel,
        effort: nextEffort,
        speed: nextSpeed,
      },
    }
  }
</script>

<script lang="ts">
  /**
   * Compact "Model & Tools" pill for chat assistants.
   * One click opens a popover with per-session provider/model/thinking/speed/tool overrides,
   * vision capability awareness, and a 1-click vision model switch helper.
   */
  import {
    EFFORT_LABELS,
    SPEED_LABELS,
  } from '@meal-plan/ai'
  import { Button, Popover, Switch } from '@meal-plan/ui'
  import { AlertTriangle, ChevronDown, ChevronRight, Cpu, Eye, EyeOff, RotateCcw, SlidersHorizontal } from '@lucide/svelte'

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
    get_day_food_logs: 'Check daily food log & totals',
    log_meal_capture: 'Log full meals',
    log_food: 'Log food items',
    update_food_log: 'Update food log entries',
    delete_food_log: 'Delete food log entries',
    get_household_overview: 'Check family profiles & targets',
    update_member_targets: 'Update daily nutrition targets',
    get_meal_plan: 'Check weekly meal plan',
    get_meal_plan_needs: 'Check needed meal plan items',
    save_meal_plan: 'Save meal plans',
    get_shopping_lists: 'Check grocery lists',
    add_to_shopping_list: 'Add items to grocery list',
    search_catalog: 'Search product catalog',
    research_product: 'Research new products',
    save_product_card: 'Save product cards',
    compare_swaps: 'Compare lower-calorie swaps',
    archive_product_card: 'Archive product cards',
    search_web: 'Search the web',
    extract_page: 'Read web pages',
    medical_rag: 'Nutrition science library',
    recipe_search: 'Search recipes',
    get_recipe_wiki: 'Read recipe notes',
    list_cookbooks: 'List cookbooks',
    search_dish_families: 'Browse dish families',
    hunt_recipes: 'Hunt recipes online',
    import_recipe_url: 'Import recipes from links',
    match_recipe_to_stores: 'Match recipes to local stores',
    propose_recipe_promotion: 'Share to global cookbook',
    get_store_deals: 'Look up store deals',
    discover_local_stores: 'Find local stores',
    report_discovered_store: 'Save discovered stores',
    flag_non_grocery_stores: 'Filter non-grocery places',
    save_store_deal: 'Save deals',
    optimize_haul: 'Plan shopping trips',
    browser_session: 'Browse store websites',
    send_family_message: 'Send family messages',
    get_family_messages: 'Read family inbox',
    mark_family_message_read: 'Mark family messages read',
  }

  const rosterDef = $derived(AGENT_ROSTER.find((a) => a.id === agentId) ?? AGENT_ROSTER[0]!)
  const resolved = $derived(resolveSessionModelState({ agentId, agentConfig, providers, overrides }))

  const chatProviders = $derived(resolved.chatProviders)
  const currentProvider = $derived(resolved.currentProvider)
  const currentProviderId = $derived(resolved.currentProviderId)
  const currentModelId = $derived(resolved.currentModelId)
  const requestedProviderId = $derived(resolved.requestedProviderId)
  const hasSelectedActiveProvider = $derived(resolved.hasSelectedActiveProvider)
  const supportedEfforts = $derived(resolved.supportedEfforts)
  const effectiveEffort = $derived(resolved.effectiveEffort)
  const supportedSpeeds = $derived(resolved.supportedSpeeds)
  const effectiveSpeed = $derived(resolved.effectiveSpeed)
  const canAttachImages = $derived(resolved.canAttachImages)
  const bestVisionFallback = $derived(resolved.bestVisionFallback)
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

  const pillLabel = $derived(noProviders ? 'Set up AI' : currentModelId || 'default')

  function updateModelPatch(patch: Partial<{ provider: string; model: string; effort: AgentEffort; speed: AgentSpeed }>) {
    onchange(buildSessionModelOverrides(resolved, overrides, patch))
  }

  function switchToBestVisionModel() {
    if (!bestVisionFallback) return
    updateModelPatch({
      provider: bestVisionFallback.providerId,
      model: bestVisionFallback.modelId,
      effort: bestVisionFallback.effort,
      speed: bestVisionFallback.speed,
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
      title={noProviders
        ? 'Connect an AI provider'
        : `${currentModelId || 'default'} · ${canAttachImages ? 'Vision enabled' : 'Text only'} · ${activeToolCount} tools`}
      class={`inline-flex h-8 max-w-[16.5rem] items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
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
      {#if !noProviders && canAttachImages}
        <span class="hidden sm:inline-flex items-center gap-1 shrink-0 text-[10px] font-medium text-primary/90">
          <span class="opacity-50">·</span>
          <Eye class="h-3 w-3" aria-hidden="true" />
          <span>Vision</span>
        </span>
        <Eye class="h-3 w-3 shrink-0 text-primary/80 sm:hidden" aria-label="Vision supported" />
      {/if}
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
          <span class="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wide text-muted">
            <span>Model</span>
            {#if canAttachImages}
              <span class="inline-flex items-center gap-1 font-medium normal-case text-primary">
                <Eye class="h-3 w-3" /> Vision
              </span>
            {:else}
              <span class="inline-flex items-center gap-1 font-medium normal-case text-muted">
                <EyeOff class="h-3 w-3" /> Text only
              </span>
            {/if}
          </span>
          <select class={selectClass} value={currentModelId} onchange={(e) => updateModelPatch({ model: e.currentTarget.value })}>
            {#each modelOptions as m (m.id)}
              <option value={m.id}>{m.label}</option>
            {/each}
          </select>
        </label>

        {#if !canAttachImages && bestVisionFallback}
          <div class="col-span-2 flex items-center justify-between gap-2 rounded-lg bg-surface-raised px-2.5 py-1.5 text-[11px] text-muted">
            <span class="truncate">Need photo vision?</span>
            <button
              type="button"
              onclick={switchToBestVisionModel}
              class="shrink-0 font-semibold text-primary hover:underline cursor-pointer"
            >
              Switch to {bestVisionFallback.modelLabel}
            </button>
          </div>
        {/if}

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

      {#if requestedProviderId.trim() && !hasSelectedActiveProvider}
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
