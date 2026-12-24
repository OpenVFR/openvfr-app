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
import type { NotamItem, NotamWindow } from './fetchNotam'
import { fetchAerodromeNotamsState, type AerodromeNotamState } from './notamAvailability'
import { flightFetchWindow, flightWindow, fmtUtcDay, periodKey } from './notamPeriod'
import { fmtUtcClock } from './notamValidity'

export interface PlannedPeriod {
  /** The flight with its margins: what is shown. */
  window: NotamWindow
  /** What is asked for (whole hours, so a small change of the times does not ask again). */
  fetch: NotamWindow
}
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

const MIN = 60_000

/** The period of a flight, to the minute; null without planned times. */
export function plannedPeriod(etaMs: readonly number[] | null): PlannedPeriod | null {
  if (!etaMs || etaMs.length < 2) return null
  const w = flightWindow(etaMs)
  return { window: { fromMs: Math.floor(w.fromMs / MIN) * MIN, toMs: Math.ceil(w.toMs / MIN) * MIN }, fetch: flightFetchWindow(etaMs) }
}

/** Without a planned flight the choice of "now" is forgotten: the next plan shows its own time again. */
export function setPlannedPeriod(p: PlannedPeriod | null): void {
  const key = (x: PlannedPeriod | null) => (x ? `${periodKey(x.window)}|${periodKey(x.fetch)}` : '')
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

/** NOTAMs whose dates touch the window. An unreadable date never leaves one out. Schedules are not looked at. */
export function notamsValidDuring<T extends Pick<NotamItem, 'effective' | 'expires'>>(notams: readonly T[], w: NotamWindow): T[] {
  return notams.filter(n => !(n.effective && Date.parse(n.effective) >= w.toMs) && !(n.expires && Date.parse(n.expires) <= w.fromMs))
}

/** How far ahead an aerodrome's card looks for its own NOTAMs: "Closed from ..." needs those that have not started. */
const CARD_AHEAD_MS = 24 * 3_600_000

export interface CardNotams {
  /** In force now or starting within 24 hours: the closure line and the ATC hints, which are about now. */
  now: AerodromeNotamState
  /** The list to show: `now`, or the NOTAMs of the planned period. */
  shown: AerodromeNotamState
}

/** An aerodrome's own NOTAMs for its card. Throws like fetchAerodromeNotamsState (aborted, no ICAO code). */
export async function fetchCardNotams(
  icao: string | null | undefined, period: PlannedPeriod | null,
  baseUrl = '', signal?: AbortSignal, headers?: Record<string, string>,
): Promise<CardNotams> {
  const nowMs = Date.now()
  const get = (window: NotamWindow, key: string, orNow = false) =>
    fetchAerodromeNotamsState(icao, baseUrl, signal, headers, Date.now, { window, key, orNow })
  const [now, planned] = await Promise.all([
    get({ fromMs: nowMs, toMs: nowMs + CARD_AHEAD_MS }, 'card', true),
    period ? get(period.fetch, periodKey(period.fetch)) : null,
  ])
  return { now, shown: planned && period ? { ...planned, notams: notamsValidDuring(planned.notams, period.window) } : now }
}
