import { describe, expect, it } from 'vitest'
import { resolveGpxPoint } from './gpxLookup'

const lookup = new Map([['ESSB', { lat: 59.3544, lng: 17.9417, name: 'ESSB' }], ['N', { lat: 57.0, lng: 12.0, name: 'N' }]])

describe('resolveGpxPoint', () => {
  it('snaps a point to the known one of the same name nearby', () => {
    expect(resolveGpxPoint({ lat: 59.355, lng: 17.94, name: 'essb', note: 'x' }, lookup)).toEqual({ lat: 59.3544, lng: 17.9417, name: 'ESSB', note: 'x' })
  })
  it('keeps the file position when the same-named point is far away', () => {
    const wp = { lat: 59.6, lng: 17.9, name: 'N' }
    expect(resolveGpxPoint(wp, lookup)).toBe(wp)
  })
  it('keeps unknown points', () => {
    const wp = { lat: 59.6, lng: 17.9, name: 'FARM' }
    expect(resolveGpxPoint(wp, lookup)).toBe(wp)
  })
})
