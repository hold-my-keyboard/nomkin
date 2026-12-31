import { and, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import {
  agentConversations,
  bugReports,
  householdMembers,
  type BugReportCategory,
  type BugReportSeverity,
  type BugReportStatus,
} from '@meal-plan/db'
import { isUuid, type InMemoryAgentStore } from '../db'
import { getAppWideMemoryStore } from '../tools-app-wide'
import type { RegisteredTool, ToolExecutionContext } from './types'

export interface StoredBugReportRecord {
  id: string
  householdId: string
  reporterUserId: string | null
  reporterMemberId: string | null
  reporterDisplayName: string | null
  title: string
  description: string
  reproSteps: string | null
  expectedBehavior: string | null
  actualBehavior: string | null
  pageUrl: string | null
  severity: BugReportSeverity
  category: BugReportCategory
  status: BugReportStatus
  conversationId: string | null
  githubIssueUrl: string | null
  metadataJson: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

const bugReportMemStores = new WeakMap<InMemoryAgentStore, StoredBugReportRecord[]>()

export function getBugReportMemoryStore(mem: InMemoryAgentStore): StoredBugReportRecord[] {
  let list = bugReportMemStores.get(mem)
  if (!list) {
    list = []
    bugReportMemStores.set(mem, list)
  }
  return list
}

const SEVERITY_VALUES = ['low', 'medium', 'high', 'blocker'] as const
const CATEGORY_VALUES = ['ui', 'chat', 'data', 'sync', 'performance', 'other'] as const
const STATUS_VALUES = ['open', 'triaged', 'exported', 'resolved'] as const

const CreateBugReportArgsSchema = z.object({
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().min(1).max(10000),
  reproSteps: z.string().trim().min(1).max(10000).optional(),
  expectedBehavior: z.string().trim().min(1).max(4000).optional(),
  actualBehavior: z.string().trim().min(1).max(4000).optional(),
  pageUrl: z.string().trim().min(1).max(1000).optional(),
  severity: z.enum(SEVERITY_VALUES).default('medium'),
  category: z.enum(CATEGORY_VALUES).default('other'),
})

const ListBugReportsArgsSchema = z.object({
  status: z.enum(STATUS_VALUES).optional(),
  limit: z.number().int().min(1).max(50).default(15),
})

async function resolveReporterMember(
  ctx: ToolExecutionContext,
): Promise<{ id: string | null; displayName: string | null }> {
  return await ctx.dbRuntime.runSafe<{ id: string | null; displayName: string | null }>(
    async (db) => {
      if (!isUuid(ctx.householdId)) return { id: null, displayName: null }
      if (isUuid(ctx.userId)) {
        const [byUser] = await db
          .select({ id: householdMembers.id, displayName: householdMembers.displayName })
          .from(householdMembers)
          .where(and(eq(householdMembers.householdId, ctx.householdId), eq(householdMembers.userId, ctx.userId)))
          .limit(1)
        if (byUser) return { id: byUser.id, displayName: byUser.displayName ?? null }
      }
      if (isUuid(ctx.memberId)) {
        const [byMember] = await db
          .select({ id: householdMembers.id, displayName: householdMembers.displayName })
          .from(householdMembers)
          .where(and(eq(householdMembers.householdId, ctx.householdId), eq(householdMembers.id, ctx.memberId)))
          .limit(1)
        if (byMember) return { id: byMember.id, displayName: byMember.displayName ?? null }
      }
      return { id: null, displayName: null }
    },
    () => {
      const mem = getAppWideMemoryStore(ctx.dbRuntime.memory)
      const members = [...mem.householdMembers.values()].filter((m) => m.householdId === ctx.householdId)
      const byUser = ctx.userId ? members.find((m) => m.userId === ctx.userId) : undefined
      if (byUser) return { id: byUser.id, displayName: byUser.displayName ?? null }
      const byMember = ctx.memberId ? members.find((m) => m.id === ctx.memberId) : undefined
      if (byMember) return { id: byMember.id, displayName: byMember.displayName ?? null }
      return { id: null, displayName: null }
    },
  )
}

export const createBugReportTool: RegisteredTool = {
  name: 'create_bug_report',
  requiresHouseholdId: true,
  description: 'Save a structured bug report for the household to Admin Bug Reports.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Short bug summary (3 to 200 characters).' },
      description: { type: 'string', description: 'Clear description of the bug and context.' },
      reproSteps: { type: 'string', description: 'Optional steps to reproduce the issue.' },
      expectedBehavior: { type: 'string', description: 'Optional expected behavior.' },
      actualBehavior: { type: 'string', description: 'Optional actual behavior observed.' },
      pageUrl: { type: 'string', description: 'Optional app page or route where the issue happened.' },
      severity: {
        type: 'string',
        enum: [...SEVERITY_VALUES],
        description: 'Impact level: low, medium (default), high, or blocker.',
      },
      category: {
        type: 'string',
        enum: [...CATEGORY_VALUES],
        description: 'Area: ui, chat, data, sync, performance, or other (default).',
      },
    },
    required: ['title', 'description'],
  },
  async execute(rawArgs, ctx) {
    const args = CreateBugReportArgsSchema.parse(rawArgs ?? {})
    const householdId = ctx.householdId!
    const reporter = await resolveReporterMember(ctx)
    const reporterDisplayName = reporter.displayName
    const conversationId = isUuid(ctx.sessionId) ? ctx.sessionId : null
    const reporterUserId = isUuid(ctx.userId) ? ctx.userId : null
    const reporterMemberId = isUuid(reporter.id) ? reporter.id : null

    type CreateBugReportResult =
      | {
          ok: true
          bugReport: {
            id: string
            title: string
            severity: BugReportSeverity
            category: BugReportCategory
            status: BugReportStatus
            adminUrl: string
          }
        }
      | { ok: false; error: string }

    return await ctx.dbRuntime.runSafe<CreateBugReportResult>(
      async (db) => {
        if (!isUuid(householdId)) throw new Error('UUID_REQUIRED')
        let verifiedConversationId: string | null = null
        if (conversationId) {
          const [conv] = await db
            .select({ id: agentConversations.id })
            .from(agentConversations)
            .where(and(eq(agentConversations.id, conversationId), eq(agentConversations.householdId, householdId)))
            .limit(1)
          verifiedConversationId = conv?.id ?? null
        }
        const [inserted] = await db
          .insert(bugReports)
          .values({
            householdId,
            reporterUserId,
            reporterMemberId,
            reporterDisplayName,
            title: args.title,
            description: args.description,
            reproSteps: args.reproSteps ?? null,
            expectedBehavior: args.expectedBehavior ?? null,
            actualBehavior: args.actualBehavior ?? null,
            pageUrl: args.pageUrl ?? null,
            severity: args.severity,
            category: args.category,
            status: 'open',
            conversationId: verifiedConversationId,
          })
          .returning()
        if (!inserted) throw new Error('INSERT_FAILED')
        return {
          ok: true,
          bugReport: {
            id: inserted.id,
            title: inserted.title,
            severity: inserted.severity,
            category: inserted.category,
            status: inserted.status,
            adminUrl: '/admin/bugs',
          },
        }
      },
      () => ({
        ok: false,
        error: 'The database is unavailable, so no bug report was saved.',
      }),
    )
  },
}

export const listBugReportsTool: RegisteredTool = {
  name: 'list_bug_reports',
  requiresHouseholdId: true,
  description: 'List recent bug reports for the current household, optionally filtered by status.',
  parameters: {
    type: 'object',
    properties: {
      status: {
        type: 'string',
        enum: [...STATUS_VALUES],
        description: 'Optional status filter: open, triaged, exported, or resolved.',
      },
      limit: {
        type: 'number',
        description: 'Maximum reports to return (default 15, max 50).',
      },
    },
  },
  async execute(rawArgs, ctx) {
    const args = ListBugReportsArgsSchema.parse(rawArgs ?? {})
    const householdId = ctx.householdId!

    const items = await ctx.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(householdId)) throw new Error('UUID_REQUIRED')
        const conditions = [eq(bugReports.householdId, householdId)]
        if (args.status) {
          conditions.push(eq(bugReports.status, args.status))
        }
        const rows = await db
          .select()
          .from(bugReports)
          .where(and(...conditions))
          .orderBy(desc(bugReports.createdAt))
          .limit(args.limit)
        return rows.map((row) => ({
          id: row.id,
          title: row.title,
          description: row.description,
          reproSteps: row.reproSteps,
          expectedBehavior: row.expectedBehavior,
          actualBehavior: row.actualBehavior,
          pageUrl: row.pageUrl,
          severity: row.severity,
          category: row.category,
          status: row.status,
          reporterDisplayName: row.reporterDisplayName,
          conversationId: row.conversationId,
          githubIssueUrl: row.githubIssueUrl,
          createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
        }))
      },
      () => {
        const store = getBugReportMemoryStore(ctx.dbRuntime.memory)
        return [...store]
          .filter((r) => r.householdId === householdId && (!args.status || r.status === args.status))
          .reverse()
          .slice(0, args.limit)
          .map((row) => ({
            id: row.id,
            title: row.title,
            description: row.description,
            reproSteps: row.reproSteps,
            expectedBehavior: row.expectedBehavior,
            actualBehavior: row.actualBehavior,
            pageUrl: row.pageUrl,
            severity: row.severity,
            category: row.category,
            status: row.status,
            reporterDisplayName: row.reporterDisplayName,
            conversationId: row.conversationId,
            githubIssueUrl: row.githubIssueUrl,
            createdAt: row.createdAt,
          }))
      },
    )

    return {
      ok: true,
      count: items.length,
      bugReports: items,
      adminUrl: '/admin/bugs',
    }
  },
}

export const BUG_REPORT_TOOLS: Record<string, RegisteredTool> = {
  create_bug_report: createBugReportTool,
  list_bug_reports: listBugReportsTool,
}
