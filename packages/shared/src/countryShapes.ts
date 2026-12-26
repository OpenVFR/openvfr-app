/**
 * Which country a point lies in or near, from coarse land outlines (countryShapes.data.ts, built by
 * scripts/build-country-shapes.mjs from Natural Earth; ~3-4 km simplification). Replaces the rough region boxes for the
 * apps' country scope and route prompts: the boxes overlap (Bornholm lay in Germany's, central Czechia in Germany's and
 * Austria's), so a Malmö-Bornholm flight loaded Germany's data and a route over Czechia was never reported as such.
 *
 * Over the sea no outline contains a point: callers take the countries within a margin, else the nearest one (whose
 * airspace a point offshore normally lies in).
 * Pure and synchronous; the data is parsed once.
 */
import { COUNTRY_SHAPES } from './countryShapes.data'

type Ring = readonly (readonly [number, number])[]
interface Part { cc: string; rings: Ring[]; w: number; s: number; e: number; n: number }

/** [west, south, east, north] in degrees (the one declaration; countryScope and trafficCells re-export it). */
export type LonLatBounds = readonly [number, number, number, number]

let _parts: Part[] | null = null
function parts(): Part[] {
  if (_parts) return _parts
  const out: Part[] = []
  for (const [cc, polys] of Object.entries(COUNTRY_SHAPES)) {
    for (const poly of polys) {
      const rings = poly as unknown as Ring[]
      let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity
      for (const [x, y] of rings[0]!) { if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y }
      out.push({ cc, rings, w, s, e, n })
    }
  }
  return (_parts = out)
}

const KM_PER_DEG_LAT = 110.57

function inRing(ring: Ring, lng: number, lat: number): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

function inPart(p: Part, lng: number, lat: number): boolean {
  if (lng < p.w || lng > p.e || lat < p.s || lat > p.n) return false
  let inside = false
  for (const r of p.rings) if (inRing(r, lng, lat)) inside = !inside // holes flip it back
  return inside
}

/** Distance (km) from the point to the part's outline, 0 inside. */
function distKm(p: Part, lng: number, lat: number): number {
  if (inPart(p, lng, lat)) return 0
  const kx = Math.cos((lat * Math.PI) / 180) * 111.32
  let best = Infinity
  for (const ring of p.rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = (ring[j]![0] - lng) * kx, ay = (ring[j]![1] - lat) * KM_PER_DEG_LAT
      const bx = (ring[i]![0] - lng) * kx, by = (ring[i]![1] - lat) * KM_PER_DEG_LAT
      const dx = bx - ax, dy = by - ay
      const len2 = dx * dx + dy * dy
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2))
      const d = Math.hypot(ax + t * dx, ay + t * dy)
      if (d < best) best = d
    }
  }
  return best
}

/** Is the part's box within `km` of the point (cheap pre-filter)? */
function boxNear(p: Part, lng: number, lat: number, km: number): boolean {
  const dLat = km / KM_PER_DEG_LAT
  const dLng = km / (111.32 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)))
  return lng >= p.w - dLng && lng <= p.e + dLng && lat >= p.s - dLat && lat <= p.n + dLat
}

/** The country whose outline contains the point, null over the sea / outside Europe. */
export function countryAt(lat: number, lng: number): string | null {
  for (const p of parts()) if (inPart(p, lng, lat)) return p.cc
  return null
}

/** Countries whose outline lies within `km` of the point (the containing one included), sorted. */
export function countriesWithin(lat: number, lng: number, km: number): string[] {
  const out = new Set<string>()
  for (const p of parts()) {
    if (out.has(p.cc) || !boxNear(p, lng, lat, km)) continue
    if (distKm(p, lng, lat) <= km) out.add(p.cc)
  }
  return [...out].sort()
}

/** The country nearest to the point within `maxKm` (the containing one at 0), null when none is that close. */
export function nearestCountry(lat: number, lng: number, maxKm: number, only?: readonly string[]): string | null {
  let best: string | null = null, bestKm = maxKm
  for (const p of parts()) {
    if (only && !only.includes(p.cc)) continue
    if (!boxNear(p, lng, lat, bestKm)) continue
    const d = distKm(p, lng, lat)
    if (d === 0) return p.cc
    if (d <= bestKm) { best = p.cc; bestKm = d }
  }
  return best
}

/** All rings of a country's coarse outline (holes too: even-odd). Empty for an unknown code. */
export function countryRings(cc: string): Ring[] {
  return parts().filter(p => p.cc === cc).flatMap(p => p.rings)
}

/** The boxes of a country's outline parts (mainland, islands), for view tests. Empty for an unknown code. */
export function countryPartBounds(cc: string): LonLatBounds[] {
  return parts().filter(p => p.cc === cc).map(p => [p.w, p.s, p.e, p.n] as const)
}

/** Every country code with an outline. */
export function countriesWithShapes(): string[] {
  return [...new Set(parts().map(p => p.cc))].sort()
}
