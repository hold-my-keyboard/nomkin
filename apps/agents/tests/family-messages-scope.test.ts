import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { BrowserServiceClient } from '@meal-plan/crawler'
import { familyMessages, householdMembers, type MealPlanDb } from '@meal-plan/db'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { createAgentDbRuntime } from '../src/db'
import { createProviderManager } from '../src/providers'
import {
  buildAppWideTools,
  getAppWideMemoryStore,
  resolveAuthorizedDirectMessageMemberId,
} from '../src/tools-app-wide'
import type { ToolExecutionContext } from '../src/tools/types'

const HOUSEHOLD_ID = 'hh-scope-test'
const USER_A = 'user-a'
const USER_B = 'user-b'
const MEMBER_A = 'member-a'
const MEMBER_B = 'member-b'
const MEMBER_UNLINKED_ADULT = 'member-unlinked-adult'
const MEMBER_CHILD = 'member-child'

function seedContext(params: {
  memberId: string | null
  userId: string | null
  conversationVisibility?: 'private' | 'household'
}): { ctx: ToolExecutionContext; dbRuntime: ReturnType<typeof createAgentDbRuntime> } {
  const dbRuntime = createAgentDbRuntime({ disableDb: true })
  const store = getAppWideMemoryStore(dbRuntime.memory)
  store.householdMembers.set(MEMBER_A, {
    id: MEMBER_A,
    householdId: HOUSEHOLD_ID,
    userId: USER_A,
    displayName: 'Alice',
    role: 'owner',
    isManagedProfile: false,
    birthYear: 1990,
    sex: 'female',
    heightCm: 165,
    weightKg: 60,
    activityLevel: 'moderate',
    goalKind: 'maintain',
    dailyCalorieTarget: 2000,
    dailyProteinTargetG: 120,
    dailyCarbsTargetG: 200,
    dailyFatTargetG: 65,
    dailyFiberTargetG: 28,
    allergies: [],
    dislikes: [],
    medicalNotes: [],
    dietaryPreferences: [],
  })
  store.householdMembers.set(MEMBER_B, {
    id: MEMBER_B,
    householdId: HOUSEHOLD_ID,
    userId: USER_B,
    displayName: 'Bob',
    role: 'adult',
    isManagedProfile: false,
    birthYear: 1988,
    sex: 'male',
    heightCm: 180,
    weightKg: 80,
    activityLevel: 'moderate',
    goalKind: 'maintain',
    dailyCalorieTarget: 2400,
    dailyProteinTargetG: 150,
    dailyCarbsTargetG: 240,
    dailyFatTargetG: 75,
    dailyFiberTargetG: 32,
    allergies: [],
    dislikes: [],
    medicalNotes: [],
    dietaryPreferences: [],
  })
  store.householdMembers.set(MEMBER_UNLINKED_ADULT, {
    id: MEMBER_UNLINKED_ADULT,
    householdId: HOUSEHOLD_ID,
    userId: null,
    displayName: 'Carol',
    role: 'adult',
    isManagedProfile: false,
    birthYear: 1985,
    sex: 'female',
    heightCm: 168,
    weightKg: 65,
    activityLevel: 'light',
    goalKind: 'maintain',
    dailyCalorieTarget: 1900,
    dailyProteinTargetG: 110,
    dailyCarbsTargetG: 190,
    dailyFatTargetG: 60,
    dailyFiberTargetG: 26,
    allergies: [],
    dislikes: [],
    medicalNotes: [],
    dietaryPreferences: [],
  })
  store.householdMembers.set(MEMBER_CHILD, {
    id: MEMBER_CHILD,
    householdId: HOUSEHOLD_ID,
    userId: null,
    displayName: 'Kid',
    role: 'child',
    isManagedProfile: true,
    birthYear: 2018,
    sex: 'unspecified',
    heightCm: 128,
    weightKg: 26,
    activityLevel: 'active',
    goalKind: 'child_growth',
    dailyCalorieTarget: 1600,
    dailyProteinTargetG: 60,
    dailyCarbsTargetG: 210,
    dailyFatTargetG: 55,
    dailyFiberTargetG: 22,
    allergies: [],
    dislikes: [],
    medicalNotes: [],
    dietaryPreferences: [],
  })

  const now = Date.now()
  dbRuntime.memory.familyMessages.set('msg-broadcast', {
    id: 'msg-broadcast',
    householdId: HOUSEHOLD_ID,
    fromMemberId: MEMBER_B,
    toMemberId: null,
    fromUserId: USER_B,
    senderKind: 'member',
    category: 'note',
    body: 'Dinner at 6pm',
    linkedHref: null,
    readAt: null,
    createdAt: new Date(now - 4000),
  })
  dbRuntime.memory.familyMessages.set('msg-dm-to-a', {
    id: 'msg-dm-to-a',
    householdId: HOUSEHOLD_ID,
    fromMemberId: MEMBER_B,
    toMemberId: MEMBER_A,
    fromUserId: USER_B,
    senderKind: 'member',
    category: 'note',
    body: 'DM for Alice only',
    linkedHref: null,
    readAt: null,
    createdAt: new Date(now - 3000),
  })
  dbRuntime.memory.familyMessages.set('msg-dm-to-b', {
    id: 'msg-dm-to-b',
    householdId: HOUSEHOLD_ID,
    fromMemberId: MEMBER_UNLINKED_ADULT,
    toMemberId: MEMBER_B,
    fromUserId: null,
    senderKind: 'member',
    category: 'note',
    body: 'Private DM for Bob only',
    linkedHref: null,
    readAt: null,
    createdAt: new Date(now - 2000),
  })
  dbRuntime.memory.familyMessages.set('msg-dm-to-child', {
    id: 'msg-dm-to-child',
    householdId: HOUSEHOLD_ID,
    fromMemberId: MEMBER_B,
    toMemberId: MEMBER_CHILD,
    fromUserId: USER_B,
    senderKind: 'member',
    category: 'note',
    body: 'Reminder for Kid',
    linkedHref: null,
    readAt: null,
    createdAt: new Date(now - 1000),
  })

  const ctx: ToolExecutionContext = {
    householdId: HOUSEHOLD_ID,
    memberId: params.memberId ?? undefined,
    userId: params.userId ?? undefined,
    sessionId: 'sess-scope-test',
    conversationVisibility: params.conversationVisibility ?? 'private',
    dbRuntime,
    providers: createProviderManager(dbRuntime),
    browserClient: new BrowserServiceClient({ baseUrl: 'http://localhost:0' }),
    collectedProductCards: [],
    collectedLoggedItems: [],
    trace: [],
  }

  return { ctx, dbRuntime }
}

describe('GH-30 private-chat family DM authorization', () => {
  const sampleMembers = [
    { id: MEMBER_A, userId: USER_A, isManagedProfile: false },
    { id: MEMBER_B, userId: USER_B, isManagedProfile: false },
    { id: MEMBER_UNLINKED_ADULT, userId: null, isManagedProfile: false },
    { id: MEMBER_CHILD, userId: null, isManagedProfile: true },
  ]

  test('resolveAuthorizedDirectMessageMemberId permits own or managed profiles only', () => {
    expect(
      resolveAuthorizedDirectMessageMemberId({
        members: sampleMembers,
        requestedMemberId: MEMBER_A,
        userId: USER_A,
      }),
    ).toBe(MEMBER_A)
    expect(
      resolveAuthorizedDirectMessageMemberId({
        members: sampleMembers,
        requestedMemberId: MEMBER_CHILD,
        userId: USER_A,
      }),
    ).toBe(MEMBER_CHILD)
    expect(
      resolveAuthorizedDirectMessageMemberId({
        members: sampleMembers,
        requestedMemberId: MEMBER_B,
        userId: USER_A,
      }),
    ).toBe(MEMBER_A)
    expect(
      resolveAuthorizedDirectMessageMemberId({
        members: sampleMembers,
        requestedMemberId: MEMBER_UNLINKED_ADULT,
        userId: USER_A,
      }),
    ).toBe(MEMBER_A)
    expect(
      resolveAuthorizedDirectMessageMemberId({
        members: sampleMembers,
        requestedMemberId: MEMBER_B,
        userId: null,
      }),
    ).toBe(MEMBER_B)
  })

  test('get_family_messages and mark_family_message_read block reading/marking another adult DMs', async () => {
    const tools = buildAppWideTools()
    const { ctx, dbRuntime } = seedContext({ memberId: MEMBER_B, userId: USER_A })

    const res = (await tools.get_family_messages!.execute({}, ctx)) as {
      ok: boolean
      messages: Array<{ id: string }>
    }
    expect(res.ok).toBe(true)
    const ids = res.messages.map((m) => m.id)
    expect(ids).toContain('msg-broadcast')
    expect(ids).toContain('msg-dm-to-a')
    expect(ids).not.toContain('msg-dm-to-b')
    expect(ids).not.toContain('msg-dm-to-child')

    const markRes = (await tools.mark_family_message_read!.execute(
      { messageId: 'msg-dm-to-b' },
      ctx,
    )) as { ok: boolean; markedCount: number }
    expect(markRes.markedCount).toBe(0)
    expect(dbRuntime.memory.familyMessages.get('msg-dm-to-b')?.readAt).toBeNull()

    await tools.mark_family_message_read!.execute({ markAll: true }, ctx)
    expect(dbRuntime.memory.familyMessages.get('msg-dm-to-b')?.readAt).toBeNull()
    expect(dbRuntime.memory.familyMessages.get('msg-dm-to-a')?.readAt).not.toBeNull()
    expect(dbRuntime.memory.familyMessages.get('msg-broadcast')?.readAt).not.toBeNull()
  })

  test('get_family_messages allows managed profile DMs in private chat and restricts shared chat to broadcasts', async () => {
    const tools = buildAppWideTools()
    const managed = seedContext({ memberId: MEMBER_CHILD, userId: USER_A })
    const managedRes = (await tools.get_family_messages!.execute({}, managed.ctx)) as {
      messages: Array<{ id: string }>
    }
    expect(managedRes.messages.map((m) => m.id)).toEqual(['msg-dm-to-child', 'msg-broadcast'])

    const shared = seedContext({
      memberId: MEMBER_A,
      userId: USER_A,
      conversationVisibility: 'household',
    })
    const sharedRes = (await tools.get_family_messages!.execute({}, shared.ctx)) as {
      messages: Array<{ id: string }>
    }
    expect(sharedRes.messages.map((m) => m.id)).toEqual(['msg-broadcast'])
  })

  test('get_family_messages hides another user DM sent while another profile was selected (memory fallback)', async () => {
    const tools = buildAppWideTools()
    const now = Date.now()

    // Bob selects Kid (managed profile) and sends a DM to Carol
    const bobAsKid = seedContext({ memberId: MEMBER_CHILD, userId: USER_B })
    const sendAsKid = (await tools.send_family_message!.execute(
      { toMemberId: MEMBER_UNLINKED_ADULT, body: 'Bob DM to Carol sent with Kid selected' },
      bobAsKid.ctx,
    )) as { ok: boolean; messageId: string }
    expect(sendAsKid.ok).toBe(true)

    // Seed a legacy/unlinked DM from Kid (fromUserId: null) and a broadcast Bob sent as Kid
    bobAsKid.dbRuntime.memory.familyMessages.set('msg-legacy-from-kid', {
      id: 'msg-legacy-from-kid',
      householdId: HOUSEHOLD_ID,
      fromMemberId: MEMBER_CHILD,
      toMemberId: MEMBER_UNLINKED_ADULT,
      fromUserId: null,
      senderKind: 'pip',
      category: 'note',
      body: 'Legacy DM from Kid with null fromUserId',
      linkedHref: null,
      readAt: null,
      createdAt: new Date(now + 1000),
    })
    bobAsKid.dbRuntime.memory.familyMessages.set('msg-broadcast-bob-as-kid', {
      id: 'msg-broadcast-bob-as-kid',
      householdId: HOUSEHOLD_ID,
      fromMemberId: MEMBER_CHILD,
      toMemberId: null,
      fromUserId: USER_B,
      senderKind: 'pip',
      category: 'note',
      body: 'Broadcast Bob sent with Kid selected',
      linkedHref: null,
      readAt: null,
      createdAt: new Date(now + 2000),
    })

    // Alice selects Kid and checks messages: must NOT see Bob's DM to Carol,
    // DOES see legacy null-fromUserId DM, and sees Bob's broadcast as unread (not isMine)
    const aliceAsKidCtx: ToolExecutionContext = {
      ...bobAsKid.ctx,
      memberId: MEMBER_CHILD,
      userId: USER_A,
    }
    const aliceKidRes = (await tools.get_family_messages!.execute({}, aliceAsKidCtx)) as {
      ok: boolean
      messages: Array<{ id: string; isMine: boolean; isUnread: boolean }>
    }
    expect(aliceKidRes.ok).toBe(true)
    const aliceKidIds = aliceKidRes.messages.map((m) => m.id)
    expect(aliceKidIds).not.toContain(sendAsKid.messageId)
    expect(aliceKidIds).toContain('msg-legacy-from-kid')
    expect(aliceKidIds).toContain('msg-dm-to-child')

    const broadcastForAlice = aliceKidRes.messages.find((m) => m.id === 'msg-broadcast-bob-as-kid')
    expect(broadcastForAlice?.isMine).toBe(false)
    expect(broadcastForAlice?.isUnread).toBe(true)

    await tools.mark_family_message_read!.execute({ markAll: true }, aliceAsKidCtx)
    expect(bobAsKid.dbRuntime.memory.familyMessages.get('msg-broadcast-bob-as-kid')?.readAt).not.toBeNull()

    // Bob still sees his own sent DM to Carol
    const bobRes = (await tools.get_family_messages!.execute({}, bobAsKid.ctx)) as {
      ok: boolean
      messages: Array<{ id: string; isMine: boolean }>
    }
    const bobSent = bobRes.messages.find((m) => m.id === sendAsKid.messageId)
    expect(bobSent).toBeDefined()
    expect(bobSent?.isMine).toBe(true)

    // Bob selects Alice's profile and sends a DM to Carol -> Alice must NOT see it
    const bobAsAliceCtx: ToolExecutionContext = {
      ...bobAsKid.ctx,
      memberId: MEMBER_A,
      userId: USER_B,
    }
    const sendAsAlice = (await tools.send_family_message!.execute(
      { toMemberId: MEMBER_UNLINKED_ADULT, body: 'Bob DM to Carol sent with Alice selected' },
      bobAsAliceCtx,
    )) as { ok: boolean; messageId: string }
    expect(sendAsAlice.ok).toBe(true)

    const aliceCtx: ToolExecutionContext = {
      ...bobAsKid.ctx,
      memberId: MEMBER_A,
      userId: USER_A,
    }
    const aliceRes = (await tools.get_family_messages!.execute({}, aliceCtx)) as {
      ok: boolean
      messages: Array<{ id: string }>
    }
    expect(aliceRes.messages.map((m) => m.id)).not.toContain(sendAsAlice.messageId)
  })

  test('get_family_messages SQL query restricts fromMemberId match to null or signed-in fromUserId', async () => {
    const tools = buildAppWideTools()
    const hhUuid = '11111111-1111-4111-8111-111111111111'
    const userAUuid = '22222222-2222-4222-8222-222222222221'
    const userBUuid = '22222222-2222-4222-8222-222222222222'
    const memberAUuid = '33333333-3333-4333-8333-333333333331'
    const memberBUuid = '33333333-3333-4333-8333-333333333332'
    const memberCarolUuid = '33333333-3333-4333-8333-333333333333'
    const memberKidUuid = '33333333-3333-4333-8333-333333333334'

    const sqlite = new Database(':memory:')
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

    const now = Date.now()
    const seedRows = [
      {
        id: '44444444-4444-4444-8444-444444444441',
        householdId: hhUuid,
        fromMemberId: memberKidUuid,
        toMemberId: memberCarolUuid,
        fromUserId: userBUuid,
        senderKind: 'pip' as const,
        category: 'note' as const,
        body: 'Bob sent to Carol while Kid selected',
        linkedHref: null,
        readAt: null,
        createdAt: new Date(now - 3000),
      },
      {
        id: '44444444-4444-4444-8444-444444444442',
        householdId: hhUuid,
        fromMemberId: memberKidUuid,
        toMemberId: memberCarolUuid,
        fromUserId: null,
        senderKind: 'pip' as const,
        category: 'note' as const,
        body: 'Legacy Kid DM with null fromUserId',
        linkedHref: null,
        readAt: null,
        createdAt: new Date(now - 2000),
      },
      {
        id: '44444444-4444-4444-8444-444444444443',
        householdId: hhUuid,
        fromMemberId: memberKidUuid,
        toMemberId: memberCarolUuid,
        fromUserId: userAUuid,
        senderKind: 'pip' as const,
        category: 'note' as const,
        body: 'Alice sent to Carol while Kid selected',
        linkedHref: null,
        readAt: null,
        createdAt: new Date(now - 1000),
      },
    ]

    const insertStmt = sqlite.prepare(
      `INSERT INTO family_messages (id, household_id, from_member_id, to_member_id, from_user_id, sender_kind, category, body, linked_href, read_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
    )
    for (const r of seedRows) {
      insertStmt.run(
        r.id,
        r.householdId,
        r.fromMemberId,
        r.toMemberId,
        r.fromUserId,
        r.senderKind,
        r.category,
        r.body,
        r.linkedHref,
        null,
        r.createdAt.getTime(),
      )
    }

    const dbMembers = [
      { id: memberAUuid, householdId: hhUuid, userId: userAUuid, displayName: 'Alice', role: 'owner', isManagedProfile: false },
      { id: memberBUuid, householdId: hhUuid, userId: userBUuid, displayName: 'Bob', role: 'adult', isManagedProfile: false },
      { id: memberCarolUuid, householdId: hhUuid, userId: null, displayName: 'Carol', role: 'adult', isManagedProfile: false },
      { id: memberKidUuid, householdId: hhUuid, userId: null, displayName: 'Kid', role: 'child', isManagedProfile: true },
    ]

    const dialect = new PgDialect()
    const fakeDb = {
      select() {
        let targetTable: unknown = null
        let whereExpr: SQL | undefined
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
              return Promise.resolve(dbMembers)
            }
            return chain
          },
          async limit(n: number) {
            if (targetTable !== familyMessages || !whereExpr) return []
            const query = dialect.sqlToQuery(whereExpr)
            const sqliteSql = query.sql.replace(/\$(\d+)/g, '?$1')
            const matchedIds = (
              sqlite
                .query(`SELECT id FROM family_messages WHERE ${sqliteSql} ORDER BY created_at DESC LIMIT ${n}`)
                .all(...(query.params as string[])) as Array<{ id: string }>
            ).map((r) => r.id)
            return matchedIds.map((id) => seedRows.find((r) => r.id === id)!).filter(Boolean)
          },
        }
        return chain
      },
    } as unknown as MealPlanDb

    const dbRuntime = createAgentDbRuntime({ disableDb: true })
    const dbRuntimeWithFake = {
      ...dbRuntime,
      runSafe: async <T,>(op: (db: MealPlanDb) => Promise<T>) => op(fakeDb),
    }

    const aliceAsKidCtx: ToolExecutionContext = {
      householdId: hhUuid,
      memberId: memberKidUuid,
      userId: userAUuid,
      sessionId: 'sess-sql-test',
      conversationVisibility: 'private',
      dbRuntime: dbRuntimeWithFake,
      providers: createProviderManager(dbRuntime),
      browserClient: new BrowserServiceClient({ baseUrl: 'http://localhost:0' }),
      collectedProductCards: [],
      collectedLoggedItems: [],
      trace: [],
    }

    const res = (await tools.get_family_messages!.execute({}, aliceAsKidCtx)) as {
      ok: boolean
      messages: Array<{ id: string }>
    }
    expect(res.ok).toBe(true)
    const ids = res.messages.map((m) => m.id)
    expect(ids).not.toContain('44444444-4444-4444-8444-444444444441')
    expect(ids).toContain('44444444-4444-4444-8444-444444444442')
    expect(ids).toContain('44444444-4444-4444-8444-444444444443')

    // When userId is absent, only null-fromUserId rows match by fromMemberId
    const noUserRes = (await tools.get_family_messages!.execute(
      {},
      { ...aliceAsKidCtx, userId: undefined },
    )) as { ok: boolean; messages: Array<{ id: string }> }
    expect(noUserRes.ok).toBe(true)
    expect(noUserRes.messages.map((m) => m.id)).toEqual(['44444444-4444-4444-8444-444444444442'])
    sqlite.close()
  })

  test('family message tool descriptions clarify direct messages belong to signed-in user or selected managed profile', () => {
    const tools = buildAppWideTools()
    const getDesc = tools.get_family_messages!.description
    const markDesc = tools.mark_family_message_read!.description
    const markAllDesc = (
      tools.mark_family_message_read!.parameters.properties as Record<string, { description?: string }>
    ).markAll?.description

    for (const text of [getDesc, markDesc, markAllDesc]) {
      expect(text).toBeDefined()
      expect(text!.toLowerCase()).not.toContain('active member')
      expect(text!.toLowerCase()).toContain('signed-in user')
      expect(text!.toLowerCase()).toContain('managed profile')
    }
  })

  test('GH-36 send_family_message attributes sender strictly to signed-in userId even when another adult or child profile is selected', async () => {
    const tools = buildAppWideTools()

    // Case 1: Adult A has Adult B selected
    const asOtherAdult = seedContext({ memberId: MEMBER_B, userId: USER_A })
    const sentAsAdultB = (await tools.send_family_message!.execute(
      { toMemberName: 'Carol', body: 'Dinner is at 6' },
      asOtherAdult.ctx,
    )) as { ok: boolean; messageId: string }
    expect(sentAsAdultB.ok).toBe(true)
    const saved1 = asOtherAdult.dbRuntime.memory.familyMessages.get(sentAsAdultB.messageId)
    expect(saved1?.fromMemberId).toBe(MEMBER_A)
    expect(saved1?.fromUserId).toBe(USER_A)
    const carolCtx = { ...asOtherAdult.ctx, userId: undefined, memberId: MEMBER_UNLINKED_ADULT }
    const carolInbox = (await tools.get_family_messages!.execute({}, carolCtx)) as {
      messages: Array<{ id: string; senderName: string }>
    }
    expect(carolInbox.messages.find((m) => m.id === sentAsAdultB.messageId)?.senderName).toBe('Alice')

    // Case 2: Adult A has managed child profile selected
    const asChild = seedContext({ memberId: MEMBER_CHILD, userId: USER_A })
    const sentAsChild = (await tools.send_family_message!.execute(
      { toMemberName: 'Carol', body: 'Bedtime is at 8' },
      asChild.ctx,
    )) as { ok: boolean; messageId: string }
    expect(sentAsChild.ok).toBe(true)
    const saved2 = asChild.dbRuntime.memory.familyMessages.get(sentAsChild.messageId)
    expect(saved2?.fromMemberId).toBe(MEMBER_A)
    expect(saved2?.fromUserId).toBe(USER_A)
    const carolInbox2 = (await tools.get_family_messages!.execute({}, {
      ...asChild.ctx,
      userId: undefined,
      memberId: MEMBER_UNLINKED_ADULT,
    })) as { messages: Array<{ id: string; senderName: string }> }
    expect(carolInbox2.messages.find((m) => m.id === sentAsChild.messageId)?.senderName).toBe('Alice')

    // Case 3: Missing userId is rejected with no message saved
    const unauth = seedContext({ memberId: MEMBER_A, userId: null })
    const beforeCount = unauth.dbRuntime.memory.familyMessages.size
    const rejected = (await tools.send_family_message!.execute(
      { toMemberName: 'Carol', body: 'Should fail' },
      unauth.ctx,
    )) as { ok: boolean; error?: string }
    expect(rejected.ok).toBe(false)
    expect(rejected.error).toContain('signed in')
    expect(unauth.dbRuntime.memory.familyMessages.size).toBe(beforeCount)
  })
})
