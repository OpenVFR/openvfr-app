import { describe, it, expect } from 'vitest'
import { computeAtcStatus, type HoursEntry } from './atcStatus'

const NO_SUN = { rise: null, set: null }
const e = (day: string | null, start: string, end: string): HoursEntry => ({
  day, start, end, sunrise: false, sunset: false, by_notam: false, remarks: '',
})
// 2026-03-02 is a Monday, 2026-03-03 a Tuesday
const at = (day: number, h: number, m = 0) => new Date(Date.UTC(2026, 2, day, h, m))

describe('computeAtcStatus', () => {
  it('daytime entry', () => {
    expect(computeAtcStatus([e('MON', '08:00', '16:00')], NO_SUN, at(2, 10)).status).toBe('open')
    expect(computeAtcStatus([e('MON', '08:00', '16:00')], NO_SUN, at(2, 17)).status).toBe('closed')
  })

  it('an overnight entry is still open after midnight, on the next day', () => {
    const hours = [e('MON', '22:00', '06:00')]
    expect(computeAtcStatus(hours, NO_SUN, at(2, 23)).status).toBe('open')   // Monday 23:00
    expect(computeAtcStatus(hours, NO_SUN, at(3, 3)).status).toBe('open')    // Tuesday 03:00 (the Monday entry)
    expect(computeAtcStatus(hours, NO_SUN, at(3, 7)).status).toBe('closed')
    expect(computeAtcStatus(hours, NO_SUN, at(2, 3)).status).toBe('closed')  // Monday 03:00: Sunday had none
  })

  it('an overnight entry does not start before its start time on its own day', () => {
    expect(computeAtcStatus([e('MON', '22:00', '06:00')], NO_SUN, at(2, 12)).status).toBe('closed')
  })

  it('24:00 closes at the end of the day', () => {
    const hours = [e('MON', '08:00', '24:00')]
    expect(computeAtcStatus(hours, NO_SUN, at(2, 23, 30)).status).toBe('open')
    expect(computeAtcStatus(hours, NO_SUN, at(2, 7)).status).toBe('closed')
  })

  it('every-day entries', () => {
    expect(computeAtcStatus([e(null, '22:00', '06:00')], NO_SUN, at(3, 2)).status).toBe('open')
  })
})
