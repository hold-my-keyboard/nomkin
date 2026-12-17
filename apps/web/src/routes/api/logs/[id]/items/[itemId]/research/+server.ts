import type { RequestHandler } from './$types'
import { foodLogItems, foodLogs, products as productsTable } from '@meal-plan/db'
import {
  checkAtomicProductCandidate,
  estimateFoodMacros,
  isNaturallyZeroCalorieFood,
  multiplyServingMacros,
  normalizeCanonicalIngredientKey,
  reconcileComponentMacros,
  resolveProductServingMultiplier,
} from '@meal-plan/domain'
import { searchUsdaFoodDataCentral } from '@meal-plan/nutrition'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { callAgentsJson } from '$lib/server/agents-proxy'
import { getAgentsAuthHeaders, getAgentsUrl } from '$lib/server/env'
import { requireHousehold } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { hydrateSingleFoodLog, recomputeAndPersistLogRollup } from '$lib/server/food-logs'
import { ApiError, apiOk, handleApiError, isUuid, parseOptionalJsonBody } from '$lib/server/http'
import { attachListingsToProducts, searchProductsCatalog } from '$lib/server/products'
import { createSseResponse } from '$lib/server/sse'
import { sanitizeSessionOverrides } from '$lib/server/session-overrides'

const ResearchItemSchema = z.object({
  query: z.string().trim().max(300).optional(),
  brandHint: z.string().trim().max(200).optional(),
  sessionOverrides: z.record(z.string(), z.unknown()).optional(),
})

/**
 * Builds a clean, unpolluted search query.
 * CRITICAL: When the user types a multi-word brand/product description (e.g.
 * "oroweat 12 grains * seeds delicious hearty texture"), NEVER append a previously
 * mismatched product name like "Bread, fruit"!
 */
function buildCleanItemResearchQuery(
  existingItem: typeof foodLogItems.$inferSelect,
  body: z.infer<typeof ResearchItemSchema>,
): string {
  const cleanSymbols = (s: string) =>
    s
      .replace(/\s*\*\s*/g, ' & ')
      .replace(/\s+/g, ' ')
      .trim()

  const hint = body.brandHint ? cleanSymbols(body.brandHint) : ''
  if (hint) {
    const hintWords = hint.split(/\s+/).filter((w) => w.length >= 2)
    // Multi-word user hint is already a concrete product description — use it directly!
    if (hintWords.length >= 2) {
      return hint
    }
    // Single-word brand (e.g. "StarKist" or "Oroweat"): pair with clean canonical noun, NOT a wrong matched product name
    const fallbackNoun =
      existingItem.canonicalKey?.replace(/_/g, ' ').trim() ||
      existingItem.rawText
        ?.replace(/\b\d+(?:\.\d+)?\s*(?:cal(?:ories)?|kcal|g|oz|tbsp|tsp|cup|cups|slices?|pieces?|cans?)\b/gi, '')
        .replace(/\b(?:each|of|on|two|one|three|four)\b/gi, '')
        .trim() ||
      existingItem.name
    if (fallbackNoun && !hint.toLowerCase().includes(fallbackNoun.toLowerCase())) {
      return cleanSymbols(`${hint} ${fallbackNoun}`)
    }
    return hint
  }

  return cleanSymbols(body.query?.trim() || existingItem.name)
}

function buildResearchPrompt(
  searchQuery: string,
  existingItem: typeof foodLogItems.$inferSelect,
): string {
  return [
    `Research ONE real-world atomic commercial/whole-food Product Card for: "${searchQuery}".`,
    `User consumed: ${existingItem.quantity} ${existingItem.unit ?? 'serving'}${existingItem.grams ? ` (${Math.round(existingItem.grams)}g)` : ''}.`,
    'BE HELPFUL ON CASUAL PHRASES: If no brand was typed (e.g. "cheesy rice, in a packet", "bbq sauce", "cooked white rice"), pick the closest iconic everyday US grocery brand (e.g. Knorr Cheddar Broccoli Side, Sweet Baby Ray’s) or USDA whole-food generic entry — NEVER refuse just because a brand was not specified.',
    'STRICT ATOMICITY: Save ONLY a single real-world atomic Product Card (NEVER homemade or assembled).',
    'IMPORTANT: Use the exact single-serving nutrition label (e.g. "1 slice (43g)", "1 large egg (50g)", "1 can (142g)") — NEVER leave a per-100g default if the product is sold in slices, eggs, cans, or tablespoons.',
    'Run 1-2 quick searches max, then IMMEDIATELY call save_product_card ONCE with exact servingSizeText, servingWeightGrams, macros, brand, and imageUrl (leave imageUrl blank to auto-discover).',
  ].join('\n')
}

function formatProductTitle(brand: string | null | undefined, name: string | null | undefined): string {
  const b = (brand ?? '').trim()
  const n = (name ?? '').trim()
  if (!b) return n
  if (!n) return b
  if (n.toLowerCase().startsWith(b.toLowerCase())) return n
  return `${b} ${n}`
}

async function tryUsdaFallbackProduct(
  db: ReturnType<typeof getDb>,
  householdId: string,
  searchQuery: string,
): Promise<typeof productsTable.$inferSelect | null> {
  const MODIFIER_STOPWORDS = new Set([
    'in', 'a', 'the', 'of', 'from', 'packet', 'pouch', 'box', 'jar', 'bag', 'can', 'bottle',
    'cooked', 'raw', 'skinless', 'boneless', 'fresh', 'frozen', 'boiled', 'steamed', 'baked',
    'grilled', 'roasted', 'shredded', 'diced', 'chopped', 'sliced', 'minced', 'moderate',
    'small', 'smaller', 'medium', 'large', 'portion', 'homemade', 'regular', 'plain',
  ])
  const stripped = searchQuery
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w.length >= 2 && !MODIFIER_STOPWORDS.has(w))
    .join(' ')
    .trim()
  const cleanQ = stripped.length >= 2 ? stripped : searchQuery.trim()
  if (cleanQ.length < 2) return null
  try {
    const usdaHits = await searchUsdaFoodDataCentral(cleanQ, process.env.USDA_FDC_API_KEY ?? 'DEMO_KEY', 6, {
      dataTypes: ['Foundation', 'SR Legacy', 'Survey (FNDDS)', 'Branded'],
    })
    const queryTokens = cleanQ
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((w) => w.length >= 3)

    let bestHit: (typeof usdaHits)[number] | null = null
    let bestScore = 0
    for (const hit of usdaHits) {
      if (!hit || hit.calories <= 0) continue
      if (!checkAtomicProductCandidate({ name: hit.name, brand: hit.brand, calories: hit.calories }).ok) continue
      const hay = `${hit.brand ?? ''} ${hit.name}`.toLowerCase()
      const overlap = queryTokens.length > 0 ? queryTokens.filter((t) => hay.includes(t)).length / queryTokens.length : 0
      const wholeBonus = hit.brand ? 0 : 0.1
      const score = overlap + wholeBonus
      if (overlap >= 0.4 && score > bestScore) {
        bestScore = score
        bestHit = hit
      }
    }
    if (!bestHit) return null

    if (bestHit.externalId) {
      const [existing] = await db
        .select()
        .from(productsTable)
        .where(and(eq(productsTable.externalId, bestHit.externalId), eq(productsTable.status, 'active')))
        .limit(1)
      if (existing) return existing
    }

    const [created] = await db
      .insert(productsTable)
      .values({
        householdId: null,
        externalId: bestHit.externalId ?? null,
        source: 'usda',
        status: 'active',
        productKind: bestHit.brand ? 'packaged_sku' : 'whole_food',
        canonicalKey: normalizeCanonicalIngredientKey(bestHit.name) || null,
        name: bestHit.name,
        brand: bestHit.brand ?? null,
        category: bestHit.category ?? null,
        servingSizeText: bestHit.servingSizeText || '100g',
        servingWeightGrams: bestHit.servingWeightGrams > 0 ? bestHit.servingWeightGrams : 100,
        calories: bestHit.calories,
        proteinG: bestHit.proteinG,
        carbsG: bestHit.carbsG,
        fatG: bestHit.fatG,
        fiberG: bestHit.fiberG ?? 0,
        sugarG: bestHit.sugarG ?? 0,
        addedSugarG: bestHit.addedSugarG ?? 0,
        saturatedFatG: bestHit.saturatedFatG ?? 0,
        sodiumMg: bestHit.sodiumMg ?? 0,
        cholesterolMg: bestHit.cholesterolMg ?? 0,
        ingredientsText: bestHit.ingredientsText ?? null,
        verified: true,
        updatedAt: new Date(),
      })
      .returning()
    return created ?? null
  } catch {
    return null
  }
}

function describeToolStart(name: string, args: Record<string, unknown> | undefined): {
  stepId: 'catalog' | 'search' | 'verify'
  title: string
  detail: string
} {
  const q = typeof args?.query === 'string' ? args.query.trim() : ''
  const rawUrl = typeof args?.url === 'string' ? args.url.trim() : ''
  let host = ''
  if (rawUrl) {
    try {
      host = new URL(rawUrl).hostname.replace(/^www\./, '')
    } catch {
      host = rawUrl.slice(0, 48)
    }
  }
  switch (name) {
    case 'search_catalog':
      return {
        stepId: 'catalog',
        title: 'Checking local catalog',
        detail: q ? `Looking up "${q}" in your catalog` : 'Checking saved products',
      }
    case 'research_product':
      return {
        stepId: 'search',
        title: 'Checking nutrition databases',
        detail: q ? `Searching OpenFoodFacts & USDA for "${q}"` : 'Querying OpenFoodFacts & USDA',
      }
    case 'search_web':
      return {
        stepId: 'search',
        title: 'Searching web for nutrition label',
        detail: q ? `"${q}"` : 'Querying nutrition facts & retail listings',
      }
    case 'extract_page':
      return {
        stepId: 'search',
        title: host ? `Reading ${host}` : 'Reading product page',
        detail: host ? `Extracting nutrition panel & serving size from ${host}` : 'Extracting nutrition panel',
      }
    case 'browser_session':
      return {
        stepId: 'search',
        title: host ? `Inspecting ${host}` : 'Inspecting store page',
        detail: 'Loading product nutrition label & photo',
      }
    case 'save_product_card': {
      const brand = typeof args?.brand === 'string' ? args.brand.trim() : ''
      const prodName = typeof args?.name === 'string' ? args.name.trim() : ''
      const kcal = typeof args?.calories === 'number' ? `${Math.round(args.calories)} kcal` : ''
      const srv = typeof args?.servingSizeText === 'string' ? args.servingSizeText.trim() : ''
      const fullName = formatProductTitle(brand, prodName)
      return {
        stepId: 'verify',
        title: 'Saving verified Product Card',
        detail: [fullName || 'Product card', kcal, srv ? `/ ${srv}` : ''].filter(Boolean).join(' '),
      }
    }
    default:
      return {
        stepId: 'search',
        title: `Running ${name.replace(/_/g, ' ')}`,
        detail: q || host || 'Processing…',
      }
  }
}

function describeToolEnd(
  name: string,
  ok: boolean,
  result: unknown,
): { title: string; detail: string; savedCardId?: string } {
  const obj = result && typeof result === 'object' ? (result as Record<string, unknown>) : null
  if (!ok) {
    const err = typeof obj?.error === 'string' ? obj.error : 'Step returned no usable data'
    return { title: `${name.replace(/_/g, ' ')} fallback`, detail: err.slice(0, 140) }
  }
  if (name === 'save_product_card') {
    const product = (obj?.product ?? obj) as Record<string, unknown> | null
    const id = typeof product?.id === 'string' ? product.id : typeof obj?.id === 'string' ? obj.id : undefined
    const brand = typeof product?.brand === 'string' ? product.brand : ''
    const pname = typeof product?.name === 'string' ? product.name : ''
    const kcal = typeof product?.calories === 'number' ? `${Math.round(product.calories)} kcal` : ''
    const srv = typeof product?.servingSizeText === 'string' ? product.servingSizeText : ''
    return {
      title: 'Verified Product Card saved',
      detail: [[brand, pname].filter(Boolean).join(' '), kcal, srv ? `(${srv})` : ''].filter(Boolean).join(' '),
      savedCardId: id,
    }
  }
  if (name === 'search_web') {
    const results = Array.isArray(obj?.results) ? obj.results : []
    return {
      title: `Found ${results.length} web result${results.length === 1 ? '' : 's'}`,
      detail:
        results[0] && typeof (results[0] as Record<string, unknown>).title === 'string'
          ? String((results[0] as Record<string, unknown>).title).slice(0, 120)
          : 'Scanning top nutrition label matches',
    }
  }
  if (name === 'research_product') {
    const hits = Array.isArray(obj?.results) ? obj.results : Array.isArray(obj?.hits) ? obj.hits : []
    return {
      title: hits.length > 0 ? `Matched ${hits.length} database candidate${hits.length === 1 ? '' : 's'}` : 'No direct barcode/DB hit — checking web labels',
      detail: hits.length > 0 ? 'Validating serving size & macros' : 'Broadening search to official brand nutrition pages',
    }
  }
  return { title: `Completed ${name.replace(/_/g, ' ')}`, detail: 'Continuing verification…' }
}

async function bindProductToLogItem(
  db: ReturnType<typeof getDb>,
  householdId: string,
  logId: string,
  itemId: string,
  matchedProduct: typeof productsTable.$inferSelect,
  via: 'product-researcher' | 'catalog',
) {
  const txResult = await db.transaction(async (tx) => {
    const [lockedLog] = await tx
      .select()
      .from(foodLogs)
      .where(and(eq(foodLogs.id, logId), eq(foodLogs.householdId, householdId)))
      .for('update')
      .limit(1)
    if (!lockedLog) throw new ApiError(404, 'Food log entry not found')

    const [lockedItem] = await tx
      .select()
      .from(foodLogItems)
      .where(and(eq(foodLogItems.id, itemId), eq(foodLogItems.foodLogId, logId)))
      .limit(1)
    if (!lockedItem) throw new ApiError(404, 'Food log item not found')

    // Only preserve prior item grams if the user locked grams or logged by explicit mass unit;
    // otherwise recalculate fresh grams from the newly bound product (never inherit stale grams
    // from a previously mismatched product like "28 MG" candy -> 56g!).
    const unitLower = (lockedItem.unit ?? '').trim().toLowerCase()
    const keepExplicitGrams =
      Boolean(lockedItem.userLocksJson?.grams) ||
      unitLower === 'g' ||
      unitLower === 'gram' ||
      unitLower === 'grams' ||
      unitLower === 'oz' ||
      unitLower === 'lb'

    const mult = resolveProductServingMultiplier(
      matchedProduct,
      lockedItem.quantity,
      lockedItem.unit,
      keepExplicitGrams ? lockedItem.grams : null,
    )
    const scaled = multiplyServingMacros(
      {
        calories: matchedProduct.calories,
        proteinG: matchedProduct.proteinG,
        carbsG: matchedProduct.carbsG,
        fatG: matchedProduct.fatG,
        fiberG: matchedProduct.fiberG,
        sugarG: matchedProduct.sugarG,
        addedSugarG: matchedProduct.addedSugarG,
        saturatedFatG: matchedProduct.saturatedFatG,
        sodiumMg: matchedProduct.sodiumMg,
        cholesterolMg: matchedProduct.cholesterolMg,
        grams: matchedProduct.servingWeightGrams,
      },
      mult.servings,
    )

    const cleanBrand = matchedProduct.brand?.trim() ?? ''
    const cleanName = matchedProduct.name.trim()
    const productDisplayName =
      cleanBrand && !cleanName.toLowerCase().startsWith(cleanBrand.toLowerCase())
        ? `${cleanBrand} ${cleanName}`
        : cleanName

    // NEVER overwrite locked user values; surface OfficialLabelNotice if label diverges!
    const reconciled = reconcileComponentMacros(scaled, lockedItem.userLocksJson ?? {}, {
      quantity: lockedItem.quantity,
      productId: matchedProduct.id,
      productName: productDisplayName,
      sourceLabel: `${productDisplayName} (${matchedProduct.servingSizeText})`,
    })

    const [updatedItem] = await tx
      .update(foodLogItems)
      .set({
        productId: matchedProduct.id,
        name: productDisplayName,
        canonicalKey:
          matchedProduct.canonicalKey ??
          normalizeCanonicalIngredientKey(productDisplayName) ??
          lockedItem.canonicalKey,
        servings: mult.servings,
        grams: mult.grams,
        calories: reconciled.effectiveMacros.calories,
        proteinG: reconciled.effectiveMacros.proteinG,
        carbsG: reconciled.effectiveMacros.carbsG,
        fatG: reconciled.effectiveMacros.fatG,
        fiberG: reconciled.effectiveMacros.fiberG,
        sugarG: reconciled.effectiveMacros.sugarG,
        addedSugarG: reconciled.effectiveMacros.addedSugarG,
        saturatedFatG: reconciled.effectiveMacros.saturatedFatG,
        sodiumMg: reconciled.effectiveMacros.sodiumMg,
        cholesterolMg: reconciled.effectiveMacros.cholesterolMg,
        enrichmentStatus: 'verified',
        matchConfidence: via === 'product-researcher' ? 'high' : 'medium',
        isAmbiguous: false,
        ambiguityReason: null,
        clarifyingQuestion: null,
        officialLabelMacrosJson: reconciled.officialLabelNotice,
        userLocksJson: reconciled.userLocks,
        notes: `${mult.reason} (${via})`,
        updatedAt: new Date(),
      })
      .where(eq(foodLogItems.id, lockedItem.id))
      .returning()

    const { log: rolledUpLog } = await recomputeAndPersistLogRollup(tx, lockedLog.id)
    return { updatedItem: updatedItem!, rolledUpLog }
  })

  const [hydrated, enrichedProducts] = await Promise.all([
    hydrateSingleFoodLog(db, txResult.rolledUpLog),
    attachListingsToProducts([matchedProduct]),
  ])
  const hydratedItem = hydrated.items.find((i) => i.id === txResult.updatedItem.id) ?? txResult.updatedItem

  return {
    item: hydratedItem,
    product: enrichedProducts[0] ?? matchedProduct,
    log: hydrated,
  }
}

async function applyAiEstimateToLogItem(
  db: ReturnType<typeof getDb>,
  householdId: string,
  logId: string,
  itemId: string,
  searchQuery: string,
  existingItem: typeof foodLogItems.$inferSelect,
  safeOverrides: ReturnType<typeof sanitizeSessionOverrides>,
) {
  const deterministic = estimateFoodMacros({
    name: searchQuery,
    quantity: existingItem.quantity,
    unit: existingItem.unit,
    grams: existingItem.grams,
  })
  const zeroAllowed = isNaturallyZeroCalorieFood(searchQuery)

  let chosen = deterministic
  let viaNote = deterministic.note
  const aiRes = await callAgentsJson<{
    ok?: boolean
    estimate?: {
      name?: string
      grams?: number
      calories?: number
      proteinG?: number
      carbsG?: number
      fatG?: number
      fiberG?: number
      sugarG?: number
      addedSugarG?: number
      saturatedFatG?: number
      sodiumMg?: number
      note?: string
      source?: string
    }
  }>('/api/estimate-nutrition', {
    method: 'POST',
    body: {
      query: searchQuery,
      quantity: existingItem.quantity,
      unit: existingItem.unit,
      grams: existingItem.grams,
      householdId,
      scope: 'site',
      ...(safeOverrides ? { sessionOverrides: safeOverrides } : {}),
    },
    timeoutMs: 14_000,
  })

  const est = aiRes.ok ? aiRes.data?.estimate : undefined
  if (est && typeof est.calories === 'number' && Number.isFinite(est.calories) && (est.calories > 0 || zeroAllowed)) {
    const pos = (v: unknown, fb = 0) =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v * 10) / 10 : fb
    chosen = {
      name: typeof est.name === 'string' && est.name.trim() ? est.name.trim() : deterministic.name,
      grams: pos(est.grams, deterministic.grams) || deterministic.grams,
      servingSizeText: deterministic.servingSizeText,
      calories: Math.round(est.calories),
      proteinG: pos(est.proteinG, deterministic.proteinG),
      carbsG: pos(est.carbsG, deterministic.carbsG),
      fatG: pos(est.fatG, deterministic.fatG),
      fiberG: pos(est.fiberG, deterministic.fiberG),
      sugarG: pos(est.sugarG, deterministic.sugarG),
      addedSugarG: pos(est.addedSugarG, deterministic.addedSugarG),
      saturatedFatG: pos(est.saturatedFatG, deterministic.saturatedFatG),
      sodiumMg: Math.round(pos(est.sodiumMg, deterministic.sodiumMg)),
      note: typeof est.note === 'string' && est.note.trim() ? est.note.trim() : deterministic.note,
    }
    viaNote = est.source === 'ai' ? `AI estimate: ${chosen.note}` : chosen.note
  }

  const txResult = await db.transaction(async (tx) => {
    const [lockedLog] = await tx
      .select()
      .from(foodLogs)
      .where(and(eq(foodLogs.id, logId), eq(foodLogs.householdId, householdId)))
      .for('update')
      .limit(1)
    if (!lockedLog) throw new ApiError(404, 'Food log entry not found')

    const [lockedItem] = await tx
      .select()
      .from(foodLogItems)
      .where(and(eq(foodLogItems.id, itemId), eq(foodLogItems.foodLogId, logId)))
      .limit(1)
    if (!lockedItem) throw new ApiError(404, 'Food log item not found')

    const reconciled = reconcileComponentMacros(
      {
        calories: chosen.calories,
        proteinG: chosen.proteinG,
        carbsG: chosen.carbsG,
        fatG: chosen.fatG,
        fiberG: chosen.fiberG,
        sugarG: chosen.sugarG,
        addedSugarG: chosen.addedSugarG,
        saturatedFatG: chosen.saturatedFatG,
        sodiumMg: chosen.sodiumMg,
        cholesterolMg: 0,
      },
      lockedItem.userLocksJson ?? {},
      {
        quantity: lockedItem.quantity,
        productName: chosen.name,
      },
    )

    const [updatedItem] = await tx
      .update(foodLogItems)
      .set({
        productId: null,
        name: chosen.name,
        canonicalKey: normalizeCanonicalIngredientKey(chosen.name) ?? lockedItem.canonicalKey,
        grams: lockedItem.grams ?? chosen.grams,
        calories: reconciled.effectiveMacros.calories,
        proteinG: reconciled.effectiveMacros.proteinG,
        carbsG: reconciled.effectiveMacros.carbsG,
        fatG: reconciled.effectiveMacros.fatG,
        fiberG: reconciled.effectiveMacros.fiberG,
        sugarG: reconciled.effectiveMacros.sugarG,
        addedSugarG: reconciled.effectiveMacros.addedSugarG,
        saturatedFatG: reconciled.effectiveMacros.saturatedFatG,
        sodiumMg: reconciled.effectiveMacros.sodiumMg,
        cholesterolMg: reconciled.effectiveMacros.cholesterolMg,
        enrichmentStatus: 'estimated',
        matchConfidence: 'medium',
        isAmbiguous: false,
        ambiguityReason: null,
        clarifyingQuestion: null,
        officialLabelMacrosJson: null,
        userLocksJson: reconciled.userLocks,
        notes: viaNote.slice(0, 180),
        updatedAt: new Date(),
      })
      .where(eq(foodLogItems.id, lockedItem.id))
      .returning()

    const { log: rolledUpLog } = await recomputeAndPersistLogRollup(tx, lockedLog.id)
    return { updatedItem: updatedItem!, rolledUpLog }
  })

  const hydrated = await hydrateSingleFoodLog(db, txResult.rolledUpLog)
  const hydratedItem = hydrated.items.find((i) => i.id === txResult.updatedItem.id) ?? txResult.updatedItem
  return {
    item: hydratedItem,
    product: null,
    log: hydrated,
  }
}

export const POST: RequestHandler = async ({ locals, params, request, url }) => {
  try {
    const { user, householdId } = await requireHousehold(locals)
    if (!isUuid(params.id) || !isUuid(params.itemId)) {
      throw new ApiError(400, 'Invalid food log or item ID')
    }
    const body = await parseOptionalJsonBody(request, ResearchItemSchema)
    const safeOverrides = sanitizeSessionOverrides(body.sessionOverrides, { isSiteAdmin: user.isAdmin })
    const db = getDb()

    // Verify ownership (`log.householdId === householdId && item.foodLogId === params.id`)
    const [parentLog] = await db
      .select()
      .from(foodLogs)
      .where(and(eq(foodLogs.id, params.id), eq(foodLogs.householdId, householdId)))
      .limit(1)
    if (!parentLog) throw new ApiError(404, 'Food log entry not found')

    const [existingItem] = await db
      .select()
      .from(foodLogItems)
      .where(and(eq(foodLogItems.id, params.itemId), eq(foodLogItems.foodLogId, params.id)))
      .limit(1)
    if (!existingItem) throw new ApiError(404, 'Food log item not found')

    const searchQuery = buildCleanItemResearchQuery(existingItem, body)
    const wantStream = url.searchParams.get('stream') === 'true'

    if (wantStream) {
      return createSseResponse(async ({ send, signal }) => {
        const startedAt = Date.now()
        let actSeq = 0
        const emitStep = (
          id: 'catalog' | 'search' | 'verify' | 'bind',
          label: string,
          status: 'pending' | 'running' | 'done' | 'error',
          detail: string,
        ) => {
          send('step', { id, label, status, detail, elapsedMs: Date.now() - startedAt })
        }
        const emitActivity = (kind: 'catalog' | 'search' | 'verify' | 'note' | 'error', title: string, detail: string) => {
          actSeq += 1
          send('activity', { id: `act-${actSeq}`, at: Date.now(), kind, title, detail })
        }

        emitStep('catalog', 'Checking Product Catalog', 'running', `Looking for "${searchQuery}"`)
        emitActivity('catalog', 'Starting real product lookup', `Query: "${searchQuery}"`)

        // Quick catalog pre-check (in case exact brand+product already exists locally!)
        const localCat = await searchProductsCatalog({
          q: searchQuery,
          householdId,
          limit: 3,
        }).catch(() => ({ products: [], total: 0, engine: 'postgres' as const }))

        const exactLocal = localCat.products.find((p) => {
          const hay = `${p.brand ?? ''} ${p.name}`.toLowerCase()
          const qWords = searchQuery
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .split(' ')
            .filter((w) => w.length >= 2)
          return qWords.length >= 2 && qWords.every((w) => hay.includes(w)) && !/\bmg\b/i.test(p.servingSizeText ?? '')
        })

        let matchedProduct: typeof productsTable.$inferSelect | null = exactLocal ?? null
        let via: 'product-researcher' | 'catalog' | 'none' = exactLocal ? 'catalog' : 'none'
        let warning: string | undefined

        if (matchedProduct) {
          emitStep('catalog', 'Checking Product Catalog', 'done', `Found existing card: ${matchedProduct.brand ? `${matchedProduct.brand} ` : ''}${matchedProduct.name}`)
          emitStep('search', 'Searching Nutrition Labels & Stores', 'done', 'Skipped web search — verified local card matched')
          emitStep('verify', 'Verifying Product Card & Photo', 'done', `${matchedProduct.calories} kcal / ${matchedProduct.servingSizeText}`)
          emitActivity('verify', 'Matched existing verified Product Card', `${matchedProduct.brand ? `${matchedProduct.brand} ` : ''}${matchedProduct.name} (${matchedProduct.calories} kcal / ${matchedProduct.servingSizeText})`)
        } else {
          emitStep('catalog', 'Checking Product Catalog', 'done', 'Not in local catalog yet — searching live web & nutrition labels')
          emitStep('search', 'Searching Nutrition Labels & Stores', 'running', `Researching "${searchQuery}"…`)
          emitStep('verify', 'Verifying Product Card & Photo', 'pending', 'Waiting for nutrition panel')

          const collectedCardIds = new Set<string>()
          const abortCtrl = new AbortController()
          const timeoutHandle = setTimeout(() => abortCtrl.abort(), 65_000)
          const onParentAbort = () => abortCtrl.abort()
          signal.addEventListener('abort', onParentAbort, { once: true })

          try {
            const upstream = await fetch(`${getAgentsUrl()}/api/agents/product-researcher/turn/stream`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'text/event-stream',
                ...getAgentsAuthHeaders(),
              },
              body: JSON.stringify({
                householdId,
                scope: 'site',
                conversationKind: 'background_job',
                message: buildResearchPrompt(searchQuery, existingItem),
                sessionOverrides: {
                  effort: 'low',
                  ...(safeOverrides ?? {}),
                },
                maxSteps: 4,
              }),
              signal: abortCtrl.signal,
            })

            if (!upstream.ok || !upstream.body) {
              const text = await upstream.text().catch(() => `HTTP ${upstream.status}`)
              warning = `AI Product Researcher unavailable (${text.slice(0, 120)})`
              emitActivity('error', 'AI Product Researcher unavailable', warning)
            } else {
              const reader = upstream.body.getReader()
              const decoder = new TextDecoder()
              let buf = ''

              let shortCircuited = false
              while (true) {
                const { value, done } = await reader.read()
                if (done || shortCircuited) break
                buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
                const frames = buf.split('\n\n')
                buf = frames.pop() ?? ''

                for (const frame of frames) {
                  const trimmed = frame.trim()
                  if (!trimmed || trimmed.startsWith(':')) continue
                  let evName = 'message'
                  const dataLines: string[] = []
                  for (const line of trimmed.split('\n')) {
                    if (line.startsWith('event:')) evName = line.slice(6).trim()
                    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
                  }
                  if (dataLines.length === 0) continue
                  let payload: Record<string, unknown> | null = null
                  try {
                    payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>
                  } catch {
                    continue
                  }

                  if (evName === 'model_start') {
                    const provider = typeof payload.provider === 'string' ? payload.provider : ''
                    const model = typeof payload.model === 'string' ? payload.model : ''
                    const stepNum = typeof payload.step === 'number' ? payload.step : 1
                    const modelLabel = [provider, model].filter(Boolean).join('/')
                    emitStep(
                      'search',
                      'Searching Nutrition Labels & Stores',
                      'running',
                      modelLabel ? `AI step ${stepNum} (${modelLabel})…` : `AI step ${stepNum}…`,
                    )
                    if (stepNum === 1 && modelLabel) {
                      emitActivity('search', 'AI Product Researcher active', `Using ${modelLabel}`)
                    }
                  } else if (evName === 'thinking') {
                    const snippet = typeof payload.text === 'string' ? payload.text.trim() : ''
                    if (snippet) {
                      emitActivity('note', 'Analyzing label details', snippet.slice(0, 140))
                    }
                  } else if (evName === 'tool_start') {
                    const toolName = String(payload.name ?? '')
                    const toolArgs =
                      payload.args && typeof payload.args === 'object'
                        ? (payload.args as Record<string, unknown>)
                        : undefined
                    const desc = describeToolStart(toolName, toolArgs)
                    if (desc.stepId === 'verify') {
                      emitStep('search', 'Searching Nutrition Labels & Stores', 'done', 'Nutrition label found')
                      emitStep('verify', 'Verifying Product Card & Photo', 'running', desc.detail)
                    } else if (desc.stepId === 'search') {
                      emitStep('search', 'Searching Nutrition Labels & Stores', 'running', desc.detail)
                    }
                    emitActivity(desc.stepId, desc.title, desc.detail)
                  } else if (evName === 'tool_end') {
                    const toolName = String(payload.name ?? '')
                    const ok = payload.ok !== false
                    const runnerSummary = typeof payload.summary === 'string' ? payload.summary.trim() : ''
                    const fallbackDesc = describeToolEnd(toolName, ok, payload.result)
                    const desc = runnerSummary
                      ? {
                          title: ok
                            ? toolName === 'save_product_card'
                              ? 'Verified Product Card saved'
                              : `Completed ${toolName.replace(/_/g, ' ')}`
                            : `${toolName.replace(/_/g, ' ')} fallback`,
                          detail: runnerSummary.slice(0, 140),
                        }
                      : fallbackDesc
                    if (typeof payload.productId === 'string' && isUuid(payload.productId)) {
                      collectedCardIds.add(payload.productId)
                    }
                    if ('savedCardId' in fallbackDesc && fallbackDesc.savedCardId && isUuid(fallbackDesc.savedCardId)) {
                      collectedCardIds.add(fallbackDesc.savedCardId)
                    }
                    if (toolName === 'save_product_card' && ok) {
                      emitStep('verify', 'Verifying Product Card & Photo', 'done', desc.detail)
                    }
                    emitActivity(ok ? (toolName === 'save_product_card' ? 'verify' : 'search') : 'note', desc.title, desc.detail)

                    // Immediately bind & finish as soon as save_product_card saves a valid card!
                    if (toolName === 'save_product_card' && ok && collectedCardIds.size > 0) {
                      shortCircuited = true
                      await reader.cancel().catch(() => {})
                      abortCtrl.abort()
                      break
                    }
                  } else if (evName === 'done') {
                    const rawCards = Array.isArray(payload.productCards)
                      ? (payload.productCards as Array<Record<string, unknown>>)
                      : []
                    for (const c of rawCards) {
                      if (typeof c.id === 'string' && isUuid(c.id)) collectedCardIds.add(c.id)
                    }
                    if (payload.ok === false && typeof payload.error === 'string' && payload.error.trim()) {
                      warning = payload.error.trim()
                      emitActivity('error', 'AI research returned an error', warning.slice(0, 180))
                    }
                  } else if (evName === 'error') {
                    warning = typeof payload.message === 'string' ? payload.message : 'Research stream error'
                    emitActivity('error', 'Research encountered an issue', warning)
                  }
                }
                if (shortCircuited) break
              }
            }
          } catch (err) {
            if (signal.aborted) return
            warning = err instanceof Error ? err.message : 'Research timed out'
            emitActivity('error', 'Research interrupted', warning)
          } finally {
            clearTimeout(timeoutHandle)
            signal.removeEventListener('abort', onParentAbort)
          }

          if (signal.aborted) return

          if (collectedCardIds.size > 0) {
            const activeRows = await db
              .select()
              .from(productsTable)
              .where(and(inArray(productsTable.id, [...collectedCardIds]), eq(productsTable.status, 'active')))
              .limit(1)
            if (activeRows[0]) {
              matchedProduct = activeRows[0]
              via = 'product-researcher'
              emitStep('search', 'Searching Nutrition Labels & Stores', 'done', 'Found verified nutrition label')
              emitStep(
                'verify',
                'Verifying Product Card & Photo',
                'done',
                `${formatProductTitle(matchedProduct.brand, matchedProduct.name)} (${matchedProduct.calories} kcal / ${matchedProduct.servingSizeText})`,
              )
            }
          }

          // Fallback to active catalog if agent didn't produce a card (only if query tokens actually match!)
          if (!matchedProduct && localCat.products.length > 0) {
            const qTokens = searchQuery
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, ' ')
              .split(' ')
              .filter((w) => w.length >= 3)
            const candidate = localCat.products.find((p) => {
              const hay = `${p.brand ?? ''} ${p.name}`.toLowerCase()
              if (qTokens.length === 0) return false
              const hits = qTokens.filter((t) => hay.includes(t)).length
              return hits / qTokens.length >= 0.5
            })
            if (candidate) {
              matchedProduct = candidate
              via = 'catalog'
              emitStep('search', 'Searching Nutrition Labels & Stores', 'done', 'Used best catalog match')
              emitStep('verify', 'Verifying Product Card & Photo', 'done', `${candidate.brand ? `${candidate.brand} ` : ''}${candidate.name}`)
            }
          }

          // Fallback to USDA FoodData Central if AI researcher didn't save a card (fast & reliable for common foods!)
          if (!matchedProduct && !signal.aborted) {
            emitActivity('search', 'Checking USDA FoodData Central', `Searching USDA database for "${searchQuery}"`)
            const usdaProd = await tryUsdaFallbackProduct(db, householdId, searchQuery)
            if (usdaProd) {
              matchedProduct = usdaProd
              via = 'catalog'
              warning = undefined
              emitStep('search', 'Searching Nutrition Labels & Stores', 'done', 'Matched USDA FoodData Central')
              emitStep(
                'verify',
                'Verifying Product Card & Photo',
                'done',
                `${formatProductTitle(usdaProd.brand, usdaProd.name)} (${usdaProd.calories} kcal / ${usdaProd.servingSizeText})`,
              )
            }
          }
        }

        if (!matchedProduct) {
          emitStep('search', 'Searching Nutrition Labels & Stores', 'done', 'Using smart AI nutrition estimate')
          emitStep('verify', 'Verifying Product Card & Photo', 'done', `Estimated nutrition for "${searchQuery}"`)
          emitActivity('verify', 'Estimating realistic macros', `Approximating portions & calories for "${searchQuery}"`)
          emitStep('bind', 'Updating Meal & Macros', 'running', 'Saving estimated nutrition & recalculating meal…')

          const estimated = await applyAiEstimateToLogItem(
            db,
            householdId,
            params.id,
            params.itemId,
            searchQuery,
            existingItem,
            safeOverrides,
          )
          emitStep('bind', 'Updating Meal & Macros', 'done', `Estimated ~${Math.round(estimated.item.calories)} kcal`)
          emitActivity('verify', 'Meal updated with AI estimate', `${Math.round(estimated.item.calories)} kcal · ${Math.round(estimated.item.proteinG)}g P`)

          send('done', {
            ok: true,
            matched: true,
            via: 'ai-estimate',
            item: estimated.item,
            product: null,
            log: estimated.log,
          })
          return
        }

        emitStep('bind', 'Updating Meal & Macros', 'running', 'Recalculating serving weight & totals…')
        const bound = await bindProductToLogItem(db, householdId, params.id, params.itemId, matchedProduct, via as 'product-researcher' | 'catalog')
        emitStep('bind', 'Updating Meal & Macros', 'done', `Bound ${formatProductTitle(matchedProduct.brand, matchedProduct.name)}`)
        emitActivity('verify', 'Meal updated', `${Math.round(bound.item.calories)} kcal logged for ${bound.item.quantity} ${bound.item.unit}`)

        send('done', {
          ok: true,
          matched: true,
          via,
          ...(warning ? { warning } : {}),
          item: bound.item,
          product: bound.product,
          log: bound.log,
        })
      }, { signal: request.signal, keepaliveMs: 5_000 })
    }

    // Standard non-streaming JSON mode (backwards-compatible for tests & direct API callers)
    let matchedProduct: typeof productsTable.$inferSelect | null = null
    let via: 'product-researcher' | 'catalog' | 'none' = 'none'
    let warning: string | undefined

    const agentRes = await callAgentsJson<Record<string, unknown>>('/api/agents/product-researcher/turn', {
      method: 'POST',
      body: {
        householdId,
        scope: 'site',
        conversationKind: 'background_job',
        message: buildResearchPrompt(searchQuery, existingItem),
        sessionOverrides: {
          effort: 'low',
          ...(safeOverrides ?? {}),
        },
        maxSteps: 4,
      },
      timeoutMs: 45_000,
    })

    if (agentRes.ok && agentRes.data) {
      const rawCards = Array.isArray(agentRes.data.productCards)
        ? (agentRes.data.productCards as Array<Record<string, unknown>>)
        : []
      const cardIds = rawCards
        .map((c) => (typeof c.id === 'string' ? c.id : ''))
        .filter((id) => isUuid(id))

      if (cardIds.length > 0) {
        const activeRows = await db
          .select()
          .from(productsTable)
          .where(and(inArray(productsTable.id, cardIds), eq(productsTable.status, 'active')))
          .limit(1)
        if (activeRows[0]) {
          matchedProduct = activeRows[0]
          via = 'product-researcher'
        }
      }
    } else {
      warning = agentRes.error ?? 'AI product-researcher unavailable; fell back to local active catalog'
    }

    if (!matchedProduct) {
      const cat = await searchProductsCatalog({
        q: searchQuery,
        householdId,
        limit: 3,
      }).catch(() => ({ products: [], total: 0, engine: 'postgres' as const }))
      if (cat.products[0]) {
        matchedProduct = cat.products[0]
        via = 'catalog'
      }
    }

    if (!matchedProduct) {
      const usdaProd = await tryUsdaFallbackProduct(db, householdId, searchQuery)
      if (usdaProd) {
        matchedProduct = usdaProd
        via = 'catalog'
        warning = undefined
      }
    }

    if (!matchedProduct) {
      const estimated = await applyAiEstimateToLogItem(
        db,
        householdId,
        params.id,
        params.itemId,
        searchQuery,
        existingItem,
        safeOverrides,
      )
      return apiOk({
        matched: true,
        via: 'ai-estimate',
        item: estimated.item,
        product: null,
        log: estimated.log,
      })
    }

    const bound = await bindProductToLogItem(
      db,
      householdId,
      params.id,
      params.itemId,
      matchedProduct,
      via as 'product-researcher' | 'catalog',
    )

    return apiOk({
      matched: true,
      via,
      ...(warning ? { warning } : {}),
      item: bound.item,
      product: bound.product,
      log: bound.log,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/logs/[id]/items/[itemId]/research')
  }
}
