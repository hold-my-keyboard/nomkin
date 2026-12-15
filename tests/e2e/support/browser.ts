import {
  ACTION_TIMEOUT_MS,
  DESKTOP_VIEWPORT,
  NAV_TIMEOUT_MS,
  WEB_URL,
  ensureServicesReady,
} from './config'
import {
  chromium,
  type Browser,
  type BrowserContext,
  type ConsoleMessage,
  type Page,
} from './pw'

let sharedBrowser: Browser | null = null
let exitHookRegistered = false
let browserTeardownActive = false

function isTargetClosedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /Target page, context or browser has been closed|Browser has been closed/i.test(msg)
}

function isTeardownAbortError(err: unknown): boolean {
  if (!browserTeardownActive) return false
  const msg = err instanceof Error ? err.message : String(err)
  return isTargetClosedError(err) || /net::ERR_ABORTED/i.test(msg)
}

export async function getSharedBrowser(): Promise<Browser> {
  if (!sharedBrowser || !sharedBrowser.isConnected()) {
    browserTeardownActive = false
    sharedBrowser = await chromium.launch({
      headless: true,
      executablePath: process.env.BROWSER_CHROMIUM_PATH || '/usr/bin/chromium',
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
      ],
    })
    if (!exitHookRegistered) {
      exitHookRegistered = true
      process.once('beforeExit', () => {
        void closeSharedBrowser()
      })
    }
  }
  return sharedBrowser
}

export async function closeSharedBrowser(): Promise<void> {
  if (sharedBrowser) {
    browserTeardownActive = true
    const b = sharedBrowser
    sharedBrowser = null
    await b.close().catch(() => {})
  }
}

export interface BrowserSessionOptions {
  viewport?: { width: number; height: number }
  cookieValue?: string
  denyMic?: boolean
  offline?: boolean
  allowErrorStatuses?: number[]
  allowConsolePatterns?: RegExp[]
  skipConsoleHygiene?: boolean
}

export interface BrowserSessionResult {
  consoleErrors: string[]
  pageErrors: string[]
}

export async function withPage<T>(
  options: BrowserSessionOptions,
  fn: (ctx: { page: Page; context: BrowserContext; consoleErrors: string[]; pageErrors: string[] }) => Promise<T>,
): Promise<T> {
  await ensureServicesReady()
  let browser = await getSharedBrowser()
  const viewport = options.viewport ?? DESKTOP_VIEWPORT

  const contextOptions = {
    viewport,
    permissions: options.denyMic ? [] : ['microphone'],
    offline: options.offline ?? false,
  }
  let context: BrowserContext
  try {
    context = await browser.newContext(contextOptions)
  } catch (err) {
    if (isTargetClosedError(err)) {
      sharedBrowser = null
      browser = await getSharedBrowser()
      context = await browser.newContext(contextOptions)
    } else {
      throw err
    }
  }

  if (options.denyMic) {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')),
          enumerateDevices: () => Promise.resolve([]),
        },
      })
    })
  }

  if (options.cookieValue) {
    await context.addCookies([
      {
        name: 'mp_session',
        value: options.cookieValue,
        url: WEB_URL,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])
  }

  const page = await context.newPage()
  page.setDefaultTimeout(ACTION_TIMEOUT_MS)
  page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS)

  const consoleErrors: string[] = []
  const pageErrors: string[] = []

  const allowedStatuses = new Set(options.allowErrorStatuses ?? [])
  const allowPatterns = options.allowConsolePatterns ?? []

  page.on('pageerror', (err: Error) => {
    pageErrors.push(err.message || String(err))
  })

  page.on('console', (msg: ConsoleMessage) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    const locUrl = msg.location().url ?? ''

    if (locUrl.endsWith('/favicon.ico') || text.includes('favicon.ico')) {
      return
    }

    const statusMatch = text.match(/the server responded with a status of (\d{3})/)
    if (statusMatch?.[1] && allowedStatuses.has(Number(statusMatch[1]))) {
      return
    }

    if (allowPatterns.some((re) => re.test(text))) {
      return
    }

    consoleErrors.push(`${text}${locUrl ? ` (${locUrl})` : ''}`)
  })

  try {
    const result = await fn({ page, context, consoleErrors, pageErrors })
    if (!options.skipConsoleHygiene) {
      if (pageErrors.length > 0) {
        throw new Error(`Uncaught pageerror(s): ${pageErrors.join(' | ')}`)
      }
      if (consoleErrors.length > 0) {
        throw new Error(`Console error(s): ${consoleErrors.join(' | ')}`)
      }
    }
    return result
  } catch (err) {
    if (browserTeardownActive && isTeardownAbortError(err)) {
      return undefined as T
    }
    throw err
  } finally {
    await context.close().catch(() => {})
  }
}

export async function gotoAndHydrate(page: Page, path: string): Promise<void> {
  if (browserTeardownActive) return
  const url = path.startsWith('http') ? path : `${WEB_URL}${path}`
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    if (browserTeardownActive) return
    await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {})
    if (browserTeardownActive) return
    await page.waitForTimeout(150)
  } catch (err) {
    if (browserTeardownActive && isTeardownAbortError(err)) {
      return
    }
    throw err
  }
}
