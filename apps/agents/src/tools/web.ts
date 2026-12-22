import { z } from 'zod'
import {
  extractJsonLdBlocks,
  extractProductFromJsonLd,
  extractRecipeFromJsonLd,
  safePublicFetch,
  searchWeb as crawlerSearchWeb,
  validatePublicHttpUrl,
} from '@meal-plan/crawler'
import type { RegisteredTool } from './types'
import { isUrlAllowedInTurn, recordAllowedUrls, wrapUntrustedWebText } from './web-safety'

export const CHALLENGE_RE =
  /(verify you are human|just a moment\.\.\.|attention required! \| cloudflare|robot or human\?|press & hold|recaptcha|hcaptcha|turnstile)/i

export function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

export function extractHtmlTitle(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  return m?.[1]?.replace(/\s+/g, ' ').trim() ?? ''
}

export function isHttpsImageUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw.trim()) return false
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'https:') return false
    if (/\.(svg|gif)(\?|$)/i.test(u.pathname)) return false
    return validatePublicHttpUrl(u.toString()).ok
  } catch {
    return false
  }
}

export function normalizeImageCandidate(raw: unknown, baseUrl?: string): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().replace(/&amp;/gi, '&')
  if (!trimmed || trimmed.startsWith('data:')) return null
  try {
    const abs = new URL(trimmed.startsWith('//') ? `https:${trimmed}` : trimmed, baseUrl)
    if (abs.protocol === 'http:') abs.protocol = 'https:'
    const url = abs.toString()
    return isHttpsImageUrl(url) ? url : null
  } catch {
    return null
  }
}

export function jsonLdImageValue(image: unknown): unknown {
  if (!image) return null
  if (typeof image === 'string') return image
  if (Array.isArray(image)) return jsonLdImageValue(image[0])
  if (typeof image === 'object') {
    const obj = image as Record<string, unknown>
    return obj.contentUrl ?? obj.url ?? null
  }
  return null
}

export function findJsonLdProductImage(blocks: readonly unknown[]): unknown {
  const stack: unknown[] = [...blocks]
  let guard = 0
  while (stack.length && guard < 400) {
    guard += 1
    const node = stack.shift()
    if (!node || typeof node !== 'object') continue
    if (Array.isArray(node)) {
      stack.push(...node)
      continue
    }
    const rec = node as Record<string, unknown>
    const type = rec['@type']
    const types = Array.isArray(type) ? type.map(String) : [String(type ?? '')]
    if (types.some((t) => /product/i.test(t)) && rec.image) return jsonLdImageValue(rec.image)
    if (rec['@graph']) stack.push(rec['@graph'])
  }
  return null
}

function metaContent(html: string, attr: 'property' | 'name', key: string): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const a = new RegExp(`<meta[^>]+${attr}=["']${escaped}["'][^>]*content=["']([^"']+)["']`, 'i').exec(html)
  if (a?.[1]) return a[1]
  const b = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*${attr}=["']${escaped}["']`, 'i').exec(html)
  return b?.[1] ?? null
}

/** Extracts the best product image from a fetched HTML page (JSON-LD Product.image → og:image → twitter:image). */
export function extractPageImageUrl(html: string, baseUrl?: string): string | null {
  try {
    const fromJsonLd = normalizeImageCandidate(jsonLdImageValue(findJsonLdProductImage(extractJsonLdBlocks(html))), baseUrl)
    if (fromJsonLd) return fromJsonLd
  } catch {
    // ignore malformed JSON-LD
  }
  const candidates = [
    metaContent(html, 'property', 'og:image:secure_url'),
    metaContent(html, 'property', 'og:image'),
    metaContent(html, 'name', 'og:image'),
    metaContent(html, 'name', 'twitter:image'),
    metaContent(html, 'property', 'twitter:image'),
    metaContent(html, 'name', 'twitter:image:src'),
    /<link[^>]+rel=["']image_src["'][^>]*href=["']([^"']+)["']/i.exec(html)?.[1] ?? null,
  ]
  for (const c of candidates) {
    const url = normalizeImageCandidate(c, baseUrl)
    if (url && !/(logo|favicon|sprite|placeholder|default[-_]?image)/i.test(url)) return url
  }
  return null
}

export const searchWebTool: RegisteredTool = {
  name: 'search_web',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Focused web search query' },
      limit: { type: 'number', description: 'Max search hits (default 8)' },
      includeEnrich: { type: 'boolean', description: 'Include Kagi Enrich web index when Kagi is configured' },
    },
    required: ['query'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        query: z.string().min(1),
        limit: z.number().int().min(1).max(20).default(8),
        includeEnrich: z.boolean().default(false),
      })
      .parse(rawArgs)
    const [kagiApiKey, searxngUrl] = await Promise.all([
      ctx.providers.resolveKagiApiKey(),
      ctx.providers.resolveSearxngUrl(),
    ])
    const res = await crawlerSearchWeb({
      query: args.query,
      limit: args.limit,
      kagiApiKey,
      searxngUrl,
      includeEnrich: args.includeEnrich,
    })
    const hits = Array.isArray(res.hits) ? res.hits : []
    const results = Array.isArray(
      (res as { results?: Array<{ url?: string; imageUrl?: string; thumbnail?: string; thumbnailUrl?: string }> }).results,
    )
      ? (res as { results?: Array<{ url?: string; imageUrl?: string; thumbnail?: string; thumbnailUrl?: string }> }).results!
      : []
    recordAllowedUrls(ctx, [
      ...hits.flatMap((h) => [
        h?.url,
        h?.thumbnailUrl,
        (h as { imageUrl?: string; thumbnail?: string })?.imageUrl,
        (h as { thumbnail?: string })?.thumbnail,
      ]),
      ...results.flatMap((r) => [r?.url, r?.imageUrl, r?.thumbnail, r?.thumbnailUrl]),
    ])
    return res
  },
}

export const extractPageTool: RegisteredTool = {
  name: 'extract_page',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Public HTTP(S) URL to fetch and parse for JSON-LD and readable text' },
    },
    required: ['url'],
  },
  async execute(rawArgs, ctx) {
    const args = z.object({ url: z.string().url() }).parse(rawArgs)
    if (!isUrlAllowedInTurn(args.url, ctx)) {
      return {
        ok: false,
        url: args.url,
        blocked: true,
        error:
          'Blocked URL: extract_page can only fetch URLs explicitly present in the user message or returned by a search tool in this turn.',
      }
    }
    try {
      const res = await safePublicFetch(args.url, {
        method: 'GET',
        headers: {
          'User-Agent': 'MealPlanOS/0.1 (+https://home.lab; nutrition-research)',
          Accept: 'text/html,application/xhtml+xml,application/json',
        },
        timeoutMs: 15_000,
        maxRedirects: 4,
        maxBytes: 2 * 1024 * 1024,
        responseMode: 'text',
      })

      if (!res.ok) {
        return {
          ok: false,
          url: res.finalUrl ?? args.url,
          status: res.status,
          blocked: Boolean(res.blocked),
          ...(res.blocked ? { blockReason: res.reason } : {}),
          error: res.reason,
        }
      }

      const html = res.text
      const title = extractHtmlTitle(html)
      const text = stripHtmlToText(html)

      if (CHALLENGE_RE.test(`${title} ${text.slice(0, 1000)}`)) {
        return {
          ok: false,
          url: res.finalUrl,
          status: res.status,
          blocked: true,
          blockReason: `Target site presented an anti-bot or access gate (HTTP ${res.status}).`,
        }
      }

      const jsonLd = extractJsonLdBlocks(html)
      const product = extractProductFromJsonLd(jsonLd)
      const recipe = extractRecipeFromJsonLd(jsonLd)
      const imageUrl =
        normalizeImageCandidate(product?.imageUrl, res.finalUrl) ??
        extractPageImageUrl(html, res.finalUrl)

      recordAllowedUrls(ctx, [res.finalUrl, imageUrl, product?.imageUrl, recipe?.imageUrl])

      return {
        ok: true,
        url: res.finalUrl,
        status: res.status,
        title,
        imageUrl,
        product: product ? { ...product, imageUrl: imageUrl ?? product.imageUrl } : product,
        recipe,
        textExcerpt: wrapUntrustedWebText(text.slice(0, 6000), res.finalUrl),
        untrustedWebData: true,
        totalLength: text.length,
      }
    } catch (error) {
      return { ok: false, url: args.url, error: error instanceof Error ? error.message : String(error) }
    }
  },
}

export const browserSessionTool: RegisteredTool = {
  name: 'browser_session',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['open', 'read', 'find', 'close'] },
      url: { type: 'string', description: 'Public URL for open action' },
      query: { type: 'string', description: 'Search substring for find action' },
      offset: { type: 'number', description: 'Character offset for read action' },
      length: { type: 'number', description: 'Character length for read action' },
    },
    required: ['action'],
  },
  async execute(rawArgs, ctx) {
    const args = z
      .object({
        action: z.enum(['open', 'read', 'find', 'close']),
        url: z.string().optional(),
        query: z.string().optional(),
        offset: z.number().int().min(0).optional(),
        length: z.number().int().min(200).max(24000).optional(),
      })
      .parse(rawArgs)

    const sessionId = ctx.sessionId.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 96) || 'agent-session'
    try {
      if (args.action === 'open') {
        if (!args.url) return { ok: false, error: 'url is required for browser_session open' }
        if (!isUrlAllowedInTurn(args.url, ctx)) {
          return {
            ok: false,
            url: args.url,
            blocked: true,
            error:
              'Blocked URL: browser_session can only open URLs explicitly present in the user message or returned by a search tool in this turn.',
          }
        }
        const check = validatePublicHttpUrl(args.url)
        if (!check.ok) return { ok: false, blocked: true, error: check.reason }
        return await ctx.browserClient.open(sessionId, check.url.toString())
      }
      if (args.action === 'read') {
        return await ctx.browserClient.read(sessionId, args.offset ?? 0, args.length ?? 8000)
      }
      if (args.action === 'find') {
        if (!args.query) return { ok: false, error: 'query is required for browser_session find' }
        return await ctx.browserClient.find(sessionId, args.query)
      }
      return await ctx.browserClient.close(sessionId)
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  },
}

export const WEB_TOOLS: Record<string, RegisteredTool> = {
  search_web: searchWebTool,
  extract_page: extractPageTool,
  browser_session: browserSessionTool,
}
