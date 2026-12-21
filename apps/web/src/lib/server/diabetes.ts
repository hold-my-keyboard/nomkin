import {
  foodLogs,
  glucoseReadings,
  householdMembers,
  mealPlanEntries,
  type MealPlanDb,
} from '@meal-plan/db'
import {
  formatLocalDateKey,
  hasDiabetesManagement,
  mmolToMgdl,
  normalizeTimeZone,
  type GlucoseUnit,
} from '@meal-plan/domain'
import { and, asc, eq } from 'drizzle-orm'
import { ApiError, isUuid } from './http'

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
export const TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/

export type HouseholdMemberRow = typeof householdMembers.$inferSelect

/**
 * Resolves a household member for diabetes/glucose endpoints while enforcing household isolation.
 * - If `requestedMemberId` is given, verifies it is a valid UUID and belongs to `householdId`.
 * - If omitted and `preferDiabetic` is true, picks the first member with diabetes management enabled,
 *   falling back to the active user's member profile, then the first household member.
 * - If omitted and `preferDiabetic` is false, picks the active user's member profile, then first member.
 */
export async function resolveDiabetesMember(
  db: MealPlanDb,
  householdId: string,
  userId: string,
  requestedMemberId?: string | null,
  opts?: { preferDiabetic?: boolean },
): Promise<HouseholdMemberRow> {
  const members = await db
    .select()
    .from(householdMembers)
    .where(eq(householdMembers.householdId, householdId))
    .orderBy(asc(householdMembers.createdAt))

  if (members.length === 0) {
    throw new ApiError(400, 'No family members exist in this household yet')
  }

  if (requestedMemberId) {
    const trimmed = requestedMemberId.trim()
    if (!isUuid(trimmed)) {
      throw new ApiError(400, 'Invalid memberId')
    }
    const found = members.find((m) => m.id === trimmed)
    if (!found) {
      throw new ApiError(404, 'Household member not found')
    }
    return found
  }

  if (opts?.preferDiabetic) {
    const diabetic = members.find((m) => hasDiabetesManagement(m))
    if (diabetic) return diabetic
  }

  return members.find((m) => m.userId === userId) ?? members[0]!
}

/**
 * Formats an instant as 24-hour `HH:MM` in the given IANA timezone.
 */
export function formatLocalTimeHHMM(
  date: Date = new Date(),
  timeZone?: string | null,
): string {
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date
  const tz = normalizeTimeZone(timeZone)
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(safeDate)

  let hour = parts.find((p) => p.type === 'hour')?.value ?? '00'
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00'
  if (hour === '24') hour = '00'
  return `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
}

export function deriveDateAndTime(
  instant: Date,
  timeZone: string | null | undefined,
  explicitDate?: string,
  explicitTime?: string,
): { date: string; time: string } {
  return {
    date: explicitDate ?? formatLocalDateKey(instant, timeZone),
    time: explicitTime ?? formatLocalTimeHHMM(instant, timeZone),
  }
}

export function parseIsoTimestampOrNow(raw?: string | null): Date {
  if (!raw) return new Date()
  const dt = new Date(raw)
  if (Number.isNaN(dt.getTime())) {
    throw new ApiError(400, 'Invalid ISO timestamp')
  }
  return dt
}

export function clampDays(raw: string | null | undefined, defaultDays = 14): number {
  if (!raw) return defaultDays
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return defaultDays
  return Math.max(1, Math.min(365, parsed))
}

export function addDaysToIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10)
}

export function resolveDateWindow(params: {
  days: number
  fromParam?: string | null
  toParam?: string | null
  timeZone?: string | null
}): { fromDate: string; toDate: string | null } {
  const fromParam = params.fromParam?.trim() || null
  const toParam = params.toParam?.trim() || null

  if (fromParam && !ISO_DATE_RE.test(fromParam)) {
    throw new ApiError(400, 'from must be formatted as YYYY-MM-DD')
  }
  if (toParam && !ISO_DATE_RE.test(toParam)) {
    throw new ApiError(400, 'to must be formatted as YYYY-MM-DD')
  }
  if (fromParam && toParam && fromParam > toParam) {
    throw new ApiError(400, 'from date cannot be after to date')
  }

  const today = formatLocalDateKey(new Date(), params.timeZone)
  const anchorEnd = toParam ?? today
  const fromDate = fromParam ?? addDaysToIsoDate(anchorEnd, -(params.days - 1))
  return { fromDate, toDate: toParam }
}

/**
 * Converts a user-supplied glucose reading (`value` + `unit`) into canonical integer mg/dL
 * and enforces the physiological storage bounds (20..600 mg/dL).
 */
export function toValidatedMgDl(value: number, unit: GlucoseUnit = 'mg/dL'): number {
  const mgdl = unit === 'mmol/L' ? mmolToMgdl(value) : Math.round(value)
  if (!Number.isFinite(mgdl) || mgdl < 20 || mgdl > 600) {
    throw new ApiError(
      400,
      'Blood glucose value must be between 20 and 600 mg/dL (1.1–33.3 mmol/L)',
    )
  }
  return mgdl
}

export async function assertFoodLogInHousehold(
  db: MealPlanDb,
  householdId: string,
  foodLogId: string,
): Promise<void> {
  const [row] = await db
    .select({ id: foodLogs.id })
    .from(foodLogs)
    .where(and(eq(foodLogs.id, foodLogId), eq(foodLogs.householdId, householdId)))
    .limit(1)
  if (!row) {
    throw new ApiError(404, 'Linked food log not found in this household')
  }
}

export async function assertMealPlanEntryInHousehold(
  db: MealPlanDb,
  householdId: string,
  mealPlanEntryId: string,
): Promise<void> {
  const [row] = await db
    .select({ id: mealPlanEntries.id })
    .from(mealPlanEntries)
    .where(
      and(eq(mealPlanEntries.id, mealPlanEntryId), eq(mealPlanEntries.householdId, householdId)),
    )
    .limit(1)
  if (!row) {
    throw new ApiError(404, 'Linked meal plan entry not found in this household')
  }
}

export async function assertGlucoseReadingInHousehold(
  db: MealPlanDb,
  householdId: string,
  glucoseReadingId: string,
): Promise<void> {
  const [row] = await db
    .select({ id: glucoseReadings.id })
    .from(glucoseReadings)
    .where(
      and(eq(glucoseReadings.id, glucoseReadingId), eq(glucoseReadings.householdId, householdId)),
    )
    .limit(1)
  if (!row) {
    throw new ApiError(404, 'Linked glucose reading not found in this household')
  }
}
