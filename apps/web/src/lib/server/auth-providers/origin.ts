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

export function resolveAllowedAppOrigin(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): string {
  const allowed = getAllowedAppOrigins(env)
  const candidate = readCandidateRequestOrigin(request)
  if (allowed.length > 0) {
    if (candidate && allowed.includes(candidate)) {
      return candidate
    }
    return allowed[0]!
  }
  return candidate ?? 'http://localhost:5173'
}

export function sanitizePostAuthRedirect(raw: string | null | undefined): string {
  if (!raw) return '/'
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/')) return '/'
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '/'
  if (/[\r\n\0]/.test(trimmed)) return '/'
  return trimmed
}
