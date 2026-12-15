export type NomkinStaffId = 'chef' | 'researcher' | 'vision' | 'shopper' | 'scribe' | 'chat'

export type NomkinMood = 'idle' | 'walk' | 'dance' | 'wiggle' | 'think' | 'celebrate' | 'oops'

export interface NomkinStaffMember {
  id: NomkinStaffId
  name: string
  role: string
  sprite: string
  defaultMood: NomkinMood
  bubbleAccent: string
  quips: readonly string[]
}

export const NOMKIN_STAFF: Record<NomkinStaffId, NomkinStaffMember> = {
  chef: {
    id: 'chef',
    name: 'Miso',
    role: 'Meal Chef',
    sprite: '/brand/staff/chef.png',
    defaultMood: 'dance',
    bubbleAccent: 'border-primary/45',
    quips: [
      'Breaking down your meal ingredients…',
      'Balancing macros and portions!',
      'Plating everything onto your timeline!',
    ],
  },
  researcher: {
    id: 'researcher',
    name: 'Scout',
    role: 'Label Detective',
    sprite: '/brand/staff/researcher.png',
    defaultMood: 'wiggle',
    bubbleAccent: 'border-xp/50',
    quips: [
      'Sniffing out verified nutrition labels…',
      'Checking real calories & serving sizes!',
      'Cross-checking USDA & store labels…',
    ],
  },
  vision: {
    id: 'vision',
    name: 'Snap',
    role: 'Photo Scanner',
    sprite: '/brand/staff/vision.png',
    defaultMood: 'wiggle',
    bubbleAccent: 'border-gold/55',
    quips: [
      'Zooming in on your photo!',
      'Reading every detail on the label…',
      'Sizing up portions like a pro!',
    ],
  },
  shopper: {
    id: 'shopper',
    name: 'Dash',
    role: 'Store Runner',
    sprite: '/brand/staff/shopper.png',
    defaultMood: 'dance',
    bubbleAccent: 'border-streak/50',
    quips: [
      'Scouting aisles & local prices!',
      'Hunting down the best grocery deals…',
      'Matching ingredients to nearby stores!',
    ],
  },
  scribe: {
    id: 'scribe',
    name: 'Quill',
    role: 'Cookbook Keeper',
    sprite: '/brand/staff/scribe.png',
    defaultMood: 'think',
    bubbleAccent: 'border-level/50',
    quips: [
      'Flipping through your cookbooks…',
      'Gathering tasty recipes for your crew!',
      'Inking ingredients & cook steps…',
    ],
  },
  chat: {
    id: 'chat',
    name: 'Pip',
    role: 'Kitchen Buddy',
    sprite: '/brand/staff/chat.png',
    defaultMood: 'dance',
    bubbleAccent: 'border-primary/50',
    quips: [
      'Thinking through your question…',
      'Checking your day so nothing duplicates!',
      'Got your back — let me look!',
    ],
  },
}

export const NOMKIN_STAFF_LIST: readonly NomkinStaffMember[] = Object.values(NOMKIN_STAFF)

export function staffForAgentId(agentId: string | null | undefined): NomkinStaffMember {
  switch ((agentId ?? '').toLowerCase()) {
    case 'meal-planner':
    case 'log-solidifier':
      return NOMKIN_STAFF.chef
    case 'product-researcher':
      return NOMKIN_STAFF.researcher
    case 'vision-calibrator':
      return NOMKIN_STAFF.vision
    case 'store-scout':
      return NOMKIN_STAFF.shopper
    case 'recipe-hunter':
    case 'recipe-canonicalizer':
      return NOMKIN_STAFF.scribe
    case 'kitchen-chat':
    default:
      return NOMKIN_STAFF.chat
  }
}

export function staffForJobType(jobType: string | null | undefined): NomkinStaffMember {
  switch ((jobType ?? '').toLowerCase()) {
    case 'solidify_log':
    case 'generate_meal_plan':
    case 'plan_week':
      return NOMKIN_STAFF.chef
    case 'research_product':
      return NOMKIN_STAFF.researcher
    case 'analyze_meal_photo':
      return NOMKIN_STAFF.vision
    case 'scout_stores':
    case 'scout_deals':
    case 'discover_stores':
    case 'match_recipe_stores':
      return NOMKIN_STAFF.shopper
    case 'hunt_recipes':
    case 'import_recipe':
    case 'promote_recipe':
    case 'canonicalize_recipe':
      return NOMKIN_STAFF.scribe
    default:
      return NOMKIN_STAFF.chat
  }
}

export function staffForToolName(toolName: string | null | undefined): NomkinStaffMember {
  const name = (toolName ?? '').toLowerCase()
  if (
    name.includes('research_product') ||
    name.includes('search_catalog') ||
    name.includes('search_web') ||
    name.includes('lookup_barcode') ||
    name.includes('medical_rag')
  ) {
    return NOMKIN_STAFF.researcher
  }
  if (name.includes('vision') || name.includes('photo')) {
    return NOMKIN_STAFF.vision
  }
  if (
    name.includes('store') ||
    name.includes('deal') ||
    name.includes('shopping') ||
    name.includes('grocery')
  ) {
    return NOMKIN_STAFF.shopper
  }
  if (name.includes('recipe') || name.includes('cookbook') || name.includes('wiki')) {
    return NOMKIN_STAFF.scribe
  }
  if (
    name.includes('log_meal') ||
    name.includes('log_food') ||
    name.includes('update_food_log') ||
    name.includes('solidify') ||
    name.includes('plan') ||
    name.includes('pantry')
  ) {
    return NOMKIN_STAFF.chef
  }
  return NOMKIN_STAFF.chat
}

/**
 * Strips robotic prefixes & raw hex UUIDs from job titles before displaying to humans.
 */
export function humanizeJobTitle(rawTitle: string | null | undefined): string {
  const t = (rawTitle ?? '').trim()
  if (!t) return 'your meal'
  if (/^researching\s+food\s+log\s+[0-9a-f-]{6,}$/i.test(t)) {
    return 'your meal'
  }
  const quoted = t.match(/^researching\s+"(.+)"$/i)
  if (quoted?.[1]) return quoted[1].trim()
  return t.replace(/^researching\s+/i, '').trim() || t
}

/**
 * Turns raw provider/network/worker error strings into crisp, helpful explanations.
 */
export function friendlyJobError(rawError: string | null | undefined): string {
  const raw = (rawError ?? '').trim()
  if (!raw) return 'Something went wrong in the background worker — tap Retry or check Details.'
  const low = raw.toLowerCase()
  if (low.includes('401') || low.includes('unauthorized') || low.includes('invalid_api_key') || low.includes('invalid token')) {
    return 'AI or search credentials rejected (HTTP 401) — check your API key in Settings.'
  }
  if (low.includes('429') || low.includes('rate limit') || low.includes('quota')) {
    return 'AI provider hit a rate limit (429) — give it a moment and tap Retry.'
  }
  if (low.includes('timeout') || low.includes('timed out') || low.includes('aborted')) {
    return 'Lookups took too long and timed out — tap Retry to run it again.'
  }
  if (low.includes('econnrefused') || low.includes('unreachable') || low.includes('fetch failed')) {
    return 'Could not reach the AI worker service — check connection or tap Retry.'
  }
  if (low.includes('no ready') || low.includes('not configured') || low.includes('missing api key')) {
    return 'No AI chat provider is configured yet — set one up in AI Providers settings.'
  }
  return raw.length > 150 ? `${raw.slice(0, 147)}…` : raw
}

export function routeIdleTips(pathname: string): readonly string[] {
  if (pathname.startsWith('/log') || pathname === '/m' || pathname === '/m/') {
    return [
      'Tap any 15-minute slot on the timeline to log what you ate!',
      'Homemade meals auto-split into ingredients — tap any pill to save it as a recipe!',
      'Drag me around the page or chat with me anytime!',
    ]
  }
  if (pathname.startsWith('/meals')) {
    return [
      'Quill can hunt new recipes or import any recipe URL straight into your cookbook!',
      'Click any recipe to edit ingredients or match them to your local stores.',
    ]
  }
  if (pathname.startsWith('/catalog')) {
    return [
      'Ask Scout to hunt down real nutrition cards and lower-cal swaps!',
      'Verified product cards get reused automatically whenever you log meals.',
    ]
  }
  if (pathname.startsWith('/stores')) {
    return [
      'Dash can discover nearby stores, check deals, and split your grocery list!',
    ]
  }
  if (pathname.startsWith('/chat')) {
    return [
      'Tell me what you ate with a photo — I’ll check your timeline so nothing duplicates!',
    ]
  }
  return [
    'Your daily rollup stays live — jump to Food Log whenever you’re ready to add a meal!',
    'Click any bar on the 7-Day Trend to jump straight to that day’s timeline.',
    'Tap me anytime or drag me wherever you want on the page!',
  ]
}

export function friendlyToolSpeech(toolName: string | null | undefined, detail?: string | null): string {
  const cleanDetail = (detail ?? '').trim()
  const name = (toolName ?? '').toLowerCase()
  if (name === 'get_day_food_logs' || name === 'check_day_food_logs') {
    return 'Checking your food timeline so we don’t double-log anything…'
  }
  if (name === 'log_meal_capture' || name === 'log_food') {
    return cleanDetail ? `Logging ${cleanDetail} onto your timeline!` : 'Plating your meal onto your timeline!'
  }
  if (name === 'update_food_log') {
    return 'Updating your existing food entry cleanly!'
  }
  if (name === 'search_catalog') {
    return cleanDetail ? `Checking catalog for ${cleanDetail}…` : 'Checking the product catalog…'
  }
  if (name === 'research_product') {
    return cleanDetail ? `Inspecting real nutrition labels for ${cleanDetail}…` : 'Sniffing out verified nutrition labels…'
  }
  if (name === 'search_web') {
    return 'Checking live nutrition sources on the web…'
  }
  if (name === 'medical_rag') {
    return 'Checking evidence-based nutrition science…'
  }
  if (name === 'pantry_lookup') {
    return 'Checking your saved kitchen staples…'
  }
  if (name === 'recipe_search' || name === 'get_recipe_wiki') {
    return 'Flipping through your cookbooks…'
  }
  if (name === 'hunt_recipes') {
    return 'Hunting down delicious recipe ideas!'
  }
  if (name === 'match_recipe_to_stores') {
    return 'Matching recipe ingredients to your local stores!'
  }
  if (name === 'propose_recipe_promotion') {
    return 'Checking Global Cookbook for similar recipes…'
  }
  if (cleanDetail) return cleanDetail
  return 'Working on it…'
}
