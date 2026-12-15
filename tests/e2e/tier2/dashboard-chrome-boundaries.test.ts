import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ensureGlobalAiSnapshot, restoreGlobalAiSnapshot } from '../support/ai-snapshot'
import { assertNoHorizontalOverflow, assertNoSolidifierJargon, assertVisible, assertContainsText } from '../support/assertions'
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

describe('Tier 2 — Area B: Dashboard & Chrome Boundaries', () => {
  let admin: E2EAccount
  let childId: string

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    admin = await createE2EAdmin('Tier2 Area B Admin')
    const child = await seedChildMember(admin.cookieHeader, 'E2E Rapid Kid')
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

  test('T2-B1: Empty household renders calm empty states with zero NaN/undefined on desktop & mobile', async () => {
    for (const viewport of [DESKTOP_VIEWPORT, MOBILE_VIEWPORT]) {
      await withPage({ viewport, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/')
        if (viewport.width === MOBILE_VIEWPORT.width) {
          await assertNoHorizontalOverflow(page, 'T2-B1 empty mobile /')
        }
        const text = await page.locator('main').innerText()
        expect(text).not.toMatch(/\bNaN\b|\bundefined\b/i)
        await assertNoSolidifierJargon(page)
      })
    }
  })

  test('T2-B2: Rapidly switching between Adult and Child profiles settles on final selected target', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')

      const switcherTrigger = page
        .locator('button')
        .filter({ hasText: new RegExp(`${admin.name}|Guest`, 'i') })
        .first()
      await assertVisible(switcherTrigger)

      // Rapidly switch to Child -> Adult -> Child
      await switcherTrigger.click()
      await page.getByRole('button', { name: /E2E Rapid Kid/i }).first().click()
      await page.waitForTimeout(50)

      const switcherNow = page.locator('button').filter({ hasText: /E2E Rapid Kid/i }).first()
      await switcherNow.click()
      await page.getByRole('button', { name: new RegExp(admin.name, 'i') }).first().click()
      await page.waitForTimeout(50)

      const switcherBack = page.locator('button').filter({ hasText: new RegExp(admin.name, 'i') }).first()
      await switcherBack.click()
      await page.getByRole('button', { name: /E2E Rapid Kid/i }).first().click()

      await page.waitForTimeout(300)
      const storedMember = await page.evaluate(() =>
        window.localStorage.getItem('meal-plan:active-member-id:v1'),
      )
      expect(storedMember).toBe(childId)
      await assertContainsText(page.locator('body'), /Growth/i)
    })
  })

  test('T2-B3: Mobile 390x844 overflow check with long food log titles and long store names', async () => {
    const todayIso = localTodayIso()
    await apiFetch('/api/logs', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        memberId: admin.memberId,
        logDate: todayIso,
        mealSlot: 'dinner',
        title: 'SuperLongUnbrokenCompoundTitleForMediterraneanGrilledChickenQuinoaPowerBowlWithTahiniDressing',
        calories: 560,
        proteinG: 48,
        servings: 1,
      },
    })
    await apiFetch('/api/stores', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        name: 'ExtraordinaryNeighborhoodOrganicSupermarketWarehouseAndFarmersCollectiveStore',
        chainSlug: 'walmart',
        storeRole: 'primary',
        approved: true,
      },
    })

    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      await assertNoHorizontalOverflow(page, 'T2-B3 mobile long names')
    })
  })

  test('T2-B4: Quick Log submission with whitespace-only input is blocked', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')

      let postFired = false
      page.on('request', (req) => {
        if (req.url().includes('/api/logs') && req.method() === 'POST') {
          postFired = true
        }
      })

      const input = page.locator('main input[type="text"], main textarea').first()
      await assertVisible(input)
      await input.fill('    ')

      const submitBtn = page
        .locator('main button')
        .filter({ hasText: /Instant Log|Quick Log|Capture|Save Log/i })
        .first()
      await assertVisible(submitBtn)
      expect(await submitBtn.isDisabled()).toBe(true)
      expect(postFired).toBe(false)
    })
  })

  test('T2-B5: Dashboard degrades gracefully without uncaught pageerror if /api/meal-plan returns 500', async () => {
    await withPage(
      { viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue, allowErrorStatuses: [500] },
      async ({ page }) => {
        await page.route('**/api/meal-plan**', (route) =>
          route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ ok: false, error: 'Simulated 500' }),
          }),
        )

        await gotoAndHydrate(page, '/')
        await assertContainsText(page.locator('main'), /Overview|Protein|Quick Log/i)
      },
    )
  })
})
