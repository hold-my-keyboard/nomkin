import type { RequestHandler } from './$types'
import { a1cLogs } from '@meal-plan/db'
import { and, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { ISO_DATE_RE, resolveDiabetesMember } from '$lib/server/diabetes'
import { ApiError, apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const CreateA1cLogSchema = z.object({
  memberId: z.string().uuid().optional(),
  a1cPct: z.number().min(3.0, 'A1C must be at least 3.0%').max(20.0, 'A1C must be at most 20.0%'),
  labDate: z.string().regex(ISO_DATE_RE, 'labDate must be YYYY-MM-DD'),
  labName: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const db = getDb()
    const member = await resolveDiabetesMember(
      db,
      householdId,
      user.id,
      url.searchParams.get('memberId'),
      { preferDiabetic: true },
    )

    const rows = await db
      .select()
      .from(a1cLogs)
      .where(and(eq(a1cLogs.householdId, householdId), eq(a1cLogs.memberId, member.id)))
      .orderBy(desc(a1cLogs.labDate))
      .limit(50)

    return apiOk({
      memberId: member.id,
      a1cLogs: rows,
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/a1c')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateA1cLogSchema)
    const db = getDb()

    const member = await resolveDiabetesMember(db, householdId, user.id, body.memberId, {
      preferDiabetic: false,
    })

    const [created] = await db
      .insert(a1cLogs)
      .values({
        householdId,
        memberId: member.id,
        labDate: body.labDate,
        a1cPct: Math.round(body.a1cPct * 100) / 100,
        labName: body.labName ?? null,
        notes: body.notes ?? null,
      })
      .returning()

    if (!created) {
      throw new ApiError(500, 'Failed to save A1C lab result')
    }

    return apiOk({ a1cLog: created }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/a1c')
  }
}
