import { describe, expect, test } from 'bun:test'
import { countJobs as clientCountJobs, isActiveJob, mergeJob, type AiJobDTO } from '../src/lib/client/jobs-api'
import { applyJobStep, countJobs, isTerminalStatus, jobHref, serializeJob, type AiJobRow } from '../src/lib/server/jobs'

function row(partial: Partial<AiJobRow> = {}): AiJobRow {
  const now = new Date('2026-12-14T07:00:00.000Z')
  return {
    id: '00000000-0000-4000-8000-000000000001',
    householdId: '11111111-1111-4111-8111-111111111111',
    memberId: null,
    jobType: 'solidify_log',
    status: 'running',
    title: 'Researching "buffalo chicken wrap"',
    summary: null,
    progressPct: 35,
    currentStep: 'Researching nutrition & store info',
    stepsJson: [],
    payloadJson: { logDate: '2026-12-13' },
    resultJson: null,
    errorText: null,
    conversationId: null,
    entityType: 'food_log',
    entityId: '22222222-2222-4222-8222-222222222222',
    attempts: 1,
    createdAt: now,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    ...partial,
  }
}

describe('AI job queue (web)', () => {
  test('serializeJob produces ISO dates and deep links to the result', () => {
    const dto = serializeJob(row())
    expect(dto.createdAt).toBe('2026-12-14T07:00:00.000Z')
    expect(dto.href).toBe('/log?date=2026-12-13')
    expect(dto.steps).toEqual([])
    expect(jobHref({ jobType: 'research_product', entityType: 'product', entityId: 'p1', resultJson: null, payloadJson: {} })).toBe(
      '/catalog?product=p1',
    )
    expect(jobHref({ jobType: 'scout_deals', entityType: null, entityId: null, resultJson: null, payloadJson: {} })).toBe('/stores')
    expect(jobHref({ jobType: 'generate_meal_plan', entityType: null, entityId: null, resultJson: null, payloadJson: {} })).toBe('/meals')
  })

  test('counts + terminal status helpers', () => {
    const list = [{ status: 'queued' }, { status: 'running' }, { status: 'failed' }, { status: 'completed' }, { status: 'canceled' }] as const
    expect(countJobs([...list])).toEqual({ active: 2, queued: 1, running: 1, failed: 1, completed: 1 })
    expect(clientCountJobs([...list])).toEqual({ active: 2, queued: 1, running: 1, failed: 1, completed: 1 })
    expect(isTerminalStatus('canceled')).toBe(true)
    expect(isTerminalStatus('running')).toBe(false)
    expect(isActiveJob({ status: 'queued' })).toBe(true)
  })

  test('applyJobStep closes the previous running step', () => {
    const a = applyJobStep([], { label: 'Checking local catalog' }, 1)
    const b = applyJobStep(a, { label: 'Saving Product Card', detail: 'Handy Mart wrap' }, 2)
    expect(b.map((s) => s.status)).toEqual(['done', 'running'])
    expect(b[1]!.detail).toBe('Handy Mart wrap')
  })

  test('mergeJob replaces stale copies and ignores out-of-order updates', () => {
    const v1 = serializeJob(row()) as AiJobDTO
    const v2 = { ...v1, progressPct: 80, updatedAt: '2026-12-14T07:00:05.000Z' }
    const other = serializeJob(row({ id: '00000000-0000-4000-8000-000000000002', createdAt: new Date('2026-12-14T08:00:00Z') }))
    let list = mergeJob([], v1)
    list = mergeJob(list, other)
    expect(list[0]!.id).toBe(other.id)
    list = mergeJob(list, v2)
    expect(list.find((j) => j.id === v1.id)?.progressPct).toBe(80)
    list = mergeJob(list, v1)
    expect(list.find((j) => j.id === v1.id)?.progressPct).toBe(80)
  })
})
