import { describe, expect, test } from 'bun:test'
import { AGENT_ROSTER } from '@meal-plan/ai'
import { BrowserServiceClient } from '@meal-plan/crawler'
import { createAgentsApp } from '../src/app'
import {
  buildDeterministicToolFallback,
  formatProviderErrorMessage,
  PARALLEL_READ_ONLY_TOOLS,
} from '../src/runner'
import { dispatchTool, TOOL_REGISTRY, type ToolExecutionContext } from '../src/tools'
import { getBugReportMemoryStore } from '../src/tools/bug-reports'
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
  test('registers bug-reporter default tools in TOOL_REGISTRY without get_household_overview', () => {
    const profile = AGENT_ROSTER.find((a) => a.id === 'bug-reporter')
    expect(profile).toBeDefined()
    expect(profile!.defaultTools).toEqual(['create_bug_report', 'list_bug_reports'])
    expect(profile!.defaultTools).not.toContain('get_household_overview')
    for (const toolName of profile!.defaultTools) {
      expect(TOOL_REGISTRY[toolName]).toBeDefined()
    }
    expect(TOOL_REGISTRY.create_bug_report?.requiresHouseholdId).toBe(true)
    expect(TOOL_REGISTRY.list_bug_reports?.requiresHouseholdId).toBe(true)
    expect(PARALLEL_READ_ONLY_TOOLS.has('list_bug_reports')).toBe(true)
    expect(PARALLEL_READ_ONLY_TOOLS.has('create_bug_report')).toBe(false)
  })

  test('create_bug_report returns ok: false when DB is unavailable and enforces field length limits', async () => {
    const app = makeTestApp()
    seedHousehold(app)
    const ctx = makeCtx(app)

    const unavailable = await dispatchTool(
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
    expect(unavailable.ok).toBe(false)
    const unavailableRaw = unavailable.raw as { ok: boolean; error: string }
    expect(unavailableRaw.ok).toBe(false)
    expect(unavailableRaw.error).toContain('database is unavailable')
    expect(unavailableRaw.error).toContain('no bug report was saved')
    expect(getBugReportMemoryStore(app.dbRuntime.memory)).toHaveLength(0)

    const tooLongDescription = await dispatchTool(
      'create_bug_report',
      { title: 'Too long description', description: 'a'.repeat(10001) },
      ctx,
    )
    expect(tooLongDescription.ok).toBe(false)

    const tooLongRepro = await dispatchTool(
      'create_bug_report',
      { title: 'Too long repro', description: 'Valid', reproSteps: 'a'.repeat(10001) },
      ctx,
    )
    expect(tooLongRepro.ok).toBe(false)

    const tooLongExpected = await dispatchTool(
      'create_bug_report',
      { title: 'Too long expected', description: 'Valid', expectedBehavior: 'a'.repeat(4001) },
      ctx,
    )
    expect(tooLongExpected.ok).toBe(false)

    const tooLongActual = await dispatchTool(
      'create_bug_report',
      { title: 'Too long actual', description: 'Valid', actualBehavior: 'a'.repeat(4001) },
      ctx,
    )
    expect(tooLongActual.ok).toBe(false)

    const tooLongPageUrl = await dispatchTool(
      'create_bug_report',
      { title: 'Too long URL', description: 'Valid', pageUrl: '/' + 'a'.repeat(1000) },
      ctx,
    )
    expect(tooLongPageUrl.ok).toBe(false)

    const missingHousehold = await dispatchTool(
      'create_bug_report',
      { title: 'Missing hh', description: 'Should fail without householdId' },
      makeCtx(app, { householdId: undefined }),
    )
    expect(missingHousehold.ok).toBe(false)
  })

  test('list_bug_reports scopes by household and status', async () => {
    const app = makeTestApp()
    seedHousehold(app)
    const ctx = makeCtx(app)
    const now = new Date().toISOString()

    getBugReportMemoryStore(app.dbRuntime.memory).push(
      {
        id: '11111111-1111-4111-8111-111111111111',
        householdId: HH_ID,
        reporterUserId: USER_ID,
        reporterMemberId: MEMBER_ID,
        reporterDisplayName: 'Aaron',
        title: 'Shopping list checkmarks reset after refresh',
        description: 'Checked grocery items revert to unchecked when reloading /shopping.',
        reproSteps: null,
        expectedBehavior: null,
        actualBehavior: null,
        pageUrl: '/shopping',
        severity: 'high',
        category: 'sync',
        status: 'open',
        conversationId: CONV_UUID,
        githubIssueUrl: null,
        metadataJson: {},
        createdAt: now,
        updatedAt: now,
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        householdId: HH_ID,
        reporterUserId: USER_ID,
        reporterMemberId: MEMBER_ID,
        reporterDisplayName: 'Aaron',
        title: 'Chat scroll jumps on mobile',
        description: 'Long replies jump to the top on iOS Safari.',
        reproSteps: null,
        expectedBehavior: null,
        actualBehavior: null,
        pageUrl: null,
        severity: 'medium',
        category: 'other',
        status: 'open',
        conversationId: null,
        githubIssueUrl: null,
        metadataJson: {},
        createdAt: now,
        updatedAt: now,
      },
    )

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
  })

  test('renders profiles/bug-reporter with currentTime, privacy notice, and no /admin/bugs link', async () => {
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
      enabledToolNames: ['create_bug_report', 'list_bug_reports'],
      includeToolDocs: false,
    })
    expect(privatePrompt).toContain('Smith Family')
    expect(privatePrompt).toContain('a **private 1-on-1 conversation**')
    expect(privatePrompt).toContain('all household members and the site admins can read the report')
    expect(privatePrompt).toContain('site admin reviews the report')
    expect(privatePrompt).not.toContain('/admin/bugs')
    expect(privatePrompt).not.toContain('{{nowClock}}')
    expect(privatePrompt).not.toContain('{{currentTime}}')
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
      enabledToolNames: ['create_bug_report', 'list_bug_reports'],
      includeToolDocs: false,
    })
    expect(sharedPrompt).toContain('a **shared family group chat**')
    expect(sharedPrompt).not.toContain('{{roomContext}}')
  })

  test('formatProviderErrorMessage formats raw 429 JSON while preserving readable Google AI Ultra messages', () => {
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

    const ultraQuotaMsg = 'Google AI Ultra quota reached for gemini-2.5-pro. Resets in 12d 4h.'
    expect(formatProviderErrorMessage(ultraQuotaMsg)).toBe(ultraQuotaMsg)

    const ultraPlanMsg = 'gemini-2.5-pro is not available on the Google AI Ultra plan. Choose another model.'
    expect(formatProviderErrorMessage(ultraPlanMsg)).toBe(ultraPlanMsg)

    expect(formatProviderErrorMessage('Network connection reset')).toBe('Network connection reset')
    expect(formatProviderErrorMessage('   ')).toBe('Model request failed.')
  })

  test('buildDeterministicToolFallback handles list_bug_reports and create_bug_report accurately', () => {
    const listedEmpty = buildDeterministicToolFallback(
      { name: 'list_bug_reports', raw: { ok: true, count: 0, bugReports: [] } },
      [],
      [],
    )
    expect(listedEmpty).toContain('No new bug report was saved')

    const listedSome = buildDeterministicToolFallback(
      {
        name: 'list_bug_reports',
        raw: {
          ok: true,
          count: 1,
          bugReports: [{ title: 'Broken button', severity: 'high', status: 'open' }],
        },
      },
      [],
      [],
    )
    expect(listedSome).toContain('Listed **1** existing bug report')
    expect(listedSome).toContain('no new bug report was saved')
    expect(listedSome).toContain('Broken button')

    const createdOk = buildDeterministicToolFallback(
      {
        name: 'create_bug_report',
        raw: { ok: true, bugReport: { title: 'Broken button', severity: 'high' } },
      },
      [],
      [],
    )
    expect(createdOk).toContain('Saved bug report')
    expect(createdOk).toContain('Broken button')
    expect(createdOk).not.toContain('/admin/bugs')

    const createdFail = buildDeterministicToolFallback(
      {
        name: 'create_bug_report',
        raw: { ok: false, error: 'The database is unavailable, so no bug report was saved.' },
      },
      [],
      [],
    )
    expect(createdFail).toContain('No bug report was saved')
    expect(createdFail).not.toContain('Saved bug report')
  })
})
