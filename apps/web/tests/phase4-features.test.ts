import { describe, expect, test } from 'bun:test'
import { isPediatricMember } from '../src/lib/server/companion'
import * as workoutsRoute from '../src/routes/api/workouts/+server'
import * as metricsRoute from '../src/routes/api/metrics/+server'
import * as habitsRoute from '../src/routes/api/habits/+server'
import * as checklistsRoute from '../src/routes/api/checklists/+server'
import * as companionRoute from '../src/routes/api/companion/+server'
import * as usualsRoute from '../src/routes/api/logs/usuals/+server'
import * as tetrisRoute from '../src/routes/api/coach/macro-tetris/+server'
import * as briefingRoute from '../src/routes/api/coach/briefing/+server'
import * as memoriesRoute from '../src/routes/api/memories/+server'

function anonEvent(urlPath: string, method = 'GET') {
  return {
    locals: { user: null, sessionId: null },
    request: new Request(`http://localhost${urlPath}`, { method }),
    url: new URL(`http://localhost${urlPath}`),
  } as never
}

describe('Phase 3 & 4 Auth & Pediatric Guardrails', () => {
  test('all new fitness, habits, companion, coach, and memory routes reject unauthenticated access (401)', async () => {
    const handlers: Array<[string, (e: never) => Promise<Response>]> = [
      ['/api/workouts', workoutsRoute.GET as never],
      ['/api/metrics', metricsRoute.GET as never],
      ['/api/habits', habitsRoute.GET as never],
      ['/api/checklists', checklistsRoute.GET as never],
      ['/api/companion', companionRoute.GET as never],
      ['/api/logs/usuals', usualsRoute.GET as never],
      ['/api/coach/macro-tetris', tetrisRoute.GET as never],
      ['/api/coach/briefing', briefingRoute.GET as never],
      ['/api/memories', memoriesRoute.GET as never],
    ]

    for (const [path, handler] of handlers) {
      const res = await handler(anonEvent(path))
      expect(res.status).toBe(401)
    }
  })

  test('isPediatricMember detects child role, child_growth, under-18 birthDate, and under-18 birthYear', () => {
    expect(isPediatricMember({ role: 'child', goalKind: 'maintain' })).toBe(true)
    expect(isPediatricMember({ role: 'adult', goalKind: 'child_growth' })).toBe(true)
    expect(isPediatricMember({ role: 'adult', goalKind: 'maintain', birthYear: new Date().getFullYear() - 12 })).toBe(true)
    expect(isPediatricMember({ role: 'adult', goalKind: 'maintain', birthDate: `${new Date().getFullYear() - 14}-05-10` })).toBe(true)
    expect(isPediatricMember({ role: 'adult', goalKind: 'lose_moderate', birthYear: 1990 })).toBe(false)
  })
})
