import { describe, it, expect } from 'vitest'
import { atsLineStatus, isEuSummerTime, isHoliday, parseAtsHoursLine } from './atsHoursText'

const at = (iso: string) => new Date(iso)
const WEEK = 'ATS: MON-FRI 0545-2100 (0445-2000), SAT 0745-1600 (0645-1500), SUN 1045-2100 (0945-2000)'

describe('parseAtsHoursLine', () => {
  it('reads days, split hours and lines without days', () => {
    const w = parseAtsHoursLine(WEEK)!
    expect(w[1]).toEqual([{ start: 345, end: 1260 }])
    expect(w[6]).toEqual([{ start: 465, end: 960 }])
    expect(parseAtsHoursLine('TWR 0500-2200 (0400-2100)')!.every((d) => d?.length === 1)).toBe(true)
    expect(parseAtsHoursLine('ATS: MON-FRI 0700-1100, 1200-1600 (0600-1000, 1100-1500)')![5]).toHaveLength(2)
    expect(parseAtsHoursLine('TWR: SAT-SUN 0445-2215 (0345-2115)')!.map((d) => !!d)).toEqual([true, false, false, false, false, false, true])
  })

  it.each([
    'ATS: MON-THU 0730-1500 (0630-1400) FRI and day before HOL 0730-1100 (0630-1000) HOL CLSD',
    'ATS: MON-THU 0630-1515 (0530-1415) FRI and day before HOL 0630-1400 (0530-1300) HOL CLSD During 15 SEP - 1 APR also THU 1515-2100 (1415-2000)',
    'ATS: MON-FRI 0700-1600 (0600-1500) OTHER HR O/R',
    'ATS: MON-FRI 0700-1600',                    // no summer time
    'ATS: MON-FRI 0600-1500 (0700-1600)',        // summer first
    'ATS: MON-FRI 0700-1600 (0700-1600)',        // local time?
    'ATS: MON-FRI 0700-1600 (0600-1500), FRI 0700-1200 (0600-1100)',
    'ATS: 2200-0600 (2100-0500)',
    'ATS: H24',
    'ATS:',
  ])('not understood: %s', (l) => {
    expect(parseAtsHoursLine(l)).toBeNull()
  })
})

describe('atsLineStatus', () => {
  it('uses winter and summer hours', () => {
    expect(atsLineStatus(WEEK, 'ESXX', at('2026-02-03T05:00:00Z'))).toBe('closed')
    expect(atsLineStatus(WEEK, 'ESXX', at('2026-07-07T05:00:00Z'))).toBe('open')
    expect(atsLineStatus(WEEK, 'ESXX', at('2026-02-03T20:30:00Z'))).toBe('open')
    expect(atsLineStatus(WEEK, 'ESXX', at('2026-07-07T20:30:00Z'))).toBe('closed')
    expect(atsLineStatus(WEEK, 'ESXX', at('2026-02-03T21:00:00Z'))).toBe('closed')
  })
  it('uses the day, and says nothing for a day that is not listed', () => {
    expect(atsLineStatus(WEEK, 'ESXX', at('2026-02-08T09:00:00Z'))).toBe('closed')   // Sunday morning
    expect(atsLineStatus('ATS: MON-FRI 0700-1600 (0600-1500)', 'ESXX', at('2026-02-07T10:00:00Z'))).toBeNull()
  })
  it('says nothing on holidays or for a country without a holiday list', () => {
    expect(atsLineStatus(WEEK, 'ESXX', at('2026-12-24T10:00:00Z'))).toBeNull()
    expect(atsLineStatus(WEEK, 'XXXX', at('2026-02-03T10:00:00Z'))).toBeNull()
  })
})

describe('calendar', () => {
  it('EU summer time changes at 01:00 UTC', () => {
    expect(isEuSummerTime(at('2026-03-29T00:59:00Z'))).toBe(false)
    expect(isEuSummerTime(at('2026-03-29T01:00:00Z'))).toBe(true)
    expect(isEuSummerTime(at('2026-10-25T00:59:00Z'))).toBe(true)
    expect(isEuSummerTime(at('2026-10-25T01:00:00Z'))).toBe(false)
  })
  it.each([
    ['ES', '2026-04-03'], ['ES', '2026-04-06'], ['ES', '2027-03-28'], ['ES', '2026-05-14'], ['ES', '2026-06-19'], ['ES', '2026-06-20'], ['ES', '2026-10-31'],
    ['LO', '2026-06-04'], ['LO', '2026-05-25'], ['LO', '2026-10-26'],
  ])('%s %s is a holiday', (cc, d) => {
    expect(isHoliday(`${cc}XX`, at(`${d}T12:00:00Z`))).toBe(true)
  })
  it('ordinary days', () => {
    expect(isHoliday('ESXX', at('2026-06-04T12:00:00Z'))).toBe(false)
    expect(isHoliday('LOXX', at('2026-06-19T12:00:00Z'))).toBe(false)
  })
})
