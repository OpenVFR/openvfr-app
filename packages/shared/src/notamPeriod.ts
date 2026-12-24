/**
 * notamPeriod -- the time the pre-flight NOTAM checks look at: around the
 * planned flight when a takeoff time is set and still ahead, else from now to
 * 3 hours ahead.
 */
import { NotamWindowUnsupportedError, type NotamWindow } from './fetchNotam'
import { NOTAM_MAP_HORIZON_MS } from './notamMapLayers'
import { fmtUtcClock, fmtUtcDay } from './notamValidity'

const HOUR_MS = 3_600_000
/** Checked before and after each time: flights leave late and arrive early. */
export const NOTAM_MARGIN_MS = HOUR_MS
/** Checked after the planned arrival at the destination: a late departure moves the whole flight. */
export const ARRIVAL_MARGIN_MS = 2 * HOUR_MS
/** The alternate is needed from the planned arrival on, for this long. */
export const ALTERNATE_HOLD_MS = 2 * HOUR_MS

/** The planned times count only while the takeoff is ahead. */
export function isPlannedAhead(takeoffMs: number | null | undefined, nowMs: number): boolean {
  return takeoffMs != null && takeoffMs > nowMs
}

/** The flight with its margin, from its times over each point (routeEtasMs). */
export function flightWindow(etaMs: readonly number[]): NotamWindow {
  return { fromMs: etaMs[0]! - NOTAM_MARGIN_MS, toMs: etaMs[etaMs.length - 1]! + ARRIVAL_MARGIN_MS }
}

/**
 * What to ask the server for: everything the checks of this flight can need,
 * out to whole hours so a small change of wind or speed does not ask again.
 */
export function flightFetchWindow(etaMs: readonly number[]): NotamWindow {
  return {
    fromMs: Math.floor((etaMs[0]! - NOTAM_MARGIN_MS) / HOUR_MS) * HOUR_MS,
    toMs: Math.ceil((etaMs[etaMs.length - 1]! + Math.max(ARRIVAL_MARGIN_MS, ALTERNATE_HOLD_MS)) / HOUR_MS) * HOUR_MS,
  }
}

export interface PlannedPeriod {
  /** The flight with its margins: what is shown and checked. */
  window: NotamWindow
  /** What is asked for (whole hours, so a small change of the times does not ask again). */
  fetch: NotamWindow
}

const MIN_MS = 60_000

/** The period of a flight, to the minute; null without planned times. */
export function plannedPeriod(etaMs: readonly number[] | null): PlannedPeriod | null {
  if (!etaMs || etaMs.length < 2) return null
  const w = flightWindow(etaMs)
  return { window: { fromMs: Math.floor(w.fromMs / MIN_MS) * MIN_MS, toMs: Math.ceil(w.toMs / MIN_MS) * MIN_MS }, fetch: flightFetchWindow(etaMs) }
}

/** The time a list is asked for: in force now, now or starting within `aheadMs`, or a planned flight's hours. */
export type NotamTime =
  | { mode: 'now' }
  | { mode: 'soon'; aheadMs: number }
  | { mode: 'planned'; window: NotamWindow }

export const TIME_NOW: NotamTime = { mode: 'now' }
export const TIME_SOON: NotamTime = { mode: 'soon', aheadMs: NOTAM_MAP_HORIZON_MS }
/** What a check asks for: the planned flight, else from now to 3 h ahead. */
export const checkTime = (p: PlannedPeriod | null): NotamTime => (p ? { mode: 'planned', window: p.fetch } : TIME_SOON)

export const soonWindow = (nowMs: number, aheadMs: number = NOTAM_MAP_HORIZON_MS): NotamWindow => ({ fromMs: nowMs, toMs: nowMs + aheadMs })

/** Stable key of a list: one that follows the clock is one and the same list. */
export function timeKey(t: NotamTime): string {
  return t.mode === 'now' ? 'now' : t.mode === 'soon' ? `soon-${t.aheadMs / HOUR_MS}h` : `${t.window.fromMs}-${t.window.toMs}`
}

/**
 * Asks for a list. On a server without windows, "soon" takes the list for now
 * (all such a server can say); a planned time fails, never answered with now.
 */
export function fetchForTime<T>(t: NotamTime, get: (window?: NotamWindow) => Promise<T>): Promise<T> {
  if (t.mode === 'now') return get()
  if (t.mode === 'planned') return get(t.window)
  return get(soonWindow(Date.now(), t.aheadMs)).catch((err: unknown) => {
    if (err instanceof NotamWindowUnsupportedError) return get()
    throw err
  })
}

/** The line on the pre-flight card: which time the NOTAMs were checked for. */
export function notamPeriodText(
  planned: NotamWindow | null, takeoffMs: number | null | undefined, nowMs: number = Date.now(),
  /** The server only knows the NOTAMs in force now (notamWindowsUnsupported). */
  nowOnly = false,
): string {
  if (!planned && nowOnly) return 'NOTAMs in force now were checked. This server cannot look ahead: check again before departure.'
  if (!planned) {
    return `NOTAMs checked from now to ${fmtUtcClock(nowMs + NOTAM_MAP_HORIZON_MS)}: ${takeoffMs != null ? 'your takeoff time has passed' : 'no takeoff time is set'}. Set a takeoff time to check a later flight.`
  }
  const { fromMs, toMs } = planned
  const sameDay = fmtUtcDay(fromMs) === fmtUtcDay(toMs)
  return `NOTAMs checked for ${fmtUtcDay(fromMs)} ${fmtUtcClock(fromMs)} to ${sameDay ? '' : `${fmtUtcDay(toMs)} `}${fmtUtcClock(toMs)}, around your planned flight. New ones can be issued: check again before departure.`
}

const DAY = 24 * HOUR_MS
/** Midnight UTC of the day `ms` falls on. */
export const utcDayStart = (ms: number): number => Math.floor(ms / DAY) * DAY

/** The same UTC time of day `days` later, never before today (a takeoff time left from an earlier day moves to today first). */
export function shiftTakeoffDay(takeoffMs: number, days: number, nowMs: number = Date.now()): number {
  const today = Math.floor(nowMs / DAY)
  const day = Math.floor(takeoffMs / DAY)
  return Math.max(today, day < today ? today + days - 1 : day + days) * DAY + (takeoffMs - day * DAY)
}
