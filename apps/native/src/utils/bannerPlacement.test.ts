import { describe, expect, it } from 'vitest'
import { BANNER_MIN_W, bannerAlertInset, bannerPlacement } from './bannerPlacement'

const base = { edgeLeft: 8, edgeRight: 8, gap: 8, columnW: 48, rowH: 40 }

describe('banners beside the map buttons', () => {
  it('keeps the column free in portrait', () => {
    expect(bannerPlacement({ ...base, windowW: 411, row: false, rowW: 0 })).toEqual({ right: 64, top: 0 })
  })
  it('ends before the button row in landscape', () => {
    expect(bannerPlacement({ ...base, windowW: 914, row: true, rowW: 192 })).toEqual({ right: 208, top: 0 })
  })
  it('goes below the row when there is too little room beside it', () => {
    const p = bannerPlacement({ ...base, windowW: 411, row: true, rowW: 192 })
    expect(p).toEqual({ right: 8, top: 48 })
    expect(411 - 8 - p.right).toBeGreaterThanOrEqual(BANNER_MIN_W)
  })
  it('moves the alerts below the banners, and no further', () => {
    expect(bannerAlertInset(0, true, false, 64, 8)).toBe(0)
    expect(bannerAlertInset(44, false, false, 64, 8)).toBe(44)
    expect(bannerAlertInset(44, true, false, 64, 8)).toBe(0)
    expect(bannerAlertInset(88, true, false, 64, 8)).toBe(32)
    expect(bannerAlertInset(44, true, true, 64, 8)).toBe(44)
  })
})
