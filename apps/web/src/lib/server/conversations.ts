import {
  agentConversations,
  householdMembers,
  type AgentConversationVisibility,
  type MealPlanDb,
} from '@meal-plan/db'
import { and, asc, eq } from 'drizzle-orm'
import { publishConversationEvent } from '$lib/server/conversation-events'
import { ApiError, isUuid } from '$lib/server/http'

export type ConversationAccessMode = 'read' | 'post' | 'admin'

export interface ConversationAccessUser {
  id: string
  isAdmin: boolean
}

export async function isHouseholdOwner(
  db: MealPlanDb,
  householdId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ role: householdMembers.role })
    .from(householdMembers)
    .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.userId, userId)))
    .orderBy(asc(householdMembers.createdAt))
    .limit(1)
  return row?.role === 'owner'
}

export async function assertConversationAccess(
  db: MealPlanDb,
  params: {
    conversationId: string
    user: ConversationAccessUser
    householdId: string
    mode: ConversationAccessMode
  },
): Promise<typeof agentConversations.$inferSelect> {
  const [conversation] = await db
    .select()
    .from(agentConversations)
    .where(
      and(
        eq(agentConversations.id, params.conversationId),
        eq(agentConversations.householdId, params.householdId),
      ),
    )
    .limit(1)

  if (!conversation) throw new ApiError(404, 'Conversation not found')

  if (conversation.kind === 'background_job') {
    if (!params.user.isAdmin) throw new ApiError(404, 'Conversation not found')
    if (params.mode === 'post') {
      throw new ApiError(400, 'Background job traces are read-only.', {
        code: 'BACKGROUND_CONVERSATION',
      })
    }
    return conversation
  }

  const visibility: AgentConversationVisibility = conversation.visibility ?? 'private'
  const isCreator = conversation.userId === params.user.id

  if (visibility === 'private') {
    if (!isCreator) throw new ApiError(404, 'Conversation not found')
    return conversation
  }

  if (params.mode === 'admin' && !isCreator) {
    const owner = await isHouseholdOwner(db, params.householdId, params.user.id)
    if (!owner) {
      throw new ApiError(403, 'Only the thread creator or household owner can manage this family chat.', {
        code: 'FORBIDDEN',
      })
    }
  }

  return conversation
}

export async function resolveSenderProfile(
  db: MealPlanDb,
  householdId: string,
  userId: string,
  requestedMemberId?: string | null,
): Promise<{ memberId: string | null; displayName: string | null }> {
  if (requestedMemberId) {
    const [row] = await db
      .select({ id: householdMembers.id, displayName: householdMembers.displayName })
      .from(householdMembers)
      .where(and(eq(householdMembers.id, requestedMemberId), eq(householdMembers.householdId, householdId)))
      .limit(1)
    if (!row) throw new ApiError(404, 'Household member not found')
    return { memberId: row.id, displayName: row.displayName }
  }

  const [own] = await db
    .select({ id: householdMembers.id, displayName: householdMembers.displayName })
    .from(householdMembers)
    .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.userId, userId)))
    .orderBy(asc(householdMembers.createdAt))
    .limit(1)
  return { memberId: own?.id ?? null, displayName: own?.displayName ?? null }
}

export async function prepareConversationTurn(
  db: MealPlanDb,
  params: {
    user: ConversationAccessUser
    householdId: string
    agentId: string
    conversationId?: string | null
    visibility: AgentConversationVisibility
    message: string
    memberId?: string | null
    safeOverrides?: Record<string, unknown> | null
  },
): Promise<{
  conversationId: string | null
  visibility: AgentConversationVisibility
  sender: { memberId: string | null; displayName: string | null }
}> {
  let conversationId = params.conversationId ?? null
  let visibility: AgentConversationVisibility = params.visibility

  if (conversationId) {
    if (!isUuid(conversationId)) throw new ApiError(400, 'Invalid conversationId')
    const existing = await assertConversationAccess(db, {
      conversationId,
      user: params.user,
      householdId: params.householdId,
      mode: 'post',
    })
    visibility = existing.visibility ?? 'private'
    await db
      .update(agentConversations)
      .set({
        updatedAt: new Date(),
        ...(params.safeOverrides ? { sessionOverrides: params.safeOverrides } : {}),
      })
      .where(
        and(
          eq(agentConversations.id, conversationId),
          eq(agentConversations.householdId, params.householdId),
        ),
      )
  } else {
    const title =
      params.message.length > 64 ? `${params.message.slice(0, 61).trim()}...` : params.message
    const [created] = await db
      .insert(agentConversations)
      .values({
        householdId: params.householdId,
        userId: params.user.id,
        agentId: params.agentId,
        kind: 'user_chat',
        visibility: params.visibility,
        title,
        sessionOverrides: params.safeOverrides ?? {},
      })
      .returning({ id: agentConversations.id })
    conversationId = created?.id ?? null
  }

  const sender = await resolveSenderProfile(db, params.householdId, params.user.id, params.memberId)

  if (visibility === 'household' && conversationId) {
    publishConversationEvent({
      type: 'message_created',
      conversationId,
      senderUserId: params.user.id,
      senderMemberId: sender.memberId,
      senderDisplayName: sender.displayName,
      at: new Date().toISOString(),
    })
  }

  return { conversationId, visibility, sender }
}
