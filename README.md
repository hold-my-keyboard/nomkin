<p align="center">
  <img src="apps/web/static/brand/nomkin-icon.png" alt="Nomkin mascot" width="128" height="128" />
</p>

<h1 align="center">Nomkin</h1>

<p align="center">
  <strong>Self-hosted, AI-powered Family Nutrition, Shared Cookbooks &amp; Smart Meal Platform</strong><br />
  Built with Bun, SvelteKit, Svelte 5, Tailwind CSS v4, PostgreSQL 16, Meilisearch, and a native Android companion app with 1-tap OTA updates.
</p>

---

## Highlights

- **Smart Meal Decomposition & Food Logging:** Speak or type natural meals — Nomkin researches real nutrition labels, splits meals vs. drinks into atomic product cards, and computes exact serving macros.
- **Family & Global Cookbooks + Wiki:** Collaborative household cookbooks, versioned recipe wiki edits with revision rollback, copy-on-promote deduplication, 5-layer recipe URL import, and AI Recipe Hunter.
- **Local Store Discovery & Haul Splitting:** Discover grocery stores and markets inside your map region, match recipe ingredients to local products, and split shopping lists by store.
- **Clinical Goals & Gamified Themes:** Medically backed calorie & macro targets (Mifflin-St Jeor, Katch-McArdle, ISSN lean-mass protein, NASEM pediatric EER) plus 12 retro-modern gamified Light & Dark worlds synced per account.
- **Native Android App + 1-Tap Self-Updater:** Built straight into the Docker image and served from `/download` with built-in SHA-256 verified over-the-air updates.

## Workspace Structure

```text
nomkin/
├── compose.yml                 # Local Docker stack (Postgres 16, Meilisearch, SearXNG)
├── docker/compose.homelab.yml  # Self-hosted Traefik + shared Postgres 16 overlay
├── apps/
│   ├── web/                    # Desktop workspace, Cookbooks & Wiki, Mobile UI (/m), REST/SSE APIs
│   ├── mobile/                 # Native Android WebView app + built-in 1-tap OTA self-updater
│   ├── agents/                 # Multi-agent AI harness (meal decomposition, product/recipe research, canonicalization)
│   ├── browser/                # Isolated session-based Playwright headless Chromium service
│   └── extension/              # Manifest V3 Chrome/Firefox shopping cart companion extension
└── packages/
    ├── ui/                     # Modular Svelte 5 + Tailwind v4 UI kit, gamified retro-modern themes, Monaco, VoiceInput
    ├── ai/                     # Multi-lane AI provider registry (Chat/Vision, Decision, STT, Voice) + AES-256-GCM vault
    ├── db/                     # Drizzle ORM PostgreSQL 16 schema, 3-phase migrations & Meilisearch sync
    ├── crawler/                # SSRF-safe HTTP/DNS crawler, Kagi API, SearXNG, 5-layer Schema.org recipe extractor
    ├── domain/                 # Clinical nutrition math, meal rollups, fingerprinting
    ├── nutrition/              # OpenNutrition 300k+ streaming TSV importer, USDA FDC, Open Food Facts, clinical RAG KB
    └── stores/                 # Geo-boundary store discovery, seasonal produce calendar, Approved Stores haul splitter
```

## Quickstart (Local Dev)

1. Copy environment variables:
   ```bash
   cp .env.example .env
   ```
2. Start PostgreSQL 16, Meilisearch, and SearXNG:
   ```bash
   bun run db:up
   bun run db:push
   ```
3. Run all services (`web` on `:5173`, `agents` on `:4100`, `browser` on `:4200`):
   ```bash
   bun run dev
   ```
4. Open:
   - **Desktop Workspace:** `http://localhost:5173/`
   - **Mobile Companion UI:** `http://localhost:5173/m`
   - **Android APK Download:** `http://localhost:5173/download`

## Optional: Bulk-Import the OpenNutrition 300k+ Dataset

Download the ODbL dataset TSV from `https://www.opennutrition.app/download` and import directly into PostgreSQL + Meilisearch:

```bash
bun run nutrition:import /path/to/opennutrition_foods.tsv
```

## Optional: Load the Walmart Cart Companion Extension

```bash
bun run --cwd apps/extension build
```

Load `apps/extension/dist` as an unpacked extension in Chrome/Edge (`chrome://extensions` → Developer mode → Load unpacked).

## Verification

```bash
bun run check   # TypeScript + SvelteKit svelte-check across all packages & apps
bun run test    # Unit & integration tests across all packages & apps
bun run build   # Production @sveltejs/adapter-bun build
```

## License

Licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)** — see [LICENSE](./LICENSE). You are free to self-host, inspect, and modify Nomkin; any modified network/hosted version must also share its source code under AGPL-3.0.
