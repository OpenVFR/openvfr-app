/**
 * lookaheadTerrain — keeps the look-ahead profile's ground line on screen
 * while the next one loads.
 *
 * In flight without a planned route, the vertical profile follows a
 * two-point route from the aircraft along its track, rebuilt every few
 * seconds. Each rebuild used to blank the ground line until the new terrain
 * arrived (and, on a slow link, the next rebuild could come first, so the
 * ground never showed). When the new route only slid forward along the same
 * line, the previous terrain already covers most of it: shift it by the
 * distance flown and keep showing it until the fresh samples arrive.
 *
 * Only for a continuation of the same line: after a turn, or a jump, the old
 * samples describe ground the aircraft is not heading over, and none is
 * better than wrong.
 */

import { bearingDeg, distanceNm } from './routeCalc'
import type { RouteWaypoint } from './types'
import { coordinateAlongRouteNm, distanceAlongRouteNm, type TerrainPoint } from './virtualRadarCalc'

/** Largest track change for which the old samples still lie on the new line. */
export const CARRY_MAX_TRACK_DIFF_DEG = 3
/** Largest sideways offset of the new start from the old line. */
export const CARRY_MAX_OFFSET_NM = 0.3

/**
 * The previous look-ahead terrain re-based onto `next` (distances measured
 * from next's start; samples behind it dropped), or null when `next` is not
 * a forward continuation of `prev` on (nearly) the same line.
 */
export function carryLookaheadTerrain(
  prev: readonly RouteWaypoint[],
  prevPts: readonly TerrainPoint[],
  next: readonly RouteWaypoint[],
): TerrainPoint[] | null {
  if (prev.length !== 2 || next.length !== 2 || prevPts.length < 2) return null
  const [a, b] = prev as [RouteWaypoint, RouteWaypoint]
  const [c, d] = next as [RouteWaypoint, RouteWaypoint]
  const trackPrev = bearingDeg(a, b)
  const trackNext = bearingDeg(c, d)
  const dTrack = Math.abs(((trackNext - trackPrev + 540) % 360) - 180)
  if (dTrack > CARRY_MAX_TRACK_DIFF_DEG) return null
  // Where the new start lies relative to the old line.
  const dist = distanceNm(a, c)
  if (dist < 1e-6) return prevPts.map((p) => ({ ...p }))
  const rel = ((bearingDeg(a, c) - trackPrev) * Math.PI) / 180
  const along = dist * Math.cos(rel)
  const cross = Math.abs(dist * Math.sin(rel))
  if (along < 0 || cross > CARRY_MAX_OFFSET_NM) return null
  const i = prevPts.findIndex((p) => p.distNm >= along)
  if (i < 0) return null
  // A gap stays a gap (noData): shifted, it is still ground nobody measured.
  const kept: TerrainPoint[] = prevPts.slice(i).map((p) => ({ distNm: Math.round((p.distNm - along) * 100) / 100, elevFt: p.elevFt, ...(p.noData ? { noData: true as const } : {}) }))
  // Ground under the new start, interpolated between the samples either side of it.
  if (i > 0 && kept[0]!.distNm > 0) {
    const p0 = prevPts[i - 1]!, p1 = prevPts[i]!
    const f = (along - p0.distNm) / Math.max(1e-9, p1.distNm - p0.distNm)
    kept.unshift({ distNm: 0, elevFt: Math.round(p0.elevFt + f * (p1.elevFt - p0.elevFt)), ...(p0.noData || p1.noData ? { noData: true as const } : {}) })
  }
  // A sliver at the start is not worth showing as "the ground ahead".
  return withUnknownEnd(kept, distanceNm(c, d))
}

/** `kept` (from distance 0) followed by unknown ground up to `totalNm`: what the old samples do not reach is not more of
 *  the last height, and it stays that way for minutes when no new samples arrive (no connection). null when they reach
 *  less than half way: a sliver at the start is not worth showing as "the ground ahead". */
function withUnknownEnd(kept: TerrainPoint[], totalNm: number): TerrainPoint[] | null {
  const last = kept[kept.length - 1]
  if (!last || kept.length < 2 || last.distNm < 0.5 * totalNm) return null
  // 0 ft, not the last height: an MSA must not be built on ground nobody measured. The terrain grid fills these in where it
  // has them (resolveTerrainGaps); elsewhere the MSA is unknown (computeMsaProfile).
  const gap = (nm: number): TerrainPoint => ({ distNm: Math.round(nm * 100) / 100, elevFt: 0, noData: true })
  const out = [...kept]
  for (let nm = last.distNm + 1; nm < totalNm - 0.5; nm++) out.push(gap(nm))
  if (totalNm - last.distNm > 0.5) out.push(gap(totalNm))
  return out
}

/**
 * The same for the route ahead (any number of waypoints; its start moves with the aircraft and its end with the
 * horizon): the previous samples shifted by the distance flown, as far as both paths run over the same ground.
 */
export function carryRouteTerrain(
  prev: readonly RouteWaypoint[], prevPts: readonly TerrainPoint[], next: readonly RouteWaypoint[],
): TerrainPoint[] | null {
  if (prev.length < 2 || next.length < 2 || prevPts.length < 2) return null
  const a = [...prev], b = [...next]
  const flown = distanceAlongRouteNm(a, next[0]!, 0)
  const lengthOf = (r: RouteWaypoint[]) => r.reduce((nm, w, i) => (i === 0 ? 0 : nm + distanceNm(r[i - 1]!, w)), 0)
  const total = lengthOf(b)
  const same = (nm: number) => distanceNm(coordinateAlongRouteNm(a, flown + nm), coordinateAlongRouteNm(b, nm)) <= CARRY_MAX_OFFSET_NM
  if (!same(0)) return null
  const at = (nm: number): TerrainPoint | null => {
    const i = prevPts.findIndex((p) => p.distNm >= nm - 0.005)
    if (i < 0) return null
    const p1 = prevPts[i]!, p0 = prevPts[i - 1] ?? p1
    const f = p1.distNm > p0.distNm ? Math.min(1, Math.max(0, (nm - p0.distNm) / (p1.distNm - p0.distNm))) : 1
    const noData = f <= 0 ? p0.noData : f >= 1 ? p1.noData : p0.noData || p1.noData
    return { distNm: Math.round((nm - flown) * 100) / 100, elevFt: Math.round(p0.elevFt + f * (p1.elevFt - p0.elevFt)), ...(noData ? { noData: true as const } : {}) }
  }
  const kept: TerrainPoint[] = []
  for (const nm of [flown, ...prevPts.map((p) => p.distNm).filter((d) => d > flown + 0.01)]) {
    const p = nm - flown <= total + 0.01 && same(nm - flown) ? at(nm) : null
    if (!p) break
    kept.push(p)
  }
  return withUnknownEnd(kept, total)
}
