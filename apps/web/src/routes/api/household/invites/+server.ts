import type { RequestHandler } from './$types'
import { householdInvites, householdMembers, households } from '@meal-plan/db'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { createSignedInviteToken, requireHousehold, requireHouseholdAdmin } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { getAppUrl } from '$lib/server/env'
import { ApiError, apiOk, handleApiError, isUuid, parseOptionalJsonBody } from '$lib/server/http'
import { sendInviteEmailIfConfigured } from '$lib/server/smtp'

const CreateInviteSchema = z.object({
  email: z.string().trim().email().nullable().optional(),
  memberId: z.string().uuid().nullable().optional(),
  expiresInDays: z.number().int().min(1).max(60).optional(),
  expiresInHours: z.number().int().min(1).max(60 * 24).optional(),
})

export const GET: RequestHandler = async ({ locals, request }) => {
  try {
    const { householdId } = await requireHousehold(locals)
    const invites = await getDb()
      .select()
      .from(householdInvites)
      .where(eq(householdInvites.householdId, householdId))
      .orderBy(desc(householdInvites.createdAt))

    const appUrl = getAppUrl(request)
    return apiOk({
      invites: invites.map((inv) => ({
        ...inv,
        inviteUrl: `${appUrl}/invite/${inv.token}`,
      })),
    })
  } catch (err) {
    return handleApiError(err, 'GET /api/household/invites')
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const { user, householdId } = await requireHouseholdAdmin(locals)
    const body = await parseOptionalJsonBody(request, CreateInviteSchema)
    const db = getDb()

    const [household] = await db
      .select()
      .from(households)
      .where(eq(households.id, householdId))
      .limit(1)

    if (!household) throw new ApiError(404, 'Household not found')

    const normalizedEmail = body.email ? body.email.toLowerCase() : null
    let linkedMemberId: string | null = body.memberId ?? null

    if (linkedMemberId) {
      if (!isUuid(linkedMemberId)) throw new ApiError(400, 'Invalid memberId')
      const [member] = await db
        .select({ id: householdMembers.id })
        .from(householdMembers)
        .where(
          and(eq(householdMembers.id, linkedMemberId), eq(householdMembers.householdId, householdId)),
        )
        .limit(1)
      if (!member) throw new ApiError(404, 'Specified household member not found')
    } else if (normalizedEmail) {
      const [pendingMember] = await db
        .select({ id: householdMembers.id })
        .from(householdMembers)
        .where(
          and(
            eq(householdMembers.householdId, householdId),
            isNull(householdMembers.userId),
            sql`lower(${householdMembers.pendingEmail}) = ${normalizedEmail}`,
          ),
        )
        .limit(1)
      if (pendingMember) linkedMemberId = pendingMember.id
    }

    const token = createSignedInviteToken()
    const ttlMs = body.expiresInHours
      ? body.expiresInHours * 60 * 60 * 1000
      : (body.expiresInDays ?? 14) * 24 * 60 * 60 * 1000
    const expiresAt = new Date(Date.now() + ttlMs)

    const [invite] = await db
      .insert(householdInvites)
      .values({
        householdId,
        memberId: linkedMemberId,
        email: normalizedEmail,
        token,
        expiresAt,
        createdByUserId: user.id,
      })
      .returning()

    const inviteUrl = `${getAppUrl(request)}/invite/${token}`
    const emailResult = await sendInviteEmailIfConfigured({
      to: normalizedEmail,
      householdName: household.name,
      inviterName: user.name,
      inviteUrl,
    })

    return apiOk(
      {
        invite: { ...invite, url: inviteUrl, inviteUrl },
        url: inviteUrl,
        inviteUrl,
        token,
        emailSent: emailResult.emailSent,
        emailNote: emailResult.emailNote,
      },
      201,
    )
  } catch (err) {
    return handleApiError(err, 'POST /api/household/invites')
  }
}
