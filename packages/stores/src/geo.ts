export interface GeoPoint {
  lat: number
  lng: number
}

export interface ShoppingBoundary {
  mode: 'circle' | 'polygon'
  radiusMiles?: number
  polygon?: GeoPoint[]
}

const EARTH_RADIUS_MILES = 3958.7613

export function haversineMiles(a: GeoPoint, b: GeoPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const lat1 = toRad(a.lat)
  const lat2 = toRad(b.lat)
  const rawH = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
  const h = Math.min(1, Math.max(0, Number.isFinite(rawH) ? rawH : 0))
  return Math.round(2 * EARTH_RADIUS_MILES * Math.asin(Math.sqrt(h)) * 100) / 100
}

export function isWithinTravelRadius(home: GeoPoint, candidate: GeoPoint, maxMiles: number): boolean {
  return haversineMiles(home, candidate) <= maxMiles
}

/** Ray-casting point-in-polygon check on lat/lng coordinates. */
export function isPointInPolygon(point: GeoPoint, polygon: readonly GeoPoint[]): boolean {
  if (polygon.length < 3) return false
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i]!.lng
    const yi = polygon[i]!.lat
    const xj = polygon[j]!.lng
    const yj = polygon[j]!.lat

    const intersect =
      yi > point.lat !== yj > point.lat &&
      point.lng < ((xj - xi) * (point.lat - yi)) / (yj - yi || 1e-12) + xi
    if (intersect) inside = !inside
  }
  return inside
}

export function polygonCentroid(polygon: readonly GeoPoint[]): GeoPoint | null {
  if (polygon.length === 0) return null
  let latSum = 0
  let lngSum = 0
  for (const p of polygon) {
    latSum += p.lat
    lngSum += p.lng
  }
  return {
    lat: Math.round((latSum / polygon.length) * 1_000_000) / 1_000_000,
    lng: Math.round((lngSum / polygon.length) * 1_000_000) / 1_000_000,
  }
}

export function polygonBoundingBox(polygon: readonly GeoPoint[]): {
  south: number
  west: number
  north: number
  east: number
} | null {
  if (polygon.length === 0) return null
  let south = Infinity
  let west = Infinity
  let north = -Infinity
  let east = -Infinity
  for (const p of polygon) {
    if (p.lat < south) south = p.lat
    if (p.lat > north) north = p.lat
    if (p.lng < west) west = p.lng
    if (p.lng > east) east = p.lng
  }
  return { south, west, north, east }
}

export function isWithinShoppingBoundary(
  home: GeoPoint,
  candidate: GeoPoint,
  maxMiles: number,
  boundary?: ShoppingBoundary | null,
): boolean {
  if (boundary?.mode === 'polygon' && boundary.polygon && boundary.polygon.length >= 3) {
    return isPointInPolygon(candidate, boundary.polygon)
  }
  const effectiveMiles = boundary?.radiusMiles ?? maxMiles
  return isWithinTravelRadius(home, candidate, effectiveMiles)
}
