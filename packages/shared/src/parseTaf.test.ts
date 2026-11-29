import { describe, it, expect } from 'vitest'
import { tafChangeIcaos, parseTaf, getActiveTafConditions } from './parseTaf'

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
