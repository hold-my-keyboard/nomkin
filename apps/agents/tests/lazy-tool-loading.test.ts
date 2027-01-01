import { describe, expect, test } from 'bun:test'
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai'
import { AGENT_ROSTER } from '@meal-plan/ai'
import { normalizeDiabetesProfile } from '@meal-plan/domain'
import { createAgentsApp } from '../src/app'
import {
  activateToolPacks,
  buildLoadToolsPiTool,
  FAMILY_MESSAGE_TOOL_NAMES,
  GLUCOSE_TOOL_NAMES,
  LOAD_TOOLS_NAME,
  matchToolPacksForMessage,
  selectLazyToolsForTurn,
  type ToolPackId,
} from '../src/tool-packs'
import { getAppWideMemoryStore } from '../src/tools-app-wide'

const KITCHEN_CHAT_TOOLS = AGENT_ROSTER.find((r) => r.id === 'kitchen-chat')!.defaultTools

function extractToolsFromPiContext(piCtx: {
  messages: Array<{ role: string; toolsAdded?: Array<{ name: string; description?: string }> }>
}): Array<{ name: string; description?: string }> {
  const sys = piCtx.messages.find((m) => m.role === 'system')
  return sys?.toolsAdded ?? []
}

describe('Lazy Tool Loading (Household Gating + Pre-Router + load_tools)', () => {
  test('selectLazyToolsForTurn sends only 4 core tools + load_tools on a plain message', () => {
    const sel = selectLazyToolsForTurn({
      agentId: 'kitchen-chat',
      enabledToolNames: KITCHEN_CHAT_TOOLS,
      message: 'I had two scrambled eggs and toast',
    })

    expect(sel.activeToolNames).toEqual([
      'get_day_food_logs',
      'log_meal_capture',
      'log_food',
      'get_household_overview',
    ])
    expect(sel.activePacks.size).toBe(0)
    expect(sel.deferredPacks.map((p) => p.id)).toEqual([
      'food_edit',
      'glucose',
      'meal_plan',
      'groceries',
      'pantry',
      'family_messages',
    ])

    const loader = buildLoadToolsPiTool(sel.deferredPacks)
    expect(loader).not.toBeNull()
    expect(loader!.name).toBe(LOAD_TOOLS_NAME)
  })

  test('matchToolPacksForMessage pre-activates matching packs with zero extra LLM steps', () => {
    expect(matchToolPacksForMessage("Log Bill's blood sugar 118 and 4 units Humalog")).toEqual(['glucose'])
    expect(matchToolPacksForMessage('Add milk and eggs to the grocery list')).toEqual(['groceries'])
    expect(matchToolPacksForMessage('What is expiring in the fridge?')).toEqual(['pantry'])
    expect(matchToolPacksForMessage('Tell Barb dinner is at 6')).toEqual(['meal_plan', 'family_messages'])
    expect(matchToolPacksForMessage('Delete my duplicate lunch entry')).toEqual(['food_edit', 'meal_plan'])
  })

  test('activateToolPacks respects enabledToolNames and never unlocks disabled or web tools', () => {
    const enabledWithoutGlucose = KITCHEN_CHAT_TOOLS.filter((t) => !GLUCOSE_TOOL_NAMES.includes(t))
    const activePacks = new Set<ToolPackId>()

    const res = activateToolPacks({
      requestedPacks: ['glucose', 'groceries', 'nonexistent_pack'],
      enabledToolNames: enabledWithoutGlucose,
      activePacks,
    })

    expect(res.loadedPacks).toEqual(['groceries'])
    expect(res.loadedTools).toEqual(['get_shopping_lists', 'add_to_shopping_list', 'search_catalog'])
    expect(res.activeToolNames).not.toContain('log_glucose_reading')
    expect(res.activeToolNames).not.toContain('search_web')
  })

  test('runner gates out diabetes and family-message tools for a non-diabetic 1-member household', async () => {
    const app = createAgentsApp({ disableDb: true, disableMeili: true, startSolidifierPoller: false })
    const hhId = '11111111-1111-4111-8111-111111111111'
    const scope = `household:${hhId}` as const

    app.dbRuntime.memory.agentConfigs.set('kitchen-chat', {
      agentId: 'kitchen-chat',
      providerId: 'xai',
      modelId: 'grok-4',
      effort: 'low',
      speed: 'standard',
      decisionProviderId: null,
      decisionModelId: null,
      enabledTools: {},
      updatedAt: new Date(),
    })

    const memStore = getAppWideMemoryStore(app.dbRuntime.memory)
    memStore.householdMembers.set('member-solo', {
      id: 'member-solo',
      householdId: hhId,
      userId: 'user-solo',
      displayName: 'Alex',
      role: 'owner',
      isManagedProfile: false,
      birthYear: 1990,
      sex: 'male',
      heightCm: 175,
      weightKg: 75,
      activityLevel: 'moderate',
      goalKind: 'maintain',
      dailyCalorieTarget: 2000,
      dailyProteinTargetG: 140,
      dailyCarbsTargetG: 200,
      dailyFatTargetG: 65,
      dailyFiberTargetG: 30,
      allergies: [],
      dislikes: [],
      dietaryPreferences: [],
      medicalNotes: [],
      diabetesProfileJson: null,
    })

    let seenToolNames: string[] = []
    let seenLoaderDesc = ''
    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
    })
    app.providers.registerRuntimeProvider(faux.provider, scope)
    faux.setResponses([
      (piCtx) => {
        const tools = extractToolsFromPiContext(piCtx as never)
        seenToolNames = tools.map((t) => t.name)
        seenLoaderDesc = tools.find((t) => t.name === LOAD_TOOLS_NAME)?.description ?? ''
        return fauxAssistantMessage('Logged your eggs!')
      },
    ])

    try {
      const res = await app.runner.runTurn({
        agentId: 'kitchen-chat',
        householdId: hhId,
        scope,
        memberId: 'member-solo',
        message: 'Check my sugar and tell everyone hello',
      })

      expect(res.ok).toBe(true)
      for (const t of GLUCOSE_TOOL_NAMES) {
        expect(seenToolNames).not.toContain(t)
      }
      for (const t of FAMILY_MESSAGE_TOOL_NAMES) {
        expect(seenToolNames).not.toContain(t)
      }
      expect(seenLoaderDesc).not.toContain('glucose')
      expect(seenLoaderDesc).not.toContain('family_messages')
    } finally {
      await app.close()
    }
  })

  test('runner dynamically loads deferred packs via load_tools and keeps them sticky across turns', async () => {
    const app = createAgentsApp({ disableDb: true, disableMeili: true, startSolidifierPoller: false })
    const hhId = '22222222-2222-4222-8222-222222222222'
    const scope = `household:${hhId}` as const

    app.dbRuntime.memory.agentConfigs.set('kitchen-chat', {
      agentId: 'kitchen-chat',
      providerId: 'xai',
      modelId: 'grok-4',
      effort: 'low',
      speed: 'standard',
      decisionProviderId: null,
      decisionModelId: null,
      enabledTools: {},
      updatedAt: new Date(),
    })

    const memStore = getAppWideMemoryStore(app.dbRuntime.memory)
    memStore.householdMembers.set('member-bill', {
      id: 'member-bill',
      householdId: hhId,
      userId: 'user-bill',
      displayName: 'Bill',
      role: 'adult',
      isManagedProfile: false,
      birthYear: 1965,
      sex: 'male',
      heightCm: 178,
      weightKg: 82,
      activityLevel: 'light',
      goalKind: 'maintain',
      dailyCalorieTarget: 2000,
      dailyProteinTargetG: 140,
      dailyCarbsTargetG: 150,
      dailyFatTargetG: 70,
      dailyFiberTargetG: 30,
      allergies: [],
      dislikes: [],
      dietaryPreferences: [],
      medicalNotes: ['Type 1 diabetes'],
      diabetesProfileJson: normalizeDiabetesProfile({ diabetesType: 'type1', glucoseUnit: 'mg/dL' }),
    })

    const stepTools: string[][] = []
    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
    })
    app.providers.registerRuntimeProvider(faux.provider, scope)
    faux.setResponses([
      (piCtx) => {
        stepTools.push(extractToolsFromPiContext(piCtx as never).map((t) => t.name))
        return fauxAssistantMessage([fauxToolCall(LOAD_TOOLS_NAME, { packs: ['glucose'] })], {
          stopReason: 'toolUse',
        })
      },
      (piCtx) => {
        stepTools.push(extractToolsFromPiContext(piCtx as never).map((t) => t.name))
        return fauxAssistantMessage('Ready to log your reading.')
      },
      (piCtx) => {
        stepTools.push(extractToolsFromPiContext(piCtx as never).map((t) => t.name))
        return fauxAssistantMessage('Still have glucose tools loaded.')
      },
    ])

    try {
      const turn1 = await app.runner.runTurn({
        agentId: 'kitchen-chat',
        householdId: hhId,
        scope,
        memberId: 'member-bill',
        message: 'Feeling a little off right now',
      })

      expect(turn1.ok).toBe(true)
      expect(stepTools[0]).toContain(LOAD_TOOLS_NAME)
      expect(stepTools[0]).not.toContain('log_glucose_reading')
      expect(stepTools[1]).toContain('log_glucose_reading')
      expect(stepTools[1]).toContain('log_insulin_dose')

      const turn2 = await app.runner.runTurn({
        agentId: 'kitchen-chat',
        conversationId: turn1.conversationId,
        householdId: hhId,
        scope,
        memberId: 'member-bill',
        message: 'It was 115',
      })

      expect(turn2.ok).toBe(true)
      expect(stepTools[2]).toContain('log_glucose_reading')
    } finally {
      await app.close()
    }
  })

  test('calling load_tools alone followed by an empty response still fails loudly (Nothing was saved)', async () => {
    const app = createAgentsApp({ disableDb: true, disableMeili: true, startSolidifierPoller: false })
    const hhId = '33333333-3333-4333-8333-333333333333'
    const scope = `household:${hhId}` as const

    app.dbRuntime.memory.agentConfigs.set('kitchen-chat', {
      agentId: 'kitchen-chat',
      providerId: 'xai',
      modelId: 'grok-4',
      effort: 'low',
      speed: 'standard',
      decisionProviderId: null,
      decisionModelId: null,
      enabledTools: {},
      updatedAt: new Date(),
    })

    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
    })
    app.providers.registerRuntimeProvider(faux.provider, scope)
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall(LOAD_TOOLS_NAME, { packs: ['groceries'] })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage(''),
    ])

    try {
      const res = await app.runner.runTurn({
        agentId: 'kitchen-chat',
        householdId: hhId,
        scope,
        message: 'Hello there',
      })

      expect(res.ok).toBe(false)
      expect(res.error).toContain('Nothing was saved')
      expect(res.response).not.toContain('Done')
    } finally {
      await app.close()
    }
  })

  test('household diabetes gating keeps glucose tools when diabetes is recorded only in medicalNotes', async () => {
    const app = createAgentsApp({ disableDb: true, disableMeili: true, startSolidifierPoller: false })
    const hhId = '44444444-4444-4444-8444-444444444444'
    const scope = `household:${hhId}` as const

    app.dbRuntime.memory.agentConfigs.set('kitchen-chat', {
      agentId: 'kitchen-chat',
      providerId: 'xai',
      modelId: 'grok-4',
      effort: 'low',
      speed: 'standard',
      decisionProviderId: null,
      decisionModelId: null,
      enabledTools: {},
      updatedAt: new Date(),
    })

    const memStore = getAppWideMemoryStore(app.dbRuntime.memory)
    memStore.householdMembers.set('member-notes-only', {
      id: 'member-notes-only',
      householdId: hhId,
      userId: 'user-notes-only',
      displayName: 'Sam',
      role: 'owner',
      isManagedProfile: false,
      birthYear: 1972,
      sex: 'male',
      heightCm: 176,
      weightKg: 80,
      activityLevel: 'moderate',
      goalKind: 'maintain',
      dailyCalorieTarget: 2000,
      dailyProteinTargetG: 140,
      dailyCarbsTargetG: 160,
      dailyFatTargetG: 70,
      dailyFiberTargetG: 30,
      allergies: [],
      dislikes: [],
      dietaryPreferences: [],
      medicalNotes: ['Type 1 diabetes'],
      diabetesProfileJson: null,
    })

    let seenToolNames: string[] = []
    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
    })
    app.providers.registerRuntimeProvider(faux.provider, scope)
    faux.setResponses([
      (piCtx) => {
        seenToolNames = extractToolsFromPiContext(piCtx as never).map((t) => t.name)
        return fauxAssistantMessage('Ready to log your reading.')
      },
    ])

    try {
      const res = await app.runner.runTurn({
        agentId: 'kitchen-chat',
        householdId: hhId,
        scope,
        memberId: 'member-notes-only',
        message: 'My fasting blood sugar is 112',
      })

      expect(res.ok).toBe(true)
      expect(seenToolNames).toContain('log_glucose_reading')
      expect(seenToolNames).toContain('log_insulin_dose')
    } finally {
      await app.close()
    }
  })

  test('non-lazy agent rejects load_tools as disabled and preserves all active tools', async () => {
    const app = createAgentsApp({ disableDb: true, disableMeili: true, startSolidifierPoller: false })
    const hhId = '55555555-5555-4555-8555-555555555555'
    const scope = `household:${hhId}` as const

    app.dbRuntime.memory.agentConfigs.set('meal-planner', {
      agentId: 'meal-planner',
      providerId: 'xai',
      modelId: 'grok-4',
      effort: 'low',
      speed: 'standard',
      decisionProviderId: null,
      decisionModelId: null,
      enabledTools: {},
      updatedAt: new Date(),
    })

    const stepTools: string[][] = []
    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
    })
    app.providers.registerRuntimeProvider(faux.provider, scope)
    faux.setResponses([
      (piCtx) => {
        stepTools.push(extractToolsFromPiContext(piCtx as never).map((t) => t.name))
        return fauxAssistantMessage([fauxToolCall(LOAD_TOOLS_NAME, { packs: ['glucose'] })], {
          stopReason: 'toolUse',
        })
      },
      (piCtx) => {
        stepTools.push(extractToolsFromPiContext(piCtx as never).map((t) => t.name))
        return fauxAssistantMessage('Kept all meal planner tools.')
      },
    ])

    try {
      const res = await app.runner.runTurn({
        agentId: 'meal-planner',
        householdId: hhId,
        scope,
        message: 'Plan dinner for this week',
      })

      expect(res.ok).toBe(true)
      expect(stepTools[0]).not.toContain(LOAD_TOOLS_NAME)
      expect(stepTools[0]).toContain('save_meal_plan')
      expect(stepTools[1]).toEqual(stepTools[0])
      const loaderTrace = res.trace.find((t) => t.kind === 'tool' && t.name === LOAD_TOOLS_NAME)
      expect(loaderTrace?.kind).toBe('tool')
      if (loaderTrace?.kind === 'tool') {
        expect(loaderTrace.error).toBe(true)
        expect(loaderTrace.output).toContain('disabled for this session')
      }
    } finally {
      await app.close()
    }
  })

  test('load_tools returns ok:false and names unavailable packs when disabled or unknown', async () => {
    const app = createAgentsApp({ disableDb: true, disableMeili: true, startSolidifierPoller: false })
    const hhId = '66666666-6666-4666-8666-666666666666'
    const scope = `household:${hhId}` as const

    app.dbRuntime.memory.agentConfigs.set('kitchen-chat', {
      agentId: 'kitchen-chat',
      providerId: 'xai',
      modelId: 'grok-4',
      effort: 'low',
      speed: 'standard',
      decisionProviderId: null,
      decisionModelId: null,
      enabledTools: {},
      updatedAt: new Date(),
    })

    const memStore = getAppWideMemoryStore(app.dbRuntime.memory)
    memStore.householdMembers.set('member-solo-2', {
      id: 'member-solo-2',
      householdId: hhId,
      userId: 'user-solo-2',
      displayName: 'Pat',
      role: 'owner',
      isManagedProfile: false,
      birthYear: 1990,
      sex: 'female',
      heightCm: 168,
      weightKg: 65,
      activityLevel: 'moderate',
      goalKind: 'maintain',
      dailyCalorieTarget: 1900,
      dailyProteinTargetG: 120,
      dailyCarbsTargetG: 190,
      dailyFatTargetG: 65,
      dailyFiberTargetG: 28,
      allergies: [],
      dislikes: [],
      dietaryPreferences: [],
      medicalNotes: [],
      diabetesProfileJson: null,
    })

    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
    })
    app.providers.registerRuntimeProvider(faux.provider, scope)
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall(LOAD_TOOLS_NAME, { packs: ['glucose', 'bogus_pack'] })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('Those packs are not enabled for this household.'),
    ])

    try {
      const res = await app.runner.runTurn({
        agentId: 'kitchen-chat',
        householdId: hhId,
        scope,
        memberId: 'member-solo-2',
        message: 'Hello',
      })

      expect(res.ok).toBe(true)
      const loaderTrace = res.trace.find((t) => t.kind === 'tool' && t.name === LOAD_TOOLS_NAME)
      expect(loaderTrace?.kind).toBe('tool')
      if (loaderTrace?.kind === 'tool') {
        expect(loaderTrace.error).toBe(true)
        expect(loaderTrace.output).toContain('"ok":false')
        expect(loaderTrace.output).toContain('glucose')
        expect(loaderTrace.output).toContain('bogus_pack')
      }
    } finally {
      await app.close()
    }
  })

  test('system prompt lists only active tools plus load_tools and omits deferred tools', async () => {
    const app = createAgentsApp({ disableDb: true, disableMeili: true, startSolidifierPoller: false })
    const hhId = '77777777-7777-4777-8777-777777777777'
    const scope = `household:${hhId}` as const

    app.dbRuntime.memory.agentConfigs.set('kitchen-chat', {
      agentId: 'kitchen-chat',
      providerId: 'xai',
      modelId: 'grok-4',
      effort: 'low',
      speed: 'standard',
      decisionProviderId: null,
      decisionModelId: null,
      enabledTools: {},
      updatedAt: new Date(),
    })

    let capturedSystemPrompt = ''
    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
    })
    app.providers.registerRuntimeProvider(faux.provider, scope)
    faux.setResponses([
      (piCtx) => {
        const sys = (piCtx as { messages: Array<{ role: string; content?: unknown }> }).messages.find(
          (m) => m.role === 'system',
        )
        capturedSystemPrompt = typeof sys?.content === 'string' ? sys.content : JSON.stringify(sys?.content ?? '')
        return fauxAssistantMessage('Logged your toast.')
      },
    ])

    try {
      const res = await app.runner.runTurn({
        agentId: 'kitchen-chat',
        householdId: hhId,
        scope,
        message: 'I had two scrambled eggs and toast',
      })

      expect(res.ok).toBe(true)
      const activeToolsLine = capturedSystemPrompt
        .split('\n')
        .find((line) => line.startsWith('Available native tools:'))
      expect(activeToolsLine).toBeDefined()
      expect(activeToolsLine).toContain('log_meal_capture')
      expect(activeToolsLine).toContain(LOAD_TOOLS_NAME)
      expect(activeToolsLine).not.toContain('add_to_shopping_list')
      expect(activeToolsLine).not.toContain('delete_food_log')
      expect(capturedSystemPrompt).toContain('Deferred tool packs available via `load_tools`:')
    } finally {
      await app.close()
    }
  })

  test('web-capable turns skip conditional diabetes gating so tool presence never leaks diabetes status', async () => {
    const runMealPlannerForHousehold = async (isDiabetic: boolean) => {
      const app = createAgentsApp({ disableDb: true, disableMeili: true, startSolidifierPoller: false })
      const hhId = isDiabetic
        ? '88888888-8888-4888-8888-888888888881'
        : '88888888-8888-4888-8888-888888888882'
      const scope = `household:${hhId}` as const

      app.dbRuntime.memory.agentConfigs.set('meal-planner', {
        agentId: 'meal-planner',
        providerId: 'xai',
        modelId: 'grok-4',
        effort: 'low',
        speed: 'standard',
        decisionProviderId: null,
        decisionModelId: null,
        enabledTools: {},
        updatedAt: new Date(),
      })

      const memStore = getAppWideMemoryStore(app.dbRuntime.memory)
      memStore.householdMembers.set(`member-${isDiabetic ? 'd' : 'nd'}`, {
        id: `member-${isDiabetic ? 'd' : 'nd'}`,
        householdId: hhId,
        userId: `user-${isDiabetic ? 'd' : 'nd'}`,
        displayName: 'Alex',
        role: 'owner',
        isManagedProfile: false,
        birthYear: 1985,
        sex: 'male',
        heightCm: 178,
        weightKg: 80,
        activityLevel: 'moderate',
        goalKind: 'maintain',
        dailyCalorieTarget: 2000,
        dailyProteinTargetG: 140,
        dailyCarbsTargetG: 180,
        dailyFatTargetG: 65,
        dailyFiberTargetG: 30,
        allergies: [],
        dislikes: [],
        dietaryPreferences: [],
        medicalNotes: isDiabetic ? ['Type 1 diabetes'] : [],
        diabetesProfileJson: isDiabetic
          ? normalizeDiabetesProfile({ diabetesType: 'type1', glucoseUnit: 'mg/dL' })
          : null,
      })

      let seenToolNames: string[] = []
      const faux = fauxProvider({
        provider: 'xai',
        models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
      })
      app.providers.registerRuntimeProvider(faux.provider, scope)
      faux.setResponses([
        (piCtx) => {
          seenToolNames = extractToolsFromPiContext(piCtx as never).map((t) => t.name)
          return fauxAssistantMessage('Planned your dinners.')
        },
      ])

      try {
        const res = await app.runner.runTurn({
          agentId: 'meal-planner',
          householdId: hhId,
          scope,
          message: 'Plan dinners for this week',
        })
        expect(res.ok).toBe(true)
        return seenToolNames
      } finally {
        await app.close()
      }
    }

    const diabeticTools = await runMealPlannerForHousehold(true)
    const nonDiabeticTools = await runMealPlannerForHousehold(false)
    expect(diabeticTools).toEqual(nonDiabeticTools)
    expect(nonDiabeticTools).toContain('hunt_recipes')
  })
})
