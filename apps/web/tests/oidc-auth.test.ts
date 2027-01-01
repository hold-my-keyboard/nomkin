import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertSameOriginMutation,
  canUnlinkIdentity,
  clearDiscoveryCache,
  clearJwksCache,
  createOidcDriver,
  decodeOAuthStateCookie,
  encodeOAuthStateCookie,
  generatePkcePair,
  getAllowedAppOrigins,
  linkExternalIdentity,
  listPublicAuthProviders,
  loadAuthProviderConfigs,
  OAUTH_STATE_COOKIE_NAME,
  resolveAllowedAppOrigin,
  resolveExternalIdentity,
  resolveOAuthOrigin,
  sanitizeLinkReturnPath,
  sanitizePostAuthRedirect,
  unlinkExternalIdentity,
  verifyOidcIdToken,
  type ExternalIdentityStore,
  type ExternalUserRecord,
  type JwkKey,
  type OidcProviderConfig,
  type VerifiedExternalIdentity,
} from '../src/lib/server/auth-providers'
import {
  mapApiErrorCodeToSsoError,
  resolveSsoErrorMessage,
  resolveSsoLinkedMessage,
} from '../src/lib/shared/sso-errors'
import * as dbModule from '../src/lib/server/db'
import { DELETE as deleteIdentityHandler } from '../src/routes/api/auth/identities/[identityId]/+server'
import { GET as oauthCallbackHandler } from '../src/routes/api/auth/oauth/[provider]/callback/+server'
import { POST as oauthLinkHandler } from '../src/routes/api/auth/oauth/[provider]/link/+server'
import { GET as getAuthProvidersHandler } from '../src/routes/api/auth/providers/+server'

function b64urlJson(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url')
}

async function generateRsaPair(kid = 'rsa-key-1') {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )
  const publicJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JwkKey
  publicJwk.kid = kid
  publicJwk.use = 'sig'
  publicJwk.alg = 'RS256'
  return { privateKey: pair.privateKey, publicJwk }
}

async function signJwtRs256(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<string> {
  const signingInput = `${b64urlJson(header)}.${b64urlJson(payload)}`
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(signingInput),
  )
  return `${signingInput}.${Buffer.from(sig).toString('base64url')}`
}

async function generateEcPair(kid = 'ec-key-1') {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  const publicJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JwkKey
  publicJwk.kid = kid
  publicJwk.use = 'sig'
  publicJwk.alg = 'ES256'
  return { privateKey: pair.privateKey, publicJwk }
}

async function signJwtEs256(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<string> {
  const signingInput = `${b64urlJson(header)}.${b64urlJson(payload)}`
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(signingInput),
  )
  return `${signingInput}.${Buffer.from(sig).toString('base64url')}`
}

function makeMemoryIdentityStore(initial?: {
  users?: ExternalUserRecord[]
  links?: Array<{
    id: string
    userId: string
    issuer: string
    subject: string
    providerId: string
    email: string | null
    createdAt?: Date
    lastLoginAt?: Date
  }>
  pendingEmails?: string[]
  pendingHouseholdCounts?: Record<string, number>
  failInsertWithUniqueViolation?: boolean
}) {
  const defaultDate = new Date()
  const users: ExternalUserRecord[] = [...(initial?.users ?? [])]
  const links = (initial?.links ?? []).map((l) => ({
    ...l,
    createdAt: l.createdAt ?? defaultDate,
    lastLoginAt: l.lastLoginAt ?? defaultDate,
  }))
  const pendingHouseholdCounts = new Map<string, number>()
  for (const email of initial?.pendingEmails ?? []) {
    pendingHouseholdCounts.set(email.toLowerCase(), 1)
  }
  for (const [email, count] of Object.entries(initial?.pendingHouseholdCounts ?? {})) {
    pendingHouseholdCounts.set(email.toLowerCase(), count)
  }
  const householdsCreated: string[] = []
  const userHouseholds = new Map<string, string[]>()
  const cookbooksEnsured: Array<{ householdId: string; userId: string }> = []
  let boundCalls = 0
  let seq = 1

  const store: ExternalIdentityStore = {
    async findLinkedIdentity(issuer, subject) {
      const link = links.find((l) => l.issuer === issuer && l.subject === subject)
      if (!link) return null
      const user = users.find((u) => u.id === link.userId)
      if (!user) return null
      return { identityId: link.id, user }
    },
    async updateLinkedIdentity(identityId, patch) {
      const link = links.find((l) => l.id === identityId)
      if (link) {
        link.providerId = patch.providerId
        link.email = patch.email
        link.lastLoginAt = patch.lastLoginAt
      }
    },
    async findUserByEmail(normalizedEmail) {
      return users.find((u) => u.email.toLowerCase() === normalizedEmail) ?? null
    },
    async findUserById(userId) {
      return users.find((u) => u.id === userId) ?? null
    },
    async listIdentitiesForUser(userId) {
      return links.filter((l) => l.userId === userId).map((l) => ({ ...l }))
    },
    async insertIdentityLink(values) {
      if (
        initial?.failInsertWithUniqueViolation ||
        links.some((l) => l.issuer === values.issuer && l.subject === values.subject)
      ) {
        const err = new Error('duplicate key value violates unique constraint') as Error & {
          code: string
        }
        err.code = '23505'
        throw err
      }
      const id = `link-${seq++}`
      links.push({
        id,
        userId: values.userId,
        issuer: values.issuer,
        subject: values.subject,
        providerId: values.providerId,
        email: values.email,
        createdAt: values.now,
        lastLoginAt: values.now,
      })
      return id
    },
    async deleteIdentityLink(userId, identityId) {
      const idx = links.findIndex((l) => l.id === identityId && l.userId === userId)
      if (idx < 0) return false
      links.splice(idx, 1)
      return true
    },
    async updateUser(userId, patch) {
      const user = users.find((u) => u.id === userId)
      if (!user) return null
      if (patch.isAdmin !== undefined) user.isAdmin = patch.isAdmin
      if (patch.avatarUrl !== undefined) user.avatarUrl = patch.avatarUrl
      if (patch.updatedAt !== undefined) user.updatedAt = patch.updatedAt
      return user
    },
    async countUsers() {
      return users.length
    },
    async countEligiblePendingHouseholds(normalizedEmail) {
      return pendingHouseholdCounts.get(normalizedEmail) ?? 0
    },
    async createUser(values) {
      const now = new Date()
      const user: ExternalUserRecord = {
        id: `user-${seq++}`,
        email: values.email,
        emailVerified: values.emailVerified,
        name: values.name,
        passwordHash: null,
        avatarUrl: values.avatarUrl,
        isAdmin: values.isAdmin,
        themePreference: { mode: 'system', lightTheme: 'nomkin-meadow', darkTheme: 'nomkin-arcade' },
        createdAt: now,
        updatedAt: now,
      }
      users.push(user)
      return user
    },
    async createPersonalHouseholdForUser(user) {
      const hhId = `hh-${seq++}`
      householdsCreated.push(hhId)
      const existing = userHouseholds.get(user.id) ?? []
      existing.push(hhId)
      userHouseholds.set(user.id, existing)
      return hhId
    },
    async ensureDefaultCookbook(householdId, userId) {
      cookbooksEnsured.push({ householdId, userId })
    },
    async bindPendingMembers(user) {
      const email = user.email.toLowerCase()
      if ((userHouseholds.get(user.id)?.length ?? 0) > 0) return 0
      if ((pendingHouseholdCounts.get(email) ?? 0) !== 1) return 0
      pendingHouseholdCounts.delete(email)
      boundCalls += 1
      return 1
    },
  }

  return { store, users, links, householdsCreated, cookbooksEnsured, getBoundCalls: () => boundCalls }
}

function makeBaseConfig(overrides?: Partial<OidcProviderConfig>): OidcProviderConfig {
  return {
    id: 'authentik',
    name: 'Authentik',
    kind: 'oidc',
    preset: 'authentik',
    icon: 'shield',
    issuerUrl: 'https://auth.mannsion.me/application/o/nomkin',
    clientId: 'nomkin-cid',
    clientSecret: 'nomkin-sec',
    scopes: ['openid', 'email', 'profile'],
    autoLinkVerifiedEmail: false,
    autoRegister: true,
    adminGroups: [],
    ...overrides,
  }
}

describe('Pluggable OIDC / SSO Auth Providers', () => {
  const savedEnv = { ...process.env }
  const savedFetch = globalThis.fetch

  afterEach(() => {
    clearJwksCache()
    clearDiscoveryCache()
    globalThis.fetch = savedFetch
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key]
    }
    Object.assign(process.env, savedEnv)
  })

  test('SSO is OFF by default and GET /api/auth/providers returns empty array with no-store', async () => {
    delete process.env.AUTH_OIDC_ENABLED
    delete process.env.AUTH_PROVIDERS_JSON
    expect(listPublicAuthProviders({})).toEqual([])

    const res = await getAuthProvidersHandler({} as never)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const json = (await res.json()) as { ok: boolean; providers: unknown[] }
    expect(json).toEqual({ ok: true, providers: [] })
  })

  test('loads single-provider Authentik preset from env and *_FILE secrets with autoLinkVerifiedEmail defaulting to false', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nomkin-oidc-test-'))
    try {
      const idPath = join(dir, 'client_id')
      const secretPath = join(dir, 'client_secret')
      writeFileSync(idPath, 'nomkin-client-id\n')
      writeFileSync(secretPath, 'super-secret-value\n')

      const configs = loadAuthProviderConfigs({
        AUTH_OIDC_ENABLED: 'true',
        AUTH_OIDC_PROVIDER: 'authentik',
        AUTH_OIDC_ISSUER: 'https://auth.mannsion.me/application/o/nomkin/',
        AUTH_OIDC_CLIENT_ID_FILE: idPath,
        AUTH_OIDC_CLIENT_SECRET_FILE: secretPath,
        AUTH_OIDC_ADMIN_GROUPS: 'homelab-admins, owners',
      })
      expect(configs).toHaveLength(1)
      expect(configs[0]!.id).toBe('authentik')
      expect(configs[0]!.name).toBe('Authentik')
      expect(configs[0]!.icon).toBe('shield')
      expect(configs[0]!.issuerUrl).toBe('https://auth.mannsion.me/application/o/nomkin')
      expect(configs[0]!.clientId).toBe('nomkin-client-id')
      expect(configs[0]!.clientSecret).toBe('super-secret-value')
      expect(configs[0]!.autoLinkVerifiedEmail).toBe(false)
      expect(configs[0]!.adminGroups).toEqual(['homelab-admins', 'owners'])

      const optInLink = loadAuthProviderConfigs({
        AUTH_OIDC_ENABLED: 'YES',
        AUTH_OIDC_PROVIDER: 'authentik',
        AUTH_OIDC_ISSUER: 'https://auth.mannsion.me/application/o/nomkin/',
        AUTH_OIDC_CLIENT_ID_FILE: idPath,
        AUTH_OIDC_AUTO_LINK_VERIFIED_EMAIL: 'true',
      })
      expect(optInLink[0]!.autoLinkVerifiedEmail).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('AUTH_OIDC_ENABLED acts as single master switch for AUTH_PROVIDERS_JSON too', () => {
    const json = JSON.stringify([
      {
        id: 'authentik',
        preset: 'authentik',
        issuerUrl: 'https://auth.example.com/application/o/nomkin',
        clientId: 'ak-id',
        clientSecret: 'ak-sec',
      },
      {
        id: 'pocket',
        name: 'Passkey SSO',
        preset: 'pocket-id',
        issuerUrl: 'https://id.example.com',
        clientId: 'pk-id',
      },
    ])

    expect(loadAuthProviderConfigs({ AUTH_OIDC_ENABLED: 'false', AUTH_PROVIDERS_JSON: json })).toEqual([])
    const enabled = loadAuthProviderConfigs({ AUTH_OIDC_ENABLED: 'true', AUTH_PROVIDERS_JSON: json })
    expect(enabled.map((c) => c.id)).toEqual(['authentik', 'pocket'])
    expect(enabled[0]!.autoLinkVerifiedEmail).toBe(false)
    expect(enabled[1]!.name).toBe('Passkey SSO')
    expect(enabled[1]!.icon).toBe('key')
  })

  test('verifies RS256/ES256 ID tokens, enforces azp for single aud, and refreshes JWKS at most once', async () => {
    const rsa = await generateRsaPair('rsa-1')
    const ec = await generateEcPair('ec-1')
    const jwksUri = 'https://auth.example.com/jwks'
    let currentKeys: JwkKey[] = [rsa.publicJwk, ec.publicJwk]
    let jwksFetches = 0

    const mockFetch = (async () => {
      jwksFetches += 1
      return new Response(JSON.stringify({ keys: currentKeys }), { status: 200 })
    }) as unknown as typeof fetch

    const nowSec = 1_800_000_000
    const basePayload = {
      iss: 'https://auth.example.com/o/nomkin',
      aud: 'nomkin-client',
      sub: 'user-sub-123',
      nonce: 'nonce-abc',
      email: 'ryan@recktek.com',
      email_verified: true,
      exp: nowSec + 300,
    }

    const validRs = await signJwtRs256(rsa.privateKey, { alg: 'RS256', kid: 'rsa-1' }, basePayload)
    const verifiedRs = await verifyOidcIdToken({
      idToken: validRs,
      jwksUri,
      expectedIssuer: 'https://auth.example.com/o/nomkin/',
      expectedAudience: 'nomkin-client',
      expectedNonce: 'nonce-abc',
      fetchImpl: mockFetch,
      nowSec,
    })
    expect(verifiedRs.sub).toBe('user-sub-123')

    const validEs = await signJwtEs256(ec.privateKey, { alg: 'ES256', kid: 'ec-1' }, basePayload)
    const verifiedEs = await verifyOidcIdToken({
      idToken: validEs,
      jwksUri,
      expectedIssuer: 'https://auth.example.com/o/nomkin',
      expectedAudience: 'nomkin-client',
      expectedNonce: 'nonce-abc',
      fetchImpl: mockFetch,
      nowSec,
    })
    expect(verifiedEs.email).toBe('ryan@recktek.com')

    // Rejects mismatched azp even when aud has a single value (OIDC Core 3.1.3.7)
    const wrongAzp = await signJwtRs256(
      rsa.privateKey,
      { alg: 'RS256', kid: 'rsa-1' },
      { ...basePayload, azp: 'other-client' },
    )
    await expect(
      verifyOidcIdToken({
        idToken: wrongAzp,
        jwksUri,
        expectedIssuer: basePayload.iss,
        expectedAudience: basePayload.aud,
        expectedNonce: basePayload.nonce,
        fetchImpl: mockFetch,
        nowSec,
      }),
    ).rejects.toThrow('azp')

    // Rejects wrong nonce, aud, expired exp, tampered signature, alg=none, alg=HS256
    await expect(
      verifyOidcIdToken({
        idToken: validRs,
        jwksUri,
        expectedIssuer: basePayload.iss,
        expectedAudience: basePayload.aud,
        expectedNonce: 'wrong-nonce',
        fetchImpl: mockFetch,
        nowSec,
      }),
    ).rejects.toThrow('nonce')

    await expect(
      verifyOidcIdToken({
        idToken: validRs,
        jwksUri,
        expectedIssuer: basePayload.iss,
        expectedAudience: 'other-client',
        expectedNonce: basePayload.nonce,
        fetchImpl: mockFetch,
        nowSec,
      }),
    ).rejects.toThrow('audience')

    const expiredToken = await signJwtRs256(
      rsa.privateKey,
      { alg: 'RS256', kid: 'rsa-1' },
      { ...basePayload, exp: nowSec - 120 },
    )
    await expect(
      verifyOidcIdToken({
        idToken: expiredToken,
        jwksUri,
        expectedIssuer: basePayload.iss,
        expectedAudience: basePayload.aud,
        expectedNonce: basePayload.nonce,
        fetchImpl: mockFetch,
        nowSec,
      }),
    ).rejects.toThrow('expired')

    const tampered = `${validRs.slice(0, -4)}AAAA`
    await expect(
      verifyOidcIdToken({
        idToken: tampered,
        jwksUri,
        expectedIssuer: basePayload.iss,
        expectedAudience: basePayload.aud,
        expectedNonce: basePayload.nonce,
        fetchImpl: mockFetch,
        nowSec,
      }),
    ).rejects.toThrow('signature')

    const noneAlg = `${b64urlJson({ alg: 'none' })}.${b64urlJson(basePayload)}.sig`
    await expect(
      verifyOidcIdToken({
        idToken: noneAlg,
        jwksUri,
        expectedIssuer: basePayload.iss,
        expectedAudience: basePayload.aud,
        expectedNonce: basePayload.nonce,
        fetchImpl: mockFetch,
        nowSec,
      }),
    ).rejects.toThrow('disallowed')

    const hsAlg = `${b64urlJson({ alg: 'HS256' })}.${b64urlJson(basePayload)}.sig`
    await expect(
      verifyOidcIdToken({
        idToken: hsAlg,
        jwksUri,
        expectedIssuer: basePayload.iss,
        expectedAudience: basePayload.aud,
        expectedNonce: basePayload.nonce,
        fetchImpl: mockFetch,
        nowSec,
      }),
    ).rejects.toThrow('disallowed')

    // Key rotation triggers exactly ONE JWKS refresh for unknown kid
    const rotated = await generateRsaPair('rsa-2')
    currentKeys = [rotated.publicJwk]
    const rotatedToken = await signJwtRs256(
      rotated.privateKey,
      { alg: 'RS256', kid: 'rsa-2' },
      basePayload,
    )
    const beforeRotate = jwksFetches
    const verifiedRotated = await verifyOidcIdToken({
      idToken: rotatedToken,
      jwksUri,
      expectedIssuer: basePayload.iss,
      expectedAudience: basePayload.aud,
      expectedNonce: basePayload.nonce,
      fetchImpl: mockFetch,
      nowSec,
    })
    expect(verifiedRotated.sub).toBe('user-sub-123')
    expect(jwksFetches).toBe(beforeRotate + 1)

    // Permanently missing kid also triggers only ONE refresh, not two
    const missingKid = await signJwtRs256(
      rotated.privateKey,
      { alg: 'RS256', kid: 'does-not-exist' },
      basePayload,
    )
    const beforeMissing = jwksFetches
    await expect(
      verifyOidcIdToken({
        idToken: missingKid,
        jwksUri,
        expectedIssuer: basePayload.iss,
        expectedAudience: basePayload.aud,
        expectedNonce: basePayload.nonce,
        fetchImpl: mockFetch,
        nowSec,
      }),
    ).rejects.toThrow('signature')
    expect(jwksFetches).toBe(beforeMissing + 1)
  })

  test('OIDC driver requires matching userinfo.sub (rejects missing or mismatched sub)', async () => {
    const rsa = await generateRsaPair('oidc-1')
    const issuer = 'https://auth.mannsion.me/application/o/nomkin'
    const nowSec = Math.floor(Date.now() / 1000)
    const pkce = generatePkcePair()

    let userinfoPayload: Record<string, unknown> = {
      sub: 'sub-999',
      email: 'Ryan@Recktek.com',
      email_verified: true,
      name: 'Ryan Mann',
    }

    const idToken = await signJwtRs256(
      rsa.privateKey,
      { alg: 'RS256', kid: 'oidc-1' },
      {
        iss: issuer,
        aud: 'nomkin-cid',
        sub: 'sub-999',
        nonce: 'n-123',
        groups: ['homelab-admins'],
        exp: nowSec + 300,
      },
    )

    const mockFetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/.well-known/openid-configuration')) {
        return new Response(
          JSON.stringify({
            issuer,
            authorization_endpoint: 'https://auth.mannsion.me/application/o/authorize/',
            token_endpoint: 'https://auth.mannsion.me/application/o/token/',
            jwks_uri: 'https://auth.mannsion.me/application/o/nomkin/jwks/',
            userinfo_endpoint: 'https://auth.mannsion.me/application/o/userinfo/',
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/jwks/')) {
        return new Response(JSON.stringify({ keys: [rsa.publicJwk] }), { status: 200 })
      }
      if (url.endsWith('/token/')) {
        return new Response(
          JSON.stringify({ id_token: idToken, access_token: 'at-123' }),
          { status: 200 },
        )
      }
      if (url.endsWith('/userinfo/')) {
        return new Response(JSON.stringify(userinfoPayload), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const driver = createOidcDriver(makeBaseConfig({ issuerUrl: issuer }), { fetchImpl: mockFetch })
    const authUrl = new URL(
      await driver.buildAuthorizationUrl({
        redirectUri: 'https://nomkin.mannsion.me/api/auth/oauth/authentik/callback',
        state: 's-1',
        nonce: 'n-123',
        codeChallenge: pkce.codeChallenge,
      }),
    )
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authUrl.searchParams.get('code_challenge')).toBe(pkce.codeChallenge)

    const identity = await driver.exchangeCodeAndVerify({
      code: 'code-1',
      codeVerifier: pkce.codeVerifier,
      expectedNonce: 'n-123',
      redirectUri: 'https://nomkin.mannsion.me/api/auth/oauth/authentik/callback',
    })
    expect(identity.subject).toBe('sub-999')
    expect(identity.email).toBe('ryan@recktek.com')
    expect(identity.emailVerified).toBe(true)
    expect(identity.groups).toEqual(['homelab-admins'])

    // Rejects mismatched userinfo.sub
    userinfoPayload = { sub: 'different-sub', email: 'evil@example.com', email_verified: true }
    await expect(
      driver.exchangeCodeAndVerify({
        code: 'code-1',
        codeVerifier: pkce.codeVerifier,
        expectedNonce: 'n-123',
        redirectUri: 'https://nomkin.mannsion.me/api/auth/oauth/authentik/callback',
      }),
    ).rejects.toThrow('subject mismatch')

    // Rejects missing userinfo.sub (OIDC Core 5.3.2)
    userinfoPayload = { email: 'nosub@example.com', email_verified: true }
    await expect(
      driver.exchangeCodeAndVerify({
        code: 'code-1',
        codeVerifier: pkce.codeVerifier,
        expectedNonce: 'n-123',
        redirectUri: 'https://nomkin.mannsion.me/api/auth/oauth/authentik/callback',
      }),
    ).rejects.toThrow('subject mismatch')
  })

  test('resolves allowlisted origins, redirects unlisted hosts, refuses empty allowlist in prod, and blocks tab redirects', () => {
    const env = {
      APP_URL: 'https://nomkin.mannsion.me',
      APP_URLS: 'https://nomkin.mannsion.me, https://meal.home.lab',
    }
    expect(getAllowedAppOrigins(env)).toEqual(['https://nomkin.mannsion.me', 'https://meal.home.lab'])

    const lanReq = new Request('http://mealplan-web:3000/api/auth/oauth/authentik/start', {
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'meal.home.lab' },
    })
    expect(resolveOAuthOrigin(lanReq, env)).toEqual({ origin: 'https://meal.home.lab', needsRedirectTo: null })

    const unlistedReq = new Request('http://mealplan-web:3000/api/auth/oauth/authentik/start', {
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.attacker.com' },
    })
    expect(resolveOAuthOrigin(unlistedReq, env)).toEqual({
      origin: 'https://nomkin.mannsion.me',
      needsRedirectTo: 'https://nomkin.mannsion.me',
    })
    expect(resolveAllowedAppOrigin(unlistedReq, env)).toBe('https://nomkin.mannsion.me')

    // Same host as allowlisted origin with mismatched scheme does not redirect-loop
    const httpOnlyEnv = { APP_URL: 'http://meal.home.lab' }
    const noProtoReq = new Request('http://mealplan-web:3000/api/auth/oauth/authentik/start', {
      headers: { 'x-forwarded-host': 'meal.home.lab' },
    })
    expect(resolveOAuthOrigin(noProtoReq, httpOnlyEnv)).toEqual({
      origin: 'http://meal.home.lab',
      needsRedirectTo: null,
    })

    const httpToHttpsReq = new Request('http://nomkin.mannsion.me/api/auth/oauth/authentik/start')
    expect(resolveOAuthOrigin(httpToHttpsReq, env)).toEqual({
      origin: 'https://nomkin.mannsion.me',
      needsRedirectTo: null,
    })

    const multiSchemeEnv = {
      APP_URLS: 'https://nomkin.mannsion.me, http://meal.home.lab',
    }
    expect(resolveOAuthOrigin(noProtoReq, multiSchemeEnv)).toEqual({
      origin: 'http://meal.home.lab',
      needsRedirectTo: null,
    })

    const differentPortReq = new Request('http://nomkin.mannsion.me:3000/api/auth/oauth/authentik/start')
    expect(resolveOAuthOrigin(differentPortReq, env)).toEqual({
      origin: 'https://nomkin.mannsion.me',
      needsRedirectTo: 'https://nomkin.mannsion.me',
    })

    // Empty allowlist in production throws instead of trusting X-Forwarded-Host
    expect(() => resolveOAuthOrigin(unlistedReq, { NODE_ENV: 'production' })).toThrow(
      'APP_URL or APP_URLS must be configured',
    )
    // Empty allowlist in dev ignores X-Forwarded-Host and uses request.url origin
    expect(resolveOAuthOrigin(unlistedReq, { NODE_ENV: 'development' })).toEqual({
      origin: 'http://mealplan-web:3000',
      needsRedirectTo: null,
    })

    // Redirect sanitization blocks open redirects including tab injection and dot-segment // normalization
    expect(sanitizePostAuthRedirect('/meals')).toBe('/meals')
    expect(sanitizePostAuthRedirect('/chat?tab=crew#top')).toBe('/chat?tab=crew#top')
    expect(sanitizePostAuthRedirect('//evil.com')).toBe('/')
    expect(sanitizePostAuthRedirect('https://evil.com')).toBe('/')
    expect(sanitizePostAuthRedirect('/\\evil.com')).toBe('/')
    expect(sanitizePostAuthRedirect('/\t/evil.example')).toBe('/')
    expect(sanitizePostAuthRedirect('/ok\r\nSet-Cookie: bad')).toBe('/')
    expect(sanitizePostAuthRedirect('/.//evil.example')).toBe('/')
    expect(sanitizePostAuthRedirect('/a/..//evil.example')).toBe('/')
    expect(sanitizePostAuthRedirect('/%2e//evil.example')).toBe('/')
    expect(sanitizePostAuthRedirect('/%2e%2e//evil.example')).toBe('/')
    expect(sanitizePostAuthRedirect('/./\\evil.example')).toBe('/')
  })

  test('maps only fixed SSO error codes and rejects arbitrary phishing text', () => {
    expect(resolveSsoErrorMessage('state_expired')).toContain('expired')
    expect(resolveSsoErrorMessage('email_link_disabled')).toContain('Settings → My Profile')
    expect(resolveSsoErrorMessage('email_link_password_account')).toContain(
      'cannot be linked automatically',
    )
    expect(resolveSsoErrorMessage('email_link_password_account')).toContain('Settings → My Profile')
    expect(resolveSsoErrorMessage('email_link_unverified')).toContain(
      'Sign in with the SSO provider that you used to create this account.',
    )
    expect(resolveSsoErrorMessage('email_link_unverified')).not.toContain('password')
    expect(resolveSsoErrorMessage('link_auth_required')).toContain('Sign in')
    expect(resolveSsoErrorMessage('link_session_mismatch')).toContain('session changed')
    expect(resolveSsoErrorMessage('identity_already_linked')).toContain('another Nomkin user')
    expect(resolveSsoErrorMessage('provider_already_linked')).toContain('Disconnect it first')
    expect(resolveSsoErrorMessage('Call 555-0199 now')).toBeNull()
    expect(mapApiErrorCodeToSsoError('SSO_EMAIL_LINK_DISABLED')).toBe('email_link_disabled')
    expect(mapApiErrorCodeToSsoError('SSO_EMAIL_LINK_PASSWORD_ACCOUNT')).toBe(
      'email_link_password_account',
    )
    expect(mapApiErrorCodeToSsoError('SSO_EMAIL_LINK_UNVERIFIED')).toBe('email_link_unverified')
    expect(mapApiErrorCodeToSsoError('SSO_LINK_AUTH_REQUIRED')).toBe('link_auth_required')
    expect(mapApiErrorCodeToSsoError('SSO_LINK_SESSION_MISMATCH')).toBe('link_session_mismatch')
    expect(mapApiErrorCodeToSsoError('SSO_IDENTITY_ALREADY_LINKED')).toBe('identity_already_linked')
    expect(mapApiErrorCodeToSsoError('SSO_PROVIDER_ALREADY_LINKED')).toBe('provider_already_linked')
    expect(mapApiErrorCodeToSsoError('UNKNOWN')).toBe('auth_failed')
  })

  test('resolves ssoLinked toast only for a configured and linked provider id', () => {
    const providers = [
      { id: 'authentik', name: 'Authentik' },
      { id: 'pocketid', name: 'Pocket ID' },
    ]
    const linked = [{ providerId: 'authentik' }]

    expect(resolveSsoLinkedMessage('authentik', providers, linked)).toBe(
      'Connected Authentik to your Nomkin account.',
    )
    expect(resolveSsoLinkedMessage('  authentik  ', providers, linked)).toBe(
      'Connected Authentik to your Nomkin account.',
    )
    expect(resolveSsoLinkedMessage('Call 555-0199 now', providers, linked)).toBeNull()
    expect(resolveSsoLinkedMessage('pocketid', providers, linked)).toBeNull()
    expect(resolveSsoLinkedMessage('authentik', providers, [])).toBeNull()
    expect(resolveSsoLinkedMessage('authentik', [], linked)).toBeNull()
    expect(resolveSsoLinkedMessage('', providers, linked)).toBeNull()
    expect(resolveSsoLinkedMessage(null, providers, linked)).toBeNull()
    expect(resolveSsoLinkedMessage('AUTHENTIK', providers, linked)).toBeNull()
  })

  test('signs, verifies, rejects tampered and expired OAuth state cookies for login and link modes', () => {
    const secret = 'test-oauth-state-secret-32-chars-minimum'
    const nowSec = 1_800_000_000
    const encoded = encodeOAuthStateCookie(
      {
        providerId: 'authentik',
        state: 'state-1',
        nonce: 'nonce-1',
        codeVerifier: 'verifier-1',
        redirectUri: 'https://nomkin.mannsion.me/api/auth/oauth/authentik/callback',
        next: '/meals',
        exp: nowSec + 600,
      },
      secret,
    )

    const decoded = decodeOAuthStateCookie(encoded, secret, nowSec)
    expect(decoded?.mode).toBe('login')
    expect(decoded?.linkUserId).toBeNull()
    expect(decoded?.providerId).toBe('authentik')
    expect(decoded?.next).toBe('/meals')

    expect(decodeOAuthStateCookie(`${encoded}x`, secret, nowSec)).toBeNull()
    expect(decodeOAuthStateCookie(encoded, 'wrong-secret', nowSec)).toBeNull()
    expect(decodeOAuthStateCookie(encoded, secret, nowSec + 601)).toBeNull()

    // Link mode requires linkUserId and preserves mode + linkUserId
    expect(() =>
      encodeOAuthStateCookie(
        {
          mode: 'link',
          linkUserId: null,
          providerId: 'authentik',
          state: 's',
          nonce: 'n',
          codeVerifier: 'v',
          redirectUri: 'https://nomkin.mannsion.me/api/auth/oauth/authentik/callback',
          next: '/settings/profile',
          exp: nowSec + 600,
        },
        secret,
      ),
    ).toThrow('linkUserId')

    const linkEncoded = encodeOAuthStateCookie(
      {
        mode: 'link',
        linkUserId: 'user-123',
        providerId: 'authentik',
        state: 'state-link',
        nonce: 'nonce-link',
        codeVerifier: 'verifier-link',
        redirectUri: 'https://nomkin.mannsion.me/api/auth/oauth/authentik/callback',
        next: '/settings/profile',
        exp: nowSec + 600,
      },
      secret,
    )
    const linkDecoded = decodeOAuthStateCookie(linkEncoded, secret, nowSec)
    expect(linkDecoded?.mode).toBe('link')
    expect(linkDecoded?.linkUserId).toBe('user-123')
    expect(linkDecoded?.next).toBe('/settings/profile')

    // Link return path sanitization restricts redirects to /settings/*
    expect(sanitizeLinkReturnPath('/settings/profile')).toBe('/settings/profile')
    expect(sanitizeLinkReturnPath('/settings/family?tab=1')).toBe('/settings/family?tab=1')
    expect(sanitizeLinkReturnPath('/')).toBe('/settings/profile')
    expect(sanitizeLinkReturnPath('/login')).toBe('/settings/profile')
    expect(sanitizeLinkReturnPath('/invite/abc')).toBe('/settings/profile')
    expect(sanitizeLinkReturnPath('//evil.com/settings/profile')).toBe('/settings/profile')
    expect(sanitizeLinkReturnPath('/settings/../evil')).toBe('/settings/profile')
  })

  test('assertSameOriginMutation blocks cross-site and cross-origin requests while permitting same-origin', () => {
    const env = { APP_URLS: 'https://nomkin.mannsion.me,https://meal.home.lab' }

    const okReq = new Request('http://mealplan-web:3000/api/auth/identities/id-1', {
      method: 'DELETE',
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'meal.home.lab',
        origin: 'https://meal.home.lab',
        'sec-fetch-site': 'same-origin',
      },
    })
    expect(() => assertSameOriginMutation(okReq, { env })).not.toThrow()

    const crossSiteReq = new Request('http://mealplan-web:3000/api/auth/identities/id-1', {
      method: 'DELETE',
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'meal.home.lab',
        'sec-fetch-site': 'cross-site',
      },
    })
    expect(() => assertSameOriginMutation(crossSiteReq, { env })).toThrow('Cross-site')

    const sameSiteReq = new Request('http://mealplan-web:3000/api/auth/identities/id-1', {
      method: 'DELETE',
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'meal.home.lab',
        'sec-fetch-site': 'same-site',
      },
    })
    expect(() => assertSameOriginMutation(sameSiteReq, { env })).toThrow('Cross-site')

    const crossOriginReq = new Request('http://mealplan-web:3000/api/auth/identities/id-1', {
      method: 'DELETE',
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'meal.home.lab',
        origin: 'https://evil.example',
      },
    })
    expect(() => assertSameOriginMutation(crossOriginReq, { env })).toThrow('Cross-origin')

    const nullOriginReq = new Request('http://localhost:5173/api/auth/identities/id-1', {
      method: 'DELETE',
      headers: { origin: 'null' },
    })
    expect(() => assertSameOriginMutation(nullOriginReq, {})).toThrow('Cross-origin')
  })

  test('resolveExternalIdentity enforces safe linking, two-way adminGroups sync, autoRegister, and default cookbook creation', async () => {
    const issuer = 'https://auth.mannsion.me/application/o/nomkin'
    const now = new Date()
    const baseIdentity: VerifiedExternalIdentity = {
      providerId: 'authentik',
      issuer,
      subject: 'sub-ryan',
      email: 'ryan@recktek.com',
      emailVerified: true,
      name: 'Ryan',
      avatarUrl: null,
      groups: [],
      rawClaims: {},
    }

    // 1. autoLinkVerifiedEmail=false blocks even verified-to-verified passwordless link with SSO_EMAIL_LINK_DISABLED
    const mem1 = makeMemoryIdentityStore({
      users: [
        {
          id: 'u-1',
          email: 'ryan@recktek.com',
          emailVerified: true,
          name: 'Ryan',
          passwordHash: null,
          avatarUrl: null,
          isAdmin: true,
          themePreference: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
    })
    await expect(
      resolveExternalIdentity({
        identity: baseIdentity,
        config: makeBaseConfig({ autoLinkVerifiedEmail: false }),
        store: mem1.store,
      }),
    ).rejects.toMatchObject({ code: 'SSO_EMAIL_LINK_DISABLED' })

    // 2. Existing password account (even if emailVerified=true via email-scoped invite) refuses auto-link
    const memPasswordVerified = makeMemoryIdentityStore({
      users: [
        {
          id: 'u-pw-verified',
          email: 'victim@example.com',
          emailVerified: true,
          name: 'Attacker Invite PreReg',
          passwordHash: 'attacker-hash',
          avatarUrl: null,
          isAdmin: false,
          themePreference: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
    })
    await expect(
      resolveExternalIdentity({
        identity: {
          ...baseIdentity,
          subject: 'sub-victim',
          email: 'victim@example.com',
          emailVerified: true,
          groups: ['homelab-admins'],
        },
        config: makeBaseConfig({ autoLinkVerifiedEmail: true, adminGroups: ['homelab-admins'] }),
        store: memPasswordVerified.store,
      }),
    ).rejects.toMatchObject({ code: 'SSO_EMAIL_LINK_PASSWORD_ACCOUNT' })
    expect(memPasswordVerified.links).toHaveLength(0)
    expect(memPasswordVerified.users[0]!.isAdmin).toBe(false)

    // 3. Unverified existing password account also refuses auto-link
    const memPasswordUnverified = makeMemoryIdentityStore({
      users: [
        {
          id: 'u-pw-unverified',
          email: 'victim-unverified@example.com',
          emailVerified: false,
          name: 'Attacker Open PreReg',
          passwordHash: 'attacker-hash',
          avatarUrl: null,
          isAdmin: false,
          themePreference: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
    })
    await expect(
      resolveExternalIdentity({
        identity: {
          ...baseIdentity,
          subject: 'sub-victim-2',
          email: 'victim-unverified@example.com',
          emailVerified: true,
        },
        config: makeBaseConfig({ autoLinkVerifiedEmail: true }),
        store: memPasswordUnverified.store,
      }),
    ).rejects.toMatchObject({ code: 'SSO_EMAIL_LINK_PASSWORD_ACCOUNT' })
    expect(memPasswordUnverified.links).toHaveLength(0)

    // 4. Existing already-linked identity on a password account still signs in normally
    const memAlreadyLinkedPassword = makeMemoryIdentityStore({
      users: [
        {
          id: 'u-pw-linked',
          email: 'linked@example.com',
          emailVerified: true,
          name: 'Linked Password User',
          passwordHash: 'existing-hash',
          avatarUrl: null,
          isAdmin: false,
          themePreference: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
      links: [
        {
          id: 'link-existing',
          userId: 'u-pw-linked',
          issuer,
          subject: 'sub-linked',
          providerId: 'authentik',
          email: 'linked@example.com',
        },
      ],
    })
    const existingLinkedRes = await resolveExternalIdentity({
      identity: {
        ...baseIdentity,
        subject: 'sub-linked',
        email: 'linked@example.com',
        emailVerified: true,
      },
      config: makeBaseConfig({ autoLinkVerifiedEmail: true }),
      store: memAlreadyLinkedPassword.store,
    })
    expect(existingLinkedRes.user.id).toBe('u-pw-linked')
    expect(existingLinkedRes.linkedExistingAccount).toBe(false)

    // 5. Unverified existing passwordless account blocks SSO linking even when IdP email_verified=true
    const mem2 = makeMemoryIdentityStore({
      users: [
        {
          id: 'u-2',
          email: 'unverified-sso@example.com',
          emailVerified: false,
          name: 'Unverified SSO User',
          passwordHash: null,
          avatarUrl: null,
          isAdmin: false,
          themePreference: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
    })
    await expect(
      resolveExternalIdentity({
        identity: {
          ...baseIdentity,
          subject: 'sub-unverified-sso',
          email: 'unverified-sso@example.com',
          emailVerified: true,
        },
        config: makeBaseConfig({ autoLinkVerifiedEmail: true }),
        store: mem2.store,
      }),
    ).rejects.toMatchObject({ code: 'SSO_EMAIL_LINK_UNVERIFIED' })
    expect(mem2.links).toHaveLength(0)

    // 6. Unverified IdP email blocks linking to verified existing passwordless user
    await expect(
      resolveExternalIdentity({
        identity: { ...baseIdentity, emailVerified: false },
        config: makeBaseConfig({ autoLinkVerifiedEmail: true }),
        store: mem1.store,
      }),
    ).rejects.toMatchObject({ code: 'SSO_EMAIL_LINK_UNVERIFIED' })

    // 7. Both verified + passwordless + autoLinkVerifiedEmail=true links cleanly & does not duplicate user
    const linked = await resolveExternalIdentity({
      identity: baseIdentity,
      config: makeBaseConfig({ autoLinkVerifiedEmail: true }),
      store: mem1.store,
    })
    expect(linked.linkedExistingAccount).toBe(true)
    expect(linked.user.id).toBe('u-1')
    expect(mem1.users).toHaveLength(1)
    expect(mem1.links).toHaveLength(1)

    // 8. Two-way adminGroups sync promotes when in group and revokes when removed
    const syncCfg = makeBaseConfig({ adminGroups: ['homelab-admins'] })
    const revoked = await resolveExternalIdentity({
      identity: { ...baseIdentity, groups: [] },
      config: syncCfg,
      store: mem1.store,
    })
    expect(revoked.user.isAdmin).toBe(false)

    const promoted = await resolveExternalIdentity({
      identity: { ...baseIdentity, groups: ['Homelab-Admins'] },
      config: syncCfg,
      store: mem1.store,
    })
    expect(promoted.user.isAdmin).toBe(true)

    // 9. New user blocked when autoRegister=false and no eligible pending slot
    await expect(
      resolveExternalIdentity({
        identity: { ...baseIdentity, subject: 'sub-new', email: 'stranger@example.com' },
        config: makeBaseConfig({ autoRegister: false }),
        store: mem1.store,
      }),
    ).rejects.toMatchObject({ code: 'SSO_REGISTRATION_DISABLED' })

    // 10. New user with verified pendingEmail slot succeeds even when autoRegister=false and binds slot
    const mem3 = makeMemoryIdentityStore({
      users: mem1.users,
      pendingEmails: ['spouse@example.com'],
    })
    const spouse = await resolveExternalIdentity({
      identity: { ...baseIdentity, subject: 'sub-spouse', email: 'spouse@example.com', name: 'Spouse' },
      config: makeBaseConfig({ autoRegister: false }),
      store: mem3.store,
    })
    expect(spouse.isNewUser).toBe(true)
    expect(spouse.autoJoinedHousehold).toBe(true)
    expect(mem3.householdsCreated).toHaveLength(0)

    // 10b. New user whose verified email is pending in 2+ households still gets a personal household
    // + default cookbook so declining both requests never leaves the user with NO_HOUSEHOLD
    const mem3b = makeMemoryIdentityStore({
      users: mem1.users,
      pendingHouseholdCounts: { 'shared@example.com': 2 },
    })
    const multiPending = await resolveExternalIdentity({
      identity: { ...baseIdentity, subject: 'sub-shared', email: 'shared@example.com', name: 'Shared' },
      config: makeBaseConfig({ autoRegister: false }),
      store: mem3b.store,
    })
    expect(multiPending.isNewUser).toBe(true)
    expect(multiPending.autoJoinedHousehold).toBe(false)
    expect(mem3b.householdsCreated).toHaveLength(1)
    expect(mem3b.cookbooksEnsured).toEqual([
      { householdId: mem3b.householdsCreated[0]!, userId: multiPending.user.id },
    ])

    // 10c. Drizzle store path counts distinct pending households and creates a personal household when 2+ match
    let distinctLimitArg: number | null = null
    let insertedPersonalHouseholds = 0
    const createdDbUser: ExternalUserRecord = {
      id: 'user-db-multi',
      email: 'multi-db@example.com',
      emailVerified: true,
      name: 'Multi',
      passwordHash: null,
      avatarUrl: null,
      isAdmin: false,
      themePreference: { mode: 'system', lightTheme: 'nomkin-meadow', darkTheme: 'nomkin-arcade' },
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    const fakeTx = {
      select() {
        return {
          from() {
            return {
              innerJoin() {
                return {
                  where() {
                    return { limit: async () => [] }
                  },
                }
              },
              where() {
                return { limit: async () => [] }
              },
              then(resolve: (v: unknown) => void) {
                resolve([{ total: 1 }])
              },
            }
          },
        }
      },
      selectDistinct() {
        return {
          from() {
            return {
              where() {
                return {
                  limit: async (n: number) => {
                    distinctLimitArg = n
                    return [{ householdId: 'hh-1' }, { householdId: 'hh-2' }]
                  },
                }
              },
            }
          },
        }
      },
      insert(table: unknown) {
        return {
          values(vals: Record<string, unknown>) {
            if ('name' in vals && !('email' in vals)) {
              insertedPersonalHouseholds += 1
              return { returning: async () => [{ id: 'hh-personal-multi' }] }
            }
            if ('issuer' in vals) {
              return { returning: async () => [{ id: 'ident-multi' }] }
            }
            if ('email' in vals) {
              return { returning: async () => [createdDbUser] }
            }
            return { returning: async () => [{ id: 'member-multi', table }] }
          },
        }
      },
    }
    const fakeRootDb = {
      transaction: async <T>(fn: (tx: typeof fakeTx) => Promise<T>) => fn(fakeTx),
      select() {
        return {
          from() {
            return {
              where() {
                return {
                  limit: async () => [{ id: 'existing-cookbook' }],
                  orderBy: async () => [],
                }
              },
            }
          },
        }
      },
    }
    const getDbSpy = spyOn(dbModule, 'getDb').mockReturnValue({
      select() {
        return {
          from() {
            return {
              where: async () => [{ householdId: 'hh-personal-multi' }],
            }
          },
        }
      },
    } as never)
    try {
      const dbMulti = await resolveExternalIdentity({
        identity: { ...baseIdentity, subject: 'sub-db-multi', email: 'multi-db@example.com', name: 'Multi' },
        config: makeBaseConfig({ autoRegister: false }),
        db: fakeRootDb as never,
      })
      expect(distinctLimitArg as number | null).toBe(2)
      expect(insertedPersonalHouseholds).toBe(1)
      expect(dbMulti.isNewUser).toBe(true)
      expect(dbMulti.autoJoinedHousehold).toBe(false)
    } finally {
      getDbSpy.mockRestore()
    }

    // 11. Brand-new user gets personal household + default cookbook
    const mem4 = makeMemoryIdentityStore()
    const first = await resolveExternalIdentity({
      identity: { ...baseIdentity, subject: 'sub-first', email: 'first@example.com', name: 'First' },
      config: makeBaseConfig({ autoRegister: true }),
      store: mem4.store,
    })
    expect(first.isNewUser).toBe(true)
    expect(first.user.isAdmin).toBe(true)
    expect(mem4.householdsCreated).toHaveLength(1)
    expect(mem4.cookbooksEnsured).toEqual([
      { householdId: mem4.householdsCreated[0]!, userId: first.user.id },
    ])
  })

  test('linkExternalIdentity links password accounts safely, blocks hijack/duplicates, and supports idempotent relink', async () => {
    const issuer = 'https://auth.mannsion.me/application/o/nomkin'
    const now = new Date()
    const mem = makeMemoryIdentityStore({
      users: [
        {
          id: 'u-ryan',
          email: 'ryan@recktek.com',
          emailVerified: false,
          name: 'Ryan',
          passwordHash: 'argon2id-hash',
          avatarUrl: null,
          isAdmin: false,
          themePreference: null,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'u-other',
          email: 'other@recktek.com',
          emailVerified: true,
          name: 'Other',
          passwordHash: 'argon2id-hash-2',
          avatarUrl: null,
          isAdmin: false,
          themePreference: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
    })

    const akIdentity: VerifiedExternalIdentity = {
      providerId: 'authentik',
      issuer,
      subject: 'sub-ryan-ak',
      email: 'ryan.alt@mannsion.me',
      emailVerified: true,
      name: 'Ryan',
      avatarUrl: 'https://auth.mannsion.me/avatar.png',
      groups: ['homelab-admins'],
      rawClaims: {},
    }
    const cfg = makeBaseConfig({ autoLinkVerifiedEmail: false, adminGroups: ['homelab-admins'] })

    // 1. Signed-in password user explicitly links Authentik even with different email & autoLinkVerifiedEmail=false
    const linked = await linkExternalIdentity({
      userId: 'u-ryan',
      identity: akIdentity,
      config: cfg,
      store: mem.store,
    })
    expect(linked.alreadyLinked).toBe(false)
    expect(linked.user.id).toBe('u-ryan')
    expect(linked.user.passwordHash).toBe('argon2id-hash')
    expect(linked.user.emailVerified).toBe(false)
    expect(linked.user.isAdmin).toBe(true)
    expect(linked.user.avatarUrl).toBe('https://auth.mannsion.me/avatar.png')
    expect(mem.links).toHaveLength(1)

    // 2. Subsequent SSO login resolves directly to u-ryan via (issuer, subject)
    const loginRes = await resolveExternalIdentity({
      identity: akIdentity,
      config: cfg,
      store: mem.store,
    })
    expect(loginRes.user.id).toBe('u-ryan')
    expect(loginRes.isNewUser).toBe(false)
    expect(loginRes.linkedExistingAccount).toBe(false)

    // 3. Re-linking the exact same (issuer, subject) on the same user is idempotent
    const relinked = await linkExternalIdentity({
      userId: 'u-ryan',
      identity: { ...akIdentity, groups: [] },
      config: cfg,
      store: mem.store,
    })
    expect(relinked.alreadyLinked).toBe(true)
    expect(relinked.identityId).toBe(linked.identityId)
    expect(relinked.user.isAdmin).toBe(false)
    expect(mem.links).toHaveLength(1)

    // 4. Another user cannot steal an already-linked (issuer, subject)
    await expect(
      linkExternalIdentity({
        userId: 'u-other',
        identity: akIdentity,
        config: cfg,
        store: mem.store,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'SSO_IDENTITY_ALREADY_LINKED' })

    // 5. Same user cannot attach a second different subject for the same provider/issuer without unlinking first
    await expect(
      linkExternalIdentity({
        userId: 'u-ryan',
        identity: { ...akIdentity, subject: 'sub-ryan-second' },
        config: cfg,
        store: mem.store,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'SSO_PROVIDER_ALREADY_LINKED' })

    // 6. Unknown user returns 404
    await expect(
      linkExternalIdentity({
        userId: 'u-missing',
        identity: { ...akIdentity, subject: 'sub-missing' },
        config: cfg,
        store: mem.store,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'SSO_USER_NOT_FOUND' })

    // 7. Concurrent unique constraint violation (23505) maps cleanly to 409 SSO_IDENTITY_ALREADY_LINKED
    const memRace = makeMemoryIdentityStore({
      users: [mem.users[0]!],
      failInsertWithUniqueViolation: true,
    })
    await expect(
      linkExternalIdentity({
        userId: 'u-ryan',
        identity: { ...akIdentity, subject: 'sub-race' },
        config: cfg,
        store: memRace.store,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'SSO_IDENTITY_ALREADY_LINKED' })
  })

  test('unlinkExternalIdentity and canUnlinkIdentity enforce ownership and lockout protection', async () => {
    const now = new Date()
    const enabled = new Set(['authentik', 'pocket'])

    // Passwordless user with 1 enabled + 1 disabled provider
    const mem = makeMemoryIdentityStore({
      users: [
        {
          id: 'u-pw',
          email: 'pw@example.com',
          emailVerified: true,
          name: 'Password User',
          passwordHash: 'argon2id-hash',
          avatarUrl: null,
          isAdmin: false,
          themePreference: null,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'u-sso',
          email: 'sso@example.com',
          emailVerified: true,
          name: 'SSO Only User',
          passwordHash: null,
          avatarUrl: null,
          isAdmin: false,
          themePreference: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
      links: [
        {
          id: 'l-pw-ak',
          userId: 'u-pw',
          providerId: 'authentik',
          issuer: 'https://auth.example.com',
          subject: 'sub-pw',
          email: 'pw@example.com',
        },
        {
          id: 'l-sso-ak',
          userId: 'u-sso',
          providerId: 'authentik',
          issuer: 'https://auth.example.com',
          subject: 'sub-sso-ak',
          email: 'sso@example.com',
        },
        {
          id: 'l-sso-legacy',
          userId: 'u-sso',
          providerId: 'disabled-idp',
          issuer: 'https://old.example.com',
          subject: 'sub-sso-old',
          email: 'sso@example.com',
        },
      ],
    })

    // Passwordless user with 1 enabled + 1 disabled: can unlink disabled, cannot unlink enabled
    const ssoLinks = await mem.store.listIdentitiesForUser('u-sso')
    expect(
      canUnlinkIdentity({
        hasPassword: false,
        identities: ssoLinks,
        targetIdentityId: 'l-sso-legacy',
        enabledProviderIds: enabled,
      }),
    ).toBe(true)
    expect(
      canUnlinkIdentity({
        hasPassword: false,
        identities: ssoLinks,
        targetIdentityId: 'l-sso-ak',
        enabledProviderIds: enabled,
      }),
    ).toBe(false)

    // Blocked from unlinking the only enabled identity
    await expect(
      unlinkExternalIdentity({
        userId: 'u-sso',
        identityId: 'l-sso-ak',
        enabledProviderIds: enabled,
        store: mem.store,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'SSO_UNLINK_LAST_AUTH_METHOD' })

    // Allowed to unlink the disabled identity
    const unlinkedLegacy = await unlinkExternalIdentity({
      userId: 'u-sso',
      identityId: 'l-sso-legacy',
      enabledProviderIds: enabled,
      store: mem.store,
    })
    expect(unlinkedLegacy).toEqual({ unlinkedId: 'l-sso-legacy', remainingCount: 1 })

    // Cannot unlink another user's identity
    await expect(
      unlinkExternalIdentity({
        userId: 'u-sso',
        identityId: 'l-pw-ak',
        enabledProviderIds: enabled,
        store: mem.store,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'SSO_IDENTITY_NOT_FOUND' })

    // Password user CAN unlink their only SSO identity
    const unlinkedPw = await unlinkExternalIdentity({
      userId: 'u-pw',
      identityId: 'l-pw-ak',
      enabledProviderIds: enabled,
      store: mem.store,
    })
    expect(unlinkedPw).toEqual({ unlinkedId: 'l-pw-ak', remainingCount: 0 })
  })

  test('POST /link, GET /callback (link mode), and DELETE /identities/[id] enforce auth, CSRF, origin, and session binding', async () => {
    const secret = 'test-route-auth-secret-32-chars-minimum'
    process.env.AUTH_SECRET = secret
    process.env.APP_URL = 'https://nomkin.mannsion.me'
    process.env.APP_URLS = 'https://nomkin.mannsion.me,https://meal.home.lab'
    process.env.AUTH_OIDC_ENABLED = 'true'
    process.env.AUTH_OIDC_PROVIDER = 'authentik'
    process.env.AUTH_OIDC_ISSUER = 'https://auth.mannsion.me/application/o/nomkin'
    process.env.AUTH_OIDC_CLIENT_ID = 'nomkin-cid'
    process.env.AUTH_OIDC_CLIENT_SECRET = 'nomkin-sec'

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          issuer: 'https://auth.mannsion.me/application/o/nomkin',
          authorization_endpoint: 'https://auth.mannsion.me/application/o/authorize/',
          token_endpoint: 'https://auth.mannsion.me/application/o/token/',
          jwks_uri: 'https://auth.mannsion.me/application/o/nomkin/jwks/',
        }),
        { status: 200 },
      )) as unknown as typeof fetch

    const makeMockCookies = (initial?: Record<string, string>) => {
      const bag = new Map<string, string>(Object.entries(initial ?? {}))
      const deleted: string[] = []
      return {
        bag,
        deleted,
        cookies: {
          get: (name: string) => bag.get(name),
          set: (name: string, val: string) => {
            bag.set(name, val)
          },
          delete: (name: string) => {
            bag.delete(name)
            deleted.push(name)
          },
        },
      }
    }

    const userLocals = {
      user: {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'ryan@recktek.com',
        name: 'Ryan',
        isAdmin: true,
        themePreference: null,
      },
    }

    // 1. POST /link rejects unauthenticated
    const unauthRes = await oauthLinkHandler({
      params: { provider: 'authentik' },
      request: new Request('https://meal.home.lab/api/auth/oauth/authentik/link', { method: 'POST' }),
      cookies: makeMockCookies().cookies,
      locals: { user: null },
    } as never)
    expect(unauthRes.status).toBe(401)

    // 2. POST /link rejects cross-site Sec-Fetch-Site
    const crossSiteRes = await oauthLinkHandler({
      params: { provider: 'authentik' },
      request: new Request('https://meal.home.lab/api/auth/oauth/authentik/link', {
        method: 'POST',
        headers: { 'sec-fetch-site': 'cross-site' },
      }),
      cookies: makeMockCookies().cookies,
      locals: userLocals,
    } as never)
    expect(crossSiteRes.status).toBe(403)

    // 3. POST /link rejects cross-origin Origin
    const crossOriginRes = await oauthLinkHandler({
      params: { provider: 'authentik' },
      request: new Request('http://mealplan-web:3000/api/auth/oauth/authentik/link', {
        method: 'POST',
        headers: {
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'meal.home.lab',
          origin: 'https://evil.example',
        },
      }),
      cookies: makeMockCookies().cookies,
      locals: userLocals,
    } as never)
    expect(crossOriginRes.status).toBe(403)

    // 4. POST /link rejects unlisted host
    const unlistedHostRes = await oauthLinkHandler({
      params: { provider: 'authentik' },
      request: new Request('http://mealplan-web:3000/api/auth/oauth/authentik/link', {
        method: 'POST',
        headers: {
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'unlisted.example',
        },
      }),
      cookies: makeMockCookies().cookies,
      locals: userLocals,
    } as never)
    expect(unlistedHostRes.status).toBe(400)

    // 5. POST /link succeeds and mints signed mode=link state cookie bound to user.id
    const linkCookies = makeMockCookies()
    const okLinkRes = await oauthLinkHandler({
      params: { provider: 'authentik' },
      request: new Request('http://mealplan-web:3000/api/auth/oauth/authentik/link', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'meal.home.lab',
          origin: 'https://meal.home.lab',
          'sec-fetch-site': 'same-origin',
        },
        body: JSON.stringify({ next: '/settings/profile' }),
      }),
      cookies: linkCookies.cookies,
      locals: userLocals,
    } as never)
    expect(okLinkRes.status).toBe(200)
    expect(okLinkRes.headers.get('cache-control')).toBe('no-store')
    const okLinkJson = (await okLinkRes.json()) as { ok: boolean; authorizationUrl: string }
    expect(okLinkJson.ok).toBe(true)
    const authUrl = new URL(okLinkJson.authorizationUrl)
    expect(authUrl.searchParams.get('redirect_uri')).toBe(
      'https://meal.home.lab/api/auth/oauth/authentik/callback',
    )
    const rawStateCookie = linkCookies.bag.get(OAUTH_STATE_COOKIE_NAME)
    const parsedState = decodeOAuthStateCookie(rawStateCookie, secret)
    expect(parsedState?.mode).toBe('link')
    expect(parsedState?.linkUserId).toBe(userLocals.user.id)
    expect(parsedState?.next).toBe('/settings/profile')

    // 6. GET /callback in link mode redirects to /login with link_auth_required when session is missing
    const cbUnauthCookies = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: rawStateCookie! })
    const cbUnauthUrl = new URL(
      `https://meal.home.lab/api/auth/oauth/authentik/callback?code=abc&state=${encodeURIComponent(parsedState!.state)}`,
    )
    const cbUnauthRes = await oauthCallbackHandler({
      params: { provider: 'authentik' },
      request: new Request(cbUnauthUrl.toString()),
      url: cbUnauthUrl,
      cookies: cbUnauthCookies.cookies,
      locals: { user: null },
    } as never)
    expect(cbUnauthRes.status).toBe(302)
    expect(cbUnauthRes.headers.get('location')).toBe(
      '/login?next=%2Fsettings%2Fprofile&ssoError=link_auth_required',
    )
    expect(cbUnauthCookies.deleted).toContain(OAUTH_STATE_COOKIE_NAME)

    // 7. GET /callback in link mode rejects mismatched signed-in user before token exchange
    const cbMismatchCookies = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: rawStateCookie! })
    const cbMismatchRes = await oauthCallbackHandler({
      params: { provider: 'authentik' },
      request: new Request(cbUnauthUrl.toString()),
      url: cbUnauthUrl,
      cookies: cbMismatchCookies.cookies,
      locals: {
        user: { ...userLocals.user, id: '22222222-2222-4222-8222-222222222222' },
      },
    } as never)
    expect(cbMismatchRes.status).toBe(302)
    expect(cbMismatchRes.headers.get('location')).toBe(
      '/settings/profile?ssoError=link_session_mismatch',
    )
    expect(cbMismatchCookies.deleted).toContain(OAUTH_STATE_COOKIE_NAME)

    // 8. GET /callback in link mode routes provider errors back to /settings/profile
    const cbDeniedCookies = makeMockCookies({ [OAUTH_STATE_COOKIE_NAME]: rawStateCookie! })
    const cbDeniedUrl = new URL(
      'https://meal.home.lab/api/auth/oauth/authentik/callback?error=access_denied',
    )
    const cbDeniedRes = await oauthCallbackHandler({
      params: { provider: 'authentik' },
      request: new Request(cbDeniedUrl.toString()),
      url: cbDeniedUrl,
      cookies: cbDeniedCookies.cookies,
      locals: userLocals,
    } as never)
    expect(cbDeniedRes.status).toBe(302)
    expect(cbDeniedRes.headers.get('location')).toBe('/settings/profile?ssoError=provider_denied')

    // 9. DELETE /api/auth/identities/[identityId] enforces auth, CSRF/origin, and UUID validation
    const delUnauth = await deleteIdentityHandler({
      params: { identityId: '33333333-3333-4333-8333-333333333333' },
      request: new Request('https://meal.home.lab/api/auth/identities/33333333-3333-4333-8333-333333333333', {
        method: 'DELETE',
      }),
      locals: { user: null },
    } as never)
    expect(delUnauth.status).toBe(401)

    const delCrossOrigin = await deleteIdentityHandler({
      params: { identityId: '33333333-3333-4333-8333-333333333333' },
      request: new Request('http://mealplan-web:3000/api/auth/identities/33333333-3333-4333-8333-333333333333', {
        method: 'DELETE',
        headers: {
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'meal.home.lab',
          origin: 'https://evil.example',
        },
      }),
      locals: userLocals,
    } as never)
    expect(delCrossOrigin.status).toBe(403)

    const delBadUuid = await deleteIdentityHandler({
      params: { identityId: 'not-a-uuid' },
      request: new Request('http://mealplan-web:3000/api/auth/identities/not-a-uuid', {
        method: 'DELETE',
        headers: {
          'x-forwarded-proto': 'https',
          'x-forwarded-host': 'meal.home.lab',
          origin: 'https://meal.home.lab',
          'sec-fetch-site': 'same-origin',
        },
      }),
      locals: userLocals,
    } as never)
    expect(delBadUuid.status).toBe(400)
  })
})
