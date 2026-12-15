import type { WebSearchHit } from './kagi'

export async function searxngSearch(
  query: string,
  baseUrl = process.env.SEARXNG_URL ?? 'http://localhost:8085',
  limit = 10,
): Promise<{ ok: boolean; hits: WebSearchHit[]; error?: string }> {
  const cleanBase = baseUrl.replace(/\/+$/, '')
  const url = new URL(`${cleanBase}/search`)
  url.searchParams.set('q', query)
  url.searchParams.set('format', 'json')

  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    })
    if (!res.ok) return { ok: false, hits: [], error: `SearXNG HTTP ${res.status}` }
    const json = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string; publishedDate?: string; img_src?: string }>
    }
    const hits: WebSearchHit[] = (json.results ?? [])
      .filter((r) => r.url && r.title)
      .slice(0, limit)
      .map((r) => ({
        title: r.title!,
        url: r.url!,
        snippet: r.content ?? '',
        published: r.publishedDate,
        thumbnailUrl: r.img_src,
        source: 'searxng',
      }))
    return { ok: true, hits }
  } catch (error) {
    return { ok: false, hits: [], error: error instanceof Error ? error.message : String(error) }
  }
}
