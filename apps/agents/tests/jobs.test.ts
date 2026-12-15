import { describe, expect, test } from 'bun:test'
import { createAgentsApp } from '../src/app'
import { createAgentDbRuntime } from '../src/db'
import { applyJobStep, closeJobSteps, createAiJobManager, createJobsRouter, type AiJobEvent } from '../src/jobs'
import { defaultConversationKind } from '../src/runner'

const HH = '11111111-1111-4111-8111-111111111111'

function makeManager() {
  const dbRuntime = createAgentDbRuntime({ disableDb: true, disableMeili: true })
  return { dbRuntime, jobs: createAiJobManager({ dbRuntime }) }
}

describe('Unified AI job queue', () => {
  test('pure step helpers close running steps and cap history', () => {
    let steps = applyJobStep([], { label: 'Checking local catalog' }, 1)
    steps = applyJobStep(steps, { label: 'Researching nutrition & store info', detail: 'xai' }, 2)
    expect(steps).toHaveLength(2)
    expect(steps[0]!.status).toBe('done')
    expect(steps[1]!.status).toBe('running')
    expect(steps[1]!.detail).toBe('xai')
    expect(closeJobSteps(steps, 'error')[1]!.status).toBe('error')

    let many = steps
    for (let i = 0; i < 80; i++) many = applyJobStep(many, { label: `s${i}` }, i)
    expect(many.length).toBeLessThanOrEqual(60)
  })

  test('lifecycle: create -> start -> steps -> complete emits live events', async () => {
    const { jobs } = makeManager()
    const events: AiJobEvent[] = []
    const unsub = jobs.subscribe((e) => events.push(e))

    const job = await jobs.createAiJob({
      householdId: HH,
      jobType: 'solidify_log',
      title: 'Researching "buffalo chicken wrap"',
      entityType: 'food_log',
      entityId: 'log-1',
      dedupeByEntity: true,
    })
    expect(job.status).toBe('queued')
    const dup = await jobs.createAiJob({
      householdId: HH,
      jobType: 'solidify_log',
      title: 'dup',
      entityType: 'food_log',
      entityId: 'log-1',
      dedupeByEntity: true,
    })
    expect(dup.id).toBe(job.id)

    const started = await jobs.startAiJob(job.id, 'Starting research')
    expect(started?.status).toBe('running')
    expect(started?.attempts).toBe(1)
    await jobs.appendJobStep(job.id, { label: 'Checking local catalog', progressPct: 10 })
    const mid = await jobs.appendJobStep(job.id, { label: 'Saving Product Card', progressPct: 80 })
    expect(mid?.currentStep).toBe('Saving Product Card')
    expect(mid?.progressPct).toBe(80)

    const done = await jobs.completeAiJob(job.id, {
      summary: 'Buffalo Chicken Wrap · 620 kcal',
      finalStep: 'Verified: 620 kcal',
      result: { logId: 'log-1', calories: 620 },
    })
    expect(done?.status).toBe('completed')
    expect(done?.progressPct).toBe(100)
    expect(done?.completedAt).toBeInstanceOf(Date)
    expect(done?.stepsJson.every((s) => s.status === 'done')).toBe(true)
    expect(done?.stepsJson.at(-1)?.label).toBe('Verified: 620 kcal')

    // Steps after completion are ignored
    const late = await jobs.appendJobStep(job.id, { label: 'late' })
    expect(late?.status).toBe('completed')

    expect(events.length).toBeGreaterThanOrEqual(5)
    unsub()

    const active = await jobs.listAiJobs({ householdId: HH, statuses: ['queued', 'running'] })
    expect(active).toHaveLength(0)
    const all = await jobs.listAiJobs({ householdId: HH })
    expect(all).toHaveLength(1)
    expect(await jobs.getAiJob(job.id, '22222222-2222-4222-8222-222222222222')).toBeNull()
  })

  test('cancel + fail + retry via registered handler', async () => {
    const { jobs } = makeManager()
    const job = await jobs.createAiJob({ householdId: HH, jobType: 'research_product', title: 'Research creamer' })
    await jobs.startAiJob(job.id)
    const canceled = await jobs.cancelAiJob(job.id, HH)
    expect(canceled?.status).toBe('canceled')
    expect(await jobs.isCanceled(job.id)).toBe(true)
    // Workers cannot resurrect a canceled job
    expect((await jobs.completeAiJob(job.id))?.status).toBe('canceled')

    const noHandler = await jobs.retryAiJob(job.id, HH)
    expect(noHandler.ok).toBe(false)

    const job2 = await jobs.createAiJob({ householdId: HH, jobType: 'solidify_log', title: 'x', entityId: 'log-2', entityType: 'food_log' })
    await jobs.startAiJob(job2.id)
    const failed = await jobs.failAiJob(job2.id, 'Provider timeout')
    expect(failed?.status).toBe('failed')
    expect(failed?.errorText).toBe('Provider timeout')

    const retriedIds: string[] = []
    jobs.registerRetryHandler('solidify_log', (j) => {
      retriedIds.push(j.id)
    })
    const res = await jobs.retryAiJob(job2.id, HH)
    expect(res.ok).toBe(true)
    expect(retriedIds).toEqual([job2.id])
    expect(res.job?.status).toBe('queued')
    expect(res.job?.errorText).toBeNull()
  })

  test('background worker agents default to background_job conversations', () => {
    expect(defaultConversationKind('log-solidifier')).toBe('background_job')
    expect(defaultConversationKind('product-researcher')).toBe('background_job')
    expect(defaultConversationKind('store-scout')).toBe('background_job')
    expect(defaultConversationKind('kitchen-chat')).toBe('user_chat')
    expect(defaultConversationKind('meal-planner')).toBe('user_chat')
    expect(defaultConversationKind('log-solidifier', 'user_chat')).toBe('user_chat')
  })

  test('solidify() tracks an ai_jobs row with live steps and a verified result', async () => {
    const ctx = createAgentsApp({ disableDb: true, disableMeili: true, startSolidifierPoller: false })
    ctx.dbRuntime.memory.products.set('prod-fairlife', {
      id: 'prod-fairlife',
      externalId: 'ai:fairlife-2pct',
      source: 'ai_researched',
      householdId: null,
      name: 'Fairlife 2% Ultra-Filtered Milk',
      brand: 'Fairlife',
      category: 'Dairy',
      upc: null,
      imageUrl: null,
      servingSizeText: '1 cup (240 ml)',
      servingWeightGrams: 240,
      servingsPerContainer: 6,
      packageWeightGrams: 1536,
      calories: 120,
      proteinG: 13,
      carbsG: 6,
      fatG: 4.5,
      fiberG: 0,
      sugarG: 6,
      addedSugarG: 0,
      saturatedFatG: 3,
      sodiumMg: 120,
      cholesterolMg: 20,
      micronutrients: {},
      ingredientsText: null,
      ingredientFlags: [],
      novaGroup: 2,
      allergens: [],
      aiResearchNotes: null,
      verified: true,
    })
    ctx.dbRuntime.memory.foodLogs.set('log-quick-jobs', {
      id: 'log-quick-jobs',
      householdId: HH,
      memberId: 'mem-1',
      logDate: '2026-12-13',
      mealSlot: 'breakfast',
      productId: null,
      recipeId: null,
      title: '2 fairlife milk',
      rawInputText: '2 fairlife milk',
      photoUrl: null,
      captureMethod: 'voice',
      enrichmentStatus: 'queued',
      enrichmentNotes: null,
      calibrationJson: null,
      servings: 1,
      grams: null,
      calories: 0,
      proteinG: 0,
      carbsG: 0,
      fatG: 0,
      fiberG: 0,
      addedSugarG: 0,
      sodiumMg: 0,
      loggedAt: new Date(),
      updatedAt: new Date(),
    })
    await ctx.providers.updateAgentConfig('log-solidifier', { providerId: 'unconfigured-solidify', modelId: 'none' })

    const result = await ctx.solidifier.solidify('log-quick-jobs', { allowExternal: false })
    expect(result.ok).toBe(true)
    expect(result.jobId).toBeTruthy()

    const job = await ctx.solidifier.jobs.getAiJob(result.jobId!)
    expect(job?.jobType).toBe('solidify_log')
    expect(job?.status).toBe('completed')
    expect(job?.entityType).toBe('food_log')
    expect(job?.entityId).toBe('log-quick-jobs')
    const labels = job?.stepsJson.map((s) => s.label) ?? []
    expect(labels).toContain('Checking local catalog')
    expect(labels).toContain('Saving Product Card')
    expect(labels.at(-1)).toBe('Verified: 240 kcal')
    expect(job?.resultJson?.productId).toBe('prod-fairlife')

    // Jobs sub-router (mounted by app.ts at /api/jobs)
    const router = createJobsRouter({ jobs: ctx.solidifier.jobs, solidifier: ctx.solidifier })
    const listRes = await router.request(`/?householdId=${HH}`)
    expect(listRes.status).toBe(200)
    const list = (await listRes.json()) as { ok: boolean; jobs: Array<{ id: string; status: string }> }
    expect(list.jobs.some((j) => j.id === result.jobId)).toBe(true)

    const detail = await router.request(`/${result.jobId}`)
    expect(detail.status).toBe(200)

    const retry = await router.request(`/${result.jobId}/retry`, { method: 'POST' })
    expect(retry.status).toBe(200)
    // Retry re-queues the food log and re-runs on the SAME job row
    await new Promise((r) => setTimeout(r, 30))
    const after = await ctx.solidifier.jobs.getAiJob(result.jobId!)
    expect(after?.attempts).toBeGreaterThanOrEqual(2)

    const bad = await router.request('/', { method: 'POST', body: JSON.stringify({}) })
    expect(bad.status).toBe(400)
  })
})
