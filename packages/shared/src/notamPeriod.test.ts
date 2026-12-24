import { describe, expect, it } from 'vitest'
import { flightFetchWindow, flightWindow, isPlannedAhead, notamPeriodText, shiftTakeoffDay } from './notamPeriod'

const at = (iso: string) => Date.parse(iso)
const NOW = at('2026-12-24T14:00:00Z')
const DEP = at('2026-12-25T10:00:00Z')

describe('period', () => {
  it('uses the planned time only while it is ahead', () => {
    expect(isPlannedAhead(DEP, NOW)).toBe(true)
    expect(isPlannedAhead(NOW - 1, NOW)).toBe(false)
    expect(isPlannedAhead(null, NOW)).toBe(false)
  })
  it('asks for whole hours, so a small ETA change is the same request', () => {
    const w = flightFetchWindow([DEP + 60_000, at('2026-12-25T11:20:00Z')])
    expect(w).toEqual({ fromMs: at('2026-12-25T09:00:00Z'), toMs: at('2026-12-25T14:00:00Z') })
    expect(flightFetchWindow([DEP + 60_000, at('2026-12-25T11:25:00Z')])).toEqual(w)
  })
  it('words the period', () => {
    expect(notamPeriodText(flightWindow([DEP, at('2026-12-25T11:30:00Z')]), DEP, NOW)).toMatch(/^NOTAMs checked for Fri 25 Dec 09:00Z to 13:30Z, .*check again before departure/)
    expect(notamPeriodText(flightWindow([DEP, at('2026-12-25T23:30:00Z')]), DEP, NOW)).toContain('to Sat 26 Dec 01:30Z')
    expect(notamPeriodText(null, null, NOW)).toBe('NOTAMs checked for a departure between now and 17:00Z: no takeoff time is set. Set a takeoff time to check a later flight.')
    expect(notamPeriodText(null, NOW - 1, NOW)).toContain('has passed')
  })
  it('moves the takeoff day, never before today', () => {
    expect(shiftTakeoffDay(at('2026-12-24T10:00:00Z'), 1, NOW)).toBe(DEP)
    expect(shiftTakeoffDay(at('2026-12-24T10:00:00Z'), -1, NOW)).toBe(at('2026-12-24T10:00:00Z'))
    expect(shiftTakeoffDay(at('2026-12-20T10:00:00Z'), 1, NOW)).toBe(at('2026-12-24T10:00:00Z'))
  })
})
