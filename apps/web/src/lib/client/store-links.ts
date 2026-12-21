/**
 * Safe external link builders for discovered and saved store locations
 * (Google Maps place lookup + validated http/https website URLs).
 */

export interface StoreLinkTarget {
  name?: string | null
  address?: string | null
  latitude?: number | null
  longitude?: number | null
  websiteUrl?: string | null
}

/**
 * Validates and normalizes a store website URL, strictly allowing only http(s) links.
 * Returns `null` for empty, malformed, or non-HTTP(S) schemes (e.g. `javascript:`).
 */
export function normalizeSafeHttpUrl(rawUrl: string | null | undefined): string | null {
  const trimmed = rawUrl?.trim()
  if (!trimmed) return null
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^[a-z0-9.-]+\.[a-z]{2,}(?:\/|$)/i.test(trimmed)
      ? `https://${trimmed}`
      : trimmed
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname) return null
    return parsed.toString()
  } catch {
    return null
  }
}

/**
 * Builds a Google Maps search URL for a store so users can inspect Street View,
 * photos, hours, and reviews in a new tab.
 *
 * Uses `name + address` when an address is present (best match for Google Maps business cards),
 * otherwise combines `name` with `lat,lng`, or falls back to coordinates/name alone.
 */
export function buildGoogleMapsUrl(target: StoreLinkTarget): string | null {
  const name = target.name?.trim() || ''
  const address = target.address?.trim() || ''
  const hasCoords =
    typeof target.latitude === 'number' &&
    Number.isFinite(target.latitude) &&
    typeof target.longitude === 'number' &&
    Number.isFinite(target.longitude)

  let query = ''
  if (name && address) {
    query = `${name}, ${address}`
  } else if (name && hasCoords) {
    query = `${name} ${target.latitude!.toFixed(6)},${target.longitude!.toFixed(6)}`
  } else if (hasCoords) {
    query = `${target.latitude!.toFixed(6)},${target.longitude!.toFixed(6)}`
  } else if (address) {
    query = address
  } else if (name) {
    query = name
  }

  if (!query) return null
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
}
