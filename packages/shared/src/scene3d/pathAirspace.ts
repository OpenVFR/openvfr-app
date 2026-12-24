/**
 * Which airspace a path runs through, and what lies over a point: for the 3D view's status card (route preview, flight
 * replay, exploring). Works on the volumes the view draws, so the card and the picture never disagree. Not used in
 * flight: there the alerts are the one source of "you are entering ...".
 */
import { pointInPolygon } from '../airspaceGeometry'
import type { VolumeFeature, VolumeMeta } from './airspaceMesh'
import { limitHeightM } from './limits3d'
import { localDistanceM } from './mercator'
import type { Path3dPoint } from './pathMesh'

type PolygonGeometry = Parameters<typeof pointInPolygon>[2]

/** A drawn volume with its outline and the frequency to call. */
export interface AirspaceVolume extends VolumeMeta {
  geometry: PolygonGeometry
  /** First published frequency, "120.100". */
  freq?: string
}

/** One stretch of a path inside a volume; `enterAt` / `exitAt` in the path's own unit (Path3dPoint.at). */
export interface AirspaceCrossing { volume: AirspaceVolume; enterAt: number; exitAt: number }

/** What to call a volume: its name with type and class ("LOWI", "TMA D"); a name that is only the class letter (Austria's
 *  "C" for a class E area) says nothing or the wrong thing, so the type and class stand in for it. */
export function volumeTitle(v: Pick<VolumeMeta, 'name' | 'type' | 'cls'>): { title: string; kind: string } {
  const kind = v.type && v.cls && v.type !== v.cls ? `${v.type} ${v.cls}` : v.type || v.cls
  return v.name.trim().length > 1 ? { title: v.name, kind } : { title: kind || 'Airspace', kind: '' }
}

/** The drawn volumes joined with the features they were made from. */
export function airspaceVolumes(volumes: readonly VolumeMeta[], features: readonly VolumeFeature[]): AirspaceVolume[] {
  const out: AirspaceVolume[] = []
  for (const v of volumes) {
    const f = features[v.featureIndex]
    if (!f || (f.geometry.type !== 'Polygon' && f.geometry.type !== 'MultiPolygon')) continue
    const list = f.properties?.frequencies
    const mhz = Array.isArray(list) ? Number((list[0] as { freq_mhz?: unknown } | undefined)?.freq_mhz) : NaN
    out.push({ ...v, geometry: f.geometry as PolygonGeometry, ...(mhz > 0 ? { freq: mhz.toFixed(3) } : {}) })
  }
  return out
}

/** Is the point inside the volume's outline? */
export function volumeCovers(v: AirspaceVolume, lng: number, lat: number): boolean {
  const [w, s, e, n] = v.bbox
  return lng >= w && lng <= e && lat >= s && lat <= n && pointInPolygon(lat, lng, v.geometry)
}

/** The volume's floor and ceiling (m AMSL) over ground at `groundM` (NaN / null = unknown: over sea level, as drawn). */
export function volumeLimitsM(v: VolumeMeta, groundM: number | null | undefined): [number, number] {
  const g = groundM != null && Number.isFinite(groundM) ? groundM : null
  return [limitHeightM(v.lower, g), limitHeightM(v.upper, g)]
}

/** Limits count as inside: at exactly the floor or ceiling the airspace is named (rounding tolerance, m). */
const EDGE_M = 1

/**
 * The path's stretches inside each volume, in order of entry. Sampled at the path's points (densify first); `groundM`
 * holds the terrain height under each. A point without `at` is skipped.
 */
export function pathCrossings(path: readonly Path3dPoint[], groundM: ArrayLike<number>, volumes: readonly AirspaceVolume[]): AirspaceCrossing[] {
  const out: AirspaceCrossing[] = []
  for (const volume of volumes) {
    let open: AirspaceCrossing | null = null
    for (let i = 0; i < path.length; i++) {
      const p = path[i]!
      if (p.at == null) continue
      let inside = false
      if (volumeCovers(volume, p.lng, p.lat)) {
        const [lo, hi] = volumeLimitsM(volume, groundM[i])
        inside = p.altM >= lo - EDGE_M && p.altM <= hi + EDGE_M
      }
      if (inside) {
        if (open) open.exitAt = p.at
        else { open = { volume, enterAt: p.at, exitAt: p.at }; out.push(open) }
      } else open = null
    }
  }
  return out.sort((a, b) => a.enterAt - b.enterAt)
}

/** Which airspace a volume belongs to: name and published limits (sectors of the same name differ only by those). */
export const airspaceKey = (v: Pick<VolumeMeta, 'name' | 'lowerText' | 'upperText'>): string => `${v.name}|${v.lowerText}|${v.upperText}`
const sameAirspace = (a: VolumeMeta, b: VolumeMeta) => airspaceKey(a) === airspaceKey(b)

/** Highest floor first, as a stack read from the top. */
const byFloor = (a: readonly [number, number], b: readonly [number, number]) => b[0] - a[0] || b[1] - a[1]

/** Published limits for a label: "7000 ft MSL – FL125", with ≈ when the drawn height is approximate. */
export function limitsText(v: Pick<VolumeMeta, 'lowerText' | 'upperText' | 'approx'>): string {
  return `${v.lowerText} – ${v.upperText}${v.approx ? ' ≈' : ''}`.replace(/\s*ft\b\s*/gi, ' ft ').replace(/\s+/g, ' ').trim()
}

/** The volumes the path is in at `at` (highest floor first), and the next one entered after it (not one it is already in). */
export function crossingsAt(crossings: readonly AirspaceCrossing[], at: number): { inside: AirspaceVolume[]; next: AirspaceCrossing | null } {
  const inside: AirspaceVolume[] = []
  for (const c of crossings) {
    if (c.enterAt <= at && at <= c.exitAt && !inside.some((v) => sameAirspace(v, c.volume))) inside.push(c.volume)
  }
  inside.sort((a, b) => byFloor([a.bottomM, a.topM], [b.bottomM, b.topM]))
  const next = crossings.find((c) => c.enterAt > at && !inside.some((v) => sameAirspace(v, c.volume))) ?? null
  return { inside, next }
}

/** Every volume over the point, highest floor first (as a stack read from the top). */
export function volumeStack(volumes: readonly AirspaceVolume[], lng: number, lat: number, groundM: number | null): AirspaceVolume[] {
  const out: AirspaceVolume[] = []
  for (const v of volumes) if (volumeCovers(v, lng, lat) && !out.some((o) => sameAirspace(o, v))) out.push(v)
  return out.sort((a, b) => byFloor(volumeLimitsM(a, groundM), volumeLimitsM(b, groundM)))
}

/** Distance (m) from a point to a line of points, Infinity for an empty one. Flat-earth: good to well under 1 % at 50 km. */
export function distanceToPathM(lng: number, lat: number, path: readonly { lng: number; lat: number }[]): number {
  if (path.length === 1) return localDistanceM(lng, lat, path[0]!.lng, path[0]!.lat)
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540
  let best = Infinity
  for (let i = 0; i + 1 < path.length; i++) {
    const ax = (path[i]!.lng - lng) * kx, ay = (path[i]!.lat - lat) * ky
    const dx = (path[i + 1]!.lng - lng) * kx - ax, dy = (path[i + 1]!.lat - lat) * ky - ay
    const l2 = dx * dx + dy * dy
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2))
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy))
  }
  return best
}
