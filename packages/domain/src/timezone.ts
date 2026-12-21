/**
 * Shared IANA timezone date-formatting utilities (YYYY-MM-DD local date keys).
 */

export const DEFAULT_TIMEZONE = 'America/New_York'

export interface TimeZoneOption {
  value: string
  label: string
}

export const CURATED_TIMEZONE_OPTIONS: readonly TimeZoneOption[] = [
  // Mexico & Central America
  { value: 'America/Mexico_City', label: 'Mexico City / Guadalajara (America/Mexico_City)' },
  { value: 'America/Monterrey', label: 'Monterrey (America/Monterrey)' },
  { value: 'America/Cancun', label: 'Cancún / Quintana Roo (America/Cancun)' },
  { value: 'America/Mazatlan', label: 'Mazatlán / Pacific MX (America/Mazatlan)' },
  { value: 'America/Hermosillo', label: 'Hermosillo / Sonora (America/Hermosillo)' },
  { value: 'America/Chihuahua', label: 'Chihuahua (America/Chihuahua)' },
  { value: 'America/Tijuana', label: 'Tijuana / Baja California (America/Tijuana)' },
  { value: 'America/Bahia_Banderas', label: 'Bahía de Banderas / Puerto Vallarta (America/Bahia_Banderas)' },
  { value: 'America/Costa_Rica', label: 'Costa Rica (America/Costa_Rica)' },
  { value: 'America/Panama', label: 'Panama (America/Panama)' },
  // United States & Canada
  { value: 'America/New_York', label: 'Eastern — US (America/New_York)' },
  { value: 'America/Chicago', label: 'Central — US (America/Chicago)' },
  { value: 'America/Denver', label: 'Mountain — US (America/Denver)' },
  { value: 'America/Phoenix', label: 'Arizona — US (America/Phoenix)' },
  { value: 'America/Los_Angeles', label: 'Pacific — US (America/Los_Angeles)' },
  { value: 'America/Anchorage', label: 'Alaska — US (America/Anchorage)' },
  { value: 'Pacific/Honolulu', label: 'Hawaii — US (Pacific/Honolulu)' },
  { value: 'America/Toronto', label: 'Toronto (America/Toronto)' },
  { value: 'America/Vancouver', label: 'Vancouver (America/Vancouver)' },
  { value: 'America/Edmonton', label: 'Edmonton (America/Edmonton)' },
  { value: 'America/Winnipeg', label: 'Winnipeg (America/Winnipeg)' },
  { value: 'America/Halifax', label: 'Halifax (America/Halifax)' },
  // South America
  { value: 'America/Bogota', label: 'Bogotá (America/Bogota)' },
  { value: 'America/Lima', label: 'Lima (America/Lima)' },
  { value: 'America/Santiago', label: 'Santiago (America/Santiago)' },
  { value: 'America/Sao_Paulo', label: 'São Paulo (America/Sao_Paulo)' },
  { value: 'America/Argentina/Buenos_Aires', label: 'Buenos Aires (America/Argentina/Buenos_Aires)' },
  // Europe
  { value: 'Europe/London', label: 'London (Europe/London)' },
  { value: 'Europe/Madrid', label: 'Madrid (Europe/Madrid)' },
  { value: 'Europe/Paris', label: 'Paris (Europe/Paris)' },
  { value: 'Europe/Berlin', label: 'Berlin (Europe/Berlin)' },
  { value: 'Europe/Rome', label: 'Rome (Europe/Rome)' },
  { value: 'Europe/Amsterdam', label: 'Amsterdam (Europe/Amsterdam)' },
  { value: 'Europe/Lisbon', label: 'Lisbon (Europe/Lisbon)' },
  // Asia & Oceania
  { value: 'Asia/Dubai', label: 'Dubai (Asia/Dubai)' },
  { value: 'Asia/Kolkata', label: 'India (Asia/Kolkata)' },
  { value: 'Asia/Singapore', label: 'Singapore (Asia/Singapore)' },
  { value: 'Asia/Tokyo', label: 'Tokyo (Asia/Tokyo)' },
  { value: 'Asia/Seoul', label: 'Seoul (Asia/Seoul)' },
  { value: 'Australia/Sydney', label: 'Sydney (Australia/Sydney)' },
  { value: 'Pacific/Auckland', label: 'Auckland (Pacific/Auckland)' },
  { value: 'UTC', label: 'UTC' },
]

function formatIanaTimeZoneLabel(tz: string): string {
  const parts = tz.split('/')
  if (parts.length <= 1) return tz
  const city = parts[parts.length - 1]!.replace(/_/g, ' ')
  return `${city} (${tz})`
}

/**
 * Returns selectable IANA timezone options: curated regional zones (including Mexico/Guadalajara)
 * first, plus any extra/browser timezones and all runtime-supported `Intl.supportedValuesOf('timeZone')`
 * zones so every valid IANA timezone in the world can be chosen.
 */
export function listTimeZoneOptions(
  extraTimeZones: ReadonlyArray<string | null | undefined> = [],
): TimeZoneOption[] {
  const seen = new Set<string>()
  const out: TimeZoneOption[] = []

  const curatedByValue = new Map<string, TimeZoneOption>(
    CURATED_TIMEZONE_OPTIONS.map((o) => [o.value, o]),
  )

  for (const raw of extraTimeZones) {
    if (!isValidIanaTimeZone(raw)) continue
    const tz = raw.trim()
    if (seen.has(tz)) continue
    seen.add(tz)
    out.push(curatedByValue.get(tz) ?? { value: tz, label: formatIanaTimeZoneLabel(tz) })
  }

  for (const opt of CURATED_TIMEZONE_OPTIONS) {
    if (seen.has(opt.value)) continue
    seen.add(opt.value)
    out.push(opt)
  }

  const supportedValuesOf = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] })
    .supportedValuesOf
  if (typeof supportedValuesOf === 'function') {
    try {
      for (const tz of supportedValuesOf('timeZone')) {
        if (seen.has(tz)) continue
        seen.add(tz)
        out.push({ value: tz, label: formatIanaTimeZoneLabel(tz) })
      }
    } catch {
      // Ignore environments without supportedValuesOf('timeZone')
    }
  }

  return out
}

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
