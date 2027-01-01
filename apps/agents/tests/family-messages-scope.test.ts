import { describe, expect, test } from 'bun:test'
import { BrowserServiceClient } from '@meal-plan/crawler'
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
})
