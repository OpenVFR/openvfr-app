import { describe, expect, it } from 'vitest'
import { daylightText, outsideDaylight, routeDaylight } from './daylight'
import { effectiveLegWind } from './legWind'
import { computeWarnings } from './preflightWarnings'
import type { VirtualRadarProfile } from './virtualRadarCalc'

const at = (iso: string) => Date.parse(iso)
// Malmö: sunset on 25 Dec about 14:40Z, civil dusk about 15:23Z, sunrise about 07:35Z.
const M = { lat: 55.54, lng: 13.38 }

describe('outsideDaylight', () => {
  it('day, twilight and night', () => {
    expect(outsideDaylight(M.lat, M.lng, at('2026-12-25T12:00:00Z'))).toBeNull()
    expect(outsideDaylight(M.lat, M.lng, at('2026-12-25T15:00:00Z'))).toMatchObject({ event: 'sunset', night: false })
    expect(outsideDaylight(M.lat, M.lng, at('2026-12-25T17:00:00Z'))).toMatchObject({ event: 'sunset', night: true })
    expect(outsideDaylight(M.lat, M.lng, at('2026-12-25T04:00:00Z'))).toMatchObject({ event: 'sunrise', night: true })
    expect(outsideDaylight(M.lat, M.lng, at('2026-12-25T07:10:00Z'))).toMatchObject({ event: 'sunrise', night: false })
  })
  it('after midnight UTC it names the nearer end of the night', () => {
    const o = outsideDaylight(M.lat, M.lng, at('2026-12-26T00:30:00Z'))!
    expect(o.night).toBe(true)
    expect(new Date(o.event === 'sunrise' ? o.eventMs : 0).toISOString()).toMatch(/2026-12-26T07/)
  })
  it('a day that spans 00Z is still day', () => {
    // Fiji: local noon is about 00Z.
    expect(outsideDaylight(-17.8, 177.4, at('2026-12-25T00:10:00Z'))).toBeNull()
  })
  it('twilight all night in a northern midsummer, and nothing to say in polar day', () => {
    const o = outsideDaylight(62, 15, at('2026-06-21T23:00:00Z'))!
    expect(o).toMatchObject({ civilMs: null, night: false })
    expect(outsideDaylight(68.5, 18, at('2026-06-21T23:00:00Z'))).toBeNull()
  })
})

describe('route and wording', () => {
  const wps = [{ ...M, name: 'ESMS' }, { lat: 56, lng: 13.4 }, { lat: 56.69, lng: 12.82, name: 'ESMT' }]
  const eta = [at('2026-12-25T14:00:00Z'), at('2026-12-25T15:00:00Z'), at('2026-12-25T16:30:00Z')]
  it('checks take-offs and landings only', () => {
    const i = routeDaylight(wps, eta)
    expect(i.map(x => [x.name, x.role, x.night])).toEqual([['ESMT', 'destination', true]])
    expect(daylightText(i[0]!)).toMatch(/^Arrival at ESMT about 16:30Z is after sunset \(14:\d\dZ\): night VFR rules apply \(from 15:\d\dZ\)\.$/)
    expect(daylightText({ ...i[0]!, night: false, atMs: at('2026-12-25T15:00:00Z') })).toMatch(/civil twilight, night starts at 15:\d\dZ\.$/)
  })
  it('is a pre-flight warning only with planned times', () => {
    const profile = { totalNm: 70, altitudeProfile: [{ distNm: 0, altFt: 3000 }], airspaceBands: [], obstacles: [], landmarks: [] } as unknown as VirtualRadarProfile
    const run = (etaMs: number[] | null) => computeWarnings(profile, [], undefined, wps, [], undefined, false, undefined, undefined, { etaMs })
    expect(run(eta)).toMatchObject([{ level: 'warn', code: 'outside-daylight', title: 'Arrival at night: ESMT' }])
    expect(run(null)).toEqual([])
  })
})

describe('effectiveLegWind', () => {
  const g = { dirDeg: 270, speedKts: 20 }, f = { dirDeg: 90, speedKts: 5 }
  it('completes a half entry from the global wind, else the forecast', () => {
    expect(effectiveLegWind({ windDir: 180 }, g, f)).toEqual({ dirDeg: 180, speedKts: 20 })
    expect(effectiveLegWind({ windSpd: 0 }, null, f)).toEqual({ dirDeg: 90, speedKts: 0 })
    expect(effectiveLegWind({ windDir: 180, windSpd: 9 }, g)).toEqual({ dirDeg: 180, speedKts: 9 })
    expect(effectiveLegWind({}, g, f)).toEqual(g)
    expect(effectiveLegWind({ windDir: 180 }, null, null)).toBeNull()
  })
})
