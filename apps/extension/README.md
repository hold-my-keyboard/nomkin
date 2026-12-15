# Nomkin — Walmart Cart Companion Extension (Manifest V3)

A lightweight, privacy-first Manifest V3 browser extension for **Chrome**, **Edge**, and **Firefox** that loads your Walmart-assigned Nomkin shopping list directly into your own signed-in `walmart.com` pickup/delivery cart.

## Design & Safety Guarantees

- **Zero credential sharing:** Your Walmart credentials never touch Nomkin or any backend server. The extension acts strictly inside your own authenticated `walmart.com` browser tab.
- **Strictly user-triggered:** Nothing runs passively on Walmart.com. Cart loading begins only when you click **Open & Load Walmart Cart** in the extension popup.
- **Clean pause on sign-in or verification:** If Walmart asks you to sign in or complete a human verification check, the extension immediately pauses and focuses your Walmart tab so you can complete it directly, then click **Resume** (or **Skip Item** / **Cancel**).
- **Review in cart:** When done, the extension opens `https://www.walmart.com/cart` so you can review substitutions, quantities, and choose your pickup or delivery time slot.

---

## Build

From the repository root:

```bash
bun run --cwd apps/extension build
```

This bundles `popup.js`, `background.js`, `content-walmart.js`, copies `manifest.json`, `popup.html`, `popup.css`, and copies the Nomkin icons into `apps/extension/dist/`.

---

## Install (Load Unpacked)

### Google Chrome / Brave / Chromium
1. Open `chrome://extensions`
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select the directory: `apps/extension/dist`
5. Pin **Nomkin — Walmart Cart Companion** to your toolbar.

### Microsoft Edge
1. Open `edge://extensions`
2. Enable **Developer mode** (left sidebar toggle).
3. Click **Load unpacked**.
4. Select `apps/extension/dist`.

### Mozilla Firefox (Temporary Add-on)
1. Open `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on...**
3. Select `apps/extension/dist/manifest.json`.

---

## Usage

1. Sign into **Nomkin** (e.g., `http://localhost:5173` or `https://nomkin.example.com`) and sign into **Walmart.com** in your browser.
2. Click the **Nomkin** extension icon in your toolbar.
3. Enter your **Nomkin App URL** (defaults to `http://localhost:5173`).
4. Click **Find Lists** to auto-detect your active shopping list, or paste a Shopping List ID and click **Fetch**.
5. Review and toggle any Walmart-assigned items you want to include.
6. Click **Open & Load Walmart Cart** and watch live per-item progress.
7. When finished, review your cart on `walmart.com/cart` and choose your pickup/delivery window!
