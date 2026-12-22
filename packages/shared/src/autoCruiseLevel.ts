/**
 * Automatic cruise level for a newly created route leg (web MapView.tsx,
 * native MapScreen.tsx, via each app's useAutoCruiseLevel hook).
 *
 * When a leg is appended or inserted, its planned altitude is compared with
 * the highest terrain and obstacle under it plus a clearance. If the plan
 * is lower, the leg's altitude is raised to the safe value (rounded up to
 * the next 100 ft) and the user is told. Only new legs are touched: a leg
 * the user has already set, or one whose endpoints merely moved, keeps its
 * altitude. The pre-flight check still reports anything below MSA.
 */

import type { RouteWaypoint } from './types'
import { DEFAULT_MSA_MARGINS, resolveMsaMargins, type MsaMargins } from './msaMargins'

/** Defaults, shared with the Virtual Radar MSA line (msaMargins.ts). */
export const TERRAIN_CLEARANCE_FT = DEFAULT_MSA_MARGINS.terrainClearanceFt
export const OBSTACLE_CLEARANCE_FT = DEFAULT_MSA_MARGINS.obstacleClearanceFt

const roundUp100 = (ft: number) => Math.ceil(ft / 100) * 100

/** Lowest altitude (ft AMSL, multiple of 100) that clears the terrain and
 *  obstacles given. Terrain at or below sea level still needs the terrain
 *  clearance (as the MSA); 0 only without any terrain sample and obstacle. */
export function requiredLegAltFt(
  terrainElevFt: readonly number[],
  obstacleTipFt: readonly number[],
  margins?: Partial<MsaMargins> | null,
): number {
  const m = resolveMsaMargins(margins)
  let maxTerrain = 0
  for (const e of terrainElevFt) if (e > maxTerrain) maxTerrain = e
  let maxObstacle = 0
  for (const t of obstacleTipFt) if (t > maxObstacle) maxObstacle = t
  const forTerrain  = terrainElevFt.length > 0 ? roundUp100(maxTerrain) + m.terrainClearanceFt : 0
  const forObstacle = maxObstacle > 0 ? roundUp100(maxObstacle) + m.obstacleClearanceFt : 0
  return Math.max(forTerrain, forObstacle)
}

/**
 * The terrain elevations of a leg for requiredLegAltFt: each sample's height or its corridor maximum, without the samples
 * nothing is known about (a gap, `noData`, with no corridor value). Their stand-in 0 ft would read as known sea and give a
 * leg with no data the sea clearance; a gap the neighbours filled with a higher value is kept (it is an upper bound).
 */
export function knownLegElevations(
  pts: readonly { elevFt: number; noData?: boolean }[],
  corridorFt: readonly (number | null | undefined)[],
): number[] {
  const out: number[] = []
  pts.forEach((p, i) => {
    const corridor = corridorFt[i]
    if (p.noData && corridor == null && !(p.elevFt > 0)) return
    out.push(Math.max(p.elevFt, corridor ?? 0))
  })
  return out
}

const samePos = (a: RouteWaypoint, b: RouteWaypoint) => a.lat === b.lat && a.lng === b.lng

/** Leg indices created by going from `prev` to `next` through a single
 *  append or insert of one waypoint. Empty for any other change (move,
 *  remove, load, reorder), so only genuinely new legs get a level. */
export function newLegsAfterChange(prev: readonly RouteWaypoint[], next: readonly RouteWaypoint[]): number[] {
  if (next.length !== prev.length + 1 || next.length < 2) return []
  // First index where the lists diverge is where the point went in; the
  // rest of `next` must match the rest of `prev`.
  let k = 0
  while (k < prev.length && samePos(prev[k], next[k])) k++
  for (let i = k; i < prev.length; i++) if (!samePos(prev[i], next[i + 1])) return []
  const legs: number[] = []
  if (k > 0) legs.push(k - 1)
  if (k < next.length - 1) legs.push(k)
  return legs
}

/** Toast text for a raised leg. */
export function autoLevelMessage(fromName: string, toName: string, altFt: number): string {
  return `${fromName} \u2192 ${toName} raised to ${altFt.toLocaleString('en-US')} ft for terrain/obstacle clearance`
}
