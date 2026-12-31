import { randomUUID } from 'node:crypto'
import {
  agentConversations,
  agentMessages,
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
  name?: string | null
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

export interface ResolvedSenderProfile {
  contextMemberId: string | null
  senderMemberId: string | null
  senderDisplayName: string | null
}

export async function resolveSenderProfile(
  db: MealPlanDb,
  householdId: string,
  user: { id: string; name?: string | null },
  requestedMemberId?: string | null,
): Promise<ResolvedSenderProfile> {
  const [own] = await db
    .select({ id: householdMembers.id, displayName: householdMembers.displayName })
    .from(householdMembers)
    .where(and(eq(householdMembers.householdId, householdId), eq(householdMembers.userId, user.id)))
    .orderBy(asc(householdMembers.createdAt))
    .limit(1)

  let contextMemberId: string | null = own?.id ?? null
  if (requestedMemberId) {
    const [requested] = await db
      .select({ id: householdMembers.id })
      .from(householdMembers)
      .where(and(eq(householdMembers.id, requestedMemberId), eq(householdMembers.householdId, householdId)))
      .limit(1)
    if (!requested) throw new ApiError(404, 'Household member not found')
    contextMemberId = requested.id
  }

  const fallbackName = user.name?.trim() || null
  return {
    contextMemberId,
    senderMemberId: own?.id ?? null,
    senderDisplayName: own?.displayName ?? fallbackName,
  }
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
    attachments?: unknown[]
    safeOverrides?: Record<string, unknown> | null
  },
): Promise<{
  conversationId: string | null
  visibility: AgentConversationVisibility
  sender: ResolvedSenderProfile
  userMessageAlreadyPersisted: boolean
  userMessageId: string | null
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
    const sender = await resolveSenderProfile(db, params.householdId, params.user, params.memberId)
    visibility = existing.visibility ?? 'private'
    const nonCreatorHousehold = existing.userId !== params.user.id
    const updatedRows = await db
      .update(agentConversations)
      .set({
        updatedAt: new Date(),
        ...(params.safeOverrides ? { sessionOverrides: params.safeOverrides } : {}),
      })
      .where(
        and(
          eq(agentConversations.id, conversationId),
          eq(agentConversations.householdId, params.householdId),
          ...(nonCreatorHousehold ? [eq(agentConversations.visibility, 'household')] : []),
        ),
      )
      .returning({ id: agentConversations.id, visibility: agentConversations.visibility })
    if (!updatedRows[0]) throw new ApiError(404, 'Conversation not found')
    visibility = updatedRows[0].visibility ?? visibility
    return await persistHouseholdUserTurn(db, {
      conversationId,
      visibility,
      sender,
      user: params.user,
      message: params.message,
      attachments: params.attachments,
    })
  }

  const sender = await resolveSenderProfile(db, params.householdId, params.user, params.memberId)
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

  return await persistHouseholdUserTurn(db, {
    conversationId,
    visibility,
    sender,
    user: params.user,
    message: params.message,
    attachments: params.attachments,
  })
}

async function persistHouseholdUserTurn(
  db: MealPlanDb,
  params: {
    conversationId: string | null
    visibility: AgentConversationVisibility
    sender: ResolvedSenderProfile
    user: ConversationAccessUser
    message: string
    attachments?: unknown[]
  },
): Promise<{
  conversationId: string | null
  visibility: AgentConversationVisibility
  sender: ResolvedSenderProfile
  userMessageAlreadyPersisted: boolean
  userMessageId: string | null
}> {
  const { conversationId, visibility, sender } = params
  let userMessageAlreadyPersisted = false
  let userMessageId: string | null = null
  const trimmedMessage = params.message.trim()
  if (visibility === 'household' && conversationId) {
    if (trimmedMessage.length > 0) {
      const normalizedAttachments = (params.attachments ?? [])
        .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
        .map((a) => ({
          ...(typeof a.mimeType === 'string' ? { mimeType: a.mimeType } : {}),
          ...(typeof a.filename === 'string' ? { filename: a.filename } : {}),
        }))
      userMessageId = randomUUID()
      await db.insert(agentMessages).values({
        id: userMessageId,
        conversationId,
        role: 'user',
        senderUserId: params.user.id,
        senderMemberId: sender.senderMemberId,
        senderDisplayName: sender.senderDisplayName,
        content: trimmedMessage,
        attachmentsJson: normalizedAttachments,
        createdAt: new Date(),
      })
      userMessageAlreadyPersisted = true
    }

    publishConversationEvent({
      type: 'message_created',
      conversationId,
      senderUserId: params.user.id,
      senderMemberId: sender.senderMemberId,
      senderDisplayName: sender.senderDisplayName,
      at: new Date().toISOString(),
    })
  }

  return { conversationId, visibility, sender, userMessageAlreadyPersisted, userMessageId }
}

export async function rollbackPersistedUserMessage(
  db: MealPlanDb,
  conversationId: string,
  userMessageId: string,
): Promise<void> {
  try {
    await db
      .delete(agentMessages)
      .where(
        and(
          eq(agentMessages.id, userMessageId),
          eq(agentMessages.conversationId, conversationId),
          eq(agentMessages.role, 'user'),
        ),
      )
  } catch {
    // ignore rollback failure so the original error is never masked
  }
}
