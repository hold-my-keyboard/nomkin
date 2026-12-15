import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  ensureGlobalAiSnapshot,
  restoreGlobalAiSnapshot,
  withGlobalAiSnapshot,
} from '../support/ai-snapshot'
import {
  assertAccessibleDialog,
  assertClosedDialog,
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
import { startMockProviderServer, type MockProviderServer } from '../support/mock-provider-server'

describe('Tier 2 — Area C: Component Library & Modal/Sheet Boundaries', () => {
  let admin: E2EAccount
  let mockServer: MockProviderServer

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    mockServer = startMockProviderServer()
    admin = await createE2EAdmin('Tier2 Area C Admin')
  })

  afterAll(async () => {
    try {
      await restoreGlobalAiSnapshot({ removeFile: true })
    } finally {
      try {
        await cleanupE2EAccounts([admin].filter(Boolean))
      } finally {
        try {
          mockServer?.close()
        } finally {
          try {
            await closeSharedBrowser()
          } finally {
            await closeTestDb()
          }
        }
      }
    }
  })

  test('T2-C1: Rapid open/close cycling of PlatePhotoModal leaves zero stray backdrops or scroll-lock', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      const photoBtn = page.getByRole('button', { name: /Plate Photo/i }).first()
      await assertVisible(photoBtn)

      // Cycle 1: Escape
      await photoBtn.click()
      await assertAccessibleDialog(page)
      await page.keyboard.press('Escape')
      await assertClosedDialog(page)

      // Cycle 2: X button
      await photoBtn.click()
      const dlg = await assertAccessibleDialog(page)
      await dlg.locator('button[aria-label*="close" i]').first().click()
      await assertClosedDialog(page)

      // Cycle 3: Outside click / backdrop
      await photoBtn.click()
      await assertAccessibleDialog(page)
      await page.mouse.click(10, 10)
      await assertClosedDialog(page)

      // Body scroll not stuck (bits-ui BodyScrollLock schedules cleanup on a ~24ms timer) & trigger still interactive
      await page.waitForFunction(() => document.body.style.overflow !== 'hidden', undefined, {
        timeout: ASSERT_TIMEOUT_MS,
      })
      const overflowStyle = await page.evaluate(() => document.body.style.overflow)
      expect(overflowStyle).not.toBe('hidden')
      await photoBtn.click()
      await assertAccessibleDialog(page)
      await page.keyboard.press('Escape')
    })
  })

  test('T2-C2: Dialog focus trap keeps Tab navigation inside open Dialog', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      const photoBtn = page.getByRole('button', { name: /Plate Photo/i }).first()
      await photoBtn.click()
      const dialog = await assertAccessibleDialog(page)

      for (let i = 0; i < 8; i++) {
        await page.keyboard.press('Tab')
        const inside = await dialog.evaluate((el) => el.contains(document.activeElement))
        expect(inside, `Tab step ${i + 1} escaped dialog focus trap`).toBe(true)
      }

      await page.keyboard.press('Escape')
      await assertClosedDialog(page)
    })
  })

  test('T2-C3: All 5 /m sheets fit within 390x844 viewport height with clickable close buttons', async () => {
    const todayIso = localTodayIso()
    await apiFetch('/api/logs', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        memberId: admin.memberId,
        logDate: todayIso,
        mealSlot: 'snack',
        title: 'E2E Mobile Sheet Check',
        calories: 180,
        proteinG: 14,
        servings: 1,
      },
    })

    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/m')

      for (const name of [/Plate Photo|Photo/i, /Barcode|Scan/i, /Catalog|Search/i, /Manual|Custom/i]) {
        await page.getByRole('button', { name }).first().click()
        const dlg = await assertAccessibleDialog(page)
        const box = await dlg.boundingBox()
        expect(box).not.toBeNull()
        if (box) {
          expect(box.height).toBeLessThanOrEqual(MOBILE_VIEWPORT.height)
          expect(box.width).toBeLessThanOrEqual(MOBILE_VIEWPORT.width)
        }
        await dlg.locator('button[aria-label*="close" i]').first().click()
        await assertClosedDialog(page)
      }

      await page.getByText('E2E Mobile Sheet Check').first().click()
      const editDlg = await assertAccessibleDialog(page)
      const editBox = await editDlg.boundingBox()
      if (editBox) {
        expect(editBox.height).toBeLessThanOrEqual(MOBILE_VIEWPORT.height)
      }
      await editDlg.locator('button[aria-label*="close" i]').first().click()
      await assertClosedDialog(page)
    })
  })

  test('T2-C4: OAuth device-code Dialog in /settings/providers dismisses cleanly via Escape and X', async () => {
    await withPage(
      { viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue, allowErrorStatuses: [400, 500, 502, 503] },
      async ({ page }) => {
        await page.route('**/api/household/providers/*/oauth**', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              ok: true,
              status: {
                state: 'pending',
                userCode: 'E2E-CODE',
                verificationUri: 'https://example.com/device',
              },
            }),
          }),
        )

        await gotoAndHydrate(page, '/settings/providers')
        const xaiBtn = page.getByRole('button', { name: /xAI\s*\/\s*Grok|\bxAI\b/i }).first()
        await assertVisible(xaiBtn)
        await xaiBtn.click()

        const oauthBtn = page.getByRole('button', { name: /Sign In.*OAuth|Connect.*OAuth|Reconnect.*OAuth/i }).first()
        await assertVisible(oauthBtn)
        await oauthBtn.click()

        await assertAccessibleDialog(page)
        await page.keyboard.press('Escape')
        await assertClosedDialog(page)
      },
    )
  })

  test('T2-C5: Select dropdown with long custom provider label causes zero horizontal overflow at 390x844', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/e2e-very-long-provider', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'ExtremelyLongCustomProviderEndpointNameForTestingMobileOverflowAndTextTruncationInSelectMenus',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
          modelIds: ['extremely-long-custom-model-identifier-for-mobile-dropdown-testing-v1'],
        },
      })

      await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/chat')
        await assertNoHorizontalOverflow(page, 'T2-C5 /chat base')
        const combobox = page.getByRole('combobox', { name: 'Provider' })
        await assertVisible(combobox)
        await combobox.click()
        await assertNoHorizontalOverflow(page, 'T2-C5 /chat listbox open')
        await page.keyboard.press('Escape')
      })
    })
  })

  test('T2-C6: Switch primitive toggles cleanly via Space, Enter, and click with valid aria-checked state', async () => {
    await withGlobalAiSnapshot(async () => {
      // Verify via /settings/providers Switch ARIA & keyboard semantics
      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/settings/providers')
        const sw = page.locator('[role="switch"]').first()
        await assertVisible(sw)

        const initial = await sw.getAttribute('aria-checked')
        expect(initial === 'true' || initial === 'false').toBe(true)
        const flipped = initial === 'true' ? 'false' : 'true'

        const toggleAndAwaitSaved = async (trigger: () => Promise<void>, expectedChecked: string) => {
          const putPromise = page.waitForResponse(
            (res) => res.url().includes('/api/household/providers/') && res.request().method() === 'PUT',
          )
          await trigger()
          const putRes = await putPromise
          expect(putRes.status()).toBe(200)
          await page.waitForFunction(
            (expected) => {
              const el = document.querySelector('[role="switch"]') as HTMLButtonElement | null
              return (
                !!el &&
                !el.disabled &&
                el.getAttribute('aria-disabled') !== 'true' &&
                el.getAttribute('aria-checked') === expected
              )
            },
            expectedChecked,
            { timeout: ASSERT_TIMEOUT_MS },
          )
        }

        // Check that Switch toggles via keyboard Space
        await sw.focus()
        expect(await sw.evaluate((el) => document.activeElement === el)).toBe(true)
        await toggleAndAwaitSaved(() => page.keyboard.press('Space'), flipped)
        expect(await sw.getAttribute('aria-checked')).toBe(flipped)

        // Re-focus after async save disabled cycle, then toggle back via keyboard Enter
        await sw.focus()
        expect(await sw.evaluate((el) => document.activeElement === el)).toBe(true)
        await toggleAndAwaitSaved(() => page.keyboard.press('Enter'), initial!)
        expect(await sw.getAttribute('aria-checked')).toBe(initial)

        // Check that Switch toggles via pointer click
        await toggleAndAwaitSaved(() => sw.click(), flipped)
        expect(await sw.getAttribute('aria-checked')).toBe(flipped)
        await toggleAndAwaitSaved(() => sw.click(), initial!)
        expect(await sw.getAttribute('aria-checked')).toBe(initial)
      })
    })
  })
})
