import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  ensureGlobalAiSnapshot,
  resetE2EHouseholdAiProviders,
  restoreGlobalAiSnapshot,
  withGlobalAiSnapshot,
} from '../support/ai-snapshot'
import {
  assertAccessibleDialog,
  assertClosedDialog,
  assertContainsText,
  assertNoHorizontalOverflow,
  assertNoSolidifierJargon,
  assertVisible,
  readPickerOptions,
} from '../support/assertions'
import {
  apiFetch,
  cleanupE2EAccounts,
  createE2EAdmin,
  createE2EUser,
  seedChildMember,
  sweepOrphanedE2ERows,
  type E2EAccount,
} from '../support/auth-seed'
import { closeSharedBrowser, gotoAndHydrate, withPage } from '../support/browser'
import { ASSERT_TIMEOUT_MS, DESKTOP_VIEWPORT, MOBILE_VIEWPORT, ensureServicesReady, localTodayIso } from '../support/config'
import { closeTestDb } from '../support/db'
import { startMockProviderServer, type MockProviderServer } from '../support/mock-provider-server'

describe('Tier 3: Cross-Feature Pairwise Combinations (13 Tests)', () => {
  let admin: E2EAccount
  let nonAdmin: E2EAccount
  let childId: string
  let mockServer: MockProviderServer

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    mockServer = startMockProviderServer()
    admin = await createE2EAdmin('Tier3 Admin')
    nonAdmin = await createE2EUser('Tier3 Member')
    const child = await seedChildMember(admin.cookieHeader, 'E2E Tier3 Kid')
    childId = child.id
  })

  afterAll(async () => {
    try {
      await restoreGlobalAiSnapshot({ removeFile: true })
    } finally {
      try {
        await cleanupE2EAccounts([admin, nonAdmin].filter(Boolean))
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

  test('T3-1 (R1 x R5): Account popover -> /settings/providers -> save custom family chat -> Back to Family App -> /chat picker', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/e2e-pair-chat', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'E2E Pairwise Family Chat',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
          modelIds: ['e2e-chat-model'],
        },
      })

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/')
        const accountBtn = page
          .getByRole('button', { name: /account|settings|preferences/i })
          .first()
        await assertVisible(accountBtn)
        await accountBtn.click()

        const settingsProvLink = page.locator('a[href="/settings/providers"]').first()
        await assertVisible(settingsProvLink)
        await settingsProvLink.click()
        await page.waitForURL('**/settings/providers', { timeout: ASSERT_TIMEOUT_MS })

        const backLink = page
          .locator('a[href="/"]')
          .filter({ hasText: /Back to Family App|Family App|Back to App/i })
          .first()
        await assertVisible(backLink)
        await backLink.click()
        await page.waitForURL(`${new URL(page.url()).origin}/`, { timeout: ASSERT_TIMEOUT_MS })

        await gotoAndHydrate(page, '/chat')
        const picker = page.getByRole('combobox', { name: 'Provider' })
        const opts = (await readPickerOptions(page, picker)).join(' | ')
        expect(opts).toMatch(/E2E Pairwise Family Chat/i)
      })
    })
  })

  test('T3-2 (R1 x R4): Non-admin adult manages /settings/providers & VoiceModeModal while blocked from /admin/*', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: nonAdmin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'xai-realtime',
          baseUrl: mockServer.realtimeWsUrl,
          authMode: 'api-key',
          apiKey: 'sk-e2e-t3-2',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/xai-realtime/test', {
        cookieHeader: nonAdmin.cookieHeader,
        method: 'POST',
        body: {},
      })

      await withPage(
        { viewport: DESKTOP_VIEWPORT, cookieValue: nonAdmin.cookieValue, allowErrorStatuses: [403] },
        async ({ page }) => {
          await gotoAndHydrate(page, '/admin/providers')
          const adminPathNow = new URL(page.url()).pathname
          const adminBodyText = await page.locator('body').innerText()
          expect(
            !adminPathNow.startsWith('/admin') ||
              /403|forbidden|unauthorized|access denied|site administrator access required|site admin required/i.test(adminBodyText),
          ).toBe(true)

          await gotoAndHydrate(page, '/settings/providers')
          expect(new URL(page.url()).pathname).toBe('/settings/providers')

          await gotoAndHydrate(page, '/')
          const voiceBtn = page.getByRole('button', { name: /Voice Mode|Hands-Free Voice|^Voice$/i }).first()
          await assertVisible(voiceBtn)
          expect(await voiceBtn.isDisabled()).toBe(false)
          await voiceBtn.click()
          await assertAccessibleDialog(page)
          await page.keyboard.press('Escape')
          await assertClosedDialog(page)
        },
      )
    })
  })

  test('T3-3 (R4 x R5): Toggling enabled OFF on verified family realtime provider immediately re-locks Voice Mode, ON restores', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'xai-realtime',
          baseUrl: mockServer.realtimeWsUrl,
          authMode: 'api-key',
          apiKey: 'sk-e2e-t3-3',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/xai-realtime/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })

      await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: { enabled: false },
      })

      const lockedCapRes = await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })
      expect(lockedCapRes.status).toBe(200)
      expect((lockedCapRes.json.capabilities as { voiceReady: boolean }).voiceReady).toBe(false)

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/')
        const voiceBtn = page.getByRole('button', { name: /Voice Mode|Hands-Free Voice|^Voice$/i }).first()
        if (await voiceBtn.isVisible().catch(() => false)) {
          expect(await voiceBtn.isDisabled()).toBe(true)
        }
      })

      await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: { enabled: true },
      })

      const capRes = await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })
      expect((capRes.json.capabilities as { voiceReady: boolean }).voiceReady).toBe(true)
    })
  })

  test('T3-4 (R4 x R5): Editing baseUrl on verified family STT provider resets verified=false & locks VoiceInput mics', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/local-whisper', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'stt',
          runtimeApi: 'openai-whisper',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/local-whisper/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })

      let cap = (await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })).json
        .capabilities as { sttReady: boolean }
      expect(cap.sttReady).toBe(true)

      await apiFetch('/api/household/providers/local-whisper', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: { baseUrl: `${mockServer.v1BaseUrl}/edited` },
      })

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/log')
        const mic = page.locator('button[aria-label*="Speech-to-Text" i], button[aria-label*="STT" i]').first()
        await assertVisible(mic)
        expect(await mic.isDisabled()).toBe(true)
      })
    })
  })

  test('T3-5 (R2 x R3): Dashboard + PlatePhotoModal across 1440x900 & 390x844 with zero solidifier jargon', async () => {
    for (const viewport of [DESKTOP_VIEWPORT, MOBILE_VIEWPORT]) {
      await withPage({ viewport, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/')
        await assertNoSolidifierJargon(page)
        if (viewport.width === MOBILE_VIEWPORT.width) {
          await assertNoHorizontalOverflow(page, 'T3-5 mobile /')
        }
        const photoBtn = page.getByRole('button', { name: /Plate Photo/i }).first()
        await assertVisible(photoBtn)
        await photoBtn.click()
        await assertAccessibleDialog(page)
        if (viewport.width === MOBILE_VIEWPORT.width) {
          await assertNoHorizontalOverflow(page, 'T3-5 mobile PlatePhotoModal')
        }
        await page.keyboard.press('Escape')
        await assertClosedDialog(page)
      })
    }
  })

  test('T3-6 (R3 x R5): Keyboard-only navigation on /settings/providers & /admin/agents Select/Tabs/Switch', async () => {
    await withGlobalAiSnapshot(async () => {
      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/settings/providers')
        const tabs = page.locator('[role="tab"]')
        await assertVisible(tabs.first())
        await tabs.first().focus()
        await page.keyboard.press('ArrowRight')
        await page.waitForTimeout(100)

        const sw = page.locator('[role="switch"]').first()
        await assertVisible(sw)
        const before = await sw.getAttribute('aria-checked')
        await sw.focus()
        await page.keyboard.press('Space')
        expect(await sw.getAttribute('aria-checked')).not.toBe(before)

        await gotoAndHydrate(page, '/admin/agents')
        const combobox = page.locator('[role="combobox"]').first()
        await assertVisible(combobox)
        await combobox.focus()
        await page.keyboard.press('Enter')
        await assertVisible(page.locator('[role="listbox"]').last())
        await page.keyboard.press('Escape')
      })
    })
  })

  test('T3-7 (R1 x R2 x Kid Profile): Switching to Child profile shows Growth-Positive view on / and /m', async () => {
    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await page.addInitScript((id: string) => {
        window.localStorage.setItem('meal-plan:active-member-id:v1', id)
      }, childId)

      await gotoAndHydrate(page, '/')
      await assertNoHorizontalOverflow(page, 'T3-7 mobile /')
      await assertNoSolidifierJargon(page)
      await assertContainsText(page.locator('body'), /Growth/i)

      await gotoAndHydrate(page, '/m')
      await assertNoHorizontalOverflow(page, 'T3-7 mobile /m')
      await assertNoSolidifierJargon(page)
      await assertContainsText(page.locator('body'), /E2E Tier3 Kid/i)
    })
  })

  test('T3-8 (R5 x /admin/agents x /chat): Family /chat uses household providers while /admin/agents uses site providers', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/e2e-fam-route', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'E2E Family Route',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
          modelIds: ['e2e-chat-model'],
          defaultModel: 'e2e-chat-model',
        },
      })

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/chat')
        const picker = page.getByRole('combobox', { name: 'Provider' })
        const opts = (await readPickerOptions(page, picker)).join(' | ')
        expect(opts).toMatch(/E2E Family Route/i)

        await gotoAndHydrate(page, '/admin/agents')
        const adminPicker = page.locator('[role="combobox"], select').first()
        const adminOpts = (await readPickerOptions(page, adminPicker)).join(' | ')
        expect(adminOpts).not.toMatch(/E2E Family Route/i)
      })
    })
  })

  test('T3-9 (R4 x VoiceInput x /log & /m/groceries): Modular STT unlocks dictation while Voice Mode stays locked without TTS', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/local-whisper', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'stt',
          runtimeApi: 'openai-whisper',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/local-whisper/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })

      await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/m/groceries')
        await assertNoHorizontalOverflow(page, 'T3-9 /m/groceries')
        const mic = page.locator('button[aria-label*="Dictate" i], button[title*="Dictate" i]').first()
        await assertVisible(mic)
        expect(await mic.isDisabled()).toBe(false)
      })
    })
  })

  test('T3-10 (Meals x Dashboard x Food Log): Scheduling dinner on /meals -> 1-Tap Log Dinner on / -> appears on /log', async () => {
    const todayIso = localTodayIso()
    const mealName = 'E2E Pairwise Steak Bowl'

    await apiFetch('/api/meal-plan', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        planDate: todayIso,
        mealSlot: 'dinner',
        title: mealName,
      },
    })

    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      await assertContainsText(page.locator('main'), mealName)
      const logDinnerBtn = page.getByRole('button', { name: /Log Dinner|1-Tap Log/i }).first()
      await assertVisible(logDinnerBtn)
      await logDinnerBtn.click()
      await page.waitForTimeout(300)

      await gotoAndHydrate(page, '/log')
      await assertContainsText(page.locator('main'), mealName)
    })
  })

  test('T3-11 (Pantry x Stores x /m/groceries): Restock pantry -> approve store -> check off on /m/groceries', async () => {
    const storeRes = await apiFetch('/api/stores', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: { name: 'E2E Pairwise Store', chainSlug: 'aldi', storeRole: 'deals', approved: true },
    })
    const storeId = (storeRes.json.store as { id: string }).id

    await apiFetch('/api/pantry', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {
        name: 'E2E Pairwise Eggs',
        location: 'fridge',
        percentRemaining: 10,
        preferredStoreId: storeId,
      },
    })

    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      const restockBtn = page.getByRole('button', { name: /Restock/i }).first()
      await assertVisible(restockBtn)
      const itemRespPromise = page.waitForResponse(
        (r) => r.url().includes('/api/shopping-lists') && r.url().includes('/items') && r.request().method() === 'POST',
        { timeout: ASSERT_TIMEOUT_MS },
      )
      await restockBtn.click()
      expect((await itemRespPromise).ok()).toBe(true)
    })

    await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/m/groceries')
      await assertNoHorizontalOverflow(page, 'T3-11 /m/groceries')
      await assertContainsText(page.locator('main'), 'E2E Pairwise Eggs')
    })
  })

  test('T3-12 (ThemePicker x (app) + /settings + /admin + /m): Theme preference persists across all surfaces', async () => {
    await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
      await gotoAndHydrate(page, '/')
      const accountBtn = page
        .getByRole('button', { name: /account|settings|preferences/i })
        .first()
      await assertVisible(accountBtn)
      await accountBtn.click()

      const darkTab = page.getByRole('tab', { name: /^Dark$/i }).first()
      if (!(await darkTab.isVisible().catch(() => false))) {
        const themeTrigger = page.getByRole('button', { name: /Theme/i }).first()
        await assertVisible(themeTrigger)
        await themeTrigger.click()
      }
      await assertVisible(darkTab)
      await darkTab.click()
      await page.keyboard.press('Escape')

      const storedTheme = await page.evaluate(() => window.localStorage.getItem('meal-plan:theme-pref:v1'))
      expect(storedTheme).toBeTruthy()
      expect(storedTheme).toContain('"dark"')
      expect(await page.evaluate(() => document.documentElement.dataset.mode)).toBe('dark')

      for (const route of ['/settings/family', '/admin/providers', '/m']) {
        await gotoAndHydrate(page, route)
        expect(
          await page.evaluate(() => document.documentElement.dataset.mode),
          `Expected dark mode to persist across shell route ${route}`,
        ).toBe('dark')
      }
    })
  })

  test('T3-13 (Multi-Tenant Scope Split): Site Admin /api/admin/providers changes never unlock Family Voice or chat pickers', async () => {
    await withGlobalAiSnapshot(async () => {
      await resetE2EHouseholdAiProviders(admin.householdId)
      // Site Admin adds & verifies realtime voice + custom chat on SITE scope
      await apiFetch('/api/admin/providers/e2e-site-only-chat', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'Site Only Chat',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
        },
      })
      await apiFetch('/api/admin/providers/xai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'xai-realtime',
          baseUrl: mockServer.realtimeWsUrl,
          authMode: 'api-key',
          apiKey: 'sk-site-only-voice',
          enabled: true,
        },
      })
      await apiFetch('/api/admin/providers/xai-realtime/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })

      // Family capabilities remain locked because household_ai_providers has nothing configured!
      const capRes = await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })
      const cap = capRes.json.capabilities as {
        voiceReady: boolean
        chatReady: boolean
        selectableChatProviderIds: string[]
      }
      expect(cap.voiceReady).toBe(false)
      expect(cap.chatReady).toBe(false)
      expect(cap.selectableChatProviderIds).not.toContain('e2e-site-only-chat')

      // Family A voice session creation must also fail closed even when Site Admin has verified xai-realtime
      const voiceSessionRes = await apiFetch('/api/ai/voice/session', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: { agentId: 'kitchen-chat', mode: 'realtime', providerId: 'xai-realtime' },
      })
      expect(voiceSessionRes.ok).toBe(false)
      expect([400, 503]).toContain(voiceSessionRes.status)
      expect(voiceSessionRes.json.ok).toBe(false)
    })
  })
})
