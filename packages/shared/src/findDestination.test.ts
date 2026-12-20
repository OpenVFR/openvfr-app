import { describe, it, expect } from 'vitest'
import { isRouteEnd, parseAerodromesGeoJson, filterAndSortAerodromes, runwayMeetsMin } from './findDestination'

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
