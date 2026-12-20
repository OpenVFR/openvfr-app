import { describe, it, expect, vi, afterEach } from 'vitest'
import { loadColoredSvgMarkup } from './svgIconLoader'

afterEach(() => { vi.unstubAllGlobals() })

describe('loadColoredSvgMarkup', () => {
  it('fetches again after a failed fetch instead of handing out the failure for good', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response('<svg viewBox="0 0 10 10"></svg>', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(loadColoredSvgMarkup('/poi_icons/retry-test.svg', '#fff')).rejects.toThrow('Failed to fetch')
    await expect(loadColoredSvgMarkup('/poi_icons/retry-test.svg', '#fff')).resolves.toBe('<svg fill="#fff" color="#fff" viewBox="0 0 10 10"></svg>')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('shares one fetch between concurrent callers and caches the result', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('<svg></svg>', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const [a, b] = await Promise.all([loadColoredSvgMarkup('/poi_icons/share-test.svg', 'red'), loadColoredSvgMarkup('/poi_icons/share-test.svg', 'red')])
    expect(a).toBe(b)
    await loadColoredSvgMarkup('/poi_icons/share-test.svg', 'red')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
