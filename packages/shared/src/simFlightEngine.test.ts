import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { SimFlightEngine, STEP_EMIT_MIN_MS } from './simFlightEngine'

describe('SimFlightEngine emit rate', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('emits about once a second although the physics runs faster', () => {
    const onUpdate = vi.fn()
    const e = new SimFlightEngine(onUpdate)
    e.start({ lat: 60, lng: 17 }, 90, 0, 1000)
    vi.advanceTimersByTime(5_000)
    expect(onUpdate.mock.calls.length).toBe(5)
    e.stop()
  })
  it('still moves smoothly between emits (distance covered matches the speed)', () => {
    const last = { lat: 60 }
    const e = new SimFlightEngine((p) => { last.lat = p.lat })
    e.start({ lat: 60, lng: 17 }, 90, 0, 1000)
    vi.advanceTimersByTime(40_000)
    // 90 kt north for 40 s = 1 NM = 1/60 degree
    expect(last.lat - 60).toBeCloseTo(1 / 60, 3)
    e.stop()
  })
  it('emits at once for a manual step', () => {
    const onUpdate = vi.fn()
    const e = new SimFlightEngine(onUpdate)
    e.start({ lat: 60, lng: 17 })
    e.adjustHeading(1)
    expect(onUpdate).toHaveBeenCalledTimes(1)
    e.stop()
  })
  it('a held stepper (a step every 60 ms) emits at most every STEP_EMIT_MIN_MS, and the last step is always emitted', () => {
    const seen: number[] = []
    const e = new SimFlightEngine((p) => { seen.push(p.trackDeg) })
    e.start({ lat: 60, lng: 17 }, 90, 0, 1000)
    vi.advanceTimersByTime(1_000)  // first 1 Hz emit
    seen.length = 0
    for (let i = 0; i < 50; i++) { e.adjustHeading(1); vi.advanceTimersByTime(60) }  // 3 s of holding
    vi.advanceTimersByTime(STEP_EMIT_MIN_MS)
    // 3 s at <= 4/s (+ the first immediate one), far below the 50 steps.
    expect(seen.length).toBeLessThanOrEqual(Math.ceil(3_000 / STEP_EMIT_MIN_MS) + 2)
    expect(seen[seen.length - 1]).toBe(250)  // 50 steps of 5 deg
    e.stop()
  })
  it('stop cancels a pending step emit', () => {
    const onUpdate = vi.fn()
    const e = new SimFlightEngine(onUpdate)
    e.start({ lat: 60, lng: 17 })
    e.adjustHeading(1)
    e.adjustHeading(1)
    e.stop()
    const n = onUpdate.mock.calls.length
    vi.advanceTimersByTime(1_000)
    expect(onUpdate.mock.calls.length).toBe(n)
  })
})
