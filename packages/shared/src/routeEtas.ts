/** routeEtas -- when the aircraft is over each point of a route. One implementation for the server briefing and the apps' pre-flight check. */
import { iasToTas } from './airspeed'
import { bearingDeg, distanceNm, groundSpeedKts } from './routeCalc'
import type { LegOverride, RouteWaypoint } from './types'

/** Ground time assumed at a fuel stop (same as the fuel-stop search). */
export const STOP_GROUND_MIN = 30

/** Planned altitude and true airspeed of a leg: leg override, aircraft, else 3500 ft / 100 kt. */
export function legAltTas(
  o: LegOverride | undefined, aircraft: { cruiseAltFt?: number; cruiseIas?: number } | null | undefined,
): { altFt: number; tasKts: number } {
  const altFt = o?.altFt ?? (aircraft?.cruiseAltFt || 3500)
  const ias = o?.speedKts ?? aircraft?.cruiseIas
  return { altFt, tasKts: ias && ias > 0 ? iasToTas(ias, altFt) : 100 }
}

/** Where, how high and when to ask for the forecast wind of each leg: its midpoint, in still air, with the ground time at fuel stops. */
export function legWindQueries(
  waypoints: readonly RouteWaypoint[], legOverrides: readonly LegOverride[],
  aircraft: { cruiseAltFt?: number; cruiseIas?: number } | null | undefined, depMs: number,
): { lat: number; lng: number; altFt: number; at: Date }[] {
  let cumMin = 0
  return waypoints.slice(0, -1).map((a, i) => {
    const b = waypoints[i + 1]!
    const { altFt, tasKts } = legAltTas(legOverrides[i], aircraft)
    const min = (distanceNm(a, b) / tasKts) * 60
    const q = { lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2, altFt, at: new Date(depMs + (cumMin + min / 2) * 60_000) }
    cumMin += min + (b.fuelStop ? STOP_GROUND_MIN : 0)
    return q
  })
}

/** Arrival time (epoch ms) at each waypoint; [0] is the departure. A leg without a wind is flown in still air. */
export function routeEtasMs(opts: {
  waypoints: readonly RouteWaypoint[]
  legOverrides: readonly LegOverride[]
  aircraft?: { cruiseAltFt?: number; cruiseIas?: number } | null
  legWinds?: readonly ({ dirDeg: number; speedKts: number } | null)[]
  depMs: number
}): number[] {
  const { waypoints, legOverrides, aircraft, legWinds, depMs } = opts
  const eta = [depMs]
  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i]!, b = waypoints[i + 1]!
    const gs = groundSpeedKts(legAltTas(legOverrides[i], aircraft).tasKts, bearingDeg(a, b), legWinds?.[i] ?? null)
    eta.push(eta[i]! + (distanceNm(a, b) / gs) * 3_600_000 + (a.fuelStop && i > 0 ? STOP_GROUND_MIN * 60_000 : 0))
  }
  return eta
}
