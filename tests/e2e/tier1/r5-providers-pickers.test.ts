import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  ensureGlobalAiSnapshot,
  restoreGlobalAiSnapshot,
  withGlobalAiSnapshot,
} from '../support/ai-snapshot'
import {
  assertContainsText,
  assertNoHorizontalOverflow,
  assertVisible,
  readPickerOptions,
} from '../support/assertions'
import {
  apiFetch,
  cleanupE2EAccounts,
  createE2EAdmin,
  sweepOrphanedE2ERows,
  type E2EAccount,
} from '../support/auth-seed'
import { closeSharedBrowser, gotoAndHydrate, withPage } from '../support/browser'
import { ASSERT_TIMEOUT_MS, DESKTOP_VIEWPORT, MOBILE_VIEWPORT, ensureServicesReady } from '../support/config'
import { closeTestDb } from '../support/db'
import { startMockProviderServer, type MockProviderServer } from '../support/mock-provider-server'

describe('Tier 1 — Area E: R5 Master-Detail (/settings/providers & /admin/providers) & Strict Picker Filtering', () => {
  let admin: E2EAccount
  let mockServer: MockProviderServer

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    mockServer = startMockProviderServer()
    admin = await createE2EAdmin('Tier1 Area E Admin')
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

  test('T1-E1: Master-detail layout renders compact selector + single config panel on /settings/providers and /admin/providers with zero overflow', async () => {
    for (const route of ['/settings/providers', '/admin/providers']) {
      for (const viewport of [DESKTOP_VIEWPORT, MOBILE_VIEWPORT]) {
        await withPage({ viewport, cookieValue: admin.cookieValue }, async ({ page }) => {
          await gotoAndHydrate(page, route)
          if (viewport.width === MOBILE_VIEWPORT.width) {
            await assertNoHorizontalOverflow(page, `T1-E1 mobile ${route}`)
          }
          const saveButtons = await page.getByRole('button', { name: /^Save/i }).count()
          expect(saveButtons, `Expected single Save button in master-detail on ${route}`).toBe(1)

          if (route === '/admin/providers') {
            await assertContainsText(page.locator('main'), /Web Research|Kagi|SearXNG|Playwright/i)
          } else {
            const settingsText = await page.locator('main').innerText()
            expect(settingsText).not.toMatch(/\bKagi\b|\bSearXNG\b/i)
          }
        })
      }
    }
  })

  test('T1-E2: Selecting different family providers & custom endpoints on /settings/providers updates single detail panel', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/e2e-custom-chat', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'E2E Custom Chat Endpoint',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
          modelIds: ['e2e-chat-model'],
          defaultModel: 'e2e-chat-model',
        },
      })

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/settings/providers')

        const openaiSelectBtn = page.getByRole('button', { name: /^OpenAI\b/i }).first()
        await assertVisible(openaiSelectBtn)
        await openaiSelectBtn.click()
        const baseUrlInput = page.getByLabel('Base URL')
        await assertVisible(baseUrlInput)
        expect(await baseUrlInput.inputValue()).toMatch(/api\.openai\.com/i)
        expect(await page.getByRole('button', { name: /^Save/i }).count()).toBe(1)

        const customBtn = page.getByRole('button', { name: /E2E Custom Chat Endpoint/i }).first()
        await assertVisible(customBtn)
        await customBtn.click()
        await assertContainsText(page.locator('main'), 'E2E Custom Chat Endpoint')
        expect(await baseUrlInput.inputValue()).toBe(mockServer.v1BaseUrl)
        expect(await page.getByRole('button', { name: /^Save/i }).count()).toBe(1)
      })
    })
  })

  test('T1-E3: Family provider enabled toggle & verified badge persist across reload without wiping secret mask', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/openai', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'api-key',
          apiKey: 'sk-e2e-secret-123456',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/openai/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/settings/providers')

        const openaiBtn = page.getByRole('button', { name: /^OpenAI\b/i }).first()
        await assertVisible(openaiBtn)
        await openaiBtn.click()

        await assertContainsText(page.locator('main'), /Verified/i)

        const enabledSwitch = page.locator('[role="switch"]').first()
        await assertVisible(enabledSwitch)
        expect(await enabledSwitch.getAttribute('aria-checked')).toBe('true')
        await enabledSwitch.click()
        await page.waitForTimeout(300)

        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {})

        await page.getByRole('button', { name: /^OpenAI\b/i }).first().click()
        expect(await page.locator('[role="switch"]').first().getAttribute('aria-checked')).toBe('false')
      })

      const check = await apiFetch('/api/household/providers/openai', { cookieHeader: admin.cookieHeader })
      const p = check.json.provider as { enabled?: boolean; hasSecret?: boolean; verified?: boolean }
      expect(p.enabled).toBe(false)
      expect(p.hasSecret).toBe(true)
      expect(p.verified).toBe(true)
    })
  })

  test('T1-E4: /chat provider picker strictly uses enabled+configured family providers and excludes disabled, unconfigured & site-global providers', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/e2e-enabled-chat', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'E2E Family Enabled Chat',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
          modelIds: ['e2e-chat-model'],
        },
      })
      await apiFetch('/api/household/providers/openai', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          apiKey: 'sk-e2e-disabled-openai',
          enabled: false,
        },
      })

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/chat')
        const picker = page.getByRole('combobox', { name: 'Provider' })
        const options = await readPickerOptions(page, picker)
        const joined = options.join(' | ')

        expect(joined).toMatch(/E2E Family Enabled Chat/i)
        expect(joined).not.toMatch(/\bOpenAI\b/i)
        expect(joined).not.toMatch(/\bAnthropic\b/i)
        // Site Admin global deepseek/xai must not bleed into family picker when not configured for family
        expect(joined).not.toMatch(/\bDeepSeek\b/i)
      })
    })
  })

  test('T1-E5: /admin/agents provider & Decision Judge pickers exclude disabled & unconfigured site providers', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/admin/providers/e2e-agent-chat', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'E2E Site Agent Chat',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
          modelIds: ['e2e-chat-model'],
        },
      })
      await apiFetch('/api/admin/providers/openai', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          apiKey: 'sk-disabled',
          enabled: false,
        },
      })

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/admin/agents')
        const firstPicker = page.locator('[role="combobox"], select').first()
        const options = await readPickerOptions(page, firstPicker)
        const joined = options.join(' | ')

        expect(joined).toMatch(/E2E Site Agent Chat/i)
        expect(joined).not.toMatch(/\bOpenAI\b/i)
        expect(joined).not.toMatch(/\bAnthropic\b/i)
      })
    })
  })

  test('T1-E6: VoiceModeModal & /m/voice pickers only show family enabled, configured & verified voice providers', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'xai-realtime',
          baseUrl: mockServer.realtimeWsUrl,
          authMode: 'api-key',
          apiKey: 'sk-e2e-verified-rt',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/xai-realtime/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })

      await apiFetch('/api/household/providers/openai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'openai-realtime',
          baseUrl: mockServer.realtimeWsUrl,
          authMode: 'api-key',
          apiKey: 'sk-e2e-unverified-rt',
          enabled: true,
        },
      })

      await apiFetch('/api/household/providers/elevenlabs-tts', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'elevenlabs-tts',
          baseUrl: mockServer.elevenlabsBaseUrl,
          authMode: 'api-key',
          apiKey: 'sk-e2e-disabled-tts',
          enabled: false,
        },
      })

      await apiFetch('/api/household/providers/e2e-fake-disabled-voice', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          label: 'FakeDisabledVoice',
          runtimeApi: 'xai-realtime',
          baseUrl: mockServer.realtimeWsUrl,
          authMode: 'none',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/e2e-fake-disabled-voice/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })
      await apiFetch('/api/household/providers/e2e-fake-disabled-voice', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          enabled: false,
        },
      })

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/')
        const voiceBtn = page.getByRole('button', { name: /Voice Mode|Hands-Free Voice|^Voice$/i }).first()
        await assertVisible(voiceBtn)
        await voiceBtn.click()

        const dialog = page.locator('[role="dialog"]').last()
        await assertVisible(dialog)
        await page
          .waitForFunction(
            () => !document.body.innerText.includes('Checking family voice capabilities...'),
            undefined,
            { timeout: ASSERT_TIMEOUT_MS },
          )
          .catch(() => {})

        const picker = dialog.getByRole('combobox', { name: 'Voice Provider' }).first()
        await assertVisible(picker)
        const options = await readPickerOptions(page, picker)
        const joined = options.join(' | ')
        expect(joined).toMatch(/xAI|Grok/i)
        expect(joined).not.toMatch(/OpenAI Realtime/i)
        expect(joined).not.toMatch(/ElevenLabs/i)
        expect(joined).not.toMatch(/FakeDisabledVoice/i)
        await page
          .locator('[role="listbox"]')
          .waitFor({ state: 'hidden', timeout: ASSERT_TIMEOUT_MS })
          .catch(() => {})
        expect(await page.locator('[role="listbox"]:visible').count()).toBe(0)
      })

      await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/m/voice')
        await page
          .waitForFunction(
            () => !document.body.innerText.includes('Checking family voice capabilities...'),
            undefined,
            { timeout: ASSERT_TIMEOUT_MS },
          )
          .catch(() => {})
        await assertNoHorizontalOverflow(page, 'T1-E6 mobile /m/voice')
        const settingsPill = page
          .locator('main button:not([role="tab"])')
          .filter({ hasText: /xAI|Grok|OpenAI|Voice/i })
          .first()
        await assertVisible(settingsPill)
        await settingsPill.click()

        const picker = page.getByRole('combobox', { name: 'Voice Provider' }).first()
        await assertVisible(picker)
        const options = await readPickerOptions(page, picker)
        const joined = options.join(' | ')
        expect(joined).toMatch(/xAI|Grok/i)
        expect(joined).not.toMatch(/OpenAI Realtime/i)
        expect(joined).not.toMatch(/ElevenLabs/i)
        expect(joined).not.toMatch(/FakeDisabledVoice/i)
        await page
          .locator('[role="listbox"]')
          .waitFor({ state: 'hidden', timeout: ASSERT_TIMEOUT_MS })
          .catch(() => {})
        expect(await page.locator('[role="listbox"]:visible').count()).toBe(0)
      })
    })
  })
})
