export type NomkinStaffId = 'chef' | 'researcher' | 'vision' | 'shopper' | 'scribe' | 'chat'

export type NomkinMood = 'idle' | 'dance' | 'wiggle' | 'think' | 'celebrate'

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
    name: 'Chef Nomkin',
    role: 'Meals & Kitchen',
    sprite: '/brand/staff/chef.png',
    defaultMood: 'dance',
    bubbleAccent: 'border-primary/45',
    quips: [
      'Cooking up your meal breakdown!',
      'Tasting macros and balancing portions…',
      'Plating your food timeline!',
    ],
  },
  researcher: {
    id: 'researcher',
    name: 'Scout Nomkin',
    role: 'Nutrition Detective',
    sprite: '/brand/staff/researcher.png',
    defaultMood: 'wiggle',
    bubbleAccent: 'border-xp/50',
    quips: [
      'Sniffing out real nutrition labels…',
      'Inspecting calories & serving sizes!',
      'Cross-checking USDA & store labels…',
    ],
  },
  vision: {
    id: 'vision',
    name: 'Lens Nomkin',
    role: 'Photo & Label Scanner',
    sprite: '/brand/staff/vision.png',
    defaultMood: 'wiggle',
    bubbleAccent: 'border-gold/55',
    quips: [
      'Zooming in on your photo!',
      'Reading every detail on the label…',
      'Estimating portions like a pro!',
    ],
  },
  shopper: {
    id: 'shopper',
    name: 'Cart Nomkin',
    role: 'Store & Deals Scout',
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
    name: 'Scribe Nomkin',
    role: 'Cookbook & Recipes',
    sprite: '/brand/staff/scribe.png',
    defaultMood: 'think',
    bubbleAccent: 'border-level/50',
    quips: [
      'Flipping through the cookbook…',
      'Hunting tasty recipes for your crew!',
      'Inking ingredients & cook steps…',
    ],
  },
  chat: {
    id: 'chat',
    name: 'Buddy Nomkin',
    role: 'Kitchen Coach',
    sprite: '/brand/staff/chat.png',
    defaultMood: 'dance',
    bubbleAccent: 'border-primary/50',
    quips: [
      'Thinking through your question…',
      'Checking your day so nothing duplicates!',
      'Got your back — let me check!',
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
    case 'plan_week':
      return NOMKIN_STAFF.chef
    case 'research_product':
      return NOMKIN_STAFF.researcher
    case 'analyze_meal_photo':
      return NOMKIN_STAFF.vision
    case 'discover_stores':
    case 'match_recipe_stores':
      return NOMKIN_STAFF.shopper
    case 'hunt_recipes':
    case 'import_recipe':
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
  if (name.includes('day_food_logs') || name.includes('duplicate')) {
    return NOMKIN_STAFF.chat
  }
  return NOMKIN_STAFF.chat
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
    return cleanDetail ? `Checking our pantry & catalog for ${cleanDetail}…` : 'Checking the product catalog…'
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
    return 'Peeking inside your fridge & pantry…'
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
