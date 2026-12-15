import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { restoreGlobalAiSnapshot, ensureGlobalAiSnapshot } from '../support/ai-snapshot'
import {
  assertContainsText,
  assertNoAdminLinksInAppNav,
  assertNoHorizontalOverflow,
  assertVisible,
} from '../support/assertions'
import {
  cleanupE2EAccounts,
  createE2EAdmin,
  seedChildMember,
  sweepOrphanedE2ERows,
  type E2EAccount,
} from '../support/auth-seed'
import { closeSharedBrowser, gotoAndHydrate, withPage } from '../support/browser'
import { ASSERT_TIMEOUT_MS, DESKTOP_VIEWPORT, MOBILE_VIEWPORT, ensureServicesReady } from '../support/config'
import { closeTestDb } from '../support/db'

describe('Tier 1 — Area A: R1 Three-Surface Nav (/ , /settings/*, /admin/* Separation)', () => {
  let admin: E2EAccount
  let childName = 'E2E Sprout'

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    admin = await createE2EAdmin('Tier1 Area A Admin')
    await seedChildMember(admin.cookieHeader, childName)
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

  test('T1-A1: Everyday (app) sidebar & mobile nav omit /admin, /settings, and /family links while keeping daily workflows', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      await assertNoAdminLinksInAppNav(page)

      const navLinks = await page.locator('aside a, nav a').evaluateAll((els) =>
        els.map((a) => ({
          href: a.getAttribute('href') ?? '',
          text: (a.textContent ?? '').trim(),
        })),
      )
      const hrefs = navLinks.map((l) => l.href)
      for (const expected of ['/', '/log', '/catalog', '/pantry', '/meals', '/stores', '/chat']) {
        expect(hrefs).toContain(expected)
      }
      expect(hrefs.some((h) => h.startsWith('/admin') || h.startsWith('/settings') || h === '/family')).toBe(false)
    })

    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      await assertNoHorizontalOverflow(page, 'T1-A1 mobile /')

      const menuBtn = page.getByRole('button', { name: /open menu|menu|navigation/i }).first()
      await assertVisible(menuBtn)
      await menuBtn.click()
      await page.waitForTimeout(150)

      await assertNoAdminLinksInAppNav(page)
    })
  })

  test('T1-A2: Family member switcher accessible on desktop & mobile and persists across reload', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')

      const switcherTrigger = page
        .locator('button')
        .filter({ hasText: new RegExp(`${admin.name}|Guest Household|Growth`, 'i') })
        .first()
      await assertVisible(switcherTrigger)
      await switcherTrigger.click()

      const childOption = page.getByRole('button', { name: new RegExp(childName, 'i') }).first()
      await assertVisible(childOption)
      await childOption.click()

      await assertContainsText(page.locator('body'), childName)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {})
      await assertContainsText(page.locator('body'), childName)
    })

    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      await assertNoHorizontalOverflow(page, 'T1-A2 mobile /')
      const menuBtn = page.getByRole('button', { name: /open menu|menu|navigation/i }).first()
      await menuBtn.click()
      const drawer = page.locator('[role="dialog"]').last()
      await assertVisible(drawer)
      const switcherTrigger = drawer
        .locator('button:visible')
        .filter({ hasText: new RegExp(`${admin.name}|${childName}`, 'i') })
        .first()
      await assertVisible(switcherTrigger)
    })
  })

  test('T1-A3: Account/Settings popover houses /settings/family, /settings/providers, ThemePicker & Site Admin link; /family redirects cleanly', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')

      const accountTrigger = page
        .getByRole('button', { name: /account|settings|preferences/i })
        .first()
      await assertVisible(accountTrigger)
      await accountTrigger.click()

      const familySettingsLink = page.locator('a[href="/settings/family"]').first()
      await assertVisible(familySettingsLink)

      const familyProvidersLink = page.locator('a[href="/settings/providers"]').first()
      await assertVisible(familyProvidersLink)

      const adminLink = page.locator('a[href="/admin/providers"], a[href="/admin"]').first()
      await assertVisible(adminLink)

      const themeControl = page
        .getByRole('button', { name: /theme|appearance|olive|light|dark|system/i })
        .first()
      await assertVisible(themeControl)

      await familySettingsLink.click()
      await page.waitForURL('**/settings/family', { timeout: ASSERT_TIMEOUT_MS })
      await assertContainsText(page.locator('body'), /Family|Household/i)

      // Legacy /family route redirects cleanly to /settings/family
      await gotoAndHydrate(page, '/family')
      expect(new URL(page.url()).pathname).toBe('/settings/family')
    })
  })

  test('T1-A4: Dedicated /settings/providers & /admin/providers shells exclude everyday family sidebar and link back to Family App', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      for (const route of ['/settings/providers', '/admin/providers']) {
        await gotoAndHydrate(page, route)

        const backLink = page
          .locator('a[href="/"]')
          .filter({ hasText: /Back to Family App|Family App|Back to App/i })
          .first()
        await assertVisible(backLink)

        const navText = await page.locator('aside, nav, header').evaluateAll((els) =>
          els.map((e) => (e as HTMLElement).innerText).join('\n'),
        )
        expect(navText).not.toMatch(/Food Log|Meals & Cookbook|Pantry/i)
      }

      await gotoAndHydrate(page, '/admin/providers')
      await assertVisible(page.locator('a[href="/admin/agents"]').first())
      await assertContainsText(page.locator('main'), /Web Research|Kagi|SearXNG|Playwright/i)

      await gotoAndHydrate(page, '/settings/providers')
      await assertVisible(page.locator('a[href="/settings/family"]').first())
      await assertContainsText(page.locator('main'), /Family|Chat|Voice|STT/i)
    })
  })

  test('T1-A5: Dedicated /admin/agents shell renders workbench and returns cleanly to family app', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/admin/agents')

      await assertContainsText(page.locator('body'), /Agents|Kitchen|Prompt/i)

      const navText = await page
        .locator('nav[aria-label="Site admin navigation"], aside:has(nav[aria-label="Site admin navigation"])')
        .evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText).join('\n'))
      expect(navText.trim().length).toBeGreaterThan(0)
      expect(navText).not.toMatch(/Food Log|Meals & Cookbook|Pantry/i)

      const backLink = page
        .locator('a[href="/"]')
        .filter({ hasText: /Back to Family App|Family App|Back to App/i })
        .first()
      await assertVisible(backLink)
      await backLink.click()

      await page.waitForURL(`${new URL(page.url()).origin}/`, { timeout: ASSERT_TIMEOUT_MS })
      await assertNoAdminLinksInAppNav(page)
    })
  })

  test('T1-A6: Subtle mobile companion (/m) entry reachable without duplicating nav clutter', async () => {
    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      await assertNoHorizontalOverflow(page, 'T1-A6 mobile /')

      const directMLinks = await page.locator('a[href="/m"]').count()
      expect(directMLinks).toBeLessThanOrEqual(1)

      let mLink = page.locator('a[href="/m"]:visible').first()
      if ((await mLink.count()) === 0) {
        const menuBtn = page.getByRole('button', { name: /open menu|menu|navigation/i }).first()
        if (await menuBtn.isVisible().catch(() => false)) {
          await menuBtn.click()
          const drawer = page.locator('[role="dialog"]').last()
          await assertVisible(drawer)
          const accountTrigger = drawer
            .getByRole('button', { name: /account|settings|preferences/i })
            .first()
          await assertVisible(accountTrigger)
          await accountTrigger.click()
        } else {
          const accountTrigger = page
            .locator('button:visible')
            .filter({ hasText: /account|settings|preferences/i })
            .first()
          await assertVisible(accountTrigger)
          await accountTrigger.click()
        }
        mLink = page.locator('a[href="/m"]:visible').first()
      }

      await assertVisible(mLink)
      await mLink.click()
      await page.waitForURL('**/m', { timeout: ASSERT_TIMEOUT_MS })
      await assertNoHorizontalOverflow(page, 'T1-A6 /m')
    })
  })
})
