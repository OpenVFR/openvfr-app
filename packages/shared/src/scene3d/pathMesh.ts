/**
 * pathMesh — the planned route, the flown track and the own aircraft as 3D
 * geometry (same vertex layout as airspaceMesh, VOLUME_STRIDE floats, so one
 * shader draws everything).
 *
 * routePath3d places the route at its leg altitudes with the climb and
 * descent shape of the vertical profile (plannedAltitudeLine), so the 3D line
 * and the profile chart agree.
 */
import type { LegOverride } from '../types'
import { bearingDeg, type RouteWaypoint } from '../routeCalc'
import {
  EMPTY_FEATURES, buildVirtualRadarProfile, coordinateAlongRouteNm, plannedAltitudeLine,
  type AircraftPerfModel,
} from '../virtualRadarCalc'
import { rgbaUnit } from '../airspaceColors'
import { FT_TO_M } from './limits3d'
import { headingDelta } from './camera3d'
import { mercX, mercY, metresPerMercUnit } from './mercator'

export interface Path3dPoint {
  lng: number
  lat: number
  altM: number
  /** Where on the path the point is, in the path's own unit: NM from the start for a route (routePath3d), milliseconds
   *  after the first point for a flown track (flownPath3d). The same unit as the player that moves along it. */
  at?: number
}

/**
 * Route at its planned altitudes: the route's turning points plus every point
 * where the planned altitude line changes slope (top of climb, start of
 * descent, leg level changes). Departure / arrival at the aerodromes'
 * elevations when the waypoints carry them.
 */
export function routePath3d(
  waypoints: readonly RouteWaypoint[],
  legOverrides: readonly LegOverride[],
  defaultAltFt: number,
  perf?: AircraftPerfModel | null,
): Path3dPoint[] {
  if (waypoints.length < 2) return []
  const wps = [...waypoints]
  const prof = buildVirtualRadarProfile(wps, [...legOverrides], EMPTY_FEATURES, EMPTY_FEATURES, undefined, Infinity, defaultAltFt)
  const depFt = wps[0]!.elevationFt ?? 0
  const arrFt = wps[wps.length - 1]!.elevationFt ?? 0
  const line = plannedAltitudeLine(prof.altitudeProfile, prof.totalNm, perf, depFt, arrFt)
  if (line.length < 2) return []
  const altAt = (d: number): number => {
    if (d <= line[0]!.distNm) return line[0]!.altFt
    for (let k = 0; k + 1 < line.length; k++) {
      const a = line[k]!, b = line[k + 1]!
      if (d <= b.distNm) return b.distNm === a.distNm ? b.altFt : a.altFt + ((d - a.distNm) / (b.distNm - a.distNm)) * (b.altFt - a.altFt)
    }
    return line[line.length - 1]!.altFt
  }
  // Turning points: leg starts/ends of the step profile (two per leg).
  const ds = new Set<number>()
  for (const p of prof.altitudeProfile) ds.add(p.distNm)
  for (const p of line) ds.add(p.distNm)
  // profile distances are rounded to 0.01 NM: the last one may lie just past the route's end
  const sorted = [...ds].filter((d) => d >= 0 && d <= prof.totalNm + 0.01).sort((a, b) => a - b)
  // Leg boundaries are the waypoints themselves (exact, not re-found along the line).
  const atWaypoint = new Map<number, RouteWaypoint>()
  prof.altitudeProfile.forEach((p, k) => { atWaypoint.set(p.distNm, wps[k % 2 === 0 ? k / 2 : (k + 1) / 2]!) })
  const out: Path3dPoint[] = []
  for (const d of sorted) {
    const c = atWaypoint.get(d) ?? (d <= 0 ? wps[0]! : d >= prof.totalNm ? wps[wps.length - 1]! : coordinateAlongRouteNm(wps, d))
    // Same distance twice (a level step at a turning point): keep both heights as a vertical step.
    const vs = line.filter((p) => Math.abs(p.distNm - d) < 1e-6).map((p) => p.altFt)
    const alts = vs.length > 1 ? vs : [altAt(d)]
    for (const a of alts) out.push({ lng: c.lng, lat: c.lat, altM: a * FT_TO_M, at: d })
  }
  return out
}

/** The route's turning points at their planned height (the highest path point there), for posts down to the ground. */
export function routePosts(waypoints: readonly { lng: number; lat: number }[], path: readonly Path3dPoint[]): Path3dPoint[] {
  return waypoints.map(({ lng, lat }) => ({
    lng, lat, altM: path.reduce((m, p) => (Math.abs(p.lng - lng) < 1e-9 && Math.abs(p.lat - lat) < 1e-9 ? Math.max(m, p.altM) : m), 0),
  }))
}

type Rgba = readonly [number, number, number, number]

class Out {
  a: number[] = []
  v(x: number, y: number, z: number, c: Rgba, t = 1) {
    this.a.push(x, y, z, c[0], c[1], c[2], c[3], t, -1, -1e5, 1e5)
  }
  quad(p0: number[], p1: number[], p2: number[], p3: number[], c: Rgba) {
    // p0-p1 bottom edge, p3-p2 top edge
    this.v(p0[0]!, p0[1]!, p0[2]!, c, 0); this.v(p3[0]!, p3[1]!, p3[2]!, c, 1); this.v(p1[0]!, p1[1]!, p1[2]!, c, 0)
    this.v(p1[0]!, p1[1]!, p1[2]!, c, 0); this.v(p3[0]!, p3[1]!, p3[2]!, c, 1); this.v(p2[0]!, p2[1]!, p2[2]!, c, 1)
  }
  tri(a: number[], b: number[], c: number[], col: Rgba) {
    this.v(a[0]!, a[1]!, a[2]!, col); this.v(b[0]!, b[1]!, b[2]!, col); this.v(c[0]!, c[1]!, c[2]!, col)
  }
  /** A box from its corners: 0-3 around the bottom, 4-7 above them. A colour per side (0-1, 1-2, 2-3, 3-0) and the top;
   *  the bottom only when given. */
  box(v: number[][], c: { top: Rgba; bottom?: Rgba; s01: Rgba; s12: Rgba; s23: Rgba; s30: Rgba }) {
    const face = (a: number, b: number, d: number, e: number, col: Rgba) => { this.tri(v[a]!, v[b]!, v[d]!, col); this.tri(v[a]!, v[d]!, v[e]!, col) }
    face(4, 5, 6, 7, c.top)
    if (c.bottom) face(0, 1, 2, 3, c.bottom)
    face(0, 1, 5, 4, c.s01); face(3, 2, 6, 7, c.s23); face(1, 2, 6, 5, c.s12); face(0, 3, 7, 4, c.s30)
  }
}

const shaded = (c: Rgba, f: number): Rgba => [c[0] * f, c[1] * f, c[2] * f, c[3]]

/**
 * A path as a ribbon that reads from any angle: a horizontal band `widthM`
 * wide (seen from above) and a vertical band `heightM` tall under the path
 * (seen from the side). Triangles, VOLUME_STRIDE layout.
 */
export function pathRibbon(
  pts: readonly Path3dPoint[],
  origin: readonly [number, number],
  color: string,
  opts: { widthM?: number; heightM?: number } = {},
): Float32Array {
  const o = new Out()
  const c = rgbaUnit(color)
  const w = opts.widthM ?? 120, h = opts.heightM ?? 60
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!, b = pts[i + 1]!
    const k = metresPerMercUnit((a.lat + b.lat) / 2)
    const ax = mercX(a.lng) - origin[0], ay = mercY(a.lat) - origin[1]
    const bx = mercX(b.lng) - origin[0], by = mercY(b.lat) - origin[1]
    const dx = bx - ax, dy = by - ay
    const len = Math.hypot(dx, dy)
    if (len === 0) {
      // vertical step: a narrow vertical quad so the level change shows
      const off = (w / 4) / k
      o.quad([ax - off, ay, a.altM], [ax + off, ay, a.altM], [ax + off, ay, b.altM], [ax - off, ay, b.altM], c)
      continue
    }
    const nx = (-dy / len) * (w / 2) / k, ny = (dx / len) * (w / 2) / k
    o.quad([ax - nx, ay - ny, a.altM], [ax + nx, ay + ny, a.altM], [bx + nx, by + ny, b.altM], [bx - nx, by - ny, b.altM], c)
    o.quad([ax, ay, a.altM - h], [bx, by, b.altM - h], [bx, by, b.altM], [ax, ay, a.altM], c)
  }
  return new Float32Array(o.a)
}

/**
 * Thin vertical lines (as crossed quads `widthM` wide) from each point down to
 * the ground (`groundM` per point, metres AMSL; NaN = sea level) — height
 * perception for turning points and the aircraft.
 */
export function dropLines(
  pts: readonly Path3dPoint[],
  groundM: ArrayLike<number>,
  origin: readonly [number, number],
  color: string,
  widthM = 25,
): Float32Array {
  const o = new Out()
  const c = rgbaUnit(color)
  pts.forEach((p, i) => {
    const g = Number.isFinite(groundM[i]) ? groundM[i]! : 0
    if (p.altM <= g) return
    const k = metresPerMercUnit(p.lat)
    const x = mercX(p.lng) - origin[0], y = mercY(p.lat) - origin[1]
    const d = widthM / 2 / k
    o.quad([x - d, y, g], [x + d, y, g], [x + d, y, p.altM], [x - d, y, p.altM], c)
    o.quad([x, y - d, g], [x, y + d, g], [x, y + d, p.altM], [x, y - d, p.altM], c)
  })
  return new Float32Array(o.a)
}

/**
 * A small light-aircraft model at its real position and altitude, `spanM`
 * wingspan (exaggerated well beyond a real aircraft so it reads at camera
 * distance): fuselage, wing, tailplane and fin as boxes, faces shaded by their
 * direction (no lighting pass needed). With `groundM`, a flat shadow of the
 * plan form on the ground under it. Triangles, VOLUME_STRIDE layout.
 */
export function aircraftSymbol(
  lng: number, lat: number, altM: number, trackDeg: number,
  origin: readonly [number, number], color: string, spanM: number,
  groundM?: number | null,
): Float32Array {
  const o = new Out()
  const base = rgbaUnit(color)
  const k = metresPerMercUnit(lat)
  const cx = mercX(lng) - origin[0], cy = mercY(lat) - origin[1]
  const r = (trackDeg * Math.PI) / 180
  // local frame: f = forward (along track), s = right wing, u = up; mercator y grows southwards
  const fx = Math.sin(r), fy = -Math.cos(r)
  const sx = Math.cos(r), sy = Math.sin(r)
  const S = spanM
  const P = (f: number, rt: number, u: number, z0: number): number[] =>
    [cx + ((fx * f + sx * rt) * S) / k, cy + ((fy * f + sy * rt) * S) / k, z0 + u * S]
  // box from (f0, s0, u0) to (f1, s1, u1), in span units
  const sides = { top: base, bottom: shaded(base, 0.45), s01: shaded(base, 0.7), s23: shaded(base, 0.75), s12: shaded(base, 0.9), s30: shaded(base, 0.6) }
  const box = (f0: number, f1: number, s0: number, s1: number, u0: number, u1: number) => {
    const c = (f: number, rt: number, u: number) => P(f, rt, u, altM)
    o.box([c(f0, s0, u0), c(f1, s0, u0), c(f1, s1, u0), c(f0, s1, u0), c(f0, s0, u1), c(f1, s0, u1), c(f1, s1, u1), c(f0, s1, u1)], sides)
  }
  box(-0.42, 0.42, -0.055, 0.055, -0.05, 0.07)   // fuselage
  box(0.02, 0.2, -0.5, 0.5, 0.06, 0.085)          // wing (high wing)
  box(-0.42, -0.32, -0.17, 0.17, 0.0, 0.02)       // tailplane
  box(-0.43, -0.3, -0.012, 0.012, 0.02, 0.2)      // fin
  // a ground shadow close to the ground only (take-off, landing, low level), fading out by 600 m above it
  const agl = groundM != null && Number.isFinite(groundM) ? altM - groundM : Infinity
  if (groundM != null && agl > 2 && agl < 600) {
    const g = groundM + 1.5
    const sh: Rgba = [0, 0, 0, 0.35 * (1 - agl / 600)]
    const q = (f0: number, f1: number, s0: number, s1: number) => {
      const a = P(f0, s0, 0, g), b = P(f1, s0, 0, g), c = P(f1, s1, 0, g), d = P(f0, s1, 0, g)
      o.tri(a, b, c, sh); o.tri(a, c, d, sh)
    }
    q(-0.42, 0.42, -0.055, 0.055); q(0.02, 0.2, -0.5, 0.5); q(-0.42, -0.32, -0.17, 0.17)
  }
  return new Float32Array(o.a)
}

/**
 * A translucent curtain from the ground up to a path (`groundM` per point,
 * metres AMSL): makes the height of the planned route over the terrain read
 * at a glance, like a vertical profile standing in the landscape.
 */
export function pathCurtain(pts: readonly Path3dPoint[], groundM: ArrayLike<number>, origin: readonly [number, number], color: string, alpha = 0.22): Float32Array {
  const o = new Out()
  const c0 = rgbaUnit(color)
  const c: Rgba = [c0[0], c0[1], c0[2], alpha]
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!, b = pts[i + 1]!
    const ga = Number.isFinite(groundM[i]) ? groundM[i]! : 0, gb = Number.isFinite(groundM[i + 1]) ? groundM[i + 1]! : 0
    const ax = mercX(a.lng) - origin[0], ay = mercY(a.lat) - origin[1]
    const bx = mercX(b.lng) - origin[0], by = mercY(b.lat) - origin[1]
    o.quad([ax, ay, Math.min(ga, a.altM)], [bx, by, Math.min(gb, b.altM)], [bx, by, b.altM], [ax, ay, a.altM], c)
  }
  return new Float32Array(o.a)
}

/** The path with extra points so that no segment is longer than `maxM` (for a curtain that follows the terrain). */
export function densifyPath(pts: readonly Path3dPoint[], maxM: number): Path3dPoint[] {
  const out: Path3dPoint[] = []
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!, b = pts[i + 1]!
    const d = Math.hypot((b.lng - a.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180), (b.lat - a.lat) * 110540)
    const n = Math.max(1, Math.ceil(d / maxM))
    for (let j = 0; j < n; j++) {
      const f = j / n
      out.push({
        lng: a.lng + (b.lng - a.lng) * f, lat: a.lat + (b.lat - a.lat) * f, altM: a.altM + (b.altM - a.altM) * f,
        ...(a.at != null && b.at != null ? { at: a.at + (b.at - a.at) * f } : {}),
      })
    }
  }
  if (pts.length) out.push({ ...pts[pts.length - 1]! })
  return out
}

/** Position on a 3D path (routePath3d) at `d` NM along it, with the track of the leg there. */
export function pointAlongPath(pts: readonly Path3dPoint[], d: number): { lng: number; lat: number; altFt: number; trackDeg: number } | null {
  if (pts.length < 2) return null
  let i = 0
  while (i + 2 < pts.length && (pts[i + 1]!.at ?? 0) <= d) i++
  // skip zero-length steps (level changes at a turning point) for the track
  let a = pts[i]!, b = pts[i + 1]!
  const da = a.at ?? 0, db = b.at ?? 0
  const f = db > da ? Math.min(1, Math.max(0, (d - da) / (db - da))) : 1
  const lng = a.lng + (b.lng - a.lng) * f, lat = a.lat + (b.lat - a.lat) * f
  const altM = a.altM + (b.altM - a.altM) * f
  let j = i
  while (j + 1 < pts.length && pts[j]!.lng === pts[j + 1]!.lng && pts[j]!.lat === pts[j + 1]!.lat) j++
  a = pts[Math.min(j, pts.length - 2)]!; b = pts[Math.min(j + 1, pts.length - 1)]!
  return { lng, lat, altFt: altM / FT_TO_M, trackDeg: bearingDeg(a, b) }
}


export interface Mast3d {
  lng: number; lat: number; baseM: number; topM: number; color: string
  /** A wind turbine: drawn with a rotor, one blade straight up to `topM` (the published height is the blade tip's). */
  rotor?: boolean
}

/** Hub height of a turbine as a share of its tip height (typical for the large ones). */
const HUB_SHARE = 0.63

/**
 * Vertical structures (obstacles: masts, wind turbines, chimneys) as crossed
 * quads from their base to their tip, `widthM` wide, with a small marker at
 * the tip so the top reads at a distance. Wind turbines get three blades instead of the marker. Which way a real one
 * points is not known, so the rotors face a viewer who looks towards `bearingDeg`: from the side they would be posts.
 */
export function masts(items: readonly Mast3d[], origin: readonly [number, number], widthM = 10, bearingDeg = 0): Float32Array {
  const o = new Out()
  const across = [Math.cos((bearingDeg * Math.PI) / 180), Math.sin((bearingDeg * Math.PI) / 180)] as const // to the viewer's right; mercator y grows southwards
  for (const it of items) {
    if (!(it.topM > it.baseM)) continue
    const c = rgbaUnit(it.color)
    const k = metresPerMercUnit(it.lat)
    const x = mercX(it.lng) - origin[0], y = mercY(it.lat) - origin[1]
    const d = widthM / 2 / k
    const postTop = it.rotor ? it.baseM + (it.topM - it.baseM) * HUB_SHARE : it.topM
    o.quad([x - d, y, it.baseM], [x + d, y, it.baseM], [x + d, y, postTop], [x - d, y, postTop], c)
    o.quad([x, y - d, it.baseM], [x, y + d, it.baseM], [x, y + d, postTop], [x, y - d, postTop], c)
    if (it.rotor) {
      const r = it.topM - postTop, root = Math.min(widthM * 0.6, r * 0.2)
      const P = (side: number, up: number): number[] => [x + (across[0] * side) / k, y + (across[1] * side) / k, postTop + up]
      for (const deg of [0, 120, 240]) {
        const s = Math.sin((deg * Math.PI) / 180), u = Math.cos((deg * Math.PI) / 180)
        o.tri(P(-u * root, s * root), P(u * root, -s * root), P(s * r, u * r), c)
      }
      continue
    }
    // tip marker: a diamond 3× the width, in both planes
    const m = d * 3, h = widthM * 1.5
    const t = it.topM
    const w = [1, 1, 1, 1] as const
    o.v(x - m, y, t, w); o.v(x, y, t + h, w); o.v(x + m, y, t, w)
    o.v(x - m, y, t, w); o.v(x + m, y, t, w); o.v(x, y, t - h, c)
    o.v(x, y - m, t, w); o.v(x, y, t + h, w); o.v(x, y + m, t, w)
    o.v(x, y - m, t, w); o.v(x, y + m, t, w); o.v(x, y, t - h, c)
  }
  return new Float32Array(o.a)
}

export interface Landmark3d { kind: string; lng: number; lat: number; baseM: number; heightM: number }

/** Kinds with a 3D model (the others stay map symbols). */
export const MODELLED_LANDMARKS = ['church', 'chimney', 'water_tower', 'lighthouse', 'windmill', 'mast'] as const

const WALL: Rgba = [0.91, 0.87, 0.8, 1]
const ROOF: Rgba = [0.45, 0.3, 0.26, 1]
const SPIRE: Rgba = [0.33, 0.39, 0.42, 1]
const BRICK: Rgba = [0.62, 0.33, 0.25, 1]
const CONCRETE: Rgba = [0.78, 0.78, 0.76, 1]
const STEEL: Rgba = [0.66, 0.15, 0.15, 1]
const WHITE: Rgba = [0.97, 0.97, 0.97, 1]

/**
 * Simple 3D models of visual landmarks at their height: a church (nave, tower and spire, the nave east-west), a
 * chimney, a water tower, a lighthouse, a windmill, a mast. Heights are the landmark's (known or estimated);
 * footprints are typical sizes times `footScale` (> 1 when zoomed out, so a model stays visible next to its label).
 * Faces are shaded by direction, like aircraftSymbol. Triangles, VOLUME_STRIDE layout.
 */
export function landmarkModels(items: readonly Landmark3d[], origin: readonly [number, number], footScale = 1): Float32Array {
  const o = new Out()
  const sh = shaded
  const tri = o.tri.bind(o)
  for (const it of items) {
    const k = metresPerMercUnit(it.lat)
    const cx = mercX(it.lng) - origin[0], cy = mercY(it.lat) - origin[1]
    const fs = footScale
    // local metres: e = east, n = north (mercator y grows southwards)
    const P = (e: number, n: number, z: number): number[] => [cx + (e * fs) / k, cy - (n * fs) / k, it.baseM + z]
    const box = (e0: number, e1: number, n0: number, n1: number, z0: number, z1: number, c: Rgba) => {
      o.box([P(e0, n0, z0), P(e1, n0, z0), P(e1, n1, z0), P(e0, n1, z0), P(e0, n0, z1), P(e1, n0, z1), P(e1, n1, z1), P(e0, n1, z1)],
        { top: c, s01: sh(c, 0.72), s23: sh(c, 0.86), s12: sh(c, 0.8), s30: sh(c, 0.64) })
    }
    const pyramid = (e0: number, e1: number, n0: number, n1: number, z0: number, z1: number, c: Rgba) => {
      const a = P(e0, n0, z0), b = P(e1, n0, z0), cc = P(e1, n1, z0), d = P(e0, n1, z0), t = P((e0 + e1) / 2, (n0 + n1) / 2, z1)
      tri(a, b, t, sh(c, 0.72)); tri(b, cc, t, sh(c, 0.82)); tri(cc, d, t, sh(c, 0.95)); tri(d, a, t, sh(c, 0.64))
    }
    // gable roof along east-west
    const gable = (e0: number, e1: number, n0: number, n1: number, z0: number, z1: number, c: Rgba) => {
      const nm = (n0 + n1) / 2
      const a = P(e0, n0, z0), b = P(e1, n0, z0), cc = P(e1, n1, z0), d = P(e0, n1, z0), r0 = P(e0, nm, z1), r1 = P(e1, nm, z1)
      tri(a, b, r1, sh(c, 0.75)); tri(a, r1, r0, sh(c, 0.75)); tri(d, cc, r1, sh(c, 1)); tri(d, r1, r0, sh(c, 1))
      tri(a, d, r0, sh(WALL, 0.7)); tri(b, cc, r1, sh(WALL, 0.85))
    }
    const H = Math.max(4, it.heightM)
    switch (it.kind) {
      case 'church': {
        const eave = Math.min(12, H * 0.38), ridge = Math.min(18, H * 0.55), tower = Math.max(eave + 4, H * 0.62)
        box(-6, 18, -6, 6, 0, eave, WALL)
        gable(-6, 18, -6, 6, eave, ridge, ROOF)
        box(-13, -5, -4, 4, 0, tower, WALL)
        pyramid(-13.5, -4.5, -4.5, 4.5, tower, H, SPIRE)
        break
      }
      case 'chimney':
        box(-3, 3, -3, 3, 0, H * 0.92, BRICK)
        box(-3.4, 3.4, -3.4, 3.4, H * 0.92, H, sh(BRICK, 0.7))
        break
      case 'water_tower': {
        const s = H * 0.7
        box(-2.5, 2.5, -2.5, 2.5, 0, s, CONCRETE)
        box(-8, 8, -8, 8, s, H * 0.96, CONCRETE)
        pyramid(-8, 8, -8, 8, H * 0.96, H * 1.05, sh(CONCRETE, 0.8))
        break
      }
      case 'lighthouse':
        box(-3.5, 3.5, -3.5, 3.5, 0, H * 0.33, WHITE)
        box(-3, 3, -3, 3, H * 0.33, H * 0.6, STEEL)
        box(-2.6, 2.6, -2.6, 2.6, H * 0.6, H * 0.86, WHITE)
        box(-3.2, 3.2, -3.2, 3.2, H * 0.86, H, sh(STEEL, 0.8))
        break
      case 'windmill':
        box(-5, 5, -5, 5, 0, H * 0.72, WALL)
        pyramid(-5.5, 5.5, -5.5, 5.5, H * 0.72, H, ROOF)
        box(5, 6, -0.6, 0.6, H * 0.15, H * 1.1, WHITE)   // one sail, upright
        break
      default: // mast
        box(-1.5, 1.5, -1.5, 1.5, 0, H, STEEL)
        box(-3, 3, -3, 3, H - 2, H, WHITE)
    }
  }
  return new Float32Array(o.a)
}

/** A recorded point of a flown track (subset of flightLogProfile's FlownPoint). */
export interface Flown3dPoint { lat: number; lng: number; altFt: number; trkDeg: number; spdKts: number; elapsedMs: number; gapBefore?: boolean }

/**
 * A flown track as 3D path pieces at its recorded altitudes, split at recording gaps and at points without
 * altitude, thinned to at most `maxPoints` in all (every n-th point; the last of each piece kept).
 */
export function flownPath3d(points: readonly Flown3dPoint[], maxPoints = 3000): Path3dPoint[][] {
  const usable = points.filter((p) => Number.isFinite(p.altFt)).length
  const step = Math.max(1, Math.ceil(usable / maxPoints))
  const pieces: Path3dPoint[][] = []
  let cur: Path3dPoint[] = []
  let k = 0
  const close = () => { if (cur.length >= 2) pieces.push(cur); cur = [] }
  points.forEach((p, i) => {
    if (!Number.isFinite(p.altFt)) { close(); return }
    if (p.gapBefore) close()
    const last = i === points.length - 1 || !!points[i + 1]?.gapBefore || !Number.isFinite(points[i + 1]?.altFt ?? NaN)
    if (k++ % step === 0 || last || cur.length === 0) cur.push({ lng: p.lng, lat: p.lat, altM: p.altFt * FT_TO_M, at: p.elapsedMs })
  })
  close()
  return pieces
}

/** Position of a flown track at `tMs` after its first point (linear between recorded points; holds across gaps). */
export function flownAtTime(points: readonly Flown3dPoint[], tMs: number): { lng: number; lat: number; altFt: number; trackDeg: number; speedKts: number } | null {
  if (points.length === 0) return null
  let lo = 0, hi = points.length - 1
  if (tMs <= points[0]!.elapsedMs) hi = 0
  else if (tMs >= points[hi]!.elapsedMs) lo = hi
  else while (hi - lo > 1) { const m = (lo + hi) >> 1; if (points[m]!.elapsedMs <= tMs) lo = m; else hi = m }
  const a = points[lo]!, b = points[hi]!
  const f = b.elapsedMs > a.elapsedMs && !b.gapBefore ? (tMs - a.elapsedMs) / (b.elapsedMs - a.elapsedMs) : 0
  const alt = Number.isFinite(a.altFt) && Number.isFinite(b.altFt) ? a.altFt + (b.altFt - a.altFt) * f : Number.isFinite(a.altFt) ? a.altFt : b.altFt
  return {
    lng: a.lng + (b.lng - a.lng) * f,
    lat: a.lat + (b.lat - a.lat) * f,
    altFt: alt,
    trackDeg: (a.trkDeg + headingDelta(a.trkDeg, b.trkDeg) * f + 360) % 360,
    speedKts: a.spdKts + (b.spdKts - a.spdKts) * f,
  }
}
