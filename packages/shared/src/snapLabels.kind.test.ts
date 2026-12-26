import { describe, it, expect } from 'vitest'
import { isObstacleFeature } from './snapLabels'

describe('isObstacleFeature', () => {
  it('does not mistake a church or mast with a height for an obstacle', () => {
    expect(isObstacleFeature({ kind: 'church', height_m: 45 } as never)).toBe(false)
    expect(isObstacleFeature({ kind: 'mast', elevation_ft: 120 })).toBe(false)
    expect(isObstacleFeature({ kind: 'windmill' })).toBe(false)
  })
  it('recognises obstacles by kind, or by a surveyed elevation for the shared kinds', () => {
    expect(isObstacleFeature({ kind: 'wind_turbine' })).toBe(true)
    expect(isObstacleFeature({ kind: 'chimney', elevation_ft: 90 })).toBe(true)
    expect(isObstacleFeature({ kind: 'chimney', height_m: 60 } as never)).toBe(false)
  })
})

import { formatLandmarkName, LANDMARK_ICON_IMAGE, LANDMARK_KIND_LABEL, landmarkKind, snapIconName } from './snapLabels'
import { LANDMARK_COLORS } from './featureColors'
import { iosUnsafeCaseConditions } from './iosSafeExpression'
describe('snapIconName', () => {
  it('maps obstacle and landmark kinds to their map icon, others to none', () => {
    expect(snapIconName('OBS', 'wind_turbine')).toBe('obs-wind-turbine')
    expect(snapIconName('OBS', 'something-new')).toBe('obs-other')
    expect(snapIconName('LMK', 'church')).toBe('lmk-church')
    expect(snapIconName('AD', 'x')).toBeNull()
  })
})

describe('floodlights', () => {
  const light = { kind: 'mast', mast_type: 'lighting' }
  it('a mast the data marks as a floodlight is shown as one, everything else as its kind', () => {
    expect([light, { kind: 'mast' }, { kind: 'mast', mast_type: 'radar' }, { kind: 'church', mast_type: 'lighting' }, null].map(landmarkKind)).toEqual(['floodlight', 'mast', 'mast', 'church', ''])
    expect([formatLandmarkName(light), formatLandmarkName({ ...light, name: 'Stadion' })]).toEqual(['Floodlight', 'Stadion'])
    expect(snapIconName('LMK', landmarkKind(light))).toBe('lmk-floodlight')
    expect(isObstacleFeature(light)).toBe(false)
  })
  it('the map draws the icon the picker shows, for every kind', () => {
    const e = LANDMARK_ICON_IMAGE as any[]
    for (const kind of Object.keys(LANDMARK_KIND_LABEL)) {
      const v = e[e.indexOf(kind === 'floodlight' ? 'mast' : kind) + 1]
      expect([kind, Array.isArray(v) ? v[kind === 'floodlight' ? 2 : 3] : v]).toEqual([kind, snapIconName('LMK', kind)])
      expect(kind in LANDMARK_COLORS).toBe(true)
    }
    expect(iosUnsafeCaseConditions(e)).toEqual([])
  })
})
