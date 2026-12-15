import { expect } from 'bun:test'
import { ASSERT_TIMEOUT_MS } from './config'
import type { Locator, Page } from './pw'

export async function assertNoHorizontalOverflow(page: Page, label?: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    innerWidth: window.innerWidth,
    url: window.location.pathname,
  }))
  expect(
    metrics.scrollWidth,
    `${label ?? metrics.url}: horizontal overflow detected (scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth})`,
  ).toBeLessThanOrEqual(metrics.clientWidth)
}

export async function assertVisible(locator: Locator, timeoutMs = ASSERT_TIMEOUT_MS): Promise<void> {
  await locator.waitFor({ state: 'visible', timeout: timeoutMs })
}

export async function assertHidden(locator: Locator, timeoutMs = ASSERT_TIMEOUT_MS): Promise<void> {
  await locator.waitFor({ state: 'hidden', timeout: timeoutMs })
}

export async function assertContainsText(
  locator: Locator,
  expected: string | RegExp,
  timeoutMs = ASSERT_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastText = ''
  while (Date.now() < deadline) {
    try {
      lastText = await locator.innerText({ timeout: 500 })
      const matches = typeof expected === 'string'
        ? lastText.includes(expected)
        : expected.test(lastText)
      if (matches) return
    } catch {
      // retry until deadline
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  if (typeof expected === 'string') {
    expect(lastText).toContain(expected)
  } else {
    expect(lastText).toMatch(expected)
  }
}

export async function assertNotContainsText(
  locator: Locator,
  unexpected: string | RegExp,
  timeoutMs = ASSERT_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastText = ''
  let lastErr: unknown = null
  let gotText = false
  while (Date.now() < deadline) {
    try {
      lastText = await locator.innerText({ timeout: 500 })
      gotText = true
      lastErr = null
      const matches = typeof unexpected === 'string'
        ? lastText.includes(unexpected)
        : unexpected.test(lastText)
      if (!matches) return
    } catch (err) {
      lastErr = err
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  if (!gotText) {
    throw new Error(
      `assertNotContainsText failed: target element missing or unreadable (${lastErr instanceof Error ? lastErr.message : String(lastErr)})`,
    )
  }
  if (typeof unexpected === 'string') {
    expect(lastText).not.toContain(unexpected)
  } else {
    expect(lastText).not.toMatch(unexpected)
  }
}

export async function assertAccessibleDialog(
  page: Page,
  options?: { titlePattern?: RegExp; checkTopRightClose?: boolean },
): Promise<Locator> {
  const dialog = page.locator('[role="dialog"]').last()
  await dialog.waitFor({ state: 'visible', timeout: ASSERT_TIMEOUT_MS })

  const ariaModal = await dialog.getAttribute('aria-modal')
  expect(ariaModal, 'Dialog must set aria-modal="true"').toBe('true')

  if (options?.titlePattern) {
    const dialogText = await dialog.innerText()
    expect(dialogText).toMatch(options.titlePattern)
  }

  const closeBtn = dialog
    .locator('button[aria-label*="close" i], button[title*="close" i], button:has-text("Close")')
    .first()
  await closeBtn.waitFor({ state: 'visible', timeout: ASSERT_TIMEOUT_MS })

  if (options?.checkTopRightClose !== false) {
    const dialogBox = await dialog.boundingBox()
    const closeBox = await closeBtn.boundingBox()
    expect(dialogBox, 'Dialog must have a bounding box').not.toBeNull()
    expect(closeBox, 'Close button must have a bounding box').not.toBeNull()
    if (dialogBox && closeBox) {
      const closeCenterX = closeBox.x + closeBox.width / 2
      expect(
        closeCenterX,
        `Close button X (${closeCenterX}) should be in right half of dialog (${dialogBox.x}..${dialogBox.x + dialogBox.width})`,
      ).toBeGreaterThanOrEqual(dialogBox.x + dialogBox.width * 0.5)
      expect(
        closeBox.y,
        `Close button Y (${closeBox.y}) should be near dialog top header (${dialogBox.y})`,
      ).toBeLessThanOrEqual(dialogBox.y + 110)
    }
  }

  return dialog
}

export async function assertClosedDialog(page: Page): Promise<void> {
  await page
    .waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 0, undefined, {
      timeout: ASSERT_TIMEOUT_MS,
    })
    .catch(() => {})
  const count = await page.locator('[role="dialog"]:visible').count()
  expect(count, 'Expected all dialogs to be closed').toBe(0)
}

export async function assertNoAdminLinksInAppNav(page: Page): Promise<void> {
  const navCheck = await page.evaluate(() => {
    const navEls = [...document.querySelectorAll('nav, aside')]
    const hrefs = navEls.flatMap((n) =>
      [...n.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? ''),
    )
    const texts = navEls.map((n) => (n as HTMLElement).innerText).join('\n')
    return { hrefs, texts }
  })

  expect(navCheck.hrefs.some((h) => h.startsWith('/admin'))).toBe(false)
  expect(navCheck.texts).not.toMatch(/AI Providers|Agents & Prompts|Admin & AI Harness/i)
}

export async function assertNoSolidifierJargon(page: Page): Promise<void> {
  const bodyText = await page.evaluate(() => document.body.innerText)
  expect(bodyText).not.toMatch(/Async AI Solidify|Log Solidifier|Solidifier Queue|AI Solidifier|\bsolidifying\b/i)
}

/**
 * Reads selectable option labels from a picker (supporting bits-ui Select `[role="combobox"]`
 * popover listboxes as well as native `<select>` elements).
 */
export async function readPickerOptions(page: Page, trigger: Locator): Promise<string[]> {
  await trigger.waitFor({ state: 'visible', timeout: ASSERT_TIMEOUT_MS })
  const tagName = await trigger.evaluate((el) => el.tagName.toLowerCase())

  if (tagName === 'select') {
    return trigger.evaluate((el) =>
      [...(el as HTMLSelectElement).options].map((o) => o.textContent?.trim() ?? ''),
    )
  }

  await trigger.click()
  const listbox = page.locator('[role="listbox"]').last()
  await listbox.waitFor({ state: 'visible', timeout: ASSERT_TIMEOUT_MS })
  const options = await listbox.locator('[role="option"]').allInnerTexts()
  await page.keyboard.press('Escape')
  return options.map((s) => s.trim()).filter(Boolean)
}
