/**
 * daylight -- take-offs and landings of a planned route outside sunrise to
 * sunset. Night (SERA) starts at the end of evening civil twilight, so a
 * landing shortly after sunset is said to be in twilight, not at night.
 */
import { fmtUtcClock } from './notamValidity'
import { landingPoints } from './routeCalc'
import { sunriseSunset, CIVIL_ZENITH_DEG } from './sunCalc'
import type { RouteWaypoint } from './types'

const DAY_MS = 86_400_000

export interface OutsideDaylight {
  /** Which end of the day it is nearest to; 'no-sunrise' = the sun does not rise there that day (`eventMs` is then the time itself). */
  event: 'sunrise' | 'sunset' | 'no-sunrise'
  eventMs: number
  /** Civil dawn / dusk belonging to the event; null when the twilight lasts all night. */
  civilMs: number | null
  night: boolean
}

export interface DaylightIssue extends OutsideDaylight {
  name: string
  role: 'departure' | 'fuel stop' | 'destination'
  /** Index of its waypoint. */
  index: number
  atMs: number
}

/** Null by day, also where the sun does not set that day. */
export function outsideDaylight(lat: number, lng: number, atMs: number): OutsideDaylight | null {
  const today = sunriseSunset(lat, lng, new Date(atMs))
  if (today.polar === 'night') {
    const dawn = sunriseSunset(lat, lng, new Date(atMs), CIVIL_ZENITH_DEG)
    const twilight = !!dawn.rise && !!dawn.set && atMs >= dawn.rise.getTime() && atMs <= dawn.set.getTime()
    return { event: 'no-sunrise', eventMs: atMs, civilMs: twilight ? dawn.set!.getTime() : null, night: !twilight }
  }
  if (!today.rise || !today.set) return null
  let next: { ms: number; civil: number | null } | null = null   // the first sunrise after atMs
  let last: { ms: number; civil: number | null } | null = null   // the last sunset before it
  for (const d of [-1, 0, 1]) {
    const day = new Date(atMs + d * DAY_MS)
    const { rise, set } = sunriseSunset(lat, lng, day)
    if (!rise || !set) continue
    if (atMs >= rise.getTime() && atMs <= set.getTime()) return null
    const civil = sunriseSunset(lat, lng, day, CIVIL_ZENITH_DEG)
    if (rise.getTime() > atMs && (!next || rise.getTime() < next.ms)) next = { ms: rise.getTime(), civil: civil.rise?.getTime() ?? null }
    if (set.getTime() < atMs && (!last || set.getTime() > last.ms)) last = { ms: set.getTime(), civil: civil.set?.getTime() ?? null }
  }
  if (!next && !last) return null
  const evening = !!last && (!next || atMs - last.ms <= next.ms - atMs)
  const e = (evening ? last : next)!
  return {
    event: evening ? 'sunset' : 'sunrise', eventMs: e.ms, civilMs: e.civil,
    night: e.civil !== null && (evening ? atMs > e.civil : atMs < e.civil),
  }
}

/** Take-offs and landings of a route outside daylight, from its times over each point (routeEtasMs). */
export function routeDaylight(waypoints: readonly RouteWaypoint[], etaMs: readonly number[]): DaylightIssue[] {
  return landingPoints(waypoints).flatMap(p => {
    const w = waypoints[p.index]!, atMs = etaMs[p.index]
    const o = atMs === undefined ? null : outsideDaylight(w.lat, w.lng, atMs)
    return o ? [{ ...o, name: p.name, role: p.role, index: p.index, atMs: atMs! }] : []
  })
}

/** "Arrival at ESBB about 15:40Z is after sunset (14:32Z): night VFR rules apply (from 15:15Z)." */
export function daylightText(i: Pick<DaylightIssue, 'name' | 'role' | 'atMs' | 'event' | 'eventMs' | 'civilMs' | 'night'>): string {
  const what = i.role === 'departure' ? `Departure from ${i.name} at` : `${i.role === 'destination' ? 'Arrival' : 'Landing'} at ${i.name} about`
  if (i.event === 'no-sunrise') {
    return `${what} ${fmtUtcClock(i.atMs)}: the sun does not rise there that day. ${i.night ? 'Night VFR rules apply.' : `Civil twilight until ${fmtUtcClock(i.civilMs!)}, then night.`}`
  }
  const evening = i.event === 'sunset'
  const rule = i.night
    ? `night VFR rules apply (${evening ? 'from' : 'until'} ${fmtUtcClock(i.civilMs!)})`
    : i.civilMs === null
      ? 'civil twilight, which lasts all night there'
      : `civil twilight, night ${evening ? 'starts' : 'ends'} at ${fmtUtcClock(i.civilMs)}`
  return `${what} ${fmtUtcClock(i.atMs)} is ${evening ? 'after sunset' : 'before sunrise'} (${fmtUtcClock(i.eventMs)}): ${rule}.`
}
