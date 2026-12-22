import {
  TOOL_REGISTRY,
  extractPageImageUrl,
  findProductImage,
  findProductImageUrl,
  searchOpenFoodFactsCandidates,
  verifyImageUrl,
} from '../tools'
import {
  HOUSEHOLD_SCOPED_TOOL_NAMES,
  buildPiToolsFromRegistry,
  dispatchToolFromRegistry,
  type ToolDispatchResult,
} from './dispatch'
import type {
  LoggedItemSummary,
  ProductCardSummary,
  RegisteredTool,
  ScoutDiscoveredStore,
  ScoutRejectedStore,
  ToolExecutionContext,
} from './types'
import { WEB_TOOLS, browserSessionTool, extractPageTool, searchWebTool } from './web'
import {
  UNTRUSTED_WEB_START,
  WEB_CAPABLE_TOOL_NAMES,
  extractUrlsFromText,
  hasWebToolInTurn,
  isUrlAllowedInTurn,
  normalizeUrlForAllowlist,
  recordAllowedUrls,
  wrapUntrustedWebText,
} from './web-safety'

export type {
  LoggedItemSummary,
  ProductCardSummary,
  RegisteredTool,
  ScoutDiscoveredStore,
  ScoutRejectedStore,
  ToolDispatchResult,
  ToolExecutionContext,
}

export {
  HOUSEHOLD_SCOPED_TOOL_NAMES,
  TOOL_REGISTRY,
  UNTRUSTED_WEB_START,
  WEB_CAPABLE_TOOL_NAMES,
  WEB_TOOLS,
  browserSessionTool,
  buildPiToolsFromRegistry,
  dispatchToolFromRegistry,
  extractPageImageUrl,
  extractPageTool,
  extractUrlsFromText,
  findProductImage,
  findProductImageUrl,
  hasWebToolInTurn,
  isUrlAllowedInTurn,
  normalizeUrlForAllowlist,
  recordAllowedUrls,
  searchOpenFoodFactsCandidates,
  searchWebTool,
  verifyImageUrl,
  wrapUntrustedWebText,
}

export const buildPiTools: typeof import('../tools').buildPiTools = (params) =>
  buildPiToolsFromRegistry(TOOL_REGISTRY, params)

export async function dispatchTool(
  name: string,
  args: unknown,
  ctx: ToolExecutionContext,
): Promise<ToolDispatchResult> {
  return await dispatchToolFromRegistry(TOOL_REGISTRY, name, args, ctx)
}
