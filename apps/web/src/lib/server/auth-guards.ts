/**
 * Multi-Tenant Authorization & Resource Ownership Guards (Section 5.1).
 *
 * Enforces the server-side RBAC matrix across Cookbooks, Recipes, Dish Families,
 * Products, Food Logs, Bindings, and Meal Plans.
 */

import {
  cookbookRecipes,
  cookbookShares,
  products,
  recipes,
  type MealPlanDb,
} from '@meal-plan/db'
import { and, eq, gt, isNull, or } from 'drizzle-orm'
import { requireHousehold, requireHouseholdAdmin, requireSiteAdmin } from './auth'
import { ApiError, isUuid } from './http'

export type RecipeRow = typeof recipes.$inferSelect
export type ProductRow = typeof products.$inferSelect

/**
 * Allows Site Admins and non-managed Household Owners / Adults.
 * Rejects unauthenticated users (401) and managed child profiles / child roles (403).
 */
export async function assertAdultOrAdmin(locals: App.Locals): Promise<{
  user: NonNullable<App.Locals['user']>
  householdId: string
  role: 'owner' | 'adult'
  isSiteAdmin: boolean
}> {
  const { user, householdId, role } = await requireHouseholdAdmin(locals)
  return { user, householdId, role, isSiteAdmin: Boolean(user.isAdmin) }
}

/**
 * Verifies the caller's household can read `recipeId` via:
 * 1. Global recipe (`scope === 'global'` or `householdId === null`), OR
 * 2. Household owns the recipe (`householdId === callerHouseholdId`), OR
 * 3. Active, non-revoked, non-expired household share (`shareKind === 'household'`,
 *    `targetHouseholdId === callerHouseholdId`) pointing directly to the recipe
 *    or to a cookbook containing the recipe.
 *
 * Throws 404 (not 403) on cross-household IDOR attempts to avoid leaking existence.
 */
export async function assertRecipeReadable(
  db: MealPlanDb,
  recipeId: string,
  householdId: string,
  options?: { allowArchived?: boolean },
): Promise<RecipeRow> {
  if (!isUuid(recipeId)) {
    throw new ApiError(400, 'Invalid recipe ID', { code: 'INVALID_ID' })
  }

  const [recipe] = await db
    .select()
    .from(recipes)
    .where(eq(recipes.id, recipeId))
    .limit(1)

  if (!recipe || (!options?.allowArchived && recipe.archivedAt !== null)) {
    throw new ApiError(404, 'Recipe not found', { code: 'NOT_FOUND' })
  }

  if (recipe.scope === 'global' || recipe.householdId === null) {
    return recipe
  }

  if (recipe.householdId === householdId) {
    return recipe
  }

  // Check active household-to-household share (direct recipe share OR shared cookbook containing this recipe)
  const now = new Date()
  const activeTimeCond = or(isNull(cookbookShares.expiresAt), gt(cookbookShares.expiresAt, now))!

  const [directShare] = await db
    .select({ id: cookbookShares.id })
    .from(cookbookShares)
    .where(
      and(
        eq(cookbookShares.shareKind, 'household'),
        eq(cookbookShares.targetHouseholdId, householdId),
        eq(cookbookShares.recipeId, recipe.id),
        isNull(cookbookShares.revokedAt),
        activeTimeCond,
      ),
    )
    .limit(1)

  if (directShare) {
    return recipe
  }

  const [cookbookShare] = await db
    .select({ id: cookbookShares.id })
    .from(cookbookShares)
    .innerJoin(cookbookRecipes, eq(cookbookRecipes.cookbookId, cookbookShares.cookbookId))
    .where(
      and(
        eq(cookbookShares.shareKind, 'household'),
        eq(cookbookShares.targetHouseholdId, householdId),
        eq(cookbookRecipes.recipeId, recipe.id),
        isNull(cookbookShares.revokedAt),
        activeTimeCond,
      ),
    )
    .limit(1)

  if (cookbookShare) {
    return recipe
  }

  throw new ApiError(404, 'Recipe not found', { code: 'NOT_FOUND' })
}

/**
 * Verifies the caller can mutate a recipe:
 * - Global recipe Wiki-only edits (`wikiOnly: true`): Site Admin OR non-managed Household Adult/Owner.
 * - Global recipe structural edits / archive / delete: Site Admin ONLY (403 otherwise).
 * - Household recipe mutations: non-managed Adult/Owner of that household (or Site Admin in own hh).
 */
export async function assertRecipeMutable(
  db: MealPlanDb,
  recipeId: string,
  locals: App.Locals,
  options?: { wikiOnly?: boolean },
): Promise<{
  recipe: RecipeRow
  user: NonNullable<App.Locals['user']>
  householdId: string
  isSiteAdmin: boolean
}> {
  if (!isUuid(recipeId)) {
    throw new ApiError(400, 'Invalid recipe ID', { code: 'INVALID_ID' })
  }

  const auth = await assertAdultOrAdmin(locals)
  const [recipe] = await db.select().from(recipes).where(eq(recipes.id, recipeId)).limit(1)
  if (!recipe) {
    throw new ApiError(404, 'Recipe not found', { code: 'NOT_FOUND' })
  }

  if (recipe.scope === 'global' || recipe.householdId === null) {
    if (!options?.wikiOnly && !auth.isSiteAdmin) {
      throw new ApiError(
        403,
        'Only site administrators can structurally edit or archive Global Official recipes. Fork to your Family Cookbook or edit Wiki notes instead.',
        { code: 'FORBIDDEN' },
      )
    }
    return { recipe, user: auth.user, householdId: auth.householdId, isSiteAdmin: auth.isSiteAdmin }
  }

  if (recipe.householdId !== auth.householdId) {
    throw new ApiError(404, 'Recipe not found', { code: 'NOT_FOUND' })
  }

  return { recipe, user: auth.user, householdId: auth.householdId, isSiteAdmin: auth.isSiteAdmin }
}

/**
 * Verifies the caller can edit or soft-archive a Product Card (Section 5.1):
 * - Shared catalog products (`householdId IS NULL`): Site Admin ONLY (403 for non-admins).
 * - Household products: non-managed Adult/Owner of that exact household (or Site Admin).
 */
export async function assertProductMutable(
  db: MealPlanDb,
  productId: string,
  locals: App.Locals,
): Promise<{
  product: ProductRow
  user: NonNullable<App.Locals['user']>
  householdId: string | null
}> {
  if (!isUuid(productId)) {
    throw new ApiError(400, 'Invalid product ID', { code: 'INVALID_ID' })
  }

  const [product] = await db.select().from(products).where(eq(products.id, productId)).limit(1)
  if (!product) {
    throw new ApiError(404, 'Product not found', { code: 'NOT_FOUND' })
  }

  if (product.householdId === null) {
    const admin = requireSiteAdmin(locals)
    return { product, user: admin, householdId: locals.householdId ?? null }
  }

  const { user, householdId, isSiteAdmin } = await assertAdultOrAdmin(locals)
  if (product.householdId !== householdId && !isSiteAdmin) {
    throw new ApiError(403, 'You can only modify products belonging to your own household.', {
      code: 'FORBIDDEN',
    })
  }
  return { product, user, householdId }
}

/**
 * Ensures a Product Card exists, is readable by the caller's household, and has `status === 'active'`.
 * Blocks attaching quarantined or archived products to new food logs, bindings, or recipes (`400 PRODUCT_NOT_ACTIVE`).
 */
export async function assertActiveProduct(
  db: MealPlanDb,
  productId: string,
  householdId?: string | null,
): Promise<ProductRow> {
  if (!isUuid(productId)) {
    throw new ApiError(400, 'Invalid product ID', { code: 'INVALID_ID' })
  }

  const [product] = await db.select().from(products).where(eq(products.id, productId)).limit(1)
  if (!product) {
    throw new ApiError(404, 'Product not found', { code: 'NOT_FOUND' })
  }

  if (product.householdId !== null && householdId && product.householdId !== householdId) {
    throw new ApiError(404, 'Product not found', { code: 'NOT_FOUND' })
  }

  if (product.status !== 'active') {
    throw new ApiError(
      400,
      `Product "${product.name}" is ${product.status} and cannot be attached to new entries.`,
      { code: 'PRODUCT_NOT_ACTIVE', extra: { productId: product.id, status: product.status } },
    )
  }

  return product
}

export { requireHousehold, requireSiteAdmin }
