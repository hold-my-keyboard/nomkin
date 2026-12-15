import dns from 'node:dns/promises'
import net from 'node:net'

const PRIVATE_HOSTNAME_SUFFIXES = [
  '.local',
  '.internal',
  '.localhost',
  '.home.lab',
  '.lan',
  '.localdomain',
  '.arpa',
  '.corp',
  '.intranet',
]

export function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b] = parts as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true // Link-local / cloud metadata (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true // RFC1918 (Docker bridges 172.17-31.x.x)
  if (a === 192 && b === 168) return true // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT / Tailscale
  if (a === 198 && (b === 18 || b === 19)) return true // Benchmarking
  if (a >= 224) return true // Multicast / reserved / broadcast
  return false
}

function decodeHexMappedIpv4(tail: string): string | null {
  const m = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i)
  if (!m) return null
  const hi = parseInt(m[1]!, 16)
  const lo = parseInt(m[2]!, 16)
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
}

export function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase().split('%')[0] ?? ''
  if (!lower) return true
  if (lower === '::1' || lower === '::' || lower === '0:0:0:0:0:0:0:1' || lower === '0:0:0:0:0:0:0:0') {
    return true
  }
  // ULA fc00::/7
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true
  // Link-local fe80::/10
  if (
    lower.startsWith('fe8') ||
    lower.startsWith('fe9') ||
    lower.startsWith('fea') ||
    lower.startsWith('feb')
  ) {
    return true
  }
  // Multicast ff00::/8
  if (lower.startsWith('ff')) return true
  // IPv4-mapped IPv6 (dotted or hex form)
  const v4MappedIdx = lower.lastIndexOf(':ffff:')
  if (v4MappedIdx !== -1) {
    const tail = lower.slice(v4MappedIdx + 6)
    if (net.isIP(tail) === 4) return isPrivateIpv4(tail)
    const hexV4 = decodeHexMappedIpv4(tail)
    if (hexV4) return isPrivateIpv4(hexV4)
    return true
  }
  return false
}

export function isPrivateIp(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, '')
  const kind = net.isIP(clean)
  if (kind === 4) return isPrivateIpv4(clean)
  if (kind === 6) return isPrivateIpv6(clean)
  return true
}

/**
 * Synchronous URL syntax & static hostname/IP policy check.
 * Rejects non-HTTP(S) protocols, single-label internal/Docker hostnames (no `.`),
 * private suffixes, and loopback/RFC1918/link-local/CGNAT/ULA IP literals.
 */
export function validatePublicHttpUrl(
  rawUrl: string,
): { ok: true; url: URL } | { ok: false; reason: string } {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { ok: false, reason: 'Invalid URL syntax' }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `Blocked protocol: ${parsed.protocol}` }
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Blocked URL with embedded credentials' }
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const host = rawHost.replace(/\.+$/, '')
  if (!host || host === 'localhost' || PRIVATE_HOSTNAME_SUFFIXES.some((s) => host.endsWith(s))) {
    return { ok: false, reason: `Blocked private hostname: ${host || rawHost}` }
  }

  const ipType = net.isIP(host)
  if (ipType === 4) {
    if (isPrivateIpv4(host)) return { ok: false, reason: `Blocked private IPv4: ${host}` }
    return { ok: true, url: parsed }
  }
  if (ipType === 6) {
    if (isPrivateIpv6(host)) return { ok: false, reason: `Blocked private IPv6: ${host}` }
    return { ok: true, url: parsed }
  }

  // Reject single-label hostnames (e.g. Docker Compose services: agents, meilisearch, browser, postgres, searxng)
  if (!host.includes('.')) {
    return { ok: false, reason: `Blocked single-label internal hostname: ${host}` }
  }

  // Reject numeric-only obfuscated IPv4 forms (e.g. http://2130706433 or octal/hex hostnames)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
    return { ok: false, reason: `Blocked numeric hostname: ${host}` }
  }

  return { ok: true, url: parsed }
}

export type DnsLookupAllFn = (
  hostname: string,
  options: { all: true; verbatim?: boolean },
) => Promise<Array<{ address: string; family: number }>>

/**
 * Full async SSRF validation: runs static URL policy PLUS DNS resolution (`dns.lookup(..., { all: true })`)
 * and verifies EVERY returned A / AAAA record is a public IP address.
 */
export async function validatePublicHttpUrlWithDns(
  rawUrl: string,
  options?: { lookupFn?: DnsLookupAllFn },
): Promise<{ ok: true; url: URL; addresses: string[] } | { ok: false; reason: string }> {
  const staticCheck = validatePublicHttpUrl(rawUrl)
  if (!staticCheck.ok) return staticCheck

  const host = staticCheck.url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (net.isIP(host) !== 0) {
    return { ok: true, url: staticCheck.url, addresses: [host] }
  }

  const lookup = options?.lookupFn ?? (dns.lookup as unknown as DnsLookupAllFn)
  try {
    const records = await lookup(host, { all: true, verbatim: true })
    if (!Array.isArray(records) || records.length === 0) {
      return { ok: false, reason: `DNS resolution returned no addresses for ${host}` }
    }
    const addresses: string[] = []
    for (const rec of records) {
      if (!rec?.address || isPrivateIp(rec.address)) {
        return {
          ok: false,
          reason: `Blocked DNS resolution to private/reserved IP (${rec?.address ?? 'unknown'}) for ${host}`,
        }
      }
      addresses.push(rec.address)
    }
    return { ok: true, url: staticCheck.url, addresses }
  } catch (err) {
    return {
      ok: false,
      reason: `DNS lookup failed for ${host}: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

export interface SafePublicFetchOptions {
  method?: 'GET' | 'HEAD'
  headers?: Record<string, string>
  timeoutMs?: number
  maxRedirects?: number
  maxBytes?: number
  responseMode?: 'text' | 'bytes'
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  lookupFn?: DnsLookupAllFn
  /** For isolated unit tests using mocked fetchImpl without live DNS. Never set true in production. */
  skipDnsCheck?: boolean
}

export type SafePublicFetchResult =
  | {
      ok: true
      status: number
      finalUrl: string
      contentType: string
      headers: Headers
      bytes: Uint8Array
      text: string
      truncated: boolean
    }
  | {
      ok: false
      status: number
      reason: string
      blocked?: boolean
      finalUrl?: string
    }

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

async function readStreamWithByteCap(
  res: Response,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!res.body) {
    return { bytes: new Uint8Array(0), truncated: false }
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue

      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining))
          total += remaining
        }
        truncated = true
        await reader.cancel().catch(() => {})
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }

  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return { bytes: out, truncated }
}

/**
 * SSRF-hardened HTTP fetcher:
 * - Static + DNS validation on initial URL AND every redirect hop (`redirect: 'manual'`).
 * - Hard cap on redirect hops (default 4) and streamed body bytes (default 2 MB).
 * - Cleanly combines caller `AbortSignal` with per-request timeout.
 */
export async function safePublicFetch(
  rawUrl: string,
  options: SafePublicFetchOptions = {},
): Promise<SafePublicFetchResult> {
  const maxRedirects = Math.max(0, Math.min(8, options.maxRedirects ?? 4))
  const maxBytes = Math.max(1024, options.maxBytes ?? 2 * 1024 * 1024)
  const timeoutMs = Math.max(500, options.timeoutMs ?? 10_000)
  const fetchImpl = options.fetchImpl ?? fetch
  const method = options.method ?? 'GET'
  const responseMode = options.responseMode ?? 'text'

  let currentUrl = rawUrl

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = options.skipDnsCheck
      ? validatePublicHttpUrl(currentUrl)
      : await validatePublicHttpUrlWithDns(currentUrl, { lookupFn: options.lookupFn })

    if (!check.ok) {
      return { ok: false, status: 400, reason: check.reason, blocked: true, finalUrl: currentUrl }
    }

    const validatedUrl = check.url.toString()
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal

    let res: Response
    try {
      res = await fetchImpl(validatedUrl, {
        method,
        headers: {
          'User-Agent': 'Nomkin/1.0 (+https://github.com/mannsion/nomkin; recipe-fetch)',
          Accept:
            responseMode === 'bytes'
              ? 'image/*,*/*;q=0.8'
              : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          ...(options.headers ?? {}),
        },
        redirect: 'manual',
        signal,
      })
    } catch (err) {
      return {
        ok: false,
        status: 502,
        reason: err instanceof Error ? err.message : 'Network fetch failed',
        finalUrl: validatedUrl,
      }
    }

    if (REDIRECT_STATUSES.has(res.status)) {
      const location = res.headers.get('location')
      if (!location) {
        return {
          ok: false,
          status: res.status,
          reason: `Redirect (${res.status}) missing Location header`,
          finalUrl: validatedUrl,
        }
      }
      if (hop >= maxRedirects) {
        return {
          ok: false,
          status: 400,
          reason: `Exceeded maximum redirect hops (${maxRedirects})`,
          blocked: true,
          finalUrl: validatedUrl,
        }
      }
      try {
        currentUrl = new URL(location, validatedUrl).toString()
      } catch {
        return {
          ok: false,
          status: 400,
          reason: `Invalid redirect target: ${location}`,
          blocked: true,
          finalUrl: validatedUrl,
        }
      }
      continue
    }

    const contentType = res.headers.get('content-type') ?? ''
    if (!res.ok) {
      // Read a small error excerpt safely (never unbounded)
      const { bytes } = await readStreamWithByteCap(res, Math.min(maxBytes, 65_536)).catch(() => ({
        bytes: new Uint8Array(0),
      }))
      return {
        ok: false,
        status: res.status,
        reason: `Upstream HTTP ${res.status}`,
        blocked: res.status === 401 || res.status === 403 || res.status === 429 || res.status === 451,
        finalUrl: validatedUrl,
        ...(bytes.byteLength > 0 ? {} : {}),
      }
    }

    if (method === 'HEAD') {
      return {
        ok: true,
        status: res.status,
        finalUrl: validatedUrl,
        contentType,
        headers: res.headers,
        bytes: new Uint8Array(0),
        text: '',
        truncated: false,
      }
    }

    const { bytes, truncated } = await readStreamWithByteCap(res, maxBytes)
    const text = responseMode === 'text' ? new TextDecoder('utf-8').decode(bytes) : ''

    return {
      ok: true,
      status: res.status,
      finalUrl: validatedUrl,
      contentType,
      headers: res.headers,
      bytes,
      text,
      truncated,
    }
  }

  return {
    ok: false,
    status: 400,
    reason: `Exceeded maximum redirect hops (${maxRedirects})`,
    blocked: true,
    finalUrl: currentUrl,
  }
}
