/** Date fields in UTC: a datetime-local input has no time zone of its own, so its text is written and read as UTC. */

import { WEEKDAYS } from '@open-vfr/shared/notamValidity'

/** The input's value ("2026-12-25T10:00"), '' for none. */
export function utcInputValue(d: Date | null): string {
  return d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 16) : ''
}

/** The input's text as UTC; null when empty or incomplete. */
export function parseUtcInput(value: string): Date | null {
  // Checked first: Date would read a bare ":00Z" as the year 2000.
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value)) return null
  const d = new Date(`${value.slice(0, 16)}:00Z`)
  return Number.isNaN(d.getTime()) ? null : d
}

/** "11:00 local", with the weekday when the local date is another one than the UTC date. */
export function localTimeNote(d: Date): string {
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const day = d.getDate() === d.getUTCDate() ? '' : `${WEEKDAYS[d.getDay()]} `
  return `${day}${time} local`
}
