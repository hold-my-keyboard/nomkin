import { describe, expect, spyOn, test } from 'bun:test'
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
  type OAuthAuth,
  type OAuthCredential,
} from '@earendil-works/pi-ai'
import { AGENT_ROSTER, BUILTIN_CHAT_PROVIDERS } from '@meal-plan/ai'
import { decryptSecret, encryptSecret } from '@meal-plan/ai/secrets'
import { createAgentsApp } from '../src/app'
import { getSecretsMasterKey, parseProviderScope } from '../src/providers'
import { parseQuickCaptureHint } from '../src/solidifier'
import { dispatchTool, type ToolExecutionContext } from '../src/tools'
import { BrowserServiceClient } from '@meal-plan/crawler'

function makeTestApp(extra?: Parameters<typeof createAgentsApp>[0]) {
  return createAgentsApp({
    disableDb: true,
    disableMeili: true,
    startSolidifierPoller: false,
    ...extra,
  })
}

describe('@meal-plan/agents', () => {
  test('GET /health and GET/PUT /api/agents honor Grok defaults and config overrides', async () => {
    const ctx = makeTestApp()
    const healthRes = await ctx.app.request('/health')
    expect(healthRes.status).toBe(200)
    const health = (await healthRes.json()) as { ok: boolean; agents: number; docs: number; queueDepth: number }
    expect(health.ok).toBe(true)
    expect(health.agents).toBe(AGENT_ROSTER.length)
    expect(health.docs).toBe(16)
    expect(health.queueDepth).toBe(0)

    const listRes = await ctx.app.request('/api/agents')
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as {
      ok: boolean
      agents: Array<{ id: string; providerId: string; modelId: string; requiresVision: boolean; hasDbOverride: boolean }>
    }
    expect(listBody.ok).toBe(true)
    expect(listBody.agents.length).toBe(AGENT_ROSTER.length)
    for (const agent of listBody.agents) {
      expect(agent.providerId).toBe('')
      expect(agent.modelId).toBe('')
      expect(agent.hasDbOverride).toBe(false)
    }
    expect(listBody.agents.find((a) => a.id === 'vision-calibrator')?.requiresVision).toBe(true)

    const putRes = await ctx.app.request('/api/agents/meal-planner', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        providerId: 'radiance-local',
        modelId: 'qwen3-32b-rad',
        effort: 'xhigh',
        speed: 'priority',
        decisionProviderId: 'typesafe-jev',
        decisionModelId: 'jev-1',
        enabledTools: { import_recipe_url: false },
      }),
    })
    expect(putRes.status).toBe(200)
    const putBody = (await putRes.json()) as {
      ok: boolean
      agent: {
        providerId: string
        modelId: string
        effort: string
        speed: string
        decisionProviderId: string | null
        enabledTools: Record<string, boolean>
        hasDbOverride: boolean
      }
    }
    expect(putBody.ok).toBe(true)
    expect(putBody.agent.providerId).toBe('radiance-local')

    // Reject assigning non-empty providerId with empty modelId
    const badPut = await ctx.app.request('/api/agents/kitchen-chat', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'google', modelId: '   ' }),
    })
    expect(badPut.status).toBe(400)

    // Unassigning an agent clears stale modelId to ''
    const unassignRes = await ctx.app.request('/api/agents/meal-planner', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: '' }),
    })
    expect(unassignRes.status).toBe(200)
    const unassignBody = (await unassignRes.json()) as { ok: boolean; agent: { providerId: string; modelId: string } }
    expect(unassignBody.agent.providerId).toBe('')
    expect(unassignBody.agent.modelId).toBe('')

    // resolveChatExecution rejects empty modelId even for a configured provider
    const emptyModelExec = await ctx.providers.resolveChatExecution('google', '', 'site')
    expect(emptyModelExec.ok).toBe(false)
    expect(emptyModelExec.error).toContain('No model is configured')
    expect(putBody.agent.modelId).toBe('qwen3-32b-rad')
    expect(putBody.agent.effort).toBe('xhigh')
    expect(putBody.agent.speed).toBe('priority')
    expect(putBody.agent.decisionProviderId).toBe('typesafe-jev')
    expect(putBody.agent.enabledTools.import_recipe_url).toBe(false)
    expect(putBody.agent.hasDbOverride).toBe(true)

    const badAgent = await ctx.app.request('/api/agents/nonexistent', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelId: 'grok-4' }),
    })
    expect(badAgent.status).toBe(404)

    await ctx.close()
  })

  test('GET/PUT/DELETE /api/docs/* loads all 13 Markdown docs and manages Layer 2 overrides', async () => {
    const ctx = makeTestApp()

    const listRes = await ctx.app.request('/api/docs')
    expect(listRes.status).toBe(200)
    const listBody = (await listRes.json()) as {
      ok: boolean
      docs: Array<{ id: string; title: string; hasOverride: boolean; sectionsCount: number }>
    }
    expect(listBody.ok).toBe(true)
    expect(listBody.docs.length).toBe(16)
    expect(listBody.docs.some((d) => d.id === 'profiles/bug-reporter')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'profiles/kitchen-chat')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'profiles/product-researcher')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'profiles/log-solidifier')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'profiles/vision-calibrator')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'profiles/meal-planner')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'profiles/store-scout')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'profiles/recipe-canonicalizer')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'profiles/recipe-hunter')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'tools/research')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'tools/nutrition')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'tools/vision')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'tools/stores')).toBe(true)
    expect(listBody.docs.some((d) => d.id === 'tools/cookbook')).toBe(true)

    const getRes = await ctx.app.request('/api/docs/profiles/product-researcher')
    expect(getRes.status).toBe(200)
    const original = (await getRes.json()) as {
      ok: boolean
      id: string
      title: string
      sourceMarkdown: string
      effectiveMarkdown: string
      hasOverride: boolean
      sections: Array<{ name: string; text: string }>
    }
    expect(original.ok).toBe(true)
    expect(original.id).toBe('profiles/product-researcher')
    expect(original.hasOverride).toBe(false)
    expect(original.sections.some((s) => s.name === 'Instructions')).toBe(true)
    expect(original.sections.some((s) => s.name === 'Rules')).toBe(true)

    const overrideMd = `# Product Research & Card Builder\n\n## Instructions\nAlways check Kirkland and Great Value prices for {{familyName}}.\n\n## Rules\n1. Always cite UPC and price per 10g protein.\n`
    const putRes = await ctx.app.request('/api/docs/profiles/product-researcher', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markdownContent: overrideMd }),
    })
    expect(putRes.status).toBe(200)
    const updated = (await putRes.json()) as {
      ok: boolean
      hasOverride: boolean
      sourceMarkdown: string
      effectiveMarkdown: string
    }
    expect(updated.ok).toBe(true)
    expect(updated.hasOverride).toBe(true)
    expect(updated.effectiveMarkdown).toContain('Kirkland and Great Value')
    expect(updated.sourceMarkdown).toBe(original.sourceMarkdown)

    const delRes = await ctx.app.request('/api/docs/profiles/product-researcher', {
      method: 'DELETE',
    })
    expect(delRes.status).toBe(200)
    const reset = (await delRes.json()) as { ok: boolean; hasOverride: boolean; effectiveMarkdown: string }
    expect(reset.ok).toBe(true)
    expect(reset.hasOverride).toBe(false)
    expect(reset.effectiveMarkdown).toBe(original.sourceMarkdown)

    const missing = await ctx.app.request('/api/docs/profiles/does-not-exist')
    expect(missing.status).toBe(404)

    await ctx.close()
  })

  test('OAuth state machine handles xai & openai-codex device-code start, encrypted token persistence, cancel, and signout', async () => {
    let finishXaiLogin!: (cred: OAuthCredential) => void
    const xaiMockFlow: OAuthAuth = {
      name: 'xAI Mock OAuth',
      async login(interaction) {
        interaction.notify({
          type: 'device_code',
          userCode: 'GROK-4242',
          verificationUri: 'https://auth.x.ai/device',
          expiresInSeconds: 600,
        })
        return await new Promise<OAuthCredential>((resolve, reject) => {
          finishXaiLogin = resolve
          interaction.signal.addEventListener('abort', () => reject(new Error('Login cancelled')))
        })
      },
      async refresh(cred) {
        return cred
      },
      async toAuth(cred) {
        return { apiKey: cred.access }
      },
    }

    const codexSelection: { method: string | null } = { method: null }
    const codexMockFlow: OAuthAuth = {
      name: 'OpenAI Codex Mock OAuth',
      async login(interaction) {
        codexSelection.method = await interaction.prompt({
          type: 'select',
          message: 'Select login method',
          options: [
            { id: 'browser', label: 'Browser' },
            { id: 'device_code', label: 'Device code (headless)' },
          ],
        })
        interaction.notify({
          type: 'device_code',
          userCode: 'CODEX-9999',
          verificationUri: 'https://auth.openai.com/codex/device',
          expiresInSeconds: 900,
        })
        return await new Promise<OAuthCredential>((_resolve, reject) => {
          interaction.signal.addEventListener('abort', () => reject(new Error('Login cancelled')))
        })
      },
      async refresh(cred) {
        return cred
      },
      async toAuth(cred) {
        return { apiKey: cred.access }
      },
    }

    const ctx = makeTestApp({
      oauthOptions: {
        flows: { xai: xaiMockFlow, 'openai-codex': codexMockFlow },
        deviceCodeWaitMs: 1000,
      },
    })

    // 1. Start xAI device-code flow
    const startRes = await ctx.app.request('/api/oauth/xai/start', { method: 'POST' })
    expect(startRes.status).toBe(200)
    const started = (await startRes.json()) as {
      ok: boolean
      signedIn: boolean
      login: { phase: string; userCode: string; verificationUri: string }
    }
    expect(started.ok).toBe(true)
    expect(started.signedIn).toBe(false)
    expect(started.login.phase).toBe('waiting')
    expect(started.login.userCode).toBe('GROK-4242')
    expect(started.login.verificationUri).toBe('https://auth.x.ai/device')

    // Complete xAI login
    finishXaiLogin({
      type: 'oauth',
      access: 'xai-access-token-secret-value',
      refresh: 'xai-refresh-token-secret-value',
      expires: Date.now() + 3600_000,
      email: 'chef@home.lab',
    })
    await new Promise((r) => setTimeout(r, 25))

    const statusRes = await ctx.app.request('/api/oauth/xai/status')
    expect(statusRes.status).toBe(200)
    const status = (await statusRes.json()) as {
      ok: boolean
      signedIn: boolean
      account: string
      login: { phase: string }
    }
    expect(status.ok).toBe(true)
    expect(status.signedIn).toBe(true)
    expect(status.account).toBe('chef@home.lab')
    expect(status.login.phase).toBe('done')

    // Confirm token was stored encrypted in ai_providers record with v2 format
    const stored = await ctx.providers.getProviderRecord('xai')
    expect(stored?.authMode).toBe('oauth')
    expect(stored?.encryptedSecret?.startsWith('v2:')).toBe(true)
    expect(stored?.encryptedSecret).not.toContain('xai-access-token-secret-value')
    const decrypted = JSON.parse(decryptSecret(stored!.encryptedSecret!, getSecretsMasterKey(), 'site')) as { access: string }
    expect(decrypted.access).toBe('xai-access-token-secret-value')
    expect(() => decryptSecret(stored!.encryptedSecret!, getSecretsMasterKey(), 'household:fam-a')).toThrow()

    // Sign out xAI
    const signoutRes = await ctx.app.request('/api/oauth/xai/signout', { method: 'POST' })
    expect(signoutRes.status).toBe(200)
    const signedOut = (await signoutRes.json()) as { ok: boolean; signedIn: boolean }
    expect(signedOut.ok).toBe(true)
    expect(signedOut.signedIn).toBe(false)

    // 2. Start OpenAI Codex flow (using 'openai' alias) -> headless device_code selection -> cancel
    const codexStartRes = await ctx.app.request('/api/oauth/openai/start', { method: 'POST' })
    expect(codexStartRes.status).toBe(200)
    const codexStarted = (await codexStartRes.json()) as {
      ok: boolean
      providerId: string
      login: { phase: string; userCode: string }
    }
    expect(codexStarted.ok).toBe(true)
    expect(codexStarted.providerId).toBe('openai-codex')
    expect(codexSelection.method).toBe('device_code')
    expect(codexStarted.login.userCode).toBe('CODEX-9999')

    const cancelRes = await ctx.app.request('/api/oauth/openai-codex/cancel', { method: 'POST' })
    expect(cancelRes.status).toBe(200)
    const cancelled = (await cancelRes.json()) as { ok: boolean; login: { phase: string } }
    expect(cancelled.ok).toBe(true)
    expect(cancelled.login.phase).toBe('cancelled')

    // 3. Unsupported provider rejected cleanly
    const badRes = await ctx.app.request('/api/oauth/deepseek/start', { method: 'POST' })
    expect(badRes.status).toBe(400)

    await ctx.close()
  })

  test('executes full multi-step tool-calling agent loop with pi-ai fauxProvider, Layer 3 overlays, reasoning, and trace', async () => {
    const ctx = makeTestApp()
    const faux = fauxProvider({
      provider: 'faux-grok',
      models: [{ id: 'grok-faux-4', reasoning: true, input: ['text', 'image'], contextWindow: 256000 }],
    })
    ctx.providers.registerRuntimeProvider(faux.provider)

    let capturedSystemPrompt = ''
    faux.setResponses([
      (piContext) => {
        const sysMsg = piContext.messages.find((m) => m.role === 'system')
        capturedSystemPrompt = typeof sysMsg?.content === 'string' ? sysMsg.content : JSON.stringify(sysMsg?.content ?? '')
        return fauxAssistantMessage(
          [
            fauxThinking('Let me save the verified Chobani Zero Sugar Creamer Product Card and compare it against Coffee Mate.'),
            fauxToolCall('save_product_card', {
              name: 'Chobani Zero Sugar Sweet Cream Coffee Creamer',
              brand: 'Chobani',
              servingSizeText: '1 tbsp (15 ml)',
              servingWeightGrams: 15,
              servingsPerContainer: 48,
              calories: 10,
              proteinG: 0,
              carbsG: 1,
              fatG: 0.5,
              addedSugarG: 0,
              sodiumMg: 10,
              ingredientsText: 'Milk, Cream, Natural Flavors, Monk Fruit Extract',
              storeListing: {
                chainSlug: 'walmart',
                storeProductId: '12345678',
                priceCents: 498,
              },
            }),
            fauxToolCall('compare_swaps', {
              current: { name: 'Coffee Mate French Vanilla', calories: 35, proteinG: 0, addedSugarG: 5, pricePerServingCents: 14 },
              swap: { name: 'Chobani Zero Sugar Sweet Cream', calories: 10, proteinG: 0, addedSugarG: 0, pricePerServingCents: 10 },
              servingsPerWeek: 21,
            }),
          ],
          { stopReason: 'toolUse' },
        )
      },
      fauxAssistantMessage(
        [
          fauxThinking('Both tool calls succeeded; summarizing swap savings clearly.'),
          fauxText('Saved the **Chobani Zero Sugar Sweet Cream** Product Card! Switching saves **525 kcal/week** and **105g added sugar/week**.'),
        ],
        { stopReason: 'stop' },
      ),
    ])

    const turnRes = await ctx.app.request('/api/agents/product-researcher/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Research Chobani Zero Sugar Sweet Cream and compare it to Coffee Mate',
        sessionOverrides: {
          model: { provider: 'faux-grok', model: 'grok-faux-4', effort: 'xhigh', speed: 'priority' },
          tools: { browser_session: false },
          sections: [
            {
              doc: 'profiles/product-researcher',
              section: 'Rules',
              text: 'SESSION_RULE_MARKER: Always highlight weekly added sugar savings first.',
              by: 'user',
              at: Date.now(),
            },
          ],
        },
      }),
    })

    expect(turnRes.status).toBe(200)
    const body = (await turnRes.json()) as {
      ok: boolean
      conversationId: string
      response: string
      reasoning: string
      provider: string
      model: string
      effort: string | null
      trace: Array<{ kind: string; name?: string; error?: boolean }>
      productCards: Array<{ name: string; novaGroup: number | null; verified: boolean }>
      contextTokens: number
      contextWindow: number
    }

    expect(body.ok).toBe(true)
    expect(body.provider).toBe('faux-grok')
    expect(body.model).toBe('grok-faux-4')
    // xhigh clamped to high because faux-grok supports ['off', 'low', 'medium', 'high']
    expect(body.effort).toBe('high')
    expect(body.reasoning).toContain('Chobani Zero Sugar Creamer')
    expect(body.response).toContain('525 kcal/week')
    expect(body.productCards.length).toBe(1)
    expect(body.productCards[0]!.name).toContain('Chobani Zero Sugar')
    expect(body.trace.filter((t) => t.kind === 'tool').map((t) => t.name)).toEqual([
      'save_product_card',
      'compare_swaps',
    ])
    expect(body.trace.filter((t) => t.kind === 'model').length).toBe(2)
    expect(body.contextWindow).toBe(256000)
    expect(body.contextTokens).toBeGreaterThan(0)
    // Layer 3 session override was injected into system prompt
    expect(capturedSystemPrompt).toContain('SESSION_RULE_MARKER')

    await ctx.close()
  })

  test('resolves encrypted DB secrets and keyless custom Radiance endpoints cleanly, and errors gracefully when unconfigured', async () => {
    const ctx = makeTestApp()

    // Unconfigured custom provider returns actionable error without crashing
    const unconfiguredRes = await ctx.app.request('/api/agents/kitchen-chat/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'What is a high protein breakfast?',
        sessionOverrides: {
          model: { provider: 'unconfigured-cloud', model: 'test-model' },
        },
      }),
    })
    expect(unconfiguredRes.status).toBe(200)
    const unconfBody = (await unconfiguredRes.json()) as { ok: boolean; error?: string }
    expect(unconfBody.ok).toBe(false)
    expect(unconfBody.error).toContain('Admin › AI Providers')

    // Encrypted DB provider secret resolves properly
    await ctx.providers.saveProviderRecord({
      id: 'deepseek',
      lane: 'chat',
      label: 'DeepSeek',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://api.deepseek.com/v1',
      authMode: 'api-key',
      encryptedSecret: encryptSecret('sk-deepseek-test-key', getSecretsMasterKey()),
      secretMask: 'sk-d••••-key',
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })
    const dsResolved = await ctx.providers.resolveChatExecution('deepseek', 'deepseek-reasoner')
    expect(dsResolved.ok).toBe(true)
    expect(dsResolved.apiKey).toBe('sk-deepseek-test-key')
    expect(dsResolved.authSource).toBe('db-api-key')

    // Keyless local Radiance custom endpoint resolves cleanly
    await ctx.providers.saveProviderRecord({
      id: 'radiance-local',
      lane: 'chat',
      label: 'Local Radiance Stack',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://llm.local.example/v1',
      authMode: 'none',
      encryptedSecret: null,
      secretMask: null,
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: true,
      enabled: true,
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: { modelIds: ['qwen3-32b-rad'], visionCapable: true, reasoning: true },
      updatedAt: new Date(),
    })
    const radResolved = await ctx.providers.resolveChatExecution('radiance-local', 'qwen3-32b-rad')
    expect(radResolved.ok).toBe(true)
    expect(radResolved.authSource).toBe('keyless')
    expect(radResolved.visionCapable).toBe(true)

    await ctx.close()
  })

  test('direct tool dispatch enforces SSRF policy, searches clinical RAG, and optimizes Approved Stores haul', async () => {
    const ctx = makeTestApp()
    const toolCtx: ToolExecutionContext = {
      dbRuntime: ctx.dbRuntime,
      providers: ctx.providers,
      browserClient: new BrowserServiceClient(),
      householdId: 'hh-1',
      memberId: 'mem-1',
      sessionId: 'test-session',
      collectedProductCards: [],
      collectedLoggedItems: [],
      trace: [],
    }

    // SSRF protection on extract_page
    const ssrf = await dispatchTool('extract_page', { url: 'http://192.168.1.50/secret' }, toolCtx)
    expect(ssrf.ok).toBe(false)
    expect(ssrf.output).toContain('Blocked private IPv4')

    // Clinical Nutrition RAG
    const rag = await dispatchTool('medical_rag', { query: 'coffee creamer liquid calories swaps' }, toolCtx)
    expect(rag.ok).toBe(true)
    const ragRaw = rag.raw as { evidence: Array<{ id: string; citation: string }> }
    expect(ragRaw.evidence[0]!.id).toBe('liquid-calories-and-condiment-leaks')
    expect(ragRaw.evidence[0]!.citation.length).toBeGreaterThan(5)

    // Haul Optimization strictly across Approved Stores
    const haul = await dispatchTool(
      'optimize_haul',
      {
        approvedStores: [
          { id: 's-walmart', name: 'Walmart Supercenter', chainSlug: 'walmart', storeRole: 'primary' },
          { id: 's-costco', name: 'Costco Wholesale', chainSlug: 'costco', storeRole: 'bulk' },
          { id: 's-market', name: 'Local Farmers Market', chainSlug: 'farmers-market', storeRole: 'farmers_market' },
        ],
        items: [
          {
            id: 'i-1',
            name: 'Fairlife 2% Milk',
            quantity: 2,
            listings: [
              { chainSlug: 'walmart', priceCents: 448, salePriceCents: 398, storeProductId: 'WM-991' },
              { chainSlug: 'target', priceCents: 350 }, // unapproved store must be ignored!
            ],
          },
          { id: 'i-2', name: 'Rotisserie Chicken Breast Bulk Pack', quantity: 1, isBulkStaple: true, listings: [] },
          { id: 'i-3', name: 'Local Peaches', quantity: 1, isSeasonalProduce: true, listings: [] },
        ],
      },
      toolCtx,
    )
    expect(haul.ok).toBe(true)
    const haulRaw = haul.raw as {
      assignments: Array<{ itemId: string; chainSlug: string; deepLinkUrl: string | null }>
    }
    expect(haulRaw.assignments.find((a) => a.itemId === 'i-1')?.chainSlug).toBe('walmart')
    expect(haulRaw.assignments.find((a) => a.itemId === 'i-1')?.deepLinkUrl).toBe('https://www.walmart.com/ip/WM-991')
    expect(haulRaw.assignments.find((a) => a.itemId === 'i-2')?.chainSlug).toBe('costco')
    expect(haulRaw.assignments.find((a) => a.itemId === 'i-3')?.chainSlug).toBe('farmers-market')

    await ctx.close()
  })

  test('POST /api/solidify/:logId solidifies queued quick captures deterministically and via log-solidifier agent', async () => {
    expect(parseQuickCaptureHint('2 fairlife milk')).toEqual({
      query: 'fairlife milk',
      servings: 2,
      grams: null,
      upc: null,
    })
    expect(parseQuickCaptureHint('150g kirkland chicken breast').grams).toBe(150)

    const ctx = makeTestApp()

    // Seed verified product in memory catalog
    ctx.dbRuntime.memory.products.set('prod-fairlife', {
      id: 'prod-fairlife',
      externalId: 'ai:fairlife-2pct',
      source: 'ai_researched',
      householdId: null,
      name: 'Fairlife 2% Ultra-Filtered Milk',
      brand: 'Fairlife',
      category: 'Dairy',
      upc: '811620020169',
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
      ingredientsText: 'Reduced Fat Ultra-Filtered Milk, Lactase Enzyme, Vitamin A Palmitate, Vitamin D3',
      ingredientFlags: ['high_protein'],
      novaGroup: 2,
      allergens: ['milk'],
      aiResearchNotes: 'High-protein, 50% less sugar than regular milk',
      verified: true,
    })

    // Seed queued mobile quick capture
    ctx.dbRuntime.memory.foodLogs.set('log-quick-1', {
      id: 'log-quick-1',
      householdId: '11111111-1111-4111-8111-111111111111',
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

    // Point log-solidifier at an unconfigured provider to exercise deterministic catalog grounding path
    await ctx.providers.updateAgentConfig('log-solidifier', { providerId: 'unconfigured-solidify', modelId: 'none' })

    const res = await ctx.app.request('/api/solidify/log-quick-1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowExternal: false }),
    })
    expect(res.status).toBe(200)
    const solidified = (await res.json()) as {
      ok: boolean
      status: string
      productId: string | null
      log: { calories: number; proteinG: number; servings: number; enrichmentStatus: string; productId: string | null }
    }
    expect(solidified.ok).toBe(true)
    expect(solidified.status).toBe('verified')
    expect(solidified.productId).toBe('prod-fairlife')
    expect(solidified.log.calories).toBe(240)
    expect(solidified.log.proteinG).toBe(26)
    expect(solidified.log.servings).toBe(2)

    // Test 202 background enqueue mode
    const bgRes = await ctx.app.request('/api/solidify/log-quick-1?background=true', { method: 'POST' })
    expect(bgRes.status).toBe(202)

    // Test 404 for unknown logId
    const missing = await ctx.app.request('/api/solidify/nonexistent-log', { method: 'POST' })
    expect(missing.status).toBe(404)

    await ctx.close()
  })

  test('POST /api/vision/analyze-meal applies household dinnerware calibration geometry and catalog grounding', async () => {
    const ctx = makeTestApp()
    const faux = fauxProvider({
      provider: 'faux-vision',
      models: [{ id: 'grok-vision-test', reasoning: false, input: ['text', 'image'], contextWindow: 131072 }],
    })
    ctx.providers.registerRuntimeProvider(faux.provider)

    // Seed Grilled Chicken Breast per 100g in catalog so vision grounds exact macros from calibrated grams!
    ctx.dbRuntime.memory.products.set('prod-chicken', {
      id: 'prod-chicken',
      externalId: 'opennutrition:chicken-breast',
      source: 'opennutrition',
      householdId: null,
      name: 'Grilled Chicken Breast',
      brand: null,
      category: 'Poultry',
      upc: null,
      imageUrl: null,
      servingSizeText: '100g',
      servingWeightGrams: 100,
      servingsPerContainer: null,
      packageWeightGrams: null,
      calories: 165,
      proteinG: 31,
      carbsG: 0,
      fatG: 3.6,
      fiberG: 0,
      sugarG: 0,
      addedSugarG: 0,
      saturatedFatG: 1,
      sodiumMg: 74,
      cholesterolMg: 85,
      micronutrients: {},
      ingredientsText: 'Chicken breast',
      ingredientFlags: ['high_protein'],
      novaGroup: 1,
      allergens: [],
      aiResearchNotes: null,
      verified: true,
    })

    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxText(
            'Detected grilled chicken breast on a 26.7 cm dinner plate.\n```json\n' +
              JSON.stringify({
                referenceBox: { xMin: 0.1, yMin: 0.1, xMax: 0.9, yMax: 0.9 },
                items: [
                  {
                    name: 'Grilled Chicken Breast',
                    estimatedGrams: 120,
                    estimatedHeightCm: 2.0,
                    densityGPerCm3: 1.05,
                    shapeFillFactor: 0.78,
                    foodBox: { xMin: 0.25, yMin: 0.3, xMax: 0.65, yMax: 0.65 },
                    confidence: 'high',
                  },
                ],
              }) +
              '\n```',
          ),
        ],
        { stopReason: 'stop' },
      ),
    ])

    const res = await ctx.app.request('/api/vision/analyze-meal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        mimeType: 'image/png',
        dinnerwareId: 'default-dinner',
        scaleReference: 'dinnerware',
        notes: 'Lunch plate',
        sessionOverrides: {
          model: { provider: 'faux-vision', model: 'grok-vision-test' },
        },
      }),
    })

    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      ok: boolean
      calibration: { referenceWidthCm: number | null; dinnerwareProfile: { id: string } | null }
      items: Array<{
        name: string
        estimatedGrams: number
        productId: string | null
        groundedSource: string
        calories: number
        proteinG: number
        geometry?: { footprintAreaCm2: number; estimatedVolumeCm3: number }
      }>
      totals: { calories: number; proteinG: number }
    }

    expect(body.ok).toBe(true)
    expect(body.calibration.referenceWidthCm).toBe(26.7)
    expect(body.calibration.dinnerwareProfile?.id).toBe('default-dinner')
    expect(body.items.length).toBe(1)
    const chicken = body.items[0]!
    expect(chicken.productId).toBe('prod-chicken')
    expect(chicken.groundedSource).toBe('memory')
    expect(chicken.geometry?.footprintAreaCm2).toBeGreaterThan(50)
    // Geometry overrides rough 120g guess and scales 165 kcal/100g & 31g protein/100g cleanly
    expect(chicken.estimatedGrams).toBeGreaterThan(150)
    expect(chicken.proteinG).toBeCloseTo((chicken.estimatedGrams / 100) * 31, 0)
    expect(body.totals.calories).toBe(chicken.calories)

    await ctx.close()
  })

  test('Voice endpoints (/api/ai/transcribe, /api/ai/speak, /api/ai/voice/session) degrade gracefully when keys are absent', async () => {
    const prevEnv = {
      XAI_API_KEY: process.env.XAI_API_KEY,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      GROQ_API_KEY: process.env.GROQ_API_KEY,
      ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY,
      DEEPGRAM_API_KEY: process.env.DEEPGRAM_API_KEY,
      LOCAL_STT_BASE_URL: process.env.LOCAL_STT_BASE_URL,
      LOCAL_TTS_BASE_URL: process.env.LOCAL_TTS_BASE_URL,
    }
    delete process.env.XAI_API_KEY
    delete process.env.OPENAI_API_KEY
    delete process.env.GROQ_API_KEY
    delete process.env.ELEVENLABS_API_KEY
    delete process.env.DEEPGRAM_API_KEY
    delete process.env.LOCAL_STT_BASE_URL
    delete process.env.LOCAL_TTS_BASE_URL

    try {
      const ctx = makeTestApp()

      // /api/ai/transcribe with multipart audio falls back to browser speech cleanly
      const form = new FormData()
      form.append('audio', new File([new Uint8Array([1, 2, 3, 4])], 'voice.webm', { type: 'audio/webm' }))
      const sttRes = await ctx.app.request('/api/ai/transcribe', {
        method: 'POST',
        body: form,
      })
      expect(sttRes.status).toBe(200)
      const sttBody = (await sttRes.json()) as { ok: boolean; fallbackBrowser?: boolean }
      expect(sttBody.ok).toBe(false)
      expect(sttBody.fallbackBrowser).toBe(true)

      // /api/ai/speak returns clean 503 when no TTS key configured
      const speakRes = await ctx.app.request('/api/ai/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Logged two eggs for 140 calories.' }),
      })
      expect(speakRes.status).toBe(503)

      // /api/ai/voice/session fails closed with 503 when no voice provider or verified modular pipeline is ready
      const sessionRes = await ctx.app.request('/api/ai/voice/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'kitchen-chat', mode: 'realtime' }),
      })
      expect(sessionRes.status).toBe(503)
      const sessionBody = (await sessionRes.json()) as {
        ok: boolean
        configured?: boolean
        error?: string
      }
      expect(sessionBody.ok).toBe(false)
      expect(sessionBody.configured).toBe(false)
      expect(sessionBody.error).toContain('Admin › AI Providers')

      await ctx.close()
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  test('log-solidifier agentic pipeline saves new Product Card and updates food_logs to verified', async () => {
    const ctx = makeTestApp()
    const faux = fauxProvider({
      provider: 'faux-solidifier',
      models: [{ id: 'grok-solidify', reasoning: true, input: ['text'], contextWindow: 256000 }],
    })
    ctx.providers.registerRuntimeProvider(
      faux.provider,
      'household:11111111-1111-4111-8111-111111111111',
    )
    await ctx.providers.updateAgentConfig('log-solidifier', {
      providerId: 'faux-solidifier',
      modelId: 'grok-solidify',
    })

    ctx.dbRuntime.memory.foodLogs.set('log-agent-1', {
      id: 'log-agent-1',
      householdId: '11111111-1111-4111-8111-111111111111',
      memberId: 'mem-1',
      logDate: '2026-12-13',
      mealSlot: 'snack',
      productId: null,
      recipeId: null,
      title: 'oikos pro vanilla yogurt',
      rawInputText: '1 cup oikos pro vanilla greek yogurt',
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

    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxThinking('Saving verified Oikos Pro Vanilla Product Card first.'),
          fauxToolCall('save_product_card', {
            name: 'Oikos Pro Vanilla Greek Yogurt',
            brand: 'Oikos',
            servingSizeText: '1 cup (150g)',
            servingWeightGrams: 150,
            calories: 140,
            proteinG: 20,
            carbsG: 8,
            fatG: 3,
            addedSugarG: 0,
            sodiumMg: 60,
            ingredientsText: 'Cultured Ultra-Filtered Nonfat Milk, Water, Natural Flavors, Stevia Leaf Extract',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      (piContext) => {
        const lastTool = piContext.messages.findLast((m) => m.role === 'toolResult')
        const rawText = lastTool && lastTool.content[0]?.type === 'text' ? lastTool.content[0].text : '{}'
        const saved = JSON.parse(rawText) as { product?: { id?: string } }
        return fauxAssistantMessage(
          [
            fauxToolCall('solidify_log_item', {
              logId: 'log-agent-1',
              productId: saved.product?.id ?? null,
              title: 'Oikos Pro Vanilla Greek Yogurt',
              servings: 1,
              grams: 150,
              calories: 140,
              proteinG: 20,
              carbsG: 8,
              fatG: 3,
              addedSugarG: 0,
              sodiumMg: 60,
              enrichmentStatus: 'verified',
              enrichmentNotes: 'Matched Oikos Pro Vanilla (150g cup: 140 kcal, 20g protein, 0g added sugar).',
            }),
          ],
          { stopReason: 'toolUse' },
        )
      },
      fauxAssistantMessage([fauxText('Solidified Oikos Pro Vanilla Greek Yogurt cleanly.')], { stopReason: 'stop' }),
    ])

    const res = await ctx.app.request('/api/solidify/log-agent-1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowExternal: false }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      ok: boolean
      status: string
      usedAgent?: boolean
      productId: string | null
      log?: { calories: number; proteinG: number; enrichmentStatus: string; productId: string | null }
    }
    expect(body.ok).toBe(true)
    expect(body.usedAgent).toBe(true)
    expect(body.status).toBe('verified')
    expect(body.productId).toBeTruthy()
    expect(body.log?.calories).toBe(140)
    expect(body.log?.proteinG).toBe(20)
    expect(ctx.dbRuntime.memory.products.has(body.productId!)).toBe(true)

    await ctx.close()
  })

  test('enforces per-session disabled tools and handles unreachable Postgres gracefully', async () => {
    const ctx = createAgentsApp({
      databaseUrl: 'postgres://mealplan:mealplan_dev@127.0.0.1:59999/mealplan',
      disableMeili: true,
      startSolidifierPoller: false,
    })

    // Postgres port 59999 is offline — /api/agents and /api/docs must still succeed gracefully
    const agentsRes = await ctx.app.request('/api/agents')
    expect(agentsRes.status).toBe(200)
    const docsRes = await ctx.app.request('/api/docs')
    expect(docsRes.status).toBe(200)

    // Session tool toggle disables log_food even if the model attempts to call it
    const faux = fauxProvider({
      provider: 'faux-guard',
      models: [{ id: 'guard-model', reasoning: false, input: ['text'], contextWindow: 64000 }],
    })
    ctx.providers.registerRuntimeProvider(faux.provider)
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('log_food', {
            title: 'Unauthorized Log',
            calories: 200,
            proteinG: 10,
            carbsG: 20,
            fatG: 5,
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage([fauxText('Understood, logging is disabled for this session.')], { stopReason: 'stop' }),
    ])

    const turnRes = await ctx.app.request('/api/agents/kitchen-chat/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Log a snack',
        sessionOverrides: {
          model: { provider: 'faux-guard', model: 'guard-model' },
          tools: { log_food: false },
        },
      }),
    })
    expect(turnRes.status).toBe(200)
    const turnBody = (await turnRes.json()) as {
      ok: boolean
      loggedItems: unknown[]
      trace: Array<{ kind: string; name?: string; error?: boolean; output?: string }>
    }
    expect(turnBody.ok).toBe(true)
    expect(turnBody.loggedItems.length).toBe(0)
    const toolTrace = turnBody.trace.find((t) => t.kind === 'tool' && t.name === 'log_food')
    expect(toolTrace?.error).toBe(true)
    expect(toolTrace?.output).toContain('disabled for this session')

    await ctx.close()
  })

  test('enforces enabled === false across all 4 provider lanes + Kagi even when env keys exist', async () => {
    const prevEnv = {
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      XAI_API_KEY: process.env.XAI_API_KEY,
      KAGI_API_KEY: process.env.KAGI_API_KEY,
      TYPESAFE_API_KEY: process.env.TYPESAFE_API_KEY,
    }
    process.env.DEEPSEEK_API_KEY = 'sk-env-deepseek'
    process.env.OPENAI_API_KEY = 'sk-env-openai'
    process.env.XAI_API_KEY = 'sk-env-xai'
    process.env.KAGI_API_KEY = 'kagi-env-key'
    process.env.TYPESAFE_API_KEY = 'typesafe-env-key'

    try {
      const ctx = makeTestApp()
      const masterKey = getSecretsMasterKey()

      await ctx.providers.saveProviderRecord({
        id: 'deepseek',
        lane: 'chat',
        label: 'DeepSeek',
        runtimeApi: 'openai-completions',
        baseUrl: 'https://api.deepseek.com/v1',
        authMode: 'api-key',
        encryptedSecret: encryptSecret('sk-db-deepseek', masterKey),
        secretMask: 'sk-d••••seek',
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: false,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 20,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      })

      const chatDisabled = await ctx.providers.resolveChatExecution('deepseek', 'deepseek-chat')
      expect(chatDisabled.ok).toBe(false)
      expect(chatDisabled.error).toContain('disabled')

      const turnDisabled = await ctx.app.request('/api/agents/kitchen-chat/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Hi',
          sessionOverrides: { model: { provider: 'deepseek', model: 'deepseek-chat' } },
        }),
      })
      const turnDisabledBody = (await turnDisabled.json()) as { ok: boolean; error?: string }
      expect(turnDisabledBody.ok).toBe(false)
      expect(turnDisabledBody.error).toContain('disabled')

      await ctx.providers.saveProviderRecord({
        id: 'typesafe-jev',
        lane: 'decision',
        label: 'TypeSafe Jev',
        runtimeApi: 'systemone',
        baseUrl: 'https://api.typesafe.ai/v1',
        authMode: 'none',
        encryptedSecret: null,
        secretMask: null,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: false,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 15,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      })
      const decisionDisabled = await ctx.providers.resolveDecisionProvider('typesafe-jev')
      expect(decisionDisabled.ok).toBe(false)
      expect(decisionDisabled.error).toContain('disabled')

      await ctx.providers.saveProviderRecord({
        id: 'openai-whisper',
        lane: 'stt',
        label: 'OpenAI Whisper',
        runtimeApi: 'openai-whisper',
        baseUrl: 'https://api.openai.com/v1',
        authMode: 'api-key',
        encryptedSecret: encryptSecret('sk-db-stt', masterKey),
        secretMask: 'sk-d••••stt',
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: false,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 20,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      })
      const sttDisabled = await ctx.providers.resolveSttProvider('openai-whisper')
      expect(sttDisabled.ok).toBe(false)
      expect(sttDisabled.error).toContain('disabled')

      // Env fallback must not resolve disabled openai-whisper even without preferredProviderId
      const sttAny = await ctx.providers.resolveSttProvider()
      expect(sttAny.providerId).not.toBe('openai-whisper')

      await ctx.providers.saveProviderRecord({
        id: 'xai-realtime',
        lane: 'voice',
        label: 'xAI Realtime',
        runtimeApi: 'xai-realtime',
        baseUrl: 'wss://api.x.ai/v1/realtime',
        authMode: 'api-key',
        encryptedSecret: encryptSecret('sk-db-rt', masterKey),
        secretMask: 'sk-d••••rt',
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: false,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 20,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      })
      const rtDisabled = await ctx.providers.resolveVoiceProvider('realtime', 'xai-realtime')
      expect(rtDisabled.ok).toBe(false)
      expect(rtDisabled.error).toContain('disabled')

      await ctx.providers.saveProviderRecord({
        id: 'kagi',
        lane: 'chat',
        label: 'Kagi',
        runtimeApi: 'openai-completions',
        baseUrl: 'https://kagi.com/api/v0',
        authMode: 'api-key',
        encryptedSecret: encryptSecret('kagi-db', masterKey),
        secretMask: 'kagi••••db',
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: true,
        enabled: false,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 20,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      })
      expect(await ctx.providers.resolveKagiApiKey()).toBeNull()

      await ctx.close()
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  test('OAuth login and signout reset verified while token refresh preserves verified', async () => {
    const ctx = makeTestApp()

    // Initial OAuth credential save resets verification
    await ctx.providers.saveOAuthCredential({
      providerId: 'xai',
      credential: {
        type: 'oauth',
        access: 'xai-access-1',
        refresh: 'xai-refresh-1',
        expires: Date.now() + 3600_000,
      },
      accountEmail: 'user@x.test',
    })
    const afterLogin = await ctx.providers.getProviderRecord('xai')
    expect(afterLogin?.verified).toBe(false)

    // Mark verified as if Backend Test succeeded
    await ctx.providers.saveProviderRecord({
      ...afterLogin!,
      verified: true,
      lastTestedAt: new Date(),
      lastTestLatencyMs: 35,
      lastTestMessage: 'Verified',
      lastTestError: null,
    })

    // Refresh preserves verified = true
    await ctx.providers.saveOAuthCredential({
      providerId: 'xai',
      credential: {
        type: 'oauth',
        access: 'xai-access-2',
        refresh: 'xai-refresh-2',
        expires: Date.now() + 7200_000,
      },
      accountEmail: 'user@x.test',
      resetVerification: false,
    })
    const afterRefresh = await ctx.providers.getProviderRecord('xai')
    expect(afterRefresh?.verified).toBe(true)

    // Signout resets verified = false and clears test metadata
    const signoutRes = await ctx.app.request('/api/oauth/xai/signout', { method: 'POST' })
    expect(signoutRes.status).toBe(200)
    const afterSignout = await ctx.providers.getProviderRecord('xai')
    expect(afterSignout?.verified).toBe(false)
    expect(afterSignout?.lastTestedAt).toBeNull()
    expect(afterSignout?.lastTestLatencyMs).toBeNull()
    expect(afterSignout?.lastTestMessage).toBeNull()
    expect(afterSignout?.lastTestError).toBeNull()
    expect(afterSignout?.encryptedSecret).toBeNull()

    await ctx.close()
  })

  test('POST /api/ai/voice/session enforces verified realtime or modular pipeline and returns canonical+alias fields', async () => {
    const ctx = makeTestApp()
    const masterKey = getSecretsMasterKey()

    // 1. Unverified realtime provider still yields 503
    await ctx.providers.saveProviderRecord({
      id: 'xai-realtime',
      lane: 'voice',
      label: 'xAI Grok Voice (Realtime)',
      runtimeApi: 'xai-realtime',
      baseUrl: 'wss://api.x.ai/v1/realtime',
      authMode: 'api-key',
      encryptedSecret: encryptSecret('xai-rt-key', masterKey),
      secretMask: 'xai-••••-key',
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })

    const unverifiedRes = await ctx.app.request('/api/ai/voice/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'kitchen-chat', mode: 'realtime' }),
    })
    expect(unverifiedRes.status).toBe(503)

    // 2. Mark realtime verified and mock ephemeral minting
    const existing = await ctx.providers.getProviderRecord('xai-realtime')
    await ctx.providers.saveProviderRecord({
      ...existing!,
      verified: true,
      lastTestedAt: new Date(),
    })

    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async () => {
      return new Response(JSON.stringify({ value: 'eph_tok_abc', expires_at: 123456 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch)

    try {
      const rtRes = await ctx.app.request('/api/ai/voice/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: 'kitchen-chat', mode: 'realtime' }),
      })
      expect(rtRes.status).toBe(200)
      const rtBody = (await rtRes.json()) as {
        ok: boolean
        mode: string
        websocketUrl: string
        realtimeUrl: string
        wsUrl: string
        clientSecret: string
        ephemeralToken: string
        providerLabel: string
      }
      expect(rtBody.ok).toBe(true)
      expect(rtBody.mode).toBe('realtime')
      expect(rtBody.websocketUrl).toBe('wss://api.x.ai/v1/realtime')
      expect(rtBody.realtimeUrl).toBe('wss://api.x.ai/v1/realtime')
      expect(rtBody.wsUrl).toBe('wss://api.x.ai/v1/realtime')
      expect(rtBody.clientSecret).toBe('eph_tok_abc')
      expect(rtBody.ephemeralToken).toBe('eph_tok_abc')
      expect(rtBody.providerLabel).toBe('xAI Grok Voice (Realtime)')
    } finally {
      fetchSpy.mockRestore()
    }

    // 3. Modular mode succeeds when STT (verified) + TTS (verified) + Chat (enabled + configured) exist
    await ctx.providers.saveProviderRecord({
      id: 'openai-whisper',
      lane: 'stt',
      label: 'OpenAI Whisper',
      runtimeApi: 'openai-whisper',
      baseUrl: 'https://api.openai.com/v1',
      authMode: 'api-key',
      encryptedSecret: encryptSecret('sk-stt', masterKey),
      secretMask: 'sk-s••••t',
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: true,
      lastTestedAt: new Date(),
      lastTestLatencyMs: 10,
      lastTestMessage: 'ok',
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })
    await ctx.providers.saveProviderRecord({
      id: 'openai-tts',
      lane: 'voice',
      label: 'OpenAI TTS',
      runtimeApi: 'openai-tts',
      baseUrl: 'https://api.openai.com/v1',
      authMode: 'api-key',
      encryptedSecret: encryptSecret('sk-tts', masterKey),
      secretMask: 'sk-t••••s',
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: true,
      lastTestedAt: new Date(),
      lastTestLatencyMs: 10,
      lastTestMessage: 'ok',
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })
    await ctx.providers.saveProviderRecord({
      id: 'deepseek',
      lane: 'chat',
      label: 'DeepSeek',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://api.deepseek.com/v1',
      authMode: 'api-key',
      encryptedSecret: encryptSecret('sk-chat', masterKey),
      secretMask: 'sk-c••••t',
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: false,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })

    const modRes = await ctx.app.request('/api/ai/voice/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'kitchen-chat', mode: 'modular' }),
    })
    expect(modRes.status).toBe(200)
    const modBody = (await modRes.json()) as {
      ok: boolean
      mode: string
      configured: boolean
      sttAvailable: boolean
      ttsAvailable: boolean
    }
    expect(modBody.ok).toBe(true)
    expect(modBody.mode).toBe('modular')
    expect(modBody.configured).toBe(true)
    expect(modBody.sttAvailable).toBe(true)
    expect(modBody.ttsAvailable).toBe(true)

    await ctx.close()
  })

  test('POST /api/ai/transcribe accepts prompt and vocabularyPrompt and forwards prompt upstream', async () => {
    const ctx = makeTestApp()
    const masterKey = getSecretsMasterKey()
    await ctx.providers.saveProviderRecord({
      id: 'openai-whisper',
      lane: 'stt',
      label: 'OpenAI Whisper',
      runtimeApi: 'openai-whisper',
      baseUrl: 'https://api.openai.com/v1',
      authMode: 'api-key',
      encryptedSecret: encryptSecret('sk-stt-test', masterKey),
      secretMask: 'sk-s••••st',
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: true,
      lastTestedAt: new Date(),
      lastTestLatencyMs: 10,
      lastTestMessage: 'ok',
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })

    const receivedPrompts: Array<string | null> = []
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (_url: unknown, init?: RequestInit) => {
      const form = init?.body as FormData
      receivedPrompts.push(form.get('prompt') as string | null)
      return new Response(JSON.stringify({ text: 'Two Fairlife shakes' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch)

    try {
      const f1 = new FormData()
      f1.append('audio', new File([new Uint8Array([1, 2, 3])], 'a.webm', { type: 'audio/webm' }))
      f1.append('prompt', 'Fairlife, Kodiak')
      const r1 = await ctx.app.request('/api/ai/transcribe', { method: 'POST', body: f1 })
      expect(r1.status).toBe(200)

      const f2 = new FormData()
      f2.append('audio', new File([new Uint8Array([1, 2, 3])], 'b.webm', { type: 'audio/webm' }))
      f2.append('vocabularyPrompt', 'Chobani, Oikos')
      const r2 = await ctx.app.request('/api/ai/transcribe', { method: 'POST', body: f2 })
      expect(r2.status).toBe(200)

      expect(receivedPrompts).toEqual(['Fairlife, Kodiak', 'Chobani, Oikos'])
    } finally {
      fetchSpy.mockRestore()
    }

    await ctx.close()
  })

  test('POST /api/ai/transcribe and POST /api/ai/speak reject unverified DB/env providers and select only verified ones in mixed setups', async () => {
    const prevEnv = {
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      GROQ_API_KEY: process.env.GROQ_API_KEY,
      ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY,
    }
    process.env.OPENAI_API_KEY = 'sk-env-openai-unverified'
    process.env.GROQ_API_KEY = 'sk-env-groq-unverified'
    process.env.ELEVENLABS_API_KEY = 'sk-env-eleven-unverified'

    const calledUrls: string[] = []
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      calledUrls.push(url)
      if (url.includes('/audio/transcriptions')) {
        return new Response(JSON.stringify({ text: 'verified transcription' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/text-to-speech/')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg' },
        })
      }
      return new Response('unexpected', { status: 500 })
    }) as unknown as typeof fetch)

    try {
      const ctx = makeTestApp()
      const masterKey = getSecretsMasterKey()

      // 1. Only env vars + unverified DB rows -> must reject both transcribe and speak without hitting upstream
      await ctx.providers.saveProviderRecord({
        id: 'openai-whisper',
        lane: 'stt',
        label: 'OpenAI Whisper',
        runtimeApi: 'openai-whisper',
        baseUrl: 'https://api.openai.com/v1',
        authMode: 'api-key',
        encryptedSecret: encryptSecret('sk-unverified-stt', masterKey),
        secretMask: 'sk-u••••tt',
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      })
      await ctx.providers.saveProviderRecord({
        id: 'openai-tts',
        lane: 'voice',
        label: 'OpenAI TTS',
        runtimeApi: 'openai-tts',
        baseUrl: 'https://api.openai.com/v1',
        authMode: 'api-key',
        encryptedSecret: encryptSecret('sk-unverified-tts', masterKey),
        secretMask: 'sk-u••••ts',
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      })

      const unverifiedSttForm = new FormData()
      unverifiedSttForm.append('audio', new File([new Uint8Array([1, 2, 3])], 'a.webm', { type: 'audio/webm' }))
      const unverifiedSttRes = await ctx.app.request('/api/ai/transcribe', {
        method: 'POST',
        body: unverifiedSttForm,
      })
      const unverifiedSttBody = (await unverifiedSttRes.json()) as { ok: boolean; error?: string }
      expect(unverifiedSttBody.ok).toBe(false)
      expect(unverifiedSttBody.error).toContain('verified')

      const unverifiedTtsRes = await ctx.app.request('/api/ai/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Hello' }),
      })
      expect(unverifiedTtsRes.status).toBe(503)
      expect(calledUrls.length).toBe(0)

      // 2. Add verified second STT (groq-whisper) and verified second TTS (elevenlabs-tts) -> only verified ones execute
      await ctx.providers.saveProviderRecord({
        id: 'groq-whisper',
        lane: 'stt',
        label: 'Groq Whisper',
        runtimeApi: 'groq-whisper',
        baseUrl: 'https://api.groq.com/openai/v1',
        authMode: 'api-key',
        encryptedSecret: encryptSecret('sk-verified-groq', masterKey),
        secretMask: 'sk-v••••oq',
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 12,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      })
      await ctx.providers.saveProviderRecord({
        id: 'elevenlabs-tts',
        lane: 'voice',
        label: 'ElevenLabs TTS',
        runtimeApi: 'elevenlabs-tts',
        baseUrl: 'https://api.elevenlabs.io/v1',
        authMode: 'api-key',
        encryptedSecret: encryptSecret('sk-verified-eleven', masterKey),
        secretMask: 'sk-v••••en',
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: false,
        enabled: true,
        verified: true,
        lastTestedAt: new Date(),
        lastTestLatencyMs: 15,
        lastTestMessage: 'ok',
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      })

      const mixedSttForm = new FormData()
      mixedSttForm.append('audio', new File([new Uint8Array([1, 2, 3])], 'b.webm', { type: 'audio/webm' }))
      const mixedSttRes = await ctx.app.request('/api/ai/transcribe', {
        method: 'POST',
        body: mixedSttForm,
      })
      const mixedSttBody = (await mixedSttRes.json()) as { ok: boolean; provider?: string; text?: string }
      expect(mixedSttBody.ok).toBe(true)
      expect(mixedSttBody.provider).toBe('groq-whisper')
      expect(mixedSttBody.text).toBe('verified transcription')

      const mixedTtsRes = await ctx.app.request('/api/ai/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Hello world' }),
      })
      expect(mixedTtsRes.status).toBe(200)
      expect(mixedTtsRes.headers.get('X-Voice-Provider')).toBe('elevenlabs-tts')
      expect(calledUrls).toEqual([
        'https://api.groq.com/openai/v1/audio/transcriptions',
        'https://api.elevenlabs.io/v1/text-to-speech/21m00Tcm4TlvDq8ikWAM',
      ])

      await ctx.close()
    } finally {
      fetchSpy.mockRestore()
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  test('POST /api/agents/kitchen-chat/turn rejects top-level sessionOverrides.providerId and provider when disabled', async () => {
    const ctx = makeTestApp()
    const faux = fauxProvider({
      provider: 'xai',
      models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 64000 }],
    })
    ctx.providers.registerRuntimeProvider(faux.provider)
    faux.setResponses([
      fauxAssistantMessage([fauxText('Should not fall back to xai')], { stopReason: 'stop' }),
    ])

    const masterKey = getSecretsMasterKey()
    await ctx.providers.saveProviderRecord({
      id: 'deepseek',
      lane: 'chat',
      label: 'DeepSeek',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://api.deepseek.com/v1',
      authMode: 'api-key',
      encryptedSecret: encryptSecret('sk-ds-disabled', masterKey),
      secretMask: 'sk-d••••ed',
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: false,
      verified: true,
      lastTestedAt: new Date(),
      lastTestLatencyMs: 20,
      lastTestMessage: 'ok',
      lastTestError: null,
      configJson: {},
      updatedAt: new Date(),
    })

    const resByProviderId = await ctx.app.request('/api/agents/kitchen-chat/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Hi',
        sessionOverrides: { providerId: 'deepseek' },
      }),
    })
    const body1 = (await resByProviderId.json()) as { ok: boolean; provider: string; error?: string }
    expect(body1.ok).toBe(false)
    expect(body1.provider).toBe('deepseek')
    expect(body1.error).toContain('disabled')

    const resByProvider = await ctx.app.request('/api/agents/kitchen-chat/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Hi',
        sessionOverrides: { provider: 'deepseek', model: 'deepseek-chat' },
      }),
    })
    const body2 = (await resByProvider.json()) as { ok: boolean; provider: string; error?: string }
    expect(body2.ok).toBe(false)
    expect(body2.provider).toBe('deepseek')
    expect(body2.error).toContain('disabled')

    await ctx.close()
  })

  test('hasReadyChatProvider validates HTTP/HTTPS URLs and non-empty customHeaders', async () => {
    const envKeys = [
      'XAI_API_KEY',
      'OPENAI_API_KEY',
      'DEEPSEEK_API_KEY',
      'META_API_KEY',
      'LLAMA_API_KEY',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'GOOGLE_API_KEY',
      'RADIANCE_BASE_URL',
      'RADIANCE_API_KEY',
    ] as const
    const prevEnv: Record<string, string | undefined> = {}
    for (const k of envKeys) {
      prevEnv[k] = process.env[k]
      delete process.env[k]
    }

    const ctx = makeTestApp()
    try {
      await ctx.providers.saveProviderRecord({
        id: 'custom-bad-url',
        lane: 'chat',
        label: 'Bad URL',
        runtimeApi: 'openai-completions',
        baseUrl: 'not-a-url',
        authMode: 'none',
        encryptedSecret: null,
        secretMask: null,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: true,
        enabled: true,
        verified: true,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: {},
        updatedAt: new Date(),
      })
      await ctx.providers.saveProviderRecord({
        id: 'custom-blank-hdr',
        lane: 'chat',
        label: 'Blank Header',
        runtimeApi: 'openai-completions',
        baseUrl: 'https://custom.example.com/v1',
        authMode: 'custom-header',
        encryptedSecret: null,
        secretMask: null,
        oauthAccountEmail: null,
        oauthExpiresAt: null,
        isCustom: true,
        enabled: true,
        verified: false,
        lastTestedAt: null,
        lastTestLatencyMs: null,
        lastTestMessage: null,
        lastTestError: null,
        configJson: { customHeaders: { 'X-Api-Key': '   ' } },
        updatedAt: new Date(),
      })

      expect(await ctx.providers.hasReadyChatProvider()).toBe(false)
    } finally {
      await ctx.close()
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  test('isolates scoped OAuth flows (site vs household:A vs household:B) with tenant-bound v2 secrets', async () => {
    const famA = 'household:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' as const
    const famB = 'household:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' as const
    let loginCounter = 0
    const resolvers = new Map<string, (cred: OAuthCredential) => void>()

    const mockXaiFlow: OAuthAuth = {
      name: 'xAI Multi-Tenant Mock',
      async login(interaction) {
        const idx = ++loginCounter
        const tag = idx === 1 ? 'CODE-A' : 'CODE-B'
        interaction.notify({
          type: 'device_code',
          userCode: tag,
          verificationUri: `https://auth.x.ai/device/${tag}`,
          expiresInSeconds: 600,
        })
        return await new Promise<OAuthCredential>((resolve, reject) => {
          resolvers.set(tag, resolve)
          interaction.signal.addEventListener('abort', () => reject(new Error('Aborted')))
        })
      },
      async refresh(cred) {
        return cred
      },
      async toAuth(cred) {
        return { apiKey: cred.access }
      },
    }

    const ctx = makeTestApp({
      oauthOptions: {
        flows: { xai: mockXaiFlow },
        deviceCodeWaitMs: 500,
      },
    })

    try {
      // Start OAuth for Family A and Family B concurrently
      const startA = await ctx.app.request(`/api/oauth/xai/start?scope=${encodeURIComponent(famA)}`, {
        method: 'POST',
      })
      expect(startA.status).toBe(200)
      const bodyA = (await startA.json()) as { login: { userCode: string } }
      expect(bodyA.login.userCode).toBe('CODE-A')

      const startB = await ctx.app.request(`/api/oauth/xai/start?scope=${encodeURIComponent(famB)}`, {
        method: 'POST',
      })
      expect(startB.status).toBe(200)
      const bodyB = (await startB.json()) as { login: { userCode: string } }
      expect(bodyB.login.userCode).toBe('CODE-B')

      // Site scope must still have zero active login and not be signed in
      const siteStatus = await (await ctx.app.request('/api/oauth/xai/status?scope=site')).json() as {
        signedIn: boolean
        login: unknown
      }
      expect(siteStatus.signedIn).toBe(false)
      expect(siteStatus.login).toBeNull()

      // Complete Family A login only
      resolvers.get('CODE-A')?.({
        type: 'oauth',
        access: 'fam-a-oauth-access',
        refresh: 'fam-a-oauth-refresh',
        expires: Date.now() + 3600_000,
        email: 'parent-a@family-a.test',
      })
      await new Promise((r) => setTimeout(r, 25))

      const statusA = await (
        await ctx.app.request(`/api/oauth/xai/status?scope=${encodeURIComponent(famA)}`)
      ).json() as { signedIn: boolean; account: string }
      expect(statusA.signedIn).toBe(true)
      expect(statusA.account).toBe('parent-a@family-a.test')

      // Family B is still waiting and NOT signed in
      const statusB = await (
        await ctx.app.request(`/api/oauth/xai/status?scope=${encodeURIComponent(famB)}`)
      ).json() as { signedIn: boolean; login: { phase: string; userCode: string } }
      expect(statusB.signedIn).toBe(false)
      expect(statusB.login.phase).toBe('waiting')
      expect(statusB.login.userCode).toBe('CODE-B')

      // Sign out Family A; verify encrypted secret in A was tenant-bound and B stays cancelled/unaffected
      const recA = await ctx.providers.getProviderRecord('xai', famA)
      expect(recA?.encryptedSecret?.startsWith('v2:')).toBe(true)
      expect(() => decryptSecret(recA!.encryptedSecret!, getSecretsMasterKey(), famB)).toThrow()

      await ctx.app.request(`/api/oauth/xai/signout?scope=${encodeURIComponent(famA)}`, { method: 'POST' })
      const afterSignoutA = await (
        await ctx.app.request(`/api/oauth/xai/status?scope=${encodeURIComponent(famA)}`)
      ).json() as { signedIn: boolean }
      expect(afterSignoutA.signedIn).toBe(false)

      await ctx.app.request(`/api/oauth/xai/cancel?scope=${encodeURIComponent(famB)}`, { method: 'POST' })
    } finally {
      await ctx.close()
    }
  })

  test('isolates concurrent tenant chat executions, runtime providers, and blocks process.env/site leakage into households', async () => {
    const famAUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const famBUuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const famA = `household:${famAUuid}` as const
    const famB = `household:${famBUuid}` as const
    const famEmpty = 'household:cccccccc-cccc-4ccc-8ccc-cccccccccccc' as const

    const prevXai = process.env.XAI_API_KEY
    const prevOpenAi = process.env.OPENAI_API_KEY
    process.env.XAI_API_KEY = 'site-env-xai-key'
    process.env.OPENAI_API_KEY = 'site-env-openai-key'

    const ctx = makeTestApp()
    try {
      const master = getSecretsMasterKey()
      await ctx.providers.saveProviderRecord(
        {
          id: 'xai',
          lane: 'chat',
          label: 'xAI Fam A',
          runtimeApi: 'openai-completions',
          baseUrl: 'https://api.x.ai/v1',
          authMode: 'api-key',
          encryptedSecret: encryptSecret('sk-fam-a-xai', master, famA),
          secretMask: 'sk-f••••-xai',
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: false,
          enabled: true,
          verified: true,
          lastTestedAt: new Date(),
          lastTestLatencyMs: 10,
          lastTestMessage: 'ok',
          lastTestError: null,
          configJson: {},
          updatedAt: new Date(),
        },
        famA,
      )
      await ctx.providers.saveProviderRecord(
        {
          id: 'xai',
          lane: 'chat',
          label: 'xAI Fam B',
          runtimeApi: 'openai-completions',
          baseUrl: 'https://api.x.ai/v1',
          authMode: 'api-key',
          encryptedSecret: encryptSecret('sk-fam-b-xai', master, famB),
          secretMask: 'sk-f••••-xai',
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: false,
          enabled: true,
          verified: true,
          lastTestedAt: new Date(),
          lastTestLatencyMs: 10,
          lastTestMessage: 'ok',
          lastTestError: null,
          configJson: {},
          updatedAt: new Date(),
        },
        famB,
      )

      // Concurrent resolveChatExecution on same providerId 'xai' yields completely isolated credentials & scoped piModel.provider
      const [execA, execB] = await Promise.all([
        ctx.providers.resolveChatExecution('xai', 'grok-4', famA),
        ctx.providers.resolveChatExecution('xai', 'grok-4', famB),
      ])
      expect(execA.ok).toBe(true)
      expect(execB.ok).toBe(true)
      expect(execA.providerId).toBe('xai')
      expect(execB.providerId).toBe('xai')
      expect(execA.apiKey).toBe('sk-fam-a-xai')
      expect(execB.apiKey).toBe('sk-fam-b-xai')
      expect(execA.piModel.provider).toBe(`${famA}:xai`)
      expect(execB.piModel.provider).toBe(`${famB}:xai`)

      const authA = await ctx.providers.models.getAuth(execA.piModel)
      const authB = await ctx.providers.models.getAuth(execB.piModel)
      expect((authA?.auth as { apiKey?: string } | undefined)?.apiKey).toBe('sk-fam-a-xai')
      expect((authB?.auth as { apiKey?: string } | undefined)?.apiKey).toBe('sk-fam-b-xai')

      // Empty household gets ZERO leakage from Family A, Family B, Site, or process.env.*
      expect(await ctx.providers.hasReadyChatProvider(famEmpty)).toBe(false)
      const execEmpty = await ctx.providers.resolveChatExecution('xai', 'grok-4', famEmpty)
      expect(execEmpty.ok).toBe(false)
      expect((await ctx.providers.resolveSttProvider(undefined, { scope: famEmpty })).ok).toBe(false)
      expect((await ctx.providers.resolveVoiceProvider('realtime', undefined, { scope: famEmpty })).ok).toBe(false)
      expect((await ctx.providers.resolveDecisionProvider(undefined, undefined, famEmpty)).ok).toBe(false)

      // Concurrent runTurn with scoped fauxProviders never collide
      const fauxA = fauxProvider({
        provider: 'xai',
        models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
      })
      const fauxB = fauxProvider({
        provider: 'xai',
        models: [{ id: 'grok-4', reasoning: false, input: ['text'], contextWindow: 128000 }],
      })
      fauxA.setResponses([fauxAssistantMessage([fauxText('Reply strictly for Family A')], { stopReason: 'stop' })])
      fauxB.setResponses([fauxAssistantMessage([fauxText('Reply strictly for Family B')], { stopReason: 'stop' })])
      ctx.providers.registerRuntimeProvider(fauxA.provider, famA)
      ctx.providers.registerRuntimeProvider(fauxB.provider, famB)
      await ctx.providers.updateAgentConfig('kitchen-chat', { providerId: 'xai', modelId: 'grok-4' })

      const [turnARes, turnBRes] = await Promise.all([
        ctx.app.request('/api/agents/kitchen-chat/turn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ householdId: famAUuid, scope: famA, message: 'Hello A' }),
        }),
        ctx.app.request('/api/agents/kitchen-chat/turn', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ householdId: famBUuid, scope: famB, message: 'Hello B' }),
        }),
      ])
      const turnA = (await turnARes.json()) as { ok: boolean; response: string; provider: string }
      const turnB = (await turnBRes.json()) as { ok: boolean; response: string; provider: string }
      expect(turnA.ok).toBe(true)
      expect(turnB.ok).toBe(true)
      expect(turnA.provider).toBe('xai')
      expect(turnB.provider).toBe('xai')
      expect(turnA.response).toBe('Reply strictly for Family A')
      expect(turnB.response).toBe('Reply strictly for Family B')
    } finally {
      await ctx.close()
      if (prevXai === undefined) delete process.env.XAI_API_KEY
      else process.env.XAI_API_KEY = prevXai
      if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY
      else process.env.OPENAI_API_KEY = prevOpenAi
    }
  })

  test('Challenger Parity Fixes: custom-header STT/TTS/Decision/Realtime, explicit unverified rejection, hasReadyChatProvider parity, and clientSecret trim', async () => {
    const famA = 'household:dddddddd-dddd-4ddd-8ddd-dddddddddddd' as const
    const envKeys = [
      'XAI_API_KEY',
      'OPENAI_API_KEY',
      'DEEPSEEK_API_KEY',
      'META_API_KEY',
      'LLAMA_API_KEY',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'GOOGLE_API_KEY',
      'RADIANCE_BASE_URL',
      'RADIANCE_API_KEY',
    ] as const
    const prevEnv: Record<string, string | undefined> = {}
    for (const k of envKeys) {
      prevEnv[k] = process.env[k]
      delete process.env[k]
    }

    const ctx = makeTestApp()
    const capturedHeaders: Array<{ url: string; headers: Headers }> = []
    let realtimeSecretPayload: Record<string, unknown> = { value: '   ' }
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      capturedHeaders.push({ url, headers: new Headers(init?.headers) })
      if (url.includes('/audio/transcriptions')) {
        return new Response(JSON.stringify({ text: 'custom header stt ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/audio/speech')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg' },
        })
      }
      if (url.includes('/systemone') || url.includes('/decisions') || url.includes('typesafe')) {
        return new Response(JSON.stringify({ answers: { q1: 'yes' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/realtime/client_secrets')) {
        return new Response(JSON.stringify(realtimeSecretPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('unexpected', { status: 500 })
    }) as unknown as typeof fetch)

    try {
      const master = getSecretsMasterKey()

      // Seed custom-header chat, decision, STT, TTS, and realtime providers in famA + unverified openai-whisper/openai-tts
      await ctx.providers.saveProviderRecord(
        {
          id: 'custom-chat',
          lane: 'chat',
          label: 'Custom Header Chat',
          runtimeApi: 'openai-completions',
          baseUrl: 'https://gw.example.com/v1',
          authMode: 'custom-header',
          encryptedSecret: null,
          secretMask: null,
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: true,
          enabled: true,
          verified: true,
          lastTestedAt: new Date(),
          lastTestLatencyMs: 5,
          lastTestMessage: 'ok',
          lastTestError: null,
          configJson: { defaultModel: 'gw-chat', customHeaders: { 'X-Gateway-Key': 'gw-123' } },
          updatedAt: new Date(),
        },
        famA,
      )
      await ctx.providers.saveProviderRecord(
        {
          id: 'custom-decision',
          lane: 'decision',
          label: 'Custom Header Decision',
          runtimeApi: 'systemone',
          baseUrl: 'https://dec.example.com/v1',
          authMode: 'custom-header',
          encryptedSecret: null,
          secretMask: null,
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: true,
          enabled: true,
          verified: true,
          lastTestedAt: new Date(),
          lastTestLatencyMs: 5,
          lastTestMessage: 'ok',
          lastTestError: null,
          configJson: { defaultModel: 'jev-1', customHeaders: { 'X-Dec-Auth': 'dec-456' } },
          updatedAt: new Date(),
        },
        famA,
      )
      await ctx.providers.saveProviderRecord(
        {
          id: 'custom-stt',
          lane: 'stt',
          label: 'Custom Header STT',
          runtimeApi: 'openai-whisper',
          baseUrl: 'https://stt.example.com/v1',
          authMode: 'custom-header',
          encryptedSecret: null,
          secretMask: null,
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: true,
          enabled: true,
          verified: true,
          lastTestedAt: new Date(),
          lastTestLatencyMs: 5,
          lastTestMessage: 'ok',
          lastTestError: null,
          configJson: { defaultModel: 'whisper-1', customHeaders: { 'X-Stt-Token': 'stt-789' } },
          updatedAt: new Date(),
        },
        famA,
      )
      await ctx.providers.saveProviderRecord(
        {
          id: 'custom-tts',
          lane: 'voice',
          label: 'Custom Header TTS',
          runtimeApi: 'openai-tts',
          baseUrl: 'https://tts.example.com/v1',
          authMode: 'custom-header',
          encryptedSecret: null,
          secretMask: null,
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: true,
          enabled: true,
          verified: true,
          lastTestedAt: new Date(),
          lastTestLatencyMs: 5,
          lastTestMessage: 'ok',
          lastTestError: null,
          configJson: { defaultModel: 'tts-1', customHeaders: { 'X-Tts-Token': 'tts-999' } },
          updatedAt: new Date(),
        },
        famA,
      )
      await ctx.providers.saveProviderRecord(
        {
          id: 'xai-realtime',
          lane: 'voice',
          label: 'Custom Header Realtime',
          runtimeApi: 'xai-realtime',
          baseUrl: 'wss://rt.example.com/v1/realtime',
          authMode: 'custom-header',
          encryptedSecret: null,
          secretMask: null,
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: true,
          enabled: true,
          verified: true,
          lastTestedAt: new Date(),
          lastTestLatencyMs: 5,
          lastTestMessage: 'ok',
          lastTestError: null,
          configJson: { customHeaders: { 'X-Rt-Token': 'rt-000' } },
          updatedAt: new Date(),
        },
        famA,
      )
      // Unverified providers alongside verified custom-header ones
      await ctx.providers.saveProviderRecord(
        {
          id: 'openai-whisper',
          lane: 'stt',
          label: 'OpenAI Whisper',
          runtimeApi: 'openai-whisper',
          baseUrl: 'https://api.openai.com/v1',
          authMode: 'api-key',
          encryptedSecret: encryptSecret('sk-unverified-stt', master, famA),
          secretMask: 'sk-u••••-stt',
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: false,
          enabled: true,
          verified: false,
          lastTestedAt: null,
          lastTestLatencyMs: null,
          lastTestMessage: null,
          lastTestError: null,
          configJson: {},
          updatedAt: new Date(),
        },
        famA,
      )
      await ctx.providers.saveProviderRecord(
        {
          id: 'openai-tts',
          lane: 'voice',
          label: 'OpenAI TTS',
          runtimeApi: 'openai-tts',
          baseUrl: 'https://api.openai.com/v1',
          authMode: 'api-key',
          encryptedSecret: encryptSecret('sk-unverified-tts', master, famA),
          secretMask: 'sk-u••••-tts',
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: true,
          enabled: true,
          verified: false,
          lastTestedAt: null,
          lastTestLatencyMs: null,
          lastTestMessage: null,
          lastTestError: null,
          configJson: {},
          updatedAt: new Date(),
        },
        famA,
      )

      // 1a. Custom-header STT forwards X-Stt-Token
      const sttForm = new FormData()
      sttForm.append('audio', new File([new Uint8Array([1, 2, 3])], 'clip.webm', { type: 'audio/webm' }))
      sttForm.append('scope', famA)
      sttForm.append('providerId', 'custom-stt')
      const sttRes = await ctx.app.request('/api/ai/transcribe', { method: 'POST', body: sttForm })
      const sttBody = (await sttRes.json()) as { ok: boolean; text: string; provider: string }
      expect(sttBody.ok).toBe(true)
      expect(sttBody.provider).toBe('custom-stt')
      expect(capturedHeaders.at(-1)?.headers.get('x-stt-token')).toBe('stt-789')

      // 1b. Custom-header TTS forwards X-Tts-Token
      const ttsRes = await ctx.app.request('/api/ai/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Hello', scope: famA, providerId: 'custom-tts' }),
      })
      expect(ttsRes.status).toBe(200)
      expect(capturedHeaders.at(-1)?.headers.get('x-tts-token')).toBe('tts-999')

      // 1c. Custom-header Decision tool forwards X-Dec-Auth
      const toolCtx: ToolExecutionContext = {
        dbRuntime: ctx.dbRuntime,
        providers: ctx.providers,
        browserClient: new BrowserServiceClient(),
        scope: famA,
        sessionId: 'dec-test',
        collectedProductCards: [],
        collectedLoggedItems: [],
        trace: [],
      }
      const decRes = await dispatchTool(
        'run_decision_judge',
        {
          providerId: 'custom-decision',
          stateText: 'Check custom header',
          questions: [{ id: 'q1', kind: 'choice', prompt: 'ok?', options: ['yes', 'no'] }],
        },
        toolCtx,
      )
      expect(decRes.ok).toBe(true)
      expect(capturedHeaders.at(-1)?.headers.get('x-dec-auth')).toBe('dec-456')

      // 1d + 4. Custom-header Realtime forwards X-Rt-Token to custom baseUrl, AND whitespace clientSecret falls back to modular (or 503 if modular disabled)
      const sessionModularFallback = await ctx.app.request('/api/ai/voice/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: famA, mode: 'realtime' }),
      })
      const modularFallbackBody = (await sessionModularFallback.json()) as { ok: boolean; mode: string; clientSecret?: string }
      expect(capturedHeaders.at(-1)?.url).toBe('https://rt.example.com/v1/realtime/client_secrets')
      expect(capturedHeaders.at(-1)?.headers.get('x-rt-token')).toBe('rt-000')
      // Whitespace clientSecret must NOT produce a realtime 200 session!
      expect(modularFallbackBody.mode).toBe('modular')
      expect(modularFallbackBody.clientSecret).toBeUndefined()

      // When upstream returns trimmed token, realtime succeeds
      realtimeSecretPayload = { value: '  rt_live_trimmed_123  ' }
      const sessionRtOk = await ctx.app.request('/api/ai/voice/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: famA, mode: 'realtime' }),
      })
      const rtOkBody = (await sessionRtOk.json()) as { ok: boolean; mode: string; clientSecret: string }
      expect(rtOkBody.ok).toBe(true)
      expect(rtOkBody.mode).toBe('realtime')
      expect(rtOkBody.clientSecret).toBe('rt_live_trimmed_123')

      // 2. Explicit unverified providerId NEVER falls back to another verified provider
      const prevFetches = capturedHeaders.length
      const unverifiedSttForm = new FormData()
      unverifiedSttForm.append('audio', new File([new Uint8Array([1, 2])], 'clip.webm', { type: 'audio/webm' }))
      unverifiedSttForm.append('scope', famA)
      unverifiedSttForm.append('providerId', 'openai-whisper')
      const unvSttRes = await ctx.app.request('/api/ai/transcribe', { method: 'POST', body: unverifiedSttForm })
      const unvSttBody = (await unvSttRes.json()) as { ok: boolean; fallbackBrowser: boolean }
      expect(unvSttBody.ok).toBe(false)
      expect(unvSttBody.fallbackBrowser).toBe(true)

      const unvTtsRes = await ctx.app.request('/api/ai/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Nope', scope: famA, providerId: 'openai-tts' }),
      })
      expect(unvTtsRes.status).toBe(503)
      expect(capturedHeaders.length).toBe(prevFetches)

      const unvDec = await ctx.providers.resolveDecisionProvider('openai-decisions', undefined, famA)
      expect(unvDec.ok).toBe(false)

      // 3. hasReadyChatProvider parity: expired OAuth + invalid DB baseUrl with env fallbacks
      const siteCtx = makeTestApp()
      try {
        await siteCtx.providers.saveProviderRecord(
          {
            id: 'xai',
            lane: 'chat',
            label: 'xAI Expired OAuth',
            runtimeApi: 'openai-completions',
            baseUrl: 'https://api.x.ai/v1',
            authMode: 'oauth',
            encryptedSecret: encryptSecret(
              JSON.stringify({ access: 'expired', refresh: '', expires: Date.now() - 120_000 }),
              master,
              'site',
            ),
            secretMask: 'expi••••ired',
            oauthAccountEmail: 'expired@xai.test',
            oauthExpiresAt: new Date(Date.now() - 120_000),
            isCustom: false,
            enabled: true,
            verified: true,
            lastTestedAt: null,
            lastTestLatencyMs: null,
            lastTestMessage: null,
            lastTestError: null,
            configJson: {},
            updatedAt: new Date(),
          },
          'site',
        )
        expect(await siteCtx.providers.hasReadyChatProvider('site')).toBe(false)

        // Invalid DB baseUrl with env key set must STILL return false
        process.env.XAI_API_KEY = 'sk-env-xai'
        process.env.RADIANCE_BASE_URL = 'http://localhost:11434/v1'
        await siteCtx.providers.saveProviderRecord(
          {
            id: 'xai',
            lane: 'chat',
            label: 'xAI Bad URL',
            runtimeApi: 'openai-completions',
            baseUrl: 'not-a-url',
            authMode: 'api-key',
            encryptedSecret: null,
            secretMask: null,
            oauthAccountEmail: null,
            oauthExpiresAt: null,
            isCustom: false,
            enabled: true,
            verified: false,
            lastTestedAt: null,
            lastTestLatencyMs: null,
            lastTestMessage: null,
            lastTestError: null,
            configJson: {},
            updatedAt: new Date(),
          },
          'site',
        )
        await siteCtx.providers.saveProviderRecord(
          {
            id: 'radiance-local',
            lane: 'chat',
            label: 'Bad Radiance',
            runtimeApi: 'openai-completions',
            baseUrl: 'not-a-url',
            authMode: 'none',
            encryptedSecret: null,
            secretMask: null,
            oauthAccountEmail: null,
            oauthExpiresAt: null,
            isCustom: true,
            enabled: true,
            verified: false,
            lastTestedAt: null,
            lastTestLatencyMs: null,
            lastTestMessage: null,
            lastTestError: null,
            configJson: {},
            updatedAt: new Date(),
          },
          'site',
        )
        expect(await siteCtx.providers.hasReadyChatProvider('site')).toBe(false)
      } finally {
        await siteCtx.close()
      }
    } finally {
      fetchSpy.mockRestore()
      await ctx.close()
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  test('Remediation Iter 4: resolveChatExecution expired OAuth/invalid baseUrl parity, ghost OAuth, non-UUID fail-closed, strict scope, enqueue scope & get_dinnerware_profiles binding', async () => {
    const envKeys = [
      'XAI_API_KEY',
      'OPENAI_API_KEY',
      'DEEPSEEK_API_KEY',
      'META_API_KEY',
      'LLAMA_API_KEY',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'GOOGLE_API_KEY',
      'RADIANCE_BASE_URL',
      'RADIANCE_API_KEY',
    ] as const
    const prevEnv: Record<string, string | undefined> = {}
    for (const k of envKeys) {
      prevEnv[k] = process.env[k]
      delete process.env[k]
    }
    process.env.XAI_API_KEY = 'sk-env-should-not-leak'

    const fetchCalls: string[] = []
    const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      fetchCalls.push(url)
      return new Response('unexpected fetch', { status: 500 })
    }) as unknown as typeof fetch)

    const ctx = makeTestApp()
    const famAUuid = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    const famA = `household:${famAUuid}` as const
    const master = getSecretsMasterKey()

    try {
      // 1. Strict parseProviderScope rejects empty, whitespace, trailing whitespace, and traversal
      expect(parseProviderScope(undefined)).toBe('site')
      expect(parseProviderScope(null)).toBe('site')
      expect(() => parseProviderScope('')).toThrow()
      expect(() => parseProviderScope('   ')).toThrow()
      expect(() => parseProviderScope('site ')).toThrow()
      expect(() => parseProviderScope('household:fam-a ')).toThrow()
      expect(() => parseProviderScope('household:../site')).toThrow()

      // 2. Query ?scope=invalid, whitespace scope, and household:../site return 400 on /turn & /analyze-meal
      for (const badQuery of ['invalid', 'household:../site', '   ']) {
        const turnBadQ = await ctx.app.request(`/api/agents/kitchen-chat/turn?scope=${encodeURIComponent(badQuery)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ householdId: famAUuid, message: 'Hi' }),
        })
        expect(turnBadQ.status).toBe(400)

        const visBadQ = await ctx.app.request(`/api/vision/analyze-meal?scope=${encodeURIComponent(badQuery)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ householdId: famAUuid, imageBase64: 'YWJj' }),
        })
        expect(visBadQ.status).toBe(400)
      }

      // 3. product-researcher cannot run under household:* scope (HTTP 400 + direct runner fail closed)
      const prodForced = await ctx.app.request('/api/agents/product-researcher/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ householdId: famAUuid, scope: famA, message: 'Search Fairlife' }),
      })
      expect(prodForced.status).toBe(400)
      const prodForcedBody = (await prodForced.json()) as { ok: boolean }
      expect(prodForcedBody.ok).toBe(false)

      const directProdUpper = await ctx.runner.runTurn({
        agentId: 'PRODUCT-RESEARCHER',
        scope: famA,
        message: 'Search Fairlife',
      })
      expect(directProdUpper.ok).toBe(false)

      // 4. Non-UUID householdId with omitted scope fails closed across turn, vision, solidify, transcribe, speak, voice/session
      const nonUuidTurn = await ctx.app.request('/api/agents/kitchen-chat/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ householdId: 'fam-a', message: 'Hi' }),
      })
      expect(nonUuidTurn.status).toBe(400)

      const nonUuidVision = await ctx.app.request('/api/vision/analyze-meal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ householdId: 'fam-a', imageBase64: 'YWJj' }),
      })
      expect(nonUuidVision.status).toBe(400)

      ctx.dbRuntime.memory.foodLogs.set('log-non-uuid', {
        id: 'log-non-uuid',
        householdId: 'fam-a',
        memberId: 'mem-1',
        logDate: '2026-12-14',
        mealSlot: 'lunch',
        productId: null,
        recipeId: null,
        title: 'mystery snack',
        rawInputText: 'mystery snack',
        photoUrl: null,
        captureMethod: 'manual',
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
      const nonUuidSolidify = await ctx.solidifier.solidify('log-non-uuid')
      expect(nonUuidSolidify.ok).toBe(false)
      expect(nonUuidSolidify.error).toContain('UUID')

      const sttForm = new FormData()
      sttForm.append('audio', new File([new Uint8Array([1, 2])], 'a.webm', { type: 'audio/webm' }))
      sttForm.append('householdId', 'fam-a')
      expect((await ctx.app.request('/api/ai/transcribe', { method: 'POST', body: sttForm })).status).toBe(400)

      expect(
        (
          await ctx.app.request('/api/ai/speak', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'Hello', householdId: 'fam-a' }),
          })
        ).status,
      ).toBe(400)

      expect(
        (
          await ctx.app.request('/api/ai/voice/session', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ householdId: 'fam-a', mode: 'modular' }),
          })
        ).status,
      ).toBe(400)
      expect(fetchCalls.length).toBe(0)

      // 5. Ghost OAuth (oauthAccountEmail without encryptedSecret) is NOT ready
      await ctx.providers.saveProviderRecord(
        {
          id: 'xai',
          lane: 'chat',
          label: 'Ghost OAuth',
          runtimeApi: 'openai-completions',
          baseUrl: 'https://api.x.ai/v1',
          authMode: 'oauth',
          encryptedSecret: null,
          secretMask: null,
          oauthAccountEmail: 'ghost@x.ai',
          oauthExpiresAt: null,
          isCustom: false,
          enabled: true,
          verified: true,
          lastTestedAt: null,
          lastTestLatencyMs: null,
          lastTestMessage: null,
          lastTestError: null,
          configJson: {},
          updatedAt: new Date(),
        },
        famA,
      )
      expect(await ctx.providers.hasReadyChatProvider(famA)).toBe(false)
      const ghostExec = await ctx.providers.resolveChatExecution('xai', 'grok-4', famA)
      expect(ghostExec.ok).toBe(false)
      expect(ghostExec.authSource).toBe('unconfigured')

      // 6. Expired OAuth & explicit empty/invalid baseUrl fail closed in BOTH resolveChatExecution & /api/ai/voice/session (modular)
      await ctx.providers.saveProviderRecord(
        {
          id: 'openai-whisper',
          lane: 'stt',
          label: 'STT',
          runtimeApi: 'openai-whisper',
          baseUrl: 'https://api.openai.com/v1',
          authMode: 'api-key',
          encryptedSecret: encryptSecret('sk-stt', master, famA),
          secretMask: 'sk-s••••t',
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: false,
          enabled: true,
          verified: true,
          lastTestedAt: new Date(),
          lastTestLatencyMs: 5,
          lastTestMessage: 'ok',
          lastTestError: null,
          configJson: {},
          updatedAt: new Date(),
        },
        famA,
      )
      await ctx.providers.saveProviderRecord(
        {
          id: 'openai-tts',
          lane: 'voice',
          label: 'TTS',
          runtimeApi: 'openai-tts',
          baseUrl: 'https://api.openai.com/v1',
          authMode: 'api-key',
          encryptedSecret: encryptSecret('sk-tts', master, famA),
          secretMask: 'sk-t••••s',
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: false,
          enabled: true,
          verified: true,
          lastTestedAt: new Date(),
          lastTestLatencyMs: 5,
          lastTestMessage: 'ok',
          lastTestError: null,
          configJson: {},
          updatedAt: new Date(),
        },
        famA,
      )
      await ctx.providers.saveProviderRecord(
        {
          id: 'xai',
          lane: 'chat',
          label: 'xAI Expired OAuth',
          runtimeApi: 'openai-completions',
          baseUrl: 'https://api.x.ai/v1',
          authMode: 'oauth',
          encryptedSecret: encryptSecret(
            JSON.stringify({ access: 'expired-tok', refresh: '', expires: Date.now() - 60_000 }),
            master,
            famA,
          ),
          secretMask: 'expi••••ok',
          oauthAccountEmail: 'expired@x.ai',
          oauthExpiresAt: new Date(Date.now() - 60_000),
          isCustom: false,
          enabled: true,
          verified: true,
          lastTestedAt: null,
          lastTestLatencyMs: null,
          lastTestMessage: null,
          lastTestError: null,
          configJson: {},
          updatedAt: new Date(),
        },
        famA,
      )
      expect(await ctx.providers.hasReadyChatProvider(famA)).toBe(false)
      const expiredExec = await ctx.providers.resolveChatExecution('xai', 'grok-4', famA)
      expect(expiredExec.ok).toBe(false)
      expect(expiredExec.authSource).toBe('unconfigured')

      const modularExpiredVoice = await ctx.app.request('/api/ai/voice/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: famA, mode: 'modular' }),
      })
      expect(modularExpiredVoice.status).toBe(503)

      // Even in 'site' scope with XAI_API_KEY env var set, expired OAuth & empty/invalid baseUrl fail closed
      await ctx.providers.saveProviderRecord(
        {
          id: 'xai',
          lane: 'chat',
          label: 'xAI Empty URL',
          runtimeApi: 'openai-completions',
          baseUrl: '',
          authMode: 'api-key',
          encryptedSecret: encryptSecret('sk-site-xai', master, 'site'),
          secretMask: 'sk-s••••ai',
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: false,
          enabled: true,
          verified: true,
          lastTestedAt: null,
          lastTestLatencyMs: null,
          lastTestMessage: null,
          lastTestError: null,
          configJson: {},
          updatedAt: new Date(),
        },
        'site',
      )
      expect(await ctx.providers.hasReadyChatProvider('site')).toBe(false)
      const emptyUrlExec = await ctx.providers.resolveChatExecution('xai', 'grok-4', 'site')
      expect(emptyUrlExec.ok).toBe(false)
      expect(emptyUrlExec.authSource).toBe('unconfigured')

      await ctx.providers.saveProviderRecord(
        {
          id: 'xai',
          lane: 'chat',
          label: 'xAI Invalid URL',
          runtimeApi: 'openai-completions',
          baseUrl: 'not-a-url',
          authMode: 'api-key',
          encryptedSecret: encryptSecret('sk-site-xai', master, 'site'),
          secretMask: 'sk-s••••ai',
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: false,
          enabled: true,
          verified: true,
          lastTestedAt: null,
          lastTestLatencyMs: null,
          lastTestMessage: null,
          lastTestError: null,
          configJson: {},
          updatedAt: new Date(),
        },
        'site',
      )
      expect((await ctx.providers.resolveChatExecution('xai', 'grok-4', 'site')).ok).toBe(false)

      // 7. solidifier.enqueue preserves explicit scope on ?background=true
      const famBUuid = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
      const famB = `household:${famBUuid}` as const
      const fauxBg = fauxProvider({
        provider: 'faux-bg-solidifier',
        models: [{ id: 'bg-model', reasoning: false, input: ['text'], contextWindow: 64000 }],
      })
      fauxBg.setResponses([
        fauxAssistantMessage(
          [
            fauxToolCall('solidify_log_item', {
              logId: 'log-bg-scope',
              title: 'Oikos Greek Yogurt',
              servings: 1,
              grams: 150,
              calories: 140,
              proteinG: 20,
              carbsG: 8,
              fatG: 3,
              enrichmentStatus: 'verified',
              enrichmentNotes: 'Verified via famB scope',
            }),
          ],
          { stopReason: 'toolUse' },
        ),
        fauxAssistantMessage([fauxText('Done')], { stopReason: 'stop' }),
      ])
      ctx.providers.registerRuntimeProvider(fauxBg.provider, famB)
      await ctx.providers.updateAgentConfig('log-solidifier', {
        providerId: 'faux-bg-solidifier',
        modelId: 'bg-model',
      })
      ctx.dbRuntime.memory.foodLogs.set('log-bg-scope', {
        id: 'log-bg-scope',
        householdId: famAUuid,
        memberId: 'mem-1',
        logDate: '2026-12-14',
        mealSlot: 'dinner',
        productId: null,
        recipeId: null,
        title: 'mystery snack xyz',
        rawInputText: 'mystery snack xyz',
        photoUrl: null,
        captureMethod: 'manual',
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
      const bgRes = await ctx.app.request(`/api/solidify/log-bg-scope?background=true&scope=${encodeURIComponent(famB)}`, {
        method: 'POST',
      })
      expect(bgRes.status).toBe(202)
      await new Promise((r) => setTimeout(r, 40))
      const solidifiedBg = ctx.dbRuntime.memory.foodLogs.get('log-bg-scope')
      expect(solidifiedBg?.enrichmentStatus).toBe('verified')
      expect(solidifiedBg?.enrichmentNotes).toBe('Verified via famB scope')

      // 8. get_dinnerware_profiles ignores args.householdId and uses ctx.householdId strictly
      const requestedHouseholdIds: string[] = []
      const fakeDbRunSafe = spyOn(ctx.dbRuntime, 'runSafe').mockImplementation(async (fn) => {
        const fakeDb = {
          select() {
            return {
              from() {
                return {
                  where() {
                    requestedHouseholdIds.push('queried')
                    return { limit: async () => [] }
                  },
                }
              },
            }
          },
        }
        return await fn(fakeDb as never)
      })
      const dwRes = await dispatchTool(
        'get_dinnerware_profiles',
        { householdId: famAUuid },
        {
          dbRuntime: ctx.dbRuntime,
          providers: ctx.providers,
          browserClient: new BrowserServiceClient(),
          householdId: 'non-uuid-ctx',
          sessionId: 'dw-test',
          collectedProductCards: [],
          collectedLoggedItems: [],
          trace: [],
        },
      )
      expect(dwRes.ok).toBe(true)
      expect(requestedHouseholdIds.length).toBe(0)
      fakeDbRunSafe.mockRestore()
    } finally {
      fetchSpy.mockRestore()
      await ctx.close()
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })
})

describe('Google AI (Gemini API key) & Google AI Ultra plan (OAuth PKCE + DPoP)', () => {
  const DPOP_KEY = { kty: 'EC', crv: 'P-256', x: 'x-coord', y: 'y-coord', d: 'private-d' }
  const AUTH_URL =
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=cid.apps.googleusercontent.com&redirect_uri=http%3A%2F%2F127.0.0.1%3A53682%2Foauth2callback&response_type=code&state=STATE-XYZ&nonce=n1'

  function googleListingFetch(calls: string[]): typeof fetch {
    return (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const auth = new Headers(init?.headers).get('authorization') ?? ''
      calls.push(`${url} ${auth}`)
      return new Response(
        JSON.stringify({
          models: [
            { name: 'models/gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-4-carbon', displayName: 'Gemini 4 Carbon', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch
  }

  test('Google AI Ultra OAuth: start -> auth URL + manual paste input -> encrypted DPoP credential -> status -> live discovery -> refresh -> signout', async () => {
    const seenInput: { value: string | null } = { value: null }
    const refreshCalls: Array<Record<string, unknown>> = []
    const ultraFlow: OAuthAuth = {
      name: 'Google AI Ultra plan (mock)',
      async login(interaction) {
        interaction.notify({ type: 'auth_url', url: AUTH_URL })
        interaction.notify({
          type: 'info',
          message: "Requests on the Google AI Ultra plan follow Google's Unpaid Services terms.",
          links: [{ label: 'Unpaid Services terms', url: 'https://ai.google.dev/gemini-api/terms#unpaid-services' }],
        })
        const pasted = await interaction.prompt({
          type: 'manual_code',
          message: 'Paste the final URL from its address bar here:',
          placeholder: 'http://127.0.0.1:53682/oauth2callback',
          signal: interaction.signal,
        })
        seenInput.value = pasted
        const url = new URL(pasted)
        if (url.searchParams.get('state') !== 'STATE-XYZ') throw new Error('Sign-in state mismatch')
        if (url.searchParams.get('code') !== '4/0AQSTgQ-code') throw new Error('Missing authorization code')
        interaction.notify({ type: 'progress', message: 'Finishing sign-in...' })
        return {
          type: 'oauth',
          access: 'ya29.ultra-access-1',
          refresh: '1//ultra-refresh',
          expires: Date.now() + 3600_000,
          email: 'chef@gmail.test',
          dpopKey: DPOP_KEY,
        } as OAuthCredential
      },
      async refresh(cred) {
        refreshCalls.push(cred as unknown as Record<string, unknown>)
        return { ...cred, access: 'ya29.ultra-access-2', expires: Date.now() + 3600_000, dpopNonce: 'nonce-2' } as OAuthCredential
      },
      async toAuth(cred) {
        return { headers: { Authorization: `Bearer ${cred.access}` } }
      },
    }

    const listingCalls: string[] = []
    const ctx = makeTestApp({
      oauthOptions: { flows: { 'google-ai-ultra': ultraFlow }, deviceCodeWaitMs: 1000 },
      providerOptions: { fetchImpl: googleListingFetch(listingCalls) },
    })

    // 1. Start: response carries the Google auth URL, the unpaid-services notice and the manual-paste prompt.
    const startRes = await ctx.app.request('/api/oauth/google-ai-ultra/start', { method: 'POST' })
    expect(startRes.status).toBe(200)
    const started = (await startRes.json()) as {
      ok: boolean
      providerId: string
      signedIn: boolean
      login: { phase: string; verificationUri: string; notice: string; noticeLinks: Array<{ url: string }> }
    }
    expect(started.ok).toBe(true)
    expect(started.providerId).toBe('google-ai-ultra')
    expect(started.signedIn).toBe(false)
    expect(started.login.phase).toBe('waiting')
    expect(started.login.verificationUri).toBe(AUTH_URL)
    expect(started.login.notice).toContain('Unpaid Services')
    expect(started.login.noticeLinks[0]!.url).toContain('unpaid-services')

    await new Promise((r) => setTimeout(r, 10))
    const waitingRes = await ctx.app.request('/api/oauth/google-ai-ultra/status')
    const waiting = (await waitingRes.json()) as { login: { inputRequired: boolean; inputPlaceholder: string } }
    expect(waiting.login.inputRequired).toBe(true)
    expect(waiting.login.inputPlaceholder).toBe('http://127.0.0.1:53682/oauth2callback')

    // 2. Empty input rejected; bare authorization code is rebuilt into the full loopback callback URL.
    const emptyRes = await ctx.app.request('/api/oauth/google-ai-ultra/input', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: '   ' }),
    })
    expect(emptyRes.status).toBe(400)

    const inputRes = await ctx.app.request('/api/oauth/google-ai-ultra/input', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: '4/0AQSTgQ-code' }),
    })
    expect(inputRes.status).toBe(200)
    const afterInput = (await inputRes.json()) as { ok: boolean; signedIn: boolean; account: string; login: { phase: string } }
    expect(seenInput.value).toBe('http://127.0.0.1:53682/oauth2callback?state=STATE-XYZ&code=4%2F0AQSTgQ-code')
    expect(afterInput.ok).toBe(true)
    expect(afterInput.signedIn).toBe(true)
    expect(afterInput.account).toBe('chef@gmail.test')
    expect(afterInput.login.phase).toBe('done')

    // Input after completion is rejected (no waiting sign-in).
    const lateRes = await ctx.app.request('/api/oauth/google-ai-ultra/input', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: '4/0AQSTgQ-code' }),
    })
    expect(lateRes.status).toBe(409)

    // 3. Stored encrypted with the DPoP key preserved for refreshes.
    const stored = await ctx.providers.getProviderRecord('google-ai-ultra')
    expect(stored?.authMode).toBe('oauth')
    expect(stored?.runtimeApi).toBe('google-interactions')
    expect(stored?.baseUrl).toBe('https://generativelanguage.googleapis.com/v1beta')
    expect(stored?.encryptedSecret).not.toContain('ya29.ultra-access-1')
    const blob = JSON.parse(decryptSecret(stored!.encryptedSecret!, getSecretsMasterKey(), 'site')) as {
      access: string
      extra: { dpopKey: typeof DPOP_KEY }
    }
    expect(blob.access).toBe('ya29.ultra-access-1')
    expect(blob.extra.dpopKey).toEqual(DPOP_KEY)

    // 4. Background live model discovery used the Bearer token and saved Gemini chat models.
    await new Promise((r) => setTimeout(r, 30))
    expect(listingCalls.some((c) => c.includes('/v1beta/models') && c.includes('Bearer ya29.ultra-access-1'))).toBe(true)
    const discovered = await ctx.providers.getProviderRecord('google-ai-ultra')
    expect(discovered?.configJson.modelIds).toEqual(['gemini-4-hydrogen', 'gemini-4-carbon'])
    expect(discovered?.configJson.defaultModel).toBe('gemini-4-hydrogen')

    // 5. Expired token is refreshed with the stored DPoP key and runs on google-interactions with Bearer auth.
    await ctx.providers.saveOAuthCredential({
      providerId: 'google-ai-ultra',
      credential: {
        type: 'oauth',
        access: 'ya29.ultra-expired',
        refresh: '1//ultra-refresh',
        expires: Date.now() - 1000,
        dpopKey: DPOP_KEY,
      } as OAuthCredential,
      accountEmail: 'chef@gmail.test',
      resetVerification: false,
    })
    const exec = await ctx.providers.resolveChatExecution('google-ai-ultra', 'gemini-4-carbon')
    expect(exec.ok).toBe(true)
    expect(exec.authSource).toBe('db-oauth')
    expect(exec.runtimeApi).toBe('google-interactions')
    expect(exec.apiKey).toBe('ya29.ultra-access-2')
    expect(exec.piModel.api).toBe('google-interactions')
    expect(exec.piModel.contextWindow).toBe(1048576)
    expect(exec.visionCapable).toBe(true)
    expect(refreshCalls).toHaveLength(1)
    expect(refreshCalls[0]!.dpopKey).toEqual(DPOP_KEY)
    expect(refreshCalls[0]!.refresh).toBe('1//ultra-refresh')
    const refreshedBlob = JSON.parse(
      decryptSecret((await ctx.providers.getProviderRecord('google-ai-ultra'))!.encryptedSecret!, getSecretsMasterKey(), 'site'),
    ) as { access: string; extra: { dpopKey: unknown; dpopNonce: string } }
    expect(refreshedBlob.access).toBe('ya29.ultra-access-2')
    expect(refreshedBlob.extra.dpopKey).toEqual(DPOP_KEY)
    expect(refreshedBlob.extra.dpopNonce).toBe('nonce-2')

    // 6. Sign-out clears the token but keeps the OAuth-only provider in oauth mode.
    const signoutRes = await ctx.app.request('/api/oauth/google-ai-ultra/signout', { method: 'POST' })
    expect(signoutRes.status).toBe(200)
    const afterSignout = await ctx.providers.getProviderRecord('google-ai-ultra')
    expect(afterSignout?.authMode).toBe('oauth')
    expect(afterSignout?.encryptedSecret).toBeNull()

    await ctx.close()
  })

  test('Google AI Ultra start requires the app OAuth client (scoped encrypted config or env), and cancel aborts a waiting paste', async () => {
    const savedId = process.env.GOOGLE_AI_ULTRA_CLIENT_ID
    const savedSecret = process.env.GOOGLE_AI_ULTRA_CLIENT_SECRET
    delete process.env.GOOGLE_AI_ULTRA_CLIENT_ID
    delete process.env.GOOGLE_AI_ULTRA_CLIENT_SECRET
    try {
      const ctx = makeTestApp({ oauthOptions: { deviceCodeWaitMs: 200 } })
      const scope = 'household:33333333-3333-4333-8333-333333333333' as const

      const missing = await ctx.app.request('/api/oauth/google-ai-ultra/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope }),
      })
      expect(missing.status).toBe(400)
      const missingBody = (await missing.json()) as { ok: boolean; error: string }
      expect(missingBody.ok).toBe(false)
      expect(missingBody.error).toContain('Client ID')
      expect(await ctx.providers.resolveOAuthClient('google-ai-ultra', scope)).toBeNull()

      // Household-scoped configJson credentials are ignored — Site Admin is the sole authority
      await ctx.providers.saveProviderRecord(
        {
          id: 'google-ai-ultra',
          lane: 'chat',
          label: 'Google AI Ultra Plan',
          runtimeApi: 'google-interactions',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          authMode: 'oauth',
          encryptedSecret: null,
          secretMask: null,
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: false,
          enabled: true,
          verified: false,
          lastTestedAt: null,
          lastTestLatencyMs: null,
          lastTestMessage: null,
          lastTestError: null,
          configJson: {
            oauthClientId: 'fam-client.apps.googleusercontent.com',
            oauthClientSecretEncrypted: encryptSecret('GOCSPX-family-secret', getSecretsMasterKey(), scope),
          } as Record<string, unknown>,
          updatedAt: new Date(),
        },
        scope,
      )
      expect(await ctx.providers.resolveOAuthClient('google-ai-ultra', scope)).toBeNull()
      expect(await ctx.providers.resolveOAuthClient('google-ai-ultra', 'site')).toBeNull()

      // Partial site row (clientId only) must not splice with env secret
      process.env.GOOGLE_AI_ULTRA_CLIENT_ID = 'env-client.apps.googleusercontent.com'
      process.env.GOOGLE_AI_ULTRA_CLIENT_SECRET = 'GOCSPX-env'
      await ctx.providers.saveProviderRecord(
        {
          id: 'google-ai-ultra',
          lane: 'chat',
          label: 'Google AI Ultra Plan',
          runtimeApi: 'google-interactions',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          authMode: 'oauth',
          encryptedSecret: null,
          secretMask: null,
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: false,
          enabled: true,
          verified: false,
          lastTestedAt: null,
          lastTestLatencyMs: null,
          lastTestMessage: null,
          lastTestError: null,
          configJson: {
            oauthClientId: 'partial-site.apps.googleusercontent.com',
          } as Record<string, unknown>,
          updatedAt: new Date(),
        },
        'site',
      )
      expect(await ctx.providers.resolveOAuthClient('google-ai-ultra', scope)).toEqual({
        clientId: 'env-client.apps.googleusercontent.com',
        clientSecret: 'GOCSPX-env',
      })

      // Complete site row takes precedence over env for both site and household scopes
      await ctx.providers.saveProviderRecord(
        {
          id: 'google-ai-ultra',
          lane: 'chat',
          label: 'Google AI Ultra Plan',
          runtimeApi: 'google-interactions',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
          authMode: 'oauth',
          encryptedSecret: null,
          secretMask: null,
          oauthAccountEmail: null,
          oauthExpiresAt: null,
          isCustom: false,
          enabled: true,
          verified: false,
          lastTestedAt: null,
          lastTestLatencyMs: null,
          lastTestMessage: null,
          lastTestError: null,
          configJson: {
            oauthClientId: 'site-client.apps.googleusercontent.com',
            oauthClientSecretEncrypted: encryptSecret('GOCSPX-site-secret', getSecretsMasterKey(), 'site'),
          } as Record<string, unknown>,
          updatedAt: new Date(),
        },
        'site',
      )
      expect(await ctx.providers.resolveOAuthClient('google-ai-ultra', scope)).toEqual({
        clientId: 'site-client.apps.googleusercontent.com',
        clientSecret: 'GOCSPX-site-secret',
      })
      expect(await ctx.providers.resolveOAuthClient('google-ai-ultra', 'site')).toEqual({
        clientId: 'site-client.apps.googleusercontent.com',
        clientSecret: 'GOCSPX-site-secret',
      })
      const resolvedImpl = await ctx.providers.resolveOAuthImpl('google-ai-ultra', scope)
      expect(resolvedImpl.impl?.name).toBe('Google AI Ultra plan')
      await ctx.close()

      // Cancel while the flow waits for a pasted callback rejects the pending prompt cleanly.
      let promptRejected = false
      const waitingFlow: OAuthAuth = {
        name: 'Google AI Ultra plan (waiting mock)',
        async login(interaction) {
          interaction.notify({ type: 'auth_url', url: AUTH_URL })
          try {
            await interaction.prompt({ type: 'manual_code', message: 'Paste URL', signal: interaction.signal })
          } catch (err) {
            promptRejected = true
            throw err
          }
          throw new Error('unreachable')
        },
        async refresh(cred) {
          return cred
        },
        async toAuth(cred) {
          return { headers: { Authorization: `Bearer ${cred.access}` } }
        },
      }
      const ctx2 = makeTestApp({ oauthOptions: { flows: { 'google-ai-ultra': waitingFlow }, deviceCodeWaitMs: 500 } })
      const s = await ctx2.app.request('/api/oauth/google-ai-ultra/start', { method: 'POST' })
      expect(s.status).toBe(200)
      await new Promise((r) => setTimeout(r, 10))
      const cancelRes = await ctx2.app.request('/api/oauth/google-ai-ultra/cancel', { method: 'POST' })
      const cancelled = (await cancelRes.json()) as { ok: boolean; login: { phase: string; inputRequired: boolean } }
      expect(cancelled.ok).toBe(true)
      expect(cancelled.login.phase).toBe('cancelled')
      expect(cancelled.login.inputRequired).toBe(false)
      await new Promise((r) => setTimeout(r, 10))
      expect(promptRejected).toBe(true)
      await ctx2.close()
    } finally {
      if (savedId === undefined) delete process.env.GOOGLE_AI_ULTRA_CLIENT_ID
      else process.env.GOOGLE_AI_ULTRA_CLIENT_ID = savedId
      if (savedSecret === undefined) delete process.env.GOOGLE_AI_ULTRA_CLIENT_SECRET
      else process.env.GOOGLE_AI_ULTRA_CLIENT_SECRET = savedSecret
    }
  })

  test('Google AI (Gemini API key) resolves on google-generative-ai with pi-ai catalog metadata and no hardcoded defaults', async () => {
    const ctx = makeTestApp()
    await ctx.providers.saveProviderRecord({
      id: 'google',
      lane: 'chat',
      label: 'Google AI (Gemini API)',
      runtimeApi: 'google-generative-ai',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      authMode: 'api-key',
      encryptedSecret: encryptSecret('AIza-site-gemini', getSecretsMasterKey(), 'site'),
      secretMask: 'AIza••••mini',
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: true,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: { modelIds: ['gemini-2.5-pro'], defaultModel: 'gemini-2.5-pro' },
      updatedAt: new Date(),
    })
    const exec = await ctx.providers.resolveChatExecution('google', 'gemini-2.5-pro')
    expect(exec.ok).toBe(true)
    expect(exec.authSource).toBe('db-api-key')
    expect(exec.apiKey).toBe('AIza-site-gemini')
    expect(exec.runtimeApi).toBe('google-generative-ai')
    expect(exec.piModel.api).toBe('google-generative-ai')
    expect(exec.piModel.provider).toBe('google')
    expect(exec.piModel.reasoning).toBe(true)
    expect(exec.contextWindow).toBeGreaterThan(128_000)

    // Unknown live-discovered id still resolves (no hardcoded model list gates it)
    const future = await ctx.providers.resolveChatExecution('google', 'gemini-9-ultra-preview')
    expect(future.ok).toBe(true)
    expect(future.modelId).toBe('gemini-9-ultra-preview')
    await ctx.close()
  })

  test('DeepSeek live-discovered models (deepseek-flash, deepseek-v4-pro, snapshot IDs) get 1M context, vision, thinking & DeepSeek wire compat with zero hardcoded fallback lists', async () => {
    for (const def of BUILTIN_CHAT_PROVIDERS) {
      expect(def.fallbackModels).toEqual([])
    }

    const ctx = makeTestApp()
    await ctx.providers.saveProviderRecord({
      id: 'deepseek',
      lane: 'chat',
      label: 'DeepSeek',
      runtimeApi: 'openai-completions',
      baseUrl: 'https://api.deepseek.com/v1',
      authMode: 'api-key',
      encryptedSecret: encryptSecret('sk-deepseek-live-test', getSecretsMasterKey(), 'site'),
      secretMask: 'sk-d••••test',
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: true,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: { modelIds: ['deepseek-flash', 'deepseek-v4-pro'], defaultModel: 'deepseek-flash' },
      updatedAt: new Date(),
    })

    const flash = await ctx.providers.resolveChatExecution('deepseek', 'deepseek-flash')
    expect(flash.ok).toBe(true)
    expect(flash.visionCapable).toBe(true)
    expect(flash.contextWindow).toBe(1_000_000)
    expect(flash.piModel.maxTokens).toBe(384_000)
    expect(flash.piModel.reasoning).toBe(true)
    expect(flash.piModel.input).toEqual(['text', 'image'])
    expect(flash.supportedEfforts).toEqual(['off', 'low', 'high', 'max'])
    const flashCompat = (flash.piModel as { compat?: Record<string, unknown> }).compat
    expect(flashCompat?.thinkingFormat).toBe('deepseek')
    expect(flashCompat?.requiresReasoningContentOnAssistantMessages).toBe(true)

    const pro = await ctx.providers.resolveChatExecution('deepseek', 'deepseek-v4-pro')
    expect(pro.ok).toBe(true)
    expect(pro.visionCapable).toBe(false)
    expect(pro.contextWindow).toBe(1_000_000)
    expect(pro.piModel.maxTokens).toBe(384_000)
    expect(pro.piModel.reasoning).toBe(true)
    expect(pro.supportedEfforts).toEqual(['off', 'high', 'max'])

    // Explicit snapshot IDs (e.g. OpenRouter / aggregators) keep exact model ID while inheriting V4.1 Flash compat
    const snap = await ctx.providers.resolveChatExecution('deepseek', 'deepseek-v4.1-flash-1214')
    expect(snap.ok).toBe(true)
    expect(snap.piModel.id).toBe('deepseek-v4.1-flash-1214')
    expect(snap.visionCapable).toBe(true)
    expect(snap.contextWindow).toBe(1_000_000)
    expect((snap.piModel as { compat?: Record<string, unknown> }).compat?.thinkingFormat).toBe('deepseek')

    await ctx.close()
  })

  test('resolveChatExecution normalizes trailing /interactions baseUrl on baseUrl, piModel.baseUrl, and providerInstance for Google APIs', async () => {
    const ctx = makeTestApp()
    const masterKey = getSecretsMasterKey()

    await ctx.providers.saveProviderRecord({
      id: 'google',
      lane: 'chat',
      label: 'Google Gemini API',
      runtimeApi: 'google-generative-ai',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/interactions/',
      authMode: 'api-key',
      encryptedSecret: encryptSecret('AIza-test-key', masterKey, 'site'),
      secretMask: 'AIza••••-key',
      oauthAccountEmail: null,
      oauthExpiresAt: null,
      isCustom: false,
      enabled: true,
      verified: true,
      lastTestedAt: null,
      lastTestLatencyMs: null,
      lastTestMessage: null,
      lastTestError: null,
      configJson: { modelIds: ['gemini-2.5-flash'], defaultModel: 'gemini-2.5-flash' },
      updatedAt: new Date(),
    })

    const resolved = await ctx.providers.resolveChatExecution('google', 'gemini-2.5-flash', 'site')
    expect(resolved.ok).toBe(true)
    expect(resolved.baseUrl).toBe('https://generativelanguage.googleapis.com/v1beta')
    expect(resolved.piModel.baseUrl).toBe('https://generativelanguage.googleapis.com/v1beta')
    const registered = ctx.providers.models.getProvider(resolved.piModel.provider)
    expect(registered).toBeDefined()
    expect(registered?.baseUrl).toBe('https://generativelanguage.googleapis.com/v1beta')
    const providerAuth = await registered?.auth?.apiKey?.resolve?.({} as never)
    expect(providerAuth?.auth?.baseUrl).toBe('https://generativelanguage.googleapis.com/v1beta')

    await ctx.close()
  })
})
