/**
 * notamPeriod -- the time the pre-flight NOTAM checks look at: around the
 * planned flight when a takeoff time is set and still ahead, else from now to
 * 3 hours ahead.
 */
import type { NotamWindow } from './fetchNotam'
import { NOTAM_MAP_HORIZON_MS } from './notamMapLayers'
import { fmtUtcClock } from './notamValidity'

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

/** `planned`, or (null) the window that follows the clock. */
export function periodWindow(planned: NotamWindow | null, nowMs: number = Date.now()): NotamWindow {
  return planned ?? { fromMs: nowMs, toMs: nowMs + NOTAM_MAP_HORIZON_MS }
}

/** Stable key: the window that follows the clock is one and the same list. */
export function periodKey(planned: NotamWindow | null): string {
  return planned ? `${planned.fromMs}-${planned.toMs}` : 'soon'
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Fri 25 Dec" (UTC). */
export function fmtUtcDay(ms: number): string {
  const d = new Date(ms)
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
}

/** The line on the pre-flight card: which time the NOTAMs were checked for. */
export function notamPeriodText(planned: NotamWindow | null, takeoffMs: number | null | undefined, nowMs: number = Date.now()): string {
  if (!planned) {
    return `NOTAMs checked from now to ${fmtUtcClock(nowMs + NOTAM_MAP_HORIZON_MS)}: ${takeoffMs != null ? 'your takeoff time has passed' : 'no takeoff time is set'}. Set a takeoff time to check a later flight.`
  }
  const { fromMs, toMs } = planned
  const sameDay = fmtUtcDay(fromMs) === fmtUtcDay(toMs)
  return `NOTAMs checked for ${fmtUtcDay(fromMs)} ${fmtUtcClock(fromMs)} to ${sameDay ? '' : `${fmtUtcDay(toMs)} `}${fmtUtcClock(toMs)}, around your planned flight. New ones can be issued: check again before departure.`
}

/** The same UTC time of day `days` later, never before today (a takeoff time left from an earlier day moves to today first). */
export function shiftTakeoffDay(takeoffMs: number, days: number, nowMs: number = Date.now()): number {
  const DAY = 24 * HOUR_MS
  const today = Math.floor(nowMs / DAY)
  const day = Math.floor(takeoffMs / DAY)
  return Math.max(today, day < today ? today + days - 1 : day + days) * DAY + (takeoffMs - day * DAY)
}
