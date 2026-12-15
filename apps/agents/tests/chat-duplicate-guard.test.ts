import { describe, expect, test } from 'bun:test'
import { BrowserServiceClient } from '@meal-plan/crawler'
import { createAgentsApp } from '../src/app'
import {
  buildFoodLogTools,
  executeLogMealCapture,
  parseNaturalEatenTime,
} from '../src/tools-food-log'
import type { ToolExecutionContext } from '../src/tools'

function makeTestCtx(): ToolExecutionContext {
  const app = createAgentsApp({
    disableDb: true,
    disableMeili: true,
    startSolidifierPoller: false,
  })
  return {
    dbRuntime: app.dbRuntime,
    providers: app.providers,
    browserClient: new BrowserServiceClient({ baseUrl: 'http://127.0.0.1:0' }),
    householdId: 'hh-test',
    memberId: 'mem-test',
    sessionId: 'sess-test',
    trace: [],
    collectedProductCards: [],
    collectedLoggedItems: [],
  }
}

describe('Conversational time-aware logging & duplicate guard', () => {
  test('parseNaturalEatenTime parses natural clock expressions onto logDate', () => {
    const t1 = parseNaturalEatenTime('2026-12-15', '10:00')
    expect(t1.getHours()).toBe(10)
    expect(t1.getMinutes()).toBe(0)

    const t2 = parseNaturalEatenTime('2026-12-15', 'around 10:15 AM')
    expect(t2.getHours()).toBe(10)
    expect(t2.getMinutes()).toBe(15)

    const t3 = parseNaturalEatenTime('2026-12-15', '1:30 pm')
    expect(t3.getHours()).toBe(13)
    expect(t3.getMinutes()).toBe(30)

    const t4 = parseNaturalEatenTime('2026-12-15', 'noon')
    expect(t4.getHours()).toBe(12)
  })

  test('detects probable duplicate meal on same day, challenges with clickable link, and supports forceDuplicate + update_food_log', async () => {
    const ctx = makeTestCtx()
    const tools = buildFoodLogTools()

    // 1. First capture around 10am succeeds
    const first = await executeLogMealCapture(
      {
        rawInputText: 'tuna with 2 eggs and 1 tbsp mayo on 2 pieces of 100 cal wheat bread',
        logDate: '2026-12-15',
        eatenTime: '10:00',
      },
      ctx,
    )
    expect(first.ok).toBe(true)
    expect(first.primaryLog).not.toBeNull()
    const firstId = first.primaryLog!.id

    // 2. Second similar capture without forceDuplicate is blocked with clickable link!
    const dupeCheck = await executeLogMealCapture(
      {
        rawInputText: 'tuna salad with 2 eggs and mayo on wheat bread',
        logDate: '2026-12-15',
        eatenTime: '10:15 AM',
      },
      ctx,
    )
    expect(dupeCheck.ok).toBe(false)
    expect(dupeCheck.possibleDuplicate).toBe(true)
    expect(dupeCheck.existingMatches?.length).toBeGreaterThan(0)
    expect(dupeCheck.existingMatches![0]!.id).toBe(firstId)
    expect(dupeCheck.existingMatches![0]!.url).toBe(`/log?date=2026-12-15&focus=${firstId}`)

    // 3. get_day_food_logs returns exact entry + clickable link (still only 1 meal, no duplicate!)
    const dayRes = (await tools.get_day_food_logs!.execute({ logDate: '2026-12-15' }, ctx)) as {
      ok: boolean
      count: number
      entries: Array<{ id: string; url: string; clockTime: string }>
    }
    expect(dayRes.ok).toBe(true)
    expect(dayRes.count).toBe(1)
    expect(dayRes.entries[0]!.url).toBe(`/log?date=2026-12-15&focus=${firstId}`)
    expect(dayRes.entries[0]!.clockTime).toBe('10:00 AM')

    // 4. update_food_log refines existing entry cleanly without duplicating
    const updRes = (await tools.update_food_log!.execute(
      {
        logId: firstId,
        title: 'Tuna Egg Salad on Oroweat 12 Grain',
        eatenTime: '10:15 AM',
        calories: 520,
      },
      ctx,
    )) as { ok: boolean; clockTime: string; url: string }
    expect(updRes.ok).toBe(true)
    expect(updRes.clockTime).toBe('10:15 AM')
    expect(updRes.url).toBe(`/log?date=2026-12-15&focus=${firstId}`)

    // 5. Explicitly confirmed second meal (forceDuplicate: true) logs cleanly
    const secondConfirmed = await executeLogMealCapture(
      {
        rawInputText: 'tuna salad with 2 eggs and mayo on wheat bread',
        logDate: '2026-12-15',
        eatenTime: '6:30 PM',
        forceDuplicate: true,
      },
      ctx,
    )
    expect(secondConfirmed.ok).toBe(true)
    expect(secondConfirmed.primaryLog?.id).not.toBe(firstId)
  })
})
