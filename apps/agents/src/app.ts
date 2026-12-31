import { timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { foodLogs } from '@meal-plan/db'
import {
  AGENT_EFFORTS,
  AGENT_ROSTER,
  AGENT_SPEEDS,
  clampEffort,
  type AgentSessionOverrides,
} from '@meal-plan/ai'
import type { SecretScope } from '@meal-plan/ai/secrets'
import { BrowserServiceClient } from '@meal-plan/crawler'
import {
  DietaryInstructionsSchema,
  DinnerwareProfileSchema,
  ScaleReferenceKindSchema,
  compileStructuredDietaryInstructions,
  estimateFoodMacros,
  extractConditionTermsFromAllergies,
  isNaturallyZeroCalorieFood,
  mergeDietaryInstructions,
  type DiabetesProfile,
  type DietaryInstructions,
} from '@meal-plan/domain'
import { createRecipeCanonicalizer } from './canonicalizer'
import { createAgentDbRuntime, isUuid, type InMemoryAgentStore } from './db'
import { createAgentDocsManager } from './docs'
import { createJobsRouter } from './jobs'
import { createOAuthManager, type OAuthManagerOptions } from './oauth'
import { createProviderManager, getAgentsApiToken, parseProviderScope, type ProviderManagerOptions } from './providers'
import { createRecipeHunter, type RecipeHunterDependencies } from './recipe-hunter'
import { createAgentRunner, type AgentTurnAttachment } from './runner'
import { createLogSolidifier } from './solidifier'
import { createSseResponse } from './sse'
import { createLocalStoreMatcher, type LocalStoreMatcherDependencies } from './store-matcher'
import { createVisionAnalyzer } from './vision'
import { createVoiceService } from './voice'

export interface CreateAgentsAppOptions {
  databaseUrl?: string
  disableDb?: boolean
  disableMeili?: boolean
  docsDir?: string
  sourceDocsOverride?: Record<string, string>
  memoryStore?: InMemoryAgentStore
  browserClient?: BrowserServiceClient
  oauthOptions?: OAuthManagerOptions
  /** Provider manager overrides (e.g. fetch used for background live model discovery in tests). */
  providerOptions?: ProviderManagerOptions
  hunterOptions?: Partial<Omit<RecipeHunterDependencies, 'dbRuntime' | 'providers' | 'jobs'>>
  storeMatcherOptions?: Partial<Omit<LocalStoreMatcherDependencies, 'dbRuntime' | 'providers' | 'runner' | 'jobs'>>
  startSolidifierPoller?: boolean
  solidifierPollIntervalMs?: number
}

const AgentConfigPatchSchema = z.object({
  providerId: z.string().trim().optional(),
  modelId: z.string().trim().optional(),
  effort: z.enum(AGENT_EFFORTS).optional(),
  speed: z.enum(AGENT_SPEEDS).optional(),
  decisionProviderId: z.string().nullable().optional(),
  decisionModelId: z.string().nullable().optional(),
  enabledTools: z.record(z.string(), z.boolean()).optional(),
})

const TurnBodySchema = z.object({
  conversationId: z.string().optional(),
  householdId: z.string().optional(),
  userId: z.string().nullable().optional(),
  scope: z.string().optional(),
  memberId: z.string().optional(),
  timeZone: z.string().max(100).optional(),
  timezone: z.string().max(100).optional(),
  message: z.string().min(1),
  attachments: z
    .array(
      z.object({
        type: z.enum(['image', 'file']).optional(),
        mimeType: z.string().min(1),
        data: z.string().optional(),
        imageBase64: z.string().optional(),
        filename: z.string().optional(),
      }),
    )
    .optional(),
  sessionOverrides: z.record(z.string(), z.unknown()).optional(),
  conversationKind: z.enum(['user_chat', 'background_job']).optional(),
  visibility: z.enum(['private', 'household']).optional(),
  userMessageAlreadyPersisted: z.boolean().optional(),
  userMessageId: z.string().uuid().nullable().optional(),
  senderUserId: z.string().nullable().optional(),
  senderMemberId: z.string().nullable().optional(),
  senderDisplayName: z.string().max(120).nullable().optional(),
  voiceMode: z.boolean().optional(),
  maxSteps: z.number().int().min(1).max(12).optional(),
  allowedTools: z.array(z.string().min(1)).max(64).optional(),
})

const AnalyzeMealBodySchema = z.object({
  imageBase64: z.string().min(1),
  mimeType: z.string().min(1).default('image/jpeg'),
  householdId: z.string().optional(),
  scope: z.string().optional(),
  dinnerwareId: z.string().optional(),
  dinnerwareProfile: DinnerwareProfileSchema.optional(),
  scaleReference: ScaleReferenceKindSchema.optional(),
  notes: z.string().optional(),
  imageAspectRatio: z.number().positive().optional(),
  sessionOverrides: z.record(z.string(), z.unknown()).optional(),
})

const CanonicalizeRecipeBodySchema = z.object({
  recipeId: z.string().min(1),
  householdId: z.string().min(1),
  scope: z.string().optional(),
  stream: z.boolean().optional(),
})

const RecipeHuntBodySchema = z.object({
  query: z.string().trim().min(1).max(300),
  householdId: z.string().nullable().optional(),
  memberId: z.string().nullable().optional(),
  targetCount: z.number().int().min(1).max(12).optional(),
  usePantry: z.boolean().optional(),
  maxMinutes: z.number().int().min(5).max(300).nullable().optional(),
  maxCalories: z.number().int().min(50).max(3000).nullable().optional(),
  minProteinG: z.number().min(0).max(200).nullable().optional(),
  dietaryTags: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  equipment: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
  excludeAllergens: z.array(z.string().trim().min(1).max(60)).max(12).optional(),
})

const MatchRecipeStoresBodySchema = z.object({
  householdId: z.string().min(1),
  memberId: z.string().nullable().optional(),
  force: z.boolean().optional(),
  allowResearch: z.boolean().optional(),
  maxResearchItems: z.number().int().min(0).max(12).optional(),
  streamDeadlineMs: z.number().int().min(1000).max(180_000).optional(),
  stream: z.boolean().optional(),
  background: z.boolean().optional(),
})

function tryParseScope(raw: unknown): { ok: true; scope?: SecretScope } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, scope: undefined }
  if (typeof raw !== 'string') return { ok: false, error: 'Invalid scope value' }
  try {
    return { ok: true, scope: parseProviderScope(raw) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid scope' }
  }
}

function resolveHttpScope(
  bodyScope: unknown,
  queryScope: unknown,
): { ok: true; scope?: SecretScope } | { ok: false; error: string } {
  if (queryScope !== undefined) {
    const q = tryParseScope(queryScope)
    if (!q.ok) return q
  }
  if (bodyScope !== undefined && bodyScope !== null) {
    return tryParseScope(bodyScope)
  }
  return tryParseScope(queryScope)
}

function extractDocIdFromPath(reqPath: string): string {
  const raw = reqPath.replace(/^\/api\/docs\/?/, '').replace(/\/+$/, '')
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export function createAgentsApp(options?: CreateAgentsAppOptions) {
  const dbRuntime = createAgentDbRuntime({
    databaseUrl: options?.databaseUrl,
    disableDb: options?.disableDb,
    disableMeili: options?.disableMeili,
    memoryStore: options?.memoryStore,
  })
  const docsManager = createAgentDocsManager(dbRuntime, {
    docsDir: options?.docsDir,
    sourceDocsOverride: options?.sourceDocsOverride,
  })
  const providers = createProviderManager(dbRuntime, {
    ...(options?.providerOptions ?? {}),
    // OAuth flows injected for the sign-in manager are reused for token refresh in resolveChatExecution.
    oauthFlows: { ...(options?.providerOptions?.oauthFlows ?? {}), ...(options?.oauthOptions?.flows ?? {}) },
  })
  const oauthManager = createOAuthManager(providers, options?.oauthOptions)
  const browserClient = options?.browserClient ?? new BrowserServiceClient()
  const runner = createAgentRunner({ dbRuntime, docsManager, providers, browserClient })
  const solidifier = createLogSolidifier({ dbRuntime, providers, runner, browserClient })
  const canonicalizer = createRecipeCanonicalizer({ dbRuntime, providers, docsManager })
  const recipeHunter = createRecipeHunter({
    dbRuntime,
    providers,
    jobs: solidifier.jobs,
    ...(options?.hunterOptions ?? {}),
  })
  const storeMatcher = createLocalStoreMatcher({
    dbRuntime,
    providers,
    runner,
    jobs: solidifier.jobs,
    ...(options?.storeMatcherOptions ?? {}),
  })
  runner.setRuntimeToolDeps?.({
    jobs: solidifier.jobs,
    canonicalizer,
    hunter: recipeHunter,
    storeMatcher,
    enqueueSolidify: solidifier.enqueue,
  })
  const visionAnalyzer = createVisionAnalyzer({ dbRuntime, providers, runner, browserClient })
  const voiceService = createVoiceService({
    providers,
    docsManager,
    runner,
    dbRuntime,
    browserClient,
    enqueueSolidify: solidifier.enqueue,
  })

  // Register unified retry handlers across background pipelines
  solidifier.jobs.registerRetryHandler('match_recipe_stores', async (job) => {
    const recipeId = job.entityId ?? (typeof job.payloadJson.recipeId === 'string' ? job.payloadJson.recipeId : null)
    const householdId = job.householdId ?? (typeof job.payloadJson.householdId === 'string' ? job.payloadJson.householdId : null)
    if (!recipeId || !householdId) throw new Error('Job is missing linked recipeId or householdId')
    void storeMatcher.matchRecipe({
      recipeId,
      householdId,
      memberId: job.memberId,
      force: Boolean(job.payloadJson.force),
      allowResearch: job.payloadJson.allowResearch !== false,
      backgroundStep2: true,
    })
  })

  solidifier.jobs.registerRetryHandler('promote_recipe', async (job) => {
    const recipeId = job.entityId ?? (typeof job.payloadJson.recipeId === 'string' ? job.payloadJson.recipeId : null)
    const householdId = job.householdId ?? (typeof job.payloadJson.householdId === 'string' ? job.payloadJson.householdId : null)
    if (!recipeId || !householdId) throw new Error('Job is missing linked recipeId or householdId')
    await solidifier.jobs.startAiJob(job.id, 'Re-analyzing recipe promotion')
    const res = await canonicalizer.analyzePromotion({
      recipeId,
      householdId,
      scope: isUuid(householdId) ? parseProviderScope(`household:${householdId}`) : 'site',
    })
    if (!res.ok) {
      await solidifier.jobs.failAiJob(job.id, res.error)
      return
    }
    await solidifier.jobs.completeAiJob(job.id, {
      summary: `Promotion analysis ready (${res.recommendedAction}: ${res.globalPreview.canonicalTitle}).`,
      finalStep: 'Promotion analysis ready',
      result: {
        recipeId,
        verdict: res.verdict,
        recommendedAction: res.recommendedAction,
        canonicalTitle: res.globalPreview.canonicalTitle,
      },
      entityType: 'recipe',
      entityId: recipeId,
    })
  })

  if (options?.startSolidifierPoller) {
    solidifier.startPoller(options.solidifierPollIntervalMs ?? 15_000)
  }

  const app = new Hono()

  const allowedCorsOrigins = new Set(
    [
      process.env.WEB_ORIGIN,
      process.env.APP_URL,
      process.env.CORS_ALLOWED_ORIGINS?.split(',').map((s) => s.trim()),
    ]
      .flat()
      .filter((v): v is string => typeof v === 'string' && v.length > 0),
  )

  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (!origin) return ''
        if (allowedCorsOrigins.has(origin)) return origin
        if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return origin
        if (/^https:\/\/[a-z0-9.-]+\.home\.lab(:\d+)?$/i.test(origin)) return origin
        return ''
      },
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-Timezone'],
    }),
  )

  app.use('/api/*', async (c, next) => {
    const expectedToken = getAgentsApiToken()
    if (!expectedToken) {
      if (process.env.NODE_ENV === 'production' && process.env.npm_lifecycle_event !== 'build') {
        return c.json({ error: 'Service misconfigured: AGENTS_API_TOKEN is required in production' }, 503)
      }
      return await next()
    }
    const authHeader = c.req.header('authorization') ?? ''
    const match = authHeader.match(/^Bearer\s+(.+)$/i)
    const provided = match?.[1]?.trim() ?? ''
    const expectedBuf = Buffer.from(expectedToken, 'utf8')
    const providedBuf = Buffer.from(provided, 'utf8')
    const valid =
      providedBuf.length === expectedBuf.length &&
      expectedBuf.length > 0 &&
      timingSafeEqual(providedBuf, expectedBuf)
    if (!valid) {
      return c.json({ error: 'Unauthorized: invalid or missing service bearer token' }, 401)
    }
    return await next()
  })

  app.onError((err, c) => {
    const message = err instanceof Error ? err.message : String(err)
    return c.json({ ok: false, error: message }, 500)
  })

  /* ==========================================================================
   * HEALTH & AGENT CONFIGS
   * ========================================================================== */

  app.get('/health', (c) =>
    c.json({
      ok: true,
      agents: AGENT_ROSTER.length,
      docs: docsManager.sourceCount,
      queueDepth: solidifier.getQueueDepth(),
    }),
  )

  app.route('/api/jobs', createJobsRouter({ jobs: solidifier.jobs, solidifier, storeMatcher }))

  app.get('/api/agents', async (c) => {
    const agents = await providers.listAgents()
    return c.json({ ok: true, agents })
  })

  app.put('/api/agents/:agentId', async (c) => {
    const agentId = c.req.param('agentId')
    const raw = await c.req.json().catch(() => null)
    const parsed = AgentConfigPatchSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400)
    }

    try {
      const updated = await providers.updateAgentConfig(agentId, parsed.data)
      if (!updated) {
        return c.json({ ok: false, error: `Unknown agentId: ${agentId}` }, 404)
      }
      return c.json({ ok: true, agent: updated })
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400)
    }
  })

  /* ==========================================================================
   * MARKDOWN AGENT & TOOL DOCS (3-LAYER OVERLAYS)
   * ========================================================================== */

  app.get('/api/docs', async (c) => {
    const docs = await docsManager.listDocs()
    return c.json({ ok: true, docs })
  })

  app.get('/api/docs/*', async (c) => {
    const docId = extractDocIdFromPath(c.req.path)
    const doc = await docsManager.getDoc(docId)
    if (!doc) {
      return c.json({ ok: false, error: `Unknown agent doc: ${docId}` }, 404)
    }
    return c.json({ ok: true, ...doc })
  })

  app.put('/api/docs/*', async (c) => {
    const docId = extractDocIdFromPath(c.req.path)
    const body = (await c.req.json().catch(() => null)) as {
      markdownContent?: unknown
      updatedByUserId?: string | null
    } | null
    if (!body || typeof body.markdownContent !== 'string') {
      return c.json({ ok: false, error: 'markdownContent (string) is required' }, 400)
    }

    const updated = await docsManager.saveOverride(docId, body.markdownContent, body.updatedByUserId)
    if (!updated) {
      return c.json({ ok: false, error: `Unknown agent doc: ${docId}` }, 404)
    }
    return c.json({ ok: true, ...updated })
  })

  app.delete('/api/docs/*', async (c) => {
    const docId = extractDocIdFromPath(c.req.path)
    const reset = await docsManager.deleteOverride(docId)
    if (!reset) {
      return c.json({ ok: false, error: `Unknown agent doc: ${docId}` }, 404)
    }
    return c.json({ ok: true, ...reset })
  })

  /* ==========================================================================
   * MULTI-STEP AGENT TURN EXECUTION
   * ========================================================================== */

  app.post('/api/agents/:agentId/turn', async (c) => {
    const agentId = c.req.param('agentId')
    if (!AGENT_ROSTER.some((a) => a.id === agentId)) {
      return c.json({ ok: false, error: `Unknown agentId: ${agentId}` }, 404)
    }

    const raw = await c.req.json().catch(() => null)
    const parsed = TurnBodySchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400)
    }

    const scopeCheck = resolveHttpScope(parsed.data.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }
    const normalizedAgentId = agentId.trim().toLowerCase()
    if (normalizedAgentId === 'product-researcher' && scopeCheck.scope && scopeCheck.scope !== 'site') {
      return c.json({ ok: false, error: 'Product Researcher cannot run under a household scope.' }, 400)
    }
    if (
      normalizedAgentId !== 'product-researcher' &&
      !scopeCheck.scope &&
      parsed.data.householdId !== undefined &&
      parsed.data.householdId !== '' &&
      !isUuid(parsed.data.householdId)
    ) {
      return c.json({ ok: false, error: 'Invalid householdId: expected a UUID when scope is omitted.' }, 400)
    }

    const result = await runner.runTurn({
      agentId,
      conversationId: parsed.data.conversationId,
      householdId: parsed.data.householdId,
      userId: parsed.data.userId ?? null,
      scope: scopeCheck.scope,
      memberId: parsed.data.memberId,
      timeZone: parsed.data.timeZone ?? parsed.data.timezone ?? c.req.header('x-timezone') ?? undefined,
      message: parsed.data.message,
      attachments: parsed.data.attachments as AgentTurnAttachment[] | undefined,
      sessionOverrides: parsed.data.sessionOverrides as AgentSessionOverrides | undefined,
      conversationKind: parsed.data.conversationKind,
      visibility: parsed.data.visibility,
      userMessageAlreadyPersisted: parsed.data.userMessageAlreadyPersisted,
      userMessageId: parsed.data.userMessageId ?? null,
      senderUserId: parsed.data.senderUserId ?? null,
      senderMemberId: parsed.data.senderMemberId ?? null,
      senderDisplayName: parsed.data.senderDisplayName ?? null,
      voiceMode: parsed.data.voiceMode,
      maxSteps: parsed.data.maxSteps,
      allowedTools: parsed.data.allowedTools,
    })

    const status = result.httpStatus && result.httpStatus >= 400 ? result.httpStatus : 200
    return c.json(result, status as ContentfulStatusCode)
  })

  app.post('/api/agents/:agentId/turn/stream', async (c) => {
    const agentId = c.req.param('agentId')
    if (!AGENT_ROSTER.some((a) => a.id === agentId)) {
      return c.json({ ok: false, error: `Unknown agent: ${agentId}` }, 404)
    }

    const raw = await c.req.json().catch(() => null)
    const parsed = TurnBodySchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400)
    }

    const scopeCheck = resolveHttpScope(parsed.data.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }
    const normalizedAgentId = agentId.trim().toLowerCase()
    if (normalizedAgentId === 'product-researcher' && scopeCheck.scope && scopeCheck.scope !== 'site') {
      return c.json({ ok: false, error: 'Product Researcher cannot run under a household scope.' }, 400)
    }

    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false
        const enqueue = (chunk: string) => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(chunk))
          } catch {
            closed = true
          }
        }
        const send = (event: string, data: unknown) => {
          enqueue(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        }
        const heartbeat = setInterval(() => enqueue(': keepalive\n\n'), 2500)

        try {
          const result = await runner.runTurn({
            agentId,
            conversationId: parsed.data.conversationId,
            householdId: parsed.data.householdId,
            userId: parsed.data.userId ?? null,
            scope: scopeCheck.scope,
            memberId: parsed.data.memberId,
            timeZone: parsed.data.timeZone ?? parsed.data.timezone ?? c.req.header('x-timezone') ?? undefined,
            message: parsed.data.message,
            attachments: parsed.data.attachments as AgentTurnAttachment[] | undefined,
            sessionOverrides: parsed.data.sessionOverrides as AgentSessionOverrides | undefined,
            conversationKind: parsed.data.conversationKind,
      visibility: parsed.data.visibility,
            userMessageAlreadyPersisted: parsed.data.userMessageAlreadyPersisted,
            userMessageId: parsed.data.userMessageId ?? null,
            senderUserId: parsed.data.senderUserId ?? null,
            senderMemberId: parsed.data.senderMemberId ?? null,
            senderDisplayName: parsed.data.senderDisplayName ?? null,
            voiceMode: parsed.data.voiceMode,
            maxSteps: parsed.data.maxSteps,
            allowedTools: parsed.data.allowedTools,
            onEvent: (ev) => send(ev.type, ev),
          })
          send('done', result)
        } catch (err) {
          send('error', { message: err instanceof Error ? err.message : String(err) })
        } finally {
          clearInterval(heartbeat)
          if (!closed) {
            closed = true
            try {
              controller.close()
            } catch {
              // ignore
            }
          }
        }
      },
    })

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    })
  })

  /* ==========================================================================
   * ASYNC RESEARCH & SOLIDIFY QUEUE
   * ========================================================================== */

  app.post('/api/solidify/:logId', async (c) => {
    const logId = c.req.param('logId')
    const body = (await c.req.json().catch(() => ({}))) as {
      background?: boolean
      allowExternal?: boolean
      forceReset?: boolean
      jobId?: string
      householdId?: string
      memberId?: string
      title?: string
      scope?: string
      sessionOverrides?: AgentSessionOverrides
    }
    const scopeCheck = resolveHttpScope(body.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }
    const background = body.background === true || c.req.query('background') === 'true'
    const forceReset = Boolean(body.forceReset)

    if (background) {
      let jobId: string | null = typeof body.jobId === 'string' && body.jobId.trim() ? body.jobId.trim() : null
      if (!jobId) {
        const existingJob = await solidifier.jobs
          .findActiveJobForEntity('food_log', logId, 'solidify_log')
          .catch(() => null)
        if (existingJob) {
          jobId = existingJob.id
        } else {
          let readableLabel = typeof body.title === 'string' ? body.title.trim().slice(0, 80) : ''
          if (!readableLabel && isUuid(logId)) {
            readableLabel = await dbRuntime.runSafe<string>(
              async (db) => {
                const [row] = await db
                  .select({ title: foodLogs.title, rawInputText: foodLogs.rawInputText })
                  .from(foodLogs)
                  .where(eq(foodLogs.id, logId))
                  .limit(1)
                return (row?.rawInputText || row?.title || '').trim().slice(0, 80)
              },
              () => {
                const mem = dbRuntime.memory.foodLogs.get(logId)
                return (mem?.rawInputText || mem?.title || '').trim().slice(0, 80)
              },
            )
          }
          const created = await solidifier.jobs
            .createAiJob({
              householdId: body.householdId ?? null,
              memberId: body.memberId ?? null,
              jobType: 'solidify_log',
              title: readableLabel ? `Researching "${readableLabel}"` : 'Researching your meal',
              status: 'queued',
              payload: {
                logId,
                forceReset,
                ...(scopeCheck.scope ? { scope: scopeCheck.scope } : {}),
              },
              entityType: 'food_log',
              entityId: logId,
              dedupeByEntity: true,
            })
            .catch(() => null)
          jobId = created?.id ?? null
        }
      }

      solidifier.enqueue(logId, scopeCheck.scope, { forceReset })
      return c.json(
        {
          ok: true,
          logId,
          jobId,
          status: 'queued',
          queueDepth: solidifier.getQueueDepth(),
        },
        202,
      )
    }

    const result = await solidifier.solidify(logId, {
      allowExternal: body.allowExternal,
      sessionOverrides: body.sessionOverrides,
      scope: scopeCheck.scope,
      forceReset,
    })
    if (result.status === 'not_found') {
      return c.json(result, 404)
    }
    return c.json(result)
  })

  /* ==========================================================================
   * COOKBOOKS & RECIPES AI PIPELINES (CANONICALIZER, HUNTER, STORE MATCHER)
   * ========================================================================== */

  app.post('/api/recipes/canonicalize', async (c) => {
    const raw = await c.req.json().catch(() => null)
    const parsed = CanonicalizeRecipeBodySchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400)
    }

    const scopeCheck = resolveHttpScope(parsed.data.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }

    const wantStream = parsed.data.stream === true || c.req.query('stream') === 'true'
    if (wantStream) {
      return createSseResponse(
        async (writer) => {
          try {
            const res = await canonicalizer.analyzePromotion({
              recipeId: parsed.data.recipeId,
              householdId: parsed.data.householdId,
              scope: scopeCheck.scope,
              signal: writer.signal,
              onEvent: (ev) => {
                if (ev.type === 'analysis') {
                  writer.send('analysis', ev.result)
                } else {
                  writer.send(ev.type, ev)
                }
              },
            })
            if (!res.ok) {
              writer.send('error', { status: res.status, message: res.error })
            } else {
              writer.send('done', { ok: true, analysis: res })
            }
          } finally {
            writer.close()
          }
        },
        { signal: c.req.raw.signal, keepaliveMs: 10_000 },
      )
    }

    const res = await canonicalizer.analyzePromotion({
      recipeId: parsed.data.recipeId,
      householdId: parsed.data.householdId,
      scope: scopeCheck.scope,
      signal: c.req.raw.signal,
    })
    if (!res.ok) {
      const code = (res.status === 404 ? 404 : res.status === 400 ? 400 : 500) as 400 | 404 | 500
      return c.json({ ok: false, error: res.error }, code)
    }
    return c.json({ ...res, analysis: res })
  })

  app.post('/api/recipes/hunt/stream', async (c) => {
    const raw = await c.req.json().catch(() => null)
    const parsed = RecipeHuntBodySchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400)
    }

    return createSseResponse(
      async (writer) => {
        try {
          await recipeHunter.hunt({
            ...parsed.data,
            signal: writer.signal,
            onEvent: (ev) => {
              writer.send(ev.type, ev)
            },
          })
        } finally {
          writer.close()
        }
      },
      { signal: c.req.raw.signal, keepaliveMs: 10_000 },
    )
  })

  app.post('/api/recipes/:id/match-stores', async (c) => {
    const recipeId = c.req.param('id')
    const raw = await c.req.json().catch(() => null)
    const parsed = MatchRecipeStoresBodySchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400)
    }

    const wantStream = parsed.data.stream === true || c.req.query('stream') === 'true'
    const background = parsed.data.background === true || c.req.query('background') === 'true'

    if (wantStream) {
      return createSseResponse(
        async (writer) => {
          try {
            const res = await storeMatcher.matchRecipe({
              recipeId,
              householdId: parsed.data.householdId,
              memberId: parsed.data.memberId ?? null,
              force: parsed.data.force,
              allowResearch: parsed.data.allowResearch,
              maxResearchItems: parsed.data.maxResearchItems,
              streamDeadlineMs: parsed.data.streamDeadlineMs,
              signal: writer.signal,
              onEvent: (ev) => {
                writer.send(ev.type, ev)
              },
            })
            if (!res.ok) {
              writer.send('error', { status: res.status, message: res.error })
            }
          } finally {
            writer.close()
          }
        },
        { signal: c.req.raw.signal, keepaliveMs: 10_000 },
      )
    }

    if (background) {
      const res = await storeMatcher.matchRecipe({
        recipeId,
        householdId: parsed.data.householdId,
        memberId: parsed.data.memberId ?? null,
        force: parsed.data.force,
        allowResearch: parsed.data.allowResearch,
        maxResearchItems: parsed.data.maxResearchItems,
        backgroundStep2: true,
      })
      if (!res.ok) {
        const code = (res.status === 404 ? 404 : res.status === 400 ? 400 : 500) as 400 | 404 | 500
        return c.json({ ok: false, error: res.error }, code)
      }
      const jobRecord = res.jobId ? await solidifier.jobs.getAiJob(res.jobId).catch(() => null) : null
      return c.json(
        {
          ok: true,
          recipeId,
          jobId: res.jobId,
          job: jobRecord
            ? {
                ...jobRecord,
                createdAt: jobRecord.createdAt.toISOString(),
                startedAt: jobRecord.startedAt?.toISOString() ?? null,
                completedAt: jobRecord.completedAt?.toISOString() ?? null,
                updatedAt: jobRecord.updatedAt.toISOString(),
              }
            : null,
          status: res.handedOffToBackground ? 'queued' : 'completed',
          result: res,
        },
        202,
      )
    }

    const res = await storeMatcher.matchRecipe({
      recipeId,
      householdId: parsed.data.householdId,
      memberId: parsed.data.memberId ?? null,
      force: parsed.data.force,
      allowResearch: parsed.data.allowResearch,
      maxResearchItems: parsed.data.maxResearchItems,
      signal: c.req.raw.signal,
    })
    if (!res.ok) {
      const code = (res.status === 404 ? 404 : res.status === 400 ? 400 : 500) as 400 | 404 | 500
      return c.json({ ok: false, error: res.error }, code)
    }
    return c.json(res)
  })

  /* ==========================================================================
   * CALIBRATED MEAL PHOTO VISION ANALYSIS
   * ========================================================================== */

  app.post('/api/vision/analyze-meal', async (c) => {
    const raw = await c.req.json().catch(() => null)
    const parsed = AnalyzeMealBodySchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, 400)
    }

    const scopeCheck = resolveHttpScope(parsed.data.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }
    if (
      !scopeCheck.scope &&
      parsed.data.householdId !== undefined &&
      parsed.data.householdId !== '' &&
      !isUuid(parsed.data.householdId)
    ) {
      return c.json({ ok: false, error: 'Invalid householdId: expected a UUID when scope is omitted.' }, 400)
    }

    const result = await visionAnalyzer.analyzeMeal({
      imageBase64: parsed.data.imageBase64,
      mimeType: parsed.data.mimeType,
      householdId: parsed.data.householdId,
      scope: scopeCheck.scope,
      dinnerwareId: parsed.data.dinnerwareId,
      dinnerwareProfile: parsed.data.dinnerwareProfile,
      scaleReference: parsed.data.scaleReference,
      notes: parsed.data.notes,
      imageAspectRatio: parsed.data.imageAspectRatio,
      sessionOverrides: parsed.data.sessionOverrides as AgentSessionOverrides | undefined,
    })

    return c.json(result)
  })

  /* ==========================================================================
   * HEADLESS OAUTH: device-code (xAI & OpenAI Codex) + PKCE/DPoP loopback with
   * manual callback paste (Google AI Ultra plan)
   * ========================================================================== */

  const oauthHttpCode = (res: { ok: boolean; error?: string; httpStatus?: number }) =>
    (!res.ok && res.httpStatus ? res.httpStatus : !res.ok && res.error?.includes('Unsupported') ? 400 : 200) as
      | 200
      | 400
      | 409

  app.post('/api/oauth/:providerId/start', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { scope?: string } | null
    const scopeCheck = resolveHttpScope(body?.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }
    const res = await oauthManager.start(c.req.param('providerId'), scopeCheck.scope)
    return c.json({ ...res, ...res.status }, oauthHttpCode(res))
  })

  app.get('/api/oauth/:providerId/status', async (c) => {
    const scopeCheck = tryParseScope(c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }
    const res = await oauthManager.status(c.req.param('providerId'), scopeCheck.scope)
    return c.json({ ...res, ...res.status }, oauthHttpCode(res))
  })

  /** Remote/LAN sign-in: paste the final localhost callback URL (or bare code) from the browser. */
  app.post('/api/oauth/:providerId/input', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as
      | { scope?: string; input?: unknown; callbackUrl?: unknown; code?: unknown }
      | null
    const scopeCheck = resolveHttpScope(body?.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }
    const raw = [body?.input, body?.callbackUrl, body?.code].find(
      (v): v is string => typeof v === 'string' && v.trim().length > 0,
    )
    const res = await oauthManager.submitInput(c.req.param('providerId'), raw ?? '', scopeCheck.scope)
    return c.json({ ...res, ...res.status }, oauthHttpCode(res))
  })

  app.post('/api/oauth/:providerId/cancel', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { scope?: string } | null
    const scopeCheck = resolveHttpScope(body?.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }
    const res = await oauthManager.cancel(c.req.param('providerId'), scopeCheck.scope)
    return c.json({ ...res, ...res.status }, oauthHttpCode(res))
  })

  app.post('/api/oauth/:providerId/signout', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { scope?: string } | null
    const scopeCheck = resolveHttpScope(body?.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }
    const res = await oauthManager.signout(c.req.param('providerId'), scopeCheck.scope)
    return c.json({ ...res, ...res.status }, oauthHttpCode(res))
  })

  app.post('/api/oauth/:providerId/refresh', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { scope?: string } | null
    const scopeCheck = resolveHttpScope(body?.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }
    const res = await providers.refreshOAuthToken(c.req.param('providerId'), scopeCheck.scope)
    return c.json(res, res.ok ? 200 : 400)
  })

  /* ==========================================================================
   * VOICE LANES: STT, TTS & REALTIME/MODULAR VOICE SESSIONS
   * ========================================================================== */

  app.post('/api/ai/transcribe', async (c) => {
    const form = await c.req.formData().catch(() => null)
    if (!form) {
      return c.json({ ok: false, fallbackBrowser: true, error: 'Expected multipart/form-data with audio file' }, 400)
    }
    const audioField = form.get('audio')
    if (!(audioField instanceof File)) {
      return c.json({ ok: false, fallbackBrowser: true, error: 'Missing multipart "audio" file field' }, 400)
    }

    const scopeCheck = resolveHttpScope(form.get('scope') ?? undefined, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, fallbackBrowser: true, error: scopeCheck.error }, 400)
    }

    const bytes = new Uint8Array(await audioField.arrayBuffer())
    const providerId = typeof form.get('providerId') === 'string' ? String(form.get('providerId')) : undefined
    const model = typeof form.get('model') === 'string' ? String(form.get('model')) : undefined
    const language = typeof form.get('language') === 'string' ? String(form.get('language')) : undefined
    const householdId = typeof form.get('householdId') === 'string' ? String(form.get('householdId')) : undefined
    if (!scopeCheck.scope && householdId !== undefined && householdId !== '' && !isUuid(householdId)) {
      return c.json(
        { ok: false, fallbackBrowser: true, error: 'Invalid householdId: expected a UUID when scope is omitted.' },
        400,
      )
    }
    const rawPrompt = form.get('prompt') ?? form.get('vocabularyPrompt')
    const vocabularyPrompt = typeof rawPrompt === 'string' ? rawPrompt : undefined

    const result = await voiceService.handleTranscribe({
      audio: bytes,
      mimeType: audioField.type || 'audio/webm',
      filename: audioField.name || 'recording.webm',
      providerId,
      model,
      language,
      vocabularyPrompt,
      householdId,
      scope: scopeCheck.scope,
    })

    return c.json(result)
  })

  app.post('/api/ai/speak', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      text?: unknown
      providerId?: string
      voice?: string
      model?: string
      householdId?: string
      scope?: string
    } | null
    if (!body || typeof body.text !== 'string' || !body.text.trim()) {
      return c.json({ ok: false, error: 'text (non-empty string) is required' }, 400)
    }

    const scopeCheck = resolveHttpScope(body.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }
    if (
      !scopeCheck.scope &&
      body.householdId !== undefined &&
      body.householdId !== '' &&
      !isUuid(body.householdId)
    ) {
      return c.json({ ok: false, error: 'Invalid householdId: expected a UUID when scope is omitted.' }, 400)
    }

    const result = await voiceService.handleSpeak({
      text: body.text.trim(),
      providerId: body.providerId,
      voice: body.voice,
      model: body.model,
      householdId: body.householdId,
      scope: scopeCheck.scope,
    })

    if (!result.ok || !result.audio) {
      return c.json({ ok: false, provider: result.provider, error: result.error ?? 'TTS unavailable' }, 503)
    }

    return new Response(new Uint8Array(result.audio), {
      status: 200,
      headers: {
        'Content-Type': result.mimeType ?? 'audio/mpeg',
        'Cache-Control': 'no-store',
        ...(result.provider ? { 'X-Voice-Provider': result.provider } : {}),
      },
    })
  })

  const EstimateNutritionBodySchema = z.object({
    query: z.string().trim().min(1).max(300),
    quantity: z.number().positive().max(1000).optional(),
    unit: z.string().trim().max(40).nullable().optional(),
    grams: z.number().positive().max(50000).nullable().optional(),
    householdId: z.string().optional(),
    scope: z.string().optional(),
    sessionOverrides: z.record(z.string(), z.unknown()).optional(),
  })

  app.post('/api/estimate-nutrition', async (c) => {
    const raw = await c.req.json().catch(() => null)
    const parsedBody = EstimateNutritionBodySchema.safeParse(raw)
    if (!parsedBody.success) {
      return c.json({ ok: false, error: parsedBody.error.issues[0]?.message ?? 'Invalid request' }, 400)
    }

    const { query, quantity = 1, unit = 'serving', grams = null } = parsedBody.data
    const scopeCheck = resolveHttpScope(parsedBody.data.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }

    const deterministic = estimateFoodMacros({ name: query, quantity, unit, grams })
    const zeroAllowed = isNaturallyZeroCalorieFood(query)

    const resolvedScope: SecretScope =
      scopeCheck.scope ??
      (isUuid(parsedBody.data.householdId) ? parseProviderScope(`household:${parsedBody.data.householdId}`) : 'site')

    const tryAiEstimate = async (): Promise<(typeof deterministic & { source: 'ai' }) | null> => {
      const cfg = await providers.getAgentConfig('product-researcher').catch(() => null)
      const fallbackProvider = cfg?.providerId?.trim() || ''
      const fallbackModel = cfg?.modelId?.trim() || ''

      // In site scope, an unassigned agent is disabled and must not run.
      if (resolvedScope === 'site' && (!fallbackProvider || !fallbackModel)) {
        return null
      }

      let exec =
        fallbackProvider && fallbackModel
          ? await providers.resolveChatExecution(fallbackProvider, fallbackModel, resolvedScope)
          : null
      if (!exec?.ok && resolvedScope !== 'site' && fallbackProvider && fallbackModel) {
        exec = await providers.resolveChatExecution(fallbackProvider, fallbackModel, 'site')
      }
      if (!exec?.ok && resolvedScope !== 'site') {
        const records = await providers.listProviderRecords('chat', resolvedScope).catch(() => [])
        for (const rec of records) {
          if (!rec.enabled) continue
          const m = rec.configJson?.defaultModel?.trim() || rec.configJson?.modelIds?.[0]?.trim()
          if (!m) continue
          const probe = await providers.resolveChatExecution(rec.id, m, resolvedScope)
          if (probe.ok) {
            exec = probe
            break
          }
        }
      }
      if (!exec?.ok) return null

      const prompt = [
        `Estimate realistic nutrition facts for: "${query}"`,
        `Quantity & unit consumed: ${quantity} ${unit || 'serving'}${grams ? ` (${Math.round(grams)}g)` : ''}.`,
        'If no brand was specified, use the closest widely available everyday grocery brand or standard whole-food/homemade nutrition entry (e.g. Knorr side dish prepared, standard BBQ sauce, skinless cooked chicken breast, cooked white rice).',
        'Return ONLY a compact JSON object with these exact numeric keys:',
        '{ "name": string, "grams": number, "servingSizeText": string, "calories": number, "proteinG": number, "carbsG": number, "fatG": number, "fiberG": number, "sugarG": number, "addedSugarG": number, "saturatedFatG": number, "sodiumMg": number, "note": string }',
      ].join('\n')

      const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 12_000))
      const aiMsg = await Promise.race([
        providers.models
          .completeSimple(
            exec.piModel,
            {
              systemPrompt:
                'You are a fast precision nutrition estimator. Return ONLY valid JSON with non-negative numeric nutrition facts for the exact quantity consumed.',
              messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
            },
            {
              sessionId: `estimate-${Date.now()}`,
              reasoning: clampEffort(exec.supportedEfforts, 'low') === 'off' ? undefined : 'low',
              temperature: 0.1,
              maxTokens: 450,
            },
          )
          .catch(() => null),
        timeoutPromise,
      ])
      if (!aiMsg || aiMsg.stopReason === 'error') return null

      const rawText = aiMsg.content
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
      const fenced = rawText.match(/```json\s*([\s\S]*?)```/i) ?? rawText.match(/```([\s\S]*?)```/)
      const candidateStr = fenced?.[1]?.trim() ?? rawText.slice(rawText.indexOf('{'), rawText.lastIndexOf('}') + 1)
      if (!candidateStr) return null
      try {
        const obj = JSON.parse(candidateStr) as Record<string, unknown>
        const cal = Number(obj.calories)
        if (!Number.isFinite(cal) || cal < 0 || (!zeroAllowed && cal <= 0)) return null
        const pos = (v: unknown, fb = 0) => {
          const n = Number(v)
          return Number.isFinite(n) && n >= 0 ? Math.round(n * 10) / 10 : fb
        }
        return {
          name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : deterministic.name,
          grams: pos(obj.grams, deterministic.grams) || deterministic.grams,
          servingSizeText:
            typeof obj.servingSizeText === 'string' && obj.servingSizeText.trim()
              ? obj.servingSizeText.trim()
              : deterministic.servingSizeText,
          calories: Math.round(cal),
          proteinG: pos(obj.proteinG),
          carbsG: pos(obj.carbsG),
          fatG: pos(obj.fatG),
          fiberG: pos(obj.fiberG),
          sugarG: pos(obj.sugarG),
          addedSugarG: pos(obj.addedSugarG),
          saturatedFatG: pos(obj.saturatedFatG),
          sodiumMg: Math.round(pos(obj.sodiumMg)),
          note:
            typeof obj.note === 'string' && obj.note.trim()
              ? obj.note.trim().slice(0, 140)
              : 'AI nutrition estimate',
          source: 'ai',
        }
      } catch {
        return null
      }
    }

    const aiEstimate = await tryAiEstimate().catch(() => null)
    if (aiEstimate) {
      return c.json({ ok: true, estimate: aiEstimate })
    }
    return c.json({ ok: true, estimate: { ...deterministic, source: 'heuristic' as const } })
  })

  const SynthesizeDietaryInstructionsBodySchema = z.object({
    householdId: z.string().optional(),
    scope: z.string().optional(),
    member: z.object({
      role: z.string().nullable().optional(),
      goalKind: z.string().nullable().optional(),
      birthYear: z.number().int().nullable().optional(),
      isManagedProfile: z.boolean().nullable().optional(),
      dailyCalorieTarget: z.number().nullable().optional(),
      dailyProteinTargetG: z.number().nullable().optional(),
      dailyCarbsTargetG: z.number().nullable().optional(),
      dailyFatTargetG: z.number().nullable().optional(),
      dailyFiberTargetG: z.number().nullable().optional(),
      allergies: z.array(z.string()).nullable().optional(),
      dislikes: z.array(z.string()).nullable().optional(),
      dietaryPreferences: z.array(z.string()).nullable().optional(),
      diabetesProfileJson: z.record(z.string(), z.unknown()).nullable().optional(),
      medicalNotes: z.array(z.string()).nullable().optional(),
    }),
  })

  app.post('/api/agents/synthesize-dietary-instructions', async (c) => {
    const raw = await c.req.json().catch(() => null)
    const parsedBody = SynthesizeDietaryInstructionsBodySchema.safeParse(raw)
    if (!parsedBody.success) {
      return c.json({ ok: false, error: parsedBody.error.issues[0]?.message ?? 'Invalid request' }, 400)
    }

    const scopeCheck = resolveHttpScope(parsedBody.data.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }

    const { member } = parsedBody.data
    const structured = compileStructuredDietaryInstructions({
      ...member,
      diabetesProfileJson: (member.diabetesProfileJson ?? null) as Partial<DiabetesProfile> | null,
    })

    const medicalNotes = (member.medicalNotes ?? [])
      .map((note) => note.trim())
      .filter((note) => note.length > 0)
    const conditionAllergies = extractConditionTermsFromAllergies(member.allergies)
    const freeTextInputs = [...new Set([...medicalNotes, ...conditionAllergies])]

    if (freeTextInputs.length === 0) {
      return c.json({
        ok: true,
        dietaryInstructions: structured,
        synthesizedWithLlm: false,
      })
    }

    const resolvedScope: SecretScope =
      scopeCheck.scope ??
      (isUuid(parsedBody.data.householdId) ? parseProviderScope(`household:${parsedBody.data.householdId}`) : 'site')

    // Never send raw medicalNotes or condition terms to a site-scoped provider.
    if (resolvedScope === 'site') {
      return c.json({
        ok: true,
        dietaryInstructions: structured,
        synthesizedWithLlm: false,
        householdProviderUnavailable: true,
      })
    }

    const trySynthesizeNotes = async (): Promise<DietaryInstructions | null> => {
      const cfg =
        (await providers.getAgentConfig('meal-planner').catch(() => null)) ??
        (await providers.getAgentConfig('kitchen-chat').catch(() => null)) ??
        (await providers.getAgentConfig('product-researcher').catch(() => null))

      let exec =
        cfg?.providerId && cfg?.modelId
          ? await providers.resolveChatExecution(cfg.providerId, cfg.modelId, resolvedScope)
          : { ok: false as const }

      if (!exec.ok) {
        const records = await providers.listProviderRecords('chat', resolvedScope).catch(() => [])
        for (const rec of records) {
          if (!rec.enabled) continue
          const m = rec.configJson?.defaultModel || rec.configJson?.modelIds?.[0]
          if (!m) continue
          const probe = await providers.resolveChatExecution(rec.id, m, resolvedScope)
          if (probe.ok) {
            exec = probe
            break
          }
        }
      }
      if (!exec.ok) return null

      const prompt = [
        'Translate the following free-text notes into strictly condition-free dietary instructions JSON.',
        'Free-text notes:',
        ...freeTextInputs.map((note) => `- ${note}`),
        '',
        'Return ONLY a compact JSON object with this exact shape:',
        '{ "exclusions": string[], "limits": [{ "nutrient": string, "direction": "max" | "min" | "target", "amount": number, "unit": "g" | "mg" | "kcal", "period": "per_meal" | "per_snack" | "per_day" }], "preferences": string[] }',
        'Rules:',
        '- Include ONLY food/ingredient exclusions, numeric nutrient limits, and culinary preferences.',
        '- NEVER name any medical condition, diagnosis, biomarker, clinical term, or medication.',
        '- No prose, no explanations, no extra keys.',
      ].join('\n')

      const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000))
      const aiMsg = await Promise.race([
        providers.models
          .completeSimple(
            exec.piModel,
            {
              systemPrompt:
                'You convert free-text nutrition notes into condition-free culinary exclusions, numeric nutrient limits, and style preferences. Return ONLY valid JSON with no medical condition, diagnosis, or medication names.',
              messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
            },
            {
              sessionId: `dietary-synth-${Date.now()}`,
              reasoning: clampEffort(exec.supportedEfforts, 'low') === 'off' ? undefined : 'low',
              temperature: 0.1,
              maxTokens: 450,
            },
          )
          .catch(() => null),
        timeoutPromise,
      ])
      if (!aiMsg || aiMsg.stopReason === 'error') return null

      const rawText = aiMsg.content
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
      const fenced = rawText.match(/```json\s*([\s\S]*?)```/i) ?? rawText.match(/```([\s\S]*?)```/)
      const startIdx = rawText.indexOf('{')
      const endIdx = rawText.lastIndexOf('}')
      const candidateStr =
        fenced?.[1]?.trim() ?? (startIdx >= 0 && endIdx >= startIdx ? rawText.slice(startIdx, endIdx + 1) : '')
      if (!candidateStr) return null

      try {
        const obj = JSON.parse(candidateStr) as unknown
        const parsed = DietaryInstructionsSchema.safeParse(obj)
        if (!parsed.success) return null
        return mergeDietaryInstructions(structured, parsed.data)
      } catch {
        return null
      }
    }

    const synthesized = await trySynthesizeNotes().catch(() => null)
    if (synthesized) {
      return c.json({
        ok: true,
        dietaryInstructions: synthesized,
        synthesizedWithLlm: true,
      })
    }

    return c.json({
      ok: true,
      dietaryInstructions: structured,
      synthesizedWithLlm: false,
      householdProviderUnavailable: true,
    })
  })

  app.post('/api/ai/voice/session', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      agentId?: string
      mode?: 'realtime' | 'modular'
      providerId?: string
      voice?: string
      householdId?: string
      memberId?: string
      timeZone?: string
      timezone?: string
      scope?: string
    }

    const scopeCheck = resolveHttpScope(body.scope, c.req.query('scope'))
    if (!scopeCheck.ok) {
      return c.json({ ok: false, error: scopeCheck.error }, 400)
    }
    if (
      !scopeCheck.scope &&
      body.householdId !== undefined &&
      body.householdId !== '' &&
      !isUuid(body.householdId)
    ) {
      return c.json(
        { ok: false, configured: false, error: 'Invalid householdId: expected a UUID when scope is omitted.' },
        400,
      )
    }

    const result = await voiceService.handleVoiceSession({
      agentId: body.agentId,
      mode: body.mode,
      providerId: body.providerId,
      voice: body.voice,
      householdId: body.householdId,
      memberId: body.memberId,
      timeZone: body.timeZone ?? body.timezone ?? c.req.header('x-timezone') ?? undefined,
      scope: scopeCheck.scope,
    })

    if (!result.ok) {
      return c.json(result, 503)
    }

    return c.json(result)
  })

  async function close(): Promise<void> {
    solidifier.stopPoller()
    await dbRuntime.close()
  }

  return {
    app,
    dbRuntime,
    docsManager,
    providers,
    oauthManager,
    runner,
    solidifier,
    canonicalizer,
    recipeHunter,
    storeMatcher,
    visionAnalyzer,
    voiceService,
    close,
  }
}
