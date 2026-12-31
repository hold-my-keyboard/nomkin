import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { agentConversations, agentMessages, householdMembers, type MealPlanDb } from '@meal-plan/db'
import {
  publishConversationEvent,
  subscribeConversationEvents,
  type ConversationLiveEvent,
} from '../src/lib/server/conversation-events'
import {
  assertConversationAccess,
  isHouseholdOwner,
  prepareConversationTurn,
  resolveSenderProfile,
  rollbackPersistedUserMessage,
} from '../src/lib/server/conversations'
import * as dbModule from '../src/lib/server/db'
import { ApiError } from '../src/lib/server/http'

let dbSpy: ReturnType<typeof spyOn> | null = null

function mockRouteDb(fakeDb: MealPlanDb): void {
  dbSpy?.mockRestore()
  dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fakeDb)
}

afterEach(() => {
  dbSpy?.mockRestore()
  dbSpy = null
})

type ConversationRow = typeof agentConversations.$inferSelect
type MemberRow = {
  id: string
  householdId: string
  userId: string | null
  role: string
  displayName: string
  createdAt: Date
}

function extractEqFilters(expr: unknown, out: Record<string, unknown> = {}): Record<string, unknown> {
  if (!expr || typeof expr !== 'object') return out
  const chunks = (expr as { queryChunks?: unknown[] }).queryChunks
  if (!Array.isArray(chunks)) return out

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i] as { name?: string; queryChunks?: unknown[]; value?: unknown } | undefined
    if (chunk?.queryChunks) {
      extractEqFilters(chunk, out)
      continue
    }
    if (chunk && typeof chunk.name === 'string') {
      const maybeParam = chunks[i + 2] as { value?: unknown } | undefined
      if (maybeParam && 'value' in maybeParam) {
        out[chunk.name] = maybeParam.value
      }
    }
  }
  return out
}

function createFakeDb(seed: {
  conversations: ConversationRow[]
  members: MemberRow[]
  messages?: Record<string, unknown>[]
}): MealPlanDb {
  const columnMap: Record<string, string> = {
    id: 'id',
    household_id: 'householdId',
    user_id: 'userId',
    conversation_id: 'conversationId',
    role: 'role',
  }
  const messages = seed.messages ?? []

  return {
    select() {
      let targetTable: unknown = null
      let filters: Record<string, unknown> = {}

      const chain = {
        from(table: unknown) {
          targetTable = table
          return chain
        },
        where(expr: unknown) {
          filters = extractEqFilters(expr)
          return chain
        },
        orderBy() {
          return chain
        },
        async limit(n: number) {
          const rows =
            targetTable === agentConversations
              ? seed.conversations
              : targetTable === householdMembers
                ? seed.members
                : []
          const matched = rows.filter((row) =>
            Object.entries(filters).every(([col, val]) => {
              const prop = columnMap[col] ?? col
              return (row as Record<string, unknown>)[prop] === val
            }),
          )
          return matched.slice(0, n)
        },
      }
      return chain
    },
    insert(table: unknown) {
      return {
        values(val: Record<string, unknown> | Record<string, unknown>[]) {
          const items = Array.isArray(val) ? val : [val]
          const inserted = items.map((item) => {
            if (table === agentConversations) {
              const row = {
                id: (item.id as string | undefined) ?? '99999999-9999-4999-8999-999999999999',
                memorySummary: null,
                createdAt: new Date(),
                updatedAt: new Date(),
                ...item,
              } as ConversationRow
              seed.conversations.push(row)
              return row
            }
            if (table === agentMessages) {
              const row = { id: `msg-${messages.length + 1}`, ...item }
              messages.push(row)
              return row
            }
            return item
          })
          return {
            async returning() {
              return inserted
            },
            then(resolve: (v: unknown) => void) {
              resolve(inserted)
            },
          }
        },
      }
    },
    update(table: unknown) {
      let patch: Record<string, unknown> = {}
      return {
        set(val: Record<string, unknown>) {
          patch = val
          return {
            where(expr: unknown) {
              const filters = extractEqFilters(expr)
              const rows = table === agentConversations ? seed.conversations : []
              const updated: ConversationRow[] = []
              for (const row of rows) {
                const match = Object.entries(filters).every(([col, val]) => {
                  const prop = columnMap[col] ?? col
                  return (row as Record<string, unknown>)[prop] === val
                })
                if (match) {
                  Object.assign(row, patch)
                  updated.push(row)
                }
              }
              return {
                async returning() {
                  return updated
                },
                then(resolve: (v: unknown) => void) {
                  resolve(updated)
                },
              }
            },
          }
        },
      }
    },
    delete(table: unknown) {
      return {
        where(expr: unknown) {
          const filters = extractEqFilters(expr)
          const rows: Record<string, unknown>[] =
            table === agentConversations
              ? (seed.conversations as unknown as Record<string, unknown>[])
              : table === agentMessages
                ? messages
                : []
          const removed: Record<string, unknown>[] = []
          for (let i = rows.length - 1; i >= 0; i--) {
            const row = rows[i]!
            const match = Object.entries(filters).every(([col, val]) => {
              const prop = columnMap[col] ?? col
              return row[prop] === val
            })
            if (match) {
              removed.push(row)
              rows.splice(i, 1)
            }
          }
          return {
            async returning() {
              return removed
            },
            then(resolve: (v: unknown) => void) {
              resolve(removed)
            },
          }
        },
      }
    },
  } as unknown as MealPlanDb
}

const HOUSEHOLD_A = '11111111-1111-4111-8111-111111111111'
const HOUSEHOLD_B = '22222222-2222-4222-8222-222222222222'
const USER_CREATOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const USER_MEMBER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const USER_OWNER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const USER_OUTSIDER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

function makeConversation(partial: Partial<ConversationRow> = {}): ConversationRow {
  const now = new Date('2026-12-30T12:00:00.000Z')
  return {
    id: '99999999-9999-4999-8999-999999999991',
    householdId: HOUSEHOLD_A,
    userId: USER_CREATOR,
    agentId: 'kitchen-chat',
    kind: 'user_chat',
    visibility: 'private',
    title: 'Test Thread',
    memorySummary: null,
    sessionOverrides: {},
    createdAt: now,
    updatedAt: now,
    ...partial,
  }
}

async function expectApiError(promise: Promise<unknown>, status: number, code?: string) {
  try {
    await promise
    throw new Error(`Expected ApiError(${status}) but promise resolved`)
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError)
    const apiErr = err as ApiError
    expect(apiErr.status).toBe(status)
    if (code) expect(apiErr.code).toBe(code)
  }
}

describe('Shared Family Chat — access control', () => {
  const privateThread = makeConversation({
    id: '99999999-9999-4999-8999-999999999991',
    visibility: 'private',
  })
  const familyThread = makeConversation({
    id: '99999999-9999-4999-8999-999999999992',
    visibility: 'household',
  })
  const backgroundTrace = makeConversation({
    id: '99999999-9999-4999-8999-999999999993',
    kind: 'background_job',
    visibility: 'private',
  })

  const db = createFakeDb({
    conversations: [privateThread, familyThread, backgroundTrace],
    members: [
      {
        id: 'm1',
        householdId: HOUSEHOLD_A,
        userId: USER_CREATOR,
        role: 'adult',
        displayName: 'Rah Rah',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
      {
        id: 'm2',
        householdId: HOUSEHOLD_A,
        userId: USER_MEMBER,
        role: 'adult',
        displayName: 'Bill',
        createdAt: new Date('2026-01-02T00:00:00Z'),
      },
      {
        id: 'm3',
        householdId: HOUSEHOLD_A,
        userId: USER_OWNER,
        role: 'owner',
        displayName: 'Aaron',
        createdAt: new Date('2026-01-03T00:00:00Z'),
      },
      {
        id: 'm4',
        householdId: HOUSEHOLD_B,
        userId: USER_OUTSIDER,
        role: 'owner',
        displayName: 'Outsider',
        createdAt: new Date('2026-01-04T00:00:00Z'),
      },
    ],
  })

  test('private thread returns 404 for another household member (including owner and site admin)', async () => {
    for (const mode of ['read', 'post', 'admin'] as const) {
      await expectApiError(
        assertConversationAccess(db, {
          conversationId: privateThread.id,
          user: { id: USER_MEMBER, isAdmin: false },
          householdId: HOUSEHOLD_A,
          mode,
        }),
        404,
      )
      await expectApiError(
        assertConversationAccess(db, {
          conversationId: privateThread.id,
          user: { id: USER_OWNER, isAdmin: true },
          householdId: HOUSEHOLD_A,
          mode,
        }),
        404,
      )
    }

    const own = await assertConversationAccess(db, {
      conversationId: privateThread.id,
      user: { id: USER_CREATOR, isAdmin: false },
      householdId: HOUSEHOLD_A,
      mode: 'admin',
    })
    expect(own.id).toBe(privateThread.id)
  })

  test('household thread is readable and postable by another household member', async () => {
    const readRes = await assertConversationAccess(db, {
      conversationId: familyThread.id,
      user: { id: USER_MEMBER, isAdmin: false },
      householdId: HOUSEHOLD_A,
      mode: 'read',
    })
    expect(readRes.id).toBe(familyThread.id)

    const postRes = await assertConversationAccess(db, {
      conversationId: familyThread.id,
      user: { id: USER_MEMBER, isAdmin: false },
      householdId: HOUSEHOLD_A,
      mode: 'post',
    })
    expect(postRes.id).toBe(familyThread.id)
  })

  test('household thread returns 404 for a user in another household', async () => {
    for (const mode of ['read', 'post', 'admin'] as const) {
      await expectApiError(
        assertConversationAccess(db, {
          conversationId: familyThread.id,
          user: { id: USER_OUTSIDER, isAdmin: false },
          householdId: HOUSEHOLD_B,
          mode,
        }),
        404,
      )
    }
  })

  test('non-owner household member gets 403 for mode admin on another member household thread', async () => {
    await expectApiError(
      assertConversationAccess(db, {
        conversationId: familyThread.id,
        user: { id: USER_MEMBER, isAdmin: false },
        householdId: HOUSEHOLD_A,
        mode: 'admin',
      }),
      403,
      'FORBIDDEN',
    )
  })

  test('household owner and thread creator are allowed mode admin on household thread', async () => {
    expect(await isHouseholdOwner(db, HOUSEHOLD_A, USER_OWNER)).toBe(true)
    expect(await isHouseholdOwner(db, HOUSEHOLD_A, USER_MEMBER)).toBe(false)

    const asOwner = await assertConversationAccess(db, {
      conversationId: familyThread.id,
      user: { id: USER_OWNER, isAdmin: false },
      householdId: HOUSEHOLD_A,
      mode: 'admin',
    })
    expect(asOwner.id).toBe(familyThread.id)

    const asCreator = await assertConversationAccess(db, {
      conversationId: familyThread.id,
      user: { id: USER_CREATOR, isAdmin: false },
      householdId: HOUSEHOLD_A,
      mode: 'admin',
    })
    expect(asCreator.id).toBe(familyThread.id)
  })

  test('background_job traces remain site-admin-only and read-only', async () => {
    await expectApiError(
      assertConversationAccess(db, {
        conversationId: backgroundTrace.id,
        user: { id: USER_CREATOR, isAdmin: false },
        householdId: HOUSEHOLD_A,
        mode: 'read',
      }),
      404,
    )

    const trace = await assertConversationAccess(db, {
      conversationId: backgroundTrace.id,
      user: { id: USER_OWNER, isAdmin: true },
      householdId: HOUSEHOLD_A,
      mode: 'read',
    })
    expect(trace.id).toBe(backgroundTrace.id)

    await expectApiError(
      assertConversationAccess(db, {
        conversationId: backgroundTrace.id,
        user: { id: USER_OWNER, isAdmin: true },
        householdId: HOUSEHOLD_A,
        mode: 'post',
      }),
      400,
      'BACKGROUND_CONVERSATION',
    )
  })
})

describe('Shared Family Chat — live event bus', () => {
  test('delivers events to matching subscribers, isolates other threads, and stops after unsubscribe', () => {
    const convA = '10000000-0000-4000-8000-000000000001'
    const convB = '10000000-0000-4000-8000-000000000002'
    const receivedA: ConversationLiveEvent[] = []
    const receivedB: ConversationLiveEvent[] = []

    const unsubA = subscribeConversationEvents(convA, (e) => receivedA.push(e))
    const unsubThrowing = subscribeConversationEvents(convA, () => {
      throw new Error('closed subscriber')
    })
    const unsubB = subscribeConversationEvents(convB, (e) => receivedB.push(e))

    const msgEvent: ConversationLiveEvent = {
      type: 'message_created',
      conversationId: convA,
      senderUserId: USER_CREATOR,
      senderMemberId: 'm1',
      senderDisplayName: 'Rah Rah',
      at: '2026-12-30T12:00:00.000Z',
    }
    const visEvent: ConversationLiveEvent = {
      type: 'visibility_changed',
      conversationId: convA,
      visibility: 'private',
      at: '2026-12-30T12:00:01.000Z',
    }
    const doneEvent: ConversationLiveEvent = {
      type: 'turn_done',
      conversationId: convA,
      at: '2026-12-30T12:00:02.000Z',
    }

    publishConversationEvent(msgEvent)
    publishConversationEvent(visEvent)
    expect(receivedA).toEqual([msgEvent, visEvent])
    expect(receivedB).toEqual([])

    unsubA()
    unsubThrowing()
    unsubB()

    publishConversationEvent(doneEvent)
    expect(receivedA).toEqual([msgEvent, visEvent])
  })
})

describe('Shared Family Chat — PR #25 regression fixes', () => {
  const members: MemberRow[] = [
    {
      id: 'm1',
      householdId: HOUSEHOLD_A,
      userId: USER_CREATOR,
      role: 'adult',
      displayName: 'Rah Rah',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    },
    {
      id: 'm2',
      householdId: HOUSEHOLD_A,
      userId: USER_MEMBER,
      role: 'adult',
      displayName: 'Bill',
      createdAt: new Date('2026-01-02T00:00:00Z'),
    },
    {
      id: 'm3',
      householdId: HOUSEHOLD_A,
      userId: USER_OWNER,
      role: 'owner',
      displayName: 'Aaron',
      createdAt: new Date('2026-01-03T00:00:00Z'),
    },
  ]

  test('resolveSenderProfile separates contextMemberId from authenticated speaker identity', async () => {
    const db = createFakeDb({ conversations: [], members })

    // USER_MEMBER tries to pass USER_CREATOR's memberId ("m1") as requestedMemberId
    const resolved = await resolveSenderProfile(
      db,
      HOUSEHOLD_A,
      { id: USER_MEMBER, name: 'Bill Fallback' },
      'm1',
    )
    expect(resolved.contextMemberId).toBe('m1')
    expect(resolved.senderMemberId).toBe('m2')
    expect(resolved.senderDisplayName).toBe('Bill')

    // User with no linked household_members row falls back to user.name
    const unlinked = await resolveSenderProfile(
      db,
      HOUSEHOLD_A,
      { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', name: 'Guest User' },
      'm1',
    )
    expect(unlinked.contextMemberId).toBe('m1')
    expect(unlinked.senderMemberId).toBeNull()
    expect(unlinked.senderDisplayName).toBe('Guest User')

    // Invalid/foreign requestedMemberId still throws 404
    await expectApiError(
      resolveSenderProfile(db, HOUSEHOLD_A, { id: USER_MEMBER, name: 'Bill' }, 'nonexistent'),
      404,
    )
  })

  test('prepareConversationTurn persists user message before publishing message_created for household threads', async () => {
    const conv = makeConversation({
      id: '99999999-9999-4999-8999-999999999995',
      visibility: 'household',
    })
    const messages: Record<string, unknown>[] = []
    const db = createFakeDb({ conversations: [conv], members, messages })

    let messagesCountAtEventTime = -1
    const receivedEvents: ConversationLiveEvent[] = []
    const unsub = subscribeConversationEvents(conv.id, (event) => {
      receivedEvents.push(event)
      messagesCountAtEventTime = messages.length
    })

    try {
      const result = await prepareConversationTurn(db, {
        user: { id: USER_MEMBER, isAdmin: false, name: 'Bill' },
        householdId: HOUSEHOLD_A,
        agentId: 'kitchen-chat',
        conversationId: conv.id,
        visibility: 'household',
        message: 'What is for dinner?',
        memberId: 'm1', // context member differs from speaker
      })

      expect(result.userMessageAlreadyPersisted).toBe(true)
      expect(result.sender).toEqual({
        contextMemberId: 'm1',
        senderMemberId: 'm2',
        senderDisplayName: 'Bill',
      })
      expect(messagesCountAtEventTime).toBe(1)
      expect(messages).toHaveLength(1)
      expect(messages[0]?.content).toBe('What is for dinner?')
      expect(messages[0]?.senderUserId).toBe(USER_MEMBER)
      expect(messages[0]?.senderMemberId).toBe('m2')
      expect(messages[0]?.senderDisplayName).toBe('Bill')
      expect(receivedEvents[0]?.type).toBe('message_created')
    } finally {
      unsub()
    }
  })

  test('PATCH /api/ai/conversations/[id] rejects background_job even when visibility is provided', async () => {
    const trace = makeConversation({
      id: '99999999-9999-4999-8999-999999999996',
      kind: 'background_job',
      visibility: 'private',
    })
    mockRouteDb(createFakeDb({ conversations: [trace], members }))
    const route = await import('../src/routes/api/ai/conversations/[id]/+server')

    const res = await route.PATCH({
      locals: {
        user: { id: USER_OWNER, email: 'owner@test.local', name: 'Aaron', isAdmin: true },
        householdId: HOUSEHOLD_A,
      },
      params: { id: trace.id },
      request: new Request(`http://localhost/api/ai/conversations/${trace.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ visibility: 'household' }),
      }),
    } as never)

    expect(res.status).toBe(400)
    const body = (await res.json()) as { code?: string }
    expect(body.code).toBe('BACKGROUND_CONVERSATION')
  })

  test('DELETE /api/ai/conversations/[id] publishes deleted event for household threads', async () => {
    const householdConv = makeConversation({
      id: '99999999-9999-4999-8999-999999999997',
      visibility: 'household',
    })
    mockRouteDb(createFakeDb({ conversations: [householdConv], members }))
    const route = await import('../src/routes/api/ai/conversations/[id]/+server')

    const events: ConversationLiveEvent[] = []
    const unsub = subscribeConversationEvents(householdConv.id, (e) => events.push(e))

    try {
      const res = await route.DELETE({
        locals: {
          user: { id: USER_OWNER, email: 'owner@test.local', name: 'Aaron', isAdmin: false },
          householdId: HOUSEHOLD_A,
        },
        params: { id: householdConv.id },
      } as never)

      expect(res.status).toBe(200)
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        type: 'deleted',
        conversationId: householdConv.id,
        householdId: HOUSEHOLD_A,
      })
    } finally {
      unsub()
    }
  })

  test('rollbackPersistedUserMessage removes only the matching user message and swallows db errors', async () => {
    const conv = makeConversation({
      id: '99999999-9999-4999-8999-999999999998',
      visibility: 'household',
    })
    const messages: Record<string, unknown>[] = [
      { id: 'msg-assistant', conversationId: conv.id, role: 'assistant', content: 'Earlier reply' },
    ]
    const db = createFakeDb({ conversations: [conv], members, messages })

    const prepared = await prepareConversationTurn(db, {
      user: { id: USER_MEMBER, isAdmin: false, name: 'Bill' },
      householdId: HOUSEHOLD_A,
      agentId: 'kitchen-chat',
      conversationId: conv.id,
      visibility: 'household',
      message: 'Will this roll back?',
    })
    expect(prepared.userMessageAlreadyPersisted).toBe(true)
    expect(prepared.userMessageId).toBeTruthy()
    expect(messages).toHaveLength(2)

    // Wrong conversation or non-user role must not be deleted
    await rollbackPersistedUserMessage(db, '00000000-0000-4000-8000-000000000000', prepared.userMessageId!)
    await rollbackPersistedUserMessage(db, conv.id, 'msg-assistant')
    expect(messages).toHaveLength(2)

    // Matching user message is deleted while assistant message stays
    await rollbackPersistedUserMessage(db, conv.id, prepared.userMessageId!)
    expect(messages).toHaveLength(1)
    expect(messages[0]?.id).toBe('msg-assistant')

    // DB errors during rollback are swallowed so the original error is never masked
    const throwingDb = {
      delete() {
        return {
          where() {
            return Promise.reject(new Error('db unavailable'))
          },
        }
      },
    } as unknown as MealPlanDb
    await expect(rollbackPersistedUserMessage(throwingDb, conv.id, 'msg-any')).resolves.toBeUndefined()
  })
})
