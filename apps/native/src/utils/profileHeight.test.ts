import { describe, expect, it } from 'vitest'
import { CHART_USABLE_H, MAP_MIN_H, defaultProfileHeight, maxProfileHeight, profileHeightFor, reopenProfileHeight } from './profileHeight'

// A 411 x 914 dp phone: map plus chart, without the status bar and the bars below. LANDSCAPE_SIM was measured (with the
// staging banner), LANDSCAPE_FLY is the same without the simulator's panel.
const LANDSCAPE = 411, LANDSCAPE_SIM = 191, LANDSCAPE_FLY = 250
const PORTRAIT = 914, PORTRAIT_SIM = 686

describe('profile chart height', () => {
  it('leaves the map its room on a phone in landscape', () => {
    const h = defaultProfileHeight(LANDSCAPE, LANDSCAPE_FLY)
    expect(h).toBeGreaterThanOrEqual(CHART_USABLE_H)
    expect(LANDSCAPE_FLY - h).toBeGreaterThanOrEqual(150)
    // With the simulator's panel there is no room for both: the map wins.
    expect(defaultProfileHeight(LANDSCAPE, LANDSCAPE_SIM)).toBe(0)
  })

  it('changes nothing in portrait', () => {
    expect(profileHeightFor(null, PORTRAIT, PORTRAIT_SIM)).toBe(240)
    expect(profileHeightFor(null, 667, 445)).toBe(180)
    expect(profileHeightFor(null, PORTRAIT, null)).toBe(240)
  })

  it('keeps the chosen height, but never at the cost of the map', () => {
    expect(profileHeightFor(120, LANDSCAPE, LANDSCAPE_FLY)).toBe(120)
    expect(LANDSCAPE_SIM - profileHeightFor(400, LANDSCAPE, LANDSCAPE_SIM)).toBe(MAP_MIN_H)
    expect(profileHeightFor(0, PORTRAIT, PORTRAIT_SIM)).toBe(0)
  })

  it('closes the chart on a screen too short for both, and offers no arrow that does nothing', () => {
    expect(defaultProfileHeight(320, 200)).toBe(0)
    expect(reopenProfileHeight(320, 200)).toBeNull()
    expect(maxProfileHeight(100)).toBe(0)
    expect(reopenProfileHeight(PORTRAIT, PORTRAIT_SIM)).toBe(240)
  })

  it('settles when the first measurement was taken with the map squeezed to nothing', () => {
    // map 0 + chart 240 measured, although only 200 are free: the next layouts correct it
    let free = 240, chart = 240
    for (let i = 0; i < 4; i++) { chart = profileHeightFor(null, 330, free); free = Math.max(0, 200 - chart) + chart }
    expect(200 - chart).toBeGreaterThanOrEqual(MAP_MIN_H)
  })
})
