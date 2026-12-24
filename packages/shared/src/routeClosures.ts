/**
 * routeClosures -- the aerodromes a planned route depends on (departure,
 * fuel stops, destination, alternate) and their own NOTAMs, for the
 * pre-flight check "is any of them closed?".
 *
 * An aerodrome whose NOTAMs could not be loaded is `null`, never an empty
 * list: the check then says it did not run for that aerodrome.
 */
import type { NotamItem } from './fetchNotam'
import { fetchAerodromeNotamsState } from './notamAvailability'
import { NOTAM_MAP_HORIZON_MS } from './notamMapLayers'
import { distanceNm, landingPoints } from './routeCalc'
import type { RouteWaypoint } from './types'

/** How far ahead of now a closure is looked for: the same window as the NOTAM restricted areas. */
export const CLOSURE_HORIZON_H = NOTAM_MAP_HORIZON_MS / 3_600_000

export type ClosureRole = 'departure' | 'fuel stop' | 'destination' | 'alternate'

export interface ClosurePoint {
  icao:  string
  /** More than one when the route uses the aerodrome twice (a round trip). */
  roles: ClosureRole[]
  lat:   number
  lon:   number
  /** NM along the route; absent for the alternate, which is not on it. */
  focusNm?: number
}

/** A point with its NOTAMs (null = could not be loaded) and, when known, the time the aircraft is there. */
export interface ClosureCheck extends ClosurePoint {
  notams:  readonly NotamItem[] | null
  /** Default: from now to CLOSURE_HORIZON_H ahead. */
  window?: { fromMs: number; toMs: number }
}

/** NOTAMs per ICAO code; null = could not be loaded. */
export type NotamsByIcao = Readonly<Record<string, readonly NotamItem[] | null>>

/** Only these have a NOTAM lookup: a strip without an ICAO code has none. */
const ICAO = /^[A-Z]{4}$/

/** Distance along the route to waypoint `index`, NM. */
export function routeNmAt(waypoints: readonly RouteWaypoint[], index: number): number {
  let nm = 0
  for (let i = 0; i < index; i++) nm += distanceNm(waypoints[i]!, waypoints[i + 1]!)
  return nm
}

export function closurePoints(
  waypoints: readonly RouteWaypoint[],
  alternate?: { icao: string; lat: number; lng: number } | null,
): ClosurePoint[] {
  if (waypoints.length < 2) return []
  const byIcao = new Map<string, ClosurePoint>()
  for (const p of landingPoints(waypoints)) {
    const icao = p.name.trim().toUpperCase()
    if (!ICAO.test(icao)) continue
    const known = byIcao.get(icao)
    if (known) { if (!known.roles.includes(p.role)) known.roles.push(p.role); continue }
    const w = waypoints[p.index]!
    byIcao.set(icao, { icao, roles: [p.role], lat: w.lat, lon: w.lng, focusNm: routeNmAt(waypoints, p.index) })
  }
  const alt = alternate?.icao.trim().toUpperCase()
  if (alternate && alt && ICAO.test(alt)) {
    const known = byIcao.get(alt)
    if (known) known.roles.push('alternate')
    else byIcao.set(alt, { icao: alt, roles: ['alternate'], lat: alternate.lat, lon: alternate.lng })
  }
  return [...byIcao.values()]
}

/** Each aerodrome's NOTAMs, including those that start within the horizon. Throws when none could be loaded, so the poller asks again. */
export async function fetchClosureNotams(
  icaos: readonly string[], baseUrl = '', headers?: Record<string, string>,
): Promise<NotamsByIcao> {
  const states = await Promise.all(icaos.map(i => fetchAerodromeNotamsState(i, baseUrl, undefined, headers, Date.now, CLOSURE_HORIZON_H)))
  const loaded = states.map(s => (s.fetchedAt === null ? null : s.notams))
  if (loaded.length > 0 && loaded.every(n => n === null)) throw new Error('Aerodrome NOTAMs unavailable')
  return Object.fromEntries(icaos.map((icao, i) => [icao, loaded[i]!]))
}
