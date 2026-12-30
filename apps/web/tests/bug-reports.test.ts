import { describe, expect, test } from 'bun:test'
import {
  buildGitHubIssueUrl,
  canManageBugReport,
  CreateBugReportSchema,
  formatBugReportMarkdown,
  GITHUB_ISSUES_NEW_URL,
  UpdateBugReportSchema,
} from '../src/lib/bug-reports'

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
    expect(() => UpdateBugReportSchema.parse({ status: 'closed' })).toThrow()
  })
})

describe('Bug Reports: Role & Ownership Authorization', () => {
  const report = {
    householdId: 'hh-1',
    reporterUserId: 'user-reporter',
  }

  test('allows site admin across any household', () => {
    expect(
      canManageBugReport(
        { userId: 'admin-1', isAdmin: true, householdId: 'hh-other', householdRole: 'adult' },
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
