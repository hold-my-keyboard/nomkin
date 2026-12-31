<script lang="ts">
  import { onMount } from 'svelte'
  import { Badge, Button, Card } from '@meal-plan/ui'
  import {
    Bug,
    Check,
    Copy,
    ExternalLink,
    Globe,
    Loader2,
    RefreshCw,
    Trash2,
    User,
  } from '@lucide/svelte'
  import {
    BUG_REPORT_STATUSES,
    buildGitHubIssueUrl,
    formatBugReportMarkdown,
    type BugReportSeverity,
    type BugReportStatus,
  } from '$lib/bug-reports'
  import { api, type BugReportDTO } from '$lib/client/api'
  import { appState } from '$lib/client/state.svelte'

  type FilterStatus = 'all' | BugReportStatus

  let reports = $state<BugReportDTO[]>([])
  let loading = $state(true)
  let errorMsg = $state<string | null>(null)
  let statusFilter = $state<FilterStatus>('all')
  let busyIds = $state<Record<string, boolean>>({})
  let copiedId = $state<string | null>(null)

  const STATUS_LABELS: Record<BugReportStatus, string> = {
    open: 'Open',
    triaged: 'Triaged',
    exported: 'Exported',
    resolved: 'Resolved',
  }

  const SEVERITY_LABELS: Record<BugReportSeverity, string> = {
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    blocker: 'Blocker',
  }

  function severityTone(severity: BugReportSeverity): 'neutral' | 'primary' | 'warning' | 'danger' {
    switch (severity) {
      case 'blocker':
        return 'danger'
      case 'high':
        return 'warning'
      case 'medium':
        return 'primary'
      default:
        return 'neutral'
    }
  }

  function statusTone(status: BugReportStatus): 'neutral' | 'primary' | 'success' | 'warning' {
    switch (status) {
      case 'open':
        return 'warning'
      case 'triaged':
        return 'primary'
      case 'exported':
        return 'neutral'
      case 'resolved':
        return 'success'
    }
  }

  function formatTimestamp(iso: string): string {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  }

  const counts = $derived.by(() => {
    const map: Record<FilterStatus, number> = {
      all: reports.length,
      open: 0,
      triaged: 0,
      exported: 0,
      resolved: 0,
    }
    for (const r of reports) {
      map[r.status] = (map[r.status] ?? 0) + 1
    }
    return map
  })

  const filteredReports = $derived.by(() => {
    if (statusFilter === 'all') return reports
    return reports.filter((r) => r.status === statusFilter)
  })

  async function loadReports() {
    loading = true
    errorMsg = null
    try {
      const res = await api.listBugReports({ all: true })
      reports = res.bugReports
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : 'Failed to load bug reports'
    } finally {
      loading = false
    }
  }

  async function handleStatusChange(
    report: BugReportDTO,
    nextStatus: BugReportStatus,
    selectEl?: HTMLSelectElement,
  ) {
    if (report.status === nextStatus) return
    busyIds = { ...busyIds, [report.id]: true }
    try {
      const res = await api.updateBugReport(report.id, { status: nextStatus })
      reports = reports.map((r) => (r.id === report.id ? res.bugReport : r))
      appState.pushToast(`Status updated to ${STATUS_LABELS[nextStatus]}`, 'success')
    } catch (err) {
      if (selectEl) selectEl.value = report.status
      appState.pushToast(err instanceof Error ? err.message : 'Failed to update status', 'danger')
    } finally {
      const next = { ...busyIds }
      delete next[report.id]
      busyIds = next
    }
  }

  async function handleDelete(report: BugReportDTO) {
    if (typeof window !== 'undefined' && !window.confirm(`Delete bug report "${report.title}"?`)) {
      return
    }
    busyIds = { ...busyIds, [report.id]: true }
    try {
      await api.deleteBugReport(report.id)
      reports = reports.filter((r) => r.id !== report.id)
      appState.pushToast('Bug report deleted', 'info')
    } catch (err) {
      appState.pushToast(err instanceof Error ? err.message : 'Failed to delete bug report', 'danger')
    } finally {
      const next = { ...busyIds }
      delete next[report.id]
      busyIds = next
    }
  }

  async function copyMarkdown(report: BugReportDTO) {
    const md = formatBugReportMarkdown(report)
    try {
      await navigator.clipboard.writeText(md)
      copiedId = report.id
      appState.pushToast('Copied bug report markdown', 'success')
      setTimeout(() => {
        if (copiedId === report.id) copiedId = null
      }, 2000)
    } catch {
      appState.pushToast('Clipboard copy failed', 'danger')
    }
  }

  function openGitHubIssue(report: BugReportDTO) {
    const url = buildGitHubIssueUrl(report)
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  onMount(() => {
    void loadReports()
  })
</script>

<div class="space-y-5">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div class="space-y-0.5">
      <div class="flex items-center gap-2">
        <Bug class="h-5 w-5 text-primary" />
        <h2 class="text-lg font-bold text-fg">Bug Reports</h2>
        <Badge tone="neutral">{reports.length} total</Badge>
      </div>
      <p class="text-xs text-muted">
        Reports filed by household members via Dev or the API. Export directly to GitHub Issues in one click.
      </p>
    </div>

    <Button type="button" size="sm" variant="secondary" onclick={() => void loadReports()} disabled={loading}>
      <RefreshCw class={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
      <span>Refresh</span>
    </Button>
  </div>

  <!-- Status Filter Bar -->
  <div class="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter bug reports by status">
    {#each ['all', ...BUG_REPORT_STATUSES] as status (status)}
      {@const active = statusFilter === status}
      <button
        type="button"
        role="tab"
        aria-selected={active}
        onclick={() => (statusFilter = status as FilterStatus)}
        class={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition cursor-pointer ${
          active
            ? 'border-primary bg-sidebar-accent text-sidebar-accent-fg'
            : 'border-border bg-surface text-muted hover:bg-hover hover:text-fg'
        }`}
      >
        <span>{status === 'all' ? 'All' : STATUS_LABELS[status as BugReportStatus]}</span>
        <span class="rounded-full bg-bg/70 px-1.5 py-0.5 text-[10px] font-bold">
          {counts[status as FilterStatus] ?? 0}
        </span>
      </button>
    {/each}
  </div>

  {#if errorMsg}
    <Card class="border-danger/40 bg-danger/5">
      <p class="text-xs font-medium text-danger">{errorMsg}</p>
    </Card>
  {/if}

  {#if loading && reports.length === 0}
    <Card>
      <div class="flex items-center justify-center gap-2 py-10 text-xs text-muted">
        <Loader2 class="h-4 w-4 animate-spin text-primary" />
        <span>Loading bug reports…</span>
      </div>
    </Card>
  {:else if filteredReports.length === 0}
    <Card>
      <div class="py-10 text-center space-y-1.5">
        <Bug class="h-7 w-7 mx-auto text-muted/60" />
        <p class="text-sm font-semibold text-fg">
          {statusFilter === 'all' ? 'No bug reports yet' : `No ${STATUS_LABELS[statusFilter].toLowerCase()} bug reports`}
        </p>
        <p class="text-xs text-muted">
          Household members can report issues anytime by chatting with Dev in Kitchen AI Chat.
        </p>
      </div>
    </Card>
  {:else}
    <div class="space-y-3">
      {#each filteredReports as report (report.id)}
        {@const busy = Boolean(busyIds[report.id])}
        <Card class="space-y-3">
          <!-- Header Row -->
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0 flex-1 space-y-1.5">
              <div class="flex flex-wrap items-center gap-1.5">
                <Badge tone={severityTone(report.severity)}>
                  {SEVERITY_LABELS[report.severity]}
                </Badge>
                <Badge tone="neutral">{report.category}</Badge>
                <Badge tone={statusTone(report.status)}>{STATUS_LABELS[report.status]}</Badge>
              </div>
              <h3 class="text-sm font-bold text-fg leading-snug">{report.title}</h3>
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
                <span class="inline-flex items-center gap-1">
                  <User class="h-3 w-3" />
                  {report.reporterDisplayName || 'Unknown reporter'}
                </span>
                <span>{formatTimestamp(report.createdAt)}</span>
                {#if report.pageUrl}
                  <span class="inline-flex items-center gap-1 font-mono text-[11px] text-fg/80">
                    <Globe class="h-3 w-3 text-muted" />
                    {report.pageUrl}
                  </span>
                {/if}
              </div>
            </div>

            <!-- Controls -->
            <div class="flex flex-wrap items-center gap-2 shrink-0">
              <select
                aria-label={`Status for ${report.title}`}
                value={report.status}
                disabled={busy}
                onchange={(e) => {
                  const sel = e.currentTarget as HTMLSelectElement
                  void handleStatusChange(report, sel.value as BugReportStatus, sel)
                }}
                class="h-8 rounded-lg border border-border bg-surface-raised px-2.5 text-xs font-medium text-fg focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:opacity-50"
              >
                {#each BUG_REPORT_STATUSES as st (st)}
                  <option value={st}>{STATUS_LABELS[st]}</option>
                {/each}
              </select>

              <Button
                type="button"
                size="sm"
                variant="primary"
                onclick={() => openGitHubIssue(report)}
                title="Open pre-filled GitHub Issue in a new tab"
              >
                <ExternalLink class="h-3.5 w-3.5" />
                <span>Open GitHub Issue</span>
              </Button>

              <Button
                type="button"
                size="sm"
                variant="secondary"
                onclick={() => void copyMarkdown(report)}
                title="Copy structured markdown"
              >
                {#if copiedId === report.id}
                  <Check class="h-3.5 w-3.5 text-success" />
                  <span>Copied</span>
                {:else}
                  <Copy class="h-3.5 w-3.5" />
                  <span>Copy Markdown</span>
                {/if}
              </Button>

              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onclick={() => void handleDelete(report)}
                title="Delete bug report"
                aria-label={`Delete ${report.title}`}
                class="text-muted hover:text-danger"
              >
                <Trash2 class="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          <!-- Description -->
          <div class="rounded-lg border border-border/70 bg-bg/50 px-3 py-2.5 text-xs leading-relaxed text-fg whitespace-pre-wrap">
            {report.description}
          </div>

          <!-- Repro Steps & Expected vs Actual -->
          {#if report.reproSteps}
            <div class="space-y-1">
              <p class="text-[11px] font-semibold uppercase tracking-wider text-muted">
                Steps to Reproduce
              </p>
              <div class="rounded-lg border border-border/60 bg-surface-raised/60 px-3 py-2 text-xs text-fg whitespace-pre-wrap">
                {report.reproSteps}
              </div>
            </div>
          {/if}

          {#if report.expectedBehavior || report.actualBehavior}
            <div class="grid gap-3 md:grid-cols-2">
              <div class="space-y-1">
                <p class="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Expected Behavior
                </p>
                <div class="rounded-lg border border-border/60 bg-surface-raised/60 px-3 py-2 text-xs text-fg whitespace-pre-wrap min-h-[2.5rem]">
                  {report.expectedBehavior || '—'}
                </div>
              </div>
              <div class="space-y-1">
                <p class="text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Actual Behavior
                </p>
                <div class="rounded-lg border border-border/60 bg-surface-raised/60 px-3 py-2 text-xs text-fg whitespace-pre-wrap min-h-[2.5rem]">
                  {report.actualBehavior || '—'}
                </div>
              </div>
            </div>
          {/if}

          {#if report.githubIssueUrl}
            <div class="pt-1 text-xs">
              <a
                href={report.githubIssueUrl}
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <ExternalLink class="h-3 w-3" />
                <span>Linked GitHub Issue</span>
              </a>
            </div>
          {/if}
        </Card>
      {/each}
    </div>
  {/if}
</div>
