import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ensureGlobalAiSnapshot, restoreGlobalAiSnapshot } from '../support/ai-snapshot'
import {
  assertNoHorizontalOverflow,
  assertNoSolidifierJargon,
  assertVisible,
} from '../support/assertions'
import {
  apiFetch,
  cleanupE2EAccounts,
  createE2EAdmin,
  seedChildMember,
  sweepOrphanedE2ERows,
  type E2EAccount,
} from '../support/auth-seed'
import { closeSharedBrowser, gotoAndHydrate, withPage } from '../support/browser'
import { ASSERT_TIMEOUT_MS, DESKTOP_VIEWPORT, MOBILE_VIEWPORT, ensureServicesReady, localTodayIso } from '../support/config'
import { closeTestDb } from '../support/db'

describe('Tier 1 — Area B: R2 Calm Family Dashboard & Chrome Redesign', () => {
  let admin: E2EAccount
  let childId: string
  const todayIso = localTodayIso()

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    admin = await createE2EAdmin('Tier1 Area B Admin')
    const child = await seedChildMember(admin.cookieHeader, 'E2E Kiddo')
    childId = child.id
  })

  afterAll(async () => {
    try {
      await restoreGlobalAiSnapshot({ removeFile: true })
    } finally {
      try {
        await cleanupE2EAccounts([admin].filter(Boolean))
      } finally {
        try {
          await closeSharedBrowser()
        } finally {
          await closeTestDb()
        }
      }
    }
  })

  test('T1-B1: Dashboard / free of technical solidifier jargon and header ThemePicker clutter', async () => {
    // Seed a queued food log so any legacy solidifier queue strip would trigger if still present
    const logRes = await apiFetch('/api/logs', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        memberId: admin.memberId,
        logDate: todayIso,
        mealSlot: 'snack',
        title: 'Greek yogurt with berries',
        enqueueSolidify: true,
        servings: 1,
      },
    })
    expect(logRes.status).toBe(201)

    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      await assertNoSolidifierJargon(page)

      // Top header bar should not embed ThemePicker directly in chrome (moved to Account/Settings popover)
      const headerText = await page.locator('header').first().innerText()
      expect(headerText).not.toMatch(/solidifying|ThemePicker|Olive Light|Warm Cream/i)
    })

    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      await assertNoHorizontalOverflow(page, 'T1-B1 mobile /')
      await assertNoSolidifierJargon(page)
    })
  })

  test('T1-B2: At most one primary Voice Mode trigger in everyday chrome & dashboard', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')

      const voiceButtons = await page
        .locator('button')
        .filter({ hasText: /Voice Mode|Hands-Free Voice|^\s*Voice\s*$/i })
        .evaluateAll((els) =>
          els.filter((el) => {
            const style = window.getComputedStyle(el)
            const rect = el.getBoundingClientRect()
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
          }).length,
        )

      expect(voiceButtons).toBeLessThanOrEqual(1)
    })
  })

  test('T1-B3: Calm overview cards render live nutrition, dinner, pantry & store data', async () => {
    // Seed pantry expiring item, approved store, recipe + dinner plan
    const soon = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString()
    await apiFetch('/api/pantry', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        name: 'E2E Organic Spinach',
        location: 'fridge',
        stockRole: 'anchor',
        quantityText: '1 clamshell',
        percentRemaining: 20,
        expiresAt: soon,
      },
    })
    await apiFetch('/api/stores', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        name: 'E2E Fresh Mart',
        chainSlug: 'walmart',
        storeRole: 'primary',
        approved: true,
      },
    })
    await apiFetch('/api/meal-plan', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        planDate: todayIso,
        mealSlot: 'dinner',
        title: 'E2E Herb Roasted Salmon',
      },
    })

    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      const bodyText = await page.locator('main').innerText()
      expect(bodyText).toMatch(/E2E Organic Spinach/i)
      expect(bodyText).toMatch(/E2E Herb Roasted Salmon/i)
      expect(bodyText).toMatch(/E2E Fresh Mart|Approved Store/i)
      expect(bodyText).toMatch(/Protein|Calories|Carbs|Fat/i)
    })
  })

  test('T1-B4: Quick log bar works without technical solidifier checkbox clutter', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')

      const input = page
        .locator('main input[type="text"], main textarea')
        .first()
      await assertVisible(input)
      await input.fill('Two boiled eggs and sourdough toast')

      const submitBtn = page
        .locator('main button')
        .filter({ hasText: /Log|Capture|Save/i })
        .first()
      await assertVisible(submitBtn)

      const responsePromise = page.waitForResponse(
        (res) => res.url().includes('/api/logs') && res.request().method() === 'POST',
        { timeout: ASSERT_TIMEOUT_MS },
      )
      await submitBtn.click()
      const res = await responsePromise
      expect(res.status()).toBe(201)

      await assertNoSolidifierJargon(page)
    })
  })

  test('T1-B5: Pediatric Growth-Positive dashboard view for Child profile hides calorie-deficit UI', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await page.addInitScript((id: string) => {
        window.localStorage.setItem('meal-plan:active-member-id:v1', id)
      }, childId)

      await gotoAndHydrate(page, '/')
      const bodyText = await page.locator('body').innerText()
      expect(bodyText).toMatch(/Growth-Positive|Growth Mode|Growth/i)
      expect(bodyText).toMatch(/Protein|Fiber/i)
      expect(bodyText).not.toMatch(/Today’s Calories & Macro Rings/i)
      await assertNoSolidifierJargon(page)
    })
  })
})
