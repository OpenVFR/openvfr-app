/**
 * Validity-window status for a NOTAM (or anything with an ISO start/end):
 * active now, upcoming (with a countdown when within 24h), or ended.
 *
 * Charted airspace data carries no structured activation schedule (only
 * free-text remarks such as "active by NOTAM"), so a matched NOTAM's own
 * B)/C) window is the one machine-readable activation signal available --
 * this turns it into an at-a-glance status instead of making the pilot
 * compare two UTC timestamps against the clock in their head.
 */

import { SCHEDULE_LOOKAHEAD_MS, isOffSchedule, nextScheduleChange, notamPosition, notamScheduleFor } from './notamSchedule'

export type ValidityState = 'active' | 'scheduled' | 'upcoming' | 'ended' | 'unknown'

export interface ValidityStatus {
  state: ValidityState
  /** Short badge text: "Active", "Starts in 2h 15m", "Upcoming", "Ended". */
  label: string
}

const parse = (iso: string | null | undefined): number | null => {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : t
}

function fmtDuration(ms: number): string {
  const totalMin = Math.max(1, Math.round(ms / 60_000))
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (h === 0) return `${m}m`
  return m === 0 ? `${h}h` : `${h}h ${m}m`
}

export function notamValidity(
  effective: string | null | undefined,
  expires: string | null | undefined,
  now: number = Date.now(),
  /** C) marked EST: the end is a guess, the NOTAM stands until it is replaced or cancelled. */
  estimated = false,
): ValidityStatus {
  const start = parse(effective)
  const end = parse(expires) // null = permanent / estimated / unparseable end
  if (start === null && end === null) return { state: 'unknown', label: '' }
  if (end !== null && now >= end) return estimated ? { state: 'active', label: 'Estimated end passed, may still apply' } : { state: 'ended', label: 'Ended' }
  if (start !== null && now < start) {
    const until = start - now
    return {
      state: 'upcoming',
      label: until <= 24 * 3_600_000 ? `Starts in ${fmtDuration(until)}` : 'Upcoming',
    }
  }
  return { state: 'active', label: 'Active' }
}

/** Row note for a NOTAM that does not apply right now ("Starts in 2h 15m", "Off schedule · ..."); null when it does. */
export function notInForceNote(s: ValidityStatus): string | null {
  return s.state === 'scheduled' || s.state === 'upcoming' || s.state === 'ended' || s.label.startsWith('Estimated end') ? s.label : null
}

/** "14:05Z" for the given instant (UTC). */
export function fmtUtcClock(now: number = Date.now()): string {
  const d = new Date(now)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}Z`
}

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY_MS = 86_400_000

/** "Fri 25 Dec" (UTC). */
export function fmtUtcDay(ms: number): string {
  const d = new Date(ms)
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
}

/** "10:00Z" on the same UTC day as `now`, "Wed 10:00Z" within the next 6 days, else "01 Jul 10:00Z", with the year when it is
 *  another one: on 31 December "until 31 Dec 16:00Z" read as today for an area valid a year longer. */
export function fmtUtcDayClock(ms: number, now: number): string {
  const days = Math.floor(ms / DAY_MS) - Math.floor(now / DAY_MS)
  if (days === 0) return fmtUtcClock(ms)
  const d = new Date(ms)
  if (days > 0 && days <= 6) return `${WEEKDAYS[d.getUTCDay()]} ${fmtUtcClock(ms)}`
  const year = d.getUTCFullYear() === new Date(now).getUTCFullYear() ? '' : ` ${d.getUTCFullYear()}`
  return `${String(d.getUTCDate()).padStart(2, '0')} ${MONTHS[d.getUTCMonth()]}${year} ${fmtUtcClock(ms)}`
}

/** NOTAMs whose dates touch the window. An unreadable date never leaves one out, nor does an
 *  estimated end (it stands until replaced or cancelled). Schedules are not looked at. */
export function notamsValidDuring<T extends { effective?: string | null; expires?: string | null; icao?: { estimated?: boolean } | null }>(notams: readonly T[], w: { fromMs: number; toMs: number }): T[] {
  return notams.filter(n => !(n.effective && Date.parse(n.effective) >= w.toMs) && !(n.expires && !n.icao?.estimated && Date.parse(n.expires) <= w.fromMs))
}

/**
 * notamValidity plus the NOTAM's own schedule (item D / leading E text):
 * inside B)-C) but outside every scheduled period within `horizonMs` ->
 * state 'scheduled' ("Off schedule"), not 'active'. NOTAMs without a
 * schedule we understand are unaffected.
 */
export function notamStatus(
  n: Parameters<typeof isOffSchedule>[0] & { expires?: string | null; icao?: { estimated?: boolean } | null },
  now: number = Date.now(),
  horizonMs = 0,
): ValidityStatus {
  const v = notamValidity(n.effective, n.expires, now, n.icao?.estimated === true)
  if (v.state === 'active' && isOffSchedule(n, now, now + Math.max(horizonMs, 60_000))) {
    // When it next applies, if that is within two days: "Off schedule · next Wed 10:00Z".
    const sched = notamScheduleFor(n)
    const pos = notamPosition(n)
    const next = sched && pos ? nextScheduleChange(sched, pos, now, SCHEDULE_LOOKAHEAD_MS, true) : null
    const end = n.expires ? Date.parse(n.expires) : NaN
    if (next !== null && (Number.isNaN(end) || next < end)) {
      return { state: 'scheduled', label: `Off schedule · next ${fmtUtcDayClock(next, now)}` }
    }
    return { state: 'scheduled', label: 'Off schedule' }
  }
  return v
}
