import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  ensureGlobalAiSnapshot,
  restoreGlobalAiSnapshot,
  withGlobalAiSnapshot,
} from '../support/ai-snapshot'
import {
  assertAccessibleDialog,
  assertClosedDialog,
  assertContainsText,
  assertNoAdminLinksInAppNav,
  assertNoHorizontalOverflow,
  assertVisible,
  readPickerOptions,
} from '../support/assertions'
import {
  apiFetch,
  cleanupE2EAccounts,
  createE2EAdmin,
  createE2EUser,
  sweepOrphanedE2ERows,
  type E2EAccount,
} from '../support/auth-seed'
import { closeSharedBrowser, gotoAndHydrate, withPage } from '../support/browser'
import { ASSERT_TIMEOUT_MS, DESKTOP_VIEWPORT, MOBILE_VIEWPORT, ensureServicesReady } from '../support/config'
import { closeTestDb } from '../support/db'
import { startMockProviderServer, type MockProviderServer } from '../support/mock-provider-server'

describe('Tier 4 — Multi-Tenant Family AI & Site Admin Lifecycle Scenarios', () => {
  let admin: E2EAccount
  let familyB: E2EAccount
  let mockServer: MockProviderServer

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    mockServer = startMockProviderServer()
    admin = await createE2EAdmin('Tier4 Family A Admin')
    familyB = await createE2EUser('Tier4 Family B Adult')
  })

  afterAll(async () => {
    try {
      await restoreGlobalAiSnapshot({ removeFile: true })
    } finally {
      try {
        await cleanupE2EAccounts([admin, familyB].filter(Boolean))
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

  test('T4-1: Full Family AI Setup (/settings/providers), Verification, Voice Unlock, Edit Re-Lock & Multi-Tenant Isolation', async () => {
    await withGlobalAiSnapshot(async () => {
      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        // 1-2. Verify / has no admin/settings links & Voice Mode is initially locked
        await gotoAndHydrate(page, '/')
        await assertNoAdminLinksInAppNav(page)
        const voiceBtn = page.getByRole('button', { name: /Voice Mode|Hands-Free Voice|^Voice$/i }).first()
        if (await voiceBtn.isVisible().catch(() => false)) {
          expect(await voiceBtn.isDisabled()).toBe(true)
        }

        // 3. Navigate via Account/Settings -> /settings/providers
        const accountBtn = page
          .getByRole('button', { name: /account|settings|preferences/i })
          .first()
        await assertVisible(accountBtn)
        await accountBtn.click()
        await page.locator('a[href="/settings/providers"]').first().click()
        await page.waitForURL('**/settings/providers', { timeout: ASSERT_TIMEOUT_MS })

        // 4-5. Select xai-realtime, point to mock server, enable, Save & Test -> verified=true
        const voiceTab = page.getByRole('tab', { name: /Voice/i }).or(
          page.getByRole('button', { name: /^Voice/i }),
        ).first()
        if (await voiceTab.isVisible().catch(() => false)) {
          await voiceTab.click()
        }
        const xaiRtBtn = page.getByRole('button', { name: /xAI Grok Voice|xAI Grok Realtime|xai-realtime/i }).first()
        await assertVisible(xaiRtBtn)
        await xaiRtBtn.click()

        const urlInput = page.getByLabel('Base URL')
        await assertVisible(urlInput)
        await urlInput.fill(mockServer.realtimeWsUrl)
        const keyInput = page.locator('input[type="password"]').first()
        if (await keyInput.isVisible().catch(() => false)) {
          await keyInput.fill('sk-e2e-lifecycle-rt')
        }

        const savePutPromise = page.waitForResponse(
          (r) => r.url().includes('/api/household/providers/xai-realtime') && r.request().method() === 'PUT',
          { timeout: ASSERT_TIMEOUT_MS },
        )
        await page.getByRole('button', { name: /^Save/i }).first().click()
        expect((await savePutPromise).status()).toBe(200)

        const enabledSwitch = page.locator('[role="switch"]').first()
        await assertVisible(enabledSwitch)
        if ((await enabledSwitch.getAttribute('aria-checked')) !== 'true') {
          const enablePutPromise = page.waitForResponse(
            (r) => r.url().includes('/api/household/providers/xai-realtime') && r.request().method() === 'PUT',
            { timeout: ASSERT_TIMEOUT_MS },
          )
          await enabledSwitch.click()
          expect((await enablePutPromise).status()).toBe(200)
        }

        const testPostPromise = page.waitForResponse(
          (r) => r.url().includes('/api/household/providers/xai-realtime/test') && r.request().method() === 'POST',
          { timeout: ASSERT_TIMEOUT_MS },
        )
        await page.getByRole('button', { name: /Test/i }).first().click()
        expect((await testPostPromise).status()).toBe(200)
        await assertContainsText(page.locator('main'), /Verified|Connected/i)

        // 6. Reload & verify persistence
        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {})
        if (await voiceTab.isVisible().catch(() => false)) {
          await voiceTab.click()
        }
        await page.getByRole('button', { name: /xAI Grok Voice|xAI Grok Realtime|xai-realtime/i }).first().click()
        await assertContainsText(page.locator('main'), /Verified/i)

        // 7. Return via Back to Family App -> Voice Mode unlocked, open & dismiss
        await page
          .locator('a[href="/"]')
          .filter({ hasText: /Back to Family App|Family App|Back to App/i })
          .first()
          .click()
        await page.waitForURL(`${new URL(page.url()).origin}/`, { timeout: ASSERT_TIMEOUT_MS })

        const unlockedVoiceBtn = page.getByRole('button', { name: /Voice Mode|Hands-Free Voice|^Voice$/i }).first()
        await assertVisible(unlockedVoiceBtn)
        expect(await unlockedVoiceBtn.isDisabled()).toBe(false)
        await unlockedVoiceBtn.click()
        await assertAccessibleDialog(page, { checkTopRightClose: true })
        await page.keyboard.press('Escape')
        await assertClosedDialog(page)
      })

      // Family B remains completely isolated & locked while Family A is verified
      const famBCap = await apiFetch('/api/ai/capabilities', { cookieHeader: familyB.cookieHeader })
      expect((famBCap.json.capabilities as { voiceReady: boolean }).voiceReady).toBe(false)

      // 8. Edit baseUrl on Family A's xai-realtime -> verified resets & Voice Mode re-locks
      const editRes = await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: { baseUrl: `${mockServer.realtimeWsUrl}?edited=1` },
      })
      expect((editRes.json.provider as { verified: boolean }).verified).toBe(false)
      const capRes = await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })
      expect((capRes.json.capabilities as { voiceReady: boolean }).voiceReady).toBe(false)
    })
  })

  test('T4-2: Family Modular Voice Pipeline Assembly (Custom LAN STT + TTS + Chat) & Picker Hygiene', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/radiance-local', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'Radiance Local LAN',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
          modelIds: ['e2e-chat-model'],
          defaultModel: 'e2e-chat-model',
        },
      })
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
      await apiFetch('/api/household/providers/local-tts', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'openai-tts',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/local-tts/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })

      const cap = (await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })).json as {
        capabilities: {
          modularVoiceReady: boolean
          voiceReady: boolean
          sttReady: boolean
          chatReady: boolean
        }
      }
      expect(cap.capabilities.modularVoiceReady).toBe(true)
      expect(cap.capabilities.voiceReady).toBe(true)
      expect(cap.capabilities.sttReady).toBe(true)
      expect(cap.capabilities.chatReady).toBe(true)

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/chat')
        const chatPicker = page.getByRole('combobox', { name: 'Provider' })
        const chatOpts = (await readPickerOptions(page, chatPicker)).join(' | ')
        expect(chatOpts).toMatch(/Radiance Local LAN/i)
        expect(chatOpts).not.toMatch(/DeepSeek|Anthropic/i)
      })

      await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/m/voice')
        await assertNoHorizontalOverflow(page, 'T4-2 mobile /m/voice')
        const orbBtn = page.getByRole('button', { name: /tap|speak|start|listen/i }).first()
        await assertVisible(orbBtn)
        expect(await orbBtn.isDisabled()).toBe(false)
      })
    })
  })

  test('T4-8: Graceful Mic/Voice Runtime Failure Recovery Across Desktop & Mobile', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'xai-realtime',
          baseUrl: mockServer.realtimeWsUrl,
          authMode: 'api-key',
          apiKey: 'sk-e2e-t4-8',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/xai-realtime/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })
      await apiFetch('/api/household/providers/e2e-t4-8-chat', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'E2E T4-8 Chat Fallback',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
          modelIds: ['e2e-chat-model'],
        },
      })

      await withPage(
        {
          viewport: DESKTOP_VIEWPORT,
          cookieValue: admin.cookieValue,
          denyMic: true,
          allowErrorStatuses: [400, 503],
        },
        async ({ page }) => {
          await gotoAndHydrate(page, '/')
          const voiceBtn = page.getByRole('button', { name: /Voice Mode|Hands-Free Voice|^Voice$/i }).first()
          await assertVisible(voiceBtn)
          await voiceBtn.click()
          const dialog = await assertAccessibleDialog(page)

          const startBtn = dialog.getByRole('button', { name: /Start|Listen|Connect|Mic/i }).first()
          await assertVisible(startBtn)
          await startBtn.click()
          await assertContainsText(dialog, /microphone|mic|permission|denied|unavailable/i)

          const fallbackInput = dialog.locator('input[type="text"], textarea').first()
          await assertVisible(fallbackInput)
          await fallbackInput.fill('Log oatmeal')
          expect(await fallbackInput.inputValue()).toBe('Log oatmeal')
          await dialog.locator('button[aria-label*="close" i]').first().click()
          await assertClosedDialog(page)
        },
      )

      const orbSelector = /tap to speak|tap to talk|start voice|orb|listen|speak|start/i
      await withPage(
        {
          viewport: MOBILE_VIEWPORT,
          cookieValue: admin.cookieValue,
          denyMic: true,
          allowErrorStatuses: [400, 503],
        },
        async ({ page }) => {
          await gotoAndHydrate(page, '/m/voice')
          await assertNoHorizontalOverflow(page, 'T4-8 /m/voice')

          const orbBtn = page.getByRole('button', { name: orbSelector }).first()
          await assertVisible(orbBtn)
          await orbBtn.click()
          await assertContainsText(page.locator('main'), /microphone|mic|permission|denied|unavailable/i)

          const fallbackInput = page.locator('main input[type="text"], main input[placeholder*="command" i]').first()
          if (!(await fallbackInput.isVisible().catch(() => false))) {
            const typeBtn = page.locator('main').getByRole('button', { name: /^Type$/i }).first()
            await assertVisible(typeBtn)
            await typeBtn.click()
          }
          await assertVisible(fallbackInput)
          await fallbackInput.fill('Log oatmeal')
          expect(await fallbackInput.inputValue()).toBe('Log oatmeal')

          const todayNav = page.locator('nav[aria-label="Mobile navigation"] a[href="/m"]').first()
          await assertVisible(todayNav)
          await todayNav.click()
          await page.waitForURL('**/m', { timeout: ASSERT_TIMEOUT_MS })
        },
      )
    })
  })
})
