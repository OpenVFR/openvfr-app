import { describe, it, expect } from 'vitest'
import { heightLabel } from './units'

describe('heightLabel', () => {
  it('feet with the aviation units, metres with the metric ones', () => {
    expect(heightLabel(1436, { distance: 'nm' })).toBe('1,436 ft')
    expect(heightLabel(1436, { distance: 'km' })).toBe('438 m')
  })
})
