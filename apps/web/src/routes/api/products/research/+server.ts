import type { RequestHandler } from './$types'
import { products as productsTable } from '@meal-plan/db'
import { searchUsdaFoodDataCentral } from '@meal-plan/nutrition'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { callAgentsJson } from '$lib/server/agents-proxy'
import { requireUser } from '$lib/server/auth'
import { getDb } from '$lib/server/db'
import { apiOk, handleApiError, isUuid, parseJsonBody } from '$lib/server/http'
import { attachListingsToProducts, searchProductsCatalog, type ProductWithListings } from '$lib/server/products'
import { sanitizeSessionOverrides } from '$lib/server/session-overrides'

const ResearchProductSchema = z.object({
  query: z.string().trim().min(2, 'Please enter a product or swap query').max(500),
  householdId: z.string().uuid().nullable().optional(),
  /** auto (default) detects open-ended discovery prompts; discover forces 3–5 cards; single researches one product. */
  mode: z.enum(['auto', 'single', 'discover']).optional(),
  sessionOverrides: z.record(z.string(), z.unknown()).optional(),
})

const DISCOVERY_RE =
  /\b(ideas?|alternatives?|options?|swaps?|substitutes?|replacements?|suggest(ions)?|recommend(ations)?|find (me )?(new|some|other|better)|best|top \d|healthier|healthy|low[- ]?(cal(orie)?s?|carb|sugar|sodium|fat)|high[- ]?(protein|fiber)|zero[- ]?sugar|sugar[- ]?free|keto|grab[- ]and[- ]go|snacks|brands)\b/i

function isDiscoveryQuery(q: string): boolean {
  return DISCOVERY_RE.test(q)
}

function buildAgentMessage(query: string, discovery: boolean): string {
  if (!discovery) {
    return [
      query,
      '',
      'STRICT ATOMICITY: Save ONLY a single real-world purchasable/commercial atomic Product Card (NEVER homemade or assembled multi-dish meals).',
      'Fast execution budget: run 1-2 quick research_product / search_web calls max (avoid slow browser_session crawls unless strictly necessary), then IMMEDIATELY call save_product_card with real label macros, servingSizeText, servingWeightGrams, ingredientsText, storeListing if known, and imageUrl (leave imageUrl blank to auto-discover). Finish with a short summary.',
    ].join('\n')
  }
  return [
    query,
    '',
    'This is an open-ended product discovery request. Research 3–5 DISTINCT real commercial atomic products (different brands/product lines) that fit it (NEVER homemade or assembled meals).',
    'STRICT SPEED BUDGET (under 45 seconds): do at most ONE round of research_product / search_web calls and at most ONE optional round of extract_page calls — do NOT run multiple follow-up browsing rounds or browser_session. Immediately call save_product_card in parallel for ALL 3–5 distinct real products with real label macros, servingSizeText, servingWeightGrams, ingredientsText, a storeListing (lowercase chainSlug, productUrl, price) when known, and a real imageUrl (or leave imageUrl blank to auto-discover).',
    'Never invent products or numbers. Finish with a short ranked markdown summary of the top picks and why each is a good choice.',
  ].join('\n')
}

/* --------------------------------------------------------------------------
 * ai_jobs logging (raw SQL + try/catch so this route never hard-couples to the
 * table before its migration is applied)
 * ------------------------------------------------------------------------ */

function firstRowId(result: unknown): string | null {
  const rows = Array.isArray(result) ? result : ((result as { rows?: unknown[] } | null)?.rows ?? [])
  const id = (rows[0] as { id?: unknown } | undefined)?.id
  return typeof id === 'string' ? id : null
}

async function startResearchJob(params: { householdId: string | null; query: string; discovery: boolean }): Promise<string | null> {
  try {
    const title = `${params.discovery ? 'Discover products' : 'Research product'}: ${params.query}`.slice(0, 200)
    const steps = JSON.stringify([{ at: Date.now(), label: 'Product Researcher started', status: 'running' }])
    const payload = JSON.stringify({ query: params.query, mode: params.discovery ? 'discover' : 'single' })
    const res = await getDb().execute(sql`
      insert into ai_jobs (household_id, job_type, status, title, progress_pct, current_step, steps_json, payload_json, entity_type, started_at, attempts)
      values (${params.householdId}, 'research_product', 'running', ${title}, 10, 'Researching products on the web',
              ${steps}::jsonb, ${payload}::jsonb, 'product', now(), 1)
      returning id
    `)
    return firstRowId(res)
  } catch {
    return null
  }
}

async function finishResearchJob(
  jobId: string | null,
  outcome: { ok: boolean; summary: string; productIds: string[]; conversationId?: string | null; error?: string | null },
): Promise<void> {
  if (!jobId) return
  try {
    const status = outcome.ok ? 'completed' : 'failed'
    const step = JSON.stringify({
      at: Date.now(),
      label: outcome.ok ? `Saved ${outcome.productIds.length} product card(s)` : 'Research failed',
      detail: outcome.error ?? undefined,
      status: outcome.ok ? 'done' : 'error',
    })
    const result = JSON.stringify({ productIds: outcome.productIds, count: outcome.productIds.length })
    await getDb().execute(sql`
      update ai_jobs
         set status = ${status},
             progress_pct = 100,
             current_step = ${outcome.ok ? 'Done' : 'Failed'},
             summary = ${outcome.summary.slice(0, 2000)},
             result_json = ${result}::jsonb,
             error_text = ${outcome.error ?? null},
             conversation_id = coalesce(${outcome.conversationId ?? null}::uuid, conversation_id),
             steps_json = coalesce(steps_json, '[]'::jsonb) || jsonb_build_array(${step}::jsonb),
             entity_id = ${outcome.productIds[0] ?? null},
             completed_at = now(),
             updated_at = now()
       where id = ${jobId}
    `)
  } catch {
    // ai_jobs table missing or DB hiccup — never fail the research response over job bookkeeping
  }
}

/** Re-hydrates agent-returned cards with full active Postgres rows + store listings (and imageUrl). */
async function hydrateProductCards(rawCards: unknown): Promise<Array<ProductWithListings | Record<string, unknown>>> {
  const cards = Array.isArray(rawCards) ? (rawCards as Array<Record<string, unknown>>) : []
  if (!cards.length) return []
  const seen = new Set<string>()
  const unique = cards.filter((c) => {
    const id = typeof c.id === 'string' ? c.id : ''
    if (!id || seen.has(id)) return false
    seen.add(id)
    return true
  })
  const ids = unique.map((c) => c.id as string).filter((id) => isUuid(id))
  if (!ids.length) return unique
  try {
    const rows = await getDb()
      .select()
      .from(productsTable)
      .where(and(inArray(productsTable.id, ids), eq(productsTable.status, 'active')))
    const hydrated = await attachListingsToProducts(rows)
    const byId = new Map(hydrated.map((p) => [p.id, p]))
    // Return only active Postgres cards when UUID-matched (filters out any archived/quarantined card)
    return unique
      .map((c) => {
        const id = c.id as string
        if (isUuid(id)) return byId.get(id) ?? null
        return c
      })
      .filter((x): x is ProductWithListings | Record<string, unknown> => x !== null)
  } catch {
    return unique
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  try {
    const user = requireUser(locals ?? ({} as App.Locals))
    const body = await parseJsonBody(request, ResearchProductSchema)
    const householdId = locals.householdId ?? undefined
    const safeOverrides = sanitizeSessionOverrides(body.sessionOverrides, { isSiteAdmin: user.isAdmin })
    const discovery = body.mode === 'discover' || (body.mode !== 'single' && isDiscoveryQuery(body.query))
    const jobId = await startResearchJob({
      householdId: isUuid(householdId) ? householdId : null,
      query: body.query,
      discovery,
    })

    const overrides: Record<string, unknown> = {
      effort: 'low',
      ...(safeOverrides ?? {}),
    }

    const agentRes = await callAgentsJson<Record<string, unknown>>('/api/agents/product-researcher/turn', {
      method: 'POST',
      body: {
        householdId,
        scope: 'site',
        conversationKind: 'background_job',
        message: buildAgentMessage(body.query, discovery),
        sessionOverrides: overrides,
        maxSteps: discovery ? 6 : 5,
      },
      timeoutMs: 165_000,
    })

    let agentFailureReason: string | null = null
    if (agentRes.ok && agentRes.data) {
      let rawCards = Array.isArray(agentRes.data.productCards)
        ? [...(agentRes.data.productCards as Array<Record<string, unknown>>)]
        : []
      let responseText = typeof agentRes.data.response === 'string' ? agentRes.data.response : ''
      const conversationId =
        typeof agentRes.data.conversationId === 'string' && isUuid(agentRes.data.conversationId)
          ? agentRes.data.conversationId
          : null

      // Mandatory finalization wrap-up turn if the research turn ran cleanly but exhausted steps before calling save_product_card.
      const needsWrapUp =
        agentRes.data.ok !== false && (rawCards.length === 0 || (discovery && rawCards.length < 2))
      if (needsWrapUp && conversationId) {
        const wrapRes = await callAgentsJson<Record<string, unknown>>('/api/agents/product-researcher/turn', {
          method: 'POST',
          body: {
            householdId,
            scope: 'site',
            conversationId,
            conversationKind: 'background_job',
            message: discovery
              ? `Stop researching now. Using the real commercial atomic products and nutrition facts you already gathered for "${body.query}", call save_product_card RIGHT NOW for 3–5 distinct real products (leave imageUrl blank if you don't have one so it auto-discovers), then write a concise ranked summary.`
              : `Stop researching now. Using the nutrition facts you already gathered for "${body.query}", call save_product_card RIGHT NOW for the atomic commercial product, then write a concise summary.`,
            sessionOverrides: {
              ...overrides,
              effort: 'low',
              allowedTools: ['save_product_card'],
            },
            maxSteps: 6,
          },
          timeoutMs: 55_000,
        })
        if (wrapRes.ok && wrapRes.data) {
          if (Array.isArray(wrapRes.data.productCards)) {
            rawCards.push(...(wrapRes.data.productCards as Array<Record<string, unknown>>))
          }
          if (typeof wrapRes.data.response === 'string' && wrapRes.data.response.trim()) {
            responseText = wrapRes.data.response
          }
        }
      }

      const productCards = await hydrateProductCards(rawCards)
      if (productCards.length > 0 || agentRes.data.ok !== false) {
        const agentOk = agentRes.data.ok !== false && productCards.length > 0
        await finishResearchJob(jobId, {
          ok: agentOk,
          summary: responseText || `Saved ${productCards.length} product card(s)`,
          productIds: productCards.map((p) => String((p as { id?: unknown }).id ?? '')).filter(Boolean),
          conversationId,
          error: agentOk
            ? null
            : typeof agentRes.data.error === 'string'
              ? agentRes.data.error
              : 'No product cards were saved',
        })
        return apiOk({
          ...agentRes.data,
          response: responseText,
          productCards,
          discovery,
          jobId,
          via: 'product-researcher',
        })
      }

      agentFailureReason =
        typeof agentRes.data.error === 'string' && agentRes.data.error.trim()
          ? agentRes.data.error.trim()
          : 'AI product-researcher could not complete lookup'
    }

    // Graceful fallback when agents service is offline or failed: combine active local catalog + USDA FoodData Central
    const [localHits, usdaHits] = await Promise.all([
      searchProductsCatalog({ q: body.query, householdId: householdId ?? null, limit: 8 }).catch(() => ({
        products: [] as ProductWithListings[],
        total: 0,
      })),
      searchUsdaFoodDataCentral(body.query, undefined, 6).catch(() => []),
    ])

    const warning = agentFailureReason ?? agentRes.error ?? 'AI product-researcher agent is currently unavailable'
    await finishResearchJob(jobId, {
      ok: false,
      summary: `Agent unavailable — returned ${localHits.products.length} catalog matches`,
      productIds: [],
      error: warning,
    })

    return apiOk({
      via: 'usda-fallback',
      agentsOffline: Boolean(agentRes.offline),
      warning,
      discovery,
      jobId,
      response:
        localHits.products.length || usdaHits.length
          ? `AI agent service is unavailable, so we returned ${localHits.products.length} catalog matches and ${usdaHits.length} USDA FoodData Central results for "${body.query}".`
          : `AI agent service is unavailable and no direct matches were found for "${body.query}".`,
      productCards: localHits.products,
      usdaCandidates: usdaHits,
    })
  } catch (err) {
    return handleApiError(err, 'POST /api/products/research')
  }
}
