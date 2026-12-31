import { describe, expect, test } from 'bun:test'
import { isBackgroundAgent } from '@meal-plan/ai'
import { renderMarkdown, sanitizeHref, sanitizeMarkdownHtml } from '../src/lib/client/markdown'
import { jobHref } from '../src/lib/server/jobs'
import { JOB_TYPE_LABELS, jobTargetLink } from '../src/lib/client/jobs-api'

describe('SSR Isomorphic Markdown Sanitizer (Stored XSS Defense)', () => {
  test('strips img onerror, svg onload, details ontoggle, javascript: links, forms, inputs & iframes on SSR', () => {
    expect(typeof window).toBe('undefined')

    const xssPayload = [
      '# Safe Heading',
      '',
      '<img src=x onerror=alert(1)>',
      '<svg onload=alert(1)><script>alert(2)</script></svg>',
      '<details open ontoggle=alert(3)>Peek</details>',
      '<form action="https://evil.test"><input type="password" name="pw"></form>',
      '<iframe src="https://evil.test/phish"></iframe>',
      '',
      '[click me](javascript:alert(1))',
      '[sneaky](&#106;avascript:alert(2))',
      '[data link](data:text/html,<script>alert(3)</script>)',
      '![remote pixel](https://evil.test/track.png)',
    ].join('\n')

    const html = renderMarkdown(xssPayload)

    expect(html).toContain('<h1>Safe Heading</h1>')
    expect(html).not.toMatch(/<img\b/i)
    expect(html).not.toMatch(/<svg\b/i)
    expect(html).not.toMatch(/<script\b/i)
    expect(html).not.toMatch(/<details\b/i)
    expect(html).not.toMatch(/<form\b/i)
    expect(html).not.toMatch(/<input\b/i)
    expect(html).not.toMatch(/<iframe\b/i)
    expect(html).not.toMatch(/\bon(?:error|load|toggle|click)\s*=/i)
    expect(html).not.toMatch(/javascript:/i)
    expect(html).not.toMatch(/data:text\/html/i)
    // Link label text stays readable without dangerous href
    expect(html).toContain('click me')
  })

  test('sanitizeMarkdownHtml also strips direct raw HTML attack vectors', () => {
    const raw =
      '<p onclick="alert(1)">Hello</p><img src=x onerror=alert(1)><svg onload=alert(1)></svg><details open ontoggle=alert(1)>x</details><a href="javascript:alert(1)">bad</a><form><input name="x"></form>'
    const clean = sanitizeMarkdownHtml(raw)
    expect(clean).toBe('<p>Hello</p>xbad')
    expect(sanitizeHref('javascript:alert(1)')).toBeNull()
    expect(sanitizeHref('  JaVaScRiPt:alert(1)')).toBeNull()
    expect(sanitizeHref('https://example.com/recipe')).toBe('https://example.com/recipe')
    expect(sanitizeHref('mailto:chef@example.com')).toBe('mailto:chef@example.com')
  })

  test('preserves headings, bold, italic, lists, tables, blockquotes, code & safe https links with noopener noreferrer', () => {
    const md = [
      '## Tuna Sandwich Notes',
      '',
      'Use **light mayo** and *toasted* wheat bread.',
      '',
      '- Drain tuna thoroughly',
      '- Add 2 chopped hard-boiled eggs',
      '',
      '| Item | Calories |',
      '| --- | --- |',
      '| Tuna | 120 |',
      '| Bread | 200 |',
      '',
      '> Tip: add diced pickles for crunch.',
      '',
      'Source: [Serious Eats](https://www.seriouseats.com/tuna-salad)',
    ].join('\n')

    const html = renderMarkdown(md)
    expect(html).toContain('<h2>Tuna Sandwich Notes</h2>')
    expect(html).toContain('<strong>light mayo</strong>')
    expect(html).toContain('<em>toasted</em>')
    expect(html).toContain('<ul>')
    expect(html).toContain('<li>Drain tuna thoroughly</li>')
    expect(html).toContain('<table>')
    expect(html).toContain('<th>Calories</th>')
    expect(html).toContain('<td>120</td>')
    expect(html).toContain('<blockquote>')
    expect(html).toContain(
      '<a href="https://www.seriouseats.com/tuna-salad" target="_blank" rel="noopener noreferrer">Serious Eats</a>',
    )
  })

  test('preserves safe internal app links in markdown while blocking protocol-relative and /api paths', () => {
    const html = renderMarkdown(
      'See [View the full dinner plan](/meals), [Lunch](/log?date=2026-12-30&focus=abc-123), [bad](//evil.test/x), [bad2](/\\evil.test), and [logout](/api/auth/logout).',
    )
    expect(html).toContain('<a href="/meals">View the full dinner plan</a>')
    expect(html).toContain('<a href="/log?date=2026-12-30&amp;focus=abc-123">Lunch</a>')
    expect(html).not.toContain('evil.test')
    expect(html).not.toContain('/api/auth/logout')
    expect(sanitizeHref('/meals')).toBeNull()
    expect(sanitizeHref('/meals', { allowRelative: true })).toBe('/meals')
    expect(sanitizeHref('//evil.test', { allowRelative: true })).toBeNull()
    expect(sanitizeHref('/api/auth/logout', { allowRelative: true })).toBeNull()
    expect(sanitizeHref('/api', { allowRelative: true })).toBeNull()
    expect(sanitizeHref('/api?x=1', { allowRelative: true })).toBeNull()
    expect(sanitizeHref('/./api/auth/me', { allowRelative: true })).toBeNull()
    expect(sanitizeHref('/meals/../api/glucose/export', { allowRelative: true })).toBeNull()
    expect(sanitizeHref('/%2e/api/auth/me', { allowRelative: true })).toBeNull()
    expect(sanitizeHref('/%61pi/auth/me', { allowRelative: true })).toBeNull()
    expect(sanitizeHref('/api\\glucose/export', { allowRelative: true })).toBeNull()
    expect(renderMarkdown('[x](/./api/auth/me) [y](/%61pi/auth/me)')).not.toContain('<a ')
  })
})

describe('Phase 1 Shared Contracts: Background Agents & Job Deep Links', () => {
  test('isBackgroundAgent is the single source of truth for internal workers', () => {
    expect(isBackgroundAgent('log-solidifier')).toBe(true)
    expect(isBackgroundAgent('product-researcher')).toBe(true)
    expect(isBackgroundAgent('vision-calibrator')).toBe(true)
    expect(isBackgroundAgent('recipe-canonicalizer')).toBe(true)
    expect(isBackgroundAgent('recipe-hunter')).toBe(true)
    expect(isBackgroundAgent('kitchen-chat')).toBe(false)
    expect(isBackgroundAgent('meal-planner')).toBe(false)
    expect(isBackgroundAgent('store-scout')).toBe(false)
  })

  test('jobHref and jobTargetLink generate /meals/recipes/:id links and new job labels exist', () => {
    expect(
      jobHref({
        jobType: 'match_recipe_stores',
        entityType: 'recipe',
        entityId: 'rec-123',
        resultJson: null,
        payloadJson: {},
      }),
    ).toBe('/meals/recipes/rec-123')

    expect(
      jobTargetLink({
        jobType: 'promote_recipe',
        entityType: 'recipe',
        entityId: 'rec-456',
        href: '/meals/recipes/rec-456',
      }),
    ).toEqual({ href: '/meals/recipes/rec-456', label: 'View recipe' })

    expect(JOB_TYPE_LABELS.hunt_recipes).toBeTruthy()
    expect(JOB_TYPE_LABELS.match_recipe_stores).toBeTruthy()
    expect(JOB_TYPE_LABELS.promote_recipe).toBeTruthy()
  })
})
