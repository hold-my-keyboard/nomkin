import type { RequestHandler } from './$types'
import { bugReports, householdMembers, type BugReportStatus } from '@meal-plan/db'
import { and, desc, eq, type SQL } from 'drizzle-orm'
import {
  BUG_REPORT_STATUSES,
  CreateBugReportSchema,
} from '$lib/bug-reports'
import { requireHousehold, requireUser } from '$lib/server/auth'
import { assertConversationAccess } from '$lib/server/conversations'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

function parseStatusFilter(raw: string | null): BugReportStatus | null {
  if (!raw || !raw.trim()) return null
  const normalized = raw.trim().toLowerCase()
  if ((BUG_REPORT_STATUSES as readonly string[]).includes(normalized)) {
    return normalized as BugReportStatus
  }
  throw new ApiError(400, `Invalid status filter "${raw}"`, { code: 'INVALID_STATUS' })
}

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const user = requireUser(locals)
    const includeAll = user.isAdmin && url.searchParams.get('all') === '1'
    let householdId: string | null = null
    if (!includeAll) {
      ;({ householdId } = await requireHousehold(locals))
    }
    const statusFilter = parseStatusFilter(url.searchParams.get('status'))
    const db = getDb()

    const conds: SQL[] = []
    if (!includeAll && householdId) {
      conds.push(eq(bugReports.householdId, householdId))
    }
    if (statusFilter) {
      conds.push(eq(bugReports.status, statusFilter))
    }

    const rows =
      conds.length > 0
        ? await db
            .select()
            .from(bugReports)
            .where(and(...conds))
            .orderBy(desc(bugReports.createdAt))
        : await db
            .select()
            .from(bugReports)
            .orderBy(desc(bugReports.createdAt))

    return apiOk({ bugReports: rows })
  } catch (err) {
    return handleApiError(err, 'GET /api/bug-reports')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateBugReportSchema)
    const db = getDb()

    if (body.conversationId) {
      await assertConversationAccess(db, {
        conversationId: body.conversationId,
        user,
        householdId,
        mode: 'read',
      })
    }

    const [member] = await db
      .select({
        id: householdMembers.id,
        displayName: householdMembers.displayName,
      })
      .from(householdMembers)
      .where(
        and(
          eq(householdMembers.householdId, householdId),
          eq(householdMembers.userId, user.id),
        ),
      )
      .limit(1)

    const reporterDisplayName = member?.displayName?.trim() || user.name?.trim() || user.email

    const [created] = await db
      .insert(bugReports)
      .values({
        householdId,
        reporterUserId: user.id,
        reporterMemberId: member?.id ?? null,
        reporterDisplayName,
        title: body.title,
        description: body.description,
        reproSteps: body.reproSteps,
        expectedBehavior: body.expectedBehavior,
        actualBehavior: body.actualBehavior,
        pageUrl: body.pageUrl,
        severity: body.severity,
        category: body.category,
        status: 'open',
        conversationId: body.conversationId,
        metadataJson: body.metadataJson,
      })
      .returning()

    if (!created) {
      throw new ApiError(500, 'Failed to create bug report')
    }

    return apiOk({ bugReport: created }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/bug-reports')
  }
}
