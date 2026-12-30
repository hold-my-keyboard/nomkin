import { describe, expect, test } from 'bun:test'
import { agentConversations, householdMembers, type MealPlanDb } from '@meal-plan/db'
import {
  publishConversationEvent,
  subscribeConversationEvents,
  type ConversationLiveEvent,
} from '../src/lib/server/conversation-events'
import { assertConversationAccess, isHouseholdOwner } from '../src/lib/server/conversations'
import { ApiError } from '../src/lib/server/http'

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

function createFakeDb(seed: { conversations: ConversationRow[]; members: MemberRow[] }): MealPlanDb {
  const columnMap: Record<string, string> = {
    id: 'id',
    household_id: 'householdId',
    user_id: 'userId',
  }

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
