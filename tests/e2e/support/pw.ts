import pw from '../../../apps/browser/node_modules/playwright/index.js'

export const chromium = pw.chromium
export const devices = pw.devices
export const errors = pw.errors
export const request = pw.request

export type Browser = import('../../../apps/browser/node_modules/playwright/index.js').Browser
export type BrowserContext = import('../../../apps/browser/node_modules/playwright/index.js').BrowserContext
export type Page = import('../../../apps/browser/node_modules/playwright/index.js').Page
export type Locator = import('../../../apps/browser/node_modules/playwright/index.js').Locator
export type ConsoleMessage = import('../../../apps/browser/node_modules/playwright/index.js').ConsoleMessage
export type Response = import('../../../apps/browser/node_modules/playwright/index.js').Response
export type Request = import('../../../apps/browser/node_modules/playwright/index.js').Request
export type Route = import('../../../apps/browser/node_modules/playwright/index.js').Route
