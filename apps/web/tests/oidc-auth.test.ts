import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clearDiscoveryCache,
  clearJwksCache,
  createOidcDriver,
  decodeOAuthStateCookie,
  encodeOAuthStateCookie,
  generatePkcePair,
  getAllowedAppOrigins,
  listPublicAuthProviders,
  loadAuthProviderConfigs,
  resolveAllowedAppOrigin,
  resolveExternalIdentity,
  resolveOAuthOrigin,
  sanitizePostAuthRedirect,
  verifyOidcIdToken,
  type ExternalIdentityStore,
  type ExternalUserRecord,
  type JwkKey,
  type OidcProviderConfig,
  type VerifiedExternalIdentity,
} from '../src/lib/server/auth-providers'
import { mapApiErrorCodeToSsoError, resolveSsoErrorMessage } from '../src/lib/shared/sso-errors'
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
  links?: Array<{ id: string; userId: string; issuer: string; subject: string; providerId: string; email: string | null }>
  pendingEmails?: string[]
}) {
  const users: ExternalUserRecord[] = [...(initial?.users ?? [])]
  const links = [...(initial?.links ?? [])]
  const pendingEmails = new Set((initial?.pendingEmails ?? []).map((e) => e.toLowerCase()))
  const householdsCreated: string[] = []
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
      }
    },
    async findUserByEmail(normalizedEmail) {
      return users.find((u) => u.email.toLowerCase() === normalizedEmail) ?? null
    },
    async insertIdentityLink(values) {
      links.push({
        id: `link-${seq++}`,
        userId: values.userId,
        issuer: values.issuer,
        subject: values.subject,
        providerId: values.providerId,
        email: values.email,
      })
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
    async hasEligiblePendingSlot(normalizedEmail) {
      return pendingEmails.has(normalizedEmail)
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
      return hhId
    },
    async ensureDefaultCookbook(householdId, userId) {
      cookbooksEnsured.push({ householdId, userId })
    },
    async bindPendingMembers(user) {
      if (pendingEmails.delete(user.email.toLowerCase())) {
        boundCalls += 1
        return 1
      }
      return 0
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

  afterEach(() => {
    clearJwksCache()
    clearDiscoveryCache()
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
    expect(resolveSsoErrorMessage('email_link_disabled')).toContain('Sign in with your password')
    expect(resolveSsoErrorMessage('email_link_password_account')).toContain(
      'cannot be linked automatically',
    )
    expect(resolveSsoErrorMessage('email_link_unverified')).toContain(
      'Sign in with the SSO provider that you used to create this account.',
    )
    expect(resolveSsoErrorMessage('email_link_unverified')).not.toContain('password')
    expect(resolveSsoErrorMessage('Call 555-0199 now')).toBeNull()
    expect(mapApiErrorCodeToSsoError('SSO_EMAIL_LINK_DISABLED')).toBe('email_link_disabled')
    expect(mapApiErrorCodeToSsoError('SSO_EMAIL_LINK_PASSWORD_ACCOUNT')).toBe(
      'email_link_password_account',
    )
    expect(mapApiErrorCodeToSsoError('SSO_EMAIL_LINK_UNVERIFIED')).toBe('email_link_unverified')
    expect(mapApiErrorCodeToSsoError('UNKNOWN')).toBe('auth_failed')
  })

  test('signs, verifies, rejects tampered and expired OAuth state cookies', () => {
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
    expect(decoded?.providerId).toBe('authentik')
    expect(decoded?.next).toBe('/meals')

    expect(decodeOAuthStateCookie(`${encoded}x`, secret, nowSec)).toBeNull()
    expect(decodeOAuthStateCookie(encoded, 'wrong-secret', nowSec)).toBeNull()
    expect(decodeOAuthStateCookie(encoded, secret, nowSec + 601)).toBeNull()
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
})
