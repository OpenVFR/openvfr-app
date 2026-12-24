import { describe, it, expect } from 'vitest'

import { plannedAltitudeLine, buildVirtualRadarProfile, DEFAULT_PERF_MODEL, distanceAlongRouteNm, routeLengthNm } from './virtualRadarCalc'
describe('plannedAltitudeLine on a short route', () => {
  const prof = [
    { distNm: 0, altFt: 1700 }, { distNm: 2.7, altFt: 1700 },
    { distNm: 2.7, altFt: 2000 }, { distNm: 5.43, altFt: 2000 },
    { distNm: 5.43, altFt: 3500 }, { distNm: 7.96, altFt: 3500 },
  ]
  it('keeps the climbs of earlier legs when the final descent does not fit', () => {
    const line = plannedAltitudeLine(prof, 7.96, DEFAULT_PERF_MODEL, 88, 245)
    // Not a straight line from departure to arrival: the early legs climb.
    expect(line.length).toBeGreaterThan(3)
    expect(Math.max(...line.map((p) => p.altFt))).toBeGreaterThan(1500)
    expect(line[0]).toEqual({ distNm: 0, altFt: 88 })
    expect(line[line.length - 1]).toEqual({ distNm: 7.96, altFt: 245 })
  })
  it('is unchanged when the descent fits', () => {
    const long = [{ distNm: 0, altFt: 3500 }, { distNm: 54, altFt: 3500 }]
    const line = plannedAltitudeLine(long, 54, DEFAULT_PERF_MODEL, 20, 20)
    expect(line.some((p) => p.altFt === 3500 && p.distNm > 10 && p.distNm < 45)).toBe(true)
    expect(line[line.length - 1].altFt).toBe(20)
  })
})

describe('the route profile and gliding sectors', () => {
  const square = (name: string, cls: string, type: string) => ({
    type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates: [[[13.4, 55.4], [13.6, 55.4], [13.6, 55.6], [13.4, 55.6], [13.4, 55.4]]] },
    properties: { name, class: cls, type, lower: 'SFC', upper: 'FL060', lower_ft: 0, upper_ft: 6000 },
  })
  const run = (...features: ReturnType<typeof square>[]) => buildVirtualRadarProfile(
    [{ name: 'A', lat: 55.5, lng: 13.3 }, { name: 'B', lat: 55.5, lng: 13.7 }] as never, [],
    { type: 'FeatureCollection', features } as never, { type: 'FeatureCollection', features: [] } as never,
  ).airspaceBands.map(b => b.name)

  it('draws a glider site and a model area, but not a federation\'s gliding sector (a band per sector would swamp the chart)', () => {
    expect(run(square('SITE', 'GLDR', 'GLDR'), square('MODEL', 'MODEL', 'MODEL'), square('SECTOR', 'GLDR', 'GLIDING')).sort()).toEqual(['MODEL', 'SITE'])
    expect(run(square('SECTOR', 'GLDR', 'GLIDING'))).toEqual([])
    expect(run(square('LNG', 'MODEL', 'DRONE'))).toEqual([])   // a rule for drones only
  })
})

describe('distanceAlongRouteNm on a route that runs over its own track', () => {
  const A = { lat: 59.0, lng: 18.0 }, B = { lat: 59.0, lng: 19.0 }
  const outAndBack = [A, B, A]
  const mid = { lat: 59.0, lng: 18.5 }

  it('route length is the whole there-and-back distance', () => {
    const one = routeLengthNm([A, B])
    expect(routeLengthNm(outAndBack)).toBeCloseTo(2 * one, 1)
  })

  it('the end of an out-and-back is at the full length, not 0', () => {
    expect(distanceAlongRouteNm(outAndBack, A)).toBeCloseTo(0, 1)  // the start itself: either end is the same place
    expect(distanceAlongRouteNm(outAndBack, A, routeLengthNm(outAndBack))).toBeCloseTo(routeLengthNm(outAndBack), 1)
  })

  it('on the way back the hint keeps the marker on the return leg', () => {
    const total = routeLengthNm(outAndBack)
    expect(distanceAlongRouteNm(outAndBack, mid, 0.1 * total)).toBeCloseTo(total * 0.25, 0)
    expect(distanceAlongRouteNm(outAndBack, mid, 0.8 * total)).toBeCloseTo(total * 0.75, 0)
  })

  it('a plain route is unchanged', () => {
    const one = routeLengthNm([A, B])
    expect(distanceAlongRouteNm([A, B], mid)).toBeCloseTo(one / 2, 1)
  })
})

describe('terrainProfileFromLookup on a partly covered route (offline, a country without terrain)', () => {
  it('marks the uncovered samples noData and terrainGapNm adds up their distance', async () => {
    const { terrainProfileFromLookup, terrainGapNm } = await import('./virtualRadarCalc')
    const samples = [0, 1, 2, 3, 4].map(d => ({ distNm: d, lat: 55, lng: 13 + d }))
    // covered up to lng 14, nothing past it
    const pts = await terrainProfileFromLookup(samples, { elevationFt: async (_lat, lng) => (lng <= 14 ? 300 : null) })
    expect(pts.map(p => p.elevFt)).toEqual([300, 300, 300, 300, 300])
    expect(pts.map(p => !!p.noData)).toEqual([false, false, true, true, true])
    expect(terrainGapNm(pts)).toBeCloseTo(2.5)
    expect(terrainGapNm(pts.slice(0, 2))).toBe(0)
  })
})
