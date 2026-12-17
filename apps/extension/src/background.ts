import {
  isSafeWalmartUrl,
  resolveWalmartItemUrl,
  STORAGE_KEYS,
  WALMART_CART_URL,
  type BackgroundMessage,
  type CartLoadJobState,
  type ContentAddResult,
  type ContentMessage,
  type TrackedCartItem,
  type WalmartPayloadItem,
} from './shared'

const CART_RESUME_ALARM = 'nomkin-walmart-cart-resume'
let processingLoopActive = false
let cancelRequested = false
let ensureTabPromise: Promise<chrome.tabs.Tab> | null = null

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function scheduleCartResumeAlarm(delayMs = 1500): void {
  try {
    chrome.alarms.create(CART_RESUME_ALARM, { when: Date.now() + delayMs })
  } catch {
    // ignore if alarms API unavailable in test harness
  }
}

async function readJobState(): Promise<CartLoadJobState | null> {
  const stored = await chrome.storage.local.get<Record<string, CartLoadJobState | undefined>>(STORAGE_KEYS.jobState)
  return stored[STORAGE_KEYS.jobState] ?? null
}

async function saveJobState(state: CartLoadJobState): Promise<void> {
  state.updatedAt = Date.now()
  await chrome.storage.local.set({ [STORAGE_KEYS.jobState]: state })
}

async function ensureWalmartTab(preferredTabId?: number | null): Promise<chrome.tabs.Tab> {
  if (ensureTabPromise) return ensureTabPromise
  ensureTabPromise = (async () => {
    if (typeof preferredTabId === 'number') {
      try {
        const existing = await chrome.tabs.get(preferredTabId)
        if (existing.id != null) {
          await chrome.tabs.update(existing.id, { active: true })
          if (existing.windowId != null) {
            await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {})
          }
          return existing
        }
      } catch {
        // Tab was closed; fall through
      }
    }

    const walmartTabs = await chrome.tabs.query({ url: 'https://www.walmart.com/*' })
    const reusable = walmartTabs.find((t) => t.id != null)
    if (reusable && reusable.id != null) {
      await chrome.tabs.update(reusable.id, { active: true })
      if (reusable.windowId != null) {
        await chrome.windows.update(reusable.windowId, { focused: true }).catch(() => {})
      }
      return reusable
    }

    return await chrome.tabs.create({ url: 'https://www.walmart.com/', active: true })
  })().finally(() => {
    ensureTabPromise = null
  })
  return ensureTabPromise
}

function waitForTabComplete(tabId: number, timeoutMs = 25000): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      chrome.tabs.onUpdated.removeListener(onUpdated)
      resolve()
    }

    const onUpdated = (updatedId: number, changeInfo: chrome.tabs.TabChangeInfo) => {
      if (updatedId === tabId && changeInfo.status === 'complete') {
        done()
      }
    }

    const timer = setTimeout(done, timeoutMs)
    chrome.tabs.onUpdated.addListener(onUpdated)

    void chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (tab.status === 'complete') done()
      })
      .catch(done)
  })
}

async function sendAddMessageWithRetry(tabId: number, item: WalmartPayloadItem): Promise<ContentAddResult> {
  const msg: ContentMessage = { type: 'WALMART_ADD_ITEM', item }
  let lastError = 'Content script did not respond'

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await chrome.tabs.sendMessage<ContentMessage, ContentAddResult>(tabId, msg)
      if (res && typeof res.status === 'string') {
        return res
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
    await sleep(600)
  }

  return { status: 'failed', reason: lastError }
}

async function runJobLoop(): Promise<void> {
  if (processingLoopActive) return
  processingLoopActive = true
  cancelRequested = false

  try {
    while (!cancelRequested) {
      const state = await readJobState()
      if (!state || state.status !== 'running') break

      const idx = state.currentIndex
      if (idx >= state.items.length) {
        const addedCount = state.items.filter((i) => i.status === 'added').length
        const needsCheck = state.items.filter((i) => i.status === 'needs_action' || i.status === 'failed').length
        state.status = 'completed'
        state.message =
          needsCheck > 0
            ? `Finished: ${addedCount} added, ${needsCheck} need a quick check. Opening Walmart cart...`
            : `All ${addedCount} item${addedCount === 1 ? '' : 's'} added! Review substitutions & pick your pickup/delivery slot.`
        await saveJobState(state)

        // Leave user on Walmart cart to review substitutions & choose pickup/delivery slot
        if (state.tabId != null) {
          await chrome.tabs.update(state.tabId, { url: WALMART_CART_URL, active: true }).catch(async () => {
            await chrome.tabs.create({ url: WALMART_CART_URL, active: true })
          })
        }
        break
      }

      const item = state.items[idx]!
      const targetUrl = resolveWalmartItemUrl(item)
      if (!isSafeWalmartUrl(targetUrl)) {
        item.status = 'failed'
        item.note = 'Rejected non-Walmart URL'
        state.currentIndex = idx + 1
        await saveJobState(state)
        continue
      }

      const tab = await ensureWalmartTab(state.tabId)
      if (tab.id == null) {
        state.status = 'error'
        state.message = 'Could not open a Walmart.com browser tab.'
        await saveJobState(state)
        break
      }
      state.tabId = tab.id

      item.status = 'navigating'
      item.note = 'Opening Walmart item page...'
      state.message = `Opening ${idx + 1}/${state.items.length}: ${item.name}`
      await saveJobState(state)

      await chrome.tabs.update(tab.id, { url: targetUrl, active: true })
      await waitForTabComplete(tab.id)
      // Allow React hydration inside Walmart page to settle
      await sleep(900)

      if (cancelRequested) break

      item.status = 'adding'
      item.note = `Adding ×${item.quantity} to your Walmart cart...`
      state.message = `Adding ${idx + 1}/${state.items.length}: ${item.name}`
      await saveJobState(state)

      const result = await sendAddMessageWithRetry(tab.id, item)

      if (cancelRequested) break

      if (result.status === 'needs_signin') {
        item.status = 'pending'
        item.note = result.reason ?? 'Sign in required'
        state.status = 'paused_auth'
        state.message = result.reason ?? 'Walmart requires sign-in. Sign in on the open tab, then click Resume.'
        await saveJobState(state)
        break
      }

      if (result.status === 'needs_verification') {
        item.status = 'pending'
        item.note = result.reason ?? 'Verification required'
        state.status = 'paused_verification'
        state.message =
          result.reason ?? 'Walmart requested human verification. Complete it in your tab, then click Resume.'
        await saveJobState(state)
        break
      }

      if (result.status === 'added') {
        item.status = 'added'
        item.addedQuantity = result.addedQuantity ?? item.quantity
        item.note = result.reason ?? `Added ×${item.addedQuantity} to cart`
      } else if (result.status === 'out_of_stock' || result.status === 'needs_action') {
        item.status = 'needs_action'
        item.note = result.reason ?? 'Could not auto-add; check manually on Walmart'
      } else {
        item.status = 'failed'
        item.note = result.reason ?? 'Failed to interact with page'
      }

      state.currentIndex = idx + 1
      await saveJobState(state)

      // Schedule MV3 alarm backup so sleeping service workers resume deterministically
      scheduleCartResumeAlarm(1500)
      await sleep(800)
    }
  } finally {
    processingLoopActive = false
    await chrome.alarms.clear(CART_RESUME_ALARM).catch(() => {})
  }
}

async function handleMessage(msg: BackgroundMessage): Promise<unknown> {
  switch (msg.type) {
    case 'GET_JOB_STATE': {
      return await readJobState()
    }

    case 'START_CART_LOAD': {
      cancelRequested = false
      const trackedItems: TrackedCartItem[] = msg.items.map((item) => ({
        ...item,
        targetUrl: resolveWalmartItemUrl(item),
        status: 'pending',
      }))
      const tab = await ensureWalmartTab(null)
      const state: CartLoadJobState = {
        status: 'running',
        tabId: tab.id ?? null,
        listId: msg.listId,
        listTitle: msg.listTitle,
        currentIndex: 0,
        items: trackedItems,
        message: `Starting cart load for ${trackedItems.length} Walmart item${trackedItems.length === 1 ? '' : 's'}...`,
        updatedAt: Date.now(),
      }
      await saveJobState(state)
      void runJobLoop()
      return state
    }

    case 'RESUME_CART_LOAD': {
      const state = await readJobState()
      if (!state) return null
      cancelRequested = false
      state.status = 'running'
      state.message = 'Resuming cart load...'
      await saveJobState(state)
      void runJobLoop()
      return state
    }

    case 'SKIP_CURRENT_ITEM': {
      const state = await readJobState()
      if (!state) return null
      const cur = state.items[state.currentIndex]
      if (cur) {
        cur.status = 'skipped'
        cur.note = 'Skipped by user'
        state.currentIndex += 1
      }
      cancelRequested = false
      state.status = 'running'
      state.message = 'Skipped item; continuing...'
      await saveJobState(state)
      void runJobLoop()
      return state
    }

    case 'CANCEL_CART_LOAD': {
      cancelRequested = true
      const state = await readJobState()
      if (!state) return null
      state.status = 'cancelled'
      state.message = 'Cart loading cancelled by user.'
      await saveJobState(state)
      return state
    }

    case 'FOCUS_WALMART_TAB': {
      const state = await readJobState()
      await ensureWalmartTab(state?.tabId)
      return { ok: true }
    }

    case 'OPEN_WALMART_CART': {
      const state = await readJobState()
      const tab = await ensureWalmartTab(state?.tabId)
      if (tab.id != null) {
        await chrome.tabs.update(tab.id, { url: WALMART_CART_URL, active: true })
      }
      return { ok: true }
    }
  }
}

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm.name === CART_RESUME_ALARM) {
    void runJobLoop()
  }
})

chrome.runtime.onMessage.addListener((rawMsg, _sender, sendResponse) => {
  const msg = rawMsg as BackgroundMessage | undefined
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return false
  void handleMessage(msg)
    .then((res) => sendResponse(res))
    .catch((err) => sendResponse({ error: err instanceof Error ? err.message : String(err) }))
  return true
})
