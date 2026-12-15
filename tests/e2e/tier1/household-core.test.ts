import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ensureGlobalAiSnapshot, restoreGlobalAiSnapshot } from '../support/ai-snapshot'
import { assertAccessibleDialog, assertClosedDialog, assertNoHorizontalOverflow, assertVisible, assertContainsText, assertNotContainsText } from '../support/assertions'
import {
  apiFetch,
  cleanupE2EAccounts,
  createE2EAdmin,
  registerE2EUser,
  sweepOrphanedE2ERows,
  type E2EAccount,
} from '../support/auth-seed'
import { closeSharedBrowser, gotoAndHydrate, withPage } from '../support/browser'
import { ASSERT_TIMEOUT_MS, DESKTOP_VIEWPORT, MOBILE_VIEWPORT, ensureServicesReady, localTodayIso } from '../support/config'
import { closeTestDb } from '../support/db'

describe('Tier 1 — Area F: Everyday Household Core Workflows', () => {
  let admin: E2EAccount
  const extraAccounts: E2EAccount[] = []

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    admin = await createE2EAdmin('Tier1 Area F Admin')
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

  test('T1-F1: Registration, login, and /api/auth/me session flow in browser', async () => {
    const runId = crypto.randomUUID().slice(0, 8)
    const email = `e2e-user-ui-${runId}@e2e.mealplan.local`
    const password = 'E2ePassword!123'

    await withPage({ viewport: DESKTOP_VIEWPORT }, async ({ page }) => {
      await gotoAndHydrate(page, '/login')

      const createTab = page
        .getByRole('tab', { name: /Create Family Account|Create Account|Register/i })
        .or(page.getByRole('button', { name: /Create Family Account|Create Account|Register/i }))
        .first()
      await assertVisible(createTab)
      await createTab.click()

      await page.locator('input[type="email"]').fill(email)
      await page.locator('input[type="password"]').fill(password)
      const nameInput = page.locator('input[placeholder*="Ryan" i], input[name="name"], input[type="text"]').first()
      await nameInput.fill('E2E Browser User')

      await page.getByRole('button', { name: /Create Family Account|Register|Create Account/i }).last().click()
      await page.waitForURL(`${new URL(page.url()).origin}/`, { timeout: ASSERT_TIMEOUT_MS })

      const me = await page.evaluate(async () => {
        const res = await fetch('/api/auth/me')
        return res.json()
      })
      expect((me as { authenticated: boolean; user?: { id: string } }).authenticated).toBe(true)
      const userId = (me as { user: { id: string } }).user.id
      extraAccounts.push({
        userId,
        email,
        password,
        name: 'E2E Browser User',
        householdId: '',
        memberId: '',
        isAdmin: false,
        cookieValue: '',
        cookieHeader: '',
      })
    })
  })

  test('T1-F2: /log Food Log CRUD (create, edit, delete) updates daily totals', async () => {
    const todayIso = localTodayIso()
    const createRes = await apiFetch('/api/logs', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        memberId: admin.memberId,
        logDate: todayIso,
        mealSlot: 'lunch',
        title: 'E2E Grilled Chicken Salad',
        calories: 420,
        proteinG: 45,
        carbsG: 18,
        fatG: 16,
        fiberG: 6,
        servings: 1,
      },
    })
    expect(createRes.status).toBe(201)

    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/log')
      await assertContainsText(page.locator('main'), 'E2E Grilled Chicken Salad')
      await assertContainsText(page.locator('main'), '420')

      // Edit via inline UI editor & verify updated daily totals
      const editBtn = page.locator('button[title*="Edit" i], button[aria-label*="Edit" i]').first()
      await assertVisible(editBtn)
      await editBtn.click()
      const calInput = page.locator('label').filter({ hasText: /^\s*Calories\s*$/i }).locator('input[type="number"]').first()
      await assertVisible(calInput)
      await calInput.fill('515')
      const saveEditBtn = page.getByRole('button', { name: /Save Changes|Save/i }).first()
      await assertVisible(saveEditBtn)
      const patchPromise = page.waitForResponse(
        (r) => r.url().includes('/api/logs/') && r.request().method() === 'PATCH',
        { timeout: ASSERT_TIMEOUT_MS },
      )
      await saveEditBtn.click()
      expect((await patchPromise).ok()).toBe(true)
      await assertContainsText(page.locator('main'), '515')

      // Delete the created entry unconditionally via UI & verify daily totals update
      const deleteBtn = page.locator('button[title*="Delete" i], button[aria-label*="Delete" i], button:has-text("Delete")').first()
      await assertVisible(deleteBtn)
      const deletePromise = page.waitForResponse(
        (r) => r.url().includes('/api/logs/') && r.request().method() === 'DELETE',
        { timeout: ASSERT_TIMEOUT_MS },
      )
      await deleteBtn.click()
      expect((await deletePromise).ok()).toBe(true)
      await assertNotContainsText(page.locator('main'), 'E2E Grilled Chicken Salad')
      await assertNotContainsText(page.locator('main'), '515')
      await assertNotContainsText(page.locator('main'), '420 kcal')
    })
  })

  test('T1-F3: /catalog product search & calorie-leak swap comparison', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/catalog')
      await assertContainsText(page.locator('main'), /Catalog|Swap|Product/i)

      const searchInput = page
        .locator('main input[placeholder*="Search foods" i], main input[type="search"]')
        .first()
      await assertVisible(searchInput)
      const searchPromise = page.waitForResponse(
        (r) => r.url().includes('/api/products/search') && r.request().method() === 'GET',
        { timeout: ASSERT_TIMEOUT_MS },
      )
      await searchInput.fill('Creamer')
      const searchResp = await searchPromise
      expect(searchResp.ok()).toBe(true)
      await assertContainsText(page.locator('main'), /Creamer|Chobani|Coffee/i)

      const swapDrawerBtn = page.getByRole('button', { name: /Compare Swaps|Swap Drawer/i }).first()
      await assertVisible(swapDrawerBtn)
      await swapDrawerBtn.click()
      const swapDialog = await assertAccessibleDialog(page, { titlePattern: /Compare Products|Swap/i })
      await assertContainsText(swapDialog, /Current Item|Smart Swap/i)
      await page.keyboard.press('Escape')
      await assertClosedDialog(page)
    })
  })

  test('T1-F4: /pantry add item, filter by location & restock to shopping list', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/pantry')

      const nameInput = page
        .locator('main input[placeholder*="item" i], main input[placeholder*="chicken" i], main input[type="text"]')
        .first()
      await assertVisible(nameInput)
      await nameInput.fill('E2E Greek Yogurt Tub')

      const addBtn = page.getByRole('button', { name: /Add to Pantry|Add Item|\+ Add/i }).first()
      await assertVisible(addBtn)
      const addPromise = page.waitForResponse(
        (r) => r.url().includes('/api/pantry') && r.request().method() === 'POST',
        { timeout: ASSERT_TIMEOUT_MS },
      )
      await addBtn.click()
      expect((await addPromise).ok()).toBe(true)

      await assertContainsText(page.locator('main'), 'E2E Greek Yogurt Tub')

      // Exercise location filter: Freezer hides Fridge item, Fridge shows it again
      const freezerBtn = page
        .getByRole('tab', { name: /^Freezer$/i })
        .or(page.getByRole('button', { name: /^Freezer$/i }))
        .first()
      await assertVisible(freezerBtn)
      await freezerBtn.click()
      await assertNotContainsText(page.locator('main'), 'E2E Greek Yogurt Tub')

      const fridgeBtn = page
        .getByRole('tab', { name: /^Fridge$/i })
        .or(page.getByRole('button', { name: /^Fridge$/i }))
        .first()
      await assertVisible(fridgeBtn)
      await fridgeBtn.click()
      await assertContainsText(page.locator('main'), 'E2E Greek Yogurt Tub')

      // Restock to shopping list unconditionally and verify persistence
      const itemCard = page.locator('section, article').filter({ hasText: 'E2E Greek Yogurt Tub' }).first()
      const restockBtn = itemCard.getByRole('button', { name: /Restock|Add to List|\bList\b/i }).first()
      await assertVisible(restockBtn)
      const listItemPromise = page.waitForResponse(
        (r) => r.url().includes('/api/shopping-lists') && r.url().includes('/items') && r.request().method() === 'POST',
        { timeout: ASSERT_TIMEOUT_MS },
      )
      await restockBtn.click()
      expect((await listItemPromise).ok()).toBe(true)

      const listsRes = await apiFetch('/api/shopping-lists', { cookieHeader: admin.cookieHeader })
      expect(listsRes.status).toBe(200)
      expect(JSON.stringify(listsRes.json)).toContain('E2E Greek Yogurt Tub')
    })
  })

  test('T1-F5: /meals recipe creation, Recipe Dialog & meal plan scheduling onto /', async () => {
    const todayIso = localTodayIso()
    const recipeTitle = 'E2E Turkey Taco Bowls'

    await apiFetch('/api/recipes', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        title: recipeTitle,
        servings: 4,
        prepMinutes: 10,
        cookMinutes: 15,
        effortLevel: 'quick_15',
        caloriesPerServing: 480,
        proteinPerServingG: 44,
      },
    })
    await apiFetch('/api/meal-plan', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        planDate: todayIso,
        mealSlot: 'dinner',
        title: recipeTitle,
      },
    })

    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/meals')
      const cookbookBtn = page.getByRole('tab', { name: /Cookbook/i }).or(
        page.getByRole('button', { name: /Cookbook/i }),
      ).first()
      if (await cookbookBtn.isVisible().catch(() => false)) {
        await cookbookBtn.click()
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

      await gotoAndHydrate(page, '/')
      await assertContainsText(page.locator('main'), recipeTitle)
    })
  })

  test('T1-F6: /stores approval + shopping list & /m/groceries mobile checkout', async () => {
    const storeRes = await apiFetch('/api/stores', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        name: 'E2E Local Grocer',
        chainSlug: 'walmart',
        storeRole: 'primary',
        approved: true,
      },
    })
    expect(storeRes.status).toBe(201)
    const storeId = (storeRes.json.store as { id: string }).id

    const listRes = await apiFetch('/api/shopping-lists', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: { title: 'E2E Weekly List' },
    })
    const listId = (listRes.json.list as { id: string }).id

    await apiFetch(`/api/shopping-lists/${listId}/items`, {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        name: 'E2E Honeycrisp Apples',
        quantity: 2,
        assignedStoreId: storeId,
      },
    })

    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/m/groceries')
      await assertNoHorizontalOverflow(page, 'T1-F6 /m/groceries')
      await assertContainsText(page.locator('main'), 'E2E Honeycrisp Apples')

      const itemBtn = page.getByText('E2E Honeycrisp Apples').first()
      const patchPromise = page.waitForResponse(
        (r) => r.url().includes('/items') && r.request().method() === 'PATCH',
        { timeout: ASSERT_TIMEOUT_MS },
      )
      await itemBtn.click()
      const patchResp = await patchPromise
      expect(patchResp.ok()).toBe(true)
    })
  })
})
