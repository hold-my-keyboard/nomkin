import {
  DEFAULT_CONFIG,
  formatCents,
  normalizeAppUrl,
  normalizeExtensionPayload,
  STORAGE_KEYS,
  type BackgroundMessage,
  type CartLoadJobState,
  type ExtensionConfig,
  type ItemProgressStatus,
  type NormalizedExtensionPayload,
} from './shared'

const appUrlInput = document.getElementById('app-url') as HTMLInputElement
const listIdInput = document.getElementById('list-id') as HTMLInputElement
const detectedListsSelect = document.getElementById('detected-lists') as HTMLSelectElement
const detectListsBtn = document.getElementById('detect-lists-btn') as HTMLButtonElement
const fetchPayloadBtn = document.getElementById('fetch-payload-btn') as HTMLButtonElement
const configStatusEl = document.getElementById('config-status') as HTMLParagraphElement
const openCartBtn = document.getElementById('open-cart-btn') as HTMLButtonElement

const payloadPanel = document.getElementById('payload-panel') as HTMLElement
const payloadTitleEl = document.getElementById('payload-title') as HTMLElement
const payloadMetaEl = document.getElementById('payload-meta') as HTMLElement
const payloadItemsEl = document.getElementById('payload-items') as HTMLUListElement
const toggleAllBtn = document.getElementById('toggle-all-btn') as HTMLButtonElement
const selectedSubtotalEl = document.getElementById('selected-subtotal') as HTMLElement
const startLoadBtn = document.getElementById('start-load-btn') as HTMLButtonElement

const jobPanel = document.getElementById('job-panel') as HTMLElement
const jobTitleEl = document.getElementById('job-title') as HTMLElement
const jobMessageEl = document.getElementById('job-message') as HTMLElement
const jobBadgeEl = document.getElementById('job-badge') as HTMLElement
const jobProgressBarEl = document.getElementById('job-progress-bar') as HTMLElement
const pauseBannerEl = document.getElementById('pause-banner') as HTMLElement
const pauseTextEl = document.getElementById('pause-text') as HTMLElement
const focusTabBtn = document.getElementById('focus-tab-btn') as HTMLButtonElement
const resumeJobBtn = document.getElementById('resume-job-btn') as HTMLButtonElement
const skipItemBtn = document.getElementById('skip-item-btn') as HTMLButtonElement
const jobItemsEl = document.getElementById('job-items') as HTMLUListElement
const cancelJobBtn = document.getElementById('cancel-job-btn') as HTMLButtonElement
const viewCartBtn = document.getElementById('view-cart-btn') as HTMLButtonElement
const resetJobBtn = document.getElementById('reset-job-btn') as HTMLButtonElement

let currentPayload: NormalizedExtensionPayload | null = null
let selectedIds = new Set<string>()
let currentJob: CartLoadJobState | null = null

function showConfigStatus(message: string, tone: 'neutral' | 'error' | 'success' = 'neutral') {
  configStatusEl.textContent = message
  configStatusEl.className = `status-note ${tone === 'neutral' ? '' : tone}`
  configStatusEl.classList.remove('hidden')
}

async function saveConfig(): Promise<ExtensionConfig> {
  const cfg: ExtensionConfig = {
    appUrl: normalizeAppUrl(appUrlInput.value),
    listId: listIdInput.value.trim(),
  }
  appUrlInput.value = cfg.appUrl
  await chrome.storage.local.set({ [STORAGE_KEYS.config]: cfg })
  return cfg
}

async function loadConfig(): Promise<ExtensionConfig> {
  const stored = await chrome.storage.local.get<Record<string, ExtensionConfig | undefined>>(STORAGE_KEYS.config)
  const cfg = stored[STORAGE_KEYS.config] ?? DEFAULT_CONFIG
  appUrlInput.value = cfg.appUrl || DEFAULT_CONFIG.appUrl
  listIdInput.value = cfg.listId || ''
  return cfg
}

function sendBg<T = unknown>(msg: BackgroundMessage): Promise<T> {
  return chrome.runtime.sendMessage<BackgroundMessage, T>(msg)
}

async function detectShoppingLists() {
  const cfg = await saveConfig()
  detectListsBtn.disabled = true
  showConfigStatus('Checking Nomkin for active shopping lists...')
  try {
    const res = await fetch(`${cfg.appUrl}/api/shopping-lists`, {
      credentials: 'include',
    })
    if (!res.ok) {
      throw new Error(res.status === 401 ? 'Sign into Nomkin in a browser tab first, or paste a List ID.' : `HTTP ${res.status}`)
    }
    const json = (await res.json()) as { lists?: Array<{ id: string; title: string; status?: string }> }
    const lists = Array.isArray(json.lists) ? json.lists : []
    if (lists.length === 0) {
      showConfigStatus('No shopping lists found yet. Create one in Nomkin.', 'error')
      detectedListsSelect.classList.add('hidden')
      return
    }
    detectedListsSelect.innerHTML = ''
    for (const list of lists) {
      const opt = document.createElement('option')
      opt.value = list.id
      opt.textContent = `${list.title}${list.status === 'active' ? ' (Active)' : ''}`
      detectedListsSelect.appendChild(opt)
    }
    detectedListsSelect.classList.remove('hidden')
    const first = lists.find((l) => l.status === 'active') ?? lists[0]!
    listIdInput.value = first.id
    detectedListsSelect.value = first.id
    await saveConfig()
    showConfigStatus(`Found ${lists.length} list${lists.length === 1 ? '' : 's'}. Loading Walmart items...`, 'success')
    await fetchExtensionPayload()
  } catch (err) {
    showConfigStatus(err instanceof Error ? err.message : 'Could not reach Nomkin app URL.', 'error')
  } finally {
    detectListsBtn.disabled = false
  }
}

async function fetchExtensionPayload() {
  const cfg = await saveConfig()
  if (!cfg.listId) {
    showConfigStatus('Enter a Shopping List ID or click "Find Lists".', 'error')
    return
  }

  fetchPayloadBtn.disabled = true
  showConfigStatus(`Fetching /api/shopping-lists/${cfg.listId}/extension-payload...`)

  try {
    const url = `${cfg.appUrl}/api/shopping-lists/${encodeURIComponent(cfg.listId)}/extension-payload`
    const res = await fetch(url, { credentials: 'include' })
    const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!res.ok || !raw) {
      const errText = (typeof raw?.error === 'string' ? raw.error : null) ?? `HTTP ${res.status}`
      throw new Error(errText)
    }

    currentPayload = normalizeExtensionPayload(raw, cfg.listId)
    selectedIds = new Set(currentPayload.items.filter((i) => !i.checked).map((i) => i.id))
    if (selectedIds.size === 0) {
      selectedIds = new Set(currentPayload.items.map((i) => i.id))
    }

    showConfigStatus(
      `Loaded ${currentPayload.items.length} Walmart item${currentPayload.items.length === 1 ? '' : 's'} from "${currentPayload.listTitle}".`,
      'success',
    )
    renderPayload()
  } catch (err) {
    showConfigStatus(err instanceof Error ? err.message : 'Failed to load shopping list payload.', 'error')
  } finally {
    fetchPayloadBtn.disabled = false
  }
}

function renderPayload() {
  if (!currentPayload) {
    payloadPanel.classList.add('hidden')
    return
  }
  const hasActiveJob = currentJob && currentJob.status !== 'idle'
  if (hasActiveJob) {
    payloadPanel.classList.add('hidden')
    return
  }

  payloadPanel.classList.remove('hidden')
  payloadTitleEl.textContent = currentPayload.listTitle
  payloadMetaEl.textContent = `${currentPayload.items.length} Walmart items · ${selectedIds.size} selected`

  payloadItemsEl.innerHTML = ''

  if (currentPayload.items.length === 0) {
    const empty = document.createElement('li')
    empty.className = 'status-note'
    empty.textContent = 'No Walmart-assigned items in this shopping list yet.'
    payloadItemsEl.appendChild(empty)
  }

  let subtotalCents = 0

  for (const item of currentPayload.items) {
    const isSelected = selectedIds.has(item.id)
    const lineCents = item.estimatedPriceCents != null ? item.estimatedPriceCents * item.quantity : null
    if (isSelected && lineCents != null) subtotalCents += lineCents

    const li = document.createElement('li')
    li.className = 'item-row'

    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.checked = isSelected
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selectedIds.add(item.id)
      else selectedIds.delete(item.id)
      renderPayload()
    })

    const main = document.createElement('div')
    main.className = 'item-main'

    const nameEl = document.createElement('div')
    nameEl.className = 'item-name'
    nameEl.textContent = item.name

    const subEl = document.createElement('div')
    subEl.className = 'item-sub'
    const qtySpan = document.createElement('span')
    qtySpan.textContent = `Qty ${item.quantity} ${item.unit}`
    const modeSpan = document.createElement('span')
    modeSpan.textContent = item.storeSku || item.targetUrl.includes('/ip/') ? 'Direct item' : 'Walmart search'
    subEl.append(qtySpan, modeSpan)
    if (item.aisle) {
      const aisleSpan = document.createElement('span')
      aisleSpan.textContent = item.aisle
      subEl.append(aisleSpan)
    }

    main.append(nameEl, subEl)

    const priceEl = document.createElement('span')
    priceEl.className = 'item-price'
    priceEl.textContent = formatCents(lineCents)

    li.append(checkbox, main, priceEl)
    payloadItemsEl.appendChild(li)
  }

  selectedSubtotalEl.textContent = formatCents(subtotalCents)
  startLoadBtn.disabled = selectedIds.size === 0
  startLoadBtn.textContent =
    selectedIds.size > 0
      ? `Open & Load Walmart Cart (${selectedIds.size})`
      : 'Select at least 1 item'
}

function itemBadgeInfo(status: ItemProgressStatus): { label: string; cls: string } {
  switch (status) {
    case 'pending':
      return { label: 'Pending', cls: 'badge-neutral' }
    case 'navigating':
      return { label: 'Opening', cls: 'badge-primary' }
    case 'adding':
      return { label: 'Adding...', cls: 'badge-primary' }
    case 'added':
      return { label: 'In Cart', cls: 'badge-success' }
    case 'needs_action':
      return { label: 'Check Tab', cls: 'badge-warning' }
    case 'skipped':
      return { label: 'Skipped', cls: 'badge-neutral' }
    case 'failed':
      return { label: 'Failed', cls: 'badge-danger' }
  }
}

function renderJobState(job: CartLoadJobState | null) {
  currentJob = job
  if (!job || job.status === 'idle') {
    jobPanel.classList.add('hidden')
    renderPayload()
    return
  }

  payloadPanel.classList.add('hidden')
  jobPanel.classList.remove('hidden')

  jobTitleEl.textContent = job.listTitle || 'Walmart Cart Run'
  jobMessageEl.textContent = job.message

  const doneCount = job.items.filter((i) => i.status === 'added' || i.status === 'skipped' || i.status === 'needs_action' || i.status === 'failed').length
  const pct = job.items.length > 0 ? Math.round((doneCount / job.items.length) * 100) : 0
  jobProgressBarEl.style.width = `${pct}%`

  // Status badge
  const badgeMap: Record<CartLoadJobState['status'], { label: string; cls: string }> = {
    idle: { label: 'Idle', cls: 'badge-neutral' },
    running: { label: `${doneCount}/${job.items.length}`, cls: 'badge-primary' },
    paused_auth: { label: 'Sign-In Required', cls: 'badge-warning' },
    paused_verification: { label: 'Verification', cls: 'badge-warning' },
    completed: { label: 'Done', cls: 'badge-success' },
    cancelled: { label: 'Cancelled', cls: 'badge-neutral' },
    error: { label: 'Error', cls: 'badge-danger' },
  }
  const b = badgeMap[job.status]
  jobBadgeEl.textContent = b.label
  jobBadgeEl.className = `badge ${b.cls}`

  // Pause alert banner (sign-in or human verification)
  if (job.status === 'paused_auth' || job.status === 'paused_verification') {
    pauseBannerEl.classList.remove('hidden')
    pauseTextEl.textContent =
      job.status === 'paused_auth'
        ? 'Walmart asked you to sign in. Complete sign-in directly in your Walmart tab, then click Resume.'
        : 'Walmart requested human verification in your tab. Complete it directly in the visible Walmart tab, then click Resume.'
  } else {
    pauseBannerEl.classList.add('hidden')
  }

  // Per-item progress list
  jobItemsEl.innerHTML = ''
  for (const item of job.items) {
    const li = document.createElement('li')
    li.className = 'item-row'

    const main = document.createElement('div')
    main.className = 'item-main'

    const nameEl = document.createElement('div')
    nameEl.className = 'item-name'
    nameEl.textContent = `${item.name} (×${item.quantity})`

    const subEl = document.createElement('div')
    subEl.className = 'item-sub'
    subEl.textContent = item.note || (item.addedQuantity ? `Added ${item.addedQuantity}` : item.storeSku ? `SKU ${item.storeSku}` : 'Search match')

    main.append(nameEl, subEl)

    const statusBadge = document.createElement('span')
    const info = itemBadgeInfo(item.status)
    statusBadge.className = `badge ${info.cls}`
    statusBadge.textContent = info.label

    li.append(main, statusBadge)
    jobItemsEl.appendChild(li)
  }

  const isRunningOrPaused = job.status === 'running' || job.status === 'paused_auth' || job.status === 'paused_verification'
  cancelJobBtn.classList.toggle('hidden', !isRunningOrPaused)
  viewCartBtn.classList.toggle('hidden', job.status !== 'completed')
  resetJobBtn.classList.toggle('hidden', isRunningOrPaused)
}

// Event bindings
detectListsBtn.addEventListener('click', () => {
  void detectShoppingLists()
})

detectedListsSelect.addEventListener('change', () => {
  listIdInput.value = detectedListsSelect.value
  void fetchExtensionPayload()
})

fetchPayloadBtn.addEventListener('click', () => {
  void fetchExtensionPayload()
})

toggleAllBtn.addEventListener('click', () => {
  if (!currentPayload) return
  if (selectedIds.size === currentPayload.items.length) {
    selectedIds.clear()
  } else {
    selectedIds = new Set(currentPayload.items.map((i) => i.id))
  }
  renderPayload()
})

startLoadBtn.addEventListener('click', async () => {
  if (!currentPayload) return
  const chosen = currentPayload.items.filter((i) => selectedIds.has(i.id))
  if (chosen.length === 0) return
  const state = await sendBg<CartLoadJobState>({
    type: 'START_CART_LOAD',
    listId: currentPayload.listId,
    listTitle: currentPayload.listTitle,
    items: chosen,
  })
  if (state) renderJobState(state)
})

focusTabBtn.addEventListener('click', () => {
  void sendBg({ type: 'FOCUS_WALMART_TAB' })
})

resumeJobBtn.addEventListener('click', async () => {
  const state = await sendBg<CartLoadJobState>({ type: 'RESUME_CART_LOAD' })
  if (state) renderJobState(state)
})

skipItemBtn.addEventListener('click', async () => {
  const state = await sendBg<CartLoadJobState>({ type: 'SKIP_CURRENT_ITEM' })
  if (state) renderJobState(state)
})

cancelJobBtn.addEventListener('click', async () => {
  const state = await sendBg<CartLoadJobState>({ type: 'CANCEL_CART_LOAD' })
  if (state) renderJobState(state)
})

viewCartBtn.addEventListener('click', () => {
  void sendBg({ type: 'OPEN_WALMART_CART' })
})

openCartBtn.addEventListener('click', () => {
  void sendBg({ type: 'OPEN_WALMART_CART' })
})

resetJobBtn.addEventListener('click', async () => {
  await chrome.storage.local.remove(STORAGE_KEYS.jobState)
  renderJobState(null)
})

// React to live progress updates from background service worker
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return
  const jobChange = changes[STORAGE_KEYS.jobState]
  if (jobChange) {
    renderJobState((jobChange.newValue as CartLoadJobState | undefined) ?? null)
  }
})

// Boot popup
async function init() {
  const cfg = await loadConfig()
  const existing = await sendBg<CartLoadJobState | null>({ type: 'GET_JOB_STATE' }).catch(() => null)
  if (existing && existing.status !== 'idle') {
    renderJobState(existing)
  } else if (cfg.listId) {
    await fetchExtensionPayload()
  }
}

void init()
