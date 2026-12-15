# Meal Plan OS — Complete Exacting Master Specification & Swarm Build Plan

> **Location:** `/data/projects/recktek/meal-plan`
> **Scope:** FULL BUILD — zero scope cuts, zero placeholders, full production architecture.
> **Stack:** Bun monorepo (`bun 1.4+`), SvelteKit 3 + Svelte 5 + Tailwind CSS v4, Modular UI Package (`@meal-plan/ui`), Flue (`@flue/runtime` + `@earendil-works/pi-ai`), PostgreSQL 16 + Drizzle ORM, Meilisearch, SearXNG, Kagi API, Isolated Playwright Browser Service, Monaco Editor, Manifest V3 Companion Extension.

---

## 1. Repository & Ownership Map (Parallel Swarm Contract)

| Path | Package / App | Swarm Owner |
| :--- | :--- | :--- |
| `PLAN.md`, `package.json`, `compose.yml`, `docker/*` | Root monorepo & Docker stack (`home.lab` overlay) | Coordinator (Done) |
| `packages/domain` | Pure nutrition, pediatric safety, calibration geometry, unit pricing, NOVA/ingredient flags | Coordinator (Done) |
| `packages/ai` | 4-lane AI provider definitions, tuning/`clampEffort`, 3-layer Markdown doc overlay, AES-256-GCM vault, System-1/STT/TTS clients | Coordinator (Done) |
| `packages/db` | Full Drizzle PG 16 schema + Meilisearch index/sync client | Coordinator (Done) |
| `packages/crawler` | SSRF URL policy, Kagi Search/Extract/Enrich/FastGPT, SearXNG, Browser client, `schema.org` JSON-LD extractors | Coordinator (Done) |
| `packages/nutrition` | OpenNutrition 300k+ TSV streaming importer, USDA FDC, Open Food Facts, curated clinical nutrition RAG KB | Coordinator (Done) |
| `packages/stores` | Geo-radius Haversine math, seasonal produce calendar, Approved Stores haul splitter & deep links | Coordinator (Done) |
| `packages/ui` | Modular Svelte 5 + Tailwind v4 UI kit, ~22 OS-default light/dark themes, Monaco Editor/Diff, VoiceInput, MacroRing, ProductCard | Coordinator (Done, extensible) |
| `apps/browser` | Isolated Playwright headless Chromium session service (`/sessions/:id/{open,read,find}`, SSRF policy, challenge detection) | Coordinator (Done) |
| `apps/agents` | Flue multi-agent runtime, all 6 Markdown profiles + tool docs, real multi-provider LLM/OAuth/Decision/STT/Voice execution, async `log-solidifier` worker | `agents-engineer` |
| `apps/web` (config, `hooks.server.ts`, `src/lib/server/**`, `src/routes/api/**`, `Dockerfile`) | Auth/family/invite/pre-added-email engine, all REST APIs, encrypted provider vault persistence, DB seeding, agent/voice/STT proxies | `web-backend` |
| `apps/web` (`src/routes/(app)/**`, `src/routes/login/**`, `src/routes/invite/**`, `src/lib/components/**`, `src/lib/stores/**`) | Full Desktop Workspace UI (Dashboard, Food Log, Catalog, Pantry, Cookbook/Meals/RAG, Geo Stores/Deals/Hauls, Full AI Harness Chat + Voice Mode, Family/Dinnerware Settings, Admin › 4-Lane AI Providers, Admin › Agents Monaco Workbench) | `web-desktop-ui` |
| `apps/web/src/routes/m/**` + `apps/extension/**` | Dedicated thumb-first **Mobile Companion UI** (`/m`: Today + historical day editing, offline-capable quick capture → async solidify queue, plate photo calibration, barcode, voice dictation, full-screen Mobile Voice Mode, mobile aisle checklist) + **Manifest V3 Companion Extension** for 1-click Walmart pickup/delivery cart fill | `web-mobile-ext` |

---

## 2. Exact Shared API Contracts (All Workers MUST Match)

### 2.1 `apps/agents` HTTP Contract (Port `4100`, `AGENTS_URL`)
- `GET /health` → `{ ok: true, agents: number, docs: number, queueDepth: number }`
- `GET /api/agents` → `{ ok: true, agents: Array<AgentEffectiveConfig> }` (all 6 agents with DB overrides merged over Grok/Grok Vision defaults)
- `PUT /api/agents/:agentId` → updates default `providerId`, `modelId`, `effort`, `speed`, `decisionProviderId`, `decisionModelId`, `enabledTools` in Postgres `agent_configs`
- `GET /api/docs` → `{ ok: true, docs: Array<{ id, title, hasOverride, sectionsCount }> }`
- `GET /api/docs/:docId` (wildcard path e.g. `profiles/kitchen-chat`) → `{ ok: true, id, title, sourceMarkdown, effectiveMarkdown, hasOverride, sections }`
- `PUT /api/docs/:docId` → `{ markdownContent: string }` saves Admin override to `agent_doc_overrides`
- `DELETE /api/docs/:docId` → deletes override, resetting to source Markdown default
- `POST /api/agents/:agentId/turn` → body `{ conversationId?, householdId?, memberId?, message, attachments?, sessionOverrides?: AgentSessionOverrides }` → runs real LLM turn with resolved provider/model/effort/speed/tools/docs (falls back cleanly with descriptive actionable error if provider key/OAuth not yet configured), persists conversation/messages, returns `{ ok, conversationId, response, reasoning, provider, model, effort, trace, productCards?, loggedItems?, contextTokens, contextWindow, error? }`
- `POST /api/solidify/:logId` → triggers immediate background **Research & Solidify** pipeline on a `food_logs` row (`queued` → `researching` → `verified` | `needs_confirm`), researching via OpenNutrition/USDA/OFF/Kagi/Playwright + optional System-1 judge, creating/linking a verified `products` Product Card, and updating the log entry's exact macros/micronutrients
- `POST /api/vision/analyze-meal` → body `{ imageBase64, mimeType, householdId?, dinnerwareId?, scaleReference?, notes?, sessionOverrides? }` → calibrated Grok Vision (+ optional System-1 `box` detection) → OpenNutrition/USDA grounded breakdown of items with estimated grams & editable macros
- `POST /api/oauth/:providerId/start` | `GET /api/oauth/:providerId/status` | `POST /api/oauth/:providerId/cancel` | `POST /api/oauth/:providerId/signout` → device-code OAuth session management (`xai`, `openai-codex`)
- `POST /api/ai/transcribe` → multipart `audio` file → runs configured STT provider (OpenAI Whisper, Groq Whisper, ElevenLabs Scribe, Deepgram, or local `/v1/audio/transcriptions`), returns `{ ok, text, provider, latencyMs }` or `{ ok: false, fallbackBrowser: true, error }`
- `POST /api/ai/speak` → `{ text, providerId?, voice?, model? }` → returns audio stream (`audio/mpeg`) from configured TTS provider
- `POST /api/ai/voice/session` → `{ agentId?, mode?: 'realtime' | 'modular', providerId? }` → creates ephemeral session config for **xAI Grok Realtime** / **OpenAI Realtime** or returns modular VAD+STT+Agent+TTS session parameters

### 2.2 `apps/web` REST API Contract (Port `5173` dev / `3000` prod)
- **Auth:**
  - `POST /api/auth/register` `{ email, password, name, householdName? }` — hashes password (`Bun.password.hash` argon2id), first user becomes `isAdmin = true`, auto-binds any pre-existing `household_members` row matching `lower(pendingEmail) === lower(email)`!
  - `POST /api/auth/login` `{ email, password }` — sets HttpOnly session cookie + binds any matching `pendingEmail` member profile.
  - `POST /api/auth/logout`
  - `GET /api/auth/me` → `{ user, household, members, activeMemberId }`
- **Household & Family:**
  - `GET /api/household` / `PATCH /api/household` (name, zipCode, latitude, longitude, maxTravelMiles, weeklyGroceryBudgetCents, kitchenEquipment, dinnerwareProfiles)
  - `POST /api/household/members` (add spouse via `pendingEmail` or add managed kid profile with `isManagedProfile: true, role: 'child'` — computes targets via `@meal-plan/domain` `calculateDailyTargets` enforcing pediatric guardrails!)
  - `PATCH /api/household/members/[id]` / `DELETE /api/household/members/[id]`
  - `POST /api/household/invites` (creates signed expiring invite URL + optionally dispatches SMTP email if configured)
  - `POST /api/invites/[token]/accept`
- **Admin › 4-Lane AI Providers & Agents:**
  - `GET /api/admin/providers` (returns all 4 lanes merging built-ins + DB-saved settings + custom endpoints; NEVER returns raw decrypted keys, only `hasSecret`, `secretMask`, `oauthAccountEmail`, `oauthExpiresAt`)
  - `PUT /api/admin/providers/[id]` (saves lane config, baseUrl, authMode, custom endpoints, encrypts API key via `encryptSecret`)
  - `DELETE /api/admin/providers/[id]` (deletes custom endpoint)
  - `POST /api/admin/providers/[id]/test` & `POST /api/admin/providers/[id]/models` (live `/v1/models` fetch + latency check)
  - `POST /api/admin/providers/[id]/oauth` (proxies start/status/cancel/signout to `apps/agents`)
  - `GET /api/admin/agents` / `PUT /api/admin/agents/[agentId]`
  - `GET /api/admin/docs` / `GET /api/admin/docs/[...docId]` / `PUT /api/admin/docs/[...docId]` / `DELETE /api/admin/docs/[...docId]`
- **Products, OpenNutrition & Meilisearch:**
  - `GET /api/products/search?q=...&source=...&store=...&flag=...&maxCal=...&minProtein=...` (queries Meilisearch with automatic Postgres `ILIKE`/`pg_trgm` fallback when Meilisearch is empty or offline!)
  - `POST /api/products` (create/upsert Product Card + store listings + sync Meilisearch)
  - `GET /api/products/[id]` / `PATCH /api/products/[id]` / `DELETE /api/products/[id]`
  - `GET /api/products/barcode/[upc]` (checks Postgres first → falls back to Open Food Facts → auto-caches in Postgres + Meilisearch!)
  - `POST /api/products/research` `{ query, householdId }` (calls `product-researcher` agent in `apps/agents` to research & persist rich Product Card!)
- **Food Logging & Async Solidification:**
  - `GET /api/logs?date=YYYY-MM-DD&memberId=...` (returns logs + daily macro totals + target comparison + 7-day rolling summary)
  - `POST /api/logs` (direct structured log or quick capture; if `captureMethod` is `voice` / `photo` / rough `manual` with `enqueueSolidify: true`, saves immediately as `enrichmentStatus: 'queued'` and kicks off `POST ${AGENTS_URL}/api/solidify/${id}` asynchronously!)
  - `PATCH /api/logs/[id]` / `DELETE /api/logs/[id]` (supports editing today AND any historical day!)
  - `POST /api/logs/[id]/solidify` (manual re-trigger or confirm of solidification)
  - `POST /api/logs/photo` (accepts meal/label photo + calibration plate/scale reference → runs calibrated Grok Vision pipeline!)
- **Pantry, Cookbook, Meal Plans & Clinical RAG:**
  - `GET/POST /api/pantry`, `PATCH/DELETE /api/pantry/[id]`
  - `GET/POST /api/recipes`, `POST /api/recipes/import-url` (fetches URL via SSRF-safe fetch/Playwright, parses `schema.org/Recipe` JSON-LD, saves recipe!)
  - `GET/POST /api/meal-plan?weekStart=YYYY-MM-DD`, `DELETE /api/meal-plan/[id]`, `POST /api/meal-plan/generate`
  - `GET /api/nutrition-kb?q=...`
- **Geo-Radius Stores, Deals & Shopping Lists:**
  - `GET/POST /api/stores`, `PATCH/DELETE /api/stores/[id]` (toggle `approved`, set `storeRole`)
  - `POST /api/stores/discover` (calls `store-scout` + USDA Farmers Market / OSM Overpass within `maxTravelMiles` of household coordinates!)
  - `GET/POST /api/deals`, `DELETE /api/deals/[id]`
  - `GET/POST /api/shopping-lists`, `POST /api/shopping-lists/[id]/items`, `PATCH/DELETE /api/shopping-lists/[id]/items/[itemId]`
  - `POST /api/shopping-lists/[id]/optimize` (runs `splitShoppingHaulByApprovedStores` strictly over household's Approved Stores!)
  - `GET /api/shopping-lists/[id]/extension-payload` (CORS-friendly JSON manifest consumed by `apps/extension` for 1-click Walmart cart fill!)
- **AI Chat, STT & Voice:**
  - `GET/POST /api/ai/conversations`, `GET /api/ai/conversations/[id]`, `POST /api/ai/chat`
  - `POST /api/ai/transcribe`, `POST /api/ai/speak`, `POST /api/ai/voice/session`

---

## 3. Quality, Craft & Verification Gates

Every worker MUST verify before marking done:
1. **Zero TypeScript errors** (`bun run check` / `tsc --noEmit` / `svelte-check`).
2. **Real tests passing** (`bun run test`) — domain math, AI harness/overlays/secrets, crawler SSRF/JSON-LD, nutrition importer, store haul split, browser service, agent routes, and web server logic.
3. **Production build green** (`bun --cwd apps/web run build` with `@sveltejs/adapter-bun`).
4. **No hardcoded colors** in UI components — strictly use `@meal-plan/ui` CSS variables / Tailwind semantic tokens so all ~22 light & dark themes render cleanly with OS default preference.
5. **Graceful offline/unconfigured behavior:** The entire web UI, auth, family setup, food log, catalog search, Monaco Admin workbench, and mobile `/m` UI work cleanly even before the user enters a single paid API key, clearly showing setup prompts where keys are optional.
6. **Zero anti-bot evasion / CAPTCHA bypasses:** `apps/browser` reports gated/CAPTCHA pages cleanly as `blocked: true`; `apps/extension` acts strictly inside the user's own authenticated Walmart tab when triggered by the user.
