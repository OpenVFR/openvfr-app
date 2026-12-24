import { describe, expect, it } from 'vitest'
import type { NotamItem } from './fetchNotam'
import { computeWarnings } from './preflightWarnings'
import type { ClosureCheck, ClosureRole } from './routeClosures'
import { runwayClosuresInWindow, runwayState } from './runwayClosure'
import type { VirtualRadarProfile } from './virtualRadarCalc'

const NOW = Date.parse('2026-11-10T12:00:00Z'), H = 3_600_000
const AD = { lat: 59, lon: 15 }
const notam = (text: string, qCode: string | null = 'QMRLC', over: Partial<NotamItem> = {}) => ({
  id: 'A1/26', nmsId: text, text, qCode, effective: '2026-11-01T00:00:00Z', expires: '2026-11-10T18:00:00Z',
  polygon: null, lat: 59, lon: 15, radiusNm: 5, icao: null, ...over,
}) as unknown as NotamItem
const read = (text: string, q: string | null = 'QMRLC', over: Partial<NotamItem> = {}) => {
  const c = runwayClosuresInWindow([notam(text, q, over)], AD, NOW, NOW + 3 * H)[0]
  return c ? `${c.kind}${c.sure ? '' : '?'} ${c.runways.join('+')} ${c.ops.length === 2 ? 'both' : c.ops[0]}` : null
}

describe('reading a runway NOTAM', () => {
  it.each([
    ['RWY 09/27 CLSD', 'closed 09/27 both'],
    ['RWY 9/27 CLSD DUE TO WIP.', 'closed 09/27 both'],
    ['RWY 01L/19R CLOSED', 'closed 01L/19R both'],
    ['RWY 11/29 AND 17/35 CLSD', 'closed 11/29+17/35 both'],
    ['RWY 09/27 CLSD. RWY 01/19 AVBL', 'closed 09/27 both'],
    ['RUNWAY 09 CLOSED FOR LANDING', 'closed 09 landing'],
    ['RWY 27 CLSD FOR TKOF', 'closed 27 takeoff'],
    ['RWY 27 CLSD FOR LDG AND TKOF', 'closed 27 both'],
    ['CLSD DUE TO SNOW', 'closed  both'],
  ])('%s', (text, want) => expect(read(text)).toBe(want))
  it.each([
    ['RWY 12/30 CLSD BTN RWY 04R/22L AND TWY B DUE TO WIP.', 'limited? 12/30 both'],
    ['RWY 09/27 FIRST 300M CLSD', 'limited? 09/27 both'],
    ['RWY 09/27 CLSD EXC AMBULANCE FLIGHTS', 'limited? 09/27 both'],
    ['RWY 09/27 CLSD TO NON-BASED ACFT', 'limited? 09/27 both'],
  ])('a part, or not for all: %s', (text, want) => expect(read(text)).toBe(want))
  it('other conditions and subjects', () => {
    expect(read('RWY 09/27 USABLE LENGTH 900M', 'QMRLL')).toBe('limited? 09/27 both')
    expect(read('RWY 09 DECLARED DISTANCES CHANGED: TORA 800M', 'QMDCH')).toBe('limited? 09 both')
    expect(read('RWY 09 THR DISPLACED 200M', 'QMTCM')).toBe('limited? 09 both')
    expect(read('RWY 09/27 WORK IN PROGRESS', 'QMRHW')).toBeNull()
    expect(read('RWY 09/27 CLOSED TO IFR', 'QMRLI')).toBeNull()
    expect(read('TWY A CLSD AT RWY 09/27', 'QMXLC')).toBeNull()
    expect(read('RWY 09/27 CLSD', 'QMRCN')).toBeNull()
  })
  it('without a Q-code only a sentence that closes the runway counts', () => {
    expect(read('RWY 09/27 CLSD', null)).toBe('closed 09/27 both')
    expect(read('RWY 09/27 CLSD', 'QXXXX')).toBe('closed 09/27 both')
    expect(read('RWY 09/27 TWY B CLSD', null)).toBeNull()
    expect(read('RWY 09 EDGE LIGHTS U/S', null)).toBeNull()
    expect(read('AD CLSD', 'QFALC')).toBeNull()
  })
  it('only at the time looked at; unreadable times are not certain', () => {
    expect(read('RWY 09/27 CLSD', 'QMRLC', { effective: '2026-11-10T16:00:00Z' })).toBeNull()
    expect(read('RWY 09/27 CLSD', 'QMRLC', { icao: { schedule: 'DAILY 1800-2000' } as NotamItem['icao'] })).toBeNull()
    expect(read('RWY 09/27 CLSD', 'QMRLC', { icao: { schedule: 'WHEN RAINING' } as NotamItem['icao'] })).toBe('closed? 09/27 both')
  })
})

describe('what is left', () => {
  const state = (designators: string[], ...texts: string[]) => runwayState(designators, runwayClosuresInWindow(texts.map(t => notam(t)), AD, NOW, NOW + H))
  it('one of two, both, one direction', () => {
    const one = state(['09/27', '01/19'], 'RWY 09/27 CLSD')
    expect([one.runwayClosed('09/27', 'landing'), one.runwayClosed('01/19', 'landing'), one.noneLeft('landing')]).toEqual([true, false, false])
    expect(state(['09/27', '01/19'], 'RWY 09/27 CLSD', 'RWY 01/19 CLSD').noneLeft('takeoff')).toBe(true)
    const dir = state(['09/27'], 'RWY 09 CLSD')
    expect([dir.endClosed('09', 'landing'), dir.endClosed('27', 'landing'), dir.noneLeft('landing')]).toEqual([true, false, false])
  })
  it('for one operation only', () => {
    const s = state(['27'], 'RWY 27 CLSD FOR LDG')
    expect([s.noneLeft('landing'), s.noneLeft('takeoff')]).toEqual([true, false])
  })
  it('a runway that is not read or was renumbered means the only one, never one of several', () => {
    expect(state(['09/27'], 'CLSD DUE TO SNOW').noneLeft('landing')).toBe(true)
    expect(state(['09/27'], 'RWY 10/28 CLSD').noneLeft('landing')).toBe(true)
    expect(state(['09/27', '01/19'], 'RWY 10/28 CLSD').runwayClosed('09/27', 'landing')).toBe(false)
  })
  it('never "none left" when the runways are not known', () => {
    expect(state([], 'RWY 09/27 CLSD').noneLeft('landing')).toBe(false)
    expect(state(['09/27', ''], 'RWY 09/27 CLSD').noneLeft('landing')).toBe(false)
  })
})

describe('pre-flight warnings', () => {
  const end = (d: string, brg: number) => ({ designator: d, mag_brg: brg, true_brg: brg })
  const long = { designator: '09/27', length_m: 1500, surface: 'ASPH', thresholds: [end('09', 90), end('27', 270)] }
  const short = { designator: '18/36', length_m: 400, surface: 'GRASS', thresholds: [end('18', 180), end('36', 360)] }
  const fc = (runways: unknown[]) => ({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [15, 59] }, properties: { icao: 'ESBB', elevation_ft: 0, runways } }] }) as unknown as GeoJSON.FeatureCollection
  const profile = { totalNm: 60, altitudeProfile: [{ distNm: 0, altFt: 3000 }], airspaceBands: [], obstacles: [], landmarks: [] } as unknown as VirtualRadarProfile
  const wps = [{ lat: 58, lng: 15, name: 'ESAA' }, { lat: 59, lng: 15, name: 'ESBB' }]
  const aircraft = { landingDist50ftM: 400, maxCrosswindKts: 12, category: 'SEP' } as never
  const run = (runways: unknown[], notams: NotamItem[], roles: ClosureRole[] = ['destination']) => {
    const closures: ClosureCheck[] = [{ icao: 'ESBB', roles, lat: 59, lon: 15, focusNm: 60, notams }]
    const wind = { dirDeg: 90, speedKt: 20, gustKt: null, variable: false, calm: false }
    return computeWarnings(profile, [], aircraft, wps, [{}], undefined, false, undefined, undefined, { closures, nowMs: NOW, aerodromes: fc(runways), surfaceWinds: new Map([['ESBB', wind]]) })
      .filter(w => w.code !== 'aircraft-profile-missing')
  }

  it('the other checks no longer pass on a closed runway', () => {
    expect(run([long, short], [])).toEqual([])
    const w = run([long, short], [notam('RWY 09/27 CLSD')])
    expect(w.map(x => [x.level, x.code])).toEqual([['danger', 'runway-short'], ['warn', 'runway-closed'], ['warn', 'crosswind']])
    expect(w[1]).toMatchObject({ title: 'ESBB (destination): runway 09/27 closed by NOTAM', detail: 'Closed until 18:00Z. NOTAM A1/26: RWY 09/27 CLSD' })
  })
  it('no runway left is serious, and for the alternate a caution', () => {
    expect(run([long], [notam('RWY 09/27 CLSD')])).toMatchObject([{ level: 'danger', code: 'no-open-runway', title: 'ESBB (destination): no runway open for landing' }])
    expect(run([long], [notam('RWY 09/27 CLSD')], ['alternate'])).toMatchObject([{ level: 'warn', code: 'no-open-runway' }])
  })
  it('closed for take-off does not matter for a landing', () => {
    expect(run([long], [notam('RWY 09/27 CLSD FOR TKOF')])).toEqual([])
  })
  it('a closed aerodrome says it all; unknown runways are said to be unknown', () => {
    expect(run([long], [notam('AD CLSD', 'QFALC'), notam('RWY 09/27 CLSD')]).map(w => w.code)).toEqual(['aerodrome-closed'])
    expect(run([], [notam('RWY 09/27 CLSD')])[0]!.detail).toMatch(/does not show whether another runway is open/)
  })
  it('a limited runway is a caution', () => {
    expect(run([long], [notam('RWY 09/27 FIRST 300M CLSD')])).toMatchObject([{ level: 'warn', title: 'ESBB (destination): runway 09/27 limited or partly closed by NOTAM', detail: expect.stringMatching(/uses the published distances/) }])
  })
})
