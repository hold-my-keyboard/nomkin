import type { ContentAddResult, ContentMessage, WalmartPayloadItem } from './shared'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isVisible(el: HTMLElement | null): el is HTMLElement {
  if (!el) return false
  const style = window.getComputedStyle(el)
  if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

/**
 * Detects whether Walmart is presenting a human verification / CAPTCHA gate.
 * Strictly passive detection only — NEVER touches, clicks, or bypasses verification widgets.
 */
function detectHumanVerification(): string | null {
  const path = window.location.pathname.toLowerCase()
  const title = (document.title || '').toLowerCase()
  const bodyText = (document.body?.innerText || '').slice(0, 1500).toLowerCase()

  if (
    path.includes('/blocked') ||
    title.includes('robot or human') ||
    title.includes('verify your identity') ||
    document.querySelector('#px-captcha, [id*="captcha" i], iframe[src*="captcha" i], iframe[title*="human" i]')
  ) {
    return 'Walmart asked for human verification ("Robot or human?"). Complete it in your browser tab, then click Resume.'
  }

  if (bodyText.includes('robot or human?') || bodyText.includes('activate and hold the button to confirm')) {
    return 'Walmart requested human verification. Complete it directly in your browser tab, then click Resume.'
  }

  return null
}

/**
 * Detects whether Walmart redirected to or opened a sign-in flow.
 */
function detectSignInRequired(): string | null {
  const path = window.location.pathname.toLowerCase()
  if (path.startsWith('/account/login') || path.startsWith('/account/signup')) {
    return 'Walmart redirected to Sign In. Sign into your Walmart account in this tab, then click Resume.'
  }

  const signInHeading = Array.from(document.querySelectorAll('h1, h2')).find((el) =>
    /sign in to your walmart account/i.test(el.textContent || ''),
  )
  if (signInHeading && isVisible(signInHeading as HTMLElement)) {
    return 'Walmart prompted for account sign-in. Sign in directly in this tab, then click Resume.'
  }

  return null
}

function isSponsoredElement(el: HTMLElement): boolean {
  const sponsoredAncestor = el.closest(
    '[data-testid*="sponsored" i], [data-automation-id*="sponsored" i], [aria-label*="sponsored" i], [data-testid*="carousel" i], .sponsored-product',
  )
  if (sponsoredAncestor) return true
  const card = el.closest('[data-item-id], [role="group"], li, article')
  if (card) {
    const badges = card.querySelectorAll('span, div')
    for (const node of Array.from(badges)) {
      if ((node.textContent || '').trim().toLowerCase() === 'sponsored') {
        return true
      }
    }
  }
  return false
}

function findAddToCartButton(): HTMLButtonElement | null {
  // 1. Walmart's standard automation IDs on /ip/ product pages and organic search cards (skip Sponsored ads)
  const directSelectors = [
    'button[data-automation-id="add-to-cart"]',
    'button[data-tl-id="ProductPrimaryCTA-cta_add_to_cart_button"]',
    'button[aria-label*="Add to cart" i]',
  ]

  for (const selector of directSelectors) {
    const candidates = Array.from(document.querySelectorAll<HTMLButtonElement>(selector))
    const match = candidates.find((btn) => !btn.disabled && isVisible(btn) && !isSponsoredElement(btn))
    if (match) return match
  }

  // 2. Semantic visible button text fallback ("Add to cart" or "+ Add")
  const allButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
  return (
    allButtons.find((btn) => {
      if (btn.disabled || !isVisible(btn) || isSponsoredElement(btn)) return false
      const label = (btn.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()
      return label === 'add to cart' || label === '+ add' || label === 'add'
    }) ?? null
  )
}

function findIncreaseQuantityButton(): HTMLButtonElement | null {
  const selectors = [
    'button[aria-label*="Increase quantity" i]',
    'button[data-automation-id="increase-qty"]',
    'button[aria-label*="Add one more" i]',
  ]
  for (const selector of selectors) {
    const candidates = Array.from(document.querySelectorAll<HTMLButtonElement>(selector))
    const match = candidates.find((btn) => !btn.disabled && isVisible(btn))
    if (match) return match
  }
  return null
}

function isOutOfStockPage(): boolean {
  if (!window.location.pathname.startsWith('/ip/')) return false
  const text = (document.body?.innerText || '').slice(0, 3500)
  return /\bout of stock\b/i.test(text) && !findAddToCartButton()
}

async function waitForAddButton(timeoutMs = 6500): Promise<HTMLButtonElement | null> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (detectHumanVerification() || detectSignInRequired()) return null
    const btn = findAddToCartButton()
    if (btn) return btn
    await sleep(300)
  }
  return null
}

async function addItemOnCurrentPage(item: WalmartPayloadItem): Promise<ContentAddResult> {
  const verificationReason = detectHumanVerification()
  if (verificationReason) {
    return { status: 'needs_verification', reason: verificationReason }
  }

  const signInReason = detectSignInRequired()
  if (signInReason) {
    return { status: 'needs_signin', reason: signInReason }
  }

  const addButton = await waitForAddButton()

  // Re-check gates after wait in case modal appeared during hydration
  const postVerify = detectHumanVerification()
  if (postVerify) return { status: 'needs_verification', reason: postVerify }
  const postSignIn = detectSignInRequired()
  if (postSignIn) return { status: 'needs_signin', reason: postSignIn }

  if (!addButton) {
    if (isOutOfStockPage()) {
      return { status: 'out_of_stock', reason: 'Item appears out of stock for your selected Walmart store.' }
    }
    return {
      status: 'needs_action',
      reason: window.location.pathname.startsWith('/search')
        ? 'Multiple options on search page — add your preferred size/brand manually.'
        : 'Add to cart button not found (item may require flavor/size selection).',
    }
  }

  addButton.scrollIntoView({ behavior: 'smooth', block: 'center' })
  await sleep(180)
  addButton.click()

  let addedQuantity = 1
  const targetQty = Math.max(1, Math.min(20, Math.round(item.quantity || 1)))

  if (targetQty > 1) {
    // Wait for Walmart's quantity stepper to appear after initial Add click
    await sleep(650)
    for (let i = 1; i < targetQty; i++) {
      if (detectHumanVerification()) {
        return {
          status: 'needs_verification',
          addedQuantity,
          reason: 'Walmart requested human verification while updating quantity.',
        }
      }
      const incBtn = findIncreaseQuantityButton()
      if (!incBtn) break
      incBtn.click()
      addedQuantity += 1
      await sleep(380)
    }
  } else {
    await sleep(500)
  }

  // Final check if clicking Add triggered a sign-in modal
  const afterSignIn = detectSignInRequired()
  if (afterSignIn) {
    return { status: 'needs_signin', reason: afterSignIn }
  }

  return {
    status: 'added',
    addedQuantity,
    reason:
      addedQuantity < targetQty
        ? `Added ${addedQuantity}/${targetQty} — adjust final count in cart`
        : `Added ×${addedQuantity} in your Walmart tab`,
  }
}

chrome.runtime.onMessage.addListener((rawMsg, _sender, sendResponse) => {
  const msg = rawMsg as ContentMessage | undefined
  if (!msg || msg.type !== 'WALMART_ADD_ITEM') return false

  void addItemOnCurrentPage(msg.item)
    .then((result) => sendResponse(result))
    .catch((err) =>
      sendResponse({
        status: 'failed',
        reason: err instanceof Error ? err.message : 'Unexpected error on Walmart page',
      } satisfies ContentAddResult),
    )

  return true
})
