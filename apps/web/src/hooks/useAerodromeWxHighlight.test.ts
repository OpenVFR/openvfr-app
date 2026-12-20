import { describe, it, expect } from 'vitest'
import { freshCachedEnds, WX_CACHE_MS, type WxHighlightCacheEntry } from './useAerodromeWxHighlight'

describe('freshCachedEnds', () => {
  const entry = (at: number): WxHighlightCacheEntry => ({ ends: [], at })

  it('reuses an entry younger than WX_CACHE_MS', () => {
    const cache = new Map([['ESSB', entry(1_000)]])
    expect(freshCachedEnds(cache, 'ESSB', 1_000 + WX_CACHE_MS - 1)).toBe(cache.get('ESSB'))
  })

  it('drops an expired entry: a runway highlight must not outlive its weather (tab open for hours)', () => {
    const cache = new Map([['ESSB', entry(1_000)]])
    expect(freshCachedEnds(cache, 'ESSB', 1_000 + WX_CACHE_MS)).toBeNull()
    expect(cache.has('ESSB')).toBe(false)
  })

  it('drops an entry from the future (device clock moved back)', () => {
    const cache = new Map([['ESSB', entry(10_000)]])
    expect(freshCachedEnds(cache, 'ESSB', 5_000)).toBeNull()
  })

  it('is null for an aerodrome never fetched', () => {
    expect(freshCachedEnds(new Map(), 'ESSB', 0)).toBeNull()
  })

  it('stays well inside the METAR and model wind max ages', async () => {
    const { METAR_WIND_MAX_AGE_MS, MODEL_WIND_MAX_AGE_MS } = await import('@open-vfr/shared/wxFormat')
    expect(WX_CACHE_MS).toBeLessThan(Math.min(METAR_WIND_MAX_AGE_MS, MODEL_WIND_MAX_AGE_MS))
  })
})
