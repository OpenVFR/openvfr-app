import { describe, it, expect } from 'vitest'
import { gpsFixToPosition } from './useGoFlying'

const fix = (over: Partial<Record<'altitude' | 'altitudeAccuracy' | 'speed' | 'heading', number | null>> = {}) => ({
  latitude: 59.3, longitude: 18.0, accuracy: 5,
  altitude: 100, altitudeAccuracy: 3, speed: 50, heading: 90,
  ...over,
})

describe('gpsFixToPosition', () => {
  it('converts a full fix (msl reference: altitude unchanged)', () => {
    const p = gpsFixToPosition(fix(), 'msl')
    expect(p.altFt).toBeCloseTo(328.084, 2)
    expect(p.speedKts).toBeCloseTo(97.19, 1)
    expect(p.trackDeg).toBe(90)
    expect(p.noAlt).toBeUndefined()
    expect(p.noSpeed).toBeUndefined()
    expect(p.rawAltM).toBe(100)
  })

  it('flags a missing speed (null) as noSpeed', () => {
    const p = gpsFixToPosition(fix({ speed: null }), 'msl')
    expect(p.noSpeed).toBe(true)
    expect(p.speedKts).toBe(0)
  })

  it('treats a NaN speed as missing, never as NaN knots (the flight log and alerts compare it)', () => {
    const p = gpsFixToPosition(fix({ speed: NaN }), 'msl')
    expect(p.noSpeed).toBe(true)
    expect(Number.isFinite(p.speedKts)).toBe(true)
  })

  it('treats a NaN heading (stationary) as 0', () => {
    expect(gpsFixToPosition(fix({ heading: NaN }), 'msl').trackDeg).toBe(0)
  })

  it('treats a NaN or null altitude as missing', () => {
    for (const altitude of [NaN, null]) {
      const p = gpsFixToPosition(fix({ altitude }), 'msl')
      expect(p.noAlt).toBe(true)
      expect(p.rawAltM).toBeUndefined()
      expect(p.altFt).toBe(0)
    }
  })

  it('applies the geoid for an ellipsoidal reference (Stockholm: geoid ~ 23 m above the ellipsoid)', () => {
    const p = gpsFixToPosition(fix({ altitude: 123 }), 'ellipsoid')
    expect(p.noAlt).toBeUndefined()
    expect(p.altFt / 3.28084).toBeLessThan(110)
    expect(p.altFt / 3.28084).toBeGreaterThan(90)
  })
})
