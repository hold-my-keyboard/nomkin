/**
 * Shared IANA timezone date-formatting utilities (YYYY-MM-DD local date keys).
 */

export const DEFAULT_TIMEZONE = 'America/New_York'

export function isValidIanaTimeZone(tz: string | null | undefined): tz is string {
  if (typeof tz !== 'string' || !tz.trim()) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }).format(new Date(0))
    return true
  } catch {
    return false
  }
}

export function normalizeTimeZone(tz: string | null | undefined, fallback = DEFAULT_TIMEZONE): string {
  if (isValidIanaTimeZone(tz)) return tz.trim()
  return isValidIanaTimeZone(fallback) ? fallback : 'UTC'
}

/**
 * Formats an instant as a `YYYY-MM-DD` calendar date string in the requested IANA timezone.
 */
export function formatLocalDateKey(
  date: Date = new Date(),
  timeZone: string | null | undefined = DEFAULT_TIMEZONE,
): string {
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date
  const tz = normalizeTimeZone(timeZone)
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(safeDate)

  const year = parts.find((p) => p.type === 'year')?.value ?? '1970'
  const month = parts.find((p) => p.type === 'month')?.value ?? '01'
  const day = parts.find((p) => p.type === 'day')?.value ?? '01'
  return `${year}-${month}-${day}`
}

/**
 * Computes the Monday `YYYY-MM-DD` key of the week containing `date` in `timeZone`.
 */
export function getLocalMondayDateKey(
  date: Date = new Date(),
  timeZone: string | null | undefined = DEFAULT_TIMEZONE,
): string {
  const todayKey = formatLocalDateKey(date, timeZone)
  const [y, m, d] = todayKey.split('-').map(Number) as [number, number, number]
  const utcMid = new Date(Date.UTC(y, m - 1, d))
  const day = utcMid.getUTCDay()
  const diff = day === 0 ? -6 : 1 - day
  utcMid.setUTCDate(utcMid.getUTCDate() + diff)
  return utcMid.toISOString().slice(0, 10)
}
