# Research & Product Catalog Tools

## Tool: search_catalog

Search the household's local Product Catalog (Meilisearch + Postgres OpenNutrition 300k+ / USDA / Open Food Facts / AI-researched Product Cards). Strictly returns **only `status = 'active'` products** visible to the caller's household (`householdId IS NULL OR householdId = callerHouseholdId`) — quarantined or archived products are never returned. Supports text query, exact UPC barcode lookup (automatically checking Open Food Facts when not yet cached locally), optional USDA FoodData Central fallback, and macro filters (`maxCalories`, `minProteinG`). Always call this first before searching the external web.

## Tool: research_product

Run a fast multi-source product research sweep combining local active catalog lookup, Open Food Facts barcode lookup (when `upc` is supplied), USDA FoodData Central search, and Kagi/SearXNG web search (`search_web`). Returns structured nutrition candidates and ingredient analysis ready to review or persist via `save_product_card`.

## Tool: search_web

Search the public web via Kagi Search API (primary when `KAGI_API_KEY` is configured, with optional Kagi Enrich) or self-hosted SearXNG (automatic fallback). Use focused product queries like `"Chobani Zero Sugar Sweet Cream nutrition facts ingredients"` or `"Kirkland rotisserie chicken breast nutrition per 3 oz"` to retrieve official manufacturer panels and retailer listings.

## Tool: extract_page

Fetch a validated public HTTP(S) URL via SSRF-hardened `safePublicFetch()` (DNS-validated per hop, rejecting single-label internal/Docker hostnames, private/RFC1918/metadata IPs, and private redirects, with a streaming byte cap) and extract `schema.org/Product` JSON-LD, `schema.org/Recipe` JSON-LD (including `HowToSection` & `ImageObject`), HTML Microdata/RDFa, page title, and clean readable text. Never attempts to bypass CAPTCHA or login walls; if a page is gated or JS-only, inspect the error and pivot to another public source or `browser_session`.

## Tool: browser_session

Control an isolated Playwright Chromium session (`open`, `read`, `find`, `close`) via the `@meal-plan/browser` service for public pages that require client-side rendering. Always honor `blocked: true` responses immediately—if a site presents human verification or a login gate, stop using that URL and pivot to open data sources. Because `browser_session` is stateful, calls execute strictly sequentially and are NEVER used during bulk recipe hunting.

## Tool: save_product_card

Persist or upsert a verified **atomic real-world Product Card** (`packaged_sku`, `whole_food`, `prepared_retail`, `restaurant_menu`, or `supplement`) into Postgres `products` (and sync to Meilisearch) along with optional `product_store_listings` pricing/SKU data using normalized tenant-safe conflict upserts. **STRICT GUARD:** NEVER create `"HOMEMADE"`, `"ASSEMBLED"`, or multi-dish composite Product Cards — homemade meals belong in `food_logs` / `recipes`. Automatically runs deterministic ingredient analysis (`seed_oils`, `high_added_sugar`, `artificial_sweeteners`, `artificial_dyes`, `hydrogenated_oils`, `high_sodium`, `ultra_processed_markers`, `high_protein`, `high_fiber`), estimates NOVA group (1–4), and calculates protein density (`proteinPer100Kcal`) and unit pricing.

## Tool: compare_swaps

Compute exact side-by-side swap impact between a current product and a healthier or higher-value alternative across `servingsPerWeek`: calories saved per serving and per week, added sugar eliminated per week (grams), protein-per-100-kcal density improvement, and estimated monthly dollar savings when unit prices are provided.
