import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ensureGlobalAiSnapshot, restoreGlobalAiSnapshot } from '../support/ai-snapshot'
import { assertNoHorizontalOverflow, assertVisible, assertContainsText } from '../support/assertions'
import {
  apiFetch,
  cleanupE2EAccounts,
  createE2EAdmin,
  createE2EUser,
  sweepOrphanedE2ERows,
  type E2EAccount,
} from '../support/auth-seed'
import { closeSharedBrowser, gotoAndHydrate, withPage } from '../support/browser'
import { ASSERT_TIMEOUT_MS, DESKTOP_VIEWPORT, MOBILE_VIEWPORT, ensureServicesReady, localTodayIso } from '../support/config'
import { closeTestDb } from '../support/db'

describe('Tier 2 — Area F: Household, Logs, Pantry, Meals & Stores Boundaries', () => {
  let admin: E2EAccount
  let otherUser: E2EAccount

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    admin = await createE2EAdmin('Tier2 Area F Admin')
    otherUser = await createE2EUser('Tier2 Area F Other')
  })

  afterAll(async () => {
    try {
      await restoreGlobalAiSnapshot({ removeFile: true })
    } finally {
      try {
        await cleanupE2EAccounts([admin, otherUser].filter(Boolean))
      } finally {
        try {
          await closeSharedBrowser()
        } finally {
          await closeTestDb()
        }
      }
    }
  })

  test('T2-F1: Duplicate email on registration returns 409 EMAIL_EXISTS and UI shows inline error', async () => {
    const dupRes = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: {
        email: admin.email,
        password: 'AnotherPassword!123',
        name: 'Duplicate User',
      },
    })
    expect(dupRes.status).toBe(409)
    expect(dupRes.json.code).toBe('EMAIL_EXISTS')

    await withPage({ viewport: DESKTOP_VIEWPORT, allowErrorStatuses: [409] }, async ({ page }) => {
      await gotoAndHydrate(page, '/login')
      const createTab = page
        .getByRole('tab', { name: /Create Family Account|Create Account|Register/i })
        .or(page.getByRole('button', { name: /Create Family Account|Create Account|Register/i }))
        .first()
      await assertVisible(createTab)
      await createTab.click()
      await page.locator('input[type="email"]').fill(admin.email)
      await page.locator('input[type="password"]').fill('AnotherPassword!123')
      await page.locator('input[placeholder*="Ryan" i], input[name="name"], input[type="text"]').first().fill('Dup')
      await page.getByRole('button', { name: /Create Family Account|Register|Create Account/i }).last().click()
      await assertContainsText(page.locator('body'), /already exists|EMAIL_EXISTS/i)
    })
  })

  test('T2-F2: Logs API rejects invalid date (400), invalid mealSlot (400), and cross-household memberId (404)', async () => {
    const todayIso = localTodayIso()
    const badDate = await apiFetch('/api/logs?date=not-a-date', { cookieHeader: admin.cookieHeader })
    expect(badDate.status).toBe(400)

    const badSlot = await apiFetch('/api/logs', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        memberId: admin.memberId,
        logDate: todayIso,
        mealSlot: 'midnight-feast',
        title: 'Invalid Slot Test',
      },
    })
    expect(badSlot.status).toBe(400)

    const crossMember = await apiFetch('/api/logs', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        memberId: otherUser.memberId,
        logDate: todayIso,
        mealSlot: 'lunch',
        title: 'Cross Household Attempt',
      },
    })
    expect(crossMember.status).toBe(404)
  })

  test('T2-F3: /m offline capture queues locally and syncs to /api/logs when reconnected', async () => {
    await withPage(
      { viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue, allowConsolePatterns: [/ERR_INTERNET_DISCONNECTED|Failed to fetch/i] },
      async ({ page, context }) => {
        await gotoAndHydrate(page, '/m')
        await assertNoHorizontalOverflow(page, 'T2-F3 /m online')

        await context.setOffline(true)
        await page.evaluate(() => window.dispatchEvent(new Event('offline')))
        await page.waitForTimeout(150)

        const input = page.locator('main input[type="text"], main textarea').first()
        await assertVisible(input)
        await input.fill('E2E Offline Almond Butter Toast')

        const captureBtn = page.getByRole('button', { name: /Log|Capture|Save/i }).first()
        await captureBtn.click()
        await assertContainsText(page.locator('body'), /Offline|Saved locally|queued/i)

        // Reconnect and sync
        const postPromise = page.waitForResponse(
          (r) => r.url().includes('/api/logs') && r.request().method() === 'POST',
          { timeout: ASSERT_TIMEOUT_MS },
        )
        await context.setOffline(false)
        await page.evaluate(() => window.dispatchEvent(new Event('online')))
        const res = await postPromise
        expect(res.status()).toBe(201)
      },
    )
  })

  test('T2-F4: /stores optimize with 0 approved stores handles response cleanly without pageerror', async () => {
    await apiFetch('/api/shopping-lists', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: { title: 'E2E Unapproved Store List' },
    })

    await withPage(
      { viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue, allowErrorStatuses: [400, 422] },
      async ({ page }) => {
        await gotoAndHydrate(page, '/stores')
        const optBtn = page.getByRole('button', { name: /Optimize/i }).first()
        await assertVisible(optBtn)
        await optBtn.click()
        await assertContainsText(page.locator('body'), /Approve at least one|approved store|no approved|cannot optimize/i)
      },
    )
  })

  test('T2-F5: /m/groceries optimistic check toggle reverts gracefully if PATCH returns 500', async () => {
    const listRes = await apiFetch('/api/shopping-lists', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: { title: 'E2E Revert Test List' },
    })
    const listId = (listRes.json.list as { id: string }).id
    await apiFetch(`/api/shopping-lists/${listId}/items`, {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: { name: 'E2E Sparkle Water Pack', quantity: 1 },
    })

    await withPage(
      { viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue, allowErrorStatuses: [500] },
      async ({ page }) => {
        await page.route('**/api/shopping-lists/*/items**', (route) => {
          if (route.request().method() === 'PATCH') {
            return route.fulfill({
              status: 500,
              contentType: 'application/json',
              body: JSON.stringify({ ok: false, error: 'Simulated PATCH failure' }),
            })
          }
          return route.continue()
        })

        await gotoAndHydrate(page, '/m/groceries')
        await assertNoHorizontalOverflow(page, 'T2-F5 /m/groceries')
        const item = page.locator('button[aria-pressed]').filter({ hasText: 'E2E Sparkle Water Pack' }).first()
        await assertVisible(item)
        expect(await item.getAttribute('aria-pressed')).toBe('false')
        await item.click()
        await assertContainsText(page.locator('body'), /error|failed|failure|could not/i)
        expect(await item.getAttribute('aria-pressed')).toBe('false')
      },
    )
  })
})
