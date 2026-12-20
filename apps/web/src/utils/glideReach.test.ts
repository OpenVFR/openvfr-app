import { describe, expect, it } from 'vitest'
import { glideReachNm } from './glideReach'

describe('glideReachNm', () => {
  it('uses the height above the aerodrome, not above sea level', () => {
    // 3000 ft AMSL, 15:1: about 7.4 NM to a sea-level field, 3.7 NM to one at 1500 ft.
    expect(glideReachNm(3000, 0, 15)).toBeCloseTo(7.41, 2)
    expect(glideReachNm(3000, 1500, 15)).toBeCloseTo(3.70, 2)
  })
  it('is null without enough height or without a glide ratio', () => {
    expect(glideReachNm(1600, 1500, 15)).toBeNull()
    expect(glideReachNm(3000, 2900, 15)).toBeNull()
    expect(glideReachNm(3000, 0, 0)).toBeNull()
  })
})
