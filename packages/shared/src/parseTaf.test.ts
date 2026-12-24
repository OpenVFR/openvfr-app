import { describe, it, expect } from 'vitest'
import { tafChangeIcaos, parseTaf, getActiveTafConditions, buildTafTimeline } from './parseTaf'

const NOW = Date.UTC(2026, 9, 9, 12, 0)
// TAF issued 09 12:00, valid 09 12:00 -> 10 18:00 with a BECMG at 14:00 (2 h out).
const SOON = 'TAF ESSA 091100Z 0912/1018 24010KT 9999 SCT030 BECMG 0914/0916 30015KT'
const LATER = 'TAF ESSB 091100Z 0912/1018 24010KT 9999 SCT030 BECMG 1006/1008 30015KT'

describe('tafChangeIcaos', () => {
  it('lists only stations with a trend change inside the warning window', () => {
    expect(tafChangeIcaos([
      { icao: 'ESSA', taf: SOON },
      { icao: 'ESSB', taf: LATER },
      { icao: 'ESKN', taf: null },
    ], NOW)).toEqual(['ESSA'])
  })
})

describe('BECMG', () => {
  const ref = Date.UTC(2026, 2, 12, 12)
  const TAF = 'TAF ESSA 121100Z 1212/1312 24010KT 9999 BKN008 BECMG 1215/1217 4000 BR'

  it('keeps what the group does not mention (wind and cloud carry over)', () => {
    const periods = parseTaf(TAF, ref)!
    const becmg = periods.find((p) => p.kind === 'BECMG')!
    expect(becmg.visM).toBe(4000)
    expect(becmg.wind?.dirDeg).toBe(240)
    expect(becmg.clouds.length).toBe(1)
  })

  it('the last group holds to the end of the TAF validity, not the end of its transition window', () => {
    const periods = parseTaf(TAF, ref)!
    const becmg = periods.find((p) => p.kind === 'BECMG')!
    expect(becmg.toMs).toBe(Date.UTC(2026, 2, 13, 12))
    expect(getActiveTafConditions(periods, Date.UTC(2026, 2, 12, 20))?.visM).toBe(4000)
  })
})

describe('the worst that is forecast is shown', () => {
  const ref = Date.parse('2026-12-31T23:30:00Z')
  const rules = (taf: string, at = ref) => buildTafTimeline(parseTaf(taf, at)).map((h) => h.flightRule)
  it('PROB40 with its own window', () => {
    const r = rules('TAF ESSA 312330Z 0100/0124 24008KT 9999 SCT030 PROB40 0103/0108 0300 FG VV001')
    expect(r.slice(0, 9)).toEqual(['VFR', 'VFR', 'VFR', 'LIFR', 'LIFR', 'LIFR', 'LIFR', 'LIFR', 'VFR'])
  })
  it('overlapping temporary groups: the worst, not the first', () => {
    const p = parseTaf('TAF ESSA 312330Z 0100/0124 24008KT 9999 SCT030 TEMPO 0100/0106 5000 TEMPO 0100/0106 0800', ref)!
    expect(getActiveTafConditions(p, Date.parse('2027-01-01T02:00:00Z'))!.visM).toBe(800)
  })
  it('an improving BECMG counts from the end of its window, a worsening one from the start', () => {
    expect(rules('TAF ESSA 312330Z 0100/0106 24008KT 0600 FG BECMG 0102/0104 9999 SCT030')).toEqual(['LIFR', 'LIFR', 'LIFR', 'LIFR', 'VFR', 'VFR'])
    expect(rules('TAF ESSA 312330Z 0100/0106 24008KT 9999 SCT030 BECMG 0102/0104 0600 FG')).toEqual(['VFR', 'VFR', 'LIFR', 'LIFR', 'LIFR', 'LIFR'])
  })
  it('a cancelled TAF is no forecast', () => expect(parseTaf('TAF AMD ESSA 312330Z 0100/0124 CNL', ref)).toBeNull())
  it('a TAF from February read on 1 March', () => {
    const now = Date.parse('2027-03-01T19:00:00Z')
    const p = parseTaf('TAF ESSA 281730Z 2818/0124 24008KT 9999 SCT030', now)!
    expect(new Date(p[0]!.fromMs).toISOString()).toBe('2027-02-28T18:00:00.000Z')
    expect(getActiveTafConditions(p, now)).not.toBeNull()
  })
})
