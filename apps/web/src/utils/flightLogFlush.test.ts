import { describe, expect, it } from 'vitest'
import { flushIntervalMs, FLUSH_MAX_MS, FLUSH_MIN_MS } from './flightLogFlush'

describe('flushIntervalMs', () => {
  it('flushes every 10 s for the first half hour', () => {
    expect(flushIntervalMs(0)).toBe(FLUSH_MIN_MS)
    expect(flushIntervalMs(1800)).toBe(FLUSH_MIN_MS)
  })
  it('grows with the track and is capped at 60 s', () => {
    expect(flushIntervalMs(3600)).toBe(20_000)
    expect(flushIntervalMs(10_800)).toBe(FLUSH_MAX_MS)
    expect(flushIntervalMs(100_000)).toBe(FLUSH_MAX_MS)
  })
})
