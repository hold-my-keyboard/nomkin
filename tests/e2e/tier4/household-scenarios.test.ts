import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ensureGlobalAiSnapshot, restoreGlobalAiSnapshot } from '../support/ai-snapshot'
import { assertAccessibleDialog, assertClosedDialog, assertNoHorizontalOverflow, assertNoSolidifierJargon, assertVisible, assertContainsText } from '../support/assertions'
import {
  apiFetch,
  cleanupE2EAccounts,
  createE2EAdmin,
  registerE2EUser,
  seedChildMember,
  sweepOrphanedE2ERows,
  type E2EAccount,
} from '../support/auth-seed'
import { closeSharedBrowser, gotoAndHydrate, withPage } from '../support/browser'
import { ASSERT_TIMEOUT_MS, DESKTOP_VIEWPORT, MOBILE_VIEWPORT, ensureServicesReady, localTodayIso } from '../support/config'
import { closeTestDb } from '../support/db'

describe('Tier 4 — End-to-End Household Scenarios', () => {
  let admin: E2EAccount
  const extraAccounts: E2EAccount[] = []

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    admin = await createE2EAdmin('Tier4 Household Admin')
  })

  afterAll(async () => {
    try {
      await restoreGlobalAiSnapshot({ removeFile: true })
    } finally {
      try {
        await cleanupE2EAccounts([admin, ...extraAccounts].filter(Boolean))
      } finally {
        try {
          await closeSharedBrowser()
        } finally {
          await closeTestDb()
        }
      }
    }
  })

  test('T4-3: Spouse Pre-Provisioning Auto-Join, Non-Admin /settings/* Access & /admin/* Isolation', async () => {
    const spouseEmail = `e2e-spouse-${crypto.randomUUID().slice(0, 8)}@e2e.mealplan.local`

    // Owner pre-provisions spouse & child
    const addSpouse = await apiFetch('/api/household/members', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        displayName: 'E2E Pre-Added Spouse',
        role: 'adult',
        pendingEmail: spouseEmail,
      },
    })
    expect(addSpouse.status).toBe(201)
    await seedChildMember(admin.cookieHeader, 'E2E Shared Child')

    // Spouse registers with exact pendingEmail -> autoJoinedHousehold: true
    const spouse = await registerE2EUser({
      email: spouseEmail,
      name: 'E2E Pre-Added Spouse',
      isAdmin: false,
    })
    extraAccounts.push(spouse)
    expect(spouse.autoJoinedHousehold).toBe(true)
    expect(spouse.householdId).toBe(admin.householdId)

    await withPage(
      { viewport: DESKTOP_VIEWPORT, cookieValue: spouse.cookieValue, allowErrorStatuses: [403] },
      async ({ page }) => {
        await gotoAndHydrate(page, '/')

        // Spouse sees shared child profile in switcher
        const switcher = page
          .locator('button')
          .filter({ hasText: /E2E Pre-Added Spouse|Guest/i })
          .first()
        await assertVisible(switcher)
        await switcher.click()
        await assertContainsText(page.locator('body'), 'E2E Shared Child')
        await page.keyboard.press('Escape')

        // Account/Settings popover hides /admin entry for non-admin spouse, exposes /settings/family & /settings/providers
        const accountBtn = page
          .getByRole('button', { name: /account|settings|preferences/i })
          .first()
        await assertVisible(accountBtn)
        await accountBtn.click()
        expect(await page.locator('a[href="/admin/providers"], a[href="/admin"]').count()).toBe(0)
        await assertVisible(page.locator('a[href="/settings/family"]').first())
        await assertVisible(page.locator('a[href="/settings/providers"]').first())
        await page.keyboard.press('Escape')

        // Spouse CAN access /settings/providers (Family Admin)
        await gotoAndHydrate(page, '/settings/providers')
        expect(new URL(page.url()).pathname).toBe('/settings/providers')

        // Direct navigation to /admin/providers blocked (Site Admin)
        await gotoAndHydrate(page, '/admin/providers')
        const adminPathNow = new URL(page.url()).pathname
        const adminBodyText = await page.locator('body').innerText()
        expect(
          !adminPathNow.startsWith('/admin') ||
            /403|forbidden|unauthorized|access denied|site administrator access required|site admin required/i.test(adminBodyText),
        ).toBe(true)

        // Spouse can still log food normally
        await gotoAndHydrate(page, '/log')
        await assertContainsText(page.locator('main'), /Food Log|Breakfast|Lunch/i)
      },
    )
  })

  test('T4-4: Everyday Family Daily Nutrition Loop (Adult + Child across Desktop & /m)', async () => {
    const kid = await seedChildMember(admin.cookieHeader, 'E2E Loop Child')

    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      await assertNoSolidifierJargon(page)

      // Quick log snack
      const quickInput = page.locator('main input[type="text"], main textarea').first()
      await assertVisible(quickInput)
      await quickInput.fill('E2E Apple and Cheddar Slices')
      await page.locator('main button').filter({ hasText: /Instant Log|Log|Capture|Save/i }).first().click()
      await page.waitForTimeout(300)

      // Open & dismiss PlatePhotoModal
      await page.getByRole('button', { name: /Plate Photo/i }).first().click()
      await assertAccessibleDialog(page, { checkTopRightClose: true })
      await page.keyboard.press('Escape')
      await assertClosedDialog(page)

      // Switch to Child profile
      const switcher = page
        .locator('button')
        .filter({ hasText: new RegExp(admin.name, 'i') })
        .first()
      await switcher.click()
      await page.getByRole('button', { name: /E2E Loop Child/i }).first().click()
      await assertContainsText(page.locator('body'), /Growth/i)
      await assertNoSolidifierJargon(page)
    })

    // Mobile /m loop as Child
    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await page.addInitScript((id: string) => {
        window.localStorage.setItem('meal-plan:active-member-id:v1', id)
      }, kid.id)

      await gotoAndHydrate(page, '/m')
      await assertNoHorizontalOverflow(page, 'T4-4 /m')
      await assertNoSolidifierJargon(page)

      await page.getByRole('button', { name: /Manual|Custom/i }).first().click()
      await assertAccessibleDialog(page)
      await page.keyboard.press('Escape')
      await assertClosedDialog(page)
    })
  })

  test('T4-5: Pantry Expiry to Multi-Store Haul & In-Store Mobile Checkout (/m/groceries)', async () => {
    const soon = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString()
    await apiFetch('/api/pantry', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        name: 'E2E Expiring Blueberries',
        location: 'fridge',
        percentRemaining: 15,
        expiresAt: soon,
      },
    })
    await apiFetch('/api/stores', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: { name: 'E2E Primary Market', chainSlug: 'walmart', storeRole: 'primary', approved: true },
    })

    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      await assertContainsText(page.locator('main'), 'E2E Expiring Blueberries')

      const restockBtn = page.getByRole('button', { name: /Restock/i }).first()
      await assertVisible(restockBtn)
      await restockBtn.click()
      await page.waitForTimeout(300)

      await gotoAndHydrate(page, '/stores')
      const walmartBtn = page.getByRole('button', { name: /Walmart|Extension|Cart Payload/i }).first()
      await assertVisible(walmartBtn)
      await walmartBtn.click()
      await assertAccessibleDialog(page)
      await page.keyboard.press('Escape')
      await assertClosedDialog(page)
    })

    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/m/groceries')
      await assertNoHorizontalOverflow(page, 'T4-5 /m/groceries')
      await assertContainsText(page.locator('main'), 'E2E Expiring Blueberries')
      await page.getByText('E2E Expiring Blueberries').first().click()
      await page.waitForTimeout(250)
    })
  })

  test('T4-6: Weekly Meal Plan Scheduling -> Dashboard 1-Tap Dinner Log -> /log Verification', async () => {
    const todayIso = localTodayIso()
    const recipeTitle = 'E2E Air Fryer Fajita Chicken'

    await apiFetch('/api/recipes', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        title: recipeTitle,
        servings: 4,
        prepMinutes: 10,
        cookMinutes: 15,
        effortLevel: 'weeknight_30',
        caloriesPerServing: 460,
        proteinPerServingG: 46,
        memberTweaksJson: { kid: 'Mild seasoning + avocado' },
      },
    })
    await apiFetch('/api/meal-plan', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: { planDate: todayIso, mealSlot: 'dinner', title: recipeTitle },
    })

    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/meals')
      const cookbookBtn = page.getByRole('tab', { name: /Cookbook/i }).or(
        page.getByRole('button', { name: /Cookbook/i }),
      ).first()
      if (await cookbookBtn.isVisible().catch(() => false)) await cookbookBtn.click()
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

      await gotoAndHydrate(page, '/')
      await assertContainsText(page.locator('main'), recipeTitle)
      await page.getByRole('button', { name: /1-Tap Log|Log Dinner/i }).first().click()
      await page.waitForTimeout(300)

      await gotoAndHydrate(page, '/log')
      await assertContainsText(page.locator('main'), recipeTitle)
    })
  })

  test('T4-7: Mobile Companion Offline Capture -> Reconnect Sync -> 5 Bottom Sheets Tour', async () => {
    await withPage(
      {
        viewport: MOBILE_VIEWPORT,
        cookieValue: admin.cookieValue,
        allowConsolePatterns: [/ERR_INTERNET_DISCONNECTED|Failed to fetch/i],
      },
      async ({ page, context }) => {
        await gotoAndHydrate(page, '/m')
        await assertNoHorizontalOverflow(page, 'T4-7 /m initial')

        await context.setOffline(true)
        await page.evaluate(() => window.dispatchEvent(new Event('offline')))
        await page.waitForTimeout(150)

        const input = page.locator('main input[type="text"], main textarea').first()
        await input.fill('E2E Offline Tour Oatmeal')
        await page.getByRole('button', { name: /Log|Capture|Save/i }).first().click()
        await assertContainsText(page.locator('body'), /Offline|queued|Saved locally/i)

        const syncResp = page.waitForResponse(
          (r) => r.url().includes('/api/logs') && r.request().method() === 'POST',
          { timeout: ASSERT_TIMEOUT_MS },
        )
        await context.setOffline(false)
        await page.evaluate(() => window.dispatchEvent(new Event('online')))
        expect((await syncResp).status()).toBe(201)

        for (const name of [/Barcode|Scan/i, /Catalog|Search/i, /Manual|Custom/i, /Plate Photo|Photo/i]) {
          await page.getByRole('button', { name }).first().click()
          await assertAccessibleDialog(page)
          await assertNoHorizontalOverflow(page, `T4-7 sheet ${name}`)
          await page.keyboard.press('Escape')
          await assertClosedDialog(page)
        }

        await page.getByText('E2E Offline Tour Oatmeal').first().click()
        await assertAccessibleDialog(page)
        await assertNoHorizontalOverflow(page, 'T4-7 LogEditSheet')
        await page.keyboard.press('Escape')
        await assertClosedDialog(page)
      },
    )
  })
})
