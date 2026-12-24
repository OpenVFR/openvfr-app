import { describe, it, expect, vi, afterEach } from 'vitest'
import { fetchNotams, fetchRegionalNotams, fetchAerodromeNotamTexts, NotamNoIcaoError, NotamUnavailableError } from './fetchNotam'

describe('fetchNotams', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('does not call the API for a pseudo-ICAO the server would 400', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchNotams('ESTAGA')).rejects.toBeInstanceOf(NotamNoIcaoError)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('an aerodrome without an ICAO code (null: only a local id) is a NotamNoIcaoError, not a TypeError', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchNotams(null)).rejects.toBeInstanceOf(NotamNoIcaoError)
    await expect(fetchNotams(undefined)).rejects.toBeInstanceOf(NotamNoIcaoError)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('trims and upper-cases like the server before the check', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ notams: [] }) }))
    vi.stubGlobal('fetch', fetchMock)
    await fetchNotams(' esms ', 'https://x')
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://x/api/notam?icao=ESMS&ahead=48')
  })

  it('requests a real 4-letter ICAO', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ notams: [] }) }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchNotams('ESMS', 'https://x')).resolves.toEqual({ notams: [] })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a 503 that outlasts the retries is NotamUnavailableError, never an empty list', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }))
      vi.stubGlobal('fetch', fetchMock)
      for (const call of [() => fetchNotams('ESMS', 'https://x'), () => fetchRegionalNotams('https://x'), () => fetchAerodromeNotamTexts('https://x')]) {
        const p = call()
        const settled = p.then(() => 'resolved', (e: unknown) => e)
        await vi.runAllTimersAsync()
        expect(await settled).toBeInstanceOf(NotamUnavailableError)
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
