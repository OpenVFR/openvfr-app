import { describe, expect, it } from 'vitest'
import { daylightText, outsideDaylight, routeDaylight } from './daylight'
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
  it('polar night is night, with a twilight around noon', () => {
    const kiruna = (iso: string) => outsideDaylight(68.4, 20.3, at(iso))
    expect(kiruna('2026-12-20T22:00:00Z')).toMatchObject({ event: 'no-sunrise', night: true })
    expect(kiruna('2026-12-20T10:45:00Z')).toMatchObject({ event: 'no-sunrise', night: false })
    expect(daylightText({ name: 'ESNQ', role: 'destination', atMs: at('2026-12-20T22:00:00Z'), ...kiruna('2026-12-20T22:00:00Z')! }))
      .toBe('Arrival at ESNQ about 22:00Z: the sun does not rise there that day. Night VFR rules apply.')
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
