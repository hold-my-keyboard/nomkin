export interface ExtractedRecipeInstructionSection {
  name?: string
  steps: string[]
}

export interface ExtractedRecipe {
  title: string
  imageUrl?: string
  servings?: string
  prepTime?: string
  cookTime?: string
  totalTime?: string
  description?: string
  author?: string
  publisher?: string
  keywords?: string[]
  categories?: string[]
  cuisines?: string[]
  ratingValue?: number
  ratingCount?: number
  ingredients: string[]
  instructions: string[]
  instructionSections?: ExtractedRecipeInstructionSection[]
  nutrition?: Record<string, string>
}

export interface ExtractedProduct {
  name: string
  brand?: string
  sku?: string
  gtin?: string
  imageUrl?: string
  priceCents?: number
  currency?: string
  availability?: string
  description?: string
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&frac12;/gi, '½')
    .replace(/&frac14;/gi, '¼')
    .replace(/&frac34;/gi, '¾')
    .replace(/&deg;/gi, '°')
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number(dec)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
}

export function cleanSchemaText(input: unknown): string {
  if (typeof input !== 'string') return ''
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function collectJsonLdNodes(node: unknown, out: unknown[], seen: WeakSet<object>): void {
  if (!node || typeof node !== 'object') return
  if (seen.has(node)) return
  seen.add(node)

  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdNodes(item, out, seen)
    return
  }

  const obj = node as Record<string, unknown>
  out.push(obj)

  if (Array.isArray(obj['@graph'])) {
    for (const child of obj['@graph']) collectJsonLdNodes(child, out, seen)
  }
  if (obj.mainEntity && typeof obj.mainEntity === 'object') {
    collectJsonLdNodes(obj.mainEntity, out, seen)
  }
  if (obj.mainEntityOfPage && typeof obj.mainEntityOfPage === 'object') {
    collectJsonLdNodes(obj.mainEntityOfPage, out, seen)
  }
  if (Array.isArray(obj.itemListElement)) {
    for (const child of obj.itemListElement) {
      if (child && typeof child === 'object') {
        const rec = child as Record<string, unknown>
        if (rec.item && typeof rec.item === 'object') {
          collectJsonLdNodes(rec.item, out, seen)
        }
      }
    }
  }
}

export function extractJsonLdBlocks(html: string): unknown[] {
  const results: unknown[] = []
  const seen = new WeakSet<object>()
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(html)) !== null) {
    const raw = match[1]?.trim()
    if (!raw) continue
    try {
      const parsed = JSON.parse(raw)
      collectJsonLdNodes(parsed, results, seen)
    } catch {
      // Ignore malformed third-party JSON-LD blocks
    }
  }
  return results
}

function hasSchemaType(node: Record<string, unknown>, target: string): boolean {
  const t = node['@type']
  const normTarget = target.toLowerCase()
  const matches = (v: unknown) => {
    if (typeof v !== 'string') return false
    const low = v.toLowerCase()
    return low === normTarget || low.endsWith(`/${normTarget}`) || low.endsWith(`:${normTarget}`)
  }
  if (typeof t === 'string') return matches(t)
  if (Array.isArray(t)) return t.some(matches)
  return false
}

export function extractImageUrlFromSchema(rawImage: unknown): string | undefined {
  if (!rawImage) return undefined
  if (typeof rawImage === 'string') {
    const trimmed = rawImage.trim()
    return /^https?:\/\//i.test(trimmed) ? trimmed : undefined
  }
  if (Array.isArray(rawImage)) {
    // Prefer largest ImageObject with valid http(s) URL, else first valid URL
    let bestUrl: string | undefined
    let bestWidth = -1
    for (const item of rawImage) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>
        const url = extractImageUrlFromSchema(rec.url ?? rec.contentUrl)
        const w = typeof rec.width === 'number' ? rec.width : Number(rec.width ?? 0)
        if (url && (bestUrl === undefined || (Number.isFinite(w) && w > bestWidth))) {
          bestUrl = url
          bestWidth = Number.isFinite(w) ? w : bestWidth
        }
      } else {
        const url = extractImageUrlFromSchema(item)
        if (url && !bestUrl) bestUrl = url
      }
    }
    return bestUrl
  }
  if (typeof rawImage === 'object') {
    const rec = rawImage as Record<string, unknown>
    return extractImageUrlFromSchema(rec.url ?? rec.contentUrl ?? rec['@id'])
  }
  return undefined
}

function extractEntityName(raw: unknown): string | undefined {
  if (typeof raw === 'string') return cleanSchemaText(raw) || undefined
  if (Array.isArray(raw)) {
    const names = raw.map(extractEntityName).filter((v): v is string => Boolean(v))
    return names.length > 0 ? names.join(', ') : undefined
  }
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>
    if (typeof rec.name === 'string') return cleanSchemaText(rec.name) || undefined
  }
  return undefined
}

function extractStringList(raw: unknown): string[] | undefined {
  if (typeof raw === 'string') {
    const list = raw
      .split(',')
      .map((s) => cleanSchemaText(s))
      .filter(Boolean)
    return list.length > 0 ? list : undefined
  }
  if (Array.isArray(raw)) {
    const list = raw
      .flatMap((v) => (typeof v === 'string' ? v.split(',') : []))
      .map((s) => cleanSchemaText(s))
      .filter(Boolean)
    return list.length > 0 ? list : undefined
  }
  return undefined
}

function extractInstructionsRecursive(
  rawSteps: unknown,
  flatOut: string[],
  sectionsOut: ExtractedRecipeInstructionSection[],
): void {
  if (!rawSteps) return

  if (typeof rawSteps === 'string') {
    const lines = rawSteps
      .split(/\r?\n+/)
      .map((s) => cleanSchemaText(s))
      .filter(Boolean)
    flatOut.push(...lines)
    return
  }

  if (Array.isArray(rawSteps)) {
    const looseSteps: string[] = []
    for (const item of rawSteps) {
      if (typeof item === 'string') {
        const text = cleanSchemaText(item)
        if (text) {
          flatOut.push(text)
          looseSteps.push(text)
        }
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>
        if (hasSchemaType(rec, 'HowToSection') || Array.isArray(rec.itemListElement)) {
          const sectionName = typeof rec.name === 'string' ? cleanSchemaText(rec.name) : undefined
          const sectionSteps: string[] = []
          const nested = rec.itemListElement ?? rec.steps
          extractInstructionsRecursive(nested, sectionSteps, [])
          if (sectionSteps.length > 0) {
            flatOut.push(...sectionSteps)
            sectionsOut.push({ ...(sectionName ? { name: sectionName } : {}), steps: sectionSteps })
          }
        } else {
          const stepText = cleanSchemaText(rec.text ?? rec.description ?? rec.name)
          if (stepText) {
            flatOut.push(stepText)
            looseSteps.push(stepText)
          }
        }
      }
    }
    if (looseSteps.length > 0 && sectionsOut.length === 0) {
      sectionsOut.push({ steps: looseSteps })
    }
    return
  }

  if (typeof rawSteps === 'object') {
    const rec = rawSteps as Record<string, unknown>
    if (Array.isArray(rec.itemListElement)) {
      extractInstructionsRecursive(rec.itemListElement, flatOut, sectionsOut)
    } else {
      const text = cleanSchemaText(rec.text ?? rec.description ?? rec.name)
      if (text) flatOut.push(text)
    }
  }
}

function extractNutritionMap(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k.startsWith('@')) continue
    if (typeof v === 'string' && v.trim()) out[k] = cleanSchemaText(v)
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = String(v)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function extractRecipeFromJsonLd(blocks: readonly unknown[]): ExtractedRecipe | null {
  // Flatten any nested @graph/mainEntity passed directly (e.g. from unit tests or browser service)
  const flattened: unknown[] = []
  const seen = new WeakSet<object>()
  collectJsonLdNodes(blocks, flattened, seen)

  const node = flattened.find(
    (b): b is Record<string, unknown> =>
      Boolean(b && typeof b === 'object' && hasSchemaType(b as Record<string, unknown>, 'Recipe')),
  )
  if (!node || typeof node.name !== 'string') return null

  const title = cleanSchemaText(node.name)
  if (!title) return null

  const rawIngredients = node.recipeIngredient ?? node.ingredients
  const ingredients = Array.isArray(rawIngredients)
    ? rawIngredients
        .map((x) => (typeof x === 'string' ? cleanSchemaText(x) : ''))
        .filter(Boolean)
    : typeof rawIngredients === 'string'
      ? rawIngredients
          .split(/\r?\n+/)
          .map((x) => cleanSchemaText(x))
          .filter(Boolean)
      : []

  const instructions: string[] = []
  const instructionSections: ExtractedRecipeInstructionSection[] = []
  extractInstructionsRecursive(node.recipeInstructions, instructions, instructionSections)

  const imageUrl = extractImageUrlFromSchema(node.image)

  let servings: string | undefined
  if (typeof node.recipeYield === 'string') servings = cleanSchemaText(node.recipeYield)
  else if (typeof node.recipeYield === 'number' && Number.isFinite(node.recipeYield)) {
    servings = String(node.recipeYield)
  } else if (Array.isArray(node.recipeYield) && node.recipeYield.length > 0) {
    servings = cleanSchemaText(String(node.recipeYield[0] ?? ''))
  }

  let ratingValue: number | undefined
  let ratingCount: number | undefined
  if (node.aggregateRating && typeof node.aggregateRating === 'object') {
    const agg = node.aggregateRating as Record<string, unknown>
    const rv = Number(agg.ratingValue)
    const rc = Number(agg.ratingCount ?? agg.reviewCount)
    if (Number.isFinite(rv) && rv > 0) ratingValue = rv
    if (Number.isFinite(rc) && rc >= 0) ratingCount = Math.round(rc)
  }

  return {
    title,
    imageUrl,
    servings: servings || undefined,
    prepTime: typeof node.prepTime === 'string' ? node.prepTime : undefined,
    cookTime: typeof node.cookTime === 'string' ? node.cookTime : undefined,
    totalTime: typeof node.totalTime === 'string' ? node.totalTime : undefined,
    description: typeof node.description === 'string' ? cleanSchemaText(node.description) || undefined : undefined,
    author: extractEntityName(node.author),
    publisher: extractEntityName(node.publisher),
    keywords: extractStringList(node.keywords),
    categories: extractStringList(node.recipeCategory),
    cuisines: extractStringList(node.recipeCuisine),
    ratingValue,
    ratingCount,
    ingredients,
    instructions,
    ...(instructionSections.length > 0 ? { instructionSections } : {}),
    nutrition: extractNutritionMap(node.nutrition),
  }
}

export function extractProductFromJsonLd(blocks: readonly unknown[]): ExtractedProduct | null {
  const flattened: unknown[] = []
  const seen = new WeakSet<object>()
  collectJsonLdNodes(blocks, flattened, seen)

  const node = flattened.find(
    (b): b is Record<string, unknown> =>
      Boolean(b && typeof b === 'object' && hasSchemaType(b as Record<string, unknown>, 'Product')),
  )
  if (!node || typeof node.name !== 'string') return null

  const offersRaw = Array.isArray(node.offers) ? node.offers[0] : node.offers
  const offers = offersRaw && typeof offersRaw === 'object' ? (offersRaw as Record<string, unknown>) : undefined
  const priceNum = offers?.price !== undefined ? Number(offers.price) : NaN

  const brand = extractEntityName(node.brand)

  return {
    name: cleanSchemaText(node.name),
    brand,
    sku: typeof node.sku === 'string' ? node.sku : undefined,
    gtin:
      typeof node.gtin13 === 'string'
        ? node.gtin13
        : typeof node.gtin12 === 'string'
          ? node.gtin12
          : typeof node.gtin === 'string'
            ? node.gtin
            : undefined,
    imageUrl: extractImageUrlFromSchema(node.image),
    priceCents: Number.isFinite(priceNum) ? Math.round(priceNum * 100) : undefined,
    currency: typeof offers?.priceCurrency === 'string' ? offers.priceCurrency : undefined,
    availability: typeof offers?.availability === 'string' ? offers.availability : undefined,
    description: typeof node.description === 'string' ? cleanSchemaText(node.description) : undefined,
  }
}
