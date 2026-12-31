import { eq } from 'drizzle-orm'
import { households } from '@meal-plan/db'
import {
  AGENT_ROSTER,
  hasValidCustomHeaders,
  sanitizeCustomHeaders,
  synthesizeSpeech,
  transcribeAudio,
} from '@meal-plan/ai'
import type { SecretScope } from '@meal-plan/ai/secrets'
import { BrowserServiceClient } from '@meal-plan/crawler'
import { isUuid, type AgentDbRuntime } from './db'
import type { AgentDocsManager } from './docs'
import { parseProviderScope, type ProviderManager } from './providers'
import type { AgentRunner } from './runner'
import { resolveEffectiveTimeZone } from './timezone'
import { buildPiTools, dispatchTool, type ToolExecutionContext } from './tools'
import {
  WEB_CAPABLE_TOOL_NAMES,
  extractUrlsFromText,
  normalizeUrlForAllowlist,
  wrapUntrustedWebText,
} from './tools/web-safety'
import {
  buildFoodLogTools,
  executeLogMealCapture,
  getSolidifyEnqueuer,
  type SolidifyEnqueuer,
} from './tools-food-log'

export interface TranscribeEndpointResult {
  ok: boolean
  text?: string
  provider?: string
  latencyMs?: number
  fallbackBrowser?: boolean
  error?: string
}

export interface VoiceSessionRequest {
  agentId?: string
  mode?: 'realtime' | 'modular'
  providerId?: string
  voice?: string
  householdId?: string
  memberId?: string
  timeZone?: string
  scope?: SecretScope
}

export interface VoiceToolCallRequest {
  name: string
  args: Record<string, unknown>
  agentId?: string
  userMessage?: string
  enabledToolNames?: string[]
  allowedFetchUrls?: string[]
  householdId?: string
  memberId?: string
  timeZone?: string
  scope?: SecretScope
  sessionId?: string
}

export interface VoiceToolCallResult {
  ok: boolean
  toolName: string
  immediateConfirmation?: string
  queuedForResearch?: boolean
  raw: unknown
  output: string
  error?: string
}

const VOICE_LOGGING_GUIDANCE = [
  '## Voice Mode Fast Food Logging',
  '- Whenever the user describes a meal, snack, or drink they ate, call `log_meal_capture` with `asyncResearch: true` and `captureMethod: "voice"`, passing their exact spoken words as `rawInputText` (preserving all quantities and user-stated calorie numbers like "100 calories each" or "160 calories").',
  '- NEVER wait for slow web research during voice conversation. As soon as `log_meal_capture` returns, speak a friendly 1-sentence confirmation using its `immediateConfirmation` (e.g., "Logged your Tuna Sandwich and Pepsi — I\'m verifying the exact nutrition in the background.").',
].join('\n')

function resolveVoiceScope(scope?: SecretScope, householdId?: string): SecretScope {
  if (scope !== undefined && scope !== null) return parseProviderScope(scope)
  if (householdId !== undefined && householdId !== null && householdId !== '') {
    if (!isUuid(householdId)) {
      throw new Error('Invalid householdId: expected a UUID when scope is omitted.')
    }
    return parseProviderScope(`household:${householdId}`)
  }
  return 'site'
}

export function createVoiceService(params: {
  providers: ProviderManager
  docsManager: AgentDocsManager
  runner: AgentRunner
  dbRuntime?: AgentDbRuntime
  browserClient?: BrowserServiceClient
  enqueueSolidify?: SolidifyEnqueuer
}) {
  const { providers, docsManager, runner } = params
  const browserClient = params.browserClient ?? new BrowserServiceClient()
  const foodLogTools = buildFoodLogTools({ enqueueSolidify: params.enqueueSolidify })

  async function isHouseholdPantryEnabled(householdId?: string): Promise<boolean> {
    if (!params.dbRuntime) return false
    return await params.dbRuntime.runSafe(
      async (db) => {
        if (!isUuid(householdId)) return false
        const [hh] = await db
          .select({ pantryEnabled: households.pantryEnabled })
          .from(households)
          .where(eq(households.id, householdId))
          .limit(1)
        return Boolean(hh?.pantryEnabled)
      },
      () => Boolean(householdId && params.dbRuntime?.memory.householdPantryEnabled.get(householdId)),
    )
  }

  async function handleTranscribe(input: {
    audio: Uint8Array
    mimeType: string
    filename?: string
    providerId?: string
    model?: string
    language?: string
    vocabularyPrompt?: string
    householdId?: string
    scope?: SecretScope
  }): Promise<TranscribeEndpointResult> {
    let scope: SecretScope
    try {
      scope = resolveVoiceScope(input.scope, input.householdId)
    } catch (err) {
      return {
        ok: false,
        fallbackBrowser: true,
        error: err instanceof Error ? err.message : 'Invalid householdId',
      }
    }
    const resolved = await providers.resolveSttProvider(input.providerId, {
      requireVerified: true,
      scope,
    })
    if (!resolved.ok || resolved.api === 'browser-web-speech') {
      return {
        ok: false,
        fallbackBrowser: true,
        provider: resolved.providerId,
        error: resolved.error ?? 'No server STT provider configured. Use Browser Web Speech fallback.',
      }
    }

    const res = await transcribeAudio({
      api: resolved.api,
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      customHeaders: resolved.customHeaders,
      model: input.model || resolved.model,
      audio: input.audio,
      mimeType: input.mimeType,
      filename: input.filename,
      language: input.language,
      vocabularyPrompt: input.vocabularyPrompt || resolved.vocabularyPrompt,
    })

    if (!res.ok) {
      return {
        ok: false,
        fallbackBrowser: true,
        provider: resolved.providerId,
        latencyMs: res.latencyMs,
        error: res.error ?? 'Transcription failed',
      }
    }

    return {
      ok: true,
      text: res.text,
      provider: resolved.providerId,
      latencyMs: res.latencyMs,
    }
  }

  async function handleSpeak(input: {
    text: string
    providerId?: string
    voice?: string
    model?: string
    householdId?: string
    scope?: SecretScope
  }): Promise<{ ok: boolean; audio?: Uint8Array; mimeType?: string; provider?: string; error?: string }> {
    let scope: SecretScope
    try {
      scope = resolveVoiceScope(input.scope, input.householdId)
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid householdId',
      }
    }
    const resolved = await providers.resolveVoiceProvider('tts', input.providerId, {
      requireVerified: true,
      scope,
    })
    if (!resolved.ok || resolved.api === 'xai-realtime' || resolved.api === 'openai-realtime') {
      return {
        ok: false,
        provider: resolved.providerId,
        error: resolved.error ?? 'No TTS voice provider configured under Admin › AI Providers.',
      }
    }

    const res = await synthesizeSpeech({
      api: resolved.api,
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      customHeaders: resolved.customHeaders,
      model: input.model || resolved.model,
      voice: input.voice || resolved.voice,
      text: input.text,
    })

    if (!res.ok || !res.audio || res.audio.byteLength === 0) {
      return { ok: false, provider: resolved.providerId, error: res.error ?? 'Speech synthesis failed' }
    }

    return {
      ok: true,
      audio: res.audio,
      mimeType: res.mimeType ?? 'audio/mpeg',
      provider: resolved.providerId,
    }
  }

  /**
   * Executes a Realtime Voice tool call quickly.
   * For `log_meal_capture` (and spoken `log_food` captures with `rawInputText` or compound food strings),
   * forces `asyncResearch: true` + `captureMethod: 'voice'` so Voice Mode returns an immediate
   * 1-sentence confirmation in `< 2s` while Stage B runs asynchronously in the background.
   */
  async function executeVoiceToolCall(req: VoiceToolCallRequest): Promise<VoiceToolCallResult> {
    let scope: SecretScope
    try {
      scope = resolveVoiceScope(req.scope, req.householdId)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid householdId'
      return {
        ok: false,
        toolName: req.name,
        raw: { ok: false, error: msg },
        output: JSON.stringify({ ok: false, error: msg }),
        error: msg,
      }
    }

    if (!params.dbRuntime) {
      const msg = 'Voice tool runtime requires dbRuntime'
      return {
        ok: false,
        toolName: req.name,
        raw: { ok: false, error: msg },
        output: JSON.stringify({ ok: false, error: msg }),
        error: msg,
      }
    }

    const agentIdForTools = req.agentId?.trim() || 'kitchen-chat'
    const agentCfgForTools =
      req.enabledToolNames === undefined
        ? await providers.getAgentConfig(agentIdForTools).catch(() => null)
        : null
    const allowedDefaultToolsForCall = new Set<string>(
      agentCfgForTools?.defaultTools ??
        AGENT_ROSTER.find((r) => r.id === agentIdForTools)?.defaultTools ??
        [],
    )
    const enabledToolSet = new Set<string>(
      req.enabledToolNames ??
        Object.entries(agentCfgForTools?.enabledTools ?? {})
          .filter(([name, on]) => Boolean(on) && allowedDefaultToolsForCall.has(name))
          .map(([name]) => name),
    )
    if (enabledToolSet.has('pantry_lookup') && !(await isHouseholdPantryEnabled(req.householdId))) {
      enabledToolSet.delete('pantry_lookup')
    }
    const allowedFetchUrls = new Set<string>(extractUrlsFromText(req.userMessage ?? ''))
    for (const rawUrl of req.allowedFetchUrls ?? []) {
      const normalized = normalizeUrlForAllowlist(rawUrl)
      if (normalized) allowedFetchUrls.add(normalized)
    }

    const toolCtx: ToolExecutionContext = {
      dbRuntime: params.dbRuntime,
      providers,
      browserClient,
      householdId: req.householdId,
      scope,
      memberId: req.memberId,
      timeZone: resolveEffectiveTimeZone(req.timeZone),
      sessionId: req.sessionId || `voice-${Date.now()}`,
      collectedProductCards: [],
      collectedLoggedItems: [],
      enabledToolNames: enabledToolSet,
      allowedFetchUrls,
      trace: [],
    }

    const normalizedName = req.name.trim()
    const rawArgs = req.args ?? {}

    // Always route `log_meal_capture` (and compound/raw-text `log_food` voice calls) through fast asyncResearch path
    const isCompoundLogFood =
      normalizedName === 'log_food' &&
      typeof (rawArgs.rawInputText ?? rawArgs.title) === 'string' &&
      (/[+,;]|\band\b|\bwith\b|\bon\b/i.test(String(rawArgs.rawInputText ?? rawArgs.title)) ||
        rawArgs.calories === undefined)

    if (normalizedName === 'log_meal_capture' || isCompoundLogFood) {
      try {
        const captureText =
          typeof rawArgs.rawInputText === 'string' && rawArgs.rawInputText.trim()
            ? rawArgs.rawInputText.trim()
            : typeof rawArgs.title === 'string' && rawArgs.title.trim()
              ? rawArgs.title.trim()
              : ''
        if (!captureText) {
          const err = { ok: false, error: 'rawInputText is required to log a meal capture.' }
          return {
            ok: false,
            toolName: normalizedName,
            raw: err,
            output: JSON.stringify(err),
            error: err.error,
          }
        }

        const result = await executeLogMealCapture(
          {
            ...rawArgs,
            rawInputText: captureText,
            captureMethod: 'voice',
            asyncResearch: true,
            memberId: typeof rawArgs.memberId === 'string' ? rawArgs.memberId : req.memberId,
          },
          toolCtx,
          { enqueueSolidify: params.enqueueSolidify ?? getSolidifyEnqueuer() ?? undefined },
        )
        return {
          ok: true,
          toolName: 'log_meal_capture',
          immediateConfirmation: result.immediateConfirmation,
          queuedForResearch: result.queuedForResearch,
          raw: result,
          output: JSON.stringify(result),
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const payload = { ok: false, error: msg }
        return {
          ok: false,
          toolName: normalizedName,
          raw: payload,
          output: JSON.stringify(payload),
          error: msg,
        }
      }
    }

    // Fallback to registered tools (or foodLogTools directly if not yet registered in TOOL_REGISTRY)
    if (foodLogTools[normalizedName]) {
      try {
        const raw = await foodLogTools[normalizedName]!.execute(rawArgs, toolCtx)
        return {
          ok: true,
          toolName: normalizedName,
          raw,
          output: JSON.stringify(raw),
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const payload = { ok: false, error: msg }
        return { ok: false, toolName: normalizedName, raw: payload, output: JSON.stringify(payload), error: msg }
      }
    }

    const res = await dispatchTool(normalizedName, rawArgs, toolCtx)
    const safeOutput = WEB_CAPABLE_TOOL_NAMES.has(normalizedName)
      ? wrapUntrustedWebText(res.output, normalizedName)
      : res.output
    return {
      ok: res.ok,
      toolName: normalizedName,
      raw: res.raw,
      output: safeOutput,
      ...(res.ok ? {} : { error: typeof (res.raw as { error?: unknown })?.error === 'string' ? String((res.raw as { error?: string }).error) : 'Tool failed' }),
    }
  }

  async function mintRealtimeClientSecret(params: {
    api: 'xai-realtime' | 'openai-realtime'
    baseUrl: string
    apiKey: string | null
    customHeaders?: Record<string, string>
    model: string
    voice: string
    instructions: string
  }): Promise<{ clientSecret?: string; expiresAt?: number; note?: string }> {
    try {
      const httpBase = params.baseUrl
        .replace(/\/+$/, '')
        .replace(/^wss:\/\//i, 'https://')
        .replace(/^ws:\/\//i, 'http://')
        .replace(/\/realtime$/i, '')
      const cleanCustomHeaders = sanitizeCustomHeaders(params.customHeaders)
      const headers: Record<string, string> = {
        ...cleanCustomHeaders,
        'Content-Type': 'application/json',
      }
      if (params.apiKey) {
        headers.Authorization = `Bearer ${params.apiKey}`
      }

      if (params.api === 'xai-realtime') {
        const res = await fetch(`${httpBase}/realtime/client_secrets`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            expires_after: { seconds: 300 },
          }),
          signal: AbortSignal.timeout(8000),
        })
        if (!res.ok) return { note: `xAI ephemeral secret endpoint returned HTTP ${res.status}` }
        const json = (await res.json()) as {
          value?: unknown
          client_secret?: { value?: unknown; expires_at?: number }
          expires_at?: number
        }
        const rawSecret =
          typeof json.client_secret?.value === 'string'
            ? json.client_secret.value
            : typeof json.value === 'string'
              ? json.value
              : ''
        const clientSecret = rawSecret.trim()
        if (!clientSecret) {
          return { note: 'xAI realtime secret endpoint returned an empty client secret token.' }
        }
        return {
          clientSecret,
          expiresAt: json.client_secret?.expires_at ?? json.expires_at,
        }
      }

      const res = await fetch(`${httpBase}/realtime/sessions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: params.model,
          voice: params.voice,
          instructions: params.instructions,
        }),
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) return { note: `OpenAI realtime session endpoint returned HTTP ${res.status}` }
      const json = (await res.json()) as {
        value?: unknown
        client_secret?: { value?: unknown; expires_at?: number }
      }
      const rawSecret =
        typeof json.client_secret?.value === 'string'
          ? json.client_secret.value
          : typeof json.value === 'string'
            ? json.value
            : ''
      const clientSecret = rawSecret.trim()
      if (!clientSecret) {
        return { note: 'OpenAI realtime session endpoint returned an empty client secret token.' }
      }
      return {
        clientSecret,
        expiresAt: json.client_secret?.expires_at,
      }
    } catch (error) {
      return { note: error instanceof Error ? error.message : String(error) }
    }
  }

  async function handleVoiceSession(req: VoiceSessionRequest) {
    let scope: SecretScope
    try {
      scope = resolveVoiceScope(req.scope, req.householdId)
    } catch (err) {
      return {
        ok: false as const,
        configured: false,
        error: err instanceof Error ? err.message : 'Invalid householdId',
      }
    }
    const agentId = req.agentId?.trim() || 'kitchen-chat'
    const agentCfg = (await providers.getAgentConfig(agentId)) ?? (await providers.getAgentConfig('kitchen-chat'))!
    const allowedDefaultTools = new Set<string>(
      agentCfg.defaultTools ??
        AGENT_ROSTER.find((r) => r.id === agentCfg.agentId)?.defaultTools ??
        [],
    )
    const enabledTools = Object.entries(agentCfg.enabledTools)
      .filter(([name, on]) => Boolean(on) && allowedDefaultTools.has(name))
      .map(([name]) => name)

    const pantryToolIdx = enabledTools.indexOf('pantry_lookup')
    if (pantryToolIdx !== -1 && !(await isHouseholdPantryEnabled(req.householdId))) {
      enabledTools.splice(pantryToolIdx, 1)
    }

    // Ensure `log_meal_capture` is available in voice sessions whenever food logging is enabled
    if (enabledTools.includes('log_food') && !enabledTools.includes('log_meal_capture')) {
      enabledTools.push('log_meal_capture')
    }

    const enabledToolSet = new Set(enabledTools)
    const hasWebTools = enabledTools.some((t) => WEB_CAPABLE_TOOL_NAMES.has(t))
    const registry = await docsManager.getEffectiveRegistry()
    const templateValues = await runner.buildHouseholdTemplateValues({
      householdId: req.householdId,
      memberId: req.memberId,
      timeZone: resolveEffectiveTimeZone(req.timeZone),
      voiceMode: true,
      agentId: agentCfg.agentId,
      enabledToolNames: enabledToolSet,
      hasWebTools,
    })
    const instructions = docsManager.renderAgentSystemPrompt({
      agentId: agentCfg.agentId,
      registry,
      templateValues,
      enabledToolNames: enabledTools,
      extraSystemPrompt: VOICE_LOGGING_GUIDANCE,
    })
    const tools = buildPiTools({
      enabledToolNames: enabledTools,
      docsManager,
      registry,
      templateValues,
    })

    // Include `log_meal_capture` schema directly if enabled and not yet merged into TOOL_REGISTRY
    if (enabledTools.includes('log_meal_capture') && !tools.some((t) => t.name === 'log_meal_capture')) {
      const captureTool = foodLogTools.log_meal_capture!
      tools.push({
        name: captureTool.name,
        description: docsManager.getToolDescription(registry, 'log_meal_capture', templateValues),
        parameters: captureTool.parameters as unknown as (typeof tools)[number]['parameters'],
      })
    }

    const requestedMode = req.mode ?? 'realtime'
    const stt = await providers.resolveSttProvider(undefined, { requireVerified: true, scope })
    const tts = await providers.resolveVoiceProvider('tts', undefined, { requireVerified: true, scope })
    const chat = await providers.resolveChatExecution(agentCfg.providerId, agentCfg.modelId, scope)
    const chatReady = chat.ok || (await providers.hasReadyChatProvider(scope))
    const modularReady = stt.ok && tts.ok && chatReady

    const modularConfig = {
      vad: { thresholdDb: -38, silenceMs: 900, bargeInEnabled: true },
      sttAvailable: stt.ok,
      ttsAvailable: tts.ok,
      sttEndpoint: '/api/ai/transcribe',
      ttsEndpoint: '/api/ai/speak',
      stt: {
        providerId: stt.providerId,
        configured: stt.ok,
        verified: stt.verified,
        fallbackBrowser: false,
        model: stt.model,
      },
      tts: {
        providerId: tts.providerId,
        configured: tts.ok,
        verified: tts.verified,
        voice: req.voice || tts.voice,
        model: tts.model,
        fallbackBrowserSpeechSynthesis: false,
      },
      chat: {
        providerId: chat.providerId,
        model: chat.modelId,
        configured: chatReady,
      },
      endpoints: {
        transcribe: '/api/ai/transcribe',
        chat: '/api/ai/chat',
        turn: `/api/agents/${agentCfg.agentId}/turn`,
        speak: '/api/ai/speak',
      },
    }

    if (requestedMode === 'realtime') {
      const realtime = await providers.resolveVoiceProvider('realtime', req.providerId, {
        requireVerified: true,
        scope,
      })
      const hasRealtimeAuth = Boolean(realtime.apiKey) || hasValidCustomHeaders(realtime.customHeaders)
      if (
        realtime.ok &&
        hasRealtimeAuth &&
        (realtime.api === 'xai-realtime' || realtime.api === 'openai-realtime')
      ) {
        const ephemeral = await mintRealtimeClientSecret({
          api: realtime.api,
          baseUrl: realtime.baseUrl,
          apiKey: realtime.apiKey,
          customHeaders: realtime.customHeaders,
          model: realtime.model,
          voice: req.voice || realtime.voice,
          instructions,
        })
        const trimmedSecret = ephemeral.clientSecret?.trim()
        if (trimmedSecret) {
          return {
            ok: true,
            mode: 'realtime' as const,
            configured: true,
            fallbackModular: false,
            agentId: agentCfg.agentId,
            providerId: realtime.providerId,
            providerLabel: realtime.label,
            websocketUrl: realtime.baseUrl,
            realtimeUrl: realtime.baseUrl,
            wsUrl: realtime.baseUrl,
            model: realtime.model,
            voice: req.voice || realtime.voice,
            clientSecret: trimmedSecret,
            ephemeralToken: trimmedSecret,
            ephemeralExpiresAt: ephemeral.expiresAt ?? null,
            ...(ephemeral.note ? { note: ephemeral.note } : {}),
            sttAvailable: stt.ok,
            ttsAvailable: tts.ok,
            instructions,
            tools,
            endpoints: modularConfig.endpoints,
            modularFallback: modularConfig,
          }
        }

        if (modularReady) {
          return {
            ok: true,
            mode: 'modular' as const,
            requestedMode: 'realtime' as const,
            configured: true,
            fallbackModular: true,
            fallbackBrowser: false,
            fallbackReason:
              ephemeral.note ??
              'Realtime ephemeral token could not be minted; falling back to verified Modular Voice Mode.',
            agentId: agentCfg.agentId,
            instructions,
            tools,
            ...modularConfig,
          }
        }

        return {
          ok: false,
          mode: 'realtime' as const,
          configured: false,
          agentId: agentCfg.agentId,
          error:
            ephemeral.note ??
            'Failed to mint realtime voice session token and no verified modular pipeline is available.',
        }
      }

      if (modularReady) {
        return {
          ok: true,
          mode: 'modular' as const,
          requestedMode: 'realtime' as const,
          configured: true,
          fallbackModular: true,
          fallbackBrowser: false,
          fallbackReason:
            realtime.error ??
            'Realtime voice provider is not configured and verified; falling back to verified Modular Voice Mode.',
          agentId: agentCfg.agentId,
          instructions,
          tools,
          ...modularConfig,
        }
      }

      return {
        ok: false,
        mode: 'realtime' as const,
        configured: false,
        agentId: agentCfg.agentId,
        error:
          realtime.error ??
          'Voice mode is not configured and verified. Enable and test a Realtime voice provider or STT + TTS + Chat pipeline under Admin › AI Providers.',
      }
    }

    if (modularReady) {
      return {
        ok: true,
        mode: 'modular' as const,
        configured: true,
        fallbackModular: false,
        fallbackBrowser: false,
        agentId: agentCfg.agentId,
        instructions,
        tools,
        ...modularConfig,
      }
    }

    return {
      ok: false,
      mode: 'modular' as const,
      configured: false,
      agentId: agentCfg.agentId,
      error: 'Modular voice mode requires enabled, configured, and verified STT, TTS, and Chat providers.',
    }
  }

  return {
    handleTranscribe,
    handleSpeak,
    handleVoiceSession,
    executeVoiceToolCall,
  }
}
