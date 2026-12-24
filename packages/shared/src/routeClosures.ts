/**
 * routeClosures -- the aerodromes a planned route depends on (departure,
 * fuel stops, destination, alternate) and their own NOTAMs, for the
 * pre-flight check "is any of them closed?".
 *
 * An aerodrome whose NOTAMs could not be loaded is `null`, never an empty
 * list: the check then says it did not run for that aerodrome.
 */
import type { NotamItem, NotamWindow } from './fetchNotam'
import { fetchAerodromeNotamsState } from './notamAvailability'
import { ALTERNATE_HOLD_MS, ARRIVAL_MARGIN_MS, NOTAM_MARGIN_MS, periodKey, periodWindow } from './notamPeriod'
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
  /** Default: from now to 3 h ahead. */
  window?: NotamWindow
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
  waypoints: readonly RouteWaypoint[],
  alternate: { icao: string; lat: number; lng: number } | null | undefined,
  notams: NotamsByIcao,
  etaMs: readonly number[] | null,
): ClosureCheck[] {
  const points = closurePoints(waypoints, alternate).map(p => ({ ...p, notams: notams[p.icao] ?? null }))
  if (!etaMs) return points
  const uses: { icao: string; role: ClosureRole; index: number }[] = [
    ...landingPoints(waypoints).map(p => ({ icao: p.name, role: p.role as ClosureRole, index: p.index })),
    ...(alternate ? [{ icao: alternate.icao, role: 'alternate' as const, index: -1 }] : []),
  ]
  return uses.flatMap(u => {
    const p = points.find(x => x.icao === u.icao.trim().toUpperCase())
    if (!p) return []
    const { focusNm: _, ...rest } = p
    const onRoute = u.index >= 0
    return [{
      ...rest, roles: [u.role], window: timeAtPoint(u.role, onRoute ? etaMs[u.index]! : etaMs[etaMs.length - 1]!),
      ...(onRoute ? { focusNm: routeNmAt(waypoints, u.index) } : {}),
    }]
  })
}

/** Each aerodrome's NOTAMs for the planned time (null = now to 3 h ahead). Throws when none could be loaded, so the poller asks again. */
export async function fetchClosureNotams(
  icaos: readonly string[], planned: NotamWindow | null, baseUrl = '', headers?: Record<string, string>,
): Promise<NotamsByIcao> {
  const period = { window: periodWindow(planned), key: periodKey(planned) }
  const states = await Promise.all(icaos.map(i => fetchAerodromeNotamsState(i, baseUrl, undefined, headers, Date.now, period)))
  const loaded = states.map(s => (s.fetchedAt === null ? null : s.notams))
  if (loaded.length > 0 && loaded.every(n => n === null)) throw new Error('Aerodrome NOTAMs unavailable')
  return Object.fromEntries(icaos.map((icao, i) => [icao, loaded[i]!]))
}
