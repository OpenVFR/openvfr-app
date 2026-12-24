import { describe, expect, it } from 'vitest'
import { filterNotamsNearRoute, notamRoutePosition } from './notamRouteFilter'

/** A box of w x h NM around a centre, with corners only. */
const box = (lat: number, lng: number, wNm: number, hNm: number) => {
  const dy = hNm / 120, dx = wNm / 120 / Math.cos((lat * Math.PI) / 180)
  return { lat: null, lon: null, radiusNm: null, polygon: { type: 'Polygon' as const, coordinates: [[[lng - dx, lat - dy], [lng + dx, lat - dy], [lng + dx, lat + dy], [lng - dx, lat + dy], [lng - dx, lat - dy]]] } }
}

describe('NOTAM areas near the route', () => {
  // M3010/26: military flying without lights over the German Bight, 90 x 90 NM.
  const bight = { lat: null, lon: null, radiusNm: null, polygon: { type: 'Polygon' as const, coordinates: [[[6.5, 53.5], [9, 53.5], [9, 55], [6.5, 55], [6.5, 53.5]]] } }
  it('keeps a large area the route flies into, far from its corners', () => {
    const wangeroogeHelgoland = [{ lat: 53.78, lng: 7.91 }, { lat: 54.18, lng: 7.92 }]
    expect(filterNotamsNearRoute([bight], wangeroogeHelgoland)).toHaveLength(1)
    const across = [{ lat: 54.2, lng: 5.5 }, { lat: 54.3, lng: 10 }]   // no route point inside, both edges crossed
    expect(filterNotamsNearRoute([bight], across)).toHaveLength(1)
  })
  it('keeps it for an aerodrome inside', () => {
    expect(filterNotamsNearRoute([bight], [{ lat: 54.18, lng: 7.92 }], 25)).toHaveLength(1)
  })
  it('measures to the edge, not the corner', () => {
    const route = [{ lat: 59, lng: 17.9 }, { lat: 59, lng: 18.1 }]
    expect(filterNotamsNearRoute([box(59 + 14 / 60, 18, 60, 20)], route)).toHaveLength(1)   // edge 4 NM north
    expect(filterNotamsNearRoute([box(59 + 16 / 60, 18, 60, 20)], route)).toHaveLength(0)   // edge 6 NM north
  })
  it('places an area where the route enters it', () => {
    const route = [{ lat: 58, lng: 18 }, { lat: 60, lng: 18 }]
    const p = notamRoutePosition(box(59, 18, 40, 40), route)!
    expect(p.lateralNm).toBe(0)
    expect(p.alongNm).toBeGreaterThan(39)
    expect(p.alongNm).toBeLessThan(41)
  })
})
