import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { familyMessages, householdMembers, type MealPlanDb } from '@meal-plan/db'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import * as dbModule from '../src/lib/server/db'
import * as familyMessageIdRoute from '../src/routes/api/family-messages/[id]/+server'
import * as familyMessagesRoute from '../src/routes/api/family-messages/+server'

type FamilyMessageRow = typeof familyMessages.$inferSelect

const HH_ID = '11111111-1111-4111-8111-111111111111'
const USER_ALICE = '22222222-2222-4222-8222-222222222221'
const USER_BOB = '22222222-2222-4222-8222-222222222222'
const MEMBER_ALICE = '33333333-3333-4333-8333-333333333331'
const MEMBER_BOB = '33333333-3333-4333-8333-333333333332'
const MEMBER_CAROL = '33333333-3333-4333-8333-333333333333'

let dbSpy: ReturnType<typeof spyOn> | null = null
let activeSqlite: Database | null = null

afterEach(() => {
  dbSpy?.mockRestore()
  dbSpy = null
  activeSqlite?.close()
  activeSqlite = null
})

function setupMockFamilyMessagesDb(seedRows: FamilyMessageRow[]): void {
  const sqlite = new Database(':memory:')
  activeSqlite = sqlite
  sqlite.exec(`
    CREATE TABLE family_messages (
      id TEXT PRIMARY KEY,
      household_id TEXT NOT NULL,
      from_member_id TEXT,
      to_member_id TEXT,
      from_user_id TEXT,
      sender_kind TEXT NOT NULL,
      category TEXT NOT NULL,
      body TEXT NOT NULL,
      linked_href TEXT,
      read_at TEXT,
      created_at INTEGER NOT NULL
    )
  `)

  const insert = sqlite.prepare(
    `INSERT INTO family_messages (id, household_id, from_member_id, to_member_id, from_user_id, sender_kind, category, body, linked_href, read_at, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
  )
  for (const row of seedRows) {
    insert.run(
      row.id,
      row.householdId,
      row.fromMemberId,
      row.toMemberId,
      row.fromUserId,
      row.senderKind,
      row.category,
      row.body,
      row.linkedHref,
      row.readAt ? row.readAt.toISOString() : null,
      row.createdAt.getTime(),
    )
  }

  const members = [
    { id: MEMBER_ALICE, householdId: HH_ID, userId: USER_ALICE, displayName: 'Alice', role: 'adult' as const },
    { id: MEMBER_BOB, householdId: HH_ID, userId: USER_BOB, displayName: 'Bob', role: 'owner' as const },
    { id: MEMBER_CAROL, householdId: HH_ID, userId: null, displayName: 'Carol', role: 'adult' as const },
  ]

  const dialect = new PgDialect()
  const fakeDb = {
    select() {
      let targetTable: unknown = null
      let whereExpr: SQL | undefined
      const runFamilyMessageQuery = (limitCount?: number): FamilyMessageRow[] => {
        if (!whereExpr) return []
        const query = dialect.sqlToQuery(whereExpr)
        const sqliteSql = query.sql.replace(/\$(\d+)/g, '?$1')
        const limitSql = typeof limitCount === 'number' ? ` LIMIT ${limitCount}` : ''
        const ids = (
          sqlite
            .query(`SELECT id FROM family_messages WHERE ${sqliteSql} ORDER BY created_at DESC${limitSql}`)
            .all(...(query.params as string[])) as Array<{ id: string }>
        ).map((r) => r.id)
        return ids.map((id) => seedRows.find((r) => r.id === id)!).filter(Boolean)
      }

      const chain = {
        from(table: unknown) {
          targetTable = table
          return chain
        },
        where(expr: SQL | undefined) {
          whereExpr = expr
          return chain
        },
        orderBy() {
          if (targetTable === householdMembers) {
            return Object.assign(Promise.resolve(members), {
              limit: async (n: number) => {
                if (!whereExpr) return members.slice(0, n)
                const query = dialect.sqlToQuery(whereExpr)
                const userParam = query.params.find((p) => p === USER_ALICE || p === USER_BOB)
                const filtered = userParam ? members.filter((m) => m.userId === userParam) : members
                return filtered.slice(0, n)
              },
            })
          }
          return chain
        },
        async limit(n: number) {
          if (targetTable === familyMessages) {
            return runFamilyMessageQuery(n)
          }
          return []
        },
      }
      return chain
    },
    delete() {
      return {
        where() {
          return {
            async returning() {
              return [{ id: 'should-not-delete' }]
            },
          }
        },
      }
    },
  } as unknown as MealPlanDb

  dbSpy?.mockRestore()
  dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fakeDb)
}

function makeAliceLocals() {
  return {
    user: { id: USER_ALICE, email: 'alice@example.com', name: 'Alice', isAdmin: false, avatarUrl: null, themePreference: null },
    sessionId: 'sess-alice',
    householdId: HH_ID,
    householdRole: 'adult' as const,
  }
}

describe('GET /api/family-messages and [id] sender scoping', () => {
  test('GET hides another user DM sent while caller profile was selected, while keeping caller/legacy/broadcast rows', async () => {
    const now = Date.now()
    const bobAsAliceDmId = '44444444-4444-4444-8444-444444444401'
    const legacyAliceDmId = '44444444-4444-4444-8444-444444444402'
    const aliceOwnDmId = '44444444-4444-4444-8444-444444444403'
    const toAliceDmId = '44444444-4444-4444-8444-444444444404'
    const broadcastBobAsAliceId = '44444444-4444-4444-8444-444444444405'

    setupMockFamilyMessagesDb([
      {
        id: bobAsAliceDmId,
        householdId: HH_ID,
        fromMemberId: MEMBER_ALICE,
        toMemberId: MEMBER_CAROL,
        fromUserId: USER_BOB,
        senderKind: 'pip',
        category: 'note',
        body: 'Bob DM to Carol with Alice selected',
        linkedHref: null,
        readAt: null,
        createdAt: new Date(now - 5000),
      },
      {
        id: legacyAliceDmId,
        householdId: HH_ID,
        fromMemberId: MEMBER_ALICE,
        toMemberId: MEMBER_CAROL,
        fromUserId: null,
        senderKind: 'pip',
        category: 'note',
        body: 'Legacy Alice DM with null fromUserId',
        linkedHref: null,
        readAt: null,
        createdAt: new Date(now - 4000),
      },
      {
        id: aliceOwnDmId,
        householdId: HH_ID,
        fromMemberId: MEMBER_ALICE,
        toMemberId: MEMBER_CAROL,
        fromUserId: USER_ALICE,
        senderKind: 'member',
        category: 'note',
        body: 'Alice own DM to Carol',
        linkedHref: null,
        readAt: null,
        createdAt: new Date(now - 3000),
      },
      {
        id: toAliceDmId,
        householdId: HH_ID,
        fromMemberId: MEMBER_BOB,
        toMemberId: MEMBER_ALICE,
        fromUserId: USER_BOB,
        senderKind: 'member',
        category: 'note',
        body: 'Bob DM to Alice',
        linkedHref: null,
        readAt: null,
        createdAt: new Date(now - 2000),
      },
      {
        id: broadcastBobAsAliceId,
        householdId: HH_ID,
        fromMemberId: MEMBER_ALICE,
        toMemberId: null,
        fromUserId: USER_BOB,
        senderKind: 'pip',
        category: 'note',
        body: 'Broadcast sent by Bob with Alice selected',
        linkedHref: null,
        readAt: null,
        createdAt: new Date(now - 1000),
      },
    ])

    const res = await familyMessagesRoute.GET({
      locals: makeAliceLocals(),
      url: new URL('http://localhost/api/family-messages'),
    } as never)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      messages: Array<{ id: string; isMine: boolean; isUnread: boolean }>
      unreadCount: number
    }

    const ids = body.messages.map((m) => m.id)
    expect(ids).not.toContain(bobAsAliceDmId)
    expect(ids).toContain(legacyAliceDmId)
    expect(ids).toContain(aliceOwnDmId)
    expect(ids).toContain(toAliceDmId)
    expect(ids).toContain(broadcastBobAsAliceId)

    const broadcastMsg = body.messages.find((m) => m.id === broadcastBobAsAliceId)
    expect(broadcastMsg?.isMine).toBe(false)
    expect(broadcastMsg?.isUnread).toBe(true)
    expect(body.unreadCount).toBe(2)

    // Non-owner Alice must get 404 (not 403 or 200) on PATCH/DELETE for Bob's DM to Carol
    const patchRes = await familyMessageIdRoute.PATCH({
      locals: makeAliceLocals(),
      params: { id: bobAsAliceDmId },
      request: new Request(`http://localhost/api/family-messages/${bobAsAliceDmId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ read: true }),
      }),
    } as never)
    expect(patchRes.status).toBe(404)

    const deleteRes = await familyMessageIdRoute.DELETE({
      locals: makeAliceLocals(),
      params: { id: bobAsAliceDmId },
    } as never)
    expect(deleteRes.status).toBe(404)
  })
})
