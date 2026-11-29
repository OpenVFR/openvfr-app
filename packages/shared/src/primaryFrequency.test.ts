import { describe, it, expect } from 'vitest'
import { primaryFrequency } from './primaryFrequency'

const f = (service: string, freq_mhz: number | null) => ({ service, freq_mhz })

describe('primaryFrequency', () => {
  it('prefers tower over the others, whatever the list order', () => {
    expect(primaryFrequency([f('ATIS', 132.755), f('APP', 129.555), f('TWR', 130.705)])?.freq_mhz).toBe(130.705)
  })

  it('takes AFIS before an information or approach station', () => {
    expect(primaryFrequency([f('APP', 119.1), f('INFO', 124.855), f('AFIS', 118.2)])?.service).toBe('AFIS')
  })

  it('skips entries without a frequency', () => {
    expect(primaryFrequency([f('TWR', null), f('RADIO', 123.15)])?.service).toBe('RADIO')
  })

  it('gives the first listed frequency for other services only with anyService', () => {
    const list = [f('OTHER', 123.15), f('MET', 128.0)]
    expect(primaryFrequency(list)).toBeNull()
    expect(primaryFrequency(list, { anyService: true })?.freq_mhz).toBe(123.15)
  })

  it('handles an empty or missing list', () => {
    expect(primaryFrequency([])).toBeNull()
    expect(primaryFrequency(undefined, { anyService: true })).toBeNull()
  })
})
