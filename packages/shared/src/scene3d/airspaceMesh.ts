/**
 * airspaceMesh — airspace polygons as 3D volumes, ready for a GPU: walls from
 * floor to ceiling, ceiling (and raised floor) caps, outlines and corner posts.
 * Pure TypeScript producing typed arrays; the renderer only uploads them.
 *
 * Two steps, because AGL limits need the terrain height under every wall
 * vertex and that lookup is asynchronous:
 *   1. planAirspaceMesh(features, opts) → volumes + the points that need a
 *      ground height (`groundPoints`, lng/lat pairs), AGL edges densified;
 *   2. buildAirspaceMesh(plan, groundM, origin) with those heights (metres,
 *      NaN where unknown).
 *
 * Vertex layout (VOLUME_STRIDE floats): x, y (mercator units relative to
 * `origin`), z (metres AMSL), r, g, b, a, t (0 floor .. 1 ceiling), volume
 * index, volume bottom m, volume top m. Positions relative to an origin keep
 * float32 precise near the camera (the renderer adds the origin in float64).
 */
import earcut from 'earcut'
import { airspaceVolumeColor, rgbaUnit } from '../airspaceColors'
import { limit3d, limitHeightM, limitNeedsGround, type Limit3d, UNLIMITED_M } from './limits3d'
import { localDistanceM, mercX, mercY } from './mercator'

export const VOLUME_STRIDE = 11

export interface VolumeFeature {
  bbox?: number[]
  geometry: { type: string; coordinates: unknown }
  properties?: Record<string, unknown> | null
}

export interface VolumeMeta {
  index: number
  name: string
  cls: string
  type: string
  lowerText: string
  upperText: string
  lower: Limit3d
  upper: Limit3d
  /** Lowest floor / highest ceiling drawn (m AMSL), for level filtering. */
  bottomM: number
  topM: number
  /** Some height is approximate (FL without QNH, any height above ground). */
  approx: boolean
  /** Representative point for a label: a ring vertex-average inside the bbox, at the ceiling. */
  labelLng: number
  labelLat: number
  bbox: [number, number, number, number]
  /** Index into the source feature list. */
  featureIndex: number
}

interface PlannedRing {
  /** lng, lat pairs, open (first point not repeated). */
  pts: number[]
  /** Offset of this ring's points in plan.groundPoints (pairs), or -1 when no ground is needed. */
  groundOffset: number
}

interface PlannedPolygon { rings: PlannedRing[] }

interface PlannedVolume {
  meta: Omit<VolumeMeta, 'bottomM' | 'topM' | 'approx'> & { approx: boolean }
  polygons: PlannedPolygon[]
  color: [number, number, number, number]
  needsGround: boolean
}

export interface AirspaceMeshPlan {
  volumes: PlannedVolume[]
  /** lng, lat pairs needing a terrain height (AGL limits only). */
  groundPoints: number[]
}

export interface AirspaceMeshOptions {
  /** QNH for flight levels; null = standard pressure (approximate). */
  qnhHpa?: number | null
  /** Which features to draw (2D layer visibility, altitude ceiling, in force). */
  include?: (props: Record<string, unknown>, index: number) => boolean
  /** Longest wall edge (m) where a limit follows the terrain (AGL). */
  aglEdgeM?: number
}

export interface AirspaceMesh {
  /** Wall triangles, then cap triangles (VOLUME_STRIDE floats per vertex). */
  triangles: Float32Array
  /** Vertices in `triangles` that belong to walls (the rest are caps). */
  wallVertexCount: number
  /** Line segments (pairs of vertices): ceiling / floor outlines and corner posts. */
  lines: Float32Array
  volumes: VolumeMeta[]
}

const str = (v: unknown): string => (v == null ? '' : String(v))
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Does the feature's bounding box (its own, or that of all its rings) reach within `radiusM` of the point? */
export function featureNear(f: VolumeFeature, lng: number, lat: number, radiusM: number): boolean {
  let [w, s, e, n] = f.bbox && f.bbox.length === 4 ? f.bbox as [number, number, number, number] : [Infinity, Infinity, -Infinity, -Infinity]
  if (w > e) {
    for (const ring of polygonsOf(f.geometry).flat()) {
      for (const [x, y] of ring as [number, number][]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y) }
    }
  }
  if (w > e) return false
  return localDistanceM(lng, lat, Math.max(w, Math.min(lng, e)), Math.max(s, Math.min(lat, n))) <= radiusM
}

/** Rings of a Polygon / MultiPolygon geometry; anything else yields nothing. */
function polygonsOf(geom: VolumeFeature['geometry']): number[][][][] {
  if (geom.type === 'Polygon') return [geom.coordinates as number[][][]]
  if (geom.type === 'MultiPolygon') return geom.coordinates as number[][][][]
  return []
}

/** Open ring (drop a repeated closing point), with edges densified to at most maxEdgeM when > 0. */
function prepareRing(ring: number[][], maxEdgeM: number): number[] {
  const n0 = ring.length
  if (n0 < 3) return []
  const last = ring[n0 - 1]!, first = ring[0]!
  const n = last[0] === first[0] && last[1] === first[1] ? n0 - 1 : n0
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const a = ring[i]!, b = ring[(i + 1) % n]!
    out.push(a[0]!, a[1]!)
    if (maxEdgeM > 0) {
      const d = localDistanceM(a[0]!, a[1]!, b[0]!, b[1]!)
      const k = Math.ceil(d / maxEdgeM)
      for (let j = 1; j < k; j++) out.push(a[0]! + ((b[0]! - a[0]!) * j) / k, a[1]! + ((b[1]! - a[1]!) * j) / k)
    }
  }
  return out.length >= 6 ? out : []
}

export function planAirspaceMesh(features: readonly VolumeFeature[], opts: AirspaceMeshOptions = {}): AirspaceMeshPlan {
  const aglEdgeM = opts.aglEdgeM ?? 500
  const volumes: PlannedVolume[] = []
  const groundPoints: number[] = []
  features.forEach((f, featureIndex) => {
    const p = (f.properties ?? {}) as Record<string, unknown>
    if (!f.geometry) return
    if (opts.include && !opts.include(p, featureIndex)) return
    const lower = limit3d(str(p.lower), num(p.lower_ft), opts.qnhHpa)
    let upper = limit3d(str(p.upper), num(p.upper_ft), opts.qnhHpa)
    // A ceiling without a number is unknown: drawn to the top, never at the ground (where the airspace would be invisible).
    if (upper.kind === 'ground' && upper.approx) upper = { kind: 'amsl', m: UNLIMITED_M, approx: true }
    const needsGround = limitNeedsGround(lower) || limitNeedsGround(upper)
    const polygons: PlannedPolygon[] = []
    let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity
    let sumLng = 0, sumLat = 0, cnt = 0
    for (const poly of polygonsOf(f.geometry)) {
      const rings: PlannedRing[] = []
      poly.forEach((ring, ri) => {
        const pts = prepareRing(ring, needsGround ? aglEdgeM : 0)
        if (pts.length === 0) return
        let groundOffset = -1
        if (needsGround) { groundOffset = groundPoints.length / 2; for (const v of pts) groundPoints.push(v) }
        rings.push({ pts, groundOffset })
        if (ri === 0) for (let i = 0; i < pts.length; i += 2) {
          const x = pts[i]!, y = pts[i + 1]!
          if (x < minLng) minLng = x
          if (x > maxLng) maxLng = x
          if (y < minLat) minLat = y
          if (y > maxLat) maxLat = y
          sumLng += x; sumLat += y; cnt++
        }
      })
      if (rings.length > 0) polygons.push({ rings })
    }
    if (polygons.length === 0) return
    volumes.push({
      meta: {
        index: volumes.length,
        name: str(p.name),
        cls: str(p.class),
        type: str(p.type),
        lowerText: str(p.lower),
        upperText: str(p.upper),
        lower, upper,
        approx: lower.approx || upper.approx,
        labelLng: sumLng / cnt,
        labelLat: sumLat / cnt,
        bbox: [minLng, minLat, maxLng, maxLat],
        featureIndex,
      },
      polygons,
      color: rgbaUnit(airspaceVolumeColor(str(p.class), str(p.type))),
      needsGround,
    })
  })
  return { volumes, groundPoints }
}

/** Corner posts where the outline turns by more than this (radians), so walls read as solids. */
const POST_TURN_RAD = (35 * Math.PI) / 180

class Buf {
  a: Float32Array
  n = 0
  constructor(cap: number) { this.a = new Float32Array(Math.max(VOLUME_STRIDE * 64, cap)) }
  push(x: number, y: number, z: number, c: readonly number[], t: number, vol: number, lo: number, hi: number) {
    if (this.n + VOLUME_STRIDE > this.a.length) {
      const b = new Float32Array(this.a.length * 2); b.set(this.a); this.a = b
    }
    const a = this.a, i = this.n
    a[i] = x; a[i + 1] = y; a[i + 2] = z
    a[i + 3] = c[0]!; a[i + 4] = c[1]!; a[i + 5] = c[2]!; a[i + 6] = c[3]!
    a[i + 7] = t; a[i + 8] = vol; a[i + 9] = lo; a[i + 10] = hi
    this.n = i + VOLUME_STRIDE
  }
  out(): Float32Array { return this.a.slice(0, this.n) }
}

/**
 * Build the GPU arrays. `groundM[k]` is the terrain height (m AMSL) of
 * plan.groundPoints pair k, NaN when unknown (drawn over sea level then). `origin` = mercator [x, y].
 */
export function buildAirspaceMesh(
  plan: AirspaceMeshPlan,
  groundM: ArrayLike<number> | null,
  origin: readonly [number, number],
): AirspaceMesh {
  const [ox, oy] = origin
  const walls = new Buf(plan.groundPoints.length * 40 + 4096)
  const caps = new Buf(4096)
  const lines = new Buf(4096)
  const metas: VolumeMeta[] = []
  for (const vol of plan.volumes) {
    const { lower, upper } = vol.meta
    const c = vol.color
    // Heights above ground stand on the drawn, smoothed terrain (glDem DEM_SAMPLE_ZOOM): approximate even when known.
    const approx = vol.meta.approx || vol.needsGround
    let bottom = Infinity, top = -Infinity
    // Heights per ring vertex first (needed for the volume's bottom/top before emitting).
    const ringData: { pts: number[]; xs: number[]; ys: number[]; lo: number[]; hi: number[] }[][] = []
    for (const poly of vol.polygons) {
      const rd = poly.rings.map((ring) => {
        const n = ring.pts.length / 2
        const xs = new Array<number>(n), ys = new Array<number>(n), lo = new Array<number>(n), hi = new Array<number>(n)
        for (let i = 0; i < n; i++) {
          const lng = ring.pts[2 * i]!, lat = ring.pts[2 * i + 1]!
          xs[i] = mercX(lng) - ox
          ys[i] = mercY(lat) - oy
          let g: number | null = null
          if (ring.groundOffset >= 0) {
            const v = groundM ? groundM[ring.groundOffset + i] : NaN
            if (v != null && Number.isFinite(v)) g = v
          }
          lo[i] = limitHeightM(lower, g)
          hi[i] = Math.max(limitHeightM(upper, g), lo[i]! + 1)
          if (lower.kind !== 'ground' && lo[i]! < bottom) bottom = lo[i]!
          if (hi[i]! > top) top = hi[i]!
        }
        return { pts: ring.pts, xs, ys, lo, hi }
      })
      ringData.push(rd)
    }
    if (!Number.isFinite(bottom)) bottom = -Infinity // ground floor: reaches the ground
    const vi = metas.length
    const lo0 = Number.isFinite(bottom) ? bottom : -1e5
    for (const rd of ringData) {
      // Walls, outlines and corner posts for every ring (holes too).
      for (const r of rd) {
        const n = r.xs.length
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n
          const ax = r.xs[i]!, ay = r.ys[i]!, bx = r.xs[j]!, by = r.ys[j]!
          walls.push(ax, ay, r.lo[i]!, c, 0, vi, lo0, top)
          walls.push(ax, ay, r.hi[i]!, c, 1, vi, lo0, top)
          walls.push(bx, by, r.lo[j]!, c, 0, vi, lo0, top)
          walls.push(bx, by, r.lo[j]!, c, 0, vi, lo0, top)
          walls.push(ax, ay, r.hi[i]!, c, 1, vi, lo0, top)
          walls.push(bx, by, r.hi[j]!, c, 1, vi, lo0, top)
          lines.push(ax, ay, r.hi[i]!, c, 1, vi, lo0, top)
          lines.push(bx, by, r.hi[j]!, c, 1, vi, lo0, top)
          if (lower.kind !== 'ground') {
            lines.push(ax, ay, r.lo[i]!, c, 0, vi, lo0, top)
            lines.push(bx, by, r.lo[j]!, c, 0, vi, lo0, top)
          }
          // Corner post at vertex i when the outline turns sharply there.
          const h = (i + n - 1) % n
          const t1 = Math.atan2(ay - r.ys[h]!, ax - r.xs[h]!), t2 = Math.atan2(by - ay, bx - ax)
          let turn = Math.abs(t2 - t1)
          if (turn > Math.PI) turn = 2 * Math.PI - turn
          if (turn > POST_TURN_RAD) {
            lines.push(ax, ay, r.lo[i]!, c, 0, vi, lo0, top)
            lines.push(ax, ay, r.hi[i]!, c, 1, vi, lo0, top)
          }
        }
      }
      // Caps: earcut over the polygon's rings (holes after the outer ring).
      const flat: number[] = []
      const holes: number[] = []
      const zl: number[] = [], zh: number[] = []
      rd.forEach((r, k) => {
        if (k > 0) holes.push(flat.length / 2)
        for (let i = 0; i < r.xs.length; i++) { flat.push(r.xs[i]!, r.ys[i]!); zl.push(r.lo[i]!); zh.push(r.hi[i]!) }
      })
      const tri = earcut(flat, holes.length ? holes : undefined, 2)
      for (const k of tri) caps.push(flat[2 * k]!, flat[2 * k + 1]!, zh[k]!, c, 1, vi, lo0, top)
      if (lower.kind !== 'ground') for (const k of tri) caps.push(flat[2 * k]!, flat[2 * k + 1]!, zl[k]!, c, 0, vi, lo0, top)
    }
    metas.push({ ...vol.meta, index: vi, bottomM: bottom, topM: top, approx })
  }
  const w = walls.out(), cp = caps.out()
  const triangles = new Float32Array(w.length + cp.length)
  triangles.set(w, 0)
  triangles.set(cp, w.length)
  return { triangles, wallVertexCount: w.length / VOLUME_STRIDE, lines: lines.out(), volumes: metas }
}
