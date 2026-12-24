import {
  iso2ToIso3CountryCode,
  normalizeCountryCode,
} from '@meal-plan/domain'
import {
  haversineMiles,
  isWithinShoppingBoundary,
  polygonBoundingBox,
  type GeoPoint,
  type ShoppingBoundary,
} from '@meal-plan/stores'

export interface DiscoveredStore {
  name: string
  chainSlug: string
  storeRole: 'primary' | 'bulk' | 'deals' | 'farmers_market' | 'specialty' | 'delivery'
  address: string | null
  zipCode: string | null
  latitude: number
  longitude: number
  distanceMiles: number
  websiteUrl: string | null
  supportsPickup: boolean
  supportsDelivery: boolean
  insideBoundary?: boolean
  aiReason?: string | null
  source: 'arcgis' | 'osm-overpass' | 'photon' | 'nominatim' | 'store-scout'
}

export interface LocationSuggestion {
  label: string
  city?: string | null
  state?: string | null
  countryCode?: string | null
  zipCode?: string | null
  lat: number
  lng: number
}

export function inferChainAndRole(name: string, tags?: Record<string, string>): {
  chainSlug: string
  storeRole: DiscoveredStore['storeRole']
  supportsPickup: boolean
  supportsDelivery: boolean
} {
  const lower = name.toLowerCase()
  const amenity = (tags?.amenity ?? '').toLowerCase()
  const shop = (tags?.shop ?? '').toLowerCase()

  if (lower.includes('walmart express') || lower.includes('superama')) {
    return { chainSlug: 'walmart-express', storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('walmart')) {
    return { chainSlug: 'walmart', storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('costco')) {
    return { chainSlug: 'costco', storeRole: 'bulk', supportsPickup: false, supportsDelivery: true }
  }
  if (lower.includes("sam's club") || lower.includes('sams club')) {
    return { chainSlug: 'sams-club', storeRole: 'bulk', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('city club')) {
    return { chainSlug: 'city-club', storeRole: 'bulk', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes("bj's") || lower.includes('bjs wholesale')) {
    return { chainSlug: 'bjs', storeRole: 'bulk', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('soriana')) {
    return { chainSlug: 'soriana', storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('chedraui') || /\bsuper\s?che\b/.test(lower)) {
    return { chainSlug: 'chedraui', storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('la comer') || lower.includes('lacomer') || lower.includes('fresko') || lower.includes('city market')) {
    return { chainSlug: slugifyStoreName(name), storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (/\bh-?e-?b\b/.test(lower) || lower.includes('casa ley') || lower.includes('calimax') || /\bal\s?super\b/.test(lower) || lower.includes('carrefour') || lower.includes('mercadona') || lower.includes('tesco')) {
    return { chainSlug: slugifyStoreName(name), storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('bodega aurrera') || lower.includes('bodega aurrerá') || lower.includes('aurrera') || lower.includes('aurrerá') || lower.includes('tiendas 3b') || /\b3b\b/.test(lower) || lower.includes('tiendas neto') || /\bbara\b/.test(lower)) {
    return { chainSlug: slugifyStoreName(name), storeRole: 'deals', supportsPickup: false, supportsDelivery: true }
  }
  if ((lower.includes("martin's") || lower.includes('martin’s') || /\bmartins\b/.test(lower)) && !/plumb|plump|auto|tire|repair|law|dental|realty|church/.test(lower)) {
    return { chainSlug: 'martins', storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('food lion')) {
    return { chainSlug: 'food-lion', storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('wegmans')) {
    return { chainSlug: 'wegmans', storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('giant')) {
    return { chainSlug: 'giant', storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('weis')) {
    return { chainSlug: 'weis', storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('harris teeter')) {
    return { chainSlug: 'harris-teeter', storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('safeway') || lower.includes('publix') || lower.includes('meijer') || lower.includes('kroger') || lower.includes('target')) {
    return { chainSlug: slugifyStoreName(name), storeRole: 'primary', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('aldi')) {
    return { chainSlug: 'aldi', storeRole: 'deals', supportsPickup: true, supportsDelivery: true }
  }
  if (lower.includes('lidl')) {
    return { chainSlug: 'lidl', storeRole: 'deals', supportsPickup: false, supportsDelivery: true }
  }
  if (lower.includes('trader joe')) {
    return { chainSlug: 'trader-joes', storeRole: 'specialty', supportsPickup: false, supportsDelivery: false }
  }
  if (lower.includes('whole foods') || lower.includes('sprouts') || lower.includes('fresh market')) {
    return { chainSlug: slugifyStoreName(name), storeRole: 'specialty', supportsPickup: true, supportsDelivery: true }
  }
  if (
    lower.includes('sharp shopper') ||
    lower.includes('grocery outlet') ||
    lower.includes('save a lot') ||
    lower.includes('save-a-lot') ||
    lower.includes('dollar general') ||
    lower.includes('family dollar') ||
    lower.includes('dollar tree')
  ) {
    return {
      chainSlug: slugifyStoreName(name),
      storeRole: 'deals',
      supportsPickup: false,
      supportsDelivery: false,
    }
  }
  if (
    shop === 'convenience' ||
    shop === 'pharmacy' ||
    /\b(handy\s*mart|sheetz|wawa|7-?eleven|royal\s*farms|circle\s*k|speedway|rutters|rutter[’']?s|quiktrip|casey[’']?s|love[’']?s|pilot|flying\s*j|loves\s*travel|convenience|mini\s*mart|food\s*mart|xpress|cvs|walgreens|rite\s*aid|oxxo|kiosko|farmacias?\s*guadalajara|minisuper|mini\s*super|abarrotes)\b/.test(
      lower,
    )
  ) {
    return {
      chainSlug: slugifyStoreName(name),
      storeRole: 'specialty',
      supportsPickup: false,
      supportsDelivery: false,
    }
  }
  if (
    lower.includes('supermarket') ||
    lower.includes('supermercado') ||
    lower.includes('megamart') ||
    lower.includes('food maxx') ||
    lower.includes('foodmaxx')
  ) {
    return {
      chainSlug: slugifyStoreName(name),
      storeRole: 'primary',
      supportsPickup: false,
      supportsDelivery: false,
    }
  }
  if (
    lower.includes('tianguis') ||
    lower.includes('mercado de abastos') ||
    lower.includes('mercado municipal')
  ) {
    return {
      chainSlug: 'farmers-market',
      storeRole: 'farmers_market',
      supportsPickup: false,
      supportsDelivery: false,
    }
  }
  if (
    shop === 'health_food' ||
    shop === 'organic' ||
    shop === 'butcher' ||
    shop === 'greengrocer' ||
    shop === 'bakery' ||
    shop === 'seafood' ||
    /\b(meat|meats|butcher|seafood|beef|slaughter|deli|mercado|latin|international|asian|indian|caribbean|halal|kosher|organic|natural foods|carnicer[ií]a|fruter[ií]a|verduler[ií]a|cremer[ií]a|pescader[ií]a|panader[ií]a|tortiller[ií]a|poller[ií]a)\b/.test(lower)
  ) {
    return {
      chainSlug: slugifyStoreName(name),
      storeRole: 'specialty',
      supportsPickup: false,
      supportsDelivery: false,
    }
  }
  if (
    amenity === 'marketplace' ||
    shop === 'farm' ||
    lower.includes('farmers market') ||
    lower.includes("farmer's market") ||
    lower.includes('farm stand') ||
    lower.includes('farm market') ||
    lower.includes('farm produce') ||
    lower.includes('fruit market') ||
    lower.includes('orchard') ||
    /\bcsa\b/.test(lower) ||
    /\bfarm\b/.test(lower) ||
    lower.includes('homestead')
  ) {
    return {
      chainSlug: 'farmers-market',
      storeRole: 'farmers_market',
      supportsPickup: false,
      supportsDelivery: false,
    }
  }
  if (shop === 'wholesale' || shop === 'warehouse_club') {
    return {
      chainSlug: slugifyStoreName(name),
      storeRole: 'bulk',
      supportsPickup: false,
      supportsDelivery: false,
    }
  }

  return {
    chainSlug: slugifyStoreName(name),
    storeRole: 'primary',
    supportsPickup: false,
    supportsDelivery: false,
  }
}

export function slugifyStoreName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'local-grocer'
  )
}

function isPostalCodeLike(input: string): boolean {
  const clean = input.trim()
  return (
    /^\d{4,6}(?:-\d{3,4})?$/.test(clean) || // MX, US, DE, FR, ES, AU, BR, IN, etc.
    /^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/.test(clean) || // Canada
    /^[A-Za-z]{1,2}\d[A-Za-z\d]?\s*\d[A-Za-z]{2}$/.test(clean) // UK
  )
}

export async function geocodePostalCode(
  postalCode: string,
  options?: { countryCode?: string | null; fetchImpl?: typeof fetch },
): Promise<{
  lat: number
  lng: number
  displayName?: string
  countryCode?: string | null
} | null> {
  const clean = postalCode.trim()
  if (!clean) return null
  const doFetch = options?.fetchImpl ?? fetch
  const iso2 = normalizeCountryCode(options?.countryCode)
  const iso3 = iso2ToIso3CountryCode(iso2)

  try {
    const au = new URL('https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates')
    au.searchParams.set('f', 'json')
    au.searchParams.set('SingleLine', clean)
    if (iso3) {
      au.searchParams.set('countryCode', iso3)
    }
    au.searchParams.set('outFields', 'Country')
    au.searchParams.set('maxLocations', '1')
    const ares = await doFetch(au, { signal: AbortSignal.timeout(5000) })
    if (ares.ok) {
      const aj = (await ares.json()) as {
        candidates?: Array<{
          address?: string
          location?: { x?: number; y?: number }
          attributes?: { Country?: string }
        }>
      }
      const c = aj.candidates?.[0]
      if (typeof c?.location?.y === 'number' && typeof c?.location?.x === 'number') {
        return {
          lat: c.location.y,
          lng: c.location.x,
          displayName: c.address,
          countryCode: normalizeCountryCode(c.attributes?.Country) ?? iso2,
        }
      }
    }
  } catch {
    // Fall back to Nominatim
  }

  try {
    const url = new URL('https://nominatim.openstreetmap.org/search')
    if (isPostalCodeLike(clean) && iso2) {
      url.searchParams.set('postalcode', clean)
      url.searchParams.set('countrycodes', iso2.toLowerCase())
    } else {
      url.searchParams.set('q', clean)
      if (iso2) {
        url.searchParams.set('countrycodes', iso2.toLowerCase())
      }
    }
    url.searchParams.set('format', 'json')
    url.searchParams.set('addressdetails', '1')
    url.searchParams.set('limit', '1')

    const res = await doFetch(url, {
      headers: {
        'User-Agent': 'MealPlanOS/0.1 (self-hosted family meal planner)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    })
    if (!res.ok) return null
    const json = (await res.json()) as Array<{
      lat?: string
      lon?: string
      display_name?: string
      address?: { country_code?: string }
    }>
    const first = json[0]
    if (!first?.lat || !first?.lon) return null
    const lat = Number(first.lat)
    const lng = Number(first.lon)
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
    return {
      lat,
      lng,
      displayName: first.display_name,
      countryCode: normalizeCountryCode(first.address?.country_code) ?? iso2,
    }
  } catch {
    return null
  }
}

/** Backwards-compatible alias for `geocodePostalCode`. */
export const geocodeZipCode = geocodePostalCode

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] }
  properties?: {
    name?: string
    street?: string
    housenumber?: string
    city?: string
    town?: string
    village?: string
    state?: string
    postcode?: string
    country?: string
    countrycode?: string
    osm_key?: string
    osm_value?: string
  }
}

function formatPhotonAddress(p: NonNullable<PhotonFeature['properties']>): string | null {
  const street = [p.housenumber, p.street].filter(Boolean).join(' ')
  const city = p.city || p.town || p.village
  const parts = [street, city, p.state, p.postcode, p.country].filter(Boolean)
  return parts.length > 0 ? parts.join(', ') : null
}

/** Fast live international autocomplete for cities, postal/ZIP codes, and home addresses. */
export async function searchLocationsAutocomplete(
  query: string,
  limit = 6,
  options?: { countryCode?: string | null; fetchImpl?: typeof fetch },
): Promise<LocationSuggestion[]> {
  const q = query.trim()
  if (q.length < 2) return []

  const doFetch = options?.fetchImpl ?? fetch
  const preferredCountry = normalizeCountryCode(options?.countryCode)

  // Exact postal-code fast path when a household country is configured (prevents MX/US 5-digit collisions)
  if (isPostalCodeLike(q) && preferredCountry) {
    const postalHit = await geocodePostalCode(q, { countryCode: preferredCountry, fetchImpl: doFetch })
    if (postalHit) {
      return [
        {
          label: postalHit.displayName ?? `${q} (${preferredCountry})`,
          countryCode: postalHit.countryCode ?? preferredCountry,
          zipCode: q,
          lat: postalHit.lat,
          lng: postalHit.lng,
        },
      ]
    }
  }

  try {
    const url = new URL('https://photon.komoot.io/api/')
    url.searchParams.set('q', q)
    url.searchParams.set('limit', String(Math.min(18, limit * 3)))

    const res = await doFetch(url, {
      headers: {
        'User-Agent': 'MealPlanOS/0.1 (self-hosted family meal planner)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    })
    if (res.ok) {
      const json = (await res.json()) as { features?: PhotonFeature[] }
      const prioritized: LocationSuggestion[] = []
      const others: LocationSuggestion[] = []
      const seen = new Set<string>()
      for (const f of json.features ?? []) {
        const coords = f.geometry?.coordinates
        const p = f.properties
        if (!coords || !p) continue
        // Skip random retail shops when searching for a city, postal code, or home address
        if (p.osm_key === 'shop' || p.osm_key === 'amenity') continue
        const [lng, lat] = coords
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue
        const city = p.city || p.town || p.village || null
        const countryCode = normalizeCountryCode(p.countrycode)
        const pieces = [p.name, formatPhotonAddress(p)].filter(Boolean)
        const label = [...new Set(pieces)].join(' — ')
        if (!label) continue
        const key = `${label.toLowerCase()}@${lat.toFixed(2)},${lng.toFixed(2)}`
        if (seen.has(key)) continue
        seen.add(key)
        const item: LocationSuggestion = {
          label,
          city,
          state: p.state ?? null,
          countryCode,
          zipCode: p.postcode ?? null,
          lat,
          lng,
        }
        if (preferredCountry && countryCode === preferredCountry) {
          prioritized.push(item)
        } else {
          others.push(item)
        }
      }
      const combined = [...prioritized, ...others].slice(0, limit)
      if (combined.length > 0) return combined
    }
  } catch {
    // Fall through to Nominatim
  }

  const runNominatim = async (countryFilter: string | null): Promise<LocationSuggestion[]> => {
    try {
      const url = new URL('https://nominatim.openstreetmap.org/search')
      url.searchParams.set('q', q)
      if (countryFilter) {
        url.searchParams.set('countrycodes', countryFilter.toLowerCase())
      }
      url.searchParams.set('format', 'json')
      url.searchParams.set('addressdetails', '1')
      url.searchParams.set('limit', String(limit))
      const res = await doFetch(url, {
        headers: {
          'User-Agent': 'MealPlanOS/0.1 (self-hosted family meal planner)',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(7000),
      })
      if (!res.ok) return []
      const json = (await res.json()) as Array<{
        lat?: string
        lon?: string
        display_name?: string
        address?: {
          postcode?: string
          city?: string
          town?: string
          village?: string
          state?: string
          country_code?: string
        }
      }>
      return json
        .map((item) => ({
          label: item.display_name ?? q,
          city: item.address?.city ?? item.address?.town ?? item.address?.village ?? null,
          state: item.address?.state ?? null,
          countryCode: normalizeCountryCode(item.address?.country_code) ?? countryFilter,
          zipCode: item.address?.postcode ?? null,
          lat: Number(item.lat),
          lng: Number(item.lon),
        }))
        .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng))
    } catch {
      return []
    }
  }

  if (preferredCountry) {
    const scoped = await runNominatim(preferredCountry)
    if (scoped.length > 0) return scoped
  }
  return await runNominatim(null)
}

function buildStoreQueryVariants(raw: string): string[] {
  const q = raw.trim()
  const variants: string[] = []
  const add = (v: string) => {
    const clean = v.trim()
    if (clean && !variants.includes(clean)) variants.push(clean)
  }
  const lower = q.toLowerCase()

  const aliases: Array<[RegExp, string[]]> = [
    [/\bmartin[’']?s?\b/i, ["Martin's Food", "Martin's Super", "Martin's"]],
    [/\bwal-?mart\b/i, ['Walmart Supercenter', 'Walmart Express', 'Walmart']],
    [/\bcostco\b/i, ['Costco Wholesale', 'Costco']],
    [/\bsam[’']?s\b/i, ["Sam's Club", "Sam's"]],
    [/\bbj[’']?s\b/i, ["BJ's Wholesale", "BJ's"]],
    [/\btrader joe[’']?s?\b/i, ["Trader Joe's"]],
    [/\bwhole\s*foods?\b/i, ['Whole Foods Market', 'Whole Foods']],
    [/\bfood\s*lion\b/i, ['Food Lion']],
    [/\bsharp\s*shopper\b/i, ['Sharp Shopper Grocery Outlet', 'Sharp Shopper']],
    [/\baurrer[aá]\b/i, ['Bodega Aurrera', 'Bodega Aurrera Express']],
    [/\bsoriana\b/i, ['Soriana Híper', 'Soriana Mercado', 'Soriana']],
    [/\bchedraui\b/i, ['Chedraui Selecto', 'Chedraui']],
    [/\bla\s*comer\b/i, ['La Comer', 'Fresko']],
    [/\bheb\b/i, ['H-E-B', 'HEB']],
    [/\bfarmacias?\s*gdl\b/i, ['Farmacias Guadalajara']],
  ]
  for (const [re, replacements] of aliases) {
    if (re.test(lower)) {
      for (const rep of replacements) add(q.replace(re, rep))
    }
  }

  // Strip trailing colloquial possessive 's' ("aldis" -> "aldi", "krogers" -> "kroger")
  const dePlural = q.replace(/\b([a-z]{4,})[’']?s\b/gi, '$1')
  if (dePlural !== q) add(dePlural)

  // Generic possessive fallback: "daves" -> "dave's"
  if (!q.includes("'") && !q.includes('’')) {
    const possessive = q.replace(/\b([a-z]{3,})s\b/gi, "$1's")
    if (possessive !== q) add(possessive)
  }

  add(q)
  return variants.slice(0, 3)
}

const STRICT_FOOD_SHOP_TAGS = new Set([
  'supermarket',
  'wholesale',
  'warehouse_club',
  'grocery',
  'greengrocer',
  'farm',
  'health_food',
  'organic',
  'butcher',
  'seafood',
  'bakery',
  'deli',
  'cheese',
  'dairy',
  'spices',
  'frozen_food',
])

const FOOD_STORE_TAGS = new Set([
  ...STRICT_FOOD_SHOP_TAGS,
  'convenience',
  'department_store',
  'marketplace',
])

const BIG_BOX_GROCERY_RE =
  /\b(walmart|wal-mart|target|costco|sam[’']?s\s+club|city\s*club|bj[’']?s|meijer|fred\s+meyer|bi-mart|winco|soriana|chedraui|bodega\s*aurrer[aá]|aurrer[aá]|la\s*comer|fresko|city\s*market|h-?e-?b|superama|casa\s*ley|calimax|alsuper|carrefour|mercadona|tesco)\b/i

const SUB_DEPARTMENT_RE =
  /\b(photo\s*center|vision\s*center|optical|tire\s*&?\s*lube|auto\s*care\s*center|money\s*center|garden\s*center|food\s*court|gasoline|fuel\s*center|liquor\s*store|demonstration\s*service)\b/i

const RETAIL_PHARMACY_CHAIN_RE = /\b(cvs|walgreens|rite\s*aid|farmacias?\s*guadalajara)\b/i

const CONVENIENCE_FOOD_CHAIN_RE =
  /\b(handy\s*mart|sheetz|wawa|7-?eleven|royal\s*farms|circle\s*k|speedway|rutter[’']?s|quiktrip|casey[’']?s|dollar\s*general|family\s*dollar|food\s*mart|mini\s*mart|quick\s*stop|kwik\s*stop|convenience|country\s*store|general\s*store|oxxo|kiosko|tiendas?\s*3b|tiendas?\s*neto|minisuper|mini\s*super|abarrotes)\b/i

const RESTAURANT_EATERY_RE =
  /\b(pizza|pizzeria|tacos|taqueria|grill|bistro|cafe|coffee|donuts|doughnuts|bagels|burgers|bbq|barbecue|steakhouse|sushi|noodles|kitchen|catering|ciderworks|brewery|brewing|winery|distillery|pub|tavern|saloon|diner|eatery|ice\s*cream|creamery|gelato|wings|sub\s*shop|sandwich\s*shop|gringo\s*gordo)\b/i

const CORPORATE_NON_RETAIL_RE =
  /\b(shopping\s*center|plaza|mall|growers\s*association|association|product\s*company|enterprises|holdings|distribution|foodservice|logistics|inc\.?$|livestock\s*exchange|schenck\s*foods|matas\s*inc)\b/i

const ALWAYS_NON_FOOD_RE =
  /\b(remodel\w*|plumb\w*|plump\w*|hvac|roofing|electri\w*|construct\w*|contractor|landscap\w*|excavat\w*|paving|flooring|cabinet\w*|drywall|auto(?:motive|body|works)?|motors|tire|tires|muffler|collision|car\s*wash|towing|mechanic|repair|realty|real\s*estate|mortgage|insurance|attorney|law\s*(?:office|firm)|legal|dental|dentist|orthodont\w*|chiropract\w*|clinic|medical|hospital|veterinar\w*|salon|barber|nail\s*spa|tattoo|laundromat|dry\s*clean\w*|self\s*storage|u-?haul|credit\s*union|church|chapel|ministr\w*|school|academy|daycare|funeral|cemetery|hotel|motel|apartments|fitness|crossfit|vape|smoke\s*shop|tobacco|dispensary|pawn|firearms|gun\s*shop|lumber|sign\s*shop|signs\s+business|t-?shirts|printing|kennel|grooming|mattress|furniture|appliance|abc\s*store|wine\s*&?\s*spirits|flea\s*market|feed\s*(?:&|and)\s*supply|tractor\s*supply|antique\s*(?:mall|shop|market)|gem\s*&\s*float|world\s*of\s*healing|bin\s*royal|nibblins|my\s*buddy[’']?s\s*nuts|the\s*other\s*store)\b/i

const SOFT_NON_FOOD_RE = /\b(bank|gym|hardware|spa|painting|storage)\b/i

const EXPLICIT_FOOD_WORD_RE =
  /\b(grocery|grocer|supermarket|supermercado|market|mercado|tianguis|foods|food\s*store|butcher|meats|produce|orchard|farm|dairy|deli|seafood|organic|megamart|food\s*maxx|foodmaxx|sharp\s*shopper|aldi|lidl|costco|walmart|martin[’']?s|wegmans|kroger|giant|weis|publix|safeway|target|trader\s*joe|whole\s*foods|sprouts|food\s*lion|beef|prime|handy\s*mart|sheetz|wawa|7-?eleven|royal\s*farms|circle\s*k|speedway|cvs|walgreens|rite\s*aid|dollar\s*general|family\s*dollar|convenience|mini\s*mart|food\s*mart|soriana|chedraui|bodega\s*aurrer[aá]|aurrer[aá]|la\s*comer|fresko|city\s*market|city\s*club|h-?e-?b|superama|tiendas?\s*3b|tiendas?\s*neto|oxxo|kiosko|farmacias?\s*guadalajara|carnicer[ií]a|fruter[ií]a|verduler[ií]a|cremer[ií]a|pescader[ií]a|panader[ií]a|tortiller[ií]a|abarrotes|minisuper|mini\s*super|carrefour|mercadona|tesco)\b/i

export function getNonFoodRejectionReason(
  name: string,
  tags?: Record<string, string>,
  options?: { allowConvenience?: boolean; arcgisType?: string },
): string | null {
  const clean = name.trim()
  if (!clean) return 'Unnamed map pin'

  const arcType = (options?.arcgisType ?? '').toLowerCase()
  const isRetailDrugstore = RETAIL_PHARMACY_CHAIN_RE.test(clean)
  const isConvenienceFood = CONVENIENCE_FOOD_CHAIN_RE.test(clean) || arcType === 'convenience store'

  // Reject pump-only chain fuel stations (e.g. "Costco Gas Station", "Walmart Fuel Center") while keeping real convenience food marts (Handy Mart, Sheetz, 7-Eleven, Wawa, etc.)
  if ((arcType.includes('gas station') || arcType.includes('fuel')) && !isConvenienceFood) {
    return 'Pump-only fuel station'
  }
  // Reject in-store pharmacy counters (e.g. "Costco Pharmacy", "Walmart Pharmacy") while keeping standalone CVS / Walgreens / Rite Aid
  if ((arcType.includes('pharmacy') || /\bpharmacy\b/i.test(clean)) && !isRetailDrugstore) {
    return 'In-store or clinic pharmacy counter'
  }
  if (arcType.includes('restaurant') || arcType.includes('fast food') || arcType.includes('bar')) {
    return 'Restaurant / eatery'
  }
  if (arcType === 'department store' && !BIG_BOX_GROCERY_RE.test(clean)) {
    return 'Non-grocery department store'
  }

  if (SUB_DEPARTMENT_RE.test(clean)) return 'Store sub-department (photo/fuel/optical)'
  if (ALWAYS_NON_FOOD_RE.test(clean)) return 'Non-grocery retail or service business'
  if (
    CORPORATE_NON_RETAIL_RE.test(clean) &&
    !/\b(orchards?|farm|market|mercado|supermarket|supermercado|grocery|mart|soriana|chedraui|walmart|costco|aurrer[aá]|la\s*comer|fresko|h-?e-?b)\b/i.test(
      clean,
    )
  ) {
    return 'Corporate / wholesale / non-retail listing'
  }
  if (
    RESTAURANT_EATERY_RE.test(clean) &&
    !/\b(supermarket|grocery|grocer|farm\s*market|farmers?\s*market|meat|butcher|handy\s*mart|sheetz|wawa|7-?eleven)\b/i.test(clean)
  ) {
    return 'Restaurant / prepared eatery'
  }
  if (
    SOFT_NON_FOOD_RE.test(clean) &&
    !isRetailDrugstore &&
    !isConvenienceFood &&
    !/\b(supermarket|grocery|grocer|farm\s*market|farmers?\s*market|butcher|meats)\b/i.test(clean)
  ) {
    return 'Non-grocery retail shop'
  }

  const shop = (tags?.shop ?? '').toLowerCase()
  const amenity = (tags?.amenity ?? '').toLowerCase()

  if (
    amenity &&
    amenity !== 'marketplace' &&
    !(amenity === 'pharmacy' && isRetailDrugstore) &&
    !(amenity === 'fuel' && isConvenienceFood) &&
    ['fuel', 'restaurant', 'fast_food', 'cafe', 'bar', 'pub', 'pharmacy', 'bank', 'atm', 'parking', 'school', 'place_of_worship'].includes(
      amenity,
    )
  ) {
    return `Non-grocery OSM amenity (${amenity})`
  }
  if (shop && ['kiosk', 'chemist', 'hardware', 'doityourself', 'clothes', 'furniture'].includes(shop)) {
    return `Non-grocery shop (${shop})`
  }
  if (shop === 'department_store' && !BIG_BOX_GROCERY_RE.test(clean)) {
    return 'Non-grocery department store'
  }

  if (arcType === 'farm') {
    if (!/\b(market|orchard|fruit|produce|csa|family\s*farm|homestead|dairy|berry|berries|eggs|meat|beef|farm\s*stand)\b/i.test(clean)) {
      return 'Private / non-retail farm listing'
    }
  }

  if (isRetailDrugstore || isConvenienceFood) return null

  if (
    arcType &&
    ['grocery', 'market', 'food and beverage shop', 'department store', 'farm', 'convenience store', 'pharmacy', 'other shops and service'].includes(
      arcType,
    )
  ) {
    if (arcType === 'other shops and service' && !BIG_BOX_GROCERY_RE.test(clean) && !EXPLICIT_FOOD_WORD_RE.test(clean)) {
      return 'Non-grocery shop'
    }
    return null
  }

  if (amenity === 'marketplace' || STRICT_FOOD_SHOP_TAGS.has(shop) || shop === 'convenience') return null
  if (shop === 'department_store' && BIG_BOX_GROCERY_RE.test(clean)) return null
  if (!shop && !amenity && EXPLICIT_FOOD_WORD_RE.test(clean)) return null

  return 'Unverified non-grocery listing'
}

export function isNonFoodBusinessName(name: string): boolean {
  const clean = name.trim()
  if (!clean) return true
  if (SUB_DEPARTMENT_RE.test(clean) || ALWAYS_NON_FOOD_RE.test(clean)) return true
  if (CORPORATE_NON_RETAIL_RE.test(clean) && !/\b(orchards?|farm|market|supermarket|grocery)\b/i.test(clean)) return true
  if (SOFT_NON_FOOD_RE.test(clean) && !EXPLICIT_FOOD_WORD_RE.test(clean)) return true
  return false
}

export function isValidFoodStoreCandidate(
  name: string,
  tags?: Record<string, string>,
  options?: { allowConvenience?: boolean; arcgisType?: string },
): boolean {
  return getNonFoodRejectionReason(name, tags, options) === null
}

export function normalizeStreetKey(address: string | null | undefined): string | null {
  if (!address) return null
  const firstPart = address.split(',')[0] ?? ''
  const m = firstPart.match(/\b(\d{1,6})\s+([a-z0-9\s.'-]{3,})/i)
  if (!m) return null
  const num = m[1]!
  const street = m[2]!
    .toLowerCase()
    .replace(/\b(north|south|east|west|n|s|e|w|rd|road|st|street|ave|avenue|blvd|boulevard|dr|drive|ln|lane|pike|hwy|highway|ct|court|plz|plaza|ste|suite|unit)\b/g, ' ')
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 14)
  if (!street) return null
  return `${num}:${street}`
}

function normalizeForMatch(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[’'`.,/_-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function editDistanceAtMost(a: string, b: string, maxDist: number): boolean {
  if (Math.abs(a.length - b.length) > maxDist) return false
  if (a === b) return true
  const m = a.length
  const n = b.length
  let prev = new Array<number>(n + 1)
  let curr = new Array<number>(n + 1)
  for (let j = 0; j <= n; j++) prev[j] = j
  for (let i = 1; i <= m; i++) {
    curr[0] = i
    let rowMin = curr[0]!
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost)
      if (curr[j]! < rowMin) rowMin = curr[j]!
    }
    if (rowMin > maxDist) return false
    ;[prev, curr] = [curr, prev]
  }
  return prev[n]! <= maxDist
}

function fuzzyMatchesStore(haystackRaw: string, queryRaw: string): boolean {
  const hay = normalizeForMatch(haystackRaw)
  const q = normalizeForMatch(queryRaw)
  if (!q) return false
  if (hay.includes(q)) return true

  // Space-insensitive match: "foodlion" <-> "food lion", "wal mart" <-> "walmart"
  const hayNoSpace = hay.replace(/\s+/g, '')
  const qNoSpace = q.replace(/\s+/g, '')
  if (qNoSpace.length >= 3 && hayNoSpace.includes(qNoSpace)) return true

  // Token-level match with possessive/plural stem ("aldis" -> "aldi", "krogers" -> "kroger") + typo tolerance
  const hayWords = hay.split(' ').filter(Boolean)
  const qTokens = q.split(' ').filter(Boolean)
  if (qTokens.length === 0) return false

  return qTokens.every((tok) => {
    const stem = tok.length >= 4 && tok.endsWith('s') ? tok.slice(0, -1) : tok
    if (hay.includes(tok) || (stem.length >= 3 && hay.includes(stem))) return true
    if (tok.length >= 4) {
      const maxErr = tok.length >= 7 ? 2 : 1
      return hayWords.some(
        (w) =>
          editDistanceAtMost(tok, w, maxErr) ||
          (stem !== tok && editDistanceAtMost(stem, w, 1)) ||
          (w.length >= tok.length && editDistanceAtMost(tok, w.slice(0, tok.length), 1)),
      )
    }
    return false
  })
}

interface RegionalCacheEntry {
  key: string
  expiresAt: number
  stores: DiscoveredStore[]
}
const regionalStoreCache = new Map<string, RegionalCacheEntry>()
const regionalStoreInflight = new Map<string, Promise<DiscoveredStore[]>>()

export function warmRegionalStoreCache(home: GeoPoint, maxTravelMiles = 18): void {
  void getRegionalOverpassStores(home, maxTravelMiles)
}

export function seedRegionalStoreCache(home: GeoPoint, maxTravelMiles: number, stores: DiscoveredStore[]): void {
  if (stores.length === 0) return
  const radius = Math.min(30, Math.max(18, maxTravelMiles))
  const key = `${home.lat.toFixed(2)},${home.lng.toFixed(2)}:${radius}`
  const existing = regionalStoreCache.get(key)?.stores ?? []
  const byKey = new Map<string, DiscoveredStore>()
  for (const s of [...existing, ...stores]) {
    const k = `${normalizeForMatch(s.name)}@${Math.round(s.latitude * 80)},${Math.round(s.longitude * 80)}`
    if (!byKey.has(k)) byKey.set(k, s)
  }
  regionalStoreCache.set(key, {
    key,
    expiresAt: Date.now() + 20 * 60_000,
    stores: [...byKey.values()],
  })
}

async function getRegionalOverpassStores(home: GeoPoint, maxTravelMiles: number): Promise<DiscoveredStore[]> {
  const radius = Math.min(30, Math.max(18, maxTravelMiles))
  const key = `${home.lat.toFixed(2)},${home.lng.toFixed(2)}:${radius}`
  const cached = regionalStoreCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.stores

  const pending = regionalStoreInflight.get(key)
  if (pending) return pending

  const p = discoverStoresViaOverpass({ home, maxTravelMiles: radius })
    .then((stores) => {
      if (stores.length > 0) {
        regionalStoreCache.set(key, { key, expiresAt: Date.now() + 15 * 60_000, stores })
      }
      return stores
    })
    .catch(() => [] as DiscoveredStore[])
    .finally(() => {
      regionalStoreInflight.delete(key)
    })

  regionalStoreInflight.set(key, p)
  return p
}

/** Real-time store IntelliSense biased around the user's home pin & shopping boundary. */
export async function searchStoreSuggestions(params: {
  query: string
  home: GeoPoint | null
  maxTravelMiles: number
  boundary?: ShoppingBoundary | null
  limit?: number
}): Promise<DiscoveredStore[]> {
  const q = params.query.trim()
  if (q.length < 2) return []
  const limit = Math.min(20, Math.max(1, params.limit ?? 10))
  const seen = new Set<string>()
  const out: Array<DiscoveredStore & { _isFoodShop: boolean }> = []
  const queryVariants = buildStoreQueryVariants(q)

  const addCandidate = (
    name: string,
    lat: number,
    lng: number,
    address: string | null,
    zipCode: string | null,
    tags: Record<string, string>,
    source: DiscoveredStore['source'],
  ) => {
    const cleanName = name.trim()
    if (!cleanName || !Number.isFinite(lat) || !Number.isFinite(lng)) return
    if (isNonFoodBusinessName(cleanName)) return
    const key = `${normalizeForMatch(cleanName)}@${Math.round(lat * 200)},${Math.round(lng * 200)}`
    if (seen.has(key)) return
    seen.add(key)

    const distanceMiles = params.home ? haversineMiles(params.home, { lat, lng }) : 0
    if (params.home && distanceMiles > Math.max(80, params.maxTravelMiles * 3)) return

    const insideBoundary = params.home
      ? isWithinShoppingBoundary(params.home, { lat, lng }, params.maxTravelMiles, params.boundary)
      : true

    const inferred = inferChainAndRole(cleanName, tags)
    const isFoodShop =
      isValidFoodStoreCandidate(cleanName, tags, { allowConvenience: true }) ||
      FOOD_STORE_TAGS.has((tags.shop ?? '').toLowerCase()) ||
      FOOD_STORE_TAGS.has((tags.amenity ?? '').toLowerCase()) ||
      inferred.supportsPickup ||
      inferred.supportsDelivery ||
      inferred.storeRole === 'farmers_market' ||
      inferred.storeRole === 'bulk' ||
      inferred.storeRole === 'deals'

    out.push({
      name: cleanName,
      chainSlug: inferred.chainSlug,
      storeRole: inferred.storeRole,
      address,
      zipCode,
      latitude: lat,
      longitude: lng,
      distanceMiles,
      websiteUrl: null,
      supportsPickup: inferred.supportsPickup,
      supportsDelivery: inferred.supportsDelivery,
      insideBoundary,
      source,
      _isFoodShop: isFoodShop,
    })
  }

  // Compute search bbox around home so chains like Walmart / Martin's return local stores first
  const searchPadDeg = Math.min(1.2, Math.max(0.25, (params.maxTravelMiles * 1.4) / 55))
  const searchBbox = params.home
    ? {
        west: params.home.lng - searchPadDeg,
        south: params.home.lat - searchPadDeg,
        east: params.home.lng + searchPadDeg,
        north: params.home.lat + searchPadDeg,
      }
    : null

  const runArcgisVariant = async (variant: string) => {
    try {
      const url = new URL('https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates')
      url.searchParams.set('f', 'json')
      url.searchParams.set('SingleLine', variant)
      url.searchParams.set('maxLocations', '15')
      url.searchParams.set('outFields', 'PlaceName,Place_addr,Type,Postal')
      if (searchBbox) {
        url.searchParams.set(
          'searchExtent',
          `${searchBbox.west.toFixed(5)},${searchBbox.south.toFixed(5)},${searchBbox.east.toFixed(5)},${searchBbox.north.toFixed(5)}`,
        )
      }
      if (params.home) {
        url.searchParams.set('location', `${params.home.lng.toFixed(5)},${params.home.lat.toFixed(5)}`)
      }
      const res = await fetch(url, { signal: AbortSignal.timeout(4500) })
      if (!res.ok) return
      const json = (await res.json()) as {
        candidates?: Array<{
          address?: string
          location?: { x?: number; y?: number }
          attributes?: { PlaceName?: string; Place_addr?: string; Type?: string; Postal?: string }
        }>
      }
      for (const c of json.candidates ?? []) {
        const name = (c.attributes?.PlaceName || '').trim()
        const lat = c.location?.y
        const lng = c.location?.x
        if (!name || typeof lat !== 'number' || typeof lng !== 'number') continue
        const arcType = (c.attributes?.Type || '').trim()
        if (getNonFoodRejectionReason(name, {}, { allowConvenience: true, arcgisType: arcType })) continue
        const tags: Record<string, string> = {}
        const lowType = arcType.toLowerCase()
        if (lowType === 'grocery') tags.shop = 'supermarket'
        else if (lowType === 'market') tags.amenity = 'marketplace'
        else if (lowType === 'food and beverage shop') tags.shop = 'butcher'
        else if (lowType === 'farm') tags.shop = 'farm'
        else if (lowType === 'department store') tags.shop = 'department_store'
        else if (lowType === 'convenience store') tags.shop = 'convenience'
        else if (lowType === 'pharmacy') tags.shop = 'pharmacy'
        addCandidate(
          name,
          lat,
          lng,
          (c.attributes?.Place_addr || c.address || '').trim() || null,
          (c.attributes?.Postal || '').trim() || null,
          tags,
          'arcgis',
        )
      }
    } catch {
      // Non-fatal
    }
  }

  // Regional ArcGIS catalog match (handles apostrophes, diacritics, spaces, "&"/and, "aldis"->"aldi", and typos)
  const regionalPromise = (async () => {
    if (!params.home) return
    const regional = await getRegionalOverpassStores(params.home, params.maxTravelMiles)
    for (const s of regional) {
      if (!fuzzyMatchesStore(`${s.name} ${s.chainSlug} ${s.address ?? ''} ${s.storeRole}`, q)) continue
      addCandidate(
        s.name,
        s.latitude,
        s.longitude,
        s.address,
        s.zipCode,
        { shop: s.storeRole === 'farmers_market' ? 'farm' : 'supermarket' },
        'arcgis',
      )
    }
  })()

  // Regional catalog + ArcGIS live query in parallel; if ArcGIS returned 0 food matches (e.g. typo), wait for regional warm-up
  const boundedRegional = Promise.race([
    regionalPromise,
    new Promise<void>((resolve) => setTimeout(resolve, 1800)),
  ])
  await Promise.all([
    boundedRegional,
    ...queryVariants.slice(0, 2).map((v) => runArcgisVariant(v)),
  ])
  if (out.filter((x) => x._isFoodShop).length === 0) {
    await Promise.race([regionalPromise, new Promise<void>((resolve) => setTimeout(resolve, 6500))])
  }

  // Dedupe same-address entries & prefer genuine food/grocery matches
  const foodOnly = out.filter((x) => x._isFoodShop)
  const pool = foodOnly.length > 0 ? foodOnly : out
  const byStreet = new Map<string, (typeof pool)[number]>()
  const deduped: typeof pool = []
  for (const item of pool) {
    const sk = normalizeStreetKey(item.address)
    if (sk && byStreet.has(sk)) continue
    if (sk) byStreet.set(sk, item)
    deduped.push(item)
  }

  return deduped
    .sort((a, b) => {
      if (a._isFoodShop !== b._isFoodShop) return a._isFoodShop ? -1 : 1
      if (Boolean(a.insideBoundary) !== Boolean(b.insideBoundary)) {
        return a.insideBoundary ? -1 : 1
      }
      return a.distanceMiles - b.distanceMiles
    })
    .slice(0, limit)
    .map(({ _isFoodShop: _ignored, ...rest }) => rest)
}

export interface RawMapStoreCandidate {
  name: string
  elLat: number
  elLng: number
  address: string | null
  zipCode: string | null
  websiteUrl: string | null
  tags: Record<string, string>
  arcgisType?: string
  source: DiscoveredStore['source']
}

export interface FilteredPlaceNotice {
  name: string
  reason: string
  address?: string | null
  latitude?: number
  longitude?: number
  source: string
}

export async function queryArcgisStores(params: {
  category?: string
  singleLine?: string
  bb: { south: number; west: number; north: number; east: number }
  center: GeoPoint
  maxLocations?: number
}): Promise<{ valid: RawMapStoreCandidate[]; rejected: FilteredPlaceNotice[] }> {
  try {
    const u = new URL('https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates')
    u.searchParams.set('f', 'json')
    if (params.category) u.searchParams.set('category', params.category)
    if (params.singleLine) u.searchParams.set('SingleLine', params.singleLine)
    u.searchParams.set(
      'searchExtent',
      `${params.bb.west.toFixed(5)},${params.bb.south.toFixed(5)},${params.bb.east.toFixed(5)},${params.bb.north.toFixed(5)}`,
    )
    u.searchParams.set('location', `${params.center.lng.toFixed(5)},${params.center.lat.toFixed(5)}`)
    u.searchParams.set('maxLocations', String(params.maxLocations ?? 50))
    u.searchParams.set('outFields', 'PlaceName,Place_addr,Type,Postal,URL')

    const res = await fetch(u, { signal: AbortSignal.timeout(7000) })
    if (!res.ok) return { valid: [], rejected: [] }
    const json = (await res.json()) as {
      candidates?: Array<{
        address?: string
        location?: { x?: number; y?: number }
        attributes?: { PlaceName?: string; Place_addr?: string; Type?: string; Postal?: string; URL?: string }
      }>
    }

    const valid: RawMapStoreCandidate[] = []
    const rejected: FilteredPlaceNotice[] = []

    for (const c of json.candidates ?? []) {
      const name = (c.attributes?.PlaceName || '').trim()
      const elLat = c.location?.y
      const elLng = c.location?.x
      if (!name || typeof elLat !== 'number' || typeof elLng !== 'number') continue

      const arcgisType = (c.attributes?.Type || '').trim()
      const addr = (c.attributes?.Place_addr || c.address || '').trim() || null
      const tags: Record<string, string> = {}
      const lowType = arcgisType.toLowerCase()
      if (lowType === 'grocery') tags.shop = 'supermarket'
      else if (lowType === 'market') tags.amenity = 'marketplace'
      else if (lowType === 'food and beverage shop') tags.shop = 'butcher'
      else if (lowType === 'farm') tags.shop = 'farm'
      else if (lowType === 'department store') tags.shop = 'department_store'

      const rejectReason = getNonFoodRejectionReason(name, tags, { arcgisType })
      if (rejectReason) {
        rejected.push({
          name,
          reason: rejectReason,
          address: addr,
          latitude: elLat,
          longitude: elLng,
          source: params.category ?? params.singleLine ?? 'arcgis',
        })
        continue
      }

      valid.push({
        name,
        elLat,
        elLng,
        address: addr,
        zipCode: (c.attributes?.Postal || '').trim() || null,
        websiteUrl: (c.attributes?.URL || '').trim() || null,
        tags,
        arcgisType,
        source: 'arcgis',
      })
    }

    return { valid, rejected }
  } catch {
    return { valid: [], rejected: [] }
  }
}

export async function reverseGeocodeAreaNames(
  home: GeoPoint,
  boundary?: ShoppingBoundary | null,
): Promise<string[]> {
  const samplePoints: GeoPoint[] = [home]
  if (boundary?.mode === 'polygon' && boundary.polygon && boundary.polygon.length >= 4) {
    const pts = boundary.polygon
    const stride = Math.max(1, Math.floor(pts.length / 4))
    for (let i = 0; i < pts.length && samplePoints.length < 5; i += stride) {
      samplePoints.push(pts[i]!)
    }
  }

  const names = new Set<string>()
  await Promise.all(
    samplePoints.map(async (pt) => {
      try {
        const u = new URL('https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/reverseGeocode')
        u.searchParams.set('f', 'json')
        u.searchParams.set('location', `${pt.lng.toFixed(5)},${pt.lat.toFixed(5)}`)
        const res = await fetch(u, { signal: AbortSignal.timeout(4000) })
        if (!res.ok) return
        const j = (await res.json()) as { address?: { City?: string; RegionAbbr?: string; Region?: string } }
        const city = j.address?.City?.trim()
        const state = j.address?.RegionAbbr?.trim() || j.address?.Region?.trim()
        if (city && state) names.add(`${city}, ${state}`)
        else if (city) names.add(city)
      } catch {
        // ignore
      }
    }),
  )
  return [...names].slice(0, 6)
}

export function computeZoneBoundingBox(
  home: GeoPoint,
  maxTravelMiles: number,
  boundary?: ShoppingBoundary | null,
): { south: number; west: number; north: number; east: number } {
  if (boundary?.mode === 'polygon' && boundary.polygon && boundary.polygon.length >= 3) {
    const bb = polygonBoundingBox(boundary.polygon)
    if (bb) return bb
  }
  const miles = Math.min(60, Math.max(1, boundary?.radiusMiles ?? maxTravelMiles))
  const dLat = miles / 69
  const dLng = miles / (69 * Math.max(0.2, Math.cos((home.lat * Math.PI) / 180)))
  return {
    south: home.lat - dLat,
    west: home.lng - dLng,
    north: home.lat + dLat,
    east: home.lng + dLng,
  }
}

export async function discoverStoresViaOverpass(params: {
  home: GeoPoint
  maxTravelMiles: number
  boundary?: ShoppingBoundary | null
}): Promise<DiscoveredStore[]> {
  const bb = computeZoneBoundingBox(params.home, params.maxTravelMiles, params.boundary)
  const center = params.home

  const sweeps = await Promise.all([
    queryArcgisStores({ category: 'Grocery', bb, center, maxLocations: 50 }),
    queryArcgisStores({ category: 'Market', bb, center, maxLocations: 40 }),
    queryArcgisStores({ category: 'Food and Beverage Shop', bb, center, maxLocations: 25 }),
    queryArcgisStores({ category: 'Department Store', bb, center, maxLocations: 25 }),
    queryArcgisStores({ category: 'Farm', bb, center, maxLocations: 30 }),
    queryArcgisStores({ singleLine: 'Costco', bb, center, maxLocations: 5 }),
    queryArcgisStores({ singleLine: "Sam's Club", bb, center, maxLocations: 5 }),
    queryArcgisStores({ singleLine: "BJ's Wholesale", bb, center, maxLocations: 5 }),
    queryArcgisStores({ singleLine: 'Target', bb, center, maxLocations: 6 }),
    queryArcgisStores({ singleLine: 'Food Lion', bb, center, maxLocations: 6 }),
    queryArcgisStores({ singleLine: 'Trader Joe', bb, center, maxLocations: 4 }),
    queryArcgisStores({ singleLine: 'Whole Foods', bb, center, maxLocations: 4 }),
    queryArcgisStores({ singleLine: 'Lidl', bb, center, maxLocations: 5 }),
    queryArcgisStores({ singleLine: 'Wegmans', bb, center, maxLocations: 4 }),
    queryArcgisStores({ category: 'Convenience Store', bb, center, maxLocations: 40 }),
    queryArcgisStores({ singleLine: 'Handy Mart', bb, center, maxLocations: 8 }),
    queryArcgisStores({ singleLine: 'Sheetz', bb, center, maxLocations: 8 }),
    queryArcgisStores({ singleLine: '7-Eleven', bb, center, maxLocations: 8 }),
    queryArcgisStores({ singleLine: 'CVS', bb, center, maxLocations: 8 }),
    queryArcgisStores({ singleLine: 'Walgreens', bb, center, maxLocations: 8 }),
    queryArcgisStores({ singleLine: 'Dollar General', bb, center, maxLocations: 10 }),
  ])

  const seenNameCoord = new Set<string>()
  const seenStreet = new Set<string>()
  const results: DiscoveredStore[] = []

  for (const sweep of sweeps) {
    for (const item of sweep.valid) {
      const pt = { lat: item.elLat, lng: item.elLng }
      if (!isWithinShoppingBoundary(params.home, pt, params.maxTravelMiles, params.boundary)) {
        continue
      }
      const normName = normalizeForMatch(item.name)
      const nameCoordKey = `${normName}@${Math.round(item.elLat * 80)},${Math.round(item.elLng * 80)}`
      if (seenNameCoord.has(nameCoordKey)) continue
      const streetKey = normalizeStreetKey(item.address)
      if (streetKey && seenStreet.has(streetKey)) continue
      seenNameCoord.add(nameCoordKey)
      if (streetKey) seenStreet.add(streetKey)

      const inferred = inferChainAndRole(item.name, item.tags)
      results.push({
        name: item.name,
        chainSlug: inferred.chainSlug,
        storeRole: inferred.storeRole,
        address: item.address,
        zipCode: item.zipCode,
        latitude: item.elLat,
        longitude: item.elLng,
        distanceMiles: haversineMiles(params.home, pt),
        websiteUrl: item.websiteUrl,
        supportsPickup: inferred.supportsPickup,
        supportsDelivery: inferred.supportsDelivery,
        insideBoundary: true,
        source: 'arcgis',
      })
    }
  }

  return results.sort((a, b) => a.distanceMiles - b.distanceMiles).slice(0, 140)
}
