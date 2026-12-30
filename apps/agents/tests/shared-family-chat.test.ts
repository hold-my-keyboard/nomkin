import { describe, expect, test } from 'bun:test'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  type Context as PiContext,
} from '@earendil-works/pi-ai'
import { createAgentsApp } from '../src/app'
import { createAgentDbRuntime } from '../src/db'
import { createAgentDocsManager } from '../src/docs'
import { createProviderManager } from '../src/providers'
import { createAgentRunner } from '../src/runner'
import { getAppWideMemoryStore, type StoredHouseholdMemberRecord } from '../src/tools-app-wide'

const HH_ID = '11111111-1111-4111-8111-111111111111'
const HH_SCOPE = `household:${HH_ID}` as const
const USER_AARON = '22222222-2222-4222-8222-222222222221'
const USER_RAH = '22222222-2222-4222-8222-222222222222'
const MEMBER_AARON = '33333333-3333-4333-8333-333333333331'
const MEMBER_RAH = '33333333-3333-4333-8333-333333333332'
const MEMBER_BILL = '33333333-3333-4333-8333-333333333333'

function makeMember(
  overrides: Partial<StoredHouseholdMemberRecord> & Pick<StoredHouseholdMemberRecord, 'id' | 'displayName' | 'role'>,
): StoredHouseholdMemberRecord {
  return {
    householdId: HH_ID,
    userId: null,
    isManagedProfile: false,
    birthYear: null,
    sex: null,
    heightCm: null,
    weightKg: null,
    activityLevel: null,
    goalKind: null,
    dailyCalorieTarget: null,
    dailyProteinTargetG: null,
    dailyCarbsTargetG: null,
    dailyFatTargetG: null,
    dailyFiberTargetG: null,
    allergies: [],
    dislikes: [],
    medicalNotes: [],
    dietaryPreferences: [],
    ...overrides,
  }
}

function makeTestEnv(members?: StoredHouseholdMemberRecord[]) {
  const dbRuntime = createAgentDbRuntime({ disableDb: true, disableMeili: true })
  const docsManager = createAgentDocsManager(dbRuntime)
  const providers = createProviderManager(dbRuntime)
  const runner = createAgentRunner({ dbRuntime, docsManager, providers })

  const appStore = getAppWideMemoryStore(dbRuntime.memory)
  appStore.households.set(HH_ID, {
    id: HH_ID,
    name: 'Smith Family',
    zipCode: '10001',
    maxTravelMiles: 15,
    weeklyGroceryBudgetCents: 25000,
    kitchenEquipment: ['oven', 'air fryer'],
  })

  const roster = members ?? [
    makeMember({
      id: MEMBER_AARON,
      userId: USER_AARON,
      displayName: 'Aaron',
      role: 'owner',
      dailyCalorieTarget: 2200,
      dailyProteinTargetG: 160,
    }),
    makeMember({
      id: MEMBER_RAH,
      userId: USER_RAH,
      displayName: 'Rah Rah',
      role: 'adult',
    }),
  ]
  for (const m of roster) {
    appStore.householdMembers.set(m.id, m)
  }

  return { dbRuntime, docsManager, providers, runner }
}

describe('Shared Family Chat (Agent Runner & Prompts)', () => {
  test('renders shared vs private roomContext across all four interactive agent profiles', async () => {
    const { docsManager, runner } = makeTestEnv()
    const registry = await docsManager.getEffectiveRegistry()
    const agents = ['kitchen-chat', 'meal-planner', 'fitness-coach', 'quest-keeper'] as const

    for (const agentId of agents) {
      const privateValues = await runner.buildHouseholdTemplateValues({
        householdId: HH_ID,
        memberId: MEMBER_AARON,
        userId: USER_AARON,
        agentId,
        visibility: 'private',
      })
      const privatePrompt = docsManager.renderAgentSystemPrompt({
        agentId,
        registry,
        templateValues: privateValues,
        enabledToolNames: [],
        includeToolDocs: false,
      })
      expect(privatePrompt).toContain('a **private 1-on-1 conversation**')
      expect(privatePrompt).toContain('Aaron (role: owner)')
      expect(privatePrompt).not.toContain('a **shared family group chat**')
      expect(privatePrompt).not.toContain('{{roomContext}}')

      const sharedValues = await runner.buildHouseholdTemplateValues({
        householdId: HH_ID,
        memberId: MEMBER_AARON,
        userId: USER_AARON,
        agentId,
        visibility: 'household',
      })
      const sharedPrompt = docsManager.renderAgentSystemPrompt({
        agentId,
        registry,
        templateValues: sharedValues,
        enabledToolNames: [],
        includeToolDocs: false,
      })
      expect(sharedPrompt).toContain('shared family group chat')
      expect(sharedPrompt).toContain('Smith Family')
      expect(sharedPrompt).toContain('latest message from **Aaron (role: owner)**')
      expect(sharedPrompt).toContain('memberName')
      expect(sharedPrompt).not.toContain('{{roomContext}}')
    }
  })

  test('persists speaker attribution and formats user turns with [Speaker: <name>] in household threads only', async () => {
    const { dbRuntime, providers, runner } = makeTestEnv()
    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
    })
    faux.setResponses([
      fauxAssistantMessage([fauxText('How about sheet-pan fajitas tonight, Aaron?')], { stopReason: 'stop' }),
      fauxAssistantMessage([fauxText('Tacos sound great, Rah Rah!')], { stopReason: 'stop' }),
      fauxAssistantMessage([fauxText('Private reply for Aaron.')], { stopReason: 'stop' }),
    ])
    providers.registerRuntimeProvider(faux.provider, HH_SCOPE)
    await providers.updateAgentConfig('kitchen-chat', { providerId: 'xai', modelId: 'grok-4' })

    const capturedContexts: PiContext[] = []
    const origComplete = providers.models.completeSimple.bind(providers.models)
    providers.models.completeSimple = async (model, context, options) => {
      capturedContexts.push({
        systemPrompt: context.systemPrompt,
        messages: [...context.messages],
        tools: context.tools,
      })
      return await origComplete(model, context, options)
    }

    const sharedConvId = '44444444-4444-4444-8444-444444444441'
    const turn1 = await runner.runTurn({
      agentId: 'kitchen-chat',
      conversationId: sharedConvId,
      householdId: HH_ID,
      scope: HH_SCOPE,
      userId: USER_AARON,
      memberId: MEMBER_AARON,
      visibility: 'household',
      senderUserId: USER_AARON,
      senderMemberId: MEMBER_AARON,
      senderDisplayName: 'Aaron',
      message: 'What should we make for dinner?',
    })
    expect(turn1.ok).toBe(true)

    const turn2 = await runner.runTurn({
      agentId: 'kitchen-chat',
      conversationId: sharedConvId,
      householdId: HH_ID,
      scope: HH_SCOPE,
      userId: USER_RAH,
      memberId: MEMBER_RAH,
      visibility: 'household',
      senderUserId: USER_RAH,
      senderMemberId: MEMBER_RAH,
      senderDisplayName: 'Rah Rah',
      message: 'Can we do tacos instead?',
    })
    expect(turn2.ok).toBe(true)

    // Verify stored conversation visibility and raw persisted message + sender fields
    expect(dbRuntime.memory.conversations.get(sharedConvId)?.visibility).toBe('household')
    const storedMsgs = dbRuntime.memory.messages.get(sharedConvId) ?? []
    expect(storedMsgs).toHaveLength(4)
    expect(storedMsgs[0]?.content).toBe('What should we make for dinner?')
    expect(storedMsgs[0]?.senderUserId).toBe(USER_AARON)
    expect(storedMsgs[0]?.senderMemberId).toBe(MEMBER_AARON)
    expect(storedMsgs[0]?.senderDisplayName).toBe('Aaron')
    expect(storedMsgs[2]?.content).toBe('Can we do tacos instead?')
    expect(storedMsgs[2]?.senderUserId).toBe(USER_RAH)
    expect(storedMsgs[2]?.senderMemberId).toBe(MEMBER_RAH)
    expect(storedMsgs[2]?.senderDisplayName).toBe('Rah Rah')

    // Turn 1 LLM context had attributed current user turn
    expect(capturedContexts[0]?.systemPrompt).toContain('shared family group chat')
    expect(capturedContexts[0]?.messages).toHaveLength(1)
    expect(capturedContexts[0]?.messages[0]?.content).toBe('[Speaker: Aaron]: What should we make for dinner?')

    // Turn 2 LLM context had attributed history + attributed current turn
    expect(capturedContexts[1]?.messages).toHaveLength(3)
    expect(capturedContexts[1]?.messages[0]?.content).toBe('[Speaker: Aaron]: What should we make for dinner?')
    expect(capturedContexts[1]?.messages[2]?.content).toBe('[Speaker: Rah Rah]: Can we do tacos instead?')

    // Private thread does NOT prefix with [Speaker: ...]
    const privateConvId = '44444444-4444-4444-8444-444444444442'
    const privTurn = await runner.runTurn({
      agentId: 'kitchen-chat',
      conversationId: privateConvId,
      householdId: HH_ID,
      scope: HH_SCOPE,
      userId: USER_AARON,
      memberId: MEMBER_AARON,
      visibility: 'private',
      senderUserId: USER_AARON,
      senderMemberId: MEMBER_AARON,
      senderDisplayName: 'Aaron',
      message: 'Log my protein shake',
    })
    expect(privTurn.ok).toBe(true)
    expect(dbRuntime.memory.conversations.get(privateConvId)?.visibility).toBe('private')
    expect(capturedContexts[2]?.systemPrompt).toContain('private 1-on-1 conversation')
    expect(capturedContexts[2]?.messages[0]?.content).toBe('Log my protein shake')
  })

  test('serializes concurrent turns on the same conversationId without interleaving or losing history', async () => {
    const { providers, runner } = makeTestEnv()
    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
    })
    faux.setResponses([
      fauxAssistantMessage([fauxText('First reply')], { stopReason: 'stop' }),
      fauxAssistantMessage([fauxText('Second reply')], { stopReason: 'stop' }),
    ])
    providers.registerRuntimeProvider(faux.provider, HH_SCOPE)
    await providers.updateAgentConfig('kitchen-chat', { providerId: 'xai', modelId: 'grok-4' })

    const timeline: string[] = []
    const seenHistoryCounts: number[] = []
    let callIdx = 0
    const origComplete = providers.models.completeSimple.bind(providers.models)
    providers.models.completeSimple = async (model, context, options) => {
      const idx = ++callIdx
      timeline.push(`turn${idx}:start`)
      seenHistoryCounts.push(context.messages.length)
      if (idx === 1) {
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
      const res = await origComplete(model, context, options)
      timeline.push(`turn${idx}:end`)
      return res
    }

    const convId = '55555555-5555-4555-8555-555555555551'
    const [res1, res2] = await Promise.all([
      runner.runTurn({
        agentId: 'kitchen-chat',
        conversationId: convId,
        householdId: HH_ID,
        scope: HH_SCOPE,
        visibility: 'household',
        senderDisplayName: 'Aaron',
        message: 'First simultaneous message',
      }),
      runner.runTurn({
        agentId: 'kitchen-chat',
        conversationId: convId,
        householdId: HH_ID,
        scope: HH_SCOPE,
        visibility: 'household',
        senderDisplayName: 'Rah Rah',
        message: 'Second simultaneous message',
      }),
    ])

    expect(res1.ok).toBe(true)
    expect(res2.ok).toBe(true)
    expect(timeline).toEqual(['turn1:start', 'turn1:end', 'turn2:start', 'turn2:end'])
    // Turn 2 waited for Turn 1 to persist, so it saw Turn 1's user + assistant messages plus its own
    expect(seenHistoryCounts).toEqual([1, 3])
  })

  test('activates pediatric safety guardrail in household threads when any member is a child or managed profile', async () => {
    const childRoster = [
      makeMember({
        id: MEMBER_AARON,
        userId: USER_AARON,
        displayName: 'Aaron',
        role: 'owner',
        dailyCalorieTarget: 2200,
      }),
      makeMember({
        id: MEMBER_BILL,
        displayName: 'Bill',
        role: 'child',
        isManagedProfile: true,
        goalKind: 'child_growth',
      }),
    ]
    const { docsManager, providers, runner } = makeTestEnv(childRoster)
    const registry = await docsManager.getEffectiveRegistry()

    // In a private thread for adult Aaron, shared pediatric guardrail is not injected into dietaryContext
    const privateValues = await runner.buildHouseholdTemplateValues({
      householdId: HH_ID,
      memberId: MEMBER_AARON,
      userId: USER_AARON,
      agentId: 'kitchen-chat',
      visibility: 'private',
    })
    expect(String(privateValues.dietaryContext)).not.toContain('Shared family thread includes child')

    // In a shared household thread where adult Aaron speaks, pediatric guardrail activates because Bill is in the household
    const sharedValues = await runner.buildHouseholdTemplateValues({
      householdId: HH_ID,
      memberId: MEMBER_AARON,
      userId: USER_AARON,
      agentId: 'kitchen-chat',
      visibility: 'household',
    })
    expect(String(sharedValues.dietaryContext)).toContain('Bill')
    expect(String(sharedValues.dietaryContext)).toContain('Pediatric growth-positive')

    const renderedShared = docsManager.renderAgentSystemPrompt({
      agentId: 'kitchen-chat',
      registry,
      templateValues: sharedValues,
      enabledToolNames: [],
      includeToolDocs: false,
    })
    expect(renderedShared).toContain('Shared family thread includes child profile (Bill)')
    expect(renderedShared).toContain('NEVER suggest calorie limits, calorie deficits, restrictive dieting, or weight loss for children')

    // Managed profile (even without role='child') also activates pediatric safety in household threads
    const managedEnv = makeTestEnv([
      makeMember({ id: MEMBER_AARON, userId: USER_AARON, displayName: 'Aaron', role: 'owner' }),
      makeMember({ id: MEMBER_BILL, displayName: 'Junior', role: 'adult', isManagedProfile: true }),
    ])
    const managedShared = await managedEnv.runner.buildHouseholdTemplateValues({
      householdId: HH_ID,
      memberId: MEMBER_AARON,
      agentId: 'meal-planner',
      visibility: 'household',
    })
    expect(String(managedShared.dietaryContext)).toContain('Junior')
    expect(String(managedShared.dietaryContext)).toContain('Pediatric growth-positive')

    // Also verify runTurn includes the guardrail in the actual systemPrompt sent to the model
    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
    })
    faux.setResponses([fauxAssistantMessage([fauxText('Great balanced family dinner ideas!')], { stopReason: 'stop' })])
    providers.registerRuntimeProvider(faux.provider, HH_SCOPE)
    await providers.updateAgentConfig('kitchen-chat', { providerId: 'xai', modelId: 'grok-4' })

    let sentSystemPrompt = ''
    const origComplete = providers.models.completeSimple.bind(providers.models)
    providers.models.completeSimple = async (model, context, options) => {
      sentSystemPrompt = context.systemPrompt ?? ''
      return await origComplete(model, context, options)
    }

    const turn = await runner.runTurn({
      agentId: 'kitchen-chat',
      householdId: HH_ID,
      scope: HH_SCOPE,
      userId: USER_AARON,
      memberId: MEMBER_AARON,
      visibility: 'household',
      senderDisplayName: 'Aaron',
      message: 'What should we all eat tonight?',
    })
    expect(turn.ok).toBe(true)
    expect(sentSystemPrompt).toContain('Shared family thread includes child profile (Bill)')
  })

  test('HTTP /api/agents/:agentId/turn accepts and forwards visibility and sender attribution fields', async () => {
    const { dbRuntime } = makeTestEnv()
    const created = createAgentsApp({ disableDb: true, disableMeili: true, memoryStore: dbRuntime.memory })
    try {
      const faux = fauxProvider({
        provider: 'xai',
        models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
      })
      faux.setResponses([fauxAssistantMessage([fauxText('Hey Smith Family!')], { stopReason: 'stop' })])
      created.providers.registerRuntimeProvider(faux.provider, HH_SCOPE)
      await created.providers.updateAgentConfig('kitchen-chat', { providerId: 'xai', modelId: 'grok-4' })

      const convId = '66666666-6666-4666-8666-666666666661'
      const res = await created.app.request('/api/agents/kitchen-chat/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: convId,
          householdId: HH_ID,
          scope: HH_SCOPE,
          userId: USER_AARON,
          memberId: MEMBER_AARON,
          visibility: 'household',
          senderUserId: USER_AARON,
          senderMemberId: MEMBER_AARON,
          senderDisplayName: 'Aaron',
          message: 'Hello family chat!',
        }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { ok: boolean; response: string }
      expect(body.ok).toBe(true)
      expect(body.response).toBe('Hey Smith Family!')

      expect(dbRuntime.memory.conversations.get(convId)?.visibility).toBe('household')
      const msgs = dbRuntime.memory.messages.get(convId) ?? []
      expect(msgs[0]?.senderUserId).toBe(USER_AARON)
      expect(msgs[0]?.senderMemberId).toBe(MEMBER_AARON)
      expect(msgs[0]?.senderDisplayName).toBe('Aaron')
    } finally {
      await created.close()
    }
  })
})
