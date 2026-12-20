import { splitHoursMinutes } from '@open-vfr/shared/durationFormat'

export { formatMinSec } from '@open-vfr/shared/durationFormat'

/** Fuel-plan time: "0 min" / "42 min" / "1h 05min". */
export function fmtFuelTime(mins: number): string {
  if (mins <= 0) return '0 min'
  const { h, m } = splitHoursMinutes(mins)
  if (h === 0) return `${m} min`
  return `${h}h ${m.toString().padStart(2, '0')}min`
}

/** Fuel-stop hop time: "42 min" / "1h 05". */
export function fmtStopTime(mins: number): string {
  const { h, m } = splitHoursMinutes(mins)
  return h > 0 ? `${h}h ${m.toString().padStart(2, '0')}` : `${m} min`
}

/** In-flight ETE: "42m" / "1h 5m". */
export function fmtEte(minutes: number): string {
  const { h, m } = splitHoursMinutes(minutes)
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}
