import { z } from 'zod'

export const BUG_REPORT_SEVERITIES = ['low', 'medium', 'high', 'blocker'] as const
export type BugReportSeverity = (typeof BUG_REPORT_SEVERITIES)[number]

export const BUG_REPORT_CATEGORIES = ['ui', 'chat', 'data', 'sync', 'performance', 'other'] as const
export type BugReportCategory = (typeof BUG_REPORT_CATEGORIES)[number]

export const BUG_REPORT_STATUSES = ['open', 'triaged', 'exported', 'resolved'] as const
export type BugReportStatus = (typeof BUG_REPORT_STATUSES)[number]

export const GITHUB_ISSUES_NEW_URL = 'https://github.com/hold-my-keyboard/nomkin/issues/new'
const MAX_GITHUB_BODY_CHARS = 6000

const optionalNullableText = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null))

const patchOptionalNullableText = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v && v.length > 0 ? v : null))

const optionalNullableUuid = z
  .union([z.string().uuid(), z.literal(''), z.null()])
  .optional()
  .transform((v) => (v && v.length > 0 ? v : null))

function isValidGitHubUrl(v: string): boolean {
  if (v === '') return true
  try {
    const parsed = new URL(v)
    return parsed.protocol === 'https:' && parsed.hostname === 'github.com'
  } catch {
    return false
  }
}

const patchOptionalNullableGitHubUrl = z
  .union([
    z
      .string()
      .trim()
      .max(1000)
      .refine(isValidGitHubUrl, 'Must be an https://github.com URL'),
    z.null(),
  ])
  .optional()
  .transform((v) => (v === undefined ? undefined : v && v.length > 0 ? v : null))

export const CreateBugReportSchema = z.object({
  title: z.string().trim().min(3, 'Title must be at least 3 characters').max(200),
  description: z.string().trim().min(5, 'Description must be at least 5 characters').max(10000),
  reproSteps: optionalNullableText(10000),
  expectedBehavior: optionalNullableText(4000),
  actualBehavior: optionalNullableText(4000),
  pageUrl: optionalNullableText(1000),
  severity: z.enum(BUG_REPORT_SEVERITIES).default('medium'),
  category: z.enum(BUG_REPORT_CATEGORIES).default('other'),
  conversationId: optionalNullableUuid,
  metadataJson: z.record(z.string(), z.unknown()).optional().default({}),
})

export const UpdateBugReportSchema = z
  .object({
    status: z.enum(BUG_REPORT_STATUSES).optional(),
    severity: z.enum(BUG_REPORT_SEVERITIES).optional(),
    category: z.enum(BUG_REPORT_CATEGORIES).optional(),
    githubIssueUrl: patchOptionalNullableGitHubUrl,
    title: z.string().trim().min(3, 'Title must be at least 3 characters').max(200).optional(),
    description: z.string().trim().min(5, 'Description must be at least 5 characters').max(10000).optional(),
    reproSteps: patchOptionalNullableText(10000),
    expectedBehavior: patchOptionalNullableText(4000),
    actualBehavior: patchOptionalNullableText(4000),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'At least one field must be provided to update',
  })

export interface BugReportActor {
  userId: string
  isAdmin: boolean
  householdId: string | null
  householdRole?: 'owner' | 'adult' | 'child' | null
}

export interface BugReportOwnership {
  householdId: string
  reporterUserId: string | null
}

export function canManageBugReport(actor: BugReportActor, report: BugReportOwnership): boolean {
  if (actor.isAdmin) return true
  if (!actor.householdId || report.householdId !== actor.householdId) return false
  if (actor.householdRole === 'owner') return true
  if (report.reporterUserId && report.reporterUserId === actor.userId) return true
  return false
}

export interface BugReportExportInput {
  id?: string
  title: string
  description: string
  reproSteps?: string | null
  expectedBehavior?: string | null
  actualBehavior?: string | null
  pageUrl?: string | null
  severity: BugReportSeverity
  category: BugReportCategory
  status?: BugReportStatus
  reporterDisplayName?: string | null
  createdAt?: string | Date | null
}

export function formatBugReportMarkdown(
  report: BugReportExportInput,
  options?: { includeReporter?: boolean },
): string {
  const includeReporter = options?.includeReporter ?? true
  const lines: string[] = [
    '## Summary',
    report.description.trim(),
    '',
    '### Context',
    `- **Severity:** ${report.severity}`,
    `- **Category:** ${report.category}`,
  ]

  if (report.status) {
    lines.push(`- **Status:** ${report.status}`)
  }
  if (includeReporter) {
    lines.push(`- **Reporter:** ${report.reporterDisplayName?.trim() || 'Unknown'}`)
  }
  if (report.pageUrl?.trim()) {
    lines.push(`- **Page URL:** ${report.pageUrl.trim()}`)
  }
  if (report.id) {
    lines.push(`- **Bug Report ID:** \`${report.id}\``)
  }
  if (report.createdAt) {
    const iso =
      report.createdAt instanceof Date ? report.createdAt.toISOString() : String(report.createdAt)
    lines.push(`- **Reported At:** ${iso}`)
  }

  if (report.reproSteps?.trim()) {
    lines.push('', '### Steps to Reproduce', report.reproSteps.trim())
  }
  if (report.expectedBehavior?.trim()) {
    lines.push('', '### Expected Behavior', report.expectedBehavior.trim())
  }
  if (report.actualBehavior?.trim()) {
    lines.push('', '### Actual Behavior', report.actualBehavior.trim())
  }

  return lines.join('\n')
}

export function buildGitHubIssueUrl(
  report: BugReportExportInput,
  baseUrl = GITHUB_ISSUES_NEW_URL,
): string {
  const rawBody = formatBugReportMarkdown(report, { includeReporter: false })
  const body =
    rawBody.length > MAX_GITHUB_BODY_CHARS
      ? `${rawBody.slice(0, MAX_GITHUB_BODY_CHARS - 20)}\n\n…(truncated)`
      : rawBody

  const params = new URLSearchParams({
    title: `[Bug] ${report.title.trim()}`,
    body,
  })
  return `${baseUrl}?${params.toString()}`
}
