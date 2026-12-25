import { createHash, randomBytes } from 'node:crypto'
import { verifyOidcIdToken } from './jwt'
import type {
  AuthProviderDriver,
  OidcProviderConfig,
  PublicAuthProvider,
  VerifiedExternalIdentity,
} from './types'

interface OidcDiscoveryDocument {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  jwks_uri: string
  userinfo_endpoint?: string
}

interface DiscoveryCacheEntry {
  doc: OidcDiscoveryDocument
  expiresAtMs: number
}

interface TokenEndpointResponse {
  id_token?: string
  access_token?: string
  error?: string
  error_description?: string
}

const DISCOVERY_TTL_MS = 15 * 60_000
const discoveryCache = new Map<string, DiscoveryCacheEntry>()

export function clearDiscoveryCache(): void {
  discoveryCache.clear()
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
  return { codeVerifier, codeChallenge }
}

function normalizeIssuer(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

function assertSafeEndpointUrl(rawUrl: string, label: string): string {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`Invalid OIDC ${label} URL`)
  }
  if (parsed.protocol === 'https:') return parsed.toString()
  const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
  if (parsed.protocol === 'http:' && isLoopback && process.env.NODE_ENV !== 'production') {
    return parsed.toString()
  }
  throw new Error(`OIDC ${label} URL must use https://`)
}

function extractStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function parseEmailVerified(value: unknown): boolean {
  return value === true
}

function pickSafeAvatarUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null
  } catch {
    return null
  }
}

export function createOidcDriver(
  config: OidcProviderConfig,
  deps?: { fetchImpl?: typeof fetch },
): AuthProviderDriver {
  const fetchImpl = deps?.fetchImpl ?? fetch
  const normalizedIssuer = normalizeIssuer(config.issuerUrl)

  async function discover(): Promise<OidcDiscoveryDocument> {
    const cached = discoveryCache.get(normalizedIssuer)
    if (cached && cached.expiresAtMs > Date.now()) {
      return cached.doc
    }
    const discoveryUrl = `${normalizedIssuer}/.well-known/openid-configuration`
    assertSafeEndpointUrl(discoveryUrl, 'discovery')

    const res = await fetchImpl(discoveryUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      throw new Error(`OIDC discovery failed for ${config.id} (${res.status})`)
    }
    const raw = (await res.json()) as Partial<OidcDiscoveryDocument>
    if (!raw.authorization_endpoint || !raw.token_endpoint || !raw.jwks_uri || !raw.issuer) {
      throw new Error(`OIDC discovery document for ${config.id} is missing required endpoints`)
    }
    if (normalizeIssuer(raw.issuer) !== normalizedIssuer) {
      throw new Error(`OIDC discovery issuer mismatch for ${config.id}`)
    }
    const doc: OidcDiscoveryDocument = {
      issuer: normalizeIssuer(raw.issuer),
      authorization_endpoint: assertSafeEndpointUrl(raw.authorization_endpoint, 'authorization'),
      token_endpoint: assertSafeEndpointUrl(raw.token_endpoint, 'token'),
      jwks_uri: assertSafeEndpointUrl(raw.jwks_uri, 'jwks'),
      userinfo_endpoint: raw.userinfo_endpoint
        ? assertSafeEndpointUrl(raw.userinfo_endpoint, 'userinfo')
        : undefined,
    }
    discoveryCache.set(normalizedIssuer, {
      doc,
      expiresAtMs: Date.now() + DISCOVERY_TTL_MS,
    })
    return doc
  }

  return {
    config,

    publicInfo(): PublicAuthProvider {
      return {
        id: config.id,
        name: config.name,
        kind: config.kind,
        preset: config.preset,
        icon: config.icon,
      }
    },

    async buildAuthorizationUrl(params) {
      const doc = await discover()
      const url = new URL(doc.authorization_endpoint)
      url.searchParams.set('response_type', 'code')
      url.searchParams.set('client_id', config.clientId)
      url.searchParams.set('redirect_uri', params.redirectUri)
      url.searchParams.set('scope', config.scopes.join(' '))
      url.searchParams.set('state', params.state)
      url.searchParams.set('nonce', params.nonce)
      url.searchParams.set('code_challenge', params.codeChallenge)
      url.searchParams.set('code_challenge_method', 'S256')
      return url.toString()
    },

    async exchangeCodeAndVerify(params): Promise<VerifiedExternalIdentity> {
      const doc = await discover()

      const form = new URLSearchParams({
        grant_type: 'authorization_code',
        code: params.code,
        redirect_uri: params.redirectUri,
        client_id: config.clientId,
        code_verifier: params.codeVerifier,
      })
      if (config.clientSecret) {
        form.set('client_secret', config.clientSecret)
      }

      const tokenRes = await fetchImpl(doc.token_endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      })

      const tokenJson = (await tokenRes.json().catch(() => ({}))) as TokenEndpointResponse
      if (!tokenRes.ok || !tokenJson.id_token) {
        const detail = tokenJson.error_description || tokenJson.error || `HTTP ${tokenRes.status}`
        throw new Error(`OIDC token exchange failed: ${detail}`)
      }

      const idClaims = await verifyOidcIdToken({
        idToken: tokenJson.id_token,
        jwksUri: doc.jwks_uri,
        expectedIssuer: doc.issuer,
        expectedAudience: config.clientId,
        expectedNonce: params.expectedNonce,
        fetchImpl,
      })

      let mergedClaims: Record<string, unknown> = { ...idClaims }
      const idSub = String(idClaims.sub)

      const missingEmail = typeof mergedClaims.email !== 'string' || !mergedClaims.email.trim()
      const missingName = typeof mergedClaims.name !== 'string' || !mergedClaims.name.trim()
      if ((missingEmail || missingName) && doc.userinfo_endpoint && tokenJson.access_token) {
        try {
          const uiRes = await fetchImpl(doc.userinfo_endpoint, {
            headers: {
              Authorization: `Bearer ${tokenJson.access_token}`,
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(8_000),
          })
          if (uiRes.ok) {
            const uiClaims = (await uiRes.json()) as Record<string, unknown>
            if (typeof uiClaims.sub !== 'string' || uiClaims.sub !== idSub) {
              throw new Error('OIDC userinfo subject mismatch')
            }
            mergedClaims = { ...uiClaims, ...idClaims }
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes('subject mismatch')) {
            throw err
          }
          // Continue with the ID token claims when the userinfo request fails or returns bad JSON.
        }
      }

      const email =
        typeof mergedClaims.email === 'string' && mergedClaims.email.trim()
          ? mergedClaims.email.trim().toLowerCase()
          : null
      const preferredName =
        typeof mergedClaims.name === 'string' && mergedClaims.name.trim()
          ? mergedClaims.name.trim()
          : typeof mergedClaims.preferred_username === 'string' &&
              mergedClaims.preferred_username.trim()
            ? mergedClaims.preferred_username.trim()
            : null

      return {
        providerId: config.id,
        issuer: doc.issuer,
        subject: idSub,
        email,
        emailVerified: parseEmailVerified(mergedClaims.email_verified),
        name: preferredName,
        avatarUrl: pickSafeAvatarUrl(mergedClaims.picture),
        groups: extractStringArray(mergedClaims.groups),
        rawClaims: mergedClaims,
      }
    },
  }
}
