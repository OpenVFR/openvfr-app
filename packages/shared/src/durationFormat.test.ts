import { describe, expect, it } from 'vitest'
import { formatMinSec, splitHoursMinutes } from './durationFormat'

describe('splitHoursMinutes', () => {
  it('splits whole minutes', () => {
    expect(splitHoursMinutes(0)).toEqual({ h: 0, m: 0 })
    expect(splitHoursMinutes(65)).toEqual({ h: 1, m: 5 })
  })
  it('never yields 60 minutes when the remainder rounds up', () => {
    expect(splitHoursMinutes(59.7)).toEqual({ h: 1, m: 0 })
    expect(splitHoursMinutes(119.6)).toEqual({ h: 2, m: 0 })
  })
  it('rounds down below half a minute', () => {
    expect(splitHoursMinutes(119.4)).toEqual({ h: 1, m: 59 })
  })
  it('treats negative and non-finite input as zero', () => {
    expect(splitHoursMinutes(-3)).toEqual({ h: 0, m: 0 })
    expect(splitHoursMinutes(Number.NaN)).toEqual({ h: 0, m: 0 })
  })
})

describe('formatMinSec', () => {
  it('formats minutes and seconds', () => {
    expect(formatMinSec(12.5)).toBe('12:30')
    expect(formatMinSec(0)).toBe('0:00')
  })
  it('never yields 60 seconds when the remainder rounds up', () => {
    expect(formatMinSec(12.995)).toBe('13:00')
    expect(formatMinSec(0.9999)).toBe('1:00')
  })
})
