import { describe, it, expect } from 'vitest'
import { metarNarrative } from './wxFormat'
import type { MetarDecoded } from './fetchWx'

const base = (qnh: string | null) => ({ qnh } as unknown as MetarDecoded)

describe('metarNarrative QNH', () => {
  it('hPa token', () => {
    expect(metarNarrative(base('Q1013')).some(l => l === 'QNH 1013 hPa.')).toBe(true)
  })
  it('inches of mercury are converted, not printed as hPa', () => {
    const line = metarNarrative(base('A2992')).find(l => l.startsWith('QNH'))
    expect(line).toBe('QNH 1013 hPa.')
  })
})
