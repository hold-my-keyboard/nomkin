import { households, type MealPlanDb } from '@meal-plan/db'
import {
  resolveHouseholdPantryLocations,
  type PantryLocationConfig,
} from '@meal-plan/domain'
import { eq } from 'drizzle-orm'
import { ApiError } from './http'

export interface HouseholdPantryConfig {
  pantryEnabled: boolean
  pantryLocations: PantryLocationConfig[]
}

/**
 * Returns the household's Digital Pantry feature flag and configured storage locations.
 */
export async function getHouseholdPantryConfig(
  db: MealPlanDb,
  householdId: string,
): Promise<HouseholdPantryConfig> {
  const [row] = await db
    .select({
      pantryEnabled: households.pantryEnabled,
      pantryLocations: households.pantryLocations,
    })
    .from(households)
    .where(eq(households.id, householdId))
    .limit(1)
  return {
    pantryEnabled: Boolean(row?.pantryEnabled),
    pantryLocations: resolveHouseholdPantryLocations(row?.pantryLocations),
  }
}

/**
 * Returns whether the household has opted into the Digital Pantry feature
 * in Family & Kitchen Settings (`households.pantry_enabled`, default `false`).
 */
export async function isHouseholdPantryEnabled(
  db: MealPlanDb,
  householdId: string,
): Promise<boolean> {
  const cfg = await getHouseholdPantryConfig(db, householdId)
  return cfg.pantryEnabled
}

/**
 * Throws 403 when the household has not enabled the Digital Pantry feature.
 * Returns the household's resolved pantry locations for downstream validation.
 */
export async function assertPantryEnabled(
  db: MealPlanDb,
  householdId: string,
): Promise<PantryLocationConfig[]> {
  const cfg = await getHouseholdPantryConfig(db, householdId)
  if (!cfg.pantryEnabled) {
    throw new ApiError(
      403,
      'Digital Pantry is disabled for this household. Enable it in Family & Kitchen Settings.',
      { code: 'PANTRY_DISABLED' },
    )
  }
  return cfg.pantryLocations
}

/**
 * Ensures a requested pantry location ID exists in the household's configured storage locations.
 */
export function assertValidPantryLocation(
  locationId: string,
  locations: readonly PantryLocationConfig[],
): string {
  const normalized = locationId.trim().toLowerCase()
  const match = locations.find((l) => l.id === normalized)
  if (!match) {
    throw new ApiError(
      400,
      `Unknown storage location "${locationId}". Configure storage locations in Family & Kitchen Settings.`,
      { code: 'INVALID_PANTRY_LOCATION' },
    )
  }
  return match.id
}
