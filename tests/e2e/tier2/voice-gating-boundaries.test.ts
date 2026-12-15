import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  ensureGlobalAiSnapshot,
  resetE2EHouseholdAiProviders,
  restoreGlobalAiSnapshot,
  withGlobalAiSnapshot,
} from '../support/ai-snapshot'
import { assertAccessibleDialog, assertClosedDialog, assertVisible } from '../support/assertions'
import {
  apiFetch,
  cleanupE2EAccounts,
  createE2EAdmin,
  sweepOrphanedE2ERows,
  type E2EAccount,
} from '../support/auth-seed'
import { closeSharedBrowser, gotoAndHydrate, withPage } from '../support/browser'
import { DESKTOP_VIEWPORT, ensureServicesReady } from '../support/config'
import { closeTestDb } from '../support/db'
import { startMockProviderServer, type MockProviderServer } from '../support/mock-provider-server'

interface CapabilitiesPayload {
  ok: boolean
  capabilities?: {
    chatReady: boolean
    sttReady: boolean
    ttsReady: boolean
    realtimeVoiceReady: boolean
    modularVoiceReady: boolean
    voiceReady: boolean
  }
}

describe('Tier 2 — Area D: Family Voice Mode & Capability Gating Boundaries', () => {
  let admin: E2EAccount
  let mockServer: MockProviderServer

  beforeAll(async () => {
    await ensureServicesReady()
    await ensureGlobalAiSnapshot()
    await sweepOrphanedE2ERows()
    mockServer = startMockProviderServer()
    admin = await createE2EAdmin('Tier2 Area D Admin')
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

  test('T2-D1: Partial modular pipeline (STT + Chat verified, TTS absent) keeps voiceReady=false while sttReady=true', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/e2e-chat', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'chat',
          label: 'E2E Chat',
          runtimeApi: 'openai-completions',
          baseUrl: mockServer.v1BaseUrl,
          authMode: 'none',
          enabled: true,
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

      const capRes = await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })
      expect(capRes.status).toBe(200)
      const cap = capRes.json as unknown as CapabilitiesPayload
      expect(cap.capabilities?.sttReady).toBe(true)
      expect(cap.capabilities?.ttsReady).toBe(false)
      expect(cap.capabilities?.modularVoiceReady).toBe(false)
      expect(cap.capabilities?.voiceReady).toBe(false)

      await withPage({ viewport: DESKTOP_VIEWPORT, cookieValue: admin.cookieValue }, async ({ page }) => {
        await gotoAndHydrate(page, '/')
        const voiceBtn = page.getByRole('button', { name: /Voice Mode|Hands-Free Voice|^Voice$/i }).first()
        if (await voiceBtn.isVisible().catch(() => false)) {
          expect(await voiceBtn.isDisabled()).toBe(true)
        }
        const mic = page.locator('button[aria-label*="Dictate" i], button[title*="Dictate" i]').first()
        await assertVisible(mic)
        expect(await mic.isDisabled()).toBe(false)
      })
    })
  })

  test('T2-D2: browser-speech (runtimeApi=browser-web-speech) never unlocks server sttReady or voiceReady', async () => {
    await withGlobalAiSnapshot(async () => {
      await resetE2EHouseholdAiProviders(admin.householdId)
      await apiFetch('/api/household/providers/browser-speech', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'stt',
          runtimeApi: 'browser-web-speech',
          baseUrl: 'browser://speech-recognition',
          authMode: 'none',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/browser-speech/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })

      const capRes = await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })
      expect(capRes.status).toBe(200)
      const cap = capRes.json as unknown as CapabilitiesPayload
      expect(cap.capabilities?.sttReady).toBe(false)
      expect(cap.capabilities?.voiceReady).toBe(false)
    })
  })

  test('T2-D3: Editing baseUrl or apiKey on verified family voice provider resets verified=false and re-locks Voice Mode', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'xai-realtime',
          baseUrl: mockServer.realtimeWsUrl,
          authMode: 'api-key',
          apiKey: 'sk-e2e-initial',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/xai-realtime/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })

      let cap = (await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })).json as unknown as CapabilitiesPayload
      expect(cap.capabilities?.voiceReady).toBe(true)

      const editRes = await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: { baseUrl: `${mockServer.realtimeWsUrl}?v=2` },
      })
      expect(editRes.status).toBe(200)
      expect((editRes.json.provider as { verified?: boolean }).verified).toBe(false)

      cap = (await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })).json as unknown as CapabilitiesPayload
      expect(cap.capabilities?.realtimeVoiceReady).toBe(false)
      expect(cap.capabilities?.voiceReady).toBe(false)
    })
  })

  test('T2-D4: Failing /api/household/providers/[id]/test sets verified=false, persists lastTestError & keeps Voice locked', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'xai-realtime',
          baseUrl: mockServer.failRealtimeWsUrl,
          authMode: 'api-key',
          apiKey: 'sk-bad',
          enabled: true,
        },
      })

      const testRes = await apiFetch('/api/household/providers/xai-realtime/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })
      expect(testRes.status).toBe(200)
      expect(testRes.json.reachable).toBe(false)

      const prov = (await apiFetch('/api/household/providers/xai-realtime', { cookieHeader: admin.cookieHeader })).json
        .provider as { verified?: boolean; lastTestError?: string | null }
      expect(prov.verified).toBe(false)
      expect(prov.lastTestError).toBeTruthy()

      const cap = (await apiFetch('/api/ai/capabilities', { cookieHeader: admin.cookieHeader })).json as unknown as CapabilitiesPayload
      expect(cap.capabilities?.voiceReady).toBe(false)
    })
  })

  test('T2-D5: POST /api/ai/voice/session fails closed when !voiceReady; POST /api/ai/transcribe rejects missing audio with 400', async () => {
    await withGlobalAiSnapshot(async () => {
      const voiceRes = await apiFetch('/api/ai/voice/session', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: { agentId: 'kitchen-chat', mode: 'realtime' },
      })
      expect(voiceRes.ok).toBe(false)
      expect(voiceRes.json.ok).toBe(false)

      const transcribeRes = await apiFetch('/api/ai/transcribe', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })
      expect(transcribeRes.status).toBe(400)
    })
  })

  test('T2-D6: Closing VoiceModeModal via Escape/X while active tears down cleanly with zero console errors', async () => {
    await withGlobalAiSnapshot(async () => {
      await apiFetch('/api/household/providers/xai-realtime', {
        cookieHeader: admin.cookieHeader,
        method: 'PUT',
        body: {
          lane: 'voice',
          runtimeApi: 'xai-realtime',
          baseUrl: mockServer.realtimeWsUrl,
          authMode: 'api-key',
          apiKey: 'sk-e2e-teardown',
          enabled: true,
        },
      })
      await apiFetch('/api/household/providers/xai-realtime/test', {
        cookieHeader: admin.cookieHeader,
        method: 'POST',
        body: {},
      })

      await withPage(
        {
          viewport: DESKTOP_VIEWPORT,
          cookieValue: admin.cookieValue,
          allowErrorStatuses: [400, 502, 503],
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
          await page.waitForTimeout(150)

          await page.keyboard.press('Escape')
          await assertClosedDialog(page)

          // Re-open, activate again, and verify top-right X close button dismisses cleanly
          await voiceBtn.click()
          const dialog2 = await assertAccessibleDialog(page)
          const startBtn2 = dialog2.getByRole('button', { name: /Start|Listen|Connect|Mic/i }).first()
          await assertVisible(startBtn2)
          await startBtn2.click()
          await page.waitForTimeout(150)

          const closeBtn = dialog2
            .locator('button[aria-label*="close" i], button[title*="close" i], button:has-text("Close")')
            .first()
          await assertVisible(closeBtn)
          await closeBtn.click()
          await assertClosedDialog(page)
        },
      )
    })
  })
})
