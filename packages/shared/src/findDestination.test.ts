import { describe, it, expect } from 'vitest'
import { isRouteEnd, parseAerodromesGeoJson, filterAndSortAerodromes, runwayMeetsMin, computeGlideRangeNm, glideReachNm, type AerodromeEntry } from './findDestination'

describe('isRouteEnd', () => {
  const route = [{ lat: 59, lng: 18 }, { lat: 59.5, lng: 18.5 }]
  it('true only for the last waypoint', () => {
    expect(isRouteEnd(route, 59.5, 18.5)).toBe(true)
    expect(isRouteEnd(route, 59.5001, 18.5001)).toBe(true)
    expect(isRouteEnd(route, 59, 18)).toBe(false)
    expect(isRouteEnd([], 59, 18)).toBe(false)
    expect(isRouteEnd(undefined, 59, 18)).toBe(false)
  })
})

describe('minimum runway filter', () => {
  const fc = { features: [{
    geometry: { coordinates: [18, 59] as [number, number] },
    properties: { icao: 'ESXX', name: 'X', runways: [{ designator: '09/27', length_m: 800, surface: 'ASPH',
      declared_distances: { tora: 600, lda: 550 },
      thresholds: [
        { designator: '09', lat: 59, lon: 18, declared_distances: { tora: 700, lda: 650 } },
        { designator: '27', declared_distances: { tora: 600, lda: 550 }, displaced_m: 100 },
      ] }] },
  }] }
  it('uses the distance usable for take-off and landing, not the length', () => {
    const [a] = parseAerodromesGeoJson(fc)
    expect(a!.maxRunwayM).toBe(800)
    expect(a!.usableRunwayM).toBe(650)
    const find = (minRunwayM: number) => filterAndSortAerodromes([a!], { lat: 59, lng: 18 }, null, { minRunwayM }, null).length
    expect(find(650)).toBe(1)
    expect(find(700)).toBe(0)
  })
  it('falls back to the length, and keeps aerodromes with no runway data', () => {
    expect(runwayMeetsMin({ maxRunwayM: 800 }, 700)).toBe(true)
    expect(runwayMeetsMin({ maxRunwayM: 600, usableRunwayM: 0 }, 700)).toBe(false)
    expect(runwayMeetsMin({ maxRunwayM: 0 }, 700)).toBe(true)
  })
})

describe('glide reach', () => {
  it('uses the height above the aerodrome, not above sea level', () => {
    expect(glideReachNm(3000, 0, 15)).toBeCloseTo(7.41, 2)
    expect(glideReachNm(3000, 1500, 15)).toBeCloseTo(3.70, 2)
    expect(glideReachNm(1600, 1500, 15)).toBeNull()
    expect(glideReachNm(3000, 0, 0)).toBeNull()
  })

  it('does not tag an elevated aerodrome beyond its own reach as GLIDE', () => {
    const ad = (icao: string, lat: number, elevationFt: number): AerodromeEntry => ({
      icao, name: icao, lat, lng: 15, elevationFt, maxRunwayM: 800, surfaces: [], fuel: [], type: 'AD', pprMode: 'unknown',
    } as unknown as AerodromeEntry)
    const centre = { lat: 60, lng: 15, altFt: 3000 }
    expect(computeGlideRangeNm(centre, { glideRatio: 15 })).toBeCloseTo(7.4, 1)   // to sea level
    // Both ~5 NM away: in reach at sea level, out of reach at 1500 ft (~3.7 NM).
    const res = filterAndSortAerodromes([ad('HIGH', 60 + 5 / 60, 1500), ad('LOW', 60 - 5 / 60, 0)], centre, null, {}, 15)
    expect(res.find(r => r.icao === 'LOW')!.withinGlide).toBe(true)
    expect(res.find(r => r.icao === 'HIGH')!.withinGlide).toBe(false)
    // an aerodrome with no elevation in the data (an unverified strip) is never in reach: it could be high ground
    const unknown = { ...ad('NOELEV', 60 - 1 / 60, 0), elevationKnown: false }
    expect(filterAndSortAerodromes([unknown], centre, null, {}, 15)[0]!.withinGlide).toBe(false)
  })
})
