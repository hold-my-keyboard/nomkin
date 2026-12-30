import { households, type MealPlanDb } from '@meal-plan/db'
import {
  resolveHouseholdPantryLocations,
  type PantryLocationConfig,
} from '@meal-plan/domain'
import { eq } from 'drizzle-orm'
import { ApiError } from './http'

export const MAX_PANTRY_EXPIRING_DAYS = 3650

export interface HouseholdPantryConfig {
  pantryEnabled: boolean
  pantryLocations: PantryLocationConfig[]
}

/** Return the pantry toggle and storage locations for a household. */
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

/** Return true when Digital Pantry is enabled for the household. */
export async function isHouseholdPantryEnabled(
  db: MealPlanDb,
  householdId: string,
): Promise<boolean> {
  const cfg = await getHouseholdPantryConfig(db, householdId)
  return cfg.pantryEnabled
}

/** Throw 403 when Digital Pantry is disabled, or return the configured locations. */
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

/** Return the normalized location ID, or throw 400 when the location is not configured. */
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

/** Parse a pantry expiresAt date string. Throw 400 on invalid calendar dates. */
export function parsePantryExpiresAt(val: string | null | undefined): Date | null {
  if (val === null || val === undefined || val === '') return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    const dt = new Date(`${val}T00:00:00.000Z`)
    if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== val) {
      throw new ApiError(400, 'Invalid expiresAt date', { code: 'INVALID_EXPIRES_AT' })
    }
    return dt
  }
  const dt = new Date(val)
  if (Number.isNaN(dt.getTime())) {
    throw new ApiError(400, 'Invalid expiresAt date', { code: 'INVALID_EXPIRES_AT' })
  }
  return dt
}

/** Compute an expiry cutoff date bounded to MAX_PANTRY_EXPIRING_DAYS (3650 days). */
export function computePantryExpiringCutoff(
  raw: string | null | undefined,
  nowMs: number = Date.now(),
): Date | null {
  if (!raw) return null
  const days = Number(raw)
  if (!Number.isFinite(days) || days <= 0) return null
  const boundedDays = Math.min(days, MAX_PANTRY_EXPIRING_DAYS)
  const cutoff = new Date(nowMs + boundedDays * 24 * 60 * 60 * 1000)
  return Number.isNaN(cutoff.getTime()) ? null : cutoff
}

/** Return true when restocking must clear an expired or depleted expiresAt timestamp. */
export function shouldClearRestockExpiry(
  existing: { percentRemaining: number; expiresAt: Date | null },
  now: Date,
): boolean {
  return (
    existing.percentRemaining <= 0 ||
    (existing.expiresAt !== null && existing.expiresAt.getTime() <= now.getTime())
  )
}
