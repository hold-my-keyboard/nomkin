import { kagiEnrich, kagiFastGpt, kagiSearch, type WebSearchHit } from './kagi'
import { searxngSearch } from './searxng'

export * from './url-policy'
export * from './kagi'
export * from './searxng'
export * from './browser-client'
export * from './structured'
export * from './recipe-extractor'

/**
 * Unified search dispatcher: prefers Kagi API when configured, automatically falling back
 * to self-hosted SearXNG.
 */
export async function searchWeb(params: {
  query: string
  limit?: number
  kagiApiKey?: string | null
  searxngUrl?: string | null
  includeEnrich?: boolean
}): Promise<{ ok: boolean; provider: 'kagi' | 'searxng' | 'none'; hits: WebSearchHit[]; error?: string }> {
  const kagiKey = params.kagiApiKey ?? process.env.KAGI_API_KEY
  if (kagiKey) {
    const primary = await kagiSearch(params.query, { apiKey: kagiKey }, params.limit ?? 10)
    if (primary.ok && primary.hits.length > 0) {
      if (params.includeEnrich) {
        const enriched = await kagiEnrich(params.query, { apiKey: kagiKey })
        if (enriched.ok) {
          return { ok: true, provider: 'kagi', hits: [...primary.hits, ...enriched.hits] }
        }
      }
      return { ok: true, provider: 'kagi', hits: primary.hits }
    }
  }

  const fallback = await searxngSearch(params.query, params.searxngUrl ?? undefined, params.limit ?? 10)
  if (fallback.ok) {
    return { ok: true, provider: 'searxng', hits: fallback.hits }
  }
  return { ok: false, provider: 'none', hits: [], error: fallback.error ?? 'No search backend reachable' }
}

export { kagiFastGpt }
