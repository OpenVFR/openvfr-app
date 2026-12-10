import { describe, it, expect } from 'vitest'
import { mslAltitudeFromFix, gpsAltitudeToMslM } from './gpsAltitude'

describe('mslAltitudeFromFix', () => {
  const malmo = { lat: 55.536, lng: 13.376 }
  it('prefers the OS sea-level altitude', () => {
    expect(mslAltitudeFromFix({ ...malmo, altitude: 50, mslAltitude: 15 })).toEqual({ mslM: 15, source: 'os-msl' })
  })
  it('subtracts the geoid height from the ellipsoidal altitude when the OS has none', () => {
    const r = mslAltitudeFromFix({ ...malmo, altitude: 50.3, mslAltitude: null })!
    expect(r.source).toBe('geoid')
    expect(r.mslM).toBeCloseTo(15, 0) // geoid ~35.3 m at Malmö
  })
  it('uses altitude as sea level when the ground check says so', () => {
    expect(mslAltitudeFromFix({ ...malmo, altitude: 15, mslAltitude: null }, 'msl')).toEqual({ mslM: 15, source: 'raw' })
  })
  it('gives no altitude (not an uncorrected one) outside the geoid grid', () => {
    expect(mslAltitudeFromFix({ lat: 80, lng: 15, altitude: 20, mslAltitude: null })).toBeNull()
    expect(mslAltitudeFromFix({ lat: 80, lng: 15, altitude: 20, mslAltitude: 5 })).toEqual({ mslM: 5, source: 'os-msl' })
    expect(mslAltitudeFromFix({ lat: 80, lng: 15, altitude: 20, mslAltitude: null }, 'msl')).toEqual({ mslM: 20, source: 'raw' })
  })
  it('gpsAltitudeToMslM: corrects only an ellipsoidal reference, never guesses', () => {
    expect(gpsAltitudeToMslM(350, 59.652, 17.919, 'ellipsoid')!).toBeCloseTo(326.8, 0)
    expect(gpsAltitudeToMslM(350, 59.652, 17.919, 'msl')).toBe(350)
    expect(gpsAltitudeToMslM(350, 80, 15, 'ellipsoid')).toBeNull()
    expect(gpsAltitudeToMslM(NaN, 59, 17, 'msl')).toBeNull()
  })
  it('returns null without any altitude', () => {
    expect(mslAltitudeFromFix({ ...malmo, altitude: null, mslAltitude: null })).toBeNull()
  })
  it('ignores a non-finite OS value', () => {
    expect(mslAltitudeFromFix({ ...malmo, altitude: 50.3, mslAltitude: NaN })!.source).toBe('geoid')
  })
})
