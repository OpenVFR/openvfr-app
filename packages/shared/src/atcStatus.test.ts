import { describe, it, expect } from 'vitest'
import { atsH24FromRemarks, computeAtcStatus, type HoursEntry } from './atcStatus'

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

describe('H24 from the published hours text', () => {
  it.each([
    [['AD operator: MON-FRI 0700-1530 (0600-1430)', 'AD Operating hours: H24', 'ATS: H24', 'Fuelling: H24']],
    [['APP: H24 (H24)', 'TWR: H24 (H24).', 'AD: 0600-2100 (0500-2000).']],
    [['H24, CTR H24']],
    [['H24 (flight restrictions see AIP), CTR H24']],
    [['SUM H24, except VFR 0400-2000 PPR, CTR H24', 'WIN H24, except VFR 0500-2100 PPR, CTR H24']],
    [['Summer: H24, refuelling 0400-2000.', 'Summer: CTR H24.', 'Winter: H24, refuelling 0500-2100.', 'Winter: CTR H24.']],
  ])('open: %j', (r) => {
    expect(atsH24FromRemarks(r)).toBe(true)
  })

  it.each([
    [['AD Operating hours: H24', 'Fuelling: H24']],                              // the aerodrome, not the tower
    [['AD Operating hours: H24', 'ATS: MON-FRI 0700-1600 (0600-1500)']],
    [['ATS: H24 except HOL']],
    [['H24']],
    [['Customs H24']],
    [['SUM 0400-2000, CTR H24.', 'WIN 0500-2100, CTR H24.']],                    // the control zone only
    [['SUM H24, CTR H24', 'WIN 0500-2100, CTR H24']],                            // one season only
    [[]],
  ])('unknown: %j', (r) => {
    expect(atsH24FromRemarks(r)).toBe(false)
  })

  it('is used only without a schedule, and reads the JSON text of map features', () => {
    const r = JSON.stringify(['ATS: H24'])
    expect(computeAtcStatus([], NO_SUN, at(2, 3), { remarks: r, icao: 'ESXX' }).status).toBe('open')
    expect(computeAtcStatus([], NO_SUN, at(2, 3)).status).toBe('unknown')
    expect(computeAtcStatus([], NO_SUN, at(2, 3), { remarks: 'not json', icao: 'ESXX' }).status).toBe('unknown')
    expect(computeAtcStatus([e('MON', '08:00', '16:00')], NO_SUN, at(2, 17), { remarks: r, icao: 'ESXX' }).status).toBe('closed')
  })
})

describe('weekly tower hours from the published text', () => {
  const status = (remarks: string[], h: number) => computeAtcStatus([], NO_SUN, at(2, h), { remarks, icao: 'ESXX' }).status
  it('reads the one tower line, not the hours of the aerodrome', () => {
    const r = ['AD Operating hours: H24', 'ATS: MON-FRI 0700-1600 (0600-1500)']
    expect(status(r, 10)).toBe('open')
    expect(status(r, 18)).toBe('closed')
    expect(status(['AD Operating hours: MON-FRI 0700-1600 (0600-1500)'], 10)).toBe('unknown')
  })
  it('two tower lines are not weighed against each other', () => {
    expect(status(['ATS: MON-FRI 0700-1600 (0600-1500)', 'TWR: MON-FRI 0800-1500 (0700-1400)'], 10)).toBe('unknown')
  })
})
