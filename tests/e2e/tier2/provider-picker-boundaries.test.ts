import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  ensureGlobalAiSnapshot,
  restoreGlobalAiSnapshot,
  withGlobalAiSnapshot,
} from '../support/ai-snapshot'
import { assertContainsText, assertNoHorizontalOverflow, assertVisible, readPickerOptions } from '../support/assertions'
import {
  apiFetch,
  cleanupE2EAccounts,
  createE2EAdmin,
  createE2EUser,
  sweepOrphanedE2ERows,
  type E2EAccount,
} from '../support/auth-seed'
import { closeSharedBrowser, gotoAndHydrate, withPage } from '../support/browser'
import { DESKTOP_VIEWPORT, MOBILE_VIEWPORT, ensureServicesReady } from '../support/config'
import { closeTestDb } from '../support/db'
import { startMockProviderServer, type MockProviderServer } from '../support/mock-provider-server'

describe('Tier 2 — Area E: Multi-Tenant Providers & Picker Filtering Boundaries', () => {
  let familyA: E2EAccount
  let familyB: E2EAccount
  let mockServer: MockProviderServer

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    mockServer = startMockProviderServer()
    familyA = await createE2EAdmin('Tier2 Area E Family A Admin')
    familyB = await createE2EUser('Tier2 Area E Family B Adult')
  })

  afterAll(async () => {
    try {
      await restoreGlobalAiSnapshot({ removeFile: true })
    } finally {
      try {
        await cleanupE2EAccounts([familyA, familyB].filter(Boolean))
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

  test('T2-E1: Custom authMode=api-key without secret reports configured=false and is excluded from pickers; authMode=none is included', async () => {
    await withGlobalAiSnapshot(async () => {
      const noKeyRes = await apiFetch('/api/household/providers/e2e-custom-nokey', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'E2E Custom NoKey',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'api-key',
          enabled: true,
        },
      })
      expect(noKeyRes.status).toBe(200)
      expect((noKeyRes.json.provider as { configured: boolean }).configured).toBe(false)

      const authNoneRes = await apiFetch('/api/household/providers/e2e-custom-none', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'E2E Custom Keyless',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
          modelIds: ['e2e-chat-model'],
        },
      })
      expect(authNoneRes.status).toBe(200)
      expect((authNoneRes.json.provider as { configured: boolean }).configured).toBe(true)

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: familyA.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/chat')
        const picker = page.getByRole('combobox', { name: 'Provider' })
        const options = (await readPickerOptions(page, picker)).join(' | ')
        expect(options).toMatch(/E2E Custom Keyless/i)
        expect(options).not.toMatch(/E2E Custom NoKey/i)
      })
    })
  })

  test('T2-E2: Zero enabled+configured family chat providers shows empty/setup state pointing to /settings/providers without hardcoded fallbacks', async () => {
    await withGlobalAiSnapshot(async () => {
      // Even though Site Admin has xai/deepseek in ai_providers, Family B has ZERO configured household providers
      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: familyB.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/chat')
        const picker = page.getByRole('combobox', { name: 'Provider' })
        if (await picker.isVisible().catch(() => false)) {
          const isDisabled = await picker.isDisabled()
          if (!isDisabled) {
            const opts = await readPickerOptions(page, picker)
            expect(opts.join(' | ')).not.toMatch(/xAI|OpenAI|Anthropic|DeepSeek/i)
          }
        }
        await assertContainsText(page.locator('main'), /No.*provider|Configure|settings\/providers/i)
      })
    })
  })

  test('T2-E3: Toggling enabled=false preserves encrypted secret & mask so re-enabling restores configured=true', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/openai', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          apiKey: 'sk-e2e-keep-secret-9999',
          enabled: true,
        },
      })

      const disableRes = await apiFetch('/api/household/providers/openai', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: { enabled: false },
      })
      expect(disableRes.status).toBe(200)
      const disabledProv = disableRes.json.provider as {
        enabled: boolean
        hasSecret: boolean
        secretMask: string | null
        configured: boolean
      }
      expect(disabledProv.enabled).toBe(false)
      expect(disabledProv.hasSecret).toBe(true)
      expect(disabledProv.secretMask).toBeTruthy()
      expect(disabledProv.configured).toBe(true)

      const enableRes = await apiFetch('/api/household/providers/openai', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: { enabled: true },
      })
      expect((enableRes.json.provider as { enabled: boolean; configured: boolean }).enabled).toBe(true)
      expect((enableRes.json.provider as { enabled: boolean; configured: boolean }).configured).toBe(true)
    })
  })

  test('T2-E4: Provider ID validation (400), unknown DELETE (404), and built-in DELETE reset across household & admin scopes', async () => {
    await withGlobalAiSnapshot(async () => {
      // Household scope
      const badIdRes = await apiFetch('/api/household/providers/Bad%20ID!', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: { lane: 'chat', baseUrl: mockServer.v1BaseUrl, authMode: 'none' },
      })
      expect(badIdRes.status).toBe(400)

      const missingDel = await apiFetch('/api/household/providers/nonexistent-e2e-custom-xyz', {
        cookieHeader: familyA.cookieHeader,
        method: 'DELETE',
      })
      expect(missingDel.status).toBe(404)

      await apiFetch('/api/household/providers/openai', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: { lane: 'chat', apiKey: 'sk-temp-reset' },
      })
      const resetRes = await apiFetch('/api/household/providers/openai', {
        cookieHeader: familyA.cookieHeader,
        method: 'DELETE',
      })
      expect(resetRes.status).toBe(200)
      expect(resetRes.json.resetToBuiltin).toBe(true)

      // Site Admin scope
      const badAdminId = await apiFetch('/api/admin/providers/Bad%20ID!', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: { lane: 'chat', baseUrl: mockServer.v1BaseUrl, authMode: 'none' },
      })
      expect(badAdminId.status).toBe(400)

      const missingAdminDel = await apiFetch('/api/admin/providers/nonexistent-e2e-site-xyz', {
        cookieHeader: familyA.cookieHeader,
        method: 'DELETE',
      })
      expect(missingAdminDel.status).toBe(404)

      await apiFetch('/api/admin/providers/openai', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: { lane: 'chat', apiKey: 'sk-temp-site-reset' },
      })
      const adminResetRes = await apiFetch('/api/admin/providers/openai', {
        cookieHeader: familyA.cookieHeader,
        method: 'DELETE',
      })
      expect(adminResetRes.status).toBe(200)
      expect(adminResetRes.json.resetToBuiltin).toBe(true)
    })
  })

  test('T2-E5: /settings/providers at 390x844 with long custom URL & models keeps zero overflow and single panel', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/e2e-long-url', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'E2E VeryLongHomelabEndpointLabelForMobileOverflowTest',
          runtimeApi: 'openai-completions',
          baseUrl: 'https://very-long-homelab-inference-gateway.internal.home.lab:8443/api/v1/openai-compatible-endpoint',
          authMode: 'none',
          enabled: true,
          modelIds: ['qwen2.5-vl-72b-instruct-awq-super-long-quantized-tag-v2'],
        },
      })

      await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: familyA.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/settings/providers')
        const mobileSelect = page.locator('#mobile-provider-select:visible')
        await assertVisible(mobileSelect)
        await mobileSelect.click()
        const option = page.getByRole('option', { name: /VeryLongHomelab/i }).first()
        await assertVisible(option)
        await option.click()
        await assertNoHorizontalOverflow(page, 'T2-E5 mobile /settings/providers long URL')
        expect(await page.getByRole('button', { name: /^Save/i }).count()).toBe(1)
      })
    })
  })

  test('T2-E6: Strict Multi-Tenant Isolation: Family A vs Family B vs Site Admin zero cross-bleed', async () => {
    await withGlobalAiSnapshot(async () => {
      // Family A configures secret custom provider & verifies realtime voice
      await apiFetch('/api/household/providers/e2e-family-a-secret', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'Family A Secret Chat',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'api-key',
          apiKey: 'sk-family-a-only-secret-1111',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'xai-realtime',
          baseUrl: mockServer.realtimeWsUrl,
          authMode: 'api-key',
          apiKey: 'sk-family-a-voice-2222',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/xai-realtime/test', {
        cookieHeader: familyA.cookieHeader,
        method: 'POST',
        body: {},
      })

      // Site Admin also configures a site-global custom chat & verified site realtime provider
      await apiFetch('/api/admin/providers/e2e-site-global-chat', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'Site Global Engine Chat',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
        },
      })
      await apiFetch('/api/admin/providers/xai-realtime', {
        cookieHeader: familyA.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'xai-realtime',
          baseUrl: mockServer.realtimeWsUrl,
          authMode: 'api-key',
          apiKey: 'sk-site-admin-voice-3333',
          enabled: true,
        },
      })
      await apiFetch('/api/admin/providers/xai-realtime/test', {
        cookieHeader: familyA.cookieHeader,
        method: 'POST',
        body: {},
      })

      // Family A sees its own providers & voiceReady: true, NOT Site Global Engine Chat
      const famACap = await apiFetch('/api/ai/capabilities', { cookieHeader: familyA.cookieHeader })
      expect((famACap.json.capabilities as { voiceReady: boolean }).voiceReady).toBe(true)
      expect((famACap.json.capabilities as { selectableChatProviderIds: string[] }).selectableChatProviderIds).toContain('e2e-family-a-secret')
      expect((famACap.json.capabilities as { selectableChatProviderIds: string[] }).selectableChatProviderIds).not.toContain('e2e-site-global-chat')

      // Family B sees ZERO Family A providers, ZERO Site Global providers, and voiceReady: false!
      const famBProvs = await apiFetch('/api/household/providers', { cookieHeader: familyB.cookieHeader })
      const famBList = (famBProvs.json.providers as Array<{ id: string; hasSecret: boolean }>) ?? []
      expect(famBList.some((p) => p.id === 'e2e-family-a-secret')).toBe(false)
      expect(famBList.some((p) => p.id === 'e2e-site-global-chat')).toBe(false)
      const famBXaiRt = famBList.find((p) => p.id === 'xai-realtime')
      expect(famBXaiRt?.hasSecret ?? false).toBe(false)

      const famBCap = await apiFetch('/api/ai/capabilities', { cookieHeader: familyB.cookieHeader })
      expect((famBCap.json.capabilities as { voiceReady: boolean }).voiceReady).toBe(false)
      expect((famBCap.json.capabilities as { chatReady: boolean }).chatReady).toBe(false)

      // Site Admin /api/admin/providers does NOT include Family A's private endpoint
      const siteProvs = await apiFetch('/api/admin/providers', { cookieHeader: familyA.cookieHeader })
      const siteList = (siteProvs.json.providers as Array<{ id: string }>) ?? []
      expect(siteList.some((p) => p.id === 'e2e-family-a-secret')).toBe(false)

      // Spoofing householdId in Family B's PUT body must NEVER mutate Family A
      await apiFetch('/api/household/providers/e2e-family-a-secret', {
        cookieHeader: familyB.cookieHeader,
        method: 'PUT',
        body: {
          householdId: familyA.householdId,
          lane: 'chat',
          label: 'Spoofed Overwrite',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: false,
        },
      })
      const famACheck = await apiFetch('/api/household/providers/e2e-family-a-secret', {
        cookieHeader: familyA.cookieHeader,
      })
      expect((famACheck.json.provider as { label: string; enabled: boolean }).label).toBe('Family A Secret Chat')
      expect((famACheck.json.provider as { enabled: boolean }).enabled).toBe(true)
    })
  })
})
