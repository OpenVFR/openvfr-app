/**
 * Durations and clock times shown on the plan screen. Minutes are rounded once, before they are split into hours and
 * minutes: rounding only the minute part turned 119.7 min into "1h 60m" and an ETA of 10:59.6 into "10:60Z".
 */

/** Whole hours and minutes of a duration in minutes. */
export function splitMinutes(mins: number): { h: number; m: number } {
  const total = Math.max(0, Math.round(mins))
  return { h: Math.floor(total / 60), m: total % 60 }
}

/** "1h 5m" / "45m" (route totals, leg times). */
export function formatDurationHm(mins: number): string {
  const { h, m } = splitMinutes(mins)
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}

/** "1h 05" / "45 min" (fuel stop suggestions). */
export function formatDurationShort(mins: number): string {
  const { h, m } = splitMinutes(mins)
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}` : `${m} min`
}

/** UTC clock time "HH:MMZ" a number of minutes after a start time of day (minutes after 00:00 UTC), wrapping at midnight. */
export function formatEtaZ(baseMins: number, offsetMins: number): string {
  const total = Math.round(baseMins + offsetMins)
  const ofDay = ((total % 1440) + 1440) % 1440
  return `${String(Math.floor(ofDay / 60)).padStart(2, '0')}:${String(ofDay % 60).padStart(2, '0')}Z`
}
