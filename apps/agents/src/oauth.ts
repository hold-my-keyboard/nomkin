import type {
  AuthEvent,
  AuthPrompt,
  OAuthAuth,
  OAuthCredential,
  ProviderAuthInteraction,
} from '@earendil-works/pi-ai'
import {
  normalizeOAuthProviderId,
  type OAuthSignInFlow,
  type SignInLoginState,
  type SignInStatus,
} from '@meal-plan/ai'
import type { SecretScope } from '@meal-plan/ai/secrets'
import { parseProviderScope, type ProviderManager } from './providers'

export type SupportedOAuthFlow = OAuthSignInFlow

export interface OAuthManagerOptions {
  /** Injectable OAuth flow adapters for deterministic unit tests. */
  flows?: Partial<Record<SupportedOAuthFlow, OAuthAuth>>
  /** How long start() waits for the initial device_code / auth_url event before returning (ms). */
  deviceCodeWaitMs?: number
  /** Injectable fetch used for the best-effort Google account e-mail lookup after sign-in. */
  fetchImpl?: typeof fetch
}

interface PendingInput {
  resolve: (value: string) => void
  reject: (error: Error) => void
}

interface ActiveLoginSession {
  controller: AbortController
  state: SignInLoginState
  /** Auth URL issued by the flow; used to rebuild a full callback URL from a pasted bare code. */
  authUrl: string | null
  pendingInput: PendingInput | null
  /** Input submitted before the flow registered its manual prompt (race-safe hand-off). */
  queuedInput: string | null
}

export interface OAuthActionResult {
  ok: boolean
  providerId: string
  scope: SecretScope
  status: SignInStatus
  error?: string
  /** Suggested HTTP status for the agents API (400 for unsupported/misconfigured flows). */
  httpStatus?: number
}

export interface OAuthManager {
  normalizeFlow(providerId: string): SupportedOAuthFlow | null
  start(providerId: string, scope?: SecretScope): Promise<OAuthActionResult>
  status(providerId: string, scope?: SecretScope): Promise<OAuthActionResult>
  /** Submits a pasted callback URL (or bare authorization code) to a waiting loopback sign-in. */
  submitInput(providerId: string, input: string, scope?: SecretScope): Promise<OAuthActionResult>
  cancel(providerId: string, scope?: SecretScope): Promise<OAuthActionResult>
  signout(providerId: string, scope?: SecretScope): Promise<OAuthActionResult>
}

function decodeJwtEmail(token: string): string | null {
  try {
    const parts = token.split('.')
    if (parts.length !== 3 || !parts[1]) return null
    const json = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>
    if (typeof json.email === 'string' && json.email.length > 0) return json.email
    const profile = json['https://api.openai.com/profile'] as Record<string, unknown> | undefined
    if (typeof profile?.email === 'string' && profile.email.length > 0) return profile.email
    return null
  } catch {
    return null
  }
}

const EMPTY_STATUS: SignInStatus = { signedIn: false, account: null, expiresAt: null, login: null }

/**
 * Normalizes what a remote user pastes after Google consent into the full loopback callback URL the
 * pi-ai flow expects: full URL (`http://127.0.0.1:PORT/oauth2callback?state=..&code=..`), a bare
 * query string (`state=..&code=..`), or just the authorization `code` (state + redirect rebuilt from
 * the auth URL this session issued).
 */
export function normalizeManualCallbackInput(raw: string, authUrl: string | null): string {
  const input = raw.trim()
  if (!input) return input
  if (/^https?:\/\//i.test(input)) return input
  let redirectUri: string | null = null
  let state: string | null = null
  if (authUrl) {
    try {
      const parsed = new URL(authUrl)
      redirectUri = parsed.searchParams.get('redirect_uri')
      state = parsed.searchParams.get('state')
    } catch {
      // ignore malformed auth URL
    }
  }
  if (!redirectUri) return input
  const query = input.replace(/^[?#]/, '')
  if (/(^|&)(code|error)=/.test(query)) {
    const params = new URLSearchParams(query)
    if (!params.has('state') && state) params.set('state', state)
    return `${redirectUri}?${params.toString()}`
  }
  const params = new URLSearchParams()
  if (state) params.set('state', state)
  params.set('code', decodeURIComponent(input))
  return `${redirectUri}?${params.toString()}`
}

export function createOAuthManager(
  providers: ProviderManager,
  options?: OAuthManagerOptions,
): OAuthManager {
  const sessions = new Map<string, ActiveLoginSession>()
  const startLocks = new Map<string, Promise<OAuthActionResult>>()
  const deviceCodeWaitMs = options?.deviceCodeWaitMs ?? 5000

  function sessionKey(scope: SecretScope, flow: SupportedOAuthFlow): string {
    return `${scope}:${flow}`
  }

  function normalizeFlow(providerId: string): SupportedOAuthFlow | null {
    return normalizeOAuthProviderId(providerId)
  }

  async function getOAuthImpl(
    flow: SupportedOAuthFlow,
    scope: SecretScope,
  ): Promise<{ impl: OAuthAuth | null; error?: string }> {
    const injected = options?.flows?.[flow]
    if (injected) return { impl: injected }
    const resolved = await providers.resolveOAuthImpl(flow, scope)
    if (!resolved.impl && !resolved.error) {
      return { impl: null, error: `${flow} OAuth implementation unavailable` }
    }
    return resolved
  }

  async function lookupGoogleEmail(accessToken: string): Promise<string | null> {
    try {
      const res = await (options?.fetchImpl ?? fetch)('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(4000),
      })
      if (!res.ok) return null
      const json = (await res.json()) as { email?: unknown }
      return typeof json.email === 'string' && json.email.trim() ? json.email.trim() : null
    } catch {
      return null
    }
  }

  async function buildStatus(flow: SupportedOAuthFlow, scope: SecretScope): Promise<SignInStatus> {
    const lookupIds = flow === 'openai-codex' ? ['openai-codex', 'openai'] : [flow]
    let signedIn = false
    let account: string | null = null
    let expiresAt: number | null = null

    for (const id of lookupIds) {
      const rec = await providers.getProviderRecord(id, scope)
      if (rec && rec.authMode === 'oauth' && rec.encryptedSecret) {
        signedIn = true
        account = rec.oauthAccountEmail ?? 'Connected OAuth Account'
        expiresAt = rec.oauthExpiresAt ? rec.oauthExpiresAt.getTime() : null
        break
      }
    }

    const active = sessions.get(sessionKey(scope, flow))
    return {
      signedIn,
      account,
      expiresAt,
      login: active ? { ...active.state } : null,
    }
  }

  function unsupported(providerId: string, scope: SecretScope, verbose = false): OAuthActionResult {
    return {
      ok: false,
      providerId,
      scope,
      status: { ...EMPTY_STATUS },
      error: verbose
        ? `Unsupported OAuth provider "${providerId}". Supported flows: xai, openai-codex (or openai), google-ai-ultra.`
        : `Unsupported OAuth provider "${providerId}".`,
      httpStatus: 400,
    }
  }

  function clearPendingInput(session: ActiveLoginSession, error?: Error): void {
    const pending = session.pendingInput
    session.pendingInput = null
    session.state.inputRequired = false
    if (pending && error) pending.reject(error)
  }

  async function start(providerId: string, rawScope: SecretScope = 'site'): Promise<OAuthActionResult> {
    const scope = parseProviderScope(rawScope)
    const flow = normalizeFlow(providerId)
    if (!flow) return unsupported(providerId, scope, true)

    const key = sessionKey(scope, flow)
    const priorLock = startLocks.get(key)
    const run = (async () => {
      if (priorLock) {
        await priorLock.catch(() => undefined)
      }
      return await startInternal(flow, scope, key)
    })()
    startLocks.set(key, run)
    try {
      return await run
    } finally {
      if (startLocks.get(key) === run) {
        startLocks.delete(key)
      }
    }
  }

  async function startInternal(
    flow: SupportedOAuthFlow,
    scope: SecretScope,
    key: string,
  ): Promise<OAuthActionResult> {
    // Cancel any existing in-flight login for this (scope, flow)
    const existing = sessions.get(key)
    if (existing) {
      existing.controller.abort()
      clearPendingInput(existing, new Error('Sign-in restarted'))
      sessions.delete(key)
    }

    const { impl: oauthImpl, error: implError } = await getOAuthImpl(flow, scope)
    if (!oauthImpl) {
      return {
        ok: false,
        providerId: flow,
        scope,
        status: await buildStatus(flow, scope),
        error: implError ?? `${flow} OAuth implementation unavailable`,
        httpStatus: 400,
      }
    }

    const controller = new AbortController()
    const state: SignInLoginState = {
      phase: 'starting',
      userCode: null,
      verificationUri: null,
      expiresAt: null,
      message:
        flow === 'google-ai-ultra'
          ? 'Starting Google AI Ultra sign-in (PKCE + DPoP)...'
          : 'Starting headless device-code sign-in...',
      error: null,
      startedAt: Date.now(),
      inputRequired: false,
      inputMessage: null,
      inputPlaceholder: null,
      notice: null,
    }
    const session: ActiveLoginSession = {
      controller,
      state,
      authUrl: null,
      pendingInput: null,
      queuedInput: null,
    }
    sessions.set(key, session)

    let resolveReady: (() => void) | null = null
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve
    })
    const markReady = () => {
      if (resolveReady) {
        const fn = resolveReady
        resolveReady = null
        fn()
      }
    }

    const interaction: ProviderAuthInteraction = {
      signal: controller.signal,
      async prompt(prompt: AuthPrompt): Promise<string> {
        if (prompt.type === 'select') {
          const deviceOpt = prompt.options.find((o) => o.id === 'device_code')
          if (deviceOpt) return deviceOpt.id
          const first = prompt.options[0]
          if (first) return first.id
        }
        if (prompt.type === 'manual_code' || prompt.type === 'text') {
          if (sessions.get(key) !== session) throw new Error('Sign-in session superseded')
          if (session.queuedInput) {
            const queued = session.queuedInput
            session.queuedInput = null
            return normalizeManualCallbackInput(queued, session.authUrl)
          }
          return await new Promise<string>((resolve, reject) => {
            session.pendingInput = {
              resolve: (value) => resolve(normalizeManualCallbackInput(value, session.authUrl)),
              reject,
            }
            state.inputRequired = true
            state.inputMessage = prompt.message ?? 'Paste the final callback URL or authorization code here.'
            state.inputPlaceholder = prompt.placeholder ?? null
            const onAbort = () => {
              if (session.pendingInput) {
                session.pendingInput = null
                state.inputRequired = false
                reject(new Error('Manual input no longer needed'))
              }
            }
            prompt.signal?.addEventListener('abort', onAbort, { once: true })
            controller.signal.addEventListener('abort', onAbort, { once: true })
          })
        }
        throw new Error(`Headless OAuth cannot satisfy interactive prompt: ${prompt.message}`)
      },
      notify(event: AuthEvent): void {
        if (sessions.get(key) !== session) return
        if (event.type === 'device_code') {
          state.phase = 'waiting'
          state.userCode = event.userCode
          state.verificationUri = event.verificationUri
          state.expiresAt = event.expiresInSeconds ? Date.now() + event.expiresInSeconds * 1000 : null
          state.message = `Open ${event.verificationUri} and enter code ${event.userCode}.`
          markReady()
        } else if (event.type === 'auth_url') {
          state.phase = 'waiting'
          state.verificationUri = event.url
          session.authUrl = event.url
          state.message =
            event.instructions ??
            (flow === 'google-ai-ultra'
              ? 'Open the Google sign-in link. If your browser is on another device, copy the final localhost URL from its address bar after consent and paste it below.'
              : `Open ${event.url} to continue sign-in.`)
          markReady()
        } else if (event.type === 'info') {
          if (state.verificationUri) {
            // Keep the "open the link" instructions; surface provider notices (e.g. Unpaid Services terms) separately.
            state.notice = event.message
            if (event.links && event.links.length > 0) {
              state.noticeLinks = event.links.map((l) => ({ label: l.label ?? l.url, url: l.url }))
            }
          } else {
            state.message = event.message
          }
        } else if (event.type === 'progress') {
          state.message = event.message
        }
      },
    }

    void oauthImpl
      .login(interaction, { agentName: 'Nomkin' })
      .then(async (credential: OAuthCredential) => {
        if (sessions.get(key) !== session) return
        clearPendingInput(session)
        state.message = 'Saving encrypted credentials...'
        let email =
          (typeof credential.email === 'string' && credential.email) ||
          decodeJwtEmail(credential.access) ||
          (typeof credential.accountId === 'string' ? credential.accountId : null)
        if (!email && flow === 'google-ai-ultra') {
          email = await lookupGoogleEmail(credential.access)
        }
        const accountLabel = email || `${flow} OAuth Account`

        await providers.saveOAuthCredential({
          providerId: flow,
          credential,
          accountEmail: accountLabel,
          scope,
        })
        state.phase = 'done'
        state.error = null
        state.message = `Signed in as ${accountLabel}.`
        markReady()
      })
      .catch((error: unknown) => {
        if (sessions.get(key) !== session) return
        clearPendingInput(session)
        if (controller.signal.aborted) {
          state.phase = 'cancelled'
          state.error = null
          state.message = 'Sign-in cancelled.'
        } else {
          state.phase = 'failed'
          state.error = error instanceof Error ? error.message : String(error)
          state.message = state.error
        }
        markReady()
      })

    // Wait briefly so the HTTP response immediately carries userCode / auth URL
    await Promise.race([
      readyPromise,
      new Promise<void>((resolve) => setTimeout(resolve, deviceCodeWaitMs)),
    ])

    const currentStatus = await buildStatus(flow, scope)
    return {
      ok: state.phase !== 'failed',
      providerId: flow,
      scope,
      status: currentStatus,
      ...(state.phase === 'failed' && state.error ? { error: state.error } : {}),
    }
  }

  async function status(providerId: string, rawScope: SecretScope = 'site'): Promise<OAuthActionResult> {
    const scope = parseProviderScope(rawScope)
    const flow = normalizeFlow(providerId)
    if (!flow) return unsupported(providerId, scope)
    return {
      ok: true,
      providerId: flow,
      scope,
      status: await buildStatus(flow, scope),
    }
  }

  async function submitInput(
    providerId: string,
    rawInput: string,
    rawScope: SecretScope = 'site',
  ): Promise<OAuthActionResult> {
    const scope = parseProviderScope(rawScope)
    const flow = normalizeFlow(providerId)
    if (!flow) return unsupported(providerId, scope)
    const input = (rawInput ?? '').trim()
    if (!input || input.length > 8192) {
      return {
        ok: false,
        providerId: flow,
        scope,
        status: await buildStatus(flow, scope),
        error: 'Paste the full callback URL (or authorization code) from your browser address bar.',
        httpStatus: 400,
      }
    }
    const session = sessions.get(sessionKey(scope, flow))
    if (!session || session.state.phase === 'done' || session.state.phase === 'failed' || session.state.phase === 'cancelled') {
      return {
        ok: false,
        providerId: flow,
        scope,
        status: await buildStatus(flow, scope),
        error: 'No sign-in is waiting for a callback. Start the sign-in again.',
        httpStatus: 409,
      }
    }

    session.state.message = 'Callback received. Finishing sign-in...'
    if (session.pendingInput) {
      const pending = session.pendingInput
      session.pendingInput = null
      session.state.inputRequired = false
      pending.resolve(input)
    } else {
      session.queuedInput = input
    }

    // Give the token exchange a brief moment so the response can already report done/failed.
    const deadline = Date.now() + Math.min(deviceCodeWaitMs, 4000)
    while (Date.now() < deadline && (session.state.phase === 'waiting' || session.state.phase === 'starting')) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }

    const currentStatus = await buildStatus(flow, scope)
    const failed = (session.state.phase as SignInLoginState['phase']) === 'failed'
    return {
      ok: !failed,
      providerId: flow,
      scope,
      status: currentStatus,
      ...(failed && session.state.error ? { error: session.state.error } : {}),
    }
  }

  async function cancel(providerId: string, rawScope: SecretScope = 'site'): Promise<OAuthActionResult> {
    const scope = parseProviderScope(rawScope)
    const flow = normalizeFlow(providerId)
    if (!flow) return unsupported(providerId, scope)
    const active = sessions.get(sessionKey(scope, flow))
    if (active) {
      active.state.phase = 'cancelled'
      active.state.error = null
      active.state.message = 'Sign-in cancelled.'
      active.controller.abort()
      clearPendingInput(active, new Error('Sign-in cancelled'))
    }
    return {
      ok: true,
      providerId: flow,
      scope,
      status: await buildStatus(flow, scope),
    }
  }

  async function signout(providerId: string, rawScope: SecretScope = 'site'): Promise<OAuthActionResult> {
    const scope = parseProviderScope(rawScope)
    const flow = normalizeFlow(providerId)
    if (!flow) return unsupported(providerId, scope)
    const key = sessionKey(scope, flow)
    const active = sessions.get(key)
    if (active) {
      active.controller.abort()
      clearPendingInput(active, new Error('Signed out'))
      sessions.delete(key)
    }
    await providers.clearOAuthCredential(flow, scope)
    return {
      ok: true,
      providerId: flow,
      scope,
      status: await buildStatus(flow, scope),
    }
  }

  return {
    normalizeFlow,
    start,
    status,
    submitInput,
    cancel,
    signout,
  }
}
