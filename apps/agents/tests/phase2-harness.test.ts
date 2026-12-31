import { describe, expect, test } from 'bun:test'
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { AGENT_ROSTER } from '@meal-plan/ai'
import { BrowserServiceClient } from '@meal-plan/crawler'
import { createAgentsApp } from '../src/app'
import { setBoundedMapEntry } from '../src/db'
import { dispatchTool, type ToolExecutionContext } from '../src/tools/index'

function makeTestApp() {
  return createAgentsApp({
    disableDb: true,
    disableMeili: true,
    startSolidifierPoller: false,
  })
}

function makeToolCtx(app: ReturnType<typeof makeTestApp>, householdId?: string): ToolExecutionContext {
  return {
    dbRuntime: app.dbRuntime,
    providers: app.providers,
    browserClient: new BrowserServiceClient(),
    docsManager: app.docsManager,
    jobs: app.solidifier.jobs,
    runner: app.runner,
    householdId,
    sessionId: 'phase2-harness-session',
    collectedProductCards: [],
    collectedLoggedItems: [],
    trace: [],
  }
}

describe('Phase 2 Agent Harness Hardening & Crew Roster', () => {
  test('AGENT_ROSTER includes Bolt (fitness-coach) & Tally (quest-keeper) unassigned by default with markdown docs', async () => {
    const app = makeTestApp()
    const bolt = AGENT_ROSTER.find((a) => a.id === 'fitness-coach')
    const tally = AGENT_ROSTER.find((a) => a.id === 'quest-keeper')
    expect(bolt).toBeDefined()
    expect(bolt?.defaultProvider).toBe('')
    expect(tally).toBeDefined()
    expect(tally?.defaultProvider).toBe('')

    const docs = await app.docsManager.listDocs()
    expect(docs.some((d) => d.id === 'profiles/fitness-coach')).toBe(true)
    expect(docs.some((d) => d.id === 'profiles/quest-keeper')).toBe(true)

    const boltDoc = await app.docsManager.getDoc('profiles/fitness-coach')
    const tallyDoc = await app.docsManager.getDoc('profiles/quest-keeper')
    expect(boltDoc?.effectiveMarkdown.toLowerCase()).toContain('pediatric safety')
    expect(tallyDoc?.effectiveMarkdown.toLowerCase()).toContain('pediatric safety')

    await app.close()
  })

  test('dispatchTool rejects household-scoped tools when householdId is missing', async () => {
    const app = makeTestApp()
    const res = await dispatchTool('get_household_overview', {}, makeToolCtx(app, undefined))
    expect(res.ok).toBe(false)
    expect(res.output).toContain('requires an active householdId context')

    const resOk = await dispatchTool('get_household_overview', {}, makeToolCtx(app, '11111111-1111-4111-8111-111111111111'))
    expect(resOk.ok).toBe(true)
    await app.close()
  })

  test('runner retries transient 429 errors, breaks identical 3-step tool loops, and omits duplicate tool paragraphs', async () => {
    const app = makeTestApp()
    const faux = fauxProvider({
      provider: 'faux-harness',
      models: [{ id: 'grok-faux-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
    })
    const hhId = '11111111-1111-4111-8111-111111111111'
    app.providers.registerRuntimeProvider(faux.provider, `household:${hhId}`)

    let calls = 0
    faux.setResponses([
      () => {
        calls += 1
        return fauxAssistantMessage([], {
          stopReason: 'error',
          errorMessage: 'HTTP 429 rate limit exceeded',
        })
      },
      (piContext) => {
        calls += 1
        const sysMsg = piContext.messages.find((m) => m.role === 'system')
        const sysText = typeof sysMsg?.content === 'string' ? sysMsg.content : ''
        expect(sysText).not.toContain('## Active Tools Guidance')
        return fauxAssistantMessage([fauxToolCall('get_household_overview', {})], { stopReason: 'toolUse' })
      },
      () => {
        calls += 1
        return fauxAssistantMessage([fauxToolCall('get_household_overview', {})], { stopReason: 'toolUse' })
      },
      () => {
        calls += 1
        return fauxAssistantMessage([fauxToolCall('get_household_overview', {})], { stopReason: 'toolUse' })
      },
      () => {
        calls += 1
        return fauxAssistantMessage([fauxText('Loop recovered cleanly after transient retry!')], { stopReason: 'stop' })
      },
    ])

    const result = await app.runner.runTurn({
      agentId: 'kitchen-chat',
      householdId: hhId,
      message: 'Check my household',
      maxSteps: 6,
      retryBaseDelayMs: 5,
      sessionOverrides: { model: { provider: 'faux-harness', model: 'grok-faux-4' } },
    })

    expect(result.ok).toBe(true)
    expect(result.response).toContain('Loop recovered cleanly after transient retry!')
    // 1 initial transient 429 + 3 identical tool calls (loop broken at step 3) + 1 final synthesis = 5 calls
    expect(calls).toBe(5)
    await app.close()
  })

  test('setBoundedMapEntry enforces LRU capacity without leaking memory', () => {
    const map = new Map<string, number>()
    setBoundedMapEntry(map, 'a', 1, 3)
    setBoundedMapEntry(map, 'b', 2, 3)
    setBoundedMapEntry(map, 'c', 3, 3)
    setBoundedMapEntry(map, 'a', 10, 3)
    const evicted = setBoundedMapEntry(map, 'd', 4, 3)
    expect(evicted).toEqual(['b'])
    expect([...map.keys()]).toEqual(['c', 'a', 'd'])
  })

  test('POST /api/estimate-nutrition and offline solidifier return realistic non-zero calories for casual descriptions', async () => {
    const app = makeTestApp()
    const hhId = '33333333-3333-4333-8333-333333333333'
    const memberId = '44444444-4444-4444-8444-444444444444'

    const estRes = await app.app.request('/api/estimate-nutrition', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: 'cheesy rice, in a packet',
        quantity: 1,
        unit: 'serving',
      }),
    })
    expect(estRes.status).toBe(200)
    const estJson = (await estRes.json()) as {
      ok: boolean
      estimate: { calories: number; proteinG: number; carbsG: number }
    }
    expect(estJson.ok).toBe(true)
    expect(estJson.estimate.calories).toBeGreaterThan(150)
    expect(estJson.estimate.carbsG).toBeGreaterThan(20)

    const logId = '55555555-5555-4555-8555-555555555555'
    app.dbRuntime.memory.foodLogs.set(logId, {
      id: logId,
      householdId: hhId,
      memberId,
      productId: null,
      recipeId: null,
      recipeRevisionUsed: null,
      captureGroupId: logId,
      captureGroupIndex: 0,
      entryKind: 'quick_manual',
      title: 'Homemade BBQ Chicken Bowl',
      rawInputText:
        'BBQ chicken bowl: 5 oz cooked skinless chicken breast, 2 tbsp barbecue sauce, 1 cup cooked white rice, 1 oz shredded cheddar cheese, 1 cup cooked broccoli',
      photoUrl: null,
      captureMethod: 'manual',
      enrichmentStatus: 'queued',
      enrichmentNotes: null,
      calibrationJson: null,
      mealSlot: 'dinner',
      servings: 1,
      grams: null,
      calories: 0,
      proteinG: 0,
      carbsG: 0,
      fatG: 0,
      fiberG: 0,
      sugarG: 0,
      addedSugarG: 0,
      saturatedFatG: 0,
      sodiumMg: 0,
      cholesterolMg: 0,
      userLocksJson: {},
      officialLabelMacrosJson: null,
      hasAmbiguousItems: false,
      loggedAt: new Date(),
      logDate: '2026-12-17',
      updatedAt: new Date(),
    })

    const sol = await app.solidifier.solidify(logId, { allowExternal: false })
    expect(sol.ok).toBe(true)
    expect(sol.log?.calories).toBeGreaterThan(400)
    expect(sol.log?.proteinG).toBeGreaterThan(35)
    expect(sol.items?.length).toBeGreaterThanOrEqual(4)
    for (const item of sol.items ?? []) {
      expect(item.calories).toBeGreaterThan(0)
      expect(item.isAmbiguous).toBe(false)
    }

    await app.close()
  })
})
