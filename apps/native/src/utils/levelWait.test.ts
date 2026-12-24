import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LevelRefusal } from '@open-vfr/shared/attitude'
import { createLevelWait, LEVEL_WAIT_MS } from './levelWait'

let answer: LevelRefusal | null
let events: string[]
let attempts: number
const make = () => createLevelWait(
  () => { attempts++; return answer },
  (e) => { events.push(e.state === 'refused' ? e.reason : e.state) },
)

beforeEach(() => { vi.useFakeTimers(); answer = null; events = []; attempts = 0 })
afterEach(() => { vi.useRealTimers() })

describe('one tap on "set level"', () => {
  it('sets it at once when the device is already steady', () => {
    make().start()
    expect(events).toEqual(['set'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits through the first sample and the movement of the tap, then sets it once', () => {
    answer = 'no-sample'
    make().start()
    vi.advanceTimersByTime(500)
    answer = 'moving'
    vi.advanceTimersByTime(2_000)
    expect(events).toEqual(['waiting'])
    answer = null
    vi.advanceTimersByTime(5_000)
    expect(events).toEqual(['waiting', 'set'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives up with the reason when the device never gets steady', () => {
    answer = 'moving'
    make().start()
    vi.advanceTimersByTime(LEVEL_WAIT_MS + 1_000)
    expect(events).toEqual(['waiting', 'moving'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not wait for what waiting cannot change', () => {
    answer = 'flat'
    make().start()
    expect(events).toEqual(['flat'])
    answer = 'moving'
    make().start()
    answer = 'turning'
    vi.advanceTimersByTime(1_000)
    expect(events).toEqual(['flat', 'waiting', 'turning'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sets nothing after the sheet is closed, or after a long pause in the background', () => {
    answer = 'moving'
    const w = make()
    w.start()
    w.cancel()
    answer = null
    vi.advanceTimersByTime(5_000)
    expect(events).toEqual(['waiting'])
    answer = 'moving'
    w.start()
    const before = attempts
    answer = null
    vi.setSystemTime(Date.now() + 60_000)
    vi.advanceTimersByTime(250)
    expect(attempts).toBe(before)
    expect(events).toEqual(['waiting', 'waiting', 'moving'])
  })
})
