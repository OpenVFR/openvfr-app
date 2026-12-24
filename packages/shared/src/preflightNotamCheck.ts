/**
 * preflightNotamCheck -- what the pre-flight check on web and native decides
 * about its NOTAM part: the times it looks at, whether it is still loading,
 * and what the card says about it. Pure; the apps supply the lists.
 */
import type { NotamWindow } from './fetchNotam'
import { fmtListAge, type NotamAvailability } from './notamAvailability'
import { NOTAM_MAP_HORIZON_MS } from './notamMapLayers'
import { notamPeriodText, plannedPeriod, soonWindow, type PlannedPeriod } from './notamPeriod'
import type { ClosureCheck, ClosureFlight } from './routeClosures'
import { routeEtasMs } from './routeEtas'
import type { LegOverride, RouteWaypoint } from './types'

export interface PlannedTimes {
  /** Time over each point (routeEtasMs); null without a planned flight. */
  etaMs: number[] | null
  period: PlannedPeriod | null
  /** What the closure check goes by: the planned times, or a departure at any time in the next 3 hours. */
  flight: ClosureFlight | null
  /** The time restricted areas are checked for. */
  areaWindow: NotamWindow
}

/** The planned flight's times while its takeoff is ahead (`ahead`), else those of a flight that leaves within 3 hours from `nowMs`. */
export function plannedTimes(i: {
  takeoffMs: number | null
  ahead: boolean
  nowMs: number
  waypoints: readonly RouteWaypoint[]
  legOverrides: readonly LegOverride[]
  aircraft?: { cruiseAltFt?: number; cruiseIas?: number } | null
  legWinds?: readonly ({ dirDeg: number; speedKts: number } | null)[]
}): PlannedTimes {
  const planned = i.ahead && i.takeoffMs !== null
  if (i.waypoints.length < 2) return { etaMs: null, period: null, flight: null, areaWindow: soonWindow(i.nowMs) }
  const etaMs = routeEtasMs({ ...i, depMs: planned ? i.takeoffMs! : i.nowMs })
  if (planned) return { etaMs, period: plannedPeriod(etaMs), flight: { etaMs }, areaWindow: plannedPeriod(etaMs)!.window }
  return {
    etaMs: null, period: null, flight: { etaMs, leavesWithinMs: NOTAM_MAP_HORIZON_MS },
    areaWindow: { fromMs: i.nowMs, toMs: etaMs[etaMs.length - 1]! + NOTAM_MAP_HORIZON_MS },
  }
}

export interface NotamCheckStatus {
  /** A list is still on its way: the check is not finished. */
  pending: boolean
  /** Which time the NOTAMs were checked for (left out when closures were not all checked: a warning says so), and the age of
   *  an old list of restricted areas. Null when there is nothing to say. */
  periodText: string | null
  /** Why the restricted areas were not checked (PreflightUnavailable.notams). */
  notams?: string
  /** The server cannot look at the planned time (PreflightUnavailable.notamWindow). */
  notamWindow?: true
}

export function notamCheckStatus(i: {
  signedIn: boolean
  /** The lists are being asked for (signed in, a route, on screen). */
  enabled: boolean
  regional: NotamAvailability & { failed: boolean }
  /** How many aerodromes the closure check covers, and its input once loaded. */
  closureCount: number
  closures: readonly ClosureCheck[] | undefined
  /** Route ends and fuel stops that have no NOTAM lookup (closureGaps). */
  noLookup?: readonly string[]
  period: PlannedPeriod | null
  takeoffMs: number | null
  /** The server only knows the NOTAMs in force now (notamsOnlyForNow() in fetchNotam). */
  nowOnly: boolean
  nowMs?: number
}): NotamCheckStatus {
  if (!i.signedIn) return { pending: false, periodText: null, notams: 'Sign in to check restricted areas and aerodrome closures by NOTAM.' }
  const nowMs = i.nowMs ?? Date.now()
  const noWindow = i.nowOnly
  const closuresPending = i.closureCount > 0 && !i.closures
  const pending = i.enabled && (closuresPending || (i.regional.fetchedAt === null && !i.regional.failed))
  const status: NotamCheckStatus = { pending, periodText: null }
  if (noWindow && i.period) status.notamWindow = true
  if (i.regional.failed) {
    status.notams = noWindow && i.period
      ? 'This server can only look up NOTAMs in force now, so restricted areas created by NOTAM were not checked for your planned flight.'
      : 'The NOTAM service could not be reached, so restricted areas created by NOTAM were not checked.'
  }
  const closuresCurrent = !closuresPending && !i.closures?.some(c => c.notams === null || c.staleFromMs !== undefined)
  if (i.enabled && !pending) {
    const loaded = i.regional.fetchedAt !== null
    const texts = [
      loaded && closuresCurrent && notamPeriodText(i.period && i.period.window, i.takeoffMs, nowMs, noWindow),
      !!i.noLookup?.length && `Closures not checked at ${i.noLookup.join(', ')}: no ICAO code, so no NOTAMs to look up.`,
      loaded && i.regional.unavailable && `The NOTAM service could not be reached: restricted areas were checked with the list from ${fmtListAge(i.regional.fetchedAt!, nowMs)}.`,
    ].filter(Boolean)
    status.periodText = texts.length > 0 ? texts.join(' ') : null
  }
  return status
}
