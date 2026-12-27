import { timingSafeEqual } from 'node:crypto'

export interface JwkKey extends JsonWebKey {
  kid?: string
  use?: string
  alg?: string
  kty?: string
}

interface JwksDocument {
  keys?: JwkKey[]
}

interface JwksCacheEntry {
  keys: JwkKey[]
  expiresAtMs: number
}

const JWKS_TTL_MS = 10 * 60_000
const CLOCK_SKEW_SEC = 60

const jwksCache = new Map<string, JwksCacheEntry>()

export function clearJwksCache(): void {
  jwksCache.clear()
}

type SupportedAlg =
  | 'RS256'
  | 'RS384'
  | 'RS512'
  | 'PS256'
  | 'PS384'
  | 'PS512'
  | 'ES256'
  | 'ES384'
  | 'ES512'

const ALG_PARAMS: Record<
  SupportedAlg,
  {
    importAlg: RsaHashedImportParams | EcKeyImportParams
    verifyAlg: AlgorithmIdentifier | RsaPssParams | EcdsaParams
    kty: 'RSA' | 'EC'
    crv?: string
  }
> = {
  RS256: {
    importAlg: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    verifyAlg: 'RSASSA-PKCS1-v1_5',
    kty: 'RSA',
  },
  RS384: {
    importAlg: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-384' },
    verifyAlg: 'RSASSA-PKCS1-v1_5',
    kty: 'RSA',
  },
  RS512: {
    importAlg: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-512' },
    verifyAlg: 'RSASSA-PKCS1-v1_5',
    kty: 'RSA',
  },
  PS256: {
    importAlg: { name: 'RSA-PSS', hash: 'SHA-256' },
    verifyAlg: { name: 'RSA-PSS', saltLength: 32 },
    kty: 'RSA',
  },
  PS384: {
    importAlg: { name: 'RSA-PSS', hash: 'SHA-384' },
    verifyAlg: { name: 'RSA-PSS', saltLength: 48 },
    kty: 'RSA',
  },
  PS512: {
    importAlg: { name: 'RSA-PSS', hash: 'SHA-512' },
    verifyAlg: { name: 'RSA-PSS', saltLength: 64 },
    kty: 'RSA',
  },
  ES256: {
    importAlg: { name: 'ECDSA', namedCurve: 'P-256' },
    verifyAlg: { name: 'ECDSA', hash: 'SHA-256' },
    kty: 'EC',
    crv: 'P-256',
  },
  ES384: {
    importAlg: { name: 'ECDSA', namedCurve: 'P-384' },
    verifyAlg: { name: 'ECDSA', hash: 'SHA-384' },
    kty: 'EC',
    crv: 'P-384',
  },
  ES512: {
    importAlg: { name: 'ECDSA', namedCurve: 'P-521' },
    verifyAlg: { name: 'ECDSA', hash: 'SHA-512' },
    kty: 'EC',
    crv: 'P-521',
  },
}

function isSupportedAlg(alg: unknown): alg is SupportedAlg {
  return typeof alg === 'string' && Object.prototype.hasOwnProperty.call(ALG_PARAMS, alg)
}

function decodeBase64Url(segment: string): Uint8Array {
  return new Uint8Array(Buffer.from(segment, 'base64url'))
}

function parseJsonSegment<T>(segment: string, label: string): T {
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8')
    return JSON.parse(raw) as T
  } catch {
    throw new Error(`Invalid JWT ${label} encoding`)
  }
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

function normalizeIssuer(issuer: string): string {
  return issuer.trim().replace(/\/+$/, '')
}

async function fetchJwksKeys(
  jwksUri: string,
  fetchImpl: typeof fetch,
  forceRefresh: boolean,
): Promise<JwkKey[]> {
  const cached = jwksCache.get(jwksUri)
  if (!forceRefresh && cached && cached.expiresAtMs > Date.now()) {
    return cached.keys
  }
  const res = await fetchImpl(jwksUri, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) {
    throw new Error(`Failed to fetch OIDC JWKS (${res.status})`)
  }
  const doc = (await res.json()) as JwksDocument
  if (!Array.isArray(doc.keys)) {
    throw new Error('Invalid OIDC JWKS response: missing keys array')
  }
  jwksCache.set(jwksUri, {
    keys: doc.keys,
    expiresAtMs: Date.now() + JWKS_TTL_MS,
  })
  return doc.keys
}

function selectCandidateKeys(
  keys: JwkKey[],
  alg: SupportedAlg,
  kid?: string,
): JwkKey[] {
  const spec = ALG_PARAMS[alg]
  return keys.filter((key) => {
    if (key.use && key.use !== 'sig') return false
    if (key.kty !== spec.kty) return false
    if (spec.crv && key.crv && key.crv !== spec.crv) return false
    if (key.alg && key.alg !== alg) return false
    if (kid && key.kid !== kid) return false
    return true
  })
}

async function verifySignatureWithKeys(params: {
  signingInput: Uint8Array
  signature: Uint8Array
  alg: SupportedAlg
  candidates: JwkKey[]
}): Promise<boolean> {
  const spec = ALG_PARAMS[params.alg]
  const data = Buffer.from(params.signingInput)
  const sig = Buffer.from(params.signature)
  for (const jwk of params.candidates) {
    try {
      const cryptoKey = await crypto.subtle.importKey(
        'jwk',
        jwk,
        spec.importAlg,
        false,
        ['verify'],
      )
      const ok = await crypto.subtle.verify(spec.verifyAlg, cryptoKey, sig, data)
      if (ok) return true
    } catch {
      // Try next candidate key
    }
  }
  return false
}

export async function verifyOidcIdToken(params: {
  idToken: string
  jwksUri: string
  expectedIssuer: string
  expectedAudience: string
  expectedNonce: string
  fetchImpl?: typeof fetch
  nowSec?: number
}): Promise<Record<string, unknown>> {
  const parts = params.idToken.split('.')
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error('Malformed OIDC ID token')
  }
  const [headerSeg, payloadSeg, sigSeg] = parts

  const header = parseJsonSegment<{ alg?: unknown; kid?: unknown; typ?: unknown }>(
    headerSeg,
    'header',
  )
  if (!isSupportedAlg(header.alg)) {
    throw new Error(`Unsupported or disallowed OIDC signing algorithm: ${String(header.alg)}`)
  }
  const alg = header.alg
  const kid = typeof header.kid === 'string' && header.kid.trim() ? header.kid.trim() : undefined

  const payload = parseJsonSegment<Record<string, unknown>>(payloadSeg, 'payload')
  const signingInput = new TextEncoder().encode(`${headerSeg}.${payloadSeg}`)
  const signature = decodeBase64Url(sigSeg)
  const fetchImpl = params.fetchImpl ?? fetch

  let keys = await fetchJwksKeys(params.jwksUri, fetchImpl, false)
  let candidates = selectCandidateKeys(keys, alg, kid)
  let didRefresh = false

  // Refresh the JWKS once when no cached key matches the kid or the signature fails.
  if (candidates.length === 0) {
    keys = await fetchJwksKeys(params.jwksUri, fetchImpl, true)
    didRefresh = true
    candidates = selectCandidateKeys(keys, alg, kid)
  }

  let verified = await verifySignatureWithKeys({ signingInput, signature, alg, candidates })
  if (!verified && kid && !didRefresh) {
    keys = await fetchJwksKeys(params.jwksUri, fetchImpl, true)
    const refreshed = selectCandidateKeys(keys, alg, kid)
    if (refreshed.length > 0) {
      verified = await verifySignatureWithKeys({
        signingInput,
        signature,
        alg,
        candidates: refreshed,
      })
    }
  }
  if (!verified) {
    throw new Error('OIDC ID token signature verification failed')
  }

  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : ''
  if (!sub) {
    throw new Error('OIDC ID token is missing required sub claim')
  }

  const iss = typeof payload.iss === 'string' ? normalizeIssuer(payload.iss) : ''
  const expectedIss = normalizeIssuer(params.expectedIssuer)
  if (!iss || iss !== expectedIss) {
    throw new Error('OIDC ID token issuer mismatch')
  }

  const aud = payload.aud
  const audList =
    typeof aud === 'string'
      ? [aud]
      : Array.isArray(aud)
        ? aud.filter((entry): entry is string => typeof entry === 'string')
        : []
  if (!audList.includes(params.expectedAudience)) {
    throw new Error('OIDC ID token audience mismatch')
  }
  if (payload.azp !== undefined && payload.azp !== params.expectedAudience) {
    throw new Error('OIDC ID token authorized party (azp) mismatch')
  }

  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000)
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    throw new Error('OIDC ID token is missing exp claim')
  }
  if (payload.exp <= nowSec - CLOCK_SKEW_SEC) {
    throw new Error('OIDC ID token has expired')
  }
  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf)) {
      throw new Error('OIDC ID token has invalid nbf claim')
    }
    if (payload.nbf > nowSec + CLOCK_SKEW_SEC) {
      throw new Error('OIDC ID token is not yet valid')
    }
  }

  const tokenNonce = typeof payload.nonce === 'string' ? payload.nonce : ''
  if (!tokenNonce || !constantTimeEquals(tokenNonce, params.expectedNonce)) {
    throw new Error('OIDC ID token nonce mismatch')
  }

  return payload
}
