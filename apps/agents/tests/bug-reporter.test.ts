import { describe, expect, test } from 'bun:test'
import { AGENT_ROSTER } from '@meal-plan/ai'
import { BrowserServiceClient } from '@meal-plan/crawler'
import { createAgentsApp } from '../src/app'
import { formatProviderErrorMessage, PARALLEL_READ_ONLY_TOOLS } from '../src/runner'
import { dispatchTool, TOOL_REGISTRY, type ToolExecutionContext } from '../src/tools'
import { getAppWideMemoryStore } from '../src/tools-app-wide'

const HH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_HH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab'
const MEMBER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1'
const USER_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1'
const CONV_UUID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

function makeTestApp() {
  return createAgentsApp({
    disableDb: true,
    disableMeili: true,
    startSolidifierPoller: false,
  })
}

function seedHousehold(app: ReturnType<typeof makeTestApp>) {
  const mem = getAppWideMemoryStore(app.dbRuntime.memory)
  mem.households.set(HH_ID, {
    id: HH_ID,
    name: 'Smith Family',
    zipCode: '46530',
    maxTravelMiles: 15,
    weeklyGroceryBudgetCents: 20000,
    kitchenEquipment: ['oven'],
  })
  mem.householdMembers.set(MEMBER_ID, {
    id: MEMBER_ID,
    householdId: HH_ID,
    userId: USER_ID,
    displayName: 'Aaron',
    role: 'owner',
    isManagedProfile: false,
    birthYear: 1985,
    sex: 'male',
    heightCm: 180,
    weightKg: 80,
    activityLevel: 'moderate',
    goalKind: 'maintain',
    dailyCalorieTarget: 2200,
    dailyProteinTargetG: 160,
    dailyCarbsTargetG: 220,
    dailyFatTargetG: 70,
    dailyFiberTargetG: 32,
    allergies: [],
    dislikes: [],
    medicalNotes: [],
    dietaryPreferences: [],
  })
}

function makeCtx(
  app: ReturnType<typeof makeTestApp>,
  overrides?: Partial<ToolExecutionContext>,
): ToolExecutionContext {
  return {
    dbRuntime: app.dbRuntime,
    providers: app.providers,
    browserClient: new BrowserServiceClient({ baseUrl: 'http://127.0.0.1:0' }),
    householdId: HH_ID,
    memberId: MEMBER_ID,
    userId: USER_ID,
    timeZone: 'America/New_York',
    sessionId: CONV_UUID,
    trace: [],
    collectedProductCards: [],
    collectedLoggedItems: [],
    collectedFamilyMessages: [],
    ...overrides,
  }
}

describe('bug-reporter tools, profile, and error formatting', () => {
  test('registers bug-reporter default tools in TOOL_REGISTRY with expected scopes and parallelism', () => {
    const profile = AGENT_ROSTER.find((a) => a.id === 'bug-reporter')
    expect(profile).toBeDefined()
    for (const toolName of profile!.defaultTools) {
      expect(TOOL_REGISTRY[toolName]).toBeDefined()
    }
    expect(TOOL_REGISTRY.create_bug_report?.requiresHouseholdId).toBe(true)
    expect(TOOL_REGISTRY.list_bug_reports?.requiresHouseholdId).toBe(true)
    expect(PARALLEL_READ_ONLY_TOOLS.has('list_bug_reports')).toBe(true)
    expect(PARALLEL_READ_ONLY_TOOLS.has('create_bug_report')).toBe(false)
  })

  test('create_bug_report and list_bug_reports work in memory mode with household scoping', async () => {
    const app = makeTestApp()
    seedHousehold(app)
    const ctx = makeCtx(app)

    const created = await dispatchTool(
      'create_bug_report',
      {
        title: 'Shopping list checkmarks reset after refresh',
        description: 'Checked grocery items revert to unchecked when reloading /shopping.',
        reproSteps: '1. Open /shopping\n2. Check off milk\n3. Refresh page',
        expectedBehavior: 'Milk stays checked off.',
        actualBehavior: 'Milk appears unchecked again.',
        pageUrl: '/shopping',
        severity: 'high',
        category: 'sync',
      },
      ctx,
    )
    expect(created.ok).toBe(true)
    const createdRaw = created.raw as {
      ok: boolean
      bugReport: {
        id: string
        title: string
        severity: string
        category: string
        status: string
        adminUrl: string
      }
    }
    expect(createdRaw.ok).toBe(true)
    expect(createdRaw.bugReport.id).toBeTruthy()
    expect(createdRaw.bugReport.title).toBe('Shopping list checkmarks reset after refresh')
    expect(createdRaw.bugReport.severity).toBe('high')
    expect(createdRaw.bugReport.category).toBe('sync')
    expect(createdRaw.bugReport.status).toBe('open')
    expect(createdRaw.bugReport.adminUrl).toBe('/admin/bugs')

    const second = await dispatchTool(
      'create_bug_report',
      {
        title: 'Chat scroll jumps on mobile',
        description: 'Long replies jump to the top on iOS Safari.',
      },
      makeCtx(app, { sessionId: 'non-uuid-session' }),
    )
    expect(second.ok).toBe(true)
    const secondRaw = second.raw as { bugReport: { severity: string; category: string } }
    expect(secondRaw.bugReport.severity).toBe('medium')
    expect(secondRaw.bugReport.category).toBe('other')

    const listed = await dispatchTool('list_bug_reports', { status: 'open', limit: 10 }, ctx)
    expect(listed.ok).toBe(true)
    const listedRaw = listed.raw as {
      ok: boolean
      count: number
      bugReports: Array<{
        title: string
        reporterDisplayName: string | null
        conversationId: string | null
      }>
    }
    expect(listedRaw.count).toBe(2)
    expect(listedRaw.bugReports[0]!.title).toBe('Chat scroll jumps on mobile')
    expect(listedRaw.bugReports[0]!.conversationId).toBeNull()
    expect(listedRaw.bugReports[1]!.title).toBe('Shopping list checkmarks reset after refresh')
    expect(listedRaw.bugReports[1]!.reporterDisplayName).toBe('Aaron')
    expect(listedRaw.bugReports[1]!.conversationId).toBe(CONV_UUID)

    const otherHouseholdList = await dispatchTool(
      'list_bug_reports',
      {},
      makeCtx(app, { householdId: OTHER_HH_ID }),
    )
    expect(otherHouseholdList.ok).toBe(true)
    expect((otherHouseholdList.raw as { count: number }).count).toBe(0)

    const resolvedList = await dispatchTool('list_bug_reports', { status: 'resolved' }, ctx)
    expect(resolvedList.ok).toBe(true)
    expect((resolvedList.raw as { count: number }).count).toBe(0)

    const missingHousehold = await dispatchTool(
      'create_bug_report',
      { title: 'Missing hh', description: 'Should fail without householdId' },
      makeCtx(app, { householdId: undefined }),
    )
    expect(missingHousehold.ok).toBe(false)
  })

  test('renders profiles/bug-reporter with familyName and roomContext', async () => {
    const app = makeTestApp()
    seedHousehold(app)
    const registry = await app.docsManager.getEffectiveRegistry()

    const privateValues = await app.runner.buildHouseholdTemplateValues({
      householdId: HH_ID,
      memberId: MEMBER_ID,
      userId: USER_ID,
      agentId: 'bug-reporter',
      visibility: 'private',
    })
    const privatePrompt = app.docsManager.renderAgentSystemPrompt({
      agentId: 'bug-reporter',
      registry,
      templateValues: privateValues,
      enabledToolNames: ['create_bug_report', 'list_bug_reports', 'get_household_overview'],
      includeToolDocs: false,
    })
    expect(privatePrompt).toContain('Smith Family')
    expect(privatePrompt).toContain('a **private 1-on-1 conversation**')
    expect(privatePrompt).toContain('/admin/bugs')
    expect(privatePrompt).not.toContain('{{roomContext}}')
    expect(privatePrompt).not.toContain('{{familyName}}')

    const sharedValues = await app.runner.buildHouseholdTemplateValues({
      householdId: HH_ID,
      memberId: MEMBER_ID,
      userId: USER_ID,
      agentId: 'bug-reporter',
      visibility: 'household',
    })
    const sharedPrompt = app.docsManager.renderAgentSystemPrompt({
      agentId: 'bug-reporter',
      registry,
      templateValues: sharedValues,
      enabledToolNames: ['create_bug_report', 'list_bug_reports', 'get_household_overview'],
      includeToolDocs: false,
    })
    expect(sharedPrompt).toContain('a **shared family group chat**')
    expect(sharedPrompt).not.toContain('{{roomContext}}')
  })

  test('formatProviderErrorMessage turns raw Gemini 429 RESOURCE_EXHAUSTED JSON into a friendly message', () => {
    const rawGemini429 = JSON.stringify({
      error: {
        code: 429,
        message: 'You exceeded your current quota, please check your plan and billing details.',
        status: 'RESOURCE_EXHAUSTED',
        details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure' }],
      },
    })

    const formatted = formatProviderErrorMessage(rawGemini429)
    expect(formatted).toContain('Rate limit reached')
    expect(formatted).not.toContain('RESOURCE_EXHAUSTED')
    expect(formatted).not.toContain('type.googleapis.com')

    expect(formatProviderErrorMessage('Network connection reset')).toBe('Network connection reset')
    expect(formatProviderErrorMessage('   ')).toBe('Model request failed.')
  })
})
