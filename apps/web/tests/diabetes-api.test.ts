import { describe, expect, test } from 'bun:test'
import { AGENT_ROSTER } from '@meal-plan/ai'
import { SEED_NUTRITION_KB } from '@meal-plan/nutrition'
import * as a1cIdRoute from '../src/routes/api/a1c/[id]/+server'
import * as a1cRoute from '../src/routes/api/a1c/+server'
import * as glucoseIdRoute from '../src/routes/api/glucose/[id]/+server'
import * as glucoseExportRoute from '../src/routes/api/glucose/export/+server'
import * as glucoseRoute from '../src/routes/api/glucose/+server'
import * as insulinIdRoute from '../src/routes/api/insulin/[id]/+server'
import * as insulinRoute from '../src/routes/api/insulin/+server'

function anonEvent(urlPath: string, method = 'GET', params: Record<string, string> = {}) {
  return {
    locals: { user: null, sessionId: null },
    params,
    request: new Request(`http://localhost${urlPath}`, { method }),
    url: new URL(`http://localhost${urlPath}`),
  } as never
}

describe('Type 1 Diabetes API auth guards, RAG knowledge base, and agent roster', () => {
  test('all glucose, insulin, export, and A1C routes reject unauthenticated access (401)', async () => {
    const fakeId = '00000000-0000-4000-8000-000000000001'
    const cases: Array<[string, string, (e: never) => Promise<Response>, Record<string, string>?]> = [
      ['/api/glucose', 'GET', glucoseRoute.GET as never],
      ['/api/glucose', 'POST', glucoseRoute.POST as never],
      [`/api/glucose/${fakeId}`, 'PATCH', glucoseIdRoute.PATCH as never, { id: fakeId }],
      [`/api/glucose/${fakeId}`, 'DELETE', glucoseIdRoute.DELETE as never, { id: fakeId }],
      ['/api/glucose/export', 'GET', glucoseExportRoute.GET as never],
      ['/api/insulin', 'GET', insulinRoute.GET as never],
      ['/api/insulin', 'POST', insulinRoute.POST as never],
      [`/api/insulin/${fakeId}`, 'PATCH', insulinIdRoute.PATCH as never, { id: fakeId }],
      [`/api/insulin/${fakeId}`, 'DELETE', insulinIdRoute.DELETE as never, { id: fakeId }],
      ['/api/a1c', 'GET', a1cRoute.GET as never],
      ['/api/a1c', 'POST', a1cRoute.POST as never],
      [`/api/a1c/${fakeId}`, 'DELETE', a1cIdRoute.DELETE as never, { id: fakeId }],
    ]

    for (const [path, method, handler, params] of cases) {
      const res = await handler(anonEvent(path, method, params ?? {}))
      expect(res.status).toBe(401)
    }
  })

  test('SEED_NUTRITION_KB includes Type 1 diabetes ADA targets and differentiated family meal guidance', () => {
    const t1dDoc = SEED_NUTRITION_KB.find((d) => d.id === 't1d-glycemic-targets-carb-counting')
    expect(t1dDoc).toBeDefined()
    expect(t1dDoc?.bodyMarkdown).toContain('70–180 mg/dL')
    expect(t1dDoc?.bodyMarkdown).toContain('NEVER calculate, recommend, or modify insulin doses')
    expect(t1dDoc?.bodyMarkdown).toContain('ketones')

    const diffDoc = SEED_NUTRITION_KB.find((d) => d.id === 'diabetic-differentiated-family-meals')
    expect(diffDoc).toBeDefined()
    expect(diffDoc?.tags).toContain('differentiated-meals')
  })

  test('AGENT_ROSTER exposes diabetes tools to kitchen-chat, meal-planner, and fitness-coach', () => {
    const kitchenChat = AGENT_ROSTER.find((a) => a.id === 'kitchen-chat')
    expect(kitchenChat?.defaultTools).toContain('get_diabetes_profile')
    expect(kitchenChat?.defaultTools).toContain('get_glucose_summary')
    expect(kitchenChat?.defaultTools).toContain('log_glucose_reading')
    expect(kitchenChat?.defaultTools).toContain('log_insulin_dose')

    const mealPlanner = AGENT_ROSTER.find((a) => a.id === 'meal-planner')
    expect(mealPlanner?.defaultTools).toContain('get_diabetes_profile')
    expect(mealPlanner?.defaultTools).toContain('get_glucose_summary')
    expect(mealPlanner?.defaultTools).not.toContain('import_recipe_url')

    const fitnessCoach = AGENT_ROSTER.find((a) => a.id === 'fitness-coach')
    expect(fitnessCoach?.defaultTools).toContain('get_diabetes_profile')
    expect(fitnessCoach?.defaultTools).toContain('get_glucose_summary')
  })
})
