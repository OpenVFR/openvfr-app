import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { subscribePoll, pollNow } from './sharedPoll'

describe('subscribePoll', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('makes one request for several subscribers of a key', async () => {
    const fetcher = vi.fn(async () => 1)
    const a = vi.fn(), b = vi.fn()
    const offA = subscribePoll('k1', fetcher, 1000, a)
    const offB = subscribePoll('k1', fetcher, 1000, b)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(a).toHaveBeenCalledWith(1, expect.any(Number))
    expect(b).toHaveBeenCalledWith(1, expect.any(Number))
    offA(); offB()
  })

  it('hands the last result to a later subscriber without a new request while it is fresh', async () => {
    const fetcher = vi.fn(async () => 'x')
    subscribePoll('k2', fetcher, 60_000, () => {})()
    await vi.advanceTimersByTimeAsync(0)
    const late = vi.fn()
    const off = subscribePoll('k2', fetcher, 60_000, late)
    expect(late).toHaveBeenCalledWith('x', expect.any(Number))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetcher).toHaveBeenCalledTimes(1)
    off()
  })

  it('stops polling when the last subscriber leaves', async () => {
    const fetcher = vi.fn(async () => 1)
    const off = subscribePoll('k3', fetcher, 1000, () => {})
    await vi.advanceTimersByTimeAsync(0)
    off()
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('polls again after the interval', async () => {
    const fetcher = vi.fn(async () => 1)
    const off = subscribePoll('k4', fetcher, 1000, () => {})
    await vi.advanceTimersByTimeAsync(2100)
    expect(fetcher.mock.calls.length).toBeGreaterThanOrEqual(3)
    off()
  })

  it('reports a failed request to error listeners', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const onError = vi.fn()
    const off = subscribePoll('k5', async () => { throw new Error('x') }, 1000, () => {}, onError)
    await vi.advanceTimersByTimeAsync(0)
    expect(onError).toHaveBeenCalledTimes(1)
    off()
  })

  it('keeps the interval from the last result when a subscriber returns', async () => {
    const fetcher = vi.fn(async () => 1)
    const off1 = subscribePoll('k6', fetcher, 1000, () => {})
    await vi.advanceTimersByTimeAsync(0)
    off1()
    await vi.advanceTimersByTimeAsync(600)
    const off2 = subscribePoll('k6', fetcher, 1000, () => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(fetcher).toHaveBeenCalledTimes(1)       // fresh: no request yet
    await vi.advanceTimersByTimeAsync(450)          // 1050 ms after the result
    expect(fetcher).toHaveBeenCalledTimes(2)
    off2()
  })

  it('does not let an older request overwrite a newer result', async () => {
    let resolveOld: (v: number) => void = () => {}
    const slow = vi.fn(() => new Promise<number>((r) => { resolveOld = r }))
    const seen: number[] = []
    const off1 = subscribePoll('k7', slow, 1000, (d) => seen.push(d))
    off1()                                           // entry dropped with the request still out
    const off2 = subscribePoll('k7', async () => 2, 1000, (d) => seen.push(d))
    await vi.advanceTimersByTimeAsync(0)
    resolveOld(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual([2])
    off2()
  })

  it('keeps only a bounded number of last results', async () => {
    for (let i = 0; i < 25; i++) {
      const off = subscribePoll(`cap${i}`, async () => i, 1000, () => {})
      await vi.advanceTimersByTimeAsync(0)
      off()
    }
    const f = vi.fn(async () => 0)
    const off = subscribePoll('cap0', f, 1000, () => {})   // evicted: fetched again
    await vi.advanceTimersByTimeAsync(0)
    expect(f).toHaveBeenCalledTimes(1)
    off()
  })

  it('hands a later subscriber the time the kept result was fetched', async () => {
    vi.setSystemTime(1_000_000_000_000)
    subscribePoll('k-at', async () => 'x', 60_000, () => {})()
    await vi.advanceTimersByTimeAsync(0)
    vi.setSystemTime(1_000_000_030_000)
    const late = vi.fn()
    subscribePoll('k-at', async () => 'x', 60_000, late)()
    expect(late).toHaveBeenCalledWith('x', 1_000_000_000_000)
  })

  it('tells a later subscriber that the latest request failed, and clears it after a success', async () => {
    let fail = false
    const fetcher = vi.fn(async () => { if (fail) throw new Error('503'); return 1 })
    const offA = subscribePoll('k-err', fetcher, 1000, () => {})
    await vi.advanceTimersByTimeAsync(0)
    fail = true
    await vi.advanceTimersByTimeAsync(1000)
    const onData = vi.fn(), onError = vi.fn()
    const offB = subscribePoll('k-err', fetcher, 1000, onData, onError)
    expect(onData).toHaveBeenCalledWith(1, expect.any(Number))
    expect(onError).toHaveBeenCalledTimes(1)
    fail = false
    await pollNow('k-err')
    const onError2 = vi.fn()
    const offC = subscribePoll('k-err', fetcher, 1000, () => {}, onError2)
    expect(onError2).not.toHaveBeenCalled()
    offA(); offB(); offC()
  })

  it('gives a returning subscriber the answer of the request that was still out when it came back', async () => {
    const answers = [100, 300]
    const fetcher = vi.fn(() => { const ms = answers.shift()!; return new Promise<number>(r => setTimeout(() => r(ms), ms)) })
    subscribePoll('k-back', fetcher, 60_000, () => {})()
    await vi.advanceTimersByTimeAsync(50)
    const onData = vi.fn()
    const off = subscribePoll('k-back', fetcher, 60_000, onData)
    await vi.advanceTimersByTimeAsync(400)
    expect(onData).toHaveBeenCalledTimes(1)
    off()
  })

  it('gives it that answer too when its own request fails, and reports no error', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let n = 0
    const fetcher = vi.fn(() => (n++ === 0
      ? new Promise<number>(r => setTimeout(() => r(1), 100))
      : new Promise<number>((_, rej) => setTimeout(() => rej(new Error('503')), 300))))
    subscribePoll('k-back-err', fetcher, 60_000, () => {})()
    await vi.advanceTimersByTimeAsync(50)
    const onData = vi.fn(), onError = vi.fn()
    const off = subscribePoll('k-back-err', fetcher, 60_000, onData, onError)
    await vi.advanceTimersByTimeAsync(400)
    expect(onData).toHaveBeenCalledExactlyOnceWith(1, expect.any(Number))
    expect(onError).not.toHaveBeenCalled()
    off()
  })

  it('pollNow asks at once, and does nothing without subscribers', async () => {
    const fetcher = vi.fn(async () => 1)
    const off = subscribePoll('k-now', fetcher, 60_000, () => {})
    await vi.advanceTimersByTimeAsync(0)
    await pollNow('k-now')
    expect(fetcher).toHaveBeenCalledTimes(2)
    off()
    await pollNow('k-now')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
