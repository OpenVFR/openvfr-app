import { describe, expect, it } from 'vitest'
import { fmtEte, fmtFuelTime, fmtStopTime, formatMinSec } from './durationLabels'

describe('duration labels', () => {
  it('fuel plan time never shows 60 minutes', () => {
    expect(fmtFuelTime(0)).toBe('0 min')
    expect(fmtFuelTime(42.2)).toBe('42 min')
    expect(fmtFuelTime(59.6)).toBe('1h 00min')
    expect(fmtFuelTime(119.7)).toBe('2h 00min')
    expect(fmtFuelTime(65)).toBe('1h 05min')
  })
  it('fuel stop time never shows 60 minutes', () => {
    expect(fmtStopTime(59.6)).toBe('1h 00')
    expect(fmtStopTime(119.7)).toBe('2h 00')
    expect(fmtStopTime(30)).toBe('30 min')
  })
  it('in-flight ETE never shows 60 minutes', () => {
    expect(fmtEte(59.7)).toBe('1h 0m')
    expect(fmtEte(119.7)).toBe('2h 0m')
    expect(fmtEte(75)).toBe('1h 15m')
    expect(fmtEte(12.4)).toBe('12m')
  })
  it('leg ETE never shows 60 seconds', () => {
    expect(formatMinSec(12.995)).toBe('13:00')
  })
})
