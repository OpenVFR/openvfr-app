import { describe, it, expect } from 'vitest'
import { pointAlong } from './useRoutePreview'

describe('pointAlong (route preview position)', () => {
  const pts = [
    { lng: 11, lat: 47, altM: 600, distNm: 0 },
    { lng: 11.1, lat: 47, altM: 2000, distNm: 4 },
    { lng: 11.1, lat: 47, altM: 2500, distNm: 4 },   // level step at a turning point
    { lng: 11.1, lat: 47.1, altM: 2500, distNm: 10 },
  ]
  it('interpolates position and altitude', () => {
    const p = pointAlong(pts, 2)!
    expect(p.lng).toBeCloseTo(11.05, 6)
    expect(p.altFt).toBeCloseTo(1300 / 0.3048, 3)
    expect(p.trackDeg).toBeCloseTo(90, 0)
  })
  it('after a level step the track is the next leg, not the zero-length step', () => {
    const p = pointAlong(pts, 6)!
    expect(p.trackDeg).toBeLessThan(5)
    expect(p.altFt).toBeCloseTo(2500 / 0.3048, 3)
  })
  it('clamps to the ends; too short a path gives nothing', () => {
    expect(pointAlong(pts, 99)!.lat).toBeCloseTo(47.1, 6)
    expect(pointAlong([pts[0]!], 0)).toBeNull()
  })
})
