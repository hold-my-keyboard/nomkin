export interface WebSearchHit {
  title: string
  url: string
  snippet: string
  published?: string
  thumbnailUrl?: string
  source: 'kagi' | 'kagi-enrich' | 'searxng'
}

export interface KagiConfig {
  apiKey: string
  baseUrl?: string
  workflow?: 'search' | 'images' | 'videos' | 'news' | 'podcasts'
  fetchImpl?: typeof fetch
}

export const DEFAULT_KAGI_V1_BASE = 'https://kagi.com/api/v1'
const DEFAULT_KAGI_V0_BASE = 'https://kagi.com/api/v0'

function normalizeKagiToken(raw: string): string {
  return raw.trim().replace(/^(?:Bearer|Bot)\s+/i, '').trim()
}

function resolveKagiV1Base(baseUrl?: string): string {
  const raw = (baseUrl ?? DEFAULT_KAGI_V1_BASE).trim().replace(/\/+$/, '')
  if (!raw) return DEFAULT_KAGI_V1_BASE
  if (/^https?:\/\/kagi\.com\/api\/v0$/i.test(raw)) {
    return DEFAULT_KAGI_V1_BASE
  }
  return raw
}

function resolveKagiV0Base(baseUrl?: string): string {
  const raw = (baseUrl ?? DEFAULT_KAGI_V0_BASE).trim().replace(/\/+$/, '')
  if (!raw) return DEFAULT_KAGI_V0_BASE
  if (/^https?:\/\/kagi\.com\/api\/v1$/i.test(raw)) {
    return DEFAULT_KAGI_V0_BASE
  }
  return raw
}

async function readKagiErrorDetail(res: Response): Promise<string> {
  const raw = await res.text().catch(() => '')
  if (!raw.trim()) return `HTTP ${res.status}`
  try {
    const parsed = JSON.parse(raw) as {
      error?: string | Array<{ code?: number | string; msg?: string; message?: string }> | { message?: string; msg?: string }
      errors?: Array<{ code?: number | string; msg?: string; message?: string }>
      message?: string
      detail?: string
    }
    const errList = Array.isArray(parsed.errors)
      ? parsed.errors
      : Array.isArray(parsed.error)
        ? parsed.error
        : null
    if (errList) {
      const msgs = errList
        .map((e) => {
          const text = e?.message ?? e?.msg ?? ''
          if (!text && e?.code === undefined) return ''
          return e?.code !== undefined ? `[${e.code}] ${text}`.trim() : text
        })
        .filter(Boolean)
      if (msgs.length > 0) return `HTTP ${res.status}: ${msgs.join('; ')}`
    } else if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return `HTTP ${res.status}: ${parsed.error.trim()}`
    } else if (parsed.error && typeof parsed.error === 'object' && !Array.isArray(parsed.error)) {
      const m = parsed.error.message ?? parsed.error.msg
      if (m) return `HTTP ${res.status}: ${m}`
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return `HTTP ${res.status}: ${parsed.message.trim()}`
    }
    if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
      return `HTTP ${res.status}: ${parsed.detail.trim()}`
    }
  } catch {
    // plain text fallback
  }
  const snippet = raw.replace(/\s+/g, ' ').trim().slice(0, 180)
  return snippet ? `HTTP ${res.status}: ${snippet}` : `HTTP ${res.status}`
}

interface KagiV1SearchItem {
  url?: string
  title?: string
  snippet?: string
  time?: string
  published?: string
  image?: { url?: string }
  thumbnail?: { url?: string }
}

function parseKagiV1Hits(
  json: {
    data?:
      | Record<string, KagiV1SearchItem[] | undefined>
      | Array<{ t?: number; title?: string; url?: string; snippet?: string; published?: string; thumbnail?: { url?: string } }>
  },
  workflow: NonNullable<KagiConfig['workflow']>,
): WebSearchHit[] {
  const data = json.data
  if (!data) return []

  // Legacy array format fallback
  if (Array.isArray(data)) {
    return data
      .filter((item) => (item.t === undefined || item.t === 0) && item.url && item.title)
      .map((item) => ({
        title: item.title!,
        url: item.url!,
        snippet: item.snippet ?? '',
        published: item.published,
        thumbnailUrl: item.thumbnail?.url,
        source: 'kagi',
      }))
  }

  // Current Kagi API v1 object format (`data.search`, `data.image`, `data.news`, `data.interesting_finds`, ...)
  const bucketOrder: string[] =
    workflow === 'images'
      ? ['image']
      : workflow === 'news'
        ? ['news', 'interesting_news', 'search']
        : workflow === 'videos'
          ? ['video', 'search']
          : workflow === 'podcasts'
            ? ['podcast', 'search']
            : ['search', 'news', 'interesting_finds', 'interesting_news']

  const hits: WebSearchHit[] = []
  const seen = new Set<string>()
  for (const key of bucketOrder) {
    const bucket = data[key]
    if (!Array.isArray(bucket)) continue
    for (const item of bucket) {
      if (!item?.url || !item?.title || seen.has(item.url)) continue
      seen.add(item.url)
      hits.push({
        title: item.title,
        url: item.url,
        snippet: item.snippet ?? '',
        published: item.time ?? item.published,
        thumbnailUrl: item.image?.url ?? item.thumbnail?.url,
        source: 'kagi',
      })
    }
  }
  return hits
}

async function kagiSearchV0Legacy(
  query: string,
  token: string,
  baseUrl: string,
  limit: number,
  doFetch: typeof fetch,
): Promise<{ ok: boolean; hits: WebSearchHit[]; status?: number; error?: string }> {
  const url = new URL(`${baseUrl}/search`)
  url.searchParams.set('q', query)
  url.searchParams.set('limit', String(Math.max(1, Math.min(25, limit))))

  const res = await doFetch(url, {
    headers: { Authorization: `Bot ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  })
  if (!res.ok) {
    return {
      ok: false,
      hits: [],
      status: res.status,
      error: `Kagi Search ${await readKagiErrorDetail(res)}`,
    }
  }
  const json = (await res.json()) as {
    data?: Array<{ t?: number; title?: string; url?: string; snippet?: string; published?: string; thumbnail?: { url?: string } }>
  }
  const hits: WebSearchHit[] = (json.data ?? [])
    .filter((item) => item.t === 0 && item.url && item.title)
    .map((item) => ({
      title: item.title!,
      url: item.url!,
      snippet: item.snippet ?? '',
      published: item.published,
      thumbnailUrl: item.thumbnail?.url,
      source: 'kagi',
    }))
  return { ok: true, hits }
}

/**
 * Searches Kagi using the current v1 Search API (`POST /api/v1/search` with `Authorization: Bearer`),
 * automatically falling back to legacy v0 (`GET /api/v0/search` with `Authorization: Bot`) if the
 * configured token is a legacy v0 key.
 */
export async function kagiSearch(
  query: string,
  config: KagiConfig,
  limit = 10,
): Promise<{ ok: boolean; hits: WebSearchHit[]; error?: string }> {
  const token = normalizeKagiToken(config.apiKey ?? '')
  if (!token) {
    return { ok: false, hits: [], error: 'Kagi API key is empty' }
  }

  const doFetch = config.fetchImpl ?? fetch
  const workflow = config.workflow ?? 'search'
  const v1Base = resolveKagiV1Base(config.baseUrl)
  const clampedLimit = Math.max(1, Math.min(50, Math.round(limit)))

  try {
    const res = await doFetch(`${v1Base}/search`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        query,
        workflow,
        limit: clampedLimit,
      }),
      signal: AbortSignal.timeout(12000),
    })

    if (res.ok) {
      const json = (await res.json()) as Parameters<typeof parseKagiV1Hits>[0]
      return { ok: true, hits: parseKagiV1Hits(json, workflow) }
    }

    const v1Error = `Kagi Search ${await readKagiErrorDetail(res)}`

    // If Kagi v1 rejects auth (401/403) and caller did not explicitly target a non-kagi custom URL,
    // attempt legacy v0 (`Authorization: Bot`) for older Kagi Search API v0 keys.
    if ((res.status === 401 || res.status === 403) && workflow === 'search') {
      const v0Base = resolveKagiV0Base(config.baseUrl)
      if (v0Base !== v1Base) {
        const legacy = await kagiSearchV0Legacy(query, token, v0Base, clampedLimit, doFetch)
        if (legacy.ok) return { ok: true, hits: legacy.hits }
      }
    }

    return { ok: false, hits: [], error: v1Error }
  } catch (error) {
    return { ok: false, hits: [], error: error instanceof Error ? error.message : String(error) }
  }
}

export async function kagiEnrich(
  query: string,
  config: KagiConfig,
  index: 'web' | 'news' = 'web',
): Promise<{ ok: boolean; hits: WebSearchHit[]; error?: string }> {
  const token = normalizeKagiToken(config.apiKey ?? '')
  if (!token) return { ok: false, hits: [], error: 'Kagi API key is empty' }
  const base = resolveKagiV0Base(config.baseUrl)
  const url = new URL(`${base}/enrich/${index}`)
  url.searchParams.set('q', query)
  const doFetch = config.fetchImpl ?? fetch

  try {
    const res = await doFetch(url, {
      headers: { Authorization: `Bot ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    })
    if (!res.ok) return { ok: false, hits: [], error: `Kagi Enrich ${await readKagiErrorDetail(res)}` }
    const json = (await res.json()) as {
      data?: Array<{ title?: string; url?: string; snippet?: string; published?: string }>
    }
    const hits: WebSearchHit[] = (json.data ?? [])
      .filter((item) => item.url && item.title)
      .map((item) => ({
        title: item.title!,
        url: item.url!,
        snippet: item.snippet ?? '',
        published: item.published,
        source: 'kagi-enrich',
      }))
    return { ok: true, hits }
  } catch (error) {
    return { ok: false, hits: [], error: error instanceof Error ? error.message : String(error) }
  }
}

export async function kagiFastGpt(
  query: string,
  config: KagiConfig,
): Promise<{ ok: boolean; output: string; references: Array<{ title: string; url: string; snippet: string }>; error?: string }> {
  const token = normalizeKagiToken(config.apiKey ?? '')
  if (!token) return { ok: false, output: '', references: [], error: 'Kagi API key is empty' }
  const base = resolveKagiV0Base(config.baseUrl)
  const doFetch = config.fetchImpl ?? fetch
  try {
    const res = await doFetch(`${base}/fastgpt`, {
      method: 'POST',
      headers: {
        Authorization: `Bot ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query, cache: true }),
      signal: AbortSignal.timeout(20000),
    })
    if (!res.ok) return { ok: false, output: '', references: [], error: `Kagi FastGPT ${await readKagiErrorDetail(res)}` }
    const json = (await res.json()) as {
      data?: { output?: string; references?: Array<{ title?: string; url?: string; snippet?: string }> }
    }
    return {
      ok: true,
      output: json.data?.output ?? '',
      references: (json.data?.references ?? []).map((r) => ({
        title: r.title ?? '',
        url: r.url ?? '',
        snippet: r.snippet ?? '',
      })),
    }
  } catch (error) {
    return { ok: false, output: '', references: [], error: error instanceof Error ? error.message : String(error) }
  }
}
