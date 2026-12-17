/**
 * Server-side Recipe Importer (5-Layer Cascade), Cookbook Dedup, Normalized Persistence,
 * and Deterministic Promotion Helpers (`apps/web`).
 *
 * Implements Section 4.3 & 4.4 of cookbook-wiki-smart-meals.md.
 */

import {
  extractRecipeFromUrl,
  safePublicFetch,
  validatePublicHttpUrl,
  type ExtractRecipeFromUrlOptions,
  type ExtractedRecipe,
  type RecipeExtractionLayer,
} from '@meal-plan/crawler'
import {
  cookbookRecipes,
  cookbookRevisions,
  cookbooks,
  dishFamilies,
  householdRecipeBindings,
  households,
  products,
  recipeIngredients,
  recipeRevisions,
  recipes,
  type MealPlanDb,
  type RecipeOriginType,
} from '@meal-plan/db'
import {
  computeRecipeFingerprint,
  isStapleIngredientKey,
  normalizeCanonicalIngredientKey,
  parseTypedIngredientLine,
  scorePromotionCandidate,
  stripPossessiveTitleNoise,
  type ParsedIngredientLine,
  type PromotionScoreResult,
} from '@meal-plan/domain'
import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm'
import { callAgentsJson } from './agents-proxy'
import { syncRecipeToMeili } from './db'
import { getAgentsAuthHeaders, getAgentsUrl } from './env'
import { isUuid } from './http'

/* ============================================================================
 * Parsing & Formatting Helpers (Backwards-Compatible Exports)
 * ============================================================================ */

export function parseIso8601DurationMinutes(iso: string | undefined): number | null {
  if (!iso) return null
  const match = iso.trim().match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i)
  if (!match) {
    const plain = Number(iso.replace(/[^0-9.]/g, ''))
    return Number.isFinite(plain) && plain > 0 ? Math.round(plain) : null
  }
  const days = Number(match[1] ?? 0)
  const hours = Number(match[2] ?? 0)
  const mins = Number(match[3] ?? 0)
  const secs = Number(match[4] ?? 0)
  const total = days * 1440 + hours * 60 + mins + Math.round(secs / 60)
  return total > 0 ? total : null
}

export function parseNumericField(raw: string | number | undefined): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0
  if (!raw) return 0
  const m = String(raw).match(/-?\d+(?:\.\d+)?/)
  if (!m) return 0
  const n = Number(m[0])
  return Number.isFinite(n) ? n : 0
}

export function parseServingsCount(raw: string | undefined): number {
  if (!raw) return 4
  const n = parseNumericField(raw)
  return n > 0 && n <= 100 ? n : 4
}

export function inferEffortLevel(
  prepMinutes: number | null,
  cookMinutes: number | null,
): 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend' {
  const total = (prepMinutes ?? 0) + (cookMinutes ?? 0)
  if (total > 0 && total <= 20) return 'quick_15'
  if (total > 0 && total <= 40) return 'weeknight_30'
  if (total > 90) return 'weekend'
  return 'weeknight_30'
}

export function parseIngredientLine(line: string): { name: string; amount: string } {
  const parsed = parseTypedIngredientLine(line)
  return {
    amount: parsed.amountText || '1',
    name: parsed.canonicalName || line.trim(),
  }
}

export function slugifyRecipeTitle(title: string): string {
  const base = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72)
  return base || 'recipe'
}

export function normalizeSourceUrlForDedup(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    u.hash = ''
    for (const k of [...u.searchParams.keys()]) {
      if (k.toLowerCase().startsWith('utm_') || k === 'fbclid' || k === 'gclid' || k === 'ref') {
        u.searchParams.delete(k)
      }
    }
    u.pathname = u.pathname.replace(/\/+$/, '') || '/'
    return u.toString()
  } catch {
    return rawUrl.trim()
  }
}

function extractSourceDomain(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '') || null
  } catch {
    return null
  }
}

/* ============================================================================
 * 5-Layer URL Importer & Hero Image Verification
 * ============================================================================ */

export interface ImportedRecipeDraft {
  title: string
  summary: string | null
  sourceUrl: string
  sourceName: string | null
  sourceAuthor: string | null
  imageUrl: string | null
  imageVerified: boolean
  servings: number
  prepMinutes: number | null
  cookMinutes: number | null
  effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
  equipmentTags: string[]
  tags: string[]
  ingredientsJson: Array<{ name: string; amount: string; grams?: number }>
  parsedIngredients: ParsedIngredientLine[]
  stepsJson: string[]
  ingredientFingerprint: string
  anchorFingerprint: string
  ingredientCoreKeys: string[]
  caloriesPerServing: number
  proteinPerServingG: number
  carbsPerServingG: number
  fatPerServingG: number
  fiberPerServingG: number
  sugarPerServingG: number
  saturatedFatPerServingG: number
  sodiumPerServingMg: number
  ratingValue: number | null
  ratingCount: number | null
  extracted: ExtractedRecipe
}

export function extractedRecipeToDraft(
  sourceUrl: string,
  extracted: ExtractedRecipe,
  opts?: { imageVerified?: boolean; imageUrlOverride?: string | null },
): ImportedRecipeDraft {
  const prepMinutes = parseIso8601DurationMinutes(extracted.prepTime)
  const cookMinutes = parseIso8601DurationMinutes(extracted.cookTime)
  const totalFallback = parseIso8601DurationMinutes(extracted.totalTime)
  const effectiveCook = cookMinutes ?? (prepMinutes === null && totalFallback !== null ? totalFallback : null)
  const nutr = extracted.nutrition ?? {}

  // Support inline section headers like "For the sauce:" while parsing via parseTypedIngredientLine
  const parsedIngredients: ParsedIngredientLine[] = []
  let activeSection: string | null = null
  for (const rawLine of extracted.ingredients) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    if (/^(?:for\s+the\s+|to\s+serve|garnish|dressing|sauce|marinade|topping).*:$/i.test(trimmed) || (trimmed.endsWith(':') && trimmed.length < 48 && !/\d/.test(trimmed))) {
      activeSection = trimmed.replace(/:$/, '').trim()
      continue
    }
    parsedIngredients.push(parseTypedIngredientLine(trimmed, activeSection))
  }

  const fp = computeRecipeFingerprint(
    parsedIngredients.map((i) => ({
      canonicalName: i.canonicalName,
      canonicalKey: i.canonicalKey,
      isStaple: i.isStaple,
      isOptional: i.isOptional,
    })),
  )

  const tags = [
    ...(extracted.categories ?? []),
    ...(extracted.cuisines ?? []),
    ...(extracted.keywords ?? []),
  ]
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 12)

  const rawImage = opts?.imageUrlOverride !== undefined ? opts.imageUrlOverride : (extracted.imageUrl ?? null)

  return {
    title: extracted.title.trim(),
    summary: extracted.description?.trim() || null,
    sourceUrl,
    sourceName: extracted.publisher?.trim() || extractSourceDomain(sourceUrl),
    sourceAuthor: extracted.author?.trim() || null,
    imageUrl: rawImage,
    imageVerified: Boolean(opts?.imageVerified),
    servings: parseServingsCount(extracted.servings),
    prepMinutes,
    cookMinutes: effectiveCook,
    effortLevel: inferEffortLevel(prepMinutes, effectiveCook),
    equipmentTags: [],
    tags,
    ingredientsJson: parsedIngredients.map((p) => ({
      name: p.canonicalName,
      amount: p.amountText,
      ...(p.grams !== null ? { grams: p.grams } : {}),
    })),
    parsedIngredients,
    stepsJson: extracted.instructions.map((s) => s.trim()).filter(Boolean),
    ingredientFingerprint: fp.ingredientFingerprint,
    anchorFingerprint: fp.anchorFingerprint,
    ingredientCoreKeys: fp.coreKeys,
    caloriesPerServing: Math.round(parseNumericField(nutr.calories)),
    proteinPerServingG: Math.round(parseNumericField(nutr.proteinContent) * 10) / 10,
    carbsPerServingG: Math.round(parseNumericField(nutr.carbohydrateContent) * 10) / 10,
    fatPerServingG: Math.round(parseNumericField(nutr.fatContent) * 10) / 10,
    fiberPerServingG: Math.round(parseNumericField(nutr.fiberContent) * 10) / 10,
    sugarPerServingG: Math.round(parseNumericField(nutr.sugarContent) * 10) / 10,
    saturatedFatPerServingG: Math.round(parseNumericField(nutr.saturatedFatContent) * 10) / 10,
    sodiumPerServingMg: Math.round(parseNumericField(nutr.sodiumContent)),
    ratingValue: typeof extracted.ratingValue === 'number' ? extracted.ratingValue : null,
    ratingCount: typeof extracted.ratingCount === 'number' ? extracted.ratingCount : null,
    extracted,
  }
}

/**
 * SSRF-hardened hero image verification via `safePublicFetch()` (DNS-validated, manual hops,
 * byte-capped). Rejects SVG, HTML hotlink pages, and private/internal addresses.
 */
export async function verifyRecipeHeroImage(
  imageUrl: string | null | undefined,
  options?: { signal?: AbortSignal; timeoutMs?: number; skipDnsCheck?: boolean; fetchImpl?: typeof fetch },
): Promise<{ verified: boolean; imageUrl: string | null }> {
  if (!imageUrl || !/^https?:\/\//i.test(imageUrl.trim())) {
    return { verified: false, imageUrl: null }
  }
  const cleanUrl = imageUrl.trim()
  if (/\.(svg|gif)(\?|$)/i.test(cleanUrl)) {
    return { verified: false, imageUrl: null }
  }

  const head = await safePublicFetch(cleanUrl, {
    method: 'HEAD',
    timeoutMs: options?.timeoutMs ?? 4_000,
    maxRedirects: 3,
    responseMode: 'bytes',
    signal: options?.signal,
    skipDnsCheck: options?.skipDnsCheck,
    fetchImpl: options?.fetchImpl,
  })
  if (head.ok) {
    const ct = head.contentType.toLowerCase()
    if (ct.startsWith('image/') && !ct.includes('svg')) {
      return { verified: true, imageUrl: head.finalUrl }
    }
  }

  // Some image CDNs reject HEAD (403/405); try a small byte-capped GET
  if (!head.ok && (head.status === 405 || head.status === 403) && !options?.signal?.aborted) {
    const probe = await safePublicFetch(cleanUrl, {
      method: 'GET',
      timeoutMs: options?.timeoutMs ?? 4_000,
      maxRedirects: 3,
      maxBytes: 24 * 1024,
      responseMode: 'bytes',
      signal: options?.signal,
      skipDnsCheck: options?.skipDnsCheck,
      fetchImpl: options?.fetchImpl,
    })
    if (probe.ok) {
      const ct = probe.contentType.toLowerCase()
      if (ct.startsWith('image/') && !ct.includes('svg') && probe.bytes.byteLength > 256) {
        return { verified: true, imageUrl: probe.finalUrl }
      }
    }
  }

  return { verified: false, imageUrl: null }
}

/** Optional Layer 5 bounded AI extraction fallback calling `recipe-hunter` with `effort: 'off'`. */
async function aiExtractRecipeViaAgents(params: {
  url: string
  title: string
  text: string
  householdId?: string
}): Promise<ExtractedRecipe | null> {
  const prompt = [
    'Extract a structured recipe from the following web page text. Respond with ONLY valid JSON matching:',
    '{"title": string, "servings": string, "prepTime": "PT15M", "cookTime": "PT20M", "description": string, "ingredients": string[], "instructions": string[], "nutrition": {"calories": string, "proteinContent": string, "carbohydrateContent": string, "fatContent": string, "fiberContent": string}}',
    'If the page is NOT an individual recipe (e.g. a roundup listicle, paywall, or article without ingredients), return {"notARecipe": true}.',
    `URL: ${params.url}`,
    `Page Title: ${params.title}`,
    'Page Text:',
    params.text.slice(0, 12_000),
  ].join('\n\n')

  const res = await callAgentsJson<{ ok?: boolean; response?: string }>('/api/agents/recipe-hunter/turn', {
    method: 'POST',
    timeoutMs: 18_000,
    body: {
      householdId: params.householdId,
      message: prompt,
      maxSteps: 1,
      allowedTools: [],
      sessionOverrides: { effort: 'off' },
    },
  })

  if (!res.ok || !res.data?.ok || !res.data.response) return null
  const raw = res.data.response.trim()
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced?.[1]?.trim() ?? raw
  const first = body.indexOf('{')
  const last = body.lastIndexOf('}')
  if (first === -1 || last === -1 || last <= first) return null
  try {
    const obj = JSON.parse(body.slice(first, last + 1)) as Record<string, unknown>
    if (obj.notARecipe) return null
    const title = typeof obj.title === 'string' ? obj.title.trim() : ''
    const ingredients = Array.isArray(obj.ingredients)
      ? obj.ingredients.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : []
    const instructions = Array.isArray(obj.instructions)
      ? obj.instructions.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : []
    if (!title || ingredients.length === 0) return null
    const nutrition =
      obj.nutrition && typeof obj.nutrition === 'object' && !Array.isArray(obj.nutrition)
        ? Object.fromEntries(
            Object.entries(obj.nutrition as Record<string, unknown>)
              .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
              .map(([k, v]) => [k, String(v)]),
          )
        : undefined
    return {
      title,
      servings: typeof obj.servings === 'string' ? obj.servings : undefined,
      prepTime: typeof obj.prepTime === 'string' ? obj.prepTime : undefined,
      cookTime: typeof obj.cookTime === 'string' ? obj.cookTime : undefined,
      description: typeof obj.description === 'string' ? obj.description : undefined,
      ingredients,
      instructions,
      nutrition,
    }
  } catch {
    return null
  }
}

export interface FetchRecipeFromUrlOptions {
  householdId?: string
  allowBrowserFallback?: boolean
  allowAiFallback?: boolean
  verifyImage?: boolean
  signal?: AbortSignal
  extractorOptions?: Partial<ExtractRecipeFromUrlOptions>
}

export type FetchRecipeFromUrlResult =
  | {
      ok: true
      draft: ImportedRecipeDraft
      layer: RecipeExtractionLayer
      finalUrl: string
    }
  | {
      ok: false
      status: number
      error: string
      blocked?: boolean
      filtered?: boolean
    }

/**
 * Full 5-layer single-URL recipe extractor (Section 4.4):
 * 1. SSRF-safe `safePublicFetch` (DNS-validated per hop, rejects single-label Docker hosts)
 * 2. Upgraded JSON-LD (`@graph`, `HowToSection`, `ImageObject`, full nutrition)
 * 3. HTML Microdata / RDFa fallback
 * 4. Isolated Playwright browser fallback (honoring `blocked: true` + soft-paywall check)
 * 5. Bounded AI extraction fallback (`effort: 'off'`, optional)
 * Plus `parseTypedIngredientLine()` + SSRF-safe hero image verification!
 */
export async function fetchAndExtractRecipeFromUrl(
  rawUrl: string,
  options: FetchRecipeFromUrlOptions = {},
): Promise<FetchRecipeFromUrlResult> {
  const staticCheck = validatePublicHttpUrl(rawUrl)
  if (!staticCheck.ok) {
    return { ok: false, status: 400, blocked: true, error: staticCheck.reason }
  }

  const extracted = await extractRecipeFromUrl(staticCheck.url.toString(), {
    rejectJunkSources: false,
    allowBrowserFallback: options.allowBrowserFallback ?? true,
    allowAiFallback: options.allowAiFallback ?? true,
    aiExtractFn:
      options.allowAiFallback !== false
        ? (params) => aiExtractRecipeViaAgents({ ...params, householdId: options.householdId })
        : undefined,
    timeoutMs: 12_000,
    signal: options.signal,
    ...(options.extractorOptions ?? {}),
  })

  if (!extracted.ok) {
    return {
      ok: false,
      status: extracted.status,
      error: extracted.error,
      blocked: extracted.blocked,
      filtered: extracted.filtered,
    }
  }

  let imageVerified = false
  let verifiedImageUrl: string | null = extracted.recipe.imageUrl ?? null
  if (verifiedImageUrl && options.verifyImage !== false) {
    const check = await verifyRecipeHeroImage(verifiedImageUrl, {
      signal: options.signal,
      skipDnsCheck: options.extractorOptions?.skipDnsCheck,
      fetchImpl: options.extractorOptions?.fetchImpl,
    })
    imageVerified = check.verified
    verifiedImageUrl = check.verified ? check.imageUrl : null
  }

  const draft = extractedRecipeToDraft(extracted.finalUrl, extracted.recipe, {
    imageVerified,
    imageUrlOverride: verifiedImageUrl,
  })

  return {
    ok: true,
    draft,
    layer: extracted.layer,
    finalUrl: extracted.finalUrl,
  }
}

/* ============================================================================
 * Instant Family + Global Cookbook Dedup Check
 * ============================================================================ */

export interface CookbookDedupResult {
  status: 'new' | 'already_in_family' | 'already_in_global' | 'similar_in_cookbook'
  matchedRecipeId: string | null
  matchedRecipeTitle: string | null
  matchedScope: 'global' | 'household' | null
  similarity: number | null
}

export async function checkRecipeCookbookDedup(
  db: MealPlanDb,
  householdId: string,
  candidate: {
    sourceUrl?: string | null
    title: string
    ingredientFingerprint?: string | null
    anchorFingerprint?: string | null
    ingredientCoreKeys?: readonly string[]
  },
): Promise<CookbookDedupResult> {
  const existing = await db
    .select({
      id: recipes.id,
      scope: recipes.scope,
      householdId: recipes.householdId,
      title: recipes.title,
      sourceUrl: recipes.sourceUrl,
      ingredientFingerprint: recipes.ingredientFingerprint,
      anchorFingerprint: recipes.anchorFingerprint,
      ingredientCoreKeys: recipes.ingredientCoreKeys,
    })
    .from(recipes)
    .where(
      and(
        isNull(recipes.archivedAt),
        or(eq(recipes.scope, 'global'), eq(recipes.householdId, householdId)),
      ),
    )
    .orderBy(desc(recipes.updatedAt))
    .limit(400)

  const normUrl = candidate.sourceUrl ? normalizeSourceUrlForDedup(candidate.sourceUrl) : null
  if (normUrl) {
    const urlHit = existing.find((r) => r.sourceUrl && normalizeSourceUrlForDedup(r.sourceUrl) === normUrl)
    if (urlHit) {
      return {
        status: urlHit.scope === 'global' ? 'already_in_global' : 'already_in_family',
        matchedRecipeId: urlHit.id,
        matchedRecipeTitle: urlHit.title,
        matchedScope: urlHit.scope,
        similarity: 1,
      }
    }
  }

  if (candidate.ingredientFingerprint) {
    const fpHit = existing.find((r) => r.ingredientFingerprint === candidate.ingredientFingerprint)
    if (fpHit) {
      return {
        status: fpHit.scope === 'global' ? 'already_in_global' : 'already_in_family',
        matchedRecipeId: fpHit.id,
        matchedRecipeTitle: fpHit.title,
        matchedScope: fpHit.scope,
        similarity: 0.96,
      }
    }
  }

  let bestScore = 0
  let bestRow: (typeof existing)[number] | null = null
  for (const row of existing) {
    const score = scorePromotionCandidate(
      {
        title: candidate.title,
        ingredientFingerprint: candidate.ingredientFingerprint ?? null,
        anchorFingerprint: candidate.anchorFingerprint ?? null,
        coreKeys: candidate.ingredientCoreKeys ?? [],
      },
      {
        title: row.title,
        ingredientFingerprint: row.ingredientFingerprint,
        anchorFingerprint: row.anchorFingerprint,
        coreKeys: Array.isArray(row.ingredientCoreKeys) ? row.ingredientCoreKeys : [],
      },
    )
    if (score.combinedScore > bestScore) {
      bestScore = score.combinedScore
      bestRow = row
    }
  }

  if (bestRow && bestScore >= 0.7) {
    return {
      status: 'similar_in_cookbook',
      matchedRecipeId: bestRow.id,
      matchedRecipeTitle: bestRow.title,
      matchedScope: bestRow.scope,
      similarity: bestScore,
    }
  }

  return {
    status: 'new',
    matchedRecipeId: null,
    matchedRecipeTitle: null,
    matchedScope: null,
    similarity: null,
  }
}

/* ============================================================================
 * Default Cookbook Helpers & Normalized Household Recipe Persistence
 * ============================================================================ */

type DbOrTx = Pick<MealPlanDb, 'select' | 'insert' | 'update' | 'delete'>

export async function ensureDefaultHouseholdCookbookTx(
  tx: DbOrTx,
  householdId: string,
  ownerUserId?: string | null,
): Promise<string> {
  const [existing] = await tx
    .select({ id: cookbooks.id })
    .from(cookbooks)
    .where(
      and(
        eq(cookbooks.householdId, householdId),
        eq(cookbooks.scope, 'household'),
        eq(cookbooks.isDefault, true),
        isNull(cookbooks.archivedAt),
      ),
    )
    .limit(1)
  if (existing) return existing.id

  const [hh] = await tx
    .select({ name: households.name })
    .from(households)
    .where(eq(households.id, householdId))
    .limit(1)
  const title = `${hh?.name?.trim() || 'Family'} Cookbook`
  const wikiMarkdown = `# ${title}\n\nYour household's favorite meals, tweaks, and local store-bound recipes.`

  const inserted = await tx
    .insert(cookbooks)
    .values({
      scope: 'household',
      householdId,
      ownerUserId: ownerUserId ?? null,
      slug: 'family-cookbook',
      title,
      description: `Default recipe collection for ${hh?.name?.trim() || 'your household'}.`,
      wikiMarkdown,
      visibility: 'household',
      isDefault: true,
      currentRevision: 1,
    })
    .onConflictDoNothing()
    .returning({ id: cookbooks.id })

  if (inserted[0]?.id) {
    await tx
      .insert(cookbookRevisions)
      .values({
        cookbookId: inserted[0].id,
        revisionNumber: 1,
        authorUserId: ownerUserId ?? null,
        authorType: 'system',
        changeType: 'create',
        summary: 'Initial Family Cookbook',
        snapshotJson: { title, scope: 'household', householdId },
        wikiMarkdown,
      })
      .onConflictDoNothing()
    return inserted[0].id
  }

  // Concurrent insert raced — re-fetch the winning default cookbook
  const [raced] = await tx
    .select({ id: cookbooks.id })
    .from(cookbooks)
    .where(
      and(
        eq(cookbooks.householdId, householdId),
        eq(cookbooks.scope, 'household'),
        eq(cookbooks.isDefault, true),
        isNull(cookbooks.archivedAt),
      ),
    )
    .limit(1)
  if (!raced) {
    throw new Error('Could not resolve default Family Cookbook')
  }
  return raced.id
}

export async function ensureGlobalMasterCookbookTx(tx: DbOrTx): Promise<string> {
  const [existing] = await tx
    .select({ id: cookbooks.id })
    .from(cookbooks)
    .where(and(eq(cookbooks.scope, 'global'), eq(cookbooks.isDefault, true), isNull(cookbooks.archivedAt)))
    .limit(1)
  if (existing) return existing.id

  const wikiMarkdown =
    '# Global Official Cookbook\n\nCanonical recipes stay brand-free so every household can bind them to their own local stores and favorite products.'

  const inserted = await tx
    .insert(cookbooks)
    .values({
      scope: 'global',
      householdId: null,
      slug: 'global-official-cookbook',
      title: 'Global Official Cookbook',
      description: 'Store-agnostic community and canonical recipes curated for every family.',
      wikiMarkdown,
      visibility: 'public_homelab',
      isDefault: true,
      currentRevision: 1,
    })
    .onConflictDoNothing()
    .returning({ id: cookbooks.id })

  if (inserted[0]?.id) {
    await tx
      .insert(cookbookRevisions)
      .values({
        cookbookId: inserted[0].id,
        revisionNumber: 1,
        authorType: 'system',
        changeType: 'create',
        summary: 'Initial Global Official Cookbook',
        snapshotJson: { title: 'Global Official Cookbook', scope: 'global' },
        wikiMarkdown,
      })
      .onConflictDoNothing()
    return inserted[0].id
  }

  const [raced] = await tx
    .select({ id: cookbooks.id })
    .from(cookbooks)
    .where(and(eq(cookbooks.scope, 'global'), eq(cookbooks.isDefault, true), isNull(cookbooks.archivedAt)))
    .limit(1)
  if (!raced) throw new Error('Could not resolve Global Official Cookbook')
  return raced.id
}

export async function generateUniqueRecipeSlugTx(
  tx: DbOrTx,
  scope: 'global' | 'household',
  householdId: string | null,
  title: string,
): Promise<string> {
  const base = slugifyRecipeTitle(title)
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate =
      attempt === 0 ? base : `${base.slice(0, 62)}-${Math.random().toString(36).slice(2, 7)}`
    const cond =
      scope === 'global'
        ? and(eq(recipes.scope, 'global'), eq(recipes.slug, candidate), isNull(recipes.archivedAt))
        : and(
            eq(recipes.scope, 'household'),
            eq(recipes.householdId, householdId!),
            eq(recipes.slug, candidate),
            isNull(recipes.archivedAt),
          )
    const [exists] = await tx.select({ id: recipes.id }).from(recipes).where(cond).limit(1)
    if (!exists) return candidate
  }
  return `${base.slice(0, 56)}-${Date.now().toString(36)}`
}

export interface SaveImportedRecipeInput {
  householdId: string
  userId: string
  cookbookId?: string | null
  sectionName?: string | null
  dishFamilyId?: string | null
  originType: RecipeOriginType
  title: string
  summary?: string | null
  sourceName?: string | null
  sourceAuthor?: string | null
  sourceUrl?: string | null
  imageUrl?: string | null
  servings: number
  prepMinutes?: number | null
  cookMinutes?: number | null
  effortLevel: 'quick_15' | 'weeknight_30' | 'batch_prep' | 'weekend'
  equipmentTags?: string[]
  tags?: string[]
  ingredients: Array<
    | string
    | {
        canonicalName: string
        canonicalKey?: string
        quantity?: number | null
        quantityMax?: number | null
        unit?: string | null
        amountText?: string
        packageSizeText?: string | null
        grams?: number | null
        prepNote?: string | null
        groupName?: string | null
        isOptional?: boolean
        isStaple?: boolean
      }
  >
  stepsJson: string[]
  wikiMarkdown?: string
  caloriesPerServing: number
  proteinPerServingG: number
  carbsPerServingG: number
  fatPerServingG: number
  fiberPerServingG: number
  sugarPerServingG?: number
  saturatedFatPerServingG?: number
  sodiumPerServingMg?: number
}

/**
 * Persists a normalized household recipe atomically (recipes + recipe_ingredients +
 * cookbook_recipes + recipe_revisions #1 + fingerprints) and syncs Meilisearch.
 */
export async function saveNormalizedHouseholdRecipe(
  db: MealPlanDb,
  input: SaveImportedRecipeInput,
) {
  const normalizedIngredients = input.ingredients.map((item, idx) => {
    if (typeof item === 'string') {
      const parsed = parseTypedIngredientLine(item)
      return {
        sortOrder: idx,
        groupName: parsed.groupName,
        canonicalName: parsed.canonicalName,
        canonicalKey: parsed.canonicalKey || 'ingredient',
        quantity: parsed.quantity,
        quantityMax: parsed.quantityMax,
        unit: parsed.unit,
        amountText: parsed.amountText || '1',
        packageSizeText: parsed.packageSizeText,
        grams: parsed.grams,
        prepNote: parsed.prepNote,
        isOptional: parsed.isOptional,
        isStaple: parsed.isStaple,
      }
    }
    const canonicalKey =
      item.canonicalKey?.trim().toLowerCase() ||
      normalizeCanonicalIngredientKey(item.canonicalName) ||
      'ingredient'
    return {
      sortOrder: idx,
      groupName: item.groupName ?? null,
      canonicalName: item.canonicalName.trim(),
      canonicalKey,
      quantity: item.quantity ?? null,
      quantityMax: item.quantityMax ?? null,
      unit: item.unit ?? null,
      amountText: item.amountText?.trim() || (item.quantity ? `${item.quantity}${item.unit ? ` ${item.unit}` : ''}` : '1'),
      packageSizeText: item.packageSizeText ?? null,
      grams: item.grams ?? null,
      prepNote: item.prepNote ?? null,
      isOptional: Boolean(item.isOptional),
      isStaple: Boolean(item.isStaple) || isStapleIngredientKey(canonicalKey),
    }
  })

  const fp = computeRecipeFingerprint(
    normalizedIngredients.map((i) => ({
      canonicalName: i.canonicalName,
      canonicalKey: i.canonicalKey,
      isStaple: i.isStaple,
      isOptional: i.isOptional,
    })),
  )

  const legacyIngredientsJson = normalizedIngredients.map((i) => ({
    name: i.canonicalName,
    amount: i.amountText,
    ...(i.grams !== null ? { grams: i.grams } : {}),
  }))

  const hasImportedNutrition =
    input.caloriesPerServing > 0 || input.proteinPerServingG > 0 || input.carbsPerServingG > 0 || input.fatPerServingG > 0

  const result = await db.transaction(async (tx) => {
    // Resolve target cookbook (verify tenant ownership if explicitly supplied)
    let targetCookbookId: string | null = null
    if (input.cookbookId && isUuid(input.cookbookId)) {
      const [book] = await tx
        .select({ id: cookbooks.id, scope: cookbooks.scope, householdId: cookbooks.householdId })
        .from(cookbooks)
        .where(and(eq(cookbooks.id, input.cookbookId), isNull(cookbooks.archivedAt)))
        .limit(1)
      if (book && book.scope !== 'global' && book.householdId === input.householdId) {
        targetCookbookId = book.id
      }
    }
    if (!targetCookbookId) {
      targetCookbookId = await ensureDefaultHouseholdCookbookTx(tx, input.householdId, input.userId)
    }

    // Validate dishFamilyId if provided
    let validDishFamilyId: string | null = null
    let dishFamilyName: string | null = null
    let dishFamilyPath: string | null = null
    if (input.dishFamilyId && isUuid(input.dishFamilyId)) {
      const [fam] = await tx
        .select({ id: dishFamilies.id, name: dishFamilies.name, path: dishFamilies.path })
        .from(dishFamilies)
        .where(eq(dishFamilies.id, input.dishFamilyId))
        .limit(1)
      if (fam) {
        validDishFamilyId = fam.id
        dishFamilyName = fam.name
        dishFamilyPath = fam.path
      }
    }

    const slug = await generateUniqueRecipeSlugTx(tx, 'household', input.householdId, input.title)
    const wikiMarkdown = input.wikiMarkdown?.trim() || ''

    const [created] = await tx
      .insert(recipes)
      .values({
        householdId: input.householdId,
        scope: 'household',
        slug,
        title: input.title.trim(),
        summary: input.summary ?? null,
        dishFamilyId: validDishFamilyId,
        originType: input.originType,
        sourceName: input.sourceName ?? null,
        sourceAuthor: input.sourceAuthor ?? null,
        sourceUrl: input.sourceUrl ?? null,
        imageUrl: input.imageUrl ?? null,
        servings: Math.max(0.25, input.servings || 4),
        prepMinutes: input.prepMinutes ?? null,
        cookMinutes: input.cookMinutes ?? null,
        effortLevel: input.effortLevel,
        equipmentTags: input.equipmentTags ?? [],
        tags: input.tags ?? [],
        allergens: [],
        kidFriendlyScore: null,
        ingredientsJson: legacyIngredientsJson,
        stepsJson: input.stepsJson,
        memberTweaksJson: {},
        ingredientFingerprint: fp.ingredientFingerprint,
        anchorFingerprint: fp.anchorFingerprint,
        ingredientCoreKeys: fp.coreKeys,
        caloriesPerServing: Math.round(input.caloriesPerServing || 0),
        proteinPerServingG: Math.round((input.proteinPerServingG || 0) * 10) / 10,
        carbsPerServingG: Math.round((input.carbsPerServingG || 0) * 10) / 10,
        fatPerServingG: Math.round((input.fatPerServingG || 0) * 10) / 10,
        fiberPerServingG: Math.round((input.fiberPerServingG || 0) * 10) / 10,
        sugarPerServingG: Math.round((input.sugarPerServingG || 0) * 10) / 10,
        saturatedFatPerServingG: Math.round((input.saturatedFatPerServingG || 0) * 10) / 10,
        sodiumPerServingMg: Math.round(input.sodiumPerServingMg || 0),
        macroSource: hasImportedNutrition ? 'imported_schema' : 'manual_override',
        wikiMarkdown,
        currentRevision: 1,
        createdByUserId: input.userId,
        updatedByUserId: input.userId,
      })
      .returning()

    const recipeRow = created!
    let insertedIngredients: Array<typeof recipeIngredients.$inferSelect> = []
    if (normalizedIngredients.length > 0) {
      insertedIngredients = await tx
        .insert(recipeIngredients)
        .values(
          normalizedIngredients.map((i) => ({
            recipeId: recipeRow.id,
            sortOrder: i.sortOrder,
            groupName: i.groupName,
            canonicalName: i.canonicalName,
            canonicalKey: i.canonicalKey,
            quantity: i.quantity,
            quantityMax: i.quantityMax,
            unit: i.unit,
            amountText: i.amountText,
            packageSizeText: i.packageSizeText,
            grams: i.grams,
            prepNote: i.prepNote,
            isOptional: i.isOptional,
            isStaple: i.isStaple,
            defaultProductId: null,
          })),
        )
        .returning()
    }

    await tx
      .insert(cookbookRecipes)
      .values({
        cookbookId: targetCookbookId,
        recipeId: recipeRow.id,
        sectionName: input.sectionName ?? null,
        sortOrder: 0,
        pinned: false,
        addedByUserId: input.userId,
      })
      .onConflictDoNothing()

    await tx.insert(recipeRevisions).values({
      recipeId: recipeRow.id,
      revisionNumber: 1,
      authorUserId: input.userId,
      authorType: 'user',
      changeType: input.originType === 'imported_url' || input.originType === 'ai_hunted' ? 'import' : 'create',
      summary:
        input.originType === 'ai_hunted'
          ? `Imported via AI Recipe Hunter from ${input.sourceName ?? 'web'}`
          : input.originType === 'imported_url'
            ? `Imported from ${input.sourceName ?? input.sourceUrl ?? 'URL'}`
            : 'Initial revision',
      snapshotJson: {
        title: recipeRow.title,
        servings: recipeRow.servings,
        ingredients: legacyIngredientsJson,
        stepsJson: recipeRow.stepsJson,
        sourceUrl: recipeRow.sourceUrl,
      },
      wikiMarkdown,
    })

    return {
      recipe: recipeRow,
      ingredients: insertedIngredients,
      cookbookId: targetCookbookId,
      dishFamilyName,
      dishFamilyPath,
    }
  })

  void syncRecipeToMeili(result.recipe, {
    cookbookIds: [result.cookbookId],
    dishFamilyName: result.dishFamilyName,
    dishFamilyPath: result.dishFamilyPath,
    ingredientNames: normalizedIngredients.map((i) => i.canonicalName),
  })

  return result
}

/** Fire-and-forget trigger for background Local Store Auto-Matcher on newly imported recipes. */
export function triggerRecipeStoreMatchAsync(recipeId: string, householdId: string, memberId?: string | null): void {
  const url = `${getAgentsUrl()}/api/recipes/${encodeURIComponent(recipeId)}/match-stores`
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAgentsAuthHeaders() },
    body: JSON.stringify({ householdId, memberId: memberId ?? undefined, background: true }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    // Non-fatal: user can also run Match All to Local Stores from Recipe Detail
  })
}

/* ============================================================================
 * Local Deterministic Promote-to-Global Fallback Analyzer
 * (Used cleanly if `agents` `/api/recipes/canonicalize` is offline/unmounted)
 * ============================================================================ */

const WEB_BRAND_STRIP_RE = new RegExp(
  '\\b(?:' +
    [
      'kirkland(?:\\s+signature)?',
      'great\\s+value',
      "member['’]?s\\s+mark",
      "trader\\s+joe['’]?s",
      'good\\s*&\\s*gather',
      'simple\\s+truth(?:\\s+organic)?',
      'kroger',
      'aldi',
      'meijer',
      'walmart',
      'costco',
      "martin['’]?s",
      "duke['’]?s?",
      "hellmann['’]?s?",
      'best\\s+foods',
      'kraft',
      'heinz',
      'starkist',
      'bumble\\s+bee',
      'chobani',
      'fage',
      'oikos',
      'fairlife',
      "nature['’]?s\\s+own",
      "dave['’]?s\\s+killer(?:\\s+bread)?",
      'sara\\s+lee',
      'tyson',
      'perdue',
      'tillamook',
      'sargento',
      'kerrygold',
      'barilla',
      "rao['’]?s?",
    ].join('|') +
    ')\\b',
  'gi',
)

export function stripPossessiveTitleWeb(originalTitle: string): {
  canonicalTitle: string
  variantDisplayName: string
} {
  const variantDisplayName = originalTitle.trim()
  let cleaned = variantDisplayName
    .replace(/^[A-Za-z]+['’]s\s+/i, '')
    .replace(/^(?:my|our|mom['’]?s|dad['’]?s|family['’]?s?)\s+/i, '')
    .replace(/\s*(?:#\d+|\bv\d+\b|\(\s*(?:version|v)\s*\d+\s*\))\s*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) cleaned = variantDisplayName
  const small = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with'])
  const canonicalTitle = cleaned
    .split(/\s+/)
    .map((w, idx, arr) => {
      const low = w.toLowerCase()
      if (idx > 0 && idx < arr.length - 1 && small.has(low)) return low
      return low.charAt(0).toUpperCase() + low.slice(1)
    })
    .join(' ')
  return { canonicalTitle, variantDisplayName }
}

export function stripBrandsFromIngredientWeb(
  rawName: string,
  extraBrand?: string | null,
): { canonicalName: string; canonicalKey: string; wasBrandStripped: boolean } {
  const before = rawName.trim()
  let working = before
  if (extraBrand && extraBrand.trim().length >= 2) {
    const escaped = extraBrand.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    working = working.replace(new RegExp(`\\b${escaped}(?:['’]s)?\\b`, 'gi'), ' ')
  }
  working = working
    .replace(WEB_BRAND_STRIP_RE, ' ')
    .replace(/^[,\-–—\s]+|[,\-–—\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const canonicalKey = normalizeCanonicalIngredientKey(working || before) || 'ingredient'
  if (!working) working = canonicalKey.replace(/_/g, ' ') || before
  return {
    canonicalName: working,
    canonicalKey,
    wasBrandStripped: working.toLowerCase() !== before.toLowerCase(),
  }
}

export async function runLocalDeterministicPromoteAnalysis(
  db: MealPlanDb,
  recipeId: string,
  householdId: string,
) {
  const [recipeRow] = await db
    .select()
    .from(recipes)
    .where(and(eq(recipes.id, recipeId), isNull(recipes.archivedAt)))
    .limit(1)
  if (!recipeRow || recipeRow.householdId !== householdId) return null
  if (recipeRow.scope === 'global' || recipeRow.householdId === null) {
    return { error: 'Recipe is already in the Global Official Cookbook.' as const }
  }

  const [ingRows, bindingRows, familyRows, globalRows] = await Promise.all([
    db
      .select()
      .from(recipeIngredients)
      .where(eq(recipeIngredients.recipeId, recipeRow.id))
      .orderBy(asc(recipeIngredients.sortOrder)),
    db
      .select()
      .from(householdRecipeBindings)
      .where(
        and(
          eq(householdRecipeBindings.householdId, householdId),
          eq(householdRecipeBindings.recipeId, recipeRow.id),
        ),
      ),
    db
      .select()
      .from(dishFamilies)
      .orderBy(asc(dishFamilies.depth), asc(dishFamilies.sortOrder), asc(dishFamilies.name)),
    db
      .select()
      .from(recipes)
      .where(and(eq(recipes.scope, 'global'), isNull(recipes.archivedAt)))
      .limit(200),
  ])

  const prodIds = new Set<string>()
  for (const i of ingRows) if (i.defaultProductId) prodIds.add(i.defaultProductId)
  for (const b of bindingRows) prodIds.add(b.productId)
  const validProdIds = [...prodIds].filter(isUuid)
  const prodRows =
    validProdIds.length > 0
      ? await db.select().from(products).where(sql`${products.id} = ANY(${validProdIds})`)
      : []
  const prodById = new Map(prodRows.map((p) => [p.id, p]))
  const bindingByIng = new Map(bindingRows.map((b) => [b.recipeIngredientId, b]))

  const { canonicalTitle, variantDisplayName } = stripPossessiveTitleWeb(recipeRow.title)
  let strippedLocalProductCount = 0

  const previewIngredients = ingRows.map((ing, idx) => {
    const binding = bindingByIng.get(ing.id)
    const boundProductId = binding?.productId ?? ing.defaultProductId ?? null
    const prod = boundProductId ? prodById.get(boundProductId) : undefined
    if (boundProductId) strippedLocalProductCount++
    const stripped = stripBrandsFromIngredientWeb(ing.canonicalName, prod?.brand)
    const canonicalKey = ing.canonicalKey?.trim().toLowerCase() || stripped.canonicalKey
    const isStaple = Boolean(ing.isStaple) || isStapleIngredientKey(canonicalKey)
    const fallbackCalories =
      Number(ing.fallbackCalories ?? 0) > 0
        ? Math.round(Number(ing.fallbackCalories))
        : prod
          ? Math.round(Number(prod.calories ?? 0))
          : 0
    return {
      sourceIngredientId: ing.id,
      sortOrder: ing.sortOrder ?? idx,
      groupName: ing.groupName ?? null,
      originalName: ing.canonicalName,
      canonicalName: stripped.canonicalName,
      canonicalKey,
      quantity: ing.quantity ?? null,
      quantityMax: ing.quantityMax ?? null,
      unit: ing.unit ?? null,
      amountText: ing.amountText || '1',
      packageSizeText: ing.packageSizeText ?? null,
      grams: ing.grams ?? null,
      prepNote: ing.prepNote ?? null,
      isOptional: Boolean(ing.isOptional),
      isStaple,
      wasBrandStripped: stripped.wasBrandStripped || Boolean(boundProductId),
      strippedProductId: boundProductId,
      strippedProductLabel: prod ? [prod.brand, prod.name].filter(Boolean).join(' ') : null,
      fallbackCalories,
      fallbackProteinG: Number(ing.fallbackProteinG ?? 0) || (prod ? Number(prod.proteinG ?? 0) : 0),
      fallbackCarbsG: Number(ing.fallbackCarbsG ?? 0) || (prod ? Number(prod.carbsG ?? 0) : 0),
      fallbackFatG: Number(ing.fallbackFatG ?? 0) || (prod ? Number(prod.fatG ?? 0) : 0),
      fallbackFiberG: Number(ing.fallbackFiberG ?? 0) || (prod ? Number(prod.fiberG ?? 0) : 0),
      fallbackSugarG: Number(ing.fallbackSugarG ?? 0) || (prod ? Number(prod.sugarG ?? 0) : 0),
      fallbackAddedSugarG: Number(ing.fallbackAddedSugarG ?? 0) || (prod ? Number(prod.addedSugarG ?? 0) : 0),
      fallbackSaturatedFatG: Number(ing.fallbackSaturatedFatG ?? 0) || (prod ? Number(prod.saturatedFatG ?? 0) : 0),
      fallbackSodiumMg: Number(ing.fallbackSodiumMg ?? 0) || (prod ? Number(prod.sodiumMg ?? 0) : 0),
      fallbackSource: ing.fallbackSource ?? (prod ? 'promoted_baseline' : 'manual_estimate'),
    }
  })

  const unresolvedWarnings = previewIngredients
    .filter((i) => !i.isStaple && (i.fallbackCalories <= 0 || !i.grams))
    .map((i) => ({
      sourceIngredientId: i.sourceIngredientId,
      canonicalName: i.canonicalName,
      canonicalKey: i.canonicalKey,
      reason:
        i.fallbackCalories <= 0 && !i.grams
          ? ('zero_calories_and_missing_grams' as const)
          : i.fallbackCalories <= 0
            ? ('zero_calories' as const)
            : ('missing_grams' as const),
      message:
        i.fallbackCalories <= 0
          ? `"${i.canonicalName}" has 0 kcal fallback nutrition — verify macros before promoting.`
          : `"${i.canonicalName}" has no gram weight.`,
    }))

  const fp = computeRecipeFingerprint(
    previewIngredients.map((i) => ({
      canonicalName: i.canonicalName,
      canonicalKey: i.canonicalKey,
      isStaple: i.isStaple,
      isOptional: i.isOptional,
    })),
  )

  const familyById = new Map(familyRows.map((f) => [f.id, f]))
  const candidates = globalRows
    .map((cand) => {
      const score: PromotionScoreResult = scorePromotionCandidate(
        {
          id: recipeRow.id,
          title: canonicalTitle,
          ingredientFingerprint: fp.ingredientFingerprint,
          anchorFingerprint: fp.anchorFingerprint,
          coreKeys: fp.coreKeys,
        },
        {
          id: cand.id,
          title: cand.title,
          ingredientFingerprint: cand.ingredientFingerprint,
          anchorFingerprint: cand.anchorFingerprint,
          coreKeys: Array.isArray(cand.ingredientCoreKeys) ? cand.ingredientCoreKeys : [],
        },
      )
      return {
        recipeId: cand.id,
        title: cand.title,
        slug: cand.slug,
        dishFamilyId: cand.dishFamilyId,
        dishFamilyName: cand.dishFamilyId ? (familyById.get(cand.dishFamilyId)?.name ?? null) : null,
        canonicalRecipeId: cand.canonicalRecipeId,
        currentRevision: cand.currentRevision,
        imageUrl: cand.imageUrl,
        servings: cand.servings,
        caloriesPerServing: Math.round(Number(cand.caloriesPerServing ?? 0)),
        proteinPerServingG: Math.round(Number(cand.proteinPerServingG ?? 0) * 10) / 10,
        carbsPerServingG: Math.round(Number(cand.carbsPerServingG ?? 0) * 10) / 10,
        fatPerServingG: Math.round(Number(cand.fatPerServingG ?? 0) * 10) / 10,
        fiberPerServingG: Math.round(Number(cand.fiberPerServingG ?? 0) * 10) / 10,
        macroDelta: {
          calories: Math.round(Number(recipeRow.caloriesPerServing ?? 0) - Number(cand.caloriesPerServing ?? 0)),
          proteinG: Math.round((Number(recipeRow.proteinPerServingG ?? 0) - Number(cand.proteinPerServingG ?? 0)) * 10) / 10,
          carbsG: Math.round((Number(recipeRow.carbsPerServingG ?? 0) - Number(cand.carbsPerServingG ?? 0)) * 10) / 10,
          fatG: Math.round((Number(recipeRow.fatPerServingG ?? 0) - Number(cand.fatPerServingG ?? 0)) * 10) / 10,
          fiberG: Math.round((Number(recipeRow.fiberPerServingG ?? 0) - Number(cand.fiberPerServingG ?? 0)) * 10) / 10,
        },
        score,
        retrievedVia: ['core_keys_gin'] as string[],
      }
    })
    .filter((c) => c.score.combinedScore >= 0.25 || c.score.exactFingerprintMatch || c.score.exactAnchorMatch)
    .sort((a, b) => b.score.combinedScore - a.score.combinedScore)
    .slice(0, 8)

  // Day-1 Empty Global Guard
  const top = candidates[0] ?? null
  const recommendedAction =
    !top
      ? ('new_canonical' as const)
      : top.score.suggestedAction
  const verdict =
    recommendedAction === 'wiki_merge'
      ? ('same_recipe_wiki_tip' as const)
      : recommendedAction === 'linked_variant'
        ? ('variant' as const)
        : ('distinct_dish' as const)

  const cleanTitleLower = stripPossessiveTitleNoise(canonicalTitle)
  const matchedFamily =
    (recipeRow.dishFamilyId ? familyById.get(recipeRow.dishFamilyId) : undefined) ??
    familyRows.find(
      (f) =>
        cleanTitleLower.includes(f.name.toLowerCase()) ||
        (Array.isArray(f.aliases) && f.aliases.some((a) => cleanTitleLower.includes(a.toLowerCase()))),
    ) ??
    null

  const memberTweakKeys = Object.keys(recipeRow.memberTweaksJson ?? {}).filter(
    (k) => Boolean(recipeRow.memberTweaksJson?.[k]?.trim()),
  )
  const strippedPrivateItems = [
    ...(memberTweakKeys.length > 0
      ? [
          {
            kind: 'member_tweaks' as const,
            label: `${memberTweakKeys.length} Family Member Tweak${memberTweakKeys.length === 1 ? '' : 's'}`,
            detail: `Private plating notes (${memberTweakKeys.join(', ')}) stay strictly in your Family copy.`,
          },
        ]
      : []),
    ...(strippedLocalProductCount > 0
      ? [
          {
            kind: 'local_product_binding' as const,
            label: `${strippedLocalProductCount} Local Store Product Binding${strippedLocalProductCount === 1 ? '' : 's'}`,
            detail: 'Global ingredients become brand-free; your family bindings are cloned privately onto the new Global recipe.',
          },
        ]
      : []),
    ...(recipeRow.sourceFoodLogId
      ? [
          {
            kind: 'source_food_log' as const,
            label: 'Personal Food Log Provenance',
            detail: 'Source food log link is stripped from the public Global entry.',
          },
        ]
      : []),
  ]

  return {
    ok: true as const,
    sourceRecipeId: recipeRow.id,
    sourceTitle: recipeRow.title,
    variantDisplayName,
    isEmptyGlobalCatalog: globalRows.length === 0,
    allowVariantOrWikiMerge: candidates.length > 0,
    verdict,
    recommendedAction,
    matchedCanonicalRecipeId: verdict === 'distinct_dish' ? null : (top?.recipeId ?? null),
    matchedCanonicalTitle: verdict === 'distinct_dish' ? null : (top?.title ?? null),
    suggestedDishFamilyId: matchedFamily?.id ?? null,
    suggestedDishFamilyName: matchedFamily?.name ?? null,
    suggestedDishFamilyPath: matchedFamily?.path ?? null,
    variantDiffSummary:
      verdict === 'variant' && top
        ? top.score.addedKeys.length > 0
          ? `Adds ${top.score.addedKeys.join(', ')}`
          : `Variation of ${top.title}`
        : null,
    suggestedWikiTip:
      verdict === 'same_recipe_wiki_tip'
        ? `### Variation Note (${variantDisplayName})\n${recipeRow.wikiMarkdown?.trim() || 'Family preparation note.'}`
        : null,
    rationale:
      candidates.length === 0
        ? 'No matching Global Official recipes exist yet — publishing as a brand-free Canonical Recipe.'
        : `Deterministic similarity check against ${candidates.length} Global candidate(s).`,
    confidence: top ? Math.max(0.6, top.score.combinedScore) : 0.98,
    usedAiJudge: false,
    fingerprint: {
      ingredientFingerprint: fp.ingredientFingerprint,
      anchorFingerprint: fp.anchorFingerprint,
      coreKeys: fp.coreKeys,
      anchorKeys: fp.anchorKeys,
    },
    globalPreview: {
      canonicalTitle,
      summary: recipeRow.summary ?? null,
      servings: recipeRow.servings,
      prepMinutes: recipeRow.prepMinutes,
      cookMinutes: recipeRow.cookMinutes,
      effortLevel: recipeRow.effortLevel,
      equipmentTags: recipeRow.equipmentTags ?? [],
      tags: recipeRow.tags ?? [],
      allergens: recipeRow.allergens ?? [],
      stepsJson: recipeRow.stepsJson ?? [],
      wikiMarkdown: recipeRow.wikiMarkdown ?? '',
      ingredients: previewIngredients,
      strippedPrivateItems,
      strippedLocalProductCount,
      perServingMacros: {
        calories: Math.round(Number(recipeRow.caloriesPerServing ?? 0)),
        proteinG: Math.round(Number(recipeRow.proteinPerServingG ?? 0) * 10) / 10,
        carbsG: Math.round(Number(recipeRow.carbsPerServingG ?? 0) * 10) / 10,
        fatG: Math.round(Number(recipeRow.fatPerServingG ?? 0) * 10) / 10,
        fiberG: Math.round(Number(recipeRow.fiberPerServingG ?? 0) * 10) / 10,
        sugarG: Math.round(Number(recipeRow.sugarPerServingG ?? 0) * 10) / 10,
        addedSugarG: Math.round(Number(recipeRow.addedSugarPerServingG ?? 0) * 10) / 10,
        saturatedFatG: Math.round(Number(recipeRow.saturatedFatPerServingG ?? 0) * 10) / 10,
        sodiumMg: Math.round(Number(recipeRow.sodiumPerServingMg ?? 0)),
      },
    },
    unresolvedWarnings,
    candidates,
    dishFamilies: familyRows.map((f) => ({
      id: f.id,
      parentId: f.parentId ?? null,
      nodeKind: f.nodeKind,
      slug: f.slug,
      path: f.path,
      depth: f.depth,
      name: f.name,
      aliases: Array.isArray(f.aliases) ? f.aliases : [],
    })),
  }
}
