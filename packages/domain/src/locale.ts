/**
 * International country / region helpers (ISO-3166-1 alpha-2 <-> alpha-3, postal examples,
 * and timezone-to-country inference for disambiguating overlapping postal codes such as 5-digit MX vs US).
 */

export interface CountryOption {
  code: string
  iso3: string
  label: string
  postalExample: string
}

export const COUNTRY_OPTIONS: readonly CountryOption[] = [
  { code: 'MX', iso3: 'MEX', label: 'Mexico (MX)', postalExample: '44100' },
  { code: 'US', iso3: 'USA', label: 'United States (US)', postalExample: '78701' },
  { code: 'CA', iso3: 'CAN', label: 'Canada (CA)', postalExample: 'M5V 2T6' },
  { code: 'GB', iso3: 'GBR', label: 'United Kingdom (GB)', postalExample: 'SW1A 1AA' },
  { code: 'ES', iso3: 'ESP', label: 'Spain (ES)', postalExample: '28001' },
  { code: 'CO', iso3: 'COL', label: 'Colombia (CO)', postalExample: '110111' },
  { code: 'AR', iso3: 'ARG', label: 'Argentina (AR)', postalExample: 'C1002' },
  { code: 'CL', iso3: 'CHL', label: 'Chile (CL)', postalExample: '7500000' },
  { code: 'PE', iso3: 'PER', label: 'Peru (PE)', postalExample: '15001' },
  { code: 'BR', iso3: 'BRA', label: 'Brazil (BR)', postalExample: '01310-100' },
  { code: 'CR', iso3: 'CRI', label: 'Costa Rica (CR)', postalExample: '10101' },
  { code: 'PA', iso3: 'PAN', label: 'Panama (PA)', postalExample: '0801' },
  { code: 'DE', iso3: 'DEU', label: 'Germany (DE)', postalExample: '10115' },
  { code: 'FR', iso3: 'FRA', label: 'France (FR)', postalExample: '75001' },
  { code: 'IT', iso3: 'ITA', label: 'Italy (IT)', postalExample: '00184' },
  { code: 'NL', iso3: 'NLD', label: 'Netherlands (NL)', postalExample: '1012' },
  { code: 'PT', iso3: 'PRT', label: 'Portugal (PT)', postalExample: '1100-148' },
  { code: 'AU', iso3: 'AUS', label: 'Australia (AU)', postalExample: '2000' },
  { code: 'NZ', iso3: 'NZL', label: 'New Zealand (NZ)', postalExample: '1010' },
  { code: 'JP', iso3: 'JPN', label: 'Japan (JP)', postalExample: '100-0001' },
  { code: 'KR', iso3: 'KOR', label: 'South Korea (KR)', postalExample: '04524' },
  { code: 'SG', iso3: 'SGP', label: 'Singapore (SG)', postalExample: '018956' },
  { code: 'IN', iso3: 'IND', label: 'India (IN)', postalExample: '110001' },
]

const ISO2_TO_COUNTRY = new Map<string, CountryOption>(COUNTRY_OPTIONS.map((c) => [c.code, c]))
const ISO3_TO_ISO2 = new Map<string, string>(COUNTRY_OPTIONS.map((c) => [c.iso3, c.code]))

const TIMEZONE_TO_COUNTRY: Record<string, string> = {
  // Mexico
  'America/Mexico_City': 'MX',
  'America/Monterrey': 'MX',
  'America/Cancun': 'MX',
  'America/Mazatlan': 'MX',
  'America/Hermosillo': 'MX',
  'America/Chihuahua': 'MX',
  'America/Ciudad_Juarez': 'MX',
  'America/Tijuana': 'MX',
  'America/Merida': 'MX',
  'America/Matamoros': 'MX',
  'America/Ojinaga': 'MX',
  'America/Bahia_Banderas': 'MX',
  // United States
  'America/New_York': 'US',
  'America/Chicago': 'US',
  'America/Denver': 'US',
  'America/Phoenix': 'US',
  'America/Los_Angeles': 'US',
  'America/Anchorage': 'US',
  'Pacific/Honolulu': 'US',
  'America/Detroit': 'US',
  'America/Indiana/Indianapolis': 'US',
  // Canada
  'America/Toronto': 'CA',
  'America/Vancouver': 'CA',
  'America/Edmonton': 'CA',
  'America/Winnipeg': 'CA',
  'America/Halifax': 'CA',
  'America/St_Johns': 'CA',
  // Latin America
  'America/Bogota': 'CO',
  'America/Lima': 'PE',
  'America/Santiago': 'CL',
  'America/Sao_Paulo': 'BR',
  'America/Argentina/Buenos_Aires': 'AR',
  'America/Costa_Rica': 'CR',
  'America/Panama': 'PA',
  // Europe
  'Europe/London': 'GB',
  'Europe/Madrid': 'ES',
  'Europe/Paris': 'FR',
  'Europe/Berlin': 'DE',
  'Europe/Rome': 'IT',
  'Europe/Amsterdam': 'NL',
  'Europe/Lisbon': 'PT',
  // Asia-Pacific
  'Australia/Sydney': 'AU',
  'Australia/Melbourne': 'AU',
  'Pacific/Auckland': 'NZ',
  'Asia/Tokyo': 'JP',
  'Asia/Seoul': 'KR',
  'Asia/Singapore': 'SG',
  'Asia/Kolkata': 'IN',
}

/**
 * Returns any two-letter input in uppercase, or the alpha-2 code of an alpha-3 code in `COUNTRY_OPTIONS`.
 * Returns `null` for any other input.
 */
export function normalizeCountryCode(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const upper = raw.trim().toUpperCase()
  if (!upper) return null
  if (/^[A-Z]{2}$/.test(upper)) return upper
  return ISO3_TO_ISO2.get(upper) ?? null
}

/** Converts an ISO-3166-1 alpha-2 code to alpha-3 for geocoders like ArcGIS (`"MX"` -> `"MEX"`). */
export function iso2ToIso3CountryCode(iso2: string | null | undefined): string | null {
  const norm = normalizeCountryCode(iso2)
  if (!norm) return null
  return ISO2_TO_COUNTRY.get(norm)?.iso3 ?? null
}

export function getCountryOption(iso2: string | null | undefined): CountryOption | null {
  const norm = normalizeCountryCode(iso2)
  if (!norm) return null
  return ISO2_TO_COUNTRY.get(norm) ?? null
}

export function inferCountryFromTimeZone(tz: string | null | undefined): string | null {
  if (typeof tz !== 'string' || !tz.trim()) return null
  return TIMEZONE_TO_COUNTRY[tz.trim()] ?? null
}
