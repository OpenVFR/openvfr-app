/**
 * Splitting a duration into display units.
 *
 * Round to the smallest displayed unit FIRST, then split. Rounding only the
 * remainder (`Math.round(mins % 60)`) turns 119.7 min into "1h 60m" and
 * 12.995 min into "12:60".
 */

/** Whole hours and minutes of a duration in minutes (rounded to the nearest minute; negative counts as 0). */
export function splitHoursMinutes(mins: number): { h: number; m: number } {
  const total = Number.isFinite(mins) ? Math.max(0, Math.round(mins)) : 0
  return { h: Math.floor(total / 60), m: total % 60 }
}

/** A duration in minutes as "m:ss" (rounded to the nearest second), e.g. 12.5 -> "12:30". */
export function formatMinSec(mins: number): string {
  const total = Number.isFinite(mins) ? Math.max(0, Math.round(mins * 60)) : 0
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/** "1h 5m" / "45m" (route totals, leg times, in-flight ETE). */
export function formatDurationHm(mins: number): string {
  const { h, m } = splitHoursMinutes(mins)
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}

/** "1h 05" / "45 min" (fuel-stop hop times). */
export function formatDurationShort(mins: number): string {
  const { h, m } = splitHoursMinutes(mins)
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}` : `${m} min`
}
