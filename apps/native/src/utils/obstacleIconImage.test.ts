import { describe, expect, it } from 'vitest'
import { OBSTACLE_ICON_IMAGE } from './obstacleIconImage'

/** The image a `match` expression gives for one value. */
function imageFor(kind: string): string {
  const [, , ...rest] = OBSTACLE_ICON_IMAGE as readonly unknown[]
  for (let i = 0; i + 1 < rest.length; i += 2) if (rest[i] === kind) return rest[i + 1] as string
  return rest[rest.length - 1] as string
}

describe('native obstacle icon', () => {
  it('draws every obstacle kind the web map distinguishes with its own symbol', () => {
    expect(imageFor('wind_turbine')).toBe('obs-wind-turbine')
    expect(imageFor('tower')).toBe('obs-tower')
    expect(imageFor('chimney')).toBe('obs-chimney')
    expect(imageFor('building')).toBe('obs-building')
    expect(imageFor('water_tower')).toBe('lmk-water-tower')
  })
  it('falls back to the generic symbol', () => {
    expect(imageFor('crane')).toBe('obs-other')
  })
})
