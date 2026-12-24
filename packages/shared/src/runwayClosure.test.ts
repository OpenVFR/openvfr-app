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
const read = (text: string, q: string | null = 'QMRLC', over: Partial<NotamItem> = {}) =>
  runwayClosuresInWindow([notam(text, q, over)], AD, NOW, NOW + 3 * H)
    .map(c => `${c.kind}${c.sure ? '' : '?'} ${c.all ? 'all' : c.runways.join('+') || '-'}${c.ops.length === 2 ? '' : ` ${c.ops[0]}`}`).join('; ') || null

// `closed?` = may be closed; `-` = a runway that is not named.
describe('reading a runway NOTAM', () => {
  it.each([
    ['RWY 09/27 CLSD', 'closed 09/27'],
    ['RWY 9/27 CLSD DUE TO WIP.', 'closed 09/27'],
    ['RWY 01L/19R CLOSED', 'closed 01L/19R'],
    ['RWY 11/29 AND 17/35 CLSD', 'closed 11/29+17/35'],
    ['RWYS 04/22 AND 13/31 CLSD', 'closed 04/22+13/31'],
    ['RWY 09/27 AND TWY A CLSD', 'closed 09/27'],
    ['RWY 09/27 CLSD. RWY 01/19 AVBL', 'closed 09/27'],
    ['RWY 09L/27R CLSD, RWY 09R/27L AVBL', 'closed 09L/27R'],
    ['RWY 01/19 CLSD DUE TO WIP. TWY A CLSD', 'closed 01/19'],
    ['CLOSURE OF RWY 04/22', 'closed 04/22'],
    ['GRASS RWY 09/27 CLSD', 'closed 09/27'],
    ['RWY 09/27 CLSD FOR ALL TFC', 'closed 09/27'],
    ['RWY 09/27 CLSD TO VFR TFC', 'closed 09/27'],
    ['RWY 09/27 CLSD FOR MAINT', 'closed 09/27'],
    ['RWY 09/27 CLSD FOR SNOW CLEARING', 'closed 09/27'],
    ['WIP 300M SOUTH OF RWY 09/27. RWY 09/27 CLSD', 'closed 09/27'],
    ['DUE TO CRANE 300M SOUTH OF RWY 09/27 CLSD', 'closed 09/27'],
    ['CLSD DUE TO SNOW', 'closed -'],
    ['RWY CLSD', 'closed -'],
    ['ALL RWYS CLSD', 'closed all'],
    ['BOTH RUNWAYS CLOSED DUE TO SNOW', 'closed all'],
  ])('closed: %s', (text, want) => expect(read(text)).toBe(want))

  it.each([
    ['RWY 07/25 (GRASS 600M) CLSD', 'closed 07/25'],
    ['RWY 03/21 CLSD DUE CRANE 30M AGL', 'closed 03/21'],
    ['RWY 09/27 CLSD DUE WIP 150M FM THR 09', 'closed 09/27'],
    ['RWY 14/32 CLSD DUE WIP AT INTERSECTION WITH RWY 05/23', 'closed 14/32'],
    ['RWY 09/27 CLSD AS PART OF WIP PHASE 2', 'closed 09/27'],
  ])('a distance or a place in the reason does not make it partial: %s', (text, want) => expect(read(text)).toBe(want))

  it.each([
    ['RUNWAY 09 CLOSED FOR LANDING', 'closed 09 landing'],
    ['RWY 27 CLSD FOR TKOF', 'closed 27 takeoff'],
    ['RWY 27 CLSD FOR LDG AND TKOF', 'closed 27'],
    ['RWY 18 CLSD FOR LDG, RWY 36 CLSD FOR TKOF', 'closed 18 landing; closed 36 takeoff'],
    ['RWY 06R/24L CLSD TO ACFT ABV 5700KG. RWY 06L/24R CLSD', 'limited 06R/24L; closed 06L/24R'],
    ['RWY 06L/24R CLSD. RWY 06R/24L CLSD TO ACFT ABV 5700KG', 'closed 06L/24R; limited 06R/24L'],
  ])('each runway has its own verdict: %s', (text, want) => expect(read(text)).toBe(want))

  it.each([
    ['RWY 12/30 CLSD BTN RWY 04R/22L AND TWY B DUE TO WIP.', 'limited 12/30'],
    ['RWY 09/27 FIRST 300M CLSD', 'limited 09/27'],
    ['FIRST 300M OF RWY 04 CLSD', 'limited 04'],
    ['NORTHERN PART OF RWY 09/27 CLSD', 'limited 09/27'],
    ['RWY 09/27 CLSD, LAST 200M OF RWY 01/19 CLSD', 'closed 09/27; limited 01/19'],
    ['RWY 09/27 CLSD BTN TWY A AND TWY C', 'limited 09/27'],
    ['RWY 09/27 CLSD BTN A3 AND A5', 'limited 09/27'],
    ['RWY 09/27 CLSD FM THR 09 TO TWY B', 'limited 09/27'],
    ['RWY 09/27 CLSD FROM 1200M TO 1500M', 'limited 09/27'],
    ['RWY 11/29 CLSD TO ACFT MTOW ABV 5700KG', 'limited 11/29'],
    ['RWY 11/29 CLSD FOR ACFT MTOW ABV 5700KG', 'limited 11/29'],
  ])('usable with a caution: %s', (text, want) => expect(read(text)).toBe(want))

  it.each([
    ['RWY 09/27 CLSD EXC AMBULANCE FLIGHTS', 'closed? 09/27'],
    ['RWY 09/27 CLSD EXC PPR', 'closed? 09/27'],
    ['RWY 09/27 CLSD TO NON-BASED ACFT', 'closed? 09/27'],
    ['RWY 08/26 CLSD 0600-1800', 'closed? 08/26'],
    ['RWY 09/27 CLSD FM 1200 TO 1400', 'closed? 09/27'],
    ['RWY 09/27 CLSD BTN 2000-0500', 'closed? 09/27'],
    ['RWY 09/27 CLSD BETWEEN SUNSET AND SUNRISE', 'closed? 09/27'],
    ['RWY 09/27 CLSD FROM 24 DEC', 'closed? 09/27'],
    ['RWY 08/26 CLSD FOR TOUCH AND GO', 'closed? 08/26'],
    ['RWY 08/26 CLSD FOR GLIDER TOWING', 'closed? 08/26'],
  ])('may be closed: %s', (text, want) => expect(read(text)).toBe(want))

  it('other conditions and subjects', () => {
    expect(read('RWY 08/26 NOT AVBL DUE WIP', 'QMRAU')).toBe('closed 08/26')
    expect(read('RWY 09/27 CLSD DUE WIP', 'QMRHW')).toBe('closed 09/27')
    expect(read('RWY 09/27 CLSD', 'QMRLN')).toBe('closed? 09/27')
    expect(read('RWY 09/27 USABLE LENGTH 900M', 'QMRLL')).toBe('limited 09/27')
    expect(read('RWY 09 DECLARED DISTANCES CHANGED: TORA 800M', 'QMDCH')).toBe('limited 09')
    expect(read('RWY 09 THR DISPLACED 200M', 'QMTCM')).toBe('limited 09')
    expect(read('RWY 09/27 WORK IN PROGRESS', 'QMRHW')).toBeNull()
    expect(read('RWY 09/27 CLOSED TO IFR', 'QMRLI')).toBeNull()
    expect(read('TWY A CLSD BTN RWY 09/27 AND TWY B', 'QMXLC')).toBeNull()
    expect(read('RWY 09/27 CLSD', 'QMRCN')).toBeNull()
  })
  it('without a Q-code only a sentence that closes a runway counts', () => {
    expect(read('RWY 09/27 CLSD', null)).toBe('closed 09/27')
    expect(read('RWY 09/27 CLSD', 'QXXXX')).toBe('closed 09/27')
    expect(read('RWY CLSD DUE TO SNOW', null)).toBe('closed -')
    for (const t of ['RWY 09/27 NOT CLSD', 'RWY 09/27 NO LONGER CLSD', 'RWY 09/27 TWY B CLSD', 'RWY 09 EDGE LIGHTS U/S', 'RWY 09 PAPI U/S', 'RWY 09 GP U/S', 'TWY A CLSD']) expect(read(t, null), t).toBeNull()
    expect(read('AD CLSD', 'QFALC')).toBeNull()
  })
  it('a text that contradicts its Q-code is not certain', () => {
    expect(read('RWY 09/27 NOT CLSD')).toBe('closed? 09/27')
  })
  it('only at the time looked at; unreadable times are not certain, nor is a passed estimated end', () => {
    expect(read('RWY 09/27 CLSD', 'QMRLC', { effective: '2026-11-10T16:00:00Z' })).toBeNull()
    expect(read('RWY 09/27 CLSD', 'QMRLC', { icao: { schedule: 'DAILY 1800-2000' } as NotamItem['icao'] })).toBeNull()
    expect(read('RWY 09/27 CLSD', 'QMRLC', { icao: { schedule: 'WHEN RAINING' } as NotamItem['icao'] })).toBe('closed? 09/27')
    expect(read('RWY 09/27 CLSD', 'QMRLC', { expires: '2026-11-10T10:00:00Z', icao: { estimated: true } as NotamItem['icao'] })).toBe('closed? 09/27')
    expect(read('RWY 09/27 CLSD', 'QMRLC', { expires: '2026-11-10T10:00:00Z' })).toBeNull()
  })
})

describe('what is left', () => {
  const state = (designators: string[], ...texts: string[]) => runwayState(designators, runwayClosuresInWindow(texts.map(t => notam(t)), AD, NOW, NOW + H))
  it('one of two, both, one direction', () => {
    const one = state(['09/27', '01/19'], 'RWY 09/27 CLSD')
    expect([one.runwayClosed('09/27', 'landing'), one.runwayClosed('01/19', 'landing'), one.noneLeft('landing')]).toEqual([true, false, null])
    expect(state(['09/27', '01/19'], 'RWY 09/27 CLSD', 'RWY 01/19 CLSD').noneLeft('takeoff')).toBe('sure')
    expect(state(['09/27', '01/19'], 'ALL RWYS CLSD').noneLeft('takeoff')).toBe('sure')
    const dir = state(['09/27'], 'RWY 09 CLSD')
    expect([dir.endClosed('09', 'landing'), dir.endClosed('27', 'landing'), dir.noneLeft('landing')]).toEqual([true, false, null])
  })
  it('for one operation only', () => {
    const s = state(['27'], 'RWY 27 CLSD FOR LDG')
    expect([s.noneLeft('landing'), s.noneLeft('takeoff')]).toEqual(['sure', null])
  })
  it('a runway that may be closed is left out while another is open, and used when it is the last', () => {
    const two = state(['09/27', '01/19'], 'RWY 09/27 CLSD EXC PPR')
    expect([two.runwayClosed('09/27', 'landing'), two.noneLeft('landing')]).toEqual([true, null])
    const last = state(['09/27', '01/19'], 'RWY 09/27 CLSD EXC PPR', 'RWY 01/19 CLSD')
    expect([last.runwayClosed('09/27', 'landing'), last.runwayClosed('01/19', 'landing'), last.noneLeft('landing')]).toEqual([false, true, 'maybe'])
  })
  it('a runway that is not read or was renumbered means the only one; among several it is said to be unknown', () => {
    expect(state(['09/27'], 'CLSD DUE TO SNOW').noneLeft('landing')).toBe('sure')
    expect(state(['09/27'], 'RWY 10/28 CLSD').noneLeft('landing')).toBe('sure')
    expect(state(['09/27', '01/19'], 'RWY CLSD')).toMatchObject({ unknownRunway: true })
    expect(state(['09/27', '01/19'], 'RWY 10/28 CLSD').runwayClosed('09/27', 'landing')).toBe(false)
  })
  it('helipads are no runways; an unnamed strip leaves doubt; no runway data gives no answer', () => {
    expect(state(['09/27', 'H1'], 'RWY 09/27 CLSD').noneLeft('landing')).toBe('sure')
    expect(state(['09/27', ''], 'RWY 09/27 CLSD').noneLeft('landing')).toBe('maybe')
    expect(state([], 'RWY 09/27 CLSD').noneLeft('landing')).toBeNull()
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
    expect(w[1]).toMatchObject({ title: 'ESBB (destination): runway 09/27 closed by NOTAM', detail: 'Closed until 18:00Z. NOTAM A1/26: RWY 09/27 CLSD.' })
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
  it('perhaps no runway left is a caution, and the other checks still run', () => {
    const w = run([short], [notam('RWY 18/36 CLSD EXC PPR')])
    expect(w.find(x => x.code === 'no-open-runway')).toMatchObject({ level: 'warn', title: 'ESBB (destination): perhaps no runway open for landing' })
    expect(w.map(x => x.code)).toContain('runway-short')
  })
  it('says when the NOTAM does not name which of several runways', () => {
    expect(run([long, short], [notam('RWY CLSD')])).toMatchObject([{ code: 'runway-closed', detail: expect.stringMatching(/does not say which one/) }])
  })
})
