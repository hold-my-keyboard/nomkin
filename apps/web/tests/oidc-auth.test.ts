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
  sanitizePostAuthRedirect,
  verifyOidcIdToken,
  type JwkKey,
  type OidcProviderConfig,
} from '../src/lib/server/auth-providers'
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

  test('loads single-provider Authentik preset from env and *_FILE secrets', () => {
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
      expect(configs[0]!.autoLinkVerifiedEmail).toBe(true)
      expect(configs[0]!.adminGroups).toEqual(['homelab-admins', 'owners'])

      const pub = listPublicAuthProviders({
        AUTH_OIDC_ENABLED: 'true',
        AUTH_OIDC_PROVIDER: 'authentik',
        AUTH_OIDC_ISSUER: 'https://auth.mannsion.me/application/o/nomkin/',
        AUTH_OIDC_CLIENT_ID_FILE: idPath,
        AUTH_OIDC_CLIENT_SECRET_FILE: secretPath,
      })
      expect(pub).toEqual([
        { id: 'authentik', name: 'Authentik', kind: 'oidc', preset: 'authentik', icon: 'shield' },
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('loads multiple providers from AUTH_PROVIDERS_JSON and ignores disabled single config', () => {
    const configs = loadAuthProviderConfigs({
      AUTH_OIDC_ENABLED: 'false',
      AUTH_PROVIDERS_JSON: JSON.stringify([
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
      ]),
    })
    expect(configs.map((c) => c.id)).toEqual(['authentik', 'pocket'])
    expect(configs[1]!.name).toBe('Passkey SSO')
    expect(configs[1]!.icon).toBe('key')
  })

  test('verifies RS256 and ES256 ID tokens and rejects tampered/wrong-claim/disallowed tokens', async () => {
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

    // Rejects wrong nonce, aud, iss, expired exp, tampered signature, alg=none, alg=HS256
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

    // Key rotation triggers a single JWKS refresh for unknown kid
    const rotated = await generateRsaPair('rsa-2')
    currentKeys = [rotated.publicJwk]
    const rotatedToken = await signJwtRs256(
      rotated.privateKey,
      { alg: 'RS256', kid: 'rsa-2' },
      basePayload,
    )
    const beforeFetches = jwksFetches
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
    expect(jwksFetches).toBeGreaterThan(beforeFetches)
  })

  test('OIDC driver handles PKCE auth URL, token exchange, userinfo merge, and sub mismatch', async () => {
    const rsa = await generateRsaPair('oidc-1')
    const issuer = 'https://auth.mannsion.me/application/o/nomkin'
    const nowSec = Math.floor(Date.now() / 1000)
    const pkce = generatePkcePair()
    expect(pkce.codeVerifier.length).toBeGreaterThan(30)
    expect(pkce.codeChallenge).not.toBe(pkce.codeVerifier)

    let userinfoSub = 'sub-999'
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
        return new Response(
          JSON.stringify({
            sub: userinfoSub,
            email: 'Ryan@Recktek.com',
            email_verified: true,
            name: 'Ryan Mann',
          }),
          { status: 200 },
        )
      }
      return new Response('not found', { status: 404 })
    }) as unknown as typeof fetch

    const cfg: OidcProviderConfig = {
      id: 'authentik',
      name: 'Authentik',
      kind: 'oidc',
      preset: 'authentik',
      icon: 'shield',
      issuerUrl: issuer,
      clientId: 'nomkin-cid',
      clientSecret: 'nomkin-sec',
      scopes: ['openid', 'email', 'profile'],
      autoLinkVerifiedEmail: true,
      autoRegister: true,
      adminGroups: ['homelab-admins'],
    }

    const driver = createOidcDriver(cfg, { fetchImpl: mockFetch })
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
    expect(authUrl.searchParams.get('nonce')).toBe('n-123')

    const identity = await driver.exchangeCodeAndVerify({
      code: 'code-1',
      codeVerifier: pkce.codeVerifier,
      expectedNonce: 'n-123',
      redirectUri: 'https://nomkin.mannsion.me/api/auth/oauth/authentik/callback',
    })
    expect(identity.subject).toBe('sub-999')
    expect(identity.email).toBe('ryan@recktek.com')
    expect(identity.emailVerified).toBe(true)
    expect(identity.name).toBe('Ryan Mann')
    expect(identity.groups).toEqual(['homelab-admins'])

    // Rejects mismatched userinfo.sub
    userinfoSub = 'different-sub'
    await expect(
      driver.exchangeCodeAndVerify({
        code: 'code-1',
        codeVerifier: pkce.codeVerifier,
        expectedNonce: 'n-123',
        redirectUri: 'https://nomkin.mannsion.me/api/auth/oauth/authentik/callback',
      }),
    ).rejects.toThrow('subject mismatch')
  })

  test('resolves allowlisted multi-host origins and blocks open redirects / poisoned host headers', () => {
    const env = {
      APP_URL: 'https://nomkin.mannsion.me',
      APP_URLS: 'https://nomkin.mannsion.me, https://meal.home.lab',
    }
    expect(getAllowedAppOrigins(env)).toEqual(['https://nomkin.mannsion.me', 'https://meal.home.lab'])

    const lanReq = new Request('http://mealplan-web:3000/api/auth/oauth/authentik/start', {
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'meal.home.lab' },
    })
    expect(resolveAllowedAppOrigin(lanReq, env)).toBe('https://meal.home.lab')

    const poisonedReq = new Request('http://mealplan-web:3000/api/auth/oauth/authentik/start', {
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.attacker.com' },
    })
    expect(resolveAllowedAppOrigin(poisonedReq, env)).toBe('https://nomkin.mannsion.me')

    expect(sanitizePostAuthRedirect('/meals')).toBe('/meals')
    expect(sanitizePostAuthRedirect('/chat?tab=crew')).toBe('/chat?tab=crew')
    expect(sanitizePostAuthRedirect('//evil.com')).toBe('/')
    expect(sanitizePostAuthRedirect('https://evil.com')).toBe('/')
    expect(sanitizePostAuthRedirect('/\\evil.com')).toBe('/')
    expect(sanitizePostAuthRedirect('/ok\r\nSet-Cookie: bad')).toBe('/')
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
        inviteToken: null,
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
})
