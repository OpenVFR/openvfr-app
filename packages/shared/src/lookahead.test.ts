import { describe, it, expect } from 'vitest'
import { lookaheadPath, accuracyRing, LOOKAHEAD_STEP_NM, ACCURACY_MAX_M } from './lookahead'
import { distanceNm, bearingDeg } from './routeCalc'

const o = { lat: 59.0, lng: 18.0 }

describe('lookaheadPath', () => {
  const pts = lookaheadPath(o.lat, o.lng, 90, 10)
  const onTrack = 10 / LOOKAHEAD_STEP_NM
  it('on-track samples plus fan', () => expect(pts).toHaveLength(onTrack + 4))
  it('leaves no gap a small area fits in, from the aircraft to the full distance', () => {
    for (const d of [2, 10, 45]) {
      const line = [o, ...lookaheadPath(o.lat, o.lng, 90, d).slice(0, -4)]
      for (let i = 1; i < line.length; i++) expect(distanceNm(line[i - 1], line[i])).toBeLessThan(LOOKAHEAD_STEP_NM + 0.01)
    }
  })
  it('last on-track sample at full distance on track', () => {
    const p = pts[onTrack - 1]
    expect(distanceNm(o, p)).toBeCloseTo(10, 1)
    expect(bearingDeg(o, p)).toBeCloseTo(90, 0)
  })
  it('fan points 15 deg either side', () => {
    const brgs = pts.slice(onTrack).map(p => Math.round(bearingDeg(o, p)))
    expect(brgs.sort((a, b) => a - b)).toEqual([75, 75, 105, 105])
  })
  it('wraps bearing through north', () => {
    const p = lookaheadPath(o.lat, o.lng, 5, 10)
    expect(p.every(q => Number.isFinite(q.lat) && Number.isFinite(q.lng))).toBe(true)
  })
})

describe('accuracyRing', () => {
  it('empty for good fixes', () => { expect(accuracyRing(o.lat, o.lng, 0)).toEqual([]); expect(accuracyRing(o.lat, o.lng, 20)).toEqual([]) })
  it('4 points at the accuracy radius', () => {
    const r = accuracyRing(o.lat, o.lng, 185.2)
    expect(r).toHaveLength(4)
    for (const p of r) expect(distanceNm(o, p)).toBeCloseTo(0.1, 2)
  })
  it('clamped', () => {
    const r = accuracyRing(o.lat, o.lng, 5000)
    for (const p of r) expect(distanceNm(o, p)).toBeCloseTo(ACCURACY_MAX_M / 1852, 2)
  })
})
