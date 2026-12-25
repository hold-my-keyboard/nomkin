import { households, type MealPlanDb } from '@meal-plan/db'
import { eq } from 'drizzle-orm'
import { ApiError } from './http'

/**
 * Returns whether the household has opted into the Digital Pantry feature
 * in Family & Kitchen Settings (`households.pantry_enabled`, default `false`).
 */
export async function isHouseholdPantryEnabled(
  db: MealPlanDb,
  householdId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ pantryEnabled: households.pantryEnabled })
    .from(households)
    .where(eq(households.id, householdId))
    .limit(1)
  return Boolean(row?.pantryEnabled)
}

/**
 * Throws 403 when the household has not enabled the Digital Pantry feature.
 */
export async function assertPantryEnabled(
  db: MealPlanDb,
  householdId: string,
): Promise<void> {
  const enabled = await isHouseholdPantryEnabled(db, householdId)
  if (!enabled) {
    throw new ApiError(
      403,
      'Digital Pantry is disabled for this household. Enable it in Family & Kitchen Settings.',
      { code: 'PANTRY_DISABLED' },
    )
  }
}
