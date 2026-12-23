/**
 * Which point features (obstacles, landmarks) the 3D view draws: the nearest ones first, each position once, up to a
 * limit. Cheap per feature, so the costly parts (terrain height, model) are only worked out for the ones kept.
 */
import { localDistanceM } from './mercator'

export interface PointFeatureLike {
  geometry: { type: string; coordinates?: unknown }
  properties: Record<string, unknown> | null
}

export interface Spot { lng: number; lat: number; key: string; kind: string; props: Record<string, unknown> }

export function nearestSpots(
  features: readonly PointFeatureLike[],
  centre: { lng: number; lat: number },
  max: number,
  /** Asked nearest first and only until `max` are found. */
  wanted: (s: Spot, distM: number) => boolean,
): Spot[] {
  const all: { s: Spot; d: number }[] = []
  for (const f of features) {
    if (f.geometry.type !== 'Point') continue
    const [lng, lat] = f.geometry.coordinates as [number, number]
    const props = f.properties ?? {}
    all.push({
      s: { lng, lat, key: `${lng.toFixed(5)},${lat.toFixed(5)}`, kind: String(props.kind ?? ''), props },
      d: localDistanceM(centre.lng, centre.lat, lng, lat),
    })
  }
  all.sort((a, b) => a.d - b.d)
  const out: Spot[] = []
  const seen = new Set<string>()
  for (const { s, d } of all) {
    if (out.length >= max) break
    if (seen.has(s.key) || !wanted(s, d)) continue
    seen.add(s.key)
    out.push(s)
  }
  return out
}
