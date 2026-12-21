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
