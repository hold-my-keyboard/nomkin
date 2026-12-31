export type ConversationLiveEvent =
  | {
      type: 'message_created'
      conversationId: string
      senderUserId: string | null
      senderMemberId: string | null
      senderDisplayName: string | null
      at: string
    }
  | {
      type: 'turn_done'
      conversationId: string
      at: string
    }
  | {
      type: 'visibility_changed'
      conversationId: string
      visibility: 'private' | 'household'
      userId?: string | null
      at: string
    }
  | {
      type: 'deleted'
      conversationId: string
      householdId: string
      at?: string
    }

type Listener = (event: ConversationLiveEvent) => void

const listenersByConversation = new Map<string, Set<Listener>>()

export function subscribeConversationEvents(conversationId: string, listener: Listener): () => void {
  let set = listenersByConversation.get(conversationId)
  if (!set) {
    set = new Set()
    listenersByConversation.set(conversationId, set)
  }
  set.add(listener)
  return () => {
    const current = listenersByConversation.get(conversationId)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) listenersByConversation.delete(conversationId)
  }
}

export function publishConversationEvent(event: ConversationLiveEvent): void {
  const set = listenersByConversation.get(event.conversationId)
  if (!set || set.size === 0) return
  for (const listener of set) {
    try {
      listener(event)
    } catch {
      // Ignore closed subscriber errors
    }
  }
}
