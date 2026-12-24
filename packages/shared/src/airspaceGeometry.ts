/**
 * Airspace geometry helpers — point-in-polygon (ray casting) for GeoJSON.
 *
 * Used by useAirspaceWarnings on both web and native.
 * No dependencies — pure math.
 */

/** Ray-casting point-in-polygon for a single GeoJSON ring. */
export function pointInRing(lat: number, lng: number, ring: number[][]): boolean {
  let inside = false
  const n = ring.length
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i]![0]!, yi = ring[i]![1]!
    const xj = ring[j]![0]!, yj = ring[j]![1]!
    const intersect =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/** Point-in-polygon for GeoJSON Polygon (outer ring + holes) or MultiPolygon. */
export function pointInPolygon(
  lat: number,
  lng: number,
  geometry: { type: 'Polygon'; coordinates: number[][][] }
           | { type: 'MultiPolygon'; coordinates: number[][][][] },
): boolean {
  if (geometry.type === 'Polygon') {
    const [outer, ...holes] = geometry.coordinates
    if (!pointInRing(lat, lng, outer!)) return false
    for (const hole of holes) {
      if (pointInRing(lat, lng, hole)) return false
    }
    return true
  }
  for (const poly of geometry.coordinates) {
    const [outer, ...holes] = poly
    if (!pointInRing(lat, lng, outer!)) continue
    let inHole = false
    for (const hole of holes) {
      if (pointInRing(lat, lng, hole)) { inHole = true; break }
    }
    if (!inHole) return true
  }
  return false
}

type AreaGeometry = Parameters<typeof pointInPolygon>[2]
/** [west, south, east, north] */
export type LngLatBox = [number, number, number, number]

const _boxes = new WeakMap<object, LngLatBox>()

/** Bounding box of an area, computed once per geometry object. */
export function areaBox(geometry: AreaGeometry): LngLatBox {
  let b = _boxes.get(geometry)
  if (!b) {
    b = [Infinity, Infinity, -Infinity, -Infinity]
    const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
    for (const poly of polys) for (const pt of poly[0] ?? []) {
      const x = pt[0]!, y = pt[1]!
      if (x < b[0]) b[0] = x
      if (y < b[1]) b[1] = y
      if (x > b[2]) b[2] = x
      if (y > b[3]) b[3] = y
    }
    _boxes.set(geometry, b)
  }
  return b
}

/** Bounding box of some points. */
export function pointsBox(points: readonly { lat: number; lng: number }[]): LngLatBox {
  const b: LngLatBox = [Infinity, Infinity, -Infinity, -Infinity]
  for (const p of points) {
    if (p.lng < b[0]) b[0] = p.lng
    if (p.lat < b[1]) b[1] = p.lat
    if (p.lng > b[2]) b[2] = p.lng
    if (p.lat > b[3]) b[3] = p.lat
  }
  return b
}

/** pointInPolygon behind a bounding-box test: most areas are nowhere near the aircraft. */
export function pointInArea(lat: number, lng: number, geometry: AreaGeometry): boolean {
  const b = areaBox(geometry)
  return lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3] && pointInPolygon(lat, lng, geometry)
}

/** Whether any of the points lies in the area; `box` is pointsBox(points), computed once per position. */
export function anyPointInArea(points: readonly { lat: number; lng: number }[], box: LngLatBox, geometry: AreaGeometry): boolean {
  const b = areaBox(geometry)
  if (box[0] > b[2] || box[2] < b[0] || box[1] > b[3] || box[3] < b[1]) return false
  return points.some((p) => pointInArea(p.lat, p.lng, geometry))
}
