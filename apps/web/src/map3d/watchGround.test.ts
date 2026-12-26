import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const read = vi.hoisted(() => vi.fn())
vi.mock('./terrainDem3d', () => ({ groundElevationsM: read }))
import { retryDelayMs, retryLater, watchGround } from './watchGround'

let online = true
const listeners = new Set<() => void>()
const goOnline = () => { online = true; for (const l of [...listeners]) l() }
beforeEach(() => {
  vi.useFakeTimers()
  online = true
  listeners.clear()
  vi.stubGlobal('window', {
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f),
  })
  vi.stubGlobal('navigator', { get onLine() { return online } })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  read.mockReset()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** Answers a read with these heights; NaN ones count as unread. */
const answer = (...h: number[]) => read.mockImplementationOnce(async (_pts: unknown, _s: unknown, onError: (e: unknown) => void) => {
  if (h.some(Number.isNaN)) onError(new Error('tile'))
  return Float32Array.from(h)
})
const PTS = [10, 47, 11, 47, 12, 47]

describe('retryLater', () => {
  it('waits longer after every failure, up to 10 minutes', () => {
    expect([0, 1, 2, 3, 20].map(retryDelayMs)).toEqual([20_000, 40_000, 80_000, 160_000, 600_000])
  })
  it('does nothing offline, and runs once when the connection is back', () => {
    const run = vi.fn()
    online = false
    retryLater(0, run)
    vi.advanceTimersByTime(3_600_000)
    expect(run).not.toHaveBeenCalled()
    goOnline(); goOnline()
    vi.advanceTimersByTime(3_600_000)
    expect(run).toHaveBeenCalledOnce()
  })
  it('is gone after cancel', () => {
    const run = vi.fn()
    retryLater(0, run)()
    vi.advanceTimersByTime(3_600_000); goOnline()
    expect(run).not.toHaveBeenCalled()
  })
})

describe('watchGround', () => {
  it('asks again for the open points only, and reports only what is new', async () => {
    const got = vi.fn()
    answer(500, NaN, NaN)
    const stop = watchGround(PTS, 'test', got)
    await vi.advanceTimersByTimeAsync(0)
    expect(got.mock.calls.map(([g, c]) => [[...g], c])).toEqual([[[500, NaN, NaN], false]])
    answer(NaN, NaN)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(read.mock.calls[1]![0]).toEqual([11, 47, 12, 47])
    expect(got).toHaveBeenCalledTimes(1) // nothing new: nothing is built again
    answer(600, 700)
    await vi.advanceTimersByTimeAsync(39_000)
    expect(read).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect([...got.mock.calls[1]![0]]).toEqual([500, 600, 700])
    expect(got.mock.calls[1]![1]).toBe(true)
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(console.warn).toHaveBeenCalledOnce()
    stop()
  })
  it('a point without terrain is not an unread one', async () => {
    const got = vi.fn()
    read.mockResolvedValueOnce(Float32Array.from([1, NaN, 3]))
    watchGround(PTS, 'test', got)
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(read).toHaveBeenCalledOnce()
    expect(got.mock.calls[0]![1]).toBe(true)
  })
  it('says so when nothing could be read, and stops when told', async () => {
    const got = vi.fn()
    read.mockRejectedValue(new Error('no archive'))
    const stop = watchGround(PTS, 'test', got)
    await vi.advanceTimersByTimeAsync(0)
    expect(got.mock.calls).toEqual([[null, false]])
    stop()
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(read).toHaveBeenCalledOnce()
  })
})
