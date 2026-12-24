/**
 * notamRouteFilter — proximity filtering for the regional NOTAMs briefing
 * list: NOTAMs within a configurable horizontal buffer of the planned
 * route, 5nm by default. Deliberately does NOT filter the map circle/point
 * layers themselves -- those stay showing everything currently active
 * while panning/exploring the map; only the list/panel view gets narrowed
 * to what's actually relevant to your route.
 *
 * Uses a flat-earth (equirectangular) approximation for point-to-route-
 * segment distance -- adequate for VFR-scale proximity triage ("is this
 * NOTAM near my route", not precision navigation), same accuracy tier as
 * other short-range geometry already in this codebase (e.g. AirspacePopup's
 * polygon-thumbnail projection).
 */

import { distanceNm } from './routeCalc'
import { pointInRing } from './airspaceGeometry'

export interface RoutePoint { lat: number; lng: number }

const NM_PER_DEG_LAT = 60

function toFlatXY(p: RoutePoint, cosLat: number): { x: number; y: number } {
  return { x: p.lng * cosLat * NM_PER_DEG_LAT, y: p.lat * NM_PER_DEG_LAT }
}

/** Perpendicular (lateral) distance in NM from `p` to the line segment
 *  `a`-`b`, plus `t` (0..1, how far along that segment the perpendicular
 *  projection lands) -- `t` is what lets a caller reconstruct "how far
 *  along the WHOLE route" this point projects to, not just "how close". */
function nearestOnSegmentNm(p: RoutePoint, a: RoutePoint, b: RoutePoint): { lateralNm: number; t: number } {
  const cosLat = Math.cos((p.lat * Math.PI) / 180)
  const { dist, t } = nearestFlat(toFlatXY(p, cosLat), toFlatXY(a, cosLat), toFlatXY(b, cosLat))
  return { lateralNm: dist, t }
}

type XY = { x: number; y: number }

/** Distance from P to segment A-B in the flat frame, and how far along the segment (0..1) the nearest point is. */
function nearestFlat(P: XY, A: XY, B: XY): { dist: number; t: number } {
  const abx = B.x - A.x
  const aby = B.y - A.y
  const lenSq = abx * abx + aby * aby
  let t = lenSq > 0 ? ((P.x - A.x) * abx + (P.y - A.y) * aby) / lenSq : 0
  t = Math.max(0, Math.min(1, t))
  const projX = A.x + t * abx
  const projY = A.y + t * aby
  const dx = P.x - projX
  const dy = P.y - projY
  return { dist: Math.sqrt(dx * dx + dy * dy), t }
}

export interface RoutePosition {
  /** Perpendicular (cross-track) distance in NM from the route line --
   *  what `distanceToRouteNm` alone returns. */
  lateralNm: number
  /** Cumulative NM along the route (great-circle leg lengths, same basis
   *  as RoutePlan's/VirtualRadar's own totals) from the first waypoint to
   *  this point's perpendicular projection onto the nearest leg -- i.e.
   *  "how far into the route you'll be when you're abeam this", not just
   *  "how close it sits". Lets a caller order a proximity-filtered list by
   *  flight sequence (departure -> destination) instead of by raw/lateral
   *  distance, which groups by "how near" rather than "when you'll pass
   *  it" -- confusing on anything but a dead-straight route. */
  alongNm: number
}

/** Perpendicular distance + along-route position of `point` relative to
 *  `route` (2+ points) -- see RoutePosition's own field docs. */
export function nearestRoutePoint(point: RoutePoint, route: RoutePoint[]): RoutePosition {
  if (route.length === 0) return { lateralNm: Infinity, alongNm: 0 }
  if (route.length === 1) return { lateralNm: distanceNm(point, route[0]!), alongNm: 0 }
  let best: RoutePosition = { lateralNm: Infinity, alongNm: 0 }
  let cumNm = 0
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i]!, b = route[i + 1]!
    const segNm = distanceNm(a, b)
    const { lateralNm, t } = nearestOnSegmentNm(point, a, b)
    if (lateralNm < best.lateralNm) best = { lateralNm, alongNm: cumNm + t * segNm }
    cumNm += segNm
  }
  return best
}

/** Shortest distance in NM from `point` to any segment of `route` (2+ points). */
export function distanceToRouteNm(point: RoutePoint, route: RoutePoint[]): number {
  return nearestRoutePoint(point, route).lateralNm
}

export const DEFAULT_ROUTE_NOTAM_BUFFER_NM = 5

/** Radius for an aerodrome's "other NOTAMs" when no route is loaded -- the
 *  FIR-wide list otherwise runs to thousands of entries from across Europe.
 *  Used on screen and in the printed briefing alike. */
export const DEFAULT_VICINITY_NOTAM_NM = 25

// Minimal structural shape of NotamItem's `polygon` field (see
// fetchNotam.ts's NotamPolygonGeometry) -- kept local rather than imported
// to avoid a cross-file type dependency for two field names.
interface RingGeometry {
  type: 'Polygon' | 'MultiPolygon'
  coordinates: number[][][] | number[][][][]
}

/** Exterior rings of a Polygon or MultiPolygon (holes ignored: an area the route passes a hole of is still relevant). */
function exteriorRings(geom: RingGeometry): number[][][] {
  const rings = geom.type === 'Polygon'
    ? [geom.coordinates[0] as number[][] | undefined]
    : (geom.coordinates as number[][][][]).map((poly) => poly[0])
  return rings.filter((r): r is number[][] => !!r && r.length > 0)
}

/** Where segments a-b and c-d cross, as the fraction along a-b; null when they do not. */
function crossingT(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number | null {
  const rx = bx - ax, ry = by - ay, sx = dx - cx, sy = dy - cy
  const den = rx * sy - ry * sx
  if (den === 0) return null
  const t = ((cx - ax) * sy - (cy - ay) * sx) / den
  const u = ((cx - ax) * ry - (cy - ay) * rx) / den
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null
}

/**
 * Closest approach of the route to an area: 0 where a route point lies inside it or a leg crosses its edge, else the
 * distance between leg and edge. Measuring to the area's corners only dropped an area the route flew straight through
 * whenever its corners were further away than the buffer. `alongNm` is the first point of the route that close.
 */
function areaRoutePosition(geom: RingGeometry, route: RoutePoint[]): RoutePosition | null {
  const rings = exteriorRings(geom)
  if (rings.length === 0) return null
  if (route.length === 0) return { lateralNm: Infinity, alongNm: 0 }
  const inside = (p: RoutePoint) => rings.some((r) => pointInRing(p.lat, p.lng, r))
  if (inside(route[0]!)) return { lateralNm: 0, alongNm: 0 }
  // A single point (an aerodrome) is a leg of no length.
  const legs = route.length === 1 ? [[route[0]!, route[0]!] as const] : route.slice(1).map((b, i) => [route[i]!, b] as const)
  let best: RoutePosition = { lateralNm: Infinity, alongNm: 0 }
  let cumNm = 0
  for (const [a, b] of legs) {
    const segNm = distanceNm(a, b)
    const cosLat = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180)
    const A = toFlatXY(a, cosLat), B = toFlatXY(b, cosLat)
    const take = (lateralNm: number, t: number) => {
      const alongNm = cumNm + t * segNm
      if (lateralNm < best.lateralNm - 1e-6 || (lateralNm <= best.lateralNm + 1e-6 && alongNm < best.alongNm)) best = { lateralNm, alongNm }
    }
    for (const ring of rings) {
      let prev = toFlatXY({ lat: ring[0]![1]!, lng: ring[0]![0]! }, cosLat)
      const consider = (P: { x: number; y: number }) => { const n = nearestFlat(P, A, B); take(n.dist, n.t) }
      consider(prev)
      for (let i = 1; i < ring.length; i++) {
        const cur = toFlatXY({ lat: ring[i]![1]!, lng: ring[i]![0]! }, cosLat)
        const t = crossingT(A.x, A.y, B.x, B.y, prev.x, prev.y, cur.x, cur.y)
        if (t !== null) take(0, t)
        else { consider(cur); take(nearestFlat(A, prev, cur).dist, 0); take(nearestFlat(B, prev, cur).dist, 1) }
        prev = cur
      }
    }
    cumNm += segNm
  }
  return best
}

/**
 * Filters a list of NotamItem-shaped geo entries down to ones within
 * `bufferNm` of `route` -- accounting for the NOTAM's own radius (a large
 * circular area only needs its EDGE within the buffer, not its centre), or
 * for a real polygon (`polygon`), the closest approach to its outline, 0
 * when the route enters it (areaRoutePosition). Only entries with
 * NEITHER lat/lon NOR polygon geometry (text-only administrative NOTAMs --
 * AIRAC amendments, NOTAM checklists, etc.) are always kept: there's no
 * geometry to judge relevance by there, so err on inclusion rather than
 * silently hiding something that could matter.
 *
 * Previously this only ever looked at lat/lon/radiusNm, silently treating
 * every polygon-geometry NOTAM (cross-border military exercise areas, low-
 * level corridor notices -- routinely the bulk of a live regional feed,
 * confirmed live) as "no geometry, always keep", since `polygon` NOTAMs
 * carry lat=lon=radiusNm=null by design (see NotamItem's own doc comment).
 * That silently disabled the route filter for exactly the NOTAM shape it
 * most needed to filter, letting NOTAMs from anywhere in Europe leak into
 * a list labelled "filtered to within Nnm of planned route".
 */
export function filterNotamsNearRoute<T extends {
  lat: number | null
  lon: number | null
  radiusNm: number | null
  polygon?: RingGeometry | null
}>(
  notams: T[],
  route: RoutePoint[],
  bufferNm: number = DEFAULT_ROUTE_NOTAM_BUFFER_NM,
): T[] {
  if (route.length === 0) return notams
  return notams.filter((n) => {
    if (n.polygon) {
      const pos = areaRoutePosition(n.polygon, route)
      return pos === null || pos.lateralNm <= bufferNm // malformed geometry -- err on inclusion
    }
    if (n.lat === null || n.lon === null) return true
    const dist = distanceToRouteNm({ lat: n.lat, lng: n.lon }, route)
    const radius = n.radiusNm ?? 0
    return dist - radius <= bufferNm
  })
}

/**
 * Along-route position of a NotamItem-shaped entry, for ordering an
 * already-filtered list by flight sequence instead of by raw/lateral
 * distance or an unrelated key (e.g. RegionalNotamsPanel's previous
 * icaoLocation-alphabetical sort) -- see RoutePosition's own field docs.
 * Same geometry priority as filterNotamsNearRoute (polygon > lat/lon), a
 * polygon by where the route first comes closest to it or enters it. Returns null only for
 * entries with neither lat/lon nor polygon (text-only administrative
 * NOTAMs) -- caller decides how to place those (e.g. sort them last).
 */
export function notamRoutePosition<T extends {
  lat: number | null
  lon: number | null
  polygon?: RingGeometry | null
}>(notam: T, route: RoutePoint[]): RoutePosition | null {
  if (notam.polygon) return areaRoutePosition(notam.polygon, route)
  if (notam.lat === null || notam.lon === null) return null
  return nearestRoutePoint({ lat: notam.lat, lng: notam.lon }, route)
}

/**
 * `filterNotamsNearRoute` + sort by along-route position (flight sequence,
 * departure -> destination), NOT the alphabetical-by-icaoLocation fallback
 * that made sense before any route context existed. Entries with no
 * computable position (text-only administrative NOTAMs -- always kept by
 * the filter above) sort last. Single shared implementation reused by every
 * "NOTAMs near my route" list surface (web's AerodromePopup.tsx +
 * RegionalNotamsPanel.tsx, native's AerodromeNotamSection.tsx) rather than
 * each re-deriving the same comparator.
 */
export function filterAndSortNotamsNearRoute<T extends {
  lat: number | null
  lon: number | null
  radiusNm: number | null
  polygon?: RingGeometry | null
}>(
  notams: T[],
  route: RoutePoint[],
  bufferNm: number = DEFAULT_ROUTE_NOTAM_BUFFER_NM,
): T[] {
  if (route.length === 0) return notams
  return filterNotamsNearRoute(notams, route, bufferNm).sort((a, b) => {
    const posA = notamRoutePosition(a, route)
    const posB = notamRoutePosition(b, route)
    if (!posA && !posB) return 0
    if (!posA) return 1
    if (!posB) return -1
    return posA.alongNm - posB.alongNm
  })
}

/** Same idea, scoped to a single position (e.g. live GPS) instead of a route. */
export function filterNotamsNearPosition<T extends { lat: number | null; lon: number | null; radiusNm: number | null }>(
  notams: T[],
  position: RoutePoint,
  bufferNm: number = DEFAULT_ROUTE_NOTAM_BUFFER_NM,
): T[] {
  return notams.filter((n) => {
    if (n.lat === null || n.lon === null) return true
    const dist = distanceNm(position, { lat: n.lat, lng: n.lon })
    const radius = n.radiusNm ?? 0
    return dist - radius <= bufferNm
  })
}
