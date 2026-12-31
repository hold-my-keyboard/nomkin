import type { RequestHandler } from './$types'
import { bugReports, householdMembers } from '@meal-plan/db'
import { and, eq } from 'drizzle-orm'
import { canManageBugReport, UpdateBugReportSchema } from '$lib/bug-reports'
import { requireHousehold, requireUser } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ApiError, apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'

async function resolveHouseholdRole(
  locals: App.Locals,
  householdId: string,
  userId: string,
): Promise<'owner' | 'adult' | 'child' | null> {
  if (locals.householdRole) return locals.householdRole
  const db = getDb()
  const [member] = await db
    .select({ role: householdMembers.role })
    .from(householdMembers)
    .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.userId, userId)))
    .limit(1)
  if (member?.role) {
    locals.householdRole = member.role
    return member.role
  }
  return null
}

const ADMIN_TRIAGE_STATUSES = new Set<string>(['triaged', 'exported', 'resolved'])

async function loadAuthorizedBugReport(locals: App.Locals, id: string | undefined) {
  if (!isUuid(id)) {
    throw new ApiError(400, 'Invalid bug report id', { code: 'INVALID_ID' })
  }

  const user = requireUser(locals)
  let householdId: string | null = null
  if (!user.isAdmin) {
    ;({ householdId } = await requireHousehold(locals))
  }
  const db = getDb()

  const [existing] = await db
    .select()
    .from(bugReports)
    .where(eq(bugReports.id, id))
    .limit(1)

  if (!existing) {
    throw new ApiError(404, 'Bug report not found', { code: 'NOT_FOUND' })
  }

  if (!user.isAdmin && existing.householdId !== householdId) {
    throw new ApiError(404, 'Bug report not found', { code: 'NOT_FOUND' })
  }

  const householdRole = householdId ? await resolveHouseholdRole(locals, householdId, user.id) : null
  const allowed = canManageBugReport(
    {
      userId: user.id,
      isAdmin: user.isAdmin,
      householdId,
      householdRole,
    },
    existing,
  )

  if (!allowed) {
    throw new ApiError(403, 'Only site admins, household owners, or the reporter can modify this bug report', {
      code: 'FORBIDDEN',
    })
  }

  return { db, existing, user }
}

export const PATCH: RequestHandler = async ({ locals, params, request }) => {
  try {
    const { db, existing, user } = await loadAuthorizedBugReport(locals, params.id)
    const body = await parseJsonBody(request, UpdateBugReportSchema)

    if (!user.isAdmin) {
      if (body.githubIssueUrl !== undefined) {
        throw new ApiError(403, 'Only site admins can update githubIssueUrl', {
          code: 'FORBIDDEN',
        })
      }
      if (
        body.status !== undefined &&
        (ADMIN_TRIAGE_STATUSES.has(body.status) || body.status !== existing.status)
      ) {
        throw new ApiError(403, 'Only site admins can change bug report status', {
          code: 'FORBIDDEN',
        })
      }
    }

    const patch: Partial<typeof bugReports.$inferInsert> = {
      updatedAt: new Date(),
    }
    if (body.status !== undefined) patch.status = body.status
    if (body.severity !== undefined) patch.severity = body.severity
    if (body.category !== undefined) patch.category = body.category
    if (body.githubIssueUrl !== undefined) patch.githubIssueUrl = body.githubIssueUrl
    if (body.title !== undefined) patch.title = body.title
    if (body.description !== undefined) patch.description = body.description
    if (body.reproSteps !== undefined) patch.reproSteps = body.reproSteps
    if (body.expectedBehavior !== undefined) patch.expectedBehavior = body.expectedBehavior
    if (body.actualBehavior !== undefined) patch.actualBehavior = body.actualBehavior

    const [updated] = await db
      .update(bugReports)
      .set(patch)
      .where(eq(bugReports.id, existing.id))
      .returning()

    if (!updated) {
      throw new ApiError(404, 'Bug report not found', { code: 'NOT_FOUND' })
    }

    return apiOk({ bugReport: updated })
  } catch (err) {
    return handleApiError(err, 'PATCH /api/bug-reports/[id]')
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  try {
    const { db, existing } = await loadAuthorizedBugReport(locals, params.id)

    await db.delete(bugReports).where(eq(bugReports.id, existing.id))

    return apiOk({ deleted: true, id: existing.id })
  } catch (err) {
    return handleApiError(err, 'DELETE /api/bug-reports/[id]')
  }
}
