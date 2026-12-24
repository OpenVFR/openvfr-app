/**
 * Clock times shown on the plan screen. Minutes are rounded once, before they are split into hours and minutes:
 * rounding only the minute part turned an ETA of 10:59.6 into "10:60Z". Durations: @open-vfr/shared/durationFormat.
 */

/** UTC clock time "HH:MMZ" a number of minutes after a start time of day (minutes after 00:00 UTC), wrapping at midnight. */
export function formatEtaZ(baseMins: number, offsetMins: number): string {
  const total = Math.round(baseMins + offsetMins)
  const ofDay = ((total % 1440) + 1440) % 1440
  return `${String(Math.floor(ofDay / 60)).padStart(2, '0')}:${String(ofDay % 60).padStart(2, '0')}Z`
}

/** Minutes after midnight from a typed time of day: "2210", "22:10", "22.10", "930"; null when it is not one. Samsung's number
 *  keyboard has no colon, so a time must never need one. */
export function parseClockMins(text: string): number | null {
  const m = text.trim().match(/^(\d{1,2})[:.,]?(\d{2})$/)
  if (!m) return null
  const h = Number(m[1]), min = Number(m[2])
  return h < 24 && min < 60 ? h * 60 + min : null
}
