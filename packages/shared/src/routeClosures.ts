/**
 * routeClosures -- the aerodromes a planned route depends on (departure,
 * fuel stops, destination, alternate) and their own NOTAMs, for the
 * pre-flight check "is any of them closed?".
 *
 * An aerodrome whose NOTAMs could not be loaded is `null`, never an empty
 * list: the check then says it did not run for that aerodrome.
 */
import type { NotamItem, NotamWindow } from './fetchNotam'
import { fetchAerodromeNotamsState, type AerodromeNotamState } from './notamAvailability'
import { ALTERNATE_HOLD_MS, ARRIVAL_MARGIN_MS, NOTAM_MARGIN_MS, type NotamTime } from './notamPeriod'
import { distanceNm, landingPoints } from './routeCalc'
import { STOP_GROUND_MIN } from './routeEtas'
import type { RouteWaypoint } from './types'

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
  /** The latest request failed: `notams` is the last good list, from this time. Known closures still count, and the check says it is old. */
  staleFromMs?: number
  /** Default: from now to 3 h ahead. */
  window?: NotamWindow
}

/** NOTAMs per ICAO code, each with its age and whether the latest request failed. */
export type NotamsByIcao = Readonly<Record<string, AerodromeNotamState>>

/** Only these have a NOTAM lookup: a strip without an ICAO code has none. */
const ICAO = /^[A-Z]{4}$/

/** Distance along the route to waypoint `index`, NM. */
export function routeNmAt(waypoints: readonly RouteWaypoint[], index: number): number {
  let nm = 0
  for (let i = 0; i < index; i++) nm += distanceNm(waypoints[i]!, waypoints[i + 1]!)
  return nm
}

type Alternate = { icao: string; lat: number; lng: number } | null | undefined

/** One use of an aerodrome by the route. `index` = its waypoint, absent for the alternate. */
interface ClosureUse { icao: string; role: ClosureRole; lat: number; lon: number; index?: number }

function closureUses(waypoints: readonly RouteWaypoint[], alternate: Alternate): ClosureUse[] {
  if (waypoints.length < 2) return []
  const uses: ClosureUse[] = landingPoints(waypoints).map(p => {
    const w = waypoints[p.index]!
    return { icao: p.name, role: p.role, lat: w.lat, lon: w.lng, index: p.index }
  })
  if (alternate) uses.push({ icao: alternate.icao, role: 'alternate', lat: alternate.lat, lon: alternate.lng })
  return uses.map(u => ({ ...u, icao: u.icao.trim().toUpperCase() })).filter(u => ICAO.test(u.icao))
}

const pointOf = (u: ClosureUse, waypoints: readonly RouteWaypoint[]): ClosurePoint => ({
  icao: u.icao, roles: [u.role], lat: u.lat, lon: u.lon,
  ...(u.index !== undefined ? { focusNm: routeNmAt(waypoints, u.index) } : {}),
})

/** The aerodromes of a route, each once with every role it has. */
export function closurePoints(waypoints: readonly RouteWaypoint[], alternate?: Alternate): ClosurePoint[] {
  const byIcao = new Map<string, ClosurePoint>()
  for (const u of closureUses(waypoints, alternate)) {
    const known = byIcao.get(u.icao)
    if (!known) byIcao.set(u.icao, pointOf(u, waypoints))
    else if (!known.roles.includes(u.role)) known.roles.push(u.role)
  }
  return [...byIcao.values()]
}

/** When the aircraft can be at a point used as `role`, with a margin. */
export function timeAtPoint(role: ClosureRole, atMs: number): NotamWindow {
  if (role === 'alternate') return { fromMs: atMs, toMs: atMs + ALTERNATE_HOLD_MS }
  const stay = role === 'fuel stop' ? STOP_GROUND_MIN * 60_000 : 0
  return { fromMs: atMs - NOTAM_MARGIN_MS, toMs: atMs + stay + (role === 'destination' ? ARRIVAL_MARGIN_MS : NOTAM_MARGIN_MS) }
}

/**
 * The closure checks of a route. With planned times (`etaMs`, routeEtasMs)
 * every use of an aerodrome is checked for its own time: a field closed at
 * midday is no problem for a round trip that leaves before and returns after.
 */
export function closureChecks(
  waypoints: readonly RouteWaypoint[], alternate: Alternate, notams: NotamsByIcao, etaMs: readonly number[] | null,
): ClosureCheck[] {
  const withNotams = (p: ClosurePoint): ClosureCheck => {
    const s = notams[p.icao]
    if (!s || s.fetchedAt === null) return { ...p, notams: null }
    return { ...p, notams: s.notams, ...(s.unavailable ? { staleFromMs: s.fetchedAt } : {}) }
  }
  if (!etaMs) return closurePoints(waypoints, alternate).map(withNotams)
  return closureUses(waypoints, alternate).map(u => ({
    ...withNotams(pointOf(u, waypoints)),
    // The alternate is needed from the planned arrival on.
    window: timeAtPoint(u.role, etaMs[u.index ?? etaMs.length - 1]!),
  }))
}

/** No aerodrome could be asked: `notams` has the last good lists, marked unavailable. Thrown so the poller does not count it as an answer. */
export class ClosureNotamsUnavailableError extends Error {
  constructor(readonly notams: NotamsByIcao) { super('Aerodrome NOTAMs unavailable') }
}

/** Each aerodrome's NOTAMs for a time (checkTime). One that failed keeps its last good list, marked unavailable. */
export async function fetchClosureNotams(
  icaos: readonly string[], time: NotamTime, baseUrl = '', headers?: Record<string, string>,
): Promise<NotamsByIcao> {
  const states = await Promise.all(icaos.map(i => fetchAerodromeNotamsState(i, baseUrl, { headers, time })))
  const byIcao = Object.fromEntries(icaos.map((icao, i) => [icao, states[i]!]))
  if (states.length > 0 && states.every(s => s.unavailable)) throw new ClosureNotamsUnavailableError(byIcao)
  return byIcao
}

/** What a failed request leaves: the last good lists (from the error, else the answer held before), all marked unavailable. */
export function closureNotamsAfterError(err: unknown, icaos: readonly string[], held: NotamsByIcao | null): NotamsByIcao {
  if (err instanceof ClosureNotamsUnavailableError) return err.notams
  return Object.fromEntries(icaos.map(i => [i, { notams: [], fetchedAt: null, ...held?.[i], unavailable: true }]))
}
