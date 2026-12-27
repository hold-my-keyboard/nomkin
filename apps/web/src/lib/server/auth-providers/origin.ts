import { ApiError } from '../http'

function normalizeOrigin(raw: string | undefined | null): string | null {
  const trimmed = raw?.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    return parsed.origin
  } catch {
    return null
  }
}

export function getAllowedAppOrigins(env: Record<string, string | undefined> = process.env): string[] {
  const out = new Set<string>()
  const multi = env.APP_URLS?.trim()
  if (multi) {
    for (const part of multi.split(',')) {
      const origin = normalizeOrigin(part)
      if (origin) out.add(origin)
    }
  }
  const single = normalizeOrigin(env.APP_URL)
  if (single) out.add(single)
  return [...out]
}

function readCandidateRequestOrigin(request: Request): string | null {
  const fwdHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const fwdProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
  if (fwdHost) {
    const proto = fwdProto === 'http' || fwdProto === 'https' ? fwdProto : 'https'
    return normalizeOrigin(`${proto}://${fwdHost}`)
  }
  try {
    return new URL(request.url).origin
  } catch {
    return null
  }
}

function readOriginHost(origin: string): string | null {
  try {
    return new URL(origin).host
  } catch {
    return null
  }
}

export function resolveOAuthOrigin(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): { origin: string; needsRedirectTo: string | null } {
  const allowed = getAllowedAppOrigins(env)
  if (allowed.length === 0) {
    if (env.NODE_ENV === 'production') {
      throw new ApiError(500, 'APP_URL or APP_URLS must be configured for SSO in production', {
        code: 'SSO_ORIGIN_UNCONFIGURED',
      })
    }
    let requestOrigin = 'http://localhost:5173'
    try {
      requestOrigin = new URL(request.url).origin
    } catch {
      // keep localhost fallback
    }
    return { origin: requestOrigin, needsRedirectTo: null }
  }

  const candidate = readCandidateRequestOrigin(request)
  if (candidate && allowed.includes(candidate)) {
    return { origin: candidate, needsRedirectTo: null }
  }
  const candidateHost = candidate ? readOriginHost(candidate) : null
  if (candidateHost) {
    const sameHostAllowed = allowed.find((origin) => readOriginHost(origin) === candidateHost)
    if (sameHostAllowed) {
      return { origin: sameHostAllowed, needsRedirectTo: null }
    }
  }
  return { origin: allowed[0]!, needsRedirectTo: allowed[0]! }
}

export function resolveAllowedAppOrigin(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): string {
  return resolveOAuthOrigin(request, env).origin
}

const REDIRECT_SENTINEL = 'http://nomkin.invalid'

export function sanitizePostAuthRedirect(raw: string | null | undefined): string {
  if (!raw) return '/'
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/')) return '/'
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '/'
  // Reject ASCII control characters (including tabs, CR, LF, and NUL) that browsers strip during URL parsing.
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return '/'
  try {
    const parsed = new URL(trimmed, REDIRECT_SENTINEL)
    if (parsed.origin !== REDIRECT_SENTINEL) return '/'
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return '/'
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return '/'
  }
}

export function sanitizeLinkReturnPath(raw: string | null | undefined): string {
  const safe = sanitizePostAuthRedirect(raw)
  if (safe.startsWith('/settings/')) {
    return safe
  }
  return '/settings/profile'
}

export function assertSameOriginMutation(
  request: Request,
  opts?: {
    expectedOrigin?: string
    env?: Record<string, string | undefined>
    actionLabel?: string
  },
): void {
  const label = opts?.actionLabel ?? 'SSO'
  const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase()
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') {
    throw new ApiError(403, `Cross-site ${label} requests are not allowed`, {
      code: 'SSO_ORIGIN_MISMATCH',
    })
  }

  const rawOrigin = request.headers.get('origin')
  if (rawOrigin === null) return

  const normalized = normalizeOrigin(rawOrigin)
  if (!normalized) {
    throw new ApiError(403, `Cross-origin ${label} requests are not allowed`, {
      code: 'SSO_ORIGIN_MISMATCH',
    })
  }

  if (opts?.expectedOrigin) {
    if (normalized !== opts.expectedOrigin) {
      throw new ApiError(403, `Cross-origin ${label} requests are not allowed`, {
        code: 'SSO_ORIGIN_MISMATCH',
      })
    }
    return
  }

  const env = opts?.env ?? process.env
  const allowed = getAllowedAppOrigins(env)
  if (allowed.length > 0) {
    const resolved = resolveOAuthOrigin(request, env)
    if (resolved.needsRedirectTo || normalized !== resolved.origin) {
      throw new ApiError(403, `Cross-origin ${label} requests are not allowed`, {
        code: 'SSO_ORIGIN_MISMATCH',
      })
    }
    return
  }

  let requestOrigin: string | null = null
  try {
    requestOrigin = new URL(request.url).origin
  } catch {
    requestOrigin = null
  }
  if (!requestOrigin || normalized !== requestOrigin) {
    throw new ApiError(403, `Cross-origin ${label} requests are not allowed`, {
      code: 'SSO_ORIGIN_MISMATCH',
    })
  }
}
