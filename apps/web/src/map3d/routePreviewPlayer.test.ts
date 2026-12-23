import { describe, it, expect } from 'vitest'
import { routePreviewPlayer, type RoutePreview } from './useRoutePreview'

describe('routePreviewPlayer', () => {
  it('maps the route preview onto the generic player and cycles the speed', () => {
    let speed: 1 | 5 | 20 = 5
    const p: RoutePreview = {
      position: null, playing: false, distNm: 12.4, totalNm: 40.2, cruiseKts: 90, speed,
      play: () => {}, pause: () => {}, stop: () => {}, seek: () => {}, setSpeed: (s) => { speed = s },
    }
    const pl = routePreviewPlayer(p)
    expect(pl).toMatchObject({ active: false, value: 12.4, max: 40.2, valueLabel: '12 / 40 NM', speedLabel: '5×' })
    expect(pl.aheadLabel(15.4)).toBe('3.0 NM · 2 min')
    pl.nextSpeed()
    expect(speed).toBe(20)
  })
})
