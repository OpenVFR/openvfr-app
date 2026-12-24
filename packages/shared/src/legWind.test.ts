import { describe, expect, it } from 'vitest'
import { effectiveLegWind } from './legWind'

describe('effectiveLegWind', () => {
  const g = { dirDeg: 270, speedKts: 20 }, f = { dirDeg: 90, speedKts: 5 }
  it('completes a half entry from the global wind, else the forecast', () => {
    expect(effectiveLegWind({ windDir: 180 }, g, f)).toEqual({ dirDeg: 180, speedKts: 20 })
    expect(effectiveLegWind({ windSpd: 0 }, null, f)).toEqual({ dirDeg: 90, speedKts: 0 })
    expect(effectiveLegWind({ windDir: 180, windSpd: 9 }, g)).toEqual({ dirDeg: 180, speedKts: 9 })
    expect(effectiveLegWind({}, g, f)).toEqual(g)
    expect(effectiveLegWind({ windDir: 180 }, null, null)).toBeNull()
  })
})
