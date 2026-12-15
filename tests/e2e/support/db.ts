import {
  agentConfigs,
  agentConversations,
  agentDocOverrides,
  agentMessages,
  aiProviders,
  createDb,
  foodLogs,
  householdInvites,
  householdMembers,
  households,
  localStores,
  mealPlanEntries,
  nutritionKnowledgeDocs,
  pantryItems,
  productStoreListings,
  products,
  recipes,
  sessions,
  shoppingListItems,
  shoppingLists,
  storeDeals,
  users,
} from '@meal-plan/db'
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  like,
  not,
  or,
  sql,
} from '../../../packages/db/node_modules/drizzle-orm/index.js'

export {
  agentConfigs,
  agentConversations,
  agentDocOverrides,
  agentMessages,
  aiProviders,
  and,
  asc,
  createDb,
  desc,
  eq,
  foodLogs,
  householdInvites,
  householdMembers,
  households,
  ilike,
  inArray,
  like,
  localStores,
  mealPlanEntries,
  not,
  nutritionKnowledgeDocs,
  or,
  pantryItems,
  productStoreListings,
  products,
  recipes,
  sessions,
  shoppingListItems,
  shoppingLists,
  sql,
  storeDeals,
  users,
}

type DbHandle = ReturnType<typeof createDb>
let cachedHandle: DbHandle | null = null

export function getTestDb(): DbHandle {
  if (!cachedHandle) {
    cachedHandle = createDb(process.env.DATABASE_URL ?? 'postgres://mealplan:mealplan_dev@localhost:5435/mealplan')
  }
  return cachedHandle
}

export async function closeTestDb(): Promise<void> {
  if (cachedHandle) {
    const h = cachedHandle
    cachedHandle = null
    await h.sql.end({ timeout: 3 })
  }
}
