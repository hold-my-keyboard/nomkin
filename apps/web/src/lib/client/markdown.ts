import { Marked, type Tokens } from 'marked'
import DOMPurify from 'dompurify'

/**
 * Strict Isomorphic Markdown Renderer & HTML Sanitizer (SSR + CSR).
 *
 * Security invariants (Section 4.1):
 * 1. Raw HTML tokens are disabled inside `marked` (returns empty string).
 * 2. Markdown images (`![](...)`) render as plain text instead of `<img>` to prevent
 *    tracking pixels or untrusted remote image loads inside wikis/notes.
 * 3. Strict allowlist HTML sanitizer runs identically on SSR (Bun/Node) and CSR (Browser):
 *    - Allowlisted tags ONLY: h1-h6, p, br, ul, ol, li, strong, b, em, i, del, s, code,
 *      pre, blockquote, hr, table, thead, tbody, tr, th, td, a.
 *    - Strips <form>, <input>, <svg>, <iframe>, <img>, <details>, <script>, <style>, etc.
 *    - Strips ALL event handlers (`on*`), `style`, and non-allowlisted attributes.
 *    - Restricts `<a href>` to `https:`, `http:`, `mailto:`, and safe in-app paths
 *      starting with a single `/` (blocking `/api`, protocol-relative `//`, and
 *      `javascript:`, `data:`, `vbscript:`, entity-encoded or whitespace-obfuscated URIs).
 *    - Enforces `target="_blank" rel="noopener noreferrer"` on external links.
 * 4. On CSR, additionally passes output through DOMPurify with the same strict allowlist
 *    as defense-in-depth.
 */

const ALLOWED_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'br',
  'ul',
  'ol',
  'li',
  'strong',
  'b',
  'em',
  'i',
  'del',
  's',
  'code',
  'pre',
  'blockquote',
  'hr',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'a',
])

const VOID_ALLOWED_TAGS = new Set(['br', 'hr'])

const DROP_CONTENT_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'template',
  'noscript',
  'textarea',
  'title',
  'form',
  'select',
  'option',
])

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function decodeHtmlEntitiesBasic(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
      const n = parseInt(hex, 16)
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
    })
    .replace(/&#(\d+);?/g, (_m, dec: string) => {
      const n = Number(dec)
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
    })
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}

export function sanitizeHref(
  rawHref: string | null | undefined,
  options?: { allowRelative?: boolean },
): string | null {
  if (!rawHref) return null
  const decoded = decodeHtmlEntitiesBasic(rawHref)
  // Strip ASCII control chars, whitespace, and zero-width chars before protocol inspection
  const cleaned = decoded.replace(/[\u0000-\u001f\u007f\s]+/g, '').trim()
  if (!cleaned) return null
  if (options?.allowRelative && /^\/(?![/\\])[^\s<>"'\\]*$/i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned, 'https://nomkin.invalid')
      if (parsed.origin !== 'https://nomkin.invalid' || parsed.pathname.startsWith('//')) {
        return null
      }
      const decodedPath = decodeURIComponent(parsed.pathname)
      if (decodedPath.includes('\\') || decodedPath.startsWith('//')) {
        return null
      }
      const reResolved = new URL(decodedPath, 'https://nomkin.invalid')
      if (
        reResolved.origin !== 'https://nomkin.invalid' ||
        reResolved.pathname.startsWith('//') ||
        /^\/api(?:\/|$)/i.test(parsed.pathname) ||
        /^\/api(?:\/|$)/i.test(decodedPath) ||
        /^\/api(?:\/|$)/i.test(reResolved.pathname)
      ) {
        return null
      }
      return `${parsed.pathname}${parsed.search}${parsed.hash}`
    } catch {
      return null
    }
  }
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString()
      }
    } catch {
      return null
    }
    return null
  }
  if (/^mailto:[^\s<>"]+$/i.test(cleaned)) {
    return cleaned
  }
  return null
}

function parseAttributes(attrText: string): Map<string, string> {
  const attrs = new Map<string, string>()
  const re = /([a-z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(attrText)) !== null) {
    const name = m[1]!.toLowerCase()
    const value = m[2] ?? m[3] ?? m[4] ?? ''
    if (!attrs.has(name)) attrs.set(name, value)
  }
  return attrs
}

/**
 * Pure isomorphic strict-allowlist HTML sanitizer.
 * Runs identically in Bun/Node SSR and browser CSR.
 */
export function sanitizeMarkdownHtml(html: string): string {
  if (!html) return ''

  // 1. Remove HTML comments completely
  let source = html.replace(/<!--[\s\S]*?-->/g, '')

  // 2. Drop dangerous container tags WITH their inner contents (handles nested repeats)
  for (const tag of DROP_CONTENT_TAGS) {
    const pairedRe = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi')
    let prev = ''
    while (prev !== source) {
      prev = source
      source = source.replace(pairedRe, '')
    }
    // Also strip any unclosed/dangling opening or closing forms
    source = source.replace(new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi'), '')
  }

  // 3. Tokenize remaining tags and rebuild using strict tag + attribute allowlist
  const tagRe = /<(\/?)([a-z][a-z0-9-]*)((?:\s+[^<>]*)?)\s*(\/?)>/gi
  let out = ''
  let lastIndex = 0
  const openStack: string[] = []

  let match: RegExpExecArray | null
  while ((match = tagRe.exec(source)) !== null) {
    // Emit text chunk between tags (escape any stray angle brackets)
    if (match.index > lastIndex) {
      out += source.slice(lastIndex, match.index).replace(/</g, '&lt;').replace(/>/g, '&gt;')
    }
    lastIndex = tagRe.lastIndex

    const isClosing = match[1] === '/'
    const tag = match[2]!.toLowerCase()
    const rawAttrs = match[3] ?? ''

    if (!ALLOWED_TAGS.has(tag)) {
      // Strip disallowed tag completely (keep inner text for benign unknown tags; dangerous containers already dropped above)
      continue
    }

    if (isClosing) {
      if (VOID_ALLOWED_TAGS.has(tag)) continue
      const idx = openStack.lastIndexOf(tag)
      if (idx === -1) continue
      // Close any unclosed inner tags cleanly
      while (openStack.length - 1 >= idx) {
        const popped = openStack.pop()!
        out += `</${popped}>`
      }
      continue
    }

    if (VOID_ALLOWED_TAGS.has(tag)) {
      out += `<${tag}>`
      continue
    }

    const attrs = parseAttributes(rawAttrs)
    let serializedAttrs = ''

    if (tag === 'a') {
      const safeHref = sanitizeHref(attrs.get('href'), { allowRelative: true })
      if (!safeHref) {
        // Unsafe link protocol (e.g. javascript:) — drop the <a> tag wrapper, keep inner text
        continue
      }
      serializedAttrs += ` href="${escapeHtml(safeHref)}"`
      const title = attrs.get('title')?.trim()
      if (title) serializedAttrs += ` title="${escapeHtml(decodeHtmlEntitiesBasic(title))}"`
      if (/^https?:\/\//i.test(safeHref)) {
        serializedAttrs += ' target="_blank" rel="noopener noreferrer"'
      } else if (/^mailto:/i.test(safeHref)) {
        serializedAttrs += ' rel="noopener noreferrer"'
      }
    } else if (tag === 'th' || tag === 'td') {
      const align = attrs.get('align')?.toLowerCase()
      if (align === 'left' || align === 'center' || align === 'right') {
        serializedAttrs += ` align="${align}"`
      }
    } else if (tag === 'code') {
      const cls = attrs.get('class')?.trim()
      if (cls && /^language-[a-z0-9_-]{1,32}$/i.test(cls)) {
        serializedAttrs += ` class="${escapeHtml(cls)}"`
      }
    }

    openStack.push(tag)
    out += `<${tag}${serializedAttrs}>`
  }

  if (lastIndex < source.length) {
    out += source.slice(lastIndex).replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }

  while (openStack.length > 0) {
    out += `</${openStack.pop()!}>`
  }

  return out
}

const safeMarked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    // Disable raw HTML injection at the Markdown parser level
    html() {
      return ''
    },
    // Do not render arbitrary remote <img> tags from untrusted markdown
    image(token: Tokens.Image) {
      return token.text ? escapeHtml(token.text) : ''
    },
    link(token: Tokens.Link) {
      const inner = this.parser.parseInline(token.tokens)
      const safeHref = sanitizeHref(token.href, { allowRelative: true })
      if (!safeHref) return inner
      const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : ''
      const targetAttr = /^https?:\/\//i.test(safeHref)
        ? ' target="_blank" rel="noopener noreferrer"'
        : /^mailto:/i.test(safeHref)
          ? ' rel="noopener noreferrer"'
          : ''
      return `<a href="${escapeHtml(safeHref)}"${titleAttr}${targetAttr}>${inner}</a>`
    },
  },
})

/**
 * Renders Markdown to strictly sanitized HTML safe for `{@html ...}` in Svelte components
 * on BOTH SSR and CSR.
 */
export function renderMarkdown(md: string): string {
  if (md == null) return ''
  const text = typeof md === 'string' ? md : String(md)
  if (!text) return ''
  try {
    const rendered = safeMarked.parse(text, { async: false }) as string
    const sanitized = sanitizeMarkdownHtml(rendered)

    if (typeof window !== 'undefined' && typeof DOMPurify?.sanitize === 'function') {
      return DOMPurify.sanitize(sanitized, {
        ALLOWED_TAGS: [...ALLOWED_TAGS],
        ALLOWED_ATTR: ['href', 'title', 'target', 'rel', 'align', 'class'],
        ADD_URI_SAFE_ATTR: ['target', 'rel', 'align'],
        ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|\/(?![/\\]))/i,
        ALLOW_DATA_ATTR: false,
      })
    }

    return sanitized
  } catch {
    return `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`
  }
}
