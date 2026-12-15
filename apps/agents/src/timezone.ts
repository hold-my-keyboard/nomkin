/**
 * DST-safe IANA timezone utilities using standard built-in `Intl.DateTimeFormat`.
 *
 * Ensures Crew agents (Pip, Miso, Dash, Voice) format meal times, parse spoken
 * local times ("10:00 AM", "12:15 PM"), compute "today" (`YYYY-MM-DD`), and
 * read family message timestamps in the user's actual local timezone even when
 * the server container runs in UTC.
 */

const pad2 = (n: number): string => String(Math.max(0, Math.floor(n))).padStart(2, '0')

export interface ZonedDateParts {
  year: number
  month: number // 1..12
  day: number // 1..31
  hour: number // 0..23
  minute: number // 0..59
  second: number // 0..59
}

/**
 * Validates and normalizes an IANA timezone string (e.g. `"America/New_York"`).
 * Returns `undefined` for empty or invalid values.
 */
export function normalizeTimeZone(tz?: string | null): string | undefined {
  if (typeof tz !== 'string') return undefined
  const trimmed = tz.trim()
  if (!trimmed || trimmed.length > 100) return undefined
  try {
    // Reject unknown/invalid IANA zone names deterministically
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
    return trimmed
  } catch {
    return undefined
  }
}

/**
 * Resolves the effective IANA timezone for an agent turn or tool call:
 * 1. Explicit per-request browser/client timezone (`explicitTz`)
 * 2. Container `process.env.TZ` (if valid)
 * 3. `undefined` (falls back to runtime local timezone)
 */
export function resolveEffectiveTimeZone(explicitTz?: string | null): string | undefined {
  return normalizeTimeZone(explicitTz) ?? normalizeTimeZone(process.env.TZ)
}

export function getZonedParts(dt: Date, timeZone?: string): ZonedDateParts {
  const tz = normalizeTimeZone(timeZone)
  if (!tz) {
    return {
      year: dt.getFullYear(),
      month: dt.getMonth() + 1,
      day: dt.getDate(),
      hour: dt.getHours(),
      minute: dt.getMinutes(),
      second: dt.getSeconds(),
    }
  }

  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })

  const parts = fmt.formatToParts(dt)
  let year = dt.getUTCFullYear()
  let month = dt.getUTCMonth() + 1
  let day = dt.getUTCDate()
  let hour = 0
  let minute = 0
  let second = 0

  for (const part of parts) {
    const val = Number(part.value)
    if (!Number.isFinite(val)) continue
    if (part.type === 'year') year = val
    else if (part.type === 'month') month = val
    else if (part.type === 'day') day = val
    else if (part.type === 'hour') hour = val === 24 ? 0 : val
    else if (part.type === 'minute') minute = val
    else if (part.type === 'second') second = val
  }

  return { year, month, day, hour, minute, second }
}

/** Formats a Date as `YYYY-MM-DD` in the given IANA timezone (or local runtime timezone). */
export function formatDateInTimeZone(dt: Date = new Date(), timeZone?: string): string {
  const p = getZonedParts(dt, timeZone)
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`
}

/** Returns the 0..23 clock hour in the given IANA timezone (or local runtime timezone). */
export function getHourInTimeZone(dt: Date, timeZone?: string): number {
  return getZonedParts(dt, timeZone).hour
}

/** Formats a Date/ISO timestamp as `"12:15 PM"` in the given IANA timezone. */
export function formatClock12hInTimeZone(
  dt: Date | string | null | undefined,
  timeZone?: string,
): string {
  if (!dt) return ''
  const d = dt instanceof Date ? dt : new Date(dt)
  if (Number.isNaN(d.getTime())) return ''
  const p = getZonedParts(d, timeZone)
  const suffix = p.hour >= 12 ? 'PM' : 'AM'
  const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12
  return `${h12}:${pad2(p.minute)} ${suffix}`
}

/**
 * Formats a Date/ISO timestamp as valid ISO-8601 in the user's timezone offset
 * (e.g. `"2026-12-15T12:15:00-05:00"`), so both machines and LLMs read the exact
 * local wall clock without UTC confusion.
 */
export function formatIsoInTimeZone(
  dt: Date | string | null | undefined,
  timeZone?: string,
): string {
  if (!dt) return ''
  const d = dt instanceof Date ? dt : new Date(dt)
  if (Number.isNaN(d.getTime())) return ''
  const tz = normalizeTimeZone(timeZone)
  if (!tz) return d.toISOString()

  const p = getZonedParts(d, tz)
  const zonedAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  const utcFloorSecMs = Math.floor(d.getTime() / 1000) * 1000
  const offsetMin = Math.round((zonedAsUtcMs - utcFloorSecMs) / 60_000)
  const sign = offsetMin >= 0 ? '+' : '-'
  const absMin = Math.abs(offsetMin)
  const offH = pad2(Math.floor(absMin / 60))
  const offM = pad2(absMin % 60)
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}${sign}${offH}:${offM}`
}

/** Formats a Date/ISO timestamp as friendly local date + 12h clock (e.g. `"Dec 15, 2:27 PM"`). */
export function formatLocalDateTimeInTimeZone(
  dt: Date | string | null | undefined,
  timeZone?: string,
): string {
  if (!dt) return ''
  const d = dt instanceof Date ? dt : new Date(dt)
  if (Number.isNaN(d.getTime())) return ''
  const tz = normalizeTimeZone(timeZone)
  try {
    return new Intl.DateTimeFormat('en-US', {
      ...(tz ? { timeZone: tz } : {}),
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(d)
  } catch {
    return formatClock12hInTimeZone(d, tz)
  }
}

/**
 * Converts a local wall-clock timestamp `(year, month1Based, day, hour, minute)` in
 * an IANA timezone into its exact UTC `Date` instant (DST-safe via 2-pass convergence).
 */
export function zonedWallTimeToUtcDate(
  year: number,
  month1Based: number,
  day: number,
  hour: number,
  minute: number,
  timeZone?: string,
): Date {
  const tz = normalizeTimeZone(timeZone)
  if (!tz) {
    return new Date(year, month1Based - 1, day, hour, minute, 0, 0)
  }

  const desiredAsUtcMs = Date.UTC(year, month1Based - 1, day, hour, minute, 0, 0)

  const guess1 = new Date(desiredAsUtcMs)
  const p1 = getZonedParts(guess1, tz)
  const actual1 = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, p1.second)
  const offset1 = actual1 - guess1.getTime()

  const guess2 = new Date(desiredAsUtcMs - offset1)
  const p2 = getZonedParts(guess2, tz)
  const actual2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second)
  const offset2 = actual2 - guess2.getTime()

  return new Date(desiredAsUtcMs - offset2)
}

/** Returns Monday (`YYYY-MM-DD`) of the week containing `now` in the user's timezone. */
export function getCurrentMondayIsoDateInTimeZone(now: Date = new Date(), timeZone?: string): string {
  const p = getZonedParts(now, timeZone)
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day))
  const day = d.getUTCDay()
  const diff = day === 0 ? -6 : 1 - day
  d.setUTCDate(d.getUTCDate() + diff)
  return d.toISOString().slice(0, 10)
}
