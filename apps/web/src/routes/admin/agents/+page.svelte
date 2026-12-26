<script lang="ts">
  import { getContext, onMount } from 'svelte'
  import {
    AGENT_ROSTER,
    EFFORT_HINTS,
    EFFORT_LABELS,
    SPEED_LABELS,
    clampEffort,
    isResearchProviderId,
    type AgentEffort,
    type AgentSpeed,
    type ProviderModelInfo,
  } from '@meal-plan/ai'
  import {
    Badge,
    Button,
    Card,
    CodeDiff,
    CodeEditor,
    Select,
    Switch,
    Tabs,
    type SelectOption,
    type TabItem,
    type ThemePreference,
    type ThemePreset,
  } from '@meal-plan/ui'
  import {
    Activity,
    AlertTriangle,
    Ban,
    Bot,
    CheckCircle2,
    FileCode2,
    ListChecks,
    Loader2,
    RefreshCw,
    RotateCcw,
    Save,
    SlidersHorizontal,
    Wrench,
  } from '@lucide/svelte'
  import type { AgentEffort as TraceEffort, AgentTraceEntry } from '@meal-plan/ai'
  import { JOB_TYPE_LABELS, jobsApi, type AiJobDTO, type AiJobStatus } from '$lib/client/jobs-api'
  import MarkdownView from '$lib/components/MarkdownView.svelte'
  import TurnTracePanel from '$lib/components/TurnTracePanel.svelte'
  import {
    api,
    type AgentConfigDTO,
    type AgentDocDetailDTO,
    type AgentDocSummaryDTO,
    type ProviderRecordDTO,
  } from '$lib/client/api'
  import { appState } from '$lib/client/state.svelte'

  const themeCtx = getContext<{
    preference: ThemePreference
    active: ThemePreset
    setPreference: (next: ThemePreference) => void
  }>('meal-plan:theme')

  const isDark = $derived(themeCtx?.active?.mode === 'dark')

  // Agents Roster State
  let providers = $state<ProviderRecordDTO[]>([])
  let agentDrafts = $state<Record<string, AgentConfigDTO>>({})
  let loadingAgents = $state(true)
  let savingAgentId = $state<string | null>(null)

  // Markdown Agent Docs Explorer State (Monaco)
  let docs = $state<AgentDocSummaryDTO[]>([])
  let selectedDocId = $state<string | null>(null)
  let docDetail = $state<AgentDocDetailDTO | null>(null)
  let editorContent = $state('')
  let editorMode = $state<'edit' | 'diff'>('edit')
  let loadingDoc = $state(false)
  let savingDoc = $state(false)
  let resettingDoc = $state(false)
  let workbenchEl = $state<HTMLElement | null>(null)

  function extractProviderModels(p: ProviderRecordDTO): ProviderModelInfo[] {
    const byId = new Map<string, ProviderModelInfo>()
    for (const m of p.models ?? []) {
      if (m.id && !byId.has(m.id)) byId.set(m.id, m)
    }
    for (const mid of p.configJson?.modelIds ?? []) {
      if (mid && !byId.has(mid)) {
        byId.set(mid, {
          id: mid,
          label: mid,
          vision: p.configJson?.visionCapable ?? p.visionCapable,
          reasoning: p.configJson?.reasoning,
        })
      }
    }
    if (p.configJson?.defaultModel && !byId.has(p.configJson.defaultModel)) {
      byId.set(p.configJson.defaultModel, {
        id: p.configJson.defaultModel,
        label: p.configJson.defaultModel,
        vision: p.configJson?.visionCapable ?? p.visionCapable,
        reasoning: p.configJson?.reasoning,
      })
    }
    return [...byId.values()]
  }

  function formatContextWindow(tokens?: number): string | null {
    if (!tokens || tokens <= 0) return null
    if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(1))}M ctx`
    return `${Math.round(tokens / 1000)}k ctx`
  }

  function formatModelMetaDescription(m: ProviderModelInfo): string | undefined {
    const parts: string[] = []
    const ctx = formatContextWindow(m.contextWindow)
    if (ctx) parts.push(ctx)
    if (m.vision === true) parts.push('Vision')
    else if (m.vision === false) parts.push('Text only')
    if (m.supportedEfforts && m.supportedEfforts.length > 0) {
      const nonOff = m.supportedEfforts.filter((e) => e !== 'off')
      if (nonOff.length > 0) {
        parts.push(`Thinking: ${m.supportedEfforts.map((e) => EFFORT_LABELS[e]).join('/')}`)
      } else {
        parts.push('No thinking')
      }
    }
    return parts.length > 0 ? parts.join(' · ') : undefined
  }

  // Strict enabled && configured filtering — zero BUILTIN_* pre-seeding
  const chatProviderOptions = $derived.by(() =>
    providers
      .filter(
        (p) =>
          p.lane === 'chat' &&
          !isResearchProviderId(p.id) &&
          p.enabled &&
          Boolean(p.configured),
      )
      .map((p) => ({
        id: p.id,
        label: p.isCustom ? `${p.label} (Custom)` : p.label,
        isCustom: p.isCustom,
        models: extractProviderModels(p),
        serviceTiers: p.serviceTiers ?? [],
      })),
  )

  const decisionProviderOptions = $derived.by(() =>
    providers
      .filter((p) => p.lane === 'decision' && p.enabled && Boolean(p.configured))
      .map((p) => ({
        id: p.id,
        label: p.isCustom ? `${p.label} (Custom)` : p.label,
        models: extractProviderModels(p).map((m) => m.id),
        defaultModel: p.configJson?.defaultModel ?? p.models?.[0]?.id ?? null,
      })),
  )

  const NONE_PROVIDER_VALUE = '__disabled__'

  const chatSelectItems = $derived<SelectOption[]>([
    { value: NONE_PROVIDER_VALUE, label: 'Disabled (Unassigned)', description: 'Agent has no default provider' },
    ...chatProviderOptions.map((p) => ({
      value: p.id,
      label: p.label,
      description: p.isCustom ? 'Custom endpoint' : 'Built-in provider',
    })),
  ])

  const configuredAgentCount = $derived(
    AGENT_ROSTER.filter((role) => {
      const draft = agentDrafts[role.id]
      return Boolean(draft?.providerId && chatProviderOptions.some((p) => p.id === draft.providerId))
    }).length,
  )

  const NONE_DECISION_VALUE = '__none__'

  const decisionSelectItems = $derived<SelectOption[]>([
    { value: NONE_DECISION_VALUE, label: 'None (LLM only)' },
    ...decisionProviderOptions.map((p) => ({
      value: p.id,
      label: p.label,
      description: p.defaultModel ? `Default: ${p.defaultModel}` : undefined,
    })),
  ])

  const editorTabItems: TabItem[] = [
    { value: 'edit', label: 'Edit' },
    { value: 'diff', label: 'Diff vs Default' },
  ]

  function modelMetaFor(providerId: string, modelId: string): ProviderModelInfo | undefined {
    const prov = chatProviderOptions.find((p) => p.id === providerId)
    return prov?.models.find((m) => m.id === modelId)
  }

  function supportedEffortsForDraft(providerId: string, modelId: string): AgentEffort[] {
    const meta = modelMetaFor(providerId, modelId)
    if (meta?.supportedEfforts && meta.supportedEfforts.length > 0) {
      return [...meta.supportedEfforts]
    }
    if (meta?.reasoning === false) return ['off']
    if (meta?.reasoning === true) return ['off', 'low', 'medium', 'high']
    return ['off']
  }

  function supportedSpeedsForDraft(providerId: string, modelId: string): AgentSpeed[] {
    const meta = modelMetaFor(providerId, modelId)
    if (meta?.serviceTiers && meta.serviceTiers.length > 0) return [...meta.serviceTiers]
    const prov = chatProviderOptions.find((p) => p.id === providerId)
    if (prov?.serviceTiers && prov.serviceTiers.length > 0) return [...prov.serviceTiers]
    return ['standard']
  }

  function effortItemsForDraft(draft: AgentConfigDTO): SelectOption[] {
    const levels = supportedEffortsForDraft(draft.providerId, draft.modelId)
    return levels.map((lvl) => ({
      value: lvl,
      label: EFFORT_LABELS[lvl],
      description: EFFORT_HINTS[lvl],
    }))
  }

  function speedItemsForDraft(draft: AgentConfigDTO): SelectOption[] {
    const tiers = supportedSpeedsForDraft(draft.providerId, draft.modelId)
    return tiers.map((spd) => ({
      value: spd,
      label: SPEED_LABELS[spd],
      description: tiers.length === 1 ? 'Provider has no speed tiers' : undefined,
    }))
  }

  function syncDraftTuning(draft: AgentConfigDTO) {
    const efforts = supportedEffortsForDraft(draft.providerId, draft.modelId)
    draft.effort = clampEffort(efforts, draft.effort) ?? efforts[0] ?? 'off'
    const speeds = supportedSpeedsForDraft(draft.providerId, draft.modelId)
    if (!speeds.includes(draft.speed)) {
      draft.speed = speeds[0] ?? 'standard'
    }
  }

  async function loadAll() {
    loadingAgents = true
    const [provRes, agRes, docsRes] = await Promise.allSettled([
      api.listProviders(),
      api.listAgents(),
      api.listDocs(),
    ])
    if (provRes.status === 'fulfilled') providers = provRes.value

    const savedMap = new Map<string, AgentConfigDTO>()
    if (agRes.status === 'fulfilled') {
      for (const ag of agRes.value) savedMap.set(ag.agentId, ag)
    }

    const nextDrafts: Record<string, AgentConfigDTO> = {}
    for (const role of AGENT_ROSTER) {
      const saved = savedMap.get(role.id)
      const enabledTools: Record<string, boolean> = {}
      for (const t of role.defaultTools) {
        enabledTools[t] = saved?.enabledTools?.[t] ?? true
      }
      const draft: AgentConfigDTO = {
        agentId: role.id,
        label: role.label,
        description: role.description,
        docId: role.docId,
        providerId: saved?.providerId ?? role.defaultProvider,
        modelId: saved?.modelId ?? role.defaultModel,
        effort: saved?.effort ?? role.defaultEffort,
        speed: saved?.speed ?? role.defaultSpeed,
        decisionProviderId: saved?.decisionProviderId ?? null,
        decisionModelId: saved?.decisionModelId ?? null,
        enabledTools,
        defaultTools: role.defaultTools,
        requiresVision: role.requiresVision,
      }
      if (chatProviderOptions.some((p) => p.id === draft.providerId)) {
        syncDraftTuning(draft)
      }
      nextDrafts[role.id] = draft
    }
    agentDrafts = nextDrafts
    loadingAgents = false

    if (docsRes.status === 'fulfilled') {
      docs = docsRes.value
      if (docs.length > 0 && !selectedDocId) {
        await openDoc(docs[0]!.id)
      }
    }
  }

  onMount(() => {
    void loadAll()
  })

  function modelsForProvider(providerId: string): ProviderModelInfo[] {
    return chatProviderOptions.find((p) => p.id === providerId)?.models ?? []
  }

  function modelItemsForDraft(draft: AgentConfigDTO): SelectOption[] {
    const providerAvailable = chatProviderOptions.some((p) => p.id === draft.providerId)
    if (!providerAvailable) return []
    const models = modelsForProvider(draft.providerId)
    const items: SelectOption[] = models.map((m) => ({
      value: m.id,
      label: m.label || m.id,
      description: formatModelMetaDescription(m),
    }))
    if (draft.modelId && !models.some((m) => m.id === draft.modelId)) {
      items.unshift({ value: draft.modelId, label: draft.modelId })
    }
    return items
  }

  function handleProviderChange(agentId: string, nextProviderId: string) {
    const draft = agentDrafts[agentId]
    if (!draft) return
    if (!nextProviderId || nextProviderId === NONE_PROVIDER_VALUE) {
      draft.providerId = ''
      draft.modelId = ''
      return
    }
    draft.providerId = nextProviderId
    const models = modelsForProvider(nextProviderId)
    if (models.length === 0) {
      draft.modelId = ''
    } else if (!models.some((m) => m.id === draft.modelId)) {
      draft.modelId = models[0]!.id
    }
    syncDraftTuning(draft)
  }

  function handleModelChange(agentId: string, nextModelId: string) {
    const draft = agentDrafts[agentId]
    if (!draft) return
    draft.modelId = nextModelId
    syncDraftTuning(draft)
  }

  function handleDecisionProviderChange(agentId: string, val: string) {
    const draft = agentDrafts[agentId]
    if (!draft) return
    if (!val || val === NONE_DECISION_VALUE) {
      draft.decisionProviderId = null
      draft.decisionModelId = null
      return
    }
    draft.decisionProviderId = val
    const dp = decisionProviderOptions.find((p) => p.id === val)
    draft.decisionModelId = dp?.defaultModel ?? dp?.models[0] ?? null
  }

  async function saveAgentConfig(agentId: string) {
    const draft = agentDrafts[agentId]
    if (!draft) return
    if (draft.providerId && !chatProviderOptions.some((p) => p.id === draft.providerId)) {
      appState.pushToast(
        'Select an enabled and configured provider from Site Providers (or Disabled) before saving.',
        'warning',
      )
      return
    }
    if (draft.providerId && !draft.modelId.trim()) {
      appState.pushToast(
        'Select a model for the chosen provider (or choose Disabled) before saving.',
        'warning',
      )
      return
    }
    if (
      draft.decisionProviderId &&
      !decisionProviderOptions.some((p) => p.id === draft.decisionProviderId)
    ) {
      appState.pushToast(
        'Select an enabled Decision Judge or choose None (LLM only) before saving.',
        'warning',
      )
      return
    }
    savingAgentId = agentId
    try {
      await api.updateAgent(agentId, {
        providerId: draft.providerId,
        modelId: draft.modelId,
        effort: draft.effort,
        speed: draft.speed,
        decisionProviderId: draft.decisionProviderId || null,
        decisionModelId: draft.decisionModelId || null,
        enabledTools: draft.enabledTools,
      })
      appState.pushToast(`Saved defaults for ${draft.label ?? agentId}`, 'success')
    } catch (err) {
      appState.pushToast(
        err instanceof Error ? err.message : 'Failed to save agent defaults',
        'danger',
      )
    } finally {
      savingAgentId = null
    }
  }

  async function openDoc(docId: string, scroll = false) {
    selectedDocId = docId
    loadingDoc = true
    if (scroll && workbenchEl) {
      workbenchEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    try {
      const res = await api.getDoc(docId)
      docDetail = res
      editorContent = res.effectiveMarkdown ?? res.sourceMarkdown ?? ''
    } catch (err) {
      appState.pushToast(
        err instanceof Error ? err.message : 'Could not load agent Markdown doc',
        'danger',
      )
    } finally {
      loadingDoc = false
    }
  }

  async function saveDoc() {
    if (!selectedDocId) return
    savingDoc = true
    try {
      await api.saveDocOverride(selectedDocId, editorContent)
      appState.pushToast(`Saved prompt override for ${selectedDocId}`, 'success')
      docs = await api.listDocs()
      await openDoc(selectedDocId)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not save override', 'danger')
    } finally {
      savingDoc = false
    }
  }

  async function resetDoc() {
    if (!selectedDocId) return
    resettingDoc = true
    try {
      await api.resetDocOverride(selectedDocId)
      appState.pushToast(`Reset ${selectedDocId} to source Markdown default`, 'info')
      docs = await api.listDocs()
      await openDoc(selectedDocId)
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Reset failed', 'danger')
    } finally {
      resettingDoc = false
    }
  }

  /* ==========================================================================
   * Background Jobs & Traces (site admin): ai_jobs + kind='background_job' worker conversations
   * ========================================================================== */
  type BgConversation = {
    id: string
    householdId: string | null
    agentId: string
    kind?: string
    title: string
    createdAt: string
    updatedAt: string
  }
  type BgMessage = {
    id: string
    role: 'user' | 'assistant'
    content: string
    providerId?: string | null
    modelId?: string | null
    effort?: string | null
    reasoning?: string | null
    traceJson?: unknown[] | null
    createdAt: string
  }

  const pageTabItems: TabItem[] = [
    { value: 'agents', label: 'Agents & Prompts' },
    { value: 'traces', label: 'Background Jobs & Traces' },
  ]
  let pageTab = $state<'agents' | 'traces'>('agents')

  let bgJobs = $state<AiJobDTO[]>([])
  let bgConversations = $state<BgConversation[]>([])
  let loadingTraces = $state(false)
  let tracesLoaded = $state(false)
  let jobStatusFilter = $state<'all' | AiJobStatus>('all')
  let traceAgentFilter = $state('all')
  let expandedJobId = $state<string | null>(null)
  let selectedTraceId = $state<string | null>(null)
  let traceMessages = $state<BgMessage[]>([])
  let loadingTrace = $state(false)

  const jobStatusItems: SelectOption[] = [
    { value: 'all', label: 'All statuses' },
    { value: 'running', label: 'Running' },
    { value: 'queued', label: 'Queued' },
    { value: 'completed', label: 'Completed' },
    { value: 'failed', label: 'Failed' },
    { value: 'canceled', label: 'Canceled' },
  ]

  const filteredJobs = $derived(jobStatusFilter === 'all' ? bgJobs : bgJobs.filter((j) => j.status === jobStatusFilter))
  const traceAgentItems = $derived<SelectOption[]>([
    { value: 'all', label: 'All workers' },
    ...[...new Set(bgConversations.map((c) => c.agentId))].map((id) => ({
      value: id,
      label: AGENT_ROSTER.find((r) => r.id === id)?.label ?? id,
    })),
  ])
  const filteredTraces = $derived(
    traceAgentFilter === 'all' ? bgConversations : bgConversations.filter((c) => c.agentId === traceAgentFilter),
  )
  const jobStats = $derived({
    active: bgJobs.filter((j) => j.status === 'queued' || j.status === 'running').length,
    failed: bgJobs.filter((j) => j.status === 'failed').length,
    completed: bgJobs.filter((j) => j.status === 'completed').length,
  })

  async function loadTraces() {
    loadingTraces = true
    try {
      const [jobsRes, convRes] = await Promise.allSettled([
        jobsApi.list({ all: true, limit: 150 }),
        fetch('/api/ai/conversations?kind=background_job&all=1&limit=150', { credentials: 'include' }).then(async (r) => {
          const body = (await r.json().catch(() => ({}))) as { conversations?: BgConversation[]; error?: string }
          if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`)
          return body.conversations ?? []
        }),
      ])
      if (jobsRes.status === 'fulfilled') bgJobs = jobsRes.value.jobs
      else appState.pushToast(jobsRes.reason instanceof Error ? jobsRes.reason.message : 'Failed to load AI jobs', 'danger')
      if (convRes.status === 'fulfilled') bgConversations = convRes.value
      else appState.pushToast(convRes.reason instanceof Error ? convRes.reason.message : 'Failed to load traces', 'danger')
      tracesLoaded = true
    } finally {
      loadingTraces = false
    }
  }

  async function openTrace(conversationId: string) {
    selectedTraceId = conversationId
    loadingTrace = true
    traceMessages = []
    try {
      const r = await fetch(`/api/ai/conversations/${encodeURIComponent(conversationId)}?admin=1`, { credentials: 'include' })
      const body = (await r.json().catch(() => ({}))) as { messages?: BgMessage[]; error?: string }
      if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`)
      traceMessages = body.messages ?? []
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Could not load trace', 'danger')
    } finally {
      loadingTrace = false
    }
  }

  $effect(() => {
    if (pageTab === 'traces' && !tracesLoaded && !loadingTraces) void loadTraces()
  })

  function jobTone(status: AiJobStatus): 'primary' | 'success' | 'danger' | 'neutral' | 'warning' {
    return status === 'running' ? 'primary' : status === 'completed' ? 'success' : status === 'failed' ? 'danger' : status === 'queued' ? 'warning' : 'neutral'
  }

  function fmtTime(iso: string | null): string {
    if (!iso) return '—'
    return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  }

  function fmtDuration(job: AiJobDTO): string {
    if (!job.startedAt) return '—'
    const end = job.completedAt ? new Date(job.completedAt).getTime() : Date.now()
    const s = Math.max(0, Math.round((end - new Date(job.startedAt).getTime()) / 1000))
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
  }

  const profileDocs = $derived(docs.filter((d) => d.id.startsWith('profiles/')))
  const toolDocs = $derived(docs.filter((d) => !d.id.startsWith('profiles/')))
  const hasUnsavedDocEdits = $derived(
    Boolean(docDetail && editorContent !== (docDetail.effectiveMarkdown ?? docDetail.sourceMarkdown)),
  )
</script>

<div class="space-y-6 min-w-0">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <Tabs
      value={pageTab}
      items={pageTabItems}
      onchange={(val) => {
        pageTab = val as 'agents' | 'traces'
      }}
    />
    {#if pageTab === 'traces'}
      <Button size="sm" variant="outline" disabled={loadingTraces} onclick={loadTraces}>
        {#if loadingTraces}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<RefreshCw class="h-3.5 w-3.5" />{/if}
        Refresh
      </Button>
    {/if}
  </div>

  {#if pageTab === 'traces'}
    <div class="space-y-5 min-w-0">
      <div>
        <h1 class="text-xl font-bold text-fg">Background Jobs &amp; Agent Traces</h1>
        <p class="mt-0.5 text-xs text-muted">
          Every async AI job (log solidification, product research, store scans) and internal worker run across all households.
          These never appear in users’ Kitchen AI chat.
        </p>
      </div>

      <div class="grid grid-cols-3 gap-3">
        <div class="rounded-xl border border-border bg-surface p-3">
          <p class="text-[10px] font-semibold uppercase tracking-wider text-muted">Active</p>
          <p class="text-xl font-bold tabular-nums text-fg">{jobStats.active}</p>
        </div>
        <div class="rounded-xl border border-border bg-surface p-3">
          <p class="text-[10px] font-semibold uppercase tracking-wider text-muted">Completed</p>
          <p class="text-xl font-bold tabular-nums text-success">{jobStats.completed}</p>
        </div>
        <div class="rounded-xl border border-border bg-surface p-3">
          <p class="text-[10px] font-semibold uppercase tracking-wider text-muted">Failed</p>
          <p class="text-xl font-bold tabular-nums text-danger">{jobStats.failed}</p>
        </div>
      </div>

      <Card title="AI Job Queue" subtitle="Most recent 150 ai_jobs rows across all households.">
        {#snippet actions()}
          <div class="w-40">
            <Select
              ariaLabel="Filter jobs by status"
              value={jobStatusFilter}
              items={jobStatusItems}
              onchange={(val) => (jobStatusFilter = val as 'all' | AiJobStatus)}
              class="h-8 text-xs"
            />
          </div>
        {/snippet}

        {#if loadingTraces && !tracesLoaded}
          <div class="flex items-center justify-center gap-2 py-10 text-xs text-muted">
            <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading jobs…
          </div>
        {:else if filteredJobs.length === 0}
          <div class="flex flex-col items-center gap-2 py-10 text-xs text-muted">
            <ListChecks class="h-6 w-6" />
            <p>No AI jobs recorded yet.</p>
          </div>
        {:else}
          <div class="overflow-x-auto">
            <table class="w-full min-w-[720px] text-left text-xs">
              <thead class="border-b border-border text-[10px] uppercase tracking-wider text-muted">
                <tr>
                  <th class="px-2 py-2 font-semibold">Status</th>
                  <th class="px-2 py-2 font-semibold">Job</th>
                  <th class="px-2 py-2 font-semibold">Type</th>
                  <th class="px-2 py-2 font-semibold">Household</th>
                  <th class="px-2 py-2 font-semibold">Step / Error</th>
                  <th class="px-2 py-2 font-semibold">Tries</th>
                  <th class="px-2 py-2 font-semibold">Duration</th>
                  <th class="px-2 py-2 font-semibold">Created</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-border">
                {#each filteredJobs as job (job.id)}
                  <tr
                    class="cursor-pointer align-top hover:bg-hover"
                    onclick={() => (expandedJobId = expandedJobId === job.id ? null : job.id)}
                  >
                    <td class="px-2 py-2">
                      <Badge tone={jobTone(job.status)}>
                        {#if job.status === 'running'}<Loader2 class="h-3 w-3 animate-spin" />{:else if job.status === 'completed'}<CheckCircle2 class="h-3 w-3" />{:else if job.status === 'failed'}<AlertTriangle class="h-3 w-3" />{:else if job.status === 'canceled'}<Ban class="h-3 w-3" />{/if}
                        {job.status}
                      </Badge>
                    </td>
                    <td class="max-w-[16rem] px-2 py-2"><p class="truncate font-medium text-fg" title={job.title}>{job.title}</p></td>
                    <td class="px-2 py-2 text-muted">{JOB_TYPE_LABELS[job.jobType] ?? job.jobType}</td>
                    <td class="px-2 py-2 font-mono text-[10px] text-muted">{job.householdId?.slice(0, 8) ?? 'site'}</td>
                    <td class="max-w-[16rem] px-2 py-2">
                      <p class={`truncate ${job.status === 'failed' ? 'text-danger' : 'text-fg'}`} title={job.errorText ?? job.currentStep ?? ''}>
                        {job.status === 'failed' ? job.errorText : job.currentStep}
                      </p>
                    </td>
                    <td class="px-2 py-2 tabular-nums text-muted">{job.attempts}</td>
                    <td class="px-2 py-2 tabular-nums text-muted">{fmtDuration(job)}</td>
                    <td class="px-2 py-2 whitespace-nowrap text-muted">{fmtTime(job.createdAt)}</td>
                  </tr>
                  {#if expandedJobId === job.id}
                    <tr class="bg-surface-raised">
                      <td colspan="8" class="px-3 py-3">
                        <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
                          <div class="space-y-1.5">
                            <p class="text-[10px] font-semibold uppercase tracking-wider text-muted">Steps</p>
                            {#if job.steps.length === 0}
                              <p class="text-muted">No steps recorded.</p>
                            {:else}
                              <ol class="space-y-1">
                                {#each job.steps as step, i (`${step.at}-${i}`)}
                                  <li class="flex gap-2">
                                    <span class={`mt-1 h-2 w-2 shrink-0 rounded-full ${step.status === 'done' ? 'bg-success' : step.status === 'error' ? 'bg-danger' : 'bg-primary'}`}></span>
                                    <span class="min-w-0">
                                      <span class="font-medium text-fg">{step.label}</span>
                                      <span class="ml-1 text-[10px] text-muted">{new Date(step.at).toLocaleTimeString()}</span>
                                      {#if step.detail}<span class="block break-words text-[11px] text-muted">{step.detail}</span>{/if}
                                    </span>
                                  </li>
                                {/each}
                              </ol>
                            {/if}
                          </div>
                          <div class="space-y-2 min-w-0">
                            <p class="text-[10px] font-semibold uppercase tracking-wider text-muted">Payload / Result</p>
                            <pre class="max-h-56 overflow-auto rounded-lg border border-border bg-surface p-2 font-mono text-[10px] text-fg">{JSON.stringify({ id: job.id, entity: job.entityType ? `${job.entityType}:${job.entityId}` : null, payload: job.payload, result: job.result }, null, 2)}</pre>
                            {#if job.conversationId}
                              <Button
                                size="sm"
                                variant="secondary"
                                onclick={(e) => {
                                  e.stopPropagation()
                                  void openTrace(job.conversationId!)
                                }}
                              >
                                <Activity class="h-3.5 w-3.5" /> Open agent trace
                              </Button>
                            {/if}
                          </div>
                        </div>
                      </td>
                    </tr>
                  {/if}
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </Card>

      <div class="grid grid-cols-1 gap-4 lg:grid-cols-12 min-w-0">
        <div class="lg:col-span-4 min-w-0">
          <Card title="Worker Runs" subtitle="agent_conversations where kind = background_job">
            {#snippet actions()}
              <div class="w-40">
                <Select
                  ariaLabel="Filter traces by worker"
                  value={traceAgentFilter}
                  items={traceAgentItems}
                  onchange={(val) => (traceAgentFilter = val)}
                  class="h-8 text-xs"
                />
              </div>
            {/snippet}
            <div class="max-h-[560px] space-y-1 overflow-y-auto">
              {#if filteredTraces.length === 0}
                <p class="py-8 text-center text-xs text-muted">No background worker runs yet.</p>
              {:else}
                {#each filteredTraces as conv (conv.id)}
                  <button
                    type="button"
                    onclick={() => openTrace(conv.id)}
                    class={`w-full rounded-lg px-2.5 py-2 text-left text-xs transition cursor-pointer ${
                      selectedTraceId === conv.id ? 'bg-sidebar-accent text-sidebar-accent-fg' : 'text-fg hover:bg-hover'
                    }`}
                  >
                    <p class="truncate font-medium">{conv.title}</p>
                    <p class="flex items-center justify-between gap-2 text-[10px] opacity-70">
                      <span class="font-mono">{conv.agentId}</span>
                      <span>{fmtTime(conv.updatedAt)}</span>
                    </p>
                  </button>
                {/each}
              {/if}
            </div>
          </Card>
        </div>

        <div class="lg:col-span-8 min-w-0">
          <Card title="Trace Inspector" subtitle="Prompts, responses, reasoning and tool calls for the selected worker run.">
            {#if loadingTrace}
              <div class="flex items-center justify-center gap-2 py-12 text-xs text-muted">
                <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading trace…
              </div>
            {:else if !selectedTraceId}
              <div class="flex flex-col items-center gap-2 py-12 text-xs text-muted">
                <Activity class="h-6 w-6" />
                <p>Select a worker run or a job’s “Open agent trace”.</p>
              </div>
            {:else if traceMessages.length === 0}
              <p class="py-12 text-center text-xs text-muted">No messages recorded for this run.</p>
            {:else}
              <div class="max-h-[640px] space-y-3 overflow-y-auto">
                {#each traceMessages as m (m.id)}
                  <div class={`rounded-xl border p-3 space-y-2 ${m.role === 'user' ? 'border-border bg-surface-raised' : 'border-primary/25 bg-surface'}`}>
                    <div class="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wider text-muted">
                      <span class="font-semibold">{m.role === 'user' ? 'Worker prompt' : 'Agent response'}</span>
                      <span>{fmtTime(m.createdAt)}</span>
                    </div>
                    {#if m.role === 'user'}
                      <pre class="max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-fg">{m.content}</pre>
                    {:else}
                      <div class="text-xs"><MarkdownView content={m.content || '_(no text — tool calls only)_'} /></div>
                      <TurnTracePanel
                        reasoning={m.reasoning}
                        trace={(m.traceJson ?? []) as AgentTraceEntry[]}
                        provider={m.providerId}
                        model={m.modelId}
                        effort={(m.effort ?? null) as TraceEffort | null}
                        defaultOpen={true}
                      />
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}
          </Card>
        </div>
      </div>
    </div>
  {:else}
  <!-- Section 1: 6-Agent Independent Defaults Configurator -->
  <div class="space-y-3 min-w-0">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0 flex-1">
        <h1 class="text-xl font-bold text-fg">Global Agents &amp; Prompt Workbench</h1>
        <p class="mt-0.5 text-xs text-muted">
          Configure site-wide agent model defaults and Layer-2 Markdown prompt overrides. Only enabled and configured providers appear in pickers.
        </p>
      </div>
      <Badge tone="primary"><Bot class="h-3 w-3" /> {configuredAgentCount} / {AGENT_ROSTER.length} Configured</Badge>
    </div>

    {#if !loadingAgents && chatProviderOptions.length === 0}
      <div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/35 bg-warning/10 px-4 py-3 text-xs text-warning">
        <div class="flex items-center gap-2">
          <AlertTriangle class="h-4 w-4 shrink-0" />
          <span>No enabled &amp; configured chat providers found in Site Providers. Enable and configure at least one provider to assign agent defaults.</span>
        </div>
        <a
          href="/admin/providers"
          class="inline-flex h-7 items-center rounded-lg border border-warning/40 bg-surface px-2.5 text-xs font-medium text-fg hover:bg-hover"
        >
          Open Shared Engine Providers
        </a>
      </div>
    {/if}

    {#if loadingAgents}
      <div class="flex items-center justify-center gap-2 py-10 text-xs text-muted">
        <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading agent configurations...
      </div>
    {:else}
      <div class="grid grid-cols-1 xl:grid-cols-2 gap-4 min-w-0">
        {#each AGENT_ROSTER as role (role.id)}
          {@const draft = agentDrafts[role.id]}
          {#if draft}
            {@const isUnassigned = !draft.providerId}
            {@const providerValid = Boolean(draft.providerId) && chatProviderOptions.some((p) => p.id === draft.providerId)}
            {@const decisionValid =
              !draft.decisionProviderId ||
              decisionProviderOptions.some((p) => p.id === draft.decisionProviderId)}
            {@const modelItems = modelItemsForDraft(draft)}
            {@const currentModelMeta = providerValid ? modelMetaFor(draft.providerId, draft.modelId) : undefined}
            {@const effortItems = effortItemsForDraft(draft)}
            {@const speedItems = speedItemsForDraft(draft)}
            {@const thinkingSupported = effortItems.some((item) => item.value !== 'off')}
            {@const speedSupported = speedItems.length > 1}
            {@const visionMismatch = Boolean(role.requiresVision && currentModelMeta && currentModelMeta.vision === false)}
            <Card title={role.label} subtitle={role.description}>
              {#snippet actions()}
                <div class="flex flex-wrap items-center gap-1.5">
                  {#if role.requiresVision}
                    <Badge tone={visionMismatch ? 'danger' : 'warning'}>
                      {visionMismatch ? 'Vision Required · Model Text-Only' : 'Vision'}
                    </Badge>
                  {/if}
                  {#if isUnassigned}
                    <Badge tone="neutral">Disabled</Badge>
                  {:else if !providerValid}
                    <Badge tone="warning">Disabled · Provider Unavailable</Badge>
                  {/if}
                  <Button
                    size="sm"
                    variant="ghost"
                    onclick={() => openDoc(role.docId, true)}
                    title="Edit prompt Markdown in Monaco below"
                  >
                    <FileCode2 class="h-3.5 w-3.5 text-primary" /> Prompt
                  </Button>
                </div>
              {/snippet}

              <div class="space-y-3.5 text-xs min-w-0">
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                  <div class="space-y-1 min-w-0">
                    <span class="block text-muted">Provider</span>
                    <Select
                      ariaLabel={`${role.label} provider`}
                      value={isUnassigned ? NONE_PROVIDER_VALUE : providerValid ? draft.providerId : ''}
                      items={chatSelectItems}
                      disabled={isUnassigned && chatProviderOptions.length === 0}
                      placeholder={isUnassigned
                        ? 'Disabled — select provider'
                        : chatProviderOptions.length === 0
                          ? `Disabled (${draft.providerId} not configured)`
                          : `Disabled (${draft.providerId} not configured) — select provider`}
                      onchange={(val) => handleProviderChange(role.id, val)}
                      class="text-xs"
                    />
                  </div>

                  <div class="space-y-1 min-w-0">
                    <span class="block text-muted">Model</span>
                    <Select
                      ariaLabel={`${role.label} model`}
                      value={providerValid ? draft.modelId : ''}
                      items={modelItems}
                      disabled={!providerValid || modelItems.length === 0}
                      placeholder={providerValid ? 'Select model...' : 'Disabled — select a provider first'}
                      onchange={(val) => handleModelChange(role.id, val)}
                      class="text-xs"
                    />
                  </div>

                  <div class="space-y-1 min-w-0">
                    <div class="flex items-center justify-between gap-2">
                      <span class="block text-muted">Thinking Level</span>
                      {#if providerValid && !thinkingSupported}
                        <span class="text-[10px] text-muted">Not supported by model</span>
                      {/if}
                    </div>
                    <Select
                      ariaLabel={`${role.label} thinking level`}
                      value={effortItems.some((i) => i.value === draft.effort) ? draft.effort : (effortItems[0]?.value ?? 'off')}
                      items={effortItems}
                      disabled={!providerValid || effortItems.length <= 1}
                      onchange={(val) => {
                        draft.effort = val as AgentEffort
                      }}
                      class="text-xs"
                    />
                  </div>

                  <div class="space-y-1 min-w-0">
                    <div class="flex items-center justify-between gap-2">
                      <span class="block text-muted">Speed Tier</span>
                      {#if providerValid && !speedSupported}
                        <span class="text-[10px] text-muted">Not offered by provider</span>
                      {/if}
                    </div>
                    <Select
                      ariaLabel={`${role.label} speed tier`}
                      value={speedSupported ? draft.speed : 'standard'}
                      items={speedItems}
                      disabled={!providerValid || !speedSupported}
                      onchange={(val) => {
                        draft.speed = val as AgentSpeed
                      }}
                      class="text-xs"
                    />
                  </div>

                  <div class="sm:col-span-2 space-y-1 min-w-0">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <span class="block text-muted">System-1 Decision Judge</span>
                      {#if !decisionValid}
                        <div class="flex flex-wrap items-center gap-1.5">
                          <Badge tone="warning">Saved judge ({draft.decisionProviderId}) disabled/unconfigured</Badge>
                          <Button
                            size="sm"
                            variant="ghost"
                            onclick={() => handleDecisionProviderChange(role.id, NONE_DECISION_VALUE)}
                            class="h-6 px-2 text-[11px]"
                          >
                            Clear judge
                          </Button>
                        </div>
                      {/if}
                    </div>
                    <Select
                      ariaLabel={`${role.label} decision judge`}
                      value={decisionValid ? (draft.decisionProviderId ?? NONE_DECISION_VALUE) : ''}
                      items={decisionSelectItems}
                      placeholder={decisionValid
                        ? 'None (LLM only)'
                        : `Unavailable (${draft.decisionProviderId}) — select judge or None`}
                      onchange={(val) => handleDecisionProviderChange(role.id, val)}
                      class="text-xs"
                    />
                  </div>
                </div>

                <!-- Tool Toggles -->
                <div class="space-y-2">
                  <p class="flex items-center gap-1 text-[11px] font-medium text-muted">
                    <Wrench class="h-3 w-3" /> Enabled Tools
                  </p>
                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-0">
                    {#each role.defaultTools as tool (tool)}
                      <div class="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 min-w-0">
                        <span class="truncate font-mono text-[11px] text-fg">{tool}</span>
                        <Switch
                          ariaLabel={`Toggle tool ${tool}`}
                          checked={Boolean(draft.enabledTools[tool])}
                          onchange={(next) => {
                            draft.enabledTools = {
                              ...draft.enabledTools,
                              [tool]: next,
                            }
                          }}
                        />
                      </div>
                    {/each}
                  </div>
                </div>

                <div class="flex justify-end border-t border-border pt-2.5">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={savingAgentId === role.id || (!isUnassigned && (!providerValid || !draft.modelId.trim())) || !decisionValid}
                    onclick={() => saveAgentConfig(role.id)}
                  >
                    {#if savingAgentId === role.id}
                      <Loader2 class="h-3.5 w-3.5 animate-spin" /> Saving...
                    {:else}
                      <Save class="h-3.5 w-3.5" /> Save Defaults
                    {/if}
                  </Button>
                </div>
              </div>
            </Card>
          {/if}
        {/each}
      </div>
    {/if}
  </div>

  <!-- Section 2: Markdown Agent Docs Explorer & Monaco Prompt Workbench -->
  <div bind:this={workbenchEl} class="min-w-0">
    <Card
      title="Markdown Agent Docs & Prompt Workbench (Monaco)"
      subtitle="Edit Layer-2 Postgres prompt overrides with live side-by-side diff against source Markdown defaults."
    >
      {#snippet actions()}
        <div class="flex flex-wrap items-center gap-2">
          <Tabs
            value={editorMode}
            items={editorTabItems}
            onchange={(val) => {
              editorMode = val as 'edit' | 'diff'
            }}
          />

          <Button
            size="sm"
            variant="outline"
            disabled={!selectedDocId || resettingDoc || !docDetail?.hasOverride}
            onclick={resetDoc}
          >
            {#if resettingDoc}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<RotateCcw class="h-3.5 w-3.5" />{/if}
            Reset to Default
          </Button>

          <Button
            size="sm"
            variant="primary"
            disabled={!selectedDocId || savingDoc}
            onclick={saveDoc}
          >
            {#if savingDoc}<Loader2 class="h-3.5 w-3.5 animate-spin" />{:else}<Save class="h-3.5 w-3.5" />{/if}
            Save Override
          </Button>
        </div>
      {/snippet}

      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 min-w-0">
        <!-- Left File Tree -->
        <aside class="lg:col-span-3 rounded-xl border border-border bg-surface-raised p-2.5 space-y-3 max-h-[540px] overflow-y-auto min-w-0">
          <div>
            <p class="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-muted">Agent Profiles</p>
            <div class="space-y-1">
              {#each profileDocs as d (d.id)}
                <button
                  type="button"
                  onclick={() => openDoc(d.id)}
                  class={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition cursor-pointer min-w-0 ${
                    selectedDocId === d.id
                      ? 'bg-sidebar-accent text-sidebar-accent-fg font-semibold'
                      : 'text-fg hover:bg-hover'
                  }`}
                >
                  <span class="truncate font-mono text-[11px]">{d.id.replace('profiles/', '')}.md</span>
                  {#if d.hasOverride}
                    <Badge tone="warning" class="shrink-0">Override</Badge>
                  {/if}
                </button>
              {/each}
            </div>
          </div>

          {#if toolDocs.length > 0}
            <div>
              <p class="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-muted">Tool Docs</p>
              <div class="space-y-1">
                {#each toolDocs as d (d.id)}
                  <button
                    type="button"
                    onclick={() => openDoc(d.id)}
                    class={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition cursor-pointer min-w-0 ${
                      selectedDocId === d.id
                        ? 'bg-sidebar-accent text-sidebar-accent-fg font-semibold'
                        : 'text-fg hover:bg-hover'
                    }`}
                  >
                    <span class="truncate font-mono text-[11px]">{d.id}.md</span>
                    {#if d.hasOverride}
                      <Badge tone="warning" class="shrink-0">Override</Badge>
                    {/if}
                  </button>
                {/each}
              </div>
            </div>
          {/if}

          {#if docs.length === 0}
            <p class="px-2 py-6 text-center text-xs text-muted">
              No Markdown agent docs found yet. Once <code class="font-mono">apps/agents/docs/</code> is available, all profiles and tool docs appear here.
            </p>
          {/if}
        </aside>

        <!-- Right Monaco Editor / Side-by-Side Diff -->
        <div class="lg:col-span-9 space-y-2.5 min-w-0 overflow-hidden">
          {#if loadingDoc}
            <div class="flex h-[480px] items-center justify-center gap-2 rounded-xl border border-border bg-surface-raised text-xs text-muted">
              <Loader2 class="h-4 w-4 animate-spin text-primary" /> Loading Markdown source...
            </div>
          {:else if docDetail}
            <div class="flex flex-wrap items-center justify-between gap-2 text-xs min-w-0">
              <div class="flex flex-wrap items-center gap-2 min-w-0">
                <span class="font-mono font-semibold text-fg break-all">{docDetail.id}.md</span>
                {#if docDetail.hasOverride}
                  <Badge tone="warning">DB Override Active</Badge>
                {:else}
                  <Badge tone="success">Source Default</Badge>
                {/if}
                {#if hasUnsavedDocEdits}
                  <Badge tone="primary">Unsaved Edits</Badge>
                {/if}
              </div>
              {#if docDetail.sections && docDetail.sections.length > 0}
                <div class="flex flex-wrap gap-1">
                  {#each docDetail.sections as sec}
                    <Badge tone="neutral">
                      ## {typeof sec === 'string' ? sec : sec.heading}
                    </Badge>
                  {/each}
                </div>
              {/if}
            </div>

            <div class="min-w-0 overflow-hidden">
              {#if editorMode === 'edit'}
                <CodeEditor
                  bind:value={editorContent}
                  language="markdown"
                  height="480px"
                  dark={isDark}
                />
              {:else}
                <CodeDiff
                  original={docDetail.sourceMarkdown}
                  modified={editorContent}
                  language="markdown"
                  height="480px"
                  dark={isDark}
                />
              {/if}
            </div>
          {:else}
            <div class="flex h-[480px] flex-col items-center justify-center gap-2 rounded-xl border border-border bg-surface-raised text-xs text-muted">
              <SlidersHorizontal class="h-6 w-6" />
              <p>Select a Markdown doc on the left to edit or compare overrides in Monaco.</p>
            </div>
          {/if}
        </div>
      </div>
    </Card>
  </div>
  {/if}
</div>
