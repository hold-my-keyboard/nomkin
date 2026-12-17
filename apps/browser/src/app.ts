import { Hono } from 'hono'
import { extractJsonLdBlocks, validatePublicHttpUrl, validatePublicHttpUrlWithDns } from '@meal-plan/crawler'
import type { Browser, BrowserContext, Page } from 'playwright'

interface ManagedSession {
  id: string
  context: BrowserContext
  page: Page
  createdAt: number
  lastUsedAt: number
  currentUrl: string
  title: string
  cachedText: string
  cachedJsonLd: unknown[]
  blocked: boolean
  blockReason?: string
}

const CHALLENGE_PATTERNS = [
  /verify you are human/i,
  /just a moment\.\.\./i,
  /attention required! \| cloudflare/i,
  /robot or human\?/i,
  /press & hold/i,
  /access denied/i,
  /recaptcha/i,
  /hcaptcha/i,
  /turnstile/i,
]

export function detectChallengeWall(title: string, text: string, status: number | null): { blocked: boolean; reason?: string } {
  if (status === 403 || status === 429 || status === 503) {
    const sample = `${title}\n${text.slice(0, 1200)}`
    for (const pat of CHALLENGE_PATTERNS) {
      if (pat.test(sample)) {
        return { blocked: true, reason: `Target site presented an anti-bot or access gate (HTTP ${status}).` }
      }
    }
  }
  const head = `${title}\n${text.slice(0, 600)}`
  if (text.length < 1500 && CHALLENGE_PATTERNS.some((p) => p.test(head))) {
    return { blocked: true, reason: 'Target site presented a human-verification or CAPTCHA wall.' }
  }
  return { blocked: false }
}

export function createBrowserApp(options?: { apiToken?: string; maxSessions?: number }) {
  const apiToken = options?.apiToken ?? process.env.BROWSER_API_TOKEN ?? 'dev-browser-token-change-me'
  const maxSessions = options?.maxSessions ?? Number(process.env.BROWSER_MAX_SESSIONS ?? 6)

  let browser: Browser | null = null
  let chromiumState: 'stopped' | 'starting' | 'running' = 'stopped'
  const sessions = new Map<string, ManagedSession>()

  async function ensureBrowser(): Promise<Browser> {
    if (browser && browser.isConnected()) return browser
    browser = null
    sessions.clear()
    chromiumState = 'starting'
    const { chromium } = await import('playwright')
    const { existsSync } = await import('node:fs')
    const detectedChromium =
      process.env.BROWSER_CHROMIUM_PATH ||
      ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'].find(
        (p) => existsSync(p),
      ) ||
      undefined
    browser = await chromium.launch({
      headless: true,
      executablePath: detectedChromium,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    })
    browser.on('disconnected', () => {
      browser = null
      chromiumState = 'stopped'
      sessions.clear()
    })
    chromiumState = 'running'
    return browser
  }

  async function getOrCreateSession(id: string): Promise<ManagedSession> {
    const existing = sessions.get(id)
    if (existing) {
      existing.lastUsedAt = Date.now()
      return existing
    }
    if (sessions.size >= maxSessions) {
      throw new Error('max_sessions_reached')
    }
    const b = await ensureBrowser()
    const context = await b.newContext({ acceptDownloads: false })
    const page = await context.newPage()

    // Enforce SSRF URL + DNS rebinding policy on every subresource request inside the browser context
    await page.route('**/*', async (route) => {
      const reqUrl = route.request().url()
      if (reqUrl === 'about:blank' || reqUrl.startsWith('data:')) {
        return route.continue()
      }
      const check = await validatePublicHttpUrlWithDns(reqUrl)
      if (!check.ok) {
        return route.abort('blockedbyclient')
      }
      return route.continue()
    })

    const session: ManagedSession = {
      id,
      context,
      page,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      currentUrl: '',
      title: '',
      cachedText: '',
      cachedJsonLd: [],
      blocked: false,
    }
    sessions.set(id, session)
    return session
  }

  async function closeSession(id: string) {
    const session = sessions.get(id)
    if (!session) return
    sessions.delete(id)
    await session.context.close().catch(() => {})
    if (sessions.size === 0 && browser) {
      const toClose = browser
      browser = null
      chromiumState = 'stopped'
      await toClose.close().catch(() => {})
    }
  }

  const app = new Hono()

  app.get('/health', (c) =>
    c.json({
      ok: true,
      chromiumState,
      activeSessions: sessions.size,
      maxSessions,
    }),
  )

  const requireSessionAuth = async (c: Parameters<Parameters<typeof app.use>[1]>[0], next: Parameters<Parameters<typeof app.use>[1]>[1]) => {
    const auth = c.req.header('authorization')
    if (auth !== `Bearer ${apiToken}`) {
      return c.json({ ok: false, error: 'Unauthorized' }, 401)
    }
    return next()
  }

  app.use('/sessions', requireSessionAuth)
  app.use('/sessions/*', requireSessionAuth)

  app.get('/sessions', (c) =>
    c.json({
      ok: true,
      sessions: [...sessions.values()].map((s) => ({
        id: s.id,
        url: s.currentUrl,
        title: s.title,
        createdAt: s.createdAt,
        lastUsedAt: s.lastUsedAt,
        blocked: s.blocked,
      })),
    }),
  )

  app.post('/sessions/:id/open', async (c) => {
    const id = c.req.param('id')
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(id)) {
      return c.json({ ok: false, error: 'Invalid session id' }, 400)
    }
    const body = (await c.req.json().catch(() => ({}))) as { url?: string }
    if (!body.url) return c.json({ ok: false, error: 'Missing url' }, 400)

    const urlCheck = validatePublicHttpUrl(body.url)
    if (!urlCheck.ok) {
      return c.json({ ok: false, error: urlCheck.reason }, 400)
    }

    try {
      const session = await getOrCreateSession(id)
      const res = await session.page.goto(urlCheck.url.toString(), {
        waitUntil: 'domcontentloaded',
        timeout: 20000,
      })
      const status = res?.status() ?? null
      const title = await session.page.title()
      const html = await session.page.content()
      const text = await session.page.evaluate(() => (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim())
      const gate = detectChallengeWall(title, text, status)

      session.currentUrl = session.page.url()
      session.title = title
      session.cachedText = text
      session.cachedJsonLd = gate.blocked ? [] : extractJsonLdBlocks(html)
      session.blocked = gate.blocked
      session.blockReason = gate.reason
      session.lastUsedAt = Date.now()

      return c.json({
        ok: !gate.blocked,
        url: session.currentUrl,
        title,
        blocked: gate.blocked,
        blockReason: gate.reason,
        text: gate.blocked ? '' : text.slice(0, 8000),
        totalLength: gate.blocked ? 0 : text.length,
        structuredJsonLd: session.cachedJsonLd,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return c.json({ ok: false, error: message }, message === 'max_sessions_reached' ? 503 : 500)
    }
  })

  app.post('/sessions/:id/read', async (c) => {
    const session = sessions.get(c.req.param('id'))
    if (!session || !session.currentUrl) return c.json({ ok: false, error: 'no_page' }, 409)
    const body = (await c.req.json().catch(() => ({}))) as { offset?: number; length?: number }
    const offset = Math.max(0, body.offset ?? 0)
    const length = Math.min(24000, Math.max(200, body.length ?? 8000))
    session.lastUsedAt = Date.now()
    return c.json({
      ok: !session.blocked,
      url: session.currentUrl,
      title: session.title,
      blocked: session.blocked,
      blockReason: session.blockReason,
      text: session.cachedText.slice(offset, offset + length),
      totalLength: session.cachedText.length,
      structuredJsonLd: session.cachedJsonLd,
    })
  })

  app.post('/sessions/:id/find', async (c) => {
    const session = sessions.get(c.req.param('id'))
    if (!session || !session.currentUrl) return c.json({ ok: false, error: 'no_page' }, 409)
    const body = (await c.req.json().catch(() => ({}))) as { query?: string }
    const query = (body.query ?? '').trim().toLowerCase()
    if (!query) return c.json({ ok: false, error: 'Missing query' }, 400)
    const hay = session.cachedText.toLowerCase()
    const matches: Array<{ offset: number; excerpt: string }> = []
    let pos = 0
    while (matches.length < 20) {
      const hit = hay.indexOf(query, pos)
      if (hit === -1) break
      const start = Math.max(0, hit - 100)
      const end = Math.min(session.cachedText.length, hit + query.length + 140)
      matches.push({ offset: hit, excerpt: session.cachedText.slice(start, end) })
      pos = hit + query.length
    }
    return c.json({ ok: true, matches })
  })

  app.delete('/sessions/:id', async (c) => {
    await closeSession(c.req.param('id'))
    return c.json({ ok: true })
  })

  return app
}
