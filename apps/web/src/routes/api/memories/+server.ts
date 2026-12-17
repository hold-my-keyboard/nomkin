import type { RequestHandler } from './$types'
import { memberAiMemories } from '@meal-plan/db'
import { and, desc, eq, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { resolveMemberForHousehold } from '$lib/server/food-logs'
import { apiOk, handleApiError, parseJsonBody } from '$lib/server/http'

const CreateMemorySchema = z.object({
  memberId: z.string().uuid().nullable().optional(),
  category: z
    .enum(['preference', 'allergy_note', 'schedule', 'equipment', 'goal_context', 'favorite_food'])
    .default('preference'),
  fact: z.string().trim().min(2).max(280),
})

export const GET: RequestHandler = async ({ locals, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const member = await resolveMemberForHousehold(householdId, user.id, url.searchParams.get('memberId') ?? undefined)
    const db = getDb()

    const rows = await db
      .select()
      .from(memberAiMemories)
      .where(
        and(
          eq(memberAiMemories.householdId, householdId),
          eq(memberAiMemories.active, true),
          or(isNull(memberAiMemories.memberId), eq(memberAiMemories.memberId, member.id)),
        ),
      )
      .orderBy(desc(memberAiMemories.updatedAt))
      .limit(50)

    return apiOk({ memberId: member.id, memories: rows })
  } catch (err) {
    return handleApiError(err, 'GET /api/memories')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    const body = await parseJsonBody(request, CreateMemorySchema)
    const member =
      body.memberId === null
        ? null
        : await resolveMemberForHousehold(householdId, user.id, body.memberId ?? undefined)
    const db = getDb()

    const [memory] = await db
      .insert(memberAiMemories)
      .values({
        householdId,
        memberId: member ? member.id : null,
        category: body.category,
        fact: body.fact,
        source: 'user',
        active: true,
      })
      .returning()

    return apiOk({ memory }, 201)
  } catch (err) {
    return handleApiError(err, 'POST /api/memories')
  }
}
