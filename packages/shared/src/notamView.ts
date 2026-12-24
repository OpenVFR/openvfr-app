/**
 * notamView -- which time the NOTAMs on the map, in the lists and in the
 * printed briefing are for: now, or the planned flight.
 *
 * One value per app, set by the map screen (it knows the route, the planned
 * takeoff and whether the aircraft is flying) and read by every NOTAM view.
 * While a takeoff time is set and ahead the planned flight is shown, always
 * labelled with its period, and the pilot can switch to "now". In flight, and
 * once the takeoff time has passed, it is always now. Alerts never read it.
 */
import type { NotamWindow } from './fetchNotam'
import { fetchAerodromeNotamsState, fmtListAge, type AerodromeNotamState, type NotamAvailability } from './notamAvailability'
import { listTime, TIME_NOW, type NotamTime, type PlannedPeriod } from './notamPeriod'
import { fmtUtcClock, fmtUtcDay, notamsValidDuring } from './notamValidity'

export interface NotamView {
  planned: PlannedPeriod | null
  /** The pilot chose "now" although a planned flight is known. */
  showNow: boolean
}

let view: NotamView = { planned: null, showNow: false }
const listeners = new Set<() => void>()
const set = (v: NotamView) => { view = v; listeners.forEach(l => l()) }

export const getNotamView = (): NotamView => view
export function subscribeNotamView(l: () => void): () => void {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

/** Without a planned flight the choice of "now" is forgotten: the next plan shows its own time again. */
export function setPlannedPeriod(p: PlannedPeriod | null): void {
  const key = (x: PlannedPeriod | null) => (x ? [x.window, x.fetch].map(w => `${w.fromMs}-${w.toMs}`).join('|') : '')
  if (key(p) === key(view.planned)) return
  set({ planned: p, showNow: p ? view.showNow : false })
}

export function setShowNow(showNow: boolean): void {
  if (view.planned && showNow !== view.showNow) set({ ...view, showNow })
}

/** The planned period being shown, null when the views show now. */
export const shownPeriod = (v: NotamView): PlannedPeriod | null => (v.showNow ? null : v.planned)

/** "Fri 25 Dec 09:00-12:39Z" (with the second day when it ends on another one). */
export function periodLabel(w: NotamWindow): string {
  const clock = (ms: number) => fmtUtcClock(ms).slice(0, 5)
  const end = fmtUtcDay(w.toMs) === fmtUtcDay(w.fromMs) ? '' : `${fmtUtcDay(w.toMs)} `
  return `${fmtUtcDay(w.fromMs)} ${clock(w.fromMs)}–${end}${clock(w.toMs)}Z`
}

/** State of the list drawn, for the label on the map. */
export type NotamListStatus = 'ok' | 'loading' | 'unavailable'
export const notamListStatus = (a: NotamAvailability): NotamListStatus => (a.unavailable ? 'unavailable' : a.fetchedAt === null ? 'loading' : 'ok')

/** The label on the map while a planned flight is known: "NOTAMs: now", or its period and what is wrong with the list. */
export const notamPillLabel = (v: { planned: PlannedPeriod; showNow: boolean }, status: NotamListStatus): string =>
  (v.showNow ? 'NOTAMs: now' : `NOTAMs: ${periodLabel(v.planned.window)}${status === 'ok' ? '' : ` (${status})`}`)

export interface CardNotams {
  /** In force now or starting within NOTAM_AHEAD_H hours: the closure line and the ATC hints, which are about now. */
  now: AerodromeNotamState
  /** The list to show: `now`, or the NOTAMs of the planned period. */
  shown: AerodromeNotamState
}

/** An aerodrome's own NOTAMs for its card. Throws like fetchAerodromeNotamsState (aborted, no ICAO code). */
export async function fetchCardNotams(
  icao: string | null | undefined, period: PlannedPeriod | null,
  baseUrl = '', signal?: AbortSignal, headers?: Record<string, string>,
): Promise<CardNotams> {
  const get = (time: NotamTime) => fetchAerodromeNotamsState(icao, baseUrl, { signal, headers, time })
  const [now, planned] = await Promise.all([get(TIME_NOW), period ? get(listTime(period)) : null])
  return { now, shown: planned && period ? { ...planned, notams: notamsValidDuring(planned.notams, period.window) } : now }
}

/**
 * What the card must say when the list it shows is fine but the one for now is
 * not: the closure line and ATC hints about now are then missing or old. Null
 * when the list shown has the same problem (it carries its own notice).
 */
export function nowNotamsNote({ now, shown }: CardNotams, nowMs: number = Date.now()): string | null {
  if (!now.unavailable || shown.unavailable) return null
  return now.fetchedAt === null
    ? 'NOTAMs in force now could not be loaded: a closure now is not shown here.'
    : `NOTAMs in force now could not be refreshed: closures now are from ${fmtListAge(now.fetchedAt, nowMs)}.`
}
