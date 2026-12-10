import { describe, it, expect } from 'vitest'
import { serviceLabel, serviceRank, sortFrequencies } from './radioFrequencies'

describe('radioFrequencies', () => {
  it('lists in reading order, stable among equals', () => {
    const got = sortFrequencies([
      { service: 'APP', freq_mhz: 124.68 }, { service: 'TWR', freq_mhz: 118.6 }, { service: 'ATIS', freq_mhz: 118.38 },
      { service: 'APP', freq_mhz: 124.205 }, { service: 'WEIRD', freq_mhz: 1 }, { service: 'SMC', freq_mhz: 121.9 },
    ])
    expect(got.map((f) => f.freq_mhz)).toEqual([118.38, 121.9, 118.6, 124.68, 124.205, 1])
  })
  it('labels services readably', () => {
    expect(serviceLabel('ACS')).toBe('ACC')
    expect(serviceLabel('SMC')).toBe('GROUND')
    expect(serviceLabel('XYZ')).toBe('XYZ')
    expect(serviceRank('twr')).toBeLessThan(serviceRank('app'))
  })
})
