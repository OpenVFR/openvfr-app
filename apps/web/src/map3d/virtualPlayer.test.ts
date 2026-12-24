import { describe, it, expect } from 'vitest'
import { previewPlayer } from './useRoutePreview'
import { stepPlayer } from './useVirtualPlayer'

describe('stepPlayer', () => {
  it('moves on, and stops at the end', () => {
    expect(stepPlayer(10, 2, 40)).toEqual({ value: 12, playing: true })
    expect(stepPlayer(39, 2, 40)).toEqual({ value: 40, playing: false })
  })
})

describe('previewPlayer', () => {
  it('says where the preview is and how far it is to a point ahead', () => {
    const none = () => {}
    const run = { on: false, playing: false, value: 12.4, speed: 5, play: none, pause: none, stop: none, seek: none, nextSpeed: none }
    const pl = previewPlayer(run, null, 40.2, 90)
    expect(pl).toMatchObject({ active: false, value: 12.4, max: 40.2, valueLabel: '12 / 40 NM', speedLabel: '5×' })
    expect(pl.aheadLabel(15.4)).toBe('3.0 NM · 2 min')
  })
})
