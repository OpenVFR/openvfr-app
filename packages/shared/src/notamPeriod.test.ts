import { describe, expect, it } from 'vitest'
import type { NotamItem } from './fetchNotam'
import { flightFetchWindow, flightWindow, isPlannedAhead, notamPeriodText, shiftTakeoffDay } from './notamPeriod'
import { routeNotamAreas } from './preflightNotams'
import { routeEtasMs } from './routeEtas'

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
    expect(notamPeriodText(null, null, NOW)).toBe('NOTAMs checked from now to 17:00Z: no takeoff time is set. Set a takeoff time to check a later flight.')
    expect(notamPeriodText(null, NOW - 1, NOW)).toContain('has passed')
  })
  it('moves the takeoff day, never before today', () => {
    expect(shiftTakeoffDay(at('2026-12-24T10:00:00Z'), 1, NOW)).toBe(DEP)
    expect(shiftTakeoffDay(at('2026-12-24T10:00:00Z'), -1, NOW)).toBe(at('2026-12-24T10:00:00Z'))
    expect(shiftTakeoffDay(at('2026-12-20T10:00:00Z'), 1, NOW)).toBe(at('2026-12-24T10:00:00Z'))
  })
})

describe('routeEtasMs', () => {
  const r = [{ lat: 58, lng: 15 }, { lat: 59, lng: 15, fuelStop: true }, { lat: 60, lng: 15 }] as never
  it('adds ground time after a fuel stop, and the wind', () => {
    const still = routeEtasMs({ waypoints: r, legOverrides: [], depMs: 0 }).map(ms => Math.round(ms / 60_000))
    expect(still).toEqual([0, 36, 102])
    expect(routeEtasMs({ waypoints: r, legOverrides: [], legWinds: [{ dirDeg: 0, speedKts: 20 }, null], depMs: 0 })[1]! / 60_000).toBeCloseTo(45, 0)
  })
})

describe('restricted areas in the planned window', () => {
  const area = (effective: string, expires: string) => ({ id: 'R1', nmsId: 'r1', text: 'TEMPO RESTRICTED AREA', qCode: 'QRTCA', effective, expires, polygon: null, lat: 58.5, lon: 15, radiusNm: 5, icao: null }) as unknown as NotamItem
  const run = (n: NotamItem) => routeNotamAreas({ notams: [n], waypoints: [{ lat: 58, lng: 15 }, { lat: 59, lng: 15 }] as never, window: flightWindow([DEP, DEP + 3_600_000]) }).length
  it('counts one in force during the flight, not before or after it', () => {
    expect(run(area('2026-12-25T10:30:00Z', '2026-12-25T18:00:00Z'))).toBe(1)
    expect(run(area('2026-12-24T10:00:00Z', '2026-12-24T18:00:00Z'))).toBe(0)
    expect(run(area('2026-12-25T15:00:00Z', '2026-12-25T18:00:00Z'))).toBe(0)
  })
})
