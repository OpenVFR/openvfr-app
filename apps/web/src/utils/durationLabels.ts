import { splitHoursMinutes } from '@open-vfr/shared/durationFormat'

export { formatMinSec } from '@open-vfr/shared/durationFormat'

/** Fuel-plan time: "0 min" / "42 min" / "1h 05min". */
export function fmtFuelTime(mins: number): string {
  if (mins <= 0) return '0 min'
  const { h, m } = splitHoursMinutes(mins)
  if (h === 0) return `${m} min`
  return `${h}h ${m.toString().padStart(2, '0')}min`
}
