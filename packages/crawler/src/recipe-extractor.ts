/**
 * Reusable 5-Layer Recipe Extractor with SSRF-safe HTTP fetching, paywall/social/listicle
 * junk filtering, upgraded JSON-LD, HTML Microdata/RDFa fallback, optional Playwright fallback,
 * and optional bounded AI extraction fallback.
 *
 * - Single-URL Importer uses Layers 1–5 (with Playwright + AI fallback).
 * - Bulk AI Recipe Hunter uses Layers 1–3 ONLY (`allowBrowserFallback: false, allowAiFallback: false`,
 *   `rejectJunkSources: true`, 6s/URL) so it never starves the shared Playwright `browser` pool.
 */

import { BrowserServiceClient } from './browser-client'
import {
  cleanSchemaText,
  extractJsonLdBlocks,
  extractRecipeFromJsonLd,
  type ExtractedRecipe,
} from './structured'
import {
  safePublicFetch,
  type DnsLookupAllFn,
} from './url-policy'

/* ============================================================================
 * Social / Paywall / Listicle Junk Filter
 * ============================================================================ */

const BLOCKED_SOCIAL_HOSTS = [
  'pinterest.com',
  'pin.it',
  'instagram.com',
  'tiktok.com',
  'facebook.com',
  'fb.com',
  'youtube.com',
  'youtu.be',
  'reddit.com',
  'twitter.com',
  'x.com',
  'threads.net',
]

const HARD_PAYWALL_HOSTS = [
  'cooking.nytimes.com',
  'cooksillustrated.com',
  'americastestkitchen.com',
  'cookscountry.com',
  '177milkstreet.com',
  'wsj.com',
  'ft.com',
]

const LISTICLE_PATH_RE =
  /(?:^|\/)(?:roundup|slideshows?|gallery|galleries|collections?|\d+-(?:best|easy|quick|healthy|favorite|delicious|top)-|best-\d+-|top-\d+-)/i

export function isBlockedRecipeSourceUrl(rawUrl: string): { blocked: boolean; reason?: string } {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { blocked: true, reason: 'Invalid URL' }
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '')

  for (const social of BLOCKED_SOCIAL_HOSTS) {
    if (host === social || host.endsWith(`.${social}`)) {
      return { blocked: true, reason: `Social/video platform (${social}) is not a structured recipe page` }
    }
  }
  for (const paywall of HARD_PAYWALL_HOSTS) {
    if (host === paywall || host.endsWith(`.${paywall}`)) {
      return { blocked: true, reason: `Subscription paywall site (${paywall})` }
    }
  }
  if (LISTICLE_PATH_RE.test(parsed.pathname)) {
    return { blocked: true, reason: 'Roundup/listicle URL rather than an individual recipe' }
  }
  return { blocked: false }
}

const SOFT_PAYWALL_OR_GATE_PATTERNS: ReadonlyArray<{ re: RegExp; reason: string }> = [
  { re: /cf-browser-verification|challenges\.cloudflare\.com|just a moment\.\.\./i, reason: 'Cloudflare bot challenge' },
  { re: /px-captcha|perimeterx|datadome|h-captcha|g-recaptcha/i, reason: 'Anti-bot CAPTCHA gate' },
  {
    re: /(?:subscribe|sign in|create a free account)\s+to\s+(?:read|view|unlock)\s+(?:this|the)\s+(?:recipe|article)/i,
    reason: 'Subscription paywall gate',
  },
  { re: /already a subscriber\?\s*(?:log|sign)\s*in/i, reason: 'Subscriber paywall gate' },
]

export function isLikelySoftPaywallOrBotGate(
  htmlOrText: string,
  status?: number,
): { blocked: boolean; reason?: string } {
  if (status === 401 || status === 402 || status === 403 || status === 429 || status === 451) {
    return { blocked: true, reason: `Access gated by upstream (HTTP ${status})` }
  }
  const sample = htmlOrText.slice(0, 40_000)
  for (const rule of SOFT_PAYWALL_OR_GATE_PATTERNS) {
    if (rule.re.test(sample)) {
      return { blocked: true, reason: rule.reason }
    }
  }
  return { blocked: false }
}

/* ============================================================================
 * Layer 3 — HTML Microdata / RDFa + OpenGraph Fallback Extractor
 * ============================================================================ */

function extractMetaContent(html: string, nameOrProp: string): string | undefined {
  const escaped = nameOrProp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re1 = new RegExp(
    `<meta[^>]+(?:property|name|itemprop)=["']${escaped}["'][^>]+content=["']([^"']+)["'][^>]*>`,
    'i',
  )
  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name|itemprop)=["']${escaped}["'][^>]*>`,
    'i',
  )
  const m = re1.exec(html) ?? re2.exec(html)
  return m?.[1] ? cleanSchemaText(m[1]) || undefined : undefined
}

function extractItempropValues(html: string, prop: string): string[] {
  const escaped = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const values: string[] = []

  // Self-closing or attribute-bearing elements (<meta>, <time>, <link>, <img>)
  const attrRe = new RegExp(
    `<([a-z0-9]+)[^>]*\\b(?:itemprop|property)=["'](?:[^"']*\\b)?${escaped}(?:\\b[^"']*)?["'][^>]*>`,
    'gi',
  )
  let m: RegExpExecArray | null
  while ((m = attrRe.exec(html)) !== null) {
    const tag = m[1]!.toLowerCase()
    const openTag = m[0]
    const contentAttr = openTag.match(/\b(?:content|datetime|src)=["']([^"']+)["']/i)
    if (contentAttr?.[1] && (tag === 'meta' || tag === 'time' || tag === 'img' || tag === 'link')) {
      const cleaned = cleanSchemaText(contentAttr[1])
      if (cleaned) values.push(cleaned)
      continue
    }
    // Extract inner text up to matching closing tag
    const closeIdx = html.toLowerCase().indexOf(`</${tag}>`, attrRe.lastIndex)
    if (closeIdx !== -1 && closeIdx - attrRe.lastIndex < 8000) {
      const inner = cleanSchemaText(html.slice(attrRe.lastIndex, closeIdx))
      if (inner) values.push(inner)
    }
  }
  return values
}

export function extractRecipeFromMicrodataHtml(html: string): ExtractedRecipe | null {
  if (!html) return null
  const hasRecipeScope =
    /schema\.org\/Recipe/i.test(html) ||
    /\bitemprop=["']recipeIngredient["']/i.test(html) ||
    /\bitemprop=["']ingredients["']/i.test(html)
  if (!hasRecipeScope) return null

  const ingredients = [
    ...extractItempropValues(html, 'recipeIngredient'),
    ...extractItempropValues(html, 'ingredients'),
  ]
  const instructions = extractItempropValues(html, 'recipeInstructions')
  if (ingredients.length === 0 && instructions.length === 0) return null

  const title =
    extractItempropValues(html, 'name')[0] ??
    extractMetaContent(html, 'og:title') ??
    cleanSchemaText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '')
  if (!title) return null

  const imageCandidate =
    extractItempropValues(html, 'image').find((u) => /^https?:\/\//i.test(u)) ??
    extractMetaContent(html, 'og:image')

  const nutrition: Record<string, string> = {}
  const nutritionProps = [
    'calories',
    'proteinContent',
    'carbohydrateContent',
    'fatContent',
    'fiberContent',
    'sugarContent',
    'saturatedFatContent',
    'sodiumContent',
  ]
  for (const p of nutritionProps) {
    const val = extractItempropValues(html, p)[0]
    if (val) nutrition[p] = val
  }

  return {
    title,
    imageUrl: imageCandidate && /^https?:\/\//i.test(imageCandidate) ? imageCandidate : undefined,
    servings: extractItempropValues(html, 'recipeYield')[0],
    prepTime: extractItempropValues(html, 'prepTime')[0],
    cookTime: extractItempropValues(html, 'cookTime')[0],
    totalTime: extractItempropValues(html, 'totalTime')[0],
    description:
      extractItempropValues(html, 'description')[0] ?? extractMetaContent(html, 'og:description'),
    author: extractItempropValues(html, 'author')[0],
    ingredients,
    instructions,
    nutrition: Object.keys(nutrition).length > 0 ? nutrition : undefined,
  }
}

export function htmlToReadableText(html: string, maxChars = 24_000): string {
  return cleanSchemaText(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<(?:nav|footer|header|aside)[\s\S]*?<\/(?:nav|footer|header|aside)>/gi, ' '),
  ).slice(0, maxChars)
}

/* ============================================================================
 * Unified 5-Layer Recipe Extractor
 * ============================================================================ */

export type RecipeExtractionLayer = 'jsonld' | 'microdata' | 'browser_jsonld' | 'ai'

export interface ExtractRecipeFromUrlOptions {
  /** Reject social/paywall/listicle URLs before fetching (recommended true for bulk hunter). */
  rejectJunkSources?: boolean
  /** Allow Layer 4 Playwright browser service fallback (false for bulk hunter). */
  allowBrowserFallback?: boolean
  /** Allow Layer 5 bounded AI extraction fallback (false for bulk hunter). */
  allowAiFallback?: boolean
  aiExtractFn?: (params: { url: string; title: string; text: string }) => Promise<ExtractedRecipe | null>
  browserClient?: BrowserServiceClient
  timeoutMs?: number
  maxBytes?: number
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  lookupFn?: DnsLookupAllFn
  skipDnsCheck?: boolean
}

export type ExtractRecipeFromUrlResult =
  | {
      ok: true
      recipe: ExtractedRecipe
      layer: RecipeExtractionLayer
      finalUrl: string
    }
  | {
      ok: false
      status: number
      error: string
      blocked?: boolean
      filtered?: boolean
      finalUrl?: string
    }

function hasUsableRecipeContent(recipe: ExtractedRecipe | null): recipe is ExtractedRecipe {
  return Boolean(recipe && recipe.title.trim().length > 0 && recipe.ingredients.length > 0)
}

export async function extractRecipeFromUrl(
  rawUrl: string,
  options: ExtractRecipeFromUrlOptions = {},
): Promise<ExtractRecipeFromUrlResult> {
  if (options.rejectJunkSources) {
    const junk = isBlockedRecipeSourceUrl(rawUrl)
    if (junk.blocked) {
      return {
        ok: false,
        status: 422,
        filtered: true,
        error: junk.reason ?? 'Filtered non-recipe source URL',
      }
    }
  }

  // Layer 1: SSRF-safe public HTTP fetch (DNS validated per hop, manual redirects, byte cap)
  const fetched = await safePublicFetch(rawUrl, {
    timeoutMs: options.timeoutMs ?? 10_000,
    maxBytes: options.maxBytes ?? 2 * 1024 * 1024,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
    lookupFn: options.lookupFn,
    skipDnsCheck: options.skipDnsCheck,
  })

  let fetchedHtml = ''
  let finalUrl = fetched.finalUrl ?? rawUrl
  let softPaywallReason: string | null = null

  if (!fetched.ok) {
    // Hard SSRF / URL policy block MUST stop immediately — never forward to Playwright!
    if (fetched.status === 400 && fetched.blocked) {
      return {
        ok: false,
        status: 400,
        blocked: true,
        error: fetched.reason,
        finalUrl,
      }
    }
  } else {
    fetchedHtml = fetched.text
    finalUrl = fetched.finalUrl

    // Layer 2: Upgraded JSON-LD extraction (handles @graph, HowToSection, ImageObject, full nutrition)
    const blocks = extractJsonLdBlocks(fetchedHtml)
    const fromJsonLd = extractRecipeFromJsonLd(blocks)
    if (hasUsableRecipeContent(fromJsonLd)) {
      if (!fromJsonLd.imageUrl) {
        fromJsonLd.imageUrl = extractMetaContent(fetchedHtml, 'og:image')
      }
      return { ok: true, recipe: fromJsonLd, layer: 'jsonld', finalUrl }
    }

    // Layer 3: HTML Microdata / RDFa fallback
    const fromMicrodata = extractRecipeFromMicrodataHtml(fetchedHtml)
    if (hasUsableRecipeContent(fromMicrodata)) {
      return { ok: true, recipe: fromMicrodata, layer: 'microdata', finalUrl }
    }

    const paywallCheck = isLikelySoftPaywallOrBotGate(fetchedHtml, fetched.status)
    if (paywallCheck.blocked) {
      softPaywallReason = paywallCheck.reason ?? 'Access gated'
    }
  }

  // Layer 4: Isolated Playwright browser fallback (disabled for bulk hunter)
  let browserText = ''
  let browserTitle = ''
  if (options.allowBrowserFallback !== false && !options.signal?.aborted) {
    try {
      const browser = options.browserClient ?? new BrowserServiceClient()
      const sessionId = `recipe-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      try {
        const snap = await browser.open(sessionId, finalUrl)
        if (snap.blocked) {
          return {
            ok: false,
            status: 422,
            blocked: true,
            error: `Site requires human verification or blocked automated fetch (${snap.blockReason ?? 'access gated'}). Paste the recipe manually instead.`,
            finalUrl,
          }
        }
        if (snap.structuredJsonLd?.length) {
          const fromBrowserLd = extractRecipeFromJsonLd(snap.structuredJsonLd)
          if (hasUsableRecipeContent(fromBrowserLd)) {
            return { ok: true, recipe: fromBrowserLd, layer: 'browser_jsonld', finalUrl: snap.url || finalUrl }
          }
        }
        browserText = snap.text ?? ''
        browserTitle = snap.title ?? ''
        const browserPaywall = isLikelySoftPaywallOrBotGate(browserText)
        if (browserPaywall.blocked) {
          return {
            ok: false,
            status: 422,
            blocked: true,
            error: `Recipe page appears paywalled or access-gated (${browserPaywall.reason}). Paste the recipe manually instead.`,
            finalUrl,
          }
        }
      } finally {
        await browser.close(sessionId).catch(() => {})
      }
    } catch {
      // Browser service optional
    }
  }

  if (softPaywallReason) {
    return {
      ok: false,
      status: 422,
      blocked: true,
      error: `Recipe page appears paywalled or bot-gated (${softPaywallReason}). Paste the recipe manually instead.`,
      finalUrl,
    }
  }

  // Layer 5: Optional bounded AI extraction fallback
  if (options.allowAiFallback && options.aiExtractFn && !options.signal?.aborted) {
    const text = browserText || (fetchedHtml ? htmlToReadableText(fetchedHtml) : '')
    const title =
      browserTitle ||
      extractMetaContent(fetchedHtml, 'og:title') ||
      cleanSchemaText(fetchedHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '')
    if (text.length >= 120) {
      try {
        const aiRecipe = await options.aiExtractFn({ url: finalUrl, title, text })
        if (hasUsableRecipeContent(aiRecipe)) {
          return { ok: true, recipe: aiRecipe, layer: 'ai', finalUrl }
        }
      } catch {
        // Non-fatal fallback miss
      }
    }
  }

  return {
    ok: false,
    status: 422,
    error:
      'Could not extract a structured recipe from that URL. Try another recipe page or enter the recipe manually.',
    finalUrl,
  }
}
