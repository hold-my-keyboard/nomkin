import type { Tool as PiTool } from '@earendil-works/pi-ai'

export type ToolPackId =
  | 'food_edit'
  | 'glucose'
  | 'meal_plan'
  | 'groceries'
  | 'pantry'
  | 'family_messages'

export interface ToolPackDefinition {
  id: ToolPackId
  summary: string
  tools: readonly string[]
  pattern: RegExp
}

export const LOAD_TOOLS_NAME = 'load_tools'

export const GLUCOSE_TOOL_NAMES: readonly string[] = [
  'log_glucose_reading',
  'log_insulin_dose',
  'get_glucose_summary',
  'get_diabetes_profile',
]

export const FAMILY_MESSAGE_TOOL_NAMES: readonly string[] = [
  'send_family_message',
  'get_family_messages',
  'mark_family_message_read',
]

export const KITCHEN_CHAT_TOOL_PACKS: readonly ToolPackDefinition[] = [
  {
    id: 'food_edit',
    summary: 'Edit or delete existing food log entries',
    tools: ['update_food_log', 'delete_food_log'],
    pattern:
      /\b(update|edit|change|fix|wrong|correct|delete|remove|undo|duplicate|mistake|cancel|actually|replace|adjust)\b/i,
  },
  {
    id: 'glucose',
    summary: 'Log blood sugar or insulin doses, check glucose trends, TIR, A1C, or diabetes targets',
    tools: GLUCOSE_TOOL_NAMES,
    pattern:
      /\b(glucose|sugar|bg|blood|insulin|bolus|basal|glargina|glargine|lantus|tresiba|levemir|humalog|novolog|fiasp|lispro|aspart|cgm|dexcom|libre|meter|a1c|hba1c|gmi|tir|hypo|hyper|ketone|ketones|mg\/?dl|mmol|carb ratio|units|dose|shot|injection|shaky|dizzy|fasting|bedtime)\b/i,
  },
  {
    id: 'meal_plan',
    summary: 'Inspect or update the weekly meal plan, meal-plan ingredient needs, and cookbook recipes',
    tools: ['get_meal_plan', 'save_meal_plan', 'get_meal_plan_needs', 'recipe_search'],
    pattern:
      /\b(dinner|lunch|breakfast|meal plan|mealplan|weekly|week|menu|recipe|recipes|cookbook|cook|cooking|tonight|tomorrow|leftover|leftovers|plan|prep|serve|servings)\b/i,
  },
  {
    id: 'groceries',
    summary: 'Check or add items to grocery lists and search the product catalog',
    tools: ['get_shopping_lists', 'add_to_shopping_list', 'search_catalog'],
    pattern:
      /\b(grocery|groceries|shopping|shop|store|buy|buying|list|catalog|product|brand|barcode|upc|price|cost|need to buy|out of|restock|aisle)\b/i,
  },
  {
    id: 'pantry',
    summary: 'Check what is in stock or expiring in the fridge, freezer, and pantry',
    tools: ['pantry_lookup'],
    pattern:
      /\b(pantry|fridge|refrigerator|freezer|inventory|stock|on hand|expir\w*|leftover|leftovers|what can i cook|what do we have|in the fridge)\b/i,
  },
  {
    id: 'family_messages',
    summary: 'Send, read, or mark household family messages and notes',
    tools: FAMILY_MESSAGE_TOOL_NAMES,
    pattern:
      /\b(tell\s+\w+|ask\s+\w+|message|messages|note|notes|remind|reminder|let\s+\w+\s+know|family message|unread|from the family|mark\b.*\bread)\b/i,
  },
]

const PACK_BY_ID = new Map<ToolPackId, ToolPackDefinition>(
  KITCHEN_CHAT_TOOL_PACKS.map((pack) => [pack.id, pack]),
)

const PACK_BY_TOOL = new Map<string, ToolPackId>()
for (const pack of KITCHEN_CHAT_TOOL_PACKS) {
  for (const toolName of pack.tools) {
    PACK_BY_TOOL.set(toolName, pack.id)
  }
}

export function getPackIdForTool(toolName: string): ToolPackId | null {
  return PACK_BY_TOOL.get(toolName) ?? null
}

export function matchToolPacksForMessage(message: string): ToolPackId[] {
  const text = message.trim()
  if (!text) return []
  const matched: ToolPackId[] = []
  for (const pack of KITCHEN_CHAT_TOOL_PACKS) {
    if (pack.pattern.test(text)) {
      matched.push(pack.id)
    }
  }
  return matched
}

export interface LazyToolSelection {
  enabled: boolean
  activeToolNames: string[]
  activePacks: Set<ToolPackId>
  deferredPacks: ToolPackDefinition[]
}

/**
 * Splits `enabledToolNames` into active tools and deferred packs for one turn.
 * Tools outside all packs stay active.
 */
export function selectLazyToolsForTurn(params: {
  agentId: string
  enabledToolNames: readonly string[]
  message: string
  stickyPacks?: ReadonlySet<ToolPackId>
  explicitAllowedTools?: readonly string[]
}): LazyToolSelection {
  const { agentId, enabledToolNames, message, stickyPacks, explicitAllowedTools } = params

  if (agentId !== 'kitchen-chat' || (explicitAllowedTools && explicitAllowedTools.length > 0)) {
    return {
      enabled: false,
      activeToolNames: [...enabledToolNames],
      activePacks: new Set<ToolPackId>(),
      deferredPacks: [],
    }
  }

  const enabledSet = new Set(enabledToolNames)
  const eligiblePacks = KITCHEN_CHAT_TOOL_PACKS.filter((pack) =>
    pack.tools.some((t) => enabledSet.has(t)),
  )
  const activePacks = new Set<ToolPackId>()

  if (stickyPacks) {
    for (const id of stickyPacks) {
      if (eligiblePacks.some((p) => p.id === id)) {
        activePacks.add(id)
      }
    }
  }

  for (const id of matchToolPacksForMessage(message)) {
    if (eligiblePacks.some((p) => p.id === id)) {
      activePacks.add(id)
    }
  }

  const activeToolNames = enabledToolNames.filter((toolName) => {
    const packId = PACK_BY_TOOL.get(toolName)
    if (!packId) return true
    return activePacks.has(packId)
  })

  const deferredPacks = eligiblePacks.filter((pack) => !activePacks.has(pack.id))

  return {
    enabled: true,
    activeToolNames,
    activePacks,
    deferredPacks,
  }
}

export function activateToolPacks(params: {
  requestedPacks: readonly string[]
  enabledToolNames: readonly string[]
  activePacks: Set<ToolPackId>
}): {
  loadedPacks: ToolPackId[]
  loadedTools: string[]
  unavailablePacks: string[]
  activeToolNames: string[]
  deferredPacks: ToolPackDefinition[]
} {
  const { requestedPacks, enabledToolNames, activePacks } = params
  const enabledSet = new Set(enabledToolNames)
  const loadedPacks: ToolPackId[] = []
  const loadedTools: string[] = []
  const unavailablePacks: string[] = []

  for (const raw of requestedPacks) {
    const id = raw.trim().toLowerCase()
    if (!id) continue
    const pack = PACK_BY_ID.get(id as ToolPackId)
    if (!pack) {
      if (!unavailablePacks.includes(id)) unavailablePacks.push(id)
      continue
    }
    const eligibleTools = pack.tools.filter((t) => enabledSet.has(t))
    if (eligibleTools.length === 0) {
      if (!unavailablePacks.includes(id)) unavailablePacks.push(id)
      continue
    }
    if (!activePacks.has(pack.id)) {
      activePacks.add(pack.id)
      loadedPacks.push(pack.id)
      loadedTools.push(...eligibleTools)
    }
  }

  const activeToolNames = enabledToolNames.filter((toolName) => {
    const packId = PACK_BY_TOOL.get(toolName)
    if (!packId) return true
    return activePacks.has(packId)
  })

  const deferredPacks = KITCHEN_CHAT_TOOL_PACKS.filter(
    (pack) => !activePacks.has(pack.id) && pack.tools.some((t) => enabledSet.has(t)),
  )

  return {
    loadedPacks,
    loadedTools,
    unavailablePacks,
    activeToolNames,
    deferredPacks,
  }
}

export function formatDeferredPacksPromptNote(deferredPacks: readonly ToolPackDefinition[]): string {
  if (deferredPacks.length === 0) return ''
  const list = deferredPacks.map((p) => `${p.id} (${p.summary})`).join('; ')
  return `Deferred tool packs available via \`${LOAD_TOOLS_NAME}\`: ${list}. Call \`${LOAD_TOOLS_NAME}\` before using tools from a deferred pack.`
}

export function buildLoadToolsPiTool(deferredPacks: readonly ToolPackDefinition[]): PiTool | null {
  if (deferredPacks.length === 0) return null
  const packList = deferredPacks.map((p) => `${p.id} (${p.summary})`).join('; ')
  return {
    name: LOAD_TOOLS_NAME,
    description: `Load additional tool packs for this conversation when needed. Available packs: ${packList}.`,
    parameters: {
      type: 'object',
      properties: {
        packs: {
          type: 'array',
          items: {
            type: 'string',
            enum: deferredPacks.map((p) => p.id),
          },
          minItems: 1,
          description: 'Pack IDs to load for the next step.',
        },
      },
      required: ['packs'],
    } as unknown as PiTool['parameters'],
  }
}
