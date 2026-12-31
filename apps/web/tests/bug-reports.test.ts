import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import {
  agentConversations,
  bugReports,
  householdMembers,
  type MealPlanDb,
} from '@meal-plan/db'
import {
  buildGitHubIssueUrl,
  canManageBugReport,
  CreateBugReportSchema,
  formatBugReportMarkdown,
  GITHUB_ISSUES_NEW_URL,
  UpdateBugReportSchema,
} from '../src/lib/bug-reports'
import { NOMKIN_STAFF, staffForAgentId } from '../src/lib/client/nomkin-staff'
import * as dbModule from '../src/lib/server/db'

let dbSpy: ReturnType<typeof spyOn> | null = null

function mockRouteDb(fakeDb: MealPlanDb): void {
  dbSpy?.mockRestore()
  dbSpy = spyOn(dbModule, 'getDb').mockReturnValue(fakeDb)
}

afterEach(() => {
  dbSpy?.mockRestore()
  dbSpy = null
})

describe('Bug Reports: GitHub Issue Markdown & URL Formatter', () => {
  test('formatBugReportMarkdown includes summary, context, repro steps, and expected vs actual', () => {
    const md = formatBugReportMarkdown({
      id: '11111111-1111-4111-8111-111111111111',
      title: 'Grocery list loses checked state',
      description: 'Checking off items resets when switching tabs.',
      reproSteps: '1. Open Groceries\n2. Check Milk\n3. Switch to Meals and back',
      expectedBehavior: 'Milk stays checked.',
      actualBehavior: 'Milk becomes unchecked again.',
      pageUrl: '/groceries',
      severity: 'high',
      category: 'sync',
      status: 'open',
      reporterDisplayName: 'Alex',
      createdAt: '2026-12-30T12:00:00.000Z',
    })

    expect(md).toContain('## Summary')
    expect(md).toContain('Checking off items resets when switching tabs.')
    expect(md).toContain('- **Severity:** high')
    expect(md).toContain('- **Category:** sync')
    expect(md).toContain('- **Status:** open')
    expect(md).toContain('- **Reporter:** Alex')
    expect(md).toContain('- **Page URL:** /groceries')
    expect(md).toContain('- **Bug Report ID:** `11111111-1111-4111-8111-111111111111`')
    expect(md).toContain('### Steps to Reproduce')
    expect(md).toContain('### Expected Behavior')
    expect(md).toContain('### Actual Behavior')
  })

  test('formatBugReportMarkdown omits optional sections when empty', () => {
    const md = formatBugReportMarkdown({
      title: 'Minor alignment glitch',
      description: 'Button wraps awkwardly on narrow screens.',
      severity: 'low',
      category: 'ui',
      reproSteps: null,
      expectedBehavior: '',
      actualBehavior: undefined,
      pageUrl: null,
    })

    expect(md).toContain('- **Reporter:** Unknown')
    expect(md).not.toContain('### Steps to Reproduce')
    expect(md).not.toContain('### Expected Behavior')
    expect(md).not.toContain('### Actual Behavior')
    expect(md).not.toContain('Page URL')
  })

  test('buildGitHubIssueUrl targets the nomkin issues/new endpoint with encoded title and body', () => {
    const url = buildGitHubIssueUrl({
      title: 'Meal photo upload fails on iOS',
      description: 'Selecting a HEIC image hangs indefinitely.',
      severity: 'blocker',
      category: 'chat',
      pageUrl: '/m/chat',
      reporterDisplayName: 'Sam',
    })

    expect(url.startsWith(`${GITHUB_ISSUES_NEW_URL}?`)).toBe(true)
    const parsed = new URL(url)
    expect(parsed.origin + parsed.pathname).toBe(GITHUB_ISSUES_NEW_URL)
    expect(parsed.searchParams.get('title')).toBe('[Bug] Meal photo upload fails on iOS')
    const body = parsed.searchParams.get('body') ?? ''
    expect(body).toContain('Selecting a HEIC image hangs indefinitely.')
    expect(body).toContain('- **Severity:** blocker')
    expect(body).toContain('- **Page URL:** /m/chat')
    expect(body).not.toContain('Reporter:')
    expect(body).not.toContain('Sam')
  })

  test('buildGitHubIssueUrl omits reporter name and email to prevent PII leaks', () => {
    const url = buildGitHubIssueUrl({
      title: 'Sync bug',
      description: 'Items reset after reload.',
      severity: 'medium',
      category: 'sync',
      reporterDisplayName: 'alice@example.com',
    })
    const parsed = new URL(url)
    const body = parsed.searchParams.get('body') ?? ''
    expect(body).not.toContain('Reporter')
    expect(body).not.toContain('alice@example.com')
  })

  test('buildGitHubIssueUrl truncates overly long descriptions safely', () => {
    const url = buildGitHubIssueUrl({
      title: 'Huge log dump',
      description: 'x'.repeat(9000),
      severity: 'medium',
      category: 'other',
    })
    const parsed = new URL(url)
    const body = parsed.searchParams.get('body') ?? ''
    expect(body.length).toBeLessThanOrEqual(6000)
    expect(body.endsWith('…(truncated)')).toBe(true)
  })
})

describe('Bug Reports: Zod Validation', () => {
  test('CreateBugReportSchema applies defaults and normalizes empty optional strings to null', () => {
    const parsed = CreateBugReportSchema.parse({
      title: '  Calendar jumps back a week  ',
      description: '  Clicking Next Week briefly flashes then returns to this week.  ',
      reproSteps: '   ',
      expectedBehavior: '',
      actualBehavior: null,
      pageUrl: '/meals',
      conversationId: '',
    })

    expect(parsed.title).toBe('Calendar jumps back a week')
    expect(parsed.severity).toBe('medium')
    expect(parsed.category).toBe('other')
    expect(parsed.reproSteps).toBeNull()
    expect(parsed.expectedBehavior).toBeNull()
    expect(parsed.actualBehavior).toBeNull()
    expect(parsed.pageUrl).toBe('/meals')
    expect(parsed.conversationId).toBeNull()
  })

  test('CreateBugReportSchema rejects short title/description and invalid enums', () => {
    expect(() =>
      CreateBugReportSchema.parse({ title: 'Hi', description: 'Valid description here' }),
    ).toThrow()
    expect(() =>
      CreateBugReportSchema.parse({ title: 'Valid title', description: 'bad' }),
    ).toThrow()
    expect(() =>
      CreateBugReportSchema.parse({
        title: 'Valid title',
        description: 'Valid description here',
        severity: 'critical',
      }),
    ).toThrow()
    expect(() =>
      CreateBugReportSchema.parse({
        title: 'Valid title',
        description: 'Valid description here',
        conversationId: 'not-a-uuid',
      }),
    ).toThrow()
  })

  test('UpdateBugReportSchema validates partial updates and rejects empty payloads or bad URLs', () => {
    const ok = UpdateBugReportSchema.parse({
      status: 'exported',
      githubIssueUrl: 'https://github.com/hold-my-keyboard/nomkin/issues/42',
    })
    expect(ok.status).toBe('exported')
    expect(ok.githubIssueUrl).toBe('https://github.com/hold-my-keyboard/nomkin/issues/42')
    expect(ok.reproSteps).toBeUndefined()
    expect(ok.expectedBehavior).toBeUndefined()
    expect(ok.actualBehavior).toBeUndefined()

    const clearedUrl = UpdateBugReportSchema.parse({ githubIssueUrl: '' })
    expect(clearedUrl.githubIssueUrl).toBeNull()

    expect(() => UpdateBugReportSchema.parse({})).toThrow()
    expect(() =>
      UpdateBugReportSchema.parse({ githubIssueUrl: 'javascript:alert(1)' }),
    ).toThrow()
    expect(() =>
      UpdateBugReportSchema.parse({ githubIssueUrl: 'http://github.com/hold-my-keyboard/nomkin/issues/1' }),
    ).toThrow()
    expect(() =>
      UpdateBugReportSchema.parse({ githubIssueUrl: 'https://evil.com/hold-my-keyboard/nomkin/issues/1' }),
    ).toThrow()
    expect(() =>
      UpdateBugReportSchema.parse({ githubIssueUrl: 'https://github.com.evil.com/issues/1' }),
    ).toThrow()
    expect(() => UpdateBugReportSchema.parse({ status: 'closed' })).toThrow()
  })
})

describe('Bug Reports: Role & Ownership Authorization', () => {
  const report = {
    householdId: 'hh-1',
    reporterUserId: 'user-reporter',
  }

  test('allows site admin across any household including householdless admin', () => {
    expect(
      canManageBugReport(
        { userId: 'admin-1', isAdmin: true, householdId: 'hh-other', householdRole: 'adult' },
        report,
      ),
    ).toBe(true)
    expect(
      canManageBugReport(
        { userId: 'admin-2', isAdmin: true, householdId: null, householdRole: null },
        report,
      ),
    ).toBe(true)
  })

  test('allows household owner in same household', () => {
    expect(
      canManageBugReport(
        { userId: 'owner-1', isAdmin: false, householdId: 'hh-1', householdRole: 'owner' },
        report,
      ),
    ).toBe(true)
  })

  test('allows reporter in same household regardless of role', () => {
    expect(
      canManageBugReport(
        { userId: 'user-reporter', isAdmin: false, householdId: 'hh-1', householdRole: 'child' },
        report,
      ),
    ).toBe(true)
  })

  test('rejects other adult/child members in same household and anyone in another household', () => {
    expect(
      canManageBugReport(
        { userId: 'other-adult', isAdmin: false, householdId: 'hh-1', householdRole: 'adult' },
        report,
      ),
    ).toBe(false)
    expect(
      canManageBugReport(
        { userId: 'other-owner', isAdmin: false, householdId: 'hh-2', householdRole: 'owner' },
        report,
      ),
    ).toBe(false)
    expect(
      canManageBugReport(
        { userId: 'user-reporter', isAdmin: false, householdId: 'hh-2', householdRole: 'adult' },
        report,
      ),
    ).toBe(false)
  })
})

describe('Bug Reports: Staff Mapping', () => {
  test('staffForAgentId returns Dev profile for bug-reporter', () => {
    const staff = staffForAgentId('bug-reporter')
    expect(staff).toEqual(NOMKIN_STAFF.bugReporter)
    expect(staff.id).toBe('bugReporter')
    expect(staff.name).toBe('Dev')
    expect(staff.quips.length).toBeGreaterThan(0)
  })
})

type BugReportRow = typeof bugReports.$inferSelect
type ConversationRow = typeof agentConversations.$inferSelect
type MemberRow = {
  id: string
  householdId: string
  userId: string | null
  role: 'owner' | 'adult' | 'child'
  displayName: string
  isManagedProfile?: boolean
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

function createFakeBugReportDb(seed: {
  reports: BugReportRow[]
  members: MemberRow[]
  conversations?: ConversationRow[]
}): MealPlanDb {
  const columnMap: Record<string, string> = {
    id: 'id',
    household_id: 'householdId',
    user_id: 'userId',
    status: 'status',
  }
  const conversations = seed.conversations ?? []

  function filterRows<T extends Record<string, unknown>>(rows: T[], filters: Record<string, unknown>): T[] {
    return rows.filter((row) =>
      Object.entries(filters).every(([col, val]) => {
        const prop = columnMap[col] ?? col
        return row[prop] === val
      }),
    )
  }

  return {
    select() {
      let targetTable: unknown = null
      let filters: Record<string, unknown> = {}

      const getMatched = () => {
        const rows =
          targetTable === bugReports
            ? (seed.reports as unknown as Record<string, unknown>[])
            : targetTable === householdMembers
              ? (seed.members as unknown as Record<string, unknown>[])
              : targetTable === agentConversations
                ? (conversations as unknown as Record<string, unknown>[])
                : []
        return filterRows(rows, filters)
      }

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
          return Object.assign(Promise.resolve(getMatched()), {
            limit: async (n: number) => getMatched().slice(0, n),
          })
        },
        async limit(n: number) {
          return getMatched().slice(0, n)
        },
      }
      return chain
    },
    insert(table: unknown) {
      return {
        values(val: Record<string, unknown>) {
          return {
            async returning() {
              if (table === bugReports) {
                const now = new Date()
                const row = {
                  id: '99999999-9999-4999-8999-999999999999',
                  githubIssueUrl: null,
                  createdAt: now,
                  updatedAt: now,
                  ...val,
                } as BugReportRow
                seed.reports.push(row)
                return [row]
              }
              return []
            },
          }
        },
      }
    },
    update(table: unknown) {
      return {
        set(patch: Record<string, unknown>) {
          return {
            where(expr: unknown) {
              const filters = extractEqFilters(expr)
              return {
                async returning() {
                  if (table !== bugReports) return []
                  const matched = filterRows(
                    seed.reports as unknown as Record<string, unknown>[],
                    filters,
                  )
                  for (const row of matched) {
                    Object.assign(row, patch)
                  }
                  return matched
                },
              }
            },
          }
        },
      }
    },
    delete(table: unknown) {
      return {
        async where(expr: unknown) {
          if (table !== bugReports) return
          const filters = extractEqFilters(expr)
          const remaining = seed.reports.filter(
            (row) => !filterRows([row as unknown as Record<string, unknown>], filters).length,
          )
          seed.reports.splice(0, seed.reports.length, ...remaining)
        },
      }
    },
  } as unknown as MealPlanDb
}

const HH_1 = '11111111-1111-4111-8111-111111111111'
const HH_2 = '22222222-2222-4222-8222-222222222222'
const REPORT_ID = '33333333-3333-4333-8333-333333333333'
const USER_REPORTER = '44444444-4444-4444-8444-444444444444'
const USER_ADMIN = '55555555-5555-4555-8555-555555555555'
const USER_OTHER = '66666666-6666-4666-8666-666666666666'
const CONV_OWN = '77777777-7777-4777-8777-777777777777'
const CONV_OTHER_PRIVATE = '88888888-8888-4888-8888-888888888888'
const CONV_MISSING = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function makeBugReport(overrides: Partial<BugReportRow> = {}): BugReportRow {
  const now = new Date()
  return {
    id: REPORT_ID,
    householdId: HH_1,
    reporterUserId: USER_REPORTER,
    reporterMemberId: 'member-1',
    reporterDisplayName: 'Alex',
    title: 'Existing bug',
    description: 'Something broke in the UI.',
    reproSteps: null,
    expectedBehavior: null,
    actualBehavior: null,
    pageUrl: '/groceries',
    severity: 'medium',
    category: 'ui',
    status: 'open',
    githubIssueUrl: null,
    conversationId: null,
    metadataJson: {},
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

describe('Bug Reports: API Routes Authorization & Validation', () => {
  test('non-admin PATCH rejects githubIssueUrl and admin triage statuses with 403', async () => {
    const reports = [makeBugReport()]
    mockRouteDb(createFakeBugReportDb({
      reports,
      members: [
        {
          id: 'member-1',
          householdId: HH_1,
          userId: USER_REPORTER,
          role: 'owner',
          displayName: 'Alex',
          createdAt: new Date(),
        },
      ],
    }))
    const route = await import('../src/routes/api/bug-reports/[id]/+server')
    const locals = {
      user: { id: USER_REPORTER, email: 'alex@test.local', name: 'Alex', isAdmin: false },
      householdId: HH_1,
      householdRole: 'owner',
    }

    const urlRes = await route.PATCH({
      locals,
      params: { id: REPORT_ID },
      request: new Request(`http://localhost/api/bug-reports/${REPORT_ID}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          githubIssueUrl: 'https://github.com/hold-my-keyboard/nomkin/issues/12',
        }),
      }),
    } as never)
    expect(urlRes.status).toBe(403)

    for (const status of ['triaged', 'exported', 'resolved'] as const) {
      const statusRes = await route.PATCH({
        locals,
        params: { id: REPORT_ID },
        request: new Request(`http://localhost/api/bug-reports/${REPORT_ID}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status }),
        }),
      } as never)
      expect(statusRes.status).toBe(403)
    }

    const okRes = await route.PATCH({
      locals,
      params: { id: REPORT_ID },
      request: new Request(`http://localhost/api/bug-reports/${REPORT_ID}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Updated bug title', status: 'open' }),
      }),
    } as never)
    expect(okRes.status).toBe(200)
  })

  test('householdless Site Admin succeeds on GET ?all=1, PATCH, and DELETE', async () => {
    const reports = [makeBugReport()]
    mockRouteDb(createFakeBugReportDb({
      reports,
      members: [],
    }))
    const collectionRoute = await import('../src/routes/api/bug-reports/+server')
    const itemRoute = await import('../src/routes/api/bug-reports/[id]/+server')
    const adminLocals = {
      user: { id: USER_ADMIN, email: 'admin@test.local', name: 'Admin', isAdmin: true },
      householdId: null,
      householdRole: null,
    }

    const getRes = await collectionRoute.GET({
      locals: adminLocals,
      url: new URL('http://localhost/api/bug-reports?all=1'),
    } as never)
    expect(getRes.status).toBe(200)
    const getBody = (await getRes.json()) as { bugReports: BugReportRow[] }
    expect(getBody.bugReports).toHaveLength(1)

    const patchRes = await itemRoute.PATCH({
      locals: adminLocals,
      params: { id: REPORT_ID },
      request: new Request(`http://localhost/api/bug-reports/${REPORT_ID}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          status: 'exported',
          githubIssueUrl: 'https://github.com/hold-my-keyboard/nomkin/issues/99',
        }),
      }),
    } as never)
    expect(patchRes.status).toBe(200)
    const patchBody = (await patchRes.json()) as { bugReport: BugReportRow }
    expect(patchBody.bugReport.status).toBe('exported')
    expect(patchBody.bugReport.githubIssueUrl).toBe(
      'https://github.com/hold-my-keyboard/nomkin/issues/99',
    )

    const delRes = await itemRoute.DELETE({
      locals: adminLocals,
      params: { id: REPORT_ID },
    } as never)
    expect(delRes.status).toBe(200)
    expect(reports).toHaveLength(0)
  })

  test('POST validates conversationId via assertConversationAccess', async () => {
    const reports: BugReportRow[] = []
    const now = new Date()
    mockRouteDb(createFakeBugReportDb({
      reports,
      members: [
        {
          id: 'member-1',
          householdId: HH_1,
          userId: USER_REPORTER,
          role: 'adult',
          displayName: 'Alex',
          createdAt: now,
        },
      ],
      conversations: [
        {
          id: CONV_OWN,
          householdId: HH_1,
          userId: USER_REPORTER,
          agentId: 'bug-reporter',
          kind: 'user_chat',
          visibility: 'private',
          title: 'Own chat',
          memorySummary: null,
          sessionOverrides: {},
          createdAt: now,
          updatedAt: now,
        },
        {
          id: CONV_OTHER_PRIVATE,
          householdId: HH_2,
          userId: USER_OTHER,
          agentId: 'kitchen-chat',
          kind: 'user_chat',
          visibility: 'private',
          title: 'Other chat',
          memorySummary: null,
          sessionOverrides: {},
          createdAt: now,
          updatedAt: now,
        },
      ],
    }))
    const collectionRoute = await import('../src/routes/api/bug-reports/+server')
    const locals = {
      user: { id: USER_REPORTER, email: 'alex@test.local', name: 'Alex', isAdmin: false },
      householdId: HH_1,
      householdRole: 'adult',
    }

    const missingRes = await collectionRoute.POST({
      locals,
      request: new Request('http://localhost/api/bug-reports', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Bug with missing conversation',
          description: 'Conversation does not exist.',
          conversationId: CONV_MISSING,
        }),
      }),
    } as never)
    expect(missingRes.status).toBe(404)

    const foreignRes = await collectionRoute.POST({
      locals,
      request: new Request('http://localhost/api/bug-reports', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Bug with foreign conversation',
          description: 'Conversation belongs to another household.',
          conversationId: CONV_OTHER_PRIVATE,
        }),
      }),
    } as never)
    expect(foreignRes.status).toBe(404)

    const okRes = await collectionRoute.POST({
      locals,
      request: new Request('http://localhost/api/bug-reports', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: 'Bug with own conversation',
          description: 'Conversation belongs to reporter.',
          conversationId: CONV_OWN,
        }),
      }),
    } as never)
    expect(okRes.status).toBe(201)
    expect(reports).toHaveLength(1)
    expect(reports[0]?.conversationId).toBe(CONV_OWN)
  })
})
