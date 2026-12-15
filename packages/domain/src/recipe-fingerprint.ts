/**
 * Canonical ingredient normalization, deterministic recipe fingerprinting,
 * and Promote-to-Global similarity scoring.
 *
 * Pure browser-safe TypeScript (uses a built-in FIPS 180-4 SHA-256 so client &
 * server share identical hashes without bundling Node built-ins).
 */

/* ============================================================================
 * Pure Synchronous SHA-256 (FIPS 180-4, browser + Bun + Node compatible)
 * ============================================================================ */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n))
}

export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('')
}

/* ============================================================================
 * Brand Stripping & Culinary Canonical Key Normalization
 * ============================================================================ */

const KNOWN_BRAND_TOKENS_RE = new RegExp(
  '\\b(?:' +
    [
      'kirkland(?:\\s+signature)?',
      'great\\s+value',
      "member'?s\\s+mark",
      "trader\\s+joe'?s",
      'good\\s*&\\s*gather',
      'market\\s+pantry',
      'simple\\s+truth(?:\\s+organic)?',
      'kroger',
      'aldi',
      'meijer',
      'walmart',
      'costco',
      "martin'?s",
      "duke'?s?",
      "hellmann'?s?",
      'best\\s+foods',
      'kraft',
      'heinz',
      'starkist',
      'bumble\\s+bee',
      'chicken\\s+of\\s+the\\s+sea',
      'wild\\s+planet',
      'chobani',
      'fage',
      'oikos',
      'dannon',
      'fairlife',
      "nature'?s\\s+own",
      "dave'?s\\s+killer(?:\\s+bread)?",
      'sara\\s+lee',
      'wonder',
      'arnold',
      'oroweat',
      'thomas',
      'mission',
      'ole\\s+xtreme\\s+wellness',
      'tyson',
      'perdue',
      'foster\\s+farms',
      'oscar\\s+mayer',
      'boar\\s*\'?s\\s+head',
      'hillshire\\s+farm',
      'tillamook',
      'sargento',
      'cabot',
      'philadelphia',
      'kerrygold',
      'land\\s+o\\s+lakes',
      'barilla',
      'rao\\s*\'?s?',
      'bertolli',
      'colavita',
      'pam',
      'eggland\\s*\'?s\\s+best',
      'vital\\s+farms',
    ].join('|') +
    ')\\b',
  'gi',
)

const STRIP_QUALIFIER_WORDS = new Set([
  'fresh',
  'raw',
  'organic',
  'natural',
  'all-natural',
  'real',
  'classic',
  'original',
  'regular',
  'light',
  'lite',
  'low-fat',
  'lowfat',
  'reduced-fat',
  'fat-free',
  'nonfat',
  'skim',
  'whole',
  'plain',
  'unsalted',
  'salted',
  'sweetened',
  'unsweetened',
  'large',
  'medium',
  'small',
  'extra',
  'jumbo',
  'mini',
  'baby',
  'boneless',
  'skinless',
  'lean',
  'trimmed',
  'chopped',
  'diced',
  'minced',
  'sliced',
  'shredded',
  'grated',
  'crushed',
  'cubed',
  'halved',
  'quartered',
  'peeled',
  'seeded',
  'cored',
  'pitted',
  'drained',
  'rinsed',
  'cooked',
  'uncooked',
  'boiled',
  'hard-boiled',
  'hardboiled',
  'scrambled',
  'poached',
  'roasted',
  'toasted',
  'melted',
  'softened',
  'room-temperature',
  'chilled',
  'cold',
  'warm',
  'hot',
  'frozen',
  'thawed',
  'canned',
  'jarred',
  'dried',
  'packed',
  'chunk',
  'solid',
  'white',
  'albacore',
  'can',
  'cans',
  'jar',
  'bag',
  'box',
  'bottle',
  'pouch',
  'pack',
  'package',
  'container',
  'tub',
  'carton',
  'slice',
  'slices',
  'piece',
  'pieces',
  'clove',
  'cloves',
  'stalk',
  'stalks',
  'sprig',
  'sprigs',
  'head',
  'bunch',
  'finely',
  'coarsely',
  'roughly',
  'thinly',
  'thickly',
  'virgin',
  'pure',
  'grade',
  'in',
  'water',
  'oil',
  'brine',
  'of',
  'with',
  'and',
  'or',
  'to',
  'taste',
  'optional',
  'divided',
  'plus',
  'more',
  'for',
  'serving',
  'garnish',
  'approx',
  'approximately',
  'about',
])

const CANONICAL_SYNONYM_MAP: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:mayo|mayonnaise|light mayo|light mayonnaise|miracle whip)\b/i, 'mayonnaise'],
  [/\b(?:chunk light tuna|solid white tuna|albacore tuna|canned tuna|tuna fish|tuna steak|tuna)\b/i, 'tuna'],
  [/\b(?:hard[- ]?boiled eggs?|boiled eggs?|whole eggs?|eggs?)\b/i, 'egg'],
  [/\b(?:egg whites?)\b/i, 'egg_white'],
  [/\b(?:whole[- ]?wheat bread|wheat bread|whole[- ]?grain bread|multigrain bread)\b/i, 'wheat_bread'],
  [/\b(?:sourdough bread|sourdough)\b/i, 'sourdough_bread'],
  [/\b(?:white bread|sandwich bread|brioche bread|bread)\b/i, 'bread'],
  [/\b(?:greek yogurt|plain greek yogurt)\b/i, 'greek_yogurt'],
  [/\b(?:chicken breasts?)\b/i, 'chicken_breast'],
  [/\b(?:chicken thighs?)\b/i, 'chicken_thigh'],
  [/\b(?:ground turkey)\b/i, 'ground_turkey'],
  [/\b(?:ground beef|lean ground beef)\b/i, 'ground_beef'],
  [/\b(?:salmon fillets?|salmon)\b/i, 'salmon'],
  [/\b(?:shrimp|prawns?)\b/i, 'shrimp'],
  [/\b(?:extra[- ]?virgin olive oil|olive oil|evoo)\b/i, 'olive_oil'],
  [/\b(?:avocado oil)\b/i, 'avocado_oil'],
  [/\b(?:green onions?|scallions?|spring onions?)\b/i, 'green_onion'],
  [/\b(?:red onions?)\b/i, 'red_onion'],
  [/\b(?:yellow onions?|white onions?|sweet onions?|onions?)\b/i, 'onion'],
  [/\b(?:bell peppers?|red bell peppers?|green bell peppers?|yellow bell peppers?)\b/i, 'bell_pepper'],
  [/\b(?:jalapenos?|jalapeños?)\b/i, 'jalapeno'],
  [/\b(?:cilantro|fresh cilantro|coriander leaves?)\b/i, 'cilantro'],
  [/\b(?:black pepper|ground black pepper|cracked pepper)\b/i, 'black_pepper'],
  [/\b(?:kosher salt|sea salt|table salt|fine salt|salt)\b/i, 'salt'],
  [/\b(?:garlic powder)\b/i, 'garlic_powder'],
  [/\b(?:garlic cloves?|minced garlic|garlic)\b/i, 'garlic'],
  [/\b(?:dijon mustard)\b/i, 'dijon_mustard'],
  [/\b(?:yellow mustard|spicy brown mustard|mustard)\b/i, 'mustard'],
  [/\b(?:dill pickles?|pickle relish|relish|pickles?)\b/i, 'pickle'],
  [/\b(?:celery stalks?|celery ribs?|celery)\b/i, 'celery'],
  [/\b(?:cherry tomatoes?|grape tomatoes?|roma tomatoes?|tomatoes?)\b/i, 'tomato'],
  [/\b(?:baby spinach|spinach)\b/i, 'spinach'],
  [/\b(?:romaine lettuce|iceberg lettuce|butter lettuce|lettuce)\b/i, 'lettuce'],
  [/\b(?:cheddar cheese|sharp cheddar|cheddar)\b/i, 'cheddar_cheese'],
  [/\b(?:mozzarella cheese|mozzarella)\b/i, 'mozzarella_cheese'],
  [/\b(?:parmesan cheese|parmigiano|parmesan)\b/i, 'parmesan_cheese'],
  [/\b(?:cottage cheese)\b/i, 'cottage_cheese'],
  [/\b(?:cream cheese)\b/i, 'cream_cheese'],
  [/\b(?:flour tortillas?|wheat tortillas?|low carb tortillas?|tortillas?|wraps?)\b/i, 'tortilla'],
  [/\b(?:rolled oats|old fashioned oats|quick oats|oatmeal|oats)\b/i, 'oats'],
  [/\b(?:brown rice|jasmine rice|basmati rice|white rice|rice)\b/i, 'rice'],
  [/\b(?:black beans?)\b/i, 'black_bean'],
  [/\b(?:chickpeas?|garbanzo beans?)\b/i, 'chickpea'],
  [/\b(?:peanut butter)\b/i, 'peanut_butter'],
  [/\b(?:almond butter)\b/i, 'almond_butter'],
  [/\b(?:soy sauce|tamari|liquid aminos)\b/i, 'soy_sauce'],
  [/\b(?:lemon juice|fresh lemon juice|lemons?)\b/i, 'lemon'],
  [/\b(?:lime juice|fresh lime juice|limes?)\b/i, 'lime'],
  [/\b(?:cooking spray|nonstick spray|oil spray)\b/i, 'cooking_spray'],
  [/\b(?:avocados?)\b/i, 'avocado'],
  [/\b(?:bananas?)\b/i, 'banana'],
  [/\b(?:strawberries|strawberry)\b/i, 'strawberry'],
  [/\b(?:blueberries|blueberry)\b/i, 'blueberry'],
  [/\b(?:sweet potatoes?|sweet potato)\b/i, 'sweet_potato'],
  [/\b(?:russet potatoes?|yukon gold potatoes?|potatoes?|potato)\b/i, 'potato'],
  [/\b(?:broccoli florets?|broccoli)\b/i, 'broccoli'],
  [/\b(?:carrots?|carrot)\b/i, 'carrot'],
  [/\b(?:pepsi(?:\s+cola)?)\b/i, 'pepsi'],
  [/\b(?:diet coke|coca[- ]?cola zero|coke zero)\b/i, 'diet_cola'],
  [/\b(?:coca[- ]?cola|coke)\b/i, 'cola'],
]

function singularizeWord(w: string): string {
  if (w.length <= 3) return w
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`
  if (w.endsWith('oes') && w.length > 4) return w.slice(0, -2)
  if (w.endsWith('ches') || w.endsWith('shes') || w.endsWith('xes') || w.endsWith('zes')) {
    return w.slice(0, -2)
  }
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) {
    return w.slice(0, -1)
  }
  return w
}

export function normalizeCanonicalIngredientKey(rawName: string): string {
  if (!rawName || !rawName.trim()) return ''

  // Strip parenthetical sizes/notes and trailing prep clause after comma
  let cleaned = rawName
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/,.*$/, ' ')
    .replace(/['’]s\b/g, '')
    .replace(KNOWN_BRAND_TOKENS_RE, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:%|oz|fl\s*oz|g|kg|ml|l|lb|lbs|kcal|cal|calories?)\b/gi, ' ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned) {
    cleaned = rawName
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  }

  for (const [pattern, canonical] of CANONICAL_SYNONYM_MAP) {
    if (pattern.test(cleaned)) {
      return canonical
    }
  }

  const rawTokens = cleaned.split(/[\s-]+/).filter(Boolean)
  const kept = rawTokens.filter((tok) => !STRIP_QUALIFIER_WORDS.has(tok))
  const finalTokens = (kept.length > 0 ? kept : rawTokens).map(singularizeWord)
  return finalTokens.join('_').slice(0, 80)
}

/* ============================================================================
 * Ingredient Tiers & Weights
 * ============================================================================ */

export type IngredientTier = 'anchor' | 'structural' | 'accent' | 'staple'

const STAPLE_KEYS = new Set([
  'salt',
  'black_pepper',
  'pepper',
  'water',
  'ice',
  'cooking_spray',
  'salt_and_pepper',
])

const ANCHOR_KEYS = new Set([
  'tuna',
  'chicken_breast',
  'chicken_thigh',
  'chicken',
  'turkey',
  'ground_turkey',
  'beef',
  'ground_beef',
  'steak',
  'pork',
  'pork_chop',
  'bacon',
  'sausage',
  'ham',
  'salmon',
  'cod',
  'tilapia',
  'shrimp',
  'fish',
  'tofu',
  'tempeh',
  'egg',
  'egg_white',
  'black_bean',
  'chickpea',
  'lentil',
  'cottage_cheese',
  'greek_yogurt',
  'protein_powder',
  'whey_protein',
])

const STRUCTURAL_KEYS = new Set([
  'bread',
  'wheat_bread',
  'sourdough_bread',
  'tortilla',
  'wrap',
  'pita',
  'bagel',
  'english_muffin',
  'bun',
  'rice',
  'pasta',
  'noodle',
  'quinoa',
  'oats',
  'potato',
  'sweet_potato',
  'mayonnaise',
  'cheddar_cheese',
  'mozzarella_cheese',
  'parmesan_cheese',
  'cream_cheese',
  'cheese',
  'avocado',
  'broccoli',
  'spinach',
  'lettuce',
  'tomato',
  'bell_pepper',
  'zucchini',
  'cauliflower',
  'mushroom',
  'peanut_butter',
  'almond_butter',
  'milk',
  'yogurt',
])

export const INGREDIENT_TIER_WEIGHTS: Record<IngredientTier, number> = {
  anchor: 3.0,
  structural: 1.5,
  accent: 0.5,
  staple: 0,
}

export function isStapleIngredientKey(key: string): boolean {
  const k = key.trim().toLowerCase()
  return STAPLE_KEYS.has(k)
}

export function classifyIngredientTier(key: string): IngredientTier {
  const k = key.trim().toLowerCase()
  if (!k || STAPLE_KEYS.has(k)) return 'staple'
  if (ANCHOR_KEYS.has(k)) return 'anchor'
  if (STRUCTURAL_KEYS.has(k)) return 'structural'
  return 'accent'
}

/* ============================================================================
 * Recipe Fingerprinting & Promotion Candidate Scoring
 * ============================================================================ */

export interface FingerprintIngredientInput {
  canonicalName?: string | null
  name?: string | null
  canonicalKey?: string | null
  isStaple?: boolean
  isOptional?: boolean
}

export interface RecipeFingerprintResult {
  ingredientFingerprint: string
  anchorFingerprint: string
  coreKeys: string[]
  anchorKeys: string[]
  weights: Record<string, number>
}

export function computeRecipeFingerprint(
  ingredients: readonly FingerprintIngredientInput[],
): RecipeFingerprintResult {
  const weightMap: Record<string, number> = {}
  const coreSet = new Set<string>()
  const anchorSet = new Set<string>()

  for (const ing of ingredients) {
    const raw = ing.canonicalKey?.trim() || ing.canonicalName?.trim() || ing.name?.trim() || ''
    const key = ing.canonicalKey?.trim()
      ? ing.canonicalKey.trim().toLowerCase()
      : normalizeCanonicalIngredientKey(raw)
    if (!key) continue
    if (ing.isStaple || isStapleIngredientKey(key)) continue

    const tier = classifyIngredientTier(key)
    if (tier === 'staple') continue

    const baseWeight = INGREDIENT_TIER_WEIGHTS[tier]
    const effectiveWeight = ing.isOptional ? baseWeight * 0.5 : baseWeight

    coreSet.add(key)
    if (tier === 'anchor') {
      anchorSet.add(key)
    }
    weightMap[key] = Math.max(weightMap[key] ?? 0, effectiveWeight)
  }

  const coreKeys = [...coreSet].sort()
  const anchorKeys = [...anchorSet].sort()
  const effectiveAnchors = anchorKeys.length > 0 ? anchorKeys : coreKeys.slice(0, 3)

  const ingredientFingerprint = sha256Hex(`ing:v1:${coreKeys.join('|')}`)
  const anchorFingerprint = sha256Hex(`anc:v1:${effectiveAnchors.join('|')}`)

  return {
    ingredientFingerprint,
    anchorFingerprint,
    coreKeys,
    anchorKeys: effectiveAnchors,
    weights: weightMap,
  }
}

export function stripPossessiveTitleNoise(title: string): string {
  return title
    .toLowerCase()
    .replace(/^[a-z]+['’]s\s+/i, '')
    .replace(/\bmy\s+/i, '')
    .replace(/\s*#\d+\b/g, '')
    .replace(/\s*\bv\d+\b/gi, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function toBigrams(s: string): Map<string, number> {
  const counts = new Map<string, number>()
  const compact = s.replace(/\s+/g, ' ').trim()
  if (compact.length < 2) {
    if (compact.length === 1) counts.set(compact, 1)
    return counts
  }
  for (let i = 0; i < compact.length - 1; i++) {
    const bg = compact.slice(i, i + 2)
    counts.set(bg, (counts.get(bg) ?? 0) + 1)
  }
  return counts
}

export function titleDiceSimilarity(a: string, b: string): number {
  const cleanA = stripPossessiveTitleNoise(a)
  const cleanB = stripPossessiveTitleNoise(b)
  if (!cleanA || !cleanB) return 0
  if (cleanA === cleanB) return 1
  const bgA = toBigrams(cleanA)
  const bgB = toBigrams(cleanB)
  let totalA = 0
  let totalB = 0
  let overlap = 0
  for (const [k, countA] of bgA) {
    totalA += countA
    const countB = bgB.get(k) ?? 0
    overlap += Math.min(countA, countB)
  }
  for (const countB of bgB.values()) totalB += countB
  if (totalA + totalB === 0) return 0
  return Math.round(((2 * overlap) / (totalA + totalB)) * 1000) / 1000
}

export function weightedJaccardSimilarity(
  weightsA: Record<string, number>,
  weightsB: Record<string, number>,
): number {
  const allKeys = new Set([...Object.keys(weightsA), ...Object.keys(weightsB)])
  if (allKeys.size === 0) return 0
  let num = 0
  let den = 0
  for (const key of allKeys) {
    const a = weightsA[key] ?? 0
    const b = weightsB[key] ?? 0
    num += Math.min(a, b)
    den += Math.max(a, b)
  }
  if (den <= 0) return 0
  return Math.round((num / den) * 1000) / 1000
}

export interface PromotionCandidateInput {
  id?: string
  title: string
  ingredientFingerprint?: string | null
  anchorFingerprint?: string | null
  coreKeys?: readonly string[]
  ingredients?: readonly FingerprintIngredientInput[]
  caloriesPerServing?: number | null
}

export interface PromotionScoreResult {
  exactFingerprintMatch: boolean
  exactAnchorMatch: boolean
  weightedJaccard: number
  anchorOverlap: number
  titleSimilarity: number
  combinedScore: number
  suggestedAction: 'wiki_merge' | 'linked_variant' | 'new_canonical'
  sharedKeys: string[]
  addedKeys: string[]
  missingKeys: string[]
}

function buildWeightsFromCoreKeys(keys: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const k of keys) {
    const tier = classifyIngredientTier(k)
    if (tier !== 'staple') out[k] = INGREDIENT_TIER_WEIGHTS[tier]
  }
  return out
}

export function scorePromotionCandidate(
  source: PromotionCandidateInput,
  candidate: PromotionCandidateInput,
): PromotionScoreResult {
  const srcFp =
    source.ingredients && source.ingredients.length > 0
      ? computeRecipeFingerprint(source.ingredients)
      : {
          ingredientFingerprint: source.ingredientFingerprint ?? '',
          anchorFingerprint: source.anchorFingerprint ?? '',
          coreKeys: [...(source.coreKeys ?? [])].sort(),
          anchorKeys: (source.coreKeys ?? []).filter((k) => classifyIngredientTier(k) === 'anchor').sort(),
          weights: buildWeightsFromCoreKeys(source.coreKeys ?? []),
        }

  const candFp =
    candidate.ingredients && candidate.ingredients.length > 0
      ? computeRecipeFingerprint(candidate.ingredients)
      : {
          ingredientFingerprint: candidate.ingredientFingerprint ?? '',
          anchorFingerprint: candidate.anchorFingerprint ?? '',
          coreKeys: [...(candidate.coreKeys ?? [])].sort(),
          anchorKeys: (candidate.coreKeys ?? []).filter((k) => classifyIngredientTier(k) === 'anchor').sort(),
          weights: buildWeightsFromCoreKeys(candidate.coreKeys ?? []),
        }

  const exactFingerprintMatch =
    Boolean(srcFp.ingredientFingerprint) &&
    srcFp.ingredientFingerprint === candFp.ingredientFingerprint
  const exactAnchorMatch =
    Boolean(srcFp.anchorFingerprint) && srcFp.anchorFingerprint === candFp.anchorFingerprint

  const weightedJaccard = weightedJaccardSimilarity(srcFp.weights, candFp.weights)
  const titleSimilarity = titleDiceSimilarity(source.title, candidate.title)

  const srcAnchorSet = new Set(srcFp.anchorKeys)
  const candAnchorSet = new Set(candFp.anchorKeys)
  const unionAnchors = new Set([...srcAnchorSet, ...candAnchorSet])
  let sharedAnchors = 0
  for (const a of srcAnchorSet) {
    if (candAnchorSet.has(a)) sharedAnchors++
  }
  const anchorOverlap =
    unionAnchors.size > 0 ? Math.round((sharedAnchors / unionAnchors.size) * 1000) / 1000 : 0

  const srcCoreSet = new Set(srcFp.coreKeys)
  const candCoreSet = new Set(candFp.coreKeys)
  const sharedKeys = srcFp.coreKeys.filter((k) => candCoreSet.has(k))
  const addedKeys = srcFp.coreKeys.filter((k) => !candCoreSet.has(k))
  const missingKeys = candFp.coreKeys.filter((k) => !srcCoreSet.has(k))

  let combinedScore = weightedJaccard * 0.6 + titleSimilarity * 0.25 + anchorOverlap * 0.15
  if (exactFingerprintMatch) combinedScore = Math.max(combinedScore, 0.96)
  else if (exactAnchorMatch && titleSimilarity >= 0.6) combinedScore = Math.max(combinedScore, 0.78)
  combinedScore = Math.round(Math.min(1, combinedScore) * 1000) / 1000

  let suggestedAction: PromotionScoreResult['suggestedAction'] = 'new_canonical'
  if (exactFingerprintMatch || (weightedJaccard >= 0.88 && titleSimilarity >= 0.72)) {
    suggestedAction = 'wiki_merge'
  } else if (
    combinedScore >= 0.55 ||
    (exactAnchorMatch && (weightedJaccard >= 0.45 || titleSimilarity >= 0.5))
  ) {
    suggestedAction = 'linked_variant'
  }

  return {
    exactFingerprintMatch,
    exactAnchorMatch,
    weightedJaccard,
    anchorOverlap,
    titleSimilarity,
    combinedScore,
    suggestedAction,
    sharedKeys,
    addedKeys,
    missingKeys,
  }
}
