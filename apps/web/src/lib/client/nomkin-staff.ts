export type NomkinStaffId =
  | 'chef'
  | 'researcher'
  | 'vision'
  | 'shopper'
  | 'scribe'
  | 'chat'
  | 'coach'
  | 'keeper'
  | 'bugReporter'

export type NomkinMood =
  | 'idle'
  | 'walk'
  | 'dance'
  | 'wiggle'
  | 'think'
  | 'celebrate'
  | 'oops'
  | 'eating'
  | 'workout'
  | 'sleep'
  | 'petted'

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
      'Checking your day…',
      'On it — let me take a look!',
    ],
  },
  coach: {
    id: 'coach',
    name: 'Bolt',
    role: 'Movement Coach',
    sprite: '/brand/staff/coach.png',
    defaultMood: 'workout',
    bubbleAccent: 'border-streak/45',
    quips: [
      'Lacing up — let’s move cleanly!',
      'Tracking reps, time, and PRs!',
      'Hydration + strong recovery win weeks!',
      'Checking progressive overload…',
    ],
  },
  keeper: {
    id: 'keeper',
    name: 'Tally',
    role: 'Quest Keeper',
    sprite: '/brand/staff/keeper.png',
    bubbleAccent: 'border-level/45',
    defaultMood: 'dance',
    quips: [
      'Checking off daily quests!',
      'Streaks grow one tiny step at a time!',
      'Organizing today’s routines & boards…',
      'Keeping the family village humming!',
    ],
  },
  bugReporter: {
    id: 'bugReporter',
    name: 'Dev',
    role: 'Bug Reporter',
    sprite: '/brand/staff/bug-reporter.png',
    defaultMood: 'think',
    bubbleAccent: 'border-danger/45',
    quips: [
      'Reproducing the issue step by step…',
      'Capturing details for the bug report…',
      'Checking open reports for duplicates…',
      'Logging your bug report cleanly!',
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
    case 'fitness-coach':
      return NOMKIN_STAFF.coach
    case 'quest-keeper':
      return NOMKIN_STAFF.keeper
    case 'bug-reporter':
      return NOMKIN_STAFF.bugReporter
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
  const name = (toolName ?? '').trim().toLowerCase()
  if (name === 'create_bug_report' || name === 'list_bug_reports') {
    return NOMKIN_STAFF.bugReporter
  }
  if (name === 'log_workout' || name === 'get_workouts' || name === 'suggest_workout' || name === 'log_body_metrics') {
    return NOMKIN_STAFF.coach
  }
  if (
    name === 'get_habits_today' ||
    name === 'complete_habit' ||
    name === 'manage_checklist' ||
    name === 'create_daily_routine'
  ) {
    return NOMKIN_STAFF.keeper
  }
  if (
    name === 'get_day_food_logs' ||
    name === 'check_day_food_logs' ||
    name === 'get_household_overview' ||
    name === 'update_member_targets' ||
    name === 'send_family_message' ||
    name === 'get_family_messages' ||
    name === 'mark_family_message_read'
  ) {
    return NOMKIN_STAFF.chat
  }
  if (name.includes('vision') || name.includes('photo')) {
    return NOMKIN_STAFF.vision
  }
  if (
    name.includes('search_catalog') ||
    name.includes('research_product') ||
    name.includes('save_product_card') ||
    name.includes('compare_swaps') ||
    name.includes('archive_product_card') ||
    name.includes('search_web') ||
    name.includes('extract_page') ||
    name.includes('lookup_barcode') ||
    name.includes('medical_rag')
  ) {
    return NOMKIN_STAFF.researcher
  }
  if (
    name === 'match_recipe_to_stores' ||
    name === 'add_to_shopping_list' ||
    name.includes('store') ||
    name.includes('deal') ||
    name.includes('shopping') ||
    name.includes('haul') ||
    name.includes('grocery')
  ) {
    return NOMKIN_STAFF.shopper
  }
  if (
    name === 'hunt_recipes' ||
    name === 'import_recipe_url' ||
    name === 'propose_recipe_promotion' ||
    name.includes('recipe') ||
    name.includes('cookbook') ||
    name.includes('dish_families') ||
    name.includes('wiki')
  ) {
    return NOMKIN_STAFF.scribe
  }
  if (
    name.includes('log_meal_capture') ||
    name.includes('log_meal') ||
    name.includes('log_food') ||
    name.includes('update_food_log') ||
    name.includes('delete_food_log') ||
    name.includes('solidify') ||
    name.includes('get_meal_plan') ||
    name.includes('save_meal_plan') ||
    name.includes('meal_plan') ||
    name.includes('decompose_meal') ||
    name.includes('save_meal_items')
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
      'Tap any ingredient row to estimate or refine macros with one click!',
    ]
  }
  if (pathname.startsWith('/groceries')) {
    return [
      'Pull needed ingredients straight from your weekly meal plan with one tap!',
      'Group items by aisle for fast supermarket runs, or switch to Store view.',
    ]
  }
  if (pathname.startsWith('/meals')) {
    return [
      'Schedule recipes or quick meals and track everything needed for the week!',
      'Mark anything you already have for this week as "Have it" before building your grocery list.',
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
  if (pathname.startsWith('/move')) {
    return [
      'Log any strength session, walk, stretch, or family play — Bolt tracks PRs automatically!',
      'Tap Hydration or Steps on Move HQ to update today’s recovery pulse.',
    ]
  }
  if (pathname.startsWith('/quests')) {
    return [
      'One tap checks off daily habits — missed a rest day? Grace protection keeps streaks fair!',
      'Try an Auto-Habit like completing automatically when you log 2 meals or 30m of movement.',
    ]
  }
  if (pathname.startsWith('/chat')) {
    return [
      'Tell me what you ate or drop in a photo and I’ll log it for you!',
    ]
  }
  return [
    'Your daily rollup stays live — jump to Food Log whenever you’re ready to add a meal!',
    'Click any bar on the 7-Day Trend to jump straight to that day’s timeline.',
    'Ask Pip, Miso, Dash, Bolt, or Tally in Crew Chat whenever you want a quick hand!',
  ]
}

export function friendlyToolSpeech(toolName: string | null | undefined, detail?: string | null): string {
  const cleanDetail = (detail ?? '').trim()
  const name = (toolName ?? '').trim().toLowerCase()
  if (name === 'create_bug_report') {
    return 'Saving your bug report cleanly!'
  }
  if (name === 'list_bug_reports') {
    return 'Checking open bug reports…'
  }
  if (name === 'get_day_food_logs' || name === 'check_day_food_logs') {
    return 'Checking your food log & totals…'
  }
  if (name === 'log_meal_capture' || name === 'log_food') {
    return cleanDetail ? `Logging ${cleanDetail} onto your timeline!` : 'Plating your meal onto your timeline!'
  }
  if (name === 'update_food_log') {
    return 'Updating your existing food entry cleanly!'
  }
  if (name === 'delete_food_log') {
    return 'Removing that entry from your log…'
  }
  if (name === 'get_household_overview') {
    return 'Checking family profiles & targets…'
  }
  if (name === 'update_member_targets') {
    return 'Updating your daily nutrition targets…'
  }
  if (name === 'get_meal_plan') {
    return 'Checking this week’s meal plan…'
  }
  if (name === 'get_meal_plan_needs') {
    return 'Checking what ingredients are needed this week…'
  }
  if (name === 'save_meal_plan') {
    return 'Adding meals to your weekly plan…'
  }
  if (name === 'get_shopping_lists') {
    return 'Checking your grocery lists…'
  }
  if (name === 'add_to_shopping_list' || name === 'add_shopping_list_item' || name === 'manage_shopping_list') {
    return 'Updating your grocery list…'
  }
  if (name === 'get_store_deals') {
    return 'Checking local store deals…'
  }
  if (name === 'optimize_haul') {
    return 'Planning the smartest grocery run…'
  }
  if (name === 'search_catalog') {
    return cleanDetail ? `Checking catalog for ${cleanDetail}…` : 'Checking the product catalog…'
  }
  if (name === 'research_product') {
    return cleanDetail ? `Inspecting real nutrition labels for ${cleanDetail}…` : 'Sniffing out verified nutrition labels…'
  }
  if (name === 'save_product_card') {
    return 'Saving that verified product card…'
  }
  if (name === 'compare_swaps') {
    return 'Comparing smarter product swaps…'
  }
  if (name === 'archive_product_card') {
    return 'Cleaning up that product card…'
  }
  if (name === 'search_web') {
    return 'Checking live nutrition sources on the web…'
  }
  if (name === 'extract_page') {
    return 'Reading nutrition details from that page…'
  }
  if (name === 'medical_rag') {
    return 'Checking evidence-based nutrition science…'
  }
  if (name === 'recipe_search' || name === 'get_recipe_wiki' || name === 'list_cookbooks' || name === 'search_dish_families') {
    return 'Flipping through your cookbooks…'
  }
  if (name === 'hunt_recipes') {
    return 'Hunting down delicious recipe ideas!'
  }
  if (name === 'import_recipe_url') {
    return 'Importing that recipe into your cookbook…'
  }
  if (name === 'match_recipe_to_stores') {
    return 'Matching recipe ingredients to your local stores!'
  }
  if (name === 'propose_recipe_promotion') {
    return 'Checking Global Cookbook for similar recipes…'
  }
  if (name === 'send_family_message') {
    return 'Delivering your message to the family…'
  }
  if (name === 'get_family_messages') {
    return 'Checking your family inbox…'
  }
  if (name === 'log_workout') {
    return cleanDetail ? `Logging ${cleanDetail} & checking PRs!` : 'Logging your workout & checking PRs!'
  }
  if (name === 'get_workouts') {
    return 'Reviewing recent workouts & progress…'
  }
  if (name === 'suggest_workout') {
    return 'Building a fresh workout matched to today…'
  }
  if (name === 'log_body_metrics') {
    return 'Recording hydration, steps & recovery check-in!'
  }
  if (name === 'get_habits_today') {
    return 'Checking today’s habits & quests board…'
  }
  if (name === 'complete_habit') {
    return cleanDetail ? `Checked off "${cleanDetail}"!` : 'Marking today’s habit complete!'
  }
  if (name === 'manage_checklist' || name === 'create_daily_routine') {
    return 'Updating your quests & checklists…'
  }
  if (name === 'mark_family_message_read') {
    return 'Marking family messages as read…'
  }
  if (cleanDetail) return cleanDetail
  return 'Working on it…'
}
