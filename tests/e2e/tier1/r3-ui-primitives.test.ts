import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ensureGlobalAiSnapshot, restoreGlobalAiSnapshot, withGlobalAiSnapshot } from '../support/ai-snapshot'
import {
  assertAccessibleDialog,
  assertClosedDialog,
  assertHidden,
  assertNoHorizontalOverflow,
  assertVisible,
} from '../support/assertions'
import {
  apiFetch,
  cleanupE2EAccounts,
  createE2EAdmin,
  sweepOrphanedE2ERows,
  type E2EAccount,
} from '../support/auth-seed'
import { closeSharedBrowser, gotoAndHydrate, withPage } from '../support/browser'
import { ASSERT_TIMEOUT_MS, DESKTOP_VIEWPORT, MOBILE_VIEWPORT, ensureServicesReady, localTodayIso } from '../support/config'
import { closeTestDb } from '../support/db'

describe('Tier 1 — Area C: R3 @meal-plan/ui Primitives, Accessibility & Responsive Layout', () => {
  let admin: E2EAccount
  let recipeTitle = 'E2E Lemon Herb Chicken'

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    admin = await createE2EAdmin('Tier1 Area C Admin')

    // Seed recipe & shopping list so /meals and /stores modals can be triggered cleanly
    await apiFetch('/api/recipes', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        title: recipeTitle,
        servings: 4,
        prepMinutes: 10,
        cookMinutes: 20,
        effortLevel: 'weeknight_30',
        caloriesPerServing: 420,
        proteinPerServingG: 40,
      },
    })
    await apiFetch('/api/shopping-lists', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: { title: 'E2E Test Haul' },
    })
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

  test('T1-C1: Package contract: bits-ui dependency & @meal-plan/ui exports all required primitives', () => {
    const root = resolve(import.meta.dir, '../../..')
    const pkg = JSON.parse(readFileSync(resolve(root, 'packages/ui/package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    expect(pkg.dependencies?.['bits-ui']).toBeDefined()

    const indexTs = readFileSync(resolve(root, 'packages/ui/src/index.ts'), 'utf8')
    for (const sym of ['Dialog', 'Sheet', 'Select', 'Switch', 'Tabs', 'Popover', 'Card']) {
      expect(indexTs).toMatch(new RegExp(`export\\s*\\{[^}]*\\b${sym}\\b`))
    }
  })

  test('T1-C2: Desktop Dialog accessibility (PlatePhotoModal, Recipe modal, Walmart Extension modal)', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      // 1. PlatePhotoModal on /
      await gotoAndHydrate(page, '/')
      const photoTrigger = page.getByRole('button', { name: /Plate Photo/i }).first()
      await assertVisible(photoTrigger)
      await photoTrigger.click()

      const photoDialog = await assertAccessibleDialog(page, { titlePattern: /Plate|Photo/i })
      await photoDialog.locator('button[aria-label*="close" i]').first().click()
      await assertClosedDialog(page)

      // Reopen & test Escape
      await photoTrigger.click()
      await assertAccessibleDialog(page)
      await page.keyboard.press('Escape')
      await assertClosedDialog(page)

      // 2. Recipe Dialog on /meals
      await gotoAndHydrate(page, '/meals')
      const cookbookTab = page.getByRole('tab', { name: /Cookbook/i }).or(
        page.getByRole('button', { name: /Cookbook/i }),
      ).first()
      if (await cookbookTab.isVisible().catch(() => false)) {
        await cookbookTab.click()
      }
      const recipeViewBtn = page
        .locator('section, article')
        .filter({ hasText: recipeTitle })
        .getByRole('button', { name: /View Recipe/i })
        .first()
      await assertVisible(recipeViewBtn)
      await recipeViewBtn.click()
      await assertAccessibleDialog(page, { titlePattern: new RegExp(recipeTitle, 'i') })
      await page.keyboard.press('Escape')
      await assertClosedDialog(page)

      // 3. Walmart Extension Dialog on /stores
      await gotoAndHydrate(page, '/stores')
      const walmartBtn = page.getByRole('button', { name: /Walmart|Extension|Cart Payload/i }).first()
      await assertVisible(walmartBtn)
      await walmartBtn.click()
      await assertAccessibleDialog(page)
      await page.keyboard.press('Escape')
      await assertClosedDialog(page)
    })
  })

  test('T1-C3: Mobile /m bottom Sheet accessibility across all 5 capture/edit sheets', async () => {
    const todayIso = localTodayIso()
    await apiFetch('/api/logs', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        memberId: admin.memberId,
        logDate: todayIso,
        mealSlot: 'lunch',
        title: 'E2E Sheet Edit Target',
        calories: 320,
        proteinG: 25,
        servings: 1,
      },
    })

    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/m')
      await assertNoHorizontalOverflow(page, 'T1-C3 /m base')

      const sheetTriggers: Array<{ name: RegExp }> = [
        { name: /Plate Photo|Photo/i },
        { name: /Barcode|Scan/i },
        { name: /Catalog|Search/i },
        { name: /Manual|Custom/i },
      ]

      for (const item of sheetTriggers) {
        const btn = page.getByRole('button', { name: item.name }).first()
        await assertVisible(btn)
        await btn.click()
        await assertAccessibleDialog(page)
        await assertNoHorizontalOverflow(page, `T1-C3 sheet ${item.name}`)
        await page.keyboard.press('Escape')
        await assertClosedDialog(page)
      }

      // 5. LogEditSheet (click logged item)
      const editBtn = page.getByText('E2E Sheet Edit Target').first()
      await assertVisible(editBtn)
      await editBtn.click()
      await assertAccessibleDialog(page)
      await assertNoHorizontalOverflow(page, 'T1-C3 LogEditSheet')
      await page.keyboard.press('Escape')
      await assertClosedDialog(page)
    })
  })

  test('T1-C4: Select, Switch, Tabs & Popover ARIA & keyboard behavior', async () => {
    await withGlobalAiSnapshot(async () => {
      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        // Tabs & Switch & Select on /settings/providers
        await gotoAndHydrate(page, '/settings/providers')

        const tabs = page.locator('[role="tab"]')
        const tabCount = await tabs.count()
        expect(tabCount).toBeGreaterThanOrEqual(2)
        await tabs.nth(1).click()
        expect(await tabs.nth(1).getAttribute('aria-selected')).toBe('true')

        const switchEl = page.locator('[role="switch"]').first()
        await assertVisible(switchEl)
        const initialChecked = await switchEl.getAttribute('aria-checked')
        const putPromise = page.waitForResponse(
          (res) => res.url().includes('/api/household/providers/') && res.request().method() === 'PUT',
        )
        await switchEl.click()
        const putRes = await putPromise
        expect(putRes.status()).toBe(200)
        const afterChecked = await switchEl.getAttribute('aria-checked')
        expect(afterChecked).not.toBe(initialChecked)

        const combobox = page.locator('[role="combobox"]:visible').first()
        await assertVisible(combobox)
        await combobox.click()
        const listbox = page.locator('[role="listbox"]').last()
        await assertVisible(listbox)
        await page.keyboard.press('Escape')

        // Popover on /
        await gotoAndHydrate(page, '/')
        const accountBtn = page
          .getByRole('button', { name: /account|settings|preferences/i })
          .first()
        await assertVisible(accountBtn)
        await accountBtn.click()
        const familySettingsLink = page.locator('a[href="/settings/family"]').first()
        const familyProvidersLink = page.locator('a[href="/settings/providers"]').first()
        await assertVisible(familySettingsLink)
        await assertVisible(familyProvidersLink)
        await page.keyboard.press('Escape')
        await assertHidden(familySettingsLink)
      })
    })
  })

  test('T1-C5: Consistent Card structure across (app), /settings, /admin, and /m', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      for (const route of ['/', '/pantry', '/settings/family', '/admin/agents']) {
        await gotoAndHydrate(page, route)
        const headings = await page.locator('h1, h2, h3').count()
        expect(headings, `Expected structured headings on ${route}`).toBeGreaterThanOrEqual(2)
      }
    })

    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/m')
      await assertNoHorizontalOverflow(page, 'T1-C5 /m')
      const headings = await page.locator('h1, h2, h3').count()
      expect(headings).toBeGreaterThanOrEqual(1)
    })
  })

  const routeGroups: Array<{ code: string; label: string; routes: string[] }> = [
    { code: '1', label: '(app) core 4 routes', routes: ['/', '/log', '/catalog', '/pantry'] },
    { code: '2', label: '(app) secondary 3 routes', routes: ['/meals', '/stores', '/chat'] },
    {
      code: '3',
      label: '/settings & /admin 4 routes',
      routes: ['/settings/family', '/settings/providers', '/admin/providers', '/admin/agents'],
    },
    { code: '4', label: '/m & /login 4 routes', routes: ['/m', '/m/voice', '/m/groceries', '/login'] },
  ]

  test('T1-C6a: Mobile 390x844 overflow & console hygiene across (app) core 4 routes', async () => {
    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      for (const route of routeGroups[0]!.routes) {
        await gotoAndHydrate(page, route)
        await assertNoHorizontalOverflow(page, `T1-C6a mobile ${route}`)
      }
    })
  }, 15_000)

  test('T1-C6b: Mobile 390x844 overflow & console hygiene across (app) secondary 3 routes', async () => {
    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      for (const route of routeGroups[1]!.routes) {
        await gotoAndHydrate(page, route)
        await assertNoHorizontalOverflow(page, `T1-C6b mobile ${route}`)
      }
    })
  }, 15_000)

  test('T1-C6c: Mobile 390x844 overflow & console hygiene across /settings & /admin 4 routes', async () => {
    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      for (const route of routeGroups[2]!.routes) {
        await gotoAndHydrate(page, route)
        await assertNoHorizontalOverflow(page, `T1-C6c mobile ${route}`)
      }
    })
  }, 15_000)

  test('T1-C6d: Mobile 390x844 overflow & console hygiene across /m & /login 4 routes (15 routes total)', async () => {
    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      for (const route of routeGroups[3]!.routes) {
        await gotoAndHydrate(page, route)
        await assertNoHorizontalOverflow(page, `T1-C6d mobile ${route}`)
      }
    })
  }, 15_000)

  test('T1-C6e: Desktop 1440x900 render & console hygiene across (app) core 4 routes', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      for (const route of routeGroups[0]!.routes) {
        await gotoAndHydrate(page, route)
        const hasMain = await page.locator('main, form, h1').count()
        expect(hasMain, `Expected content rendered on desktop ${route}`).toBeGreaterThan(0)
      }
    })
  }, 15_000)

  test('T1-C6f: Desktop 1440x900 render & console hygiene across (app) secondary 3 routes', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      for (const route of routeGroups[1]!.routes) {
        await gotoAndHydrate(page, route)
        const hasMain = await page.locator('main, form, h1').count()
        expect(hasMain, `Expected content rendered on desktop ${route}`).toBeGreaterThan(0)
      }
    })
  }, 15_000)

  test('T1-C6g: Desktop 1440x900 render & console hygiene across /settings & /admin 4 routes', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      for (const route of routeGroups[2]!.routes) {
        await gotoAndHydrate(page, route)
        const hasMain = await page.locator('main, form, h1').count()
        expect(hasMain, `Expected content rendered on desktop ${route}`).toBeGreaterThan(0)
      }
    })
  }, 15_000)

  test('T1-C6h: Desktop 1440x900 render & console hygiene across /m & /login 4 routes (15 routes total)', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      for (const route of routeGroups[3]!.routes) {
        await gotoAndHydrate(page, route)
        const hasMain = await page.locator('main, form, h1').count()
        expect(hasMain, `Expected content rendered on desktop ${route}`).toBeGreaterThan(0)
      }
    })
  }, 15_000)
})
