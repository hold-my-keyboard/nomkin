import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ensureGlobalAiSnapshot, restoreGlobalAiSnapshot, withGlobalAiSnapshot } from '../support/ai-snapshot'
import { assertContainsText, assertNoHorizontalOverflow, assertVisible } from '../support/assertions'
import {
  apiFetch,
  cleanupE2EAccounts,
  createBoundChildAccount,
  createE2EAdmin,
  createE2EUser,
  sweepOrphanedE2ERows,
  type E2EAccount,
} from '../support/auth-seed'
import { closeSharedBrowser, gotoAndHydrate, withPage } from '../support/browser'
import { ASSERT_TIMEOUT_MS, DESKTOP_VIEWPORT, MOBILE_VIEWPORT, ensureServicesReady } from '../support/config'
import { closeTestDb } from '../support/db'

describe('Tier 2 — Area A: Three-Surface Navigation & Multi-Tenant Admin Guard Boundaries', () => {
  let admin: E2EAccount
  let nonAdminAdult: E2EAccount
  let childAccount: E2EAccount

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    admin = await createE2EAdmin('Tier2 Area A Admin')
    nonAdminAdult = await createE2EUser('Tier2 Area A NonAdmin')
    childAccount = await createBoundChildAccount(admin.householdId, 'Tier2 Area A Kid')
  })

  afterAll(async () => {
    try {
      await restoreGlobalAiSnapshot({ removeFile: true })
    } finally {
      try {
        await cleanupE2EAccounts([admin, nonAdminAdult, childAccount].filter(Boolean))
      } finally {
        try {
          await closeSharedBrowser()
        } finally {
          await closeTestDb()
        }
      }
    }
  })

  test('T2-A1: Non-admin blocked from /admin/* & /api/admin/** (403) while adult manages own /api/household/providers/** and child is blocked (403)', async () => {
    await withGlobalAiSnapshot(async () => {
      // Non-admin adult blocked from ALL /api/admin/** endpoints (including GET)
      const getAdminProv = await apiFetch('/api/admin/providers', { cookieHeader: nonAdminAdult.cookieHeader })
      expect(getAdminProv.status).toBe(403)

      const putProv = await apiFetch('/api/admin/providers/openai', {
        cookieHeader: nonAdminAdult.cookieHeader,
        method: 'PUT',
        body: { enabled: false },
      })
      expect(putProv.status).toBe(403)

      const testProv = await apiFetch('/api/admin/providers/openai/test', {
        cookieHeader: nonAdminAdult.cookieHeader,
        method: 'POST',
        body: {},
      })
      expect(testProv.status).toBe(403)

      const delProv = await apiFetch('/api/admin/providers/nonexistent-e2e', {
        cookieHeader: nonAdminAdult.cookieHeader,
        method: 'DELETE',
      })
      expect(delProv.status).toBe(403)

      const putAgent = await apiFetch('/api/admin/agents/kitchen-chat', {
        cookieHeader: nonAdminAdult.cookieHeader,
        method: 'PUT',
        body: { providerId: 'xai', modelId: 'grok-4' },
      })
      expect(putAgent.status).toBe(403)

      // Non-admin adult CAN manage their own household's providers
      const adultHouseholdPut = await apiFetch('/api/household/providers/e2e-adult-own', {
        cookieHeader: nonAdminAdult.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'Adult Own Chat',
          runtimeApi: 'openai-completions',
          baseUrl: 'http://127.0.0.1:9999/v1',
          authMode: 'none',
          enabled: true,
        },
      })
      expect(adultHouseholdPut.status).toBe(200)

      // Managed child account CANNOT mutate household providers or access /admin/*
      const childPut = await apiFetch('/api/household/providers/e2e-kid-attempt', {
        cookieHeader: childAccount.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          baseUrl: 'http://127.0.0.1:9999/v1',
          authMode: 'none',
          enabled: true,
        },
      })
      expect(childPut.status).toBe(403)

      const childTest = await apiFetch('/api/household/providers/openai/test', {
        cookieHeader: childAccount.cookieHeader,
        method: 'POST',
        body: {},
      })
      expect(childTest.status).toBe(403)

      const childDel = await apiFetch('/api/household/providers/openai', {
        cookieHeader: childAccount.cookieHeader,
        method: 'DELETE',
      })
      expect(childDel.status).toBe(403)

      // UI guards: non-admin visiting /admin/providers & /admin/agents is blocked/redirected & Account menu omits /admin
      await withPage(
        { viewport: DESKTOP_VIEWPORT, cookieValue: nonAdminAdult.cookieValue, allowErrorStatuses: [403] },
        async ({ page }) => {
          await gotoAndHydrate(page, '/')
          const accountBtn = page
            .getByRole('button', { name: /account|settings|preferences/i })
            .first()
          await assertVisible(accountBtn)
          await accountBtn.click()
          expect(await page.locator('a[href="/admin/providers"], a[href="/admin"]').count()).toBe(0)
          await assertVisible(page.locator('a[href="/settings/providers"]').first())
          await page.keyboard.press('Escape')

          for (const adminPath of ['/admin/providers', '/admin/agents']) {
            await gotoAndHydrate(page, adminPath)
            const pathNow = new URL(page.url()).pathname
            const bodyText = await page.locator('body').innerText()
            const blocked =
              !pathNow.startsWith('/admin') ||
              /403|forbidden|unauthorized|access denied|site admin required/i.test(bodyText)
            expect(blocked).toBe(true)
            expect(await page.getByRole('button', { name: /^Save|Test Connection/i }).count()).toBe(0)
            expect(await page.locator('[role="switch"]').count()).toBe(0)
          }
        },
      )
    })
  })

  test('T2-A2: Unauthenticated requests to protected APIs return 401 and UI hides admin/settings private data', async () => {
    const capRes = await apiFetch('/api/ai/capabilities')
    expect(capRes.status).toBe(401)

    const logsRes = await apiFetch('/api/logs')
    expect(logsRes.status).toBe(401)

    const adminProvRes = await apiFetch('/api/admin/providers')
    expect(adminProvRes.status).toBe(401)

    const householdProvRes = await apiFetch('/api/household/providers')
    expect(householdProvRes.status).toBe(401)

    await withPage({ viewport: DESKTOP_VIEWPORT, allowErrorStatuses: [401, 403] }, async ({ page }) => {
      await gotoAndHydrate(page, '/admin/providers')
      const pathNow = new URL(page.url()).pathname
      const bodyText = await page.locator('body').innerText()
      expect(pathNow === '/login' || !pathNow.startsWith('/admin') || /sign in|login|unauthorized|401|403/i.test(bodyText)).toBe(true)
    })
  })

  test('T2-A3: Mobile drawer navigation on (app) at 390x844 opens, navigates to /pantry & auto-closes', async () => {
    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      await assertNoHorizontalOverflow(page, 'T2-A3 mobile /')

      const menuBtn = page.getByRole('button', { name: /open menu|menu|navigation/i }).first()
      await assertVisible(menuBtn)
      await menuBtn.click()

      const drawer = page.locator('[role="dialog"]').last()
      await assertVisible(drawer)
      const pantryLink = drawer.locator('a[href="/pantry"]:visible').first()
      await assertVisible(pantryLink)
      await pantryLink.click()

      await page.waitForURL('**/pantry', { timeout: ASSERT_TIMEOUT_MS })
      await page.waitForTimeout(200)
      await assertNoHorizontalOverflow(page, 'T2-A3 mobile /pantry')
    })
  })

  test('T2-A4: Deep-link into /invite/[token] handles invalid/valid tokens cleanly without sidebar clutter', async () => {
    const inviteRes = await apiFetch('/api/household/invites', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: { email: `e2e-invited-${crypto.randomUUID().slice(0, 6)}@e2e.mealplan.local` },
    })
    expect(inviteRes.status).toBe(201)
    const token = (inviteRes.json.invite as { token: string }).token

    // Invalid token must be rejected at the API level (400/404)
    const badGet = await apiFetch('/api/invites/invalid-nonexistent-token-123')
    expect([400, 404]).toContain(badGet.status)
    expect(badGet.json.ok).toBe(false)

    const badAccept = await apiFetch('/api/invites/invalid-nonexistent-token-123/accept', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {},
    })
    expect([400, 404, 410]).toContain(badAccept.status)
    expect(badAccept.json.ok).toBe(false)

    await withPage({ viewport: DESKTOP_VIEWPORT }, async ({ page }) => {
      await gotoAndHydrate(page, `/invite/${token}`)
      await assertContainsText(page.locator('body'), /Invitation|Family Kitchen/i)
      expect(await page.locator('aside').count()).toBe(0)
    })

    // Authenticated invalid-token UI flow must show an explicit rejection error (not static heading)
    await withPage(
      { viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue, allowErrorStatuses: [400, 404, 410] },
      async ({ page }) => {
        await gotoAndHydrate(page, '/invite/invalid-nonexistent-token-123')
        expect(await page.locator('aside').count()).toBe(0)
        const acceptBtn = page.getByRole('button', { name: /Accept Family Invitation|Accept Invite/i }).first()
        await assertVisible(acceptBtn)
        await acceptBtn.click()
        await assertContainsText(page.locator('body'), /expired|invalid|not found|tampered|unavailable/i)
      },
    )
  })

  test('T2-A5: Account/Settings popover dismissed via Escape leaves zero blocking backdrop', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      const accountBtn = page
        .getByRole('button', { name: /account|settings|preferences/i })
        .first()
      await assertVisible(accountBtn)
      await accountBtn.click()
      await assertVisible(page.locator('a[href="/settings/family"]').first())

      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)

      const photoBtn = page.getByRole('button', { name: /Plate Photo/i }).first()
      await photoBtn.click({ timeout: ASSERT_TIMEOUT_MS })
      await page.keyboard.press('Escape')
    })
  })
})
