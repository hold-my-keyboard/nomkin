import type { Tool as PiTool } from '@earendil-works/pi-ai'
import type { AgentDocsRegistry, TemplateValue } from '@meal-plan/ai'
import { isUuid } from '../db'
import type { AgentDocsManager } from '../docs'
import type { RegisteredTool, ToolExecutionContext } from './types'

export interface ToolDispatchResult {
  ok: boolean
  output: string
  raw: unknown
}

/**
 * Tools that read or mutate tenant-scoped household data and MUST fail cleanly if invoked
 * without a valid `householdId` context.
 */
export const HOUSEHOLD_SCOPED_TOOL_NAMES = new Set<string>([
  'log_food',
  'log_meal_capture',
  'update_food_log',
  'delete_food_log',
  'get_day_food_logs',
  'solidify_log_item',
  'solidify_meal_log',
  'save_meal_items',
  'get_household_overview',
  'update_member_targets',
  'send_family_message',
  'get_family_messages',
  'mark_family_message_read',
  'save_meal_plan',
  'get_meal_plan',
  'get_meal_plan_needs',
  'get_shopping_lists',
  'add_to_shopping_list',
  'discover_local_stores',
  'report_discovered_store',
  'flag_non_grocery_stores',
  'get_store_deals',
  'save_store_deal',
  'optimize_haul',
  'get_dinnerware_profiles',
  'archive_product_card',
  'match_recipe_to_stores',
  'propose_recipe_promotion',
  // Phase 3 Exercise & Checklists/Habits tools
  'log_workout',
  'get_workouts',
  'suggest_workout',
  'log_body_metrics',
  'get_habits_today',
  'complete_habit',
  'manage_checklist',
  'create_daily_routine',
  // Type 1 / Diabetes Care tools
  'get_diabetes_profile',
  'get_glucose_summary',
  'log_glucose_reading',
  'log_insulin_dose',
])

export function buildPiToolsFromRegistry(
  toolRegistry: Record<string, RegisteredTool>,
  params: {
    enabledToolNames: readonly string[]
    docsManager: AgentDocsManager
    registry: AgentDocsRegistry
    templateValues: Record<string, TemplateValue>
  },
): PiTool[] {
  const result: PiTool[] = []
  for (const name of params.enabledToolNames) {
    const tool = toolRegistry[name]
    if (!tool) continue
    const docDesc = params.docsManager.getToolDescription(params.registry, tool.name, params.templateValues)
    const description =
      docDesc === `Execute the ${tool.name} tool.` && tool.description ? tool.description : docDesc
    result.push({
      name: tool.name,
      description,
      parameters: tool.parameters as unknown as PiTool['parameters'],
    })
  }
  return result
}

export async function dispatchToolFromRegistry(
  toolRegistry: Record<string, RegisteredTool>,
  name: string,
  args: unknown,
  ctx: ToolExecutionContext,
): Promise<ToolDispatchResult> {
  const tool = toolRegistry[name]
  if (!tool) {
    const err = { ok: false, error: `Unknown tool: ${name}` }
    return { ok: false, output: JSON.stringify(err), raw: err }
  }

  if (tool.requiresHouseholdId || HOUSEHOLD_SCOPED_TOOL_NAMES.has(name)) {
    const hh = typeof ctx.householdId === 'string' ? ctx.householdId.trim() : ''
    if (!hh) {
      const err = { ok: false, error: `Tool "${name}" requires an active householdId context.` }
      return { ok: false, output: JSON.stringify(err), raw: err }
    }
    if (ctx.dbRuntime.enabled && !isUuid(hh)) {
      const err = { ok: false, error: `Tool "${name}" requires a valid UUID householdId.` }
      return { ok: false, output: JSON.stringify(err), raw: err }
    }
  }

  try {
    const raw = await tool.execute(args, ctx)
    const output = JSON.stringify(raw)
    const ok =
      typeof raw === 'object' && raw !== null && 'ok' in raw
        ? Boolean((raw as { ok: unknown }).ok)
        : true
    return { ok, output, raw }
  } catch (error) {
    const err = { ok: false, error: error instanceof Error ? error.message : String(error) }
    return { ok: false, output: JSON.stringify(err), raw: err }
  }
}
