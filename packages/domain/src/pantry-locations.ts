export type PantryLocationKind = 'fridge' | 'freezer' | 'pantry' | 'counter' | 'other'

export interface PantryLocationConfig {
  id: string
  label: string
  kind?: PantryLocationKind
}

export const DEFAULT_PANTRY_LOCATIONS: readonly PantryLocationConfig[] = [
  { id: 'fridge', label: 'Fridge', kind: 'fridge' },
  { id: 'freezer', label: 'Freezer', kind: 'freezer' },
  { id: 'pantry', label: 'Pantry', kind: 'pantry' },
  { id: 'counter', label: 'Counter', kind: 'counter' },
]

export function cloneDefaultPantryLocations(): PantryLocationConfig[] {
  return DEFAULT_PANTRY_LOCATIONS.map((loc) => ({ ...loc }))
}

/**
 * Turns a human-readable storage location label (e.g. "Outdoor Fridge")
 * into a stable slug ID (e.g. "outdoor_fridge"), avoiding collisions with existing IDs.
 */
export function slugifyPantryLocationId(label: string, existingIds: Iterable<string> = []): string {
  const used = new Set(Array.from(existingIds, (id) => id.toLowerCase()))
  used.add('all')
  const base =
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'location'

  if (!used.has(base)) return base
  let suffix = 2
  while (used.has(`${base}_${suffix}`)) {
    suffix++
  }
  return `${base}_${suffix}`.slice(0, 48)
}

/**
 * Normalizes a household's configured pantry locations, falling back to
 * the 4 built-in defaults if null/empty.
 */
export function resolveHouseholdPantryLocations(
  raw?: readonly PantryLocationConfig[] | null,
): PantryLocationConfig[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return cloneDefaultPantryLocations()
  }
  const seen = new Set<string>()
  const out: PantryLocationConfig[] = []
  for (const loc of raw) {
    const id = typeof loc?.id === 'string' ? loc.id.trim().toLowerCase() : ''
    const label = typeof loc?.label === 'string' ? loc.label.trim() : ''
    if (!id || !label || seen.has(id)) continue
    seen.add(id)
    const kind: PantryLocationKind =
      loc.kind === 'fridge' ||
      loc.kind === 'freezer' ||
      loc.kind === 'pantry' ||
      loc.kind === 'counter' ||
      loc.kind === 'other'
        ? loc.kind
        : id === 'fridge' || id === 'freezer' || id === 'pantry' || id === 'counter'
          ? id
          : 'other'
    out.push({ id, label, kind })
  }
  return out.length > 0 ? out : cloneDefaultPantryLocations()
}

/**
 * Returns the display label for a stored pantry item location ID, prettifying
 * unknown/removed IDs so historical items remain readable.
 */
export function getPantryLocationLabel(
  locationId: string,
  locations: readonly PantryLocationConfig[],
): string {
  const match = locations.find((l) => l.id === locationId)
  if (match) return match.label
  return locationId
    .split(/[_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ') || locationId
}

/**
 * Returns true if the location represents a freezer (shows the Frozen badge).
 */
export function isFrozenPantryLocation(
  locationId: string,
  locations: readonly PantryLocationConfig[],
): boolean {
  const match = locations.find((l) => l.id === locationId)
  if (match?.kind) return match.kind === 'freezer'
  return locationId === 'freezer' || locationId.includes('freezer')
}

/**
 * Maps an inferred default storage kind ('fridge' | 'freezer' | 'pantry' | 'counter')
 * to the best matching location ID configured for the household.
 */
export function resolveInferredPantryLocation(
  inferred: 'fridge' | 'freezer' | 'pantry' | 'counter',
  locations: readonly PantryLocationConfig[],
): string {
  const resolved = resolveHouseholdPantryLocations(locations)
  const exact = resolved.find((l) => l.id === inferred)
  if (exact) return exact.id
  const byKind = resolved.find((l) => l.kind === inferred)
  if (byKind) return byKind.id
  return resolved[0]?.id ?? 'pantry'
}
