import { describe, it, expect } from 'vitest'
import { requiredDistanceM, parseMetarTempC, bestRunwayFit, runwaysAllowStop, runwayShortfalls, runwaysByIcao } from './runwayPerformance'

const p = { takeoffDist50ftM: 400, landingDist50ftM: 350 }

describe('requiredDistanceM', () => {
  it('applies only the safety factor at sea level, ISA, paved', () => {
    expect(requiredDistanceM(p, 'takeoff', { elevationFt: 0, surface: 'ASPH' })).toBe(532)
    expect(requiredDistanceM(p, 'landing', { elevationFt: 0, surface: 'CONC' })).toBe(501)
  })
  it('adds elevation, heat and grass', () => {
    // 2,000 ft: +20 %; ISA there 11 °C, 31 °C is 20 above: +20 %; grass +20 %
    expect(requiredDistanceM(p, 'takeoff', { elevationFt: 2000, surface: 'GRASS', tempC: 31 })).toBe(Math.round(400 * 1.2 * (1 + 0.1 * (31 - (15 - 3.96)) / 10) * 1.2 * 1.33))
    // Cold does not shorten it
    expect(requiredDistanceM(p, 'takeoff', { elevationFt: 0, surface: 'ASPH', tempC: -10 })).toBe(532)
  })
  it('is null without a distance', () => {
    expect(requiredDistanceM({}, 'takeoff', { elevationFt: 0, surface: 'ASPH' })).toBeNull()
  })
})

describe('parseMetarTempC', () => {
  it('reads the temperature group', () => {
    expect(parseMetarTempC('ESSB 111020Z 24012KT 9999 FEW030 08/03 Q1013')).toBe(8)
    expect(parseMetarTempC('ESNQ 111020Z 00000KT CAVOK M12/M15 Q1030')).toBe(-12)
    expect(parseMetarTempC('ESSB 111020Z 24012KT 9999 Q1013')).toBeNull()
  })
})

describe('runway fit', () => {
  const rwys = [{ designator: '03/21', lengthM: 500, surface: 'GRASS' }, { designator: '12/30', lengthM: 600, surface: 'ASPH' }]
  it('picks the runway with most to spare', () => {
    const f = bestRunwayFit(p, 'takeoff', rwys, 0)!
    expect(f.runway.designator).toBe('12/30')
    expect(f.ok).toBe(true)
  })
  it('a stop needs both landing and take-off', () => {
    expect(runwaysAllowStop(p, rwys, 0)).toBe(true)
    expect(runwaysAllowStop({ takeoffDist50ftM: 500, landingDist50ftM: 350 }, rwys, 0)).toBe(false)
    expect(runwaysAllowStop({}, [{ lengthM: 100, surface: 'GRASS' }], 0)).toBe(true)
  })
  it('lists shortfalls at route aerodromes', () => {
    const ads = runwaysByIcao({ features: [{ properties: { icao: 'ESXX', elevation_ft: 1000, runways: [{ designator: '09/27', length_m: 550, surface: 'ASPH' }] } }] })
    const r = runwayShortfalls(p, [{ icao: 'ESXX', role: 'destination', ops: ['landing'] }, { icao: 'ESXX', role: 'departure', ops: ['takeoff'] }], ads)
    // 1,000 ft: landing 350 x 1.1 x 1.43 = 551 m, take-off 400 x 1.1 x 1.33 = 585 m; runway 550 m
    expect(r.map(x => [x.op, x.requiredM])).toEqual([['landing', 551], ['takeoff', 585]])
    expect(runwayShortfalls(p, [{ icao: 'ESXX', role: 'destination', ops: ['landing'] }], ads, new Map())).toHaveLength(1)
    expect(runwayShortfalls({}, [{ icao: 'ESXX', role: 'destination', ops: ['landing'] }], ads)).toEqual([])
  })
  it('uses the end TORA / LDA, then the strip value, then the length', () => {
    // 600 m strip; take-off from 09 is 600, landing on 27 only 500 (displaced threshold), landing on 09 520.
    const ads = runwaysByIcao({ features: [{ properties: { icao: 'ESXX', elevation_ft: 0, runways: [{
      designator: '09/27', length_m: 600, surface: 'ASPH',
      declared_distances: { tora: 560, lda: 500 },
      thresholds: [
        { designator: '09', lat: 59, lon: 18, true_brg: 90, declared_distances: { tora: 600, lda: 520 } },
        { designator: '27', declared_distances: { tora: 560, lda: 500 }, displaced_m: 100 },
      ],
    }] } }] })
    // The wind (direction) is not known when planning: every end must do. Sea level, paved: landing needs 350 x 1.43 = 501 m:
    // 09 (LDA 520) would, 27 (LDA 500) does not -> short; take-off 400 x 1.33 = 532: 09 600 and 27 560 both do.
    const short0 = runwayShortfalls(p, [{ icao: 'ESXX', role: 'destination', ops: ['landing', 'takeoff'] }], ads)
    expect(short0.map(x => [x.op, x.available.distanceM, x.available.end])).toEqual([['landing', 500, '27']])
    const f = bestRunwayFit(p, 'takeoff', ads.get('ESXX')!.runways, 0)!
    expect(f.available).toEqual({ distanceM: 560, end: '27', source: 'end', kind: 'TORA' })
    // Needs 551 m to land at 1,000 ft: the 600 m length would pass, the shortest LDA does not.
    const short = runwayShortfalls(p, [{ icao: 'ESXX', role: 'destination', ops: ['landing'] }],
      new Map([['ESXX', { ...ads.get('ESXX')!, elevationFt: 1000 }]]))
    expect(short.map(x => [x.op, x.available.distanceM, x.available.end])).toEqual([['landing', 500, '27']])
  })
  it('falls back to the strip-level declared distance when no end has its own', () => {
    const ads = runwaysByIcao({ features: [{ properties: { icao: 'ESXX', elevation_ft: 0, runways: [{
      designator: '09/27', length_m: 600, surface: 'ASPH', declared_distances: { tora: 600, lda: 450 },
      thresholds: [{ designator: '09', lat: 59, lon: 18 }, { designator: '27' }],
    }] } }] })
    const short = runwayShortfalls(p, [{ icao: 'ESXX', role: 'destination', ops: ['landing'] }], ads)
    expect(short.map(x => [x.available.distanceM, x.available.source, x.available.kind])).toEqual([[450, 'strip', 'LDA']])
  })
})

describe('runway fit: a computed 0 m end', () => {
  it('is reported as too short, not skipped as unknown', () => {
    const p = { takeoffDist50ftM: 400, landingDist50ftM: 350 }
    const rwys = [{ lengthM: 600, surface: 'ASPH', ends: [{ designator: '09', ldaM: 520 }, { designator: '27', displacedM: 700 }] }]
    const fit = bestRunwayFit(p, 'landing', rwys, 0)!
    expect(fit.ok).toBe(false)
    expect(fit.available.distanceM).toBe(0)
    expect(runwaysAllowStop(p, rwys, 0)).toBe(false)
    expect(bestRunwayFit(p, 'landing', [{ lengthM: 0, surface: 'ASPH' }], 0)).toBeNull()      // nothing known: no verdict
  })
})

