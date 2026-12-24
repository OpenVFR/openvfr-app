import { describe, it, expect } from 'vitest'
import { crosswindExceedances, thresholdsByIcao, metarSurfaceWind, windsForUse, type CrosswindUse } from './crosswindCheck'
import type { ParsedWind } from './fetchWx'

const fc = {
  features: [{
    properties: {
      icao: 'ESXX',
      runways: [{ thresholds: [
        { designator: '09', mag_brg: 90, true_brg: 92 },
        { designator: '27', mag_brg: 270, true_brg: 272 },
      ] }],
    },
  }],
}
const ths = thresholdsByIcao(fc)
const w = (dirDeg: number, speedKt: number, gustKt: number | null = null): ParsedWind =>
  ({ dirDeg, speedKt, gustKt, variable: false, calm: false })
const use = (icao: string, role: string, wind: ParsedWind): CrosswindUse => ({ icao, role, atMs: null, winds: [{ wind, source: 'metar' }] })

describe('metarSurfaceWind', () => {
  it('finds the wind group in a whole METAR', () => {
    expect(metarSurfaceWind('ESSB 110850Z 18020G30KT 9999 FEW030 12/05 Q1012')).toMatchObject({ dirDeg: 180, speedKt: 20, gustKt: 30 })
    expect(metarSurfaceWind('ESSB 110850Z VRB02KT CAVOK 12/05 Q1012')?.variable).toBe(true)
    expect(metarSurfaceWind('ESSB 110850Z 9999 Q1012')).toBeNull()
  })
})

describe('crosswindExceedances', () => {
  it('reads thresholds', () => {
    expect(ths.get('ESXX')?.map(t => t.designator)).toEqual(['09', '27'])
  })
  it('flags a crosswind above the limit on the best runway', () => {
    const r = crosswindExceedances([use('ESXX', 'destination', w(180, 20))], ths, 15)
    expect(r).toHaveLength(1)
    expect(r[0].crosswindKt).toBe(20)
    expect(r[0].windText).toBe('180/20 kt')
  })
  it('uses the gust', () => {
    expect(crosswindExceedances([use('ESXX', 'departure', w(180, 10, 18))], ths, 15)).toHaveLength(1)
  })
  it('passes when a runway is nearly into wind', () => {
    expect(crosswindExceedances([use('ESXX', 'departure', w(100, 25))], ths, 15)).toEqual([])
  })
  it('skips without a limit, wind or runway data', () => {
    expect(crosswindExceedances([use('ESXX', 'x', w(180, 30))], ths, 0)).toEqual([])
    expect(crosswindExceedances([use('ESYY', 'x', w(180, 30))], ths, 15)).toEqual([])
    expect(crosswindExceedances([{ ...use('ESXX', 'x', w(0, 0)), winds: [] }], ths, 15)).toEqual([])
  })
})

describe('wind for the planned time', () => {
  const NOW = Date.parse('2026-12-24T09:00:00Z'), H = 3_600_000
  const metar = w(270, 5)
  const taf = 'TAF ESXX 240500Z 2406/2506 27005KT 9999 BECMG 2412/2414 18020KT TEMPO 2418/2422 18015G30KT'
  const at = (h: number) => windsForUse({ metar, taf, atMs: NOW + h * H, nowMs: NOW })?.map(x => `${x.source} ${x.kind ?? ''} ${x.wind.dirDeg}/${x.wind.speedKt}`)

  it('uses the report now, and for the next hour', () => {
    expect(windsForUse({ metar, taf, atMs: null, nowMs: NOW })).toMatchObject([{ source: 'metar' }])
    expect(at(1)).toEqual(['metar  270/5'])
  })
  it('later: every wind the forecast gives around that time', () => {
    expect(at(1.5)).toEqual(['taf BASE 270/5'])
    // Until the change is complete the earlier wind can still blow.
    expect(at(4)).toEqual(['taf BASE 270/5', 'taf BECMG 180/20'])
    expect(at(10)).toEqual(['taf BECMG 180/20', 'taf TEMPO 180/15'])
  })
  it('null when no forecast covers it', () => {
    expect(at(30)).toBeUndefined()
    expect(windsForUse({ metar, atMs: NOW + 5 * H, nowMs: NOW })).toBeNull()
    expect(windsForUse({ taf, atMs: NOW, nowMs: NOW })).toMatchObject([{ source: 'taf' }])
  })
  it('a PROB group with its own hours counts', () => {
    const prob = windsForUse({ taf: 'TAF ESXX 240500Z 2406/2506 27005KT 9999 PROB30 2412/2416 18025G40KT', atMs: NOW + 4 * H, nowMs: NOW })!
    expect(crosswindExceedances([{ icao: 'ESXX', role: 'destination', atMs: NOW + 4 * H, winds: prob }], ths, 15)).toMatchObject([{ crosswindKt: 40, kind: 'PROB30' }])
  })
  it('a forecast without a readable wind is no check', () => {
    expect(windsForUse({ taf: 'TAF ESXX 240500Z 2406/2506 /////KT 9999', atMs: NOW + 4 * H, nowMs: NOW })).toBeNull()
  })
  it('warns on the worst of them', () => {
    const winds = windsForUse({ taf, atMs: NOW + 10 * H, nowMs: NOW })!
    expect(crosswindExceedances([{ icao: 'ESXX', role: 'destination', atMs: NOW + 10 * H, winds }], ths, 15)).toMatchObject([{ crosswindKt: 30, kind: 'TEMPO', source: 'taf' }])
  })
  it('leaves out closed runway directions', () => {
    const u = use('ESXX', 'destination', w(180, 20))
    expect(crosswindExceedances([{ ...u, endClosed: e => e === '09' }], ths, 15)).toMatchObject([{ runway: '27' }])
    expect(crosswindExceedances([{ ...u, endClosed: () => true }], ths, 15)).toEqual([])
  })
})
