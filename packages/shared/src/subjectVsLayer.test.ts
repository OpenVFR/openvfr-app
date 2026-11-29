import { describe, it, expect } from 'vitest'
import { subjectVsLayer } from './subjectVsLayer'

const tma = { lower: '1500ft MSL', upper: 'FL065', lower_ft: 1500, upper_ft: 6500 }

describe('subjectVsLayer', () => {
  it('says nothing without a top altitude', () => {
    expect(subjectVsLayer(null, tma)).toBeNull()
    expect(subjectVsLayer(undefined, tma)).toBeNull()
  })
  it('below the floor, inside, above the ceiling', () => {
    expect(subjectVsLayer(1000, tma)).toBe('Below this layer')
    expect(subjectVsLayer(1600, tma)).toBe('Reaches into this layer')
    expect(subjectVsLayer(7000, tma)).toBe('Above this layer')
  })
  it('does not guess for AGL / GND limits (ground height unknown)', () => {
    expect(subjectVsLayer(500, { lower: 'GND', upper: '2000ft AGL', lower_ft: 0, upper_ft: 2000 })).toBeNull()
    expect(subjectVsLayer(500, { lower: '1000ft AGL', upper: 'FL095', lower_ft: 1000, upper_ft: 9500 })).toBeNull()
  })
  it('an unlimited ceiling is reached, never exceeded', () => {
    expect(subjectVsLayer(9000, { lower: 'FL065', upper: 'UNL', lower_ft: 6500 })).toBe('Reaches into this layer')
  })
})
