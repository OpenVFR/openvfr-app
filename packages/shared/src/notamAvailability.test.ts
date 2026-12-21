import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import {
  fmtListAge, notamUnavailableText, fetchAerodromeNotamsState, clearAerodromeNotamCache,
} from './notamAvailability'
import { NotamNoIcaoError, notamsNotConfigured, type NotamItem } from './fetchNotam'

const item = (id: string) => ({ id, nmsId: id, text: 'RWY 09/27 CLSD' }) as unknown as NotamItem
const ok = (notams: NotamItem[]) => ({ ok: true, status: 200, json: async () => ({ notams }) })
const down = { ok: false, status: 503, json: async () => ({}) }

describe('notamUnavailableText', () => {
  it('says nothing while the latest request worked', () => {
    expect(notamUnavailableText({ unavailable: false, fetchedAt: 0 })).toBeNull()
  })
  it('says unavailable, with the age of the list it keeps', () => {
    expect(notamUnavailableText({ unavailable: true, fetchedAt: null })).toBe('NOTAMs unavailable, try again.')
    expect(notamUnavailableText({ unavailable: true, fetchedAt: 0 }, 14 * 60_000))
      .toBe('NOTAMs unavailable, try again. Showing the list from 14 min ago.')
  })
  it('formats the age', () => {
    expect(fmtListAge(0, 20_000)).toBe('just now')
    expect(fmtListAge(0, 59 * 60_000)).toBe('59 min ago')
    expect(fmtListAge(0, 120 * 60_000)).toBe('2 h ago')
    expect(fmtListAge(0, 125 * 60_000)).toBe('2 h 05 min ago')
  })
})

describe('fetchAerodromeNotamsState', () => {
  beforeEach(() => { clearAerodromeNotamCache(); vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  async function run(icao: string, now: number) {
    const p = fetchAerodromeNotamsState(icao, 'https://x', undefined, undefined, () => now)
    await vi.runAllTimersAsync()
    return p
  }

  it('a 503 is unavailable, not an empty list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => down))
    expect(await run('ESMS', 1000)).toEqual({ notams: [], unavailable: true, fetchedAt: null })
  })

  it('a failure keeps the last good list and when it was fetched', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok([item('A1/26')]))
      .mockResolvedValue(down)
    vi.stubGlobal('fetch', fetchMock)
    expect(await run('esms', 1000)).toEqual({ notams: [item('A1/26')], unavailable: false, fetchedAt: 1000 })
    expect(await run('ESMS', 5000)).toEqual({ notams: [item('A1/26')], unavailable: true, fetchedAt: 1000 })
    // Another aerodrome has no list to fall back on.
    expect(await run('ESSB', 5000)).toEqual({ notams: [], unavailable: true, fetchedAt: null })
  })

  it('a 501 (no NOTAM source on the server) is asked once, and the note says so instead of "try again"', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 501, json: async () => ({ notConfigured: true }) }))
    vi.stubGlobal('fetch', fetchMock)
    const st = await run('ESMS', 1000)
    expect(st).toEqual({ notams: [], unavailable: true, fetchedAt: null })
    expect(fetchMock).toHaveBeenCalledTimes(1)                       // not retried like a 503
    expect(notamsNotConfigured()).toBe(true)
    expect(notamUnavailableText(st)).toMatch(/not set up on this server/)
    vi.stubGlobal('fetch', vi.fn(async () => ok([])))
    await run('ESMS', 2000)
    expect(notamsNotConfigured()).toBe(false)                         // a later good answer clears it
  })

  it('a network error is unavailable too', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Network request failed') }))
    expect((await run('ESMS', 1000)).unavailable).toBe(true)
  })

  it('an empty answer is a real "no NOTAMs"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok([])))
    expect(await run('ESMS', 1000)).toEqual({ notams: [], unavailable: false, fetchedAt: 1000 })
  })

  it('no ICAO code still throws (not an outage)', async () => {
    vi.stubGlobal('fetch', vi.fn())
    await expect(fetchAerodromeNotamsState('ESTAGA')).rejects.toBeInstanceOf(NotamNoIcaoError)
  })
})
