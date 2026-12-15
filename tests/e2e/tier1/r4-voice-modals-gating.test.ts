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
import { ASSERT_TIMEOUT_MS, DESKTOP_VIEWPORT, MOBILE_VIEWPORT, ensureServicesReady } from '../support/config'
import { closeTestDb } from '../support/db'
import { startMockProviderServer, type MockProviderServer } from '../support/mock-provider-server'
import type { Page } from '../support/pw'

interface CapabilitiesPayload {
  ok: boolean
  capabilities?: {
    chatReady: boolean
    sttReady: boolean
    ttsReady: boolean
    realtimeVoiceReady: boolean
    modularVoiceReady: boolean
    voiceReady: boolean
    selectableChatProviderIds: string[]
    selectableDecisionProviderIds: string[]
    selectableSttProviderIds: string[]
    selectableVoiceProviderIds: string[]
  }
}

describe('Tier 1 — Area D: R4 Voice Mode, Modals & Family Backend Capability Gating', () => {
  let admin: E2EAccount
  let mockServer: MockProviderServer

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    mockServer = startMockProviderServer()
    admin = await createE2EAdmin('Tier1 Area D Admin')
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

  async function setupVerifiedFamilyRealtimeVoice(): Promise<void> {
    const putRes = await apiFetch('/api/household/providers/xai-realtime', {
      cookieHeader: admin.cookieHeader,
      method: 'PUT',
      body: {
        lane: 'voice',
        runtimeApi: 'xai-realtime',
        baseUrl: mockServer.realtimeWsUrl,
        authMode: 'api-key',
        apiKey: 'e2e-mock-realtime-key',
        enabled: true,
      },
    })
    expect(putRes.status).toBe(200)

    const testRes = await apiFetch('/api/household/providers/xai-realtime/test', {
      cookieHeader: admin.cookieHeader,
      method: 'POST',
      body: {},
    })
    expect(testRes.status).toBe(200)
    expect(testRes.json.reachable ?? (testRes.json.provider as { verified?: boolean } | undefined)?.verified).toBe(true)
  }

  test('T1-D1: Voice Mode & VoiceInput mics gated OFF when family has no verified voice/STT providers', async () => {
    await withGlobalAiSnapshot(async () => {
      const capRes = await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })
      expect(capRes.status).toBe(200)
      const cap = capRes.json as unknown as CapabilitiesPayload
      expect(cap.ok).toBe(true)
      expect(cap.capabilities?.voiceReady).toBe(false)
      expect(cap.capabilities?.sttReady).toBe(false)

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        for (const route of ['/', '/log', '/chat']) {
          await gotoAndHydrate(page, route)
          const voiceBtn = page.getByRole('button', { name: /Voice Mode|Hands-Free Voice|^Voice$/i }).first()
          if (await voiceBtn.isVisible().catch(() => false)) {
            const disabled = await voiceBtn.isDisabled()
            const ariaDisabled = await voiceBtn.getAttribute('aria-disabled')
            expect(disabled || ariaDisabled === 'true', `Voice Mode button on ${route} must be disabled`).toBe(true)
          }

          const mics = page.locator(
            'button[aria-label*="Speech-to-Text" i], button[aria-label*="STT" i], button[title*="Speech-to-Text" i], button[title*="STT" i]',
          )
          const count = await mics.count()
          expect(count, `Expected VoiceInput mic on ${route}`).toBeGreaterThan(0)
          for (let i = 0; i < count; i++) {
            expect(await mics.nth(i).isDisabled()).toBe(true)
          }
        }
      })

      await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        for (const route of ['/m', '/m/groceries']) {
          await gotoAndHydrate(page, route)
          await assertNoHorizontalOverflow(page, `T1-D1 ${route}`)
          const mics = page.locator(
            'button[aria-label*="Speech-to-Text" i], button[aria-label*="STT" i], button[title*="Speech-to-Text" i], button[title*="STT" i]',
          )
          const count = await mics.count()
          expect(count, `Expected VoiceInput mic on ${route}`).toBeGreaterThan(0)
          for (let i = 0; i < count; i++) {
            expect(await mics.nth(i).isDisabled()).toBe(true)
          }
        }
      })
    })
  })

  test('T1-D2: Family Test on /settings/providers persists verified=true across reload & unlocks realtimeVoiceReady', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'xai-realtime',
          baseUrl: mockServer.realtimeWsUrl,
          authMode: 'api-key',
          apiKey: 'e2e-realtime-key',
          enabled: true,
        },
      })

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/settings/providers')

        const voiceTab = page.getByRole('tab', { name: /Voice/i }).or(
          page.getByRole('button', { name: /^Voice/i }),
        ).first()
        if (await voiceTab.isVisible().catch(() => false)) {
          await voiceTab.click()
        }
        const xaiRealtimeBtn = page.getByRole('button', { name: /xAI Grok Realtime|xai-realtime/i }).first()
        await assertVisible(xaiRealtimeBtn)
        await xaiRealtimeBtn.click()

        const testBtn = page.getByRole('button', { name: /Test/i }).first()
        await assertVisible(testBtn)
        const testResp = page.waitForResponse(
          (r) => r.url().includes('/api/household/providers/xai-realtime/test') && r.request().method() === 'POST',
          { timeout: ASSERT_TIMEOUT_MS },
        )
        await testBtn.click()
        const resp = await testResp
        expect(resp.status()).toBe(200)

        await page.reload({ waitUntil: 'domcontentloaded' })
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {})
      })

      const provRes = await apiFetch('/api/household/providers/xai-realtime', { cookieHeader: admin.cookieHeader })
      const provider = provRes.json.provider as { verified?: boolean; lastTestedAt?: string | null }
      expect(provider.verified).toBe(true)
      expect(provider.lastTestedAt).toBeTruthy()

      const capRes = await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })
      const cap = capRes.json as unknown as CapabilitiesPayload
      expect(cap.capabilities?.realtimeVoiceReady).toBe(true)
      expect(cap.capabilities?.voiceReady).toBe(true)
      expect(cap.capabilities?.selectableVoiceProviderIds).toContain('xai-realtime')
    })
  })

  test('T1-D3: Family modular voice pipeline (STT + TTS + Chat verified) unlocks Voice Mode & STT mics', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/e2e-fam-chat', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'E2E Family Chat',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
          modelIds: ['e2e-chat-model'],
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

      const capRes = await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })
      expect(capRes.status).toBe(200)
      const cap = capRes.json as unknown as CapabilitiesPayload
      expect(cap.capabilities?.sttReady).toBe(true)
      expect(cap.capabilities?.ttsReady).toBe(true)
      expect(cap.capabilities?.chatReady).toBe(true)
      expect(cap.capabilities?.modularVoiceReady).toBe(true)
      expect(cap.capabilities?.voiceReady).toBe(true)

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/')
        const voiceBtn = page.getByRole('button', { name: /Voice Mode|Hands-Free Voice|^Voice$/i }).first()
        await assertVisible(voiceBtn)
        expect(await voiceBtn.isDisabled()).toBe(false)

        const mic = page.locator('button[aria-label*="Dictate" i], button[title*="Dictate" i]').first()
        await assertVisible(mic)
        expect(await mic.isDisabled()).toBe(false)
      })
    })
  })

  async function openVoiceModeFromApp(page: Page): Promise<void> {
    const directVoiceBtn = page
      .locator('button:visible')
      .filter({ hasText: /Voice Mode|Hands-Free Voice|^Voice$/i })
      .first()
    if (await directVoiceBtn.isVisible().catch(() => false)) {
      await directVoiceBtn.click()
      return
    }
    const menuBtn = page.getByRole('button', { name: /open menu|menu|navigation/i }).first()
    await assertVisible(menuBtn)
    await menuBtn.click()
    const drawer = page.locator('[role="dialog"]').last()
    await assertVisible(drawer)
    const drawerVoiceBtn = drawer
      .locator('button:visible')
      .filter({ hasText: /Voice Mode|Hands-Free Voice|^Voice$/i })
      .first()
    await assertVisible(drawerVoiceBtn)
    await drawerVoiceBtn.click()
  }

  test('T1-D4: VoiceModeModal structured Dialog with top-right X, Escape close & responsive layout', async () => {
    await withGlobalAiSnapshot(async () => {
      await setupVerifiedFamilyRealtimeVoice()

      for (const viewport of [DESKTOP_VIEWPORT, MOBILE_VIEWPORT]) {
        await withPage({ viewport, cookieValue: admin.cookieValue }, async ({ page }) => {
          await gotoAndHydrate(page, '/')
          await openVoiceModeFromApp(page)

          const dialog = await assertAccessibleDialog(page, { titlePattern: /Voice/i, checkTopRightClose: true })
          if (viewport.width === MOBILE_VIEWPORT.width) {
            await assertNoHorizontalOverflow(page, 'T1-D4 mobile VoiceModeModal open')
          }

          await dialog.locator('button[aria-label*="close" i]').first().click()
          await assertClosedDialog(page)

          await openVoiceModeFromApp(page)
          await assertAccessibleDialog(page)
          await page.keyboard.press('Escape')
          await assertClosedDialog(page)
        })
      }
    })
  })

  test('T1-D5: VoiceModeModal non-trapping mic/audio failure fallback on desktop & mobile', async () => {
    await withGlobalAiSnapshot(async () => {
      await setupVerifiedFamilyRealtimeVoice()
      await apiFetch('/api/household/providers/e2e-d5-chat', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'E2E D5 Chat Fallback',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
          modelIds: ['e2e-chat-model'],
        },
      })

      for (const viewport of [DESKTOP_VIEWPORT, MOBILE_VIEWPORT]) {
        await withPage(
          {
            viewport,
            cookieValue: admin.cookieValue,
            denyMic: true,
            allowErrorStatuses: [400, 503],
          },
          async ({ page }) => {
            await gotoAndHydrate(page, '/')
            await openVoiceModeFromApp(page)

            const dialog = await assertAccessibleDialog(page)
            if (viewport.width === MOBILE_VIEWPORT.width) {
              await assertNoHorizontalOverflow(page, 'T1-D5 mobile VoiceModeModal')
            }

            const startBtn = dialog.getByRole('button', { name: /Start|Listen|Connect|Mic/i }).first()
            await assertVisible(startBtn)
            await startBtn.click()
            await assertContainsText(dialog, /microphone|mic|permission|denied|unavailable/i)

            const textInput = dialog.locator('input[type="text"], textarea').first()
            await assertVisible(textInput)
            await textInput.fill('Log oatmeal')
            expect(await textInput.inputValue()).toBe('Log oatmeal')

            await page.keyboard.press('Escape')
            await assertClosedDialog(page)
          },
        )
      }
    })
  })

  test('T1-D6: /m/voice mobile capability gating (locked vs unlocked) with zero overflow', async () => {
    const orbSelector = /tap to speak|tap to talk|start voice|orb|listen|speak|start/i

    await withGlobalAiSnapshot(async () => {
      await resetE2EHouseholdAiProviders(admin.householdId)
      await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/m/voice')
        await assertNoHorizontalOverflow(page, 'T1-D6 /m/voice locked')
        const bodyText = await page.locator('main').innerText()
        expect(bodyText).toMatch(/unavailable|configure|verified|setup|disabled|provider/i)

        const orbBtn = page.getByRole('button', { name: orbSelector }).first()
        if (await orbBtn.isVisible().catch(() => false)) {
          expect(await orbBtn.isDisabled()).toBe(true)
        }
      })

      await setupVerifiedFamilyRealtimeVoice()
      await withPage({ viewport: MOBILE_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/m/voice')
        await assertNoHorizontalOverflow(page, 'T1-D6 /m/voice unlocked')
        const orbBtn = page.getByRole('button', { name: orbSelector }).first()
        await assertVisible(orbBtn)
        expect(await orbBtn.isDisabled()).toBe(false)
      })
    })
  })
})
